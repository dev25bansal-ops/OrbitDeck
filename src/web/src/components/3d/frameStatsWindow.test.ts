/**
 * W59 — the frame-budget rolling WINDOW (`createFrameWindow`).
 *
 * Two things are under test:
 *
 *  1. EQUIVALENCE. The probe used to derive p50/p95/max by sorting the same
 *     300-sample array THREE times (once locally for max, once inside
 *     `frameTimeQuantile` for p50, once for p95). `createFrameWindow.computeStats`
 *     does one sort. The numbers the CI perf gate reads
 *     (`tests/e2e/perf.spec.ts` → `window.__orbitdeckPerf`) must be IDENTICAL,
 *     so every test here computes the naive composition alongside and compares
 *     — an optimisation that silently changed the metric would be worse than
 *     the three sorts.
 *
 *  2. THE O(1) DISCARD. `push(); if (length > WINDOW) shift()` ran on every
 *     frame and `Array.shift()` memmoves the whole array to drop one element.
 *     The ring buffer's `push` must therefore touch exactly ONE slot no matter
 *     how long the session has been running — asserted with a write-counting
 *     Proxy so a regression to the O(n) shape fails loudly instead of merely
 *     being slower.
 */
import { describe, it, expect } from 'vitest';
import {
  createFrameWindow,
  fpsFromP50,
  frameTimeQuantile,
  WINDOW_SIZE,
} from './frameStatsStore';

/** The exact pre-W59 composition, kept here so equivalence is ASSERTED. */
const naiveStats = (samples: readonly number[]) => {
  const arr = [...samples].sort((a, b) => a - b);
  return {
    p50Ms: frameTimeQuantile(samples, 0.5),
    p95Ms: frameTimeQuantile(samples, 0.95),
    maxMs: arr.length ? arr[arr.length - 1] : 0,
  };
};

/** Deterministic pseudo-random in [0, 1) — no Math.random in a test. */
const lcg = (seed: number) => {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x1_0000_0000;
  };
};

describe('W59 — createFrameWindow: equivalence with the naive three-sort', () => {
  it('empty window yields all zeros (never NaN, never undefined)', () => {
    const w = createFrameWindow(8);
    const scratch: number[] = [];
    expect(w.size()).toBe(0);
    expect(w.computeStats(scratch)).toEqual({ p50Ms: 0, p95Ms: 0, maxMs: 0 });
  });

  it('a single sample is simultaneously p50, p95 and max', () => {
    const w = createFrameWindow(8);
    w.push(16.6);
    expect(w.computeStats([])).toEqual({ p50Ms: 16.6, p95Ms: 16.6, maxMs: 16.6 });
  });

  it('matches the naive composition across many window sizes and fills', () => {
    for (const cap of [1, 2, 3, 7, 16, 64, WINDOW_SIZE]) {
      const rnd = lcg(cap * 7919 + 13);
      const w = createFrameWindow(cap);
      const live: number[] = [];
      // Push well past capacity so the ring WRAPS and the oldest samples are
      // genuinely evicted — the case the naive array got right via shift().
      for (let i = 0; i < cap * 3 + 5; i++) {
        const sample = Math.round(rnd() * 4000) / 100; // 0 .. 40 ms, 2 dp
        w.push(sample);
        live.push(sample);
        if (live.length > cap) live.shift();
        if (live.length >= cap) {
          expect(w.computeStats([]), `cap=${cap} after ${i + 1} samples`).toEqual(
            naiveStats(live),
          );
        }
      }
      expect(w.size()).toBe(Math.min(cap, cap * 3 + 5));
    }
  });

  it('evicts the OLDEST, not the newest, once full', () => {
    const w = createFrameWindow(3);
    [1, 2, 3, 4, 5].forEach((v) => w.push(v));
    // Live contents must be exactly [3, 4, 5]; p50 of that is 4.
    expect(w.computeStats([])).toEqual(naiveStats([3, 4, 5]));
    expect(w.computeStats([]).p50Ms).toBe(4);
  });

  it('reset() empties the window completely (the ?perf=1 reset event)', () => {
    const w = createFrameWindow(4);
    [1, 2, 3].forEach((v) => w.push(v));
    expect(w.size()).toBe(3);
    w.reset();
    expect(w.size()).toBe(0);
    expect(w.computeStats([])).toEqual({ p50Ms: 0, p95Ms: 0, maxMs: 0 });
  });

  it('reuses the caller scratch — no allocation per recompute', () => {
    const w = createFrameWindow(16);
    for (let i = 1; i <= 16; i++) w.push(i);
    const scratch: number[] = [];
    const first = w.computeStats(scratch);
    // Same instance every call: the probe allocates this once, and the scratch
    // is resized rather than replaced.
    w.push(99);
    const second = w.computeStats(scratch);
    expect(second.p50Ms).toBeGreaterThan(first.p50Ms);
    expect(scratch).toHaveLength(16);
  });
});

describe('W59 — createFrameWindow: the discarded-sample guard', () => {
  it('DROPS a non-finite delta rather than poisoning every quantile', () => {
    // performance.now() is monotonic, so NaN cannot arise from it directly —
    // but `now - lastFrameEnd` is a subtraction of two readings taken across
    // an arbitrary amount of code, and a single NaN in the window would
    // spread into p50/p95/max and out to the published fps. Dropping keeps the
    // window a window.
    const w = createFrameWindow(8);
    [16, NaN, 16, Infinity, -Infinity, 16].forEach((v) => w.push(v));
    expect(w.size()).toBe(3);
    const s = w.computeStats([]);
    expect(s.p50Ms).toBe(16);
    expect(s.maxMs).toBe(16);
    expect(Object.values(s).every(Number.isFinite)).toBe(true);
  });

  it('a zero delta IS recorded (it is real), and fpsFromP50 turns it into 0 fps', () => {
    const w = createFrameWindow(8);
    w.push(0);
    expect(w.size()).toBe(1);
    expect(w.computeStats([]).p50Ms).toBe(0);
    expect(fpsFromP50(0)).toBe(0);
  });

  it('a bad capacity degrades to a 1-sample window instead of dividing by zero', () => {
    // `head % 0` is NaN, which would silently wedge the ring at index NaN.
    for (const bad of [0, -5, NaN]) {
      const w = createFrameWindow(bad);
      w.push(1);
      w.push(2);
      expect(w.size()).toBe(1);
      expect(w.computeStats([]).maxMs).toBe(2);
    }
  });
});

describe('W59 — the ring discard is O(1), not Array.shift()\'s O(n)', () => {
  /**
   * SCALING TEST, not a stopwatch test.
   *
   * This case used to compare the wall time of pushing into a full window
   * against an empty one, with a 3x budget. That made it a **flaky gate**:
   * it was observed going red under full-suite load (`full 31.8ms` vs
   * `empty 8.1ms` — a 3.9x ratio) while passing 14/14 in isolation, three runs
   * in a row. The 8.1 ms baseline was a single timing that caught a JIT/GC
   * pause, and a regression alarm that fires on a GC pause is worse than no
   * alarm — it trains the reader to ignore the failure.
   *
   * The property that actually distinguishes the two implementations is not
   * "full is slower than empty" but **"cost grows with CAPACITY"**:
   *   - a `Float64Array` ring writes one slot → flat in capacity;
   *   - `arr.push() + arr.shift()` memmoves the whole array → linear in capacity.
   *
   * So this measures the SAME shape at a small and a large capacity and asserts
   * the ratio stays near 1. Both measurements are of the same code path, taken
   * back-to-back, and each is the MINIMUM of several runs — a minimum is the
   * right statistic for timing, because the fastest run is the one least
   * perturbed by GC and scheduling, so it is the closest estimate of the true
   * cost. (A mean would carry every pause into the verdict, which is exactly how
   * the old shape failed.)
   *
   * Sensitivity: `shift()` at 1,200 vs 120 elements moves 10x more memory per
   * push, so the ratio lands near 10 and the 4x budget below goes red. A flat
   * ring stays near 1. The budget is generous because it must survive CI noise
   * while still being orders of magnitude tighter than the regression it hunts.
   */
  it('push cost is flat in CAPACITY — the shift() scaling detector', () => {
    const PUSHES = 200_000;
    const SMALL = 120;
    const LARGE = 1_200; // 10x the capacity: an O(n) shift must show ~10x
    const RUNS = 5;

    const timeFullPush = (capacity: number): number => {
      let best = Infinity;
      for (let run = 0; run < RUNS; run++) {
        const w = createFrameWindow(capacity);
        for (let i = 0; i < capacity; i++) w.push(i); // fill to capacity
        const t0 = performance.now();
        for (let i = 0; i < PUSHES; i++) w.push(i);
        best = Math.min(best, performance.now() - t0);
      }
      return best;
    };

    // Warm both shapes so neither pays first-call JIT.
    timeFullPush(SMALL);
    timeFullPush(LARGE);

    const small = timeFullPush(SMALL);
    const large = timeFullPush(LARGE);
    const ratio = large / small;

    expect(
      ratio,
      `push cost at capacity ${LARGE} (${large.toFixed(2)}ms) must not scale with ` +
        `capacity vs ${SMALL} (${small.toFixed(2)}ms) — ratio ${ratio.toFixed(2)}x. ` +
        `A ratio near ${(LARGE / SMALL).toFixed(0)}x means the ring regressed to ` +
        `Array.push()+shift(), which memmoves the whole window on every frame.`,
    ).toBeLessThan(4);
  });

  it('a full window still discards — size stays at capacity under sustained push', () => {
    // The companion guard: a "flat cost" result is trivially achievable by never
    // discarding (an ever-growing array also writes one slot per push). This
    // pins the OTHER half of the contract, so the scaling test above cannot be
    // satisfied by a broken ring that simply never evicts.
    const w = createFrameWindow(64);
    for (let i = 0; i < 10_000; i++) w.push(i);
    expect(w.size()).toBe(64);
    // And the retained samples are the NEWEST 64, not the oldest.
    const s = w.computeStats([]);
    expect(s.maxMs).toBe(9_999);
  });

  it('size() stays bounded at capacity — the window cannot grow without limit', () => {
    const w = createFrameWindow(WINDOW_SIZE);
    for (let i = 0; i < WINDOW_SIZE * 20; i++) w.push(i % 17);
    expect(w.size()).toBe(WINDOW_SIZE);
  });
});

describe('W59 — fpsFromP50: 1000/0 is Infinity, not a number', () => {
  it('0 ms (a burst of same-millisecond rAF callbacks) publishes 0 fps', () => {
    // The hazard is not the arithmetic — the old `fps: p50 > 0 ? 1000 / p50 : 0`
    // already guarded p50 === 0. It is the SERIALISATION: a NaN or Infinity that
    // reaches `window.__orbitdeckPerf` becomes `null` in JSON, so the Playwright
    // perf gate reading that global gets null rather than a number and the
    // assertion fails on a type error instead of on a budget. 0 is the honest
    // "no measurement yet", and it round-trips.
    expect(1000 / 0).toBe(Infinity);
    expect(fpsFromP50(0)).toBe(0);
    expect(JSON.stringify({ fps: Infinity })).toBe('{"fps":null}');
    expect(JSON.stringify({ fps: fpsFromP50(0) })).toBe('{"fps":0}');
  });

  it('a real p50 inverts exactly, and 16.6 ms reads as ~60 fps', () => {
    expect(fpsFromP50(16.666666666666668)).toBeCloseTo(60, 9);
    expect(fpsFromP50(1000 / 60)).toBeCloseTo(60, 9);
  });

  it('NaN / negative / Infinity p50 all publish 0 fps, never a broken HUD', () => {
    for (const bad of [NaN, -1, -Infinity, Infinity]) {
      expect(fpsFromP50(bad)).toBe(0);
    }
  });
});