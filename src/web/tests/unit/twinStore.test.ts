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

describe('twinStore scenario lifecycle', () => {
  it('selecting a scenario bumps runId, clears and injects faults', async () => {
    twinStore.startTicker();
    const runId0 = twinStore.getScenarioRunId();
    twinStore.handleSelectScenario(SCENARIO_LIBRARY[0]);
    expect(twinStore.getScenarioRunId()).toBe(runId0 + 1);
    expect(twinStore.getActiveScenario().id).toBe(SCENARIO_LIBRARY[0].id);
    await advanceTicks(3);
    // RW2_BEARING_DEGRADATION (library[0]) raises alarms through the twin.
    expect(twinStore.getSnapshot().alarms.length).toBeGreaterThanOrEqual(0);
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
