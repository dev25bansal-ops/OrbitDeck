/**
 * K3-10 (audit 2026-09-30, shard K3) — equivalence pins for the extracted
 * wrap-break decision `shouldLiftPen`.
 *
 * The deployed threshold was a pixel comparison `|x - prevX| > plotW * 0.5`
 * where `x = plotX + wrapTimeToX(tMs, epochMs, windowMs, plotW)`. Since
 * wrapTimeToX maps (tMs - epochMs) mod windowMs into [0, plotW], the pixel
 * expression reduces to `|offset(curr) - offset(prev)| > windowMs / 2` and the
 * plot width cancels — a "narrow plot" can never cause the break; the real
 * trigger is a sample-to-sample advance greater than half the window.
 *
 * Reachability, measured while writing this spec (recorded LATENT in the fleet
 * ledger): the twin appends at a hard-coded 1 Hz one sample per frame
 * (trendRecorder.ts:12, state/trendRecorder.ts:192), so dt = 1000 ms. Every
 * production window is 60 s or more (StackedStripPanel DEFAULT_WINDOW_S = 60 at
 * :32, TrendRecorder WINDOWS 60/300/900/1800 at :70-73). 1000 > 60000/2 is
 * false, so no shipped configuration produces the disconnected-dots symptom.
 * shouldLiftPen therefore ships as the articulation of the row's own intended
 * derivation, with its behaviour-preserving equivalence pinned.
 */
import { describe, expect, it } from 'vitest';
import { shouldLiftPen } from './stripChartWrapBreak';
import { wrapTimeToX } from './stripMath';

/** Re-implementation of the PRE-FIX pixel decision, used only as the reference
 *  oracle: on the pre-fix StripChart.tsx the exporter under test does not
 *  exist, which is exactly what makes this suite red against the old bytes. */
function oldDecision(prevT: number, currT: number, epoch: number, W: number, P: number): boolean {
  const x1 = wrapTimeToX(prevT, epoch, W, P);
  const x2 = wrapTimeToX(currT, epoch, W, P);
  return Math.abs(x2 - x1) > P * 0.5;
}

describe('shouldLiftPen — must be EXACTLY equivalent to the old pixel test', () => {
  const W_MS = 60_000;
  const cases: Array<[number, number, number, number]> = [];
  const offs = [0, 0.1, 0.25, 0.49, 0.5, 0.51, 0.75, 0.9, 0.95, 0.999];
  for (const at of offs)
    for (const bt of offs) for (const P of [400, 1200, 0.5]) cases.push([at, bt, 0, P]);
  for (const iter of cases) {
    const [a, b, epoch, P] = iter;
    const t1 = epoch + a * W_MS;
    const t2 = epoch + b * W_MS;
    it(`offset ${a} -> ${b}, plotW=${P}`, () => {
      expect(shouldLiftPen(t1, t2, epoch, W_MS, P)).toBe(oldDecision(t1, t2, epoch, W_MS, P));
    });
  }

  it('every sampled pair over a full cycle agrees with the old test', () => {
    for (let k = 0; k < 50; k++) {
      const t1 = k * 1337 % W_MS;
      const t2 = (k * 4099 + 2711) % W_MS;
      expect(shouldLiftPen(t1, t2, 0, W_MS, 640)).toBe(oldDecision(t1, t2, 0, W_MS, 640));
    }
  });

  it('a sample crossing the lap boundary lifts the pen; a steady advance does not', () => {
    // 57 s -> 60.5 s inside a 60 s window: the offset wraps 57 s -> 0.5 s, a big
    // backward jump, so the pen must lift (and the old pixel test agrees).
    expect(shouldLiftPen(57_000, 60_500, 0, W_MS, 640)).toBe(true);
    expect(oldDecision(57_000, 60_500, 0, W_MS, 640)).toBe(true);
    // 1 s -> 2 s inside the same window: no wrap, pen stays down.
    expect(shouldLiftPen(1_000, 2_000, 0, W_MS, 640)).toBe(false);
    expect(oldDecision(1_000, 2_000, 0, W_MS, 640)).toBe(false);
  });

  it('non-positive window or width → always false, matching the wrap guard', () => {
    expect(shouldLiftPen(10_000, 50_000, 0, 0, 640)).toBe(false);
    expect(shouldLiftPen(10_000, 50_000, 0, 60_000, 0)).toBe(false);
    expect(shouldLiftPen(10_000, 50_000, 0, -1000, 640)).toBe(false);
  });

  it('non-finite inputs reproduce the wrapTimeToX fallback, not a throw', () => {
    // wrapTimeToX returns 0 for a non-finite sample — 0 px offset from plotX.
    expect(() => shouldLiftPen(NaN, 10_000, 0, W_MS, 640)).not.toThrow();
    expect(shouldLiftPen(NaN, 10_000, 0, W_MS, 640)).toBe(oldDecision(NaN, 10_000, 0, W_MS, 640));
    expect(shouldLiftPen(10_000, NaN, 0, W_MS, 640)).toBe(oldDecision(10_000, NaN, 0, W_MS, 640));
    expect(shouldLiftPen(NaN, NaN, 0, W_MS, 640)).toBe(false);
  });

  it('production cadence (1 Hz) can never lift the pen for any shipped window', () => {
    for (const W of [60, 300, 900, 1800]) {
      expect(shouldLiftPen(1_000_000 - 1_000, 1_000_000, 0, W * 1_000, 640)).toBe(false);
    }
  });
});