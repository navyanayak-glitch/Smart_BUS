/** Loads Google Maps using only the public, HTTP-referrer-restricted browser key. */
window.SmartBusGoogleMaps = (() => {
  let configPromise = null;
  let scriptPromise = null;
  const libraries = new Map();
  const trDyn = (text) => (window.SmartBusI18n ? window.SmartBusI18n.translateDynamicText(text) : String(text ?? ""));

  async function getPublicConfig() {
    if (!configPromise) {
      const cfg = window.SMARTBUS_CONFIG || {};
      const base = String(cfg.API_BASE_URL || "http://127.0.0.1:8000/api").replace(/\/$/, "");
      configPromise = fetch(`${base}/maps/config/`, { headers: { Accept: "application/json" } })
        .then(async (response) => {
          if (!response.ok) throw new Error(trDyn(`Map configuration could not be loaded (HTTP ${response.status}).`));
          return response.json();
        });
    }
    return configPromise;
  }

  async function load(requestedLibraries = ["maps", "marker"]) {
    const config = await getPublicConfig();
    if (!config.browserKey) {
      throw new Error(trDyn("Google Maps is not configured. Add GOOGLE_MAPS_BROWSER_KEY to the Django .env file."));
    }
    if (!window.google?.maps?.importLibrary) {
      if (!scriptPromise) {
        scriptPromise = new Promise((resolve, reject) => {
          let settled = false;
          const fail = (error) => {
            if (settled) return;
            settled = true;
            reject(error);
          };
          window.gm_authFailure = () => fail(new Error(trDyn("Google Maps rejected the browser key. Check its website and API restrictions.")));
          const script = document.createElement("script");
          script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(config.browserKey)}&loading=async&v=weekly&libraries=maps,marker,geometry`;
          script.async = true;
          script.defer = true;
          script.onload = () => {
            if (window.google?.maps?.importLibrary) {
              settled = true;
              resolve();
            } else fail(new Error(trDyn("Google Maps JavaScript API did not initialize.")));
          };
          script.onerror = () => fail(new Error(trDyn("Could not load Google Maps JavaScript API. Check network access and key restrictions.")));
          document.head.appendChild(script);
        });
      }
      await scriptPromise;
    }

    const loaded = {};
    for (const name of requestedLibraries) {
      if (!libraries.has(name)) libraries.set(name, await google.maps.importLibrary(name));
      loaded[name] = libraries.get(name);
    }
    return { config, google, ...loaded };
  }

  return { load };
})();
