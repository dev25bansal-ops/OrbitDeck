/**
 * M08 stripMath unit tests — scaling edges, limit-band geometry, sweep-cursor
 * wrap, erase-gap segmentation, stable sweep clock (MAJOR-1), downsample
 * guard, window selection, redline.
 */
import { describe, it, expect } from 'vitest';
import {
  advanceSweepClock,
  downsampleSamples,
  isRedlineExceeded,
  limitBandRects,
  nextSweepCursor,
  sampleToY,
  selectWindowSamples,
  sweepGapSegments,
  timeToX,
  wrapTimeToX,
  type StripRange,
  type StripSample,
  type SweepClock,
} from './stripMath';

const RANGE: StripRange = { min: 0, max: 100 };

describe('timeToX', () => {
  it('maps window edges to 0 and widthPx', () => {
    expect(timeToX(1000, 1000, 60_000, 300)).toBe(0);
    expect(timeToX(61_000, 1000, 60_000, 300)).toBe(300);
  });
  it('maps the window midpoint linearly', () => {
    expect(timeToX(31_000, 1000, 60_000, 300)).toBe(150);
  });
  it('degenerates safely (windowMs <= 0 / non-finite time -> 0)', () => {
    expect(timeToX(5, 0, 0, 300)).toBe(0);
    expect(timeToX(Number.NaN, 0, 60_000, 300)).toBe(0);
  });
});

describe('wrapTimeToX', () => {
  it('wraps a full lap back to the left edge', () => {
    expect(wrapTimeToX(61_000, 1_000, 60_000, 300)).toBe(0);
    expect(wrapTimeToX(91_000, 1_000, 60_000, 300)).toBe(150); // 1.5 laps
  });
  it('wraps times before the epoch into [0, widthPx)', () => {
    const x = wrapTimeToX(-29_000, 1_000, 60_000, 300); // 30 s "before" epoch
    expect(x).toBe(150);
  });
  it('always stays inside the plot', () => {
    for (const t of [1_000, 12_345, 59_999, 120_001, 999_999]) {
      const x = wrapTimeToX(t, 1_000, 60_000, 300);
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(300);
    }
  });
});

describe('sampleToY', () => {
  it('maps range extremes to the plot edges', () => {
    expect(sampleToY(100, RANGE, 200)).toBe(0); // max -> top
    expect(sampleToY(0, RANGE, 200)).toBe(200); // min -> bottom
    expect(sampleToY(50, RANGE, 200)).toBe(100); // mid
  });
  it('clamps out-of-range values by default', () => {
    expect(sampleToY(250, RANGE, 200)).toBe(0);
    expect(sampleToY(-40, RANGE, 200)).toBe(200);
  });
  it('projects beyond the plot when clamp=false', () => {
    expect(sampleToY(150, RANGE, 200, false)).toBe(-100);
    expect(sampleToY(-50, RANGE, 200, false)).toBe(300);
  });
  it('handles inverted-safe degenerate ranges and non-finite values', () => {
    expect(sampleToY(5, { min: 10, max: 10 }, 200)).toBe(100); // zero span -> mid
    // K3-45: a non-finite VALUE is a gap (NaN), not a mid-plot reading. A
    // degenerate RANGE is a different case and still centres.
    expect(sampleToY(Number.NaN, RANGE, 200)).toBeNaN();
  });
});

describe('limitBandRects', () => {
  const H = 100;
  it('generates 4 bands for full warn+redline limits', () => {
    const rects = limitBandRects(
      { warnHigh: 80, redlineHigh: 90, warnLow: 30, redlineLow: 20 },
      RANGE,
      400,
      H,
    );
    // Order: upper critical, upper caution, lower critical, lower caution.
    // closeTo: y = (1 - v/span) * h is float arithmetic (90 % of 100 px is
    // 9.999999999999998), which is exactly right for pixel painting.
    expect(rects).toEqual([
      { kind: 'critical', x: 0, y: expect.closeTo(0), w: 400, h: expect.closeTo(10) }, // 90..100
      { kind: 'caution', x: 0, y: expect.closeTo(10), w: 400, h: expect.closeTo(10) }, // 80..90
      { kind: 'critical', x: 0, y: expect.closeTo(80), w: 400, h: expect.closeTo(20) }, // 0..20
      { kind: 'caution', x: 0, y: expect.closeTo(70), w: 400, h: expect.closeTo(10) }, // 20..30
    ]);
  });
  it('warn without redline shades warn..edge as caution only', () => {
    const rects = limitBandRects({ warnHigh: 85, warnLow: 15 }, RANGE, 100, H);
    expect(rects).toHaveLength(2);
    expect(rects.every((r) => r.kind === 'caution')).toBe(true);
    expect(rects[0].y).toBeCloseTo(0, 6); // top band 85..100
    expect(rects[0].h).toBeCloseTo(15, 6);
    expect(rects[1].y).toBeCloseTo(85, 6); // bottom band 0..15
    expect(rects[1].h).toBeCloseTo(15, 6);
  });
  it('drops degenerate/contradictory bands', () => {
    // warnHigh >= redlineHigh: no caution room -> only the critical band.
    const rects = limitBandRects({ warnHigh: 95, redlineHigh: 80 }, RANGE, 100, H);
    expect(rects).toHaveLength(1);
    expect(rects[0].kind).toBe('critical');
    expect(rects[0].y).toBeCloseTo(0, 6);
    expect(rects[0].h).toBeCloseTo(20, 6);
    // limit at/beyond the range edge: zero-height band dropped.
    expect(limitBandRects({ redlineHigh: 100 }, RANGE, 100, H)).toHaveLength(0);
    // empty limits -> no rects at all.
    expect(limitBandRects({}, RANGE, 100, H)).toHaveLength(0);
  });
});

describe('nextSweepCursor (wrap-around write cursor)', () => {
  it('advances within capacity without wrapping', () => {
    expect(nextSweepCursor(10, 5, 120)).toBe(15);
  });
  it('wraps past the end back to the head of the buffer', () => {
    expect(nextSweepCursor(118, 3, 120)).toBe(1);
    expect(nextSweepCursor(119, 1, 120)).toBe(0);
  });
  it('wraps multi-lap advances and negative steps', () => {
    expect(nextSweepCursor(0, 241, 120)).toBe(1);
    expect(nextSweepCursor(0, -1, 120)).toBe(119);
  });
  it('is safe on nonsense inputs', () => {
    expect(nextSweepCursor(5, 1, 0)).toBe(0);
    expect(nextSweepCursor(Number.NaN, Number.NaN, 120)).toBe(0);
  });
});

describe('sweepGapSegments (eraser ahead of the pen)', () => {
  it('returns one segment when the gap fits before the right edge', () => {
    expect(sweepGapSegments(60, 20, 100)).toEqual([{ x: 60, w: 20 }]);
  });
  it('splits into two segments when the gap wraps', () => {
    expect(sweepGapSegments(90, 40, 100)).toEqual([
      { x: 90, w: 10 },
      { x: 0, w: 30 },
    ]);
  });
  it('normalises out-of-range heads and rejects empty gaps', () => {
    expect(sweepGapSegments(-10, 5, 100)).toEqual([{ x: 90, w: 5 }]);
    expect(sweepGapSegments(50, 0, 100)).toEqual([]);
    expect(sweepGapSegments(50, 20, 0)).toEqual([]);
  });
  it('clamps a gap wider than the paper — narrow plots never erase >1 lap (NIT-13)', () => {
    // gapPx 500 on a 100 px plot: total erased width must cap at the width.
    expect(sweepGapSegments(50, 500, 100)).toEqual([
      { x: 50, w: 50 },
      { x: 0, w: 50 },
    ]);
    // The real-world case: GAP_PX=26 on a plot narrower than the gap.
    expect(sweepGapSegments(5, 26, 10)).toEqual([
      { x: 5, w: 5 },
      { x: 0, w: 5 },
    ]);
    for (const headX of [0, 3, 7, 9]) {
      const total = sweepGapSegments(headX, 26, 8).reduce((a, s) => a + s.w, 0);
      expect(total, `headX ${headX}`).toBeLessThanOrEqual(8);
    }
  });
});

describe('advanceSweepClock (MAJOR-1 stable sweep epoch)', () => {
  /** Sliding 120-frame source window, 1 s steps, starting at t0. */
  const slide = (t0: number, n = 120): StripSample[] =>
    Array.from({ length: n }, (_, i) => ({ tMs: t0 + i * 1000, value: i }));

  it('pins the epoch at the first sample and never drifts with the slide', () => {
    let clock: SweepClock | null = advanceSweepClock(null, slide(0));
    expect(clock!.epochMs).toBe(0);
    // 300 frames through a 120-cap sliding array: raw[0] marches forward but
    // the epoch must stay pinned (this is the frozen-sweep regression).
    for (let f = 1; f <= 300; f++) {
      clock = advanceSweepClock(clock, slide(f * 1000));
      expect(clock!.epochMs, `frame ${f}`).toBe(0);
      expect(clock!.latestMs).toBe(f * 1000 + 119_000);
    }
  });

  it('write head keeps advancing (with lap wraps) past the 120-frame slide', () => {
    let clock = advanceSweepClock(null, slide(1_000))!;
    const WINDOW_MS = 60_000;
    const PX = 300;
    let prevX = -1;
    let lapWraps = 0;
    for (let f = 1; f <= 400; f++) {
      const s = slide(1_000 + f * 1000);
      clock = advanceSweepClock(clock, s)!;
      const x = wrapTimeToX(s[s.length - 1].tMs, clock.epochMs, WINDOW_MS, PX);
      if (x < prevX) lapWraps += 1; // pen re-entered at the left edge
      prevX = x;
    }
    // 400 s at 1 Hz over a 60 s lap ⇒ 6 lap wraps: the sweep is alive.
    expect(lapWraps).toBe(6);
  });

  it('resets to null on empty samples and re-pins on the next frame', () => {
    const a = advanceSweepClock(null, slide(0))!;
    expect(advanceSweepClock(a, [])).toBeNull();
    const c = advanceSweepClock(null, slide(500_000))!;
    expect(c.epochMs).toBe(500_000);
  });

  it('re-pins on a mission restart (newest ts jumps back >5 s)', () => {
    const a = advanceSweepClock(null, [
      { tMs: 100_000, value: 1 },
      { tMs: 101_000, value: 1 },
    ])!;
    const b = advanceSweepClock(a, [
      { tMs: 5_000, value: 1 },
      { tMs: 6_000, value: 1 },
    ])!;
    expect(b.epochMs).toBe(5_000); // fresh paper origin for the new run
    expect(b.latestMs).toBe(6_000);
  });

  it('tolerates backward jitter (≤5 s) without re-pinning', () => {
    const a = advanceSweepClock(null, [
      { tMs: 100_000, value: 1 },
      { tMs: 110_000, value: 1 },
    ])!;
    const b = advanceSweepClock(a, [
      { tMs: 100_000, value: 1 },
      { tMs: 106_000, value: 1 },
    ])!; // 4 s back — jitter, not a restart
    expect(b.epochMs).toBe(100_000);
    expect(b.latestMs).toBe(106_000);
  });

  it('is idempotent for repeated draws of the same array (rAF re-entry)', () => {
    const s = slide(2_000);
    const a = advanceSweepClock(null, s)!;
    const b = advanceSweepClock(a, s)!;
    expect(b).toEqual(a);
  });
});

describe('downsampleSamples (draw-budget guard)', () => {
  const mk = (n: number): StripSample[] =>
    Array.from({ length: n }, (_, i) => ({ tMs: i * 1000, value: i }));

  it('returns the input untouched at or under budget', () => {
    const s = mk(10);
    expect(downsampleSamples(s, 10)).toBe(s);
    expect(downsampleSamples(s, 50)).toBe(s);
  });
  it('decimates to exactly maxPoints, keeping first and newest', () => {
    const s = mk(100);
    const out = downsampleSamples(s, 10);
    expect(out).toHaveLength(10);
    expect(out[0]).toEqual(s[0]);
    expect(out[out.length - 1]).toEqual(s[99]);
    // evenly strided (monotone timestamps preserved)
    for (let i = 1; i < out.length; i++) expect(out[i].tMs).toBeGreaterThan(out[i - 1].tMs);
  });
  it('handles a 1-point budget and empty/non-positive budgets', () => {
    const s = mk(50);
    expect(downsampleSamples(s, 1)).toEqual([s[49]]);
    expect(downsampleSamples(s, 0)).toEqual([]);
    expect(downsampleSamples([], 10)).toEqual([]);
  });
});

describe('selectWindowSamples', () => {
  const s: StripSample[] = [
    { tMs: 1_000, value: 1 },
    { tMs: 5_000, value: 2 },
    { tMs: 10_000, value: 3 },
    { tMs: 10_500, value: 4 },
  ];
  it('keeps only the latest lap window (left-exclusive, right-inclusive)', () => {
    expect(selectWindowSamples(s, 10_500, 5_500)).toEqual([
      { tMs: 10_000, value: 3 },
      { tMs: 10_500, value: 4 },
    ]);
  });
  it('is empty on bad windows', () => {
    expect(selectWindowSamples(s, 10_500, 0)).toEqual([]);
  });
});

describe('isRedlineExceeded', () => {
  const limits = { warnHigh: 90, redlineHigh: 100, redlineLow: 5 };
  it('flags breaches on either side only', () => {
    expect(isRedlineExceeded(100.5, limits)).toBe(true);
    expect(isRedlineExceeded(4.9, limits)).toBe(true);
    expect(isRedlineExceeded(95, limits)).toBe(false); // warn zone, not redline
    expect(isRedlineExceeded(5, limits)).toBe(false); // exactly at redline = ok
  });
  it('is false for missing values / limits', () => {
    expect(isRedlineExceeded(undefined, limits)).toBe(false);
    expect(isRedlineExceeded(500, undefined)).toBe(false);
    expect(isRedlineExceeded(Number.NaN, limits)).toBe(false);
  });
});

describe('wrapTimeToX — D-48 head-advance discriminator', () => {
  const epoch = 1_700_000_000_000;
  const windowMs = 60_000;
  const plotW = 300;

  it('advances monotonically with advancing sample time (until wrap)', () => {
    const xs = [0, 1_000, 2_000, 3_000].map((dt) =>
      wrapTimeToX(epoch + 10_000 + dt, epoch, windowMs, plotW),
    );
    expect(xs[1]).toBeGreaterThan(xs[0]);
    expect(xs[2]).toBeGreaterThan(xs[1]);
    expect(xs[3]).toBeGreaterThan(xs[2]);
  });

  it('a pinned latest timestamp maps to the identical head x every frame', () => {
    const a = wrapTimeToX(epoch + 10_000, epoch, windowMs, plotW);
    expect(wrapTimeToX(epoch + 10_000, epoch, windowMs, plotW)).toBe(a);
    // the frozen-vs-live discrimination the browser pixel hashes could not
    // make: an advancing clock moves the head, so byte-identical canvases
    // imply a pinned clock, never a live one.
    expect(wrapTimeToX(epoch + 11_000, epoch, windowMs, plotW)).not.toBe(a);
  });
});
