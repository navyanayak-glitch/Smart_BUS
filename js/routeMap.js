/**
 * SmartBus Interactive Route Map & Live Tracking Controller
 * ----------------------------------------------------------
 * Uses a referrer-restricted Maps JavaScript key supplied by Django and asks
 * Django to call Routes API with its private server key. The demo marker follows
 * the calculated road path; real GPS remains a separate, unavailable feed until
 * authorized driver telemetry is connected.
 */

document.addEventListener("DOMContentLoaded", async () => {
  const i18n = window.SmartBusI18n || null;
  const t = (key, vars = {}, fallback = "") => (i18n ? i18n.t(key, vars, fallback) : (fallback || key));
  const trStop = (name) => (i18n ? i18n.translateStopName(name) : String(name || ""));
  const trDyn = (txt) => (i18n ? i18n.translateDynamicText(txt) : String(txt ?? ""));
  const urlParams = new URLSearchParams(window.location.search);

  // ---------- DOM References ----------
  const loadingOverlay = document.getElementById("mapLoadingOverlay");
  const noticeBanner = document.getElementById("mapNoticeBanner");
  const noticeText = document.getElementById("mapNoticeText");
  const googleMapEl = document.getElementById("googleMapCanvas");
  const fallbackMapEl = document.getElementById("fallbackMapCanvas");
  const fallbackSvg = document.getElementById("fallbackSvg");
  const fallbackPopup = document.getElementById("fallbackStopPopup");

  const busSelector = document.getElementById("busSelector");
  const backBtn = document.getElementById("backToResultsBtn");
  const fitRouteBtn = document.getElementById("fitRouteBtn");
  const centerBusBtn = document.getElementById("centerBusBtn");
  const simulatedBusToggle = document.getElementById("simulatedBusToggle");
  const simulationStatus = document.getElementById("simulationStatus");
  const mapUnavailableMessage = document.getElementById("mapUnavailableMessage");

  const headerBusName = document.getElementById("headerBusName");
  const headerBusNumber = document.getElementById("headerBusNumber");
  const headerBusType = document.getElementById("headerBusType");
  const headerCorridorLabel = document.getElementById("headerCorridorLabel");

  const panelDays = document.getElementById("panelDays");
  const panelSource = document.getElementById("panelSource");
  const panelDeparture = document.getElementById("panelDeparture");
  const panelDestination = document.getElementById("panelDestination");
  const panelArrival = document.getElementById("panelArrival");
  const panelDuration = document.getElementById("panelDuration");
  const panelDurationSource = document.getElementById("panelDurationSource");
  const panelDistance = document.getElementById("panelDistance");
  const panelDistanceSource = document.getElementById("panelDistanceSource");
  const orderedStopsList = document.getElementById("orderedStopsList");
  const stopsCountBadge = document.getElementById("stopsCountBadge");
  const journeyProgressRoute = document.getElementById("journeyProgressRoute");
  const journeyCurrentStop = document.getElementById("journeyCurrentStop");
  const journeyProgressBar = document.getElementById("journeyProgressBar");
  const journeyProgressFill = document.getElementById("journeyProgressFill");
  const journeyProgressPercent = document.getElementById("journeyProgressPercent");
  const journeyProgressStopCount = document.getElementById("journeyProgressStopCount");
  const journeyProgressStatus = document.getElementById("journeyProgressStatus");

  const trackingStatusBadge = document.getElementById("trackingStatusBadge");
  const trackingStatusMessage = document.getElementById("trackingStatusMessage");
  const lastGpsUpdateEl = document.getElementById("lastGpsUpdate");
  const currentCoordsEl = document.getElementById("currentCoordsText");

  // ---------- State ----------
  let mapEngine = "fallback"; // "google" | "leaflet" | "fallback"
  let lMap = null;
  let lOverlays = null;
  let lStopMarkers = [];
  let lBusMarker = null;
  let lBounds = null;
  let livePollTimer = null;
  let gMap = null;
  let gInfoWindow = null;
  let gStopMarkers = [];
  let gPolylines = [];
  let gBusMarker = null;
  let gCurrentBounds = null;
  let gRoutePath = [];
  let gRouteCumulativeMeters = [];
  let gRouteStopProgress = [];
  let gSpherical = null;
  let gRouteLengthMeters = 0;
  let gAdvancedMarkerSupported = false;
  let gMapId = "DEMO_MAP_ID";

  let activeRouteData = null;
  let activeTrackingConn = null;
  let currentBusLatLng = null;
  let busAnimFrame = null;
  let simulationFrame = null;
  let simulationPlaying = false;
  let simulationStartedAt = 0;
  let simulationElapsedMs = 0;
  let simulationSpeed = 1;
  let lastSimulationPersistAt = 0;
  let lastLivePayload = null;
  let lastNoticeState = null;
  let lastProgressState = { progress: 0, started: false, messageKey: "map.progressInitial", messageVars: {} };
  let lastSimStatusState = { key: "map.simWaitGoogle", vars: {} };
  let lastDurationSourceKey = "map.scheduleData";
  let lastDistanceSourceKey = "map.corridorData";
  let lastDurationRaw = null;
  let lastDistanceMeters = 0;
  const DEFAULT_SIMULATION_DURATION_MS = 60000;
  let simulationDurationMs = DEFAULT_SIMULATION_DURATION_MS;
  let lastSimTimerText = "";
  const SIMULATION_STORAGE_PREFIX = "smartbus-demo-progress:";

  function parseClockTimeSeconds(value) {
    const raw = String(value || "").trim();
    if (!raw) return null;
    let m = raw.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)$/i);
    if (m) {
      let h = Number(m[1]);
      const min = Number(m[2]);
      const sec = Number(m[3] || 0);
      const meridiem = m[4].toUpperCase();
      if (meridiem === "PM" && h !== 12) h += 12;
      if (meridiem === "AM" && h === 12) h = 0;
      if (h >= 0 && h < 24 && min >= 0 && min < 60 && sec >= 0 && sec < 60) {
        return h * 3600 + min * 60 + sec;
      }
      return null;
    }
    m = raw.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (!m) return null;
    const h = Number(m[1]);
    const min = Number(m[2]);
    const sec = Number(m[3] || 0);
    if (h >= 0 && h < 24 && min >= 0 && min < 60 && sec >= 0 && sec < 60) {
      return h * 3600 + min * 60 + sec;
    }
    return null;
  }

  function computeScheduleDurationMs(routeData) {
    if (!routeData) return 0;
    const depSec = parseClockTimeSeconds(routeData.departure);
    const arrSec = parseClockTimeSeconds(routeData.arrival);
    if (depSec !== null && arrSec !== null) {
      let diffSec = arrSec - depSec;
      if (diffSec <= 0) diffSec += 86400;
      if (diffSec > 0 && diffSec < 86400) return diffSec * 1000;
    }
    const stops = Array.isArray(routeData.stops) ? routeData.stops : [];
    if (stops.length >= 2) {
      const firstSec = parseClockTimeSeconds(stops[0]?.departure || stops[0]?.arrival || stops[0]?.time);
      const lastStop = stops[stops.length - 1];
      const lastSec = parseClockTimeSeconds(lastStop?.arrival || lastStop?.departure || lastStop?.time);
      if (firstSec !== null && lastSec !== null) {
        let diffSec = lastSec - firstSec;
        if (diffSec <= 0) diffSec += 86400;
        if (diffSec > 0 && diffSec < 86400) return diffSec * 1000;
      }
    }
    return 0;
  }

  function parseDurationTextToMs(text) {
    const raw = String(text || "").trim();
    if (!raw) return 0;
    const secOnly = raw.match(/^(\d+(?:\.\d+)?)\s*s$/i);
    if (secOnly) {
      const secs = Number(secOnly[1]);
      return Number.isFinite(secs) && secs > 0 ? Math.round(secs * 1000) : 0;
    }
    let totalMinutes = 0;
    const hrMatch = raw.match(/(\d+(?:\.\d+)?)\s*(?:hr|hrs|h)\b/i);
    const minMatch = raw.match(/(\d+(?:\.\d+)?)\s*(?:min|mins|m)\b/i);
    if (hrMatch) totalMinutes += Number(hrMatch[1]) * 60;
    if (minMatch) totalMinutes += Number(minMatch[1]);
    if (Number.isFinite(totalMinutes) && totalMinutes > 0) {
      return Math.round(totalMinutes * 60000);
    }
    return 0;
  }

  function formatDurationLabelFromMs(ms) {
    const mins = Math.max(1, Math.round((Number(ms) || 0) / 60000));
    const hrs = Math.floor(mins / 60);
    const rem = mins % 60;
    if (hrs === 0) return `${mins} min`;
    if (rem === 0) return `${hrs} hr`;
    return `${hrs} hr ${rem} min`;
  }

  function resolveRouteDurationMs(routeData, roadSeconds = 0, distanceMeters = 0) {
    const scheduleMs = computeScheduleDurationMs(routeData);
    if (scheduleMs > 0) return scheduleMs;
    const routeTextMs = parseDurationTextToMs(routeData?.duration);
    if (routeTextMs > 0) return routeTextMs;
    const rawTextMs = parseDurationTextToMs(lastDurationRaw);
    if (rawTextMs > 0) return rawTextMs;
    if (Number.isFinite(roadSeconds) && roadSeconds > 0) {
      return Math.max(1000, Math.round(roadSeconds * 1000));
    }
    if (Number.isFinite(distanceMeters) && distanceMeters > 0) {
      const estMins = Math.max(1, Math.round((distanceMeters / 1000) / 35 * 60));
      return estMins * 60000;
    }
    return DEFAULT_SIMULATION_DURATION_MS;
  }

  function formatSimulationClock(ms, showHours = simulationDurationMs >= 3600000) {
    const clampedMs = Math.max(0, Math.min(simulationDurationMs, Number(ms) || 0));
    const totalSecs = clampedMs >= simulationDurationMs
      ? Math.max(0, Math.round(simulationDurationMs / 1000))
      : Math.max(0, Math.floor(clampedMs / 1000));
    const hrs = Math.floor(totalSecs / 3600);
    const mins = Math.floor((totalSecs % 3600) / 60);
    const secs = totalSecs % 60;
    const pad = (n) => String(n).padStart(2, "0");
    return showHours ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
  }

  function formatSimulationTimerPair(elapsedMs = simulationElapsedMs, totalMs = simulationDurationMs) {
    const safeTotal = Math.max(1000, Number(totalMs) || DEFAULT_SIMULATION_DURATION_MS);
    const showHours = safeTotal >= 3600000;
    return `${formatSimulationClock(elapsedMs, showHours)} / ${formatSimulationClock(safeTotal, showHours)}`;
  }

  function updateSimTimerDisplay(force = false) {
    const timerEl = document.getElementById("simTimerReadout");
    if (!timerEl) return;
    const nextText = formatSimulationTimerPair(simulationElapsedMs, simulationDurationMs);
    if (force || nextText !== lastSimTimerText) {
      lastSimTimerText = nextText;
      timerEl.textContent = nextText;
    }
  }

  // Inject Speed (1x, 2x, 4x), timer readout, and Restart controls next to simulatedBusToggle
  if (simulatedBusToggle && simulatedBusToggle.parentElement) {
    simulatedBusToggle.parentElement.classList.add("flex-wrap");
    const controlsWrap = document.createElement("div");
    controlsWrap.className = "d-inline-flex align-items-center flex-wrap gap-1";
    controlsWrap.innerHTML = `
      <span class="badge bg-light text-navy border font-monospace" id="simTimerReadout" title="${escapeHtml(t("map.simTimerTitle"))}">00:00 / 01:00</span>
      <button type="button" class="btn btn-outline-secondary btn-sm" id="simRestartBtn" title="${escapeHtml(t("map.restartTitle"))}"><i class="bi bi-arrow-counterclockwise"></i></button>
      <div class="btn-group btn-group-sm" role="group" aria-label="Simulation speed">
        <button type="button" class="btn btn-outline-primary active" data-sim-speed="1">1x</button>
        <button type="button" class="btn btn-outline-primary" data-sim-speed="2">2x</button>
        <button type="button" class="btn btn-outline-primary" data-sim-speed="4">4x</button>
      </div>
    `;
    simulatedBusToggle.parentElement.appendChild(controlsWrap);
    updateSimTimerDisplay(true);
    controlsWrap.querySelector("#simRestartBtn").addEventListener("click", () => {
      stopSimulation(true);
      const key = simulationStorageKey();
      try { if (key) sessionStorage.removeItem(key); } catch (error) { /* Storage is optional. */ }
      if (gRoutePath.length) setSimulatedPosition(gRoutePath[0]);
      updateSimTimerDisplay(true);
      updateJourneyProgress(0, { started: false, messageKey: "map.simResetProgress" });
      setSimStatus("map.simResetStatus");
    });
    controlsWrap.querySelectorAll("[data-sim-speed]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const newSpeed = Number(btn.dataset.simSpeed) || 1;
        if (simulationPlaying) {
          simulationElapsedMs = Math.max(0, Math.min(simulationDurationMs, (performance.now() - simulationStartedAt) * simulationSpeed));
          simulationStartedAt = performance.now() - simulationElapsedMs / newSpeed;
        }
        simulationSpeed = newSpeed;
        controlsWrap.querySelectorAll("[data-sim-speed]").forEach((b) => b.classList.toggle("active", b === btn));
      });
    });
  }

  // Fallback SVG pan/zoom state
  const fbView = { scale: 1, tx: 0, ty: 0, dragging: false, startX: 0, startY: 0 };
  let fbStopsProjected = [];

  // ---------- Utilities ----------
  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function showToast(title, message, variant = "primary") {
    const container = document.getElementById("toastContainer");
    if (!container) return;
    const iconMap = {
      primary: "bi-info-circle-fill text-primary",
      success: "bi-check-circle-fill text-success",
      warning: "bi-exclamation-triangle-fill text-warning",
      danger: "bi-x-circle-fill text-danger"
    };
    const toastEl = document.createElement("div");
    toastEl.className = "toast border-0 shadow-lg rounded-3";
    toastEl.setAttribute("role", "alert");
    toastEl.innerHTML = `
      <div class="toast-header border-0 pb-1">
        <i class="bi ${iconMap[variant] || iconMap.primary} me-2"></i>
        <strong class="me-auto text-navy">${escapeHtml(title)}</strong>
        <button type="button" class="btn-close" data-bs-dismiss="toast" aria-label="Close"></button>
      </div>
      <div class="toast-body pt-1 small text-secondary">${escapeHtml(message)}</div>`;
    container.appendChild(toastEl);
    const toast = new bootstrap.Toast(toastEl, { delay: 3200 });
    toastEl.addEventListener("hidden.bs.toast", () => toastEl.remove());
    toast.show();
  }

  function showNotice(text, state = null) {
    lastNoticeState = state;
    noticeText.innerHTML = text;
    noticeBanner.classList.remove("d-none");
    noticeBanner.classList.add("d-flex");
  }

  function setSimStatus(key, vars = {}, rawText = "") {
    lastSimStatusState = key ? { key, vars } : { key: "", vars: {}, rawText };
    simulationStatus.textContent = key ? t(key, vars) : rawText;
  }

  function formatTimestamp(isoString) {
    try {
      return new Date(isoString).toLocaleTimeString("en-IN", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit"
      });
    } catch {
      return "--";
    }
  }

  function formatMillisDuration(ms) {
    const mins = Math.max(1, Math.round(ms / 60000));
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    const raw = h === 0 ? `${m} min` : (m === 0 ? `${h} hr` : `${h} hr ${m} min`);
    return trDyn(raw);
  }

  // ---------- Preserve Back Link to Search Results ----------
  const searchFrom = urlParams.get("from") || "";
  const searchTo = urlParams.get("to") || "";
  const searchDate = urlParams.get("date") || "";

  function updateBackLink() {
    if (searchFrom && searchTo) {
      const backParams = new URLSearchParams({
        from: searchFrom,
        to: searchTo,
        ...(searchDate ? { date: searchDate } : {})
      });
      backBtn.href = `index.html?${backParams.toString()}#searchResultsSection`;
      backBtn.innerHTML = t("map.backToResults");
    } else {
      backBtn.href = "index.html#plan";
      backBtn.innerHTML = t("map.backToPlanner");
    }
  }
  updateBackLink();

  // Without search endpoints, load actual services and select the requested service.
  const selectorFrom = searchFrom;
  const selectorTo = searchTo;
  const allSchedules = await SmartBusAPI.fetchAvailableBuses(
    selectorFrom && selectorTo ? { from: selectorFrom, to: selectorTo, summary: "1" } : { summary: "1" }
  );
  function renderBusSelectorOptions() {
    const prevValue = busSelector.value;
    busSelector.innerHTML = allSchedules
      .map((b) => `<option value="${escapeHtml(b.id)}">${escapeHtml(b.busName)} (${escapeHtml(trStop(b.from))} → ${escapeHtml(trStop(b.to))})</option>`)
      .join("");
    if (prevValue && busSelector.querySelector(`option[value="${CSS.escape(prevValue)}"]`)) {
      busSelector.value = prevValue;
    }
  }
  renderBusSelectorOptions();

  async function initMapEngine() {
    try {
      const loaded = await SmartBusGoogleMaps.load(["maps", "marker"]);
      const { Map } = loaded.maps;
      gMapId = loaded.config.mapId || "DEMO_MAP_ID";
      gAdvancedMarkerSupported = Boolean(loaded.marker.AdvancedMarkerElement);
      gMap = new Map(googleMapEl, {
        center: { lat: 13.4, lng: 74.72 },
        zoom: 10,
        mapId: gMapId,
        streetViewControl: false,
        mapTypeControl: true,
        mapTypeControlOptions: {
          mapTypeIds: [google.maps.MapTypeId.ROADMAP, google.maps.MapTypeId.SATELLITE, google.maps.MapTypeId.HYBRID]
        },
        mapTypeId: google.maps.MapTypeId.HYBRID,
        fullscreenControl: true,
        zoomControl: true
      });
      gInfoWindow = new google.maps.InfoWindow();
      mapEngine = "google";
      googleMapEl.classList.remove("d-none");
      fallbackMapEl.classList.add("d-none");
    } catch (error) {
      if (window.L) {
        initLeafletMap();
      } else {
        mapEngine = "fallback";
        googleMapEl.classList.add("d-none");
        fallbackMapEl.classList.remove("d-none");
        mapUnavailableMessage.classList.add("d-none");
        showNotice(
          t("map.googleUnavailable", { msg: escapeHtml(trDyn(error.message)) }),
          { key: "map.googleUnavailable", vars: { msg: escapeHtml(trDyn(error.message)) } }
        );
      }
    }
  }

  function initLeafletMap() {
    mapEngine = "leaflet";
    googleMapEl.classList.remove("d-none");
    fallbackMapEl.classList.add("d-none");
    mapUnavailableMessage.classList.add("d-none");
    if (!lMap) {
      lMap = L.map(googleMapEl, { zoomControl: true }).setView([13.48, 74.71], 11);
      const streetLayer = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}", {
        maxZoom: 19,
        attribution: "Tiles &copy; Esri"
      });
      const satLayer = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
        maxZoom: 19,
        attribution: "Tiles &copy; Esri"
      });
      streetLayer.addTo(lMap);
      L.control.layers({ "Street Map": streetLayer, "Satellite": satLayer }).addTo(lMap);
      lOverlays = L.layerGroup().addTo(lMap);
    }
    setTimeout(() => lMap && lMap.invalidateSize(), 60);
    noticeBanner.classList.add("d-none");
  }

  function stopLivePolling() {
    if (livePollTimer) {
      clearInterval(livePollTimer);
      livePollTimer = null;
    }
  }

  function createLeafletBusIcon() {
    return L.divIcon({
      className: "smartbus-leaflet-bus-icon",
      html: `<div style="width:36px;height:36px;border-radius:50%;background:#0b5ed7;color:#fff;border:3px solid #fff;box-shadow:0 4px 12px rgba(11,94,215,0.45);display:flex;align-items:center;justify-content:center;font-size:17px;"><i class="bi bi-bus-front-fill"></i></div>`,
      iconSize: [36, 36],
      iconAnchor: [18, 18]
    });
  }

  function placeLeafletBus(lat, lng, popupHtml = "") {
    if (!lMap || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
    currentBusLatLng = { lat, lng };
    if (!lBusMarker) {
      lBusMarker = L.marker([lat, lng], { icon: createLeafletBusIcon(), zIndexOffset: 1000 }).addTo(lMap);
    } else {
      lBusMarker.setLatLng([lat, lng]);
    }
    if (popupHtml) lBusMarker.bindPopup(popupHtml);
    centerBusBtn.classList.remove("d-none");
    currentCoordsEl.textContent = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
  }

  function interpolateRoadPoint(fraction) {
    if (!gRoutePath.length) return null;
    const f = Math.max(0, Math.min(1, fraction));
    const targetDist = f * gRouteLengthMeters;
    for (let i = 1; i < gRouteCumulativeMeters.length; i++) {
      if (gRouteCumulativeMeters[i] >= targetDist) {
        const segStart = gRouteCumulativeMeters[i - 1];
        const segLen = Math.max(1e-6, gRouteCumulativeMeters[i] - segStart);
        const r = (targetDist - segStart) / segLen;
        const a = gRoutePath[i - 1];
        const b = gRoutePath[i];
        return { lat: a.lat + (b.lat - a.lat) * r, lng: a.lng + (b.lng - a.lng) * r };
      }
    }
    return gRoutePath[gRoutePath.length - 1];
  }

  function haversineMeters(a, b) {
    const R = 6371008.8;
    const toRad = (deg) => (deg * Math.PI) / 180;
    const dLat = toRad(b.lat - a.lat);
    const dLng = toRad(b.lng - a.lng);
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
  }

  function formatEta(seconds) {
    const s = Math.max(0, Math.round(seconds || 0));
    const mins = Math.floor(s / 60);
    const rem = s % 60;
    if (i18n && i18n.isKannada()) {
      return mins > 0 ? `${mins} ನಿಮಿಷ ${rem} ಸೆ.` : `${rem} ಸೆ.`;
    }
    return mins > 0 ? `${mins} min ${rem}s` : `${rem}s`;
  }

  function applyLiveStatusPayload(live, routeData) {
    if (!live || !routeData) return;
    lastLivePayload = live;
    lastGpsUpdateEl.textContent = `${live.server_time} IST`;
    const progress = Math.max(0, Math.min(1, Number(live.progress) || 0));

    if (live.status === "in_transit") {
      trackingStatusBadge.className = "tracking-pill live";
      trackingStatusBadge.innerHTML = `<span class="status-dot"></span>${escapeHtml(t("map.liveScheduleBadge"))}`;
      trackingStatusMessage.textContent = t("map.liveInTransit", {
        cur: trStop(live.current_stop),
        nxt: trStop(live.next_stop),
        eta: formatEta(live.eta_next_seconds)
      });
      const pt = interpolateRoadPoint(progress) || (Number.isFinite(live.lat) && Number.isFinite(live.lng) ? { lat: live.lat, lng: live.lng } : null);
      if (pt && mapEngine === "leaflet") {
        placeLeafletBus(
          pt.lat,
          pt.lng,
          `<strong>${escapeHtml(routeData.busName)}</strong><br>${t("map.popupEnRoute", { stop: escapeHtml(trStop(live.next_stop)) })}<br>${escapeHtml(t("map.popupEta", { eta: formatEta(live.eta_next_seconds) }))}<br><small>${escapeHtml(t("map.popupRealTime", { time: live.server_time }))}</small>`
        );
      }
      updateJourneyProgress(progress, { started: true, messageKey: "map.liveApproaching", messageVars: { time: live.server_time, stop: trStop(live.next_stop) } });
    } else if (live.status === "before_departure") {
      trackingStatusBadge.className = "tracking-pill unavailable";
      trackingStatusBadge.innerHTML = `<span class="status-dot"></span>${escapeHtml(t("map.liveScheduledBadge"))}`;
      trackingStatusMessage.textContent = t("map.liveBeforeDep", {
        stop: trStop(live.current_stop),
        eta: formatEta(live.starts_in_seconds),
        time: live.server_time
      });
      const pt = gRoutePath[0] || (Number.isFinite(live.lat) && Number.isFinite(live.lng) ? { lat: live.lat, lng: live.lng } : null);
      if (pt && mapEngine === "leaflet") {
        placeLeafletBus(
          pt.lat,
          pt.lng,
          `<strong>${escapeHtml(routeData.busName)}</strong><br>${escapeHtml(t("map.popupAt", { stop: trStop(live.current_stop) }))}<br><small>${escapeHtml(t("map.popupStartsIn", { eta: formatEta(live.starts_in_seconds) }))}</small>`
        );
      }
      updateJourneyProgress(0, { started: false, messageKey: "map.liveScheduledHint", messageVars: { eta: formatEta(live.starts_in_seconds), time: live.server_time } });
    } else if (live.status === "completed") {
      trackingStatusBadge.className = "tracking-pill unavailable";
      trackingStatusBadge.innerHTML = `<span class="status-dot"></span>${escapeHtml(t("map.liveCompletedBadge"))}`;
      trackingStatusMessage.textContent = t("map.liveCompletedMsg", {
        stop: trStop(live.current_stop),
        time: live.server_time
      });
      const pt = gRoutePath[gRoutePath.length - 1] || (Number.isFinite(live.lat) && Number.isFinite(live.lng) ? { lat: live.lat, lng: live.lng } : null);
      if (pt && mapEngine === "leaflet") {
        placeLeafletBus(
          pt.lat,
          pt.lng,
          `<strong>${escapeHtml(routeData.busName)}</strong><br>${escapeHtml(t("map.popupArrived", { stop: trStop(live.current_stop) }))}`
        );
      }
      updateJourneyProgress(1, { started: true, messageKey: "map.liveCompletedHint", messageVars: { stop: trStop(live.current_stop), time: live.server_time } });
    }
  }

  async function pollLiveBusStatus(routeData) {
    if (!routeData || !routeData.busId || simulationPlaying || simulationElapsedMs > 0) return;
    try {
      const cfg = window.SMARTBUS_CONFIG || {};
      const base = String(cfg.API_BASE_URL || "http://127.0.0.1:8000/api").replace(/\/$/, "");
      const params = new URLSearchParams({
        service_id: routeData.busId,
        from: routeData.from || "",
        to: routeData.to || ""
      });
      const res = await fetch(`${base}/maps/live/?${params.toString()}`, { headers: { Accept: "application/json" } });
      if (!res.ok) return;
      const live = await res.json();
      applyLiveStatusPayload(live, routeData);
    } catch (err) {
      // Keep map functional even if live poll fails briefly.
    }
  }

  async function renderLeafletRoute(routeData) {
    stopLivePolling();
    if (!lMap) initLeafletMap();
    lOverlays.clearLayers();
    lStopMarkers = [];
    if (lBusMarker) {
      lMap.removeLayer(lBusMarker);
      lBusMarker = null;
    }
    const validStops = (routeData.stops || []).filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lng));
    if (!validStops.length) {
      showNotice(escapeHtml(t("map.noVerifiedCoords")), { key: "map.noVerifiedCoords", vars: {} });
      return;
    }

    let pathCoords = validStops.map((s) => ({ lat: s.lat, lng: s.lng }));
    let routeProvider = "stops_fallback";
    let distanceMeters = 0;
    const hasScheduleDuration = computeScheduleDurationMs(routeData) > 0 || parseDurationTextToMs(routeData.duration) > 0;
    let durationText = hasScheduleDuration
      ? (routeData.duration || formatDurationLabelFromMs(computeScheduleDurationMs(routeData)))
      : "";
    let roadSeconds = 0;

    try {
      const road = await SmartBusAPI.getGoogleRoute({ busId: routeData.busId, from: routeData.from, to: routeData.to });
      if (Array.isArray(road.coordinates) && road.coordinates.length >= 2) {
        pathCoords = road.coordinates.map(([lat, lng]) => ({ lat: Number(lat), lng: Number(lng) }));
        routeProvider = road.provider || "osrm";
      }
      if (Number.isFinite(road.distance_meters) && road.distance_meters > 0) {
        distanceMeters = road.distance_meters;
        lastDistanceMeters = distanceMeters;
        panelDistance.textContent = `${(distanceMeters / 1000).toFixed(1)} km`;
        lastDistanceSourceKey = routeProvider === "osrm" ? "map.providerOsrm" : (routeProvider === "google" ? "map.providerGoogle" : "map.providerStopDist");
        panelDistanceSource.textContent = t(lastDistanceSourceKey);
      }
      if (road.duration && String(road.duration).endsWith("s")) {
        const secs = parseInt(road.duration, 10);
        if (Number.isFinite(secs) && secs > 0) {
          roadSeconds = secs;
          if (!hasScheduleDuration) {
            durationText = formatDurationLabelFromMs(secs * 1000);
            lastDurationRaw = durationText;
            panelDuration.textContent = trDyn(durationText);
            lastDurationSourceKey = routeProvider === "osrm" ? "map.durationRealEta" : "map.durationRoadEst";
            panelDurationSource.textContent = t(lastDurationSourceKey);
          }
        }
      }
    } catch (err) {
      // Fallback to straight stop-to-stop line
    }

    // Store cumulative path for smooth animation & real-time interpolation
    gRoutePath = pathCoords;
    gRouteCumulativeMeters = [0];
    for (let i = 1; i < pathCoords.length; i++) {
      gRouteCumulativeMeters.push(gRouteCumulativeMeters[i - 1] + haversineMeters(pathCoords[i - 1], pathCoords[i]));
    }
    gRouteLengthMeters = gRouteCumulativeMeters[gRouteCumulativeMeters.length - 1] || 1;
    // Guarantee distance & ETA are always displayed even if external routing falls back.
    if (!distanceMeters && gRouteLengthMeters > 0) {
      distanceMeters = gRouteLengthMeters;
      lastDistanceMeters = distanceMeters;
      panelDistance.textContent = `${(distanceMeters / 1000).toFixed(1)} km`;
      lastDistanceSourceKey = "map.providerEstDist";
      panelDistanceSource.textContent = t(lastDistanceSourceKey);
    }
    if (!durationText && distanceMeters > 0) {
      const estMins = Math.max(1, Math.round((distanceMeters / 1000) / 35 * 60));
      durationText = formatDurationLabelFromMs(estMins * 60000);
      lastDurationRaw = durationText;
      panelDuration.textContent = trDyn(durationText);
      lastDurationSourceKey = "map.durationEstTravel";
      panelDurationSource.textContent = t(lastDurationSourceKey);
    }
    simulationDurationMs = resolveRouteDurationMs(routeData, roadSeconds, distanceMeters);
    simulationElapsedMs = Math.max(0, Math.min(simulationDurationMs, simulationElapsedMs));
    updateSimTimerDisplay(true);
    gRouteStopProgress = validStops.map((s) => {
      let bestIdx = 0;
      let bestDist = Infinity;
      for (let i = 0; i < pathCoords.length; i++) {
        const d = haversineMeters({ lat: s.lat, lng: s.lng }, pathCoords[i]);
        if (d < bestDist) { bestDist = d; bestIdx = i; }
      }
      return gRouteCumulativeMeters[bestIdx] / gRouteLengthMeters;
    });

    // Draw road polyline (casing + bright primary line)
    const latlngs = pathCoords.map((p) => [p.lat, p.lng]);
    L.polyline(latlngs, { color: "#0b3b68", weight: 8, opacity: 0.35 }).addTo(lOverlays);
    L.polyline(latlngs, { color: "#0d6efd", weight: 5, opacity: 0.95 }).addTo(lOverlays);

    // Draw numbered stop markers
    validStops.forEach((stop, idx) => {
      const isStart = idx === 0;
      const isEnd = idx === validStops.length - 1;
      const bg = isStart ? "#198754" : (isEnd ? "#fd7e14" : "#0d6efd");
      const icon = L.divIcon({
        className: "smartbus-leaflet-stop-icon",
        html: `<div style="width:26px;height:26px;border-radius:50%;background:${bg};color:#fff;border:2px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,0.3);font-size:11px;font-weight:700;display:flex;align-items:center;justify-content:center;">${idx + 1}</div>`,
        iconSize: [26, 26],
        iconAnchor: [13, 13]
      });
      const marker = L.marker([stop.lat, stop.lng], { icon }).addTo(lOverlays);
      const timeText = [stop.arrival && t("map.arrShort", { time: stop.arrival }), stop.departure && t("map.depShort", { time: stop.departure })].filter(Boolean).join(" · ") || t("map.popupScheduledStop");
      marker.bindPopup(`<strong>${escapeHtml(trStop(stop.name))}</strong><br><small>${escapeHtml(t("modal.stopSeq", { seq: stop.order || (idx + 1) }))} · ${escapeHtml(timeText)}</small><br><small class="text-muted">${stop.lat.toFixed(5)}, ${stop.lng.toFixed(5)}</small>`);
      lStopMarkers[idx] = marker;
    });

    lBounds = L.latLngBounds(latlngs);
    lMap.fitBounds(lBounds, { padding: [42, 42] });
    setTimeout(() => lMap && lMap.invalidateSize(), 60);

    // Enable interactive Play/Pause simulation
    simulatedBusToggle.disabled = false;
    lastNoticeState = null;
    noticeBanner.classList.add("d-none");

    if (simulationElapsedMs > 0 && gRoutePath.length) {
      const progress = Math.max(0, Math.min(1, simulationElapsedMs / simulationDurationMs));
      const point = interpolateRoadPoint(progress);
      if (point) setSimulatedPosition(point);
      centerBusBtn.classList.remove("d-none");
      const completed = progress >= 1;
      updateJourneyProgress(progress, {
        started: true,
        messageKey: completed ? "map.simCompleteProgress" : "map.simPausedProgress"
      });
      setSimStatus(
        completed ? "map.simReached" : "map.simPausedStatus",
        completed ? { timer: formatSimulationClock(simulationDurationMs) } : {}
      );
    } else {
      setSimStatus(routeProvider === "osrm" ? "map.osrmLoaded" : "map.savedRouteLoaded");
      await pollLiveBusStatus(routeData);
    }
    livePollTimer = setInterval(() => pollLiveBusStatus(routeData), 5000);
  }
  // ---------- Google Maps Helpers ----------
  function clearGoogleOverlays() {
    gStopMarkers.filter(Boolean).forEach((m) => {
      if (m.setMap) m.setMap(null);
      else m.map = null;
    });
    gStopMarkers = [];
    gPolylines.forEach((p) => p.setMap(null));
    gPolylines = [];
    if (gBusMarker) {
      if (gBusMarker.setMap) gBusMarker.setMap(null);
      else gBusMarker.map = null;
      gBusMarker = null;
    }
  }

  function stopSimulation(reset = true) {
    if (simulationFrame) cancelAnimationFrame(simulationFrame);
    simulationFrame = null;
    simulationPlaying = false;
    if (reset) simulationElapsedMs = 0;
    simulatedBusToggle.innerHTML = t("map.play");
    updateSimTimerDisplay(true);
  }

  function setSimulatedPosition(position) {
    if (mapEngine === "leaflet") {
      placeLeafletBus(position.lat, position.lng, t("map.popupSimBus"));
      return;
    }
    if (!gBusMarker) updateGoogleBusMarker(position);
    else if (gBusMarker.setPosition) gBusMarker.setPosition(position);
    else gBusMarker.position = position;
    if (gBusMarker.setTitle) gBusMarker.setTitle(t("map.demoDesc"));
    else gBusMarker.title = t("map.demoDesc");
    currentBusLatLng = position;
  }

  function routePointAtProgress(progress, spherical) {
    const targetMeters = progress * gRouteLengthMeters;
    let segment = gRouteCumulativeMeters.findIndex((distance) => distance >= targetMeters);
    if (segment < 1) segment = 1;
    if (segment >= gRoutePath.length) return gRoutePath[gRoutePath.length - 1];
    const startMeters = gRouteCumulativeMeters[segment - 1];
    const segmentMeters = gRouteCumulativeMeters[segment] - startMeters;
    const fraction = segmentMeters > 0 ? (targetMeters - startMeters) / segmentMeters : 0;
    return spherical.interpolate(gRoutePath[segment - 1], gRoutePath[segment], fraction);
  }

  function getNextSimulatedStop(progress, spherical) {
    const stops = activeRouteData?.stops || [];
    const nextIndex = gRouteStopProgress.findIndex((stopFraction) => stopFraction > progress + 0.002);
    return nextIndex < 0 ? null : stops[nextIndex];
  }

  function simulationStorageKey(routeData = activeRouteData) {
    if (!routeData?.busId) return null;
    return `${SIMULATION_STORAGE_PREFIX}${routeData.busId}:${encodeURIComponent(routeData.from || "")}:${encodeURIComponent(routeData.to || "")}`;
  }

  function persistSimulationState(playing = simulationPlaying, force = false) {
    const key = simulationStorageKey();
    const now = performance.now();
    if (!key || (!force && now - lastSimulationPersistAt < 1000)) return;
    try {
      sessionStorage.setItem(key, JSON.stringify({
        elapsedMs: simulationElapsedMs,
        durationMs: simulationDurationMs,
        playing
      }));
      lastSimulationPersistAt = now;
    } catch (error) {
      // The active-page tracker still works if browser storage is unavailable.
    }
  }

  function restoreSimulationState(routeData) {
    simulationDurationMs = resolveRouteDurationMs(routeData);
    simulationElapsedMs = 0;
    const key = simulationStorageKey(routeData);
    if (!key) {
      updateSimTimerDisplay(true);
      return;
    }
    try {
      const saved = JSON.parse(sessionStorage.getItem(key) || "null");
      if (!saved || !Number.isFinite(Number(saved.elapsedMs))) {
        updateSimTimerDisplay(true);
        return;
      }
      if (Number.isFinite(Number(saved.durationMs)) && Number(saved.durationMs) > 0 && simulationDurationMs === DEFAULT_SIMULATION_DURATION_MS) {
        simulationDurationMs = Number(saved.durationMs);
      }
      simulationElapsedMs = Math.max(0, Math.min(simulationDurationMs, Number(saved.elapsedMs)));
    } catch (error) {
      simulationElapsedMs = 0;
    }
    updateSimTimerDisplay(true);
  }

  function journeyStopStates(progress, started) {
    const stops = activeRouteData?.stops || [];
    if (!stops.length) return { states: [], currentIndex: -1, completedCount: 0, percent: 0 };
    const percent = Math.max(0, Math.min(100, progress * 100));
    if (started && progress >= 1) {
      return { states: stops.map(() => "completed"), currentIndex: -1, completedCount: stops.length, percent: 100 };
    }

    const fractions = stops.map((_, index) => Number.isFinite(gRouteStopProgress[index])
      ? gRouteStopProgress[index]
      : (stops.length < 2 ? 0 : index / (stops.length - 1)));
    let nextIndex = fractions.findIndex((fraction) => fraction > progress + 0.002);
    if (nextIndex < 0) nextIndex = stops.length - 1;
    const currentIndex = started ? Math.max(0, nextIndex - 1) : 0;
    const states = stops.map((_, index) => index < currentIndex ? "completed" : index === currentIndex ? "current" : "upcoming");
    return { states, currentIndex, completedCount: currentIndex, percent };
  }

  function updateJourneyProgress(progress, { started = false, message = "", messageKey = "", messageVars = {} } = {}) {
    lastProgressState = { progress, started, message, messageKey, messageVars };
    const stops = activeRouteData?.stops || [];
    const view = journeyStopStates(progress, started);
    const current = view.currentIndex >= 0 ? stops[view.currentIndex] : null;
    const displayPercent = view.percent >= 100 ? 100 : Math.min(99, Math.round(view.percent));
    journeyProgressRoute.textContent = `${activeRouteData ? trStop(activeRouteData.from) : "--"} → ${activeRouteData ? trStop(activeRouteData.to) : "--"}`;
    journeyCurrentStop.textContent = current ? trStop(current.name) : (view.percent >= 100 ? t("map.destReached") : "--");
    journeyProgressFill.style.width = `${view.percent.toFixed(1)}%`;
    journeyProgressBar.setAttribute("aria-valuenow", String(displayPercent));
    journeyProgressPercent.textContent = `${displayPercent}%`;
    journeyProgressStopCount.textContent = t("map.stopsCountSummary", { done: view.completedCount, total: stops.length });
    if (messageKey) journeyProgressStatus.textContent = t(messageKey, messageVars);
    else if (message) journeyProgressStatus.textContent = message;
    else if (view.percent >= 100) journeyProgressStatus.textContent = t("map.simCompleteProgress");
    else if (!started) journeyProgressStatus.textContent = t("map.simNotStarted", { stop: stops[0] ? trStop(stops[0].name) : "" });
    else journeyProgressStatus.textContent = t("map.simTravelling", { stop: current ? trStop(current.name) : trStop(activeRouteData?.to || "") });

    document.querySelectorAll(".route-stop-row[data-stop-idx]").forEach((row) => {
      const index = Number(row.dataset.stopIdx);
      const status = view.states[index] || "upcoming";
      row.dataset.journeyStatus = status;
      const label = row.querySelector(".stop-progress-state");
      if (label) label.textContent = status === "current" ? t("map.statusCurrentStop") : status === "completed" ? t("map.statusCompleted") : t("map.statusUpcoming");
    });
    updateStopMarkerStates(view.states);
  }

  function updateStopMarkerStates(states) {
    const colors = { completed: "#10b981", current: "#f59e0b", upcoming: "#94a3b8" };
    gStopMarkers.forEach((marker, index) => {
      if (!marker) return;
      const status = states[index] || "upcoming";
      const stop = activeRouteData?.stops?.[index];
      marker.setTitle?.(`${stop?.name || "Bus stop"} · ${status}`);
      if (marker.content) {
        marker.content.className = `gmap-stop-pin is-${status}`;
      } else if (marker.setIcon && window.google?.maps?.SymbolPath) {
        const isEndpoint = index === 0 || index === gStopMarkers.length - 1;
        marker.setIcon({
          path: window.google.maps.SymbolPath.CIRCLE,
          scale: isEndpoint ? 11 : 9,
          fillColor: colors[status],
          fillOpacity: 1,
          strokeColor: "#ffffff",
          strokeWeight: 2.5,
        });
      }
    });
  }

  window.addEventListener("pagehide", () => {
    if (!simulationPlaying) return;
    simulationElapsedMs = Math.max(0, Math.min(simulationDurationMs, (performance.now() - simulationStartedAt) * simulationSpeed));
    persistSimulationState(false, true);
  });

  async function toggleSimulation() {
    if (!gRoutePath.length || (mapEngine !== "google" && mapEngine !== "leaflet")) return;
    if (simulationPlaying) {
      simulationElapsedMs = Math.max(0, Math.min(simulationDurationMs, (performance.now() - simulationStartedAt) * simulationSpeed));
      stopSimulation(false);
      persistSimulationState(false, true);
      updateJourneyProgress(simulationElapsedMs / simulationDurationMs, {
        started: true,
        messageKey: "map.simPausedProgress"
      });
      setSimStatus("map.simPausedStatus");
      return;
    }

    if (mapEngine === "leaflet") {
      if (simulationElapsedMs >= simulationDurationMs) {
        simulationElapsedMs = 0;
        updateSimTimerDisplay(true);
        updateJourneyProgress(0, { started: false });
      }
      simulationPlaying = true;
      simulationStartedAt = performance.now() - simulationElapsedMs / simulationSpeed;
      simulatedBusToggle.innerHTML = t("map.pause");
      centerBusBtn.classList.remove("d-none");
      setSimStatus("map.simMoving");

      const animateLeaflet = (now) => {
        if (!simulationPlaying) return;
        simulationElapsedMs = Math.max(0, Math.min(simulationDurationMs, (now - simulationStartedAt) * simulationSpeed));
        const progress = simulationElapsedMs / simulationDurationMs;
        const timerText = formatSimulationTimerPair(simulationElapsedMs, simulationDurationMs);
        updateSimTimerDisplay();
        const point = interpolateRoadPoint(progress);
        if (point) setSimulatedPosition(point);
        updateJourneyProgress(progress, { started: true });
        persistSimulationState(true);
        const stopIdx = gRouteStopProgress.findIndex((p) => p > progress);
        const nextStop = stopIdx >= 0 ? activeRouteData?.stops?.[stopIdx] : null;
        const nextLabel = nextStop ? trStop(nextStop.name) : t("map.destReached");
        setSimStatus("map.simNextStop", { label: nextLabel, speed: simulationSpeed, timer: timerText });
        if (progress < 1) {
          simulationFrame = requestAnimationFrame(animateLeaflet);
        } else {
          simulationElapsedMs = simulationDurationMs;
          stopSimulation(false);
          persistSimulationState(false, true);
          updateJourneyProgress(1, { started: true });
          updateSimTimerDisplay(true);
          setSimStatus("map.simReached", { timer: formatSimulationClock(simulationDurationMs) });
        }
      };
      simulationFrame = requestAnimationFrame(animateLeaflet);
      return;
    }

    const { spherical } = await google.maps.importLibrary("geometry");
    if (!gRouteLengthMeters || !spherical?.interpolate) {
      setSimStatus("", {}, trDyn("Simulation unavailable because the road path has no measurable length."));
      return;
    }
    if (simulationElapsedMs >= simulationDurationMs) {
      simulationElapsedMs = 0;
      updateSimTimerDisplay(true);
      updateJourneyProgress(0, { started: false });
    }
    simulationPlaying = true;
    simulationStartedAt = performance.now() - simulationElapsedMs / simulationSpeed;
    simulatedBusToggle.innerHTML = t("map.pause");
    centerBusBtn.classList.remove("d-none");
    if (!gBusMarker) setSimulatedPosition(gRoutePath[0]);
    setSimStatus("map.simMoving");

    const animate = (now) => {
      if (!simulationPlaying) return;
      simulationElapsedMs = Math.max(0, Math.min(simulationDurationMs, (now - simulationStartedAt) * simulationSpeed));
      const progress = simulationElapsedMs / simulationDurationMs;
      const timerText = formatSimulationTimerPair(simulationElapsedMs, simulationDurationMs);
      updateSimTimerDisplay();
      const point = routePointAtProgress(progress, spherical);
      const position = { lat: point.lat(), lng: point.lng() };
      setSimulatedPosition(position);
      updateJourneyProgress(progress, { started: true });
      persistSimulationState(true);
      const nextStop = getNextSimulatedStop(progress, spherical);
      const nextEta = nextStop?.arrival || nextStop?.departure || nextStop?.arrivalTime || nextStop?.departureTime || "";
      const nextLabel = nextStop ? `${trStop(nextStop.name)}${nextEta ? ` – ${nextEta}` : ""}` : t("map.destReached");
      setSimStatus("map.simNextStop", { label: nextLabel, speed: simulationSpeed, timer: timerText });
      if (progress < 1) {
        simulationFrame = requestAnimationFrame(animate);
      } else {
        simulationElapsedMs = simulationDurationMs;
        stopSimulation(false);
        persistSimulationState(false, true);
        updateJourneyProgress(1, { started: true });
        updateSimTimerDisplay(true);
        setSimStatus("map.simCompleteStatus", { timer: formatSimulationClock(simulationDurationMs) });
      }
    };
    simulationFrame = requestAnimationFrame(animate);
  }

  simulatedBusToggle.addEventListener("click", () => {
    toggleSimulation().catch((error) => {
      setSimStatus("", {}, `Simulation unavailable: ${error.message}`);
    });
  });

  function createStopBadgeElement(labelText, roleClass) {
    const el = document.createElement("div");
    el.className = `gmap-stop-pin ${roleClass}`;
    el.textContent = labelText;
    return el;
  }

  function createBusMarkerElement() {
    const wrap = document.createElement("div");
    wrap.className = "gmap-live-bus-pin";
    wrap.innerHTML = `<i class="bi bi-bus-front-fill"></i>`;
    return wrap;
  }

  async function renderGoogleRoute(routeData) {
    stopSimulation(false);
    clearGoogleOverlays();
    gRoutePath = [];
    gRouteCumulativeMeters = [];
    gRouteStopProgress = [];
    gSpherical = null;
    gRouteLengthMeters = 0;
    simulatedBusToggle.disabled = true;
    setSimStatus("map.simWaitGoogle");
    const stops = routeData.stops || [];
    const locatedStops = stops.filter((stop) => Number.isFinite(stop.lat) && Number.isFinite(stop.lng));
    if (!locatedStops.length) {
      showNotice(escapeHtml(t("map.noVerifiedCoords")), { key: "map.noVerifiedCoords", vars: {} });
      setSimStatus("", {}, trDyn("Simulation unavailable because route stop coordinates are missing."));
      updateJourneyProgress(simulationElapsedMs / simulationDurationMs, {
        started: simulationElapsedMs > 0,
        message: simulationElapsedMs > 0
          ? "Saved simulated progress is shown, but stop coordinates are missing so the bus position cannot be restored."
          : "Journey not started. Simulation is unavailable because stop coordinates are missing."
      });
      return;
    }

    const bounds = new google.maps.LatLngBounds();
    locatedStops.forEach((stop) => bounds.extend({ lat: stop.lat, lng: stop.lng }));
    gCurrentBounds = bounds;

    try {
      const route = await SmartBusAPI.getGoogleRoute({
        busId: routeData.busId,
        from: searchFrom || routeData.from,
        to: searchTo || routeData.to
      });
      const routeStops = route.scheduled_stops || [];
      const orderMatches = routeStops.length === stops.length && routeStops.every((stop, index) =>
        stop.stopId === stops[index].id && Number(stop.order) === Number(stops[index].order)
      );
      if (!orderMatches) throw new Error("The route response stop order does not match the selected service timetable.");
      const { encoding, spherical } = await google.maps.importLibrary("geometry");
      gSpherical = spherical;
      const path = encoding.decodePath(route.encoded_polyline);
      if (!path.length) throw new Error("Google returned an empty road path.");
      if (stops.length < 2 || stops.some((stop) => !Number.isFinite(stop.lat) || !Number.isFinite(stop.lng))) {
        throw new Error("Every selected service stop needs valid coordinates before its road route can be shown.");
      }
      gRoutePath = path;
      gRouteCumulativeMeters = [0];
      for (let index = 1; index < path.length; index += 1) {
        gRouteCumulativeMeters.push(
          gRouteCumulativeMeters[index - 1] + spherical.computeDistanceBetween(path[index - 1], path[index])
        );
      }
      gRouteLengthMeters = gRouteCumulativeMeters[gRouteCumulativeMeters.length - 1] || 0;
      if (!gRouteLengthMeters) throw new Error("Google returned a road route with no measurable length.");
      let minimumPathIndex = 0;
      gRouteStopProgress = stops.map((stop) => {
        const point = new google.maps.LatLng(stop.lat, stop.lng);
        let closestIndex = minimumPathIndex;
        let closestDistance = Infinity;
        path.forEach((routePoint, index) => {
          if (index < minimumPathIndex) return;
          const distance = spherical.computeDistanceBetween(point, routePoint);
          if (distance < closestDistance) {
            closestDistance = distance;
            closestIndex = index;
          }
        });
        minimumPathIndex = closestIndex;
        return gRouteCumulativeMeters[closestIndex] / gRouteLengthMeters;
      });
      path.forEach((point) => bounds.extend(point));
      gPolylines = [new google.maps.Polyline({
        map: gMap, path, strokeColor: "#1769aa", strokeWeight: 5, strokeOpacity: 0.92
      })];
      gCurrentBounds = bounds;
      if (Number.isFinite(route.distance_meters)) {
        lastDistanceMeters = route.distance_meters;
        panelDistance.textContent = `${(route.distance_meters / 1000).toFixed(1)} km`;
        lastDistanceSourceKey = "map.providerGoogle";
        panelDistanceSource.textContent = t(lastDistanceSourceKey);
      }
      const seconds = Number.parseFloat(String(route.duration || "").replace(/s$/, ""));
      const hasScheduleDuration = computeScheduleDurationMs(routeData) > 0 || parseDurationTextToMs(routeData.duration) > 0;
      if (Number.isFinite(seconds) && seconds > 0 && !hasScheduleDuration) {
        lastDurationRaw = formatDurationLabelFromMs(seconds * 1000);
        panelDuration.textContent = trDyn(lastDurationRaw);
        lastDurationSourceKey = "map.durationRoadEst";
        panelDurationSource.textContent = t(lastDurationSourceKey);
      }
      simulationDurationMs = resolveRouteDurationMs(routeData, Number.isFinite(seconds) ? seconds : 0, route.distance_meters);
      simulationElapsedMs = Math.max(0, Math.min(simulationDurationMs, simulationElapsedMs));
      updateSimTimerDisplay(true);
      simulatedBusToggle.disabled = false;
      setSimStatus("map.googleReady");
    } catch (error) {
      gRoutePath = [];
      gRouteCumulativeMeters = [];
      gRouteStopProgress = [];
      gRouteLengthMeters = 0;
      setSimStatus("map.simWaitGoogle");
      showNotice(
        t("map.googleRouteUnavailable", { msg: escapeHtml(trDyn(error.message)) }),
        { key: "map.googleRouteUnavailable", vars: { msg: escapeHtml(trDyn(error.message)) } }
      );
    }

    let AdvancedMarkerElement = null;
    if (gAdvancedMarkerSupported) {
      ({ AdvancedMarkerElement } = await google.maps.importLibrary("marker"));
    }
    gStopMarkers = new Array(stops.length).fill(null);
    stops.forEach((stop, index) => {
      if (!Number.isFinite(stop.lat) || !Number.isFinite(stop.lng)) return;
      const isStart = index === 0;
      const isEnd = index === stops.length - 1;
      const roleClass = isStart ? "is-start" : isEnd ? "is-end" : "is-mid";
      const label = isStart ? "S" : isEnd ? "D" : String(index + 1);
      const position = { lat: stop.lat, lng: stop.lng };
      const title = `${trStop(stop.name)}${stop.time ? ` (${stop.time})` : ""}`;
      const marker = AdvancedMarkerElement
        ? new AdvancedMarkerElement({ map: gMap, position, title, content: createStopBadgeElement(label, roleClass) })
        : new google.maps.Marker({
            map: gMap, position, title,
            label: { text: label, color: "#ffffff", fontWeight: "700", fontSize: "11px" },
            icon: { path: google.maps.SymbolPath.CIRCLE, scale: isStart || isEnd ? 11 : 9,
              fillColor: isStart ? "#10b981" : isEnd ? "#f97316" : "#1769aa", fillOpacity: 1,
              strokeColor: "#ffffff", strokeWeight: 2.5 }
          });
      const openInfo = () => {
        gInfoWindow.setContent(`<div style="min-width:190px;font-family:Inter,'Noto Sans Kannada',sans-serif;"><strong style="color:#0b2545;font-size:13px;">${escapeHtml(trStop(stop.name))}</strong><div style="margin-top:6px;font-size:12px;color:#1769aa;font-weight:600;">${escapeHtml(t("modal.stopSeq", { seq: stop.order }))}</div><small>${escapeHtml(t("modal.arrivalLabel"))} ${escapeHtml(stop.arrival || t("common.notListed"))}</small><br><small>${escapeHtml(t("modal.departureLabel"))} ${escapeHtml(stop.departure || t("common.notListed"))}</small></div>`);
        gInfoWindow.open({ anchor: marker, map: gMap });
        highlightStopInPanel(index);
      };
      marker.addListener("click", openInfo);
      gStopMarkers[index] = marker;
    });
    if (stops.some((stop) => stop.lat == null || stop.lng == null)) {
      showNotice("<strong>Some timetable stops have no coordinates.</strong> They remain in the scheduled stop list but cannot be placed on the map or included in road routing.");
    }
    if (simulationElapsedMs > 0 && gRoutePath.length && gSpherical) {
      const point = routePointAtProgress(simulationElapsedMs / simulationDurationMs, gSpherical);
      setSimulatedPosition({ lat: point.lat(), lng: point.lng() });
      centerBusBtn.classList.remove("d-none");
      updateJourneyProgress(simulationElapsedMs / simulationDurationMs, {
        started: true,
        messageKey: "map.simPausedProgress"
      });
      setSimStatus("map.simPausedStatus");
    } else if (gRoutePath.length) {
      updateJourneyProgress(0, { started: false });
    } else {
      updateJourneyProgress(simulationElapsedMs / simulationDurationMs, {
        started: simulationElapsedMs > 0,
        messageKey: "map.simWaitGoogle"
      });
    }
    gMap.fitBounds(gCurrentBounds, 48);
  }
  function updateGoogleBusMarker(targetLatLng) {
    if (!gMap) return;
    if (!gBusMarker) {
      if (gAdvancedMarkerSupported && google.maps.marker?.AdvancedMarkerElement) {
        gBusMarker = new google.maps.marker.AdvancedMarkerElement({
          map: gMap,
          position: targetLatLng,
          title: activeRouteData?.busName || "Bus Location",
          content: createBusMarkerElement(),
          zIndex: 999
        });
      } else {
        gBusMarker = new google.maps.Marker({
          map: gMap,
          position: targetLatLng,
          title: activeRouteData?.busName || "Bus Location",
          zIndex: 999,
          icon: {
            path: google.maps.SymbolPath.FORWARD_CLOSED_ARROW,
            scale: 6,
            fillColor: "#0b2545",
            fillOpacity: 1,
            strokeColor: "#38bdf8",
            strokeWeight: 2
          }
        });
      }
      currentBusLatLng = targetLatLng;
      centerBusBtn.classList.remove("d-none");
      if (true) gMap.panTo(targetLatLng);
      return;
    }

    // Smoothly interpolate between previous position and new GPS position
    const startLat = currentBusLatLng ? currentBusLatLng.lat : targetLatLng.lat;
    const startLng = currentBusLatLng ? currentBusLatLng.lng : targetLatLng.lng;
    const startTime = performance.now();
    const duration = 680;

    if (busAnimFrame) cancelAnimationFrame(busAnimFrame);
    const animate = (now) => {
      const t = Math.min(1, (now - startTime) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      const lat = startLat + (targetLatLng.lat - startLat) * eased;
      const lng = startLng + (targetLatLng.lng - startLng) * eased;
      const pos = { lat, lng };

      if (gBusMarker.setPosition) gBusMarker.setPosition(pos);
      else gBusMarker.position = pos;

      currentBusLatLng = pos;
      if (t < 1) {
        busAnimFrame = requestAnimationFrame(animate);
      } else if (true) {
        gMap.panTo(targetLatLng);
      }
    };
    busAnimFrame = requestAnimationFrame(animate);
  }

  // ---------- Fallback Coordinate Preview Renderer ----------
  function projectLatLngBounds(stops) {
    const lats = stops.map((s) => s.lat);
    const lngs = stops.map((s) => s.lng);
    const minLat = Math.min(...lats);
    const maxLat = Math.max(...lats);
    const minLng = Math.min(...lngs);
    const maxLng = Math.max(...lngs);
    const padLat = Math.max(0.02, (maxLat - minLat) * 0.22);
    const padLng = Math.max(0.02, (maxLng - minLng) * 0.25);

    const lowLat = minLat - padLat;
    const highLat = maxLat + padLat;
    const lowLng = minLng - padLng;
    const highLng = maxLng + padLng;

    return (lat, lng) => ({
      x: 70 + ((lng - lowLng) / (highLng - lowLng)) * 660,
      y: 475 - ((lat - lowLat) / (highLat - lowLat)) * 410
    });
  }

  let fbProjectFn = null;

  function applyFallbackTransform() {
    const group = fallbackSvg.querySelector("#fbSceneGroup");
    if (!group) return;
    group.setAttribute(
      "transform",
      `translate(${fbView.tx}, ${fbView.ty}) scale(${fbView.scale})`
    );
  }

  function renderFallbackRoute(routeData) {
    fallbackPopup.classList.add("d-none");
    const stops = routeData.stops || [];
    mapUnavailableMessage.classList.add("d-none");
    fallbackSvg.classList.remove("d-none");
    fallbackMapEl.querySelector(".fallback-zoom-controls")?.classList.remove("d-none");
    fallbackMapEl.querySelector(".fallback-legend")?.classList.remove("d-none");

    if (stops.length < 2) {
      fbStopsProjected = [];
      fallbackSvg.innerHTML = `<rect width="800" height="540" fill="#263b31"/><text x="400" y="260" text-anchor="middle" fill="#ffffff" font-size="18">At least two scheduled stops are needed to draw this route.</text>`;
      showNotice("<strong>Route preview is limited:</strong> at least two scheduled stops are needed to draw this route.");
      return;
    }

    // This fallback is a sequence diagram, so source and destination stay at opposite ends
    // even when their real coordinates are close together or unavailable.
    fbProjectFn = null;
    fbStopsProjected = stops.map((stop, index) => ({
      ...stop,
      x: 78 + (index / (stops.length - 1)) * 644,
      y: 270 - 24 * (index / (stops.length - 1))
        + 30 * Math.sin((index / (stops.length - 1)) * Math.PI * 2),
    }));
    const points = fbStopsProjected.filter(Boolean);
    let routePath = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
    if (points.length === 2) {
      const [start, end] = points;
      const dx = end.x - start.x;
      routePath += ` C ${(start.x + dx * 0.34).toFixed(1)} ${(start.y - 24).toFixed(1)}, ${(start.x + dx * 0.66).toFixed(1)} ${(end.y + 24).toFixed(1)}, ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;
    } else {
      points.slice(1).forEach((point, index) => {
        const previous = points[index];
        const before = points[Math.max(0, index - 1)];
        const after = points[Math.min(points.length - 1, index + 2)];
        const c1x = previous.x + (point.x - before.x) / 6;
        const c1y = previous.y + (point.y - before.y) / 6;
        const c2x = point.x - (after.x - previous.x) / 6;
        const c2y = point.y - (after.y - previous.y) / 6;
        routePath += ` C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${point.x.toFixed(1)} ${point.y.toFixed(1)}`;
      });
    }

    const placedLabels = [];
    const nodes = fbStopsProjected.map((stop, index) => {
      if (!stop) return "";
      const isStart = index === 0;
      const isEnd = index === stops.length - 1;
      const startPrefix = i18n?.isKannada() ? "ಆರಂಭ · " : "START · ";
      const endPrefix = i18n?.isKannada() ? "ಅಂತ್ಯ · " : "END · ";
      const label = `${isStart ? startPrefix : isEnd ? endPrefix : `#${stop.order} · `}${trStop(stop.name)}`;
      const labelWidth = Math.min(178, Math.max(78, label.length * 6.1 + 18));
      const candidates = [
        { x: stop.x - labelWidth / 2, y: stop.y - 39 },
        { x: stop.x + 20, y: stop.y - 15 },
        { x: stop.x - labelWidth / 2, y: stop.y + 20 },
        { x: stop.x - labelWidth - 20, y: stop.y - 15 },
        { x: stop.x - labelWidth / 2, y: stop.y - 58 },
        { x: stop.x - labelWidth / 2, y: stop.y + 39 },
      ].map((box) => ({
        ...box,
        x: Math.max(8, Math.min(792 - labelWidth, box.x)),
        y: Math.max(42, Math.min(510, box.y)),
        width: labelWidth,
        height: 25,
      }));
      const overlaps = (box, other) => box.x < other.x + other.width + 7
        && box.x + box.width + 7 > other.x
        && box.y < other.y + other.height + 6
        && box.y + box.height + 6 > other.y;
      const labelBox = candidates.find((candidate) => !placedLabels.some((other) => overlaps(candidate, other)))
        || candidates[index % candidates.length];
      placedLabels.push(labelBox);
      const labelX = labelBox.x + labelBox.width / 2;
      const labelY = labelBox.y + labelBox.height / 2;
      return `<g class="fb-stop-node ${isStart ? "is-start" : isEnd ? "is-end" : ""}" data-stop-idx="${index}" role="button" tabindex="0" aria-label="${escapeHtml(t("map.roleStop", { num: stop.order }))}: ${escapeHtml(trStop(stop.name))}" style="cursor:pointer">
        <path d="M ${stop.x} ${stop.y} L ${labelX} ${labelY}" stroke="#17251e" stroke-width="3" opacity=".9"/>
        <path d="M ${stop.x} ${stop.y} L ${labelX} ${labelY}" stroke="#f8fafc" stroke-width="1.4" opacity=".95"/>
        <rect x="${labelBox.x}" y="${labelBox.y}" width="${labelBox.width}" height="${labelBox.height}" rx="8" fill="#f8fafc" fill-opacity=".96" stroke="#17324d" stroke-opacity=".5"/>
        <text x="${labelX}" y="${labelY + 4}" text-anchor="middle" fill="#102a43" font-size="10" font-weight="700">${escapeHtml(label)}</text>
        <circle cx="${stop.x}" cy="${stop.y}" r="14" fill="${isStart ? "#10b981" : isEnd ? "#f59e0b" : "#1769aa"}" stroke="#ffffff" stroke-width="4"/>
        <text x="${stop.x}" y="${stop.y + 4}" text-anchor="middle" fill="#ffffff" font-size="10" font-weight="800">${escapeHtml(stop.order)}</text>
      </g>`;
    }).join("");
    fallbackSvg.innerHTML = `<rect width="800" height="540" fill="#263b31"/>
      <path d="M-20 20 C105 70 135 10 256 52 S405 95 496 42 S695 36 820 86 L820 0 L-20 0Z" fill="#315344" opacity=".8"/>
      <path d="M-30 300 C90 246 178 335 270 300 S431 244 526 290 S705 345 830 268 L830 540 L-30 540Z" fill="#344b3b" opacity=".9"/>
      <path d="M-20 470 C105 416 168 492 265 450 S440 397 532 438 S690 495 820 420" fill="none" stroke="#193d58" stroke-width="72" opacity=".8"/>
      <g fill="none" stroke="#dbe4d4" stroke-linecap="round" opacity=".72">
        <path d="M-20 170 C95 205 116 126 225 160 S377 212 475 166 S660 125 820 177" stroke-width="5"/>
        <path d="M28 -20 C75 84 35 135 96 234 S142 387 106 560" stroke-width="3"/>
        <path d="M314 -20 C268 92 348 148 312 242 S280 414 342 560" stroke-width="4"/>
        <path d="M593 -20 C551 79 623 160 577 246 S548 411 612 560" stroke-width="3"/>
        <path d="M-20 365 C107 329 207 394 314 360 S510 330 610 369 S736 391 820 346" stroke-width="4"/>
        <path d="M-15 90 L815 432" stroke-width="2" opacity=".48"/>
      </g>
      <g id="fbSceneGroup"><path d="${routePath}" fill="none" stroke="#0d2232" stroke-width="15" stroke-linecap="round" stroke-linejoin="round" opacity=".82"/><path d="${routePath}" fill="none" stroke="#ffffff" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/><path d="${routePath}" fill="none" stroke="#a8d7ff" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>${nodes}<g id="fbLiveBusGroup" class="d-none"><circle r="11" fill="#102a43" stroke="#38bdf8" stroke-width="4"/></g></g>`;
    fbView.scale = 1;
    fbView.tx = 0;
    fbView.ty = 0;
    showNotice(t("map.linearDiagramNotice"), { key: "map.linearDiagramNotice", vars: {} });
  }

  function showFallbackStopPopup(index) {
    const stop = fbStopsProjected[index];
    if (!stop) return;
    fallbackPopup.innerHTML = `
      <div class="d-flex justify-content-between align-items-start gap-2">
        <div>
          <strong class="text-navy d-block small">${escapeHtml(trStop(stop.name))}</strong>
          <small class="text-muted d-block">${escapeHtml(trStop(stop.standName || ""))}</small>
          <span class="badge bg-primary-subtle text-primary-emphasis mt-1">${escapeHtml(t("modal.stopSeq", { seq: stop.order }))} · ${escapeHtml(stop.time || "")}</span>
        </div>
        <button type="button" class="btn-close btn-close-sm" id="closeFbPopup" aria-label="${escapeHtml(t("common.close"))}"></button>
      </div>`;
    fallbackPopup.classList.remove("d-none");
    document.getElementById("closeFbPopup")?.addEventListener("click", () => {
      fallbackPopup.classList.add("d-none");
    });
    highlightStopInPanel(index);
  }

  function updateFallbackBusMarker(targetLatLng) {
    if (!fbProjectFn) return;
    const busGroup = fallbackSvg.querySelector("#fbLiveBusGroup");
    if (!busGroup) return;
    const targetPt = fbProjectFn(targetLatLng.lat, targetLatLng.lng);
    busGroup.classList.remove("d-none");
    centerBusBtn.classList.remove("d-none");

    const startLat = currentBusLatLng ? currentBusLatLng.lat : targetLatLng.lat;
    const startLng = currentBusLatLng ? currentBusLatLng.lng : targetLatLng.lng;
    const startPt = fbProjectFn(startLat, startLng);
    const startTime = performance.now();
    const duration = 680;

    if (busAnimFrame) cancelAnimationFrame(busAnimFrame);
    const animate = (now) => {
      const t = Math.min(1, (now - startTime) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      const x = startPt.x + (targetPt.x - startPt.x) * eased;
      const y = startPt.y + (targetPt.y - startPt.y) * eased;
      busGroup.setAttribute("transform", `translate(${x.toFixed(1)}, ${y.toFixed(1)})`);
      currentBusLatLng = {
        lat: startLat + (targetLatLng.lat - startLat) * eased,
        lng: startLng + (targetLatLng.lng - startLng) * eased
      };
      if (true) {
        fbView.tx = 400 - x * fbView.scale;
        fbView.ty = 270 - y * fbView.scale;
        applyFallbackTransform();
      }
      if (t < 1) busAnimFrame = requestAnimationFrame(animate);
    };
    busAnimFrame = requestAnimationFrame(animate);
  }

  // Fallback map interactive click, drag & zoom
  fallbackSvg.addEventListener("click", (e) => {
    const node = e.target.closest(".fb-stop-node");
    if (!node) return;
    showFallbackStopPopup(parseInt(node.dataset.stopIdx, 10));
  });

  fallbackSvg.addEventListener("keydown", (e) => {
    const node = e.target.closest(".fb-stop-node");
    if (!node || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    showFallbackStopPopup(parseInt(node.dataset.stopIdx, 10));
  });

  fallbackSvg.addEventListener("mousedown", (e) => {
    if (e.target.closest(".fb-stop-node")) return;
    fbView.dragging = true;
    fbView.startX = e.clientX - fbView.tx;
    fbView.startY = e.clientY - fbView.ty;
  });

  window.addEventListener("mousemove", (e) => {
    if (!fbView.dragging) return;
    fbView.tx = e.clientX - fbView.startX;
    fbView.ty = e.clientY - fbView.startY;
    applyFallbackTransform();
  });

  window.addEventListener("mouseup", () => {
    fbView.dragging = false;
  });

  document.getElementById("fbZoomIn").addEventListener("click", () => {
    fbView.scale = Math.min(2.6, fbView.scale + 0.25);
    applyFallbackTransform();
  });
  document.getElementById("fbZoomOut").addEventListener("click", () => {
    fbView.scale = Math.max(0.75, fbView.scale - 0.25);
    applyFallbackTransform();
  });
  document.getElementById("fbZoomReset").addEventListener("click", () => {
    fbView.scale = 1;
    fbView.tx = 0;
    fbView.ty = 0;
    applyFallbackTransform();
  });

  // ---------- Bus Information Panel & Stop Interactions ----------
  function highlightStopInPanel(index) {
    document.querySelectorAll(".route-stop-row").forEach((row, idx) => {
      row.classList.toggle("active", idx === index);
    });
  }

  function focusStopOnMap(index) {
    if (!activeRouteData?.stops?.[index]) return;
    const stop = activeRouteData.stops[index];
    highlightStopInPanel(index);

    if (mapEngine === "leaflet" && lMap && Number.isFinite(stop.lat) && Number.isFinite(stop.lng)) {
      lMap.setView([stop.lat, stop.lng], Math.max(lMap.getZoom() || 12, 14), { animate: true });
      const marker = lStopMarkers[index];
      if (marker) marker.openPopup();
      return;
    }

    if (mapEngine === "google" && gMap) {
      gMap.panTo({ lat: stop.lat, lng: stop.lng });
      gMap.setZoom(Math.max(gMap.getZoom() || 11, 13));
      const marker = gStopMarkers[index];
      if (marker && gInfoWindow) {
        gInfoWindow.setContent(`
          <div style="min-width:170px;font-family:Inter,'Noto Sans Kannada',sans-serif;">
            <strong style="color:#0b2545;font-size:13px;">${escapeHtml(trStop(stop.name))}</strong><br>
            <small style="color:#64748b;">${escapeHtml(trStop(stop.standName || ""))}</small>
            <div style="margin-top:6px;font-size:12px;color:#1769aa;font-weight:600;">
              ${escapeHtml(t("modal.stopSeq", { seq: stop.order }))}<br>
              ${escapeHtml(t("modal.arrivalLabel"))} ${escapeHtml(stop.arrival || t("common.notListed"))}<br>
              ${escapeHtml(t("modal.departureLabel"))} ${escapeHtml(stop.departure || t("common.notListed"))}
            </div>
          </div>`);
        gInfoWindow.open({ anchor: marker, map: gMap });
      }
    } else {
      showFallbackStopPopup(index);
    }
  }

  function renderBusInfoPanel(routeData) {
    headerBusName.textContent = routeData.busName;
    headerBusNumber.textContent = routeData.busNumber;
    headerBusType.textContent = trDyn(routeData.busType);
    headerBusType.className = `bus-type-pill ${String(routeData.busType || "Service").toLowerCase()}`;
    headerCorridorLabel.textContent = t("map.headerSummary", {
      from: trStop(routeData.from),
      to: trStop(routeData.to),
      count: routeData.stops.length
    });

    const daysRaw = Array.isArray(routeData.days)
      ? (routeData.days.length ? routeData.days.join(", ") : "Not listed")
      : (routeData.days || "Not listed");
    panelDays.textContent = trDyn(daysRaw);
    panelSource.textContent = trStop(routeData.from);
    panelDeparture.textContent = routeData.departure || "—";
    panelDestination.textContent = trStop(routeData.to);
    panelArrival.textContent = routeData.arrival || "—";

    const scheduleDurationMs = computeScheduleDurationMs(routeData);
    const resolvedDurationLabel = routeData.duration || (scheduleDurationMs > 0 ? formatDurationLabelFromMs(scheduleDurationMs) : null);
    lastDurationRaw = resolvedDurationLabel;
    lastDurationSourceKey = resolvedDurationLabel
      ? (routeData.busId && scheduleDurationMs > 0 ? "map.scheduleData" : "map.durationSample")
      : "common.notProvided";
    panelDuration.textContent = resolvedDurationLabel ? trDyn(resolvedDurationLabel) : t("common.unavailable");
    panelDurationSource.textContent = t(lastDurationSourceKey);

    lastDistanceMeters = routeData.distanceKm ? Number(routeData.distanceKm) * 1000 : 0;
    lastDistanceSourceKey = routeData.distanceKm ? "map.distanceCorridor" : "common.notProvided";
    panelDistance.textContent = routeData.distanceKm ? `${routeData.distanceKm} km` : t("common.unavailable");
    panelDistanceSource.textContent = t(lastDistanceSourceKey);

    stopsCountBadge.textContent = t("common.stopsCount", { count: routeData.stops.length });
    const initialProgress = simulationElapsedMs / simulationDurationMs;
    const initialStopStates = journeyStopStates(initialProgress, simulationElapsedMs > 0).states;

    orderedStopsList.innerHTML = routeData.stops
      .map((s, idx) => {
        const inSegment =
          idx >= routeData.segmentStartIndex && idx <= routeData.segmentEndIndex;
        const roleLabel =
          idx === 0 ? t("map.roleOrigin") : idx === routeData.stops.length - 1 ? t("map.roleDest") : t("map.roleStop", { num: s.order });
        const statusLabel = initialStopStates[idx] === "current"
          ? t("map.statusCurrentStop")
          : initialStopStates[idx] === "completed" ? t("map.statusCompleted") : t("map.statusUpcoming");
        return `
          <button type="button" class="route-stop-row ${inSegment ? "in-segment" : ""}" data-stop-idx="${idx}" data-journey-status="${initialStopStates[idx] || "upcoming"}">
            <div class="stop-seq-dot">${s.order}</div>
            <div class="flex-grow-1 text-start">
              <strong class="d-block small text-navy">${escapeHtml(trStop(s.name))}</strong>
              <small class="text-muted d-block">${escapeHtml(trStop(s.standName || ""))}</small>
            </div>
            <div class="text-end">
              <span class="badge bg-primary-subtle text-primary-emphasis rounded-pill">#${s.order}</span>
              <small class="d-block text-muted" style="font-size:0.65rem;">${escapeHtml(t("map.arrShort", { time: s.arrival || "--" }))}</small>
              <small class="d-block text-muted" style="font-size:0.65rem;">${escapeHtml(t("map.depShort", { time: s.departure || "--" }))}</small>
              <small class="d-block text-muted" style="font-size:0.65rem;">${escapeHtml(roleLabel)} · <span class="stop-progress-state">${escapeHtml(statusLabel)}</span></small>
            </div>
          </button>`;
      })
      .join("");
    updateJourneyProgress(initialProgress, {
      started: simulationElapsedMs > 0,
      messageKey: simulationElapsedMs > 0 ? "map.simPausedProgress" : "map.progressInitial"
    });
  }

  orderedStopsList.addEventListener("click", (e) => {
    const row = e.target.closest(".route-stop-row");
    if (!row) return;
    focusStopOnMap(parseInt(row.dataset.stopIdx, 10));
  });

  // ---------- Tracking State Helpers ----------
  function setTrackingStatusUI(state, message) {
    const labelMap = {
      live: t("map.trackingLive"),
      connecting: t("map.trackingConnecting"),
      connected: t("map.trackingConnected"),
      unavailable: t("map.trackingUnavailablePill")
    };
    trackingStatusBadge.className = `tracking-pill ${state}`;
    trackingStatusBadge.innerHTML = `<span class="status-dot"></span>${escapeHtml(labelMap[state] || t("common.unavailable"))}`;
    trackingStatusMessage.textContent = trDyn(message);
  }

  function handleIncomingPosition(pos) {
    if (simulationPlaying) {
      simulationElapsedMs = Math.max(0, Math.min(simulationDurationMs, (performance.now() - simulationStartedAt) * simulationSpeed));
      stopSimulation(false);
      persistSimulationState(false, true);
      updateJourneyProgress(simulationElapsedMs / simulationDurationMs, {
        started: true,
        messageKey: "map.simPausedProgress"
      });
    }
    lastGpsUpdateEl.textContent = formatTimestamp(pos.timestamp);
    currentCoordsEl.textContent = `${pos.lat.toFixed(4)}, ${pos.lng.toFixed(4)}`;

    if (mapEngine === "google") {
      updateGoogleBusMarker({ lat: pos.lat, lng: pos.lng });
    } else {
      updateFallbackBusMarker({ lat: pos.lat, lng: pos.lng });
    }
  }

  function stopAllTracking() {
    stopLivePolling();
    lastLivePayload = null;
    if (simulationPlaying) {
      simulationElapsedMs = Math.max(0, Math.min(simulationDurationMs, (performance.now() - simulationStartedAt) * simulationSpeed));
      stopSimulation(false);
      persistSimulationState(false, true);
    } else {
      stopSimulation(false);
    }
    if (activeTrackingConn) {
      activeTrackingConn.disconnect();
      activeTrackingConn = null;
    }
    currentBusLatLng = null;
    centerBusBtn.classList.add("d-none");
    lastGpsUpdateEl.textContent = t("common.unavailable");
    currentCoordsEl.textContent = t("common.unavailable");
    setTrackingStatusUI("unavailable", t("map.trackingUnavailableMsg"));
  }

  fitRouteBtn.addEventListener("click", () => {
    if (mapEngine === "google" && gMap && gCurrentBounds) {
      gMap.fitBounds(gCurrentBounds, 48);
    } else if (mapEngine === "leaflet" && lMap && lBounds) {
      lMap.fitBounds(lBounds, { padding: [42, 42] });
    } else {
      fbView.scale = 1;
      fbView.tx = 0;
      fbView.ty = 0;
      applyFallbackTransform();
    }
  });

  centerBusBtn.addEventListener("click", () => {
    if (!currentBusLatLng) return;
    if (mapEngine === "google" && gMap) {
      gMap.panTo(currentBusLatLng);
      gMap.setZoom(13);
    } else if (mapEngine === "leaflet" && lMap) {
      lMap.setView([currentBusLatLng.lat, currentBusLatLng.lng], 14);
    }
  });

  // ---------- Load Selected Bus or Corridor Route ----------
  async function loadSelectedRoute({ busId, routeId }) {
    loadingOverlay.classList.remove("d-none");
    stopAllTracking();

    try {
      let data = null;
      if (routeId && !busId) {
        data = await SmartBusAPI.fetchCorridorRoute(routeId);
      } else {
        const chosenId = busId || allSchedules[0]?.id;
        if (chosenId) data = await SmartBusAPI.fetchBusRoute(chosenId, searchFrom || selectorFrom, searchTo || selectorTo);
      }

      if (!data) {
        activeRouteData = null;
        headerBusName.textContent = t("map.routeNotFound");
        headerCorridorLabel.textContent = t("map.selectAnotherBus");
        journeyProgressRoute.textContent = "-- → --";
        journeyCurrentStop.textContent = "--";
        journeyProgressPercent.textContent = "0%";
        journeyProgressStopCount.textContent = t("common.stopsCount", { count: 0 });
        journeyProgressFill.style.width = "0%";
        journeyProgressBar.setAttribute("aria-valuenow", "0");
        journeyProgressStatus.textContent = t("map.progressUnavailable");
        orderedStopsList.innerHTML = "";
        return;
      }

      activeRouteData = data;
      gRouteStopProgress = [];
      restoreSimulationState(data);
      if (busSelector.querySelector(`option[value="${CSS.escape(data.busId)}"]`)) {
        busSelector.value = data.busId;
      }

      renderBusInfoPanel(data);

      if (mapEngine === "google") {
        await renderGoogleRoute(data);
      } else if (mapEngine === "leaflet") {
        await renderLeafletRoute(data);
      } else {
        renderFallbackRoute(data);
        simulatedBusToggle.disabled = true;
        setSimStatus("map.schematicNoSim");
        updateJourneyProgress(simulationElapsedMs / simulationDurationMs, {
          started: simulationElapsedMs > 0,
          messageKey: simulationElapsedMs > 0 ? "map.schematicSaved" : "map.schematicNotStarted"
        });
      }

      // Attempt live GPS WebSocket connection (only overwrite status if real WebSocket URL is configured or not Leaflet schedule mode)
      if (mapEngine !== "leaflet" || (window.SMARTBUS_CONFIG && window.SMARTBUS_CONFIG.WS_BASE_URL)) {
        activeTrackingConn = SmartBusAPI.connectLiveTracking(data.busId, {
          onPosition: handleIncomingPosition,
          onStatus: setTrackingStatusUI
        });
      }
    } finally {
      loadingOverlay.classList.add("d-none");
    }
  }

  busSelector.addEventListener("change", () => {
    loadSelectedRoute({ busId: busSelector.value });
  });

  i18n?.onChange(() => {
    updateBackLink();
    renderBusSelectorOptions();
    const restartBtn = document.getElementById("simRestartBtn");
    if (restartBtn) restartBtn.title = t("map.restartTitle");
    const timerReadout = document.getElementById("simTimerReadout");
    if (timerReadout) timerReadout.title = t("map.simTimerTitle");
    if (lastNoticeState && !noticeBanner.classList.contains("d-none")) {
      showNotice(t(lastNoticeState.key, lastNoticeState.vars), lastNoticeState);
    }
    if (activeRouteData) {
      const savedDurationRaw = lastDurationRaw;
      const savedDurationSrc = lastDurationSourceKey;
      const savedDistMeters = lastDistanceMeters;
      const savedDistSrc = lastDistanceSourceKey;
      renderBusInfoPanel(activeRouteData);
      if (savedDurationRaw) {
        lastDurationRaw = savedDurationRaw;
        lastDurationSourceKey = savedDurationSrc;
        panelDuration.textContent = trDyn(savedDurationRaw);
        panelDurationSource.textContent = t(savedDurationSrc);
      }
      if (savedDistMeters > 0) {
        lastDistanceMeters = savedDistMeters;
        lastDistanceSourceKey = savedDistSrc;
        panelDistance.textContent = `${(savedDistMeters / 1000).toFixed(1)} km`;
        panelDistanceSource.textContent = t(savedDistSrc);
      }
      if (simulationPlaying) {
        simulatedBusToggle.innerHTML = t("map.pause");
      }
      if (lastSimStatusState.key) {
        setSimStatus(lastSimStatusState.key, lastSimStatusState.vars);
      }
      if (lastLivePayload && !simulationPlaying) {
        applyLiveStatusPayload(lastLivePayload, activeRouteData);
      } else {
        updateJourneyProgress(lastProgressState.progress, lastProgressState);
      }
      if (mapEngine === "fallback") {
        renderFallbackRoute(activeRouteData);
      } else if (mapEngine === "leaflet" && lStopMarkers.length) {
        (activeRouteData.stops || []).forEach((stop, idx) => {
          const m = lStopMarkers[idx];
          if (!m) return;
          const timeText = [stop.arrival && t("map.arrShort", { time: stop.arrival }), stop.departure && t("map.depShort", { time: stop.departure })].filter(Boolean).join(" · ") || t("map.popupScheduledStop");
          m.setPopupContent(`<strong>${escapeHtml(trStop(stop.name))}</strong><br><small>${escapeHtml(t("modal.stopSeq", { seq: stop.order || (idx + 1) }))} · ${escapeHtml(timeText)}</small><br><small class="text-muted">${stop.lat.toFixed(5)}, ${stop.lng.toFixed(5)}</small>`);
        });
      }
    } else {
      lastGpsUpdateEl.textContent = t("common.unavailable");
      currentCoordsEl.textContent = t("common.unavailable");
    }
  });

  // ---------- Initialize Map & First Route ----------
  await initMapEngine();
  await loadSelectedRoute({
    busId: urlParams.get("busId") || "",
    routeId: urlParams.get("routeId") || ""
  });
});
