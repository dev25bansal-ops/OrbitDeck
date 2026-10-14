# OrbitDeck SRD mock host

A **headless, scripted mock host** for the OrbitDeck Sony Spatial Reality
Display viewer. It plays the *host-console* role over the OrbitDeck gateway so
the Unity SRD viewer (`unity-srd-viewer/`) — a trainee seat — can be exercised
on the display **without the full web console running**.

```
┌─────────────────────┐        socket.io / mirror_state        ┌──────────────────────┐
│ mock-host.mjs       │  ── 10 Hz host_state ──► server ──►    │ Unity SRD viewer     │
│ (instructor seat,   │        relayed to the room             │ (trainee seat,       │
│  scripted twin)     │                                        │  renders RdwState)   │
└─────────────────────┘                                        └──────────────────────┘
```

What the tool does, in order:

1. **Mints an instructor token** — `POST /api/auth/token` with
   `{role:'instructor', operatorId, registrationSecret}`. The
   `TOKEN_REGISTRATION_SECRET` is read by the tool itself from
   `src/server/.env` (dotenv-style parse; the value is never printed).
2. **Joins (or creates) the room** — default is join-first; on
   `ROOM_NOT_FOUND` it creates the room via `POST /api/rooms` with a freshly
   minted instructor token (`SCN-ADCS-01` / `pixxel-firefly-01` — the server
   defaults). `--create-room` creates up front.
3. **Claims the host seat** — the server claims it automatically on the first
   `host_state` (server.ts, S1 M-4 claim-on-first-mirror). The mock is an
   instructor seat, which the role gate allows (instructor/trainee may host).
4. **Streams `host_state` at 10 Hz** (`setInterval` 100 ms) — the server
   relays it to every *other* member of the room as
   `mirror_state {state, alarms, missionTimeSeconds, from, ts}`.

## Running it

Prereqs:

- The OrbitDeck server is running (`npm run dev` in `src/server`, or however
  your deployment starts it) and reachable.
- `TOKEN_REGISTRATION_SECRET` is set in `src/server/.env` (it is on this dev
  box; the server refuses privileged mints without it — S-01 fail-closed).
- Node 18+ (uses global `fetch`). No `npm install` needed — see portability
  note below.

```sh
cd tools/srd-mock-host

# Basic: join (or auto-create) room "srd-demo" on the local dev server,
# run the demo fault script forever.
node mock-host.mjs

# Explicit:
node mock-host.mjs --server http://192.168.1.10:4000 --room srd-demo \
  --create-room --script demo --duration 600
```

Flags:

| Flag | Default | Meaning |
| --- | --- | --- |
| `--server <url>` | `http://localhost:4000` | OrbitDeck server base URL |
| `--room <id>` | `srd-demo` | room id (`^[a-zA-Z0-9-_]+$`) |
| `--create-room` | off | create the room up front instead of join-first |
| `--duration <s>` | `0` | stop after N seconds (0 = run forever) |
| `--script <name>` | `demo` | `demo` / `nominal` / `selftest` |
| `--fault-interval <s>` | `45` | seconds between faults |
| `--operator <id>` | `SRD-MOCK-HOST` | instructor operatorId (mints that identity) |

Output: a status line every 5 s with mission time, the active fault,
measured stream rate, KB/s, live alarm count, and global health.
`Ctrl-C` (SIGINT) prints a clean-disconnect line, disconnects the socket, and
exits 0. `--duration N` does the same automatically.

The room name must be unique per host role: if the **web console** is already
hosting room `srd-demo`, the mock gets `ROOM_HAS_INSTRUCTOR` on join (the
console holds the instructor seat) and exits with a message. Pick another
`--room` — the Unity viewer's `roomId` just has to match whichever room the
mock is streaming.

## Pairing with the Unity SRD viewer

The viewer (`unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdConnection.cs`) is a
raw trainee seat: it mints an anonymous trainee token, opens the Engine.IO
websocket, emits `join_room`, and renders every `mirror_state` it receives.
To pair it with the mock:

- `SrdViewerBootstrap` / `SrdConnectionConfig.serverBaseUrl` must be the same
  server the mock points at (e.g. `http://<display-host>:4000`).
- `SrdConnectionConfig.roomId` must be the same room the mock streams
  (default `srd-demo`).
- The mock must be running **before** the viewer joins — a trainee cannot
  join an instructor-less room (`NO_INSTRUCTOR` gate). Once both are in the
  room, the viewer receives the 10 Hz mirror stream and the fault-tinting
  pipeline lights up on its own.

Both sides connect to the same server, so the display host only needs to run
one server + this mock; the web console is not required.

## Rate budget

The server rate-limits `host_state` at **130 events / 10 s per socket**
(server.ts `hostStateRateLimiter`). 10 Hz = 100 events / 10 s, so the mock
sits at ~77% of the budget with headroom for retransmit jitter. Measured
through the relay in the self-test: ~9.1 Hz received (the ~0.9 Hz deficit is
normal `setInterval` drift + relay latency on a busy dev box — it does not
accumulate because the mission clock is the host's own).

State size: the streamed `state` serialises to ~3.5 KB, far under the
server's 256 KB / 256-key structural caps (`HostStateSchema`).

## The scenarios

All scenarios stream the exact field names the viewer's C# mirror
(`OrbitDeckState.cs`) reads — the server does no field-name validation, so
the mock emits the lean shape the display wants, with nominal values taken
from the real twin's seeds (`src/web/src/sim/physicsEngine.ts`,
`getInitialNominalState`, `pixxel-firefly-01`: 520 km SSO, 97.4°, 95.2 min,
7.61 km/s).

### `demo` (default)

Nominal orbit drift with a 5 s healthy lead-in, then a **fault rotation every
45 s**: each fault runs 8 s active + 10 s recovery tail (the engine's own
`RECOVERY_TAIL_DURATION_SEC`), then the next fault:

1. **RW2_BEARING_DEGRADATION** — RW-2 friction ramps (engine's 0.0015/s
   authored rate, compressed into the 8 s window), current 0.38 → ~2.9 A,
   temperature 24.1 → ~72 C, speed sheds past friction 0.03; status
   `nominal → warning (>0.55 A) → critical (>0.85 A or >45 C) → recovering →
   nominal`. Pushes the engine's own `adcs_rw2_warn` (warning) and
   `adcs_rw2_critical` (critical) alarms, cleared on recovery. The wheel-bay
   thermal node follows the wheel temperature.
2. **STAR_TRACKER_LOCK_LOSS** — ST-1 `locked=false`, `trackedStars` 18 → 1,
   `validRate=false`, `status=critical`, yaw drifts +0.08°/s (engine
   behaviour); recovery approaches stars back to 18 and re-locks.
3. **PROPULSION_OVERPRESSURE** — tank pressure 16.5 → ~23 bar (warning tier
   at >21.0 bar — the FOD rulebook authors no critical tier), chamber temp
   climbs, a scripted `PROPULSION_PURGE_VALVE` step (−1.5 bar, valve opens
   briefly) cuts the ramp, then decay back to 16.5. The PROPULSION thermal
   node follows chamber temperature.
4. **BATTERY_CELL2_THERMAL_RUNAWAY** — cell-2 temperature 21.8 → 38 C
   (warning tier at >35 C; the engine's emergency conjunction — >45 C *and*
   low voltage — is not reached), voltage sags ~3%; recovery cools to the
   engine's 24.5 C target. The BAT thermal node and battery-level status
   follow.

`globalHealth` drops by the engine's own penalties (35/25/20/20) while a
fault is faulted, and `activeAlarmsCount` tracks the live alarm list.
Alarm items use the exact `AlarmItem` shape (same ids, titles, severities,
message text, and `suggestedAction`s the engine pushes) and are cleared by
flipping `cleared: true` on recovery.

### `nominal`

No faults at all — a clean-baseline display test (healthy twin, orbit drift,
sun-tracking panels, RF jitter, occasional eclipse).

### `selftest`

The self-test profile: 1 s lead-in, 2 s active + 2 s recovery per fault,
faults every 3 s — a 12 s run covers full fault→recovery→alarm-clear cycles.
Used by `self-test.mjs`; not intended for display bring-up.

## Self-test

`node self-test.mjs` — deterministic end-to-end check, exit 0 on PASS:

1. starts a **throwaway server on PORT 4012** (`tsx src/server.ts` child,
   `PORT` + `ORBITDECK_DATA_DIR` overrides so the real `data/` dir and
   credentials are untouched; scratch under `D:/OrbitDeck/.tmp-srdmock/`,
   gitignored; the sibling `tools/srd-protocol-check` harness owns 4011 and
   is left alone),
2. starts the mock host (`--script selftest --fault-interval 3 --duration 12`),
3. connects a **raw trainee socket** (anonymous trainee token mint,
   `join_room` with bounded retry while the mock seats itself), and
4. asserts:
   - mirror count ≥ 90 and measured rate 8.5–11.5 Hz (10 Hz stream, drift
     caught),
   - ≥ 1 alarm appears (`cleared=false`) and is later seen `cleared=true`,
   - the `state` carries the exact field names `OrbitDeckState.cs` reads —
     19 top-level `RdwState` keys plus nested `RdwWheel`/`RdwStarTracker`/
     `RdwPropulsion`/`RdwBattery`/`RdwRf`/`RdwThermalNode`/`RdwSolarArray`
     keys, the `RdwMirrorState` envelope, and the `RdwAlarm` shape,
   - `missionTimeSeconds` is monotonic non-decreasing across the stream
     (envelope **and** `state`),
   - the mock host exits 0 on `--duration`.

On FAIL the scratch dir (server + host logs) is kept at
`D:/OrbitDeck/.tmp-srdmock/` for inspection.

## Portability note (for the coordinator)

`socket.io-client` is **not** installed in this tool's own `node_modules`
(per task constraint: no `npm install` into the tool). `mock-host.mjs`
loads it via `createRequire()` from `src/web/node_modules/socket.io-client`
(falling back to `src/server/node_modules/socket.io-client`) — so the repo
must be checked out with the web app's dependencies installed. To make the
tool self-contained, give `tools/srd-mock-host/` its own `package.json` with
`socket.io-client` as a dependency and swap `loadSocketIoClient()` for a
plain `import { io } from 'socket.io-client'`.

The same is true of the self-test's server child: it invokes
`src/server/node_modules/tsx` directly, so `src/server` must have its
dependencies installed.

## Honest limits

- **This is a scripted synthetic host for display bring-up.** The stream is a
  parametric orbit + authored fault trajectories that *look like* the real
  twin (same nominal seeds, same threshold values, same alarm texts, same
  recovery-tail math) but are **not** the physics engine. It does not model
  the instructor's fault injections, telecommands, FDIR, or the live TLE/
  SGP4 propagation — a trainee seat in this room cannot meaningfully
  uplink commands (`telecommand_executed` will broadcast — the mock *is* a
  live host seat — but the mock ignores `host_command` events entirely, so
  any command "executes" nowhere).
- **The real web console remains the source of truth** for the real twin.
  When both a web console and this mock target the same room, the first one
  to stream claims the host seat (S1 M-4); the second gets `HOST_TAKEN`.
- **Fault ramps are time-compressed** versus the engine's authored rates
  (the engine's RW-2 friction ramp takes ~49 s at default intensity; the
  demo plays it in 8 s). Thresholds, end values, alarm identities and
  recovery-target values are the engine's; only the clock is faster.
- **`recovering` status**: the mock uses the `recovering` ComponentStatus
  during recovery tails; the engine itself snaps components back to
  `nominal` at tail end (its `status` field stays `warning`/`critical`
  during the tail). The C# tint pipeline handles `recovering` (it's in the
  documented status set), so the display shows a distinct recovering state.
- **`battery.cells` is streamed but not rendered** by the current viewer
  (the C# `RdwBattery` has no `cells` array); it is included because the web
  twin streams it and it costs ~200 bytes of the 256 KB budget.
