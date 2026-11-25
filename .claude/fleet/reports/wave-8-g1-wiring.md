# Wave 8 — G1 wiring (platform division)

Branch `spike/g1-spacecraft-profile` @ `4ea8e9ef`. Status: **ALL GATES GREEN.**

## Changed

| Path | What / why |
|---|---|
| `src/web/src/data/profileLoader.ts` | NEW. Boot loader: `?profile=` selection + `^[a-z0-9-]+$` guard, fetch, text/html SPA-fallback guard (+ HTML body sniff for stripped headers), YAML parse, compile, activate, default fallback, bundled fallback with `[spacecraftProfile]` diagnostic. Never throws; bounded by `timeoutMs` (default 5000). |
| `src/web/src/data/channelResolver.ts` | ADDED `getActiveFaultSelection()` — read-only view of the active profile's `faults` block; `null` under bundled catalog. **No existing export changed** (barrel constraint honoured). |
| `src/web/src/main.tsx` | Top-level `await loadSpacecraftProfile()` before `createRoot`, so the profile is a boot fact, not a race. |
| `src/web/tests/unit/spacecraftProfileWiring.test.ts` | NEW, 27 tests. Behaviours (a) html-not-profile, (b) traversal names rejected, (c) failed fetch leaves bundled catalog active via `getChannel`, (d) successful default activates. `fetch` always mocked. |

No new dependencies (`yaml` already in `src/web/package.json`). No `src/models/twin/**` or server files touched — the twin diffs in `git status` predate this wave.

## Behaviour map

| # | Behaviour | Where |
|---|---|---|
| 1 | Boot fetch + text/html guard + fallback diagnostic | `profileLoader.fetchAndCompile` → `loadDefault`; wired in `main.tsx` |
| 2 | `?profile=` selector with traversal-safe names | `profileLoader.loadSpacecraftProfile` → `readRequestedName` / `isSafeProfileName` (`SAFE_PROFILE_NAME`) |
| 3 | Faults consumption, read-only, no consumers | `channelResolver.getActiveFaultSelection()` |
| 4 | Tests | `tests/unit/spacecraftProfileWiring.test.ts` |

Guard rationale: `deploy/nginx.conf:159-161` `try_files $uri $uri/ /index.html` answers a missing profile with **200 + text/html**, so the guard keys on Content-Type first and the body shape second. An unsafe `?profile=` name never reaches `fetch` — it is rejected and falls back to `default.yaml`, not sanitised-and-retried.

## Gates (sequential, all on this working tree)

| Gate | Command | Exit | Result |
|---|---|---|---|
| web tsc | `cd src/web && npx tsc -b` | **0** | clean |
| focused | `npx vitest run tests/unit/spacecraftProfileWiring.test.ts tests/unit/g1SpacecraftProfile.test.ts tests/unit/spacecraftProfileEquivalence.test.ts` | **0** | 3 files, **42 passed / 42** |
| full web | `npx vitest run` | **0** | 322 files, **5521 passed, 1 skipped (5522)** — no failures, above the ≥5495 floor |
| build | `npm run build` | **0** | 3615 modules, built in 3.33s; loader in `index-DRr3MJba.js`, `dist/profiles/default.yaml` shipped |

Baseline note: `docs/continuous-build/health.json` is stale (2026-11-04, web 5450 tests / 52 failed). The live full-suite run above is the authority for this wave.

## Unverified / risks

- **No browser/nginx check.** The html guard is proven at unit level with a mocked `Response`; it has not been exercised against a real nginx serving `index.html` for a missing profile.
- **`?profile=` is not in the e2e specs.** No Playwright spec covers the selector or the boot diagnostic.
- **Top-level await in `main.tsx`** is Vite-supported and the bundle confirms it, but no test imports `main.tsx` (it mounts React), so the wiring itself is unpinned by a test — only the loader it calls is.
- **Faults accessor has no consumer** (by design, v1 parse-only). Its `null`-means-bundled contract is documented and tested but not yet exercised by the scenario layer.
- `require('yaml')` was replaced with a top-level import in the test (ESM test file); the self-test still compiles both fixtures.

## Next step

Reviewer pass on the diff, then the commander commits on these four green gates.
