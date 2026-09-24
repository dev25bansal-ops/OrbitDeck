---
tags: [wave-54, mcc, report]
---

# Wave54 M3 — panelRegistry sampling extraction report (2026-09-24)

**Agent:** M3 (panelRegistry / panelSampling) · **Base HEAD:** 00106f4 · **Audit item:** MCC Folder Audit 2026-09-23 §1.12 — "panelRegistry duplicated sampling logic untested", D-39 'NO DATA forever' class living in untestable lazy factories (`panelRegistry.ts` old :118–157 wall factory, old :189–198 `samplesForChannel`, old :202–224 `buildChannels`).

## What was done

### 1. New pure module `src/web/src/components/mcc/panelSampling.ts` (118 lines)
Four exported samplers, byte-compatible with the extracted closures, no React / no store / no component imports (only type import of `StripChannel`, erased at build):

- `sampleWallTrackSamples(state)` — panelSampling.ts:45 — `deriveTrackSamples(state)`, the docked MapTile's exact call.
- `sampleWallPasses(track, altitudeKm)` — panelSampling.ts:55 — `computePasses(track, GROUND_STATIONS, { altitudeKm: altitudeKm || 550 })`.
- `samplesForChannel(def, history)` — panelSampling.ts:70 — extractor lookup; absent extractor or null / non-finite frames → skipped, `[]` = honest NO DATA.
- `buildPanelChannels(posId, history)` — panelSampling.ts:95 — m9 roster resolution with FLIGHT fallback; empty-samples channels stay PRESENT (StripChart '----' face), nothing fabricated.

### 2. `src/web/src/components/mcc/panelRegistry.ts` (267 lines, edited)
Lazy dynamic imports KEPT; data derivation delegated to the pure module via `import('./panelSampling')`:
- 'ground-wall' factory: panelRegistry.ts:109–132 — same `useTwinSlice`, same 10 s `memoKey`, same two useMemo dependencies (samples keyed `[memoKey, modelId]`, passes keyed `[samples, altitudeKm]`) — recompute cadence unchanged.
- 'telemetry-strips' factory: panelRegistry.ts:179–208 — same render-time `getActiveConsolePosition()`, same 1 Hz history signature, memo → `buildPanelChannels(posId, history)`.
- Public API (`PANEL_REGISTRY`, `getPanelComponent`, `set/getActiveConsolePosition`) untouched; only importers of panelRegistry remain WindowManagerShell / WindowFrame / MccWorkspace.

### 3. New suite `src/web/src/components/mcc/panelSampling.test.ts` (469 lines, 18 tests)
Covers the three required categories plus the registry contract:
- Healthy snapshot → every sampler returns non-NO-DATA: 46-sample wall track; guaranteed overflight pass row over ISTRAC-BLR (subsatellite at m=0 seeded overhead, same trick as mccTrack.test); all 27 telemetered catalog channels draw one sample per frame; FLIGHT bank all-live in roster order; SCIENCE bank live+empty mix (panelSampling.test.ts:267–328).
- Map-tile input wiring: sampler equals `deriveTrackSamples` for the same state on BOTH model and real-ISS-TLE (SGP4) paths (:332–349); the real registry factories RENDERED (components/hooks mocked, panelSampling NOT mocked) and the store slice flows unmodified into the samplers — wall props trackSamples/scLat/scLon/altitude/compact and pass LUT verified (:351–368); strips factory wires position + 1 Hz history into `buildPanelChannels` (:370–378).
- Frozen/absent source → documented no-data, no hang: empty history → `[]`; untelemetered ids → `[]`; null/NaN frames skipped; missing wheel → `[]`; NaN-poisoned state → 46-sample track but `[]` passes; empty/non-finite track → `[]`; `altitudeKm || 550` default pinned (:384–447).
- Registry contract: stable lazy per id, null for unknown + `constructor`/`toString` prototype ids, load factories intact (:451–468).

## Verification (run in `src/web`, real exit codes)

| Command | Result | Exit |
|---|---|---|
| `npx tsc -b` | PASS (after other agents' mid-wave parse errors in seatOccupancy.test.ts / windowManager.test.ts settled) | 0 |
| `npx tsc --noEmit -p tsconfig.tests.json` | 1 error, NOT M3: `WindowManagerShell.tsx(378,22): Cannot find name 'nextFlyoutFocus'` — another agent's in-flight file. Grep confirms ZERO panelSampling/panelRegistry errors. | 2 |
| scoped `tsc -p` scratch config (only my 3 files, project paths+types) | PASS, no errors | 0 |
| `npx vitest run src/components/mcc/panelSampling.test.ts --no-file-parallelism` | 18/18 passed, 39 ms | 0 |
| regression: `npx vitest run WindowFrame.test.tsx WindowManagerShell.focus.test.tsx ConsoleLayout.test.tsx StackedStripPanel.test.tsx --no-file-parallelism` | 84/84 passed (act warning is pre-existing mock noise) | 0 |

## Not done / notes

- The `tsc --noEmit -p tsconfig.tests.json` blocker (`nextFlyoutFocus`, WindowManagerShell.tsx:378) is in another agent's file and out of M3 scope — flagging here for the wave lead.
- No npm installs; no files outside the three assigned + this report were modified.
- Bundle composition preserved: panelSampling is reached only through the registry's lazy `load()`s; the static imports it pulls (mccTrack/passLut/groundStations/channelCatalog/consolePositions) land in the lazy panelSampling chunk, so the eager entry's weight is unchanged.
- Behavior-neutrality argued by construction (expressions copied verbatim, memo keys/deps unchanged) and pinned by the equality tests above rather than by a pixel/golden diff (no visual-regression harness exists for these panels).