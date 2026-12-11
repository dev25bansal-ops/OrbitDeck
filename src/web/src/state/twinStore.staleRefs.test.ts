/**
 * W59 — store-level regressions for the digital twin's stale-reference and
 * honesty defects. Four independent bugs, one theme: **a value that was
 * captured from the world and then written back after the world moved on.**
 *
 * Each test below names the OBSERVER — the surface a mission operator is
 * actually looking at — because "the store's private field disagrees with
 * itself" is a much weaker claim than "the console renders a certificate for
 * the wrong run".
 *
 * Real `twinStore` singleton throughout (same harness as twinStoreHooks.test.tsx):
 * the ticker stays stopped and every window is driven through the public
 * mutators, so no wall-clock or physics timing is involved.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// W59: `MirrorStateHandler` used to be imported here and never referenced. The
// mirror drive below is typed structurally at `mirror.handlers` (payloads are
// `unknown`, asserted by the store's own reader), so the nominal type bought
// nothing and only tripped `no-unused-vars`.

// The room socket is mocked so the store's `bindRoomListeners()` has something
// to bind to at boot, and so this test can drive the MIRROR path � the only
// production route by which a snapshot missing a wheel reaches `ingestSnapshot`.
// Mocked BEFORE `./twinStore` is imported so the store's constructor binds the
// captured handlers (same shape as twinStore.boot.test.ts).
const mirror = vi.hoisted(() => ({ handlers: [] as Array<(p: unknown) => void> }));
vi.mock('../services/socketService', () => ({
  onMirrorState: (cb: (p: unknown) => void) => {
    mirror.handlers.push(cb);
    return () => {};
  },
  onHostCommand: () => () => {},
  onRemoteEffect: () => () => {},
  onRoomError: () => () => {},
  onRoomConnectionChange: () => () => {},
  sendHostState: () => {},
  sendHostRelease: () => {},
  getJoinedRoomId: () => null,
}));

const { twinStore } = await import('./twinStore');
import { SCENARIO_LIBRARY } from '../scenarios/scenarioLibrary';
import { SPACECRAFT_MODELS } from '../sim/spacecraftModels';
import { DEFAULT_FALLBACK_FAULT } from '@shared/faultNames';
import type { MissionEvent } from '../sim/branchSimulator';
import type { AARRecord, FDIRScenario, SatelliteState } from '../types/satellite';

/**
 * W59-B — the journal's `label` on an `inject` event is the FAULT TYPE
 * (`injectFault` journals `label: fault`), never a scenario id. `SCN-SLOW` is
 * not in `LIBRARY_SCENARIO_FAULTS`, so `resolveScenarioFault` maps it to the
 * shared fallback. Imported (not hardcoded) so a rename in `faultNames.ts`
 * cannot quietly turn the W59-4 assertions into predicates that match nothing.
 */
const SUPERSEDED_FAULT = DEFAULT_FALLBACK_FAULT;

/**
 * W59: a PRISTINE copy of the twin's seed reaction wheels, captured at module
 * load — before any test in this file has pushed a mirror snapshot through
 * `ingestSnapshot` (which reassigns the store's `lastState`). Tests that need
 * "the twin as it starts" must read this, not `getSnapshot().state`, or they
 * inherit whatever the previous case last mirrored in.
 */
const SEED_WHEELS = twinStore.getSnapshot().state.reactionWheels;

/** Minimal scenario with the fields these tests vary. */
function scenario(over: Partial<FDIRScenario> & { id: string }): FDIRScenario {
  return {
    code: over.id,
    title: 'title',
    // W59: `'ADCS'` → `'adcs'`. `SubsystemType` is a lowercase literal union
    // ('adcs' | 'eps' | 'thermal' | 'comms' | 'payload' | 'obc' | 'propulsion'),
    // so the uppercase string was never assignable and the helper did not type.
    subsystem: 'adcs',
    difficulty: 'Standard',
    summary: 'summary',
    historicalAnalog: 'analog',
    triggerTimeSeconds: 0,
    steps: [],
    successCriteria: [],
    recommendedTelemetryLookups: [],
    ...over,
  };
}

function aarRecord(scenarioId: string, scenarioTitle: string): AARRecord {
  return {
    scenarioId,
    scenarioTitle,
    startTime: 0,
    endTime: 1,
    durationSeconds: 1,
    status: 'Recovered',
    score: 100,
    reactionTimeSeconds: 1,
    stepsCompleted: 1,
    totalSteps: 1,
    hesitationCount: 0,
    mistakes: [],
    seniorBaselineComparison: {
      averageOperatorTimeSeconds: 1,
      expertTimeSeconds: 1,
      userTimeSeconds: 1,
    },
    telemetryLogCount: 0,
    subsystemIntegrityPcts: { adcs: 100, eps: 100, thermal: 100, comms: 100 },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  twinStore.disarmStartupFault();
  twinStore.disarmScenarioFault();
  twinStore.stopTicker();
  twinStore.setIsLive(true);
  twinStore.setAarRecord(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/**
 * W59-1 — a scenario switch STARTS A NEW RUN, and the previous run's AAR record
 * outlived it.
 *
 * `aarRecord` is written by exactly three callers (handleScenarioComplete, the
 * campaign orchestrator through App.setAarRecord, handleRestartScenario) and
 * `handleSelectScenario` cleared it on none of them. The AAR debrief and the
 * Qualification Certificate are BOTH data-driven on `aarRecord !== null`
 * (`layout/modalRegistry.tsx` `isOpen`), so they are not windows an operator has
 * to open — they APPEAR whenever a record exists.
 *
 * OPERATOR IMPACT: an instructor finishes scenario A, reads the certificate, then
 * picks scenario B from the console to run it next. The debrief and certificate
 * for run A are still on screen — reading scenario B's telemetry and scenario
 * list, with A's scenarioId, title, score and duration, and a verification hash
 * computed over those mismatched bytes. Selecting a new scenario is the single
 * most common action in the product, so this was reachable on essentially every
 * session that ran more than one scenario.
 *
 * RED pre-fix: `expect(store.getAarRecord()).toBeNull()` — "expected { scenarioId:
 * 'OLD-RUN' … } to be null".
 */
describe('W59-1: selecting a different scenario retires the previous run AAR record', () => {
  it('clears the record when the active scenario id changes', () => {
    const first = SCENARIO_LIBRARY[0];
    const second = SCENARIO_LIBRARY[1];
    twinStore.handleSelectScenario(first);
    twinStore.setAarRecord(aarRecord(first.id, first.title));
    expect(twinStore.getAarRecord()?.scenarioId).toBe(first.id);

    twinStore.handleSelectScenario(second);

    expect(twinStore.getAarRecord()).toBeNull();
    expect(twinStore.getActiveScenario().id).toBe(second.id);
  });

  it('leaves a RESTART of the SAME scenario to handleRestartScenario, which clears explicitly', () => {
    // The ConsoleLayout restart button routes through handleRestartScenario,
    // which re-selects the same object and then calls setAarRecord(null). That
    // behaviour is unchanged — this pins that the new guard did not swallow it.
    const active = twinStore.getActiveScenario();
    twinStore.setAarRecord(aarRecord(active.id, active.title));
    expect(twinStore.getAarRecord()).not.toBeNull();

    twinStore.handleRestartScenario();

    expect(twinStore.getAarRecord()).toBeNull();
  });
});

/**
 * W59-2 — `setScenarioList` replaced the scenario OBJECTS without re-pointing
 * `activeScenario`, which is a captured reference to one of them.
 *
 * `refreshScenarioPacks` dedupes BY ID (`byId.set(...)`), so an instructor who
 * re-publishes an edited pack under its EXISTING id swaps the object while the
 * id — and therefore the whole selector signature — stays identical. Nothing
 * downstream could see the difference.
 *
 * OPERATOR IMPACT: after republishing the pack for the scenario currently loaded,
 * the console kept executing the SUPERSEDED revision — the checklist steps, the
 * `success_criteria` the AAR assesses, and the `faultType` injected on the next
 * run all came from the old object — while the scenario picker beside them
 * listed the new one. The FDIR checklist is the procedure the trainee is scored
 * against; a re-published correction that silently does not reach the console is
 * worse than one that fails loudly.
 *
 * RED pre-fix: `expect(twinStore.getActiveScenario().title).toBe('EDITED')` —
 * got 'ORIGINAL'.
 */
describe('W59-2: replacing the scenario list re-points activeScenario at the replacement', () => {
  it('does not leave the console holding a superseded scenario object', () => {
    const originalList = twinStore.getScenarioList();
    const originalActive = twinStore.getActiveScenario();
    try {
      const v1 = scenario({ id: 'SCN-PACK-EDIT', title: 'ORIGINAL', faultType: 'RW2_BEARING_DEGRADATION' });
      twinStore.setScenarioList([v1]);
      // Selecting does NOT restart (setActiveScenario, not handleSelectScenario),
      // which is the state an instructor sits in after picking a pack scenario.
      twinStore.setActiveScenario(v1);
      expect(twinStore.getActiveScenario()).toBe(v1);

      // Re-publish the same pack id with edited content.
      const v2 = scenario({
        id: 'SCN-PACK-EDIT',
        title: 'EDITED BY INSTRUCTOR',
        faultType: 'STAR_TRACKER_LOCK_LOSS',
        successCriteria: ['edited criterion'],
      });
      twinStore.setScenarioList([v2]);

      // The LIST is fresh (the store always had that).
      expect(twinStore.getScenarioList()[0]).toBe(v2);
      // …and now so is the ACTIVE scenario.
      expect(twinStore.getActiveScenario()).toBe(v2);
      expect(twinStore.getActiveScenario().title).toBe('EDITED BY INSTRUCTOR');
      expect(twinStore.getActiveScenario().faultType).toBe('STAR_TRACKER_LOCK_LOSS');
      expect(twinStore.getActiveScenario().successCriteria).toEqual(['edited criterion']);
    } finally {
      twinStore.setScenarioList(originalList);
      twinStore.setActiveScenario(originalActive);
    }
  });

  it('leaves a scenario that is NOT in the new list alone rather than nulling it', () => {
    const originalList = twinStore.getScenarioList();
    const originalActive = twinStore.getActiveScenario();
    try {
      const v1 = scenario({ id: 'SCN-REMOVED-BY-INSTRUCTOR', title: 'about to vanish' });
      twinStore.setScenarioList([v1]);
      twinStore.setActiveScenario(v1);

      // The instructor deletes that pack. The list no longer contains it.
      twinStore.setScenarioList([]);

      // The console must keep rendering SOMETHING executable: a lesson plan is
      // still in flight, and `activeScenario` is read unguarded by
      // `handleScenarioComplete` (steps.length, successCriteria) and by
      // resolveScenarioFault. Blanking it would crash the run's debrief.
      expect(twinStore.getActiveScenario()).toBe(v1);
    } finally {
      twinStore.setScenarioList(originalList);
      twinStore.setActiveScenario(originalActive);
    }
  });
});

/**
 * W59-3 — the ring buffer recorded NOMINAL seed numbers for a wheel that was
 * absent from the snapshot.
 *
 * `ingestSnapshot` pushed `rw1 ? … : 0.42`, `rw2 ? … : 0.38`,
 * `rw2 ? … : 24.1`. Those are the NOMINAL RW-1/RW-2 currents and temperature,
 * not measurements, and the twin always carries both wheels — so the fallback
 * only fired on a FOREIGN snapshot, which is exactly what a follower seat
 * ingests: `onMirrorState` funnels the host's payload into this same
 * `ingestSnapshot`.
 *
 * OPERATOR IMPACT: a follower console receiving a partial mirror wrote healthy
 * nominal values into its own telemetry record as if telemetered. Every reader
 * then reported them: the CSV export emitted real-looking rows for a channel
 * never received, and the federated-learning weight delta averaged a seeded
 * nominal into a model contribution uploaded to the room — a value the whole
 * federation then trained on.
 *
 * This is the same honesty contract the folder has already enforced twice: the
 * `?? 'nominal'` NO-DATA fix in useTwinRw2Telemetry, and the A-05e fix that
 * emits an EMPTY CSV cell instead of the string "NaN". `NaN` is the ring
 * buffer's existing missing-value encoding and both readers already skip it
 * (`telemetryExport.buildRingCsvRow` → empty cell; `federatedLearningService`
 * → the WEB-B16 non-finite guard).
 *
 * RED pre-fix: channels 6/7/8 read `[0.42, 0.38, 24.1]` — three plausible
 * nominals for wheels the snapshot never contained.
 */
describe('W59-3: the ring buffer records NO DATA, not nominal seeds, for an absent wheel', () => {
  /** Strictly-increasing mirror timestamps — see `ingest` for why. */
  let mirrorTs = 0;
  /**
   * Feed a FOREIGN snapshot through the MIRROR path — the only production route
   * by which a snapshot missing a wheel actually reaches `ingestSnapshot`
   * (the local twin always carries both wheels).
   *
   * `overrideState` + the ticker CANNOT drive this: the transport immediately
   * overwrites the snapshot with the local twin's own state on the next 100 ms
   * tick, so the foreign frame never survives long enough to be pushed to the
   * ring. This is the real follower-seat flow instead — `startFollowing`, the
   * mirror payload, `stopFollowing` — driven through the handler the store
   * bound at boot, so nothing private is poked.
   */
  async function ingest(state: SatelliteState): Promise<void> {
    expect(mirror.handlers.length, 'mirror handler bound at boot').toBe(1);
    twinStore.startFollowing();
    // W59: the mirror timestamp MUST be MONOTONIC across calls. The store's
    // `onMirrorState` guard is `ts < this.lastMirrorTimestampMs -> return`, and
    // `stopFollowing` resets that watermark to -Infinity — but `ingest` starts
    // and stops following on EVERY call, so between two calls in the same file
    // the watermark was left at the PREVIOUS payload's `ts`. With the original
    // hardcoded `ts: 1` the second case sent `1 < 1`… false, but any earlier
    // larger timestamp poisoned every later one, and the payload was silently
    // DROPPED: `expect(ringBuffer.getCount()).toBeGreaterThan(0)` still passed
    // off the LOCAL twin's own tick, and the assertions then read a frame the
    // test never fed in. Hence the strictly-increasing counter — the same
    // contract the real server honours.
    mirror.handlers[0]({ state, alarms: [], ts: ++mirrorTs });
    twinStore.stopFollowing();
    await vi.advanceTimersByTimeAsync(0);
  }

  it('writes non-finite sentinels rather than fabricated nominal currents', async () => {
    const base = twinStore.getSnapshot().state;
    twinStore.ringBuffer.clear();
    await ingest({
      ...base,
      reactionWheels: base.reactionWheels.filter((w) => w.id !== 2),
    });

    expect(twinStore.ringBuffer.getCount()).toBeGreaterThan(0);
    const frame = twinStore.ringBuffer.getFrame(twinStore.ringBuffer.getCount() - 1);
    expect(frame).not.toBeNull();
    const values = frame!.values;
    // W59: this must be read as a Float64Array, and the ABSENT-wheel
    // assertions must not be written as `!== 0.38` / `!== 24.1`. RW-1's real
    // reading happens to BE 0.42 A in the seed state, so `expect(values[6])
    // .not.toBe(0.42)` failed with "expected 0.42 not to be 0.42" — a TRUE
    // statement about the code under test expressed as a false assertion. The
    // load-bearing claim is the SENTINEL, so assert finiteness directly and pin
    // the "not the nominal seed" claim only where the seed can be distinguished.
    expect(Number.isFinite(values[6]), 'RW-1 is present, so its real reading is recorded').toBe(true);
    expect(values[6]).toBe(base.reactionWheels.find((w) => w.id === 1)?.currentDrawAmps);
    // RW-2 currents + temperature were absent: both must be the no-data
    // sentinel rather than a plausible nominal.
    expect(Number.isFinite(values[7]), 'absent RW-2 current must be the no-data sentinel').toBe(false);
    expect(Number.isFinite(values[8]), 'absent RW-2 temperature must be the no-data sentinel').toBe(false);
  });

  it('still records the REAL reading when the wheel is present', async () => {
    // W59: `base` used to be re-read from `twinStore.getSnapshot().state`, which
    // is the store's OWN `lastState` — and the preceding case had just pushed a
    // mirror snapshot whose `reactionWheels` had RW-2 REMOVED through
    // `ingestSnapshot`, overwriting `lastState` with the mutilated list. The
    // `.map()` below therefore had no wheel with `id === 2` to rewrite, so
    // `rw2` resolved to `undefined` and the store correctly wrote the NO-DATA
    // sentinel — which the test then reported as "a present wheel's real
    // reading was lost". The store was right; the fixture was not independent.
    //
    // Fix: derive the base from a wheel list known to contain BOTH wheels, and
    // assert that precondition explicitly, so a future change that drops a
    // wheel fails here with a readable message instead of a phantom NaN.
    const live = twinStore.getSnapshot().state;
    const bothWheels = live.reactionWheels.length === 2 ? live.reactionWheels : SEED_WHEELS;
    expect(
      bothWheels.filter((w) => w.id === 1 || w.id === 2).length,
      'the fixture must carry both wheels before the map runs',
    ).toBe(2);
    twinStore.ringBuffer.clear();
    await ingest({
      ...live,
      reactionWheels: bothWheels.map((w) =>
        w.id === 2 ? { ...w, currentDrawAmps: 1.234, temperatureC: 47.5 } : w,
      ),
    });

    expect(twinStore.ringBuffer.getCount()).toBeGreaterThan(0);
    const frame = twinStore.ringBuffer.getFrame(twinStore.ringBuffer.getCount() - 1);
    const values = frame!.values;
    // A present wheel's measurement passes through untouched — the W59 change
    // narrows the fallback, it does not blank the whole vector.
    expect(values[7]).toBeCloseTo(1.234, 6);
    expect(values[8]).toBeCloseTo(47.5, 6);
  });
});

/**
 * W59-4 — timer teardown.
 *
 * `armStartupFault`'s timer nulls itself when it fires (line ~570), and
 * `handleSelectScenario` nulls the scenario timer on both the immediate-inject
 * and deferred paths. Both are correct today; this pins them, because the
 * "fire-and-forget timer survives its owner" shape is the one that actually
 * bites (an operator switching scenarios and finding the OLD scenario's fault
 * injected into the NEW one).
 *
 * The load-bearing case is the run-id guard, which is what makes the deferred
 * scenario timer safe when the scenario changes mid-arming.
 */
describe('W59-4: armed fault timers do not outlive the scenario that armed them', () => {
  it('a scenario switch during the onset delay suppresses the previous scenario inject', async () => {
    twinStore.handleSelectScenario(scenario({ id: 'SCN-SLOW', title: 'slow', triggerTimeSeconds: 5 }));
    const before = twinStore.getMissionEventJournal().filter((e) => e.kind === 'inject').length;

    // Switch BEFORE the 5 s onset elapses.
    //
    // W59: the switch target used to be `SCENARIO_LIBRARY[0]`, which is
    // `01_ADCS-RW-001.yaml` — `trigger_time_s: 5`. That gave the REPLACEMENT
    // scenario its own live 5 s timer inside the same 6 s advance, so
    // `expect(after).toBe(before)` failed with "expected 1 to be 0" for a
    // perfectly CORRECT inject: the library scenario's own onset, fired on
    // time. The assertion was counting the wrong run. The store's run-id guard
    // (`inject` closes over `runId` and returns early once `scenarioRunId`
    // has moved) was working the whole time.
    //
    // The switch target must therefore carry NO deferred onset, so the only
    // inject that can appear during the advance is a leaked one from the
    // superseded run — which is exactly the claim under test. `SCN-SLOW2` has
    // `triggerTimeSeconds: 0`, so it injects synchronously and arms no timer.
    twinStore.handleSelectScenario(
      scenario({
        id: 'SCN-SLOW2',
        title: 'replacement',
        triggerTimeSeconds: 0,
        // W59-B: the replacement must inject a DIFFERENT fault type, or it
        // lands in the journal under the same `label` as the superseded run's
        // would (both ids are unknown, so both resolve to
        // DEFAULT_FALLBACK_FAULT) and the "the superseded fault never landed"
        // assertion below cannot tell the two runs apart.
        faultType: 'BATTERY_CELL2_THERMAL_RUNAWAY',
      }),
    );
    // Re-baseline AFTER the switch: the replacement's own synchronous inject is
    // already in the journal by now, so anything that appears across the
    // advance below is unambiguously a leak from the superseded run.
    const afterSwitch =
      twinStore.getMissionEventJournal().filter((e) => e.kind === 'inject').length;
    expect(afterSwitch).toBeGreaterThan(before);

    await vi.advanceTimersByTimeAsync(6_000);

    // The superseded run's inject must never reach the twin.
    const after = twinStore.getMissionEventJournal().filter((e) => e.kind === 'inject').length;
    // W59-B: the `label` here is the FAULT TYPE (`injectFault` journals
    // `label: fault`), never a scenario id — so `label === 'SCN-SLOW'` was a
    // predicate that could not match. The load-bearing assertion in this case
    // is the COUNT (`after === afterSwitch`), which the both-guards-removed
    // revert proved turns red. Asserting the FAULT TYPE is what actually
    // distinguishes "SCN-SLOW's fault never landed" from "nothing landed at
    // all", and the positive-control case below pins that this fault type is
    // the one SCN-SLOW would have injected.
    expect(
      twinStore.getMissionEventJournal().some(
        (e) => e.kind === 'inject' && e.label === SUPERSEDED_FAULT,
      ),
      "the superseded run's fault must never reach the journal",
    ).toBe(false);
    expect(after).toBe(afterSwitch);
  });

  /**
   * W59-B — POSITIVE CONTROL for the case above. `SCN-SLOW` is an unknown id,
   * so `resolveScenarioFault` maps it to the shared `DEFAULT_FALLBACK_FAULT`.
   * This case arms an equivalent scenario and lets the timer fire, proving
   * that fault type really does land in the journal — so the `some(...)` in the
   * case above is testing teardown rather than a label that never appears.
   */
  it('POSITIVE CONTROL: the superseded fault type DOES journal when it is not suppressed', async () => {
    twinStore.handleSelectScenario(
      scenario({ id: 'SCN-SLOW', title: 'slow', triggerTimeSeconds: 5 }),
    );
    await vi.advanceTimersByTimeAsync(6_000);

    const injects = twinStore.getMissionEventJournal().filter((e) => e.kind === 'inject');
    expect(injects.length, 'the armed onset really does inject when left alone').toBeGreaterThan(0);
    expect(injects[injects.length - 1].label).toBe(SUPERSEDED_FAULT);
  });

  it('disarmScenarioFault cancels a pending onset entirely', async () => {
    // W59-B: this assertion used to read `e.label === 'SCN-ARMED'` — the
    // SCENARIO ID. It can never match: `injectFault` journals
    // `label: fault` (twinStore.ts:781), i.e. the FAULT TYPE. An unknown id
    // like `SCN-ARMED` resolves through `resolveScenarioFault` to the
    // `DEFAULT_FALLBACK_FAULT`, so the journal read `[label:
    // 'RW2_BEARING_DEGRADATION']` and the `some(...)` was FALSE no matter what
    // the store did. PROVEN false-green: with BOTH teardown guards removed
    // (clearTimeout AND the runId closure check) this case still passed while
    // the fault fired on time — the case above caught the regression only
    // because it counted injects rather than matching a label.
    //
    // The load-bearing fix: pin the fault TYPE the scenario actually resolves
    // to (resolved from the store, not hardcoded), and assert on the inject
    // COUNT — which the positive-control case below proves goes non-zero when
    // the timer fires. Selecting a REAL library id keeps the resolution
    // deterministic and removes any dependency on the fallback constant.
    twinStore.handleSelectScenario(SCENARIO_LIBRARY[0]);
    const armedFaultType = SCENARIO_LIBRARY[0].faultType;
    expect(
      typeof armedFaultType,
      'the library scenario must declare a fault type for this assertion to be pinned',
    ).toBe('string');
    const armedOnsetS = SCENARIO_LIBRARY[0].triggerTimeSeconds;
    expect(armedOnsetS, 'a deferred onset is the precondition for this case').toBeGreaterThan(0);

    const baseline = twinStore.getMissionEventJournal().filter((e) => e.kind === 'inject').length;
    twinStore.disarmScenarioFault();
    await vi.advanceTimersByTimeAsync((armedOnsetS + 1) * 1000);

    const after = twinStore.getMissionEventJournal().filter((e) => e.kind === 'inject');
    expect(
      after.length,
      'disarmScenarioFault must leave the journal exactly as it was',
    ).toBe(baseline);
    // Belt and braces: the disarmed run's fault type never appears at all.
    expect(after.some((e) => e.label === armedFaultType)).toBe(false);
  });

  /**
   * W59-B — the POSITIVE CONTROL for the case above. Without it, "the journal
   * did not grow" is only meaningful if the journal WOULD have grown.
   *
   * Anti-vacuity, in the same spirit as the file header: a disarm assertion
   * whose timer could not have fired anyway passes for the wrong reason. This
   * case arms the SAME scenario shape with the SAME onset and lets it run,
   * proving the count really does move — so the disarm case is measuring
   * teardown, not a timer that never existed.
   */
  it('POSITIVE CONTROL: the same armed onset DOES inject when it is not disarmed', async () => {
    const armedOnsetS = SCENARIO_LIBRARY[0].triggerTimeSeconds;
    expect(armedOnsetS).toBeGreaterThan(0);

    twinStore.handleSelectScenario(SCENARIO_LIBRARY[0]);
    const baseline = twinStore.getMissionEventJournal().filter((e) => e.kind === 'inject').length;

    await vi.advanceTimersByTimeAsync((armedOnsetS + 1) * 1000);

    const after = twinStore.getMissionEventJournal().filter((e) => e.kind === 'inject');
    // Without this the disarm case above proves nothing.
    expect(after.length, 'the armed onset really does inject when left alone').toBe(baseline + 1);
    expect(after[after.length - 1].label).toBe(SCENARIO_LIBRARY[0].faultType);
  });
});

/**
 * W59-C — the STARTUP fault timer outliving the run it was armed for.
 *
 * `armStartupFault` (twinStore.ts:609) fires a hardcoded
 * `RW2_BEARING_DEGRADATION` 1500 ms after `useSatelliteState` mounts, and its
 * timer is only cancelled by the hook's own unmount cleanup. `handleSelectScenario`
 * cleared the SCENARIO timer but not this one — so selecting a scenario inside
 * that 1.5 s window (the normal path: the console mounts, the picker is the
 * first thing an operator touches) had the boot fault injected into the run
 * they had just started, up to a second AFTER `handleSelectScenario` had
 * already cleared `activeFaultLedger` and the mission journal.
 *
 * OPERATOR IMPACT: the selected run starts visibly clean, then RW-2 degrades
 * and an alarm fires. No checklist step covers it, so the debrief scores a
 * fault nobody injected on purpose, and `getActiveFaults()` reports a fault the
 * selected scenario never declared.
 *
 * This is the stale-reference resurrection class the file is named for: a
 * closure over a fault decision made BEFORE the run existed, with nothing in
 * the new run's lifecycle holding standing to cancel it.
 *
 * RED pre-fix: "expected 2 to be 1" — the journal grew by one extra
 * `RW2_BEARING_DEGRADATION` across the startup window.
 */
describe('W59-C: the startup fault timer does not outlive the run it was armed for', () => {
  it('selecting a scenario inside the 1500 ms startup window cancels the boot fault', async () => {
    twinStore.armStartupFault();
    // Halfway through the onset: the operator picks a scenario.
    await vi.advanceTimersByTimeAsync(500);
    twinStore.handleSelectScenario(
      scenario({ id: 'SCN-CLEAN', title: 'clean', triggerTimeSeconds: 0 }),
    );
    const afterSelect =
      twinStore.getMissionEventJournal().filter((e) => e.kind === 'inject').length;
    // The replacement injects synchronously (onset 0), so the count is >= 1 —
    // the precondition that makes the "no growth across the window" claim real.
    expect(afterSelect, 'the selected scenario injected synchronously').toBeGreaterThan(0);

    await vi.advanceTimersByTimeAsync(2_000);

    const after = twinStore.getMissionEventJournal().filter((e) => e.kind === 'inject');
    expect(
      after.length,
      'the boot fault was injected into the newly selected scenario',
    ).toBe(afterSelect);
    // NOTE: the ledger is deliberately NOT asserted here. `SCN-CLEAN` is an
    // unknown id, so `resolveScenarioFault` maps it to the SAME
    // `DEFAULT_FALLBACK_FAULT` the startup timer hardcodes — the ledger would
    // read `['RW2_BEARING_DEGRADATION']` whether or not the bug were present,
    // and asserting it would be the false-green shape this file exists to
    // catch. The journal COUNT above is the discriminating assertion: it moves
    // by exactly one under the bug (the pre-fix RED is "expected 2 to be 1").
  });

  /**
   * W59-C — POSITIVE CONTROL. Without this, "the journal did not grow" could be
   * passing because the startup timer never fires at all. This proves it does.
   */
  it('POSITIVE CONTROL: the startup fault DOES fire when no scenario is selected', async () => {
    twinStore.armStartupFault();
    const baseline = twinStore.getMissionEventJournal().filter((e) => e.kind === 'inject').length;
    await vi.advanceTimersByTimeAsync(2_000);
    const after = twinStore.getMissionEventJournal().filter((e) => e.kind === 'inject');
    expect(after.length, 'the armed startup fault really does inject').toBe(baseline + 1);
    expect(after[after.length - 1].label).toBe('RW2_BEARING_DEGRADATION');
  });
});

/**
 * W59-D — the spacecraft swap leaves the PREVIOUS run's AAR record mounted.
 *
 * `handleSelectSpacecraft` is the store's second "new mission context"
 * boundary: it clears `activeFaultLedger`, the ring buffer, the mission
 * journal, the spoken-alarm once-set, and commits a fresh nominal
 * snapshot (twinStore.ts:665-684). W59-1 just fixed the sibling boundary
 * (`handleSelectScenario`) for exactly this reason — a scenario switch is a
 * new RUN and the previous run's record must not outlive it. But the
 * spacecraft swap was left holding the one piece of run-scoped state the
 * modals actually key on.
 *
 * Why that is the load-bearing gap: the AAR debrief AND the Qualification
 * Certificate are BOTH data-driven on `aarRecord !== null`
 * (`layout/modalRegistry.tsx` — `isOpen: (open, ctx) => ctx.aarRecord !== null`
 * for the debrief, and the same gate plus `open` for the certificate). They
 * are not windows an operator opens; they APPEAR whenever a record exists.
 * So an operator who finished a run, read the certificate, and then switched
 * the spacecraft (a different vehicle = a different mission) keeps the OLD
 * vehicle's signed certificate and debrief on screen — now reading the NEW
 * vehicle's telemetry and fault state, with the old vehicle's scenarioId,
 * title, score, duration and a verification hash computed over those
 * mismatched bytes.
 *
 * The record is not "the same run viewed from a new seat": the swap wipes the
 * journal and ring buffer that the debrief renders, so the debrief's live
 * feed (`MissionDebriefModal` polls `twinStore.getHistory()` /
 * `getMissionEventJournal()`) is emptied out from under a record that still
 * claims to describe the run it came from.
 *
 * Scope check (why this is not a false positive): the campaign orchestrator
 * never swaps the spacecraft model mid-campaign (it drives timed injects
 * against one vehicle), so no legitimate in-flight AAR is held across a swap.
 * `handleSelectSpacecraft` is the single UI entry for a vehicle change
 * (App.tsx `onSelectSpacecraft` → MissionHeader spacecraft selector), and the
 * campaign's own `campaign.spacecraft` is a string used only for ground-pass
 * prediction, never a live model switch.
 *
 * RED pre-fix: `expect(twinStore.getAarRecord()).toBeNull()` —
 * "expected { scenarioId: 'OLD-VEHICLE' … } to be null".
 */
describe('W59-D: switching the spacecraft retires the previous run AAR record', () => {
  it('clears the record when the operator swaps to a different vehicle', () => {
    const active = twinStore.getActiveScenario();
    const first = twinStore.getSnapshot().state.spacecraftModel;
    // Pick a DIFFERENT model so the swap is a real vehicle change, not a
    // no-op reselect of the current one.
    const other = SPACECRAFT_MODELS.find((m) => m.id !== first.id) ?? SPACECRAFT_MODELS[0];
    expect(other.id, 'the fixture needs a second, distinct spacecraft model').not.toBe(first.id);

    twinStore.setAarRecord(aarRecord('OLD-VEHICLE', 'previous vehicle run'));
    expect(twinStore.getAarRecord()?.scenarioId).toBe('OLD-VEHICLE');

    twinStore.handleSelectSpacecraft(other);

    // The swap is a new mission context (it cleared the journal + ring buffer),
    // so the previous run's signed record must not outlive it.
    expect(
      twinStore.getAarRecord(),
      'the previous vehicle AAR must not survive a spacecraft swap',
    ).toBeNull();
    // The swap itself is intact: the new vehicle is active.
    expect(twinStore.getSnapshot().state.spacecraftModel.id).toBe(other.id);
    // And it is a REAL swap, not a no-op that skipped the clear: the scenario
    // surface is untouched by the swap, so activeScenario is still the same.
    expect(twinStore.getActiveScenario()).toBe(active);
  });

  /**
   * POSITIVE CONTROL / scope guard. W59-1's scenario-switch clear is scoped to
   * a REAL id change (`previousScenarioId !== sc.id`) so a same-scenario
   * RESTART keeps its record. The spacecraft-swap clear must NOT adopt that
   * guard and swallow a same-vehicle reselect: `handleSelectSpacecraft`
   * unconditionally starts a fresh nominal run (it clears the journal and ring
   * buffer on every call), so clearing the record on every swap is correct even
   * when the operator reselects the current vehicle. This pins that the fix
   * does not accidentally key on "different model" — if it did, a same-model
   * swap would silently resurrect the stale record.
   */
  it('clears the record even on a same-vehicle reselect (the swap always starts a fresh run)', () => {
    const current = twinStore.getSnapshot().state.spacecraftModel;
    twinStore.setAarRecord(aarRecord('SAME-VEHICLE', 'a run before the reselect'));
    expect(twinStore.getAarRecord()?.scenarioId).toBe('SAME-VEHICLE');

    // Reselecting the CURRENT model still resets the engine to fresh nominals.
    twinStore.handleSelectSpacecraft(current);

    expect(
      twinStore.getAarRecord(),
      'a same-vehicle reselect is still a fresh run and must retire the record',
    ).toBeNull();
  });
});

/**
 * W59-E — the mission journal is read through `getMissionEventJournal()` as
 * LIVE state, and the store's own ADV-01 contract says the journal is "the
 * chronological record of every fault/command mutation on THIS console" — a
 * snapshot of the run, not a growing buffer the reader is expected to keep
 * re-fetching.
 *
 * THE PLAUSIBLE DEFECT (reviewer-confirmed, boundary contract):
 * `getMissionEventJournal` used to return the PRIVATE `this.missionEvents`
 * array directly (twinStore.ts, `readonly MissionEvent[]` — a type-only
 * read-only, cosmetic). `journalEvent` then (a) `push()`es into that SAME
 * array in place, and (b) REASSIGNS `this.missionEvents =
 * this.missionEvents.slice(...)` when it crosses MISSION_EVENTS_CAP (5000).
 * A consumer that holds the returned reference across a render therefore
 * sees silent in-place growth with NO new-reference signal (any
 * `useSyncExternalStore`-style equality check or memo keyed on the array
 * reference would miss the growth), and after an eviction it silently
 * FREEZES on the pre-eviction array — the store has moved on to a fresh
 * object the reader never sees. That is the stale-reference class this file
 * is named for, in its weakest form: no crash, no error, just a reader that
 * believes a timeline that the store no longer believes.
 *
 * SCOPE HONESTY: there is NO current production victim — the only consumers
 * (`MissionDebriefModal.tsx` mount init + its 1 s poll) both `.slice()` into
 * local state immediately, and every test in this repo already does
 * `.filter()`/`.length` reads off the result. The fix is therefore a
 * BOUNDARY-CONTRACT hardening (the getter becomes what its `readonly` type
 * already CLAIMED to be: an immutable hand-out), not a bug fix for a live
 * misbehaving UI. Pinned as a deterministic contract so the getter can never
 * silently hand out the private buffer again:
 *
 *   1. two consecutive calls return DISTINCT references (a fresh copy each
 *      read — no shared mutable alias), and
 *   2. a reference held across push() AND cap-eviction still reflects only
 *      what it captured — the store's eviction reassigns its internal
 *      buffer, and the held copy is neither mutated in place nor silently
 *      swapped to the evicted one.
 *
 * HARNESS: `journalEvent` is private and the only public writers are
 * `injectFault`/`clearAllFaults` (which also hit the transport and the
 * fault ledger — fine, the ticker is stopped in this file). For the
 * eviction case (cap = 5000) 5001 synchronous injects would spam 5001
 * `showToast`s and 5001 transport calls, so the cap-crossing behaviour is
 * poked at the private field level — the SAME deliberate-harness rule the
 * W59 AAR suite applies to `lastState` (the record must be built from the
 * same object the production path reads, not a copy). The public
 * push-growth case stays fully public-API.
 */
describe('W59-E: the mission journal is handed out as a stable copy, not the live buffer', () => {
  function seedJournal(events: MissionEvent[]): void {
    // Journal-snapshot residuals F2: seed BOTH index-aligned arrays (and the
    // seq counter the production writer owns) — assigning only
    // `missionEvents` left `missionEventEpochs` desynced after seeding, so
    // `getMissionEventsForCurrentEpoch()` filtered by stale/missing tags.
    // Seeded events are tagged with the store's CURRENT epoch, matching
    // what `journalEvent` would have written for them. (The file's existing
    // pattern is private-field seeding for the cap case; a
    // handleSelectScenario reset would drag scenario/timer state into
    // these journal-contract cases.)
    const store = twinStore as unknown as {
      missionEvents: MissionEvent[];
      missionEventEpochs: number[];
      missionEventSeq: number;
      missionEpoch: number;
    };
    store.missionEvents = events;
    store.missionEventEpochs = events.map(() => store.missionEpoch);
    store.missionEventSeq = events.length > 0 ? events[events.length - 1]!.seq : 0;
  }

  function fakeEvent(seq: number): MissionEvent {
    return {
      seq,
      kind: 'inject',
      atMissionTimeSeconds: seq,
      wallClockMs: seq,
      faultType: 'RW2_BEARING_DEGRADATION',
      intensity: 1,
      label: 'RW2_BEARING_DEGRADATION',
    } as unknown as MissionEvent;
  }

  it('two consecutive reads return DISTINCT references (no shared mutable alias)', () => {
    seedJournal([fakeEvent(1), fakeEvent(2)]);
    const a = twinStore.getMissionEventJournal();
    const b = twinStore.getMissionEventJournal();
    expect(a, 'the journal is non-empty for this case').toHaveLength(2);
    expect(
      a === b,
      'the getter handed out the SAME mutable buffer twice — a consumer mutating its copy would corrupt the store',
    ).toBe(false);
    // Value-equality still holds: this is a copy, not a different timeline.
    expect(a).toEqual(b);
  });

  it('a held reference is STABLE across a public push (the store grows its own buffer; the reader keeps its snapshot)', () => {
    const seeded = [fakeEvent(1)];
    seedJournal(seeded);
    const held = twinStore.getMissionEventJournal();

    // Journal-snapshot residuals F2 (value pin, supersedes the length-only
    // assertion): the seeded events are tagged with the store's CURRENT
    // epoch, so the current-epoch view must return exactly them. The old
    // length-only pin was leftover-state-dependent — if a prior case left
    // `missionEventEpochs` at length 1 with a coincidentally matching tag,
    // deleting the `missionEventEpochs` assignment in seedJournal still
    // passed while `getMissionEventsForCurrentEpoch()` silently filtered by
    // stale tags. The value assertion fails under that mutation regardless
    // of leftover state: without the assignment the seeded event carries a
    // stale/missing tag and drops out of the current-epoch view.
    expect(twinStore.getMissionEventsForCurrentEpoch()).toEqual(seeded);

    // A REAL public mutation through the production path (ticker stopped in
    // this file, so no transport churn interferes).
    twinStore.injectFault('BATTERY_CELL2_THERMAL_RUNAWAY', 1.0);

    // The STORE's timeline grew by exactly the one public inject.
    expect(twinStore.getMissionEventJournal().length).toBe(held.length + 1);
    // Journal-snapshot residuals F2 pin: the production writer appends to
    // BOTH index-aligned arrays, so after a seeded journal + one real
    // inject they must still be the same length (pre-fix seed, only
    // `missionEvents` was assigned and the epochs array lagged behind).
    const epochs = (twinStore as unknown as { missionEventEpochs: number[] }).missionEventEpochs;
    expect(epochs.length, 'missionEventEpochs must stay index-aligned with missionEvents').toBe(
      twinStore.getMissionEventJournal().length,
    );
    // The READER's captured reference is untouched: no in-place growth.
    expect(held.length, 'a held journal reference must not grow in place').toBe(1);
    expect(held[0].label).toBe('RW2_BEARING_DEGRADATION');
    // And the store's NEW read is a fresh copy, not the old held buffer.
    expect(twinStore.getMissionEventJournal()).not.toBe(held);
  });

  it('a held reference survives a cap-eviction (the store reassigns; the reader keeps its snapshot)', () => {
    // Seed at the cap boundary: one more event crosses MISSION_EVENTS_CAP
    // (5000, twinStore.ts) and the store REPLACES its internal array via
    // slice(). Pre-fix, a held reference was the pre-eviction array and the
    // store's `this.missionEvents` pointer moved off it — the reader's
    // timeline silently froze at 5000 entries while the store moved on.
    const cap = 5000;
    const events: MissionEvent[] = [];
    for (let i = 1; i <= cap; i += 1) events.push(fakeEvent(i));
    seedJournal(events);
    const held = twinStore.getMissionEventJournal();
    expect(held).toHaveLength(cap);
    const heldInternalRef = (twinStore as unknown as { missionEvents: MissionEvent[] }).missionEvents;

    // Cross the cap: the store must evict the oldest and REASSIGN.
    twinStore.injectFault('BATTERY_CELL2_THERMAL_RUNAWAY', 1.0);

    const storeEvents = (twinStore as unknown as { missionEvents: MissionEvent[] }).missionEvents;
    expect(storeEvents, 'the cap-crossing push evicted one and kept a full window').toHaveLength(cap);
    expect(storeEvents, 'the store reassigned its buffer on eviction').not.toBe(heldInternalRef);
    expect(held, 'the held reference is a copy, so the store may reassign underneath it').toHaveLength(cap);
    // The new public read is yet another fresh copy.
    expect(twinStore.getMissionEventJournal()).not.toBe(held);
  });
});