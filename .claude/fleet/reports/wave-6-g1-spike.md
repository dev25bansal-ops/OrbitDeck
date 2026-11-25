# Wave 6 — G1 spacecraft-profile design spike

**Branch:** `spike/g1-spacecraft-profile` (cut from `feat/g4-named-trainee-seats`)
**Date:** 2026-11-25. **Scope:** spec + failing test only. No production source
created or modified. No commit, no push.

## Deliverables

| Path | What |
|---|---|
| `docs/g1-spacecraft-profile-spec.md` | 406-line spec: format, extractor decision, fault set, honesty rule, rollout, first-wave plan, evidence |
| `src/web/tests/unit/g1SpacecraftProfile.test.ts` | 225-line suite that fails with module-not-found by design |
| `.claude/fleet/reports/wave-6-g1-spike.md` | this report |

## The three decisions

1. **YAML at `/profiles/*.yaml`, served by nginx, not the API.** `yaml` is
   already a web dependency (no new dep); the scenario DSL is already YAML
   (`scenarios/loader.ts:1,443`). The server serves zero statics by its own
   declaration (`Dockerfile:4-9`), so an API-served profile is a topology change,
   out of scope. Per-account upload is deferred to v2, not rejected.
2. **Named-extractor registry, option (a).** A YAML file cannot carry a function,
   and the shipped extractors encode domain decisions (id-based lookups from the
   W66/W69 defect class, a length guard, a ThermalNodeId resolve) that no
   expression language reproduces safely. A present-but-unresolved name is a
   hard error; an absent name is legal NO DATA.
3. **No feature flag; structural default.** With no profile configured the loader
   returns the compiled catalog, so nothing can be misconfigured into a broken
   demo. No flags module exists to reuse (only per-feature localStorage keys and
   `VITE_*` build-time reads).

## Failing test output, verbatim

`cd src/web && npx vitest run tests/unit/g1SpacecraftProfile.test.ts` → exit 1

```
 FAIL  tests/unit/g1SpacecraftProfile.test.ts [ tests/unit/g1SpacecraftProfile.test.ts ]
Error: Failed to resolve import "../src/data/spacecraftProfile" from "tests/unit/g1SpacecraftProfile.test.ts". Does the file exist?
  Plugin: vite:import-analysis
  File: D:/OrbitDeck/src/web/tests/unit/g1SpacecraftProfile.test.ts:46:7

 Test Files  1 failed (1)
      Tests  no tests
```

Module-not-found, not an assertion failure — the intended proof the design has a
concrete target.

## Gate consequence (important)

The web `vitest` gate is **red on this branch by construction**. This is not a
regression and must not be "fixed" by deleting the suite. Merge options are in
spec §8; preferred is to land these two files together with the first
implementation wave so the suite goes green in the same commit. The other four
gates are untouched by this spike (no `src/web/src/**` or `src/server/**` change).

## Verified evidence

- 35 defs / 32 extractors, counted programmatically against
  `data/channelCatalog.ts:25-74` and `:113-181`; the three-def gap is the
  deliberately dark SCIENCE payload.
- `src/server/src` contains no `express.static` / `sendFile` / `serveStatic`
  (negative grep), corroborated by `Dockerfile:4-9`.
- nginx SPA fallback `deploy/nginx.conf:159-161` returns index.html with HTTP 200
  for a missing profile — spec §1 names this as the trap the loader must guard
  against (`Content-Type: text/html` → `profile/not-found`).
- Four-fault vocabulary at `src/shared/faultNames.ts:26-33`; per-fault parameter
  allow-list at `scenarios/faultRouting.ts:115-141`.
- `isTelemetered` has **no production call site** — the honesty rule is enforced
  by consumers testing the extractor map directly (`ConsoleLayout.tsx:89`,
  `panelSampling.ts:90`).
- No feature-flag module exists; nearest analogues are `MccWorkspace.tsx:88`,
  `App.tsx:156` (localStorage) and `campaignOrchestrator.ts:284`,
  `twinTransport.ts:917` (`VITE_*`).
- No bind mounts for the web container in `docker-compose.yml:83-101`, so a
  dropped-in profile file is not a supported runtime path today — spec §1 says so.

## Stale citation found (not mine to fix)

`src/web/src/data/channelExtractorContract.test.ts:17-20` quotes the consumer
guard as `ConsoleLayout.tsx:86` / `panelSampling.ts:75`; the live lines are
`:89` / `:90`. The spec cites the live lines. Flagging for the docs-truth lane.

## Not verified / risks

- The `faults.enabled` block (spec §3) is prose only — not pinned by the test.
  The test deliberately pins only the channel half.
- No browser/e2e verification: nothing is implemented, so nothing is observable.
- The spec's first-wave plan (§7 item 4, one resolution point for both
  `ConsoleLayout.tsx` and `panelSampling.ts`) will touch two consumer files; the
  implementation wave must own both in one file set to avoid the drift hazard the
  module header warns about.

## Next step

Commander decides the merge option in spec §8; then dispatch the implementation
wave against the contract `g1SpacecraftProfile.test.ts` already fixes.
