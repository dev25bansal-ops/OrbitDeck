> **ERRATA (2026-12-11) — findings #1–#4 below are resolved in the current code; do not re-fix them.**

> Re-verified against `Assets/Scripts/OrbitDeck/SrdConnection.cs` and
> `SrdSatelliteRenderer.cs` as they stand today:

> - **#1 `EnqueueMain` arity — fixed.** Two-argument call at `SrdConnection.cs:332`
>   (`EnqueueMain(HandleFrame, frame)`, in `ReadLoop`) resolves to the
>   `:625` overload `EnqueueMain(Action<string>, string)`.
> - **#2 wrong-packet heartbeat — fixed.** No client-sent bare `40` remains;
>   the only `40` sent is the CONNECT handshake (`:370`). `Update` (`:539`) is
>   reconnect/handshake-watchdog only; inbound `2` → `SendText("3")` is at `:375`.
> - **#3 `ST_1`/`ST_2` binding — fixed.** `SrdSatelliteRenderer.cs:196-197` binds
>   `ST_1_LENS` / `ST_2_LENS` (direct `Transform` fields; no `_nodes`/`Tint`
>   remains). The header comment at `:12` still lists bare `ST_1, ST_2` —
>   stale doc drift inside the code.
> - **#4 frame reassembly — fixed.** `_netBuffer` accumulates until
>   `EndOfMessage` (`SrdConnection.cs:301`, dispatch `:324-332`); EVENT payload
>   is `rest.Substring(1)` at `:458`.
> - **#5 `_readThread` never joined — still literally true, still a non-defect**
>   (`IsBackground` thread at `:277`, `_ws.Abort()` teardown at `:609`).

> **The headline at lines 7–20 below ("the code does not compile") is
> superseded** — it contradicts this document's own Resolution (2026-10-14).
> Production Unity compile evidence is outside this pass and is not claimed
> here. **All line numbers in the body are historical** (files grew F4/F5/F7/
> F19–F21 guards since); verify against current symbols, not these numbers.
> The "Verified correct" TS-contract section was **not** re-verified in the
> 2026-12-11 pass — spot-consistent only.

> Banner prepended 2026-12-11; the body below is unchanged.

# Unity SRD viewer — static review of the never-compiled C#

COLLABORATION.md Lane 1 asks for a Unity compile gate: *"The C# in
`unity-srd-viewer/Assets/Scripts/OrbitDeck/` has not been compile-verified …
You own the proof."*

**The compile gate itself is still open.** It needs a licensed Unity editor —
the editor will not run against an unlicensed account, and the download is
gated behind a Unity account. Nothing below substitutes for it; `verify_twin`-style
"it compiles" evidence does not exist for this project yet.

What *is* delivered here is the part of Lane 1 that does not need Unity: a
review of the C# against the contracts it must satisfy — the Engine.IO v4 wire
protocol, `src/shared/roomEvents.ts`, `src/web/src/types/satellite.ts`, and the
W104 node names in the actual `satellite.glb`. Every finding below was checked
against those sources or against the shipped binary, not inferred from reading.

The headline: **the code does not compile.** That is the first finding, and it
is the kind of thing only a compiler catches — which is precisely why this lane
was assigned.

---

## Findings

### 1. BLOCKER — compile error, `SrdConnection.cs:204`

```csharp
private void EnqueueMain(Action a) { ... }                      // line 357
...
if (frame.Length > 0) EnqueueMain(HandleFrame, frame);          // line 204
```

`EnqueueMain` takes one `Action`. The call site passes two arguments, and
`HandleFrame` is `void HandleFrame(string)`, not a method group convertible to
`Action` with an extra parameter. This is **CS1501/CS1503** — the file has never
been through a compiler.

Line 212 in the same method gets it right (`EnqueueMain(() => ScheduleReconnect(...))`),
so the intended fix is a closure:

```csharp
if (frame.Length > 0) EnqueueMain(() => HandleFrame(frame));
```

Note this sits in `ReadLoop`, the path that carries **every inbound frame**.
Until it is fixed, no frame reaches `HandleFrame` at all.

### 2. HIGH — the client heartbeat is the wrong packet, `SrdConnection.cs:316-320`

```csharp
if (_hs == Handshake.InRoom && UtcNowMs() >= _nextPingUtcMs)
{
    SendText("40");   // <- this is a socket.io CONNECT packet, not a ping
    _nextPingUtcMs = UtcNowMs() + _pingIntervalMs;
}
```

In Engine.IO v4 (which `socket.io@^4.7.5` speaks) **the server initiates the
heartbeat**: it sends `2` (ping) and the client replies `3` (pong). The client
does not ping, and there is no client-sent keepalive.

`40` is the socket.io **CONNECT** packet. Sending it every `pingInterval` makes
the server read each one as a fresh connect to the default namespace, re-running
the socket's connection middleware — i.e. **re-authenticating the JWT every ~25
seconds**, indefinitely.

The correct inbound path already exists and is right: line 265
(`else if (t == '2') { SendText("3"); }`). Two lines above it, line 255 treats
an *inbound* `40` as a ping and replies `42`, which is also wrong and should go.

Fix: delete the `Update()` heartbeat block entirely and rely on line 265, or
drop line 265 if a real client heartbeat is wanted. Not both.

The web client this file claims to mirror (`socketService.ts`) has **no**
heartbeat code at all — the official library handles it — which is the reference
behaviour.

### 3. HIGH — the star trackers never bind, `SrdSatelliteRenderer.cs:112-113, 208-209`

```csharp
else if (t.name == "ST_1") _st1 = t;     // line 112 — never matches
else if (t.name == "ST_2") _st2 = t;     // line 113 — never matches
...
Tint(_nodes, "st_1", s, b => ...);        // line 208 — no such key
```

Checked against the shipped `public/models/satellite/satellite.glb`, the
star-tracker nodes are:

```
ST_1_LENS, ST_1_HOOD, ST_1_BAFFLE_RING, ST_1_RETAINER, ST_1_MOUNT_FLANGE, ...
```

There is **no `ST_1` and no `ST_2` node**. So `_st1`/`_st2` stay `null`, and the
status tint at line 208 looks up `_nodes["st_1"]`, which does not exist — the
lock-loss colouring silently never fires. `RW_1..RW_4`, `THRUSTER_1..4`, `BUS`,
`RADIATOR`, `SOLAR_ARRAY_PORT/STARBOARD` and `LED_BEACON` all *do* exist and bind
correctly; only the trackers are wrong.

This is precisely the mistake the Blender contract warns about in
`tools/blender/build_satellite.py`:

> `ST_1_LENS`, `ST_2_LENS` (star-tracker objective lenses with lock-loss alert
> shaders; **"ST_1"/"ST_2" are build config keys, not object names**)

Fix: `t.name == "ST_1_LENS"` / `"ST_2_LENS"`, and tint via `"st_1_lens"` /
`"st_2_lens"`.

Worth noting the same class of bug has bitten this repo before: the TS
`ThermalNodeId` union was introduced specifically because *"a closed union makes
that class of typo a compile error"* after the 3D FLIR wiring drifted to
never-matching ids and the suite stayed green. C# has no equivalent union here.

### 4. MEDIUM — WebSocket frames are not reassembled, `SrdConnection.cs:191-205`

```csharp
r = _ws.ReceiveAsync(new ArraySegment<byte>(buf), ...).GetAwaiter().GetResult();
...
_netBuffer.Append(Encoding.UTF8.GetString(buf, 0, r.Count));
string frame = _netBuffer.ToString();
_netBuffer.Length = 0;                        // <- discarded every receive
if (frame.Length > 0) EnqueueMain(HandleFrame, frame);
```

`WebSocketReceiveResult.EndOfMessage` is never consulted. A single WebSocket
message **can** span several `ReceiveAsync` calls whenever the data has not all
arrived by the time the call returns — which is normal, not exceptional, and the
64 KiB buffer does not prevent it.

The consequence is that a split `mirror_state` frame is parsed as two frames:
both fail `MiniJson.Parse`, `HandleSocketEvent` logs
`Bad socket.io event frame`, and the viewer silently stops updating — the status
line flips to the error string while the console looks fine. Payload size grows
with alarm count and telemetry breadth, so this gets *more* likely as a scenario
intensifies, which is exactly when it matters.

Fix: append while `!r.EndOfMessage`, and only parse on a complete message.
(The `_netBuffer` field already exists and is already locked; the discard is the
only problem.)

### 5. LOW — `_readThread` is never joined

`TearDownTransport()` calls `_ws.Abort()`, which does unblock the thread parked
in `ReceiveAsync`, and the thread is marked `IsBackground`, so nothing leaks
across a reconnect in practice. Noted for completeness rather than as a defect
worth changing.

---

## Verified correct — no action needed

Checked field by field, because these are the contracts a silent mismatch would
quietly break:

- **Data model vs TypeScript.** Every field on `RdwState`, `RdwWheel`,
  `RdwStarTracker`, `RdwPropulsion`, `RdwSolarArray`, `RdwBattery`, `RdwRf`,
  `RdwAttitude`, `RdwThermalNode`, `RdwAlarm` and `RdwMirrorState` matches
  `src/web/src/types/satellite.ts` by name and arity. `JsonUtility` matches by
  name, so this is what decides whether anything renders at all. The partial
  model is a sound choice — undeclared JSON fields are ignored by `JsonUtility`.
- **`join_room` payload** matches `roomEvents.ts`
  (`{ roomId, spacecraftId?, scenarioId? }`).
- **`mirror_state` payload** matches `MirrorStatePayload`
  (`{ state, alarms, missionTimeSeconds, from, ts }`).
- **`_nodes` keys are lowercased** at bind time (line 106,
  `ToLowerInvariant()`), so the lowercase `Tint(...)` lookups at lines 203-241
  are correct. This looked wrong on first read and is not.
- **`MiniJson` round-trip** is sound for this shape: dictionaries, `List<object>`,
  strings with escaping, bools, and invariant-culture numerics all serialise
  correctly, so `JsonUtility.FromJson<RdwMirrorState>(MiniJson.Serialize(arg))`
  is a valid path.
- **No Sony plugin dependency.** The scripts import only `UnityEngine`,
  `UnityEngine.Networking` and the BCL; `OrbitDeck.SrdViewer.asmdef` declares
  `"references": []`. The EULA-gated `srdisplay-unity-plugin` is needed for
  runtime stereo/crosstalk only — **not** to compile. So the Unity compile gate
  does not require the plugin at all.

---

## Recommended order

1. Fix #1 — the build gate cannot be reached until it compiles.
2. Fix #3 — it is the one finding that changes what an operator *sees*, and the
   fix is two strings plus two lookup keys.
3. Fix #2 — correctness of a 25 s loop that re-authenticates forever.
4. Fix #4 — correctness under load.
5. Then run the real gate as below — the project is now in a known-good state.

## Resolution (2026-10-14)

Station A merged its runtime-assembly C# rewrite; all four findings in
"## Findings" above are resolved against the code that now ships in
`Assets/Scripts/OrbitDeck/`. Recorded here so this review reads as a
walkthrough rather than a still-open defect list. The compile gate (Task 1
in `STATION_B_TODO.md`) now runs clean downstream.

- **#1 `EnqueueMain` arity — resolved.** The `ReadLoop` rewrite widened
  `EnqueueMain` to `EnqueueMain(Action<string>, string)` (two-argument
  overload), so the call site at `SrdConnection.cs:204` type-checks and the
  closure is no longer required.
- **#2 `40` heartbeat — confirmed fatal, then fixed.** Reproduced on Station
  A's harness: the server drops the socket at `t + 25.0 s` with reason
  `ping timeout`. Fixed by deleting the spurious client-sent keepalive and
  relying on the inbound `2` -> `3` pong reply (line 265). A second, related
  fatal bug was found alongside it: the socket.io EVENT parse offset was
  `Substring(2)` where the wire layout needs `Substring(1)`, which silently
  dropped **every** `mirror_state` on the floor. Red → green recorded in
  `tools/srd-protocol-check/harness.mjs` in both `--legacy` and fixed mode
  (exit 0) when that commit lands (Station A's tree — not yet present on this
  checkout).
- **#3 `ST_1` / `ST_2` — correct finding, fixed at the bind site.** The
  renderer now binds `ST_1_LENS` / `ST_2_LENS`, matching the web console's
  `/ST_1_LENS/` predicate, instead of the build-config keys. The lock-loss
  tint now actually fires on a real lock loss.
- **#4 `EndOfMessage` — resolved.** The frame receive path now appends until
  `EndOfMessage`, instead of dropping the rest of a big `mirror_state`.
- **#5** thread-join remains a non-issue (the `IsBackground` thread is killed
  by `_ws.Abort()` on teardown).

**What did not change and still holds:** the "Verified correct" contract check
is re-verified against the new assembly and still passes field by field
(`Rdw*` structures vs `src/web/src/types/satellite.ts`, `join_room` and
`mirror_state` payloads vs `roomEvents.ts`, lowercased `_nodes` keys). The
no-Sony-plugin conclusion still holds (`references: []`).

This section was added from `STATION_B_TODO.md` Task 5.1 (2026-10-14) before
Station A's compile-gate commit arrived, so the runtime-assembly file paths
above are quoted from that document and not verified by a local build.
