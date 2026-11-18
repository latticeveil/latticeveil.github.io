// Client-specific Veilnet login callbacks.
//
// LatticeVeil Unity and the frozen MonoGame Legacy client are separate
// applications with separate Windows URL protocols. A login must return to the
// client that started it, so the callback carries both the scheme and an
// explicit client tag:
//
//   Unity  : latticeveil-unity://link?client=UNITY&code=...
//   Legacy : latticeveil-legacy://link?client=LEGACY&code=...
//
// An unknown or missing client yields no URL at all: the page then shows the
// code so the player can paste it, instead of opening an arbitrary executable.
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else if (root) {
    root.LatticeVeilRouting = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const TARGETS = {
    UNITY: { scheme: "latticeveil-unity", label: "LatticeVeil Unity" },
    LEGACY: { scheme: "latticeveil-legacy", label: "LatticeVeil Legacy" }
  };

  function normalizeClient(value) {
    const normalized = String(value || "").trim().toUpperCase();
    return Object.prototype.hasOwnProperty.call(TARGETS, normalized) ? normalized : "";
  }

  function labelFor(client) {
    const key = normalizeClient(client);
    return key ? TARGETS[key].label : "";
  }

  function buildCallbackUrl(options) {
    const client = normalizeClient(options && options.client);
    if (!client) return "";
    const code = String((options && options.code) || "").trim();
    if (!code) return "";

    const platform = options && options.android ? "&platform=android" : "";
    return `${TARGETS[client].scheme}://link?client=${client}&code=${encodeURIComponent(code)}${platform}`;
  }

  function buildLaunchUrl(client) {
    const key = normalizeClient(client);
    return key ? `${TARGETS[key].scheme}://launch` : "";
  }

  return { TARGETS, normalizeClient, labelFor, buildCallbackUrl, buildLaunchUrl };
});
