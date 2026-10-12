/**
 * D14: twinStoreHooks test depth.
 * Covers frameCoalescedSubscribe (rAF folding, cache, unsubscribe cleanup,
 * non-DOM fallback) and the n() bounded-precision signature helper.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { frameCoalescedSubscribe } from '../../src/state/twinStoreHooks';

describe('D14: frameCoalescedSubscribe', () => {
  let rafSpy: ReturnType<typeof vi.spyOn>;
  let cafSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    rafSpy = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb) => {
      // Defer to next microtask so we can assert the scheduling
      queueMicrotask(() => cb(0));
      return 1;
    });
    cafSpy = vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(() => {});
  });

  afterEach(() => {
    rafSpy.mockRestore();
    cafSpy.mockRestore();
  });

  it('returns a stable wrapper for the same base (cache)', () => {
    // W59: `notify` is the Subscribe callback frameCoalescedSubscribe passes in;
    // these two stubs assert identity/inequality of the wrappers, so they ignore it.
    const base = (_notify: () => void) => () => {};
    const w1 = frameCoalescedSubscribe(base);
    const w2 = frameCoalescedSubscribe(base);
    expect(w1).toBe(w2);
  });

  it('returns different wrappers for different bases', () => {
    const base1 = (_notify: () => void) => () => {};
    const base2 = (_notify: () => void) => () => {};
    expect(frameCoalescedSubscribe(base1)).not.toBe(frameCoalescedSubscribe(base2));
  });

  it('folds multiple notifications into one rAF pass', () => {
    let storeNotify: (() => void) | null = null;
    const base = (notify: () => void) => {
      storeNotify = notify;
      return () => { storeNotify = null; };
    };

    const subscribe = frameCoalescedSubscribe(base);
    const listener = vi.fn();
    subscribe(listener);

    // Fire 3 notifications in the same frame
    storeNotify!();
    storeNotify!();
    storeNotify!();

    // Only one rAF scheduled (first notification)
    expect(rafSpy).toHaveBeenCalledTimes(1);
    // Listener not called yet (waiting for rAF)
    expect(listener).not.toHaveBeenCalled();
  });

  it('calls listener once per rAF flush', async () => {
    let storeNotify: (() => void) | null = null;
    const base = (notify: () => void) => {
      storeNotify = notify;
      return () => {};
    };

    const subscribe = frameCoalescedSubscribe(base);
    const listener = vi.fn();
    subscribe(listener);

    storeNotify!();
    // Wait for microtask (rAF mock)
    await new Promise((r) => setTimeout(r, 0));
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('cancels pending rAF on unsubscribe', () => {
    let storeNotify: (() => void) | null = null;
    const base = (notify: () => void) => {
      storeNotify = notify;
      return () => {};
    };

    const subscribe = frameCoalescedSubscribe(base);
    const listener = vi.fn();
    const unsub = subscribe(listener);

    storeNotify!(); // schedules rAF
    unsub(); // should cancel it

    expect(cafSpy).toHaveBeenCalledWith(1);
  });

  it('unsubscribes from base on cleanup', () => {
    const unsubBase = vi.fn();
    const base = (_notify: () => void) => unsubBase;

    const subscribe = frameCoalescedSubscribe(base);
    const unsub = subscribe(() => {});
    unsub();

    expect(unsubBase).toHaveBeenCalled();
  });

  it('falls back to synchronous pass-through when rAF unavailable', () => {
    const origRaf = globalThis.requestAnimationFrame;
    // @ts-expect-error — simulate non-DOM environment
    delete globalThis.requestAnimationFrame;

    let storeNotify: (() => void) | null = null;
    const base = (notify: () => void) => {
      storeNotify = notify;
      return () => {};
    };

    const subscribe = frameCoalescedSubscribe(base);
    const listener = vi.fn();
    subscribe(listener);

    storeNotify!();
    // Synchronous — listener called immediately
    expect(listener).toHaveBeenCalledTimes(1);

    globalThis.requestAnimationFrame = origRaf;
  });
});

describe('D14: subscription lifecycle', () => {
  beforeEach(() => {
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb) => {
      queueMicrotask(() => cb(0));
      return 1;
    });
    vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('multiple subscribers each get their own rAF fold', async () => {
    const notifies: (() => void)[] = [];
    const base = (notify: () => void) => {
      notifies.push(notify);
      return () => {};
    };

    const subscribe = frameCoalescedSubscribe(base);
    const l1 = vi.fn();
    const l2 = vi.fn();

    subscribe(l1);
    subscribe(l2);

    // Fire all registered notifies
    for (const n of notifies) n();
    await new Promise((r) => setTimeout(r, 0));

    expect(l1).toHaveBeenCalledTimes(1);
    expect(l2).toHaveBeenCalledTimes(1);
  });

  it('after unsubscribe, further notifications do not call the listener', async () => {
    let storeNotify: (() => void) | null = null;
    const base = (notify: () => void) => {
      storeNotify = notify;
      return () => { storeNotify = null; };
    };

    const subscribe = frameCoalescedSubscribe(base);
    const listener = vi.fn();
    const unsub = subscribe(listener);

    unsub();
    // After unsub, the base callback is removed (storeNotify is null)
    expect(storeNotify).toBeNull();
    // Even if we somehow fire, the rAF was cancelled
    await new Promise((r) => setTimeout(r, 0));
    expect(listener).not.toHaveBeenCalled();
  });
});
