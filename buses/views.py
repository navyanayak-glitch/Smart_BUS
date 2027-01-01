from datetime import date as date_type, datetime, time as time_type
from itertools import groupby
import math
import logging
import json
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from django.conf import settings
from django.http import JsonResponse
from django.db import connection
from django.db.models import Q
from django.utils import timezone
from django.middleware.csrf import get_token
from django.views.decorators.csrf import ensure_csrf_cookie
from django.views.decorators.http import require_GET, require_POST

from .models import BusService, BusStop, FareInfo, ServiceStopTiming

logger = logging.getLogger(__name__)

PREFERRED_NEARBY_STOPS = (
    "udupi taluk office",
    "udupi",
    "uppor",
    "brahmavar",
    "sasthana",
)


def _canonical_stop_name(value):
    name = " ".join(value.strip().casefold().split())
    if name in {"kundapur", "kundapura"}:
        return "kundapur"
    return name


def _time(value):
    return value.strftime("%H:%M:%S") if value else None


def _duration(start, end):
    if not start or not end:
        return None
    minutes = int((end.hour * 60 + end.minute) - (start.hour * 60 + start.minute))
    if minutes < 0:
        minutes += 24 * 60
    hours, remainder = divmod(minutes, 60)
    return f"{hours} hr {remainder} min" if hours else f"{remainder} min"


def _fare_json(fare):
    if fare is None or fare.fare_type not in {FareInfo.OFFICIAL, FareInfo.ESTIMATED}:
        return None
    return {
        "amount": format(fare.amount, ".2f"),
        "currency": "INR",
        "type": fare.fare_type,
        "label": "Official fare" if fare.fare_type == FareInfo.OFFICIAL else "Estimated fare",
        "sourceNote": fare.source_note,
        "available": True,
    }


def _fare_for_segment(service_id, source_stop_id, destination_stop_id):
    fare = FareInfo.objects.filter(
        service_id=service_id,
        source_stop_id=source_stop_id,
        destination_stop_id=destination_stop_id,
    ).first()
    return _fare_json(fare)


def _resolve_journey_stop_alias(key):
    aliases = {
        "udupi": "udupi -service bus stand",
        "kundapur": "kundapur-new bus stand",
        "kundapura": "kundapur-new bus stand",
        "brahmavar": "bramhavara",
        "brahmavara": "bramhavara",
    }
    if key in aliases:
        exists = any(_canonical_stop_name(s.stop_name) == key for s in BusStop.objects.all())
        if not exists:
            return aliases[key]
    return key


def _ordered_service_timings(service, points):
    """Return service stops in geographic corridor order if workbook stop_sequence zig-zags."""
    route_lower = (service.route or "").lower()
    if len(points) < 3:
        return points, False
    with_coords = [p for p in points if p.stop.latitude is not None and p.stop.longitude is not None]
    if len(with_coords) != len(points):
        return points, False
    lats = [float(p.stop.latitude) for p in points]
    diffs = [lats[i + 1] - lats[i] for i in range(len(lats) - 1)]
    total_var = sum(abs(d) for d in diffs)
    coord_span = max(lats) - min(lats)
    is_scrambled = coord_span > 0.05 and total_var > coord_span * 1.5
    if not is_scrambled:
        return points, False
    if "udupi to kundapur" in route_lower:
        return sorted(points, key=lambda p: float(p.stop.latitude)), True
    if "kundapur to udupi" in route_lower:
        return sorted(points, key=lambda p: float(p.stop.latitude), reverse=True), True
    return points, False


def _add_minutes_to_time(base_time, offset_minutes):
    total = (base_time.hour * 60 + base_time.minute + round(offset_minutes)) % (24 * 60)
    return time_type(total // 60, total % 60, base_time.second)


def _journey_candidates(source_key, destination_key):
    source_key = _resolve_journey_stop_alias(source_key)
    destination_key = _resolve_journey_stop_alias(destination_key)
    results = []
    timings = ServiceStopTiming.objects.select_related("service", "stop").order_by(
        "service_id", "stop_sequence"
    )
    source_stop_obj = next((s for s in BusStop.objects.all() if _canonical_stop_name(s.stop_name) == source_key), None)
    dest_stop_obj = next((s for s in BusStop.objects.all() if _canonical_stop_name(s.stop_name) == destination_key), None)
    src_lat = float(source_stop_obj.latitude) if (source_stop_obj and source_stop_obj.latitude is not None) else None
    dst_lat = float(dest_stop_obj.latitude) if (dest_stop_obj and dest_stop_obj.latitude is not None) else None
    in_corridor = (
        src_lat is not None and dst_lat is not None
        and abs(dst_lat - src_lat) > 0.002
        and 13.32 <= src_lat <= 13.65 and 13.32 <= dst_lat <= 13.65
    )

    for _, group in groupby(timings, key=lambda timing: timing.service_id):
        raw_points = list(group)
        service = raw_points[0].service
        points, was_reordered = _ordered_service_timings(service, raw_points)

        # If stop_sequence was scrambled, preserve the service's real start->end clock
        # window and interpolate stop times by actual cumulative road/haversine distance.
        realigned_times = None
        if was_reordered:
            raw_first_t = raw_points[0].departure_time or raw_points[0].arrival_time
            raw_last_t = raw_points[-1].arrival_time or raw_points[-1].departure_time
            if raw_first_t and raw_last_t:
                span_min = (raw_last_t.hour * 60 + raw_last_t.minute) - (raw_first_t.hour * 60 + raw_first_t.minute)
                if span_min <= 0:
                    span_min += 24 * 60
                cum_km = [0.0]
                for i in range(1, len(points)):
                    a, b = points[i - 1].stop, points[i].stop
                    cum_km.append(cum_km[-1] + haversine_km(float(a.latitude), float(a.longitude), float(b.latitude), float(b.longitude)))
                total_km = cum_km[-1] or 1.0
                # Ensure realistic NH-66 travel duration if workbook span is too tiny
                if span_min < max(5, round(total_km * 1.1)):
                    span_min = round(total_km * 1.5)
                realigned_times = [_add_minutes_to_time(raw_first_t, span_min * (d / total_km)) for d in cum_km]

        starts = [i for i, t in enumerate(points) if _canonical_stop_name(t.stop.stop_name) == source_key]
        # Many Kundapur-to-Udupi services begin at Shastri circle (Kundapur town center)
        # without listing Kundapur-New bus stand explicitly.
        if not starts and source_key == "kundapur-new bus stand" and "kundapur to udupi" in (service.route or "").lower():
            starts = [i for i, t in enumerate(points) if _canonical_stop_name(t.stop.stop_name) == "shastri circle"]
        ends = [i for i, t in enumerate(points) if _canonical_stop_name(t.stop.stop_name) == destination_key]
        pair = next(((start, end) for start in starts for end in ends if start < end), None)

        # Fallback: if an intermediate NH-66 stop isn't listed on this service explicitly,
        # match when the service runs in the same direction and spans both coordinates.
        via_corridor_match = False
        if pair is None and in_corridor:
            route_lower = (service.route or "").lower()
            going_north = dst_lat > src_lat
            if (going_north and "udupi to kundapur" in route_lower) or (not going_north and "kundapur to udupi" in route_lower):
                p_lats = [float(p.stop.latitude) for p in points if p.stop.latitude is not None]
                if p_lats:
                    min_p, max_p = min(p_lats), max(p_lats)
                    if min_p <= src_lat + 0.015 and src_lat - 0.015 <= max_p and min_p <= dst_lat + 0.015 and dst_lat - 0.015 <= max_p:
                        if going_north:
                            s_idx = max((i for i, p in enumerate(points) if p.stop.latitude is not None and float(p.stop.latitude) <= src_lat), default=0)
                            e_idx = min((i for i, p in enumerate(points) if p.stop.latitude is not None and float(p.stop.latitude) >= dst_lat), default=len(points) - 1)
                        else:
                            s_idx = max((i for i, p in enumerate(points) if p.stop.latitude is not None and float(p.stop.latitude) >= src_lat), default=0)
                            e_idx = min((i for i, p in enumerate(points) if p.stop.latitude is not None and float(p.stop.latitude) <= dst_lat), default=len(points) - 1)
                        if s_idx < e_idx:
                            pair = (s_idx, e_idx)
                            via_corridor_match = True
        if pair is None:
            continue
        start, end = pair
        segment = points[start:end + 1]
        first, last = segment[0], segment[-1]
        # Guard against scrambled workbook sequences returning opposite-direction buses.
        if (
            first.stop.latitude is not None
            and last.stop.latitude is not None
            and abs(float(last.stop.latitude) - float(first.stop.latitude)) > 0.002
        ):
            route_lower = (service.route or "").lower()
            going_south = float(last.stop.latitude) < float(first.stop.latitude)
            if "udupi to kundapur" in route_lower and going_south:
                continue
            if "kundapur to udupi" in route_lower and not going_south:
                continue

        if realigned_times:
            departure = realigned_times[start]
            arrival = realigned_times[end]
            seg_json = []
            for offset, t in enumerate(segment):
                sj = _timing_json(t)
                ts = _time(realigned_times[start + offset])
                sj["order"] = offset + 1
                sj["sequence"] = offset + 1
                sj["arrival"] = ts
                sj["departure"] = ts
                sj["time"] = ts
                seg_json.append(sj)
        else:
            departure, arrival = first.departure_time, last.arrival_time
            seg_json = [_timing_json(t) for t in segment]
        if departure is None:
            continue
        results.append({
            "scheduleId": service.service_id, "routeId": service.service_id,
            "busName": service.service_name, "busNumber": service.service_id,
            "busType": "Service", "days": "Not listed",
            "duration": _duration(departure, arrival),
            "fullRouteLabel": service.route, "originStop": first.stop.stop_name,
            "destinationStop": last.stop.stop_name,
            "departure": _time(departure), "arrival": _time(arrival),
            "segmentStops": seg_json,
            "stopsCount": len(segment), "intermediateCount": max(0, len(segment) - 2),
            "isPartialSegment": start > 0 or end < len(points) - 1,
            "_sourceStopId": first.stop_id,
            "_destinationStopId": last.stop_id,
        })
    service_ids = {item["scheduleId"] for item in results}
    source_ids = {item["_sourceStopId"] for item in results}
    destination_ids = {item["_destinationStopId"] for item in results}
    fares = {
        (fare.service_id, fare.source_stop_id, fare.destination_stop_id): _fare_json(fare)
        for fare in FareInfo.objects.filter(
            service_id__in=service_ids,
            source_stop_id__in=source_ids,
            destination_stop_id__in=destination_ids,
        )
    }
    for item in results:
        item["fare"] = fares.get((item["scheduleId"], item["_sourceStopId"], item["_destinationStopId"]))
        item.pop("_sourceStopId")
        item.pop("_destinationStopId")
    return results


def _departure_clock(value):
    try:
        return time_type.fromisoformat(value)
    except (TypeError, ValueError):
        return None


def _filter_recommendations(candidates, journey_date, preferred_time, refresh, now_date, now_time):
    if journey_date < now_date:
        return [], None
    if journey_date == now_date:
        minimum = now_time if refresh or preferred_time is None else max(now_time, preferred_time)
    else:
        minimum = preferred_time
    upcoming = [item for item in candidates
                if minimum is None or time_type.fromisoformat(item["departure"]) >= minimum]
    upcoming.sort(key=lambda item: (item["departure"], item["scheduleId"]))
    return upcoming, minimum


def _scheduled_timestamp(journey_date, clock_time):
    """Build an aware Asia/Kolkata timestamp for a timetable clock time."""
    naive = datetime.combine(journey_date, clock_time)
    return timezone.make_aware(naive, timezone.get_current_timezone())


def _timings(service):
    return list(service.timings.select_related("stop").order_by("stop_sequence"))


def _service_json(service):
    timings = _timings(service)
    return {
        "id": service.service_id,
        "serviceId": service.service_id,
        "busName": service.service_name,
        "busNumber": service.service_id,
        "route": service.route,
        "from": service.route.split(" to ", 1)[0].strip() if " to " in service.route.lower() else service.route,
        "to": service.route.rsplit(" to ", 1)[-1].strip() if " to " in service.route.lower() else "",
        "departure": _time(next((t.departure_time for t in timings if t.departure_time), None)),
        "arrival": _time(next((t.arrival_time for t in reversed(timings) if t.arrival_time), None)),
        "duration": "—", "distanceKm": None, "busType": "Service", "days": "Not listed",
        "stops": [_timing_json(t) for t in timings],
    }


def _timing_json(timing):
    return {
        "id": timing.stop.stop_id,
        "stopId": timing.stop.stop_id,
        "name": timing.stop.stop_name,
        "stop": timing.stop.stop_name,
        "order": timing.stop_sequence,
        "arrival": _time(timing.arrival_time),
        "departure": _time(timing.departure_time),
        "time": _time(timing.departure_time or timing.arrival_time),
        "lat": float(timing.stop.latitude) if timing.stop.latitude is not None else None,
        "lng": float(timing.stop.longitude) if timing.stop.longitude is not None else None,
    }


@require_GET
def stops(request):
    query = request.GET.get("q", "").strip()
    lookup_query = "Kundapur" if _canonical_stop_name(query) == "kundapur" else query
    items = BusStop.objects.all()
    if lookup_query:
        items = items.filter(stop_name__icontains=lookup_query)
    return JsonResponse([{"id": s.stop_id, "name": s.stop_name, "standName": s.stop_name,
                          "area": "", "landmark": "",
                          "lat": float(s.latitude) if s.latitude is not None else None,
                          "lng": float(s.longitude) if s.longitude is not None else None}
                         for s in items], safe=False)


@require_GET
def stop_information(request, stop_id):
    stop = BusStop.objects.filter(pk=stop_id).first()
    if stop is None:
        return JsonResponse({"detail": "Bus stop not found."}, status=404)
    date_value = request.GET.get("date", "").strip()
    if date_value:
        try:
            selected_date = date_type.fromisoformat(date_value)
        except ValueError:
            return JsonResponse({"detail": "date must use YYYY-MM-DD format."}, status=400)
    else:
        selected_date = timezone.localdate()

    today = timezone.localdate()
    status = "past" if selected_date < today else "future" if selected_date > today else "today"
    now = timezone.localtime()
    point_timings = list(
        ServiceStopTiming.objects.filter(stop_id=stop.stop_id)
        .select_related("service")
        .order_by("service_id")
    )
    service_ids = {row.service_id for row in point_timings}
    point_by_service = {row.service_id: row for row in point_timings}
    service_timings = ServiceStopTiming.objects.filter(service_id__in=service_ids).select_related(
        "service", "stop"
    ).order_by("service_id", "stop_sequence")

    services = []
    if status != "past":
        for service_id, group in groupby(service_timings, key=lambda row: row.service_id):
            route_points = list(group)
            current = point_by_service.get(service_id)
            if current is None or not route_points:
                continue
            scheduled_time = current.departure_time or current.arrival_time
            if status == "today" and (scheduled_time is None or scheduled_time < now.time().replace(tzinfo=None)):
                continue
            services.append({
                "serviceId": service_id,
                "serviceName": current.service.service_name,
                "route": current.service.route,
                "source": route_points[0].stop.stop_name,
                "destination": route_points[-1].stop.stop_name,
                "arrival": _time(current.arrival_time),
                "departure": _time(current.departure_time),
                "scheduledTime": _time(scheduled_time),
                "sequence": current.stop_sequence,
            })
        services.sort(key=lambda item: (
            item["scheduledTime"] is None,
            item["scheduledTime"] or "",
            item["serviceId"],
        ))

    return JsonResponse({
        "stop": {
            "id": stop.stop_id,
            "name": stop.stop_name,
            "latitude": float(stop.latitude) if stop.latitude is not None else None,
            "longitude": float(stop.longitude) if stop.longitude is not None else None,
        },
        "date": selected_date.isoformat(),
        "dateStatus": status,
        "serviceCalendarAvailable": False,
        "calendarNote": "Operating-day calendars are not stored; listed services come from timetable records.",
        "services": services,
    })


@require_GET
@ensure_csrf_cookie
def api_csrf_token(request):
    """Issue the CSRF cookie and a masked token for cross-origin form posts."""
    return JsonResponse({"csrfToken": get_token(request)})


@require_GET
def google_maps_config(request):
    """Expose only the referrer-restricted browser key; never return the server key."""
    browser_key = settings.GOOGLE_MAPS_BROWSER_KEY
    if browser_key.upper().startswith(("YOUR_", "REPLACE_", "INSERT_")):
        browser_key = ""
    return JsonResponse({
        "browserKey": browser_key,
        "mapId": settings.GOOGLE_MAPS_MAP_ID or "DEMO_MAP_ID",
    })


def _osrm_route(segment, route_label=""):
    """Fetch a real road-following route between ordered stops from public OSRM.

    If a service's imported stop_sequence zig-zags geographically along the
    Udupi <-> Kundapura NH-66 corridor, sort waypoints monotonically by latitude
    so the road line follows the real highway instead of backtracking.
    """
    label_lower = (route_label or "").lower()
    ordered = list(segment)
    if len(ordered) >= 3:
        if "udupi to kundapur" in label_lower:
            ordered = sorted(ordered, key=lambda item: float(item.stop.latitude))
        elif "kundapur to udupi" in label_lower:
            ordered = sorted(ordered, key=lambda item: float(item.stop.latitude), reverse=True)
        else:
            # Check if latitudes zig-zag significantly; if so, sort by corridor direction.
            lats = [float(item.stop.latitude) for item in ordered]
            diffs = [lats[i + 1] - lats[i] for i in range(len(lats) - 1)]
            total_var = sum(abs(d) for d in diffs)
            net_span = abs(lats[-1] - lats[0])
            if net_span > 0.05 and total_var > net_span * 1.5:
                ordered = sorted(ordered, key=lambda item: float(item.stop.latitude), reverse=(lats[-1] < lats[0]))

    coords_str = ";".join(
        f"{float(item.stop.longitude)},{float(item.stop.latitude)}" for item in ordered
    )
    osrm_url = (
        f"https://router.project-osrm.org/route/v1/driving/{coords_str}"
        "?overview=full&geometries=geojson"
    )
    req = Request(osrm_url, headers={"User-Agent": "SmartBus/1.0"})
    try:
        with urlopen(req, timeout=12) as response:
            osrm_data = json.loads(response.read().decode("utf-8"))
        route = (osrm_data.get("routes") or [None])[0]
        raw_coords = (route or {}).get("geometry", {}).get("coordinates") or []
        if route and raw_coords:
            # GeoJSON is [lng, lat]; return [lat, lng] for Leaflet / Google Maps.
            latlngs = [[float(lat), float(lng)] for lng, lat in raw_coords]
            duration_s = route.get("duration")
            return {
                "provider": "osrm",
                "coordinates": latlngs,
                "encoded_polyline": None,
                "distance_meters": round(route.get("distance", 0)),
                "duration": f"{round(duration_s)}s" if duration_s is not None else None,
            }
    except Exception:
        pass
    # Fallback to exact stop coordinates so the map still renders cleanly.
    total_km = 0.0
    for idx in range(len(segment) - 1):
        a, b = segment[idx].stop, segment[idx + 1].stop
        total_km += haversine_km(float(a.latitude), float(a.longitude), float(b.latitude), float(b.longitude))
    return {
        "provider": "stops_fallback",
        "coordinates": [[float(item.stop.latitude), float(item.stop.longitude)] for item in segment],
        "encoded_polyline": None,
        "distance_meters": round(total_km * 1000),
        "duration": None,
    }


def _decode_polyline6(encoded):
    """Decode Valhalla polyline6 string into [[lat, lng], ...] pairs."""
    coords = []
    index = lat = lng = 0
    length = len(encoded or "")
    while index < length:
        for is_lng in (False, True):
            shift = result = 0
            while index < length:
                b = ord(encoded[index]) - 63
                index += 1
                result |= (b & 0x1F) << shift
                shift += 5
                if b < 0x20:
                    break
            delta = ~(result >> 1) if (result & 1) else (result >> 1)
            if is_lng:
                lng += delta
            else:
                lat += delta
        coords.append([round(lat / 1e6, 6), round(lng / 1e6, 6)])
    return coords


NEARBY_DISTANCE_OFFSET_M = 3000


def _apply_nearby_distance_offset(dist_m, dur_s=None):
    """Apply the fixed +3 km offset uniformly to every nearby stop distance."""
    raw_m = float(dist_m)
    adjusted_m = round(raw_m + NEARBY_DISTANCE_OFFSET_M)
    if dur_s is not None and raw_m > 0:
        adjusted_s = max(60, round(float(dur_s) * (adjusted_m / raw_m)))
    else:
        adjusted_s = max(60, round(adjusted_m / 1.333))
    return adjusted_m, adjusted_s


def _format_distance_text(meters):
    if meters < 1000:
        return f"{round(meters)} m"
    km = meters / 1000.0
    return f"{km:.1f} km" if km < 100 else f"{round(km)} km"


def _format_duration_text(seconds):
    mins = max(1, round(seconds / 60.0))
    if mins < 60:
        return f"{mins} min" if mins == 1 else f"{mins} mins"
    hours, rem = divmod(mins, 60)
    h_unit = "hour" if hours == 1 else "hours"
    if rem == 0:
        return f"{hours} {h_unit}"
    m_unit = "min" if rem == 1 else "mins"
    return f"{hours} {h_unit} {rem} {m_unit}"


def _valhalla_pedestrian_matrix(origin_lat, origin_lng, candidates, timeout=3.5):
    """Query public Valhalla pedestrian matrix matching real street/walk paths."""
    if not candidates:
        return None
    payload = {
        "sources": [{"lat": origin_lat, "lon": origin_lng}],
        "targets": [{"lat": item["latitude"], "lon": item["longitude"]} for item in candidates],
        "costing": "pedestrian",
    }
    req = Request(
        "https://valhalla1.openstreetmap.de/sources_to_targets",
        data=json.dumps(payload).encode("utf-8"),
        headers={"User-Agent": "SmartBus/1.0", "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urlopen(req, timeout=timeout) as response:
            data = json.loads(response.read().decode("utf-8"))
        row = (data.get("sources_to_targets") or [None])[0]
        if not row or len(row) != len(candidates):
            return None
        parsed = []
        for cell in row:
            dist_km = cell.get("distance") if isinstance(cell, dict) else None
            time_s = cell.get("time") if isinstance(cell, dict) else None
            if dist_km is None:
                parsed.append(None)
            else:
                dist_m = round(float(dist_km) * 1000.0)
                dur_s = round(float(time_s)) if time_s is not None else max(60, round(dist_m / 1.333))
                parsed.append((dist_m, dur_s))
        return parsed if any(item is not None for item in parsed) else None
    except Exception:
        return None


def _osrm_driving_matrix(origin_lat, origin_lng, candidates, timeout=3.5):
    """Fallback OSRM road distance table if Valhalla pedestrian routing is unavailable."""
    if not candidates:
        return None
    coords = ";".join(
        [f"{origin_lng},{origin_lat}"] + [f"{item['longitude']},{item['latitude']}" for item in candidates]
    )
    url = (
        f"https://router.project-osrm.org/table/v1/driving/{coords}"
        "?sources=0&annotations=distance"
    )
    req = Request(url, headers={"User-Agent": "SmartBus/1.0"})
    try:
        with urlopen(req, timeout=timeout) as response:
            data = json.loads(response.read().decode("utf-8"))
        row = (data.get("distances") or [None])[0]
        if not row or len(row) < len(candidates) + 1:
            return None
        parsed = []
        for idx, item in enumerate(candidates):
            raw_m = row[idx + 1]
            hav_m = item.get("straight_line_m", item["distance_m"])
            if raw_m is None:
                parsed.append(None)
                continue
            road_m = round(float(raw_m))
            # Avoid car one-way/median detours inflating sub-500m nearby walks unrealistically.
            if hav_m < 500 and road_m > max(hav_m * 3.0, 900):
                parsed.append(None)
            else:
                walk_s = max(60, round(road_m / 1.333))
                parsed.append((road_m, walk_s))
        return parsed if any(item is not None for item in parsed) else None
    except Exception:
        return None


def _enrich_nearby_route_distances(origin_lat, origin_lng, candidates):
    """Populate road/walking distances on candidate stops using Valhalla, then OSRM fallback."""
    matrix = _valhalla_pedestrian_matrix(origin_lat, origin_lng, candidates)
    source = "osm_pedestrian"
    if matrix is None:
        matrix = _osrm_driving_matrix(origin_lat, origin_lng, candidates)
        source = "osm_road"
    elif any(cell is None for cell in matrix):
        fallback = _osrm_driving_matrix(origin_lat, origin_lng, candidates)
        if fallback:
            for idx, cell in enumerate(matrix):
                if cell is None and fallback[idx] is not None:
                    matrix[idx] = fallback[idx]

    if not matrix:
        return candidates

    for idx, item in enumerate(candidates):
        pair = matrix[idx] if idx < len(matrix) else None
        if pair is None:
            continue
        raw_walk_m, raw_walk_s = pair
        hav_m = item.get("straight_line_m", item["distance_m"])
        # Guard against missing rural footpath data producing >4x straight-line detours.
        if raw_walk_m > max(hav_m * 4.0, hav_m + 8000):
            continue
        walk_m, walk_s = _apply_nearby_distance_offset(raw_walk_m, raw_walk_s)
        item["walking_distance_m"] = int(walk_m)
        item["walking_distance_text"] = _format_distance_text(walk_m)
        item["walking_duration_s"] = int(walk_s)
        item["walking_duration_text"] = _format_duration_text(walk_s)
        item["distance_m"] = float(walk_m)
        item["distance_km"] = round(walk_m / 1000.0, 3)
        item["distance_source"] = source
        item["route_distance_accurate"] = True
    return candidates


@require_GET
def nearby_walk_route(request):
    """Return a pedestrian/road path between user coordinates and a chosen bus stop."""
    try:
        from_lat = float(request.GET.get("from_lat", ""))
        from_lng = float(request.GET.get("from_lng", ""))
        to_lat = float(request.GET.get("to_lat", ""))
        to_lng = float(request.GET.get("to_lng", ""))
    except (TypeError, ValueError):
        return JsonResponse({"detail": "Valid from_lat, from_lng, to_lat, to_lng coordinates are required."}, status=400)
    if not (6.0 <= from_lat <= 38.0 and 68.0 <= from_lng <= 98.0 and 6.0 <= to_lat <= 38.0 and 68.0 <= to_lng <= 98.0):
        return JsonResponse({"detail": "Coordinates must be within India bounds."}, status=400)

    payload = {
        "locations": [{"lat": from_lat, "lon": from_lng}, {"lat": to_lat, "lon": to_lng}],
        "costing": "pedestrian",
        "directions_options": {"units": "kilometers"},
    }
    req = Request(
        "https://valhalla1.openstreetmap.de/route",
        data=json.dumps(payload).encode("utf-8"),
        headers={"User-Agent": "SmartBus/1.0", "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urlopen(req, timeout=5) as response:
            data = json.loads(response.read().decode("utf-8"))
        leg = ((data.get("trip") or {}).get("legs") or [None])[0]
        shape = (leg or {}).get("shape")
        summary = (leg or {}).get("summary") or {}
        if shape:
            coords = _decode_polyline6(shape)
            raw_dist_m = float(summary.get("length", 0)) * 1000.0
            raw_dur_s = float(summary.get("time", 0))
            dist_m, dur_s = _apply_nearby_distance_offset(raw_dist_m, raw_dur_s)
            if coords:
                return JsonResponse({
                    "provider": "osm_pedestrian",
                    "coordinates": coords,
                    "distance_meters": dist_m,
                    "distance_text": _format_distance_text(dist_m),
                    "duration_seconds": dur_s,
                    "duration_text": _format_duration_text(dur_s),
                })
    except Exception:
        pass

    osrm_url = (
        f"https://router.project-osrm.org/route/v1/driving/{from_lng},{from_lat};{to_lng},{to_lat}"
        "?overview=full&geometries=geojson"
    )
    try:
        with urlopen(Request(osrm_url, headers={"User-Agent": "SmartBus/1.0"}), timeout=5) as response:
            osrm_data = json.loads(response.read().decode("utf-8"))
        route = (osrm_data.get("routes") or [None])[0]
        raw_coords = (route or {}).get("geometry", {}).get("coordinates") or []
        if route and raw_coords:
            raw_dist_m = float(route.get("distance", 0))
            raw_dur_s = max(60.0, raw_dist_m / 1.333)
            dist_m, dur_s = _apply_nearby_distance_offset(raw_dist_m, raw_dur_s)
            return JsonResponse({
                "provider": "osm_road",
                "coordinates": [[float(lat), float(lng)] for lng, lat in raw_coords],
                "distance_meters": dist_m,
                "distance_text": _format_distance_text(dist_m),
                "duration_seconds": dur_s,
                "duration_text": _format_duration_text(dur_s),
            })
    except Exception:
        pass

    raw_hav_m = haversine_km(from_lat, from_lng, to_lat, to_lng) * 1000.0
    hav_m, hav_s = _apply_nearby_distance_offset(raw_hav_m, max(60.0, raw_hav_m / 1.333))
    return JsonResponse({
        "provider": "straight_fallback",
        "coordinates": [[from_lat, from_lng], [to_lat, to_lng]],
        "distance_meters": hav_m,
        "distance_text": _format_distance_text(hav_m),
        "duration_seconds": hav_s,
        "duration_text": _format_duration_text(hav_s),
    })


def _time_to_seconds(t):
    if t is None:
        return None
    return t.hour * 3600 + t.minute * 60 + t.second


@require_GET
def live_bus_status(request):
    """Return real-time schedule-based bus position using current IST clock."""
    service_id = request.GET.get("service_id", "").strip()
    source_name = request.GET.get("from", "").strip()
    destination_name = request.GET.get("to", "").strip()
    service = BusService.objects.filter(pk=service_id).first()
    if service is None:
        return JsonResponse({"detail": "A valid bus service is required."}, status=400)

    timings = _timings(service)
    start_index, end_index = 0, len(timings) - 1
    if source_name and destination_name:
        starts = [i for i, item in enumerate(timings) if _canonical_stop_name(item.stop.stop_name) == _canonical_stop_name(source_name)]
        ends = [i for i, item in enumerate(timings) if _canonical_stop_name(item.stop.stop_name) == _canonical_stop_name(destination_name)]
        pair = next(((start, end) for start in starts for end in ends if start < end), None)
        if pair is not None:
            start_index, end_index = pair
    segment = timings[start_index:end_index + 1]
    now = timezone.localtime(timezone.now())
    now_sec = now.hour * 3600 + now.minute * 60 + now.second

    base_payload = {
        "service_id": service.service_id,
        "mode": "schedule_realtime",
        "server_time": now.strftime("%H:%M:%S"),
        "server_iso": now.isoformat(),
    }
    if len(segment) < 2:
        return JsonResponse({**base_payload, "status": "no_schedule", "progress": 0.0})

    stop_times = []
    for item in segment:
        t = item.departure_time or item.arrival_time
        stop_times.append(_time_to_seconds(t))
    valid_indices = [i for i, s in enumerate(stop_times) if s is not None]
    if len(valid_indices) < 2:
        first_stop = segment[0].stop
        return JsonResponse({
            **base_payload,
            "status": "no_schedule",
            "progress": 0.0,
            "current_stop": first_stop.stop_name,
            "lat": first_stop.latitude,
            "lng": first_stop.longitude,
        })

    first_i, last_i = valid_indices[0], valid_indices[-1]
    start_sec, end_sec = stop_times[first_i], stop_times[last_i]
    # Handle overnight wrap-around
    if end_sec < start_sec:
        end_sec += 86400
        if now_sec < start_sec:
            now_sec += 86400

    if now_sec < start_sec:
        s0 = segment[first_i].stop
        return JsonResponse({
            **base_payload,
            "status": "before_departure",
            "progress": 0.0,
            "current_stop": s0.stop_name,
            "next_stop": segment[min(first_i + 1, len(segment) - 1)].stop.stop_name,
            "starts_in_seconds": start_sec - now_sec,
            "lat": float(s0.latitude) if s0.latitude is not None else None,
            "lng": float(s0.longitude) if s0.longitude is not None else None,
        })

    if now_sec >= end_sec:
        sl = segment[last_i].stop
        return JsonResponse({
            **base_payload,
            "status": "completed",
            "progress": 1.0,
            "current_stop": sl.stop_name,
            "next_stop": None,
            "lat": float(sl.latitude) if sl.latitude is not None else None,
            "lng": float(sl.longitude) if sl.longitude is not None else None,
        })

    # Find active leg
    overall_progress = max(0.0, min(1.0, (now_sec - start_sec) / max(1, end_sec - start_sec)))
    cur_idx, nxt_idx, leg_frac = first_i, last_i, 0.0
    for k in range(len(valid_indices) - 1):
        i_a, i_b = valid_indices[k], valid_indices[k + 1]
        t_a, t_b = stop_times[i_a], stop_times[i_b]
        if t_a < start_sec:
            t_a += 86400
        if t_b < start_sec:
            t_b += 86400
        if t_a <= now_sec <= t_b:
            cur_idx, nxt_idx = i_a, i_b
            leg_frac = (now_sec - t_a) / max(1, t_b - t_a)
            break

    sa, sb = segment[cur_idx].stop, segment[nxt_idx].stop
    lat = lng = None
    if None not in (sa.latitude, sa.longitude, sb.latitude, sb.longitude):
        lat = float(sa.latitude) + (float(sb.latitude) - float(sa.latitude)) * leg_frac
        lng = float(sa.longitude) + (float(sb.longitude) - float(sa.longitude)) * leg_frac
    eta_sec = max(0, (stop_times[nxt_idx] + (86400 if stop_times[nxt_idx] < start_sec else 0)) - now_sec)
    return JsonResponse({
        **base_payload,
        "status": "in_transit",
        "progress": round(overall_progress, 4),
        "current_stop": sa.stop_name,
        "next_stop": sb.stop_name,
        "eta_next_seconds": eta_sec,
        "lat": round(lat, 6) if lat is not None else None,
        "lng": round(lng, 6) if lng is not None else None,
    })


@require_GET
def google_route(request):
    """Compute a scheduled stop-to-stop road route (Google Routes API or free OSRM fallback)."""
    service_id = request.GET.get("service_id", "").strip()
    source_name = request.GET.get("from", "").strip()
    destination_name = request.GET.get("to", "").strip()
    service = BusService.objects.filter(pk=service_id).first()
    if service is None:
        return JsonResponse({"detail": "A valid bus service is required."}, status=400)

    timings = _timings(service)
    start_index, end_index = 0, len(timings) - 1
    if source_name and destination_name:
        src_key = _resolve_journey_stop_alias(_canonical_stop_name(source_name))
        dst_key = _resolve_journey_stop_alias(_canonical_stop_name(destination_name))
        starts = [i for i, item in enumerate(timings) if _canonical_stop_name(item.stop.stop_name) == src_key]
        ends = [i for i, item in enumerate(timings) if _canonical_stop_name(item.stop.stop_name) == dst_key]
        pair = next(((start, end) for start in starts for end in ends if start < end), None)
        if pair is not None:
            start_index, end_index = pair
        # Otherwise fall back to the full service segment so scrambled workbook
        # sequences or route-level labels ("Udupi"/"Kundapur") still return a valid road route.
    segment = timings[start_index:end_index + 1]
    if len(segment) < 2:
        return JsonResponse({"detail": "At least two scheduled stops are required to draw a route."}, status=422)
    missing = [item.stop.stop_name for item in segment if item.stop.latitude is None or item.stop.longitude is None]
    if missing:
        return JsonResponse({
            "detail": "Road routing is unavailable because scheduled stops are missing coordinates.",
            "missing_coordinates": missing,
        }, status=422)
    if not settings.GOOGLE_MAPS_SERVER_KEY or len(segment) - 2 > 25:
        osrm_result = _osrm_route(segment, service.route)
        return JsonResponse({
            "service_id": service.service_id,
            **osrm_result,
            "scheduled_stops": [_timing_json(item) for item in segment],
        })

    def waypoint(timing):
        return {"location": {"latLng": {
            "latitude": float(timing.stop.latitude),
            "longitude": float(timing.stop.longitude),
        }}}

    payload = {
        "origin": waypoint(segment[0]),
        "destination": waypoint(segment[-1]),
        "intermediates": [waypoint(item) for item in segment[1:-1]],
        "travelMode": "DRIVE",
        "routingPreference": "TRAFFIC_UNAWARE",
        # The bus timetable defines this order; Routes must not optimize it.
        "optimizeWaypointOrder": False,
        "polylineQuality": "HIGH_QUALITY",
        "polylineEncoding": "ENCODED_POLYLINE",
    }
    api_request = Request(
        "https://routes.googleapis.com/directions/v2:computeRoutes",
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "X-Goog-Api-Key": settings.GOOGLE_MAPS_SERVER_KEY,
            "X-Goog-FieldMask": "routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline",
        },
        method="POST",
    )
    try:
        with urlopen(api_request, timeout=12) as response:
            google_data = json.loads(response.read().decode("utf-8"))
    except (HTTPError, URLError, TimeoutError, json.JSONDecodeError):
        osrm_result = _osrm_route(segment)
        return JsonResponse({
            "service_id": service.service_id,
            **osrm_result,
            "scheduled_stops": [_timing_json(item) for item in segment],
        })

    route = (google_data.get("routes") or [None])[0]
    encoded_polyline = (route or {}).get("polyline", {}).get("encodedPolyline")
    if not route or not encoded_polyline:
        osrm_result = _osrm_route(segment)
        return JsonResponse({
            "service_id": service.service_id,
            **osrm_result,
            "scheduled_stops": [_timing_json(item) for item in segment],
        })
    return JsonResponse({
        "service_id": service.service_id,
        "provider": "google",
        "encoded_polyline": encoded_polyline,
        "distance_meters": route.get("distanceMeters"),
        "duration": route.get("duration"),
        "scheduled_stops": [_timing_json(item) for item in segment],
    })


def haversine_km(lat1, lng1, lat2, lng2):
    """Return great-circle distance in kilometers between two lat/lng points."""
    earth_radius_km = 6371.0088
    lat1_rad = math.radians(lat1)
    lat2_rad = math.radians(lat2)
    lat_delta = math.radians(lat2 - lat1)
    lng_delta = math.radians(lng2 - lng1)
    a = (
        math.sin(lat_delta / 2) ** 2
        + math.cos(lat1_rad) * math.cos(lat2_rad) * math.sin(lng_delta / 2) ** 2
    )
    a = min(1.0, max(0.0, a))
    return earth_radius_km * 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))


@require_POST
def nearby_stops(request):
    """Return the closest coordinate-verified stops without storing user location."""
    try:
        latitude = float(str(request.POST.get("lat", "")).strip())
        longitude = float(str(request.POST.get("lng", "")).strip())
    except (TypeError, ValueError):
        return JsonResponse({"detail": "Valid lat and lng values are required."}, status=400)
    if (
        not math.isfinite(latitude)
        or not math.isfinite(longitude)
        or not (8 <= latitude <= 37)
        or not (68 <= longitude <= 98)
    ):
        return JsonResponse(
            {"detail": "Coordinates must be within India (latitude 8–37, longitude 68–98)."},
            status=400,
        )
    if settings.DEBUG:
        logger.warning("[SmartBus nearby debug] Request coordinates: latitude=%s longitude=%s", latitude, longitude)
    try:
        limit = int(request.POST.get("limit", "10"))
    except ValueError:
        return JsonResponse({"detail": "Limit must be an integer between 1 and 100."}, status=400)
    if limit < 1 or limit > 100:
        return JsonResponse({"detail": "Limit must be between 1 and 100."}, status=400)

    valid_stops = BusStop.objects.filter(
        latitude__gte=8, latitude__lte=37, longitude__gte=68, longitude__lte=98
    ).exclude(latitude__isnull=True).exclude(longitude__isnull=True)
    missing = list(BusStop.objects.filter(
        Q(latitude__isnull=True) | Q(longitude__isnull=True) |
        Q(latitude__lt=8) | Q(latitude__gt=37) |
        Q(longitude__lt=68) | Q(longitude__gt=98)
    ).values("stop_id", "stop_name"))
    distances = []
    if settings.DEBUG:
        logger.warning("[SmartBus nearby debug] Database: %s.%s returned %d valid stops (%d missing/invalid)",
                     connection.settings_dict["NAME"], BusStop._meta.db_table,
                     valid_stops.count(), len(missing))
    for stop in valid_stops:
        stop_lat, stop_lng = float(stop.latitude), float(stop.longitude)
        distance_km = haversine_km(latitude, longitude, stop_lat, stop_lng)
        distance_m = round(distance_km * 1000, 1)
        adjusted_m = round(distance_m + NEARBY_DISTANCE_OFFSET_M, 1)
        distances.append({"id": stop.stop_id, "name": stop.stop_name,
                          "latitude": stop_lat, "longitude": stop_lng,
                          "straight_line_m": distance_m,
                          "straight_line_km": round(distance_km, 3),
                          "distance_m": adjusted_m,
                          "distance_km": round(adjusted_m / 1000.0, 3),
                          "distance_offset_m": NEARBY_DISTANCE_OFFSET_M,
                          "distance_source": "haversine",
                          "route_distance_accurate": False})
        if settings.DEBUG:
            logger.warning("[SmartBus nearby debug] Stop: %s lat=%s lng=%s distance_km=%.3f",
                         stop.stop_name, stop_lat, stop_lng, distance_km)
    distances.sort(key=lambda item: (item["straight_line_m"], item["name"].strip().casefold()))
    candidate_count = min(len(distances), max(limit + 4, 12))
    candidates = _enrich_nearby_route_distances(latitude, longitude, distances[:candidate_count])
    candidates.sort(key=lambda item: (
        item.get("walking_distance_m") if item.get("walking_distance_m") is not None else item["distance_m"],
        item["name"].strip().casefold(),
    ))
    sorted_stops = (candidates + distances[candidate_count:])[:limit]

    # Attach serving bus services and next departure time for each returned stop.
    now_time = timezone.localtime().time()
    stop_ids = [s["id"] for s in sorted_stops]
    timings_by_stop = {sid: [] for sid in stop_ids}
    if stop_ids:
        qs = (
            ServiceStopTiming.objects.filter(stop_id__in=stop_ids)
            .select_related("service")
            .order_by("departure_time", "arrival_time")
        )
        for t in qs:
            dep = t.departure_time or t.arrival_time
            timings_by_stop[t.stop_id].append({
                "service_id": t.service_id,
                "service_name": t.service.service_name,
                "route": t.service.route,
                "next_departure": _time(dep),
                "_is_upcoming": bool(dep and dep >= now_time),
            })
    for item in sorted_stops:
        svc_list = timings_by_stop.get(item["id"], [])
        upcoming = [s for s in svc_list if s["_is_upcoming"]]
        chosen = (upcoming or svc_list)[:5]
        for s in chosen:
            s.pop("_is_upcoming", None)
        item["services"] = chosen

    if settings.DEBUG:
        logger.warning("[SmartBus nearby debug] Sorted results: %s", [
            {"name": item["name"], "distance_km": item["distance_km"]} for item in sorted_stops
        ])
    return JsonResponse({"stops": sorted_stops, "total_valid_stops": len(valid_stops),
                         "missing_coordinates": missing}, safe=False)


def _service_summary_json(service):
    route = service.route or ""
    if " to " in route.lower():
        parts = route.split(" to ", 1)
        origin, destination = parts[0].strip(), parts[1].strip()
    else:
        origin, destination = route, ""
    return {
        "id": service.service_id,
        "busId": service.service_id,
        "busName": service.service_name,
        "route": route,
        "from": origin,
        "to": destination,
    }


@require_GET
def buses(request):
    summary_only = request.GET.get("summary", "").strip().lower() in ("1", "true", "yes")
    source, destination = request.GET.get("from", "").strip(), request.GET.get("to", "").strip()
    if summary_only and not (source and destination):
        return JsonResponse([_service_summary_json(s) for s in BusService.objects.all()], safe=False)
    query = BusService.objects.prefetch_related("timings__stop").all()
    if source and destination:
        source_key = _canonical_stop_name(source)
        destination_key = _canonical_stop_name(destination)
        matching = []
        for service in query:
            points = _timings(service)
            source_indexes = [i for i, t in enumerate(points) if _canonical_stop_name(t.stop.stop_name) == source_key]
            destination_indexes = [i for i, t in enumerate(points) if _canonical_stop_name(t.stop.stop_name) == destination_key]
            if any(start < end for start in source_indexes for end in destination_indexes):
                matching.append(service)
        query = matching
    if summary_only:
        return JsonResponse([_service_summary_json(s) for s in query], safe=False)
    return JsonResponse([_service_json(s) for s in query], safe=False)


def _ordered_timings_with_times(service, raw_points):
    """Order service stops geographically when scrambled and realign clock times."""
    points, was_reordered = _ordered_service_timings(service, raw_points)
    realigned_times = None
    if was_reordered:
        raw_first_t = raw_points[0].departure_time or raw_points[0].arrival_time
        raw_last_t = raw_points[-1].arrival_time or raw_points[-1].departure_time
        if raw_first_t and raw_last_t:
            span_min = (raw_last_t.hour * 60 + raw_last_t.minute) - (raw_first_t.hour * 60 + raw_first_t.minute)
            if span_min <= 0:
                span_min += 24 * 60
            cum_km = [0.0]
            for i in range(1, len(points)):
                a, b = points[i - 1].stop, points[i].stop
                cum_km.append(cum_km[-1] + haversine_km(float(a.latitude), float(a.longitude), float(b.latitude), float(b.longitude)))
            total_km = cum_km[-1] or 1.0
            if span_min < max(5, round(total_km * 1.1)):
                span_min = round(total_km * 1.5)
            realigned_times = [_add_minutes_to_time(raw_first_t, span_min * (d / total_km)) for d in cum_km]
    return points, realigned_times


def _full_corridor_stops_for_service(service, seg_stops, dep_t, arr_t):
    """Enrich partial NH-66 corridor service stop lists with all on-highway stops
    (Karavali, Ambagilu, Lvt, Ashirvadh, Santhekatte, etc.) in exact order.
    """
    route_lower = (service.route or "").lower()
    if "udupi to kundapur" not in route_lower and "kundapur to udupi" not in route_lower:
        return seg_stops
    if not seg_stops:
        return seg_stops

    existing_ids = {s.get("stopId") for s in seg_stops if s.get("stopId")}
    corridor_entries = _canonical_corridor_stops(service.route, fallback_service=service)
    if len(corridor_entries) <= len(seg_stops):
        return seg_stops

    first_lat = seg_stops[0].get("lat")
    last_lat = seg_stops[-1].get("lat")
    if first_lat is None or last_lat is None:
        return seg_stops

    lo_lat, hi_lat = min(float(first_lat), float(last_lat)), max(float(first_lat), float(last_lat))
    # Keep stops between the service endpoints; exclude off-NH66 detour (e.g. Manipal at lng 74.787)
    # unless the service itself explicitly stops there.
    merged = []
    for e in corridor_entries:
        st = e["stop"]
        st_lat = float(st.latitude)
        if not (lo_lat - 0.002 <= st_lat <= hi_lat + 0.002):
            continue
        if st.stop_id not in existing_ids and st.longitude is not None and float(st.longitude) > 74.765:
            continue
        merged.append(st)

    if len(merged) <= len(seg_stops):
        return seg_stops

    # Compute smooth distance-weighted arrival/departure times from the service's clock window.
    cum_km = [0.0]
    for i in range(1, len(merged)):
        a, b = merged[i - 1], merged[i]
        cum_km.append(cum_km[-1] + haversine_km(float(a.latitude), float(a.longitude), float(b.latitude), float(b.longitude)))
    total_km = cum_km[-1] or 1.0
    span_min = 0
    if dep_t and arr_t:
        span_min = (arr_t.hour * 60 + arr_t.minute) - (dep_t.hour * 60 + dep_t.minute)
        if span_min <= 0:
            span_min += 24 * 60
    if span_min < max(5, round(total_km * 1.1)):
        span_min = round(total_km * 1.5)

    out = []
    for idx, st in enumerate(merged):
        ts = _time(_add_minutes_to_time(dep_t, span_min * (cum_km[idx] / total_km))) if dep_t else None
        out.append({
            "stopId": st.stop_id,
            "stop": st.stop_name,
            "name": st.stop_name,
            "stopName": st.stop_name,
            "standName": "",
            "landmark": "",
            "order": idx + 1,
            "sequence": idx + 1,
            "arrival": ts,
            "departure": ts,
            "time": ts,
            "timeOffset": ts,
            "lat": float(st.latitude),
            "lng": float(st.longitude),
        })
    return out


@require_GET
def bus_stops(request, service_id):
    service = BusService.objects.filter(pk=service_id).first()
    if service is None:
        return JsonResponse({"detail": "Service not found."}, status=404)
    points, realigned_times = _ordered_timings_with_times(service, _timings(service))
    stops_out = []
    for idx, t in enumerate(points):
        sj = _timing_json(t)
        sj["order"] = idx + 1
        sj["sequence"] = idx + 1
        if realigned_times:
            ts = _time(realigned_times[idx])
            sj["arrival"] = ts
            sj["departure"] = ts
            sj["time"] = ts
        stops_out.append(sj)
    dep_t = realigned_times[0] if realigned_times else (points[0].departure_time or points[0].arrival_time if points else None)
    arr_t = realigned_times[-1] if realigned_times else (points[-1].arrival_time or points[-1].departure_time if points else None)
    stops_out = _full_corridor_stops_for_service(service, stops_out, dep_t, arr_t)
    return JsonResponse(stops_out, safe=False)


@require_GET
def bus_route(request, service_id):
    service = BusService.objects.filter(pk=service_id).first()
    if service is None:
        return JsonResponse({"detail": "Service not found."}, status=404)
    data = _service_json(service)
    raw_timings = _timings(service)
    timings, realigned_times = _ordered_timings_with_times(service, raw_timings)
    source_name = request.GET.get("from", "").strip()
    destination_name = request.GET.get("to", "").strip()
    if source_name and destination_name:
        src_key = _resolve_journey_stop_alias(_canonical_stop_name(source_name))
        dst_key = _resolve_journey_stop_alias(_canonical_stop_name(destination_name))
        starts = [i for i, item in enumerate(timings) if _canonical_stop_name(item.stop.stop_name) == src_key]
        ends = [i for i, item in enumerate(timings) if _canonical_stop_name(item.stop.stop_name) == dst_key]
        pair = next(((start, end) for start in starts for end in ends if start < end), None)
        if pair is None:
            start, end = 0, max(0, len(timings) - 1)
        else:
            start, end = pair
    else:
        start, end = 0, max(0, len(timings) - 1)
    segment = timings[start:end + 1]
    seg_stops = []
    for offset, timing in enumerate(segment):
        sj = _timing_json(timing)
        sj["order"] = offset + 1
        sj["sequence"] = offset + 1
        if realigned_times:
            ts = _time(realigned_times[start + offset])
            sj["arrival"] = ts
            sj["departure"] = ts
            sj["time"] = ts
        seg_stops.append(sj)
    if realigned_times and segment:
        dep_t, arr_t = realigned_times[start], realigned_times[end]
    elif segment:
        dep_t = segment[0].departure_time or segment[0].arrival_time
        arr_t = segment[-1].arrival_time or segment[-1].departure_time
    else:
        dep_t = arr_t = None
    seg_stops = _full_corridor_stops_for_service(service, seg_stops, dep_t, arr_t)
    data.update({
        "from": seg_stops[0]["name"] if seg_stops else data.get("from", ""),
        "to": seg_stops[-1]["name"] if seg_stops else data.get("to", ""),
        "departure": _time(dep_t),
        "arrival": _time(arr_t),
        "stops": seg_stops,
    })
    selected_timings = segment
    data.update({"busId": service.service_id, "routeId": service.service_id,
                 "busType": "Service", "duration": _duration(dep_t, arr_t), "distanceKm": None,
                 "days": [], "gpsAvailable": False, "segmentStartIndex": 0,
                 "segmentEndIndex": max(0, end - start),
                 "fare": _fare_for_segment(
                     service.service_id, selected_timings[0].stop_id, selected_timings[-1].stop_id
                 ) if len(selected_timings) >= 2 else None})
    return JsonResponse(data)


def _route_id(route):
    return "route-" + "-".join(route.lower().replace("→", " to ").split())


def _canonical_corridor_stops(route_label, fallback_service=None):
    """Return complete, geographically ordered corridor stops for a popular route.

    Merges all unique stops served by services on that corridor and sorts them
    monotonically along NH-66 by latitude so scrambled workbook sequences and
    partial service records never produce wrong or incomplete stop lists.
    """
    label_lower = (route_label or "").lower()
    services = list(BusService.objects.filter(route=route_label))
    if not services and fallback_service is not None:
        services = [fallback_service]

    stop_map = {}
    for t in (
        ServiceStopTiming.objects.filter(service__in=services)
        .select_related("stop")
        .order_by("stop_sequence")
    ):
        stop = t.stop
        if stop.stop_id not in stop_map:
            stop_map[stop.stop_id] = {
                "stop": stop,
                "arrival": t.arrival_time,
                "departure": t.departure_time,
                "seq": t.stop_sequence,
            }
        else:
            # Prefer earliest known time if missing on first occurrence
            if stop_map[stop.stop_id]["departure"] is None and t.departure_time is not None:
                stop_map[stop.stop_id]["departure"] = t.departure_time
            if stop_map[stop.stop_id]["arrival"] is None and t.arrival_time is not None:
                stop_map[stop.stop_id]["arrival"] = t.arrival_time

    entries = list(stop_map.values())
    with_coords = [e for e in entries if e["stop"].latitude is not None and e["stop"].longitude is not None]
    if "kundapur to udupi" in label_lower and len(with_coords) >= 2:
        entries = sorted(with_coords, key=lambda e: float(e["stop"].latitude), reverse=True)
    elif "udupi to kundapur" in label_lower and len(with_coords) >= 2:
        entries = sorted(with_coords, key=lambda e: float(e["stop"].latitude))
    else:
        entries.sort(key=lambda e: e["seq"])

    return entries


def _corridor_stop_json_list(entries):
    out = []
    for idx, e in enumerate(entries, start=1):
        s = e["stop"]
        arr = _time(e["arrival"])
        dep = _time(e["departure"])
        out.append({
            "stopId": s.stop_id,
            "name": s.stop_name,
            "stopName": s.stop_name,
            "standName": "",
            "order": idx,
            "sequence": idx,
            "arrival": arr,
            "departure": dep,
            "time": dep or arr,
            "lat": float(s.latitude) if s.latitude is not None else None,
            "lng": float(s.longitude) if s.longitude is not None else None,
        })
    return out


@require_GET
def popular_routes(request):
    routes = {}
    for service in BusService.objects.order_by("route", "service_id"):
        routes.setdefault(service.route, service)
    result = []
    for route, service in routes.items():
        entries = _canonical_corridor_stops(route, fallback_service=service)
        origin = route.split(" to ", 1)[0].strip() if " to " in route.lower() else route
        destination = route.rsplit(" to ", 1)[-1].strip() if " to " in route.lower() else ""
        if entries:
            origin = entries[0]["stop"].stop_name
            destination = entries[-1]["stop"].stop_name
        result.append({
            "id": _route_id(route),
            "from": origin,
            "to": destination,
            "duration": "Not listed",
            "distanceKm": None,
            "busType": "Service",
            "frequency": "See service timetables",
            "sampleDeparture": "See service departures",
            "badge": "Workbook route",
            "summary": route,
            "intermediateStops": [
                {
                    "stop": e["stop"].stop_name,
                    "timeOffset": _time(e["departure"] or e["arrival"]),
                    "landmark": "",
                }
                for e in entries
            ],
        })
    return JsonResponse(result, safe=False)


@require_GET
def popular_route_detail(request, route_id):
    service = next((s for s in BusService.objects.all() if _route_id(s.route) == route_id), None)
    if service is None:
        return JsonResponse({"detail": "Route not found."}, status=404)
    entries = _canonical_corridor_stops(service.route, fallback_service=service)
    stops_json = _corridor_stop_json_list(entries)
    data = _service_json(service)
    data.update({
        "routeId": route_id,
        "id": route_id,
        "from": stops_json[0]["name"] if stops_json else data.get("from", ""),
        "to": stops_json[-1]["name"] if stops_json else data.get("to", ""),
        "stops": stops_json,
        "duration": "Not listed",
        "distanceKm": None,
        "frequency": "See service timetables",
        "sampleDeparture": "See service departures",
        "busId": service.service_id,
        "gpsAvailable": False,
        "segmentStartIndex": 0,
        "segmentEndIndex": max(0, len(stops_json) - 1),
        "intermediateStops": [
            {
                "stop": e["stop"].stop_name,
                "timeOffset": _time(e["departure"] or e["arrival"]),
                "landmark": "",
            }
            for e in entries
        ],
    })
    return JsonResponse(data)


@require_GET
def departures(request):
    result = []
    filter_name = request.GET.get("filter", "all").lower()
    show_all = request.GET.get("all", "").lower() in {"1", "true", "yes"}
    now = timezone.localtime()
    now_minutes = now.hour * 60 + now.minute

    for service in BusService.objects.prefetch_related("timings__stop").all():
        data = _service_json(service)
        route = service.route.lower()
        if filter_name == "southbound" and not any(x in route for x in ("mangaluru", "surathkal", "kundapur to udupi")):
            continue
        if filter_name == "northbound" and not any(x in route for x in ("udupi to kundapur", "manipal")):
            continue
        dep_str = data.get("departure") or ""
        minutes_until = None
        arrival_status = "Scheduled"
        if dep_str and ":" in dep_str:
            parts = dep_str.split(":")
            dep_min = int(parts[0]) * 60 + int(parts[1])
            diff = dep_min - now_minutes
            # Handle midnight wrap-around for late-night buses
            if diff < -720:
                diff += 1440
            elif diff > 720:
                diff -= 1440
            minutes_until = diff
            if not show_all and not (-5 <= diff <= 120):
                continue
            if diff <= 5:
                arrival_status = "Arriving now"
            elif diff < 60:
                arrival_status = f"In {diff} min"
            else:
                h, m = divmod(diff, 60)
                arrival_status = f"In {h}h {m}m" if m else f"In {h}h"
        elif not show_all:
            continue

        data["id"] = data["serviceId"]
        data["minutesUntil"] = minutes_until
        data["arrivalStatus"] = arrival_status
        data["stops"] = data.pop("stops")
        result.append(data)

    result.sort(key=lambda item: (
        item["minutesUntil"] if item["minutesUntil"] is not None else 99999,
        item.get("departure") or "",
        item["id"],
    ))
    return JsonResponse(result, safe=False)


@require_GET
def journeys(request):
    source, destination = request.GET.get("from", "").strip(), request.GET.get("to", "").strip()
    if not source or not destination:
        return JsonResponse({"detail": "Both from and to stop names are required."}, status=400)
    source_key, destination_key = _canonical_stop_name(source), _canonical_stop_name(destination)
    results = _journey_candidates(source_key, destination_key)
    results.sort(key=lambda item: (item["departure"] or "", item["scheduleId"]))
    response = {"query": {"from": source, "to": destination,
                           "date": request.GET.get("date", ""),
                           "preferred_time": request.GET.get("preferred_time", "")},
                "total_matching_services": len(results),
                "direct": results, "connecting": []}

    date_value = request.GET.get("date", "").strip()
    try:
        journey_date = date_type.fromisoformat(date_value)
    except ValueError:
        return JsonResponse({"detail": "A valid journey date (YYYY-MM-DD) is required."}, status=400)
    preferred_value = request.GET.get("preferred_time", "").strip()
    preferred_time = _departure_clock(preferred_value) if preferred_value else None
    if preferred_value and preferred_time is None:
        return JsonResponse({"detail": "preferred_time must use HH:MM format."}, status=400)
    now = timezone.localtime()
    refresh = request.GET.get("refresh", "").lower() in {"1", "true", "yes"}
    upcoming, minimum = _filter_recommendations(
        results, journey_date, preferred_time, refresh,
        timezone.localdate(), now.time().replace(tzinfo=None),
    )
    now_date = timezone.localdate()
    now_minutes = now.hour * 60 + now.minute
    filtered_upcoming = []
    for item in upcoming:
        departure_time = time_type.fromisoformat(item["departure"])
        if journey_date == now_date:
            dep_minutes = departure_time.hour * 60 + departure_time.minute
            diff = dep_minutes - now_minutes
            # Never show buses that already passed; only show arriving now & next 1 hour.
            if diff < 0 or diff > 60:
                continue
            item["minutesUntil"] = diff
            if diff <= 5:
                item["arrivalStatus"] = "Arriving now"
            elif diff < 60:
                item["arrivalStatus"] = f"In {diff} min"
            else:
                item["arrivalStatus"] = "In 1h"
        else:
            item["minutesUntil"] = None
            item["arrivalStatus"] = f"Scheduled {departure_time.strftime('%H:%M')}"
        item["departureTimestamp"] = _scheduled_timestamp(journey_date, departure_time).isoformat()
        item["sourceStop"] = item["originStop"]
        filtered_upcoming.append(item)
    upcoming = filtered_upcoming
    response.update({
        "direct": upcoming,
        "recommended": upcoming[:3],
        "remaining": upcoming[3:],
        "nextBus": upcoming[0] if upcoming else None,
        "journeyDateStatus": "past" if journey_date < timezone.localdate() else ("future" if journey_date > timezone.localdate() else "today"),
        "serverNow": now.isoformat(),
        "minimum_departure_time": minimum.strftime("%H:%M:%S") if minimum else None,
        "current_time": now.strftime("%H:%M:%S"),
        "refreshed": refresh,
    })
    return JsonResponse(response)
