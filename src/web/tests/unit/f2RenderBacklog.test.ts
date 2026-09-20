/**
 * F2 (2026-09-19): render-backlog starvation fix — regression suite.
 *
 * Guards the frame-coalescing wrapper that keeps dev-mode React renders
 * bounded to ≤ 1 notification pass per animation frame per subscriber,
 * regardless of the twinStore 10 Hz snapshot rate (root cause of D01's
 * unbounded ingest→render queue: RTT 2 s → 17 s → 52 s in DEV).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { frameCoalescedSubscribe } from '../../src/state/twinStoreHooks';

describe('F2 frameCoalescedSubscribe', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('folds multiple store notifications into ONE listener pass per frame', () => {
    let notify: (() => void) | null = null;
    const unsub = vi.fn();
    const base = (l: () => void) => {
      notify = l;
      return unsub;
    };
    const rafQueue: Array<() => void> = [];
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {});

    const subscribe = frameCoalescedSubscribe(base);
    const listener = vi.fn();
    const off = subscribe(listener);
    expect(typeof off).toBe('function');

    // A 10 Hz burst: three snapshots arrive before any frame is painted.
    notify!();
    notify!();
    notify!();
    expect(listener).not.toHaveBeenCalled(); // nothing passes synchronously
    expect(rafQueue.length).toBe(1); // exactly ONE frame scheduled for the burst

    rafQueue.shift()!(); // paint
    expect(listener).toHaveBeenCalledTimes(1); // folded into a single pass

    // Next burst schedules its own single frame.
    notify!();
    notify!();
    expect(rafQueue.length).toBe(1);
    rafQueue.shift()!();
    expect(listener).toHaveBeenCalledTimes(2);

    off();
    expect(unsub).toHaveBeenCalledTimes(1);
  });

  it('passes through synchronously when rAF is unavailable (non-DOM fallback)', () => {
    let notify: (() => void) | null = null;
    const base = (l: () => void) => {
      notify = l;
      return () => {};
    };
    vi.stubGlobal('requestAnimationFrame', undefined);
    const listener = vi.fn();
    frameCoalescedSubscribe(base)(listener);
    notify!();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('is identity-stable per base subscribe (WeakMap cache) — React never resubscribes', () => {
    const base = () => () => {};
    const a = frameCoalescedSubscribe(base);
    const b = frameCoalescedSubscribe(base);
    expect(a).toBe(b);
  });
});
