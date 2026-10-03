/**
 * ENH-01 (2026-09-09): twinStore unit tests — the render-path refactor must
 * preserve the tick pipeline's observable behavior:
 *   - ref-counted ticker (StrictMode double-mount safety)
 *   - 10 Hz version bumps + ring-buffer recording
 *   - throttled subscription tier coalescing
 *   - scenario lifecycle (runId bump, fault injection, alarm propagation)
 *   - replay/override escape hatches
 *   - startup fault arming (the old hook's 1500 ms mount effect)
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { twinStore } from '../../src/state/twinStore';
import { SCENARIO_LIBRARY } from '../../src/scenarios/scenarioLibrary';

/** Deterministic fake timers helper (vitest fake timers drive Date.now too). */
async function advanceTicks(count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    await vi.advanceTimersByTimeAsync(100);
  }
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  twinStore.stopTicker();
  twinStore.disarmStartupFault();
  twinStore.setIsLive(true);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('twinStore ticker lifecycle', () => {
  it('bumps version and records ring frames only while the ticker runs', async () => {
    twinStore.startTicker();
    const v0 = twinStore.getSnapshot().version;
    await advanceTicks(5);
    const v1 = twinStore.getSnapshot().version;
    expect(v1).toBeGreaterThan(v0 + 3);
    expect(twinStore.ringBuffer.getCount()).toBeGreaterThan(0);

    // Stopping the ref-counted ticker halts the pipeline.
    twinStore.stopTicker();
    const v2 = twinStore.getSnapshot().version;
    await advanceTicks(5);
    expect(twinStore.getSnapshot().version).toBe(v2);
  });

  it('is ref-counted: double start + single stop keeps ticking (StrictMode safety)', async () => {
    twinStore.startTicker();
    twinStore.startTicker();
    twinStore.stopTicker(); // one unmount of two mounts
    const v0 = twinStore.getSnapshot().version;
    await advanceTicks(4);
    expect(twinStore.getSnapshot().version).toBeGreaterThan(v0 + 2);
  });

  it('does not advance the render state while paused, but keeps sampling history off', async () => {
    twinStore.startTicker();
    await advanceTicks(2);
    twinStore.setIsLive(false);
    const stateRef = twinStore.getSnapshot().state;
    const version = twinStore.getSnapshot().version;
    await advanceTicks(4);
    // Paused: render state identity frozen (replay holds the operator's view).
    expect(twinStore.getSnapshot().state).toBe(stateRef);
    expect(twinStore.getSnapshot().version).toBeGreaterThanOrEqual(version);
    // Live restore re-syncs from the twin.
    twinStore.setIsLive(true);
    expect(twinStore.getSnapshot().state).not.toBe(stateRef);
  });
});

describe('twinStore subscriptions', () => {
  it('notifies subscribers on tick and honors the throttled tier', async () => {
    twinStore.startTicker();
    const plain: number[] = [];
    const unsub = twinStore.subscribe(() => plain.push(1));
    let throttledCalls = 0;
    const unsubT = twinStore.subscribeThrottled(() => { throttledCalls += 1; }, 500);
    await advanceTicks(10);
    unsub();
    unsubT();
    // Plain tier saw every tick; throttled tier saw at most ~2 in 1 s.
    expect(plain.length).toBeGreaterThanOrEqual(8);
    expect(throttledCalls).toBeLessThanOrEqual(3);
  });

  it('keeps the snapshot referentially stable between commits', () => {
    const a = twinStore.getSnapshot();
    const b = twinStore.getSnapshot();
    expect(a).toBe(b);
    twinStore.acknowledgeAlarm('nonexistent-id'); // commits (alarms slice refresh)
    const c = twinStore.getSnapshot();
    expect(c).not.toBe(a);
    expect(c.version).toBe(a.version + 1);
  });
});

/**
 * D-29: twinStore was the last store still keeping raw functions in its
 * listener Sets (missionClock/pollSequencer/trendRecorder/windowManager already
 * migrated). The observable failure: two components subscribing with the SAME
 * function identity collapsed into one Set entry, and the first unsubscribe
 * deleted the other subscriber's feed. The tests below are written so a
 * collapsed Set cannot pass them — the two-subscriber counts must be exactly
 * double the one-subscriber count, whatever the tick cadence turns out to be.
 */
describe('twinStore subscriptions — D-29 repeated listener identities stay independent', () => {
  it('notifies BOTH plain subscribers of one shared function, and A\'s teardown leaves B fed', async () => {
    twinStore.startTicker();
    let calls = 0;
    const shared = () => { calls += 1; };
    const offA = twinStore.subscribe(shared);
    const offB = twinStore.subscribe(shared);

    await advanceTicks(10);
    const withTwo = calls;
    expect(withTwo).toBeGreaterThanOrEqual(16); // ≥8 commits × 2 subscribers

    offA();
    calls = 0;
    await advanceTicks(10);
    const withOne = calls;
    expect(withOne).toBeGreaterThanOrEqual(8);  // B survives
    expect(withOne * 2).toBe(withTwo);          // exactly half, not zero

    offB();
    calls = 0;
    await advanceTicks(10);
    expect(calls).toBe(0);                      // and nothing leaks past both
  });

  it('a double unsubscribe is a no-op, not a second subscriber\'s death', async () => {
    twinStore.startTicker();
    let calls = 0;
    const shared = () => { calls += 1; };
    const offA = twinStore.subscribe(shared);
    const offB = twinStore.subscribe(shared);

    offA();
    offA(); // React can call a cleanup twice (StrictMode); the second must not
            // remove B's subscription — under the old raw-Set code the FIRST
            // call already did.
    calls = 0;
    await advanceTicks(10);
    expect(calls).toBeGreaterThanOrEqual(8);
    offB();
  });

  it('two throttled subscriptions of one shared function stay independent too', async () => {
    twinStore.startTicker();
    let calls = 0;
    const shared = () => { calls += 1; };
    const offA = twinStore.subscribeThrottled(shared, 500);
    const offB = twinStore.subscribeThrottled(shared, 500);
    await advanceTicks(10); // 1 s at 100 ms/tick → each tier fires ~1-2×
    expect(calls).toBeGreaterThanOrEqual(2);
    offA();
    offA();
    calls = 0;
    await advanceTicks(10);
    expect(calls).toBeGreaterThanOrEqual(1);
    offB();
  });

  it('scenario tier: counts scale with subscriber count and survive idempotent teardown', () => {
    let calls = 0;
    const shared = () => { calls += 1; };
    const countAfter = (scenarioIndex: number): number => {
      calls = 0;
      twinStore.handleSelectScenario(SCENARIO_LIBRARY[scenarioIndex]);
      return calls;
    };
    const off1 = twinStore.subscribeScenario(shared);
    const off2 = twinStore.subscribeScenario(shared);
    const withTwo = countAfter(0);
    expect(withTwo).toBeGreaterThanOrEqual(2);

    off1();
    off1();
    const withOne = countAfter(1);
    expect(withOne * 2).toBe(withTwo);

    off2();
    expect(countAfter(0)).toBe(0);
  });

  it('AAR tier: counts scale with subscriber count and survive idempotent teardown', () => {
    let calls = 0;
    const shared = () => { calls += 1; };
    const countAfter = (): number => {
      calls = 0;
      twinStore.setAarRecord(twinStore.getAarRecord());
      return calls;
    };
    const off1 = twinStore.subscribeAar(shared);
    const off2 = twinStore.subscribeAar(shared);
    const withTwo = countAfter();
    expect(withTwo).toBeGreaterThanOrEqual(2);

    off1();
    off1();
    const withOne = countAfter();
    expect(withOne * 2).toBe(withTwo);

    off2();
    expect(countAfter()).toBe(0);
  });
});

/**
 * D-50 (found while migrating D-29): `commit` has isolated a throwing subscriber
 * since N2/A08, but the scenario and AAR fan-outs had no isolation at all — one
 * hostile subscriber aborted the loop, so every hook registered after it kept
 * rendering stale data with nothing logged.
 */
describe('twinStore fan-out isolation (D-50)', () => {
  it('a throwing scenario subscriber cannot silence the ones behind it', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    let good = 0;
    const offBad = twinStore.subscribeScenario(() => { throw new Error('panel blew up'); });
    const offGood = twinStore.subscribeScenario(() => { good += 1; });

    twinStore.handleSelectScenario(SCENARIO_LIBRARY[0]);

    expect(good).toBeGreaterThan(0);
    expect(err).toHaveBeenCalled();
    offBad();
    offGood();
  });

  it('a throwing AAR subscriber cannot silence the ones behind it', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    let good = 0;
    const offBad = twinStore.subscribeAar(() => { throw new Error('export blew up'); });
    const offGood = twinStore.subscribeAar(() => { good += 1; });

    twinStore.setAarRecord(twinStore.getAarRecord());

    expect(good).toBeGreaterThan(0);
    expect(err).toHaveBeenCalled();
    offBad();
    offGood();
  });
});

describe('twinStore scenario lifecycle', () => {
  it('selecting a scenario bumps runId, clears and injects faults', async () => {
    twinStore.startTicker();
    const runId0 = twinStore.getScenarioRunId();
    twinStore.handleSelectScenario(SCENARIO_LIBRARY[0]);
    expect(twinStore.getScenarioRunId()).toBe(runId0 + 1);
    expect(twinStore.getActiveScenario().id).toBe(SCENARIO_LIBRARY[0].id);
    // Budget: SCENARIO_LIBRARY[0].triggerTimeSeconds delays injection, then
    // the physics ramp adds ~3.3 s — 100 twin ticks (10 s) covers both, the
    // same budget the sibling startup-fault case below proves is sufficient.
    await advanceTicks(100);
    // K5-05: the old assertion was `toBeGreaterThanOrEqual(0)` — a tautology
    // that passed with zero alarms while the comment claimed RW-2 alarms were
    // raised. The budget above is the documented trigger delay plus the physics
    // ramp, NOT the old 3 ticks, which was never enough for any alarm.
    const scenarioAlarms = twinStore.getSnapshot().alarms;
    expect(
      scenarioAlarms.length,
      'RW2_BEARING_DEGRADATION must raise at least one alarm within its 10 s ' +
        '(triggerTimeSeconds + ~3.3 s ramp) budget; zero alarms means fault routing is dead.',
    ).toBeGreaterThan(0);
    expect(
      scenarioAlarms.some((a) => /rw-?2/i.test(a.title ?? '') || /rw2/i.test(a.id)),
      `the raised alarm must be the RW-2 one, got: ${JSON.stringify(scenarioAlarms.map((a) => a.id))}`,
    ).toBe(true);
  });

  it('honors authored scenario onset and cancels a superseded timer', async () => {
    twinStore.startTicker();
    const scenario = { ...SCENARIO_LIBRARY[0], triggerTimeSeconds: 5, faultType: 'RW2_BEARING_DEGRADATION' };
    twinStore.handleSelectScenario(scenario);
    expect(twinStore.getMissionEventJournal().filter((event) => event.kind === 'inject')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(4900);
    expect(twinStore.getMissionEventJournal().filter((event) => event.kind === 'inject')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(200);
    expect(twinStore.getMissionEventJournal().filter((event) => event.kind === 'inject')).toHaveLength(1);

    twinStore.handleSelectScenario({ ...scenario, id: 'SCN-ADCS-RESET', triggerTimeSeconds: 1 });
    await vi.advanceTimersByTimeAsync(1200);
    expect(twinStore.getActiveScenario().id).toBe('SCN-ADCS-RESET');
    expect(twinStore.getMissionEventJournal().filter((event) => event.kind === 'inject')).toHaveLength(1);
  });

  it('startup fault arming injects RW2_BEARING_DEGRADATION after 1.5 s', async () => {
    twinStore.startTicker();
    // No alarms before arming fires (twin is nominal at t=0).
    const before = twinStore.twin.getAlarms().length;
    twinStore.armStartupFault();
    // Timer fires at 1.5 s; ~10 s of physics then crosses the RW-2 alarm
    // threshold (mirrors physicsEngine.test.ts's 100-tick degradation ramp).
    await vi.advanceTimersByTimeAsync(1600);
    await advanceTicks(100);
    const alarms = twinStore.twin.getAlarms();
    expect(alarms.length).toBeGreaterThan(before);
    expect(alarms.some((a) => /rw-?2/i.test(a.title ?? '') || /rw2/i.test(a.id))).toBe(true);
  });
});

describe('twinStore replay escape hatches', () => {
  it('overrideState swaps the visible snapshot without touching the twin', async () => {
    twinStore.startTicker();
    await advanceTicks(1);
    const synthetic = { ...twinStore.getSnapshot().state, missionTimeSeconds: 424242 };
    twinStore.overrideState(synthetic);
    expect(twinStore.getSnapshot().state.missionTimeSeconds).toBe(424242);
    await advanceTicks(1);
    // Next live tick re-renders from the twin (override is one-shot).
    expect(twinStore.getSnapshot().state.missionTimeSeconds).not.toBe(424242);
  });
});
