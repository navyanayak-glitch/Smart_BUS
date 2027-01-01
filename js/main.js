/**
 * SmartBus Frontend UI Controller
 * -------------------------------
 * Handles DOM rendering, user interactions, validation, autocomplete,
 * modals, interactive stop map, and toast notifications.
 * All bus/route queries are delegated to SmartBusAPI (js/apiService.js).
 */

document.addEventListener("DOMContentLoaded", async () => {
  const i18n = window.SmartBusI18n || null;
  const t = (key, vars = {}, fallback = "") => (i18n ? i18n.t(key, vars, fallback) : (fallback || key));
  const trStop = (name) => (i18n ? i18n.translateStopName(name) : String(name || ""));
  const trDyn = (txt) => (i18n ? i18n.translateDynamicText(txt) : String(txt ?? ""));

  const authBaseUrl = String((window.SMARTBUS_CONFIG || {}).API_BASE_URL || "http://127.0.0.1:8000/api")
    .replace(/\/$/, "").replace(/\/api$/, "") + "/auth";
  document.getElementById("adminLoginLink")?.setAttribute("href", `${authBaseUrl}/admin/login/`);
  document.getElementById("userLoginLink")?.setAttribute("href", `${authBaseUrl}/user/login/`);
  document.getElementById("footerAdminLoginLink")?.setAttribute("href", `${authBaseUrl}/admin/login/`);
  document.getElementById("trialLoginLink")?.setAttribute("href", `${authBaseUrl}/user/login/`);
  document.getElementById("trialRegisterLink")?.setAttribute("href", `${authBaseUrl}/user/register/`);
  document.getElementById("whyJoinBtn")?.setAttribute("href", `${authBaseUrl}/user/register/`);
  document.getElementById("gateLoginLink")?.setAttribute("href", `${authBaseUrl}/user/login/`);
  document.getElementById("gateRegisterLink")?.setAttribute("href", `${authBaseUrl}/user/register/`);
  i18n?.syncCrossOriginLinks();
  // ---------- Helpers ----------
  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function toLocalIsoDate(dateObj) {
    return new Date(dateObj.getTime() - dateObj.getTimezoneOffset() * 60000)
      .toISOString()
      .split("T")[0];
  }

  function formatDisplayDate(isoDate) {
    if (i18n) return i18n.formatDisplayDate(isoDate);
    return new Date(`${isoDate}T00:00:00`).toLocaleDateString("en-IN", {
      weekday: "short",
      day: "numeric",
      month: "short",
      year: "numeric"
    });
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
    const iconClass = iconMap[variant] || iconMap.primary;

    const toastEl = document.createElement("div");
    toastEl.className = "toast border-0 shadow-lg rounded-3";
    toastEl.setAttribute("role", "alert");
    toastEl.setAttribute("aria-live", "assertive");
    toastEl.setAttribute("aria-atomic", "true");
    toastEl.innerHTML = `
      <div class="toast-header border-0 pb-1">
        <i class="bi ${iconClass} me-2"></i>
        <strong class="me-auto text-navy">${escapeHtml(title)}</strong>
        <button type="button" class="btn-close" data-bs-dismiss="toast" aria-label="Close"></button>
      </div>
      <div class="toast-body pt-1 small text-secondary">${escapeHtml(message)}</div>
    `;
    container.appendChild(toastEl);

    const bsToast = new bootstrap.Toast(toastEl, { delay: 3400 });
    toastEl.addEventListener("hidden.bs.toast", () => toastEl.remove());
    bsToast.show();
  }

  // ---------- Footer Year & Navbar Scroll Behavior ----------
  const yearEl = document.getElementById("year");
  if (yearEl) yearEl.textContent = new Date().getFullYear();

  const navbar = document.querySelector(".smart-navbar");
  const navLinks = document.querySelectorAll("#mainNav .nav-link[href^='#']");
  const navCollapseEl = document.getElementById("mainNav");

  window.addEventListener("scroll", () => {
    if (navbar) {
      navbar.classList.toggle("scrolled", window.scrollY > 18);
    }
    const scrollPos = window.scrollY + 120;
    navLinks.forEach((link) => {
      const target = document.querySelector(link.getAttribute("href"));
      if (!target) return;
      const inView =
        scrollPos >= target.offsetTop && scrollPos < target.offsetTop + target.offsetHeight;
      link.classList.toggle("active", inView);
    });
  });

  // Auto-close mobile navbar when a link is clicked
  navLinks.forEach((link) => {
    link.addEventListener("click", () => {
      if (navCollapseEl && navCollapseEl.classList.contains("show")) {
        bootstrap.Collapse.getOrCreateInstance(navCollapseEl).hide();
      }
    });
  });

  // Quick-access "Find Buses" focus action
  document.querySelectorAll('[data-quick-action="focus-search"]').forEach((el) => {
    el.addEventListener("click", () => {
      setTimeout(() => document.getElementById("fromStop")?.focus(), 420);
    });
  });

  // ---------- Date Picker & Quick Pills ----------
  const dateInput = document.getElementById("journeyDate");
  const todayBtn = document.getElementById("dateTodayBtn");
  const tomorrowBtn = document.getElementById("dateTomorrowBtn");

  const today = new Date();
  const tomorrow = new Date(today);
  tomorrow.setDate(today.getDate() + 1);

  const todayIso = toLocalIsoDate(today);
  const tomorrowIso = toLocalIsoDate(tomorrow);

  dateInput.min = todayIso;
  dateInput.value = todayIso;

  function syncDatePills() {
    todayBtn.classList.toggle("active", dateInput.value === todayIso);
    tomorrowBtn.classList.toggle("active", dateInput.value === tomorrowIso);
  }

  todayBtn.addEventListener("click", () => {
    dateInput.value = todayIso;
    syncDatePills();
  });

  tomorrowBtn.addEventListener("click", () => {
    dateInput.value = tomorrowIso;
    syncDatePills();
  });

  dateInput.addEventListener("change", syncDatePills);

  // ---------- Stop Autocomplete ----------
  const allStops = await SmartBusAPI.getStops();
  const canonicalStopName = (name) => /^kundapura?$/i.test(String(name).trim())
    ? "kundapur"
    : String(name).trim().toLowerCase();
  const resolveStopInput = (val) => (i18n ? i18n.resolveStopName(val, allStops) : String(val || "").trim());
  const findAvailableStop = (name) => {
    const resolved = resolveStopInput(name);
    const key = canonicalStopName(resolved);
    return allStops.find((stop) => canonicalStopName(stop.name) === key) || SmartBusAPI.getStopByName(resolved);
  };

  function setupAutocomplete(inputId, listId) {
    const input = document.getElementById(inputId);
    const list = document.getElementById(listId);
    let activeIndex = -1;
    let currentMatches = [];

    function closeList() {
      list.classList.remove("show");
      list.innerHTML = "";
      activeIndex = -1;
    }

    function renderMatches(matches) {
      currentMatches = matches;
      activeIndex = -1;
      if (!matches.length) {
        list.innerHTML = `<li class="px-3 py-2 small text-muted">${escapeHtml(t("autocomplete.noMatch"))}</li>`;
        list.classList.add("show");
        return;
      }
      list.innerHTML = matches
        .map(
          (stop, idx) => `
          <li class="autocomplete-item" role="option" data-index="${idx}" data-stop="${escapeHtml(stop.name)}">
            <div>
              <strong>${escapeHtml(trStop(stop.name))}</strong>
              <small>${escapeHtml(trStop(stop.standName))}</small>
            </div>
            <div class="d-flex align-items-center gap-2"><span class="autocomplete-badge">${escapeHtml(trStop(stop.area))}</span>
              <button type="button" class="stop-info-action" data-stop-info-index="${idx}" aria-label="${escapeHtml(t("autocomplete.infoAria", { name: trStop(stop.name) }))}" title="${escapeHtml(t("autocomplete.infoTitle"))}"><i class="bi bi-info-circle"></i></button></div>
          </li>`
        )
        .join("");
      list.classList.add("show");
    }

    async function updateSuggestions() {
      const query = input.value.trim();
      let matches = await SmartBusAPI.getStops(query);
      if (query && !matches.length && allStops.length && i18n) {
        matches = allStops.filter((stop) => i18n.matchesStopQuery(stop, query));
      }
      // Do not preselect the corridor's far-end city when a field is first focused.
      // It remains available as soon as the passenger types a matching query.
      if (!query) {
        matches = matches.filter((stop) =>
          !/mangaluru|mangalore/i.test(`${stop.name} ${stop.standName} ${stop.area}`)
        );
      }
      renderMatches(matches);
    }

    input.addEventListener("focus", updateSuggestions);
    input.addEventListener("input", updateSuggestions);

    list.addEventListener("mousedown", (e) => {
      const infoButton = e.target.closest(".stop-info-action");
      if (infoButton) {
        e.preventDefault();
        const stop = currentMatches[Number(infoButton.dataset.stopInfoIndex)];
        closeList();
        if (stop) openStopInformation(stop.id, stop.name);
        return;
      }
      const item = e.target.closest(".autocomplete-item");
      if (!item) return;
      input.value = trStop(item.dataset.stop);
      closeList();
    });

    input.addEventListener("keydown", (e) => {
      const items = list.querySelectorAll(".autocomplete-item");
      if (!list.classList.contains("show") || !items.length) return;

      if (e.key === "ArrowDown") {
        e.preventDefault();
        activeIndex = (activeIndex + 1) % items.length;
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        activeIndex = (activeIndex - 1 + items.length) % items.length;
      } else if (e.key === "Enter" && activeIndex >= 0) {
        e.preventDefault();
        input.value = trStop(currentMatches[activeIndex].name);
        closeList();
        return;
      } else if (e.key === "Escape") {
        closeList();
        return;
      } else {
        return;
      }

      items.forEach((el, idx) => el.classList.toggle("active", idx === activeIndex));
      items[activeIndex]?.scrollIntoView({ block: "nearest" });
    });

    document.addEventListener("click", (e) => {
      if (!input.contains(e.target) && !list.contains(e.target)) {
        closeList();
      }
    });
  }

  setupAutocomplete("fromStop", "fromAutocomplete");
  setupAutocomplete("toStop", "toAutocomplete");

  // ---------- Swap Source & Destination ----------
  const swapBtn = document.getElementById("swapStops");
  const fromInput = document.getElementById("fromStop");
  const toInput = document.getElementById("toStop");
  const preferredDepartureWrap = document.getElementById("preferredDepartureWrap");
  const preferredDepartureInput = document.getElementById("preferredDepartureTime");

  function syncStopInputDisplayLanguage() {
    if (fromInput.value.trim()) {
      const cFrom = resolveStopInput(fromInput.value);
      const translated = trStop(cFrom);
      if (translated && translated !== fromInput.value) fromInput.value = translated;
    }
    if (toInput.value.trim()) {
      const cTo = resolveStopInput(toInput.value);
      const translated = trStop(cTo);
      if (translated && translated !== toInput.value) toInput.value = translated;
    }
  }
  syncStopInputDisplayLanguage();

  function isUdupiKundapurPair(from, to) {
    const cFrom = resolveStopInput(from);
    const cTo = resolveStopInput(to);
    return String(cFrom).trim().toLowerCase() === "udupi" && /^kundapura?$/i.test(String(cTo).trim());
  }

  function updatePreferredDepartureVisibility() {
    preferredDepartureWrap.classList.toggle(
      "d-none",
      !isUdupiKundapurPair(fromInput.value, toInput.value)
    );
  }

  fromInput.addEventListener("input", updatePreferredDepartureVisibility);
  toInput.addEventListener("input", updatePreferredDepartureVisibility);
  updatePreferredDepartureVisibility();

  swapBtn.addEventListener("click", () => {
    [fromInput.value, toInput.value] = [toInput.value, fromInput.value];
    updatePreferredDepartureVisibility();
    swapBtn.classList.toggle("rotated");
    showToast(t("toast.swappedTitle"), t("toast.swappedBody", { from: fromInput.value || "...", to: toInput.value || "..." }), "primary");
  });

  // ---------- Route / Schedule Details Modal ----------
  const routeModalEl = document.getElementById("routeDetailsModal");
  const routeModal = new bootstrap.Modal(routeModalEl);
  let modalRoutePair = { from: "Udupi", to: "Kundapur" };
  let activeStopInfo = null;
  let lastModalStopsConfig = null;
  let lastStopInfoDate = todayIso;
  let stopInfoRequestSequence = 0;

  const modalOpenMapLink = document.getElementById("modalOpenMapLink");

  function openModalWithStops({ kicker, kickerType = "", kickerVariant = "route", title, isRouteTitle = false, subtitle, subtitleMeta = null, stops, from, to, mapHref }) {
    activeStopInfo = null;
    lastModalStopsConfig = { kicker, kickerType, kickerVariant, title, isRouteTitle, subtitle, subtitleMeta, stops, from, to, mapHref };
    modalOpenMapLink.innerHTML = t("modal.openMap");
    document.getElementById("modalPlanRouteBtn").hidden = false;
    modalRoutePair = { from, to };
    if (modalOpenMapLink) {
      modalOpenMapLink.href = mapHref || "route-map.html";
      modalOpenMapLink.classList.remove("disabled");
      modalOpenMapLink.removeAttribute("aria-disabled");
    }
    const kickerText = kickerType
      ? t(
          kickerVariant === "schedule" ? "popular.scheduleKicker" : kickerVariant === "timetable" ? "popular.timetableKicker" : "popular.corridorKicker",
          { type: trDyn(kickerType).toUpperCase() }
        )
      : kicker;
    document.getElementById("routeModalKicker").textContent = kickerText;
    document.getElementById("routeModalTitle").textContent = isRouteTitle ? `${trStop(from)} → ${trStop(to)}` : title;

    const renderedSubtitle = subtitleMeta
      ? (subtitleMeta.kind === "route"
          ? t("popular.modalSubtitleRoute", {
              duration: trDyn(subtitleMeta.duration),
              dist: subtitleMeta.distanceKm != null ? t("popular.kmLabel", { km: subtitleMeta.distanceKm }) : t("common.notListed"),
              freq: trDyn(subtitleMeta.frequency),
              window: trDyn(subtitleMeta.sampleDeparture)
            })
          : t("popular.modalSubtitleSchedule", {
              from: trStop(subtitleMeta.from),
              to: trStop(subtitleMeta.to),
              dep: subtitleMeta.departure || "—",
              dur: trDyn(subtitleMeta.duration || "—")
            }))
      : subtitle;

    const timelineHtml = stops
      .map(
        (s) => `
        <div class="timeline-item">
          <div>
            <strong class="text-navy d-block small">${escapeHtml(trStop(s.stop || s.name || s.stopName || ""))}</strong>
            ${s.landmark ? `<small class="text-muted">${escapeHtml(trStop(s.landmark))}</small>` : ""}
          </div>
          <span class="badge bg-primary-subtle text-primary-emphasis rounded-pill">${escapeHtml(trDyn(s.time || s.timeOffset || s.departure || s.arrival || ""))}</span>
        </div>`
      )
      .join("");

    document.getElementById("routeModalBody").innerHTML = `
      <p class="small text-muted mb-3">${escapeHtml(renderedSubtitle)}</p>
      <div class="p-3 bg-light-page rounded-3 border">
        <div class="small fw-bold text-navy mb-2"><i class="bi bi-signpost-2 me-1 text-primary"></i>${escapeHtml(t("modal.intermediateStops"))}</div>
        <div class="stop-timeline">${timelineHtml}</div>
      </div>
      <p class="small text-muted mt-3 mb-0">
        <i class="bi bi-info-circle me-1"></i>${escapeHtml(t("modal.sampleDisclaimer"))}
      </p>
    `;
    routeModal.show();
  }

  async function openStopInformation(stopId, stopName = "Bus Stop") {
    if (!stopId) return;
    lastModalStopsConfig = null;
    lastStopInfoDate = todayIso;
    activeStopInfo = { id: stopId, name: stopName, latitude: null, longitude: null };
    modalOpenMapLink.href = "#nearby";
    modalOpenMapLink.innerHTML = t("modal.viewOnMap");
    document.getElementById("modalPlanRouteBtn").hidden = true;
    document.getElementById("routeModalKicker").textContent = t("modal.stopInfoKicker");
    document.getElementById("routeModalTitle").textContent = trStop(stopName);
    document.getElementById("routeModalBody").innerHTML = `
      <div class="d-flex flex-wrap justify-content-between align-items-end gap-2 mb-3">
        <div><label for="stopInfoDate" class="form-label small fw-semibold mb-1">${escapeHtml(t("modal.travelDate"))}</label>
          <input type="date" class="form-control form-control-sm" id="stopInfoDate" value="${escapeHtml(todayIso)}"></div>
        <span class="small text-muted" id="stopInfoLoading">${escapeHtml(t("modal.loadingServices"))}</span>
      </div>
      <div id="stopInfoContent" aria-live="polite"></div>`;
    routeModal.show();
    const dateField = document.getElementById("stopInfoDate");
    dateField.addEventListener("change", () => {
      lastStopInfoDate = dateField.value;
      loadStopInformation(stopId, dateField.value);
    });
    await loadStopInformation(stopId, todayIso);
  }

  async function loadStopInformation(stopId, date) {
    const requestId = ++stopInfoRequestSequence;
    const loading = document.getElementById("stopInfoLoading");
    const content = document.getElementById("stopInfoContent");
    if (!loading || !content) return;
    loading.textContent = t("modal.loadingServices");
    try {
      const data = await SmartBusAPI.getStopInformation(stopId, date);
      if (requestId !== stopInfoRequestSequence || activeStopInfo?.id !== stopId) return;
      activeStopInfo = { id: data.stop.id, name: data.stop.name, latitude: data.stop.latitude, longitude: data.stop.longitude };
      document.getElementById("routeModalTitle").textContent = trStop(data.stop.name);
      const coords = Number.isFinite(data.stop.latitude) && Number.isFinite(data.stop.longitude)
        ? `${data.stop.latitude.toFixed(6)}, ${data.stop.longitude.toFixed(6)}`
        : t("common.notAvailable");
      const dateMessage = data.dateStatus === "past"
        ? t("modal.stopInfoPast")
        : data.dateStatus === "today"
          ? t("modal.stopInfoToday")
          : t("modal.stopInfoFuture");
      const servicesHtml = data.services.length
        ? `<div class="bus-stop-service-list">${data.services.map((service) => `
            <article class="bus-stop-service-item">
              <div class="d-flex justify-content-between align-items-start gap-2">
                <div><strong class="text-navy">${escapeHtml(service.serviceName)}</strong>
                  <small class="d-block text-muted">${escapeHtml(service.serviceId)}</small></div>
                <span class="badge bg-primary-subtle text-primary-emphasis rounded-pill">${escapeHtml(t("modal.stopSeq", { seq: service.sequence }))}</span>
              </div>
              <p class="small text-muted my-2">${escapeHtml(trStop(service.source))} → ${escapeHtml(trStop(service.destination))}</p>
              <div class="d-flex justify-content-between gap-2 small"><span>${escapeHtml(t("modal.arrivalLabel"))} <strong>${escapeHtml(service.arrival || t("common.notListed"))}</strong></span><span>${escapeHtml(t("modal.departureLabel"))} <strong>${escapeHtml(service.departure || t("common.notListed"))}</strong></span></div>
            </article>`).join("")}</div>`
        : `<div class="p-3 bg-light-page rounded-3 text-center small text-muted">${escapeHtml(t("modal.noServicesOnDate"))}</div>`;
      content.innerHTML = `
        <div class="stop-info-summary mb-3">
          <div><small class="text-muted d-block">${escapeHtml(t("modal.stopId"))}</small><strong>${escapeHtml(data.stop.id)}</strong></div>
          <div><small class="text-muted d-block">${escapeHtml(t("modal.latLng"))}</small><strong>${escapeHtml(coords)}</strong></div>
        </div>
        <p class="small text-muted mb-2">${escapeHtml(dateMessage)}</p>
        <p class="small text-muted mb-3">${escapeHtml(trDyn(data.calendarNote))}</p>
        <div class="d-flex justify-content-between align-items-center mb-2"><h3 class="h6 fw-bold text-navy mb-0">${escapeHtml(t("modal.availableServices"))}</h3><span class="badge bg-light text-secondary border rounded-pill">${escapeHtml(t("modal.servicesCount", { count: data.services.length }))}</span></div>
        ${servicesHtml}`;
      loading.textContent = "";
      modalOpenMapLink.classList.toggle("disabled", !Number.isFinite(data.stop.latitude) || !Number.isFinite(data.stop.longitude));
      modalOpenMapLink.setAttribute("aria-disabled", String(!Number.isFinite(data.stop.latitude) || !Number.isFinite(data.stop.longitude)));
    } catch (error) {
      if (requestId !== stopInfoRequestSequence) return;
      loading.textContent = "";
      content.innerHTML = `<p class="small text-danger mb-0">${escapeHtml(trDyn(error.message) || t("modal.stopInfoError"))}</p>`;
    }
  }

  modalOpenMapLink.addEventListener("click", (event) => {
    if (!activeStopInfo) return;
    event.preventDefault();
    if (!Number.isFinite(activeStopInfo.latitude) || !Number.isFinite(activeStopInfo.longitude)) {
      showToast(t("toast.mapUnavailableTitle"), t("toast.mapNoCoords"), "warning");
      return;
    }
    routeModal.hide();
    viewStopOnNearbyMap(activeStopInfo);
  });

  document.getElementById("modalPlanRouteBtn").addEventListener("click", () => {
    fromInput.value = trStop(modalRoutePair.from);
    toInput.value = trStop(modalRoutePair.to);
    updatePreferredDepartureVisibility();
    routeModal.hide();
    document.getElementById("plan").scrollIntoView({ behavior: "smooth" });
    document.getElementById("journeyForm").dispatchEvent(new Event("submit", { cancelable: true }));
  });

  // ---------- Journey Search & Results Rendering ----------
  const searchForm = document.getElementById("journeyForm");
  const searchBtn = document.getElementById("searchBtn");
  const searchMessage = document.getElementById("searchMessage");
  const resultsSection = document.getElementById("searchResultsSection");
  const resultsTitle = document.getElementById("resultsTitle");
  const resultsSubtitle = document.getElementById("resultsSubtitle");
  const resultsBody = document.getElementById("searchResultsBody");
  const favoriteRoutesList = document.getElementById("favoriteRoutesList");
  const favoriteRouteKeys = new Set();
  let favoriteRoutesAuthenticated = false;
  let lastFavoriteRoutes = [];
  let favoritesLoadFailed = false;
  let lastSearchResultState = null;
  let nextBusTimer = null;
  let refreshAfterDeparture = false;
  let activeSearchSequence = 0;

  function clearNextBusTimer() {
    if (nextBusTimer !== null) window.clearInterval(nextBusTimer);
    nextBusTimer = null;
  }

  function startNextBusCountdown(result) {
    clearNextBusTimer();
    const nextBus = result.nextBus;
    const countdown = document.getElementById("nextBusCountdown");
    if (!countdown || !nextBus) return;

    if (result.journeyDateStatus === "future") {
      countdown.querySelector("[data-countdown-value]").textContent = t("results.scheduled");
      countdown.setAttribute("aria-label", `${t("results.scheduled")} ${nextBus.departure}`);
      return;
    }
    if (result.journeyDateStatus !== "today" || !nextBus.departureTimestamp || !result.serverNow) return;

    const deadlineMs = Date.parse(nextBus.departureTimestamp);
    const serverNowMs = Date.parse(result.serverNow);
    if (!Number.isFinite(deadlineMs) || !Number.isFinite(serverNowMs)) return;
    const startedAt = performance.now();
    let refreshing = false;
    const update = () => {
      const remainingSeconds = Math.max(0, Math.ceil((deadlineMs - serverNowMs - (performance.now() - startedAt)) / 1000));
      const hours = Math.floor(remainingSeconds / 3600);
      const minutes = Math.floor((remainingSeconds % 3600) / 60);
      const seconds = remainingSeconds % 60;
      countdown.querySelector("[data-countdown-value]").textContent =
        `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
      if (remainingSeconds === 0 && !refreshing) {
        refreshing = true;
        clearNextBusTimer();
        refreshAfterDeparture = true;
        searchForm.dispatchEvent(new Event("submit", { cancelable: true }));
      }
    };
    update();
    if (!refreshing) nextBusTimer = window.setInterval(update, 1000);
  }

  function setSearchMessage(text, isError = false) {
    searchMessage.textContent = text;
    searchMessage.classList.toggle("is-error", isError);
    searchMessage.classList.add("show");
  }

  function clearSearchMessage() {
    searchMessage.classList.remove("show", "is-error");
    searchMessage.textContent = "";
  }

  function setSearchLoading(loading) {
    searchBtn.disabled = loading;
    searchBtn.querySelector(".btn-label").classList.toggle("d-none", loading);
    searchBtn.querySelector(".btn-loading").classList.toggle("d-none", !loading);
  }

  function favoriteRouteKey(serviceId, from, to) {
    return `${serviceId}::${from}::${to}`;
  }

  function syncFavoriteButtons() {
    resultsBody.querySelectorAll(".favorite-route-btn").forEach((button) => {
      const saved = favoriteRouteKeys.has(button.dataset.favoriteKey);
      button.classList.toggle("is-favorite", saved);
      button.setAttribute("aria-pressed", String(saved));
      button.setAttribute("aria-label", saved ? t("results.removeFavoriteAria") : t("results.addFavoriteAria"));
      const icon = button.querySelector("i");
      if (icon) icon.className = saved ? "bi bi-heart-fill" : "bi bi-heart";
    });
  }

  function renderFavoriteRoutes(favorites) {
    lastFavoriteRoutes = favorites || [];
    if (!favoriteRoutesAuthenticated) {
      favoriteRoutesList.innerHTML = `<div class="favorite-empty-state">${escapeHtml(t("favorites.signInPrompt"))} <a class="btn btn-sm btn-outline-primary rounded-pill ms-2" href="${escapeHtml(authBaseUrl)}/user/login/">${escapeHtml(t("nav.userLogin"))}</a></div>`;
      i18n?.syncCrossOriginLinks();
      return;
    }
    if (!lastFavoriteRoutes.length) {
      favoriteRoutesList.innerHTML = `<p class="favorite-empty-state mb-0">${escapeHtml(t("favorites.empty"))}</p>`;
      return;
    }
    favoriteRoutesList.innerHTML = lastFavoriteRoutes.map((route) => {
      const key = favoriteRouteKey(route.serviceId, route.source, route.destination);
      const dispFrom = trStop(route.source);
      const dispTo = trStop(route.destination);
      return `<article class="favorite-route-item">
        <div><strong>${escapeHtml(dispFrom)} → ${escapeHtml(dispTo)}</strong>
          <span class="small text-muted d-block">${escapeHtml(route.busNumber || route.serviceId)} · ${escapeHtml(route.busName || t("favorites.busServiceFallback"))}${route.departure ? ` · ${escapeHtml(t("favorites.departs", { time: route.departure }))}` : ""}${route.arrival ? ` · ${escapeHtml(t("favorites.arrives", { time: route.arrival }))}` : ""}</span>
        </div>
        <div class="d-flex gap-2 flex-shrink-0">
          <button type="button" class="btn btn-sm btn-outline-primary rounded-pill favorite-search-btn" data-from="${escapeHtml(route.source)}" data-to="${escapeHtml(route.destination)}">${escapeHtml(t("favorites.searchRoute"))}</button>
          <button type="button" class="btn btn-sm btn-outline-danger rounded-pill favorite-remove-btn" aria-label="${escapeHtml(t("favorites.removeAria", { from: dispFrom, to: dispTo }))}" data-service-id="${escapeHtml(route.serviceId)}" data-from="${escapeHtml(route.source)}" data-to="${escapeHtml(route.destination)}" data-favorite-key="${escapeHtml(key)}"><i class="bi bi-heart-fill"></i></button>
        </div>
      </article>`;
    }).join("");
  }

  async function loadFavoriteRoutes() {
    try {
      favoritesLoadFailed = false;
      const data = await SmartBusAPI.getFavoriteRoutes();
      favoriteRoutesAuthenticated = Boolean(data.authenticated);
      favoriteRouteKeys.clear();
      (data.favorites || []).forEach((route) => favoriteRouteKeys.add(
        favoriteRouteKey(route.serviceId, route.source, route.destination)
      ));
      renderFavoriteRoutes(data.favorites || []);
      syncFavoriteButtons();
    } catch (error) {
      favoritesLoadFailed = true;
      favoriteRoutesList.innerHTML = `<p class="favorite-empty-state mb-0">${escapeHtml(t("favorites.error"))}</p>`;
    }
  }

  async function toggleFavorite(button) {
    button.disabled = true;
    try {
      const result = await SmartBusAPI.toggleFavoriteRoute({
        serviceId: button.dataset.serviceId || button.dataset.favoriteService,
        from: button.dataset.from || button.dataset.favoriteFrom,
        to: button.dataset.to || button.dataset.favoriteTo
      });
      const key = button.dataset.favoriteKey || favoriteRouteKey(
        button.dataset.serviceId || button.dataset.favoriteService,
        button.dataset.from || button.dataset.favoriteFrom,
        button.dataset.to || button.dataset.favoriteTo
      );
      if (result.saved) favoriteRouteKeys.add(key);
      else favoriteRouteKeys.delete(key);
      syncFavoriteButtons();
      await loadFavoriteRoutes();
      showToast(result.saved ? t("toast.routeSavedTitle") : t("toast.favRemovedTitle"), trDyn(result.message), result.saved ? "success" : "primary");
    } catch (error) {
      if (error.loginRequired) {
        favoriteRoutesAuthenticated = false;
        renderFavoriteRoutes([]);
        showToast(t("toast.favLoginTitle"), t("toast.favLoginBody"), "warning");
      } else {
        showToast(t("toast.favErrorTitle"), trDyn(error.message) || t("toast.favErrorBody"), "danger");
      }
    } finally {
      button.disabled = false;
    }
  }

  loadFavoriteRoutes();

  function renderBusCard(bus, { recommended = false, timetableRoute = false } = {}) {
    const intermediateStops = (bus.segmentStops || []).slice(1, -1);
    const isArrivingNow = bus.arrivalStatus === "Arriving now";
    const etaBadge = bus.arrivalStatus
      ? `<span class="badge ${isArrivingNow ? "bg-success" : "bg-primary-subtle text-primary-emphasis"} rounded-pill">${isArrivingNow ? '<i class="bi bi-broadcast me-1"></i>' : '<i class="bi bi-clock me-1"></i>'}${escapeHtml(trDyn(bus.arrivalStatus))}</span>`
      : `<span class="bus-type-pill ${String(bus.busType || "Service").toLowerCase()}">${escapeHtml(trDyn(bus.busType || "Service"))}</span>`;
    const stopsBetweenText = bus.intermediateCount === 1
      ? t("results.stopsInBetweenOne")
      : t("results.stopsInBetweenMany", { count: bus.intermediateCount });
    return `
      <div class="col-md-6 col-lg-4">
        <article class="result-bus-card d-flex flex-column justify-content-between ${recommended ? "recommended-bus-card" : ""}">
          <div>
            <div class="d-flex justify-content-between align-items-center mb-2">
              ${etaBadge}
              <div class="d-flex align-items-center gap-2">
                ${recommended ? `<span class="recommendation-badge"><i class="bi bi-stars me-1"></i>${escapeHtml(t("results.recommendedBadge"))}</span>` : ""}
                <small class="text-muted fw-semibold">${escapeHtml(bus.busNumber || bus.scheduleId)}</small>
                <button type="button" class="favorite-route-btn" data-favorite-service="${escapeHtml(bus.scheduleId)}" data-favorite-from="${escapeHtml(bus.originStop)}" data-favorite-to="${escapeHtml(bus.destinationStop)}" data-favorite-key="${escapeHtml(favoriteRouteKey(bus.scheduleId, bus.originStop, bus.destinationStop))}" aria-label="${escapeHtml(t("results.addFavoriteAria"))}" aria-pressed="false"><i class="bi bi-heart"></i></button>
              </div>
            </div>
            <h4 class="h6 fw-bold text-navy mb-1">${escapeHtml(bus.busName)}</h4>
            ${timetableRoute ? "" : `<small class="text-muted d-block mb-2">${escapeHtml(t("results.fullRoute", { route: trStop(bus.fullRouteLabel) }))}</small>`}
            <div class="journey-route my-3">
              <div class="journey-stop">
                <strong>${escapeHtml(bus.departure)}</strong>
                <small>${timetableRoute ? escapeHtml(t("results.fromPrefix")) : ""}${escapeHtml(trStop(bus.originStop))}</small>
              </div>
              <div class="journey-middle">
                ${escapeHtml(bus.duration ? trDyn(bus.duration) : t("results.durationUnavailable"))}
                <div class="line"></div>
                <span>${escapeHtml(stopsBetweenText)}</span>
              </div>
              <div class="journey-stop text-end">
                <strong>${escapeHtml(bus.arrival)}</strong>
                <small>${timetableRoute ? escapeHtml(t("results.toPrefix")) : ""}${escapeHtml(trStop(bus.destinationStop))}</small>
              </div>
            </div>
            ${timetableRoute && intermediateStops.length
              ? `<p class="small text-muted mb-0">${escapeHtml(t("results.intermediateStops", { stops: intermediateStops.map((stop) => trStop(stop.name)).join(" · ") }))}</p>`
              : ""}
          </div>
          <div class="journey-meta flex-wrap">
            ${timetableRoute ? "" : `<span><i class="bi bi-calendar-check me-1"></i>${escapeHtml(trDyn(bus.days))}</span>`}
            <button type="button" class="btn btn-sm btn-outline-primary rounded-pill px-3 view-segment-btn" data-schedule-id="${escapeHtml(bus.scheduleId)}" data-from="${escapeHtml(bus.originStop)}" data-to="${escapeHtml(bus.destinationStop)}">${escapeHtml(t("results.stopsBtn"))}</button>
          </div>
        </article>
      </div>`;
  }

  function renderSearchResults(result, formattedDate, { scroll = true } = {}) {
    clearNextBusTimer();
    lastSearchResultState = { result, isoDate: result?.query?.date || dateInput.value };
    const { query, direct, connecting } = result;
    const isUdupiKundapurSearch =
      query.from.trim().toLowerCase() === "udupi" && /^kundapura?$/i.test(query.to.trim());
    const isKundapurUdupiSearch =
      /^kundapura?$/i.test(query.from.trim()) && query.to.trim().toLowerCase() === "udupi";
    const isDatabaseKundapurRoute = isUdupiKundapurSearch || isKundapurUdupiSearch;
    const shownDirect = isUdupiKundapurSearch ? (result.recommended || direct.slice(0, 3)) : direct;
    const remaining = isUdupiKundapurSearch ? (result.remaining || direct.slice(3)) : [];
    const dispQueryFrom = trStop(query.from);
    const dispQueryTo = trStop(query.to);
    resultsTitle.textContent = isUdupiKundapurSearch ? `${trStop("Udupi")} → ${trStop("Kundapura")}` : `${dispQueryFrom} → ${dispQueryTo}`;
    resultsSubtitle.textContent = isUdupiKundapurSearch
      ? t("results.subtitleKundapur", {
          recCount: shownDirect.length,
          otherCount: remaining.length,
          date: formattedDate,
          timeText: result.current_time ? t("results.currentTimeLabel", { time: result.current_time.slice(0, 5) }) : ""
        })
      : isKundapurUdupiSearch || result.journeyDateStatus
        ? t("results.subtitleScheduled", { count: direct.length, date: formattedDate })
        : t("results.subtitleSample", { date: formattedDate, directCount: direct.length, connCount: connecting.length });
    resultsSection.classList.remove("d-none");

    const nextBus = result.nextBus;
    const isPastTravelDate = result.journeyDateStatus === "past";
    let html = "";

    if (isPastTravelDate) {
      html += `<div class="p-4 bg-white rounded-4 border text-center mb-4"><h3 class="h6 fw-bold text-navy mb-0">${escapeHtml(t("results.pastDateMsg"))}</h3></div>`;
    } else if (nextBus) {
      html += `<section class="next-bus-countdown mb-4" id="nextBusCountdown">
        <div><span class="section-kicker">${escapeHtml(t("results.nextBusKicker"))}</span><h3 class="h5 fw-bold text-navy mb-1">${escapeHtml(nextBus.busNumber || nextBus.busName || nextBus.scheduleId)}</h3>
          <p class="small text-muted mb-0">${escapeHtml(trStop(nextBus.sourceStop || query.from))} → ${escapeHtml(trStop(nextBus.destinationStop || query.to))}</p></div>
        <div class="next-bus-times"><span>${escapeHtml(t("results.departure"))} <strong>${escapeHtml(nextBus.departure)}</strong></span><span>${escapeHtml(t("results.arrival"))} <strong>${escapeHtml(nextBus.arrival || t("common.unavailable"))}</strong></span>
          <span class="next-bus-remaining">${escapeHtml(t("results.timeRemaining"))} <strong data-countdown-value>--:--:--</strong></span></div>
      </section>`;
    }

    if (shownDirect.length) {
      const headingText = isUdupiKundapurSearch
        ? t("results.recommendedHeading")
        : isKundapurUdupiSearch || result.journeyDateStatus
          ? t("results.scheduledHeading")
          : t("results.directSampleHeading");
      html += `
        <h3 class="h6 fw-bold text-navy mb-3"><i class="bi bi-bus-front-fill text-primary me-2"></i>${escapeHtml(headingText)}</h3>
        <div class="row g-3 mb-4">
          ${shownDirect.map((bus) => renderBusCard(bus, {
            recommended: isUdupiKundapurSearch,
            timetableRoute: isDatabaseKundapurRoute
          })).join("")}
        </div>`;
    }

    if (isUdupiKundapurSearch && shownDirect.length) {
      const remainingMarkup = remaining.length
        ? `<button type="button" class="btn btn-outline-primary rounded-pill show-more-buses-btn" aria-expanded="false">${escapeHtml(t("results.showMoreBuses"))}</button>
           <div id="otherAvailableBusesList" class="row g-3 mt-1 d-none">${remaining.map((bus) => renderBusCard(bus, { timetableRoute: true })).join("")}</div>`
        : `<p class="small text-muted mb-0">${escapeHtml(t("results.noOtherUpcoming"))}</p>`;
      html += `
        <section class="missed-buses-panel mb-4">
          <h3 class="h5 fw-bold text-navy">${escapeHtml(t("results.missedTitle"))}</h3>
          <p class="small text-muted mb-2">${escapeHtml(t("results.missedDesc"))}</p>
          <button type="button" class="btn btn-primary rounded-pill missed-buses-btn"
            data-date="${escapeHtml(query.date)}"
            data-from="Udupi"
            data-preferred-time="${escapeHtml(query.preferred_time || "")}">
            ${escapeHtml(t("results.missedBtn"))}
          </button>
        </section>
        <section class="other-buses-panel">
          <h3 class="h5 fw-bold text-navy">${escapeHtml(t("results.otherBusesTitle"))}</h3>
          ${remainingMarkup}
        </section>`;
    }

    if (connecting.length) {
      html += `
        <h3 class="h6 fw-bold text-navy mb-3"><i class="bi bi-arrow-left-right text-warning me-2"></i>${escapeHtml(t("results.connectingHeading"))}</h3>
        <div class="row g-3">
          ${connecting
            .map(
              (conn) => `
              <div class="col-lg-6">
                <article class="connecting-card">
                  <div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3">
                    <span class="transfer-badge"><i class="bi bi-signpost-split"></i>${escapeHtml(t("results.transferAt", { stop: trStop(conn.transferStop) }))}</span>
                    <span class="small fw-bold text-navy">${escapeHtml(t("results.totalAndWait", { total: trDyn(conn.totalDuration), wait: trDyn(conn.waitDuration) }))}</span>
                  </div>
                  <div class="row g-2 align-items-center">
                    <div class="col-sm-6">
                      <div class="p-2 bg-white rounded-3 border">
                        <small class="text-primary fw-bold d-block">${escapeHtml(t("results.leg1", { type: trDyn(conn.leg1.busType) }))}</small>
                        <strong class="small text-navy d-block">${escapeHtml(conn.leg1.busName)}</strong>
                        <span class="small text-muted d-block mb-1">${escapeHtml(trStop(conn.leg1.from))} (${escapeHtml(conn.leg1.departure)}) → ${escapeHtml(trStop(conn.leg1.to))} (${escapeHtml(conn.leg1.arrival)})</span>
                        <a href="route-map.html?${new URLSearchParams({ busId: conn.leg1.scheduleId, from: query.from, to: query.to, date: query.date }).toString()}" class="small fw-semibold text-decoration-none"><i class="bi bi-map me-1"></i>${escapeHtml(t("results.viewLeg1Map"))}</a>
                      </div>
                    </div>
                    <div class="col-sm-6">
                      <div class="p-2 bg-white rounded-3 border">
                        <small class="text-success fw-bold d-block">${escapeHtml(t("results.leg2", { type: trDyn(conn.leg2.busType) }))}</small>
                        <strong class="small text-navy d-block">${escapeHtml(conn.leg2.busName)}</strong>
                        <span class="small text-muted d-block mb-1">${escapeHtml(trStop(conn.leg2.from))} (${escapeHtml(conn.leg2.departure)}) → ${escapeHtml(trStop(conn.leg2.to))} (${escapeHtml(conn.leg2.arrival)})</span>
                        <a href="route-map.html?${new URLSearchParams({ busId: conn.leg2.scheduleId, from: query.from, to: query.to, date: query.date }).toString()}" class="small fw-semibold text-decoration-none"><i class="bi bi-map me-1"></i>${escapeHtml(t("results.viewLeg2Map"))}</a>
                      </div>
                    </div>
                  </div>
                </article>
              </div>`
            )
            .join("")}
        </div>`;
    }

    if (!direct.length && !connecting.length && !isPastTravelDate) {
      const emptyMessage = result.journeyDateStatus === "today"
        ? t("results.emptyToday")
        : result.journeyDateStatus === "future"
          ? t("results.emptyFuture", { from: dispQueryFrom, to: dispQueryTo })
          : isUdupiKundapurSearch && result.total_matching_services > 0
            ? t("results.emptyAfterMin", {
                from: dispQueryFrom,
                to: dispQueryTo,
                date: formattedDate,
                minTime: result.minimum_departure_time ? result.minimum_departure_time.slice(0, 5) : ""
              })
            : isDatabaseKundapurRoute
              ? t("results.emptyTimetable", { from: dispQueryFrom, to: dispQueryTo })
              : t("results.emptySample", { from: dispQueryFrom, to: dispQueryTo });
      html += `
        <div class="p-4 bg-white rounded-4 border text-center">
          <i class="bi bi-bus-front text-primary fs-2 mb-2 d-block"></i>
          <h3 class="h6 fw-bold text-navy">${escapeHtml(emptyMessage)}</h3>
          ${isDatabaseKundapurRoute || result.journeyDateStatus ? "" : `<p class="small text-muted mb-0">${escapeHtml(t("results.emptySampleHint"))}</p>`}
        </div>`;
    }

    resultsBody.innerHTML = html;
    syncFavoriteButtons();
    startNextBusCountdown(result);
    if (scroll) resultsSection.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  const TRIAL_STORAGE_KEY = "smartbus_trial_used";
  let currentAuth = { authenticated: false, username: "", firstName: "", isStaff: false, totalUsers: 0 };

  function updateTrialAndAuthUI() {
    const adminBtn = document.getElementById("adminLoginLink");
    const userBtn = document.getElementById("userLoginLink");
    const footerAdminBtn = document.getElementById("footerAdminLoginLink");
    const logoutBtn = document.getElementById("logoutBtn");
    const greetingEl = document.getElementById("navUserGreeting");
    const trialBanner = document.getElementById("trialBanner");
    const trialBannerText = document.getElementById("trialBannerText");

    if (currentAuth.authenticated) {
      adminBtn?.classList.add("d-none");
      userBtn?.classList.add("d-none");
      footerAdminBtn?.closest("li")?.classList.add("d-none");
      logoutBtn?.classList.remove("d-none");
      if (greetingEl) {
        const displayName = currentAuth.firstName || currentAuth.username || "User";
        greetingEl.textContent = t("nav.greeting", { name: displayName });
        greetingEl.classList.remove("d-none");
      }
      trialBanner?.classList.add("d-none");
    } else {
      adminBtn?.classList.remove("d-none");
      userBtn?.classList.remove("d-none");
      footerAdminBtn?.closest("li")?.classList.remove("d-none");
      logoutBtn?.classList.add("d-none");
      greetingEl?.classList.add("d-none");
      trialBanner?.classList.remove("d-none");
      let trialUsed = false;
      try { trialUsed = localStorage.getItem(TRIAL_STORAGE_KEY) === "true"; } catch (err) { /* ignore */ }
      if (trialUsed && trialBannerText) {
        trialBannerText.innerHTML = t("search.trialUsedHtml");
      } else if (trialBannerText) {
        trialBannerText.innerHTML = t("search.trialUnusedHtml");
      }
    }
  }

  async function loadAuthStatus() {
    try {
      const cfg = window.SMARTBUS_CONFIG || {};
      const base = String(cfg.API_BASE_URL || "http://127.0.0.1:8000/api").replace(/\/$/, "");
      const res = await fetch(`${base}/auth/status/`, {
        credentials: "include",
        cache: "no-store",
        headers: { Accept: "application/json" }
      });
      if (res.ok) {
        currentAuth = await res.json();
      }
    } catch (err) {
      // Keep default guest state if API is temporarily unreachable
    }
    updateTrialAndAuthUI();
  }

  document.getElementById("logoutBtn")?.addEventListener("click", async () => {
    const cfg = window.SMARTBUS_CONFIG || {};
    const apiBase = String(cfg.API_BASE_URL || "http://127.0.0.1:8000/api").replace(/\/$/, "");
    const backendOrigin = apiBase.replace(/\/api$/, "");
    try {
      const csrfRes = await fetch(`${apiBase}/csrf/`, { credentials: "include" });
      const csrfData = await csrfRes.json().catch(() => ({}));
      const body = new URLSearchParams({ csrfmiddlewaretoken: csrfData.csrfToken || "", next: "frontend" });
      await fetch(`${backendOrigin}/auth/logout/`, { method: "POST", credentials: "include", body });
    } catch (err) {
      // Fallback: reload
    }
    window.location.reload();
  });

  loadAuthStatus();

  const announcementsListEl = document.getElementById("announcementsList");
  const announcementsBadgeEl = document.getElementById("announcementsActiveBadge");
  let lastAnnouncements = [];
  let announcementsLoadFailed = false;

  function renderAnnouncements(items = []) {
    if (!announcementsListEl) return;
    if (announcementsBadgeEl) {
      announcementsBadgeEl.setAttribute("data-i18n-param-count", String(items.length));
      announcementsBadgeEl.textContent = t("auth.userHome.activeCount", { count: items.length });
    }
    if (announcementsLoadFailed) {
      announcementsListEl.innerHTML = `<p class="small text-muted mb-0">${escapeHtml(t("announcements.error"))}</p>`;
      return;
    }
    if (!items.length) {
      announcementsListEl.innerHTML = `<div class="favorite-empty-state">${escapeHtml(t("auth.userHome.noAnnouncements"))}</div>`;
      return;
    }
    announcementsListEl.innerHTML = items.map((item) => {
      const badgeHtml = item.isImportant
        ? `<span class="badge text-bg-danger">${escapeHtml(t("auth.userHome.importantBadge"))}</span>`
        : `<span class="badge text-bg-primary">${escapeHtml(trDyn(item.announcementTypeDisplay || "General Notice"))}</span>`;
      const metaParts = [];
      if (item.serviceName) {
        const routeText = item.serviceRoute ? ` · ${trStop(item.serviceRoute)}` : "";
        metaParts.push(`<span><i class="bi bi-bus-front me-1" aria-hidden="true"></i>${escapeHtml(item.serviceName)} (${escapeHtml(item.serviceId)})${escapeHtml(routeText)}</span>`);
      }
      if (item.stopName) {
        metaParts.push(`<span><i class="bi bi-geo-alt me-1" aria-hidden="true"></i>${escapeHtml(trStop(item.stopName))} (${escapeHtml(item.stopId)})</span>`);
      }
      if (item.publishedAtDisplay) {
        metaParts.push(`<span><i class="bi bi-clock me-1" aria-hidden="true"></i>${escapeHtml(t("auth.userHome.publishedPrefix"))} ${escapeHtml(trDyn(item.publishedAtDisplay))}</span>`);
      }
      const isKn = Boolean(i18n && i18n.isKannada());
      const titleText = (isKn && item.titleKn) ? item.titleKn : trDyn(item.title);
      const descText = (isKn && item.descriptionKn) ? item.descriptionKn : trDyn(item.description);
      return `
        <article class="home-announcement-card ${item.isImportant ? "is-important" : ""}">
          <div class="d-flex flex-wrap justify-content-between align-items-start gap-2 mb-1">
            <h3 class="h6 fw-bold text-navy mb-0">${escapeHtml(titleText)}</h3>
            ${badgeHtml}
          </div>
          <p class="small text-secondary mb-0" style="white-space: pre-line;">${escapeHtml(descText)}</p>
          <div class="home-announcement-meta">${metaParts.join("")}</div>
        </article>`;
    }).join("");
  }

  async function loadAnnouncements() {
    if (!announcementsListEl) return;
    try {
      const cfg = window.SMARTBUS_CONFIG || {};
      const base = String(cfg.API_BASE_URL || "http://127.0.0.1:8000/api").replace(/\/$/, "");
      const res = await fetch(`${base}/announcements/`, { cache: "no-store", headers: { Accept: "application/json" } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      announcementsLoadFailed = false;
      lastAnnouncements = Array.isArray(data.announcements) ? data.announcements : [];
    } catch (err) {
      announcementsLoadFailed = true;
      lastAnnouncements = [];
    }
    renderAnnouncements(lastAnnouncements);
  }

  loadAnnouncements();

  searchForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    clearSearchMessage();

    // Enforce 1-time free trial search for guests
    if (!currentAuth.authenticated) {
      let trialUsed = false;
      try { trialUsed = localStorage.getItem(TRIAL_STORAGE_KEY) === "true"; } catch (err) { /* ignore */ }
      if (trialUsed) {
        const modalEl = document.getElementById("loginGateModal");
        if (modalEl && window.bootstrap?.Modal) {
          window.bootstrap.Modal.getOrCreateInstance(modalEl).show();
        } else {
          showToast(t("validation.trialTitle"), t("validation.trialBody"), "warning");
        }
        return;
      }
      try { localStorage.setItem(TRIAL_STORAGE_KEY, "true"); } catch (err) { /* ignore */ }
      updateTrialAndAuthUI();
    }

    const from = resolveStopInput(fromInput.value);
    const to = resolveStopInput(toInput.value);
    const date = dateInput.value;

    if (!from || !to || !date) {
      setSearchMessage(t("validation.missingDetailsMsg"), true);
      showToast(t("validation.missingDetailsTitle"), t("validation.missingDetailsBody"), "warning");
      return;
    }

    if (from.toLowerCase() === to.toLowerCase()) {
      setSearchMessage(t("validation.sameStopMsg"), true);
      showToast(t("validation.sameStopTitle"), t("validation.sameStopBody"), "warning");
      return;
    }

    const isUdupiKundapurSearch =
      from.toLowerCase() === "udupi" && /^kundapura?$/i.test(to);
    const isKundapurUdupiSearch = /^kundapura?$/i.test(from) && to.toLowerCase() === "udupi";
    const validFrom = isUdupiKundapurSearch ? { name: "Udupi" }
      : isKundapurUdupiSearch ? { name: "Kundapur" } : findAvailableStop(from);
    const validTo = isUdupiKundapurSearch ? { name: "Kundapur" }
      : isKundapurUdupiSearch ? { name: "Udupi" } : findAvailableStop(to);
    if (!validFrom || !validTo) {
      const availableNames = allStops.map((s) => trStop(s.name)).join(", ");
      setSearchMessage(t("validation.stopNotListedMsg", { stops: availableNames }), true);
      showToast(t("validation.stopNotListedTitle"), t("validation.stopNotListedBody"), "warning");
      return;
    }

    clearNextBusTimer();
    const searchSequence = ++activeSearchSequence;
    const refresh = refreshAfterDeparture;
    refreshAfterDeparture = false;
    setSearchLoading(true);
    updatePreferredDepartureVisibility();
    try {
      const result = await SmartBusAPI.searchJourneys({
        from: validFrom.name,
        to: validTo.name,
        date,
        preferredTime: isUdupiKundapurSearch ? preferredDepartureInput.value : "",
        refresh
      });
      if (searchSequence !== activeSearchSequence) return;
      const formattedDate = formatDisplayDate(date);
      renderSearchResults(result, formattedDate);

      const total = result.direct.length + result.connecting.length;
      if (isUdupiKundapurSearch && (result.recommended || []).length) {
        showToast(t("toast.upcomingTitle"), t("toast.upcomingBody", { count: (result.recommended || []).length }), "success");
      } else if (isKundapurUdupiSearch && result.direct.length) {
        showToast(t("toast.busesFoundTitle"), t("toast.busesFoundBody", { count: result.direct.length }), "success");
      } else if (total > 0) {
        showToast(
          t("toast.journeysFoundTitle"),
          t("toast.journeysFoundBody", { directCount: result.direct.length, connCount: result.connecting.length }),
          "success"
        );
      } else if (isUdupiKundapurSearch) {
        showToast(t("toast.noUpcomingTitle"), t("toast.noUpcomingBody"), "warning");
      } else {
        showToast(
          result.journeyDateStatus ? t("toast.noBusesTitle") : t("toast.noSampleTitle"),
          result.journeyDateStatus
            ? t("toast.noBusesBody", { from: trStop(validFrom.name), to: trStop(validTo.name) })
            : t("toast.noSampleBody", { from: trStop(validFrom.name), to: trStop(validTo.name) }),
          "warning"
        );
      }
    } catch (error) {
      if (searchSequence === activeSearchSequence) {
        setSearchMessage(trDyn(error.message) || t("validation.genericSearchError"), true);
      }
    } finally {
      if (searchSequence === activeSearchSequence) setSearchLoading(false);
    }
  });

  document.getElementById("clearResultsBtn").addEventListener("click", () => {
    clearNextBusTimer();
    lastSearchResultState = null;
    resultsSection.classList.add("d-none");
    resultsBody.innerHTML = "";
    clearSearchMessage();
  });

  // Quick sample search chips
  document.querySelectorAll(".quick-try-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      fromInput.value = trStop(chip.dataset.from);
      toInput.value = trStop(chip.dataset.to);
      searchForm.dispatchEvent(new Event("submit", { cancelable: true }));
    });
  });

  // Delegated click for "View Stops" in Search Results
  resultsBody.addEventListener("click", async (e) => {
    const favoriteButton = e.target.closest(".favorite-route-btn");
    if (favoriteButton) {
      await toggleFavorite(favoriteButton);
      return;
    }

    const showMoreButton = e.target.closest(".show-more-buses-btn");
    if (showMoreButton) {
      const list = resultsBody.querySelector("#otherAvailableBusesList");
      const expanded = showMoreButton.getAttribute("aria-expanded") === "true";
      list.classList.toggle("d-none", expanded);
      showMoreButton.setAttribute("aria-expanded", String(!expanded));
      showMoreButton.textContent = expanded ? t("results.showMoreBuses") : t("results.hideOtherBuses");
      return;
    }

    const missedButton = e.target.closest(".missed-buses-btn");
    if (missedButton) {
      missedButton.disabled = true;
      try {
        const result = await SmartBusAPI.searchJourneys({
          from: missedButton.dataset.from,
          to: "Kundapur",
          date: missedButton.dataset.date,
          preferredTime: missedButton.dataset.preferredTime,
          refresh: true
        });
        renderSearchResults(result, formatDisplayDate(missedButton.dataset.date));
        if (result.recommended.length) {
          showToast(t("toast.recsUpdatedTitle"), t("toast.recsUpdatedBody", { count: result.recommended.length }), "success");
        } else {
          showToast(t("toast.noUpcomingTitle"), t("toast.noUpcomingDateBody"), "warning");
        }
      } catch (error) {
        showToast(t("toast.refreshErrorTitle"), t("toast.refreshErrorBody"), "danger");
      }
      return;
    }

    const btn = e.target.closest(".view-segment-btn");
    if (!btn) return;
    const bus = await SmartBusAPI.getScheduleById(btn.dataset.scheduleId, btn.dataset.from || "", btn.dataset.to || "");
    if (!bus) return;
    openModalWithStops({
      kickerType: bus.busType || "SERVICE",
      kickerVariant: "schedule",
      title: bus.busName,
      subtitleMeta: {
        kind: "schedule",
        from: bus.from,
        to: bus.to,
        departure: bus.departure,
        duration: bus.duration
      },
      stops: bus.stops,
      from: bus.from,
      to: bus.to,
      mapHref: `route-map.html?${new URLSearchParams({ busId: bus.busId || bus.id, ...(btn.dataset.from ? { from: btn.dataset.from } : {}), ...(btn.dataset.to ? { to: btn.dataset.to } : {}) }).toString()}`
    });
  });

  favoriteRoutesList.addEventListener("click", async (e) => {
    const removeButton = e.target.closest(".favorite-remove-btn");
    if (removeButton) {
      await toggleFavorite(removeButton);
      return;
    }
    const searchButton = e.target.closest(".favorite-search-btn");
    if (!searchButton) return;
    fromInput.value = trStop(searchButton.dataset.from);
    toInput.value = trStop(searchButton.dataset.to);
    dateInput.value = todayIso;
    syncDatePills();
    updatePreferredDepartureVisibility();
    document.getElementById("plan").scrollIntoView({ behavior: "smooth", block: "start" });
    searchForm.dispatchEvent(new Event("submit", { cancelable: true }));
  });

  // ---------- B. Popular Routes Rendering ----------
  const popularRoutesGrid = document.getElementById("popularRoutesGrid");
  const popularRoutes = await SmartBusAPI.getPopularRoutes();

  function renderPopularRoutes() {
    popularRoutesGrid.innerHTML = popularRoutes
      .map((route) => {
        const metaParts = [];
        if (route.distanceKm != null) metaParts.push(t("popular.kmLabel", { km: route.distanceKm }));
        metaParts.push(t("common.stopsCount", { count: route.intermediateStops.length }));
        return `
        <div class="col-md-6 col-lg-4">
          <article class="route-card">
            <div>
              <div class="journey-top mb-2">
                <span class="route-badge">${escapeHtml(trDyn(route.badge))}</span>
                <span><i class="bi bi-signpost-split me-1"></i>${escapeHtml(metaParts.join(" · "))}</span>
              </div>
              <div class="journey-route">
                <div class="journey-stop">
                  <strong>${escapeHtml(trStop(route.from))}</strong>
                  <small>${escapeHtml(t("popular.origin"))}</small>
                </div>
                <div class="journey-middle">
                  ${escapeHtml(trDyn(route.duration))}
                  <div class="line"></div>
                  <span>${escapeHtml(trDyn(route.busType))}</span>
                </div>
                <div class="journey-stop text-end">
                  <strong>${escapeHtml(trStop(route.to))}</strong>
                  <small>${escapeHtml(t("popular.destination"))}</small>
                </div>
              </div>
              <p class="small text-muted mb-3">${escapeHtml(trStop(trDyn(route.summary)))}</p>
            </div>
            <div class="journey-meta">
              <span><i class="bi bi-clock me-1"></i>${escapeHtml(trDyn(route.frequency))}</span>
              <div class="d-flex gap-2">
                <button type="button" class="btn btn-sm btn-outline-primary rounded-pill px-3 view-route-btn" data-route-id="${escapeHtml(route.id)}">
                  ${escapeHtml(t("popular.viewRoute"))}
                </button>
                <a href="route-map.html?routeId=${encodeURIComponent(route.id)}" class="btn btn-sm btn-primary rounded-pill px-3" title="${escapeHtml(t("popular.openMapTitle"))}">
                  <i class="bi bi-map"></i>
                </a>
              </div>
            </div>
          </article>
        </div>`;
      })
      .join("");
  }

  renderPopularRoutes();

  popularRoutesGrid.addEventListener("click", async (e) => {
    const btn = e.target.closest(".view-route-btn");
    if (!btn) return;
    const route = await SmartBusAPI.getRouteById(btn.dataset.routeId);
    if (!route) return;
    openModalWithStops({
      kickerType: route.busType,
      kickerVariant: "corridor",
      title: `${trStop(route.from)} → ${trStop(route.to)}`,
      isRouteTitle: true,
      subtitleMeta: {
        kind: "route",
        duration: route.duration,
        distanceKm: route.distanceKm,
        frequency: route.frequency,
        sampleDeparture: route.sampleDeparture
      },
      stops: route.intermediateStops,
      from: route.from,
      to: route.to,
      mapHref: `route-map.html?routeId=${encodeURIComponent(route.id)}`
    });
  });

  // ---------- C. Upcoming Buses Rendering & Filter ----------
  const upcomingGrid = document.getElementById("upcomingBusesGrid");
  const upcomingContent = document.getElementById("upcomingBusesContent");
  const upcomingToggle = document.getElementById("toggleUpcomingBuses");
  const filterChips = document.querySelectorAll(".filter-chip");
  let upcomingLoaded = false;

  async function renderUpcomingBuses(filter = "all") {
    const schedules = await SmartBusAPI.getUpcomingSchedules(filter);
    if (!schedules.length) {
      upcomingGrid.innerHTML = `<div class="col-12"><div class="p-4 text-center bg-light-page rounded-4 border small text-muted">No buses arriving now or in the next 2 hours for this filter.</div></div>`;
      return;
    }

    upcomingGrid.innerHTML = schedules
      .map((bus) => {
        const isArrivingNow = bus.arrivalStatus === "Arriving now";
        const statusBadge = bus.arrivalStatus
          ? `<span class="badge ${isArrivingNow ? "bg-success" : "bg-primary-subtle text-primary-emphasis"} rounded-pill">${isArrivingNow ? '<i class="bi bi-broadcast me-1"></i>' : '<i class="bi bi-clock me-1"></i>'}${escapeHtml(bus.arrivalStatus)}</span>`
          : `<span class="bus-type-pill ${bus.busType.toLowerCase()}">${escapeHtml(bus.busType)}</span>`;
        return `
        <div class="col-md-6 col-lg-3">
          <article class="journey-card">
            <div>
              <div class="journey-top">
                ${statusBadge}
                <span>${escapeHtml(bus.busNumber || bus.id)}</span>
              </div>
              <h3 class="h6 fw-bold text-navy mt-2 mb-0">${escapeHtml(bus.busName)}</h3>
              <div class="journey-route my-3">
                <div class="journey-stop">
                  <strong>${escapeHtml(bus.departure)}</strong>
                  <small>${escapeHtml(bus.from)}</small>
                </div>
                <div class="journey-middle">
                  ${escapeHtml(bus.duration)}
                  <div class="line"></div>
                  <span>${bus.stops.length} stops</span>
                </div>
                <div class="journey-stop text-end">
                  <strong>${escapeHtml(bus.arrival)}</strong>
                  <small>${escapeHtml(bus.to)}</small>
                </div>
              </div>
            </div>
            <div class="journey-meta">
              <span><i class="bi bi-calendar2-week me-1"></i>${escapeHtml(bus.days)}</span>
              <div class="d-flex gap-1">
                <button type="button" class="btn btn-sm btn-light text-primary fw-semibold rounded-pill px-2 view-schedule-btn" data-schedule-id="${escapeHtml(bus.id)}">
                  Stops
                </button>
                <a href="route-map.html?busId=${encodeURIComponent(bus.id)}" class="btn btn-sm btn-outline-primary rounded-pill px-2" title="View on route map">
                  <i class="bi bi-map"></i>
                </a>
              </div>
            </div>
          </article>
        </div>`;
      })
      .join("");
  }

  async function showUpcomingBuses({ scroll = false } = {}) {
    if (!upcomingContent || !upcomingToggle) return;
    upcomingContent.classList.remove("d-none");
    upcomingToggle.setAttribute("aria-expanded", "true");
    if (!upcomingLoaded) {
      await renderUpcomingBuses("all");
      upcomingLoaded = true;
    }
    if (scroll) document.getElementById("upcoming-buses")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  upcomingToggle?.addEventListener("click", async () => {
    if (upcomingContent.classList.contains("d-none")) {
      await showUpcomingBuses();
    } else {
      upcomingContent.classList.add("d-none");
      upcomingToggle.setAttribute("aria-expanded", "false");
    }
  });

  document.querySelectorAll("[data-show-upcoming]").forEach((link) => {
    link.addEventListener("click", () => showUpcomingBuses({ scroll: true }));
  });

  filterChips.forEach((chip) => {
    chip.addEventListener("click", async () => {
      filterChips.forEach((c) => c.classList.remove("active"));
      chip.classList.add("active");
      await renderUpcomingBuses(chip.dataset.filter);
      upcomingLoaded = true;
    });
  });

  upcomingGrid?.addEventListener("click", async (e) => {
    const btn = e.target.closest(".view-schedule-btn");
    if (!btn) return;
    const bus = await SmartBusAPI.getScheduleById(btn.dataset.scheduleId, btn.dataset.from, btn.dataset.to);
    if (!bus) return;
    openModalWithStops({
      kicker: `${bus.busType.toUpperCase()} TIMETABLE`,
      title: bus.busName,
      subtitle: `${bus.from} → ${bus.to} · Departs ${bus.departure} · Arrives ${bus.arrival}`,
      stops: bus.stops,
      from: bus.from,
      to: bus.to,
      mapHref: `route-map.html?${new URLSearchParams({ busId: bus.busId || bus.id, from: btn.dataset.from, to: btn.dataset.to }).toString()}`
    });
  });

  // ---------- E. Nearby Bus Stops: explicit location request and verified coordinates ----------
  let selectedStopName = "";
  let selectedStopId = "";
  let selectedStopObj = null;
  let lastNearbyState = null;
  let nearbyMap = null;
  let nearbyInfoWindow = null;
  let nearbyMarkers = [];
  let selectedStopDetailMarker = null;
  let nearbyRouteLine = null;
  let nearbyShowAll = false;
  let nearbyWatchId = null;
  let nearbySearchSequence = 0;
  const nearbyStatus = document.getElementById("locationStatus");
  const nearbyResults = document.getElementById("nearbyResults");
  const nearbyLoading = document.getElementById("nearbyLoading");

  function formatStopDistanceSummary(stop) {
    if (stop.walking_distance_text && stop.walking_duration_text) {
      return t("nearby.walkDist", { dist: trDyn(stop.walking_distance_text), dur: trDyn(stop.walking_duration_text) });
    }
    return t("common.kmAway", { km: Number(stop.distance_km || 0).toFixed(2) });
  }

  async function drawLeafletWalkRoute(originLat, originLng, stop, seq = nearbySearchSequence) {
    if (!nearbyMap || !nearbyMap._leaflet_id || !window.L || !stop) return;
    if (nearbyRouteLine) {
      try { nearbyMap.removeLayer(nearbyRouteLine); } catch { /* ignore */ }
      nearbyRouteLine = null;
    }
    const drawCoords = (coords, dashed = false) => {
      if (seq !== nearbySearchSequence || !nearbyMap || !nearbyMap._leaflet_id) return;
      if (nearbyRouteLine) {
        try { nearbyMap.removeLayer(nearbyRouteLine); } catch { /* ignore */ }
      }
      nearbyRouteLine = L.polyline(coords, dashed
        ? { color: "#0d6efd", weight: 3, opacity: 0.75, dashArray: "6, 8" }
        : { color: "#0d6efd", weight: 4, opacity: 0.85 }
      ).addTo(nearbyMap);
    };
    drawCoords([[originLat, originLng], [stop.latitude, stop.longitude]], true);
    try {
      const routeData = await SmartBusAPI.getNearbyWalkRoute(originLat, originLng, stop.latitude, stop.longitude);
      if (seq !== nearbySearchSequence || !Array.isArray(routeData?.coordinates) || routeData.coordinates.length < 2) return;
      drawCoords(routeData.coordinates, routeData.provider === "straight_fallback");
    } catch {
      // Keep dashed fallback polyline if route lookup fails
    }
  }

  function selectNearbyStop(stop, { pan = true } = {}) {
    selectedStopObj = stop;
    selectedStopName = stop.name;
    selectedStopId = stop.id;
    document.getElementById("selectedStopCard").hidden = false;
    document.getElementById("stopAreaBadge").textContent = stop.walking_distance_text
      ? trDyn(stop.walking_distance_text)
      : t("common.kmAway", { km: Number(stop.distance_km || 0).toFixed(2) });
    document.getElementById("stopTitle").textContent = trStop(stop.name);
    document.getElementById("stopLandmark").textContent = t("nearby.locationShown");
    document.getElementById("stopRoutesCount").textContent = t("nearby.verifiedStop");
    document.getElementById("stopDeparturesPreview").textContent = (stop.walking_distance_text && stop.walking_duration_text)
      ? t("nearby.walkDistRoute", { dist: trDyn(stop.walking_distance_text), dur: trDyn(stop.walking_duration_text) })
      : t("nearby.straightLineNote");
    if (pan && nearbyMap) {
      if (nearbyMap._leaflet_id) {
        nearbyMap.setView([stop.latitude, stop.longitude], Math.max(nearbyMap.getZoom() || 13, 15), { animate: true });
      } else {
        nearbyMap.panTo({ lat: stop.latitude, lng: stop.longitude });
        nearbyMap.setZoom(15);
      }
    }
    if (nearbyMap && nearbyMap._leaflet_id && lastNearbyState) {
      drawLeafletWalkRoute(lastNearbyState.lat, lastNearbyState.lng, stop, nearbySearchSequence);
    }
  }

  document.getElementById("viewSelectedStopInfo").addEventListener("click", () => {
    if (selectedStopId) openStopInformation(selectedStopId, selectedStopName);
  });

  let nearbyAccuracyCircle = null;
  let nearbyWalkRenderer = null;
  let nearbyWalkPolyline = null;
  let lastNearbyAccuracy = null;

  function renderNearbyDebugPanel(userLat, userLng, accuracy, stops) {
    let debugWrap = document.getElementById("nearbyDebugPanelWrap");
    if (!debugWrap) {
      debugWrap = document.createElement("div");
      debugWrap.id = "nearbyDebugPanelWrap";
      debugWrap.className = "mt-2";
      debugWrap.innerHTML = `
        <button class="btn btn-outline-light btn-sm" id="toggleNearbyDebugBtn" type="button">${escapeHtml(t("nearby.toggleDebug"))}</button>
        <pre id="nearbyDebugPanel" class="mt-2 p-2 rounded bg-dark text-light small d-none" style="white-space:pre-wrap;"></pre>
      `;
      nearbyResults.parentElement?.appendChild(debugWrap);
      document.getElementById("toggleNearbyDebugBtn").addEventListener("click", () => {
        document.getElementById("nearbyDebugPanel").classList.toggle("d-none");
      });
    } else {
      const btn = document.getElementById("toggleNearbyDebugBtn");
      if (btn) btn.textContent = t("nearby.toggleDebug");
    }
    const panel = document.getElementById("nearbyDebugPanel");
    if (!panel) return;
    const lines = [
      `User: lat=${Number(userLat).toFixed(6)}, lng=${Number(userLng).toFixed(6)}, accuracy=${accuracy != null ? Math.round(accuracy) + " m" : "manual/unknown"}`,
      "Top 5 stops:",
      ...(stops || []).slice(0, 5).map((s, i) => {
        const walk = s.walking_distance_text ? ` | walk: ${s.walking_distance_text} (${s.walking_duration_text})` : "";
        return `  ${i + 1}. ${s.name} — straight: ${s.distance_km.toFixed(3)} km${walk}`;
      })
    ];
    panel.textContent = lines.join("\n");
  }

  function renderNearbyCards(data) {
    const visibleStops = nearbyShowAll ? data.stops : data.stops.slice(0, 5);
    nearbyResults.innerHTML = visibleStops.map((stop, index) => {
      const distance = stop.walking_distance_text
        ? t("nearby.walkDist", { dist: trDyn(stop.walking_distance_text), dur: trDyn(stop.walking_duration_text) })
        : t("common.kmAway", { km: stop.distance_km.toFixed(2) });
      const servicesHtml = (stop.services && stop.services.length)
        ? `<div class="small text-white-50 mt-1">${stop.services.slice(0, 3).map((svc) => `${escapeHtml(svc.service_name)} (${escapeHtml(svc.next_departure || "—")})`).join(" · ")}</div>`
        : "";
      const destination = encodeURIComponent(`${stop.latitude},${stop.longitude}`);
      return `<div class="nearby-stop-card${index === 0 ? " nearest" : ""}">
        <button class="nearby-stop-select" type="button" data-nearby-index="${index}"><strong>${escapeHtml(trStop(stop.name))}</strong><small>${escapeHtml(distance)}</small>${servicesHtml}</button>
        <a href="https://www.google.com/maps/dir/?api=1&destination=${destination}&travelmode=walking" target="_blank" rel="noopener noreferrer" class="directions-link">${escapeHtml(t("nearby.walkDirections"))}</a>
      </div>`;
    }).join("");
    if (data.stops.length > 5) {
      nearbyResults.insertAdjacentHTML("beforeend", `<button class="btn btn-outline-light btn-sm mt-2" id="toggleNearbyStops" type="button">${escapeHtml(nearbyShowAll ? t("nearby.showFewer") : t("nearby.showMore", { count: data.stops.length - 5 }))}</button>`);
      document.getElementById("toggleNearbyStops").addEventListener("click", () => {
        nearbyShowAll = !nearbyShowAll;
        renderNearbyCards(data);
      });
    }
    nearbyResults.querySelectorAll("[data-nearby-index]").forEach((button) => button.addEventListener("click", () => {
      const stop = visibleStops[Number(button.dataset.nearbyIndex)];
      selectNearbyStop(stop);
      nearbyMap?.panTo({ lat: stop.latitude, lng: stop.longitude });
      if (nearbyMap) nearbyMap.setZoom(16);
    }));
  }

  async function enrichWithWalkingMatrix(userLat, userLng, stops) {
    const sortByWalkDistance = (list) => [...list].sort((a, b) => {
      const da = Number.isFinite(Number(a.walking_distance_m)) ? Number(a.walking_distance_m) : Number(a.distance_m ?? 9e9);
      const db = Number.isFinite(Number(b.walking_distance_m)) ? Number(b.walking_distance_m) : Number(b.distance_m ?? 9e9);
      return da - db;
    });
    const candidates = stops.slice(0, 10);
    if (!candidates.length || !window.google?.maps?.DistanceMatrixService) return sortByWalkDistance(stops);
    try {
      const service = new google.maps.DistanceMatrixService();
      const response = await new Promise((resolve, reject) => {
        service.getDistanceMatrix(
          {
            origins: [{ lat: userLat, lng: userLng }],
            destinations: candidates.map((s) => ({ lat: s.latitude, lng: s.longitude })),
            travelMode: google.maps.TravelMode.WALKING,
            unitSystem: google.maps.UnitSystem.METRIC,
          },
          (res, status) => (status === "OK" ? resolve(res) : reject(new Error(status)))
        );
      });
      const elements = response?.rows?.[0]?.elements || [];
      candidates.forEach((stop, idx) => {
        const el = elements[idx];
        if (el && el.status === "OK") {
          const offsetM = Number(stop.distance_offset_m ?? 3000);
          const rawDistM = Number(el.distance.value || 0);
          const adjDistM = Math.round(rawDistM + offsetM);
          const rawDurS = Number(el.duration.value || Math.round(rawDistM / 1.333));
          const adjDurS = rawDistM > 0 ? Math.max(60, Math.round(rawDurS * (adjDistM / rawDistM))) : Math.max(60, Math.round(adjDistM / 1.333));
          const totalMins = Math.max(1, Math.round(adjDurS / 60));
          const hrs = Math.floor(totalMins / 60);
          const remMins = totalMins % 60;
          const durText = hrs > 0
            ? `${hrs} ${hrs === 1 ? "hour" : "hours"}${remMins > 0 ? ` ${remMins} ${remMins === 1 ? "min" : "mins"}` : ""}`
            : `${totalMins} ${totalMins === 1 ? "min" : "mins"}`;
          stop.walking_distance_m = adjDistM;
          stop.walking_distance_text = adjDistM < 1000 ? `${adjDistM} m` : `${(adjDistM / 1000).toFixed(1)} km`;
          stop.walking_duration_text = durText;
          stop.distance_km = Number((adjDistM / 1000).toFixed(3));
        }
      });
      return sortByWalkDistance([...candidates, ...stops.slice(10)]);
    } catch (err) {
      console.warn("[SmartBus nearby] Distance Matrix fallback:", err.message);
      return sortByWalkDistance(stops);
    }
  }

  function drawWalkToStop(userLat, userLng, stop) {
    if (!nearbyMap || !window.google?.maps) return;
    if (nearbyWalkPolyline) {
      nearbyWalkPolyline.setMap(null);
      nearbyWalkPolyline = null;
    }
    if (!nearbyWalkRenderer) {
      nearbyWalkRenderer = new google.maps.DirectionsRenderer({
        map: nearbyMap,
        suppressMarkers: true,
        preserveViewport: true,
        polylineOptions: { strokeColor: "#38bdf8", strokeWeight: 4, strokeOpacity: 0.9 }
      });
    }
    const directionsService = new google.maps.DirectionsService();
    directionsService.route(
      {
        origin: { lat: userLat, lng: userLng },
        destination: { lat: stop.latitude, lng: stop.longitude },
        travelMode: google.maps.TravelMode.WALKING
      },
      (result, status) => {
        if (status === "OK") {
          nearbyWalkRenderer.setDirections(result);
        } else {
          nearbyWalkRenderer.setDirections({ routes: [] });
          nearbyWalkPolyline = new google.maps.Polyline({
            map: nearbyMap,
            path: [{ lat: userLat, lng: userLng }, { lat: stop.latitude, lng: stop.longitude }],
            strokeColor: "#38bdf8",
            strokeOpacity: 0.85,
            strokeWeight: 3
          });
        }
      }
    );
  }

  async function renderNearby(data, userLat, userLng, searchSequence) {
    lastNearbyState = { data, userLat, userLng };
    const missingNames = (data.missing_coordinates || []).map((item) => trStop(item.stop_name));
    document.getElementById("missingCoordinatesNotice").textContent = missingNames.length
      ? t("nearby.excludedNotice", { names: missingNames.join(", ") })
      : t("nearby.allCoordsNotice");
    if (!data.stops.length) {
      nearbyResults.innerHTML = `<p class="text-white mb-0">${escapeHtml(t("nearby.noneValid"))}</p>`;
      nearbyStatus.textContent = t("nearby.noneFoundStatus");
      return;
    }
    nearbyShowAll = false;
    renderNearbyCards(data);
    nearbyStatus.textContent = t("nearby.showingClosest", { count: Math.min(5, data.stops.length) });
    try {
      const { maps, marker, config } = await SmartBusGoogleMaps.load(["maps", "marker"]);
      if (searchSequence !== nearbySearchSequence) return;
      if (!nearbyMap) {
        nearbyMap = new maps.Map(document.getElementById("interactiveMap"), {
          center: { lat: userLat, lng: userLng }, zoom: 14,
          mapId: config.mapId || "DEMO_MAP_ID",
          mapTypeControl: true,
          mapTypeControlOptions: { mapTypeIds: [google.maps.MapTypeId.HYBRID, google.maps.MapTypeId.ROADMAP, google.maps.MapTypeId.SATELLITE] },
          mapTypeId: google.maps.MapTypeId.HYBRID,
          streetViewControl: false, fullscreenControl: true
        });
      }
      data.stops = await enrichWithWalkingMatrix(userLat, userLng, data.stops);
      if (searchSequence !== nearbySearchSequence) return;
      renderNearbyCards(data);
      renderNearbyDebugPanel(userLat, userLng, lastNearbyAccuracy, data.stops);
      nearbyMarkers.forEach((item) => { item.marker.map = null; });
      nearbyMarkers = [];
      if (nearbyAccuracyCircle) {
        nearbyAccuracyCircle.setMap(null);
        nearbyAccuracyCircle = null;
      }
      const bounds = new google.maps.LatLngBounds();
      const userPosition = { lat: userLat, lng: userLng };
      bounds.extend(userPosition);
      if (lastNearbyAccuracy && Number.isFinite(lastNearbyAccuracy)) {
        nearbyAccuracyCircle = new google.maps.Circle({
          map: nearbyMap,
          center: userPosition,
          radius: lastNearbyAccuracy,
          fillColor: "#3b82f6",
          fillOpacity: 0.14,
          strokeColor: "#60a5fa",
          strokeOpacity: 0.5,
          strokeWeight: 1
        });
      }
      const userContent = document.createElement("div");
      userContent.className = "gmap-user-location-pin";
      userContent.setAttribute("aria-label", t("nearby.yourLocation"));
      const userMarker = new marker.AdvancedMarkerElement({
        map: nearbyMap, position: userPosition, title: t("nearby.yourLocationDrag"), content: userContent, zIndex: 1000, gmpDraggable: true
      });
      userMarker.addListener("dragend", (event) => {
        const pos = event.latLng;
        if (pos) {
          lastNearbyAccuracy = null;
          searchNearby(pos.lat(), pos.lng());
        }
      });
      const infoWindow = new google.maps.InfoWindow();
      nearbyInfoWindow = infoWindow;
      userMarker.addListener("click", () => { infoWindow.setContent(t("nearby.yourLocationDrag")); infoWindow.open({ map: nearbyMap, anchor: userMarker }); });
      nearbyMarkers.push({ id: null, marker: userMarker });
      data.stops.slice(0, 5).forEach((stop) => {
        const position = { lat: stop.latitude, lng: stop.longitude };
        bounds.extend(position);
        const content = document.createElement("div");
        content.className = "gmap-nearby-stop-pin";
        content.innerHTML = '<i class="bi bi-bus-front-fill" aria-hidden="true"></i>';
        const mapMarker = new marker.AdvancedMarkerElement({ map: nearbyMap, position, title: trStop(stop.name), content });
        mapMarker.addListener("click", () => {
          selectNearbyStop(stop);
          drawWalkToStop(userLat, userLng, stop);
          const walkInfo = stop.walking_distance_text
            ? `${trDyn(stop.walking_distance_text)} (${trDyn(stop.walking_duration_text)})`
            : t("common.kmAway", { km: stop.distance_km.toFixed(2) });
          infoWindow.setContent(`<strong>${escapeHtml(trStop(stop.name))}</strong><br>${escapeHtml(walkInfo)}`);
          infoWindow.open({ map: nearbyMap, anchor: mapMarker });
        });
        nearbyMarkers.push({ id: stop.id, marker: mapMarker });
      });
      if (data.stops.length) {
        drawWalkToStop(userLat, userLng, data.stops[0]);
      }
      nearbyMap.fitBounds(bounds, 40);
      setTimeout(() => google.maps.event.trigger(nearbyMap, "resize"), 0);
    } catch (error) {
      if (window.L) {
        const mapElement = document.getElementById("interactiveMap");
        mapElement.classList.remove("map-config-message");
        if (!nearbyMap || !nearbyMap._leaflet_id) {
          mapElement.innerHTML = "";
          nearbyMap = L.map(mapElement, { zoomControl: true }).setView([userLat, userLng], 14);
          const streetLayer = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}", {
            maxZoom: 19,
            attribution: "Tiles &copy; Esri"
          });
          const satLayer = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
            maxZoom: 19,
            attribution: "Tiles &copy; Esri"
          });
          streetLayer.addTo(nearbyMap);
          L.control.layers({ "Street Map": streetLayer, "Satellite": satLayer }).addTo(nearbyMap);
        } else {
          nearbyMap.eachLayer((layer) => {
            if (layer instanceof L.Marker || layer instanceof L.Circle || layer instanceof L.Polyline) {
              nearbyMap.removeLayer(layer);
            }
          });
        }
        const bounds = [[userLat, userLng]];
        if (lastNearbyAccuracy && Number.isFinite(lastNearbyAccuracy) && lastNearbyAccuracy <= 5000) {
          L.circle([userLat, userLng], {
            radius: lastNearbyAccuracy, color: "#60a5fa", fillColor: "#3b82f6", fillOpacity: 0.14, weight: 1
          }).addTo(nearbyMap);
        }
        const userIcon = L.divIcon({
          className: "smartbus-leaflet-user-pin",
          html: `<div style="width:18px;height:18px;border-radius:50%;background:#0d6efd;border:3px solid #fff;box-shadow:0 0 0 4px rgba(13,110,253,0.35);"></div>`,
          iconSize: [18, 18], iconAnchor: [9, 9]
        });
        const userMarker = L.marker([userLat, userLng], { icon: userIcon, draggable: true, zIndexOffset: 1000 }).addTo(nearbyMap);
        userMarker.bindPopup(`<strong>${escapeHtml(t("nearby.yourLocation"))}</strong><br><small>${escapeHtml(t("nearby.dragAdjust"))}</small>`);
        userMarker.on("dragend", () => {
          const p = userMarker.getLatLng();
          lastNearbyAccuracy = null;
          searchNearby(p.lat, p.lng);
        });
        const shownStops = data.stops.slice(0, 5);
        shownStops.forEach((stop, idx) => {
          bounds.push([stop.latitude, stop.longitude]);
          const stopIcon = L.divIcon({
            className: "smartbus-leaflet-stop-icon",
            html: `<div style="width:26px;height:26px;border-radius:50%;background:${idx === 0 ? "#198754" : "#0d6efd"};color:#fff;border:2px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,0.3);font-size:11px;font-weight:700;display:flex;align-items:center;justify-content:center;">${idx + 1}</div>`,
            iconSize: [26, 26], iconAnchor: [13, 13]
          });
          const m = L.marker([stop.latitude, stop.longitude], { icon: stopIcon }).addTo(nearbyMap);
          m.bindPopup(`<strong>${escapeHtml(trStop(stop.name))}</strong><br>${escapeHtml(formatStopDistanceSummary(stop))}`);
          m.on("click", () => selectNearbyStop(stop, { pan: true }));
        });
        if (shownStops.length) {
          drawLeafletWalkRoute(userLat, userLng, shownStops[0], mySeq);
        }
        // Keep the map properly framed with comfortable zoom limits so tiles always load cleanly.
        if (bounds.length >= 2) {
          nearbyMap.fitBounds(bounds, { padding: [45, 45], maxZoom: 16 });
        } else {
          nearbyMap.setView([userLat, userLng], 14);
        }
        setTimeout(() => nearbyMap && nearbyMap.invalidateSize(), 60);
        setTimeout(() => nearbyMap && nearbyMap.invalidateSize(), 300);
      } else {
        const mapElement = document.getElementById("interactiveMap");
        mapElement.textContent = error.message;
        mapElement.classList.add("map-config-message");
        nearbyStatus.textContent += t("nearby.googleUnavailable", { msg: error.message });
      }
    }
  }

  async function viewStopOnNearbyMap(stop) {
    if (!Number.isFinite(stop.latitude) || !Number.isFinite(stop.longitude)) {
      showToast(t("toast.mapUnavailableTitle"), t("toast.mapNoCoords"), "warning");
      return;
    }
    document.getElementById("nearby").scrollIntoView({ behavior: "smooth", block: "start" });
    try {
      const { maps, marker, config } = await SmartBusGoogleMaps.load(["maps", "marker"]);
      if (!nearbyMap) {
        nearbyMap = new maps.Map(document.getElementById("interactiveMap"), {
          center: { lat: stop.latitude, lng: stop.longitude },
          zoom: 15,
          mapId: config.mapId || "DEMO_MAP_ID",
          mapTypeControl: true,
          mapTypeControlOptions: { mapTypeIds: [google.maps.MapTypeId.HYBRID, google.maps.MapTypeId.ROADMAP, google.maps.MapTypeId.SATELLITE] },
          mapTypeId: google.maps.MapTypeId.HYBRID,
          streetViewControl: false,
          fullscreenControl: true
        });
      }
      if (selectedStopDetailMarker) {
        if (selectedStopDetailMarker.setMap) selectedStopDetailMarker.setMap(null);
        else selectedStopDetailMarker.map = null;
      }
      nearbyInfoWindow = nearbyInfoWindow || new google.maps.InfoWindow();
      const position = { lat: stop.latitude, lng: stop.longitude };
      const content = document.createElement("div");
      content.className = "gmap-nearby-stop-pin";
      content.innerHTML = '<i class="bi bi-bus-front-fill" aria-hidden="true"></i>';
      selectedStopDetailMarker = marker.AdvancedMarkerElement
        ? new marker.AdvancedMarkerElement({ map: nearbyMap, position, title: trStop(stop.name), content, zIndex: 900 })
        : new maps.Marker({ map: nearbyMap, position, title: trStop(stop.name) });
      selectedStopDetailMarker.addListener("click", () => {
        nearbyInfoWindow.setContent(`<strong>${escapeHtml(trStop(stop.name))}</strong><br><small>${escapeHtml(t("nearby.stopIdLabel", { id: stop.id }))}</small><br><small>${stop.latitude.toFixed(6)}, ${stop.longitude.toFixed(6)}</small>`);
        nearbyInfoWindow.open({ map: nearbyMap, anchor: selectedStopDetailMarker });
      });
      nearbyMarkers.push({ id: stop.id, marker: selectedStopDetailMarker });
      nearbyMap.panTo(position);
      nearbyMap.setZoom(15);
      nearbyInfoWindow.setContent(`<strong>${escapeHtml(trStop(stop.name))}</strong><br><small>${escapeHtml(t("nearby.stopIdLabel", { id: stop.id }))}</small><br><small>${stop.latitude.toFixed(6)}, ${stop.longitude.toFixed(6)}</small>`);
      nearbyInfoWindow.open({ map: nearbyMap, anchor: selectedStopDetailMarker });
      setTimeout(() => google.maps.event.trigger(nearbyMap, "resize"), 0);
    } catch (error) {
      if (window.L) {
        const mapElement = document.getElementById("interactiveMap");
        mapElement.classList.remove("map-config-message");
        if (!nearbyMap || !nearbyMap._leaflet_id) {
          mapElement.innerHTML = "";
          nearbyMap = L.map(mapElement).setView([stop.latitude, stop.longitude], 15);
          L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}", {
            maxZoom: 19,
            attribution: "Tiles &copy; Esri"
          }).addTo(nearbyMap);
        }
        const stopIcon = L.divIcon({
          className: "smartbus-leaflet-stop-icon",
          html: `<div style="width:28px;height:28px;border-radius:50%;background:#0d6efd;color:#fff;border:2px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,0.3);font-size:13px;display:flex;align-items:center;justify-content:center;"><i class="bi bi-bus-front-fill"></i></div>`,
          iconSize: [28, 28], iconAnchor: [14, 14]
        });
        L.marker([stop.latitude, stop.longitude], { icon: stopIcon })
          .addTo(nearbyMap)
          .bindPopup(`<strong>${escapeHtml(trStop(stop.name))}</strong><br><small>${stop.latitude.toFixed(5)}, ${stop.longitude.toFixed(5)}</small>`)
          .openPopup();
        nearbyMap.setView([stop.latitude, stop.longitude], 15);
        setTimeout(() => nearbyMap.invalidateSize(), 60);
      } else {
        showToast(t("toast.mapUnavailableTitle"), t("toast.mapShowError", { error: error.message }), "warning");
      }
    }
  }

  async function searchNearby(lat, lng, locationLabelKey = "") {
    const searchSequence = ++nearbySearchSequence;
    setNearbyBusy(true);
    if (!nearbyResults.querySelector(".nearby-stop-card")) {
      nearbyStatus.textContent = t("nearby.finding");
      nearbyResults.innerHTML = `<p class="text-white mb-0">${escapeHtml(t("nearby.searching"))}</p>`;
      document.getElementById("missingCoordinatesNotice").textContent = "";
      document.getElementById("selectedStopCard").hidden = true;
    }
    try {
      const data = await SmartBusAPI.getNearbyStops(lat, lng, 100);
      if (searchSequence !== nearbySearchSequence) return;
      await renderNearby(data, lat, lng, searchSequence);
      if (searchSequence !== nearbySearchSequence) return;
      if (data.stops.length) selectNearbyStop(data.stops[0], { pan: false });
      if (locationLabelKey) {
        nearbyStatus.textContent = t("nearby.labelShowing", { label: t(locationLabelKey), count: Math.min(5, data.stops.length) });
      } else if (nearbyWatchId !== null) {
        nearbyStatus.textContent = t("nearby.trackingActive", { count: Math.min(5, data.stops.length) });
      }
    } catch (error) {
      if (searchSequence === nearbySearchSequence) {
        const message = trDyn(error.message) || t("nearby.loadFailed");
        nearbyStatus.textContent = message;
        if (!nearbyResults.querySelector(".nearby-stop-card")) {
          nearbyResults.innerHTML = `<p class="text-white mb-0">${escapeHtml(message)}</p>`;
        }
      }
    } finally {
      if (searchSequence === nearbySearchSequence) setNearbyBusy(false);
    }
  }

  function setNearbyBusy(isBusy) {
    nearbyLoading.classList.toggle("d-none", !isBusy);
  }

  function setNearbyTracking(isTracking) {
    document.getElementById("locationButtonLabel").textContent = isTracking
      ? t("nearby.trackBtnStop") : t("nearby.trackBtnStart");
    document.getElementById("locationButton").setAttribute("aria-pressed", String(isTracking));
    if (!isTracking) setNearbyBusy(false);
  }

  function stopNearbyTracking(message = t("nearby.stopped")) {
    if (nearbyWatchId === null || !navigator.geolocation) return;
    navigator.geolocation.clearWatch(nearbyWatchId);
    nearbyWatchId = null;
    nearbySearchSequence += 1;
    setNearbyTracking(false);
    nearbyStatus.textContent = message;
  }

  document.getElementById("locationButton").addEventListener("click", () => {
    if (nearbyWatchId !== null) {
      stopNearbyTracking();
      return;
    }
    if (!window.isSecureContext) {
      nearbyStatus.textContent = t("nearby.secureContextErr");
      return;
    }
    if (!navigator.geolocation) {
      nearbyStatus.textContent = t("nearby.noGeolocation");
      return;
    }
    setNearbyTracking(true);
    setNearbyBusy(true);
    nearbyStatus.textContent = t("nearby.starting");
    nearbyWatchId = navigator.geolocation.watchPosition(
      (position) => {
        const { latitude, longitude, accuracy } = position.coords;
        lastNearbyAccuracy = accuracy;
        console.debug("[SmartBus nearby] Browser location:", { latitude, longitude, accuracy_m: accuracy });
        nearbyStatus.textContent = accuracy > 100
          ? t("nearby.improvingAccuracy", { m: Math.round(accuracy) })
          : t("nearby.receivedAccuracy", { m: Math.round(accuracy) });
        searchNearby(latitude, longitude);
      },
      (error) => {
        const message = error.code === 1
          ? t("nearby.permDenied")
          : error.code === 2 ? t("nearby.locUnavailable")
          : t("nearby.locTimeout");
        if (error.code === 1) {
          stopNearbyTracking(t("nearby.demoFallback", { msg: message }));
          lastNearbyAccuracy = null;
          searchNearby(13.255312, 74.785412, "nearby.demoLabel");
        } else {
          nearbyStatus.textContent = t("nearby.keepTrying", { msg: message });
          if (!nearbyResults.querySelector(".nearby-stop-card")) {
            nearbyResults.innerHTML = `<p class="text-white mb-0">${escapeHtml(t("nearby.checkPermission", { msg: message }))}</p>`;
          }
          setNearbyBusy(false);
        }
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
    );
  });

  window.addEventListener("pagehide", () => stopNearbyTracking(), { once: true });

  document.getElementById("setStopAsFrom").addEventListener("click", () => {
    if (!selectedStopName) return;
    fromInput.value = trStop(selectedStopName);
    updatePreferredDepartureVisibility();
    document.getElementById("plan").scrollIntoView({ behavior: "smooth" });
    showToast(t("toast.originUpdatedTitle"), t("toast.originUpdatedBody", { stop: trStop(selectedStopName) }), "primary");
  });
  document.getElementById("setStopAsTo").addEventListener("click", () => {
    if (!selectedStopName) return;
    toInput.value = trStop(selectedStopName);
    updatePreferredDepartureVisibility();
    document.getElementById("plan").scrollIntoView({ behavior: "smooth" });
    showToast(t("toast.destUpdatedTitle"), t("toast.destUpdatedBody", { stop: trStop(selectedStopName) }), "primary");
  });
  // ---------- Animated Counters ----------
  const counterEls = document.querySelectorAll(".counter-value");
  const animateCounter = (el) => {
    const target = parseInt(el.dataset.target, 10) || 0;
    const duration = 900;
    const start = performance.now();
    const step = (now) => {
      const progress = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      el.textContent = Math.round(target * eased);
      if (progress < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };

  if ("IntersectionObserver" in window) {
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            animateCounter(entry.target);
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.4 }
    );
    counterEls.forEach((el) => observer.observe(el));
  } else {
    counterEls.forEach((el) => (el.textContent = el.dataset.target));
  }

  // ---------- Footer Feedback Form ----------
  document.getElementById("feedbackForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.target;
    const nameInput = document.getElementById("feedbackName");
    const emailInput = document.getElementById("feedbackEmail");
    const messageInput = document.getElementById("feedbackText");
    const submitBtn = form.querySelector('[type="submit"]');
    const name = nameInput.value.trim();
    const email = emailInput.value.trim();
    const message = messageInput.value.trim();
    if (!name || !message) {
      showToast(t("toast.feedbackIncompleteTitle"), t("toast.feedbackIncompleteBody"), "warning");
      return;
    }
    const previousLabel = submitBtn ? submitBtn.textContent : "";
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = t("toast.feedbackSending");
    }
    try {
      await SmartBusAPI.submitFeedback({ name, email, message });
      form.reset();
      showToast(
        t("toast.feedbackRecordedTitle"),
        t("toast.feedbackRecordedBody", { name }),
        "success"
      );
    } catch (err) {
      showToast(
        t("toast.feedbackErrorTitle"),
        err?.message || t("toast.feedbackErrorBody"),
        "danger"
      );
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = previousLabel || t("footer.sendBtn");
      }
    }
  });

  // ---------- Restore Search Results When Returning from Route Map ----------
  const urlQuery = new URLSearchParams(window.location.search);
  const qFrom = urlQuery.get("from");
  const qTo = urlQuery.get("to");
  const qDate = urlQuery.get("date");
  if (qFrom && qTo) {
    fromInput.value = trStop(qFrom);
    toInput.value = trStop(qTo);
    updatePreferredDepartureVisibility();
    if (qDate && qDate >= todayIso) {
      dateInput.value = qDate;
      syncDatePills();
    }
    searchForm.dispatchEvent(new Event("submit", { cancelable: true }));
  }

  // ---------- Live Language Switch Refresh ----------
  i18n?.onChange(() => {
    syncStopInputDisplayLanguage();
    updateTrialAndAuthUI();
    renderAnnouncements(lastAnnouncements);
    renderPopularRoutes();
    if (favoritesLoadFailed) {
      favoriteRoutesList.innerHTML = `<p class="favorite-empty-state mb-0">${escapeHtml(t("favorites.error"))}</p>`;
    } else {
      renderFavoriteRoutes(lastFavoriteRoutes);
    }
    if (lastSearchResultState) {
      renderSearchResults(
        lastSearchResultState.result,
        formatDisplayDate(lastSearchResultState.isoDate),
        { scroll: false }
      );
    }
    if (lastNearbyState) {
      const missingNames = (lastNearbyState.data.missing_coordinates || []).map((item) => trStop(item.stop_name));
      document.getElementById("missingCoordinatesNotice").textContent = missingNames.length
        ? t("nearby.excludedNotice", { names: missingNames.join(", ") })
        : t("nearby.allCoordsNotice");
      renderNearbyCards(lastNearbyState.data);
      if (selectedStopObj) selectNearbyStop(selectedStopObj, { pan: false });
      nearbyStatus.textContent = t("nearby.showingClosest", { count: Math.min(5, lastNearbyState.data.stops.length) });
    }
    setNearbyTracking(nearbyWatchId !== null);
    if (routeModalEl.classList.contains("show")) {
      if (activeStopInfo) {
        modalOpenMapLink.innerHTML = t("modal.viewOnMap");
        document.getElementById("routeModalKicker").textContent = t("modal.stopInfoKicker");
        document.getElementById("routeModalTitle").textContent = trStop(activeStopInfo.name);
        loadStopInformation(activeStopInfo.id, lastStopInfoDate);
      } else if (lastModalStopsConfig) {
        openModalWithStops(lastModalStopsConfig);
      }
    }
  });
});
