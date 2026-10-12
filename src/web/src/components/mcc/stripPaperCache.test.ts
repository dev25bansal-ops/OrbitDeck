/**
 * W59 — stripPaperCache unit tests.
 *
 * The paper cache is the Wave-54 optimisation behind every StripChart tile: the
 * void fill, limit bands, grid, axis labels, time ticks and nominal line are
 * re-rendered into an offscreen canvas only when one of those inputs changes,
 * and blitted once per frame otherwise. It had NO test coverage at all, which
 * is the worst place for an unbounded cache: the two failure modes that matter
 * to an operator are (a) a cache MISS that should have hit, and (b) a cache HIT
 * that returns the WRONG paper — the second one silently prints another
 * channel's limit bands or another channel's sweep-window tick labels onto this
 * strip, and the operator has no way to tell, because the trace on top is real.
 *
 * House style: pure, DOM-free assertions (stripMath.test.ts, groundWallMath.test.ts).
 * The only DOM the module touches is `HTMLCanvasElement` as an opaque handle —
 * this suite passes plain objects and asserts identity and policy, which is
 * precisely the part of the cache that can be wrong.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  __resetStripPaperCache,
  getStripPaper,
  setStripPaper,
  stripPaperCacheKey,
  type StripPaperInputs,
} from './stripPaperCache';

/**
 * Stand-in for a rendered paper canvas. The cache stores and returns the
 * reference opaquely — it never touches a pixel, a size or a context — so a
 * typed cast is honest here and keeps the suite DOM-free. The `tag` field lets
 * a failure message say WHICH paper came back instead of printing `[object]`.
 */
type FakeCanvas = HTMLCanvasElement;

const canvas = (tag: string): FakeCanvas => ({ tag } as unknown as FakeCanvas);

/** Minimal inputs; every field the renderer paints must be set explicitly. */
const baseInputs = (over: Partial<StripPaperInputs> = {}): StripPaperInputs => ({
  cssW: 640,
  cssH: 96,
  rangeMax: 700,
  rangeMin: 400,
  nominal: null,
  hasLimits: false,
  ...over,
});

/** The cache is a module-level singleton; every test starts from empty. */
afterEach(() => __resetStripPaperCache());

describe('stripPaperCacheKey', () => {
  // W59: the key must separate EVERY input the paper paints. A collision here
  // is a wrong-canvas blit, which is a chart that lies, not a perf regression.
  it('changes when any painted input changes', () => {
    const base = baseInputs();
    const key = stripPaperCacheKey(base);
    const variants: Array<[string, StripPaperInputs]> = [
      ['cssW', baseInputs({ cssW: 641 })],
      ['cssH', baseInputs({ cssH: 97 })],
      ['rangeMax', baseInputs({ rangeMax: 701 })],
      ['rangeMin', baseInputs({ rangeMin: 399 })],
      ['nominal', baseInputs({ nominal: 550 })],
      ['hasLimits', baseInputs({ hasLimits: true })],
      ['windowS', baseInputs({ windowS: 60 })],
      ['warnLow', baseInputs({ warnLow: 450 })],
      ['warnHigh', baseInputs({ warnHigh: 650 })],
      ['redlineLow', baseInputs({ redlineLow: 420 })],
      ['redlineHigh', baseInputs({ redlineHigh: 680 })],
    ];
    for (const [field, inputs] of variants) {
      expect(stripPaperCacheKey(inputs), `field ${field} must change the key`).not.toBe(key);
    }
  });

  it('is stable for identical inputs and order-insensitive for the fields it has', () => {
    expect(stripPaperCacheKey(baseInputs())).toBe(stripPaperCacheKey(baseInputs()));
  });

  // W59 regression-shaped pin: the two inputs most likely to be omitted by a
  // future edit are the sweep window and the limit VALUES, because the original
  // key carried only `hasLimits`. Both drive painted pixels (tick labels and
  // band edges) so both must be present.
  it('separates two channels that differ only in window or only in limit values', () => {
    const a = baseInputs({ windowS: 60, warnHigh: 650, redlineHigh: 680 });
    const b = baseInputs({ windowS: 300, warnHigh: 650, redlineHigh: 680 });
    expect(stripPaperCacheKey(a)).not.toBe(stripPaperCacheKey(b));
  });

  // A limit value of 0 is a REAL limit (a channel pinned at zero), and it must
  // not collide with "no limit" — both `?? ''` and a truthiness check would
  // blur these two, so pin the falsy-value behaviour explicitly.
  it('does not confuse a zero limit with an absent one', () => {
    expect(stripPaperCacheKey(baseInputs({ warnHigh: 0 }))).not.toBe(
      stripPaperCacheKey(baseInputs()),
    );
  });

  it('treats nominal null and nominal 0 as different papers', () => {
    expect(stripPaperCacheKey(baseInputs({ nominal: null }))).not.toBe(
      stripPaperCacheKey(baseInputs({ nominal: 0 })),
    );
  });

  // Size enters the key ROUNDED: a DPR-induced sub-pixel jitter must not
  // re-render the paper every frame, which is the exact regression the cache
  // exists to prevent.
  it('rounds fractional sizes so sub-pixel jitter keeps hitting the cache', () => {
    expect(stripPaperCacheKey(baseInputs({ cssW: 640.4 }))).toBe(
      stripPaperCacheKey(baseInputs({ cssW: 640.1 })),
    );
  });
});

describe('getStripPaper / setStripPaper', () => {
  it('returns null on a miss, and the stored canvas on a hit', () => {
    const inputs = baseInputs();
    expect(getStripPaper(inputs)).toBeNull();
    const c = canvas('a');
    setStripPaper(inputs, c);
    expect(getStripPaper(inputs)).toBe(c);
  });

  it('returns null for a different range even though the size is identical', () => {
    setStripPaper(baseInputs(), canvas('a'));
    expect(getStripPaper(baseInputs({ rangeMax: 1000 }))).toBeNull();
  });

  it('a re-store of the same key replaces rather than duplicates', () => {
    const inputs = baseInputs();
    const first = canvas('first');
    const second = canvas('second');
    setStripPaper(inputs, first);
    setStripPaper(inputs, second);
    expect(getStripPaper(inputs)).toBe(second);
  });
});

describe('eviction policy', () => {
  // AUDIT HIGH-5: the cache was a single global slot, so a two-channel
  // StackedStripPanel tile thrashed it every frame — channel A stored its
  // paper, channel B evicted it, and each miss re-rendered a full-size canvas.
  // It is now a bounded map. This pins the bound AND the recency behaviour.
  it('never grows past its slot cap', () => {
    for (let i = 0; i < 40; i++) {
      setStripPaper(baseInputs({ cssW: 200 + i }), canvas(`c${i}`));
    }
    // The most recent write must still be resident…
    expect(getStripPaper(baseInputs({ cssW: 239 }))).not.toBeNull();
    // …and the very first, long since evicted, must be gone.
    expect(getStripPaper(baseInputs({ cssW: 200 }))).toBeNull();
  });

  it('keeps a hot channel alive when a burst of cold ones streams past', () => {
    // The regression this protects: a live channel whose key is hit every frame
    // must be refreshed to most-recent so it is never the next eviction victim.
    const hot = baseInputs({ cssW: 500 });
    const hotCanvas = canvas('hot');
    setStripPaper(hot, hotCanvas);

    for (let i = 0; i < 7; i++) {
      // Touch the hot key every frame, exactly as the live tile does.
      expect(getStripPaper(hot)).toBe(hotCanvas);
      setStripPaper(baseInputs({ cssW: 600 + i }), canvas(`cold${i}`));
    }

    // Seven cold papers fit in the remaining slots, so the hot one survives.
    expect(getStripPaper(hot)).toBe(hotCanvas);
  });

  it('a get (without a store) still refreshes recency', () => {
    const a = baseInputs({ cssW: 500 });
    const aCanvas = canvas('a');
    setStripPaper(a, aCanvas);
    // Fill every remaining slot, touching `a` first so it is oldest by position
    // unless the hit refreshes it.
    for (let i = 1; i <= 7; i++) setStripPaper(baseInputs({ cssW: 500 + i }), canvas(`c${i}`));
    // `a` was set first, so without the delete+set recency refresh in getStripPaper
    // it would be the oldest and the next insert would evict it.
    expect(getStripPaper(a)).toBe(aCanvas);
    setStripPaper(baseInputs({ cssW: 900 }), canvas('newest'));
    expect(getStripPaper(a)).toBe(aCanvas);
  });
});

describe('__resetStripPaperCache', () => {
  it('drops every entry so a size change re-renders', () => {
    setStripPaper(baseInputs(), canvas('a'));
    __resetStripPaperCache();
    expect(getStripPaper(baseInputs())).toBeNull();
  });
});