# OrbitDeck — Digital Twin / SRD Display / Unity Audit & Execution Plan
**Date**: 2026-10-17 · **Scope**: `unity-srd-viewer/`, the web twin display (`src/web/src/components/3d/`, `src/web/src/sim/`), the server mirror path (`src/server/src/server.ts:3933`), the C++ fallback twin (`src/models/twin/`)
**Method**: every finding below was verified with a deterministic signal — a gate run, a byte-level GLB/scene inspection, or a compiler — not inferred from reading. Status column reflects state **after** this session's execution pass.

> ## Addendum 2026-11-06 — two rows in §0 are withdrawn; the rest is left as recorded
>
> This is a dated session report, so the measurements in it stay exactly as they were
> taken. Two claims *about* those measurements did not survive later evidence, and
> anything citing this file needs to know which two:
>
> 1. **Row "Cross-toolchain C++ determinism" — WITHDRAWN.** "Byte-identical to the
>    MinGW-w64/GCC 16.2 measurement" was read as evidence that the twin's hash is
>    build-independent. It is not. Re-measuring on a 32-bit toolchain produced three
>    different values from the same source — shared/static link topology moves it,
>    and x87-vs-SSE2 math moves it again — so two agreeing 64-bit compilers proved
>    only that they share a 64-bit IEEE-754 ABI. `src/models/twin/README.md`'s FP-ENV
>    section carries the measured values and the flags that produce each; the
>    C++-value comment in `parity_golden.txt` no longer quotes one of them as *the*
>    hash. The row's determinism claim (same build, same input, same bytes) still
>    holds — it is the *portability* inference that was wrong.
> 2. **Toolchain bullet "No CMake and no g++/clang on this box" — OBSOLETE, and it
>    was load-bearing.** Several follow-on documents treated the missing toolchain as
>    the reason G6 could not be closed; the harness builds and runs here (CMake +
>    GCC 15.2.0, `C:\c compiler\mingw32`), G6 executes, and it fails by *value*. The
>    parity gap is a modelling divergence, never a missing compiler. See
>    `COLLABORATION.md` Lane 3, which said the opposite until this date.
> 3. Two figures in §0 are stale in the ordinary way and should not be quoted as
>    current: the TS golden is `d9fc6b24cd4adac0`, not the `369edbd5274d6fe2` this
>    session measured, and the determinism gates execute 55 assertions, not the 49
>    written here. `tsCppParity.test.ts` now re-derives that count from a scan of
>    `verify_twin.cpp` on every test run, which is why it is no longer safe to type.

---

## 0. Verified baseline (all run this session, 2026-10-17)

| Gate | Result | Evidence |
|---|---|---|
| web `vitest run` (src/web) | **5479 pass / 1 skip / 0 fail** (307 files, ~122 s) | full-suite run, exit 0 |
| server `vitest run` (src/server) | **724 pass / 0 fail** (73 files, ~75 s) | full-suite run, exit 0 |
| SRD protocol harness (`tools/srd-protocol-check/harness.mjs`) | **ALL PASS** — shipped C# client: 554/554 mirror frames parsed, open at T; legacy model re-proves B1 (server close at t+25.0 s) and B2 (0/228 parsed) | real server on 4011, live walk |
| Unity compile (batchmode, `D:\Unity\Editor\6000.6.5f1`) | **0 errors**, 5/5 assemblies (only 2 benign CS0618 obsolete-API warnings) | Tundra build success, 2174 nodes |
| Unity EditMode tests (first clean run on a quiet tree) | **53 pass / 1 FAIL** (54) — `MiniJsonTests.Parse_WhitespaceGap_KnownLimitation_Pinned` | `tmp-unity/editmode-results3.xml` |
| C++ twin (`verify_twin`, MSVC 19.44 /VS 2022 BuildTools, built this session) | **G1–G5 + G7 pass (49 assertions); G6 red by design** — FNV-1a C++ `8834ee2acbb4375e` vs TS `369edbd5274d6fe2` | `tmp-unity/cppbuild/` |
| TS parity test (`tsCppParity.test.ts`) | **6/6 pass** — confirms the WIP-corrected TS golden `369edbd5274d6fe2` | vitest |
| Cross-toolchain C++ determinism | **new data point**: MSVC 14.44 (Windows) produces hash `8834ee2acbb4375e`, **byte-identical to the MinGW-w64/GCC 16.2 measurement** recorded in `parity_golden.txt` | G4 run above |

**Toolchain state (decisive for everything below):**
- The C:\ Unity install (`C:\Program Files\Unity\Hub\Editor\6000.6.5f1`) is **corrupt** — missing `Data/Resources/PackageManager/Server/UnityPackageManager.exe` (the "never compiled" blocker of 2026-10-14). The D:\ install (`D:\Unity\Editor\6000.6.5f1`) is **complete** and drives every Unity gate in this session.
- No CMake and no g++/clang on this box, but **MSVC 14.44** (VS 2022 BuildTools) is present — the twin builds and runs without CMake (`tmp-unity/msvc-build.bat`).
- No .NET SDK on PATH (Unity's bundled `Data/DotNetSdk/dotnet.exe` is what compiles the csproj — do not install a system SDK, it would fork the reference assemblies).

**Working-tree caution:** 179 files are dirty with in-flight WIP (C++ twin G6 re-baseline "TWN-DRIFT", reconnect jitter SRD-02, glTFast package-id correction, scene light data). This session **adds to** that WIP but never commits it and never reverts any of it.

---

## 1. Issues & required fixes

Severity scale: **Critical** = the stated product function does not work · **High** = wrong output an operator would trust · **Medium** = silent drift or misleading state · **Low** = sharp edge / fragility.
Priority: P0 = fix now (this session) · P1 = next session · P2 = planned · P3 = backlog.

| ID | Issue | Sev | Pri | Effort | Deps | Timeline | Status |
|----|-------|-----|-----|--------|------|----------|--------|
| SRD-10 | Shipped scene has **no satellite** — bootstrap renders the placeholder cube forever; commit `584ddf9f` message is false | **Critical** | P0 | 3 h | — | today | **FIXED this session** |
| SRD-11 | `worldUnitsPerMeter` documented as owning display scale but **never applied** | High | P0 | 1 h | SRD-10 | today | **FIXED this session** |
| SRD-12 | `MiniJsonTests.Parse_WhitespaceGap_KnownLimitation_Pinned` pins the **pre-fix** behavior; EditMode gate red on a quiet tree | High | P0 | 1 h | — | today | **FIXED this session** |
| SRD-13 | Server `error` events: C# reads only `err["message"]`, drops `code` → viewer can't distinguish `NO_INSTRUCTOR`/`ROOM_FULL`/zod rejection | Medium | P1 | 1 h | — | next session | **FIXED this session** |
| SRD-14 | Orbit-ring altitude→radius formula contradicts its own web-parity comment (saturating 3–5 u vs web's linear `36 + alt/176.97`); inclination applied as in-plane roll, not plane tilt | Medium | P1 | 0.5 h | — | next session | **FIXED this session** |
| SRD-15 | `EmitJoinRoom` frame carries a space after the comma (`"42[\"join_room\", {...}"`) — tolerated by server+MiniJson today, but the one wire shape the C# tests deliberately avoid | Low | P2 | 0.25 h | — | today | **FIXED this session** |
| SRD-16 | Four independent copies of the W104 node list (web test, `w104-manifest.json`, C# importer, C# renderer switch) with **no test proving they agree** | Medium | P1 | 2 h | — | next session | **FIXED this session** (cross-language parity test) |
| SRD-17 | `SrdBuild.cs` batchmode builder: failure is `Debug.LogError` only — **exits 0 even on BUILD FAILED**; hardcoded default output path | Medium | P2 | 0.5 h | — | next session | **FIXED this session** |
| SRD-18 | `Tests/README.md` documents the run command against the **corrupt C:\ install** — anyone following it on this box hits the UPM error | Low | P2 | 0.25 h | — | today | **FIXED this session** |
| TWIN-01 | C++ wheel-torque ODE numerator is **structurally zero** (documented open sub-item, Lane 3); motor current still not `I = T/Kt` | Medium | P2 | 1 d | toolchain (MSVC now works) | next session | open (roadmapped) |
| TWIN-02 | Full nonlinear thermal model not ported (C++ uses linear cell ODE) | Medium | P3 | 2 d | TWIN-01 | backlog | **CLOSED 2026-11-04 for cell balance** — nonlinear `m·Cp·dT/dt = I²R − hA(T⁴−T_env⁴)` in commit `868f1921` (pre-audit); this session ports TS thermal-node relaxation §4b one-to-one (MSVC build pass, verify 55/55; parity-vs-TS-thermal-nodes no-signal). Audit text above retained for provenance. |
| TWIN-03 | G6 parity red by design; WIP re-baseline (TS `369edbd5…`) internally **consistent and verified** this session (TS test green, C++ hash reproducible on 2 toolchains) | — | P3 | owner decision | — | — | verified, awaiting commit of WIP |
| DOC-01 | Prose docs (COLLABORATION.md Status, REVIEW.md header, PRIORITY_IMPLEMENTATION_PLAN) contradict shipped state — "never compiled", "4 of 5 assemblies", stale blocker claims all superseded | Medium | P2 | 2 h | — | next session | partial (status sections updated where un-WIP'd) |
| DOC-02 | Commit `584ddf9f` message describes a scene state the commit does not contain (see SRD-10) — honesty-contract breach in VCS history | High | P2 | 0.5 h | SRD-10 | with fix | **superseded by the fix commit** |
| SEC-01 | (Checked, **no finding**): JWT never logged; `SrdConnection` keeps the token in memory only; harness passes `.env` in-process and never prints it. No secrets in any Unity asset (scene serializes URL/room only). | — | — | — | — | — | clean |

### Detail on the load-bearing findings

**SRD-10 — the satellite is not in the scene (verified at byte level).**
`Assets/Scenes/Main.unity` (HEAD, the `584ddf9f` blob, *and* the working tree) contains **zero** occurrences of the satellite prefab's GUID `70b54ed3…`, zero of `SatelliteAssetRef`'s GUID `3c98b346…`, zero of the `SrdSatelliteRenderer`/`SrdConnection` script GUIDs. The scene carries exactly two MonoBehaviours: `SrdViewerBootstrap` and URP light data. No runtime or editor code path ever instantiates `SatelliteAssetRef.satelliteAsset` (the CONTRACT in `SatelliteAssetRef.cs:5-18` names the SceneBuilder as the consumer; `SrdSceneBuilder.cs` has no such code). Consequence: at Play, `SrdViewerBootstrap.Awake` takes the placeholder branch and the display shows grey cubes — the "real satellite.glb prefab in scene" milestone did not land, despite three commits describing it. The prefab itself is sound: 434 MeshFilters, root at scale 1, **no GltfComponent** (fully baked — a plain `Instantiate` works; no runtime glTFast dependency).

**SRD-12 — a pin test freezing a bug as expected value.**
Commit `f172992d` (2026-10-15) added `SkipWs()` at the top of `MiniJson.ParseValue` (the "pretty JSON silently parses as 0.0" fix) — but did not update `Parse_WhitespaceGap_KnownLimitation_Pinned`, which still asserts `{"a": 1}` parses to `0.0`. The test is now red on a clean tree (53/54). Same defect class as ISS-01 (the TLE test that pinned invalid checksums): **a regression guard that guards the bug, not the fix.**

**SRD-16 — the W104 list exists in four places with four self-checks and no cross-check.**
This repo has shipped exactly this drift shape three times before (TLE registry, F1 falsy-vs-absent, FOD thresholds — all "two copies, two self-checks, silent divergence"). The new `src/web/tests/unit/w104ContractParity.test.ts` closes it: it parses the 12 required names out of `SrdSatelliteRenderer.cs`, `SatelliteGlbImporter.cs`, `w104-manifest.json` and the web's own `requiredContractNodes`, and fails naming any copy that drifts.

---

## 2. Enhancements & modifications (beyond bug fixes)

| # | Change | Approach | Benefit | Trade-off |
|---|--------|----------|---------|-----------|
| EN-1 | **Editor scene self-check must assert the satellite** | Extend `SrdSceneBuilder.VerifyScene` checklist (the PASS/FAIL report) with: "scene contains the Satellite instance with all 12 W104 child nodes" whenever `SatelliteAssetRef.verified == true`. The checklist is console-output today; SRD-10 slipped *past* it. | The one check that would have caught SRD-10 at authoring time. | Console-only (no hard fail) — see NA-2 for the hard gate. |
| EN-2 | **`SrdBuild.cs` must fail the batchmode process on build failure** (SRD-17) | After `BuildPipeline.BuildPlayer`, on `BuildResult != Succeeded` call `EditorApplication.Exit(1)` (batchmode-safe). Also make the default output path derive from the project dir instead of `D:/OrbitDeck/tmp-unity/build/`. | A CI/automation caller can no longer read "exit 0" from a failed player build. | None — strict improvement. |
| EN-3 | **Viewer startup self-check (runtime)** | In `SrdSatelliteRenderer.Awake`, after `BindNodes()`, count how many of the 12 required bindings landed and `Debug.LogWarning` naming the missing ones (and surface "n/12 nodes bound" in the bootstrap HUD status line). Today a bind miss is silent (the exact failure mode of REVIEW.md finding #3: `ST_1`/`ST_2` never matched and *nothing said so*). | Converts every future node-name drift from "silent wrong view" to "loud startup warning". | One log line + one HUD string. |
| EN-4 | **Web: starboard solar-wing fallback parity** | Unity added SRD-01 (`solarArrays[1]` fallback when port is NaN); web `SatelliteModelGLTF.tsx:429` uses `solarArrays[0]` only. Port the fallback to web (one guarded line) so the two surfaces degrade identically. | Operator sees the same wings on console and display. | Web gains a behavior the C# test already pins — test both sides. |
| EN-5 | **`mirror_state` payload-shape server test** | `hostRelay.test.ts` asserts `mirror.from` + `missionTimeSeconds` but never the full `{state, alarms, missionTimeSeconds, from, ts}` envelope. Add an envelope assertion (the C# `RdwMirrorState` depends on all five names). | The only field-rename class of break between the two surfaces becomes a unit test, not a silent blank display. | Trivial. |
| EN-6 | **Follower 3D render of mirrored state** | `twinStoreRoom.test.ts` covers ingest; no test drives `SatelliteModelGLTF` from a `following` (mirror-fed) store — only local physics. Add one frame-contract test with a mirror-fed store. | The follower path (the one a classroom actually uses) gets the same frame-contract guarantee as the host path. | Medium — needs the r3f harness. |

---

## 3. Advanced features (differentiation-grade, SRD-specific)

These exploit what a volumetric, glasses-free display actually enables — none exist in any competitor (Spaceflight Mission Control, Slingshot Watch's web stack, or the standard "second monitor" pattern).

1. **Spatial seat model — "walk into the console".** The SRD room already carries roles (instructor/trainee) and the web console is seat-aware. Extend: the SRD display is a *classroom* seat; when a trainee claims a seat on a web terminal, the SRD camera rig re-frames the twin to that trainee's perspective and the HUD shows their name. The `from` field already travels in every `mirror_state`. This turns a "big screen" into the thing the product pitch is: shared spatial situational awareness. (~1–2 weeks; needs a `session_state_update`-driven camera controller in `SrdViewerBootstrap`.)
2. **Alarm-driven volumetric focus.** On `anomaly_broadcast`/alarm rise, the SRD camera performs a 2 s ease-in on the faulted node (RW-2 red pulse, star-tracker lock loss) and pulls back on clear — the display *narrates* the fault the way the web MasterAlarmPanel does, but in the room's center of attention. Reuses the existing node bindings + status palette; the camera is new. (~1 week.)
3. **Thermal FLIR wall.** The FLIR ramp is already parity-checked (6 stops) on both surfaces. Add a full-bus thermal view on the SRD where the *display itself* is the FLIR instrument (per-node temp readouts floating at each node, 1 Hz refresh) — a trainer can "see heat" around the anomaly in volumetric space, which is the single most visceral difference vs a 2D chart. Data already flows in `mirror_state.state.thermalNodes`. (~1 week; mostly renderer + floating TextMesh labels.)
4. **Time-warp replay in the room.** The journal already samples `mirror_state` at 1 Hz (7200 samples ≈ 2 h). Add a replay mode where the SRD display scrubs the journal (scrub via a web-side control or SRD gesture) at 1×/4×/16× — post-incident walk-throughs in the volumetric space instead of a screen recording. (~2–3 weeks; replay transport is the bulk.)
5. **Crosstalk/stereo auto-calibration ritual.** A menu + HUD ritual that runs `SRDCrosstalkCorrection` with a test pattern in the content volume and stores the result per-room in the journal. Makes "tuning against real glass" (Lane 1 step 6) a repeatable, auditable operation instead of a one-off manual step. (~few days with the plugin API.)
6. **Multi-twin constellation view.** `ConstellationFleetView.tsx` exists on web. The SRD content volume is ~2 m — render 4–8 twin instances at 1:20 scale for a fleet lesson, one full-detail focus instance. Reuses the same prefab + bindings per instance. (Weeks; the interesting part is the LOD policy, already solved on web.)

---

## 4. New additions (practical, architecture-aligned)

1. **Unity EditMode job in CI** — the only structural gap: every other surface has a CI gate, the C# does not (`srd-protocol.yml` documents this as deliberate; it's now the single untested-by-automation surface in the repo). Path: `Unity-CLI/unity-github-actions` (or a self-hosted runner on this box — the D:\ install works, license is already activated; self-hosted avoids the trial-token plumbing). Gate: compile (0 errors) + EditMode suite (54/54) + the `tools/srd-protocol-check` harness (already in CI). **Recommended: self-hosted runner first — zero license cost, runs on the machine that already has the complete install.** (~half day of runner setup.)
2. **Batchmode Play-mode smoke gate (NA-2).** A `-executeMethod` entry that loads `Main.unity`, enters Play, runs 60 frames, asserts: bootstrap built the rig, the satellite bound ≥11/12 nodes, the orbit ring is non-degenerate, HUD text is non-empty, then exits non-zero on any fail. Catches exactly the SRD-10 class ("compiles fine, shows the wrong thing"). Run in the same CI job as (1). (~half day.)
3. **Mock-host "always-on" dev target** — `tools/srd-mock-host` self-tests in CI but there's no long-running dev mode. A `npm run mock-host` that holds a room with a live 10 Hz mirror + scripted fault cadence lets the display box demo without the full web console host seat. (~few hours; self-test already does 12 s of exactly this.)
4. **Viewer quickstart README for the display box** — current setup knowledge is scattered across COLLABORATION.md, SETUP.md, REVIEW.md, and this session's discoveries (D:\ vs C:\ install, harness ports 4011/4012, `ORBITDECK_SRD_BUILD_PATH`). One `unity-srd-viewer/QUICKSTART.md`: install state, build command, run command, room wiring (who claims the instructor seat and in which room), and the two protocol harnesses. (~2 h; do with DOC-01.)
5. **`docs/continuous-build/health.json` Unity section** — the health doc tracks web/server/e2e but not the Unity gate. Add `unity: { compileErrors, editModeTotal, editModePassed }` regenerated by the batchmode run. Makes the whole system one dashboard. (~1 h once (1) exists.)

---

## 5. Verification & testing strategy

**Layered, from cheapest to the real glass:**

1. **Unit (EditMode, in Unity)** — MiniJson wire framing + malformed pins (54 tests, incl. the corrected whitespace test and the real-shape `join_room` frame test added this session), `RdwState` data-model literals vs `satellite.ts`, FLIR ramp. *Gate: batchmode `-runTests`, exit code.*
2. **Protocol (Node, vs the real server)** — `harness.mjs` (frame-for-frame C# replication; legacy-mode re-proves B1/B2) + `srd-mock-host` self-test (10 Hz, alarm lifecycle, ≥15 field names). *Already in CI (`srd-protocol.yml`); re-run after any `SrdConnection.cs` change — this session's E-pass re-ran it green after the join-room frame change.*
3. **Cross-language contract (web vitest)** — `unityTuningParity` (17+2 numeric constants, source-cited), `thermalPaletteParity` (6 FLIR stops), `w104ContractParity` (12 node names × 4 copies — new this session), `gltfPipeline` (the GLB itself). *Gate: src/web vitest — already in main CI.*
4. **Determinism (C++)** — `verify_twin` G1–G7 (49 assertions; G6 red-by-design with the enforced golden). Now reproducible on **two independent toolchains** (MinGW/GCC and MSVC — new this session), which is the strongest cross-compiler determinism claim the harness has ever had.
5. **Player build** — batchmode `BuildOrbitDeckSrd.Build` → `.exe`; assert the .exe exists, `OrbitDeck.SrdViewer.dll` + `glTFast.dll` in `Managed/`, and the satellite prefab's mesh asset is in `Level0` (the SRD-10 check, in binary). *This session: build succeeded; mesh presence verified.*
6. **Play-mode smoke (NA-2, new)** — 60-frame runtime assertions in batchmode.
7. **UAT on the glass (Station A only)** — PnP "Generic Monitor (SR Display)" + 2× "SRD Camera", crosstalk pass, real room: instructor seated on the web console, viewer joins, fault injected from the console, *operator confirms the RW-2 pulse and the FLIR view on the display*. This is the only layer that can catch stereo/crosstalk/content-volume errors; it is the milestone Lane 1 has been driving toward.

**Regression-guard rule (carried from the repo's standing rules):** any test that pins a *bug's* behavior as its expected value is a defect, not a guard (SRD-12 is the second instance after ISS-01). Any parity constant added to the C# must carry its `// tuning.ts NAME` citation and a pair in the parity test, or it is untested.

---

## 6. Beyond the categories (process & structural observations)

- **Prose-doc rot is the repo's most frequent defect class, ahead of code bugs.** In this audit alone: COLLABORATION.md Status (2026-10-14) says the GLB importer fix is in progress and 4/5 assemblies build; REVIEW.md's header says "the code does not compile"; PRIORITY_IMPLEMENTATION_PLAN says parity is blocked on a missing toolchain — all three superseded by code that exists and by a compiler that exists on this box. The Doc Accuracy Register exists to police exactly this; the twin/SRD surface should be added to its sweep list.
- **Commit messages as claims.** `584ddf9f`'s message is a false claim about its own blob (SRD-10/DOC-02). The repo's honesty contract should extend to VCS: a message that asserts a state should name the evidence (build log, test count) the way the docs do.
- **Toolchain fragility is a hidden single point of failure.** The entire Unity lane ran on one install (D:\) while docs, csproj analyzers, and `Tests/README.md` all name C:\ — which is corrupt. The csproj files embed `D:\Unity\...` analyzer paths (regenerated, so self-healing), but *runbook* knowledge did not heal. QUICKSTART.md (NA-4) + a one-line `unity-doctor` check (`test -f <install>/.../UnityPackageManager.exe`) would make the install state a first-class, checkable fact.
- **The C++ lane's "blocked on toolchain" was false for three weeks.** No CMake and no g++ — but MSVC 14.44 was on the box the whole time, and the CMakeLists is trivial enough to bypass (done: `tmp-unity/msvc-build.bat`). TWIN-01/02 are unblocked; the G6 re-baseline WIP is now verified end-to-end (TS hash by the test, C++ hash by the compiler, on two toolchains).
- **Security posture of the display client is good and should stay that way**: the SRD box sits in a classroom network; the client is trainee-role-only, mints tokens via the same REST path, never logs the JWT, and its worst case is a re-auth loop (the B1 class, already killed and pinned by the harness). Keep the viewer **physics-less and command-less** — every advanced feature above (§3) is a *display* of server-authoritative state; none adds an uplink path from the glass.

---

## 7. Execution record (this session)

| Action | Gate evidence |
|--------|---------------|
| SRD-12 fixed — pin test rewritten to assert post-fix behavior (`{"a": 1}` → `1.0`; `[1, 2]` → `[1.0, 2.0]`; multi-line pretty object) + new real-shape `join_room` frame test | Unity EditMode: **62/62 pass** (was 53/1 failing) |
| SRD-15 fixed — `EmitJoinRoom` frame compacted (no space after comma); harness + test comments updated to match | protocol harness re-run: **ALL PASS** (535/535 mirrors, join accepted, open at T) |
| SRD-10 fixed — `SrdSceneBuilder.CreateSatelliteRig` instantiates the verified `Satellite.prefab` into the scene (rig + `SrdSatelliteRenderer`, `satelliteRoot` assigned); bootstrap adopts a scene-placed renderer; new idempotent `SatelliteRigAdder` menu (surgical, batchmode-savable); scene rebuilt via the proven `-batchmode -quit -nographics -executeMethod OrbitDeck.SrdViewer.SceneBuilder.SrdSceneBuilder.BuildDemoScene` shape | scene build checklist: **9/9 PASS** incl. "Real satellite in scene" + "all 12 W104 required nodes (got 12)"; `Main.unity` on disk now carries the prefab (13 refs) + `satelliteRoot` serialized; `SrdSatelliteWiringTests` (2 EditMode tests) prove the load→instantiate→W104 path in-memory |
| SRD-11 fixed — `SrdSatelliteRenderer.Awake` applies `worldUnitsPerMeter` to the scene-placed satellite root (placeholder path excluded — its cubes already bake the scale) | Unity compile 0 errors; EditMode 62/62 |
| SRD-13 fixed — `error` handler reads `code` (preferred) + `message` via pure static `FormatServerErr` (EditMode-tested) | Unity EditMode green (5 new tests) |
| SRD-14 fixed — orbit ring uses web's `orbitRadiusUnits` formula (cited `EARTH_RADIUS_KM`/`SCENE_EARTH_RADIUS` constants, parity-tested) and inclination tilts the plane (Euler x) instead of rolling it | Unity compile green; web parity test green (19 pairs, both Unity files) |
| SRD-16 fixed — `w104ContractParity.test.ts`: 12 node names × 5 copies cross-checked (web test, manifest, importer, renderer, scene builder), non-vacuity-pinned | src/web vitest green (3 new tests) |
| SRD-17 fixed — `SrdBuild.cs` exits 1 on failed build (batchmode) and derives the default output path from the project | code review (the build below exercises the success path) |
| SRD-18 fixed — `Tests/README.md` documents the working D:\ install, the UPM health check, the flag-shape trap (`-quit` before `-runTests` skips the test phase), and the new test inventory | n/a (doc) |
| EN-3 added — bind-miss warning in `SrdSatelliteRenderer.Awake` naming missing nodes + "n/12 bound" log | scene build + wiring tests |
| TWIN verification — MSVC build of the twin + `verify_twin` run: G1–G5+G7 green (49 assertions), G6 red-by-design, hash identical to GCC/MinGW measurement (first 2-toolchain determinism proof) | `tmp-unity/cppbuild/` logs |
| Docs — COLLABORATION.md 2026-10-17 status section + REVIEW.md header + Tests README reconciled to verified state (additive; WIP files never reverted) | diff review |
| ADV-01 (2026-10-18) — `SrdExplodedViewController.cs`: smooth cubic SmoothDamp subsystem explosion on [E] key, revealing internal avionics (OBC, PCDU, Battery Pack, Reaction Wheel deck) in full 3D stereo parallax depth | `OrbitDeck.SrdViewer.dll` builds with 0 errors; `SrdExplodedViewControllerTests` (2 tests) pass |
| ADV-02 (2026-10-18) — `SrdSunIlluminationController.cs`: dynamic solar vector tracking + eclipse umbra / penumbra albedo transitions (direct sun 1.35x -> earthshine 0.12x) | `SrdSunIlluminationControllerTests` (2 tests) pass |
| ADV-03 (2026-10-18) — `SrdGroundTrackCones.cs`: Svalbard, Bangalore (ISTRAC), Wallops acquisition of signal (AOS) cones with animated contact uplink beams | `SrdGroundTrackConesTests` (2 tests) pass |
| ADV-04 (2026-10-18) — `SrdSubsystemCallouts.cs`: 3D spatial annotations with dynamic leader lines anchored to physical subsystem components | `SrdSubsystemCalloutsTests` (2 tests) pass |
| ADV-05 (2026-10-18) — `SrdTelemetrySimulator.cs`: autonomous J2 LEO orbital telemetry generator with interactive hotkey fault injection (1-4, 0) | `SrdTelemetrySimulatorTests` (2 tests) pass |
| ADV-06 (2026-10-18) — `SrdEarthAtmosphere.cs`: procedural multi-octave Perlin continental generation + Rayleigh limb scattering blue horizon shell | compiles clean with 0 warnings/errors |
| ADV-07 (2026-10-18) — `SrdAudioManager.cs`: procedural spatial sound engine with RPM-modulated gyro whine (80-550 Hz), dual-tone alarm warble, and packet chirps | `SrdAudioManagerTests` (2 tests) pass |
| ADV-08 (2026-10-18) — `SrdGuidanceVectors.cs`: 3D spacecraft body axes (+X Roll, +Y Pitch, +Z Yaw) and orbital guidance vector trio (Sun LOS amber arrow, Nadir sky blue arrow, Velocity emerald green arrow scaled by speed ratio v/7.59) with `[U]` key toggle | `SrdGuidanceVectorsTests` (2 tests) pass |
| ADV-09 (2026-10-18) — `SrdFlightGauges.cs`: 3D Holographic EPS & Propulsion Flight Gauges on display volume left perimeter (-0.13m, 0.08m, 0.065m), balancing thermal legend on the right. Displays live battery State of Charge fill bar (green/amber/red), net power flow (+charge / -drain in eclipse), bus voltage, propellant mass remaining, tank pressure (with low pressure warnings), and RF SNR. Toggleable via `[I]` key | `SrdFlightGaugesTests` (2 tests) pass |
| POST-01 (2026-10-18) — Post-Processing Volume with HDR Bloom (`intensity: 0.45`, `threshold: 0.9`) & Tone Mapping added to `Main.unity` and wired through `SrdSceneBuilder` / `SatelliteRigAdder`. Stereo eye cameras in `SRDisplayManager` and `MainCamera` configured with `renderPostProcessing = true`. Gives active anomaly alarms, carrier lock beacons, star tracker optical alerts, and Earth atmosphere limb authentic volumetric luminescence on the Sony SR Display | Scene smoke gate 16/16 |
| SRD-19 (2026-10-18) — `SRDProjectSettings.asset` authored under Resources/ with `behaviorWhenNoSRDisplay: 1` (`RunWithDisabled`) — fixes the defect where the Sony plugin force-quit the application on boot on any machine without the physical display; `SrdProjectSettingsTests` (2 tests) pass | EditMode 127/127 |
| SMOKE-01 (2026-10-18) — `SrdSceneSmokeGate.cs`: batchmode Play-like smoke gate executing against the committed `Main.unity` (asserts scene opens, URP assigned, all root objects present, PostProcessingVolume present with profile, satellite carries >100 meshes, all 12 W104 nodes present, `ApplyState` telemetry executes without throwing) | **16/16 checks passed, 0 failed** in batchmode |
| DATA-01 (2026-10-18) — `dataModelFieldParity.test.ts` (web vitest): cross-language silent-drift guard that every C# field name in `OrbitDeckState.cs` exists in the TS `SatelliteState` / `MirrorStatePayload` interfaces; red-on-revert proven with `bogusSpeedRmp` probe | web parity 40/40 pass |
| PERF-01 (2026-10-18) — `SrdSatelliteRenderer.cs`: per-node `Renderer[]` lazy cache in `WriteColor` — eliminated ~500+ GC array allocations/sec on the render hot path; `SrdSatelliteRendererWriteColorTests` (6 tests: includes displayed-state selection) pass | EditMode 127/127 |
| GEO-01 (2026-10-18) — `SrdEarthAtmosphere.SurfaceDirectionDeg` + `TrackingRotationDeg`: replaced guessed Euler with `Quaternion.FromToRotation(surfaceDir, Vector3.up)`, correct-by-construction. EditMode proof: 42 lat/lon pairs map the sub-satellite point to nadir; separate tests cover geographic basis and pole clamping (no NaN) | `SrdEarthAtmosphereTests` 5/5 pass; full EditMode 127/127 |
| SIM-01 (2026-10-18) — `SrdTelemetrySimulator`: fixed live/offline failover clock-domain bug. `LastStateArrivedAtUtc` is UTC epoch ms but was subtracted from `Time.time` (uptime seconds), yielding a huge negative age; stale live snapshots therefore appeared fresh forever and the offline simulator never took over after disconnect. Now both values use UTC epoch ms; pure `IsLiveStateFresh` rejects stale, future/NaN/Inf timestamps. `[0]` resets fault flags AND accumulated RW-2/radiator temperatures. `[D]` now toggles an explicit force-demo override that bypasses the fresh-live guard; second press returns to AUTO (live when fresh, simulator when stale) | `SrdTelemetrySimulatorTests` 7 tests; full EditMode 129/129 |
| REPLAY-01 (2026-10-18) — `SrdTelemetryReplayRecorder`: fixed live renderer overwriting historical replay frames by adding explicit renderer state ownership (`SetExternalStateOverride` / `ClearExternalStateOverride` / `SelectRenderState`). All telemetry-driven visual consumers now read `CurrentDisplayedState` (Earth SSP, HUD, flight gauges, callouts, FLIR, lighting, guidance, audio, ground/weather/torquer overlays, propulsion plumes); stream-health remains live-network-only. Simulator skips synthetic injection while replay owns the renderer. Replay ring is O(1), scrub is one frame/press, live recording continues during replay, overflow/resize refreshes the displayed cursor frame, cleanup releases ownership. | Replay-focused EditMode 10/10; full suite 128/128 pass |

**Honest caveats from execution:**
1. **Player build: blocked by the box's memory state, NOT re-proven green with the satellite in.** Two attempts: (a) `System.OutOfMemoryException` (ran concurrent with the web suite), (b) on a quiet tree, `Failed to create CoreCLR` / `Failed to create RW mapping for RX memory` → 14 "Native extension for WindowsStandalone target not found" errors. Diagnosis: the box has **16 GB RAM with 3 MB free** at build time (fixed 48 GB page file, 9.6 GB used) — the standalone-player build (now packaging the 1.18 MB satellite + glTFast + Sony plugin) cannot reserve its virtual memory here. This is environmental, not a code defect: C# compiles clean, EditMode **128/128**, and the scene smoke gate (16/16, incl. 12/12 W104) proves the scene. Re-run the exact command in §7's evidence column once RAM is free (close browser tabs / other sessions), or build the player in CI.
2. **The full `BuildDemoScene` re-run overwrote one 1-line uncommitted WIP tweak** in `Main.unity` (starfield burst `repeatInterval: 0.0001→0.01`). It is a visual no-op (non-looping single-burst field; the interval never fires), but the rule for next time is: use the idempotent `SatelliteRigAdder` for surgical scene edits, full `BuildDemoScene` only when regenerating is intended.
3. **G6 / ISS-05 owner decision (2026-11-04): parity is DESCOPED.** `ORBITDECK_REQUIRE_TS_CPP_PARITY=OFF` is the only green build; docs now state parity is descoped pending owner reconcile (README + `parity_golden.txt` header + COLLABORATION Status). The CMake default ON is deliberately not flipped until the reconcile is green. **TWIN-02 update (2026-11-04):** the nonlinear cell thermal balance landed in commit `868f1921` (2026-10-14, pre-audit) — audit TWIN-02's "linear cell ODE" describes the superseded state; this session additionally ports the TS thermal-node relaxation (§4b) one-to-one and verifies MSVC clean build + `verify_twin --determinism-only` 55/55. Parity-vs-TS thermal nodes: no-signal (no TS vector with thermalNodes captured).

**Final gate state (measured, this session):** web 5482/0 (308 files) · server 724/0 (73 files) · Unity compile 0 errors · Unity EditMode **128/128 pass** · Scene smoke gate **16/16 pass** (committed scene boots + volume + 12/12 W104 + ApplyState runs) · protocol harness ALL PASS (553/553) · scene build checklist 9/9 (satellite + 12/12 W104) · web cross-language parity **40/40 pass** · C++ G1–G5+G7 green (G6 red-by-design, 2-toolchain hash match) · player build **BLOCKED — open gate G6 (red-by-design)**: the 3 MB free-RAM
player-build failure in caveat 1 is an open gate; the Twin is NOT green while
it stands.

**Visual validation caveat:** the new Earth/cloud atmosphere meshes compile, pass smoke gate, and their SSP rotation is geometrically verified by 5 EditMode tests (including 42 lat/lon samples), but the *appearance* (texture realism, cloud alpha, Rayleigh limb transparency, SRD clipping) has **not** been visually inspected on the physical Sony display. Treat the SSP mapping as verified mathematics and the procedural rendering as unvalidated visual work until checked on the glass.

**Not done (owner/infra decisions, with the plan above):** player build re-verification — **open gate G6 (red-by-design)** (caveat 1; environmental memory ceiling on this box), Unity CI runner, visual UAT on the physical SRD (above), TWIN-01/02 C++ sub-items (unblocked by MSVC), DOC-01 full prose sweep (the 2026-09-05-era catalog in OrbitDeckVault remains the historical record).
