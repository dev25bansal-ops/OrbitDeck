---
tags: [wave-52, 3d, report]
agent: A3 (textures)
completed: 2026-09-24
head: 52824ac
scope: src/web/src/components/3d/proceduralTextures.ts (+ new proceduralTextures.earth.ts, thermalPalette.ts) + case additions in src/web/tests/unit/proceduralTextures.test.ts
---

# Wave 52 — A3 Textures Report — 2026-09-24

Implements audit items 1.3, 1.8, 2.1(h) and the `applyEarthGradeSync` export from the 3D Folder Audit 2026-09-23. No commit made (fleet rule).

## What was done

### 1. Item 1.3 — Kapton cache key parameterised by dimensions
`getKaptonBrushedAnisotropic` (`proceduralTextures.ts:~1035`) now keys the cache as ``kapton-brushed-anisotropic-${width}x${height}``, mirroring `getCarbonFiberTwillTexture`'s `carbon_fiber_twill_${w}x${h}` contract. The sync fallback `_kaptonBrushedAnisotropicSync` got the same treatment (``kapton-brushed-anisotropic-sync-fallback-${width}x${height}``) — otherwise a (2048) request on the jsdom/sync path would still receive the first size's texture. The `kaptonInflight` map keyed by the same key follows automatically. Docblock cache-key line updated.

Additive regression tests (2) appended to `proceduralTextures.test.ts` under `describe('getKaptonBrushedAnisotropic — audit 1.3 …')`: a (1024) then (2048) request must yield two distinct textures with the correct canvas sizes, and same-dimension calls must still share one instance. Existing assertions untouched.

### 2. Item 1.8 — `getSunLensFlare` kept, ambiguity removed
Function NOT deleted (A2 wires it into the cinematography rig). Added a one-line comment above the export stating it is consumed by the cinematic rig (audit §3 orbital cinematography mode) and exported by design. If A2's rig import is absent at reconciliation, the export still stands.

### 3. Item 2.1(h) — behaviour-preserving split (the bulk of the work)
Executed as an anchored, line-exact splice (verified: zero lost lines except the restructured import statement):

| Target | Content moved (audit line refs) | New size |
|---|---|---|
| `proceduralTextures.earth.ts` (new) | Earth generators `:565-1315` — `getEarthRoughnessMap`, `getEarthSpecularRoughness`, `canvasSupportsPixelOps`, `applyEarthGradeSync`, `getEarthTexture`, `getEarthNightLights`, `getEarthClouds` | 795 lines |
| `thermalPalette.ts` (new) | FLIR pure helpers `:1345-1393` — `THERMAL_STOPS`, `getThermalColorInto`, `getThermalColor`, `getThermalColorFromString` | 89 lines |
| `proceduralTextures.ts` (facade) | Satellite-side generators + realism upgrades stay in place; now re-exports the two modules above | 1,277 lines |

Cache identity: the single module-level `textureCache` Map and the `isOffThreadCanvasAvailable` gate moved to `proceduralTextures.earth.ts` (exported there); the facade imports the SAME instances, so all generators still share one cache Map — identical pre-split semantics, no import cycle (dependency is one-directional: facade → earth → worker).

### 4. `applyEarthGradeSync` exported
The previously module-private pure sync grade function (`:712-764`) is now `export`ed from `proceduralTextures.earth.ts` and re-exported from the `proceduralTextures.ts` facade under its existing name and signature — available to A4's parity test.

## Export-surface proof (before → after)

Before (HEAD 52824ac): 23 exports. After: 24 = the same 23 + `applyEarthGradeSync`. All 22 synchronous plus `getKaptonBrushedAnisotropic` (async) verified present on both sides.

- Preserved identically (15 direct in facade): `getGoldMLITexture`, `getSilverMLITexture`, `getSolarCellTexture`, `getCarbonFiberTexture`, `getCarbonFiberTwillTexture`, `getAntireflectiveSolarGlassNormalMap`, `getRoughnessMapSatellite`, `getMLINormalMap`, `getSpaceEnvironmentMap`, `disposeSpaceEnvironmentMap`, `getSunGlareTexture`, `getSunLensFlare`, `getAnisotropicNormalMap`, `getKaptonBrushedAnisotropic` (async), `getSolarCellAntiReflective`
- Re-exported via facade (6 earth): `getEarthRoughnessMap`, `getEarthSpecularRoughness`, `getEarthTexture`, `getEarthNightLights`, `getEarthClouds`, `applyEarthGradeSync` (new)
- Re-exported via facade (3 thermal): `getThermalColorInto`, `getThermalColor`, `getThermalColorFromString`

No other file outside my permit list was edited; all consumers (`RealisticSpaceEnvironment.tsx`, `SatelliteModel.tsx`, `SatelliteModelGLTF.tsx`, tests) import from the unchanged facade path.

## Commands with real exit codes

| Command (in `src/web`) | Result | Exit |
|---|---|---|
| `npx tsc -b` (first run) | 1 error — `isOffThreadCanvasAvailable` moved but not exported from earth (my own file); fixed by exporting from `proceduralTextures.earth.ts` | 2 |
| `npx tsc -b` (final run) | clean, no output | 0 |
| `npx vitest run tests/unit/proceduralTextures.test.ts tests/unit/proceduralTexturesEarthGrade.test.ts --no-file-parallelism` | 2 files, 40 tests passed (37 + 3) | 0 |
| `npx vitest run tests/unit/3dScene.test.ts --no-file-parallelism` (sanity, facade consumer) | 8 tests passed | 0 |

## Not done / notes for the lead

- The facade is still 1,277 lines — above the audit's cited 800-line global ceiling. The item's scope specified exactly two extractions (Earth `:565-1315`, thermal `:1345-1393`); the remaining bulk is the satellite-side generator set (MLI/solar/carbon + normal maps + IBL + Kapton + lens/flare). A further split (e.g. `proceduralTextures.satellite.ts`) would exceed this item and risk colliding with other agents' file ownership; flagged for the lead to assign.
- `proceduralTexturesEarthGrade.test.ts` was not modified (out of my additive permit — it pins the worker wrapper, untouched by this change and still green).
- A2's rig import of `getSunLensFlare` was not observed at my end (per instructions, the export was kept regardless).