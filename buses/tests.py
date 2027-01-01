import json
from datetime import date, datetime, time, timedelta
from unittest.mock import patch
from zoneinfo import ZoneInfo
from django.contrib.auth import get_user_model
from django.core.exceptions import ValidationError
from django.test import Client, TestCase
from django.utils import timezone

from buses.models import Announcement, BusService, BusStop, FareInfo, FavoriteRoute, Feedback, ServiceStopTiming
from buses.views import haversine_km


class HaversineTests(TestCase):
    def test_zero_distance_for_same_point(self):
        self.assertAlmostEqual(haversine_km(13.3409, 74.7421, 13.3409, 74.7421), 0.0, places=6)

    def test_udupi_to_manipal_distance(self):
        # Udupi Service Bus Stand (~13.3409, 74.7421) to Manipal Tiger Circle (~13.3525, 74.7868)
        dist = haversine_km(13.3409, 74.7421, 13.3525, 74.7868)
        self.assertGreater(dist, 4.5)
        self.assertLess(dist, 5.5)


class NearbyStopsTests(TestCase):
    def setUp(self):
        self.client = Client()
        self.udupi = BusStop.objects.create(
            stop_id="ST_UD", stop_name="Udupi Service Bus Stand", latitude=13.3409, longitude=74.7421
        )
        self.manipal = BusStop.objects.create(
            stop_id="ST_MN", stop_name="Manipal Tiger Circle", latitude=13.3525, longitude=74.7868
        )
        self.kundapur = BusStop.objects.create(
            stop_id="ST_KD", stop_name="Kundapur New Bus Stand", latitude=13.63602, longitude=74.68954
        )
        self.missing = BusStop.objects.create(
            stop_id="ST_NO", stop_name="Unmapped Stop", latitude=None, longitude=None
        )
        svc = BusService.objects.create(
            service_id="BUS_T1", service_name="Test Express", route="Udupi to Manipal"
        )
        ServiceStopTiming.objects.create(
            service_stop_key="BUS_T1_1",
            service=svc,
            stop=self.udupi,
            stop_sequence=1,
            arrival_time=time(9, 0),
            departure_time=time(9, 5),
        )

    def test_rejects_swapped_or_non_india_coordinates(self):
        # Swapped lat/lng (lat=74.74, lng=13.34) is outside India bounds
        resp = self.client.post("/api/stops/nearby/", {"lat": "74.7421", "lng": "13.3409"})
        self.assertEqual(resp.status_code, 400)

    def test_returns_sorted_nearest_stops_with_services(self):
        # User near Udupi
        resp = self.client.post("/api/stops/nearby/", {"lat": "13.3410", "lng": "74.7425", "limit": "5"})
        self.assertEqual(resp.status_code, 200)
        data = json.loads(resp.content)
        names = [s["name"] for s in data["stops"]]
        self.assertEqual(names, ["Udupi Service Bus Stand", "Manipal Tiger Circle", "Kundapur New Bus Stand"])
        self.assertEqual(len(data["missing_coordinates"]), 1)
        self.assertEqual(data["stops"][0]["services"][0]["service_id"], "BUS_T1")
        self.assertEqual(data["stops"][0]["services"][0]["next_departure"], "09:05:00")

    def test_reranks_nearby_stops_using_road_walking_distances(self):
        # Mock Valhalla matrix so Manipal (farther by air from Udupi test point)
        # has a shorter walking route than Kundapur and even Udupi, verifying road sort + +3 km offset.
        mock_matrix = [(6200, 4800), (1400, 1100), (35000, 27000)]
        with patch("buses.views._valhalla_pedestrian_matrix", return_value=mock_matrix):
            resp = self.client.post("/api/stops/nearby/", {"lat": "13.3410", "lng": "74.7425", "limit": "5"})
        self.assertEqual(resp.status_code, 200)
        data = json.loads(resp.content)
        self.assertEqual(data["stops"][0]["name"], "Manipal Tiger Circle")
        self.assertEqual(data["stops"][0]["walking_distance_m"], 4400)
        self.assertEqual(data["stops"][0]["walking_distance_text"], "4.4 km")
        self.assertEqual(data["stops"][0]["walking_duration_text"], "58 mins")
        self.assertEqual(data["stops"][0]["distance_source"], "osm_pedestrian")
        self.assertTrue(data["stops"][0]["route_distance_accurate"])

    def test_falls_back_to_osrm_road_distance_when_valhalla_fails(self):
        with patch("buses.views._valhalla_pedestrian_matrix", return_value=None), \
                patch("buses.views._osrm_driving_matrix", return_value=[(320, 240), (5400, 4050), (36000, 27000)]):
            resp = self.client.post("/api/stops/nearby/", {"lat": "13.3410", "lng": "74.7425", "limit": "5"})
        self.assertEqual(resp.status_code, 200)
        data = json.loads(resp.content)
        self.assertEqual(data["stops"][0]["distance_source"], "osm_road")
        self.assertEqual(data["stops"][0]["walking_distance_m"], 3320)
        self.assertEqual(data["stops"][0]["walking_distance_text"], "3.3 km")
        self.assertEqual(data["stops"][0]["walking_duration_text"], "42 mins")

    def test_nearby_walk_route_rejects_invalid_and_decodes_polyline(self):
        bad = self.client.get("/api/stops/nearby/route/", {"from_lat": "99", "from_lng": "74.74", "to_lat": "13.34", "to_lng": "74.75"})
        self.assertEqual(bad.status_code, 400)

        from buses.views import _decode_polyline6
        decoded = _decode_polyline6("gv_mXuiaqmCo@yXt@_OpA{ET{@HkLIkIHoBl@kNr")
        self.assertGreater(len(decoded), 4)
        self.assertAlmostEqual(decoded[0][0], 13.337, delta=0.01)
        self.assertAlmostEqual(decoded[0][1], 74.745, delta=0.01)

        with patch("buses.views.urlopen", side_effect=OSError("offline")):
            resp = self.client.get("/api/stops/nearby/route/", {
                "from_lat": "13.3410", "from_lng": "74.7425",
                "to_lat": "13.3525", "to_lng": "74.7868",
            })
        self.assertEqual(resp.status_code, 200)
        payload = json.loads(resp.content)
        self.assertEqual(payload["provider"], "straight_fallback")
        self.assertGreater(payload["distance_meters"], 7500)
        self.assertEqual(len(payload["coordinates"]), 2)


class JourneyCountdownTests(TestCase):
    def setUp(self):
        self.client = Client()
        self.udupi = BusStop.objects.create(stop_id="JC_UD", stop_name="Udupi")
        self.intermediate = BusStop.objects.create(stop_id="JC_IN", stop_name="Intermediate")
        self.destination = BusStop.objects.create(stop_id="JC_DE", stop_name="Kundapura")
        self.service = BusService.objects.create(
            service_id="JC_01", service_name="Coastal Express", route="Udupi to Kundapura"
        )
        for sequence, stop, arrival, departure in [
            (1, self.udupi, time(9, 50), time(10, 0)),
            (2, self.intermediate, time(10, 15), time(10, 20)),
            (3, self.destination, time(11, 0), None),
        ]:
            ServiceStopTiming.objects.create(
                service_stop_key=f"JC_01_{sequence}", service=self.service, stop=stop,
                stop_sequence=sequence, arrival_time=arrival, departure_time=departure,
            )
        # Reverse order must not be treated as a valid journey.
        reverse = BusService.objects.create(
            service_id="JC_02", service_name="Reverse Service", route="Kundapura to Intermediate"
        )
        for sequence, stop in [(1, self.destination), (2, self.intermediate)]:
            ServiceStopTiming.objects.create(
                service_stop_key=f"JC_02_{sequence}", service=reverse, stop=stop,
                stop_sequence=sequence, arrival_time=time(10, 0), departure_time=time(10, 0),
            )

    def _search(self, journey_date):
        now = datetime(2026, 12, 14, 10, 5, tzinfo=ZoneInfo("Asia/Kolkata"))
        with patch("buses.views.timezone.localtime", return_value=now), \
                patch("buses.views.timezone.localdate", return_value=date(2026, 12, 14)):
            response = self.client.get("/api/journeys/", {
                "from": "Intermediate", "to": "Kundapura", "date": journey_date.isoformat()
            })
        self.assertEqual(response.status_code, 200)
        return json.loads(response.content)

    def test_countdown_uses_actual_intermediate_stop_departure_and_forward_order(self):
        data = self._search(date(2026, 12, 14))
        self.assertEqual(len(data["direct"]), 1)
        self.assertEqual(data["nextBus"]["departure"], "10:20:00")
        self.assertEqual(data["nextBus"]["sourceStop"], "Intermediate")
        self.assertEqual(data["nextBus"]["departureTimestamp"], "2026-12-14T10:20:00+05:30")
        self.assertEqual(data["journeyDateStatus"], "today")

    def test_past_departures_are_not_recommended(self):
        data = self._search(date(2026, 12, 13))
        self.assertEqual(data["direct"], [])
        self.assertEqual(data["nextBus"], None)
        self.assertEqual(data["journeyDateStatus"], "past")

    def test_future_date_returns_scheduled_timestamp(self):
        data = self._search(date(2026, 12, 15))
        self.assertEqual(data["nextBus"]["departureTimestamp"], "2026-12-15T10:20:00+05:30")
        self.assertEqual(data["journeyDateStatus"], "future")

    def test_future_departure_across_midnight_keeps_next_local_date(self):
        overnight = BusService.objects.create(
            service_id="JC_03", service_name="Night Service", route="Intermediate to Kundapura"
        )
        ServiceStopTiming.objects.create(
            service_stop_key="JC_03_1", service=overnight, stop=self.intermediate,
            stop_sequence=1, arrival_time=time(0, 10), departure_time=time(0, 15),
        )
        ServiceStopTiming.objects.create(
            service_stop_key="JC_03_2", service=overnight, stop=self.destination,
            stop_sequence=2, arrival_time=time(0, 40), departure_time=None,
        )
        now = datetime(2026, 12, 14, 23, 50, tzinfo=ZoneInfo("Asia/Kolkata"))
        with patch("buses.views.timezone.localtime", return_value=now), \
                patch("buses.views.timezone.localdate", return_value=date(2026, 12, 14)):
            response = self.client.get("/api/journeys/", {
                "from": "Intermediate", "to": "Kundapura", "date": "2026-12-15"
            })
        data = json.loads(response.content)
        self.assertEqual(data["nextBus"]["departureTimestamp"], "2026-12-15T00:15:00+05:30")
        self.assertEqual(data["serverNow"], "2026-12-14T23:50:00+05:30")


class FavoriteRouteTests(TestCase):
    def setUp(self):
        self.client = Client()
        user_model = get_user_model()
        self.user_one = user_model.objects.create_user(username="passenger-one", password="test-pass-123")
        self.user_two = user_model.objects.create_user(username="passenger-two", password="test-pass-123")
        self.source = BusStop.objects.create(stop_id="FV_SRC", stop_name="Favourite Source")
        self.destination = BusStop.objects.create(stop_id="FV_DST", stop_name="Favourite Destination")
        self.service = BusService.objects.create(
            service_id="FV_01", service_name="Favourite Express", route="Favourite Source to Favourite Destination"
        )
        for sequence, stop, arrival, departure in [
            (1, self.source, time(8, 0), time(8, 5)),
            (2, self.destination, time(8, 45), None),
        ]:
            ServiceStopTiming.objects.create(
                service_stop_key=f"FV_01_{sequence}", service=self.service, stop=stop,
                stop_sequence=sequence, arrival_time=arrival, departure_time=departure,
            )

    def _toggle(self, client=None, source="Favourite Source", destination="Favourite Destination"):
        return (client or self.client).post("/api/favorites/toggle/", {
            "service_id": self.service.service_id,
            "from": source,
            "to": destination,
        })

    def test_authenticated_user_can_save_and_remove_without_duplicates(self):
        self.client.force_login(self.user_one)
        first = self._toggle()
        self.assertEqual(first.status_code, 200)
        self.assertTrue(json.loads(first.content)["saved"])
        self.assertEqual(FavoriteRoute.objects.filter(user=self.user_one).count(), 1)

        second = self._toggle()
        self.assertEqual(second.status_code, 200)
        self.assertFalse(json.loads(second.content)["saved"])
        self.assertEqual(FavoriteRoute.objects.filter(user=self.user_one).count(), 0)

    def test_favourites_are_private_to_each_user_and_persist_in_list(self):
        self.client.force_login(self.user_one)
        self._toggle()
        self.assertEqual(len(json.loads(self.client.get("/api/favorites/").content)["favorites"]), 1)
        self.client.logout()
        self.assertFalse(json.loads(self.client.get("/api/favorites/").content)["authenticated"])
        self.client.force_login(self.user_one)
        self.assertEqual(len(json.loads(self.client.get("/api/favorites/").content)["favorites"]), 1)

        other_client = Client()
        other_client.force_login(self.user_two)
        self.assertEqual(json.loads(other_client.get("/api/favorites/").content)["favorites"], [])
        other_client.post("/api/favorites/toggle/", {
            "service_id": self.service.service_id,
            "from": "Favourite Source",
            "to": "Favourite Destination",
        })
        self.assertEqual(FavoriteRoute.objects.count(), 2)

    def test_anonymous_user_cannot_save_and_gets_login_state(self):
        self.assertFalse(json.loads(self.client.get("/api/favorites/").content)["authenticated"])
        response = self._toggle()
        self.assertEqual(response.status_code, 401)
        self.assertTrue(json.loads(response.content)["loginRequired"])

    def test_wrong_stop_order_cannot_be_saved(self):
        self.client.force_login(self.user_one)
        response = self._toggle(source="Favourite Destination", destination="Favourite Source")
        self.assertEqual(response.status_code, 400)
        self.assertEqual(FavoriteRoute.objects.count(), 0)

    def test_favourite_toggle_requires_csrf_token(self):
        csrf_client = Client(enforce_csrf_checks=True)
        csrf_client.force_login(self.user_one)
        payload = {
            "service_id": self.service.service_id,
            "from": "Favourite Source",
            "to": "Favourite Destination",
        }
        self.assertEqual(csrf_client.post("/api/favorites/toggle/", payload).status_code, 403)
        csrf_response = csrf_client.get("/api/csrf/")
        csrf_token = json.loads(csrf_response.content)["csrfToken"]
        payload["csrfmiddlewaretoken"] = csrf_token
        self.assertEqual(csrf_client.post("/api/favorites/toggle/", payload).status_code, 200)


class FareInfoTests(TestCase):
    def setUp(self):
        self.client = Client()
        self.source = BusStop.objects.create(stop_id="FA_SRC", stop_name="Fare Source")
        self.intermediate = BusStop.objects.create(stop_id="FA_MID", stop_name="Fare Intermediate")
        self.destination = BusStop.objects.create(stop_id="FA_DST", stop_name="Fare Destination")
        self.service = BusService.objects.create(
            service_id="FA_01", service_name="Fare Test Bus", route="Fare Source to Fare Destination"
        )
        for sequence, stop, arrival, departure in [
            (1, self.source, time(7, 55), time(8, 0)),
            (2, self.intermediate, time(8, 20), time(8, 25)),
            (3, self.destination, time(8, 50), None),
        ]:
            ServiceStopTiming.objects.create(
                service_stop_key=f"FA_01_{sequence}", service=self.service, stop=stop,
                stop_sequence=sequence, arrival_time=arrival, departure_time=departure,
            )

    def test_search_returns_unavailable_until_a_segment_fare_exists(self):
        date_value = (timezone.localdate() + timedelta(days=1)).isoformat()
        response = self.client.get("/api/journeys/", {
            "from": "Fare Intermediate", "to": "Fare Destination", "date": date_value
        })
        self.assertEqual(response.status_code, 200)
        self.assertIsNone(json.loads(response.content)["direct"][0]["fare"])

    def test_search_and_route_details_use_the_exact_segment_fare(self):
        FareInfo.objects.create(
            service=self.service, source_stop=self.source, destination_stop=self.destination,
            amount="50.00", fare_type=FareInfo.OFFICIAL, source_note="Operator fare chart",
        )
        FareInfo.objects.create(
            service=self.service, source_stop=self.intermediate, destination_stop=self.destination,
            amount="25.50", fare_type=FareInfo.ESTIMATED, source_note="Published route estimate",
        )
        response = self.client.get("/api/journeys/", {
            "from": "Fare Intermediate", "to": "Fare Destination",
            "date": (timezone.localdate() + timedelta(days=1)).isoformat()
        })
        result = json.loads(response.content)["direct"][0]["fare"]
        self.assertEqual(result["amount"], "25.50")
        self.assertEqual(result["type"], "estimated")
        self.assertEqual(result["label"], "Estimated fare")

        full_route = self.client.get("/api/journeys/", {
            "from": "Fare Source", "to": "Fare Destination",
            "date": (timezone.localdate() + timedelta(days=1)).isoformat()
        })
        full_fare = json.loads(full_route.content)["direct"][0]["fare"]
        self.assertEqual(full_fare["amount"], "50.00")
        self.assertEqual(full_fare["label"], "Official fare")

        detail = self.client.get(f"/api/buses/{self.service.service_id}/route/", {
            "from": "Fare Intermediate", "to": "Fare Destination"
        })
        self.assertEqual(detail.status_code, 200)
        self.assertEqual(json.loads(detail.content)["fare"]["amount"], "25.50")

    def test_admin_can_manage_nonnegative_fares_but_normal_user_cannot(self):
        user_model = get_user_model()
        admin_user = user_model.objects.create_user(username="fare-admin", password="test-pass-123", is_staff=True, is_superuser=True)
        admin_client = Client()
        admin_client.force_login(admin_user)
        add_url = "/admin/buses/fareinfo/add/"
        data = {
            "service": self.service.service_id,
            "source_stop": self.source.stop_id,
            "destination_stop": self.destination.stop_id,
            "amount": "40.00",
            "fare_type": FareInfo.OFFICIAL,
            "source_note": "Official operator fare chart",
            "_save": "Save",
        }
        created = admin_client.post(add_url, data)
        self.assertEqual(created.status_code, 302)
        fare = FareInfo.objects.get(service=self.service, source_stop=self.source, destination_stop=self.destination)

        normal_user = user_model.objects.create_user(username="fare-passenger", password="test-pass-123")
        normal_client = Client()
        normal_client.force_login(normal_user)
        self.assertEqual(normal_client.get(add_url).status_code, 302)
        change_url = f"/admin/buses/fareinfo/{fare.pk}/change/"
        self.assertEqual(normal_client.get(change_url).status_code, 302)
        changed = admin_client.post(change_url, {**data, "amount": "42.50", "source_note": "Updated official fare chart"})
        self.assertEqual(changed.status_code, 302)
        fare.refresh_from_db()
        self.assertEqual(str(fare.amount), "42.50")
        self.assertEqual(fare.source_note, "Updated official fare chart")

        invalid = admin_client.post(change_url, {**data, "amount": "-1.00"})
        self.assertEqual(invalid.status_code, 200)
        fare.refresh_from_db()
        self.assertEqual(str(fare.amount), "42.50")


class StopInformationTests(TestCase):
    def setUp(self):
        self.client = Client()
        self.udupi = BusStop.objects.create(stop_id="SI_UD", stop_name="Udupi", latitude=13.34, longitude=74.74)
        self.brahmavara = BusStop.objects.create(stop_id="SI_BR", stop_name="Brahmavara", latitude=13.45, longitude=74.79)
        self.kundapura = BusStop.objects.create(stop_id="SI_KU", stop_name="Kundapura", latitude=13.63, longitude=74.69)
        self.missing_coords = BusStop.objects.create(stop_id="SI_NC", stop_name="No Coordinates")
        self.empty_stop = BusStop.objects.create(stop_id="SI_EM", stop_name="No Services")
        for service_id, service_name, middle_departure in [
            ("SI_01", "Early Bus", time(8, 30)),
            ("SI_02", "Later Bus", time(10, 0)),
        ]:
            service = BusService.objects.create(
                service_id=service_id, service_name=service_name, route="Udupi to Kundapura"
            )
            for sequence, stop, arrival, departure in [
                (1, self.udupi, time(8, 0), time(8, 5)),
                (2, self.brahmavara, time(8, 25), middle_departure),
                (3, self.kundapura, time(9, 15), None),
            ]:
                ServiceStopTiming.objects.create(
                    service_stop_key=f"{service_id}_{sequence}", service=service, stop=stop,
                    stop_sequence=sequence, arrival_time=arrival, departure_time=departure,
                )

    def _request(self, stop, selected_date):
        return self.client.get(f"/api/stops/{stop.stop_id}/info/", {"date": selected_date.isoformat()})

    def test_future_stop_services_are_chronological_with_endpoints_times_and_sequence(self):
        selected_date = date(2026, 12, 15)
        today = date(2026, 12, 14)
        with patch("buses.views.timezone.localdate", return_value=today):
            response = self._request(self.brahmavara, selected_date)
        self.assertEqual(response.status_code, 200)
        data = json.loads(response.content)
        self.assertEqual(data["stop"]["id"], "SI_BR")
        self.assertEqual([x["serviceId"] for x in data["services"]], ["SI_01", "SI_02"])
        self.assertEqual(data["services"][0]["source"], "Udupi")
        self.assertEqual(data["services"][0]["destination"], "Kundapura")
        self.assertEqual(data["services"][0]["arrival"], "08:25:00")
        self.assertEqual(data["services"][0]["departure"], "08:30:00")
        self.assertEqual(data["services"][0]["sequence"], 2)
        self.assertFalse(data["serviceCalendarAvailable"])

    def test_today_only_includes_services_not_yet_departed(self):
        today = date(2026, 12, 14)
        now = datetime(2026, 12, 14, 9, 0, tzinfo=ZoneInfo("Asia/Kolkata"))
        with patch("buses.views.timezone.localdate", return_value=today), \
                patch("buses.views.timezone.localtime", return_value=now):
            response = self._request(self.brahmavara, today)
        data = json.loads(response.content)
        self.assertEqual([x["serviceId"] for x in data["services"]], ["SI_02"])

    def test_origin_destination_and_missing_coordinates_are_returned(self):
        future = date(2026, 12, 15)
        today = date(2026, 12, 14)
        with patch("buses.views.timezone.localdate", return_value=today):
            origin = json.loads(self._request(self.udupi, future).content)
            destination = json.loads(self._request(self.kundapura, future).content)
            no_coordinates = json.loads(self._request(self.missing_coords, future).content)
        self.assertEqual(origin["services"][0]["sequence"], 1)
        self.assertEqual(destination["services"][0]["sequence"], 3)
        self.assertIsNone(no_coordinates["stop"]["latitude"])
        self.assertEqual(no_coordinates["services"], [])

    def test_stop_without_services_and_past_date_are_handled(self):
        future = date(2026, 12, 15)
        empty = json.loads(self._request(self.empty_stop, future).content)
        self.assertEqual(empty["services"], [])
        past = json.loads(self._request(self.brahmavara, date(2026, 12, 13)).content)
        self.assertEqual(past["dateStatus"], "past")
        self.assertEqual(past["services"], [])

    def test_unknown_stop_and_invalid_date_return_clear_errors(self):
        self.assertEqual(self.client.get("/api/stops/NOT_REAL/info/").status_code, 404)
        bad_date = self.client.get(f"/api/stops/{self.udupi.stop_id}/info/", {"date": "not-a-date"})
        self.assertEqual(bad_date.status_code, 400)


class AnnouncementTests(TestCase):
    def setUp(self):
        user_model = get_user_model()
        self.passenger = user_model.objects.create_user(username="announcement-passenger", password="test-pass-123")
        self.admin_user = user_model.objects.create_superuser(
            username="announcement-admin", email="announcement-admin@example.com", password="test-pass-123"
        )
        self.service = BusService.objects.create(
            service_id="AN_01", service_name="Coastal Express", route="Udupi to Kundapura"
        )
        self.stop = BusStop.objects.create(stop_id="AN_ST", stop_name="Brahmavara")

    def test_passenger_sees_only_active_published_announcements_and_related_details(self):
        now = timezone.now()
        active = Announcement.objects.create(
            title="Coastal Express delay", description="Departure is delayed by 15 minutes.",
            title_kn="ಕೋಸ್ಟಲ್ ಎಕ್ಸ್‌ಪ್ರೆಸ್ ತಡವಾಗಿದೆ", description_kn="ನಿರ್ಗಮನ 15 ನಿಮಿಷ ತಡವಾಗಲಿದೆ.",
            announcement_type=Announcement.TIMING_CHANGE, service=self.service, stop=self.stop,
            published_at=now - timedelta(hours=1), expires_at=now + timedelta(hours=2),
            is_published=True, created_by=self.admin_user,
        )
        Announcement.objects.create(
            title="Draft hidden", description="Not published", published_at=now - timedelta(hours=1),
        )
        Announcement.objects.create(
            title="Expired hidden", description="Old notice", is_published=True,
            published_at=now - timedelta(days=2), expires_at=now - timedelta(seconds=1),
        )
        Announcement.objects.create(
            title="Scheduled hidden", description="Not published yet", is_published=True,
            published_at=now + timedelta(hours=1),
        )

        self.client.force_login(self.passenger)
        response = self.client.get("/auth/user/home/")
        self.assertEqual(response.status_code, 200)
        self.assertContains(response, active.title)
        self.assertContains(response, active.title_kn)
        self.assertContains(response, active.description)
        self.assertContains(response, active.description_kn)
        self.assertContains(response, self.service.service_name)
        self.assertContains(response, self.stop.stop_name)
        self.assertContains(response, "Timing Change")
        self.assertNotContains(response, "Draft hidden")
        self.assertNotContains(response, "Expired hidden")
        self.assertNotContains(response, "Scheduled hidden")

        api_res = self.client.get("/api/announcements/")
        self.assertEqual(api_res.status_code, 200)
        items = api_res.json()["announcements"]
        self.assertEqual([item["title"] for item in items], [active.title])
        self.assertEqual(items[0]["titleKn"], active.title_kn)
        self.assertEqual(items[0]["descriptionKn"], active.description_kn)

    def test_admin_can_create_edit_and_delete_announcement(self):
        self.client.force_login(self.admin_user)
        add_url = "/admin/buses/announcement/add/"
        data = {
            "title": "Service update", "description": "The route is operating normally.",
            "announcement_type": Announcement.GENERAL_NOTICE, "service": self.service.service_id,
            "stop": self.stop.stop_id, "is_published": "on",
            "published_at_0": timezone.localdate().isoformat(), "published_at_1": "09:00:00",
            "expires_at_0": "", "expires_at_1": "",
        }
        created = self.client.post(add_url, data)
        self.assertEqual(created.status_code, 302)
        announcement = Announcement.objects.get(title="Service update")
        self.assertEqual(announcement.created_by, self.admin_user)
        self.assertEqual(announcement.updated_by, self.admin_user)

        change_url = f"/admin/buses/announcement/{announcement.pk}/change/"
        changed = self.client.post(change_url, {**data, "title": "Updated service update"})
        self.assertEqual(changed.status_code, 302)
        announcement.refresh_from_db()
        self.assertEqual(announcement.title, "Updated service update")

        deleted = self.client.post(f"/admin/buses/announcement/{announcement.pk}/delete/", {"post": "yes"})
        self.assertEqual(deleted.status_code, 302)
        self.assertFalse(Announcement.objects.filter(pk=announcement.pk).exists())

    def test_passenger_cannot_manage_announcements_and_expiry_is_validated(self):
        self.client.force_login(self.passenger)
        self.assertEqual(self.client.get("/admin/buses/announcement/").status_code, 302)
        self.assertEqual(self.client.post("/admin/buses/announcement/add/", {}).status_code, 302)
        now = timezone.now()
        announcement = Announcement(
            title="Invalid dates", description="Invalid", published_at=now,
            expires_at=now, is_published=True,
        )
        with self.assertRaises(ValidationError):
            announcement.full_clean()


class PassengerRegistrationPasswordTests(TestCase):
    def test_passenger_can_register_with_easy_password_4_chars_or_more(self):
        user_model = get_user_model()
        for idx, (username, pwd) in enumerate([
            ("pass-pin", "1234"),
            ("navya", "navya"),
            ("easy-bus", "password"),
            ("bususer", "bus1"),
        ]):
            response = self.client.post("/auth/user/register/", {
                "full_name": f"Test Passenger {idx}",
                "username": username,
                "email": f"{username}@example.com",
                "password1": pwd,
                "password2": pwd,
            })
            self.assertEqual(response.status_code, 302)
            created = user_model.objects.get(username=username)
            self.assertFalse(created.is_staff)
            self.assertFalse(created.is_superuser)
            self.assertTrue(created.check_password(pwd))
            self.client.logout()

    def test_passenger_password_under_4_chars_is_rejected(self):
        response = self.client.post("/auth/user/register/", {
            "full_name": "Short Password User",
            "username": "shortpass",
            "email": "shortpass@example.com",
            "password1": "123",
            "password2": "123",
        })
        self.assertEqual(response.status_code, 200)
        self.assertContains(response, "at least 4 characters")


class FeedbackTests(TestCase):
    def setUp(self):
        user_model = get_user_model()
        self.admin_user = user_model.objects.create_user(
            username="fb-admin", password="test-pass-123", is_staff=True, is_superuser=True
        )
        self.passenger = user_model.objects.create_user(
            username="fb-passenger", password="test-pass-123"
        )

    def test_visitor_and_passenger_feedback_validation_and_delivery(self):
        bad_empty = self.client.post("/api/feedback/", {"name": "", "message": "Hello"})
        self.assertEqual(bad_empty.status_code, 400)

        bad_email = self.client.post("/api/feedback/", {
            "name": "Asha", "email": "not-an-email", "message": "Add morning bus"
        })
        self.assertEqual(bad_email.status_code, 400)

        res = self.client.post("/api/feedback/", {
            "name": "Asha", "email": "asha@example.com", "message": "Please add a 7:15 AM bus from Kota."
        })
        self.assertEqual(res.status_code, 201)
        guest_fb = Feedback.objects.get(name="Asha")
        self.assertEqual(guest_fb.status, Feedback.STATUS_NEW)
        self.assertIsNone(guest_fb.user)

        self.client.force_login(self.passenger)
        res2 = self.client.post("/api/feedback/", {
            "name": "Ramesh", "email": "", "message": "Kundapur stop board needs timing."
        })
        self.assertEqual(res2.status_code, 201)
        user_fb = Feedback.objects.get(name="Ramesh")
        self.assertEqual(user_fb.user, self.passenger)

    def test_admin_dashboard_and_django_admin_receive_and_update_feedback(self):
        item = Feedback.objects.create(
            name="Kavya",
            email="kavya@example.com",
            message="Update Brahmavar express arrival timing.",
        )

        # Passenger cannot view admin dashboard or change feedback status
        self.client.force_login(self.passenger)
        self.assertEqual(self.client.get("/auth/admin/dashboard/").status_code, 403)
        self.assertEqual(
            self.client.post(f"/auth/admin/feedback/{item.pk}/status/", {"status": "reviewed"}).status_code,
            403,
        )

        # Staff admin sees feedback on dashboard, updates status, and sees it in Django Admin
        self.client.force_login(self.admin_user)
        dash = self.client.get("/auth/admin/dashboard/")
        self.assertEqual(dash.status_code, 200)
        self.assertContains(dash, "Kavya")
        self.assertContains(dash, "kavya@example.com")
        self.assertContains(dash, "Update Brahmavar express arrival timing.")
        self.assertContains(dash, "/admin/buses/feedback/")

        updated = self.client.post(
            f"/auth/admin/feedback/{item.pk}/status/", {"status": Feedback.STATUS_RESOLVED}
        )
        self.assertEqual(updated.status_code, 302)
        item.refresh_from_db()
        self.assertEqual(item.status, Feedback.STATUS_RESOLVED)

        admin_list = self.client.get("/admin/buses/feedback/")
        self.assertEqual(admin_list.status_code, 200)
        self.assertContains(admin_list, "Kavya")

