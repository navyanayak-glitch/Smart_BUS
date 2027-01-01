/**
 * SmartBus Lightweight i18n Engine
 * --------------------------------
 * Handles English / Kannada switching using local SMARTBUS_TRANSLATIONS.
 * - Stores choice in localStorage ("smartbus_lang") and syncs via ?lang= across origins
 * - Updates <html lang="en|kn">
 * - Keeps digits 0-9 and brand "SmartBus" unchanged
 * - Resolves Kannada stop input back to English DB stop names for API calls
 */
window.SmartBusI18n = (() => {
  const STORAGE_KEY = "smartbus_lang";
  const SUPPORTED = new Set(["en", "kn"]);
  const dict = window.SMARTBUS_TRANSLATIONS || { en: {}, kn: {}, stops: {}, stopAliases: {}, dynamicPhrases: {} };
  const listeners = new Set();

  const KN_WEEKDAYS = ["ಭಾನು", "ಸೋಮ", "ಮಂಗಳ", "ಬುಧ", "ಗುರು", "ಶುಕ್ರ", "ಶನಿ"];
  const KN_MONTHS = ["ಜನವರಿ", "ಫೆಬ್ರವರಿ", "ಮಾರ್ಚ್", "ಏಪ್ರಿಲ್", "ಮೇ", "ಜೂನ್", "ಜುಲೈ", "ಆಗಸ್ಟ್", "ಸೆಪ್ಟೆಂಬರ್", "ಅಕ್ಟೋಬರ್", "ನವೆಂಬರ್", "ಡಿಸೆಂಬರ್"];

  // Build reverse lowercase lookups for stop translation & Kannada->English resolution
  const stopMapLower = new Map();
  const stopAliasLower = new Map();
  Object.entries(dict.stops || {}).forEach(([enName, knName]) => {
    stopMapLower.set(enName.trim().toLowerCase(), { en: enName, kn: knName });
    stopAliasLower.set(knName.trim().toLowerCase(), enName);
  });
  Object.entries(dict.stopAliases || {}).forEach(([knName, enName]) => {
    stopAliasLower.set(knName.trim().toLowerCase(), enName);
  });

  function readInitialLang() {
    try {
      const urlParam = new URLSearchParams(window.location.search).get("lang");
      if (urlParam && SUPPORTED.has(urlParam)) {
        localStorage.setItem(STORAGE_KEY, urlParam);
        return urlParam;
      }
    } catch { /* ignore */ }
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (stored && SUPPORTED.has(stored)) return stored;
    } catch { /* ignore */ }
    return "en";
  }

  let currentLang = readInitialLang();

  function interpolate(template, vars = {}) {
    return String(template).replace(/\{(\w+)\}/g, (match, key) => (
      vars[key] !== undefined && vars[key] !== null ? String(vars[key]) : match
    ));
  }

  function t(key, vars = {}, fallback = "") {
    const langTable = dict[currentLang] || {};
    const enTable = dict.en || {};
    const raw = langTable[key] !== undefined
      ? langTable[key]
      : (enTable[key] !== undefined ? enTable[key] : (fallback || key));
    return interpolate(raw, vars);
  }

  function getLang() {
    return currentLang;
  }

  function isKannada() {
    return currentLang === "kn";
  }

  function hasKannadaChars(value) {
    return /[\u0C80-\u0CFF]/.test(String(value || ""));
  }

  function translateStopName(name, lang = currentLang) {
    const raw = String(name || "").trim();
    if (!raw || lang !== "kn") return raw;
    const direct = stopMapLower.get(raw.toLowerCase());
    if (direct) return direct.kn;

    // Handle route strings like "Udupi to Kundapur" or "Udupi → Mangaluru"
    const toMatch = raw.match(/^(.+?)\s+to\s+(.+)$/i);
    if (toMatch) {
      return `${translateStopName(toMatch[1], lang)} ಇಂದ ${translateStopName(toMatch[2], lang)}`;
    }
    if (raw.includes("→")) {
      return raw.split("→").map((part) => translateStopName(part, lang)).join(" → ");
    }
    if (raw.includes("–")) {
      return raw.split("–").map((part) => translateStopName(part, lang)).join(" – ");
    }
    return raw;
  }

  /**
   * Resolve either an English or Kannada stop name back to its canonical English stop name.
   * Used before calling Django APIs or matching BUS_DATA.
   */
  function resolveStopName(inputValue, availableStops = []) {
    const raw = String(inputValue || "").trim();
    if (!raw) return "";
    const key = raw.toLowerCase();

    // 1. Direct match against live API stop list (English or Kannada display)
    for (const stop of availableStops) {
      const enName = String(stop.name || "").trim();
      if (enName.toLowerCase() === key) return enName;
      const mapped = stopMapLower.get(enName.toLowerCase());
      if (mapped && mapped.kn.toLowerCase() === key) return enName;
    }

    // 2. Exact Kannada stop / alias lookup
    if (stopAliasLower.has(key)) {
      const aliasTarget = stopAliasLower.get(key);
      // Prefer exact matching name in availableStops if present
      const liveMatch = availableStops.find(
        (s) => String(s.name || "").trim().toLowerCase() === aliasTarget.toLowerCase()
      );
      return liveMatch ? liveMatch.name : aliasTarget;
    }

    // 3. Direct English dictionary lookup
    if (stopMapLower.has(key)) return stopMapLower.get(key).en;
    return raw;
  }

  /** Return true if a stop matches a search query typed in either English or Kannada. */
  function matchesStopQuery(stop, query) {
    const q = String(query || "").trim().toLowerCase();
    if (!q) return true;
    const enName = String(stop.name || "");
    const enStand = String(stop.standName || "");
    const enArea = String(stop.area || "");
    const knName = translateStopName(enName, "kn");
    const knStand = translateStopName(enStand, "kn");
    const knArea = translateStopName(enArea, "kn");

    const haystacks = [enName, enStand, enArea, knName, knStand, knArea];
    // Also match common Kannada aliases (e.g. ಉಡುಪಿ -> Udupi Taluk / Service bus stand)
    const aliasEnglish = stopAliasLower.get(q);
    if (aliasEnglish && enName.toLowerCase().includes(aliasEnglish.toLowerCase())) return true;
    for (const [knAlias, enTarget] of stopAliasLower.entries()) {
      if (knAlias.includes(q) && enName.toLowerCase().includes(enTarget.toLowerCase())) return true;
    }
    return haystacks.some((text) => text.toLowerCase().includes(q));
  }

  /**
   * Translate dynamic server/timetable phrases while keeping 0-9 digits intact.
   */
  function translateDynamicText(text) {
    const raw = String(text ?? "").trim();
    if (!raw || currentLang !== "kn") return String(text ?? "");

    const exact = (dict.dynamicPhrases || {})[raw];
    if (exact) return exact;

    // Pattern-based runtime strings from Django views / apiService
    let m;
    if ((m = raw.match(/^In (\d+) min$/i))) {
      return `${m[1]} ನಿಮಿಷಗಳಲ್ಲಿ`;
    }
    if ((m = raw.match(/^In (\d+)h (\d+)m$/i))) {
      return `${m[1]} ಗಂಟೆ ${m[2]} ನಿಮಿಷಗಳಲ್ಲಿ`;
    }
    if ((m = raw.match(/^In (\d+)h$/i))) {
      return `${m[1]} ಗಂಟೆಯಲ್ಲಿ`;
    }
    if ((m = raw.match(/^Scheduled (\d{2}:\d{2})$/i))) {
      return `ನಿಗದಿತ ${m[1]}`;
    }
    if ((m = raw.match(/^(\d+)\s*hr\s+(\d+)\s*min$/i))) {
      return `${m[1]} ಗಂಟೆ ${m[2]} ನಿಮಿಷ`;
    }
    if ((m = raw.match(/^(\d+)\s*hr$/i))) {
      return `${m[1]} ಗಂಟೆ`;
    }
    if ((m = raw.match(/^(\d+)\s*hours?\s+(\d+)\s*mins?$/i))) {
      return `${m[1]} ಗಂಟೆ ${m[2]} ನಿಮಿಷ`;
    }
    if ((m = raw.match(/^(\d+)\s*hours?$/i))) {
      return `${m[1]} ಗಂಟೆ`;
    }
    if ((m = raw.match(/^(\d+)\s*mins?$/i))) {
      return `${m[1]} ನಿಮಿಷ`;
    }
    if ((m = raw.match(/^(\d+(?:\.\d+)?)\s*km$/i))) {
      return `${m[1]} ಕಿ.ಮೀ`;
    }
    if ((m = raw.match(/^(\d+(?:\.\d+)?)\s*m$/i))) {
      return `${m[1]} ಮೀ`;
    }
    if ((m = raw.match(/^\+(\d+)\s*min$/i))) {
      return `+${m[1]} ನಿಮಿಷ`;
    }
    if ((m = raw.match(/^Could not load stops \((\d+)\)\.$/i))) {
      return `ನಿಲ್ದಾಣಗಳನ್ನು ಲೋಡ್ ಮಾಡಲು ಸಾಧ್ಯವಾಗಲಿಲ್ಲ (${m[1]}).`;
    }
    if ((m = raw.match(/^Could not load bus stop information \((\d+)\)\.$/i))) {
      return `ಬಸ್ ನಿಲ್ದಾಣದ ಮಾಹಿತಿ ಲೋಡ್ ಮಾಡಲು ಸಾಧ್ಯವಾಗಲಿಲ್ಲ (${m[1]}).`;
    }
    if ((m = raw.match(/^Nearby bus stops could not be loaded \(server returned (\d+)\)\. Please try again\.$/i))) {
      return `ಹತ್ತಿರದ ಬಸ್ ನಿಲ್ದಾಣಗಳನ್ನು ಲೋಡ್ ಮಾಡಲು ಸಾಧ್ಯವಾಗಲಿಲ್ಲ (ಸರ್ವರ್ ದೋಷ ${m[1]}). ದಯವಿಟ್ಟು ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ.`;
    }
    if ((m = raw.match(/^Favourite update failed \((\d+)\)\.$/i))) {
      return `ನೆಚ್ಚಿನ ಪಟ್ಟಿ ನವೀಕರಣ ವಿಫಲವಾಗಿದೆ (${m[1]}).`;
    }
    if ((m = raw.match(/^Google road route could not be loaded \(HTTP (\d+)\)\.$/i))) {
      return `Google ರಸ್ತೆ ಮಾರ್ಗ ಲೋಡ್ ಮಾಡಲು ಸಾಧ್ಯವಾಗಲಿಲ್ಲ (HTTP ${m[1]}).`;
    }
    if ((m = raw.match(/^Could not load routes \((\d+)\)\.$/i))) {
      return `ಮಾರ್ಗಗಳನ್ನು ಲೋಡ್ ಮಾಡಲು ಸಾಧ್ಯವಾಗಲಿಲ್ಲ (${m[1]}).`;
    }
    if ((m = raw.match(/^Could not load departures \((\d+)\)\.$/i))) {
      return `ನಿರ್ಗಮನ ಸಮಯಗಳನ್ನು ಲೋಡ್ ಮಾಡಲು ಸಾಧ್ಯವಾಗಲಿಲ್ಲ (${m[1]}).`;
    }
    if ((m = raw.match(/^Could not search the timetable \((\d+)\)\.$/i))) {
      return `ವೇಳಾಪಟ್ಟಿ ಹುಡುಕಲು ಸಾಧ್ಯವಾಗಲಿಲ್ಲ (${m[1]}).`;
    }
    if ((m = raw.match(/^Map configuration could not be loaded \(HTTP (\d+)\)\.$/i))) {
      return `ನಕ್ಷೆ ಸೆಟ್ಟಿಂಗ್ ಲೋಡ್ ಮಾಡಲು ಸಾಧ್ಯವಾಗಲಿಲ್ಲ (HTTP ${m[1]}).`;
    }
    if ((m = raw.match(/^This password is too short\. It must contain at least (\d+) characters\.$/i))) {
      return `ಈ ಪಾಸ್‌ವರ್ಡ್ ತುಂಬಾ ಚಿಕ್ಕದಾಗಿದೆ. ಇದು ಕನಿಷ್ಠ ${m[1]} ಅಕ್ಷರಗಳನ್ನು ಹೊಂದಿರಬೇಕು.`;
    }
    if (/^The password is too similar to the /i.test(raw)) {
      return "ನಿಮ್ಮ ಪಾಸ್‌ವರ್ಡ್ ನಿಮ್ಮ ವೈಯಕ್ತಿಕ ಮಾಹಿತಿಗೆ ತುಂಬಾ ಹೋಲುವಂತಿದೆ.";
    }
    if (/^This password is too common\.$/i.test(raw)) {
      return "ಈ ಪಾಸ್‌ವರ್ಡ್ ತುಂಬಾ ಸಾಮಾನ್ಯವಾಗಿದೆ; ಬೇರೆ ಪಾಸ್‌ವರ್ಡ್ ಆರಿಸಿ.";
    }
    if (/^This password is entirely numeric\.$/i.test(raw)) {
      return "ಪಾಸ್‌ವರ್ಡ್ ಕೇವಲ ಸಂಖ್ಯೆಗಳಿಂದ ಕೂಡಿರಬಾರದು.";
    }
    const monthNamesKn = {
      jan: "ಜನವರಿ", feb: "ಫೆಬ್ರವರಿ", mar: "ಮಾರ್ಚ್", apr: "ಏಪ್ರಿಲ್",
      may: "ಮೇ", jun: "ಜೂನ್", jul: "ಜುಲೈ", aug: "ಆಗಸ್ಟ್",
      sep: "ಸೆಪ್ಟೆಂಬರ್", oct: "ಅಕ್ಟೋಬರ್", nov: "ನವೆಂಬರ್", dec: "ಡಿಸೆಂಬರ್"
    };
    if ((m = raw.match(/^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(\d{1,2}),\s*(\d{4}),\s*(\d{1,2}:\d{2}\s*(?:AM|PM))$/i))) {
      const knMonth = monthNamesKn[m[1].slice(0, 3).toLowerCase()] || m[1];
      return `${knMonth} ${m[2]}, ${m[3]}, ${m[4]}`;
    }
    return String(text ?? "");
  }

  function formatDisplayDate(isoDate) {
    const d = new Date(`${isoDate}T00:00:00`);
    if (Number.isNaN(d.getTime())) return String(isoDate || "");
    if (currentLang !== "kn") {
      return d.toLocaleDateString("en-IN", {
        weekday: "short",
        day: "numeric",
        month: "short",
        year: "numeric"
      });
    }
    const weekday = KN_WEEKDAYS[d.getDay()];
    const month = KN_MONTHS[d.getMonth()];
    return `${weekday}, ${d.getDate()} ${month} ${d.getFullYear()}`;
  }

  function syncToggleButtons() {
    document.querySelectorAll(".lang-btn[data-lang]").forEach((btn) => {
      const active = btn.dataset.lang === currentLang;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    });
  }

  function syncCrossOriginLinks() {
    document.querySelectorAll("a[href]").forEach((link) => {
      const rawHref = link.getAttribute("href");
      if (!rawHref || rawHref.startsWith("#") || rawHref.startsWith("mailto:") || rawHref.startsWith("tel:")) return;
      let parsed;
      try {
        parsed = new URL(link.href, window.location.href);
      } catch {
        return;
      }
      const isLocalSmartBusTarget =
        ["127.0.0.1", "localhost"].includes(parsed.hostname) || parsed.origin === window.location.origin;
      const isRelevantPath =
        parsed.pathname.startsWith("/auth/") ||
        parsed.pathname.endsWith("index.html") ||
        parsed.pathname.endsWith("route-map.html") ||
        parsed.pathname.endsWith("admin.html") ||
        parsed.pathname === "/";
      if (!isLocalSmartBusTarget || !isRelevantPath) return;
      if (parsed.origin !== window.location.origin) {
        parsed.searchParams.set("lang", currentLang);
        link.href = parsed.toString();
      }
    });
  }

  function applyDom(root = document) {
    if (root === document) {
      document.documentElement.lang = currentLang;
      document.documentElement.dataset.lang = currentLang;
    }

    root.querySelectorAll("[data-i18n]").forEach((el) => {
      const key = el.dataset.i18n;
      if (!key) return;
      const vars = {};
      for (const attr of el.attributes) {
        if (attr.name.startsWith("data-i18n-param-")) {
          const paramName = attr.name.slice("data-i18n-param-".length);
          vars[paramName] = attr.value;
        }
      }
      if (el.tagName === "META" && el.hasAttribute("content")) {
        el.setAttribute("content", t(key, vars));
      } else {
        el.textContent = t(key, vars);
      }
    });

    root.querySelectorAll("[data-i18n-stop]").forEach((el) => {
      if (!el.dataset.originalStop) el.dataset.originalStop = el.textContent.trim();
      const orig = el.dataset.originalStop;
      el.textContent = currentLang === "kn" ? translateStopName(orig, "kn") : orig;
    });

    root.querySelectorAll("[data-i18n-html]").forEach((el) => {
      const key = el.dataset.i18nHtml;
      if (!key) return;
      const vars = {};
      if (key === "footer.copyrightLeft") vars.year = new Date().getFullYear();
      el.innerHTML = t(key, vars);
    });

    root.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
      const key = el.dataset.i18nPlaceholder;
      if (key) el.setAttribute("placeholder", t(key));
    });

    root.querySelectorAll("[data-i18n-title]").forEach((el) => {
      const key = el.dataset.i18nTitle;
      if (key) el.setAttribute("title", t(key));
    });

    root.querySelectorAll("[data-i18n-aria]").forEach((el) => {
      const key = el.dataset.i18nAria;
      if (key) el.setAttribute("aria-label", t(key));
    });

    root.querySelectorAll("[data-i18n-dynamic]").forEach((el) => {
      const listItems = el.querySelectorAll("li");
      if (listItems.length) {
        listItems.forEach((li) => {
          if (!li.dataset.originalText) li.dataset.originalText = li.textContent.trim();
          const orig = li.dataset.originalText;
          li.textContent = currentLang === "kn" ? translateDynamicText(orig) : orig;
        });
        return;
      }
      if (!el.dataset.originalText) el.dataset.originalText = el.textContent.trim();
      const orig = el.dataset.originalText;
      el.textContent = currentLang === "kn"
        ? ((el.dataset.kn || "").trim() || translateDynamicText(orig))
        : orig;
    });

    syncToggleButtons();
    syncCrossOriginLinks();
  }

  function setLang(lang) {
    if (!SUPPORTED.has(lang) || lang === currentLang) {
      applyDom(document);
      return;
    }
    currentLang = lang;
    try {
      localStorage.setItem(STORAGE_KEY, lang);
    } catch { /* ignore */ }
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has("lang")) {
        url.searchParams.set("lang", lang);
        window.history.replaceState(null, "", url.toString());
      }
    } catch { /* ignore */ }
    applyDom(document);
    listeners.forEach((cb) => {
      try { cb(currentLang); } catch (err) { console.warn("i18n listener error:", err); }
    });
    window.dispatchEvent(new CustomEvent("smartbus:langchange", { detail: { lang: currentLang } }));
  }

  function onChange(callback) {
    if (typeof callback === "function") listeners.add(callback);
    return () => listeners.delete(callback);
  }

  function bindToggleClicks(root = document) {
    root.addEventListener("click", (event) => {
      const btn = event.target.closest(".lang-btn[data-lang]");
      if (!btn) return;
      setLang(btn.dataset.lang);
    });
  }

  // Apply <html lang> immediately before body paint if possible
  document.documentElement.lang = currentLang;
  document.documentElement.dataset.lang = currentLang;

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      applyDom(document);
      bindToggleClicks(document);
    });
  } else {
    applyDom(document);
    bindToggleClicks(document);
  }

  return {
    t,
    getLang,
    setLang,
    isKannada,
    hasKannadaChars,
    translateStopName,
    resolveStopName,
    matchesStopQuery,
    translateDynamicText,
    formatDisplayDate,
    applyDom,
    syncCrossOriginLinks,
    onChange
  };
})();
