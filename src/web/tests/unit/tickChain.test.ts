/**
 * THE FULL TICK CHAIN — the test that would have caught a dead console.
 *
 * THE DEFECT THIS PINS. On 2026-11-30 the console shipped reporting
 * "CONSOLE LIVE — DATA 1 HZ" with every engineering strip reading "not
 * telemetered", and injecting a fault changed nothing. Three stacked teardown
 * defects, all fixed in 018fb305 + 911946fb:
 *
 *   1. Dock-in mode never called `useTwinTicker()`, so nothing started the
 *      ref-counted transport ticker.
 *   2. `AutoTwinTransport.dispose()` never cleared the module singleton, so the
 *      next `getTwinTransport()` returned the same dead object and every
 *      `post()` was dropped by `if (!this.dead)`.
 *   3. `twinStore.dispose()` unsubscribed the snapshot stream and never
 *      re-established it, so even a live transport fed a store with no handler.
 *
 * WHY NOTHING CAUGHT IT. Every existing suite renders components against a
 * MOCKED store and asserts what they draw with the frames they are handed.
 * None asserted that a *running* store produces frames at all. The join
 * between "ticker started" and "history grows" had no test.
 *
 * WHAT THIS DOES. Drives the REAL store against the REAL main-thread transport
 * (no Worker — jsdom has none) through that exact join:
 *
 *     startTicker() → transport ticks → ingestSnapshot → history grows
 *
 * and then the two teardown paths that broke it:
 *
 *     dispose() → re-acquire → startTicker() → history grows AGAIN
 *
 * The second half is the regression: it fails on the pre-fix code because the
 * store stays bound to a disposed transport forever.
 *
 * DETERMINISM. The main-thread transport ticks on a real interval, so the test
 * uses fake timers and advances them explicitly rather than sleeping.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { twinStore } from '../../src/state/twinStore';
import { __resetTwinTransport } from '../../src/sim/twinTransport';

/** Advance fake timers and let queued promise callbacks settle. */
async function advance(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
}

/** History length as the console sees it. */
function historyLength(): number {
  return twinStore.getSnapshot().history.length;
}

beforeEach(() => {
  vi.useFakeTimers();
  __resetTwinTransport();
  // `twinStore` is a module singleton constructed at import time, so it
  // captured a transport BEFORE this reset ran. Point it at the fresh one, or
  // the test drives a transport the singleton no longer knows about — the same
  // divergence that made the console dark.
  twinStore.dispose();
});

afterEach(() => {
  // Leave the store clean for the next test: this is a singleton.
  twinStore.dispose();
  __resetTwinTransport();
  vi.useRealTimers();
});

describe('the tick chain: a started ticker produces frames the store records', () => {
  it('startTicker() causes history to grow — the join that had no test', async () => {
    const before = historyLength();
    twinStore.startTicker();
    // HISTORY_SAMPLE_EVERY_N_TICKS governs how often a frame is kept; 3 s of
    // ticks is comfortably more than one sampling interval at the transport's
    // 10 Hz tick.
    await advance(3000);
    const after = historyLength();
    expect(after, 'no frames reached the store — the console would render empty').toBeGreaterThan(before);
  });

  it('frames carry a real telemetry state, not a placeholder', async () => {
    twinStore.startTicker();
    await advance(3000);
    const frames = twinStore.getSnapshot().history;
    expect(frames.length).toBeGreaterThan(0);
    const last = frames[frames.length - 1];
    // A live twin always reports a positive bus voltage; this distinguishes a
    // real frame from the 'NODATA' sentinels the read paths guard against.
    expect(Number.isFinite(last.state.battery.busVoltageV)).toBe(true);
    expect(last.state.battery.busVoltageV).toBeGreaterThan(0);
  });

  it('stopTicker() halts the growth', async () => {
    twinStore.startTicker();
    await advance(3000);
    twinStore.stopTicker();
    const atStop = historyLength();
    await advance(3000);
    // One frame may land in flight; the point is that it does not keep climbing.
    expect(historyLength() - atStop).toBeLessThanOrEqual(1);
  });
});

describe('dispose() must not orphan the transport — the StrictMode failure', () => {
  /**
   * THE REGRESSION. React StrictMode runs an effect cleanup immediately after
   * the first mount, so `twinStore.dispose()` fires and the component mounts
   * again. Pre-fix, that second mount's `startTicker()` posted into a disposed
   * transport and the console stayed dark for the session.
   *
   * This test performs exactly that sequence and asserts frames flow after it.
   */
  it('the store recovers after dispose(): a second startTicker() still produces frames', async () => {
    twinStore.startTicker();
    await advance(3000);
    expect(historyLength()).toBeGreaterThan(0);

    // StrictMode teardown.
    twinStore.dispose();

    // The remount.
    twinStore.startTicker();
    const afterDispose = historyLength();
    await advance(3000);

    expect(
      historyLength(),
      'history stopped growing after dispose() — the store is bound to a dead transport',
    ).toBeGreaterThan(afterDispose);
  });

  /**
   * NOTE ON SCOPE. This asserts the STORE-level contract, not the singleton's.
   *
   * `AutoTwinTransport.dispose()` nulls the module singleton (that is the fix in
   * 911946fb). The main-thread transport is the singleton itself, so disposing
   * it does not — and structurally cannot — null a module-level variable it has
   * no reference to. What matters for the console is that the STORE re-acquires
   * after disposal, which the test above proves by requiring frames to flow
   * again. Asserting `getTwinTransport()` returns a new object would be
   * asserting an implementation detail that only holds on the worker path.
   */
  it('the store re-acquires its transport after dispose()', async () => {
    twinStore.startTicker();
    await advance(2000);
    const firstTransport = twinStore.transport;
    twinStore.dispose();
    // dispose() re-acquires from the factory; on the main-thread path the
    // factory builds a fresh instance, so the store must no longer hold the
    // disposed one.
    expect(twinStore.transport).not.toBe(firstTransport);
  });
});