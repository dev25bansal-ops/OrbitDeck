# OrbitDeck → Sony Spatial Reality Display (Unity viewer) — setup checklist

**Decision (locked 2026-10-14):** work on the **existing twin** — the Unity viewer
imports the existing `src/web/public/models/satellite/satellite.glb` (the W104
contract model) and renders the **live OrbitDeck twin** streamed over socket.io
`mirror_state` from the host console. No new model, no physics port: the web
console stays the single source of truth.

## What is already done (2026-10-14)

- [ ] Sony Unity plugin downloaded
      `D:\srd-install\downloads\srdisplay-unity-plugin_v2.6.0.02120.unitypackage`
      (downloaded; clean import is being pre-verified — in progress)
- [x] SRD Settings 2.6.0 + Player 2.0.2 installed; **display hardware connected**
      (Windows PnP: "Generic Monitor (SR Display)" + 2× "SRD Camera" USB, all OK)
- [x] Unity 6 editor **installed + verified compiling** at
      `D:\Unity\Editor\6000.6.5f1` (NOT the default `C:\Program Files` path — the
      C: install stalled on disk space and was reinstalled to D:; the Hub registry
      now resolves 6000.6.5f1 → the D: editor).
- [x] Viewer C# written **and compile-verified** (first-ever real Unity compile,
      0 errors in `Assets/Scripts/OrbitDeck/`):
      - `SrdConnection.cs` — socket.io v4 over Unity's built-in WebSocket
        (Engine.IO v4: open/ping-pong/join_room/mirror_state; trainee-seat mint;
        1 s→5 s exponential reconnect, mirroring socketService.ts). Protocol
        verified red→green by `tools/srd-protocol-check/harness.mjs` (two fatal
        bugs found + fixed: a client-sent `40` "heartbeat" the server treated as a
        re-connect and closed at t+25 s, and an EVENT parse offset that dropped
        every `mirror_state`).
      - `OrbitDeckState.cs` — C# mirror of the streamed SatelliteState slice
      - `MiniJson.cs` — envelope parser (JsonUtility can't read the `42["event", …]` frame)
      - `SrdFlirPalette.cs` — 1:1 port of thermalPalette.ts (6-stop ramp, NaN→white-hot parity)
      - `SrdSatelliteRenderer.cs` — W104 node bindings (BUS, RW_1..4, **ST_1_LENS /
        ST_2_LENS**, SOLAR_ARRAY_*, DISH, LED_BEACON), attitude (x=pitch,y=yaw,z=roll
        parity with safeAttitudeRad), wheel spin (RW_ROTATION_FACTOR 0.1, wrapAngle),
        per-node fault/lock colors (the web's default-screen hexes, not a status ramp),
        FLIR thermal mode (the ramp, from live thermal-node temps), solar-wing yaw
        (π − sunAngle, both wings from solarArrays[0]), LED carrier-lock blink,
        S-Band dish Lissajous sway.
      - `SrdViewerBootstrap.cs` — one component builds the whole rig + 3D status HUD
        (URP shaders only — the built-in/legacy shaders render magenta under URP)
      - `OrbitDeck.SrdViewer.asmdef` — zero package dependencies
- [x] Editor tooling (separate asmdefs): `Editor/SrdProjectSetup.cs` (one-click Sony
      project settings), `Editor/SceneBuilder/` (builds the demo scene),
      `Editor/GlbImport/` (imports the GLB + verifies the W104 node contract),
      `Tests/` (EditMode suite for the stable surfaces).
      4 of 5 assemblies build; the 5th — `Editor/GlbImport/SatelliteGlbImporter.cs`
      — is being fixed (in progress; verify against current code before relying
      on the Import Satellite GLB step).
- [x] Satellite model staged: `Assets/Import/satellite.glb` (byte-identical to the
      web hero asset, sha256-pinned) + `Assets/Import/w104-manifest.json` (436 nodes,
      14 materials — ground truth for the W104 contract).

## Steps to run

1. **Open this project in Unity Hub** → `D:\OrbitDeck\unity-srd-viewer`
   (Hub will auto-import; let it finish — first import takes a few minutes).
   Confirm **0 compile errors** in the Console. The Hub's 6000.6.5f1 entry
   resolves to `D:\Unity\Editor\6000.6.5f1` (NOT `C:\Program Files` — see above).
2. **Import the Sony plugin:** `Assets → Import Package → Custom Package…` →
   `D:\srd-install\downloads\srdisplay-unity-plugin_v2.6.0.02120.unitypackage` →
   **Import with every option checked** (Sony quickstart).
3. **Project settings** — run the one-click editor menu
   **`OrbitDeck → SRD Viewer → Apply Sony SRD project settings`** (sets Scripting
   Backend: Mono + VSync: Don't Sync). Then manually confirm:
   - Player → Other Settings → **Active Input Handling: "Input Manager (Old)" or "Both"**
     (there is no public API to set this; the `com.unity.inputsystem` package is
     already in the manifest so it defaults to "Both")
   - Architecture: **Intel 64-bit** (default for Standalone Windows)
4. **Import the satellite model:**
   - **Unity 6 has NO built-in glTF importer** (verified against this editor) — a
     `.glb` dropped into `Assets/` produces no asset. This project installs
     **Atteneder glTFast** (`com.atteneder.gltfast`, version **6.20.0**) as a git
     dependency in `Packages/manifest.json:10`:
     `https://github.com/atteneder/glTFast.git#openupm`. That ref is mutable, so
     the pin is the lock hash in `Packages/packages-lock.json`
     (`7e778180c5fe0e284eee505e7275b2d91d9a1566`) — do not switch glTFast packages
     casually. With it installed, run the editor menu
     **`OrbitDeck → SRD Viewer → Import Satellite GLB + Verify W104`**. It force-
     reimports `Assets/Import/satellite.glb` at scale 1.0, walks the hierarchy, and
     asserts all 12 required W104 node names (a missing one is a hard ERROR).
   - Assign the imported root to `SrdSatelliteRenderer.satelliteRoot`. The W104
     node names the renderer binds: BUS, RADIATOR, RW_1..4, **ST_1_LENS / ST_2_LENS**,
     DISH, LED_BEACON, SOLAR_ARRAY_PORT / SOLAR_ARRAY_STARBOARD (all verified present
     in `Assets/Import/w104-manifest.json`).
5. **Scene:** `File → New Scene` → `3D (URP)` → create an empty GameObject →
   add **`SrdViewerBootstrap`** → set `serverBaseUrl` to your OrbitDeck server
   (e.g. `http://<server-ip>:4000`) + `roomId`. Optionally add the plugin's
   **`SRDisplayManager`** prefab (from `Assets/SRDisplayUnityPlugin/Runtime/Prefabs/`)
   for Sony stereo/crosstalk — start WITHOUT it for the first test, since the
   plain 3D camera proves the data path first; add the SRD manager next to get
   the volumetric effect.
6. **Start the OrbitDeck web console first** (it is the host that streams
   `mirror_state`): start the server + open the web app, join the same room as
   an **instructor or trainee** (the host seat must be claimed by the web
   console — the Unity viewer joins as a trainee seat and only *receives*).
   **Alternative for display bring-up without the web console:** run
   `node tools/srd-mock-host/mock-host.mjs` — it mints a token, claims the host
   seat, and streams a scripted 10 Hz twin (nominal → RW-2 fault → tracker fault)
   you can watch on the display. Self-test: `node tools/srd-mock-host/self-test.mjs`.
7. **Build:** `File → Build Settings` → add your scene → Build (Intel 64-bit) →
   run the `.exe`. The Sony quickstart builds to a folder and runs the
   executable directly on the connected display.
8. **Verify:** status HUD should read LIVE with a T+ clock; the placeholder (or
   your GLB) should rotate its wheels and tint on fault injection from the web
   console. Inject a fault from the web console → watch the Unity display tint.

## Failure diagnostics

| Symptom | Check |
|---|---|
| "Minting trainee token…" then fail | Is the OrbitDeck **server** up? `curl http://<ip>:4000/api/auth/token` (POST, `{"role":"trainee"}`). Firewall on 4000? |
| "WebSocket connect failed" | Server `PORT`? http vs https (wss requires TLS)? |
| Connected but "Waiting for mirror_state…" | Is the **web console** running and joined to the same `roomId` as the **host** (instructor/trainee seat)? The viewer only *receives* mirrors the host streams. Check the server log for `Host seat claimed by …`. |
| Join rejected `JOIN_DENIED` | Room must already exist (instructor creates it in the web console — S-04: join_room no longer auto-creates rooms). |
| `HOST_TAKEN`-class errors | The viewer must NOT claim the host seat; if you see it trying, check the viewer didn't send `host_state` (it shouldn't — it only emits `join_room`). |
| Satellite static, no wheel spin | GLB root not assigned to `satelliteRoot`; or node names differ from W104 contract (check the console log for bound nodes — add a one-time `Debug.Log` of `_nodes.Keys` if needed). |

## What is intentionally NOT in this viewer

- No physics (the web twin is authoritative — single source of truth)
- No command uplink from the display (the web console issues commands; the
  display renders). The viewer could emit `telecommand_uplink` later — the
  socket path already supports it — but an MR display issuing flight commands
  is a design decision for later.
- No camera/pinch interaction (the display is glasses-free volumetric;
  interaction is a later milestone, using the plugin's raycast sample as a
  template).
