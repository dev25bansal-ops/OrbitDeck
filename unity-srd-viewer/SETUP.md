# OrbitDeck → Sony Spatial Reality Display (Unity viewer) — setup checklist

**Decision (locked 2026-10-14):** work on the **existing twin** — the Unity viewer
imports the existing `src/web/public/models/satellite/satellite.glb` (the W104
contract model) and renders the **live OrbitDeck twin** streamed over socket.io
`mirror_state` from the host console. No new model, no physics port: the web
console stays the single source of truth.

## What is already done (2026-10-14)

- [x] Sony Unity plugin downloaded + validated:
      `D:\srd-install\downloads\srdisplay-unity-plugin_v2.6.0.02120.unitypackage`
- [x] SRD Settings 2.6.0 + Player 2.0.2 installed; **display hardware connected**
      (Windows PnP: "Generic Monitor (SR Display)" + 2× "SRD Camera" USB, all OK)
- [x] Unity 6 editor installing (`6000.6.5f1`)
- [x] Viewer C# written: `Assets/Scripts/OrbitDeck/`
      - `SrdConnection.cs` — socket.io v4 over Unity's built-in WebSocket
        (Engine.IO v4: open/ping-pong/join_room/mirror_state; trainee-seat mint;
        1 s→5 s exponential reconnect, mirroring socketService.ts)
      - `OrbitDeckState.cs` — C# mirror of the streamed SatelliteState slice
      - `MiniJson.cs` — envelope parser (JsonUtility can't read the `42["event", …]` frame)
      - `SrdFlirPalette.cs` — 1:1 port of thermalPalette.ts (6-stop ramp, NaN→white-hot parity)
      - `SrdSatelliteRenderer.cs` — W104 node bindings, attitude (x=pitch,y=yaw,z=roll
        parity with safeAttitudeRad), wheel spin (RW_ROTATION_FACTOR 0.1, wrapAngle),
        status tinting, solar-wing yaw (π − sunAngle), LED blink
      - `SrdViewerBootstrap.cs` — one prefab builds the whole rig + 3D status HUD
      - `OrbitDeck.SrdViewer.asmdef` — zero package dependencies

## Steps to run (once Unity 6000.6.5f1 finishes installing)

1. **Open this project in Unity Hub** → `D:\OrbitDeck\unity-srd-viewer`
   (Hub will auto-import; let it finish — first import takes a few minutes).
2. **Import the Sony plugin:** `Assets → Import Package → Custom Package…` →
   `D:\srd-install\downloads\srdisplay-unity-plugin_v2.6.0.02120.unitypackage` →
   **Import with every option checked** (Sony quickstart).
3. **Project settings** (Sony quickstart, all required):
   - Player → **Scripting Backend: Mono**
   - Player → Other Settings → **Active Input Handling: "Input Manager (Old)" or "Both"**
   - Quality → **VSync Count: "Don't Sync"**
   - Architecture: **Intel 64-bit** (the plugin sets it automatically)
4. **Import the satellite model:** drag
   `D:\OrbitDeck\src\web\public\models\satellite\satellite.glb` into `Assets/`
   (Unity's built-in glTF importer; ~283 KB). Assign its root node to
   `SrdSatelliteRenderer.satelliteRoot` (replacing the auto-built placeholder
   cube) — the W104 node names (BUS, RW_1..4, ST_1/2, SOLAR_ARRAY_*, …) are what
   the renderer binds to.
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
