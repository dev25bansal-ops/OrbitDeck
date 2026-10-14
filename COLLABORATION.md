# OrbitDeck — Collaboration Split (2026-10-14)

Two people on the project: **Station A** (the box with the Sony Spatial Reality
Display connected) and **Station B** (your friend, has the GitHub clone). The
Unity SRD viewer (`unity-srd-viewer/`) is committed at `1b3d855c`.

**Architecture (locked):** the Unity viewer is a *display client only*. The web
console remains the single source of truth (physics engine, server, ML). Unity
renders the live twin streamed over socket.io `mirror_state` and imports the
**existing** `satellite.glb` — no new model, no physics port.

---

## Station B (friend, no SRD hardware) — the lanes

### Lane 1 — Unity compile + build gate  *(start here, ~1 day)*
The C# in `unity-srd-viewer/Assets/Scripts/OrbitDeck/` has **not been
compile-verified** (Station A's Unity 6000.6.5f1 install is incomplete —
missing `UnityPackageManager.exe`). You own the proof:

1. Install a **complete Unity 6** (any 6000.x; 6000.6.5f1 if you like) via
   Unity Hub.
2. Open `unity-srd-viewer/` in Hub, let it import. **Confirm 0 C# compile
   errors** (Console window). Fix any (they're in
   `OrbitDeck.SrdViewer.asmdef` + `OrbitDeck.SrdViewer.Editor.asmdef`).
3. Download the Sony plugin from the developer portal
   (https://xyn.sony.net/en/developer/spatial-reality-display/download-info →
   `srdisplay-unity-plugin_v2.6.0.unitypackage`), import it (all options), and
   open `Assets/SRDisplayUnityPlugin/Samples/0 - SRDisplaySampleHome` — the
   samples must compile too (they exercise the plugin API).
4. Run `OrbitDeck → SRD Viewer → Apply Sony SRD project settings` (our editor
   script) and check the Project Settings it reports.
5. **Build to an .exe** (`File → Build Settings`, add the scene, Intel 64-bit).
   A successful build proves the whole pipeline even without the display.
6. Commit any fixes you make. The viewer will actually run on the display at
   Station A next.

### Lane 2 — Blender / satellite model  *(the documented model gap)*
The 3D README documents the one real model defect: **no LOD1**. The node-based
LOD1 exporter (`unity-srd-viewer` doesn't touch this — it's the web pipeline:
`src/web/scripts/export-satellite-lod1-glb.mjs`) **provably cannot** decimate
the current flat-shaded source; the fix is Blender-side (weld + decimate before
export). Also the model is "pre-detailing" era geometry (the README notes the
asset was originally 552 KB before detailing passes).

1. Install Blender 4.x (headless works: `blender --background --python
   tools/blender/build_satellite.py`).
2. LOD1 pass: take the LOD0 scene, weld degenerate edges, decimate to ~1/8
   triangles, re-export `satellite-lod1.glb`, keep **every W104 node name**
   (`tests/unit/gltfPipeline.test.ts` pins the node contract — it must stay
   green).
3. Optional detailing pass: radiators, dish trusses, boom detail — re-run
   `node src/web/scripts/optimize-satellite-glb.mjs` and stay under the
   **300 KiB CI budget** (`.github/workflows/ci.yml`).
4. Gating: `src/web` full vitest (the glTF pipeline tests), the CI asset-budget
   gate, and the W104 node contract.

### Lane 3 — C++ twin parity + fidelity  *(needs a C++ toolchain: MSVC or
g++ + CMake; Station A has none)*
`src/models/twin/` is the compiled fallback twin. Two things are stuck on a
missing toolchain:

1. **Re-measure the G6 parity hash.** The documented C++ hash
   `24a84f74c1490bb3` was measured 2026-10-04, *before* the W64 model changes —
   it is almost certainly stale now. Build `verify_twin`, capture the real
   hash, update `parity_golden.txt`'s C++ comment + the README. (G6 itself
   stays red-by-design — the recovery-tail + noise-band divergences are a
   deliberate owner decision; you are re-baselining the *measurement*, not
   closing the gate.)
2. **Fidelity roadmap** (README lists them "not implemented"): J2 nodal
   precession, RK4 integration (currently Euler), eclipse entry/exit, ADCS
   torque ODE (`T = J·dω/dt + μ·ω`), thermal ODE. Each is a self-contained
   change to `orbitdeck_twin_model.cpp` with a `verify_twin` assertion.
   Keep the TS engine the authority — you're bringing the C++ fallback up to
   it, not the other way around.

### Lane 4 — Web: the space-weather staleness defect  *(biggest open web bug
from this session's audit)*
The reviewers confirmed, end-to-end, that a dead NOAA feed keeps the UI
believing it's live:

1. `physicsEngine.cachedLiveKp` / `cachedLiveXray` **never expire** — the
   service's `kpCacheIsFresh` TTL (10 min, `CACHED_VALUE_TTL_MS`) is checked at
   the *service* layer, but the engine caches its own copy and repaints
   `state.spaceWeather` from it every tick forever.
2. Server `/api/spaceweather` **re-stamps `fetchedAt`** on every response with
   no freshness check on `streamKp` — so the client's 5 s poll always looks
   fresh even during an upstream outage.
3. `telemetryStore._setSnapshot` **drops per-feed `stale`/`ageMs`** the server
   already computes (`liveStreams.ts` FRESH_WINDOWS_MS: F10.7 2 h, solar wind
   10 min) — the UI has no per-feed staleness signal to show.
4. The HUD badge can read "NOAA GOES-18 Live Sync" indefinitely after the feed
   dies.

Fix all four (engine TTL on the cached values, server freshness pass-through,
store per-feed staleness fields, HUD badge driven by them). Deterministic
tests with fake timers + fake feeds. Boundaries: `src/web/src/sim/`,
`src/web/src/state/`, `src/server/src/` — coordinate with Station A on the
server file (see split rules below).

---

## Station A (the display box) — the lanes

### Lane 1 — Repair Unity, first live render on the display
1. **Reinstall Unity 6000.6.5f1** (or any complete 6000.x) — current install is
   missing `Data/Resources/PackageManager/Server/UnityPackageManager.exe`
   ("corrupt install or antivirus action" per Unity's own error; check the AV
   quarantine first — it's the usual cause).
2. Open `unity-srd-viewer/`, confirm 0 compile errors, import the Sony plugin,
   run `OrbitDeck → SRD Viewer → Apply Sony SRD project settings`.
3. Drag `src/web/public/models/satellite/satellite.glb` into `Assets/`, assign
   its root to `SrdSatelliteRenderer.satelliteRoot`.
4. Start the OrbitDeck web console as the **host** of the target room
   (instructor or trainee seat claimed), set `SrdViewerBootstrap.serverBaseUrl`
   to this box's server URL + room.
5. Build + run the .exe on the connected display (PnP: "Generic Monitor (SR
   Display)" + "SRD Camera" ×2 — verified connected). **This is the milestone
   nobody else can do.**
6. Tune against real glass: scale (`worldUnitsPerMeter`), content-volume
   placement, crosstalk (the plugin's `SRDCrosstalkCorrection`), stereo setup
   via `SRDisplayManager`.

### Lane 2 — Web console host experience + ongoing twin work
Everything else in `src/web` + `src/server` + `src/shared` + `src/models/ml`:
the console, the twin, the ML pipeline, the scenarios. Keep it the single
source of truth — Unity never runs physics.

---

## Split rules

1. **Lane = branch.** Station B: `lane/unity`, `lane/blender-lod1`,
   `lane/cpp-twin`, `lane/web-spaceweather` (one PR each). Station A:
   `lane/display-integration` + normal feature work.
2. **No cross-lane edits** without saying so in the PR. The one shared file is
   `src/server/src/server.ts` (Lane B-4 touches it; Station A does too) —
   rebase-before-push, small diffs, review by the other station.
3. **Gates per lane:** web lanes → `src/web` vitest + `tsc -b` + `oxlint` +
   build; server lane → `src/server` vitest + `tsc`; Blender lane → web vitest
   (glTF contract) + CI asset budget; C++ lane → `verify_twin` + G1–G5 green
   (G6 stays red-by-design); Unity lane → 0 compile errors + successful
   .exe build.
4. **Never regenerate the ONNX/ML artifacts or the GLB** from a lane that
   didn't author the source change — `sync_onnx_to_public.py --check` and the
   CI asset budget will catch drift, but author-at-source keeps it clean.
5. **The Sony plugin .unitypackage is not in git** (EULA-gated binary). Each
   station downloads it from the Sony portal (link above); if you want it
   shared out-of-band, transfer the file from Station A's
   `D:\srd-install\downloads\` directly.
