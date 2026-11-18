# LatticeVeil ARG — Current Assessment & Next Steps

Scope for this document: the **web ARG** (website-based, set *before* the novels).
It must be playable without reading the novels, but rewards players who do.

## Source material available in the repos

| Resource | What it gives the ARG |
|---|---|
| `plans/NOVEL/LATTICEVEIL CANON REFERENCE.md` | Approved canon vocabulary (Veilglass, Runestone, Timed Limiter, Ancient Conduit, Pre-Continuist Stone, Anchor Biscuits, Breach Monitor, Inscribed Tablet, Veil Sealstone, Waybound Frame…) |
| `Echoes_Continuist_World_Context.txt` | World rules of the Continuum: roads that lie, anchor posts, salt warnings, marks that must be read to survive |
| `plans/GAME/Design/Screenshot_Camera_Recording_And_Dirk_Media.txt` | ARG conventions: entity voice rules (D1R-K356 / Dirk), log-style leaks, layered consent, and "website-linked traces, future only" — *this web ARG is that future item* |
| Site `chapters/`, `odyssey.html` | Optional lore payoff (Orin Odyssey = prequel) |
| Site `veilnet/*` | The in-universe network surface where the ARG should live |

## Continuity constraints

1. The ARG sits **before** the novels' events — everything found should be
   *early*, prototype, damaged, or partially understood (per prequel guidance in
   the canon reference).
2. Use **approved names only** — no renames, no generic fantasy synonyms.
3. Dirk (D1R-K356) traces on the website must remain **clearly separate from the
   game's per-world containment system** and never impersonate legal text
   (ToS/Privacy).
4. Every puzzle must be solvable from web-only clues; novel material only
   *enriches* the solution (e.g., recognizing a frame quote).

## Recommended next steps (in order)

1. **Stage 1 surface** — a veiled, low-visibility Veilnet page (recovery/status
   or archive tone, NOT a flashy promo) seeded from an unobtrusive real page.
2. **A digest-free clue chain**: static page → cipher keyed to canon glyphs
   (Runestone/waygate vocabulary) → a gate page that accepts a canon term as the
   answer → an in-universe artifact reward (e.g., a transcribed Inscribed
   Tablet, breached Termination Replay Log using canonical D1R-K356 log format).
3. **Progress persistence** via localStorage so testers can reset (`?reset=1`).
4. **Optional novel cross-links**: hidden anchor links from ARG pages to
   relevant Odyssey/frames, never required.
5. Later: publish to real GitHub Pages for community play; keep `localhost`
   as the test environment.

## Known local-hosting limitation

Google/Supabase login on `localhost:8080` won't complete OAuth (redirect
URIs whitelisted for the production origin) — Veilnet signed-in features show as
logged out locally. ARG surfaces should therefore be static-stage-first, which
they are.
