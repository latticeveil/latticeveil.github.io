// Automated tests for the client-specific login callbacks.
// Run with: node veilnet/assets/launcher-routing.test.js
const assert = require("node:assert");
const routing = require("./launcher-routing.js");

// Client normalisation: only the two known clients, case-insensitive.
assert.strictEqual(routing.normalizeClient("unity"), "UNITY");
assert.strictEqual(routing.normalizeClient("UNITY"), "UNITY");
assert.strictEqual(routing.normalizeClient(" Legacy "), "LEGACY");
assert.strictEqual(routing.normalizeClient(""), "");
assert.strictEqual(routing.normalizeClient(null), "");
assert.strictEqual(routing.normalizeClient("mobile"), "");
assert.strictEqual(routing.normalizeClient("unityx"), "");

// Unity callbacks use the Unity scheme and tag.
assert.strictEqual(
  routing.buildCallbackUrl({ client: "UNITY", code: "ABCD1234" }),
  "latticeveil-unity://link?client=UNITY&code=ABCD1234"
);

// Legacy callbacks use the Legacy scheme and tag.
assert.strictEqual(
  routing.buildCallbackUrl({ client: "LEGACY", code: "ABCD1234" }),
  "latticeveil-legacy://link?client=LEGACY&code=ABCD1234"
);

// Android keeps its platform hint.
assert.strictEqual(
  routing.buildCallbackUrl({ client: "LEGACY", code: "ABCD1234", android: true }),
  "latticeveil-legacy://link?client=LEGACY&code=ABCD1234&platform=android"
);

// Unidentified or empty input never produces a protocol launch.
assert.strictEqual(routing.buildCallbackUrl({ client: "", code: "ABCD1234" }), "");
assert.strictEqual(routing.buildCallbackUrl({ client: "other", code: "ABCD1234" }), "");
assert.strictEqual(routing.buildCallbackUrl({ client: "UNITY", code: "" }), "");
assert.strictEqual(routing.buildLaunchUrl(""), "");
assert.strictEqual(routing.buildLaunchUrl("other"), "");

// Launch URLs follow the same client selection.
assert.strictEqual(routing.buildLaunchUrl("UNITY"), "latticeveil-unity://launch");
assert.strictEqual(routing.buildLaunchUrl("legacy"), "latticeveil-legacy://launch");

// Codes are URL-encoded, so a value with unsafe characters cannot break the URI.
assert.ok(
  routing.buildCallbackUrl({ client: "UNITY", code: "ab cd&x" }).endsWith("code=ab%20cd%26x")
);

// Labels are client-specific.
assert.strictEqual(routing.labelFor("UNITY"), "LatticeVeil Unity");
assert.strictEqual(routing.labelFor("LEGACY"), "LatticeVeil Legacy");

console.log("launcher-routing: all assertions passed");
