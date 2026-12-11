# Atlas 20 — Web logic (sim / state / services / utils / hooks / data / scenarios / root)

Reader: read-web-logic. Branch spike/g2-fault-contribution (working tree). Date 2026-12-03.

Header counts: **209 file entries written** (sim 28 — all tracked (incl. attitudeModes.test.ts); state 26; services 38; utils 25; hooks 10; data 54 — 21 modules/registries incl. adoptionRegistry.ts + 32 adoption content .md + content/manifest.json; scenarios 24 — 13 TS modules/tests + 10 library YAML + scenario.schema.json; styles 1 (flight-brief.css); root 3 — App.tsx, main.tsx, index.css). ~69,508 lines total on disk for the entered files. Every entered file has exactly one entry; no duplicates (verified programmatically). Five scoped files on disk have no entry yet — sim/alarmClearOnFaultClear.test.ts, data/xtceTelemetryExport.ts, data/xtceTelemetryExport.test.ts, and data/__fixtures__/xtce/bundled-35.xml + example-cubesat.xml — so the scoped disk total is 214 files, not 209. The 214 is an Atlas-20-scoped count, not full `src/web/src/` coverage: `src/lib/` (2 files: `cn.ts`, `cn.test.ts`) and `src/types/` (6 files: `channels.ts`, `console.ts`, `react-three-fiber-internal.d.ts`, `replay.ts`, `satellite.ts`, `satelliteTypes.test.ts`) are OUT OF SCOPE for this slice and have NO `###` entry in any atlas slice — they are unentered, not entered here or in slices 21/22. Begin with the files themselves, above all `src/types/satellite.ts`, the shared type home for the web twin/transport state (this atlas already cross-references it as `types/satellite`; it is load-bearing and has no entry of its own).
Per-entry line counts in `###` headings below are the 2026-12-03 read vintage; only the header total above (~69,508 lines) was re-measured against today's working tree — heading counts for other entered files still cite that vintage and can differ from the files on disk now.

---

## src/web/src/sim/ (28 files)

### src/web/src/sim/physicsEngine.ts (2265 lines) [tracked]
- Purpose: the authoritative TypeScript digital-twin physics engine — orbit (SGP4 + sine fallback), eclipse, RF link budget, solar arrays, seven fault arms with recovery tails, attitude propagation, battery power accounting, global health, command dispatch, checkpoint export/restore.
- Key exports/symbols: `class SatelliteDigitalTwin` (constructor takes `SpacecraftModel?` + `{missionStartMs?, enableLiveFeeds?}`), `THRESHOLDS` (frozen FDIR thresholds: rw2Current warn 0.55 A / crit 0.85 A / warnConsecutiveFrames from `@shared/fodThresholds`; rw2Temp crit 45 °C; batteryCell2Temp emergency pair; tankPressure warnBar), `ORBITDECK_BASE_LOAD_W = 105`, `LIVE_FEED_TTL_MS = 600_000`, `parseLiveSpaceWeather(raw: unknown): LiveSpaceWeather`, `CHECKPOINT_VERSION = 2`, `interface TwinCheckpoint`, methods `update(dt=0.1)`, `executeCommand`, `injectFault`, `clearFault`, `clearAllFaults`, `exportCheckpoint`/`exportCheckpointForPostMessage`/`restoreCheckpoint`, `getState`/`getStateForRender`/`getStateRef`, `getAlarms`/`getAlarmsRef`/`setAlarms`, `getMissionStartMs`, `setSpacecraftModel`, `isInSaaRegion`, `destroy`, public `silent` flag.
- Contracts/invariants: 
  - Determinism contract (ADV-01/H-5): all noise is Mulberry32 `seededRandom(seed)` seeded from `Math.round(missionTimeSeconds*1000)` + fixed per-subsystem offsets; no wall clock / Math.random in physics. Pinned by checkpointContract, physicsTickCloneBudget (FNV-1a 21-double hash equality), twinCheckpointEpoch.
  - `update(dt)`: NaN/negative/±Infinity dt is a total no-op (`physicsEngine.test.ts` W61); finite dt clamped to `MAX_UPDATE_DT_SECONDS = 10` (a 100 s stall must equal a 10 s step across all dt-consumers).
  - `CHECKPOINT_VERSION = 2`; restore refuses a differing explicit version, accepts ABSENT as v1. `missionStartMs`, `tickIndex`, `rw2CurrentWarningFrames`, `faultPaidHealthPenalty` are optional/additive without version bump (documented at `physicsEngine.ts:2229` (`CHECKPOINT_VERSION = 2`) / `restoreCheckpoint` :2072).
  - Battery topology (WEB-B20/T2-5): FOUR PARALLEL cell strings on a 28.12 V bus; `busVoltageV × totalCurrentAmps = loadDemandWatts` (105 W nominal); `totalVoltageV` (≈16.5 V) is display-only cell sum, NOT a power operand; SOC integrates `netPowerWatts` against 20 Ah × 14.8 V. Pinned in batteryTopology.test.ts (incl. source scans forbidding the words 4S1P / "series cell sum").
  - Recovery tails (WEB-B2/T2-2): ONE factory `buildRecoveryTail(key)` for 8 keys (`rw2_recovery, cell2_recovery, prop_recovery, st_recovery, comms_recovery, bus_recovery, sensor_recovery, rw4_spinup`); `RECOVERY_TAIL_TAU_SEC=2.5`, `RECOVERY_TAIL_DURATION_SEC=10`, snap-to-target at end; tails run BEFORE fault arms each tick; re-inject cancels the same subsystem's tail; restore re-synthesizes tails from degraded state. Pinned by propulsionRecovery, recoveryTailRestore, starTrackerRecovery.
  - Health penalty truth (T2-3): clear charges the penalty the fault ACTUALLY paid last tick (`faultPaidHealthPenalty` ledger rebuilt every update), never the type maximum; health floor 5; stale bucket decays ×(1−dt·0.5). Pinned by healthPenaltyTruth.
  - RW-2 FOD debounce: warning requires N CONSECUTIVE above-band frames (`rw2CurrentWarningFrames` reset on any below-band frame, on clearFault/clearAllFaults, and on setSpacecraftModel); checkpointed. Pinned by rw2DebounceWindow.
  - Eclipse doy derivation must be UTC (`dayOfYear` from utils/sunGeometry, never `getFullYear()` local); beta/eclipse via `solarBetaRad` shared with the 3D scene. Pinned by eclipseEpochDoy.
  - `SET_ATTITUDE_MODE` accepted set = SunPointing/NadirPointing/TargetTracking/Detumbling/SafeHold/Manual; NadirPointing trajectory golden-pinned (attitudeModes.test.ts), unmodelled modes are CMD REJ naming the supported set.
  - Live feeds: LANE-4 dual gate (local TTL 10 min + gateway stale verdict); freshness fields left undefined on determinism-locked twins (`enableLiveFeeds:false` / pinned epoch). Pinned by physicsEngine.lane4.
  - Commands: ADCS_SWITCH_WHEEL_SPARE (RW2 off→RW4 on, 1800 rpm spin-up tail), ADCS_ENTER_SAFE_HOLD, EPS_ISOLATE_BATTERY_CELL, EPS_ENABLE_EMERGENCY_SHEDDING / EPS_SHED_NONESSENTIAL_LOADS (latched shedding, 75 W demand), EPS_DISABLE_EMERGENCY_SHEDDING / EPS_RESTORE_PAYLOAD_POWER, TELEMETRY_QUERY_ADCS_SUBSYSTEM (read-only), ADCS_RESET_STAR_TRACKER (16 stars — a command outcome, distinct from the tail's 18 seed), ADCS_SWITCH_SECONDARY_STAR_TRACKER, COMMS_REACQUIRE_SIGNAL, EPS_RESTORE_BUS_SEGMENT, EPS_CYCLE_SENSOR_RAIL, SET_ATTITUDE_MODE, PROPULSION_PURGE_VALVE (heal no-op on healthy vehicle; +1.5 bar relief; clears at ≤21.0 bar). Unknown command → `{success:false, 'CMD REJ: …'}`; known-command miss path → `'CMD EXEC ERR'`.
  - Fault alarm tiers/penalties: RW-2 warn 15 / crit 35; cell-2 warn 20 / emergency 45 (conjunction temp AND voltage via `isFodBatteryEmergency`); ST-1 25; PROP 20 (warning only — no crit tier by design); COMMS 30 (tx < 20 dBm); POWER_RAIL 35 (bus < 24 V); SENSOR_RAIL 30 (cell-1 < −5 °C).
- Cross-refs: imported by twinTransport, physics.worker, branchSimulator, packFlightTest, twinStore(? via transport), saraswati tool service; depends on types/satellite, spacecraftModels, utils/audioManager, services/liveTelemetryService, orbitPropagator, groundStationSeed, utils/groundTrack, utils/orbitalGeometry, utils/sunGeometry, @shared/fodThresholds.
- Observations:
  - Lines 1702–1706: a comment block begins mid-sentence ("— a 78 °C RW-2 bearing fault left the FLIR…") with its opening line missing; the preceding fragment looks like the remnant of a deleted sentence (stale edit scar).
  - `setSpacecraftModel` (:455) does NOT reset `alarmSequenceId` or `tickIndex`, and does not clear `cachedLive*` — minor state carry-over, though alarms/faults/load-shed are reset.
  - `getInitialNominalState` seeds `timestamp: Date.now()` — display-only, but this makes exported checkpoints of a "T+0" twin wall-clock-dependent in that one field.
  - `pollLiveExternalFeeds` writes `this.state` from an async callback while `update()` also mutates it — benign in single-threaded JS, but a live-feed assignment can interleave between ticks.
  - `EPS_ISOLATE_BATTERY_CELL` defaults `params.cellId || 2` — `cellId: 0` would silently become 2 (no cell 0 exists, so harmless today).
  - Propulsion recovery target is 16.5 bar, deliberately NOT the 18.2 seed (comment W59/SCN-PROP-04) — future editors must not "fix" it back.

### src/web/src/sim/spacecraftModels.ts (108 lines) [tracked]
- Purpose: the five bundled spacecraft models with shared-registry TLEs.
- Key exports: `SPACECRAFT_MODELS` (pixxel-firefly-01/02, galaxeye-drishti-01, dhruva-p30-01, isro-ims1-01), re-export `validateTleChecksum`, `TLE_CHECKSUMS_OK`.
- Contracts: TLE element sets come ONLY from `@shared/tleRegistry` `FLEET_TLES` (W59/ISS-01: the old duplicated table drifted; the gateway and web now share one table + one validator). `fleetTle()` throws on a missing NORAD id — a missing entry is a wiring bug. `TLE_CHECKSUMS_OK` must remain true.
- Cross-refs: physicsEngine, packFlightTest, physics.worker.test, twinCheckpointEpoch, twinTransport.test use it; depends on @shared/tleRegistry.
- Observations: none.

### src/web/src/sim/orbitPropagator.ts (130 lines) [tracked]
- Purpose: satellite.js SGP4 wrapper that never emits null/NaN behind a `number` type.
- Key exports: `class OrbitPropagator` (`setTle`, `propagate(date): {lat,lng,alt,vel} | null`, `hasUsableTle`).
- Contracts: satellite.js never throws on bad TLEs — it returns non-finite `inclo`/`jdsatepoch`; setTle latches `unusableReason` and warns once naming the criterion; propagate returns `null` for any unusable/decayed/NaN result (final finiteness gate over lat/lng/height/velKmS); a good setTle after a bad one clears the latch. Pinned by orbitPropagator.test.ts.
- Cross-refs: physicsEngine imports; satellite.js@7.1.0 bundled types (local d.ts was deleted, W59).
- Observations: none.

### src/web/src/sim/groundStationSeed.ts (123 lines) [tracked]
- Purpose: the twin's five-station seed — registry metadata merged with per-station initial pass dynamics.
- Key exports: `TWIN_STATION_IDS` (istrac-blr, svalbard-norway, kiruna-sweden, port-blair, santiago-chile), `buildInitialGroundStations()`, `NOMINAL_PASS_DURATION_S`.
- Contracts: static metadata (name/lat/lon/alt/minElevation) taken verbatim from `data/groundStations.ts`; id mismatch throws loudly; first station seeded in-pass (RF link budget on tick 1); LOS re-arm duration == seeded pass duration (one source); each call returns fresh objects (engine mutates in place). Pinned by groundStationSeed.test.ts.
- Cross-refs: physicsEngine imports; depends on data/groundStations.
- Observations: none.

### src/web/src/sim/twinTransport.ts (1011 lines) [modified]
- Purpose: transport facade over the twin — Worker RPC client + main-thread fallback + Auto failover, with checkpoint-seed building and failover mutation replay.
- Key exports: `interface TwinTransport`, `WorkerClient`, `MainThreadTwinTransport`, `AutoTwinTransport`, `WorkerDeadError`, `TwinCheckpointSeed` / `buildTwinCheckpointSeed`, types `TwinSnapshot`, `TwinCheckpointSeedPayload`, `getTwinTransport()`, `__resetTwinTransport()`, `CommandResult`.
- Contracts: 
  - Auto defaults to worker, fails over to a main-thread twin on ANY death signal (onerror/onmessageerror/RPC timeout 5 s/mutation-ack timeout 10 s/boot silence 8 s/liveness silence 3 s while ticking); pending executeCommand RPCs re-run on the fallback; recorded mutations replayed via `planFailoverReplay`.
  - R-TR-3: `TwinCheckpointSeed` MUST stamp `CHECKPOINT_VERSION` (an absent version would bypass the 3D-I5 refusal on the one production restore path). Pinned in twinTransport.test.ts.
  - K1-08/W59 failover replay: a `clearAllFaults` replays only when the seed still carries faults; an inject already in the seed is collapsed; a replayed inject joins the live set so a following clear replays; model swap is a reset boundary.
  - 3D-I4: `missionStartMs` crosses the seed and is restored by the ENGINE (no display-only override). `MUTATIONS_CAP = 500`, evictions counted (`droppedMutationCount`).
  - Snapshot listeners isolated per-listener (K1-10). Dispose nulls the singleton (StrictMode fix).
  - Main-thread path emits `getStateForRender()` clones at 10 Hz (WEB-B8 dt clamp [0,1] s).
- Cross-refs: imported by state/twinStore(?), App, tests; depends on physicsEngine, physics.worker types.
- Observations:
  - Comment at 148–149 cites "physicsEngine.ts:221" and "370-375" for setSpacecraftModel/injectFault — actual lines are 455 and 611 in the current file (stale line citations).
  - `WorkerClient.call()` timer dies the worker on RPC timeout but leaves the pending promise unresolved/rejected? — `die()` clears timers of pending map but does not reject their promises; only flush waiters are rejected. After `drainPendingCommands` the entries are re-dispatched, so in the Auto path they resolve; a bare WorkerClient user would hang. (Low risk; only Auto constructs it.)
  - `MainThreadTwinTransport.dispose()` references the module-level `instance` before its declaration (legal at runtime, ESLint no-use-before-define would flag).

### src/web/src/sim/physics.worker.ts (242 lines) [tracked]
- Purpose: the 10 Hz physics Web Worker; owns the twin in production default path.
- Key exports: `PhysicsWorkerRequest` / `PhysicsWorkerResponse` discriminated unions; handlers for start/stop/request/call/branch/flightTest.
- Contracts: M1 parity — a successful mutation ALWAYS pushes a fresh snapshot WITHOUT advancing physics (`pushCurrentSnapshot`); unknown method or throw → `{ok:false,error}` on the caller's id; malformed messages dropped, never crashed on; snapshot carries `checkpoint` sharing the same state reference as `state` (3D-I2 one-wire-copy discipline; structured-clone reference preservation). Pinned by physics.worker.test and physicsTickCloneBudget.
- Cross-refs: imported by twinTransport; imports physicsEngine, branchSimulator, packFlightTest.
- Observations: none.

### src/web/src/sim/branchSimulator.ts (546 lines) [tracked]
- Purpose: ADV-01 deterministic counterfactual "what-if" branching — event-based checkpoint reconstruction + timeline simulation + one-off worker runner.
- Key exports: `BranchEvent`, `MissionEvent`, `BranchSeriesPoint`, `BranchSummary`, `BranchResult`, `reconstructCheckpoint()`, `runCounterfactual()`, `runCounterfactualAsync()`, `MAX_BRANCH_HORIZON_SECONDS=7200`, `BRANCH_WORKER_TIMEOUT_MS=60000`, `BranchSimulationTimeoutError`, `BranchSimulationRuntimeError`.
- Contracts: `STEP_S=0.1`, 1 Hz sampling (`SAMPLE_EVERY_N_STEPS=10`), settle = <0.005 °/s sustained 3 samples; strictly-before-fork events fold into the checkpoint, at-or-after apply post-fork; purge replay uses engine constants (18.2 base, 0.12 bar/s, 1.5 bar relief, clear ≤21.0); clearing commands table mirrors executeCommand; reconstruct stamps CHECKPOINT_VERSION and missionStartMs; horizon must be finite positive ≤7200 (RangeError); D-45: timeout/RuntimeError must NOT rerun on main thread, spawn failures may. Pinned by branchSimulator.test.
- Cross-refs: physics.worker (branch message), MissionDebriefModal via runCounterfactualAsync; imports physicsEngine.
- Observations: module doc says three documented approximations but lists three bullets well; `simulateTimeline` accepts `events` and applies at each sample time with `<= t + 1e-9` — an event exactly at the final sample tick is applied, fine. `reconstructCheckpoint` `frameState.timestamp` used to back-derive startTime — sound given engine semantics.

### src/web/src/sim/packFlightTest.ts (543 lines) [tracked]
- Purpose: ADV-06 physics-grounded scenario-pack validation ("flight testing") — headless twin replays a pack's fault + checklist.
- Key exports: `FlightTestConfig`, `FlightTestStep`, `AlarmTiming`, `FlightTestReport` (incl. `vehicleId` DEFECT-2), `FlightTestScenario`, `flightTestScenario()`, `flightTestScenarioAsync()`, `parseCommandSnippet` re-export (D-56: one parser), `FLIGHT_TEST_WORKER_TIMEOUT_MS=90000`, `FlightTestTimeoutError`, `FlightTestRuntimeError`.
- Contracts: tick clamped to [1e-3, 10] s with a console.warn (W59 non-termination guard); step turn begins only after the fault MANIFESTS (first warn/crit alarm) and prior step executed; deltaS measured from manifest for the first step; PROGRESS_WINDOW_TICKS=500; POST_PROCEDURE_OBSERVE_TICKS=300; pass = !aborted && no unreachable step && all steps done && within time && ≥1 alarm && injected; `vehicleId` read off the twin actually built (null ⇒ default model flew). D-45 no-rerun contract same as branch. Pinned by packFlightTest.test.
- Cross-refs: physics.worker (flightTest message), ScenarioAuthoringModal; imports physicsEngine and components/mcc/commandConsoleLogic.
- Observations: `flightTestScenario` holds the whole alarm list scan per tick (`twin.getAlarms()` clones) — O(alarms) per tick; acceptable scale.

### src/web/src/sim/attitudeModes.test.ts (218 lines) [tracked]
- Purpose: T2-B1 — pins that each accepted SET_ATTITUDE_MODE flies its own law, NadirPointing's trajectory is a verbatim pre-fix golden, unmodelled modes are honestly rejected.
- Contracts pinned: SunPointing/TargetTracking separate from NadirPointing within 50×1 s ticks; NADIR_GOLDEN 50-sample [0.082,−0.041,0.153]; unknown mode → success:false naming all six supported modes, state untouched; `{mode:42}` refused; missing params default NadirPointing.
- Cross-refs: physicsEngine.
- Observations: RESOLVED (T2-B1 landed, commit 17e0904d): engine case physicsEngine.ts:1119-1154 REFUSES unknown/non-string modes with success:false CMD REJ naming the six supported modes (:1133-1137); omitting mode keeps NadirPointing default (:1129-1132). physicsEngine.test.ts pins same contract (:48-54,:56-64,:66-70,:72-75). Suites agree; former contradiction closed.

### src/web/src/sim/batteryTopology.test.ts (150 lines) [tracked]
- Purpose: T2-5 — pins the parallel-string battery topology via source contracts (`physicsEngine.ts?raw`) plus measured identities.
- Contracts pinned: busV × busI ≈ 105 W; totalVoltageV × busI ≈ 61.5 W is display-only; eclipse bus product == |netPowerWatts| ≈ 105 W; per-cell share = busI / activeCells; exact source statement `const perCellShareAmps = activeCells.length > 0 ? busCurrentAmps / activeCells.length : 0;` must exist; forbidden phrases (4S1P / "cells in SERIES") must not appear anywhere in the engine source.
- Cross-refs: physicsEngine (raw import via `?raw`).
- Observations: none.

### src/web/src/sim/branchSimulator.test.ts (287 lines) [tracked]
- Purpose: W59 branchSimulator coverage — injection replay, re-injection in place, at-fork boundary, clearing-command table, purge arithmetic, shedding latch, R-TR-3 version stamp, 3D-I4 epoch.
- Contracts pinned: see branchSimulator.ts above; plus numeric purge cases (25.7 bar keeps fault; recent injection clears on first vent; 7 purges clear a 2× ramp).
- Cross-refs: branchSimulator, physicsEngine.
- Observations: none.

### src/web/src/sim/checkpointContract.test.ts (124 lines) [tracked]
- Purpose: 3D-I4/I5 — A/B determinism of restore (300→400 step 21-double vectors identical) and schema-version refusal.
- Contracts pinned: restored twin must continue the same trajectory bit-for-bit (`Object.is` per field); checkpoint stamps a numeric `version`; version 999 restore throws `/checkpoint version/i`.
- Cross-refs: physicsEngine, spacecraftModels.
- Observations: none.

### src/web/src/sim/eclipseEpochDoy.test.ts (104 lines) [tracked]
- Purpose: T2-6 — eclipse day-of-year must derive from the UTC calendar (source contract + behaviour).
- Contracts pinned: no `new Date(x.getFullYear(),0,0)` shape in engine code (comments stripped before scan); `const doy =` lines must use `getUTCFullYear|Date.UTC(|dayOfYear(`; no `getTimezoneOffset`; forced-eclipse verdicts stable across Dec 31/Jan 1 UTC boundary.
- Cross-refs: physicsEngine raw + live.
- Observations: none.

### src/web/src/sim/fallbackOrbitModel.test.ts (201 lines) [tracked]
- Purpose: hardens the unexercised sine-fallback orbit path.
- Contracts pinned: i=0 stays on equator at all phases; 53° band ±53; 97.4° SSO bounded by 180−i=82.6; fallback latitude ≡ `groundTrackLatitudeDeg(t, inc, 95.2)` term-for-term; longitude stays [0,360); manual-rate yaw wrapped (−180,180]; invalid `orbitalPeriodMin` (0/−1/NaN/±Inf) normalizes to 95.2.
- Cross-refs: physicsEngine, spacecraftModels, utils/groundTrack.
- Observations: none.

### src/web/src/sim/groundStationSeed.test.ts (108 lines) [tracked]
- Purpose: pins groundStationSeed's registry merge and loud mismatch guard.
- Contracts pinned: one entry per id in registry order; metadata verbatim; exactly one in-pass station = first; durations in (300,700) s; fresh arrays per call; mocked-missing id throws `/port-blair/`.
- Cross-refs: groundStationSeed, data/groundStations.
- Observations: none.

### src/web/src/sim/healthPenaltyTruth.test.ts (124 lines) [tracked]
- Purpose: T2-3 — a clear charges what the fault actually paid, never the type maximum.
- Contracts pinned: warn-only RW-2 (H1≈85) never dips below H1 on clear and then monotonically recovers; two-fault clearAll (H1≈20) never floors below 20; gauge decays but never ratchets down.
- Cross-refs: physicsEngine.
- Observations: none.

### src/web/src/sim/orbitPropagator.test.ts (91 lines) [tracked]
- Purpose: W59 — corrupt TLE ⇒ null, never NaN-poisoned object; failure reported with context.
- Contracts pinned: BAD TLE → propagate null; valid TLE → all four fields finite; console.warn names orbitPropagator/unusable element set; hasUsableTle latches/clears; setTle poisons then recovers.
- Cross-refs: orbitPropagator.
- Observations: none.

### src/web/src/sim/packFlightTest.test.ts (114 lines) [tracked]
- Purpose: W59 — flight test time-boundedness for any tickSeconds incl. 0/negative/NaN, clamp is warned, deterministic report.
- Contracts pinned: zero/negative/NaN tick returns finite simulation; clamp warning matches /tickSeconds/i and /non-terminating|clamped/; healthy tick produces no warning; identical inputs ⇒ toEqual reports.
- Cross-refs: packFlightTest.
- Observations: none.

### src/web/src/sim/physics.worker.test.ts (375 lines) [tracked]
- Purpose: W59 — worker protocol coverage (snapshot shape, M1 no-advance, RPC dispatch, ticker lifecycle, branch/flightTest one-offs, vehicleId discrimination).
- Contracts pinned: snapshot carries state/alarms/missionStartMs/wallMs/checkpoint; `request` does not advance mission time; 3D-I2 reference-sharing (wire clone one shared copy, worker state untouched); executeCommand ACK then snapshot; unknown method ok:false + no snapshot; exportCheckpoint round-trips; engine CMD REJ is ok:true/success:false; start/stop ticker discipline; double start no 2× rate; branch deterministic; flightTest vehicleId === requested model.
- Cross-refs: physics.worker, workerHarness, spacecraftModels, packFlightTest.
- Observations: none.

### src/web/src/sim/physicsEngine.lane4.test.ts (239 lines) [tracked]
- Purpose: LANE-4 — live-feed cache TTL + gateway stale verdict; parser freshness pass-through.
- Contracts pinned: fresh capture paints & fresh; after TTL value retained but marked stale with age ≥ TTL; stable-but-fresh stays fresh; poll silence expires on TTL alone; gateway stale honored before TTL; determinism-locked twin leaves freshness fields undefined; parser returns undefined (not false/0) for absent freshness; rejects non-boolean stale/NaN age.
- Cross-refs: physicsEngine (fake timers + fetch stub).
- Observations: none.

### src/web/src/sim/physicsEngine.test.ts (363 lines) [tracked]
- Purpose: W59 command-dispatch table coverage + W61 dt validation/clamp + model swap.
- Contracts pinned: see physicsEngine command list; lines 48–73 pin the T2-B1 SET_ATTITUDE_MODE refusal contract: accepts every advertised mode (:48-54), REFUSES an unknown mode with success:false + mode unchanged (:56-64), defaults to NadirPointing only on omission (:66-70), and refuses a non-string mode param (:72-75) — agreeing with attitudeModes.test.ts (both tracked).
- Cross-refs: physicsEngine, spacecraftModels.
- Observations: see attitudeModes.test.ts above — the former contradiction is RESOLVED (T2-B1 landed, commit 17e0904d; finding 1 closed).

### src/web/src/sim/physicsTickCloneBudget.test.ts (305 lines) [tracked]
- Purpose: 3D-I2 — exactly ONE state-graph copy per worker tick (was 3); snapshot immutability; failover fidelity; determinism hashes.
- Contracts pinned: engine-side `structuredClone` calls per tick = 0, wire distinct state objects = 1; checkpoint tickIndex sequence [0..5] with mutation-ack snapshot at 0; wire-cloned snapshot seeds a failover twin exactly; mutation of delivered snapshot can't corrupt engine; two twins same FNV-1a hash; two workers byte-identical `JSON.stringify(state)`.
- Cross-refs: physics.worker, physicsEngine, twinTransport (buildTwinCheckpointSeed), workerHarness.
- Observations: none.

### src/web/src/sim/propulsionRecovery.test.ts (168 lines) [tracked]
- Purpose: SCN-PROP-04 — the propulsion recovery tail (purge → decay to nominal envelope, monotone, finite, re-inject owns telemetry, mid-tail checkpoint re-synthesizes).
- Contracts pinned: post-purge settles within [nominalMin, nominalMax] of FOD_THRESHOLDS.tankPressure; monotone below warning; stable after tail retires; restore re-synth; pack params `{pressure_ramp_rate_bar_per_sec:0.12, terminal_pressure_bar:22.5}`.
- Cross-refs: physicsEngine, @shared/fodThresholds.
- Observations: header says the tail decays toward the seeded nominal 18.2 bar; the engine actually targets 16.5 bar (physicsEngine.ts:829-833, W59/SCN-PROP-04) and the assertions only check the FOD envelope, so the doc's "toward 18.2" narrative is stale but the pins hold.

### src/web/src/sim/recoveryTailRestore.test.ts (216 lines) [tracked]
- Purpose: T2-2 — comms/bus/sensor/RW-4-spinup tails survive checkpoint restore (the four tails the old restore path lacked).
- Contracts pinned: mid-tail fork continues decay and snaps to nominal (30 dBm, 28.12 V, 21.4 °C, 1800 rpm/0.40 A/nominal) within 11 s.
- Cross-refs: physicsEngine.
- Observations: none.

### src/web/src/sim/rw2DebounceWindow.test.ts (193 lines) [tracked]
- Purpose: DEFECT-1 — the RW-2 FOD window counts CONSECUTIVE frames; re-armed on clear and model swap.
- Contracts pinned: separated single-frame excursions never latch warn; a sustained run still latches; clearAllFaults zeroes the window and a re-injected fault earns its own latch; setSpacecraftModel zeroes it; after tail the wheel is nominal with draw ≤ nominalMaxAmps+0.01.
- Cross-refs: physicsEngine, spacecraftModels, @shared/fodThresholds.
- Observations: none.

### src/web/src/sim/starTrackerRecovery.test.ts (154 lines) [tracked]
- Purpose: WEB-B2 asymmetry — STAR_TRACKER_LOCK_LOSS recovers on generic clear (tail), re-inject re-owns, mid-recovery restore re-synthesizes.
- Contracts pinned: after clearAllFaults/clearFault + 11 s tail: locked, validRate, status nominal, trackedStars == seed count (18); re-injection re-degrades; restored fork recovers.
- Cross-refs: physicsEngine.
- Observations: none.

### src/web/src/sim/twinCheckpointEpoch.test.ts (297 lines) [tracked]
- Purpose: 3D-I4 remainder — checkpoint carries the mission epoch; failover continues on producer clock.
- Contracts pinned: restored twin (booted 20 min late) tracks producer exactly per 21-double vector; both export variants stamp the same epoch; absent epoch keeps restoring twin's; transport restores the epoch into the ENGINE (not display-only); legacy seed-level epoch bridged; AutoTwinTransport failover keeps the worker clock end-to-end.
- Cross-refs: physicsEngine, spacecraftModels, twinTransport.
- Observations: header cites `missionStartMsOverride` in twinTransport which has been removed (the header documents the pre-fix state; not a defect).

### src/web/src/sim/twinTransport.test.ts (352 lines) [tracked] [modified]
- Purpose: W59 failover-replay semantics + R-TR-3 seed version stamping.
- Contracts pinned: a clear the worker already absorbed is not replayed; a clear before worker death is NOT resurrected (friction stays 0.011 at precision 8); a clear for a still-active seed fault replays (friction decays, health > 50); inject+clear in same window nets clear; an injection the seed carries is collapsed; model-swap ordering (setSpacecraftModel posted before injectFault); dual-model swap capture before/after; seed version === CHECKPOINT_VERSION on both branches; restored fallback accepts seed.
- Cross-refs: twinTransport, physicsEngine.
- Observations: none.

---## src/web/src/state/ (26 files)

### src/web/src/state/twinStore.ts (1545 lines) [tracked]
- Purpose: module-singleton owner of the twin tick pipeline — consumes transport snapshots, maintains the 12-channel ring buffer, 1 Hz history, mission journal, AAR records, scenario surface and multiplayer room integration.
- Key exports/symbols: `class TwinStore`, `twinStore` singleton, `TwinSnapshot` interface, `twinStore.transport`, `twinStore.twin` compatibility facade (`injectFault/clearAllFaults/executeCommand/acknowledgeAlarm/setSpacecraftModel/getAlarms/getActiveFaults`), actions `handleSelectScenario`, `handleSelectSpacecraft`, `handleAddCustomScenario`, `handleRestartScenario`, `handleScenarioComplete`, `setAarRecord`, `getAarRecord`, `getLastAarPersist`, `getMissionEventJournal`, `subscribe`/`subscribeThrottled`, `startTicker`/`stopTicker`, `startHosting`/`stopHosting`, `startFollowing`/`stopFollowing`, `setIsLive`, `handleSeek`, `dispose`.
- Contracts/invariants:
  - Ring buffer (600 cap, 12 channels), history capped at `HISTORY_CAP = 120` sampled 1 Hz (`HISTORY_SAMPLE_EVERY_N_TICKS = 10`), journal capped at `MISSION_EVENTS_CAP = 5000`.
  - W59-3 honesty: an ABSENT wheel records `NaN` (missing-data sentinel), NEVER a nominal seed. Pinned by twinStore.staleRefs.
  - `getMissionEventJournal()` must hand out a fresh copy each read (never the live buffer). Pinned by twinStore.staleRefs W59-E.
  - AAR producer: `subsystemIntegrityPcts.adcs` is `NaN` when no active wheel, never a fabricated 0; a new AAR record bumps `aarGeneration` so a late persist cannot overwrite a newer run's outcome. Pinned by twinStore.aarIntegrity.
  - Scenario switch: real id change clears the AAR record; same-id restart preserves it (explicit clear in handleRestartScenario). Spacecraft swap ALWAYS clears it. Startup + scenario fault timers are disarmed on new-run boundaries. Pinned by twinStore.staleRefs W59-1/W59-C/W59-D.
  - Room RBAC (S1 B-1): `instructor` full, `trainee` only `TRAINEE_ALLOWED_COMMANDS`, any other/missing role fails closed; host-command and remote-effect handlers are SYNCHRONOUS so `socketService.notify()` try/catch can catch them. Pinned by twinStore.boot + twinStore.commandVocabulary.
  - G2 D1: an active-profile fault exclusion refuses the injection and NAMES it (never a silent fallback).
- Cross-refs: imported by twinStoreHooks, App, MissionDebriefModal, campaign, tests; depends on transport, ringBuffer, faultRouting, scenarioLibrary, scenarioPackService, aarPersist, socketService, voiceIO, shared successCriteria/faultNames/commandVocabulary.
- Observations:
  - Indentation scar around lines 543-548: the `this.commit(...)` call is followed by a brace at column 0 — formatting residue from an edit.
  - Lines 821-825 (inside `handleSelectScenario`, the `transport.clearAllFaults()` comment + call) are indented two spaces deeper than their siblings — cosmetic paste residue.
  - Host-command vocabulary gap on the instructor path is DELIBERATELY pinned as current behaviour in twinStore.commandVocabulary.test.ts — a non-empty unknown command name reaches the engine unvalidated (documented gap, not a fix target here).

### src/web/src/state/windowManager.ts (1239 lines) [tracked]
- Purpose: OS-like MCC window manager — pure layout ops plus a singleton store with viewport awareness, virtual desks and per-position persistence.
- Key exports/symbols: types `WinRect`, `WindowState`, `WindowLayout` (with `focusedId`), `SnapZone`, `SnapLayoutPanelZone`, `TileMode`, `DeskName`; constants `MIN_WIN_W=280`, `MIN_WIN_H=160`, `SNAP_EDGE_PX=12`, `SNAP_GUTTER_PX=8`, `CASCADE_*`, `DESKS`, `WM_STORAGE_PREFIX='orbitdeck.wm.'`, `WM_STORAGE_GLOBAL_KEY`, `DEFAULT_VIEWPORT`; pure ops `openWindow/closeWindow/focusWindow/noteFocusedWindow/moveWindow/resizeWindow/toggleMaximize/toggleMinimize/snapZoneFor/applySnap/snapLayoutRect/snapToLayout/tileLayout/refitViewport/cascadeRect/bringToFrontOrder/moveToDesk/emptyLayout`; `serialize`/`deserialize`/`deserializeV2`; `WindowManagerStore`, `windowManager` singleton.
- Contracts/invariants:
  - Every pure op returns the SAME layout reference on a no-op (unknown id / no change); inputs never mutated.
  - `focusedId` is a POINTER: only names a live window; dropped on close/move/deserialize when stale; `focusWindow` raises AND records; `noteFocusedWindow` records without restacking.
  - restoreRect captured ONCE (re-snap keeps the original float); maximize keeps a snap-captured restoreRect.
  - `refitViewport`: maximized + snap-zone-geometry windows re-fit; floats and tiles do not.
  - Serialization: garbage to null, never throws; `isRect` bounds 8192x8192 / origin ±20000; on-load clamp to MIN_WIN_W/H; duplicate ids rejected; nextZ >= max(z)+1 enforced; v2 envelope `{v:2, desk, byDesk}` with legacy v1 (bare layout to MAIN) accepted.
  - Per-position keys via `wmStorageKey(positionId)`; position ops typed `ConsolePositionId`. D-29 per-token subscriptions; D-50 per-listener isolation; `apply()` no-ops on `next === this.state`.
- Cross-refs: WindowManagerShell, consolePositions identity keys, tests; depends only on `types/console`.
- Observations:
  - `moveWindow` clamping: when `loX > hiX` (window wider than viewport minus 60 px) it clamps to `loX` only, so the title bar can sit outside the right edge — a degraded but undocumented case.

### src/web/src/state/missionClock.ts (506 lines) [tracked]
- Purpose: independent TET/MET/T- mission clock with holds, pure `advanceClock` core + 1 Hz ref-counted driver.
- Key exports: `MissionPhase`, `MissionClockState`, `MissionClockDerived`, `MissionClockTick`, `INITIAL_MISSION_CLOCK_STATE`, `deriveClock`, `advanceClock`, `formatMet`, `formatTminus`, `formatClockHMS`, `missionClock` singleton, `MissionClockSnapshot`.
- Contracts/invariants:
  - TET = wall time since epoch (never frozen); MET = time since actual liftoff (frozen during holds); T- freezes on hold, resumes from frozen value; auto-rollover COUNTDOWN to ASCENT pins liftoffAtMs to planned + completed hold offset.
  - NEW-MC-PRODUCER: `startMission`/`startCountdown`/`markLiftoff` reject non-finite args as dev-warned no-ops; `setPhase('HELD')` rejected; post-liftoff `markLiftoff` no-op; setPhase during HELD parks `pendingPhase` (latest wins), applied by resume.
  - Driver publishes only when `sameTick` differs (NaN-aware); persisted state is `stateOnly` (derived fields stripped).
  - `deriveClock` with a corrupt reference still yields NaN tMinusSeconds (pure-function contract; the store can no longer produce it). Pinned by missionClock.publish.
- Cross-refs: useMissionClock; formatters used by HUD/timeline/voice.
- Observations: none.

### src/web/src/state/pollSequencer.ts (372 lines) [tracked]
- Purpose: GO/NO-GO poll rounds with deterministic seeded console answers.
- Key exports: `PollConsole`, `PollResponse`, `PollPhase`, `PollState`, `mulberry32`, `SeededDraw`, `seededConsoleDraws`, `consoleDeadlineMs`, `initialPollState`, `isAnswered`, `isAllGo`, `startPoll`, `respond`, `autoRespondNext`, `abortPoll`, `resetPoll`, `pollSequencer` singleton, `PollSnapshot`.
- Contracts/invariants: mulberry32 seeded `(roundId ^ 0x5f3759df)`, never Math.random; delays 300–1800 ms; NOGO 8% / STANDBY to 24% cumulative / GO; memo per (roundId,count) capped at 64; ABSOLUTE deadlines from startedAtMs + cumulative delays (late observation cannot shift later slots); `resetPoll` deliberately returns roundId to 0 so a reset replay is bit-identical (K1-17; first round is 1). Pinned by pollSequencer.test incl. pinned literals (delays [1458,804,1068], answers [GO,GO,NOGO]).
- Cross-refs: usePollSequencer, GoNoGoPoll.
- Observations: K1-17 documents a known consumer defect at GoNoGoPoll.tsx:107-113 (dedup keyed on roundId alone, which repeats after reset) — flagged there deliberately.

### src/web/src/state/telemetryStore.ts (515 lines) [tracked]
- Purpose: zustand store for live space-weather telemetry + feed-health lifecycle + visibility-aware polling.
- Key exports: `TelemetrySnapshot`, `TelemetryFeedState`, `TELEMETRY_STALE_AFTER_FAILURES=2`, `INITIAL_FEED_STATE`, `__test` mutators, `useTelemetryStore`, selectors (`selectKp/Xray/SolarWind/F107/Tles/TelemetryVersion/TelemetryFeed`), `FeedFreshness`, `selectFeedFreshness`, `TELEMETRY_POLL_MS=5000`, `isTelemetryRefreshInFlight`, `refreshTelemetrySnapshot`, `startTelemetryPolling`, `refreshDatasetPresence`.
- Contracts/invariants:
  - `refreshTelemetrySnapshot` counts each poll exactly once: `snapshotCommitted`/`failedMarked` bookkeeping means a subscriber throw during a SUCCESSFUL poll never records a failure (no false STALE), and a failed poll counts once; the function never rejects.
  - WEB-B21 in-flight guard skips overlapping refreshes; reopens in `finally`.
  - Polling pauses while `document.visibilityState === 'hidden'`; visible edge fetches immediately. Pinned by telemetryStore.polling.
  - `selectFeedFreshness` memoised on `snapshot.version`; absent feed yields `{stale:false, ageMs:null}` (silence is not staleness). Pinned by telemetryStore.lane4.
  - `refreshDatasetPresence` only blames setup when `probed` is true. Pinned by telemetryStore.test.
- Cross-refs: App boot, SpaceWeatherHUDModal, ConsoleLayout; depends on liveTelemetryService.
- Observations:
  - The zustand state still carries deprecated `_setSnapshot/_markLive/_markFailed/_markDatasetsMissing/_reset` entries that duplicate the module-private mutators — and the store copy `_markLive` (lines 219-232) does NOT clear `lastError` while the private `markLive` (172-187) does. Production goes through the private path; the duplicated entries are a latent drift trap.

### src/web/src/state/trendRecorder.ts (615 lines) [tracked]
- Purpose: 30-minute per-channel trend history via real ring buffers fed by one lazy twinStore subscription.
- Key exports: `TREND_CHANNEL_IDS` (10), `TREND_RING_CAP=1800`, `TREND_TRACE_CAP=4`, `toggleChannel`, `TrendRing`, `TrendRings`, `createTrendRings`, `ingest`, `TrendStats`, `stats`, `TrendFeedSnapshot`, `TrendFeedSubscribe`, `TrendRecorder`, `getTrendRecorder`, `noteMissionReset`, `startTrendRecorder`, `disposeTrendRecorder`.
- Contracts/invariants: 1 Hz dedupe on newest frame timestamp; restart detection via history-length drop (timestamp-rewind as safety net); publish gate keys on monotonic `TrendRing.writes` (NOT `count` — a count-based gate froze the recorder at the 30-minute mark, W59); channels sample through `getPanelExtractor` (recording > profile > catalog) so trends never disagree with strips (MCC F5); K1-11 arm token cancels mid-import attach + seed. Pinned by trendRecorder.test and snapshotStability.
- Cross-refs: useTrendRecorder, data/channelResolver, twinStore (dynamic import only).
- Observations: none.

### src/web/src/state/twinStoreHooks.ts (509 lines) [tracked]
- Purpose: `useSyncExternalStore` slice hooks over twinStore with signature-cached stable identities + rAF frame coalescing.
- Key exports: `frameCoalescedSubscribe`, `useTwinSlice`, `useTwinState`, `useTwinAlarms`, `useTwinAttitude`, `useTwinPower`, `useTwinHealth`, `useTwinMissionClock`, `useTwinReactionWheels`, `useTwinOrbitStatic`, `useTwinRw2Telemetry`, `useTwinViewerPins`, `useTwinReplay`, `useTwinScenario`, `useTwinAarRecord`, `useTwinStateRef`, `useTwinTicker`.
- Contracts/invariants: `getSnapshot` is a PURE cache read (no recompute/write during render); cache refreshed eagerly at subscription time and in the coalesced flush using the NEWEST committed selector closure; bounded signature formatting via `n(v,k)`; alarms signature includes `cleared`; `useTwinReplay` keys on newest-frame timestamp (survives HISTORY_CAP saturation); NO-DATA honesty (null, never a seed). Pinned by twinStoreHooks.test/stability and snapshotStability.
- Cross-refs: ConsoleLayout, viewer, panels; depends on twinStore + types.
- Observations: none.

### src/web/src/state/modalStore.ts (91 lines) [tracked]
- Purpose: zustand registry of modal visibility (21 ModalIds) plus the debrief fork preselect.
- Key exports: `ModalId`, `useModalStore`, `isModalOpen`, `closeModalId`, `openModalId`, `isAnyModalOpen`.
- Contracts/invariants: `open[id] === true` strictness; `closeModal` deletes the key (never stores false) while `toggleModal` stores an explicit false; no-op actions preserve the open-map identity; `requestDebriefFork` opens the debrief and the fork time survives close; fork time 0 honoured. Pinned by modalStore.test.
- Cross-refs: ModalLayer/ModalChrome, layout/modalRegistry.
- Observations: header states the AAR dialog is deliberately NOT flag-driven (aarRecord presence) — consistent with twinStore.

### src/web/src/state/modalStore.test.ts (237 lines) [tracked]
- Purpose: W59 — modalStore's visibility basics, no-op identity preservation, debrief fork handoff, isAnyModalOpen strictness, and reset isolation.
- Key exports: none (suite).
- Contracts pinned: every ModalId round-trips; openModal on an already-open modal returns the SAME state object; closeModal on a closed id leaves the map untouched; a real close deletes the key (never stores false) while toggleModal stores an explicit false; requestDebriefFork seeds the time and keeps it after close; fork time 0 honoured; isAnyModalOpen inherits the strict `=== true` rule; the reset helper closes everything.
- Cross-refs: modalStore.
- Observations: none.

### src/web/src/state/recordingStore.ts (141 lines) [tracked]
- Purpose: module-level imported-recording source — a THIRD channel-value source consulted by the resolver.
- Key exports: `subscribeRecording`, `getRecordingRevision`, `subscribeRecordingClock`, `getRecordingClockRevision`, `loadRecording`, `clearRecording`, `getRecording`, `hasRecording`, `getRecordingClock`, `setRecordingClock`, `recordingExtractor`.
- Contracts/invariants: separate revision channels (load/clear vs playhead) so series scans and point-in-time readers each pay only their own churn (R-TR-1); clock clamped into the recording span and deduped; `recordingExtractor` returns `NaN` for a missing sample (never 0).
- Cross-refs: data/channelResolver, trendRecorder, panelSampling and their tests.
- Observations: none.

### src/web/src/state/twinStore.staleRefs.test.ts (814 lines) [tracked]
- Purpose: W59 stale-reference/honesty regressions — AAR retirement on scenario/spacecraft switch, setScenarioList re-pointing, ring-buffer NO-DATA for absent wheels, fault-timer teardown, journal hand-out copies.
- Contracts pinned: see twinStore; includes positive controls for every suppression case.
- Cross-refs: twinStore (socketService mocked).
- Observations: none.

### src/web/src/state/twinStore.boot.test.ts (339 lines) [tracked]
- Purpose: K1-12 — boot scenario-pack rejection logs through the `[twinStore]` console.error channel exactly once and still rejects for awaiting callers; host-command/remote-command RPC rejections are handled; the host-command handler must remain synchronous.
- Contracts pinned: BOOT_LOG line; `refreshScenarioPacks()` still rejects; `[twinStore] Remote command '…' failed to execute`; `[twinStore] Host command '…' failed to execute`; handler constructor name Function.
- Cross-refs: twinStore; scenarioPackService/socketService mocked.
- Observations: none.

### src/web/src/state/twinStore.commandVocabulary.test.ts (205 lines) [tracked]
- Purpose: pins the CURRENT host-command vocabulary gap — instructor-issued unknown command names forward to the engine unvalidated; empty names dropped; trainee allowlist enforced.
- Contracts pinned: forwarding lengths 1 (instructor unknown) / 0 (empty) / 0 (trainee unlisted) / 1 (trainee allowed).
- Cross-refs: twinStore, @shared/commandVocabulary.
- Observations: none (deliberate current-behaviour pin).

### src/web/src/state/twinStore.aarIntegrity.test.ts (247 lines) [tracked]
- Purpose: W59 — AAR `subsystemIntegrityPcts.adcs` never fabricated/non-finite; persist durability with a generation guard and never fatal.
- Contracts pinned: all wheels inactive yields NaN; NaN wheel health yields NaN; real means 99 and 73; stale persist dropped; persist failure never throws.
- Cross-refs: twinStore; aarPersist mocked.
- Observations: none.

### src/web/src/state/missionClock.test.ts (425 lines) [tracked]
- Purpose: M02 clock core + driver lifecycle + A05 sequencer-race fixes.
- Contracts pinned: derivations; hold freeze/resume math; auto-rollover; formatter edges; ref-counted driver; setPhase defer/HELD rejection; post-liftoff markLiftoff no-op; hold spanning planned rollover suppresses it (MINOR-5); duplicate-listener independence (MINOR-6).
- Cross-refs: missionClock.
- Observations: none.

### src/web/src/state/missionClock.publish.test.ts (309 lines) [tracked]
- Purpose: V1/NEW-MC-PRODUCER — pure deriveClock NaN contract, action-boundary finiteness guards, frozen-corrupt-clock no-republish.
- Contracts pinned: corrupt liftoffAtMs yields NaN tMinusSeconds (pure); -Infinity yields +Infinity metSeconds; store actions reject NaN/±Inf with dev warnings; hostile sweep publishes only finite numbers.
- Cross-refs: missionClock.
- Observations: none.

### src/web/src/state/pollSequencer.test.ts (471 lines) [tracked]
- Purpose: M06 — reducer coverage, deterministic seeded rounds, K1-17 reset-seed replay contract, A04 absolute deadlines, store subscription semantics.
- Contracts pinned: see pollSequencer; plus pinned round-1 literals.
- Cross-refs: pollSequencer.
- Observations: none.

### src/web/src/state/windowManager.test.ts (1805 lines) [tracked]
- Purpose: W4A/W5/W6/W7/A01/D-40/W54-M8/C04 — full windowManager coverage: pure ops, purity, persistence, desks, cross-desk moves, focus, per-position keys.
- Contracts pinned: see windowManager; includes a K1-16 note that an earlier assertion compared a snapshot to itself (fixed by capturing version before the rejected load).
- Cross-refs: windowManager, consolePositions.
- Observations: none.

### src/web/src/state/telemetryStore.test.ts (404 lines) [tracked]
- Purpose: W59 — feed-health contract, selector stability, WEB-B21 in-flight guard, store-write throw containment, dataset presence.
- Contracts pinned: see telemetryStore.
- Cross-refs: telemetryStore; liveTelemetryService mocked.
- Observations: none.

### src/web/src/state/telemetryStore.polling.test.ts (127 lines) [tracked]
- Purpose: I10 — visibility-aware 5 s poll.
- Contracts pinned: boot fetch runs even hidden; no polls while hidden; visible edge refetches immediately; teardown stops interval + listener.
- Cross-refs: telemetryStore.
- Observations: none.

### src/web/src/state/telemetryStore.lane4.test.ts (153 lines) [tracked]
- Purpose: LANE-4 — per-feed freshness into the store.
- Contracts pinned: ageMs/stale survive; per-feed isolation; absent feed is not stale with null age; stable selector identity; `_reset` drops the memo.
- Cross-refs: telemetryStore.
- Observations: none.

### src/web/src/state/trendRecorder.test.ts (490 lines) [tracked]
- Purpose: D30 pure-core coverage + D-29 subscriptions + K1-11 arm cancellation + MCC F5 recording seam.
- Contracts pinned: see trendRecorder.
- Cross-refs: trendRecorder, data/telemetryRecording, recordingStore.
- Observations: none.

### src/web/src/state/snapshotStability.test.ts (610 lines) [tracked]
- Purpose: W59 — `Object.is` stability across missionClock, pollSequencer, trendRecorder, windowManager, modalStore; trendRecorder zero-sample frames and ring-saturation publishing.
- Contracts pinned: see above.
- Cross-refs: all state stores, data/channelCatalog.
- Observations: header line 24 cites `src/hooks/useMissionClock.ts` etc. as call sites (these hook files exist — see hooks section).

### src/web/src/state/twinStoreHooks.test.tsx (527 lines) [tracked]
- Purpose: NEW-TSH-1 — getSnapshot purity, stable identity, signature-fold render counts, StrictMode, NEW-POSCELL cell-by-id, N4 newest-closure contract.
- Cross-refs: twinStoreHooks, twinStore.
- Observations: none.

### src/web/src/state/twinStoreHooks.stability.test.tsx (539 lines) [tracked]
- Purpose: W59 — every hook's captured getSnapshot must be Object.is-stable; F2 frame coalescing.
- Cross-refs: twinStoreHooks (react module mocked to tap useSyncExternalStore).
- Observations: none.

### src/web/src/state/en6FollowerFrameContract.test.ts (116 lines) [tracked]
- Purpose: EN-6 — follower 3D frame fidelity via the real mirror path; staleness guard (lower/NaN ts dropped); mission-time flow.
- Cross-refs: twinStore (socketService mocked).
- Observations: none.

---## src/web/src/services/ (38 files)

### src/web/src/services/liveTelemetryService.ts (982 lines) [tracked]
- Purpose: all external/live telemetry access — NOAA Kp/X-ray, ISS proxy, OPS-SAT and ESA-ADB paginated walks, unified `/api/streams/live`, fleet TLEs, checkpoint/room-adjacent reads, and the boot dataset-presence probe.
- Key exports: interfaces `LiveSatelliteFrame`, `LiveStreamData`, `ServerIssPosition`, `FleetTle`, `EsaAdbCatalog`, `EsaAdbPage`, `EsaAdbTaxonomy`, `DatasetPresence`; `parseKpFromNoaa` (B-08, accepts SWPC tuple and object forms); `liveTelemetryService` singleton; `probeDatasetPresence()`; `__resetDatasetPresenceProbe()`.
- Contracts/invariants: all public-internet fetches carry `AbortSignal.timeout(UPSTREAM_TIMEOUT_MS = 8000)` (D-51); Kp/X-ray caches TTL-gated per field at `CACHED_VALUE_TTL_MS = 10 min` — expiry's ONLY observable is the accessor returning null (NEW-LTS-1: no version counter may come back); `opssatCacheIsFresh()` public stamp gate; OPS-SAT cache: single-flight latch, offset by `pagination.returned`, zero-length advance = wrap to 0 (A-05c), empty page never destroys cache, once-per-outage warn latch cleared only on success; ESA-ADB walk advances by `pagination.totalRows` (W59), missing totalRows keeps the channel (honest degrade); untrusted upstream JSON validated field-by-field (D-09 sibling: finite + domain-bounded, Infinity/NaN rejected); probe memo caches SUCCESS only (A-05d).
- Cross-refs: telemetryStore, physicsEngine, RealDataStreamingModal, ConsoleLayout; tests liveTelemetryService.esaAdb/outage + tests/unit/liveTelemetryService.test.ts.
- Observations:
  - Header at 58-62 cites physicsEngine lines 198-201/735-738 for its cachedLive* residual hazard — stale in two ways: the cachedLive* fields are at physicsEngine.ts:236-237 (capture stamps :251-252, server-stale verdicts :257-258), and :735-738 is now the `approach()` declaration (:738), not a cachedLive site; nearest true sites are the field block :236-258 and the per-tick repaint `applyCachedLiveWeather` :357-376. The hazard itself is closed by LANE-4.
  - `getNextEsaTelemetryFrame` NODATA/ERROR sentinels carry `value: 0` — consumers must exclude by channel name, not value (documented in tests).

### src/web/src/services/socketService.ts (960 lines) [modified]
- Purpose: multiplayer room client — one socket.io connection per tab, one-shot join acks, mirror/host-command/remote-effect wiring, room-scoped token minting, checkpoint REST, wake re-auth.
- Key exports: `HostCommandIntent`, handler types, `configureRoomRole`, `JOIN_FAILURE_CODES`, `isJoinFailure`, `getRoomConnection`, `getRoomRole`, `isRoomConnected`, `WAKE_REAUTH_MIN_INTERVAL_MS`, `shouldReauthOnWake`, `onSessionState`, `getJoinedRoomId`, `getRoomScopedApiToken`, `onMirrorState`, `onHostCommand`, `onRemoteEffect`, `onRoomError`, `onRoomConnectionChange`, `createRoom`, `joinRoom`, `sendHostState`, `sendHostCommand`, `sendHostRelease`, `saveCheckpoint`, `restoreCheckpoint`, `sendInjectAnomaly`, `sendClearFaults`, `sendTelecommand`, `disconnectFromRoom`.
- Contracts/invariants:
  - `notify()` isolates sync throws AND async-listener rejections (thenable sniff with function check); fan-out stays synchronous.
  - `getRoomConnection` coalesces via `connecting` latch with identity-owned release (W59), generation guard abandons work after `disconnectFromRoom`, 10 s connect timeout retires the socket, handshake budget `MAX_HANDSHAKE_RETRIES=3` per episode (reset on connect, NOT on teardown); `anomaly_broadcast` deliberately UNBOUND (double-delivery defect).
  - joinRoom resolves only when OUR socket id appears in the session state (S1 m-5); rejects only on `isJoinFailure` codes/messages; listeners cleaned on every exit; last join replayed on reconnect.
  - Privileged token mint coalesced (`roomTokenMintInflight`), expiry-tracked, credential replay for registered identities (ADV-09); `isWithinRoomTokenValidity` fails closed on non-finite clock.
  - Wake path: sliding 30 s budget (`shouldReauthOnWake` pure), stamp only on success.
  - All REST calls carry `deadlineSignal(ROOM_REST_TIMEOUT_MS = 10 s)`; 401 retries mint exactly once.
  - `disconnectFromRoom` clears the session token, role, secret, credentials (D-11 kiosk hygiene).
- Cross-refs: twinStore (listener consumers), RoomModal, tests socketService.test/joinFailure; depends on apiAuth, httpDeadline, @shared/roomEvents, @shared/commercial.
- Observations:
  - Lines 34/860+: `ENTITLEMENT_CODES` imported from @shared/commercial — derivation of `JOIN_FAILURE_CODES` is by construction; keep.
  - `getRoomToken` (151-209) has an odd nested re-declaration: `if (roomTokenExpiresAtMs === null) roomTokenCache = token;` at line 199 duplicates the write at 195 — harmless but dead.
  - The privileged mint's `roomTokenCache` is written by BOTH `getRoomToken` and `getRoomConnection` (line 504) — last-writer-wins, benign but worth knowing.

### src/web/src/services/apiAuth.ts (369 lines) [tracked]
- Purpose: cached trainee JWT mint with proactive refresh, 3-strike plateau, generation-owned in-flight latch.
- Key exports: `getApiToken`, `clearApiToken`, `getApiTokenExpiresInMs`.
- Contracts/invariants: ENH-06 refresh margin 5 min; `MAX_CONSECUTIVE_REFRESH_FAILURES=3` then serve last good token (even past its own expiry) — recovery only via `clearApiToken` on 401; a failed refresh while the token is still valid returns the cached token (P1); in-flight latch released ONLY by its owner (`ownsLatch`, generation check) — an abandoned mint can neither steal the latch nor write a strike; NaN clock refuses to reason about expiry (mints, no cache, 10 s NaN-clock coalesce); server expiry NaN/Infinity falls back to 90 min; 2xx-with-unusable-token warns "no usable token" (distinct from "unreachable"). Pinned by apiAuth.test/latch/deadline.
- Cross-refs: consumed by every authed service; depends on httpDeadline.
- Observations: none.

### src/web/src/services/httpDeadline.ts (113 lines) [tracked]
- Purpose: the ONE deadline helper — fresh `AbortSignal.timeout` per attempt + `withDeadline` caller-only bound.
- Key exports: `SERVICE_FETCH_TIMEOUT_MS=10_000`, `deadlineSignal`, `withDeadline`.
- Contracts/invariants: fresh signal per call (a retry can never be handed a spent one); degrade to never-firing controller when `AbortSignal.timeout` missing (hang, not crash); `withDeadline` first-settlement-wins, clears its timer, propagates the work's own rejection. Pinned by httpDeadline.test.
- Cross-refs: apiAuth, socketService, scenarioPackService, commercialService, federatedLearningService.
- Observations: none.

### src/web/src/services/scenarioPackService.ts (273 lines) [modified]
- Purpose: runtime scenario-pack catalogue — fetch, compile-gate, publish, delete.
- Key exports: `ScenarioPack`, `ScenarioPackLoadResult`, `MissingTokenError`, `fetchScenarioPacks`, `loadScenarioPacks`, `publishScenarioPack`, `DeletePackFailure`, `DeletePackResult`, `deleteScenarioPack`.
- Contracts/invariants: every pack goes through the SAME `compileScenario` as the bundled library; a malformed pack element lands in `invalid` (never throws, never costs valid packs — K1-12); `fetchScenarioPacks` uses `withDeadline` race (not a signal) because the one-arg fetch shape is pinned by an out-of-scope test; publish/delete use `authedFetch` with 10 s abort signals; delete returns a tagged reason (`unauthorized/not-found/no-token/network-or-cors/server-error`) with one 401 retry. Pinned by scenarioPackService.packs.test and tests/unit/scenarioPackService.test.ts.
- Cross-refs: twinStore.refreshScenarioPacks, ScenarioAuthoringModal; depends on scenarios/loader, apiAuth, httpDeadline.
- Observations: `fetchScenarioPacks` is the one service call that does not abort its socket (documented NEEDS OUTSIDE CHANGES).

### src/web/src/services/aarPersist.ts (344 lines) [tracked]
- Purpose: POST completed AAR records to the durable store + request the signed export bundle.
- Key exports: `PersistedAarBody`, `newAarId`, `toPersistedAarBody`, `PersistAarResult`, `persistAar`, `SignedAarBundle`, `ExportSignedAarResult`, `exportSignedAar`.
- Contracts/invariants: projection copies ONLY schema fields, omits absent keys (never null — canonical hash rule); `certNumber` + `successAssessment` MUST ride along (hash-covered); persist never throws — no-token/network/http tagged results; signed export refuses an unverifiable bundle (missing recordHash/signature/algorithm), 501 → `no-keys`. Pinned by twinStore.aarIntegrity and certificateHashAgreement (tests/unit).
- Cross-refs: twinStore, QualificationCertificateModal; depends on apiAuth.
- Observations: `persistAar`/`exportSignedAar` do NOT attach `deadlineSignal` (unlike every other service) — a hung `/api/aar` POST leaves the fire-and-forget promise pending forever. Low severity (fire-and-forget) but a house-pattern outlier.

### src/web/src/services/aarHistory.ts (154 lines) [modified]
- Purpose: read back the caller's stored AARs for the pilot report.
- Key exports: `StoredAarRecord`, `AarHistoryEntry`, `FetchAarHistoryResult`, `fetchAarHistory`.
- Contracts/invariants: tagged result, never throws; malformed entries dropped and counted in `skipped`; `total` null when absent (never fabricated); 2xx with wrong envelope = failed read; limit clamped [1,100]. Depends on apiAuth + deadlineSignal.
- Cross-refs: pilot report modal.
- Observations: none.

### src/web/src/services/commercialService.ts (585 lines) [tracked]
- Purpose: commercial client — plans, entitlements (degrading), account/session (refusing), gated usage/audit.
- Key exports: `CommercialApiError`, `isEntitlementCode`, `describeEntitlementError`, `trialEntitlements`, `getCurrentEntitlements`, `getLastEntitlementError`, `subscribeEntitlements`, `resetEntitlementsCache`, `fetchPlans`, `fetchEntitlements`, `refreshEntitlements`, `createAccount`, `createSession`, `fetchUsage`, `fetchAudit`, view types.
- Contracts/invariants: a missing/unreachable commercial API is NORMAL → trial entitlements, never a throw; refusals (`ENTITLEMENT_CODES`) carry code+status and DO throw; `gatedFetch` retries a 401 once with a fresh token, never retries a non-401 refusal; catalogue/limits/features all from `@shared/commercial`, no local price copy. Pinned by commercialService.test.
- Cross-refs: PricingModal, PlanBadge, RoomModal entitlement path.
- Observations: none.

### src/web/src/services/federatedLearningService.ts (540 lines) [tracked]
- Purpose: federated anomaly-detection demo — local delta training, demo aggregator POST, room-scoped rounds.
- Key exports: `FEDERATED_PRIVACY_DISCLAIMER`, `FEDERATED_ROUND_DISCLAIMER`, `FederatedRoundAccounting`, `RoundError`, `FederatedAuthError`, `FederatedUpdate` (with `noiseSigma`, `contributionId`), `GlobalModel`, `ClippedDelta`, `clipDeltaL2`, `FederatedLearningService`, `federatedLearningService`.
- Contracts/invariants: WEB-B15 honesty — noise is privacy-noise, NOT DP (noiseSigma rename is the contract); L2-clip to unit norm BEFORE noise; `MAX_NOISE_SIGMA = 1e-3` influence clamp; WEB-B16 NaN channels skipped (contributing frames only); WEB-B14 EMA baseline local-only; ADV-03 `contributionId` reused verbatim on the 401/403 retry (idempotency); every fetch carries a fresh deadline; offline vs auth-failure distinction preserved (null vs FederatedAuthError); round errors keep the server reason. Pinned by federatedLearningService.test.
- Cross-refs: MLModal/round panel; depends on telemetryRingBuffer, apiAuth, httpDeadline, socketService (dynamic import).
- Observations: none.

### src/web/src/services/mlAnomalyDetectorService.ts (1033 lines) [tracked]
- Purpose: ML anomaly detection facade — worker-only ONNX isolation-forest with an honest z-score fallback.
- Key exports: `SubsystemName`, `MLInferenceResult`, `ModelStatus`, `TRAINED_CHANNEL_DISCLAIMER`, `WINDOW_HEURISTIC_MODEL_TYPE`, `NormalizationSpec`, `getTrainedChannelId`, `MIN_CHANNEL_STD`, `isUsableChannelStd`, `resolveNormalization`, `squashAnomalyScore`, `TestEvaluator`, `MLAnomalyDetectorService`, `mlAnomalyDetectorService`; re-exports from mlWorkerProtocol.
- Contracts/invariants: PERF-02 no main-thread ORT; one lazily-spawned worker, sticky disable after 3 consecutive worker failures (only a genuine result/batchResult clears the count); init budget 120 s, steady 10 s; label domain must be RESOLVED or the trained verdict is refused; named outputs required (no Object.values fallback); K1-04 one window slot per tick (`recordVector` once + `alreadyRecorded`); ENH-08 operator threshold applies only to the z-score decision line; metadata threshold default 0.55; history windows 80 / warmup 20; missing statuses fail to the honest z-score mode; `getWindowDepths` lockstep diagnostic.
- Cross-refs: MLModal, mlInference.worker (via protocol module), data/mlTrainedModelsMetadata.json; tests in tests/unit/mlAnomalyDetectorService.test.ts.
- Observations: none.

### src/web/src/services/mlWorkerProtocol.ts (397 lines) [tracked]
- Purpose: Worker-free protocol types + bookkeeping + label-domain logic shared by the service and the inference worker.
- Key exports: `MAX_FEATURES=26`, `REAL_FEATURE_COUNT=18`, `PAD_FEATURE_COUNT=8`, `PROBE_ANOMALY_LEVEL=10`, `buildProbeRows`, `MODEL_URL_PATTERN`, `isExpectedModelUrl`, `assertInferenceInput`, `validateWorkerProtocolRequest`, request/response types, `WorkerCallTimeoutError`, `WorkerCallBookkeeper`, `LabelDomain`, `resolveLabelDomain`, `isLabelDomainResolved`, `isAnomalyFromLabel`.
- Contracts/invariants: Model URL allowlist `/models/onnx/[A-Za-z0-9._-]+\.onnx`; input gate requires a real `Float32Array` of exactly 26 FINITE elements (AUDIT P2); malformed messages dropped, never replied to; bookkeeper routes by id, failAll rejects all pending, ids never reused; ambiguous label domain THROWS (refuse to guess) — the service falls back to the heuristic.
- Cross-refs: mlAnomalyDetectorService, mlInference.worker.
- Observations: the probe builds 2 rows where row 0 is all zeros and row 1 is `PROBE_ANOMALY_LEVEL` in the 18 real dims only, with the 8 pad dims zero — that matches docstring.

### src/web/src/services/mlInference.worker.ts (196 lines) [tracked]
- Purpose: the ONLY module importing onnxruntime-web; module worker hosting ORT sessions + the label-domain probe.
- Key exports: none (message handler side effect).
- Contracts/invariants: ORT imported lazily on first message; sessions cached per model URL, rejected creations evicted; probe failure PROPAGATES (no session the main thread would advertise); outputs serialized to plain `{data,dims}` objects (structured-clone safe); batch results per-item ok/error; malformed requests dropped; `createSession`/`runOne` route through `assertInferenceInput`.
- Cross-refs: mlAnomalyDetectorService (via protocol), vite worker bundling.
- Observations: none.

### src/web/src/services/voiceIOService.ts (670 lines) [tracked]
- Purpose: voice I/O co-pilot — spoken alarm callouts + push-to-talk matching against the closed command vocabulary.
- Key exports: `matchCommandPhrase` (pure guardrail), `voiceIO` singleton, `VoiceMatch`, `isAffirmation`, `PushToTalkSession`, `RecognizerEvents`.
- Contracts/invariants: matching is exact-phrase or edit-distance ≤2 with a confusability confirm gate (runner-up within 1 of best); a clean match may displace a needsConfirm one only above `MIN_TRUSTED_CONFIDENCE=0.6`; pending confirms are burst-bound; affirmations require the WHOLE utterance to be affirm + ≤2 fillers ("confirm no" must NOT confirm); ownership counter makes `cancelQueuedSpeech` avoid flushing other windows' speech, rolled back on any thrown enqueue; observeAlarms caps only historical ids (never live); `resetSpokenAlarms` on new-run boundaries. Pinned by voiceIOService.test + voiceIOOwnedUtterances.
- Cross-refs: twinStore.ingestSnapshot (observeAlarms), AICoPilot/voice UI.
- Observations: none.

### src/web/src/services/saraswatiToolUseService.ts (515 lines) [tracked]
- Purpose: SARASWATI tool-use co-pilot — deterministic local tool execution over live telemetry + a keyword-routing "stream" (no LLM on this path).
- Key exports: `SARASWATI_TOOLS`, `ToolDefinition`, `ToolCall`, `ToolResult`, `isRw2Fault` (the ONE RW-2 gate), `executeTool`, `streamSaraswatiResponse`.
- Contracts/invariants: `execute_command` NEVER executes without `context.userConfirmed === true` (tool input's `confirmed` is untrusted — WEB-S1/P0-01); `predict_propagation` anchors to the twin epoch (`missionStartMs + MET*1000`) with wall-clock fallback, falls back to a labelled `estimated:true` linear drift when no TLE; rulebook matching is whole-word / long-token only; FOD-EPS-01 states the temp AND voltage conjunction from THRESHOLDS; NOMINAL branch computes the thermal claim from real node limits; confidence notes are honest ("no model call"). Pinned by saraswatiToolUseService.test and tests/unit/saraswatiToolUseService.test.ts.
- Cross-refs: AICoPilotModal; depends on OrbitPropagator, THRESHOLDS, @shared/commandVocabulary, @shared/fodThresholds.
- Observations: none.

### src/web/src/services/telemetryExport.ts (329 lines) [tracked]
- Purpose: canonical telemetry CSV export with a strict G3 round-trip contract to `parseTelemetryCsv`.
- Key exports: `TELEMETRY_CSV_CHANNELS`, `TELEMETRY_CSV_HEADER`, `formatTPlusTimestamp`, `sanitizeCsvCell`, `formatIsoTimestamp`, `pickTelemetryCsvSource`, `buildRingCsvRow`, `buildHistoryCsvRow`, `buildTelemetryCsv`, `downloadTelemetryCsv`.
- Contracts/invariants: column 0 is literally `time` holding NUMERIC seconds; all other columns are real channelCatalog ids; missing data is an EMPTY cell (never 0/"NaN"); source picked by longer span (tie → ring); formula-injection prefix `'` must see past leading whitespace AND C0 control bytes; precision table is lossy by design. Pinned by telemetryExport.test + tests/unit/telemetryCsv.test.ts.
- Cross-refs: App export button, replay bar; types/replay, utils/telemetryRingBuffer.
- Observations: none.

### src/web/src/services/evidenceBundle.ts (231 lines) [untracked]
- Purpose: evidence bundle assembler (step 6 v1) — a single JSON document (`orbitdeck-evidence-bundle`, v1) carrying the RS256-signed AAR bundle verbatim plus the telemetry CSV verbatim, so a reviewer receives both artefacts in one download.
- Key exports: `EvidenceBundleArtefact`, `EvidenceBundle`, `AssembleEvidenceBundleInput`, `assembleEvidenceBundle`, `downloadEvidenceBundle`.
- Contracts/invariants: `signatureScope: 'signedAarOnly'` — the RS256 signature covers ONLY the signed AAR bundle inside, never the telemetry CSV or this envelope (the manifest says so); the CSV is embedded byte-for-byte as `buildTelemetryCsv` emitted it (no metadata header), so it still satisfies the G3 round-trip contract; deliberately NO `journalSnapshot` key yet (that artefact lands in a later step — pinned by test: `'journalSnapshot' in bundle === false`); `assembledAt` is injected by the caller, never read from the clock, so assembly is a pure function. Pinned by evidenceBundle.test.
- Cross-refs: aarPersist (`SignedAarBundle`), telemetryExport (`TELEMETRY_CSV_HEADER`).
- Observations: none.

### src/web/src/services/journalSnapshot.ts (247 lines) [untracked]
- Purpose: evidence pack step 3 — the mission-journal snapshot that rides on an AAR: a lossless field-by-field projection of `twinStore.missionEvents` (the chronological fault/command journal, ADV-01) onto the persisted record.
- Key exports: `JOURNAL_SNAPSHOT_MAX_BYTES` (= 12,288), `snapshotMissionJournal`.
- Contracts/invariants: events copied field-by-field, never retained by reference; redundancy drops only where the value is derivable from a surviving field (a derivable default `label`, empty `parameters`/`injectParams`); per-value caps mirror the server room journal (finite numbers/booleans pass, strings ≤ 2048 chars, ≤ 64 keys, label truncated to 256); byte-budget trim — every inject/clear kept in full, remaining budget filled with commands newest-first, `truncated`/`omittedCount` recording exactly what was excluded, kept events chronological with original `seq`s; empty journal yields `undefined` (key omitted, byte-identical to a pre-step-3 record). Pinned by tests/unit/journalSnapshot.test.ts.
- Cross-refs: twinStore (`getMissionEventJournal`), AARRecord persist path.
- Observations: none.

### src/web/src/services/scenarioSourceHash.ts (73 lines) [untracked]
- Purpose: evidence-pack step 2 — the SHA-256 hex of a scenario's YAML source text, as a synchronous pure-JS FIPS 180-4 digest.
- Key exports: `sha256HexOfSource`.
- Contracts/invariants: synchronous by design — both AAR producers (`twinStore.handleScenarioComplete`, `campaignOrchestrator.buildAAR`) build their record literals synchronously at completion, so a WebCrypto digest would force async construction for one store-only field; a local copy of the shared `sha256Hex` implementation (whose pure-JS half is not exported, and `src/shared` is out of scope for the step), byte-identical to `sha256Hex` for every input — pinned by tests/unit/scenarioSourceHash.test.ts asserting equality against the shared helper, so the two cannot drift silently. Pinned by tests/unit/scenarioSourceHash.test.ts.
- Cross-refs: twinStore, campaignOrchestrator; `@shared/missionJournal` `sha256Hex`.
- Observations: none.

### src/web/src/services/idempotentOutbox.ts (1043 lines) [untracked]
- Purpose: idempotent client outbox — UNWIRED PILOT FOUNDATION (dead-until-wired: no production code path imports this module yet; a later integration lane owns wiring it into the AAR / journal / alert send paths and the server-side `Idempotency-Key` handling, which has not landed). Client store only: no network I/O, no drain loop, sends nothing — semantics are pinned by `idempotentOutbox.test.ts` before any caller depends on them.
- Key exports: `OutboxRecordType` (`aar|journal-entry|alert`), `OutboxEntryState` (`pending|inflight|failed-permanent|conflict`), `OutboxEntry`, `newIdempotencyKey()`, `isPermanentFailureStatus(status)`, `OutboxStorageAdapter`, `InMemoryOutboxAdapter`, `IndexedDbOutboxAdapter`, `createDefaultOutboxAdapter()`, `EnqueueOutboxInput`, `EnqueueOutboxResult`, `IdempotentOutboxOptions`, `OutboxOperatorEntryView`/`OutboxOperatorView`, `IdempotentOutbox`, `createIdempotentOutbox()`, `OutboxPersistenceError`.
- Contracts/invariants: at-least-once delivery — an entry leaves the queue only on explicit server-acceptance ack (`deleteOnAck`, the only removal path); interrupted ack retries with the SAME idempotency key and SAME payload bytes (server dedupes on the key; duplicates possible by design, silent loss from this module is not). NO TTL, EVER — no expiry timestamp, max-age eviction or sweep; ordering is by insertion `seq`, never the clock. Hard limit: browser-wipe-before-ack = loss (IndexedDB wiped / private session ended / storage evicted destroys unacked entries — hence `list()` pending count for operators). Same key + same hash dedupes as a no-op; same key + different bytes is a conflict that never overwrites. Entries are stored in IndexedDB, or in memory when IndexedDB is unavailable.
- Cross-refs: `idempotentOutbox.test.ts`; future AAR/journal/alert send paths + server `Idempotency-Key` handling (not yet landed; nothing imports this module today).
- Observations: dead-until-wired is deliberate, not an oversight — the header states the wiring lane owns the send paths, so this file must not be read as a live delivery path. Line count at insertion reflects a file under active edit by another lane; re-measure before trusting it.

### src/web/src/services/socketService.test.ts (801 lines) [tracked] [modified]
- Purpose: W59 — real-socket coverage of handshake, handlers, retry budget, join ack correlation, REST deadlines.
- Contracts pinned: connect resolution/auth payload; timeout disposal; coalescing; latch release; handler set incl. `anomaly_broadcast` deliberately unbound; teardown generation guard; retry-latch ownership; derived instructorPresent/traineeCount; one remote effect per injection (both channels); sync+async listener isolation; token clear on server disconnect only; bounded connect_error retries (≤5 sockets, then CONNECT error); joinRoom only on own socket id, structured refusal only, listener cleanup, join replay; REST AbortSignals on createRoom/mint/checkpoints; malformed checkpoint body handled.
- Cross-refs: socketService; apiAuth/socket.io mocked.
- Observations: none.

### src/web/src/services/socketService.joinFailure.test.ts (172 lines) [tracked]
- Purpose: both directions of `isJoinFailure` classification.
- Contracts pinned: all 9 room admission codes + every ENTITLEMENT_CODE true; NOT_IN_ROOM/FORBIDDEN/RATE_LIMITED false; set equals derived union minus exclusions; message fallback anchored; code wins over message.
- Cross-refs: socketService, @shared/commercial.
- Observations: none.

### src/web/src/services/apiAuth.test.ts (160 lines) [tracked]
- Purpose: RECON-1/ENH-06 — refresh plateau from below.
- Contracts pinned: mint once/serve cache; proactive re-mint in margin; 3 strikes then plateau holds indefinitely; still-valid cached token served on failed refresh; recovery only via clearApiToken.
- Cross-refs: apiAuth.
- Observations: none.

### src/web/src/services/apiAuth.latch.test.ts (216 lines) [tracked]
- Purpose: W59 — abandoned mint must not steal the live latch or write strikes.
- Contracts pinned: surviving mint keeps coalescing; third caller joins; spent budget survives true expiry; abandoned failures don't pre-charge the 3-strike budget.
- Cross-refs: apiAuth.
- Observations: none.

### src/web/src/services/apiAuth.deadline.test.ts (198 lines) [tracked]
- Purpose: W59 — mint abort deadline + non-finite clock.
- Contracts pinned: live un-fired signal; hung mint resolves null via abort; NaN clock forces mint; expiresInMs null on NaN; no token cached from unusable clock; NaN/Infinity server expiry → 90 min; unparseable 2xx warns "no usable token" (not "unreachable"); non-string token rejected.
- Cross-refs: apiAuth.
- Observations: none.

### src/web/src/services/httpDeadline.test.ts (173 lines) [tracked]
- Purpose: W59 — the shared helper's three unseen properties.
- Contracts pinned: real un-fired signal per call (distinct identities); aborts after the timeout (real timers); missing-primitive degrade never fires; withDeadline resolves/rejects/timeouts correctly, clears its timer, first-settlement-wins; default 10 s.
- Cross-refs: httpDeadline.
- Observations: none.

### src/web/src/services/scenarioPackService.packs.test.ts (135 lines) [tracked] [modified]
- Purpose: K1-12 — malformed pack elements fail as packs; plus the catalog body-stall deadline.
- Contracts pinned: body-stall past 10 s → empty result + warn; null/string/{}/no-yaml elements land in `invalid` with stable ids; valid pack beside corrupt survives with packId; non-string error entries stringified; all-valid control.
- Cross-refs: scenarioPackService.
- Observations: none.

### src/web/src/services/commercialService.test.ts (235 lines) [tracked]
- Purpose: the degrade that must never become an error.
- Contracts pinned: 404/fetch-fail/no-token/500/malformed all → trial shape (field-for-field); 401 clears token and degrades; lastEntitlementError records refusals but not absence; refreshEntitlements never rejects and notifies; plans fallback; describeEntitlementError preference order; baseline features never withheld.
- Cross-refs: commercialService, @shared/commercial.
- Observations: none.

### src/web/src/services/commercialService.account.test.ts (482 lines) [untracked]
- Purpose: the commercial ACCOUNT block (`createAccount`, `createSession`, `gatedFetch`, `fetchUsage`, `fetchAudit`) — dormant, credential-bearing code with ZERO production importers today (only the entitlements/plans surface is wired), pinned on purpose so it cannot rot silently ahead of a queued parent delete-or-wire decision.
- Contracts pinned: real production module with only `apiAuth` mocked; global fetch stubbed per test with url/init captured and asserted — request shapes, the 401-retry-once credential logic in `gatedFetch`, and refusal handling as they stand.
- Cross-refs: commercialService, apiAuth.
- Observations: none.

### src/web/src/services/federatedLearningService.test.ts (361 lines) [tracked]
- Purpose: W59 — the four aggregator network methods.
- Contracts pinned: Bearer + deadline; 401 retry with identical body and FRESH signal; FederatedAuthError after retry; offline null; 429 warns+null; unreadable 2xx null; round contribution body key set exactly {noiseSigma, roomId, samples, subsystem, weightDelta}, 6-element delta, sigma ≤1e-3; RoundError keeps server reason; ack unreadable → RoundError; accounting null on non-ok/unreadable with deadline; closeRound receipt / server reason / no-token without request; trainAndSend.
- Cross-refs: federatedLearningService.
- Observations: none.

### src/web/src/services/liveTelemetryService.esaAdb.test.ts (169 lines) [tracked]
- Purpose: W59 — ESA-ADB walk uses the server row count.
- Contracts pinned: leaves channel after REAL totalRows; stays on channel while rows remain; no-totalRows keeps the channel (offsets 0..3).
- Cross-refs: liveTelemetryService (singleton internals reset per test).
- Observations: none.

### src/web/src/services/liveTelemetryService.outage.test.ts (281 lines) [tracked]
- Purpose: W59 + A-05b — OPS-SAT outage visibility + TTL verdict.
- Contracts pinned: outage warns with cause once per outage; re-arms after recovery; silent on healthy refresh; `opssatCacheIsFresh` true until 10 min TTL, recovery moves the stamp.
- Cross-refs: liveTelemetryService.
- Observations: none.

### src/web/src/services/liveTelemetryService.probe.test.ts (569 lines) [untracked]
- Purpose: ENH-09 / A-05d + WEB-B21 — the dataset-presence probe and the unified-stream / ESA-ADB fetchers exercised for real (not mocked at the consumer); a separate suite from the W59 stride/outage pins (one defect theme per colocated file), and `tests/unit/liveTelemetryService.test.ts` already covers Kp/X-ray/ISS boundary validation.
- Contracts pinned: `probeDatasetPresence` — server answers with dataset present → boolean true, `probed: true`, no reason; dataset absent → boolean false + `DATASET_ABSENT_REASON` verbatim (the buyer-facing honesty claim rides on it); degrade-to-null response shapes of the unified-stream fetch block.
- Cross-refs: liveTelemetryService.
- Observations: none.

### src/web/src/services/voiceIOService.test.ts (199 lines) [tracked]
- Purpose: W59 — confirm-word tail rule + recognizer abort teardown.
- Contracts pinned: "confirm no"/"yes go away"/"affirmative kill" do NOT confirm and drop the pending; plain forms still accepted; 3-word ceiling; abort suppresses onend and releases; abort before start harmless; stop() throw surfaced.
- Cross-refs: voiceIOService.
- Observations: none.

### src/web/src/services/voiceIOOwnedUtterances.test.ts (183 lines) [tracked]
- Purpose: W59 — speak() throw must not leak the ownership counter.
- Contracts pinned: counter 0 after throwing speak; no accumulation; no global cancel after failed speak; warn with context; missing addEventListener leaks nothing; healthy speak counts as owned until end fires.
- Cross-refs: voiceIOService (reads private `ownedUtterances` deliberately).
- Observations: none.

### src/web/src/services/saraswatiToolUseService.test.ts (569 lines) [tracked]
- Purpose: Q3 wave — K1-14 (propagation anchor, GS ranking), K1-15 (single RW-2 gate), NEW-POSCELL (cell #2 by id), NEW-SAR-1 (FOD-EPS-01 conjunction parsed back through the engine predicate), NOMINAL thermal honesty.
- Contracts pinned: see saraswatiToolUseService; includes exact payload matching for next_gs_pass and twin-epoch anchoring with fake Date only.
- Cross-refs: saraswatiToolUseService, OrbitPropagator (mocked), @shared/fodThresholds.
- Observations: none.

### src/web/src/services/telemetryExport.test.ts (377 lines) [tracked]
- Purpose: W59 — assembler source selection/row offsets + CSV integrity + DOM trigger.
- Contracts pinned: header always emitted; one row per ring frame, null frames skipped without shift; history wins only on strictly longer span; empty ring falls back to history; single-entry buffer zero span; 14 columns per row; partial snapshot → empty cells; RFC-4180 parsing (reader self-tested); quoting/doubling/formula prefix incl. leading NUL; download creates/clicks/revokes with 2 s deferral.
- Cross-refs: telemetryExport.
- Observations: none.

### src/web/src/services/evidenceBundle.test.ts (394 lines) [untracked]
- Purpose: the pure half of step 6 v1 — pins the envelope contract a reviewer relies on.
- Contracts pinned: schema/version and the injected `assembledAt` (assembler never reads the clock → deterministic); `signedAar` and the embedded CSV carried verbatim (same reference/string, no re-serialisation, no metadata header); the embedded CSV still satisfies the G3 round-trip contract (header line is `TELEMETRY_CSV_HEADER`; the real `parseTelemetryCsv` accepts it); `journalSnapshot` absent (`in` check) until that step lands; `manifest.signatureScope` is `signedAarOnly`; empty buffers ⇒ header-only CSV, `rowCount` 0.
- Cross-refs: evidenceBundle, telemetryExport.
- Observations: none.

### src/web/src/services/idempotentOutbox.test.ts (1389 lines) [untracked]
- Purpose: behaviour pins for the unwired pilot foundation (`idempotentOutbox.ts`) — every test runs against in-memory adapters and a controllable client clock (no real IndexedDB, timers or network); each describe block names the failure it would catch.
- Contracts pinned: enqueue (new/minted keys, hash); dedupe no-op on same key+hash; conflict preservation on same key+different bytes (first clash diagnostic kept); FIFO insertion order preserved across transient failure; `markInflight`; `deleteOnAck` as the only removal path; `failed-permanent` parked out of peek until retried; NO TTL (entries never time-expire); persistence round-trip through the adapter snapshot; init/inflight recovery (incl. duplicate-`seq` rejection and full-entry validation whatever the adapter); operator view `list()`; adapter selection and graceful degradation (incl. IndexedDB open reporting); unknown keys are safe no-ops; adapter rejection cannot diverge memory from storage; lone-surrogate payloads cannot dedupe-collide; concurrent same-instance operations serialized.
- Cross-refs: idempotentOutbox (in-memory adapters + injected clock).
- Observations: none.

---## src/web/src/utils/ (25 files)

### src/web/src/utils/groundTrack.ts (37 lines) [tracked]
- Purpose: the shared circular-orbit sub-satellite latitude model (`asin(sin i · sin u)`).
- Key exports: `groundTrackLatitudeDeg(timeSec, inclinationDeg, orbitalPeriodMin)`.
- Contracts/invariants: bounded ±min(i,180−i); repeats each orbital period; NON-FINITE inputs propagate NaN (pinned; callers filter downstream); EXACT-ZERO period throws TypeError naming the field (AUDIT P2 — zero is finite and would otherwise yield ±Infinity phase). Pinned by groundTrack.test.ts (incl. the `-0` Object.is trap).
- Cross-refs: physicsEngine, mccTrack, OrbitGroundTrackMap fallback, passLut tests.
- Observations: none.

### src/web/src/utils/orbitalGeometry.ts (75 lines) [tracked]
- Purpose: the canonical spherical-Earth look-angle implementation (law of cosines, per Vallado).
- Key exports: `EARTH_RADIUS_KM = 6378.137` (WGS84 equatorial, NOT mean 6371), `LookAngles`, `lookAngles`.
- Contracts/invariants: raw unrounded outputs; physicsEngine's computeLookAngles and groundPassPlanner both delegate (bit-identical by construction); passLut keeps an independent copy cross-checked to 1e-9 (azimuth sub/anti-sub-point knife-edge excluded as ill-conditioned). Pinned by orbitalGeometry.test.
- Cross-refs: physicsEngine, groundPassPlanner, orbitalGeometry.test cross-checking passLut.
- Observations: none.

### src/web/src/utils/sunGeometry.ts (122 lines) [tracked]
- Purpose: pure scene sun/Earth geometry shared by the 3D twin and physics (day-of-year, declination, beta, sub-solar/sub-satellite longitude).
- Key exports: `GROUND_TRACK_DRIFT_DEG_PER_ORBIT=-23.8`, `SUBSAT_LON_RATE_DEG_PER_ORBIT≈336.2`, `SOLAR_DRIFT_DEG_PER_HOUR=-15`, `texUnitVector`, `dayOfYear`, `solarDeclinationDeg`, `solarBetaRad`, `solarDeclinationDegFromDoy`, `subsolarLongitudeDeg`, `sceneLongitude`.
- Contracts/invariants: TEXTURE CONVENTION `p(lat,lon)=(cos·lat·cos·lon, sin·lat, −cos·lat·sin·lon)` empirically verified; `dayOfYear` is UTC-only (`Date.UTC(getUTCFullYear(),0,0)` — T2-6, never local); `solarBetaRad` is physicsEngine's single source (sin β = cos δ sin i sin(Ω−α) + sin δ cos i, LTAN −22.5° default). Pinned by sunGeometry.test incl. pinned UTC doy literals.
- Cross-refs: physicsEngine, 3D viewer environment; eclipseEpochDoy test scans it.
- Observations: none.

### src/web/src/utils/telemetryRingBuffer.ts (63 lines) [tracked]
- Purpose: zero-allocation Float64Array ring (capacity × channels) behind the 10 Hz feed, CSV export and federated windows.
- Key exports: `TelemetryRingBuffer` (`push`, `getCount`, `getCapacity`, `getFrame`, `clear`).
- Contracts/invariants: index 0 is always OLDEST (wrap handled via `(head+index)%capacity` once full); `getFrame` returns a `subarray` VIEW (callers must not assume a copy); push clamps channel count to `channels`, missing values become 0 — callers writing NaN deliberately do so for the NO-DATA sentinel. Pinned by telemetryRingBuffer.test (ordering across many wraps).
- Cross-refs: twinStore, telemetryExport, federatedLearningService.
- Observations: `getFrame` returns a live subarray view of internal storage — a consumer mutating `.values` corrupts history. No current mutator does.

### src/web/src/utils/groundPassPlanner.ts (218 lines) [tracked]
- Purpose: SGP4 AOS/LOS pass prediction over a window + the registry adapter.
- Key exports: `GroundStation` (planner-local flat shape), `RegistryGroundStation` re-export, `toPlannerStation`, `GroundPass`, `predictPasses`, `planCampaignPasses`.
- Contracts/invariants: `stepSeconds > 0` enforced (TypeError); elevation > min triggers AOS; ≥12 consecutive null SGP4 returns warn once, and a window with ≥1 attempt but 0 positions emits the "NO DATA, not no passes" diagnostic (T2-4); a pass open at window end closes at windowEnd. Pinned by groundPassPlanner.test (ISS TLE shape/invariants).
- Cross-refs: CampaignRunner; depends on OrbitPropagator, data/groundStations, orbitalGeometry.
- Observations: none.

### src/web/src/utils/passLut.ts (250 lines) [tracked]
- Purpose: pure pass LUT math over a pre-sampled ground track.
- Key exports: `GroundTrackSample`, `PassRow`, `PassLutOptions`, `EARTH_RADIUS_KM` re-export, `DEFAULT_LEO_ALTITUDE_KM=550`, `computeElevationDeg`, `computeAzimuthDeg`, `computePasses`.
- Contracts/invariants: AOS/LOS placed at LINEAR INTERPOLATION of the mask crossing (GT-01), bracketless edges keep the sample time; `losMs >= aosMs` invariant; degenerate zero-duration rows KEPT; invalid samples dropped; rows sorted by aosMs. Keeps an INDEPENDENT elevation/azimuth copy (golden-pinned, cross-checked 1e-9 against orbitalGeometry). Pinned by passLut.test.
- Cross-refs: MCC pass surfaces, mccTrack consumers; orbitalGeometry.test.
- Observations: none.

### src/web/src/utils/toast.ts (71 lines) [tracked]
- Purpose: dependency-free non-blocking toast annunciator (replaces alert()).
- Key exports: `showToast(message, variant='info')`; variants info/success/warning/error.
- Contracts/invariants: singleton root `#orbitdeck-toast-root`; message is set via `textContent` (D-47-class: hostile input inert); role=status aria-live=polite; auto-dismiss 3 s + 220 ms fade; DOM absence degrades to console.log. Pinned by toast.test.
- Cross-refs: twinStore, room flows, scenarioPackService callers.
- Observations: none.

### src/web/src/utils/audioManager.ts (225 lines) [tracked]
- Purpose: procedural WebAudio annunciator singleton — alarms, beeps, command ack, heartbeat, recovery fanfare.
- Key exports: `audioManager` (MissionControlAudio instance) with `setMuted/getIsMuted/subscribe/toggle/pushSuppression/popSuppression/playCriticalAlarm/playWarningBeep/playCommandAck/playTelemetryHeartbeat/playRecoverySuccess`.
- Contracts/invariants: lazy AudioContext, no-op when absent; `resume()` rejections swallowed (autoplay); ref-counted whole-console suppression; mute changes fan out with per-subscriber isolation (a throw cannot veto); every cue ramps gain to near-zero and stops its oscillator (pinned by audioSynthesis.test); mute state machine pinned by audioManager.test.
- Cross-refs: physicsEngine (alarms), twinStore (AAR fanfare), voiceIO (mute subscription).
- Observations: none.

### src/web/src/utils/mccTones.ts (374 lines) [tracked]
- Purpose: aural annunciator tones (critical/caution) with ref-counted consumers and mute.
- Key exports: `AnnunciatorTone`, `ToneOwner`, `shouldSchedule(ctxState)`, `mccTones` (MccTones instance).
- Contracts/invariants: PATTERNS critical [880,660] 130 ms beat / caution [520] 260 ms; beats only scheduled when ctx 'running' (BLOCKER-B1 — suspended stacking); ref-counted acquire/release per owner (legacy start/stop/stopAll share ONE legacy bucket); mute stops tones but keeps consumer sets so unmute re-arms; `killVoices` truly silences ringing oscillators; gesture nudge installed with the first pattern, removed with the last. Pinned by mccTones.test and mccTones.audio.test (faithful suspended-clock stub).
- Cross-refs: MasterAlarmPanel; audio test drives the graph path.
- Observations: none.

### src/web/src/utils/mccTrack.ts (152 lines) [tracked]
- Purpose: shared live ground-track derivation for MCC map tiles — SGP4 when a TLE is present, honest circular model otherwise.
- Key exports: `deriveTrackSamples(state, spanMin=45, stepMin=2)`.
- Contracts/invariants: SGP4 samples stamped at `state.timestamp + m*60_000` (twin clock, never wall clock); longitude normalized to [−180,180]; fewer than `SGP4_MIN_SAMPLES=10` valid points falls back to the model; model path returns [] on an unusable period (GT-05 — never an invented 95.2 fallback) and drops non-finite samples (W59 honesty guard); `stepMin > 0` enforced. Pinned by mccTrack.test (+ `?raw` source guard that removed helpers stay gone).
- Cross-refs: ConsoleLayout map tiles, VideoWall, passLut.
- Observations: none.

### src/web/src/utils/webxrManager.ts (329 lines) [modified]
- Purpose: WebXR immersive-ar entry with hit-test, thermal DOM overlay and APPS-42 voice commands.
- Key exports: `ThermalOverlayData`, `webxrManager` (WebXRManager instance).
- Contracts/invariants: `entryGeneration` token abandons late grants/teardown; overlay built only with createElement/textContent (D-47 injection hardening); APPS-42 matching uses the SHARED `matchCommandPhrase` (W65 — the old 2-command subset diverged); a `needsConfirm` match parks a pending confirm resolved by "yes/confirm" and cancelled by "cancel/no"; toasts describe what actually happens (A16-H3 honest downgrade: hit-test-anchored DOM overlay, live temperatures). Pinned by webxrManager.test and webxrVoiceCommands.test.
- Cross-refs: Satellite3DViewer AR button, voiceIOService, toast.
- Observations: the pending-confirm affirmation regex here (`/^confirm|confirmed|…$/i`) is a LOOSER prefix match — the exact bypass class `isAffirmation` was hardened against in voiceIOService (e.g. "confirm no" matches `^confirm` here). The two surfaces therefore disagree on the confirm rule.

### src/web/src/utils/groundTrack.test.ts (141 lines) [tracked]
- Purpose: W59 unit suite for the shared latitude model.
- Contracts pinned: zero at equator/period boundaries; the −0 vs +0 sign trap (Object.is); SSO bound ±82.6 reached; +i at ¼ period, −i at ¾; shorter period cycles faster; NaN propagation pinned; zero period TypeError; infinite period collapses phase to 0.
- Cross-refs: groundTrack.
- Observations: none.

### src/web/src/utils/orbitalGeometry.test.ts (262 lines) [tracked]
- Purpose: W59 suite for the canonical look-angle math + passLut cross-check.
- Contracts pinned: EARTH_RADIUS_KM 6378.137 (not 6371); overhead 90°/slant=alt; elevation monotone, crosses zero near 20° central angle with pinned measured values; slant monotone; antipode = diameter+alt; azimuth normalised, cross-checked against passLut within 1e-9.
- Cross-refs: orbitalGeometry, passLut.
- Observations: none.

### src/web/src/utils/sunGeometry.test.ts (166 lines) [tracked]
- Purpose: scene-lighting math suite incl. T2-6 UTC doy contract.
- Contracts pinned: texUnitVector convention (Gulf of Guinea→+X, pole→+Y, 90°E→−Z, unit length everywhere); declination ±23.44 near solstices; beta formula matches engine and stays within ±90°; sub-solar drift −15°/h; scene clocks; dayOfYear UTC literals incl. leap-year day 366 and the 2026-12-31T20:00Z = 365 knife-edge case.
- Cross-refs: sunGeometry.
- Observations: none.

### src/web/src/utils/telemetryRingBuffer.test.ts (175 lines) [tracked]
- Purpose: W59 suite — push/count/capacity, ordering (index 0 oldest) across many wraps, verbatim storage, clear.
- Cross-refs: telemetryRingBuffer.
- Observations: none.

### src/web/src/utils/toast.test.ts (161 lines) [tracked]
- Purpose: W59 — real-DOM toast behaviour.
- Contracts pinned: singleton root reused; message inert text (img onerror not parsed); role=status/aria-live=polite; dismissal timers; DOM-less fallback.
- Cross-refs: toast.
- Observations: none.

### src/web/src/utils/audioManager.test.ts (270 lines) [tracked]
- Purpose: W59 — mute state machine + ref-counted suppression + no-context no-ops; one cue's synthesis as positive control.
- Cross-refs: audioManager.
- Observations: none.

### src/web/src/utils/audioSynthesis.test.ts (304 lines) [tracked]
- Purpose: W59 — the WebAudio synthesis graph of all five cues (gain decays, oscillators stopped, cue actually starts) against a recording stub. No source module of its own — it is the second suite for audioManager.ts.
- Cross-refs: audioManager.
- Observations: none.

### src/web/src/utils/mccTones.test.ts (124 lines) [tracked]
- Purpose: A04 — shouldSchedule gate + consumer ref-count bookkeeping in a WebAudio-less env.
- Contracts pinned: only 'running' schedulable; every method total without a context; acquire idempotent per owner; one unmount cannot silence another panel; legacy stopAll never evicts ref-counted consumers; mute keeps bookkeeping.
- Cross-refs: mccTones.
- Observations: none.

### src/web/src/utils/mccTones.audio.test.ts (788 lines) [tracked]
- Purpose: W59 — the pattern engine against a FAITHFUL stub (currentTime frozen while suspended, resume can reject, onended fires on virtual-clock stop).
- Contracts pinned: beats skipped while not running (no node stacking); gesture nudge resume; voices tracked and killed on stop/mute; burst failures scoped to one voice; no leaked oscillators; no unhandled resume rejections (process-level probe).
- Cross-refs: mccTones.
- Observations: none.

### src/web/src/utils/mccTrack.test.ts (365 lines) [tracked]
- Purpose: M11/W4D — sampling window (46 samples at defaults), longitude normalization, monotone tMs, latitude bounds; SGP4 path with a real ISS TLE; garbage TLE falls back without throwing; model-path honesty; source-text guards for removed helpers (GT-08).
- Cross-refs: mccTrack (imported `?raw`).
- Observations: none.

### src/web/src/utils/groundPassPlanner.test.ts (347 lines) [tracked]
- Purpose: W59 — SGP4 pass prediction shapes/invariants + adapter mapping; null-run diagnostics.
- Cross-refs: groundPassPlanner, data/groundStations.
- Observations: none.

### src/web/src/utils/passLut.test.ts (333 lines) [tracked]
- Purpose: M05a — elevation/azimuth geometry and pass windows over synthetic 97.4° SSO and equatorial tracks (10 s, 24 h), GT-01 interpolation rather than magic numbers.
- Cross-refs: passLut, groundTrack, data/groundStations.
- Observations: none.

### src/web/src/utils/webxrManager.test.ts (460 lines) [tracked] [modified]
- Purpose: W59 — capability detection degradation, enterAR lifecycle/no-op branches, thermal overlay DOM (injection-safe), honest toast text.
- Cross-refs: webxrManager.
- Observations: none.

### src/web/src/utils/webxrVoiceCommands.test.ts (396 lines) [tracked]
- Purpose: W59 — APPS-42 transcript handling via the SpeechRecognition seam, pinned against the shared vocabulary (anti-vacuity import of FLIGHT_COMMANDS/VOICE_COMMAND_PHRASES).
- Cross-refs: webxrManager, @shared/commandVocabulary.
- Observations: none.

---## src/web/src/hooks/ (10 files)

### src/web/src/hooks/useMissionClock.ts (54 lines) [tracked]
- Purpose: React slice over the missionClock singleton, adding pre-formatted display strings.
- Key exports: `MissionClockView`, `useMissionClock`.
- Contracts/invariants: getSnapshot referentially stable between publishes; `useMemo` keyed on snapshot identity so a no-change tick never recomputes; formatters exposed for ad-hoc stamps. Pinned by useMissionClock.test.tsx (real store, fake Date+timers, publish vs no-op both directions).
- Cross-refs: MissionHeader, ConsoleLayout, VideoWall, LaunchSequencer, MissionTimeline, VoiceLoop.
- Observations: none.

### src/web/src/hooks/usePollSequencer.ts (23 lines) [tracked]
- Purpose: three-line `useSyncExternalStore` over pollSequencer plus a default export.
- Key exports: `usePollSequencer` (default + named).
- Contracts/invariants: passes the store methods UNBOUND intentionally (identity-stable by the store's publish contract). Pinned by usePollSequencer.test.tsx.
- Cross-refs: GoNoGoPoll surfaces.
- Observations: none.

### src/web/src/hooks/useSatelliteState.ts (199 lines) [tracked]
- Purpose: the App-level compatibility adapter over twinStore (owns ticker + startup fault for the mounted console, sources slices from twinStoreHooks, throttled 2 Hz live state).
- Key exports: `useSatelliteState`.
- Contracts/invariants: startTicker/armStartupFault on mount + symmetric teardown; four compatibility setters pinned with `useCallback([])` (W-layhooks); `useTwinLiveState` getSnapshot PURE (K2-09 — the old signature cache was removed because the store already guarantees per-commit identity); 500 ms throttle (`LIVE_RENDER_MIN_INTERVAL_MS`) is what bounds App renders; ringBuffer/twin captured once (K2-11 — safe only while the fields are readonly and never swapped; pinned by test). Pinned by useSatelliteState.test.tsx (K2-09/K2-11 + W-layhooks identity probe).
- Cross-refs: App, ModalLayer, CampaignRunner.
- Observations: header cites `wallet`-era line numbers (twinStore.ts:863/103/183 etc.) that no longer match the 1545-line file — stale citations, contract unaffected.

### src/web/src/hooks/useSeatOccupancy.ts (217 lines) [tracked]
- Purpose: live MCC crew roster from the room's membership for the tab bar.
- Key exports: `useSeatOccupancy` (default + named).
- Contracts/invariants: raw `session_state_update` listener attached directly on the socket (PRIMARY, id-bearing) suppresses the count-only fallback once live; connection-generation token prevents a late `getRoomConnection()` resolution from attaching after disconnect/unmount (no setState after unmount); disconnect clears the roster; isMe compares socket ids in the same id space; the OBSERVER-vs-trainee wire limitation is documented as out of scope. Pinned by useSeatOccupancy.test.tsx (5 listed defect classes).
- Cross-refs: MccWorkspace tab bar, components/mcc/seatOccupancy, socketService.
- Observations: none.

### src/web/src/hooks/useTrendRecorder.ts (77 lines) [tracked]
- Purpose: React access to the trend recorder — arms on mount (effect, never render), detaches on unmount.
- Key exports: `UseTrendRecorderResult`, `useTrendRecorder`.
- Contracts/invariants: render only calls the pure `getTrendRecorder()`; effect depends on `recorder` identity; cleanup calls `recorder.detach()` (NEW-TRC-1 — rings survive, subscription stops); subscribers re-render at 1 Hz (version). K1-11 mid-import detach is handled inside state/trendRecorder, not here. Pinned by useTrendRecorder.test.tsx (incl. the K1-11 arm-token proof).
- Cross-refs: trend windows/panels; trendRecorder.
- Observations: none.

### src/web/src/hooks/useMissionClock.test.tsx (349 lines) [tracked]
- Purpose: W59 — real hook + real clock; pins the memo key (publish reaches screen; no-op tick stays silent) under pinned Date+fake timers, including StrictMode.
- Cross-refs: useMissionClock, missionClock.
- Observations: none.

### src/web/src/hooks/usePollSequencer.test.tsx (471 lines) [tracked]
- Purpose: W59 — pins store publish contract interaction: referential stability, no-op no-publish, idempotent unsubscribe, D-29 duplicate identity.
- Cross-refs: usePollSequencer, pollSequencer.
- Observations: none.

### src/web/src/hooks/useSatelliteState.test.tsx (372 lines) [tracked]
- Purpose: K2-09/K2-11 + W-layhooks — App render budget under the real store with slice hooks frozen; store-identity invariant; setter identity stability.
- Cross-refs: useSatelliteState, twinStore, twinStoreHooks (mocked).
- Observations: none.

### src/web/src/hooks/useSeatOccupancy.test.tsx (470 lines) [tracked]
- Purpose: W59 — roster sourcing races: no-room honesty, raw-path precedence, disconnect clear, promise race, memo keying.
- Cross-refs: useSeatOccupancy, socketService (fake socket), seatOccupancy.
- Observations: none.

### src/web/src/hooks/useTrendRecorder.test.tsx (349 lines) [tracked]
- Purpose: NEW-TRC-1/K1-11 — arm/detach lifecycle with a fake feed.
- Cross-refs: useTrendRecorder, trendRecorder.
- Observations: none.

---## src/web/src/data/ + src/web/src/scenarios/ (78 files: data 54 — 21 modules/registries incl. adoptionRegistry.ts + 32 content .md + content/manifest.json; scenarios 24 — 13 TS modules/tests + 10 library YAML + scenario.schema.json)

### src/web/src/data/channelCatalog.ts (186 lines) [tracked]
- Purpose: THE single source of truth for MCC engineering channels — definitions + extractors side by side.
- Key exports: `ChannelDef`/`ChannelExtractor` re-exports, `CHANNEL_CATALOG` (35 defs: 32 telemetered + 3 deliberately dark SCIENCE channels), `getChannel`, `CHANNEL_EXTRACTORS`, `isTelemetered`.
- Contracts/invariants: an id with NO extractor is deliberately untelemetered (strips render NO DATA — never a fabricated trace); every extractor returns `number | null` (DEFECT-2: `gnc-rate-x` length-guarded); every array-member read resolves by DECLARED id, never position (`byIdentity`, K2-07) with a documented `?? members[0]` compat tail for id-less test fixtures; boolean channels encode 1/0/null; `eps-batt-t2` plots cell id 2; `sci-bay-temp` plots ThermalNodeId PAYLOAD. Pinned by channelCatalog.test, channelExtractorContract.test, channelExtractorReturnContract.test, geoDataIntegrity.
- Cross-refs: ConsoleLayout, panelSampling, trendRecorder, spacecraftProfile, channelResolver.
- Observations: the `byIdentity` compat tail is a deliberate compromise (id-less fixtures) — deleting it requires fixing four sibling suites first, per the header.

### src/web/src/data/channelResolver.ts (117 lines) [tracked]
- Purpose: the SINGLE channel-resolution point — active profile > bundled catalog, with the recording seam for panels.
- Key exports: `setActiveProfile`, `getActiveProfile`, `getChannelCatalog`, `getChannel`, `getExtractor`, `getPanelExtractor`, `isChannelTelemetered`, `getActiveFaultSelection`.
- Contracts/invariants: with no profile, resolution is byte-identical to the bundled build (G1 spec D3 — absence IS the default); a profile replaces defs AND extractors together; `getPanelExtractor` order = imported recording → profile → catalog (a recording wins, and a missing channel yields undefined → NO DATA, never simulator fall-through); `getActiveFaultSelection()` null means "no profile/full set" (consumed by faultRouting + multiplayer/instructor pickers).
- Cross-refs: ConsoleLayout, panelSampling, trendRecorder, profileLoader, subsystems, faultRouting.
- Observations: none.

### src/web/src/data/spacecraftProfile.ts (432 lines) [tracked]
- Purpose: the G1 profile compiler — YAML document → validated `SpacecraftProfile` (channel defs + extractor map + fault selection).
- Key exports: `PROFILE_SCHEMA_VERSION=1`, `ProfileProblemCode`, `ProfileProblem`, `ProfileFaultSelection`, `ProfilePacketType`, `ProfilePacketApid`, `ProfilePacketTable`, `SpacecraftProfile`, `CompileProfileResult`, `PROFILE_EXTRACTOR_REGISTRY` (IS `CHANNEL_EXTRACTORS`, not a copy), `getRegisteredExtractor` (prototype-safe), `compileSpacecraftProfile`.
- Contracts/invariants: all-or-nothing (any problem → profile null); exact-integer schemaVersion match; extractor key ABSENT = legal untelemetered, PRESENT-but-unresolvable (incl. "") = `profile/unknown-extractor`; limits bands must nest redlineLow ≤ warnLow ≤ warnHigh ≤ redlineHigh; range.min < range.max; nominalValue inside range; duplicate channel ids rejected; unknown fault names in `faults:` are `profile/unknown-fault` (typo must not silently disable a fault); intensity sanitizer mirrors faultRouting (non-finite/non-positive → 1.0, clamped to [MIN,MAX]); the G2 `packets:` block compiles to `ProfilePacketTable` (typed `ProfilePacketType`/`ProfilePacketApid` — APID value parsed once from the hex string, dup APID names reject) and rides on the profile as the `packets` field (`spacecraftProfile.ts:96,105,121,151`). Pinned by tests/unit/g1SpacecraftProfile.test.ts.
- Cross-refs: profileLoader, channelResolver; depends on channelCatalog, @shared/faultNames, scenarios/faultRouting.
- Observations: none.

### src/web/src/data/profileLoader.ts (314 lines) [tracked]
- Purpose: the ONE place a profile document is FETCHED — transport, SPA-fallback guard, fallback chain.
- Key exports: `PROFILE_DIAGNOSTIC_PREFIX='[spacecraftProfile]'`, `DEFAULT_PROFILE_NAME='default'`, `SAFE_PROFILE_NAME=/^[a-z0-9-]+$/`, `isSafeProfileName`, `ProfileLoadFailure`, `LoadProfileOptions`, `LoadProfileResult`, `loadSpacecraftProfile`.
- Contracts/invariants: a text/html 200 (nginx SPA fallback) is classified `not-found` BEFORE parsing, with a body sniff as defence; `?profile=` names are validated BEFORE URL construction (no traversal; an unsafe name never fetches); chain requested → default → bundled (never an empty console); fetch bounded (default 5000 ms); never throws; `main.tsx` awaits before first render. Pinned by tests/unit (profile loader suite).
- Cross-refs: main.tsx, channelResolver.
- Observations: none.

### src/web/src/data/groundStations.ts (287 lines) [tracked]
- Purpose: the static ground-station network registry — the source the twin's five stations are built from.
- Key exports: `StationAgency`, `StationRole`, `NetworkPhase`, `GroundStation`, `GROUND_STATIONS` (frozen at runtime, W68), `getStation`, `listByAgency`, `networkFor`.
- Contracts/invariants: the first five ids/coords are load-bearing for the engine and MUST stay byte-identical (groundStationSeed reads by id and throws on a mismatch); the whole registry, each station and its `antennas` are `Object.freeze`d (a mutation would poison boot seed + every render — W64 class). Pinned by groundStations.freeze.test and geoDataIntegrity.
- Cross-refs: groundStationSeed, passLut, console surfaces.
- Observations: header note "Coordinates of the first five entries mirror physicsEngine.ts exactly" is history — the engine now reads THIS registry.

### src/web/src/data/mccCoastlines.ts (232 lines) [tracked]
- Purpose: embedded simplified world coastlines for the MCC ground-track wall.
- Key exports: `CoastlineVertex` (exactly `[lon,lat]` tuple), `CoastlineGroup`, `COASTLINE_GROUPS` (frozen), `coastlineVertexCount()`.
- Contracts/invariants: 350-vertex budget; closed landmass outlines repeat first vertex; Antarctica crosses the antimeridian and is the documented wrap case; tuple type makes a 3-element vertex a compile error at the source. Pinned by mccCoastlines.test and geoDataIntegrity.
- Cross-refs: GroundTrackWall renderer.
- Observations: none.

### src/web/src/data/subsystems.ts (169 lines) [tracked]
- Purpose: the one subsystem taxonomy — grouping, witness channel, and grading roll-up.
- Key exports: `SubsystemDef`, `SUBSYSTEMS` (adcs/eps/thermal/comms/propulsion), `getSubsystem`, `ChannelGrade`, `Grade`, `gradeChannel`, `worstGrade`.
- Contracts/invariants: list order IS display order; witness channel must be able to fail; `gradeChannel` uses the channel's own published limits plus a range-edge guard (one-sided upper limit does not imply "anything below is fine"); `worstGrade` is worst-of, never average; `partial` is its own state (some dark, none critical) — never rolled up green. Pinned by tests (subsystems suite).
- Cross-refs: VideoWall tiles, TelemetryDashboard, wall math; depends on channelResolver.
- Observations: `propulsion` uses `flt-alt` as witness — altitude moves under an overpressure tank only indirectly; the non-vacuity rationale (witness must move when the subsystem degrades) is weakest for this one.

### src/web/src/data/fmecaMapping.ts (193 lines) [modified]
- Purpose: the FMECA → fault-taxonomy mapper — an honest gap list as code.
- Key exports: `FmecaLine`, `FmecaMatch`, `FmecaReport`, `matchLine`, `mapFmeca`, `formatFmecaCoverageNotes`, `SHIPPED_FAULTS`.
- Contracts/invariants: unmapped lines are first-class results (never suppressed); exact-vocabulary route delegates to the shared `normalizeFaultType`, keyword route is labelled `matchedBy:'keyword'` as inference; blank lines dropped. Pinned by tests (fmeca suite).
- Cross-refs: FMECA modal, @shared/faultNames.
- Observations: none.

### src/web/src/data/telemetryRecording.ts (195 lines) [modified]
- Purpose: G3 recorded-telemetry CSV import — the strict `time,<channel>…` parser + nearest-sample lookup.
- Key exports: `TelemetryRecording`, `RecordingParseError`, `RecordingParseResult`, `parseTelemetryCsv`, `sampleAt`.
- Contracts/invariants: round-trips `Export CSV` (telemetryExport's G3 contract); malformed rows are ERRORS (every one returned, never skipped/zero-filled); empty cell = absence (`undefined`), never 0; time must be monotonic; BOM + CRLF tolerated; channel ids `[A-Za-z0-9_.:-]+`, duplicates rejected; `sampleAt` nearest (not floor) with binary search, returns undefined for absent channel/empty sample.
- Cross-refs: Export/Load UI, recordingStore, channelResolver (via getPanelExtractor), trendRecorder tests.
- Observations: none.

### src/web/src/data/sampleAarRecord.ts (66 lines) [tracked]
- Purpose: the worked demo AAR record shown before a visitor runs a rehearsal.
- Key exports: `SAMPLE_AAR_RECORD`.
- Contracts/invariants: honest demo — `isSynthetic: true` (rendered "SYNTHETIC — DEMO RUN"/"NOT A QUALIFICATION"), `DEMO-` scenarioId prefix, baseline carries `basis` planning-estimate provenance, internally consistent imperfect numbers. Pinned by AAR modal tests.
- Cross-refs: AfterActionReviewModal, QualificationCertificateModal.
- Observations: none.

### src/web/src/data/adoption/adoptionRegistry.ts (372 lines) [tracked]
- Purpose: the adoption-programme registry — sections/groups/audiences; content bodies pulled via `?raw` from ./content/<slug>.md; GENERATED by scripts/build-adoption.mjs from content/manifest.json.
- Key exports: `AdoptionAudience`, `AdoptionSection`, `AdoptionGroup`, `ADOPTION_AUDIENCES`, `ADOPTION_GROUPS`, `ADOPTION_SECTIONS` (generated), `getAdoptionSection`, `adoptionPathFor`.
- Contracts/invariants: an adoption section is a route by being a row; evidence lists are what the review pass checks; two honesty rules (state what the platform cannot do; a section that cannot cite a file makes no claim). Slug/order stable — citations reference them.
- Cross-refs: adoption views, build script.
- Observations: "Generated — do not hand-edit" — edits must go through manifest.json + `npm run adoption:build`.

### src/web/src/data/mlTrainedModelsMetadata.json (3102 lines) [tracked]
- Purpose: GENERATED model metadata written by src/models/ml/train_on_real_data.py — per-subsystem trainingSamples/featuresCount/threshold/modelType/trainedChannel/normalization constants plus an `onnx` documentation block (parityScoreTransform, deployedDigests) and top-level metadata (source/algorithm/validation standard).
- Key exports: JSON module only; consumed by mlAnomalyDetectorService (`subsystemConfig`, `getOnnxDoc`) and MLAnomalyMonitorModal.
- Contracts/invariants: structural integrity (finite scaler arrays, per-subsystem keys, threshold in range, featureScales[18..25]===1.0 pad) pinned by mlTrainedModelsMetadata.json.integrity.test; the ONNX digest chain is pinned separately (tests/unit/onnxDeployedDigests.test.ts).
- Cross-refs: mlAnomalyDetectorService, mlWorkerProtocol constants.
- Observations: consumers read it through `as any`/structural casts, so the integrity suite is the only guard.

### src/web/src/data/mlTrainedModelsMetadata.json.integrity.test.ts (249 lines) [tracked]
- Purpose: W68 — parsed-JSON structure audit (every assertion on executed values; no source scan).
- Contracts pinned: three top-level blocks; whole-document finiteness walk; per-subsystem feature/threshold/scaler sanity; pad dims exactly 0/1.
- Cross-refs: the JSON module.
- Observations: none.

### src/web/src/data/pslv-c59.json (247 lines) [tracked]
- Purpose: the shipped 12-hour PSLV-C59/IMS-1 LEOP campaign (compressed to 120 s) — scenarios with passes, injects, AAR baseline.
- Key exports: JSON module; consumed by CampaignRunner.
- Contracts/invariants: every `pass.station` must exist in GROUND_STATIONS; every `inject.fault` must be in SUPPORTED_FAULT_TYPES; LOS ≥ AOS; max_elevation_deg in [0,90]; aar_baseline parity with DEFAULT_AAR_BASELINE. Pinned by pslv-c59.integrity.test and campaignYamlParity (tests/unit).
- Cross-refs: CampaignRunner, campaignOrchestrator.
- Observations: none.

### src/web/src/data/pslv-c59.integrity.test.ts (117 lines) [tracked]
- Purpose: W68 — referential/structural audit of the campaign JSON.
- Contracts pinned: station ids resolve; fault names supported; T+ stamp ordering; elevation bounds; baseline parity.
- Cross-refs: the JSON, @shared/faultNames, groundStations.
- Observations: none.

### src/web/src/data/channelCatalog.test.ts (266 lines) [tracked]
- Purpose: K2-07/W69 — extractors resolve array members by DECLARED identity; pins the sci-bay-temp PAYLOAD read (live defect pre-fix) and eps-batt-t by id; pins the deliberate byIdentity fallback compromise.
- Cross-refs: channelCatalog.
- Observations: none.

### src/web/src/data/channelExtractorContract.test.ts (417 lines) [tracked]
- Purpose: W59 — the `number | null` extractor contract for all 35 channels (32 telemetered + 3 dark SCIENCE, the dark three asserting NO-DATA by definition) against seeded nominal values (undefined must never slip past `!== null`; no fabricated 0).
- Cross-refs: channelCatalog.
- Observations: none.

### src/web/src/data/channelExtractorReturnContract.test.ts (222 lines) [tracked]
- Purpose: DEFECT-2 follow-on — hostile-state return contract; `gnc-rate-x` short-array guard is the pinned outlier.
- Cross-refs: channelCatalog.
- Observations: none.

### src/web/src/data/geoDataIntegrity.test.ts (490 lines) [tracked]
- Purpose: W59 — geospatial registry integrity: units/order ([lon,lat]), missing fields, 350-vertex budget (with an explicit non-zero match count to defeat false-green scans).
- Cross-refs: groundStations, mccCoastlines, channelCatalog, DEFAULT_AAR_BASELINE; uses `?raw` source text via Vite.
- Observations: none.

### src/web/src/data/groundStations.freeze.test.ts (59 lines) [tracked]
- Purpose: W68 — runtime freeze of the registry (array, stations, antennas); write is a no-op/throw.
- Cross-refs: groundStations.
- Observations: none.

### src/web/src/data/mccCoastlines.test.ts (312 lines) [tracked]
- Purpose: W59 — `coastlineVertexCount()` coverage + orientation/shape invariants (a [lat,lon] swap would pass the range checks) + antimeridian wrapping.
- Cross-refs: mccCoastlines.
- Observations: none.

### src/web/src/data/adoption/content/manifest.json (401 lines) [tracked]
- Purpose: the GENERATION SOURCE for adoptionRegistry.ts — sections (slug/title/audience/group/summary/evidence/order) that scripts/build-adoption.mjs compiles into ADOPTION_SECTIONS.
- Key exports: JSON module (read by the build script only, not imported by the app).
- Contracts/invariants: 31 sections; manifest and the generated registry must stay in lockstep (`npm run adoption:build` is the only sanctioned edit path); every section carries an evidence list the review pass checks.
- Cross-refs: scripts/build-adoption.mjs, adoptionRegistry.ts, components/adoption/AdoptionWorkspace.tsx.
- Observations: manifests lists 31 sections; .md files present: 32 (32 incl. __limits__.md); manifest-only slugs: []; md-only slugs: [].

### src/web/src/data/adoption/content/builder-one-pager.md [tracked]
- Purpose: adoption-programme section "The one page version" (both, group start) — What OrbitDeck is, who it is for, the claim we can defend, what ships today, and what it does not cover — in one page.
- Key exports: none (raw `?raw` body consumed through adoptionRegistry's ADOPTION_SECTIONS).
- Contracts/invariants: claims must stay grounded in the section's evidence list (src/shared/faultNames.ts, src/web/src/scenarios/library/, src/web/public/profiles/, src/shared/commercial.ts); honesty rules apply (state what the platform cannot do; no claim without a cited file); edits go through manifest.json + `npm run adoption:build`.
- Cross-refs: adoptionRegistry, AdoptionWorkspace.
- Observations: none.

### src/web/src/data/adoption/content/why-adopt.md [tracked]
- Purpose: adoption-programme section "Why rehearse on OrbitDeck at all" (both, group start) — You cannot fault flying hardware on demand. OrbitDeck gives you safe fault injection, measured runs and an after-action review.
- Key exports: none (raw `?raw` body consumed through adoptionRegistry's ADOPTION_SECTIONS).
- Contracts/invariants: claims must stay grounded in the section's evidence list (README.md, src/web/src/sim/physicsEngine.ts, src/web/src/components/aar/AfterActionReviewModal.tsx); honesty rules apply (state what the platform cannot do; no claim without a cited file); edits go through manifest.json + `npm run adoption:build`.
- Cross-refs: adoptionRegistry, AdoptionWorkspace.
- Observations: none.

### src/web/src/data/adoption/content/what-orbitdeck-is-not.md [tracked]
- Purpose: adoption-programme section "What OrbitDeck is not" (both, group start) — Not a flight mission control system, not a command authority, and not a substitute for flatsat testing. Read this before you plan around it.
- Key exports: none (raw `?raw` body consumed through adoptionRegistry's ADOPTION_SECTIONS).
- Contracts/invariants: claims must stay grounded in the section's evidence list (README.md, docker-compose.yml, docs/twin-srd-audit-2026-10-17.md); honesty rules apply (state what the platform cannot do; no claim without a cited file); edits go through manifest.json + `npm run adoption:build`.
- Cross-refs: adoptionRegistry, AdoptionWorkspace.
- Observations: none.

### src/web/src/data/adoption/content/curriculum-integration.md [tracked]
- Purpose: adoption-programme section "Fitting OrbitDeck into a space systems engineering curriculum" (universities, group universities) — A 12-week module plan a lecturer can paste into a syllabus, one two-hour session per week.
- Key exports: none (raw `?raw` body consumed through adoptionRegistry's ADOPTION_SECTIONS).
- Contracts/invariants: claims must stay grounded in the section's evidence list (src/web/src/scenarios/library/01_ADCS-RW-001.yaml, src/web/src/scenarios/scenarioLibrary.ts); honesty rules apply (state what the platform cannot do; no claim without a cited file); edits go through manifest.json + `npm run adoption:build`.
- Cross-refs: adoptionRegistry, AdoptionWorkspace.
- Observations: none.

### src/web/src/data/adoption/content/course-labs.md [tracked]
- Purpose: adoption-programme section "Six ready lab exercises from the bundled scenario library" (universities, group universities) — Six labs with objective, the exact bundled scenario to load, what the student must notice, and what the AAR should show.
- Key exports: none (raw `?raw` body consumed through adoptionRegistry's ADOPTION_SECTIONS).
- Contracts/invariants: claims must stay grounded in the section's evidence list (src/web/src/scenarios/library/01_ADCS-RW-001.yaml, src/web/src/scenarios/library/02_EPS-BAT-002.yaml, src/web/src/scenarios/library/03_ADCS-ST-003.yaml, src/web/src/scenarios/library/04_PROP-VALVE-004.yaml); honesty rules apply (state what the platform cannot do; no claim without a cited file); edits go through manifest.json + `npm run adoption:build`.
- Cross-refs: adoptionRegistry, AdoptionWorkspace.
- Observations: none.

### src/web/src/data/adoption/content/capstone-cubesat.md [tracked]
- Purpose: adoption-programme section "Using OrbitDeck as the rehearsal layer for a student CubeSat" (universities, group universities) — From CDR to launch: derive scenarios from your FMECA, rehearse off-nominal passes, and record evidence for a review board.
- Key exports: none (raw `?raw` body consumed through adoptionRegistry's ADOPTION_SECTIONS).
- Contracts/invariants: claims must stay grounded in the section's evidence list (src/campaigns/pslv-c59.yaml, src/web/src/scenarios/scenario.schema.json); honesty rules apply (state what the platform cannot do; no claim without a cited file); edits go through manifest.json + `npm run adoption:build`.
- Cross-refs: adoptionRegistry, AdoptionWorkspace.
- Observations: none.

### src/web/src/data/adoption/content/thesis-research.md [tracked]
- Purpose: adoption-programme section "Using OrbitDeck as a research instrument" (universities, group universities) — What is research-grade about the platform, what is not, and how to make an experiment reproducible.
- Key exports: none (raw `?raw` body consumed through adoptionRegistry's ADOPTION_SECTIONS).
- Contracts/invariants: claims must stay grounded in the section's evidence list (src/web/src/utils/telemetryRingBuffer.ts, src/models/twin, docs/twin-srd-audit-2026-10-17.md); honesty rules apply (state what the platform cannot do; no claim without a cited file); edits go through manifest.json + `npm run adoption:build`.
- Cross-refs: adoptionRegistry, AdoptionWorkspace.
- Observations: none.

### src/web/src/data/adoption/content/instructor-authoring.md [tracked]
- Purpose: adoption-programme section "Authoring your own scenarios as an instructor" (universities, group universities) — Write a scenario in the YAML DSL from scratch, and understand the flight-test gate that can reject it.
- Key exports: none (raw `?raw` body consumed through adoptionRegistry's ADOPTION_SECTIONS).
- Contracts/invariants: claims must stay grounded in the section's evidence list (src/web/src/scenarios/scenario.schema.json, src/shared/scenarioSchema.ts, src/shared/faultNames.ts, src/web/src/scenarios/library/01_ADCS-RW-001.yaml); honesty rules apply (state what the platform cannot do; no claim without a cited file); edits go through manifest.json + `npm run adoption:build`.
- Cross-refs: adoptionRegistry, AdoptionWorkspace.
- Observations: none.

### src/web/src/data/adoption/content/assessment-grading.md [tracked]
- Purpose: adoption-programme section "Assessment: scoring, after-action review and certificates" (universities, group universities) — How a lecturer turns a rehearsal into a grade, and the durability caveat that decides whether the record survives.
- Key exports: none (raw `?raw` body consumed through adoptionRegistry's ADOPTION_SECTIONS).
- Contracts/invariants: claims must stay grounded in the section's evidence list (src/web/src/scenarios/scoring.ts, src/web/src/components/aar/AfterActionReviewModal.tsx, src/web/src/components/aar/QualificationCertificateModal.tsx); honesty rules apply (state what the platform cannot do; no claim without a cited file); edits go through manifest.json + `npm run adoption:build`.
- Cross-refs: adoptionRegistry, AdoptionWorkspace.
- Observations: none.

### src/web/src/data/adoption/content/multiseat-classroom.md [tracked]
- Purpose: adoption-programme section "Running a multi-seat classroom session" (universities, group universities) — Instructor and trainee seats in one room: who may do what, which seat hosts physics, and a run-of-show for two hours.
- Key exports: none (raw `?raw` body consumed through adoptionRegistry's ADOPTION_SECTIONS).
- Contracts/invariants: claims must stay grounded in the section's evidence list (src/shared/roomEvents.ts, src/web/src/components/multiplayer/MultiplayerRoomModal.tsx, src/server/src/server.ts); honesty rules apply (state what the platform cannot do; no claim without a cited file); edits go through manifest.json + `npm run adoption:build`.
- Cross-refs: adoptionRegistry, AdoptionWorkspace.
- Observations: none.

### src/web/src/data/adoption/content/accessibility-classroom.md [tracked]
- Purpose: adoption-programme section "Accessibility and low-end lab hardware" (universities, group universities) — What the console does for accessibility, how it degrades without a GPU, and where a lecturer must plan around it.
- Key exports: none (raw `?raw` body consumed through adoptionRegistry's ADOPTION_SECTIONS).
- Contracts/invariants: claims must stay grounded in the section's evidence list (src/web/src/App.tsx, src/web/src/components/3d/Satellite3DViewerR3F.tsx); honesty rules apply (state what the platform cannot do; no claim without a cited file); edits go through manifest.json + `npm run adoption:build`.
- Cross-refs: adoptionRegistry, AdoptionWorkspace.
- Observations: none.

### src/web/src/data/adoption/content/student-data-privacy.md [tracked]
- Purpose: adoption-programme section "Student data: what is stored, where, and for how long" (universities, group universities) — An answer for the registrar: which records exist, where each lives, and what survives a restart.
- Key exports: none (raw `?raw` body consumed through adoptionRegistry's ADOPTION_SECTIONS).
- Contracts/invariants: claims must stay grounded in the section's evidence list (src/server/src/server.ts, docker-compose.yml, src/shared/commercial.ts); honesty rules apply (state what the platform cannot do; no claim without a cited file); edits go through manifest.json + `npm run adoption:build`.
- Cross-refs: adoptionRegistry, AdoptionWorkspace.
- Observations: none.

### src/web/src/data/adoption/content/licensing-costs.md [tracked]
- Purpose: adoption-programme section "Licensing and cost for a university or a small team" (both, group operate) — The repository is MIT and free to self-host. The five plan tiers, their published INR fees and seat limits, and what an account adds.
- Key exports: none (raw `?raw` body consumed through adoptionRegistry's ADOPTION_SECTIONS).
- Contracts/invariants: claims must stay grounded in the section's evidence list (LICENSE, src/shared/commercial.ts, docs/pricing.md); honesty rules apply (state what the platform cannot do; no claim without a cited file); edits go through manifest.json + `npm run adoption:build`.
- Cross-refs: adoptionRegistry, AdoptionWorkspace.
- Observations: none.

### src/web/src/data/adoption/content/lab-deployment.md [tracked]
- Purpose: adoption-programme section "Deploying OrbitDeck for a lab or a team" (both, group operate) — The docker compose path: services, ports, TLS, required secrets, and the honest state split.
- Key exports: none (raw `?raw` body consumed through adoptionRegistry's ADOPTION_SECTIONS).
- Contracts/invariants: claims must stay grounded in the section's evidence list (docker-compose.yml, deploy/nginx.conf, Dockerfile, docs/installation.md); honesty rules apply (state what the platform cannot do; no claim without a cited file); edits go through manifest.json + `npm run adoption:build`.
- Cross-refs: adoptionRegistry, AdoptionWorkspace.
- Observations: none.

### src/web/src/data/adoption/content/__limits__.md (392 lines) [tracked]
- Purpose: the limits register — the long-form "what OrbitDeck cannot do" section, linked from the cold-entry banner via `?section=__limits__`.
- Key exports: none (raw `?raw` body; addressed by AdoptionWorkspace's `?section=` deep link).
- Contracts/invariants: same evidence/honesty rules as every adoption section; addressed by the App banner's onOpenLimits which writes `view=adopt&section=__limits__` BEFORE switching views so the workspace opens on it; not listed in manifest.json's sections, so it must be kept in sync by the build/registry separately.
- Cross-refs: adoptionRegistry (slug routing), App.tsx onOpenLimits, AdoptionWorkspace.
- Observations: this body file has no manifest section entry (31 sections vs 32 .md files) — by design: AdoptionWorkspace renders it through a SPECIAL-CASED `__limits__` slug (line 44/88/132) rather than an ADOPTION_SECTIONS row, so it must keep its literal name and stays out of the generated registry.

### src/web/src/data/adoption/content/workstation-classroom.md [tracked]
- Purpose: adoption-programme section "A classroom with no server at all" (universities, group operate) — The single-workstation path, including the software-rasteriser fallback and what is lost without the server.
- Key exports: none (raw `?raw` body consumed through adoptionRegistry's ADOPTION_SECTIONS).
- Contracts/invariants: claims must stay grounded in the section's evidence list (src/web/vite.config.ts, src/web/src/components/3d/Satellite3DViewerR3F.tsx); honesty rules apply (state what the platform cannot do; no claim without a cited file); edits go through manifest.json + `npm run adoption:build`.
- Cross-refs: adoptionRegistry, AdoptionWorkspace.
- Observations: none.

### src/web/src/data/adoption/content/security-procurement.md [tracked]
- Purpose: adoption-programme section "Security review: what your IT and security team will ask" (teams, group operate) — The shipped security posture, and the questions the repository does not answer.
- Key exports: none (raw `?raw` body consumed through adoptionRegistry's ADOPTION_SECTIONS).
- Contracts/invariants: claims must stay grounded in the section's evidence list (deploy/nginx.conf, src/server/src/auth.ts, docker-compose.yml); honesty rules apply (state what the platform cannot do; no claim without a cited file); edits go through manifest.json + `npm run adoption:build`.
- Cross-refs: adoptionRegistry, AdoptionWorkspace.
- Observations: none.

### src/web/src/data/adoption/content/team-adoption-roadmap.md [tracked]
- Purpose: adoption-programme section "A 90-day adoption plan for a mission team" (teams, group teams) — Week by week from standing it up to reviewing rehearsal evidence, with a deliverable and a go/no-go check per phase.
- Key exports: none (raw `?raw` body consumed through adoptionRegistry's ADOPTION_SECTIONS).
- Contracts/invariants: claims must stay grounded in the section's evidence list (src/web/src/scenarios/library/01_ADCS-RW-001.yaml, src/web/src/data/channelCatalog.ts, docs/g1-spacecraft-profile-spec.md, src/web/public/profiles/example-cubesat.yaml); honesty rules apply (state what the platform cannot do; no claim without a cited file); edits go through manifest.json + `npm run adoption:build`.
- Cross-refs: adoptionRegistry, AdoptionWorkspace.
- Observations: none.

### src/web/src/data/adoption/content/connect-your-telemetry.md [tracked]
- Purpose: adoption-programme section "Mapping your spacecraft telemetry onto a runtime profile" (teams, group teams) — Declare your channel set in YAML under public/profiles/: re-label, re-range and re-limit the shipped signals, add dark channels, and keep the NO DATA honesty rule.
- Key exports: none (raw `?raw` body consumed through adoptionRegistry's ADOPTION_SECTIONS).
- Contracts/invariants: claims must stay grounded in the section's evidence list (src/web/src/data/spacecraftProfile.ts, src/web/public/profiles/example-cubesat.yaml, src/web/public/profiles/default.yaml, docs/g1-spacecraft-profile-spec.md, src/web/src/types/channels.ts); honesty rules apply (state what the platform cannot do; no claim without a cited file); edits go through manifest.json + `npm run adoption:build`.
- Cross-refs: adoptionRegistry, AdoptionWorkspace.
- Observations: none.

### src/web/src/data/adoption/content/fault-taxonomy-mapping.md [tracked]
- Purpose: adoption-programme section "Mapping your FDIR to the supported fault taxonomy" (teams, group teams) — Which of your failure modes are representable today, which map onto an alias, and which need engine work.
- Key exports: none (raw `?raw` body consumed through adoptionRegistry's ADOPTION_SECTIONS).
- Contracts/invariants: claims must stay grounded in the section's evidence list (src/shared/faultNames.ts, src/web/src/scenarios/faultRouting.ts); honesty rules apply (state what the platform cannot do; no claim without a cited file); edits go through manifest.json + `npm run adoption:build`.
- Cross-refs: adoptionRegistry, AdoptionWorkspace.
- Observations: none.

### src/web/src/data/adoption/content/fmeca-to-scenario.md [tracked]
- Purpose: adoption-programme section "Turning your FMECA into scenario YAML" (teams, group teams) — A worked method from one FMECA row to a scenario that passes the flight-test gate.
- Key exports: none (raw `?raw` body consumed through adoptionRegistry's ADOPTION_SECTIONS).
- Contracts/invariants: claims must stay grounded in the section's evidence list (src/web/src/scenarios/scenario.schema.json, src/shared/scenarioSchema.ts, src/web/src/scenarios/loader.ts); honesty rules apply (state what the platform cannot do; no claim without a cited file); edits go through manifest.json + `npm run adoption:build`.
- Cross-refs: adoptionRegistry, AdoptionWorkspace.
- Observations: none.

### src/web/src/data/adoption/content/ccsds-integration.md [tracked]
- Purpose: adoption-programme section "Bringing your CCSDS downlink into the packet inspector" (teams, group teams) — Exactly which CCSDS subset is implemented, so you can tell whether your downlink format fits.
- Key exports: none (raw `?raw` body consumed through adoptionRegistry's ADOPTION_SECTIONS).
- Contracts/invariants: claims must stay grounded in the section's evidence list (src/web/src/components/ccsds/CCSDSPacketInspectorModal.tsx); honesty rules apply (state what the platform cannot do; no claim without a cited file); edits go through manifest.json + `npm run adoption:build`.
- Cross-refs: adoptionRegistry, AdoptionWorkspace.
- Observations: none.

### src/web/src/data/adoption/content/ml-on-your-telemetry.md [tracked]
- Purpose: adoption-programme section "Training anomaly detectors on your own telemetry" (teams, group teams) — The train, export to ONNX, serve-in-browser pipeline, and the honest limits of the detector on a small corpus.
- Key exports: none (raw `?raw` body consumed through adoptionRegistry's ADOPTION_SECTIONS).
- Contracts/invariants: claims must stay grounded in the section's evidence list (src/web/src/services/mlAnomalyDetectorService.ts, src/web/src/data/mlTrainedModelsMetadata.json, tools); honesty rules apply (state what the platform cannot do; no claim without a cited file); edits go through manifest.json + `npm run adoption:build`.
- Cross-refs: adoptionRegistry, AdoptionWorkspace.
- Observations: none.

### src/web/src/data/adoption/content/leop-campaign-rehearsal.md [tracked]
- Purpose: adoption-programme section "Rehearsing LEOP with a campaign, not a single drill" (teams, group teams) — Use the shipped PSLV-C59 campaign as the template for chaining scenarios across a mission timeline.
- Key exports: none (raw `?raw` body consumed through adoptionRegistry's ADOPTION_SECTIONS).
- Contracts/invariants: claims must stay grounded in the section's evidence list (src/campaigns/pslv-c59.yaml, src/web/src/scenarios/campaignOrchestrator.ts); honesty rules apply (state what the platform cannot do; no claim without a cited file); edits go through manifest.json + `npm run adoption:build`.
- Cross-refs: adoptionRegistry, AdoptionWorkspace.
- Observations: none.

### src/web/src/data/adoption/content/aar-post-anomaly.md [tracked]
- Purpose: adoption-programme section "After-action review for a real anomaly your team had" (teams, group teams) — Reconstruct the event as a scenario, rehearse the response, and compare decisions against a recorded baseline.
- Key exports: none (raw `?raw` body consumed through adoptionRegistry's ADOPTION_SECTIONS).
- Contracts/invariants: claims must stay grounded in the section's evidence list (src/web/src/components/aar/AfterActionReviewModal.tsx, src/web/src/scenarios/scoring.ts); honesty rules apply (state what the platform cannot do; no claim without a cited file); edits go through manifest.json + `npm run adoption:build`.
- Cross-refs: adoptionRegistry, AdoptionWorkspace.
- Observations: none.

### src/web/src/data/adoption/content/counterfactual-mishap.md [tracked]
- Purpose: adoption-programme section "Counterfactual debrief: what if the operator had done otherwise" (teams, group teams) — Branch from any replay frame, edit the timeline, and re-run against a re-simulated baseline.
- Key exports: none (raw `?raw` body consumed through adoptionRegistry's ADOPTION_SECTIONS).
- Contracts/invariants: claims must stay grounded in the section's evidence list (src/web/src/components/debrief/MissionDebriefModal.tsx, src/web/src/sim/physicsEngine.ts); honesty rules apply (state what the platform cannot do; no claim without a cited file); edits go through manifest.json + `npm run adoption:build`.
- Cross-refs: adoptionRegistry, AdoptionWorkspace.
- Observations: none.

### src/web/src/data/adoption/content/mission-theater-audit.md [tracked]
- Purpose: adoption-programme section "Mission Theater: evidence you can hand to a review board" (teams, group teams) — The hash-chained session journal: what it proves, who can read it, and how long it is kept.
- Key exports: none (raw `?raw` body consumed through adoptionRegistry's ADOPTION_SECTIONS).
- Contracts/invariants: claims must stay grounded in the section's evidence list (src/web/src/components/theater/MissionTheaterModal.tsx, src/server/src/server.ts); honesty rules apply (state what the platform cannot do; no claim without a cited file); edits go through manifest.json + `npm run adoption:build`.
- Cross-refs: adoptionRegistry, AdoptionWorkspace.
- Observations: none.

### src/web/src/data/adoption/content/federated-across-teams.md [tracked]
- Purpose: adoption-programme section "Federated anomaly detection across partner teams" (teams, group teams) — Room-scoped federated rounds, and why this is explicitly not formal differential privacy.
- Key exports: none (raw `?raw` body consumed through adoptionRegistry's ADOPTION_SECTIONS).
- Contracts/invariants: claims must stay grounded in the section's evidence list (src/shared/roomEvents.ts, src/server/src/server.ts); honesty rules apply (state what the platform cannot do; no claim without a cited file); edits go through manifest.json + `npm run adoption:build`.
- Cross-refs: adoptionRegistry, AdoptionWorkspace.
- Observations: none.

### src/web/src/data/adoption/content/orbit-groundstation-config.md [tracked]
- Purpose: adoption-programme section "Configuring orbit and ground stations for your mission" (teams, group teams) — Set your spacecraft model, ground-station registry and pass LUT, and know what each one drives.
- Key exports: none (raw `?raw` body consumed through adoptionRegistry's ADOPTION_SECTIONS).
- Contracts/invariants: claims must stay grounded in the section's evidence list (src/web/src/data/groundStations.ts, src/web/src/sim/spacecraftModels.ts, src/web/src/utils/passLut.ts); honesty rules apply (state what the platform cannot do; no claim without a cited file); edits go through manifest.json + `npm run adoption:build`.
- Cross-refs: adoptionRegistry, AdoptionWorkspace.
- Observations: none.

### src/web/src/data/adoption/content/digital-twin-library.md [tracked]
- Purpose: adoption-programme section "Embedding the C++ twin library in your own toolchain" (teams, group teams) — The extern C API and its build, plus the honest JS-to-C++ parity status before you depend on numerical agreement.
- Key exports: none (raw `?raw` body consumed through adoptionRegistry's ADOPTION_SECTIONS).
- Contracts/invariants: claims must stay grounded in the section's evidence list (src/models/twin, docs/twin-srd-audit-2026-10-17.md, COLLABORATION.md); honesty rules apply (state what the platform cannot do; no claim without a cited file); edits go through manifest.json + `npm run adoption:build`.
- Cross-refs: adoptionRegistry, AdoptionWorkspace.
- Observations: none.

### src/web/src/data/adoption/content/integration-with-existing-mcs.md [tracked]
- Purpose: adoption-programme section "Where rehearsal sits next to your existing mission control system" (teams, group teams) — Your MCS flies the spacecraft; OrbitDeck rehearses the decisions offline. What may cross the boundary, and what must not.
- Key exports: none (raw `?raw` body consumed through adoptionRegistry's ADOPTION_SECTIONS).
- Contracts/invariants: claims must stay grounded in the section's evidence list (src/web/src/utils/telemetryRingBuffer.ts, deploy/nginx.conf); honesty rules apply (state what the platform cannot do; no claim without a cited file); edits go through manifest.json + `npm run adoption:build`.
- Cross-refs: adoptionRegistry, AdoptionWorkspace.
- Observations: none.

### src/web/src/data/adoption/content/contribute-and-support.md [tracked]
- Purpose: adoption-programme section "Contributing back and getting help" (both, group limits) — Add a scenario or a channel without breaking a gate, and where to file an issue.
- Key exports: none (raw `?raw` body consumed through adoptionRegistry's ADOPTION_SECTIONS).
- Contracts/invariants: claims must stay grounded in the section's evidence list (LICENSE, COLLABORATION.md, docs/open-source-licenses.md); honesty rules apply (state what the platform cannot do; no claim without a cited file); edits go through manifest.json + `npm run adoption:build`.
- Cross-refs: adoptionRegistry, AdoptionWorkspace.
- Observations: none.


### src/web/src/scenarios/campaignOrchestrator.ts (1356 lines) [tracked]
- Purpose: chains YAML campaign scenarios across a compressed mission timeline with timed fault injects and per-scenario AAR generation.
- Key exports: `TwinFaultInjector`, `CampaignScenario` (`scenario_id?` optional by design), `Campaign`, `CampaignSkippedScenario`, `CampaignProgress`, `CampaignStepCompletion`, `ScenarioCompletionData`, `CampaignFDIRTiming`, `reportCampaignFDIRTiming`, `takeCampaignFDIRTiming`, `clearCampaignFDIRTiming`, `validateCampaignAgainstSchema`, `CampaignRejectedEntry`, `CampaignDiagnostic`, `CAMPAIGN_DIAGNOSTICS_CAP=200`, `campaignDiagnostics`, `CampaignLoadResult`, `CampaignOrchestrator` (loadCampaign/parseYaml/start/pause/resume/completeCurrentScenario/getProgress/destroy).
- Contracts/invariants:
  - D-25 validation before install: `T+HH:MM` per scenario `at`, strictly-increasing; `T+HH:MM[:SS]` for pass stamps; `pass.station` must be in `ground_stations`; los ≥ aos; max elevation ≤ 90; fdir_phase bounded to `SCHEMA_PHASES`; fault must be supported; path-qualified errors split document vs entry (entry failures dropped + recorded, never silently scheduled). Pinned by campaignOrchestrator.test.
  - Compression `campaignTimeCompression()` = 0.0027 (12 h → ~120 s) unless `VITE_CAMPAIGN_REALTIME=true`; one reader for both scenario scheduling and inject timing (W59).
  - Timer lifecycle: pause cancels BOTH timers and freezes `pausedAt` once; resume re-arms only REMAINING delay (WEB-B12) and consumes the wake pair (BUG-06); a re-begin never orphans an inject timer; completion ends the inject's lifecycle with its scenario.
  - K2-08: missing scenario_id with an EMPTY library skips observably; FEAT-8 fallback to library[0] recorded in `progress.skipped`.
  - K2-10: AAR scenarioId for an unresolved entry is the collision-safe `UNRESOLVED:<at>` sentinel.
  - A11 MINOR-7: effective time limit = max(campaign time_limit_s, sum of resolved step budgets + 30 s); non-finite step budgets excluded; ISS-21: caller metrics coerced once at the boundary via `finiteOrFallback` (NaN never reaches the record, log names the source); score via `computeFdirScore('campaign', …)`; `isSynthetic: !hasRealData`.
- Cross-refs: CampaignRunner, FDIRChecklistPanel (timing bridge), twinStore, scenarios/scoring, @shared/faultNames, @shared/scenarioSchema.
- Observations: `getProgress()` returns the live mutable `progress` object (callers could mutate campaign state); the model-level `Camera` note — `buildAAR` reads `this.campaign!` after the method contract already ensured non-null, fine.

### src/web/src/scenarios/faultRouting.ts (413 lines) [tracked]
- Purpose: the pure scenario→fault decision — vocabulary normalization, per-fault parameter contract, intensity sanitization, profile-exclusion gate.
- Key exports: re-exports `SUPPORTED_FAULT_TYPES/DEFAULT_FALLBACK_FAULT/LIBRARY_SCENARIO_FAULTS/normalizeFaultType/SupportedFaultType`; `MAX_INJECT_INTENSITY=2`, `MIN_INJECT_INTENSITY=0.1`, `resolveInjectIntensity`, `SUPPORTED_FAULT_PARAMETERS` (per-fault allow-list of 23 keys, 10 measured live vs engine), `unknownFaultParameterKeys`, `normalizeInjectParams`, `CompiledInject`, `compileInjectBlock`, `FaultNotSelectedProblem`, `faultSelectionProblem`, `ScenarioFaultResolution`, `resolveScenarioFault`.
- Contracts/invariants: intensity — non-finite/non-positive → 1.0, else clamp [0.1, 2]; K2-04: only a fault's declared param keys cross the boundary (plus `intensity`); `onset_time_s: 0` honoured (A11 MINOR-5); G2 D1: an active profile's `faults.enabled` exclusion returns `fault/not-selected` naming the REFUSED fault — callers must report, never substitute the fallback; the gate applies to library-fallback faults too. The header's engine-consumption citations are pinned against physicsEngine source text by faultRouting.test (NEW-FROUTE-1).
- Cross-refs: loader, campaignOrchestrator, twinStore, MultiplayerRoomModal, sim/physicsEngine.
- Observations:
  - Verified citation set (re-measured against engine ae7d0c66): the 16 consumed-param reads at :1424-1426, :1497-1499, :1536, :1557-1558, :1566, :1599-1600, :1639-1640, :1678-1679 are cited identically by this header and faultModels.ts (faultModels.ts cites only those 16 param lines); `physicsEngine.ts:611` (`injectFault`) is cited by faultRouting only — so there is no divergence in the param set to reconcile. faultRouting.ts:148/:176/:183/:188/:211 are move-notice / FAULT-arm label lines (incl. the :NNN placeholder), not numeric param-line cites; the scraping suite is the authority either way (see findings).

### src/web/src/scenarios/faultModels.ts (120+ lines read; G2 registry) [tracked]
- Purpose: G2 D1 — the machine-checkable fault-model registry (metadata about engine arms: consumed parameters, alarms, recovery commands, observable channel).
- Key exports: `FaultModelParameter`, `FaultModel`, `FAULT_MODELS: Readonly<Record<SupportedFaultType, FaultModel>>` (7 models; widening the vocabulary without registering is a COMPILE error).
- Contracts/invariants: `consumedParameters` are the keys the ENGINE ARM reads (defaults = the arm's literal fallbacks); the battery's EMPTY list is the designed ZERO-PARAMETER EXEMPTION (never invent a parameter); `observableChannelId` must be a catalog id WITH an extractor (NO DATA is not rehearsable); `recoveryCommands` must reach `clearFault`. Pinned by tests/unit/g2FaultContribution.test.ts (source scrape) and faultModelsEffect.test (real-twin effect/observability/recovery).
- Cross-refs: faultRouting, sim/physicsEngine, @shared/faultNames.
- Observations: per-key comments cite only the 16 physicsEngine param-read lines (:1424-1679), identical to faultRouting.ts's param reads (verified vs engine ae7d0c66; `physicsEngine.ts:611` is cited by faultRouting only) — no divergence in the param set; the effect suite drives real behaviour.

### src/web/src/scenarios/loader.ts (567 lines) [tracked]
- Purpose: the scenario DSL compiler — YAML → shared schema validation → type gate → FDIRScenario.
- Key exports: `validateScenarioAgainstSchema` (thin re-export of shared rules), `ScenarioDiagnostic`, `LOADER_DIAGNOSTICS_CAP=200`, `loaderDiagnostics`, `SCENARIO_LIBRARY_YAML_SOURCES`, `compileTelemetrySignatures`, `compileScenario`.
- Contracts/invariants: any invalid scenario is EXCLUDED and reported (never silently dropped, never half-compiled); TWO gates — the shared semantic validator (`validateScenarioDocument`) then a strict SHAPE gate (`scenarioShapeErrors`) closing the String()/Number() coercion holes (title:42, onset_time_s:true → T+1, blank strings, non-finite param leaves); K2-04 undeclared param keys reject the pack; K2-02 trigger_time_s must be finite non-negative (rejects, never defaults); D-28 flight-data templates normalize (`fdir_checklist`, `acceptance_criteria`); K2-03 `telemetry_signatures` compile onto the scenario. Pinned by loader.test (802 lines).
- Cross-refs: scenarioLibrary, scenarioPackService, ScenarioAuthoringModal, @shared/scenarioSchema.
- Observations: none.

### src/web/src/scenarios/scenarioLibrary.ts (28 lines) [tracked]
- Purpose: compiles the bundled YAML library (eager `import.meta.glob('./library/*.yaml', ?raw)`) into `SCENARIO_LIBRARY`, sorted by path.
- Key exports: `SCENARIO_LIBRARY`.
- Contracts/invariants: the YAML files are the CANONICAL source (edit those, never TS literals); compile failures surface through loaderDiagnostics with a console.warn.
- Cross-refs: twinStore, campaignOrchestrator, scenario picker.
- Observations: none.

### src/web/src/scenarios/scoring.ts (78 lines) [tracked]
- Purpose: the ONE pure home for the two FDIR AAR scoring models ('campaign' and 'console').
- Key exports: `FdirScoringModel`, `FdirScoreInput`, `computeFdirScore`.
- Contracts/invariants: campaign = clamp(100 − 0.5·(elapsed−expert) − 5·hesitations), NOT rounded, time term NOT floored; console = round(clamp(100 − max(0,0.5·(elapsed−expert)) − 5·missed − 10·rejected + 15·health/100)); non-finite → clamp floor 0 (AUDIT P2 — never NaN, which would make the record un-signable). Pinned by scoring.test + tests/unit.
- Cross-refs: campaignOrchestrator; twinStore still INLINES the console formula (documented residual divergence — the store wave must replace it).
- Observations: the documented duplication in twinStore.handleScenarioComplete is real in the current tree (lines 1107-1137) — an editor changing the console model here alone would leave the live AAR on the old formula.

### src/web/src/scenarios/scenario.schema.json (JSON Schema draft-07) [tracked]
- Purpose: the formal DSL spec for the marketplace/tooling; the runtime validator implements its required/type/enum subset by hand.
- Contracts/invariants: required set (scenario_id pattern `^SCN-[A-Z0-9]+-[0-9]{2,}$`, code, title, subsystem enum, difficulty enum Standard/Elevated/Critical, summary, historical_analog, trigger_time_s ≥0, inject, steps, success_criteria); `additionalProperties: true` (flight-data templates depend on extras).
- Cross-refs: loader, @shared/scenarioSchema.
- Observations: the schema is WRITE-ONCE documentation — the runtime authority is the shared validator; keep them aligned manually.

### src/web/src/scenarios/library/01_ADCS-RW-001.yaml [tracked]
- Purpose: bundled scenario pack SCN-ADCS-01 / ADCS-RW-001 — "Reaction Wheel Bearing Degradation & Stalling".
- Key exports: none (YAML compiled by scenarioLibrary via compileScenario).
- Contracts/invariants: must compile through the loader's shared validator + strict shape gate + K2-04 parameter allow-list; trigger_time_s 5 (8 for -006), onset 5 s; fault aliases resolve through @shared/faultNames. RW-2 friction ramp (alias friction_ramp), trigger 5 s; the FEAT-8 library[0] fallback scenario.
- Cross-refs: scenarioLibrary, campaignOrchestrator, successCriteria wiring.
- Observations: none.

### src/web/src/scenarios/library/02_EPS-BAT-002.yaml [tracked]
- Purpose: bundled scenario pack SCN-EPS-02 / EPS-BAT-002 — "Li-Ion Battery Cell #2 Thermal Runaway Excursion".
- Key exports: none (YAML compiled by scenarioLibrary via compileScenario).
- Contracts/invariants: must compile through the loader's shared validator + strict shape gate + K2-04 parameter allow-list; trigger_time_s 5 (8 for -006), onset 5 s; fault aliases resolve through @shared/faultNames. exothermic_thermal_runaway alias, trigger 5 s; its success criteria were once hard-coded unevaluable (epsStPackCriteria suite).
- Cross-refs: scenarioLibrary, campaignOrchestrator, successCriteria wiring.
- Observations: none.

### src/web/src/scenarios/library/03_ADCS-ST-003.yaml [tracked]
- Purpose: bundled scenario pack SCN-ADCS-03 / ADCS-ST-003 — "Primary Star Tracker Optical Lock Loss & Attitude Drift".
- Key exports: none (YAML compiled by scenarioLibrary via compileScenario).
- Contracts/invariants: must compile through the loader's shared validator + strict shape gate + K2-04 parameter allow-list; trigger_time_s 5 (8 for -006), onset 5 s; fault aliases resolve through @shared/faultNames. seu_radiation_bit_flip alias, trigger 5 s; criteria-evaluability pinned by epsStPackCriteria.
- Cross-refs: scenarioLibrary, campaignOrchestrator, successCriteria wiring.
- Observations: none.

### src/web/src/scenarios/library/04_PROP-VALVE-004.yaml [tracked]
- Purpose: bundled scenario pack SCN-PROP-04 / PROP-VALVE-004 — "RCS Cold-Gas Manifold Overpressure & Purge".
- Key exports: none (YAML compiled by scenarioLibrary via compileScenario).
- Contracts/invariants: must compile through the loader's shared validator + strict shape gate + K2-04 parameter allow-list; trigger_time_s 5 (8 for -006), onset 5 s; fault aliases resolve through @shared/faultNames. thermal_overpressure_ramp alias, trigger 5 s; criteria pinned by propPackCriteria.
- Cross-refs: scenarioLibrary, campaignOrchestrator, successCriteria wiring.
- Observations: none.

### src/web/src/scenarios/library/05_EPS-SHED-005.yaml [tracked]
- Purpose: bundled scenario pack SCN-EPS-05 / EPS-SHED-005 — "EPS Emergency Load Shedding Under a Cell #2 Thermal Excursion".
- Key exports: none (YAML compiled by scenarioLibrary via compileScenario).
- Contracts/invariants: must compile through the loader's shared validator + strict shape gate + K2-04 parameter allow-list; trigger_time_s 5 (8 for -006), onset 5 s; fault aliases resolve through @shared/faultNames. exothermic_thermal_runaway alias; exercises the latched shed commands.
- Cross-refs: scenarioLibrary, campaignOrchestrator, successCriteria wiring.
- Observations: none.

### src/web/src/scenarios/library/06_ADCS-RW-006.yaml [tracked]
- Purpose: bundled scenario pack SCN-ADCS-06 / ADCS-RW-006 — "Reaction-wheel friction ramp on RW-2".
- Key exports: none (YAML compiled by scenarioLibrary via compileScenario).
- Contracts/invariants: must compile through the loader's shared validator + strict shape gate + K2-04 parameter allow-list; trigger_time_s 5 (8 for -006), onset 5 s; fault aliases resolve through @shared/faultNames. Canonical RW2_BEARING_DEGRADATION name (not an alias), trigger 8 s / onset 5 s.
- Cross-refs: scenarioLibrary, campaignOrchestrator, successCriteria wiring.
- Observations: none.

### src/web/src/scenarios/library/07_PROP-PURGE-007.yaml [tracked]
- Purpose: bundled scenario pack SCN-PROP-07 / PROP-PURGE-007 — "Tank Overpressure: Bleed the Tank at the Annunciator".
- Key exports: none (YAML compiled by scenarioLibrary via compileScenario).
- Contracts/invariants: must compile through the loader's shared validator + strict shape gate + K2-04 parameter allow-list; trigger_time_s 5 (8 for -006), onset 5 s; fault aliases resolve through @shared/faultNames. Canonical PROPULSION_OVERPRESSURE.
- Cross-refs: scenarioLibrary, campaignOrchestrator, successCriteria wiring.
- Observations: none.

### src/web/src/scenarios/library/08_ADCS-ST-008.yaml [tracked]
- Purpose: bundled scenario pack SCN-ADCS-08 / ADCS-ST-008 — "Star Tracker #1 Lock Loss: Hand Over to ST-2, Do Not Thruster-Fight".
- Key exports: none (YAML compiled by scenarioLibrary via compileScenario).
- Contracts/invariants: must compile through the loader's shared validator + strict shape gate + K2-04 parameter allow-list; trigger_time_s 5 (8 for -006), onset 5 s; fault aliases resolve through @shared/faultNames. Canonical STAR_TRACKER_LOCK_LOSS.
- Cross-refs: scenarioLibrary, campaignOrchestrator, successCriteria wiring.
- Observations: none.

### src/web/src/scenarios/library/09_EPS-CELL-009.yaml [tracked]
- Purpose: bundled scenario pack SCN-EPS-09 / EPS-CELL-009 — "Battery Cell #2 Thermal Excursion: Isolate the Cell First, Then Shed".
- Key exports: none (YAML compiled by scenarioLibrary via compileScenario).
- Contracts/invariants: must compile through the loader's shared validator + strict shape gate + K2-04 parameter allow-list; trigger_time_s 5 (8 for -006), onset 5 s; fault aliases resolve through @shared/faultNames. Canonical BATTERY_CELL2_THERMAL_RUNAWAY.
- Cross-refs: scenarioLibrary, campaignOrchestrator, successCriteria wiring.
- Observations: none.

### src/web/src/scenarios/library/10_ADCS-FOD-010.yaml [tracked]
- Purpose: bundled scenario pack SCN-ADCS-10 / ADCS-FOD-010 — "RW-2 Current-Deviation Warning: Confirm the Telemetry Before You Commit the Spare".
- Key exports: none (YAML compiled by scenarioLibrary via compileScenario).
- Contracts/invariants: must compile through the loader's shared validator + strict shape gate + K2-04 parameter allow-list; trigger_time_s 5 (8 for -006), onset 5 s; fault aliases resolve through @shared/faultNames. Canonical RW2_BEARING_DEGRADATION; exercises the FOD debounce warning tier.
- Cross-refs: scenarioLibrary, campaignOrchestrator, successCriteria wiring.
- Observations: none.


### src/web/src/scenarios/campaignOrchestrator.test.ts (655 lines) [tracked]
- Purpose: N3 — K2-08 (empty-library skip observability) and K2-10 (UNRESOLVED sentinel), plus D-25 validation edge coverage.
- Cross-refs: campaignOrchestrator.
- Observations: header notes the pre-existing FEAT-8 suite lives in tests/unit and this file pins only the N3 delta.

### src/web/src/scenarios/epsStPackCriteria.test.ts (322 lines) [tracked]
- Purpose: NEW-SCENCRIT-2 — EPS-02 and ST-03 pack criteria must be machine-evaluable with the production context (the previous criteria hard-coded `unevaluable`, downgrading every flawless run to indeterminate).
- Cross-refs: scenario library, @shared/successCriteria.
- Observations: none.

### src/web/src/scenarios/faultModelsEffect.test.ts (191 lines) [tracked]
- Purpose: G2 D2.2/D2.3/D2.4 — drives the real twin to prove EFFECT (observable channel moves vs no-fault), OBSERVABILITY (non-null extractor) and RECOVERY (command clears, channel returns) for every registered fault.
- Cross-refs: faultModels, sim/physicsEngine.
- Observations: none.

### src/web/src/scenarios/faultRouting.test.ts (179 lines) [tracked]
- Purpose: NEW-FROUTE-1 — scrapes physicsEngine.ts source to pin the 10-live/13-inert parameter partition and the cited read lines; never confuses "token in source" with runtime consumption.
- Cross-refs: faultRouting, sim/physicsEngine (`?raw`).
- Observations: none.

### src/web/src/scenarios/loader.test.ts (802 lines) [tracked]
- Purpose: D31 — shared validator path-qualified errors + compileScenario YAML→FDIRScenario behaviour + diagnostics cap.
- Cross-refs: loader.
- Observations: none.

### src/web/src/scenarios/propPackCriteria.test.ts (233 lines) [tracked]
- Purpose: NEW-SCENCRIT-1 — PROP pack criteria that were unevaluable/unfalsifiable must be gradeable in the production context.
- Cross-refs: library 04_PROP-VALVE-004.yaml, successCriteria.
- Observations: header records an agent died before landing the fix and the file was completed later — history only.

### src/web/src/scenarios/sensorRailDropout.test.ts (203 lines) [tracked]
- Purpose: G2 — SENSOR_RAIL_DROPOUT's effect is real AND pass-independent (no-pass delta, contrast with ttc-snr, healthy bus).
- Cross-refs: sim/physicsEngine, channelCatalog.
- Observations: none.

---## src/web/src root + src/web/src/styles/ (4 files)

### src/web/src/App.tsx (509 lines) [modified]
- Purpose: the app shell — view state + URL round-trip, audio mute mirror, quality override publish, telemetry poll lifecycle, twin teardown, lazy view boundaries, cold-entry banner, replay bar and ModalLayer composition.
- Key exports: `App` (default + named), `AppViewMode` re-export, `clearSectionParam()` (N4 — exported for unit testing).
- Contracts/invariants: view resolution is `resolveInitialView` (components/landing/viewRouting, pure + tested); bare `/` → landing, `?view=` deep links unchanged, `?perf=1` pins 3d; URL sync via replaceState keeps `view`/`console` in sync (console only in mcc) and clears `?section=` outside adopt; cold-entry banner keys on the session's INITIAL search and stays retired once the console is left; `startSampleDrill` refuses while a room is joined or a recording is loaded, checks profile fault exclusion, resets to spacecraft[0] and the normal scenario path; CSV export via `downloadTelemetryCsv`; fork seeds the debrief from the viewed frame; `twinStore.dispose()` on unmount/beforeunload (idempotent, rebuilt by the singleton); lazy boundaries: MccWorkspace, VideoWall, AdoptionWorkspace, LandingView; ONNX WASM never in the eager entry (worker + React.lazy ML modal).
- Cross-refs: useSatelliteState, modalStore, MissionHeader, ModalLayer, WorkspaceGrid, TelemetryReplayBar, ColdEntryBanner, LandingView, MccWorkspace, VideoWall, AdoptionWorkspace, telemetryStore, socketService, recordingStore, faultRouting.
- Observations: `useEffect(() => audioManager.subscribe(setIsAudioMuted), [])` (line 245) returns the unsubscribe — correct; `refreshDatasetPresence()` at line 284 is a floating promise (intentional fire-and-forget; it never rejects by contract).

### src/web/src/main.tsx (27 lines) [tracked]
- Purpose: boot — top-level-awaits `loadSpacecraftProfile()` BEFORE first render, then mounts StrictMode → ErrorBoundary → App.
- Key exports: none (entry side effect).
- Contracts/invariants: the profile must be ACTIVE before first render (otherwise catalog swap mid-session); the await is deliberate; never throws (bundled catalog fallback).
- Cross-refs: data/profileLoader, App, components/ErrorBoundary.
- Observations: none.

### src/web/src/index.css (235 lines) [modified]
- Purpose: the global stylesheet — Tailwind v4 import, flight-brief.css import, @font-face for Instrument Sans / JetBrains Mono, the @theme design tokens (brief-paper/sheet/ink/mark + mcc-void/panel/text/dim semantic palettes), base layer, shared instrument component primitives, focus-visible ring, reduced-motion rules and print rules.
- Key exports: CSS only.
- Contracts/invariants: font files served from `/fonts/*.woff2` with `font-display: swap`; reduced-motion applies to every route incl. lazy dialog content; `:where(:focus-visible)` ring is global; brief (public) and mcc (operational) palettes are distinct token families — components use `brief-*` for public pages and `mcc-*` for the console.
- Cross-refs: every component's Tailwind classes, styles/flight-brief.css.
- Observations: none.

### src/web/src/styles/flight-brief.css (268 lines) [untracked — the styles/ dir is new]
- Purpose: the public "flight brief" presentation layer (landing + adoption pages) — `.od-landing`, `.od-container`, `.od-hero`, overline, typography, and responsive breakpoints.
- Key exports: CSS only.
- Contracts/invariants: public pages use the cool-paper brief palette and `color-scheme: light`; layout uses clamp()-based fluid sizing with `min-width: 0` and `overflow-x: hidden`; breakpoints at 880 px and 665 px; runtime instruments keep their own dark tokens (this file must never style mcc surfaces).
- Cross-refs: index.css imports it; LandingView/AdoptionWorkspace classNames (`od-*`).
- Observations: untracked (new file) — ships only if added to git before release.

---

## Findings (ranked)

1. **RESOLVED — T2-B1 contract landed; the two suites agree (sim).** `src/web/src/sim/attitudeModes.test.ts` (tracked) requires `SET_ATTITUDE_MODE` to (a) fly distinguishable SunPointing/TargetTracking laws and (b) REJECT unmodelled modes with `success:false` naming the supported set. Commit 17e0904d landed both halves: engine case `src/web/src/sim/physicsEngine.ts:1119-1154` refuses unknown/non-string modes (:1133-1137) and defaults only on omission (:1129-1132), and `physicsEngine.test.ts` pins the same contract (:48-54 accepts, :56-64 refusal, :66-70 default, :72-75 non-string). Kept in place (numbering unchanged) for traceability; former contradiction closed.

2. **WebXR confirm gate re-introduces the tail-bypass `isAffirmation` was hardened against.** `src/web/src/utils/webxrManager.ts:228` resolves a pending AR voice confirm with `/^confirm|confirmed|execute|yes|yeah|yep$/i`. Because alternation binds at the left, `^confirm` matches ANY utterance starting with "confirm" — including "confirm no", the exact input `voiceIOService.isAffirmation` (and `voiceIOService.test.ts`) now rejects so a trailing negation cannot execute a command. Voice is an untrusted channel by the module's own contract; the AR path can still execute on "confirm no"/"confirmedly not".

3. **AAR persistence is the one service with no network deadline.** `src/web/src/services/aarPersist.ts:160` and `:236` call bare `fetch` without `deadlineSignal`, unlike every other service in the folder (the shared helper's header explicitly enumerates the deadline call sites and aarPersist is not among them). A hung `/api/aar` POST leaves the fire-and-forget persist promise pending forever; severity is low (nothing awaits it) but it is a house-pattern outlier and `aarHistory.ts` already uses the deadline for the read side.

4. **The 'console' scoring model is documented as shared but still duplicated in twinStore.** `src/web/src/scenarios/scoring.ts:16-24` states it is the canonical home of BOTH models, yet `src/web/src/state/twinStore.ts:1107-1137` still inlines the console formula (plus a 99-cap) instead of calling `computeFdirScore('console', …)`. Any future change to the console model applied only in scoring.ts would leave the live AAR on the old formula, and the "one home" claim is false in the tree.

5. **telemetryStore's deprecated store-level mutators drift from the private ones.** `src/web/src/state/telemetryStore.ts:219-232` (`_markLive` in the zustand state) does NOT clear `lastError`, while the module-private `markLive` at 172-187 does. Production uses the private path (`__test` wraps it too), but any direct user of `useTelemetryStore.getState()._markLive` would leave a stale error string set — the two copies are a latent trap.

6. **Physics engine has a comment scar that starts mid-sentence** at `src/web/src/sim/physicsEngine.ts:1702-1706` ("— a 78 °C RW-2 bearing fault left the FLIR \"reaction-wheel bay\" node…"; relocated by grep — the old :1593-1597 citation now lands on the COMMS_LINK_LOSS comment), an opening line evidently lost in an edit. Cosmetic, but it sits on the thermal-coupling rationale a future editor needs.

7. **Stale source-line citations in headers.** `twinTransport.ts:148-149` cites physicsEngine.ts:221/370-375 for setSpacecraftModel/injectFault (actual: 455/611); `liveTelemetryService.ts:58-62` cites physicsEngine.ts:198-201/735-738 for cachedLive* (actual fields :236-237, stamps :251-252, stale :257-258; repaint `applyCachedLiveWeather` :357-376); `useSatelliteState.ts:57-66` cites twinStore lines (:863 singleton, :103/:183 `ringBuffer`, :110/:216 `twin`, :605 clear) that no longer match the measured 1545-line file (`wc -l`/`awk`; singleton now :1544, clears now :933/:1024). The faultModels/faultRouting pair needs no fix: both cite the identical param-read set (verified vs engine ae7d0c66).

8. **RESOLVED — `styles/flight-brief.css` and `sim/attitudeModes.test.ts` are tracked.** Both are real, load-bearing files (index.css imports the stylesheet; the test encodes the T2-B1 contract) and both are now in git (`git ls-files` clean), so neither would be lost on a clean checkout.

9. **`TelemetryRingBuffer.getFrame` hands out a live `subarray` view** of internal storage (`src/web/src/utils/telemetryRingBuffer.ts:53`). No current consumer mutates `.values`, but the type does not say so, and one mutation would corrupt recorded history invisibly.

10. **`CampaignOrchestrator.getProgress()` returns the live mutable progress object** (`campaignOrchestrator.ts:1334-1336`) — callers can mutate campaign state through a getter whose name implies a read.

11. **`physicsEngine.setSpacecraftModel` does not reset `tickIndex` or `alarmSequenceId`** (physicsEngine.ts:455-476) while it resets nearly every other per-vehicle field. Alarm ids therefore continue across a vehicle swap (deterministic but not per-run distinct); harmless today because checkpoint/failover paths carry both fields, but it is an inconsistency in an otherwise complete reset.

12. **`socketService.getRoomToken` contains a dead duplicate write** at line 199 (`if (roomTokenExpiresAtMs === null) roomTokenCache = token;` immediately after the same assignment at 195).

13. **`groundStations.ts` header is historical** — "Coordinates of the first five entries mirror physicsEngine.ts exactly" describes the pre-architecture tree; the engine now reads this registry through groundStationSeed.

14. **The `propulsion` subsystem's witness channel is `flt-alt`** (`src/web/src/data/subsystems.ts:64`), which moves only indirectly under a tank-overpressure fault — the weakest fit for the file's own rule that a witness channel must move when the subsystem degrades. Not wrong, but worth a second look when a pressure channel exists.
