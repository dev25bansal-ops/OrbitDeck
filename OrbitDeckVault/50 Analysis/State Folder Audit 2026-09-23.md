---
tags: [audit, codebase-map, state]
---

# State Folder Audit 2026-09-23

Folder-owner audit of `src/web/src/state/` (8 modules, 4 colocated tests, plus the 6 related suites in `tests/unit/`): the module-singleton state layer of the satellite FDIR rehearsal platform, consumed via `useSyncExternalStore` and fed by a 10 Hz physics worker. Verified against current HEAD `52824ac` ("feat(w50): fix the five demo-blockers"). Read-only audit — twinStore.ts was read in full and no source file was edited (F1-frozen lead files respected). All file:line references verified at this commit; the state folder itself was last touched by w41–w44 (`98f3c2a`, `57a5ab2`, `df3f5e5`), so it is stable under HEAD.

## Folder profile

| Metric | Value |
|---|---|
| Source files / lines | 8 files — twinStore.ts 787, windowManager.ts 1129, trendRecorder.ts 472, missionClock.ts 403, pollSequencer.ts 334, twinStoreHooks.ts 385, modalStore.ts 73, telemetryStore.ts 100 |
| Colocated tests | missionClock.test.ts (425), pollSequencer.test.ts (402), trendRecorder.test.ts (250), windowManager.test.ts (1629) |
| Remote tests (tests/unit) | twinStore.test.ts (288), twinStoreHooks.test.ts (184), twinStoreRoom.test.ts (143), twinStoreTicker.test.tsx (93), f2RenderBacklog.test.ts (77), telemetryStore.test.ts (187) |
| Files over the 800-line hard ceiling | windowManager.ts (1129), windowManager.test.ts (1629) |
| e2e specs touching this layer | trend-recorder, strip-motion, wm-toggle, mcc-view, launch-sequencer-e2e, video-wall, campaign-runner, mission-timeline, fdir |
| Prior-audit claims re-verified | QL-07 stale-closure trap in `useTwinSlice` — FIXED (refs pattern, twinStoreHooks.ts:98–111); BUG-09 replay mutations back-dated to replayed frame — FIXED (`lastState` updated by every transport snapshot, twinStore.ts:369, comment 514–519); trendRecorder "7.8 MB/min GC churn" — FIXED (Float64Array rings, trendRecorder.ts:19–25, 120–166); "twinStore is six stores in one" — STILL TRUE (787 lines: tick ingest, ring buffer, journal, scenario lifecycle, AAR scoring, room mirroring); socket contract has no zod/PROTOCOL_VERSION — STILL TRUE (src/shared/roomEvents.ts is types-only, `MirrorStatePayload.state: unknown`, cast at twinStore.ts:210) |

**Headline verdict.** The layer is unusually well-built for a 10 Hz feed: token-based subscription handles (D-29) are present in all seven subscriber stores, error isolation (D-50) exists in twinStore, every buffer is bounded, and the pure-core architecture makes most behavior timer-free and testable. **One high-severity bug found**: a FOLLOWING seat's own 10 Hz local physics stream keeps overwriting mirrored host state, so multiplayer mirror state tears. Everything else is P2 or below. Long-session (4+ h) memory is bounded — no unbounded growth found — with modest GC churn as the only residual cost (1.11).

---

## 1. ISSUES & REQUIRED FIXES

### 1.1 FOLLOW mode tears: the follower's LOCAL 10 Hz stream overwrites mirrored host state (bug, HIGH)
- **Evidence:** the transport snapshot handler ingests the local twin's state unconditionally — `this.transport.onSnapshot(({state, alarms, missionStartMs}) => this.ingestSnapshot(state, alarms, missionStartMs, !this.following))` (twinStore.ts:168–173). Only the *announcement* half is gated on `!this.following`. The mirror handler ingests host state on the same path while following (twinStore.ts:207–214), but `startFollowing()` (twinStore.ts:351–355) changes nothing about the ticker, and the ticker is always live: `useSatelliteState` mounts at App top level in every view (twinStoreHooks.ts:367–374 correction note) and `useTwinTicker` runs in the windowed shell (twinStoreHooks.ts:380–385, WindowManagerShell.tsx:256). Result: two ~10 Hz writers (local transport ticks, socket mirrors) interleave commits into the same snapshot; last writer wins per tick.
- **Repro:** seat A hosts and injects `RW2_BEARING_DEGRADATION`; seat B joins and toggles FOLLOW (MultiplayerRoomModal.tsx:153–167). Actual: B's console flickers ~5–10×/s between the host's faulted state (with alarms) and B's own local nominal state (alarms `[]`); history/ring buffer/trend rings fill with interleaved frames from two mission clocks; `lastState` (journal stamping, twinStore.ts:524) and `missionEpochMs` also alternate between sources. Expected: while FOLLOWING, the view renders mirrored state exclusively.
- **Why the tests missed it:** twinStoreRoom.test.ts:57–81 drives mirrors directly with the ticker OFF, so the competing writer never runs.
- **Severity:** HIGH · **Priority:** P1 · **Effort:** 0.5 day
- **Fix:** in the constructor's transport callback, skip the store commit while `this.following` (keep the transport ticking — the local twin is the instant fallback for "FOLLOW off — local physics restored", MultiplayerRoomModal.tsx:157). On `stopFollowing()` the next local snapshot (≤100 ms) re-syncs. Mirrors already update `lastState` via `ingestSnapshot` (twinStore.ts:369), so follower journal stamps follow host time — the correct debrief semantics. Edge to cover: FOLLOW toggled while replay-paused (`isLive === false`), where mirrored commits only refresh history patches today — decide and test the paused-follower behavior.
- **Dependencies:** none outside twinStore.ts. **Timeline:** next wave (before any multiplayer demo).

### 1.2 modalStore.debriefForkTimeSec is never cleared — debrief reopens silently seeded with a stale fork (bug, MEDIUM)
- **Evidence:** `requestDebriefFork(timeSec)` stores the value and opens the dialog (modalStore.ts:66–67). The registry reads it on every mount — `initialForkTimeSec={useModalStore.getState().debriefForkTimeSec}` (modalRegistry.tsx:363) — and `MissionDebriefModal` consumes it in its state initializer (MissionDebriefModal.tsx:58–84). No action anywhere resets the field (only references in the codebase: modalStore.ts:46/56/67 and modalRegistry.tsx:363).
- **Repro:** fork at T+1200 → close debrief → later open DEBRIEF from the header (no fork) → the modal silently pre-selects the old fork (or toasts "scrolled out of the retained history window" once it aged out) although the operator asked for the latest-frame default.
- **Severity:** MEDIUM (silently wrong baseline for counterfactual comparisons) · **Priority:** P2 · **Effort:** 0.25 day
- **Fix:** consume-once semantics — add `clearDebriefFork()` to the store, invoked when the debrief modal closes (registry wrapper or an onClose hook). Add a regression test (see 5.8). **Timeline:** with 1.1.

### 1.3 twinStore keeps an inline copy of the AAR scoring formula (tech debt, guarded but not removed)
- **Evidence:** `handleScenarioComplete` (twinStore.ts:718–773) recomputes the score inline (lines 733–739) while the canonical pure model is `computeFdirScore` in `scenarios/scoring.ts`. The only guard is a parity test pinning both formulas verbatim: tests/unit/scoring.test.ts:1–20 ("twinStore.handleScenarioComplete's still-inline copy"). Changing behavior means editing two formulas plus the test instead of one function.
- **Severity:** Low · **Priority:** P3 · **Effort:** 0.5 day · **Dependencies:** un-freezes ~20 lines of twinStore.ts (lead approval). **Timeline:** next twinStore wave.

### 1.4 Fan-out error isolation (D-50) exists only in twinStore — sibling stores can silently starve subscribers (robustness, LOW-MEDIUM)
- **Evidence:** twinStore isolates per listener: `notify()` try/catch (twinStore.ts:476–484). The pattern is absent in `missionClock.publish` (missionClock.ts:384–387), `pollSequencer.apply` (pollSequencer.ts:325–330), the `trendRecorder` notify loops (trendRecorder.ts:316–320, 417–420), and `windowManager.apply` (windowManager.ts:1114–1125). One throwing subscriber aborts the iteration; every later subscriber stops receiving notifications with nothing logged — the exact D-50 failure class twinStore fixed. `useSyncExternalStore`'s callback does not throw, but these stores are also consumed imperatively (missionClock by voice-loop/banner wiring, windowManager by keyboard-WM code).
- **Severity:** Low-Medium (1 Hz / user-event channels, few subscribers) · **Priority:** P3 · **Effort:** 0.25 day each, or one shared helper (see 4.2)
- **Fix:** adopt twinStore's `notify(set, surface)` shape in the four stores and port the D-50 tests. **Timeline:** next store-hygiene wave.

### 1.5 useTwinScenario signature omits a list version — hot-reloaded scenario packs can freeze the selector (bug, LOW)
- **Evidence:** the signature is `` `${list.length}|${activeScenario.id}|${runId}` `` (twinStoreHooks.ts:317); the cached value is returned whenever it repeats (twinStoreHooks.ts:116–119). `refreshScenarioPacks()` replaces `scenarioList` with a deduped map (twinStore.ts:653–668) and notifies (659) — if a re-published pack keeps the same count and active id, the signature is unchanged, `getSnapshot` returns the cached (old) array, React bails, and the selector shows the stale list until a runId bump or length change.
- **Repro:** instructor re-publishes an edited pack with the same number of scenarios → scenario selector does not reflect the edit.
- **Severity:** Low · **Priority:** P3 · **Effort:** 0.25 day
- **Fix:** include a scenario-list version counter in the snapshot/signature (bump in `refreshScenarioPacks`/`setScenarioList`), or treat list identity as the signature input. Add a hook-level test (see 5.2).

### 1.6 pollSequencer's simulated driver is component-owned — polls stall when the panel unmounts; one poll state shared across positions (architecture, LOW)
- **Evidence:** the store has no timer; the 200 ms driver lives in a `GoNoGoPoll` effect gated on `polling` (GoNoGoPoll.tsx:92–102). Closing the panel mid-round (windowed MCC unmounts minimized windows) freezes auto-answers; the round stays POLLING until a human answers or the panel remounts. Additionally the store is one global singleton while the roster is per-position — a second console position's `startPoll` sees and can abort the first's round (`startPoll` blocked only while POLLING, pollSequencer.ts:191).
- **Severity:** Low · **Priority:** P3 · **Effort:** 0.5–1 day
- **Fix:** move the 200 ms driver into the store with the missionClock ref-counted pattern; for multi-position use, key poll state per `positionId` or document the single-panel assumption explicitly. **Timeline:** after the windowed-MCC wave.

### 1.7 Dead branch + self-contradicting comment in the paused ingest path (code quality, LOW)
- **Evidence:** twinStore.ts:398 gates history sampling on `this.snap.isLive`; the `else if (history !== this.snap.history) commit({history})` at 412–415 can therefore never fire (`history` is only reassigned inside the isLive branch), yet the comment above it claims "Paused: only history keeps sampling; the render state stays frozen". The test title encodes the opposite behavior ("keeps sampling history off", twinStore.test.ts:63). Actual behavior: while replaying, no commits happen at all, so presentation history freezes during the pause and the pause window is missing from the replay bar.
- **Severity:** Low (behavior may be intended; the documentation lies) · **Priority:** P4 · **Effort:** 0.25 day
- **Fix:** delete the dead branch and correct the comment — or, if history-should-continue-while-paused is wanted, implement sampling outside the isLive gate and assert it in twinStore.test.ts. Owner decision needed.

### 1.8 Malformed mirror snapshots are swallowed with zero logging (error-handling contract, LOW)
- **Evidence:** twinStore.ts:209–213 catches malformed/foreign mirror state silently. Correct that it must not wedge the follower UI, but the error is dropped without a log line, violating the "never swallow errors — at minimum, log them" rule. A buggy host would render a black follower view with no diagnostic anywhere.
- **Severity:** Low · **Priority:** P4 · **Effort:** 0.1 day
- **Fix:** `console.warn('[twinStore] rejected malformed mirror snapshot', e)` rate-limited (a broken 10 Hz stream must not spam).

### 1.9 File-size ceilings exceeded; twinStore remains the six-in-one store (code quality / architecture, LOW)
- **Evidence:** windowManager.ts is 1129 lines and its test 1629 (global rules: 400 recommended / 800 absolute max); twinStore.ts is 787 with six responsibilities per its own header (twinStore.ts:1–64): tick ingest, ring buffer, presentation history, mission-event journal, scenario/AAR lifecycle, room mirroring. The prior catalog's recommendation to split journal/AAR/room sub-stores and add a normalized `selectors.ts` for the hand-written hook signatures (COMPREHENSIVE_ANALYSIS_2026-09-17.md:69, re-verified current) remains open.
- **Severity:** Low · **Priority:** P3 · **Effort:** 1–1.5 days
- **Fix:** extract the room surface (hosting/following/mirrorPush/RBAC gate, self-contained at twinStore.ts:197–361) into `state/roomMirrorStore.ts` that consumes twinStore; extract AAR/scoring. **Timeline:** after 1.1.

### 1.10 Host mirror ships the entire state JSON at 10 Hz (performance, LOW-MEDIUM)
- **Evidence:** `mirrorPush` (twinStore.ts:314–323) calls `sendHostState` with `snap.state` + `snap.alarms` on **every** commit — 10 Hz — and socket.io serializes the full nested `SatelliteState` on the host main thread per tick (socketService.ts:417–420). The worker snapshot was already structuredClone-deserialized; the emit re-serializes it. CPU on the host seat and upstream bandwidth scale with payload × room size over multi-hour sessions.
- **Severity:** Low-Medium · **Priority:** P3 · **Effort:** 0.5 day
- **Fix:** throttle the mirror push to 4–5 Hz via `subscribeThrottled` (250 ms) or send rolling deltas (attitude/power/clock channels are smooth). Trade-off: followers see 200–250 ms mirror latency — imperceptible for a rehearsal viewer. **Timeline:** with any room work.

### 1.11 Long-session (4+ hour) memory verdict: bounded, no leak found (assessment as requested)
- **Checked:** presentation history capped at 120 frames (twinStore.ts:68); mission-event journal capped at 5000 with slice eviction (twinStore.ts:72, 537–539); telemetry ring 600×32 Float64 (twinStore.ts:150); trend rings pre-allocated 1800-sample Float64Arrays per 9 channels ≈ 260 KB total, overwrite-in-place (trendRecorder.ts:54, 120–166); poll seeded-draws memo capped at 64 (pollSequencer.ts:97–117); worker failover mutation log capped at 500 (twinTransport.ts:456–462); missionClock driver ref-counted, stops at zero listeners (missionClock.ts:230–241); windowManager layouts are small and localStorage-persisted; every subscription path is token-based with idempotent teardown (D-29) and StrictMode-safe; `tickCounter`/`version`/`missionEventSeq` grow as numbers only.
- **Residual cost (not a leak):** per-tick allocation — worker structuredClone + `commit` spread (twinStore.ts:468–471) + `getStateForRender` clones on the main-thread path (twinTransport.ts:338–354) — a few hundred KB/s of young-generation churn; over 8 h that is several GB of GC work with no retained growth. Acceptable; first place to look if low-end machines hitch. `subscribeThrottled`'s trailing timer reads `this.snap` at fire time (twinStore.ts:436–460), so nothing accumulates there.
- **Severity:** informational · No action required beyond 1.10.

### 1.12 Mirror payloads are cast, not schema-validated, on the client (security, LOW)
- **Evidence:** `state as SatelliteState` / `alarms as AlarmItem[]` (twinStore.ts:210) take the server's word that `MirrorStatePayload.state` (typed `unknown`, src/shared/roomEvents.ts) is well-formed; the client's only defense is the try/catch of 1.8. The server claims structure validation as a plain object, but the client re-checks no semantics (NaN fields, missing reactionWheels) before feeding slice hooks, the ring buffer and trend rings. RBAC on intents is solid defense-in-depth (twinStore.ts:230–252). The host is a credentialed console, so the risk is accidental corruption rather than attack.
- **Severity:** Low · **Priority:** P4 · **Effort:** 0.5 day
- **Fix:** a lightweight structural guard (zod or a ~20-line `isMirrorStateShape` check) before ingest; failures route to 1.8's warn path. Aligns with the v4 catalog's open socket-versioning item.

---

## 2. ENHANCEMENTS & MODIFICATIONS

### 2.1 twinStore — tighten journal event-phase precision beyond ±0.1 s
- **Now:** `journalEvent` stamps `this.lastState.missionTimeSeconds` at call time (twinStore.ts:520–540), before the transport applies the mutation; the branch simulator therefore sees events ~one tick EARLY (its documented ±0.1 s approximation, branchSimulator.ts:14–23).
- **Enhancement:** capture the mission time from the first post-mutation snapshot (the transport pushes one immediately after every mutation, twinTransport.ts:369–395). Approach: a small pending-stamp queue consumed at the next commit. Benefit: event-phase error drops to sub-tick; counterfactual checkpoints become nearly exact. Trade-off: ~20 lines of bookkeeping in twinStore plus journal-semantics tests; no physics change.

### 2.2 twinStoreHooks — normalized selector table + signature unit tests
- **Now:** each slice hook hand-writes `getSlice` + a string signature (twinStoreHooks.ts:127–301); a forgotten field is a silent stale-render, and signatures are only incidentally tested through consumers.
- **Enhancement:** a `selectors.ts` table (field path + precision) generating getSlice/signature pairs; per-hook tests asserting: unrelated-field changes do not change the signature; bounded-precision jitter does not (e.g. attitude at 0.01°); the M5 `cleared` bit participates (twinStoreHooks.ts:84–85). Benefit: the most bug-prone file in the folder gains windowManager-grade test depth. Trade-off: table indirection costs a little type safety on composite slices like `useTwinPower`.

### 2.3 missionClock — adopt twinStore patterns and surface the dual-clock delta
- **Now:** pure core + ref-counted 1 Hz driver + token subs ✓; fan-out isolation missing (1.4); nothing surfaces the twinStore/clock relationship.
- **Enhancement:** (a) adopt `notify(set, surface)`; (b) expose a `deltaToTwinClockSeconds` diagnostic (twinStore `missionTimeSeconds` vs MET) in the snapshot for the demo-critical "header MET never contradicts" invariant (w50 relabeling); (c) `hold()` while not running should devWarn like the other guards (currently stores a hold over PRELAUNCH, missionClock.ts:283–291 — harmless but inconsistent with the documented guard set). Benefit: operator-facing clock confidence + consistency. Trade-off: none beyond the extra snapshot field.

### 2.4 trendRecorder — two-tier rings for hour-scale trends + attach-lifecycle tests
- **Now:** 1800 samples @ 1 Hz = 30 min per channel (trendRecorder.ts:53–54); O(1) Float64 rings.
- **Enhancement:** a second per-channel decimated ring (1/10 Hz, 720 samples ≈ 2 h) filled as 1 Hz samples age out, so eclipse-scale trend watching survives past 30 min without meaningful memory growth (~100 KB per 9 channels). Benefit: extends the recorder's stated purpose. Trade-off: chart consumers need a resolution switch; long-window stats read the decimated ring (approximation documented).

### 2.5 telemetryStore — status/lastError/staleness surface
- **Now:** only data + `version` + `fetchedAt` (telemetryStore.ts:18–26); a failing backend is indistinguishable from "no data yet" until consumers derive staleness from `fetchedAt` themselves.
- **Enhancement:** add `status: 'idle' | 'loading' | 'ok' | 'error'` and `lastError: string | null` to the snapshot, set inside `refreshTelemetrySnapshot`'s try/finally (telemetryStore.ts:82–100). Benefit: the Kp/space-weather badges get a first-class signal instead of timestamp arithmetic. Trade-off: none.

### 2.6 windowManager — split the file; consider batched drag commits
- **Now:** 1129-line file mixing pure ops (193–686), persistence (687–793) and the store (795–1129). Every pointermove publishes a full snapshot through `apply` (windowManager.ts:922–923, 1114–1125; WindowFrame.tsx:217), re-rendering all WM subscribers at pointer rate.
- **Enhancement:** (a) split `windowGeometry.ts` (pure ops) / `windowPersistence.ts` (serialize/validate) / store — pure modules already tested in isolation, low risk; (b) optional drag pane: keep rect updates in a transient map during drag and commit once per rAF or on pointerup, halving drag-frame work in tiled layouts. Trade-off: (b) adds a transient source of truth the keyboard WM must tolerate (it already falls back to DOM focus).

### 2.7 pollSequencer — store-owned driver (fold of 1.6) + round-end subscription surface
- **Now:** driver in GoNoGoPoll (GoNoGoPoll.tsx:92–102); COMPLETE edges handled via callback props.
- **Enhancement:** ref-counted 200 ms driver inside the store (missionClock pattern) so a poll survives panel close/minimize, plus an optional `subscribeRoundEnded` surface so any strip can badge "ALL GO — LIFTOFF" without prop drilling. Benefit: the flight-director ritual becomes ambient state like every other store. Trade-off: the store gains a timer — the one thing its design deliberately avoided; ref-count + POLLING-only gating keeps it inert otherwise.

---

## 3. ADVANCED FEATURES

### 3.1 Persistent mission sessions: record, export, re-import (highest value)
- **What:** a versioned session envelope `{version, scenario, journal (bounded), history frames, AAR, wall+mission clocks}` written to localStorage on demand (rolling autosave capped like windowManager's per-position v2 keys, windowManager.ts:1036–1050) with strict validation on load ("garbage → null, never throws" — the proven deserialize contract, windowManager.ts:716–752). Export/import as a JSON file for cross-console debrief.
- **Why genuinely valuable:** today the 5000-event journal and 120-frame history die on reload; a 4-hour rehearsal's evidence cannot be revisited, and the debrief works only against the live stamp. The deterministic physics (Mulberry32 PRNG pure in mission time, branchSimulator.ts:6–12) means a re-imported journal + scenario can reconstruct any frame exactly — persistence unlocks offline debrief of anyone's run.
- **Trade-off:** schema-evolution burden (version field + migration path); storage bounded by caps ≈ hundreds of KB per saved session.

### 3.2 Replay-from-store: full-run deterministic reconstruction (near-feature, closes the loop)
- **What:** use the existing event-based checkpoint reconstruction (branchSimulator's headless branch twin + journal replay) as a **playback engine**: for any requested mission time, fast-forward a headless twin from t0 through the recorded events and render the reconstructed frame at 10 Hz — turning `handleSeek`'s 1 Hz history jumps (twinStore.ts:691–698) into a smooth, bit-comparable scrub of the entire run, including frames that fell out of the 120-frame window.
- **Why:** the debrief proves the machinery at fork instants; extending it to a scrubber removes the 2-minute history wall (HISTORY_CAP) and the "scrolled out of the retained window" toasts (MissionDebriefModal.tsx:66–80) from the operator experience. Same ±0.1 s event-phase approximation as today (pairing with 2.1 makes reconstruction exact).
- **Trade-off:** a headless fast-forward per seek (physics is cheap — the branch simulator runs it on-demand); needs a scrub-debounce and a worker/main-thread decision mirroring the transport's mode split.

**(Evaluated and NOT recommended now):** full time-travel *mutation* (branch from any past frame then resume live) — journal replay would fork the live twin's RNG state, breaking the single-writer/mission-time determinism contract for the room; cost exceeds rehearsal value. Server-authoritative sequenced mirrors with acks — overkill for one-host rooms; the single-writer design plus 1.1's fix suffices.

---

## 4. NEW ADDITIONS

### 4.1 `state/sessionStore.ts` — persistent session recorder (pairs with 3.1)
- Owns capture (journal + history + clocks), bounded autosave to localStorage per console position, export/import with strict validation, and a `useSessionList()` hook for a session browser. Follows the windowManager v2-envelope + strict-validator pattern rather than inventing new serialization.

### 4.2 `state/storeCore.ts` — shared subscription core (refactor enabler)
- The token-wrap (`Subscription {fn}`), idempotent teardown, and isolated `notify(set, surface)` are copy-pasted across six files (twinStore.ts:421–434/476–484, missionClock.ts:193–241, trendRecorder.ts:264–266/402–411, pollSequencer.ts:274–278, windowManager.ts:816–818/846–860). Extract a tiny generic `createListenerSet<L>()` returning `{subscribe, notify, size}`; stores keep their own snapshots/versioning. Makes 1.4's migration nearly free and prevents the next store from hand-rolling D-29/D-50 again.

### 4.3 `state/presenceStore.ts` — room seats and roles
- The modal duplicates room state (`session`, `connected`, `hosting`, `following` as local useState, MultiplayerRoomModal.tsx:66–71) while twinStore already knows hosting/following (twinStore.ts:348–361). A store over `onSessionState`/`onRoomConnectionChange` (the same socketService surface twinStore binds, twinStore.ts:200–304) gives strips/taskbar one "SEAT: INSTRUCTOR · HOST" badge source and removes the modal's two mirroring effects. Trade-off: one more store where a service already exists — the value is solely the single render path.

### 4.4 (Optional) `state/alarmLifecycleStore.ts` — raise/ack/clear audit trail
- AlarmHistoryModal currently derives only the live alarm list (useTwinAlarms, AlarmHistoryModal.tsx:73). A lifecycle ledger (raise at mission time, ack, clear) would let the history modal show cleared alarms with timestamps instead of only the live list. Add only when a filter-for-cleared requirement lands — the voiceIO service already owns a diffing path to share (ADV-03, twinStore.ts:62–64).

---

## 5. VERIFICATION & TESTING

### Coverage by store (verified at HEAD)

| Store | Tests | Depth | Gaps |
|---|---|---|---|
| twinStore | twinStore.test.ts (288) + twinStoreRoom.test.ts (143) + twinStoreTicker.test.tsx (93) | Ticker ref-count, throttled tier, D-29 (all four tiers), D-50, scenario lifecycle, startup fault, escape hatches, room intents/RBAC | **No test runs the ticker while FOLLOWING** (the 1.1 tear is untested); no missionEvents 5000-cap eviction test; no refreshScenarioPacks dedupe/error-toast test; 1 Hz history cadence/cap eviction not asserted |
| twinStoreHooks | twinStoreHooks.test.ts (184) + f2RenderBacklog.test.ts (77) | frameCoalescedSubscribe folding/cancel/fallback/cache only | **Zero tests of the slice hooks** (signature caching, bounded precision, M5 `cleared`, useTwinReplay 1 Hz key, useTwinScenario — would have caught 1.5); no useTwinStateRef freshness test |
| missionClock | missionClock.test.ts (425, colocated) | Excellent — pure derivations, rollover, holds, A05 fixes, M11 M2, driver ref-count, D-29 | No fan-out isolation test (1.4); no explicit churn-free idling assertion beyond the driver test |
| telemetryStore | telemetryStore.test.ts (187) | Initial state, selectors, refresh success/null, in-flight guard | No error-path surface (doesn't exist — 2.5); no rejection-catch test; App-interval wiring untested at unit level |
| trendRecorder | trendRecorder.test.ts (250, colocated) | Ring O(1)/eviction, toggleChannel, stats, D-29 handles | **attach/detach/attach-guard untested**; same-timestamp dedupe untested; MINOR-7 restart heuristic (history-length drop) untested via a fake feed; `startTrendRecorder` dynamic-import path untested |
| pollSequencer | pollSequencer.test.ts (402, colocated) | Excellent — determinism, absolute deadlines, no-drift driver sim, store edges, D-29 | Component driver lifecycle (GoNoGoPoll) covered only by e2e; no multi-position round-collision test |
| windowManager | windowManager.test.ts (1629, colocated) | Excellent — every pure op, purity freeze tests, strict deserialization, W6/W7 desks, D-40 focus, D-29, v2+legacy persistence | No per-pointermove publish-flood/perf coverage; a few combined focus+move+switch desk sequences absent |
| modalStore | **none** | — | **No tests at all.** Add: open/close/toggle identity semantics, Escape-chain helpers, fork preselect + the 1.2 stale-seed regression |

### 5.1 Verification focus for this audit's asks
- **frameCoalescedSubscribe contract** (dropped-frames-as-backpressure): verified — folds a 10 Hz burst into one rAF pass per subscriber (twinStoreHooks.ts:48–73), cancels on unsubscribe, synchronous fallback when rAF is absent; f2RenderBacklog.test.ts and twinStoreHooks.test.ts:27–127 pin all four properties. Residual cost: ≤ one frame (~16 ms) render latency on the snapshot channel, applied only there (scenario/AAR stay synchronous) — as documented at twinStoreHooks.ts:22–40. Documented edge: rAF is suspended in hidden tabs — that is the intended backpressure (collapse-to-latest on return).
- **token-handle listener migration** (D-29): verified complete in twinStore (incl. the mirror push, twinStore.ts:324–334), missionClock, pollSequencer, trendRecorder, windowManager — each with colocated tests proving duplicate identities stay independent across repeated teardown.
- **4+ hour leak/degradation**: see 1.11 — bounded, no unbounded growth found.
- **Multiplayer mirror tear**: 1.1 — HIGH, unfixed, untested.
- **New tests required with 1.1's fix:** ticker running + FOLLOWING + mirror arrival → snapshot stays on mirrored state across ≥20 local ticks; FOLLOW off → local state restores within one tick; paused-follower behavior; follower alarms never flicker to `[]`.

### 5.2 Suggested additions, in priority order
1. twinStore fix suite for 1.1 (above).
2. Slice-hook signature tests for twinStoreHooks — cheapest high-value insurance in the folder.
3. trendRecorder attach/dedupe/restart-heuristic tests via a scripted fake feed (`TrendFeedSubscribe` injection exists for this, trendRecorder.ts:450–455).
4. modalStore test suite.
5. missionClock/windowManager fan-out isolation tests (port D-50 style).
6. A store-level vitest heap-stability gate: simulated 4 h at 10 Hz asserting caps hold and retained heap is flat — turns 1.11's manual verdict into a regression gate.

---

## Beyond-category findings

- **Import-time side effects in twinStore** (architecture): constructing the module instantiates a whole `SatelliteDigitalTwin` as a shape seed (twinStore.ts:157–165) and calls `getTwinTransport()` — spawning the physics Web Worker at import time (twinStore.ts:151, twinTransport.ts:618–623) — plus fire-and-forget `refreshScenarioPacks()` and `bindRoomListeners()` (twinStore.ts:190–194). Every test and lazy chunk importing twinStore pays this. It is deliberate (ENH-03) and jsdom-safe, but the worker spawn on mere import is the folder's one remaining module-eval side effect worth revisiting if startup profiling ever flags it.
- **The escape-hatch surface (`overrideState/overrideAlarms/overrideHistory`, twinStore.ts:629–640)** is documented "no live caller" — fine — but it bypasses `journalEvent`, so any future tooling that writes through it will silently desynchronize the debrief journal. A dev-warn on non-test use would close that trap.
- **Two Zustand stores (telemetryStore, modalStore) sit among six hand-rolled singletons** — a deliberate divergence (Zustand for UI-flag/data-poll surfaces, hand-rolled for subscriber/version surfaces), but it means two subscription vocabularies in one folder; new stores should pick the hand-rolled pattern (storeCore, 4.2) for anything tick-fed and keep Zustand for flag registries.
- **`useTwinReplay`'s slice returns `snap.history` by reference** (twinStoreHooks.ts:294): consumers receive the store's live array (replaced immutably at 1 Hz), so reading is safe, but mutating would corrupt the store — worth a `readonly` type on the slice's return to make the contract compiler-visible.
- **AAR `telemetryLogCount` reads the ring buffer count** (twinStore.ts:764), and `reactionTimeSeconds` defaults to the first step completion or elapsed (754) — the scoring inputs are real per the H-3 fix; no fabricated metrics found.

*End of State Folder Audit 2026-09-23.*