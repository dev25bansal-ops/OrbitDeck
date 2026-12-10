# `src/web/src/sim/` — Issues, Enhancements & Verification Strategy

**Target folder:** `src/web/src/sim/` (9 files, ~4,600 LOC)
**Audit basis:** full read of `physicsEngine.ts` (1,760 LOC), `twinTransport.ts`, `physics.worker.ts`, `branchSimulator.ts`, `packFlightTest.ts`, `orbitPropagator.ts`, `spacecraftModels.ts`, `groundStationSeed.ts`, plus their test suites.
**Date:** 2026-10-15

This folder is the project's core IP and primary differentiator: a deterministic 10 Hz digital-twin physics engine running in a Web Worker, with counterfactual branching and headless pack validation built on top. Every item below is grounded in code I read, not inferred.

Severity = business impact × risk. Effort is engineering time for one developer familiar with the codebase.

---

## PART 1 — Issues & Required Fixes

### SIM-01 · `exportCheckpoint()` deep-clones the entire state on every 10 Hz tick
**Category:** Performance
**Severity:** High
**Priority:** P1
**Effort:** 4–6 hours
**Dependencies:** none
**Reproduction / evidence:** `physics.worker.ts:109` posts `checkpoint: t.exportCheckpoint()` on **every tick**. `physicsEngine.exportCheckpoint()` deep-clones `this.state` (≈40 top-level keys, nested `battery.cells`, `solarArrays`, `thermalNodes`, `reactionWheels`, `groundStations` arrays) plus the `activeFaults` Map. `postMessage` then structured-clones the whole message again. The worker's own comment at `physics.worker.ts:97-102` acknowledges this: *"`state` is deep-cloned TWICE per tick."*

**Expected:** one clone of the payload per tick.
**Actual:** three deep clones per tick (state, checkpoint-state, postMessage message) at 10 Hz = 30 deep clones/second of the same data.

**Measurable impact:** the checkpoint's *only* consumer is the failover seed path in `twinTransport.ts`. It is dead weight on 99.9% of ticks. On the main thread this shows up as sustained GC pressure that competes with the 3D renderer — the exact failure mode the worker exists to avoid, just moved.

**Fix:** emit the checkpoint only when the twin's fault/command topology changes (a `checkpointDirty` flag set by `injectFault`/`clearFault`/`executeCommand`/`setSpacecraftModel`, cleared on emit), or on an explicit `exportCheckpoint` RPC. The failover seed tolerates one tick of staleness because `planFailoverReplay` replays the mutation log on top.

---

### SIM-02 · `pollLiveExternalFeeds()` is an unawaited floating promise in the constructor
**Category:** Software bug (race)
**Severity:** High
**Priority:** P1
**Effort:** 2–3 hours
**Dependencies:** none
**Reproduction / evidence:** `physicsEngine.ts:380-385` — `startLiveFeedPolling()` calls `this.pollLiveExternalFeeds()` with no `void`/`.catch()`. Inside, `pollLiveExternalFeeds` has a `try/catch` around its body (`:315-353`), so a rejection is caught — but the `catch` is `catch { /* graceful degrade */ }` at `:352`, which swallows *everything silently*, including a `TypeError` from a shape change in the upstream payload.

**Expected:** a feed failure is logged with enough context to diagnose, and the twin never carries a half-updated feed pair.
**Actual:** total silence. A regression in `parseLiveSpaceWeather` or an upstream format change produces a frozen Kp with no signal anywhere — and `applyCachedLiveWeather` then correctly reports it as *stale*, which an operator reads as "upstream is down" rather than "our parser broke."

**Additional defect in the same path:** `pollLiveExternalFeeds` writes `cachedLiveKp` and `cachedLiveXray` in two separate `if` blocks (`:319-337`) and only calls `applyCachedLiveWeather()` after both. If the Kp leg succeeds and the X-ray leg throws (both are awaited sequentially in `fetchViaProxyOrDirect` via `Promise.all`, so partial failure is possible), the cached Kp is updated but never painted until the next poll — up to 30 s of divergence between cache and state.

**Fix:** `void this.pollLiveExternalFeeds().catch(err => { if (!this.silent) console.warn(...) })`; narrow the catch to log the error class; apply each cached leg as it lands rather than after both.

---

### SIM-03 · `getStateRef()` exposes the live mutable state to any caller
**Category:** Architectural / correctness
**Severity:** High
**Priority:** P1
**Effort:** 3–4 hours
**Dependencies:** SIM-01 (both touch snapshot emission)
**Reproduction / evidence:** `physics.worker.ts:121` calls `t.getStateRef()` and hands it to `postMessage`. The engine comment at `physicsEngine.ts` marks `getStateRef()` as *"mutable, tests only."* It is now used on a **production** path (`pushCurrentSnapshot`, reached by every mutation RPC).

`postMessage` structured-clones, so the *worker→main* direction is safe. The risk is the **main-thread transport**: `MainThreadTwinTransport` and `AutoTwinTransport`'s failover target both call `getStateRef()` and hand the reference to listeners synchronously. Any consumer that mutates what it receives corrupts the live twin. `twinStore` is snapshot-driven and does not mutate, but the contract is one bad `push()` in a future component away from a heisenbug that only reproduces in main-thread mode (`VITE_TWIN_TRANSPORT=main`).

**Expected:** the production snapshot path uses a copy.
**Actual:** it uses the live reference, gated only by convention.

**Fix:** `pushCurrentSnapshot` uses `getStateForRender()` (the shallow+array clone the render path already uses) instead of `getStateRef()`. Keep `getStateRef()` for tests. Add a lint rule or a naming convention (`getStateRefForTestOnly`) so the misuse cannot recur silently.

---

### SIM-04 · `seededRandom` is called with `missionTimeSeconds * 1000` rounded — collisions alias noise across channels
**Category:** Software bug (determinism)
**Severity:** Medium
**Priority:** P2
**Effort:** 2 hours
**Dependencies:** none
**Reproduction / evidence:** every noise call site seeds with `Math.round(this.state.missionTimeSeconds * 1000) + <small offset>`:
- `physicsEngine.ts:1139` `+ idx * 7919` (solar panels)
- `:1170` `+ 11` (RW-2 current)
- `:1172` `+ 13` (RW-2 speed)
- `:1218` `+ 17` (pitch perturbation)
- `:1067` `+ 9301` (pass jitter)

The seed is `Math.round(missionTimeSeconds * 1000)`, which at a 0.1 s tick increments by exactly 100 per tick. The offsets are 11, 13, 17, 7919, 9301 — so `seed(tick n, offset 11)` and `seed(tick n+1, offset 13)` differ by 2. Mulberry32's output for adjacent seeds is correlated in practice.

**Expected:** independent noise streams per channel.
**Actual:** channels with nearby offsets draw from correlated seeds. Visually this reads as "the RW-2 current and speed noise move together," which an experienced operator could notice and which slightly undermines the realism claim.

**Fix:** derive per-channel streams from a single per-tick seed via distinct hash mixing (e.g. `mulberry32(tickSeed ^ channelSalt)` with a well-mixed salt), or give each channel its own persistent PRNG state advanced once per tick. Pin the new stream with a determinism test so the change is deliberate and recorded.

---

### SIM-05 · `MAX_UPDATE_DT_SECONDS = 10` silently absorbs a stalled worker
**Category:** Architectural (reliability)
**Severity:** Medium
**Priority:** P2
**Effort:** 2–3 hours
**Dependencies:** none
**Reproduction / evidence:** `physicsEngine.ts:80` `MAX_UPDATE_DT_SECONDS = 10`, applied at `:947` `Math.min(dtSeconds, 10)`. The worker clamps to 1 s at `physics.worker.ts:90` (`Math.min(1, Math.max(0, …))`), so the engine's 10 s ceiling is only reachable via `branchSimulator` and `packFlightTest`.

**Expected:** a worker that stalls for 60 s resumes with a bounded, *reported* catch-up.
**Actual:** the dt is silently clamped to 1 s by the worker, so a 60 s stall advances mission time by 1 s — the mission clock loses 59 s with no signal. Conversely, a `branchSimulator` tick that legitimately runs long is silently compressed.

The clamp is correct for preventing unbounded jumps, but neither the clamp nor the resulting time loss is observable. For a *rehearsal trainer whose product contract is reproducible timing*, silent mission-clock loss is a correctness issue: two operators running the same scenario on differently-loaded machines accumulate different mission times, and the AAR's elapsed-time score — which is the product's core metric — is compared against a planning estimate.

**Fix:** track cumulative clamped-away time; expose it on the snapshot (`wallClockDriftMs`); have `twinStore` surface it in the AAR record so a degraded run is labelled rather than silently scored. This directly strengthens the honesty contract the rest of the project follows.

---

### SIM-06 · `branchSimulator` spawns a one-off worker per run with no concurrency cap
**Category:** Performance / resource
**Severity:** Medium
**Priority:** P2
**Effort:** 4 hours
**Dependencies:** none
**Reproduction / evidence:** `physics.worker.ts:48-52` documents one-off worker spawn per branch run. `runCounterfactualAsync` in `branchSimulator.ts` creates a worker per call. The Mission Debrief modal lets an operator fire branches repeatedly while scrubbing the timeline.

**Expected:** bounded concurrent simulations.
**Actual:** N rapid debrief clicks = N live workers, each holding a full `SatelliteDigitalTwin` and compiling the module graph. On a memory-constrained machine this is a tab crash.

**Fix:** a module-level semaphore (cap 2) queueing branch requests, plus cancel-on-supersede so a new request aborts the in-flight one for the same modal instance. The `BranchSimulationTimeoutError` class already exists for the timeout case — reuse it for cancellation.

---

### SIM-07 · `orbitPropagator`'s unusable-element latch is never reset
**Category:** Software bug (minor)
**Severity:** Low
**Priority:** P3
**Effort:** 1 hour
**Dependencies:** none
**Reproduction / evidence:** `orbitPropagator.ts` latches `unusableReason` in `setTle()` when `satellite.js` returns non-finite fields. `initPropagatorForModel` (`physicsEngine.ts:261-269`) constructs a **new** `OrbitPropagator` per model, so the latch is per-instance and correctly discarded on model swap. The residual issue: `setTle` is never called after construction, so the class's `setTle` API is dead in production — a reader cannot tell whether re-pointing a live twin at a new TLE is supported.

**Fix:** either call `setTle` from a real path (a TLE-refresh feature — see ENH-02) or remove the method and document that the propagator is immutable per model. Dead API on a correctness-critical class invites misuse.

---

### SIM-08 · `spacecraftModels.ts` `fleetTle()` throws — an uncaught throw at module scope risk
**Category:** Code quality
**Severity:** Low
**Priority:** P3
**Effort:** 1 hour
**Dependencies:** none
**Reproduction / evidence:** the agent report notes `fleetTle(noradId)` throws if absent, described as *"a missing entry is a wiring bug, not a silent failure."* That is the right instinct, but the throw happens during module evaluation of `SPACECRAFT_MODELS`, so a typo'd id takes down the whole app with a stack trace rather than a diagnosable message.

**Fix:** keep the throw, but wrap it with the missing id and the available ids in the message, so the failure is self-diagnosing.

---

## PART 2 — Enhancements & Modifications

### ENH-01 · Split `physicsEngine.ts` (1,760 LOC) along its documented sections
**Current state:** the file has clear internal sections (orbital dynamics, ground stations, RF, solar, 4 fault handlers, battery, thermal, alarms) separated by comments. It is one class with ~25 methods.
**Why it matters:** this is the file every future feature touches. At 1,760 LOC with 4 fault handlers inline in `update()`, adding a 5th fault type means editing a 400-line method. The C++ twin already models the same physics in a separate file; keeping the TS side monolithic makes the parity story harder, not easier.

**Approach:** extract the four fault handlers into a `faultEffects.ts` module exporting pure `apply(dt, state, fault, noise) → penalty` functions. `update()` becomes a composition of section functions. No behaviour change — the determinism suite pins the output, so the refactor is provably safe.

**Benefit:** new fault types become additive; the file drops to ~600 LOC; each fault's physics becomes independently testable without constructing a twin.
**Trade-off:** a large diff on the most safety-critical file. Mitigated by the existing 140-test sim suite and the golden-vector determinism test.
**Effort:** 2–3 days.

### ENH-02 · Live TLE refresh for the propagator
**Current state:** TLEs are bundled and deliberately stale (`tleRegistry.ts` labels every entry `representative` or `real-stale`). The gateway has a live `GET /api/tle/:noradId` route with 2 h caching and CelesTrak fallback that **nothing in the sim consumes**.
**Approach:** `OrbitPropagator.setTle()` already exists (see SIM-07). Wire a low-frequency refresh: on `setSpacecraftModel`, and then every 2 h, fetch the model's live TLE through `liveTelemetryService` and re-point the propagator. Keep the bundled set as the offline fallback, and publish the element-set age on the state so the UI can label a track as stale.

**Benefit:** the ground track becomes real tracking data rather than a demo artefact — a visible quality jump for any customer who knows what a real ground track looks like, and it makes the existing `/api/tle` investment productive.
**Trade-off:** adds a network dependency to the determinism path. Gate it behind `enableLiveFeeds` (already the engine's flag) so replays stay bit-identical.
**Effort:** 1–2 days.

### ENH-03 · Physics timestep decoupled from snapshot cadence
**Current state:** the worker ticks at a fixed 100 ms (`TICK_MS = 100`) and posts a snapshot each tick. The C++ twin runs at 100 Hz RK4.
**Approach:** run the engine at a fixed 20 ms internal step with 5:1 snapshot decimation, accumulating leftover time. This makes the physics insensitive to snapshot-rate changes and is the standard fix for the drift class SIM-05 describes.

**Benefit:** removes the last coupling between "how often we publish" and "how far physics advances," which is the root of the main-thread/worker parity drift the M1 fix patched symptomatically.
**Trade-off:** 5× the `update()` calls; the per-call cost is small but the checkpoint-clone problem (SIM-01) must be fixed first or this multiplies it.
**Effort:** 2 days, dependent on SIM-01.

### ENH-04 · Fault-injection authoring becomes data, not code
**Current state:** adding a fault requires editing `injectFault`, `clearFault`, `healthPenaltyForFault`, `recoveryTailKeyForFault`, `scheduleRecoveryTailForFault`, and the `update()` handler — six places in one class. `SUPPORTED_FAULT_PARAMETERS` in `faultRouting.ts` already declares the parameter contract per fault, so the shape exists.
**Approach:** a `FAULT_DEFINITIONS` table: `{ type, ramp(state, elapsed, intensity, params), alarms, healthPenalty, recoveryTail }`. The engine iterates the table instead of switching on strings.

**Benefit:** this is the single highest-leverage change for a *product* whose value is its scenario library. Customers will ask for faults the engine does not model. Today that is a code change; with a table it is a config change an instructor could author in the studio.
**Trade-off:** significant refactor of the most-tested code. Should follow ENH-01.
**Effort:** 1 week, dependent on ENH-01.

---

## PART 3 — Advanced Features

### ADV-01 · Deterministic replay verification as a product feature
The engine already has everything needed: pinned epoch, Mulberry32 PRNG, checkpoint/restore, and a golden-vector determinism test. Today determinism is an internal quality gate.
**Feature:** a "Verify Replay" action in the Mission Theater that re-runs a recorded journal through `branchSimulator` and asserts the recomputed trajectory matches the recorded one, rendering a PASS/FAIL verdict with the first divergent tick.
**Value:** this converts an engineering property into a *saleable* one. For a training product, "the instructor can prove the trainee's run is reproducible and unedited" is a differentiator no competitor advertises. It also makes the existing journal hash-chain story user-visible.
**Effort:** 3–4 days (the hard part — chain verification — already exists in `missionJournal.ts`).

### ADV-02 · Multi-fault interaction physics
**Current state:** the four fault handlers are independent; two active faults each ramp their own telemetry with no coupling. Real anomalies interact — a battery thermal runaway raises the RW bay temperature, which raises wheel friction.
**Feature:** a coupling layer where thermal nodes feed back into subsystem parameters (wheel friction ∝ bay temperature; battery capacity ∝ cell temperature).
**Value:** this is what separates a *simulator* from a *physics demo*. It creates emergent failure modes an instructor cannot script, which is exactly the training value the product claims. It also makes the IsolationForest detectors meaningful — correlated multi-channel anomalies are what they are trained to find.
**Effort:** 2–3 weeks. Needs its own repro + review; this is a physics change, not a refactor.

### ADV-03 · Headless batch scenario validation in CI
**Current state:** `packFlightTest` validates one pack in a one-off worker, invoked from the authoring modal.
**Feature:** run `packFlightTest` over the whole library plus every published pack as a CI gate, asserting each pack's steps are reachable and its criteria evaluable.
**Value:** the repo already does this for archival packs (`validate_archival_packs.ts`) but not for runtime packs. It closes the exact defect class recorded repeatedly in the handoff — packs shipping criteria that evaluate to `unevaluable`, which silently caps a trainee's verdict at `indeterminate`. Automating it means no instructor can publish such a pack again.
**Effort:** 2–3 days. `packFlightTest.ts` already exposes `flightTestScenarioAsync`.

---

## PART 4 — New Additions

### NEW-01 · `@orbitdeck/physics` shared package
The TS engine, the C++ twin, and the Python trainer each carry their own copy of constants and formulas. `fodThresholds.ts` and `tleRegistry.ts` show the pattern works.
**Addition:** extract the physics constants, the fault parameter contract, and the orbital/solar geometry functions into one package consumed by sim, the C++ harness's golden-vector generator, and the trainer.
**Value:** makes TS↔C++ parity *checkable by construction* rather than by hand-maintained golden files, which is the current RED gate's root cause.
**Effort:** 1 week.

### NEW-02 · Physics scenario fuzzer
**Addition:** a property-based test that injects random valid fault combinations at random intensities and asserts invariants: no NaN in any state field, all temperatures within physical bounds, `globalHealth` in [0,100], mission time monotonic, determinism across two runs.
**Value:** the highest-value test the folder does not have. The codebase is meticulous about *specific* regressions and has no coverage for *combinations*. Given ADV-02 is on the roadmap, this is the safety net that makes it shippable.
**Effort:** 2–3 days. `fast-check` is a small devDependency.

### NEW-03 · Engine performance budget gate
**Addition:** a CI job that measures `update()` wall time over 10,000 ticks and fails if the mean exceeds a budget (e.g. 0.5 ms/tick), plus an allocation counter.
**Value:** SIM-01 shows the folder has an unmeasured 3× clone cost that nobody noticed because nothing measures it. A budget gate turns "feels fine" into a number, and catches the next regression of this class automatically.
**Effort:** 1–2 days.

---

## PART 5 — Verification & Testing Strategy

### Current coverage (measured this session)
`src/web/src/sim/` — 12 files, 140 tests, 0 failures. Full web suite 299 files / 5,407 tests. Determinism suite pins replay hashes; `propulsionRecovery.test.ts` (4), `twinTransport.test.ts` (6), `physicsEngine.test.ts`, `branchSimulator.test.ts`, `packFlightTest.test.ts`.

> **Cross-reference note (2026-10-17, docs/research-docs sweep — no figures above were rewritten):** this audit carries two internal + one inter-file count discrepancies. (1) The header line 3 states the folder as **"9 files, ~4,600 LOC"**, but this PART 5 line states **12 files** — the header predates the files counted here. (2) The "140 tests" figure is a point-in-time measurement; by 2026-10-17 the folder held ~20 `.ts`/`.tsx` files (8 non-test + 12 test) and the full web suite had grown to 5,462 tests. The authoritative live counts are generated, not restated: see `docs/continuous-build/health.json` (`web` fields). Do not treat the in-line numbers above as current; they are the audit's own measurements as of 2026-10-15.

### What is well covered
- Determinism (pinned epoch, replay hash, golden vectors)
- Checkpoint/restore round trip and failover replay planning (K1-08, W59 regressions)
- Recovery-tail semantics per fault
- Command outcomes including no-op guards (K1-01, K1V-02)
- SGP4 unusable-element latch

### Gaps and how to close them

| Gap | Test to add | Priority |
|-----|-------------|----------|
| **Snapshot allocation cost** (SIM-01) | Benchmark test: count `structuredClone` calls or measure heap delta over 1,000 ticks; assert ≤1 clone/tick | P1 |
| **Live-feed failure silence** (SIM-02) | Unit test with a rejecting `fetch`: assert a warning is emitted and state is not half-updated | P1 |
| **Clamped-time observability** (SIM-05) | Feed `update(60)` and assert the reported drift equals 59 s | P2 |
| **Noise-channel independence** (SIM-04) | Correlation test across two channels over 10,000 ticks; assert \|r\| < 0.1 | P2 |
| **Branch concurrency** (SIM-06) | Fire 5 concurrent `runCounterfactualAsync`; assert ≤2 live workers and later calls supersede | P2 |
| **Multi-fault invariants** | Property-based fuzzer (NEW-02): no NaN, bounded temps, health ∈ [0,100] | P1 |
| **Main-thread/worker parity** | Run the same command sequence through both transports; assert identical final state hashes | P1 |
| **Library pack evaluability** (ADV-03) | CI gate: `flightTestScenario` over every library pack; assert every criterion is evaluable | P2 |

### Gate integration
All of the above run in the existing web vitest job. The two new *gates* (performance budget NEW-03, pack flight-test ADV-03) belong in `.github/workflows/ci.yml` as steps in the web job, following the pattern of the existing bundle-budget and preload-set gates: a shell step that runs a script and exits non-zero on breach, with the budget in a named constant beside the check.

### Regression protocol (project convention, retained)
Every fix lands with a test that is RED before the fix and GREEN after, and the revert is verified. This sweep's fixes follow it: the `MissionTimeline` NOW-badge test and the `prodTestSurface` gate were both mutation-verified.

---

## Execution Order

| Phase | Items | Rationale |
|-------|-------|-----------|
| **1 — Correctness & observability** | SIM-02, SIM-03, SIM-05 | Small, high-value, no dependencies. Makes the remaining work measurable. |
| **2 — Performance** | SIM-01, NEW-03 | Fix the clone cost, then gate it so it cannot regress. |
| **3 — Determinism hygiene** | SIM-04, SIM-07, SIM-08 | Cheap, improves the core differentiator's integrity. |
| **4 — Test depth** | NEW-02, main/worker parity, allocation benchmark | Safety net before the big refactors. |
| **5 — Refactors** | ENH-01 → SIM-06, ENH-02 | ENH-01 unblocks ENH-04 and ADV-02. |
| **6 — Product features** | ADV-01, ADV-03, ENH-03, ENH-04, ADV-02, NEW-01 | Each is independently valuable; order by customer feedback. |
