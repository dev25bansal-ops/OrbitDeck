# SRD protocol check

A permanent, commit-ready Node dev tool that verifies the **SRD viewer's
socket.io client** (`unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdConnection.cs`)
against the **real** OrbitDeck server, frame-for-frame, without launching Unity.

`SrdConnection.cs` is a from-scratch socket.io v4 client over Unity's built-in
`ClientWebSocket` (Engine.IO v4 wire protocol, zero third-party Unity packages).
The hardest part of a hand-rolled protocol client is that there is no library to
be "wrong" *next to* — you are wrong, full stop. This harness gives that one file
a deterministic red→green.

## What it proves

The SHIPPED `SrdConnection.cs` (pre-fix) had **two independent fatal bugs**. The
harness models both — a **LEGACY** client (exactly what the old C# did) and a
**FIXED** client (the corrected C#) — and runs them side by side against one live
server so each bug is isolated:

| ID | Bug (in the old C#) | How the harness proves it |
|----|---------------------|---------------------------|
| **B1** | `Update()` sent a client-initiated bare `40` (a socket.io **CONNECT**) every `pingInterval` as a "heartbeat". In Engine.IO v4 the **server** owns the heartbeat (sends bare `2`, expects bare `3`). A second `40` on an already-connected namespace hits `ondecoded()`'s "invalid state" branch and the server **closes** the socket. | LEGACY sends the `40` at ~25 s → the server closes it within ~30 ms. FIXED (no `40`, same `2`→`3`) stays open the whole window. |
| **B2** | `HandleFrame` parsed a socket.io EVENT at `rest.Substring(2)`. The wire frame is `42["mirror_state",{...}]`; `rest = frame.Substring(1)` = `2["mirror_state",{...}]`, so the JSON array starts at **offset 1**, not 2. `Substring(2)` drops the `[`, `MiniJson` fails on **every** event, and the viewer renders nothing — even on a healthy connection. | Each client counts `rawMirrorFrames` (frames that arrived on the wire) vs `mirrorCount` (frames the parse decoded). LEGACY: `rawMirrorFrames ≈ 228` but `mirrorCount == 0`. FIXED: the two agree. |

Both must be fixed for the viewer to work: B1 kills the connection ~25 s in, B2
silently drops every mirror even before that.

## How it works

1. Starts the **real** server — `src/server`, run exactly like `npm run dev`
   (`node node_modules/tsx/dist/cli.mjs src/server.ts`) — on **PORT=4011**
   (isolated; never 4000), with the `.env` values passed through (secrets are
   read in-process and never printed). Killed on exit (SIGINT/SIGTERM trapped).
2. Mints an **instructor** token (`POST /api/auth/token` with the ENH-07 dev
   `registrationSecret`) and a **trainee** token (`{"role":"trainee"}`).
3. Creates room `harness-room` (`POST /api/rooms`, instructor token).
4. Runs a **HOST** with the real `socket.io-client` (loaded from
   `src/web/node_modules`): joins the room (claims the instructor seat) and
   emits `host_state` at 10 Hz.
5. Runs **two raw `ws` clients** (from `src/server/node_modules`) speaking the
   C# protocol frame-for-frame, as a **trainee**:
   - **LEGACY** = the old C# (the `40` heartbeat **and** the `Substring(2)`
     off-by-one parse);
   - **FIXED** = the corrected C# (no `40`, correct parse).

   Trainee joins are gated on the instructor seat being held (the host is seated
   first), which is the real deployment order — a trainee that joins before any
   instructor is seated is rejected with `NO_INSTRUCTOR` and never added to the
   room.

### The wire frames (verified, not assumed)

```
client  "0"                            -> Engine.IO open
server  0{"sid":..,"pingInterval":25000,"pingTimeout":20000,"maxPayload":..}
client  "40{\"token\":<jwt>}"          -> socket.io CONNECT (auth)
server  "40{\"sid\":..}"               -> socket.io CONNECT ACK
client  "42[\"join_room\",{...}]"      -> socket.io EVENT
server  "42[\"mirror_state\",{...}]"   -> socket.io EVENT   (relay of host_state)
server  "2"                            -> Engine.IO PING   -> client answers "3"
server  "1" / "44{...}"                -> Engine.IO CLOSE / socket.io CONNECT_ERROR
```

The EVENT payload starts at **offset 1** of `rest` (the `2` is the socket.io
EVENT type byte). Reference: `socket.io-parser` `build/esm/index.js
decodeString` reads it with `str.substr(1)`; the C# must use
`rest.Substring(1)`.

## Run

```sh
node harness.mjs            # default: runs BOTH clients; green = FIXED, red = LEGACY
node harness.mjs --legacy   # same test, header labels the primary as legacy
```

`harness.mjs` needs no build step or local install — it resolves `ws` and
`socket.io-client` from the repo's existing `node_modules` (see the
`createRequire` calls at the top). Requires the `.env` at `src/server/.env` to
have `TOKEN_REGISTRATION_SECRET` set (the dev ENH-07 path).

### Pass criteria

Exit code `0` iff all of the following hold:

- **GREEN** — the FIXED client connects, joins, receives ≥10 `mirror_state`
  events, its parse succeeds (parsed == raw frames seen), and it is still
  connected at time `T = firstMirror + pingInterval + pingTimeout + 15 s`.
- **B1** — the LEGACY client (which sends the `40`) is **closed by the server**
  by time `T`.
- **B2** — the LEGACY client's `mirror_state` frames **arrived on the wire**
  (`rawMirrorFrames > 0`) yet its shipped parse decoded **zero** of them.

If B1 ever reports that the LEGACY client *survived* (the server tolerated the
`40`), the harness says so and still fixes the C# to match the reference client
— correctness by conformance, not just liveness.

## Files

- `harness.mjs` — the tool (no dependencies beyond the repo's `node_modules`).
- `README.md` — this file.
