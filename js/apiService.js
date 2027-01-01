/**
 * SmartBus Data & Journey Planning Service
 * ----------------------------------------
 * Separates data-handling and journey-planning logic from UI rendering (main.js).
 * Currently reads from temporary sample data in BUS_DATA (js/busData.js).
 *
 * Future Django REST Framework + PostgreSQL Integration:
 * Set USE_REMOTE_API = true and point API_BASE_URL to your Django server
 * (e.g., "http://127.0.0.1:8000/api") to replace local sample filtering with
 * real HTTP fetch() calls.
 */

const SmartBusAPI = (() => {
  const cfg = window.SMARTBUS_CONFIG || {};
  const USE_REMOTE_API = Boolean(cfg.USE_REMOTE_API);
  const API_BASE_URL = cfg.API_BASE_URL || "/api";
  const WS_BASE_URL = cfg.WS_BASE_URL || "";
  const trDyn = (text) => (window.SmartBusI18n ? window.SmartBusI18n.translateDynamicText(text) : String(text ?? ""));

  /** Convert "hh:mm AM/PM" into minutes since midnight for accurate segment/transfer math. */
  function parseTimeToMinutes(timeStr) {
    const match = String(timeStr).trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
    if (!match) return 0;
    let hours = parseInt(match[1], 10);
    const minutes = parseInt(match[2], 10);
    const period = match[3].toUpperCase();
    if (period === "PM" && hours !== 12) hours += 12;
    if (period === "AM" && hours === 12) hours = 0;
    return hours * 60 + minutes;
  }

  /** Format duration in minutes as "X hr Y min" or "Y min". */
  function formatDuration(totalMinutes) {
    const mins = Math.max(1, totalMinutes);
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    if (h === 0) return `${m} min`;
    if (m === 0) return `${h} hr`;
    return `${h} hr ${m} min`;
  }

  /** Small simulated network delay so loading states mirror future Django API calls. */
  function simulateDelay(ms = 320) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /** Haversine distance in kilometers between two lat/lng coordinates. */
  function haversineKm(lat1, lng1, lat2, lng2) {
    const toRad = (deg) => (deg * Math.PI) / 180;
    const R = 6371;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  return {
    /** Fetch all stops or filter by autocomplete query. Future: GET /api/stops/?q= */
    async getStops(query = "") {
      const i18n = window.SmartBusI18n;
      const trimmed = String(query || "").trim();
      if (USE_REMOTE_API) {
        if (i18n && i18n.hasKannadaChars(trimmed)) {
          const res = await fetch(`${API_BASE_URL}/stops/`);
          if (!res.ok) throw new Error(trDyn(`Could not load stops (${res.status}).`));
          const all = await res.json();
          return all.filter((s) => i18n.matchesStopQuery(s, trimmed));
        }
        const res = await fetch(`${API_BASE_URL}/stops/?q=${encodeURIComponent(trimmed)}`);
        if (!res.ok) throw new Error(trDyn(`Could not load stops (${res.status}).`));
        return res.json();
      }
      const q = trimmed.toLowerCase();
      if (!q) return [...BUS_DATA.stops];
      if (i18n) {
        return BUS_DATA.stops.filter((s) => i18n.matchesStopQuery(s, trimmed));
      }
      return BUS_DATA.stops.filter(
        (s) =>
          s.name.toLowerCase().includes(q) ||
          s.standName.toLowerCase().includes(q) ||
          s.area.toLowerCase().includes(q)
      );
    },

    /** Load stop metadata and its date-filtered timetable services. */
    async getStopInformation(stopId, date = "") {
      if (!USE_REMOTE_API) throw new Error(trDyn("Bus stop details need the connected database API."));
      const params = new URLSearchParams(date ? { date } : {});
      const suffix = params.size ? `?${params.toString()}` : "";
      const res = await fetch(`${API_BASE_URL}/stops/${encodeURIComponent(stopId)}/info/${suffix}`, {
        headers: { Accept: "application/json" }
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(trDyn(data.detail || `Could not load bus stop information (${res.status}).`));
      return data;
    },

    /** Query coordinate-backed nearby stops; location is sent only for this request. */
    async getNearbyStops(lat, lng, limit = 5) {
      if (!USE_REMOTE_API) throw new Error(trDyn("Nearby stops need the connected database API."));
      console.debug("[SmartBus nearby] Sending location to Django:", { latitude: lat, longitude: lng });
      const csrfRes = await fetch(`${API_BASE_URL}/csrf/`, { credentials: "include", headers: { Accept: "application/json" } });
      const csrfData = await csrfRes.json().catch(() => ({}));
      if (!csrfRes.ok || !csrfData.csrfToken) {
        throw new Error(trDyn("Could not prepare the secure nearby-stop request. Refresh the page and try again."));
      }
      const body = new URLSearchParams({
        lat: String(lat), lng: String(lng), limit: String(limit),
        csrfmiddlewaretoken: csrfData.csrfToken
      });
      const res = await fetch(`${API_BASE_URL}/stops/nearby/`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
        credentials: "include",
        body
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(trDyn(data.detail || `Nearby bus stops could not be loaded (server returned ${res.status}). Please try again.`));
      console.debug("[SmartBus nearby] Django nearby-stop response:", data);
      return data;
    },

    /** Fetch real street/walking route geometry between user location and a bus stop. */
    async getNearbyWalkRoute(fromLat, fromLng, toLat, toLng) {
      if (!USE_REMOTE_API) throw new Error(trDyn("Nearby routes need the connected database API."));
      const qs = new URLSearchParams({
        from_lat: String(fromLat),
        from_lng: String(fromLng),
        to_lat: String(toLat),
        to_lng: String(toLng),
      });
      const res = await fetch(`${API_BASE_URL}/stops/nearby/route/?${qs.toString()}`, {
        headers: { Accept: "application/json" },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(trDyn(data.detail || `Walking route unavailable (${res.status}).`));
      return data;
    },

    /** Load the signed-in passenger's saved service segments. */
    async getFavoriteRoutes() {
      const res = await fetch(`${API_BASE_URL}/favorites/`, {
        credentials: "include",
        headers: { Accept: "application/json" }
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(trDyn(data.detail || "Favourite routes could not be loaded."));
      return data;
    },

    /** Toggle one user-owned service segment, protected by Django session + CSRF. */
    async toggleFavoriteRoute({ serviceId, from, to }) {
      const csrfRes = await fetch(`${API_BASE_URL}/csrf/`, {
        credentials: "include",
        headers: { Accept: "application/json" }
      });
      const csrfData = await csrfRes.json().catch(() => ({}));
      if (!csrfRes.ok || !csrfData.csrfToken) {
        throw new Error(trDyn("Could not prepare a secure favourite request. Refresh the page and try again."));
      }
      const body = new URLSearchParams({
        service_id: serviceId,
        from,
        to,
        csrfmiddlewaretoken: csrfData.csrfToken
      });
      const res = await fetch(`${API_BASE_URL}/favorites/toggle/`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8", Accept: "application/json" },
        body
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const error = new Error(trDyn(data.detail || `Favourite update failed (${res.status}).`));
        error.loginRequired = Boolean(data.loginRequired);
        throw error;
      }
      return data;
    },

    /** Submit passenger feedback so SmartBus administrators receive it immediately. */
    async submitFeedback({ name, email = "", message }) {
      if (!USE_REMOTE_API) throw new Error(trDyn("Submitting feedback requires the connected Django server."));
      const csrfRes = await fetch(`${API_BASE_URL}/csrf/`, {
        credentials: "include",
        headers: { Accept: "application/json" }
      });
      const csrfData = await csrfRes.json().catch(() => ({}));
      if (!csrfRes.ok || !csrfData.csrfToken) {
        throw new Error(trDyn("Could not prepare a secure feedback request. Refresh the page and try again."));
      }
      const body = new URLSearchParams({
        name: String(name || "").trim(),
        email: String(email || "").trim(),
        message: String(message || "").trim(),
        csrfmiddlewaretoken: csrfData.csrfToken
      });
      const res = await fetch(`${API_BASE_URL}/feedback/`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8", Accept: "application/json" },
        body
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(trDyn(data.detail || `Feedback could not be submitted (${res.status}).`));
      }
      return data;
    },

    /** Ask Django to call the Google Routes API without exposing its server key. */
    async getGoogleRoute({ busId, from = "", to = "" }) {
      if (!USE_REMOTE_API) throw new Error(trDyn("Google road routing needs the connected Django API."));
      const params = new URLSearchParams({ service_id: busId, from, to });
      const res = await fetch(`${API_BASE_URL}/maps/route/?${params.toString()}`, {
        headers: { Accept: "application/json" }
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(trDyn(data.detail || `Google road route could not be loaded (HTTP ${res.status}).`));
      return data;
    },

    /** Look up a single stop by exact name (case-insensitive). */
    getStopByName(name) {
      const target = String(name || "").trim().toLowerCase();
      return BUS_DATA.stops.find((s) => s.name.toLowerCase() === target) || null;
    },

    /** Fetch popular corridor routes. Future: GET /api/routes/popular/ */
    async getPopularRoutes() {
      if (USE_REMOTE_API) {
        const res = await fetch(`${API_BASE_URL}/routes/popular/`);
        if (!res.ok) throw new Error(trDyn(`Could not load routes (${res.status}).`));
        return res.json();
      }
      return [...BUS_DATA.popularRoutes];
    },

    /** Fetch a single route by ID. Future: GET /api/routes/<id>/ */
    async getRouteById(routeId) {
      if (USE_REMOTE_API) {
        const res = await fetch(`${API_BASE_URL}/routes/${encodeURIComponent(routeId)}/`);
        if (!res.ok) return null;
        return res.json();
      }
      return BUS_DATA.popularRoutes.find((r) => r.id === routeId) || null;
    },

    /** Fetch a single schedule by ID. */
    async getScheduleById(scheduleId, from = "", to = "") {
      if (USE_REMOTE_API) {
        const params = new URLSearchParams({ ...(from ? { from } : {}), ...(to ? { to } : {}) });
        const suffix = params.size ? `?${params.toString()}` : "";
        const res = await fetch(`${API_BASE_URL}/buses/${encodeURIComponent(scheduleId)}/route/${suffix}`);
        return res.ok ? res.json() : null;
      }
      return BUS_DATA.schedules.find((s) => s.id === scheduleId) || null;
    },

    /** Fetch upcoming sample schedules with optional filter. Future: GET /api/departures/?filter= */
    async getUpcomingSchedules(filter = "all") {
      if (USE_REMOTE_API) {
        const res = await fetch(`${API_BASE_URL}/departures/?filter=${encodeURIComponent(filter)}`);
        if (!res.ok) throw new Error(trDyn(`Could not load departures (${res.status}).`));
        return res.json();
      }
      const items = [...BUS_DATA.schedules].sort(
        (a, b) => parseTimeToMinutes(a.departure) - parseTimeToMinutes(b.departure)
      );
      if (filter === "all") return items;
      if (filter === "southbound") {
        return items.filter((s) => s.to === "Mangaluru" || s.to === "Surathkal");
      }
      if (filter === "northbound") {
        return items.filter((s) => s.from === "Mangaluru" || s.to === "Manipal");
      }
      return items.filter((s) => s.busType.toLowerCase() === filter.toLowerCase());
    },

    /**
     * Search direct buses (including intermediate stop boarding/alighting)
     * and 1-transfer connecting journeys.
     * Future: GET /api/journeys/?from=&to=&date=
     */
    async searchJourneys({ from, to, date, preferredTime = "", refresh = false }) {
      const canonicalStop = (value) => /^kundapura?$/i.test(String(value).trim())
        ? "kundapur"
        : String(value).trim().toLowerCase();
      const canonicalFrom = canonicalStop(from);
      const canonicalTo = canonicalStop(to);
      let databaseResult = null;
      if (USE_REMOTE_API) {
        const params = new URLSearchParams({ from, to, date });
        if (preferredTime) params.set("preferred_time", preferredTime);
        if (refresh) params.set("refresh", "1");
        const res = await fetch(`${API_BASE_URL}/journeys/?${params.toString()}`);
        if (!res.ok) {
          const error = await res.json().catch(() => ({}));
          throw new Error(trDyn(error.detail || `Could not search the timetable (${res.status}).`));
        }
        databaseResult = await res.json();
        // Keep the existing sample connecting suggestions for routes where that
        // prototype behavior was available; database direct services remain authoritative.
        if (canonicalFrom === "udupi" && canonicalTo === "kundapur") return databaseResult;
      }

      await simulateDelay(380);

      const fromKey = from.trim().toLowerCase();
      const toKey = to.trim().toLowerCase();

      const direct = [];
      for (const bus of BUS_DATA.schedules) {
        const fromIdx = bus.stops.findIndex((st) => st.stop.toLowerCase() === fromKey);
        const toIdx = bus.stops.findIndex((st) => st.stop.toLowerCase() === toKey);
        if (fromIdx !== -1 && toIdx !== -1 && fromIdx < toIdx) {
          const segmentStops = bus.stops.slice(fromIdx, toIdx + 1);
          const boardTime = segmentStops[0].time;
          const alightTime = segmentStops[segmentStops.length - 1].time;
          const segmentMins = parseTimeToMinutes(alightTime) - parseTimeToMinutes(boardTime);

          direct.push({
            scheduleId: bus.id,
            routeId: bus.routeId,
            busName: bus.busName,
            busNumber: bus.busNumber,
            busType: bus.busType,
            days: bus.days,
            originStop: segmentStops[0].stop,
            destinationStop: segmentStops[segmentStops.length - 1].stop,
            departure: boardTime,
            arrival: alightTime,
            duration: formatDuration(segmentMins),
            stopsCount: segmentStops.length,
            intermediateCount: Math.max(0, segmentStops.length - 2),
            segmentStops,
            isPartialSegment: fromIdx > 0 || toIdx < bus.stops.length - 1,
            fullRouteLabel: `${bus.from} → ${bus.to}`
          });
        }
      }

      direct.sort((a, b) => parseTimeToMinutes(a.departure) - parseTimeToMinutes(b.departure));

      // Find 1-transfer connecting journeys if direct results are sparse or none
      const connecting = [];
      if (direct.length < 2) {
        for (const leg1Bus of BUS_DATA.schedules) {
          const fromIdx = leg1Bus.stops.findIndex((st) => st.stop.toLowerCase() === fromKey);
          if (fromIdx === -1 || fromIdx === leg1Bus.stops.length - 1) continue;

          for (let transferIdx = fromIdx + 1; transferIdx < leg1Bus.stops.length; transferIdx++) {
            const transferStop = leg1Bus.stops[transferIdx].stop;
            const transferArrival = leg1Bus.stops[transferIdx].time;
            const transferArrivalMins = parseTimeToMinutes(transferArrival);

            for (const leg2Bus of BUS_DATA.schedules) {
              if (leg2Bus.id === leg1Bus.id) continue;
              const tIdx2 = leg2Bus.stops.findIndex(
                (st) => st.stop.toLowerCase() === transferStop.toLowerCase()
              );
              const toIdx2 = leg2Bus.stops.findIndex((st) => st.stop.toLowerCase() === toKey);
              if (tIdx2 === -1 || toIdx2 === -1 || tIdx2 >= toIdx2) continue;

              const leg2Departure = leg2Bus.stops[tIdx2].time;
              const waitMins = parseTimeToMinutes(leg2Departure) - transferArrivalMins;
              // Reasonable connection window: 5 mins to 90 mins
              if (waitMins >= 5 && waitMins <= 90) {
                const leg1Board = leg1Bus.stops[fromIdx].time;
                const leg2Alight = leg2Bus.stops[toIdx2].time;
                const totalMins = parseTimeToMinutes(leg2Alight) - parseTimeToMinutes(leg1Board);

                connecting.push({
                  transferStop,
                  waitDuration: formatDuration(waitMins),
                  totalDuration: formatDuration(totalMins),
                  _totalMins: totalMins,
                  departure: leg1Board,
                  arrival: leg2Alight,
                  leg1: {
                    scheduleId: leg1Bus.id,
                    busName: leg1Bus.busName,
                    busType: leg1Bus.busType,
                    from: leg1Bus.stops[fromIdx].stop,
                    to: transferStop,
                    departure: leg1Board,
                    arrival: transferArrival
                  },
                  leg2: {
                    scheduleId: leg2Bus.id,
                    busName: leg2Bus.busName,
                    busType: leg2Bus.busType,
                    from: transferStop,
                    to: leg2Bus.stops[toIdx2].stop,
                    departure: leg2Departure,
                    arrival: leg2Alight
                  }
                });
              }
            }
          }
        }
      }

      // Deduplicate connecting pairs by leg1+leg2 schedule IDs, prioritize fastest trips
      const seenPairs = new Set();
      const uniqueConnecting = connecting
        .sort((a, b) => a._totalMins - b._totalMins)
        .filter((item) => {
          const key = `${item.leg1.scheduleId}->${item.leg2.scheduleId}`;
          if (seenPairs.has(key)) return false;
          seenPairs.add(key);
          return item._totalMins <= 150;
        })
        .slice(0, 2);

      const sampleResult = {
        query: { from, to, date },
        direct,
        connecting: uniqueConnecting
      };
      if (databaseResult) {
        return { ...databaseResult, connecting: uniqueConnecting };
      }
      return sampleResult;
    },

    /** Find the nearest bus stop using sample stop coordinates. Future: GET /api/stops/nearby/ */
    findNearestStop(lat, lng) {
      let nearest = null;
      let minDistance = Infinity;
      for (const stop of BUS_DATA.stops) {
        const dist = haversineKm(lat, lng, stop.lat, stop.lng);
        if (dist < minDistance) {
          minDistance = dist;
          nearest = { ...stop, distanceKm: Number(dist.toFixed(2)) };
        }
      }
      return nearest;
    },

    /** Get upcoming departures passing through a specific stop. */
    getDeparturesAtStop(stopName) {
      const key = String(stopName || "").trim().toLowerCase();
      const matches = [];
      for (const bus of BUS_DATA.schedules) {
        const idx = bus.stops.findIndex((s) => s.stop.toLowerCase() === key);
        if (idx !== -1 && idx < bus.stops.length - 1) {
          matches.push({
            scheduleId: bus.id,
            busName: bus.busName,
            busType: bus.busType,
            time: bus.stops[idx].time,
            destination: bus.to
          });
        }
      }
      return matches.sort((a, b) => parseTimeToMinutes(a.time) - parseTimeToMinutes(b.time));
    },

    // ========================================================================
    // Dedicated Route Map & Live GPS Tracking API Functions (Django-ready)
    // ========================================================================

    /**
     * Fetch available buses (all or filtered by search).
     * Future Django REST endpoint: GET /api/buses/?from=&to=&date=
     */
    async fetchAvailableBuses(params = {}) {
      if (USE_REMOTE_API) {
        const qs = new URLSearchParams(params).toString();
        const res = await fetch(`${API_BASE_URL}/buses/${qs ? `?${qs}` : ""}`);
        return res.json();
      }
      if (params.from && params.to) {
        return this.searchJourneys(params);
      }
      return this.getUpcomingSchedules(params.filter || "all");
    },

    /**
     * Resolve ordered stop coordinates for a selected bus schedule.
     * Future Django REST endpoint: GET /api/buses/<bus_id>/stops/
     */
    async fetchBusStops(busId) {
      if (USE_REMOTE_API) {
        const res = await fetch(`${API_BASE_URL}/buses/${encodeURIComponent(busId)}/stops/`);
        return res.json();
      }
      const bus = BUS_DATA.schedules.find((s) => s.id === busId);
      if (!bus) return [];

      return bus.stops
        .map((entry, idx) => {
          const stopMeta = this.getStopByName(entry.stop);
          if (!stopMeta) return null;
          return {
            order: idx + 1,
            id: stopMeta.id,
            name: stopMeta.name,
            standName: stopMeta.standName,
            area: stopMeta.area,
            landmark: stopMeta.landmark,
            time: entry.time,
            lat: stopMeta.lat,
            lng: stopMeta.lng
          };
        })
        .filter(Boolean);
    },

    /**
     * Fetch a selected bus's full route, coordinates, and schedule metadata.
     * Uses actual stop coordinates from the selected bus record (never invented).
     * Future Django REST endpoint: GET /api/buses/<bus_id>/route/
     */
    async fetchBusRoute(busId, segmentFrom = "", segmentTo = "") {
      if (USE_REMOTE_API) {
        const qs = new URLSearchParams({
          ...(segmentFrom ? { from: segmentFrom } : {}),
          ...(segmentTo ? { to: segmentTo } : {})
        }).toString();
        const res = await fetch(
          `${API_BASE_URL}/buses/${encodeURIComponent(busId)}/route/${qs ? `?${qs}` : ""}`
        );
        return res.json();
      }

      const bus = BUS_DATA.schedules.find((s) => s.id === busId);
      if (!bus) return null;

      const stops = await this.fetchBusStops(busId);
      let segmentStartIndex = 0;
      let segmentEndIndex = Math.max(0, stops.length - 1);

      if (segmentFrom && segmentTo) {
        const fIdx = stops.findIndex((s) => s.name.toLowerCase() === segmentFrom.toLowerCase());
        const tIdx = stops.findIndex((s) => s.name.toLowerCase() === segmentTo.toLowerCase());
        if (fIdx !== -1 && tIdx !== -1 && fIdx < tIdx) {
          segmentStartIndex = fIdx;
          segmentEndIndex = tIdx;
        }
      }

      return {
        busId: bus.id,
        routeId: bus.routeId,
        busName: bus.busName,
        busNumber: bus.busNumber,
        busType: bus.busType,
        from: bus.from,
        to: bus.to,
        departure: bus.departure,
        arrival: bus.arrival,
        duration: bus.duration || null,
        distanceKm: bus.distanceKm || null,
        days: bus.days,
        gpsAvailable: Boolean(bus.gpsAvailable),
        segmentStartIndex,
        segmentEndIndex,
        stops
      };
    },

    /**
     * Fetch a corridor route from popularRoutes for map display.
     * Future Django REST endpoint: GET /api/routes/<route_id>/
     */
    async fetchCorridorRoute(routeId) {
      if (USE_REMOTE_API) {
        const res = await fetch(`${API_BASE_URL}/routes/${encodeURIComponent(routeId)}/`);
        return res.ok ? res.json() : null;
      }

      const route = BUS_DATA.popularRoutes.find((r) => r.id === routeId);
      if (!route) return null;

      const matchingBus = BUS_DATA.schedules.find((s) => s.routeId === route.id);
      const stops = route.intermediateStops
        .map((entry, idx) => {
          const stopMeta = this.getStopByName(entry.stop);
          if (!stopMeta) return null;
          return {
            order: idx + 1,
            id: stopMeta.id,
            name: stopMeta.name,
            standName: stopMeta.standName,
            area: stopMeta.area,
            landmark: entry.landmark || stopMeta.landmark,
            time: entry.timeOffset,
            lat: stopMeta.lat,
            lng: stopMeta.lng
          };
        })
        .filter(Boolean);

      return {
        busId: matchingBus ? matchingBus.id : route.id,
        routeId: route.id,
        busName: matchingBus ? matchingBus.busName : `${route.from} – ${route.to} Corridor`,
        busNumber: matchingBus ? matchingBus.busNumber : `${route.busType} Route`,
        busType: route.busType,
        from: route.from,
        to: route.to,
        departure: route.sampleDeparture,
        arrival: "Sample Window",
        duration: route.duration || null,
        distanceKm: route.distanceKm || null,
        days: route.frequency,
        gpsAvailable: false,
        segmentStartIndex: 0,
        segmentEndIndex: Math.max(0, stops.length - 1),
        stops
      };
    },

    /**
     * Connect to live GPS feed via Django Channels WebSocket (or report unavailable).
     * Never fabricates GPS coordinates when backend tracking is disconnected.
     *
     * Expected WebSocket JSON message from Django Channels:
     * {
     *   "bus_id": "bus-101",
     *   "lat": 13.2244,
     *   "lng": 74.7495,
     *   "speed_kmph": 42,
     *   "heading": 165,
     *   "timestamp": "2026-12-05T09:14:22+05:30"
     * }
     */
    connectLiveTracking(busId, { onPosition, onStatus }) {
      if (!USE_REMOTE_API || !WS_BASE_URL) {
        onStatus?.(
          "unavailable",
          trDyn("Live tracking unavailable — Django Channels GPS WebSocket is not connected yet.")
        );
        return { disconnect() {} };
      }

      let socket = null;
      let closedByUser = false;
      const wsUrl = `${WS_BASE_URL.replace(/\/$/, "")}/tracking/${encodeURIComponent(busId)}/`;

      try {
        onStatus?.("connecting", trDyn("Connecting to live GPS stream…"));
        socket = new WebSocket(wsUrl);

        socket.addEventListener("open", () => {
          onStatus?.("connected", trDyn("Connected to live GPS feed. Waiting for telemetry…"));
        });

        socket.addEventListener("message", (event) => {
          try {
            const data = JSON.parse(event.data);
            if (typeof data.lat === "number" && typeof data.lng === "number") {
              onStatus?.("live", trDyn("Live GPS active"));
              onPosition?.({
                lat: data.lat,
                lng: data.lng,
                speedKmph: data.speed_kmph ?? null,
                heading: data.heading ?? null,
                timestamp: data.timestamp || new Date().toISOString(),
                source: "live"
              });
            }
          } catch (err) {
            console.warn("Invalid GPS payload received:", err);
          }
        });

        socket.addEventListener("error", () => {
          onStatus?.("unavailable", trDyn("Live GPS connection error. Tracking unavailable."));
        });

        socket.addEventListener("close", () => {
          if (!closedByUser) {
            onStatus?.("unavailable", trDyn("Live GPS stream disconnected."));
          }
        });
      } catch (err) {
        onStatus?.("unavailable", trDyn("Unable to open live GPS WebSocket."));
      }

      return {
        disconnect() {
          closedByUser = true;
          if (socket && socket.readyState <= WebSocket.OPEN) {
            socket.close();
          }
        }
      };
    },

  };
})();
