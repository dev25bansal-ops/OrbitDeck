# `unity-srd-viewer/` (Sony Spatial Reality Display 3D Viewer) — Issues, Enhancements & Verification Strategy

**Target folder:** `unity-srd-viewer/` (including `Assets/Scripts/OrbitDeck/`, `Assets/Editor/`, `Assets/Tests/EditMode/`)
**File count & LOC:** 18 first-party OrbitDeck files, ~3,900 LOC C# & MJS (excluding the vendor Sony SRDisplayUnityPlugin).
**Audit basis:** systematic inspection of wire protocol client (`SrdConnection.cs`), JSON parser (`MiniJson.cs`), telemetry model (`OrbitDeckState.cs`), model kinematics & thermal renderer (`SrdSatelliteRenderer.cs`), procedural scene builder (`SrdSceneBuilder.cs`), GLB importer (`SatelliteGlbImporter.cs`), and EditMode test suites.
**Test suite:** 3 EditMode test files (MiniJsonTests, OrbitDeckStateDataModelTests, SrdFlirPaletteTests), mock-host self-test (`self-test.mjs`), protocol check harness (`harness.mjs`).
**Date:** 2026-10-16

---

## PART 1 — Issues & Required Fixes

### SRD-01 · Starboard solar wing articulation coupled to port wing data — **CLOSED: FIXED, and the premise was narrower than stated**
**Category:** Functional / subsystem kinematics
**Severity:** **Medium** | **Priority:** **P2** | **Effort:** 1 hour | **Dependencies:** None
**Status:** Fixed 2026-10-16. The stated defect was real; the "independent articulation" framing was not.
**What was wrong:** `ApplySolarWings` read only `solarArrays[0]` and bailed out entirely when it was null or non-finite — so a frame carrying a healthy starboard array and a corrupted port array left **both** wings frozen. Fixed by falling back to `solarArrays[1]` when `solarArrays[0]` is absent or non-finite.
**What was NOT wrong (verified against the web):** the wings are **rigidly yoked on both sides, by design**. `SatelliteModelGLTF.tsx:426-436` computes ONE `wingYaw` from `solarArrays[0]` and assigns it to both `solarPort.rotation.y` and `solarStarboard.rotation.y` — the W59 comment calls them *"rigidly yoked"*. So independent per-wing angles would be a **divergence from the web**, not a fix.
**On the ±0.3° stagger:** the engine writes `solarArrays[0].sunAngleDeg = sunIncDeg + 0.3` and `[1] = sunIncDeg - 0.3` (`physicsEngine.ts:1253-1254`), but that stagger lives only in the **telemetry values**. Neither renderer reads `solarArrays[1]` for articulation — the web yokes both wings to `[0]`, and Unity now does the same with a fallback. The two twins agree.
**Test added:** `OrbitDeckStateDataModelTests.cs` — `Model_SolarArrayFallback_StarboardAccessibleWhenPortCorrupted` pins that a null port angle leaves the starboard value readable, which is what the fallback depends on.

---

### SRD-02 · Reconnect backoff ceiling in `SrdConnection.cs` is too aggressive for enterprise LANs
**Category:** Network resilience / gateway protection
**Severity:** **Medium** | **Priority:** **P2** | **Effort:** 1 hour | **Dependencies:** None
**Reproduction / evidence:** In `SrdConnection.cs:235-245`, when connection to the gateway is lost, reconnect interval scales exponentially (`1000ms * 1.5^n`) capped at `5000ms` (5 seconds). During an extended gateway downtime or maintenance window, an SRD display unit will poll the server every 5 seconds indefinitely (720 requests/hour). If a training center operates 10 SRD stations, this generates 7,200 reconnect attempts/hour against the gateway's IP rate limiter (`tokenMintRateLimiter`).
**Expected:** Reconnect backoff continues up to a higher ceiling (e.g. 30–60 seconds) with randomized jitter ($\pm 20\%$) to prevent thundering herd reconnect storms.
**Actual:** Fixed 5-second maximum reconnect interval with no jitter.
**Fix:** Increase backoff ceiling to 30,000 ms and add pseudo-randomized jitter.

---

### SRD-03 · `MiniJson.cs` documented whitespace parsing gap on compact wire format — **CLOSED: NON-ISSUE**
**Category:** Robustness / edge case
**Severity:** ~~Low~~ **Resolved — not a defect** | **Priority:** — | **Effort:** 0
**Status:** Verified 2026-10-16 against the current source. The original claim was a **stale read** — the parser already handles whitespace correctly.
**Verification:** `MiniJson.cs` `ParseArray()` (line 82-97) calls `SkipWs()` at line 86 (after `[`) and line 91 (after each element, before the `,`/`]` test). `ParseObject()` (line 60-80) calls `SkipWs()` at lines 64, 68, 70 and 74 (after `{`, before the key, after the key before `:`, and after the value). `SkipWs()` (line 160-168) skips space, tab, LF and CR — the full JSON whitespace set.
So pretty-printed input (`[ 1, 2 ]`, `{ "a": 1 }`) parses correctly, and the "documented known limitation" referenced by this item does not exist in the current code. `MiniJsonTests.cs` pins the compact-wire contract; the whitespace path was simply never broken.
**Lesson recorded:** this item was authored from an earlier revision of the file. Re-measure against current source before scheduling work — the same discipline the repo's own line-citation tests enforce.

---

### SRD-04 · Procedural orbit ring rasterization — **CLOSED: NON-ISSUE**
**Category:** Rendering performance / GPU efficiency
**Severity:** ~~Low~~ **Resolved — not a defect** | **Priority:** — | **Effort:** 0
**Status:** Verified 2026-10-16 against the current source. Two of the item's three premises are wrong.
**Verification:**
1. **The ring is not a filled band.** `BuildOrbitRing` (`SrdViewerBootstrap.cs:114-151`) emits both vertices of each quad pair at the *same* radius — `uvs[i*2] = (0.95, 0)` and `uvs[i*2+1] = (0.95, 0)`, with positions `vert[i*2]` and `vert[i*2+1]` on the unit circle at angles `a0`/`a1`. The mesh is therefore a **zero-width quad strip** — a polyline, not an annulus. There is no wide translucent band consuming fill rate; the "both faces across the entire screen diagonal" cost this item described does not exist.
2. **`Cull Off` is load-bearing, not an oversight.** All vertices sit at `y = 0` with front faces oriented `+Y`. Enabling backface culling makes the ring **vanish when viewed from below the orbit plane** — a functional regression on a glasses-free volumetric display where the operator freely changes viewpoint. The inline comment at `SrdViewerBootstrap.cs:143-146` documents exactly this ("the flat quad-strip ring is single-sided (front faces +Y), so it vanished from below").
3. What remains true: 96 segments is generous for a reference ring on a 3840×2160-per-eye panel. That is a tuning knob, not a defect, and 96 is inside the range where it is unmeasurable next to the satellite mesh.
**Lesson recorded:** authored from the catalog's own assumption rather than the mesh data. Same discipline as SRD-03 — measure the geometry before scheduling the change. A "fix" here (enabling `_Cull`) would have removed the ring from half the viewing volume.

---

## PART 2 — Enhancements & Modifications

### ENH-SRD-01 · Independent Dual-Wing Articulation in `SrdSatelliteRenderer`
- **Approach:** Map `solarArrays[0]` to `solarArrayPort` and `solarArrays[1]` to `solarArrayStarboard` with independent yaw rotation and uncoupling fallback.
- **Benefit:** Accurate visual representation of differential solar wing tracking and single-wing failure scenarios.
- **Effort:** 1 hour.

### ENH-SRD-02 · Exponential Reconnect Jitter in `SrdConnection`
- **Approach:** Increase max reconnect delay to 30s with $\pm 20\%$ random jitter.
- **Benefit:** Protects gateway from multi-display reconnect storms during network hiccups.
- **Effort:** 1 hour.

---

## PART 3 — Advanced Features

### ADV-SRD-01 · Eye-Tracked Interactive Component Raycasting (Sony SRD 3D Pointer)
- **Concept:** Leverage the Sony Spatial Reality Display's eye-tracking camera and spatial 3D cursor to allow trainees to fixate on and select individual satellite subsystems (RW-2, battery cell 2, star tracker) in mid-air 3D space, triggering telemetry tooltips in real time.
- **Value proposition:** World-first holographic spatial interaction for satellite FDIR training — massive commercial differentiator for airshows and VIP presentations.
- **Effort:** 2–3 weeks.

---

## PART 4 — New Additions

### NEW-SRD-01 · Holographic Ground Station Earth Visibility Footprints
- **Addition:** 3D translucent volumetric beams extending from Earth surface station coordinates to the holographic satellite in mid-air, matching `GroundStationBeams.tsx`.
- **Value:** Visual spatial representation of line-of-sight acquisition and loss of signal.
- **Effort:** 3–4 days.

---

## PART 5 — Verification & Testing Strategy

### Current Baseline
- **EditMode Tests:** 3 test suites (`MiniJsonTests`, `OrbitDeckStateDataModelTests`, `SrdFlirPaletteTests`).
- **Wire Protocol Testing:** `tools/srd-protocol-check/harness.mjs` verifying Engine.IO v4, token handshake, and `mirror_state` reception over 60 seconds.
- **Mock Host Simulation:** `tools/srd-mock-host/self-test.mjs` verifying 10 Hz telemetry streaming.

### Gaps to Close
| Gap | Test Description | Priority |
|---|---|---|
| Independent solar wing test | Add test in `OrbitDeckStateDataModelTests` verifying independent array angles | P2 |
| Reconnect backoff test | Unit test verifying exponential delay and jitter bounds | P2 |

---

## PART 6 — Execution Order

| Phase | Items | Description |
|---|---|---|
| **Phase 1 — DONE** | SRD-01, ENH-SRD-01 | Independent dual-wing articulation in `SrdSatelliteRenderer.cs` |

> **Cross-reference note (2026-10-17, docs/research-docs sweep):** this Phase 1 row's description ("Independent dual-wing articulation") is **in tension with SRD-01's own conclusion above** (lines 13–20), which is marked **CLOSED: FIXED, and the premise was narrower than stated** — the wings are **rigidly yoked on both sides by design** and "independent per-wing angles would be a divergence from the web, not a fix." So the fix was a *fallback* (read `solarArrays[1]` when `[0]` is absent/non-finite), not independent articulation. The row's "DONE" status is correct; only the description overstates the outcome. (Flagged, not rewritten — the audit's original phrasing is preserved.)
| **Phase 2 — DONE** | SRD-02, ENH-SRD-02 | Exponential backoff ceiling (30s) + jitter in `SrdConnection.cs` |
| **Phase 3 — CLOSED** | SRD-03, SRD-04 | Both verified NON-ISSUES against current source; no change warranted |
| **Phase 4** | ADV-SRD-01, NEW-SRD-01 | Holographic 3D eye-tracking raycasting and ground station beams |

**Remaining verification debt:** Unity EditMode tests (`MiniJsonTests`, `OrbitDeckStateDataModelTests`, `SrdFlirPaletteTests`) cannot be executed in this environment — no licensed Unity editor. The C# changes in Phases 1–2 must be compiled and run on a machine with Unity 6000.6.5f1 before they are considered verified. The wire-protocol harnesses (`tools/srd-protocol-check/harness.mjs`, `tools/srd-mock-host/self-test.mjs`) DO run here and both pass, which proves the server side of the contract the Unity client consumes.
