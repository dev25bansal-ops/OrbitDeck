---
tags: [audit, codebase-map, sim]
---

# Sim Folder Audit 2026-09-23

Folder-owner audit of `src/web/src/sim/` (8 files: physicsEngine.ts, physics.worker.ts, twinTransport.ts, orbitPropagator.ts, spacecraftModels.ts, branchSimulator.ts, packFlightTest.ts, groundStationSeed.ts). This is the browser physics core of the FDIR rehearsal twin. Verified against HEAD `52824ac` (`feat(w50): fix the five demo-blockers…`). Read-only audit — no edits. Every file:line reference was checked at this commit. Fresh audit (the previous attempt left no output); prior-document claims were re-verified, not carried forward.

## Folder profile

| Metric | Value |
|---|---|
| Total lines | 3,348 (`wc -l`) |
| Largest file | physicsEngine.ts — **1,379 lines** (exceeds the 400/800-line house ceilings, like server.ts) |
| Tick rate | **10 Hz** (`TICK_MS = 100` physics.worker.ts:62; `setInterval(…, 100)` twinTransport.ts:354; default `dt = 0.1` physicsEngine.ts:684) — not 100 Hz |
| Runtime model | JS-only. No WebAssembly in `src/web/src` except the unrelated ML worker. The 100 Hz C++ twin (`src/models/twin`) is not referenced by the app |
| Test suites (sim) | 9 files, **137 tests — all pass at this audit** (run 2026-09-24, vitest 4.1.11) |
| Prior-audit claims verified | BUG-08 (worker RPC settle) fixed, BUG-12 (flush) fixed, SEC-family not in this folder, ARCH-02/ARCH-03 still open as described below |

## Verification ledger (this audit)

- `git log` HEAD = `52824ac`; working tree status clean except sibling vault audit notes.
- Read all 8 source files in full.
- Ran the 9 sim-related unit suites: **137/137 pass** — physicsEngine (41), physicsGolden (4), determinismRun (3), twinTransport (20), orbitPropagator (10), branchSimulator (22), packFlightTest (18), spacecraftModels (13), libraryPacksFlightTest (6).
- Empirical TLE check (node + satellite.js, in src/web): all **5 TLE pairs carry invalid checksums** (declared vs computed — firefly-01: `1 vs 9` / `5 vs 8`; firefly-02: `2 vs 0` / `0 vs 6`; drishti-01: `3 vs 9` / `1 vs 2`; p30-01: `4 vs 0` / `2 vs 3`; ims1-01: `5 vs 2` / `3 vs 1`). `satrec.error = 0` — satellite.js does not validate checksums, so corrupt TLEs parse silently. SGP4 altitude at today's date (2026-09-24): **630.0 / 638.0 / 643.2 / 602.2 / 709.0 km** vs model-card altitudes **520 / 524 / 535 / 505 / 630 km**. TLE-derived periods 96.97 / 97.10 / 97.63 / 96.32 / 98.97 min vs declared 95.2 / 95.4 / 95.8 / 94.6 / 97.2 min.
- CI (`.github/workflows/ci.yml`): web job runs the unit suites with coverage thresholds (ci.yml:130–141) and Playwright E2E (ci.yml:363–388); **no cmake/ctest step builds the C++ twin**, contradicting the twin README's "Keep this fallback building in CI" and leaving the JS↔C++ parity claim (ARCH-02) without a gate.

---

## 1. ISSUES & REQUIRED FIXES

### SIM-1 — Worker failover wipes live mission state and restarts the mission clock
**S · High · P1 · 4–8 h · Deps:** none (twinStore already holds lastState) · **Timeline:** before any customer-facing demo.
- **Evidence:** `AutoTwinTransport.failover()` (twinTransport.ts:521–557) constructs `new MainThreadTwinTransport()` — a fresh `SatelliteDigitalTwin` — and replays only the mutation log (capped 500, twinTransport.ts:456–462). Pending commands are re-run last (twinTransport.ts:549–553). Nothing seeds the fallback from the last snapshot: `restoreCheckpoint`/`exportCheckpoint` exist in physicsEngine.ts:1273–1316 but no caller outside the sim folder uses them (verified: only twinStore.ts:151/685 touch the transport, via `getTwinTransport()` / `requestSnapshot()`).
- **Repro:** start a scenario on the default worker transport, wait past T+120 s (faults injected), terminate the worker (DevTools or CSP breakage). **Expected:** telemetry continuity at the same mission time. **Actual:** missionTimeSeconds returns to 0 with a new `Date.now()` epoch; SGP4 ground position jumps back to epoch; alarms/history semantics reset except what the mutation log reconstructs.
- **Impact:** mid-drill failover destroys training-state fidelity; history/debrief forks afterwards are incoherent with the pre-failover session. **Fix:** in `failover()`, pass the latest snapshot (twinStore `lastState`) through `restoreCheckpoint` into the fallback twin before replaying mutations; preserve `missionStartMs`.

### SIM-2 — Liveness watchdog conflates "paused" with "dead"; >3 s ticker stop = permanent downgrade
**S · High · P1 · 2–4 h · Deps:** SIM-1 (same work package) · **Timeline:** with SIM-1.
- **Evidence:** `WORKER_LIVENESS_TIMEOUT_MS = 3000` (twinTransport.ts:47); `noteAlive()` arms the deadline on every snapshot (twinTransport.ts:168–183). `stopTicker()` (twinTransport.ts:236–238) posts `stop` but never disarms the liveness timer. A paused worker posts no snapshots → `die('liveness timeout')` at +3 s → `failover()` → main-thread twin; `tickerWanted` is false so the ticker is not restarted (twinTransport.ts:564–566 → 554).
- **Repro:** stop the ticker (twinStore stops when `tickerCount` hits 0 — twinStore.ts:489–494, e.g. docked console unmount per WindowManagerShell.tsx:251) for >3 s, then resume. **Expected:** the worker resumes ticking. **Actual:** permanent silent downgrade to the main-thread transport plus the SIM-1 state wipe.
- **Impact:** the flagship worker architecture is abandoned by any 3-second pause; fallback path then also inherits main-thread jitter the worker was built to avoid. **Fix:** disarm the liveness deadline in `stopTicker`, re-arm in `startTicker` (or switch the watchdog to explicit heartbeats).

### SIM-3 — Ship TLE data is internally inconsistent and unvalidated (SGP4 integrity hazard)
**S+V · High · P1 · 4–8 h · Deps:** none · **Timeline:** before any "real orbit" claim.
- **Evidence:** all five TLE pairs in spacecraftModels.ts:16–17, 30–31, 44–45, 58–59, 72–73 fail checksum validation (measured this audit; satellite.js accepts them silently — orbitPropagator.ts:8, 13 has no checksum check). Every TLE's mean motion places the satellite **~80–115 km higher** than its model card (measured: 630 vs 520 km for the default firefly-01) and on a different period (96.97 vs 95.2 min) than `orbitalPeriodMin` the engine uses for eclipse/phase math (physicsEngine.ts:735, 799). Epochs are static (2025-08-26, ~13 months stale).
- **Impact:** HUD altitude telemetry contradicts the vehicle card; eclipse geometry is phase-incoherent with the SGP4 position (drifts one full orbit every ~55 orbits); consumers of TLE data cannot distinguish a typo from a valid element set — the classic silent-wrong-orbit failure mode real ground systems reject at ingest.
- **Fix:** regenerate the five TLEs to match the declared altitude/period (mean motion n ≈ 15.13 rev/day at 520 km), correct checksums, add a CI test that validates checksum + altitude/period consistency, and either date-stamp epochs or document them as synthetic.

### SIM-4 — SAA region risk can never trigger for the default spacecraft while SGP4 is active
**S · Medium · P2 · 1–2 h (fixes when SIM-3 lands) · Deps:** SIM-3 · **Timeline:** with SIM-3.
- **Evidence:** SAA band is altitude 200–600 km (physicsEngine.ts:722), but the default model's SGP4 altitude is ~611–630 km (measured) — `altInSaaBand` is false every tick, so `isInSaaRegion` (physicsEngine.ts:723) never activates for pixxel-firefly-01. The comment at physicsEngine.ts:721 cites a doc band of 200–500 km — code and doc already disagree (200–600 vs 200–500).
- **Impact:** the space-weather/SAA feature is structurally dead for the default vehicle; SEU risk and proton-flux modulation (physicsEngine.ts:727) are unreachable nominal-mode dynamics. **Fix:** align TLE altitude (SIM-3) or band bounds to the documented spec and reconcile the comment.

### SIM-5 — Alarm/warning audio is silent on the default worker transport
**S · Medium · P1 · 2–4 h · Deps:** none · **Timeline:** before demo.
- **Evidence:** all `playCriticalAlarm()/playWarningBeep()/playCommandAck()` calls originate inside physicsEngine (physicsEngine.ts:380, 1139, 1191), gated only by `silent`. The live worker twin is **not** silent (only branch/flight-test twins set `silent = true`; branchSimulator.ts:220, packFlightTest.ts:125). Inside a worker the audio manager no-ops: `initContext()` guards `typeof window !== 'undefined'` (audioManager.ts:28), so `ctx` stays null and playback silently skips. The only main-thread audio in the app is `audioManager.playRecoverySuccess()` (twinStore.ts:723). Grep confirms no other call sites in `src/web/src`.
- **Repro:** run any fault scenario with the default transport — telemetry degrades, alarms appear, **no klaxon/beep/command-ack sounds**. After a failover (or `VITE_TWIN_TRANSPORT=main`) the same scenario suddenly produces audio. **Expected:** identical cueing regardless of transport.
- **Impact:** the product's primary alarm feedback loop is dead in the healthy configuration and "fixed" by the degraded one — invisible in tests because they exercise `SatelliteDigitalTwin` directly, not through the worker. **Fix:** remove audio ownership from the engine; trigger cues on the main thread by diffing `alarms` in the snapshot consumer (new `AlarmItem` ids / severity transitions), keeping command-ack cues with the command result path.

### SIM-6 — Alarm lifecycle: no per-alarm clearing, `activeAlarmsCount` only grows, dedupe blocks re-alarming
**S · Medium · P2 · 2–4 h · Deps:** none · **Timeline:** next 2 weeks.
- **Evidence:** `cleared: false` at both creation sites (physicsEngine.ts:1136, 1189) and **no code ever sets `cleared = true`** — `activeAlarmsCount = this.alarms.filter(a => !a.cleared).length` (physicsEngine.ts:1119) is therefore always `this.alarms.length`. `addAlarm` appends on every command (e.g. two per `ADCS_SWITCH_WHEEL_SPARE`, physicsEngine.ts:545–546); `triggerAlarmIfNotExists` (physicsEngine.ts:1126) dedupes on `id` forever, so re-injecting a fault after a single-fault clear produces degraded telemetry and health penalties with **no new alarm**. Only `clearAllFaults` resets the array (physicsEngine.ts:422).
- **Impact:** "Active Alarms N" is a monotonic counter including acknowledged/historical entries; repeated inject→clear drill cycles accumulate alarm objects (a long-session memory-growth vector); instructors cannot re-trigger an alarm for the same fault id without a global clear.
- **Fix:** clear/retire alarms when the owning fault transitions to nominal (coordinates with the existing recovery tails, physicsEngine.ts:505–510), re-allow trigger after retirement, and compute the count from actual active state.

### SIM-7 — "100 Hz physics" claim drift and deployed-model naming (extends ARCH-03)
**S · Low (claims) / Medium (positioning) · P2 · 2–4 h · Deps:** product wording sign-off · **Timeline:** before release copy.
- **Evidence:** the shipped JS engine ticks at **10 Hz** (physics.worker.ts:62, twinTransport.ts:354). The 100 Hz figure belongs to the C++ reference twin (`dt = 0.01 s` explicit Euler, src/models/twin README) which the browser app does not build, link, or invoke (no wasm physics; CI has no cmake/ctest step for it). Yet UI copy displays "100 Hz PHYSICS / 10 Hz TELEMETRY" (TelemetryDashboard.tsx:76) and SimulinkModelViewerModal.tsx credits a "100 Hz solver on AWS Mumbai" feeding the browser, and COMPREHENSIVE_ANALYSIS_2026-09-17.md:18 says "100 Hz JS engine + C++ twin with FNV-1a determinism". ARCH-02's parity gate remains absent and ARCH-03's "runtime naming obscures deployed model" is confirmed at the sim level.
- **Fix:** state the true deployed runtime (10 Hz JS twin; 100 Hz C++ reference, offline) in UI copy and docs, or gate the copy on an actual integration.

### SIM-8 — packFlightTest progress watchdog is dead code (fingerprint includes the clock)
**S · Low · P2 · 1–2 h · Deps:** none · **Timeline:** next 2 weeks.
- **Evidence:** the "simulation froze" abort compares `fingerprint(twin.getState())` across ticks (packFlightTest.ts:209–216), but the fingerprint's first element is `state.missionTimeSeconds.toFixed(6)` (packFlightTest.ts:274), which advances every tick. `fp !== lastStateFingerprint` is always true, `lastProgressTick` always updates, and the abort branch (packFlightTest.ts:213–216) is unreachable. A genuinely frozen pack now burns the full `maxSimSeconds` budget before the cap-based rejection fires (packFlightTest.ts:226–229).
- **Impact:** a safety guard that cannot fire — compile-time cost only, since the total-budget cap still bounds the run, but the diagnostic ("simulation froze for 50 s") is silently lost.
- **Fix:** exclude mission time from the fingerprint (compare physics-rate fields / ramps only) and add a unit test that freezes a twin to prove the abort path.

### SIM-9 — physicsEngine.ts at 1,379 lines exceeds house file limits
**S · Low · P3 · 8–16 h · Deps:** stabilize SIM-1/5/6 interfaces first · **Timeline:** next 2–6 weeks.
- **Evidence:** 1,379 lines, mixing state seeding, 4 fault handlers, power topology, thermal coupling, attitude loop, ground-station scheduler, RF link, checkpointing, and command dispatch. **Fix path:** extract `recoveryTails.ts`, `attitudeDynamics.ts`, `batteryBalance.ts`, `alarmLog.ts` as pure tested modules behind the existing checkpoint contract; determinismRun + physicsGolden suites are the regression net.

### SIM-10 — Live-path dt is wall-clock with a 1 s single-step clamp (not a fixed-step accumulator)
**S · Low · P2 · 2–4 h · Deps:** none · **Timeline:** with any sim-time work.
- **Evidence:** both transports integrate `dt = clamp(0, 1, Δwall)` (physics.worker.ts:82, twinTransport.ts:334) — a throttled tab (or busy main thread pre-failover) produces one giant up-to-1 s step instead of N×0.1 s steps. `seededRandom(Math.round(missionTimeSeconds*1000))` (physicsEngine.ts:798, 902, 918) then sees different seeds than a fixed-step run of the same scenario; fault ramps and SOC integrate at different granularity. **Impact:** the certified determinism (fixed 0.1 s) provably does **not** extend to the live run; visual jumps under throttle. **Fix:** fixed-step accumulator with catch-up capped at ~4 steps, dropping excess under severe throttle (with a UI throttle indicator).

### SIM-13 — ARCH-02 remains open: no JS↔C++ parity gate, twin not built in CI
**S · Medium · P2 · 16–24 h parity or 2–4 h truthful scoping · Deps:** none · **Timeline:** before any equivalence claim.
- **Evidence:** CI (`.github/workflows/ci.yml`) contains server/web/e2e/docker/health jobs but no cmake/ctest invocation for `src/models/twin`; the README claims "Keep this fallback building in CI" while nothing does. No golden-vector comparison between `orbitdeck_twin_step` and `SatelliteDigitalTwin.update()` exists (the only web-side parity gate is campaign-JSON parity, ci.yml:159). The C++ README's fidelity list (Euler-only, J2/ADCS-integration/thermal "not implemented") is honest documentation that further undercuts any "equivalent models" claim.

### SIM-14 — Determinism certificate hashes only a subset of state; claim wording is stronger than the check
**S · Low · P2 · 1–2 h (test/doc) · Deps:** none · **Timeline:** next 2 weeks.
- **Evidence:** determinismRun.test.ts:23–53 hashes mission time, health, wheels, battery, propulsion, lat/lon — **excluding** alarms (wall-clock `timestamp`, physicsEngine.ts:1129), attitude, thermalNodes, solarArrays, rf, spaceWeather, ground-station pass state, inEclipse, altitude. The file header claims it "hashes the full state". Also groundStationSeed.ts:18 says "physicsGolden and packFlightTest hashes pin" byte-identical values, but physicsGolden.test.ts is invariant-based (its own header says so, physicsGolden.test.ts:4–20) — stale doc reference. The certificate is sound for what it covers; the wording should match, or the hash set should grow.

### SIM-11/12 — Dead code and doc drift (housekeeping)
**S · Low · P3 · 1–2 h each · Timeline:** next cleanup wave.
- `NOISE_TOLERANCE = 1e-9` declared and never used (packFlightTest.ts:99); `WorkerClient.isDead` getter unused in source (twinTransport.ts:216). (`noUnusedLocals: false` per QL-06 is why this compiles.)
- SAA comment vs code band (physicsEngine.ts:721–722); G2 test comment claims a 5 ms target while asserting `< 50` ms (determinismRun.test.ts:99–108).

---

## 2. ENHANCEMENTS & MODIFICATIONS

**physicsEngine.ts**
1. **Alarm/audio ownership transfer (fixes SIM-5, SIM-6).** Keep `triggerAlarmIfNotExists`/`addAlarm` pure data producers; retire alarms on fault-nominal transitions; consumers diff snapshots for audio. Benefit: identical UX across transports, worker stays side-effect-free; trade-off: cue timing shifts from engine-tick to snapshot delivery (~≤100 ms, imperceptible).
2. **Extract pure `TwinCore`** (COMPREHENSIVE_ANALYSIS enh #4, still valid): inject clock + audio + feed adapters so `update()` is a pure function of (state, dt). Benefit: Node-runnable golden-vector CLI and the missing JS↔C++ parity harness (SIM-13). Trade-off: constructor/API churn; keep `SatelliteDigitalTwin` as the thin default-config facade to avoid touching 60+ call sites/tests.
3. **`SET_ATTITUDE_MODE` and `EPS_ISOLATE_BATTERY_CELL` param validation.** Invalid mode currently silently ACKs as NadirPointing (physicsEngine.ts:655–661) and `params.cellId || 2` strings silently fall to CMD EXEC ERR (physicsEngine.ts:560–561). Return explicit CMD REJ with the offending value; keep tests green on valid inputs.
4. **Fixed-step catch-up accumulator** (SIM-10) shared by both transports — removes the duplicated clamp logic in physics.worker.ts:82 and twinTransport.ts:334.

**physics.worker.ts / twinTransport.ts**
5. **Pause-aware watchdog** (SIM-2): disarm/re-arm the liveness deadline with start/stop; add a `heartbeat` message as belt-and-braces.
6. **Snapshot-seeded failover** (SIM-1): `failover()` should `restoreCheckpoint(lastSnapshot)` before mutation replay; add command ids so replayed pending commands are reconciled rather than blindly re-run (`PROPULSION_PURGE_VALVE` is non-idempotent — physicsEngine.ts:664–675 re-runs vent 1.5 bar).
7. **Snapshot size memo:** `MainThreadTwinTransport.emit` runs `structuredClone` on the alarm array every 10 Hz tick (twinTransport.ts:428) — the worker path fixed exactly this (physicsEngine.ts:1203–1208). A shallow alarm-list copy suffices (AlarmItem fields are primitives).

**orbitPropagator.ts / spacecraftModels.ts**
8. **TLE validation layer** (SIM-3): checksum + range validation at `setTle`/constructor; store B* and epoch sanity; surface `satrec.error`. Lone test today checks lat/lon/altitude bounds only (orbitPropagator.test.ts:26–49).
9. **Model-card coherence:** derive `orbitalPeriodMin`/`altitudeKm` display values from the TLE at ingest (or pin TLE to card values), and compare at test time so drift like "95.2 min declared vs 96.97 min mean motion" fails CI.

**branchSimulator.ts / packFlightTest.ts**
10. **Fix the progress watchdog** (SIM-8) and add a frozen-twin test; `branchSimulator.firstSettleTime` uses `series.indexOf(p)` per point (branchSimulator.ts:196–205) — index-based settle lookup is fine here but a step-indexed loop would be clearer and cheaper.
11. **Progressive branch/flight-test feedback:** the one-off worker protocol posts a single final `result` (physics.worker.ts:172–191); progress messages would let the debrief modal render partial series and cancel long horizons.

---

## 3. ADVANCED FEATURES

1. **Deterministic sim-time control (pause / step / rewind / 0.25×–8×).** The engine is already dt-parameterized and checkpoint-capable (physicsEngine.ts:1273–1316); a fixed-step `TimeBase` owning `update(dt)` across both transports plus history-frame restore gives debrief-grade time travel for the Demo → training transition. This is the highest-leverage differentiator and the prior analysis's top recommendation — still unimplemented. Effort M (3–4 d).
2. **JS↔C++ physics parity harness in CI (closes ARCH-02).** Compile `src/models/twin` via cmake in a CI job, export golden vectors (orbit/ADCS/EPS fields at fixed steps), and assert the FNV-1a hash of the JS twin's equivalent subset within tolerance — turning the "production-grade determinism" claim into a continuously verified contract instead of an aspiration. Effort M (2–3 d).
3. **Real-TLE ingestion with freshness policy.** Celestrak/Space-Track pull (checksum-validated, epoch-stamped, regenerated weekly) behind the existing `/api/spaceweather` proxy pattern — makes "train on real orbital geometry" true and feeds SIM-3. Strong synergy with the "public on-orbit data assets" copy in RealDataStreamingModal.tsx:125. Effort M.
4. **Prognostic alarms via branch projection.** Run a short fixed-step counterfactual (~30–60 s horizon) on the last history frame inside a spare one-off worker to anticipate threshold crossings (RW-2 current ramp, cell-2 temp, tank pressure) — "amber: predicted CRIT in 42 s" — reusing `runCounterfactualAsync`'s exactly-once worker lifecycle (branchSimulator.ts:376–426). FDIR value is anticipation, not reaction; makes every existing scenario harder without new scenario content. Display-only, so determinism is untouched. Effort S–M (2–3 d).
5. **Fault-injection DSL based on the verified event model.** The `BranchEvent`/`reconstructCheckpoint` machinery (branchSimulator.ts:134–194) already re-derives fault state from a timeline — a scenario-pack compiler that emits engine-faithful event sequences (inject/clear/command with mission-time anchors) would let packs ship as validated timelines instead of hand-tuned intensity/timing pairs, fixing pack calibration (D-55/D-56 class issues) structurally. Effort M.

---

## 4. NEW ADDITIONS

1. **`sim/tleCatalog.ts`** — TLE registry + ingest: checksum validation, epoch freshness stamp, altitude/period coherence check against model cards, optional Celestrak fetch via the backend proxy. Replaces the inline fabricated TLEs in spacecraftModels.ts; fixes SIM-3/SIM-4 at the boundary.
2. **`sim/timeBase.ts`** — the fixed-step accumulator + sim-time controller shared by `physics.worker.ts` and `MainThreadTwinTransport`, exposing step/rate/pause/seek. Eliminates the duplicated dt-clamp logic and unblocks deterministic sim-time control (§3.1).
3. **`sim/alarmBus.ts`** — main-thread cue bridge: diffs snapshot `alarms` (new id / severity transition / ack) and dispatches to audioManager + voiceIOService, replacing engine-owned audio side effects (SIM-5). Transport-independent by construction.
4. **`sim/determinismProbe.ts`** — dev overlay that runs a fixed-step reference hash alongside the live tick and visualizes divergence (throttle jumps, live-feed writes); makes the "deterministic" property observable at runtime instead of only in CI.
5. **`sim/soakHarness.test.ts`** (or a vitest long-run suite) — 6-hour simulated mission with periodic `getState`/`getAlarms` snapshots asserting: alarm-list growth policy, no Map/timer leaks after model swaps (`setSpacecraftModel` clears recoveryTails etc., physicsEngine.ts:220–233), bounded `AutoTwinTransport.mutations` (cap 500, twinTransport.ts:456), and flat heap trend under fake timers.

---

## 5. VERIFICATION & TESTING STRATEGY

### Tested today (verified green at this audit)
| Suite | Count | Covers |
|---|---|---|
| physicsEngine.test.ts | 41 | model-specific period, fault determinism, SAA band, model swap, purge, shedding persistence |
| physicsGolden.test.ts | 4 | finiteness of every telemetry field per tick, nominal RW band, exact 20 s clock, monotonic westward track + negative-control for the finiteness walker |
| determinismRun.test.ts | 3 | 3×1000-tick bit-identical hashes, scripted mission actually exercises fault+recovery, tick latency < 50 ms |
| twinTransport.test.ts | 20 | snapshots on tick/mutation, disposal, failover + mutation replay, watchdog transitions, flush (BUG-12) boundaries |
| orbitPropagator.test.ts | 10 | null-TLE, lat/lon/alt/vel bounds, temporal continuity, 24 h span |
| branchSimulator.test.ts | 22 | checkpoint resume fidelity, fault-anchor continuity, bit-identical branch determinism, mid-fault fork fidelity, epoch sourcing (real eclipse), engine-faithful purge/shed reconstruction, D-45 timeout/error contracts |
| packFlightTest.test.ts | 18 | pass/reject reachability, report determinism, cap abort, alarm-timing bounds, worker timeout/terminate-once contracts |
| spacecraftModels.test.ts | 13 | registry sanity, TLE format (69 chars / prefix), inclination coherence — **no checksum or altitude coherence check** |
| libraryPacksFlightTest.test.ts | 6 | pack library flight-test integration |

CI runs these under coverage thresholds (ci.yml:130–141) plus Playwright E2E (ci.yml:363–388). The 2026-09-17 analysis's "coverage never runs" P0 is closed for web.

### Not tested / should be
- **TLE integrity** — checksum validity, mean-motion-vs-declared altitude/period coherence, epoch freshness (SIM-3). One test file, highest-value gap.
- **Failover continuity** — no test asserts mission time/state survives failover (SIM-1); existing tests assert only mutation replay.
- **Pause vs watchdog** — no test stops the ticker for >3 s and asserts the worker survives (SIM-2).
- **Audio regression** — no test asserts alarms produce cue events on the main thread for the worker transport (SIM-5).
- **Progress watchdog** — no frozen-twin test (it cannot pass today; SIM-8).
- **Long-run memory soak** — no growth assertion over multi-hour simulated missions (alarm list, model swaps, failover caps).
- **Worker↔main output equivalence** — the `getStateForRender` shallow-clone path (twinTransport.ts:425–433) and the worker's structuredClone path (physics.worker.ts:89–96) are never compared field-for-field over an identical scripted run.
- **C++ twin** — not built or asserted anywhere in CI (SIM-13).

---

## 6. Special assessments (requested)

### Is the tick deterministic across runs?
**Partly — and the claims overstate it.**
- **Deterministic (verified):** fixed-step `dt = 0.1`, pinned `missionStartMs`, live feeds disabled (`enableLiveFeeds: false` or `missionStartMs` set — physicsEngine.ts:151). Three independent 1000-tick runs hash-identical (determinismRun.test.ts, passing). The Mulberry32 seeds are a pure function of integer mission-time (physicsEngine.ts:1145–1150); recovery tails are `approach()` functions of (state, dt) only (physicsEngine.ts:436–438); checkpoint/restore preserves ramp anchors (physicsEngine.ts:1373–1375; branchSimulator.test.ts:83).
- **Not deterministic (by design, unlabeled):** the live transport path — dt is wall-clock with a 0–1 s clamp (physics.worker.ts:82, twinTransport.ts:334), `state.timestamp = Date.now()` every tick and alarm timestamps inherit it (physicsEngine.ts:685–686, 1129), default `missionStartMs = Date.now()` (physicsEngine.ts:146), live Kp/X-ray/ISS-telemetry writes into state (physicsEngine.ts:168–193, 691–695), and the per-tick PRNG seeds land on fractional mission times that vary with dt. The determinism certificate hashes a subset of fields (SIM-14) and never covers the live path.
- **Also: it is 10 Hz, not 100 Hz** (SIM-7).

### Worker failover path
BUG-08 (RPC timeout settling) and BUG-12 (flush) from the prior catalogs are genuinely fixed in this HEAD: `die()` → `failover()` → `drainPendingCommands()` re-run on the fallback twin with resolve/reject transfer (twinTransport.ts:185–193, 220–229, 521–557); disposal cancels without spawning a fallback (twinTransport.ts:280–295); 20 twinTransport tests pass. Remaining gaps are SIM-1 (fresh-twin state wipe; no `restoreCheckpoint` seeding from the last snapshot), SIM-2 (pause-triggered failover), and the documented best-effort replay ordering (pending commands re-run after the mutation log; non-idempotent commands like purge re-apply). Exactly-once semantics across an executed-but-unacknowledged command are **not** guaranteed — no command-id reconciliation exists.

### SGP4 accuracy claims
satellite.js SGP4 is a genuine implementation and returns sane LEO positions/velocities; but the shipped elements are **fabricated** ("Representative SSO TLE (Pixxel Firefly epoch 2025-08-26, for SGP4 demo)", spacecraftModels.ts:15), all ten lines fail checksum validation (measured), epochs are ~13 months stale, and the mean motions contradict the model cards by 80–115 km and ~1.5–2 min of period (measured). `satrec.error = 0` because satellite.js does not validate checksums (orbitPropagator.ts:8, 13) — silent acceptance of corrupt data. Any claim that the twin tracks real spacecraft positions is unsupported; the "REAL-TIME TELEMETRY FEEDS & PUBLIC ON-ORBIT DATA ASSETS" framing (RealDataStreamingModal.tsx:125) relies on the ISS-proxy path (physicsEngine.ts:180–190) with lat/lng only from a ~420 km proxy accepted for 520–535 km buses via the 150 km tolerance. Either disclose this as synthetic, or implement the real-TLE pipeline (§3.3).

### Memory growth in long runs
- **Bounded:** recovery tails settle and delete (physicsEngine.ts:505–510); `AutoTwinTransport.mutations` capped at 500 (twinTransport.ts:456–462); worker `pending`/`flushWaiters` maps drained on death/disposal; one-off branch/flight-test workers terminate exactly once (branchSimulator.ts:436–440, packFlightTest.ts:425–429); the live-poll timer is cleared in `destroy()` (physicsEngine.ts:216–218); snapshot clones are transient.
- **Unbounded / monotonic:** `this.alarms` grows with every command (`addAlarm`, e.g. two per wheel-switch call, physicsEngine.ts:545–546, 1179–1192) and has no per-alarm retirement (SIM-6); `activeAlarmsCount` counts them all (physicsEngine.ts:1119). Repeated inject→clear drill cycles accumulate entries at session scale (hundreds of small objects — Low, but untested). `MainThreadTwinTransport.emit` structured-clones the alarm array at 10 Hz on the fallback path (GC churn, not growth). No heap flatness test exists (§5).
- Outside this folder (not audited here): twinStore ring buffers and journal retention — the store-side caps referenced by the 2026-09-17 analysis.

---
*Evidence basis: full read of all 8 files at HEAD 52824ac; node+satellite.js empirical TLE checks; 137/137 sim tests passing this audit; CI definition `.github/workflows/ci.yml`; sibling audit style matched (MCC/Models/Services/Shared/3D folder audits). Prior-document claims (BUG-08, BUG-12, ARCH-02/03, "100 Hz", coverage-in-CI) were each re-verified against current code before inclusion.*