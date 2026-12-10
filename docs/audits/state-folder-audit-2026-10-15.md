# `src/web/src/state/` — Issues, Enhancements & Verification Strategy

**Target folder:** `src/web/src/state/` (8 source files, ~4,583 LOC)
**Audit basis:** full read of `twinStore.ts` (1,113 LOC), `twinStoreHooks.ts` (509), `windowManager.ts` (1,239), `trendRecorder.ts` (607), `missionClock.ts` (506), `pollSequencer.ts` (372), `telemetryStore.ts` (384), `modalStore.ts` (73), plus the 15-file / 379-test suite in the folder and the server-side RBAC counterpart in `src/server/src/server.ts`.
**Date:** 2026-10-15

This folder is the client's entire state tier: one hand-rolled module-singleton store per concern, all following the same listener/version/signature pattern, plus two zustand stores. The engineering discipline here is unusually high — D-29 subscription tokens and D-50 per-subscriber error isolation are applied consistently, the honesty contract (absent data reads NO DATA, never a plausible seed) is honoured in several places, and a previous audit's fixes are documented at the exact line they fixed. The findings below are therefore not "this code is sloppy"; they are the residual risk in a folder that is otherwise well-built, plus two places where the documentation's confidence outruns what the code can actually guarantee.

Severity = business impact × risk. Effort is engineering time for one developer familiar with the codebase.

---

## PART 1 — Issues & Required Fixes

### ST-01 · `activeFaultLedger` cannot reflect a fault injected on a *follower* seat — the class doc's "cannot drift" claim is false
**Category:** Software bug (correctness / evidence chain)
**Severity:** High
**Priority:** P1
**Effort:** 4–6 hours
**Dependencies:** ST-02 (both are mirror-ingestion paths)

**Reproduction / evidence:** the ledger's class doc at `twinStore.ts:138-148` states: *"Because every mutation funnels through `injectFault` / `clearAllFaults` — the same functions the room-RBAC gate calls AFTER it has authorised the intent — this ledger is an exact record of authorised faults and cannot drift from what was actually applied."*

That holds for the **host** seat. It does not hold for a **follower** seat, and the follower path is real:

1. `onMirrorState` (`twinStore.ts:264-273`) feeds `ingestSnapshot(state, alarms)` — the host's full `SatelliteState`, which carries the fault's *telemetry consequences* (RW-2 current, cell-2 temperature) but **not** the fault identity, because `activeFaults` is private on the engine and deliberately excluded from `SatelliteState` (`twinStore.ts:124-133` says so explicitly).
2. `onRemoteEffect` (`twinStore.ts:335-370`) is the only writer of the ledger on a follower — and only on the **non-hosting** branch (`:336` `if (!this.hosting)`), where it journals the event but deliberately does **not** call `injectFault` (it `return`s at `:356`). So a follower journals the fault into the mission journal but leaves the ledger empty.

The result: on a follower seat, `twinStore.twin.getActiveFaults()` returns `[]` while the twin on screen is faulted and the journal names the fault. The store's own doc for `getActiveFaults` (`:126-133`) says it exists because *"a trainee's inject left the list empty"* was untestable — the RBAC test that motivated the accessor now has a second, opposite way to produce an empty list, and nothing distinguishes them.

**Expected:** `getActiveFaults()` reports the faults the *rendered twin* is actually under, or the accessor is documented as host-only.
**Actual:** on a follower seat it reports an empty list for a faulted twin. The class doc asserts an invariant the code does not maintain on one of the two multiplayer paths.

**Measurable impact:** the two consumers of the fault list are (a) the room RBAC tests and (b) any instructor-panel read of active faults. A follower seat's instructor panel reads a clean spacecraft during an active fault drill. This is not a data-integrity bug in the physics — the mirror stream is the authority for what renders — but it is a correctness bug in the *state surface*, and the doc makes it worse by claiming the opposite.

**Fix (two parts):** (1) correct the class doc to state the ledger is authoritative on the **host** seat only; (2) on the follower branch of `onRemoteEffect` (`:343-355`), also seed the ledger from the effect (`this.activeFaultLedger.set(fault, intensity)`) so the accessor matches the twin the operator is looking at. `clear` effects must clear it. Note this makes the ledger a *mirror of the journal*, not of the engine — say so, because it changes what a test may assert.

---

### ST-02 · Late-joining seat recovery is still half-wired, and the store-side half is a silent lie
**Category:** Architectural (known defect, unfixed)
**Severity:** High
**Priority:** P1
**Effort:** 1–2 days (needs a product decision, not just code)
**Dependencies:** ST-01

**Reproduction / evidence:** `socketService.ts:367-382` documents the defect precisely: *"`activeFaults` is forwarded here and spread into the session payload, but its ONLY consumer is `MultiplayerRoomModal.tsx:511`, which renders it as a text label… Nothing applies it to the twin or journal — twinStore.activeFaultLedger is written only by injectFault… So a seat joining late gets the fault LIST, not the fault STATE: the spacecraft looks nominal while the modal names the fault in passing. Recovery regressed from 'fault applied' to 'fault named'."*

The store-side half is exactly as described: `twinStore` subscribes to `onMirrorState`, `onHostCommand`, `onRemoteEffect`, `onRoomError`, `onRoomConnectionChange` (`twinStore.ts:258-386`) — **there is no `onSessionState` subscription at all**. Grep for `onSessionState` in `twinStore.ts` returns nothing.

The stated reason for not fixing (`socketService.ts:377-380`) is sound and worth preserving: a follower cannot reconstruct the physics state the host built up without an owner decision on replay-vs-reinject.

**Expected:** either a late joiner's twin reflects the active faults, or the UI never implies it does.
**Actual:** the modal prints "active faults: RW2_BEARING_DEGRADATION" next to a nominal-looking spacecraft. That is the worst of both worlds — the operator is *told* the state and *shown* a contradiction, with no indication which is wrong.

**Measurable impact:** every late-joining seat in a multiplayer drill. For a rehearsal trainer whose product is a shared, consistent view of a fault, two seats disagreeing about whether a fault exists undermines the exercise. It is also the direct cause of ST-01's follower-path ledger divergence.

**Fix:** this needs the owner decision `socketService.ts:378` names. The cheap honest option is to *suppress the misleading label* until a mirror frame arrives — a follower's fault state is whatever the last mirror frame shows, and the session's fault list should not be rendered as a twin-state claim. The complete option is a host-authoritative `fault_state` message the follower applies by re-injecting each fault at the recorded intensity (the journal already carries `atMissionTimeSeconds`, so the ramp phase is recoverable). Do not do the second without ST-01's corrected doc in place first.

---

### ST-03 · The client RBAC gate is a third copy that can drift from the server's, and its test asserts the gap
**Category:** Security (authority duplication)
**Severity:** High
**Priority:** P1
**Effort:** 1 day
**Dependencies:** none

**Reproduction / evidence:** three gates implement the same matrix:

- **Server, `command` intents:** `authorizeCommandAction` at `server.ts:1413-1453` — `inject`/`clear` → instructor only; `command` → instructor, **plus** a vocabulary gate requiring the name to be in `FLIGHT_COMMANDS` (added W59/ISS-26 at `:1443`), plus trainee must be in `TRAINEE_ALLOWED_CMDS`.
- **Server, relay:** the *same function* is called for the `host_command` relay (`server.ts:4011`), so both server paths agree by construction. Good.
- **Client:** `twinStore.ts:289-302`. Instructor passes all; trainee passes only `TRAINEE_ALLOWED_COMMANDS`; anything else fail-closes. **There is no `FLIGHT_COMMANDS` vocabulary check on the client.**

The client test suite pins this asymmetry as intentional — `twinStore.commandVocabulary.test.ts:116` is literally titled *"FORWARDS an unrecognised (non-empty) command name — no allowlist at this layer"*, and `:159` *"a TRAINEE seat IS vocabulary-gated — the allowlist exists, just not on the instructor path"*.

**Expected:** the "defense-in-depth" claim in the code comment (`twinStore.ts:281-285`: *"a compromised or stale relay must never mutate the twin either"*) is backed by a gate as strong as the server's.
**Actual:** an instructor-role intent naming a command that is not a flight command passes the client gate and reaches `executeCommand` (`:325`). The server would have rejected it at `server.ts:1443`. So the client gate is *strictly weaker* than the authority it is supposedly backing up — the vocabulary half of the server's gate has no client counterpart.

**Measurable impact:** not exploitable today — the server rejects the intent before it is ever relayed, and the engine's default branch no-ops unknown commands. But the entire justification for the client copy is "a compromised or stale relay must never mutate the twin either." A relay that is compromised in the *payload* sense (not the auth sense) is exactly the threat the copy exists for, and against that threat the client gate is missing the check the server added in response to a real finding (ISS-26).

**Fix:** import `FLIGHT_COMMANDS` alongside `TRAINEE_ALLOWED_COMMANDS` at `twinStore.ts:63` and add the same `!(FLIGHT_COMMANDS as readonly string[]).includes(name)` refusal the server applies at `:1443`. Then update `twinStore.commandVocabulary.test.ts:116` — the test currently *asserts the vulnerability*, so it must change with the fix. That test's title is the clearest evidence in the repo that the two copies have already drifted once.

---

### ST-04 · Branching silently degrades when the fork falls outside the retained window — and the journal cap makes this routine
**Category:** Software bug (correctness of a headline feature)
**Severity:** High
**Priority:** P1
**Effort:** 6–8 hours
**Dependencies:** none

**Reproduction / evidence:** two independent caps bound the branch inputs:

- `HISTORY_CAP = 120` (`twinStore.ts:73`) = **2 minutes** of 1 Hz history. The doc at `:74-76` says *"branching accuracy degrades only for forks older than the retained window"* — an honest statement, but it describes a 2-minute window.
- `MISSION_EVENTS_CAP = 5000` (`twinStore.ts:77`) = *"5k events ≈ a multi-hour session of fault drills."*

The debrief's fork-frame picker handles the history case well: `MissionDebriefModal.tsx:130-135` detects `initialForkTimeSec < history[0].timeSec` and toasts *"Fork frame T+X s has scrolled out of the retained history window — starting from the oldest retained frame."* That is the honesty contract applied correctly.

**The journal case has no equivalent.** `runCounterfactual` receives `baselineEvents: events` (`MissionDebriefModal.tsx:266`) — the whole journal — and `reconstructCheckpoint` (`branchSimulator.ts:146-173`) replays every event with `atMissionTimeSeconds < forkT` into the fork checkpoint. If the journal has evicted the inject that the fork frame's telemetry still reflects (a fault injected 3 minutes ago; journal capped; history window only 2 minutes), the reconstructed checkpoint has **no fault** while the fork frame's `state` has the degraded RW-2 current, cell-2 temperature and health baked in. The branch then simulates forward from a physically inconsistent seed.

**Expected:** a fork whose pre-history injects have been evicted is either refused or labelled as approximate.
**Actual:** it runs and produces a confident verdict (`branchSimulator.ts:317-341` builds a human-readable `verdict` string) derived from a seed that contradicts its own starting frame.

**Measurable impact:** `HISTORY_CAP = 120` means the fork picker can only ever reach frames from the last 2 minutes. A fork is only *possible* within that window. But the events that built that window's state are unbounded in age — a fault injected at T+10 s is still ramping at T+130 s and is well inside the 2-minute window, and its journal entry is only 1 of the 5000. The realistic failure is a long drill (many commands → the 5000 cap) where an early inject has been evicted but its physics is still on screen. The verdict then reads *"peak RW-2 current X A vs Y A baseline"* where the baseline is wrong.

**Fix:** `reconstructCheckpoint` should return (or the caller should check) whether any event was evicted below the journal's oldest retained `atMissionTimeSeconds`, and the debrief should refuse the run with the same honesty the history-window toast already demonstrates: *"the fault that produced this frame's telemetry is no longer in the retained journal — the baseline cannot be reconstructed."* The cheapest correct version: refuse when `forkT - oldestEventT > HISTORY_CAP`, i.e. when the window the state was built over exceeds the window the journal can describe.

---

### ST-05 · `getMissionEventJournal()` copies 5,000 events on every read, on a 1 Hz polling path
**Category:** Performance
**Severity:** Medium
**Priority:** P2
**Effort:** 2 hours
**Dependencies:** none

**Reproduction / evidence:** `twinStore.ts:675` — `getMissionEventJournal = (): readonly MissionEvent[] => [...this.missionEvents]`. The doc at `:659-673` justifies the copy (correctly — the old code handed out the live private array, and `readonly` is type-only) and states the cost: *"The cost is O(n) per read (n ≤ MISSION_EVENTS_CAP = 5000), on a path only the debrief polls at 1 Hz."*

That claim about the polling rate is what does not hold. `MissionDebriefModal.tsx:226` calls `setEvents(twinStore.getMissionEventJournal().slice())` inside an effect. Grepping the callers shows the `.slice()` at `:155` and `:226` — the modal already copies again. So the store's copy at `:675` is redundant with the caller's copy, and the modal's polling interval is driven by its own effect deps, not a documented 1 Hz.

**Expected:** one copy per read, not two.
**Actual:** two full array copies of up to 5,000 event objects (a shallow copy each, so the objects are shared — this is allocation, not deep-clone, but it is 5,000-element array allocation per poll tick).

**Measurable impact:** ~2 × 5,000-element array allocations per debrief poll. Small in absolute terms; the reason to fix it is that it is pure waste with a documented justification that misstates the caller's behaviour. The deeper issue: a shallow copy does **not** protect the event *objects* from mutation — a caller can still `journal[0].intensity = 99` and corrupt the store's record. The doc claims *"an immutable hand-out"* (`:673`); a shallow copy is not that.

**Fix:** drop the `.slice()` at the two `MissionDebriefModal.tsx` call sites and keep the store's copy, or invert it (store returns the array, modal copies). Then decide whether the objects need freezing — if the evidence chain is load-bearing enough that the AAR reads it, `Object.freeze` on each event at `journalEvent` time (`:637-657`) is the honest fix and costs one freeze per mutation, which is rare.

---

### ST-06 · `windowManager.deserialize` is fail-closed on *shape* but not on *semantics* — a hostile payload can strand windows
**Category:** Security (deserialization attack surface)
**Severity:** Medium
**Priority:** P2
**Effort:** 4 hours
**Dependencies:** none

**Reproduction / evidence:** the validator is genuinely thorough on structure. `isRect` (`windowManager.ts:741-750`) enforces finite numbers, positive size, and bounds (`MAX_WIN_W/H = 8192`, `MAX_WIN_ORIGIN = 20000` at `:737-739`). `isWindow` (`:762-773`) checks every field type. `deserialize` (`:781-822`) rejects duplicate ids (`:795`), lifts a stale `nextZ` (`:811-818`), and drops a `focusedId` that names no live window (`:816-817`). `deserializeV2` (`:839-863`) rejects a whole payload if **any** desk is malformed (`:855`).

What it does not check: `x`/`y` are bounded only by `|v| ≤ 20000`, and nothing requires a window to be *reachable*. A payload of `{x: 19999, y: 19999, w: 8192, h: 8192}` passes every check. The interactive `moveWindow` clamps so the title bar stays grabbable (`:311-327`, `MIN_TITLE_VISIBLE_PX = 60`, `TITLE_BAR_H = 36`), and `refitViewport` (`:613-635`) only re-fits windows that are `maximized` or exactly match a snap-zone rect — a free-floating window at `x: 19999` is deliberately left alone (`:609-610`: *"floating windows must never jump when the console resizes"*).

**Expected:** a loaded layout is usable, or rejected.
**Actual:** a valid-but-absurd payload loads successfully and produces a window the operator cannot see or grab, with no error and no recovery path except `clearStorage`. The attack is not remote (localStorage is same-origin), but the threat model the code itself names is *"a corrupt or hostile localStorage payload"* (`:731`) — and hand-edited or extension-written localStorage is exactly that.

**Measurable impact:** one operator's console becomes unusable until they clear site data, with nothing in the UI explaining why. Low blast radius, but the failure is silent and unrecoverable, which is worse than a crash.

**Fix:** add a reachability check to `isRect`/`deserialize` — either reject, or clamp on load the way `clampRectOnLoad` (`:753-760`) already clamps size. Clamping is the better fit: it matches the existing WAVE-1 decision (*"a hostile or corrupt payload degrades to a usable minimum instead"*, `:802-804`). Note that clamping `x` requires knowing the viewport, which `deserialize` does not have — so the honest options are (a) reject out-of-viewport origins at load, or (b) have the store clamp on `loadFromStorage` after `setViewport`. (b) is correct and small.

---

### ST-07 · `trendRecorder`'s restart heuristic false-positives on a *shorter* history that is not a restart
**Category:** Software bug (data loss)
**Severity:** Medium
**Priority:** P2
**Effort:** 3 hours
**Dependencies:** none

**Reproduction / evidence:** `trendRecorder.ts:359` — `if (prevH !== null && h !== prevH && h.length < prevH.length)` → `clearRings()`. The doc at `:355-358` justifies it: *"the RELIABLE restart signal is the store replacing the history array with a SHORTER one (twinStore commits `history: []` on spacecraft/scenario restart; normal 1 Hz sliding at the 120-cap keeps the length constant, so this cannot false-positive on slides)."*

The premise is right about `twinStore`'s own commits — `handleSelectScenario` does `this.commit({ history: [] })` (`twinStore.ts:773`) and `handleSelectSpacecraft` does `this.commit({ alarms: [], history: [] })` (`:708`).

But `ingestSnapshot`'s feed is `twinStore.subscribe` (`trendRecorder.ts:590`), and the snapshot's `history` field is also replaced by two other writers that do **not** signify a restart:
- `overrideHistory = (history) => this.commit({ history })` (`twinStore.ts:855-857`) — documented as *"paused/replay tooling; no live caller"*, so currently safe.
- `handleSeek` (`twinStore.ts:931-938`) commits `state` but not `history`, so it is safe.

The live risk is the **first** case combined with the length rule: any future caller of `overrideHistory` with a shorter array silently destroys 30 minutes of trend data with no user action and no log. The heuristic is a shape-inference, not a signal.

**Expected:** rings clear on an actual mission restart.
**Actual:** rings clear whenever the history array reference changes *and* shrinks — a rule that is correct today only because exactly two code paths write `history`, both of which happen to be restarts. `noteMissionReset()` (`:553-555`) already exists as the explicit signal and is **not wired to anything** (grep confirms no production caller).

**Measurable impact:** zero today (no live `overrideHistory` caller). This is a latent trap, and the fix is already half-built — which is why it belongs in the catalog rather than being dismissed.

**Fix:** wire `twinStore.handleSelectScenario` / `handleSelectSpacecraft` to call `noteMissionReset()` and reduce the heuristic to a safety net, or keep the heuristic but log when it fires so a future data loss is diagnosable. One line in each of the two store methods plus the import.

---

### ST-08 · `subscribeThrottled` leaks a `setTimeout` per throttled subscriber and re-enters `notify` from a timer
**Category:** Software bug (resource / re-entrancy)
**Severity:** Medium
**Priority:** P2
**Effort:** 3 hours
**Dependencies:** none

**Reproduction / evidence:** `twinStore.ts:546-570`. The teardown (`:563-569`) does clear the pending timeout — so there is no *permanent* leak on unsubscribe. The defects are two others:

1. **The pending timer is cleared only by the returned teardown.** If a subscriber is removed by any other route (there is none today, but `notify` iterates `this.listeners` and D-50 isolation means a throwing subscriber is skipped, not removed), the timer fires and calls `listener(this.snap)` on a detached subscriber. Currently unreachable — the only removal path is the teardown handle.
2. **Re-entrancy:** the timer callback at `:557-559` calls `listener(this.snap)` *outside* the `commit`/`notify` cycle. If that listener synchronously triggers another store mutation (a plausible handler action), `commit` runs, `notify` runs, and the wrapped listener may schedule a *second* pending timer while the first is still conceptually in flight. The `pending === null` guard (`:552`) prevents multiple concurrent timers, but the ordering between the timer's own call and a commit's call is unspecified — the subscriber can receive the same snapshot twice, or receive a newer snapshot from `commit` and then an older one from the timer that was scheduled before it.

**Expected:** each throttled subscriber receives at most one call per `minIntervalMs`, in snapshot order.
**Actual:** a subscriber can receive snapshot N from a timer and snapshot N+1 from a commit, in either order, and can receive the same snapshot twice within one interval.

**Measurable impact:** the consumer is the coarse 4 Hz HUD surface. Out-of-order or duplicated frames on a HUD read as flicker. Low severity, but the code is the only place in the folder where a store notification escapes the synchronous fan-out, so it is the only re-entrancy hazard.

**Fix:** have the timer callback re-read `this.snap` and deliver only if `this.snap.version` is newer than the last delivered version, tracked on the wrapper. Cheap, and it makes the "at most one per interval" claim in the doc (`:545`: *"notify at most every `minIntervalMs`"*) actually true.

---

### ST-09 · `pollSequencer`'s `drawsCache` is cleared wholesale, not evicted — a determinism-relevant cache that forgets under load
**Category:** Code quality (technical debt)
**Severity:** Low
**Priority:** P3
**Effort:** 1 hour
**Dependencies:** none

**Reproduction / evidence:** `pollSequencer.ts:114` — `if (drawsCache.size >= DRAWS_CACHE_CAP) drawsCache.clear();`. `DRAWS_CACHE_CAP = 64` at `:97`. The comment says *"bounded memory"*, which it achieves.

The problem is the interaction with the module's central contract. `roundId` doubles as the mulberry32 **seed** (`:104`), and K1-17 (`:139-162`) documents that reset deliberately returns to `REPLAY_BASE_ROUND_ID = 0` so a reset replays the identical scripted timeline. With 64 cached `(roundId, count)` pairs and a wholesale clear, a session that runs more than 64 distinct (roundId, console-count) combinations evicts *all* of them — including the low roundIds a reset will replay. The recomputation is deterministic (same seed → same draws), so **correctness is unaffected**; this is purely a cache-policy wart.

**Expected:** bounded memory with the hot entries retained.
**Actual:** bounded memory with a cliff — the 65th distinct key discards 64.

**Fix:** evict the oldest entry (`drawsCache.keys().next().value`) instead of clearing, or size the cap generously. One line. Worth doing only because the file's whole value proposition is determinism and a reviewer should not have to reason about whether a cache clear can affect a replay.

---

### ST-10 · `telemetryStore` has no per-subscriber error isolation — the one fan-out in the folder that can be half-notified
**Category:** Software bug (silent failure)
**Severity:** Medium
**Priority:** P2
**Effort:** 2 hours
**Dependencies:** none

**Reproduction / evidence:** every hand-rolled store in the folder isolates its fan-out: `twinStore.notify` (`:586-594`), `missionClock.publish` (`:483-489`), `pollSequencer.apply` (`:361-367`), `windowManager.apply` (`:1228-1234`), and `trendRecorder.ingestSnapshot`'s loop (`:396`) — the last one without a try/catch, see ST-11.

`telemetryStore` is zustand, and zustand's vanilla `setState` walks listeners with no isolation. The file knows this and works around it at every call site: `telemetryStore.ts:257-347` sets `snapshotCommitted`/`failedMarked` flags *before* each write, wraps the recovery write in its own try/catch (`:338-344`), and documents the whole hazard at `:298-310`.

**What is still open:** the `_markLive` call at `:297` sits *after* `_setSnapshot` at `:288` and is covered by the outer catch, but if `_markLive` throws, the snapshot is committed and `feed.live` stays `false` — the operator sees fresh data labelled stale until the next poll. The `:338-344` guard only handles the `_markFailed` case, not `_markLive`.

**Expected:** a throwing subscriber cannot leave `snapshot` and `feed` describing different polls.
**Actual:** they can disagree for one poll interval (5 s), and the file's own analysis (`:322-328`) establishes that a false STALE is an operator-actionable lie.

**Measurable impact:** a 5-second window in which the HUD says the backend is down while fresh data is on screen. Rare (requires a throwing zustand subscriber), but the file has already done 90% of the work to prevent it.

**Fix:** wrap `_markLive` in the same best-effort try/catch as `_markFailed`, or combine the two writes into one `set` call so they land atomically — zustand's `setState` is a single assignment, so one `set({snapshot, feed})` cannot half-land. The second is cleaner and removes the flag dance.

---

### ST-11 · `trendRecorder` and `windowManager` differ on D-50: one fan-out has no try/catch at all
**Category:** Code quality (inconsistent guard)
**Severity:** Low
**Priority:** P3
**Effort:** 30 minutes
**Dependencies:** none

**Reproduction / evidence:** D-50 is documented as a folder-wide rule. `trendRecorder.ts:396` — `for (const sub of [...this.listeners]) sub.fn();` — no try/catch. Compare `windowManager.ts:1228-1234`, `missionClock.ts:483-489`, `pollSequencer.ts:361-367`, `twinStore.ts:587-593`, all of which wrap and log.

**Expected:** every fan-out isolates.
**Actual:** one throwing `useTrendRecorder` subscriber aborts the remaining trend subscribers for that frame — and because the throw propagates out of `ingestSnapshot`, which is called from `twinStore`'s own listener, it is caught by `twinStore.notify`'s isolation (`:590-592`) and logged as *"`[twinStore] snapshot listener failed`"* — misattributed to the wrong module, and it kills the rest of the *snapshot* fan-out for that tick too, since `notify`'s loop continues but the trend recorder's own remaining listeners never ran.

**Measurable impact:** a bug in one strip-chart component silently freezes the other strips and logs a confusing module name. Exactly the failure D-50 exists to prevent, present in one of six fan-outs.

**Fix:** wrap the loop at `:396` in the same try/catch/`console.error('[trendRecorder] subscriber failed', err)` shape.

---

## PART 2 — Enhancements & Modifications

### ENH-01 · Decompose `twinStore.ts` (1,113 LOC) along its five documented concerns
**Current state:** the file owns, in one class: the 10 Hz snapshot pipeline (ingest, ring buffer, 1 Hz history), the mission-event journal, scenario lifecycle (select / restart / custom-add / pack refresh), AAR generation and scoring, and multiplayer room integration (host relay, mirror ingestion, remote effects, RBAC). Its own header (`:1-28`) already enumerates the first two; the section banners at `:173`, `:179`, `:448`, `:631`, `:679`, `:953` mark the rest.

**Why it matters:** the multiplayer block alone (`:254-446`, ~190 lines) is a distinct concern with its own lifecycle, its own listener set, and its own failure modes — and it is the part with the two open High-severity defects (ST-01, ST-02). A reviewer auditing RBAC has to read past the ring buffer to reach it. The file is also the single import for 40+ components via `twinStoreHooks`, so the *public* surface must not change — this is an internal decomposition.

**Approach:** extract three modules behind the same singleton:
- `twinJournal.ts` — `missionEvents`, `missionEventSeq`, `journalEvent`, `getMissionEventJournal`, `MISSION_EVENTS_CAP`. Pure data structure plus a store reference for the mission clock.
- `twinRoom.ts` — `hosting`/`following`/`lastMirrorTimestampMs`, `bindRoomListeners`, `startHosting`/`stopHosting`/`startFollowing`/`stopFollowing`, `mirrorUnsub`. Takes the store's mutation surface as an injected interface (it already only calls `injectFault`/`clearAllFaults`/`executeCommand`/`journalEvent`/`ingestSnapshot`/`subscribe`), so it becomes testable without a twin.
- `aarScoring.ts` — `meanActiveWheelHealth`, `handleScenarioComplete`'s scoring block. Pure functions over `(lastState, activeScenario, timing, history, ringCount)`.

**Benefit:** `twinStore.ts` drops to ~600 LOC; the room module becomes unit-testable with a fake mutation surface, which is the direct enabler for ST-01/ST-02/ST-03 regression tests; the AAR scoring becomes testable without a running twin (the existing `twinStore.aarIntegrity.test.ts` currently has to construct the whole store).

**Trade-off:** a large diff on the file every other module depends on. Mitigated by the 379-test state suite — but note the suite currently exercises `twinStore` through its singleton, so the extraction must preserve construction order (the room listeners are bound in the constructor at `:251`).

**Effort:** 3–4 days.

### ENH-02 · Make the fault ledger a first-class, documented projection with an explicit host/follower split
**Current state:** `activeFaultLedger` (`twinStore.ts:149`) is written by `injectFault` (`:829`), cleared by `clearAllFaults` (`:836`), `handleSelectSpacecraft` (`:685`) and `handleSelectScenario` (`:770`), and read by `twin.getActiveFaults()` (`:229`). Its doc claims an invariant (ST-01) it does not hold on follower seats.

**Why it matters:** the fault list is the one piece of twin state the client cannot derive from a snapshot, which is why the mirror exists at all. That makes it the single most likely place for the two multiplayer paths to disagree — and the disagreement is invisible, because there is no second source to compare against on a follower.

**Approach:** model it as a projection with a declared source. On a host seat the source is the engine (authoritative). On a follower seat the source is the journal + mirror effects (derived). Encode that in the type — `getActiveFaults(seat?: 'host' | 'follower')` or a `faultSource` field on the snapshot — so a consumer knows which it is reading, and so ST-01's fix is a documented behaviour rather than an incidental one.

**Benefit:** the RBAC tests can assert the right thing on both paths; an instructor panel can label a follower's fault list as *derived* rather than presenting it as telemetry, which is the honesty contract applied to the fault surface.

**Trade-off:** widens the public surface of `twin` slightly. Contained — the only consumers are the instructor panel and the room tests.

**Effort:** 1 day, dependent on ST-01.

### ENH-03 · `HISTORY_CAP` and `MISSION_EVENTS_CAP` become session-configured, with the branch feasibility derived from them
**Current state:** `HISTORY_CAP = 120` and `MISSION_EVENTS_CAP = 5000` are module constants (`twinStore.ts:73,77`) with no relationship to each other and no consumer that reads them to decide what is possible.

**Why it matters:** ST-04 is fundamentally a *coupling* problem: the branch feature needs `journal span ≥ history span`, and nothing enforces or even expresses that. A 2-minute history window also caps the product's replay/debrief experience at 2 minutes, which for a multi-hour drill is a real limitation — the `trendRecorder` exists precisely because *"the twin's presentation history is capped at 120 frames (2 min @ 1 Hz), which is too short for eclipse-scale trend watching"* (`trendRecorder.ts:4-6`). The same complaint applies to forking.

**Approach:** derive the caps from one session-length setting, export them, and have the debrief compute and display the actual forkable window (`history[0].timeSec` → `history[last].timeSec`) plus the journal's oldest retained event time. The debrief already toasts the history case (ST-04); give it the journal case from the same source.

**Benefit:** the operator learns the real constraint before pressing FORK, instead of getting a confident wrong answer. Also makes the 2-minute ceiling a visible product decision rather than a buried constant — if the answer is "raise it to 600," the memory cost is 600 × `TelemetrySnapshot` (each holding a full `SatelliteState` reference, so the real cost is 600 object headers, not 600 clones — cheap).

**Trade-off:** raising `HISTORY_CAP` raises the memory held by `snap.history` and the per-commit copy cost at `twinStore.ts:515` (`history = [...history, snapshot]` is a full array copy per 1 Hz sample — at cap 600 that is a 600-element copy every second, still trivial).

**Effort:** 4 hours.

### ENH-04 · Consolidate the six hand-rolled stores onto one subscription core
**Current state:** `twinStore`, `missionClock`, `pollSequencer`, `windowManager` and `trendRecorder` each implement the same ~15 lines: a `Subscription` interface with a token, a `Set`, an idempotent unsubscribe closure, and a `for (const sub of [...set])` fan-out. The pattern is documented five times (`twinStore.ts:96-106`, `missionClock.ts:231-242`, `pollSequencer.ts:299-307`, `windowManager.ts:878-888`, `trendRecorder.ts:306-316`).

**Why it matters:** D-29 (token) and D-50 (isolation) are both folder-wide rules, and ST-11 exists because one of the five fan-outs missed D-50. Every new store is an opportunity to miss it again. The duplication is not the problem — the *unenforced* invariant is.

**Approach:** a tiny `createSubscriptionSet<T>()` returning `{ add(fn): () => void, notify(value: T, surface: string) }` with the token and the try/catch built in. Five call sites become one. Optionally, a test that asserts every exported store's fan-out isolates — which is the real win.

**Benefit:** D-50 becomes structural rather than conventional, closing ST-11's class permanently. Also removes ~75 lines of near-identical code.

**Trade-off:** touches every store in the folder; the win is small per-file. Justified mainly by the invariant enforcement, not the LOC.

**Effort:** 1 day.

---

## PART 3 — Advanced Features

### ADV-01 · Seat-consistent multiplayer state as a product guarantee
Today the host is the physics authority and followers render its mirror stream, but nothing *verifies* that a follower's view is consistent with the host's. ST-01 and ST-02 are both instances of the same missing guarantee: two seats in the same room can hold different beliefs about whether a fault exists, and neither can tell.

**Feature:** a seat-consistency protocol. The host includes a fault-state digest (type × intensity × mission-time anchor, hashed) in each `host_state` frame. A follower compares it against its own derived fault projection and, on mismatch, either re-syncs from the digest or raises a visible *"this seat's view diverged from the host at T+X"* banner with a re-sync action. The journal already carries everything needed for the re-sync (`atMissionTimeSeconds`, `faultType`, `intensity`).

**Value:** this is the difference between "multiplayer viewing" and "multiplayer training." An instructor running a fault drill with three trainee seats currently has no way to know that one seat never applied the fault. Making seat consistency a verified, visible property is a differentiator for a product whose whole premise is a shared rehearsal. It also converts ST-01 and ST-02 from bugs into features of a designed protocol.

**Effort:** 3–5 days. The digest is cheap; the design work is the re-sync semantics (replay vs re-inject), which is the same decision ST-02 needs.

### ADV-02 · Forkable history that outlives the 2-minute window
The counterfactual engine (`branchSimulator`) is a genuine differentiator: it reconstructs the fault state at any history frame and re-simulates. It is currently boxed in by `HISTORY_CAP = 120` — the operator can only fork the last 2 minutes of a drill.

**Feature:** persist history frames beyond the presentation cap into the same ring-buffer discipline `trendRecorder` already uses (pre-allocated `Float64Array`s, O(1) append, allocation-free). Keep the 120-frame *presentation* window for the replay bar, but let the debrief fork from a longer retained set — and label a frame as *"reconstructed from the journal"* when its full state is no longer retained but its events are.

**Value:** the product's headline analytical feature becomes usable on a realistic drill length instead of a demo length. The instructor can ask "what if the trainee had shed the load at T+8 min?" — which is the actual training question — instead of only "what if they had acted in the last 2 minutes."

**Effort:** 1 week. The physics reconstruction already works (`reconstructCheckpoint`); the work is retention, the frame picker UI, and the honesty labelling that ST-04 identifies as missing.

### ADV-03 · State-layer determinism gate
The physics engine has a golden-vector determinism test. The state layer has none — yet it is where non-determinism would silently enter a replay: the 1 Hz history sampling (`tickCounter % HISTORY_SAMPLE_EVERY_N_TICKS`), the ring buffer's eviction order, the journal's sequence numbering, and the branch reconstruction's event sort.

**Feature:** a CI gate that drives a fixed command/fault sequence through `twinStore`, exports the journal + a history digest + the ring buffer contents, and asserts a pinned hash. Run the same sequence through `branchSimulator` and pin the resulting series.

**Value:** the state layer is the substrate every replay, AAR and certificate claim rests on. Today a regression in history sampling or journal ordering would be caught only by whichever test happened to notice. A pinned hash catches all of them, and it makes the "reproducible and unedited" story (which ADV-01 in the sim audit proposes selling) actually true end-to-end.

**Effort:** 2–3 days. `missionClock.publish.test.ts` already demonstrates the shape for one store.

---

## PART 4 — New Additions

### NEW-01 · `stateAudit` invariant checker
**Addition:** a dev-only module that walks the live stores and asserts the folder's documented invariants: every fan-out isolates (D-50), every subscription token is idempotent (D-29), `snap.history.length ≤ HISTORY_CAP`, `missionEvents.length ≤ MISSION_EVENTS_CAP`, `ringBuffer.count ≤ capacity`, every published `missionClock` number is finite, no `TrendRing` exceeds `TREND_RING_CAP`. Exposed as a console command and as a test helper.

**Value:** five of the eleven findings in this catalog are invariant violations that no test currently checks. This makes the invariants executable instead of aspirational, and it is the cheapest possible guard against the next D-50 miss (ST-11).

**Effort:** 1–2 days.

### NEW-02 · Property-based state fuzzer
**Addition:** a `fast-check` suite that drives random-but-valid sequences through `twinStore`: random fault injects at random intensities, random commands, random scenario switches at random times, random seeks and live/pause toggles, random mirror frames (including malformed and foreign ones). Assert: no NaN in any published `SatelliteState` field, `history.length ≤ HISTORY_CAP`, journal `seq` strictly increasing, `version` strictly increasing, no listener receives a snapshot older than one it already saw, and the ring buffer never returns a non-finite value for a channel that was written.

**Value:** the folder's existing tests are meticulous about *specific* regressions (W59-x, K1-xx) and have no coverage for *combinations*. The mirror-ingestion path in particular takes **foreign, unvalidated** data (`twinStore.ts:264-273` casts `state as SatelliteState` with only a `try/catch` around the whole ingest) and nothing tests what a hostile or partial mirror frame does to the ring buffer, the history, or the journal.

**Effort:** 2–3 days.

### NEW-03 · Persisted-session resume
**Addition:** serialize `{ missionEvents, history, ringBuffer tail, aarRecord }` to `sessionStorage`/IndexedDB on an interval, and restore on reload — with the same fail-closed validation discipline `windowManager.deserialize` demonstrates (`windowManager.ts:781-822` is a good template).

**Value:** a multi-hour drill that loses the tab loses everything. For a training product, "the instructor's session survived a browser crash" is a basic expectation. The AAR and certificate are already the product's output; losing them to a reload is a support ticket.

**Effort:** 3–4 days. Note the interaction with ST-04: a restored session's journal may have evicted events, so the restore must record what it dropped and the debrief must honour it.

---

## PART 5 — Verification & Testing Strategy

### Current coverage (measured this session)

```
cd /d/OrbitDeck/src/web && npx vitest run src/state/
 Test Files  15 passed (15)
      Tests  379 passed (379)
   Duration  10.62s
```

15 files / 379 tests / 0 failures. Breakdown by file:

| Test file | Focus |
|---|---|
| `twinStore.staleRefs.test.ts` (814 lines) | W59-1..W59-E stale-reference class, fault-timer lifecycle, journal hand-out |
| `windowManager.test.ts` (1,805 lines) | pure ops, purity, serialize/deserialize, virtual desks, v2 persistence, D-29, D-40, W54-M8 |
| `missionClock.test.ts` + `.publish.test.ts` (734) | pure clock, actions, non-finite rejection at every action boundary, driver republish gate |
| `pollSequencer.test.ts` (471) | deterministic script, absolute deadlines, reset-replay contract (K1-17) |
| `trendRecorder.test.ts` (392) | ring buffer, `writes` counter (W59), windowed stats, D-29 |
| `telemetryStore.test.ts` + `.lane4.test.ts` (556) | feed state machine, stale escalation, per-feed freshness, memo invalidation |
| `twinStoreHooks.test.tsx` + `.stability.test.tsx` (1,066) | NEW-TSH-1 getSnapshot purity, signature cache, N4 closure freshness, selector stability |
| `twinStore.boot.test.ts` (339) | K1-12 fire-and-forget pack refresh |
| `twinStore.aarIntegrity.test.ts` (175) | W59 NaN-not-fabricated ADCS integrity |
| `twinStore.commandVocabulary.test.ts` (204) | host_command vocabulary gap (see ST-03 — this test asserts the gap) |
| `snapshotStability.test.ts` (610) | cross-store snapshot identity stability, zero-sample frames, driver teardown |
| `modalStore.test.ts` (215) | flag map, fork preselect |

### What is well covered
- **Non-finite handling at state boundaries** — the strongest area. `missionClock.publish.test.ts` sweeps *"hostile input at EVERY action"* (`:274`) and asserts no snapshot carries a non-finite number. Every action boundary is individually pinned (`:198`, `:212`, `:229`, `:240`).
- **Determinism of the poll sequencer** — seeded PRNG, absolute deadlines, and the reset-replay contract are all pinned, including the deliberate `REPLAY_BASE_ROUND_ID` decision (K1-17).
- **The ring-buffer saturation class** — `trendRecorder.test.ts` covers the `writes` counter fix directly, including zero-sample frames in `snapshotStability.test.ts:352`.
- **`windowManager` deserialization** — genuinely thorough: garbage, legacy v1, stale `nextZ`, duplicate ids, dead `focusedId`, per-position keying, garbage under a position key. The best-tested file in the folder.
- **Selector/signature stability** — `useTwinSlice`'s cache purity, the N4 closure freshness, and frame coalescing all have dedicated suites.
- **Stale-reference class** — `twinStore.staleRefs.test.ts` is 814 lines of *positive controls* (each test proves the defect still fires when the guard is absent), which is the right shape.

### Gaps and how to close them

| Gap | Test to add | Priority |
|-----|-------------|----------|
| **Follower-seat ledger divergence** (ST-01) | Bind a mirror frame + a non-hosting `anomaly_triggered`, assert `getActiveFaults()` matches the fault the journal names | P1 |
| **Client RBAC missing the vocabulary gate** (ST-03) | Send an instructor-role `host_command` naming a non-flight command; assert the twin never receives it (test currently asserts the opposite) | P1 |
| **Fork outside the retained window** (ST-04) | Build a journal, evict past `MISSION_EVENTS_CAP`, fork inside `HISTORY_CAP`; assert the run is refused or labelled, not silently wrong | P1 |
| **Malformed/foreign mirror frames** | Fuzz `onMirrorState` with partial states, extra keys, non-finite values, wrong types; assert ring buffer records NaN (not a seed), history stays bounded, no throw escapes | P1 |
| **Half-notified store on a throwing subscriber** (ST-10) | Subscribe a throwing listener, drive a poll; assert `feed.live` and `snapshot.version` agree afterwards | P2 |
| **Trend restart heuristic false-positive** (ST-07) | Call `overrideHistory` with a shorter array; assert rings survive (or that the clear is logged) | P2 |
| **Out-of-viewport persisted layout** (ST-06) | `deserialize` a payload with `x: 19999`; assert the result is rejected or clamped, not loaded verbatim | P2 |
| **Throttled subscriber ordering** (ST-08) | Drive `subscribeThrottled` with a commit inside the listener; assert no duplicate and no out-of-order delivery | P2 |
| **`getMissionEventJournal` object mutability** (ST-05) | Mutate a returned event object; assert the store's journal is unaffected | P3 |
| **`drawsCache` eviction** (ST-09) | Run 65 distinct (roundId, count) pairs; assert roundId 1 still replays identically | P3 |
| **D-50 across every fan-out** (ST-11, NEW-01) | A single test that, for each exported store, subscribes a throwing listener first and a recording listener second, then asserts the second still fired | P2 |

### Gate integration
All of the above run in the existing web vitest job (the state suite takes ~11 s, so there is no CI cost concern). Two belong as **gates** rather than tests:

- **State determinism gate (ADV-03)** — a pinned-hash check over a fixed command sequence. Belongs in `.github/workflows/ci.yml` as a step in the web job, following the existing bundle-budget pattern: run the script, exit non-zero on hash mismatch, with the expected hash in a named constant beside the check so a deliberate change is a visible diff.
- **State invariant gate (NEW-01)** — runs the invariant checker over a scripted multi-hour-equivalent session (accelerated) and fails on any violation. This is what makes D-29/D-50 structural.

### Regression protocol (project convention, retained)
Every fix lands with a test that is RED before the fix and GREEN after, and the revert is verified. This is already the folder's practice — `twinStore.staleRefs.test.ts` and `snapshotStability.test.ts` both include explicit POSITIVE CONTROL cases proving the defect still reproduces without the guard. The new tests above should follow it, and ST-03 in particular must be mutation-verified because it changes a test that currently asserts the vulnerable behaviour.

---

## Execution Order

| Phase | Items | Rationale |
|-------|-------|-----------|
| **1 — Multiplayer correctness** | ST-01, ST-02 | Both are the same root cause (the follower seat has no fault-state projection). ST-01's doc correction is 1 hour and should land first so the code stops claiming an invariant it lacks. ST-02 needs the owner decision `socketService.ts:378` names — start that conversation now, it is the long pole. |
| **2 — Authority duplication** | ST-03, ST-11 | ST-03 closes a real (if currently unreachable) gap and forces a test to stop asserting the vulnerability. ST-11 is 30 minutes and closes the last D-50 hole. Both are small and both make the remaining work safer. |
| **3 — Feature honesty** | ST-04, ENH-03 | The branch feature can currently produce a confident wrong answer. ST-04 is the refusal/label; ENH-3 makes the real window visible so operators stop hitting it. Together they restore the honesty contract to the debrief. |
| **4 — Performance & deserialization** | ST-05, ST-06, ST-08 | Independent, small, no dependencies. ST-06's clamp needs the viewport, so it touches `loadFromStorage` — do it before NEW-03 reuses that path. |
| **5 — Latent traps & consistency** | ST-07, ST-09, ST-10 | All three are "correct today, wrong the moment something changes." Cheap. ST-07's fix (`noteMissionReset` wiring) is already half-built. |
| **6 — Structural** | ENH-04, ENH-02, NEW-01 | ENH-04 makes D-50 structural, which is what prevents the next ST-11. NEW-01 makes the invariants executable. ENH-2 depends on ST-01. |
| **7 — Test depth** | NEW-02, ADV-03, the P1 gap table rows | The fuzzer and the determinism gate are the safety net for everything after this line. The mirror-frame fuzzing in particular is the prerequisite for trusting any follower-side change. |
| **8 — Decomposition** | ENH-01 | Largest diff on the most-depended-on file. Do it with the suite green and the fuzzer in place. Unblocks unit-testing the room module directly, which is what ST-01/02/03 regression tests want. |
| **9 — Product features** | ADV-01, ADV-02, NEW-03 | Each is independently valuable and each needs a design decision beyond this audit. Order by customer feedback; ADV-01's re-sync semantics are the same decision ST-02 needs, so they should be taken together. |
