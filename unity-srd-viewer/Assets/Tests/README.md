# OrbitDeck SRD Viewer — EditMode Test Suite

Compile + pure-logic verification gate for the Unity Sony Spatial Reality Display
viewer (`Assets/Scripts/OrbitDeck/`). The viewer C# has never been compiled on
this machine (Unity install broken — repaired by a separate lane); this suite is
the first thing that proves it compiles AND that the wire/JSON/data/palette logic
is correct, with **no display, no network, and no scene** required.

## Run (the green gate)

```
Unity -batchmode -quit -runTests -testPlatform EditMode -projectPath D:\OrbitDeck\unity-srd-viewer
```

Use the repaired Unity 6 editor binary in place of `Unity` (the current Hub
install is `C:\Program Files\Unity\Hub\Editor\6000.6.5f1\Editor\Unity.exe`):

```
"C:\Program Files\Unity\Hub\Editor\6000.6.5f1\Editor\Unity.exe" -batchmode -quit -runTests -testPlatform EditMode -projectPath D:\OrbitDeck\unity-srd-viewer
```

Success = exit code 0 and a `Test Run Success` line in the editor log
(`-logFile mylog.log` makes this explicit; the default log is
`unity-srd-viewer/Logs/`). The first run also imports assets and compiles, so
it takes a while.

A narrower variant that runs only this suite:

```
Unity -batchmode -quit -runTests -testPlatform EditMode -testFilter "OrbitDeck.SrdViewer.Tests" -projectPath D:\OrbitDeck\unity-srd-viewer
```

## What PASS proves

1. **Compilation.** `Tests.asmdef` references `OrbitDeck.SrdViewer`
   (`Assets/Scripts/OrbitDeck/OrbitDeck.SrdViewer.asmdef`), so the test build
   forces the whole runtime assembly — `MiniJson.cs`, `SrdFlirPalette.cs`,
   `OrbitDeckState.cs`, `SrdConnection.cs`, `SrdSatelliteRenderer.cs`,
   `SrdViewerBootstrap.cs` — to compile under the repaired Unity 6 toolchain.
   Any compile error in that assembly (or in the test files) fails the gate
   before a single test runs.
2. **Pure logic.**
   - `MiniJsonTests` (25 tests) — the JSON parser/serializer round-trips the
     socket.io v4 wire payloads, including the exact framing contract
     (`42["mirror_state",{...}]` = Engine.IO MESSAGE(4) + Socket.IO EVENT(2)),
     string escapes, number formats, and malformed-input behavior. The tests
     parse the payload exactly the way `SrdConnection` does (`frame.Substring(1)`
     / `rest.Substring(2)`, compact JSON).
   - `SrdFlirPaletteTests` (11 tests) — the `ForTemperature` FLIR ramp matches
     the web's 6-stop table
     (`src/web/src/components/3d/thermalPalette.ts` THERMAL_STOPS) at the exact
     stop temperatures, lerps between stops, and mirrors the documented
     NaN→white / -Inf→black / +Inf→white non-finite behavior. Status colors are
     deliberately out of scope here — they were moved out of the palette into
     per-node hexes in `SrdSatelliteRenderer` by the parity lane (see below).
   - `OrbitDeckStateDataModelTests` (17 tests) — deserializes a hardcoded JSON
     literal built from the EXACT wire keys in
     `src/web/src/types/satellite.ts` + the `mirror_state` envelope
     (`src/server/server.ts`), and asserts 40+ field values plus the
     `Wheel(id)`/`Tracker(id)` helper contract. Any field-name typo in the C#
     model (which JsonUtility would silently swallow) fails here. The literal
     is independent ground truth — not serialized from a C# object.

## Wire-framing reference (verified against the installed reference client)

- Engine.IO layer (first char of the websocket frame) —
  `src/web/node_modules/engine.io-parser/build/esm/commons.js:1-8`:
  `open="0" close="1" ping="2" pong="3" message="4" upgrade="5" noop="6"`.
- Socket.IO layer (first char of the payload inside Engine.IO `message`) —
  `src/web/node_modules/socket.io-parser/build/esm/index.js:20-30`
  (protocol 5): `CONNECT=0 DISCONNECT=1 EVENT=2 ACK=3 CONNECT_ERROR=4
  BINARY_EVENT=5 BINARY_ACK=6`.
- Therefore a socket.io EVENT over websocket is `42["name", ...args]`, the
  connect ack is `40`, and client→server connect is `40{"token":...}`.
  `MiniJson.Parse` sees only the JSON after both characters are stripped
  (SrdConnection does the stripping); `MiniJson.Parse("40")` returns the
  number 40, which pins that contract.

## Known gaps (deliberately out of scope for this suite)

- **SrdConnection protocol behavior is NOT asserted.** SrdConnection.cs is
  actively being edited by the protocol lane; this suite references its types
  (so it compiles) but does not couple to its current frame-handling
  decisions. The live two-sided protocol is covered by the Node protocol
  harness (`src/server/tests/hostRelay.test.ts`) and the protocol lane's
  mock-host work.
- **Status colors are not asserted here.** While this suite was being built,
  the parity lane removed `SrdFlirPalette.ForStatus` and moved per-node status
  coloring into `SrdSatelliteRenderer` as inline `tuning.ts` hexes
  (0xef4444 critical, 0xf59e0b warning, 0x94a3b8 slate, 0x10b981 locked —
  matching the web's per-node GLTF path). Because that surface is in flux and
  lives in a scene-wired MonoBehaviour, a test that hard-referenced it would
  break the test-assembly compile (and thus this whole gate). The
  `ForTemperature` ramp the status colors historically derived from IS tested.
- **Rendering / URP is not covered** (no scene, no GPU in batchmode; the
  scene-builder lane owns the URP assets the renderer depends on).
- **`Assets/Editor/SceneBuilder/`** is owned by another lane.

## Files

| File | Test cases |
| ---- | ---- |
| `EditMode/MiniJsonTests.cs` | 25 |
| `EditMode/SrdFlirPaletteTests.cs` | 11 (6 stop cases via `[TestCaseSource]` + 5 `[Test]`) |
| `EditMode/OrbitDeckStateDataModelTests.cs` | 17 |

**Total: 53 test cases** (48 distinct methods; the 6-row `[TestCaseSource]`
stop table expands to 6 cases).
