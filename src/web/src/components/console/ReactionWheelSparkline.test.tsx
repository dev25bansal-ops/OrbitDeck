/**
 * ReactionWheelSparkline — the Y-domain contract for the lazy-chart FALLBACK.
 *
 * WHY THIS SUITE EXISTS. The sparkline is the React.lazy Suspense fallback for
 * ReactionWheelChart: it is the strip an operator sees while the recharts chunk
 * streams in, and it renders the SAME rolling window the real chart will show.
 * The real chart declares `<YAxis domain={[0, 1.2]}>` with NO
 * `allowDataOverflow` — recharts 3.10.1 defaults `allowDataOverflow=false`, so
 * recharts EXTENDS the domain to fit any sample above 1.2 A (the RW-2 fault
 * ramp peaks near 3 A). The sparkline, by contrast, hardcoded
 * `maxAmps = 1.2` with a `Math.min(1, v / maxAmps)` clamp: every sample ≥ 1.2 A
 * clamped to the top of the strip. So on a cold-load while RW-2 ramps above 1.2 A,
 * the fallback drew RW-2 flat-capped at the 1.2 A ceiling — understating the
 * fault ~2.5× — while its OWN annotation (rw2Latest.toFixed(2)) printed the true
 * "2.97A": the label contradicted its own line, and a moment later the recharts
 * chunk landed and the line "jumped" up to ~3 A.
 *
 * THE FIX: the sparkline's ceiling is now `max(1.2, peak-of-window)` across all
 * three channels (they share the chart's single Y axis), mirroring the chart's
 * auto-extend. Nominal data below 1.2 A still draws on the 1.2 A baseline (no
 * over-scale to a low peak).
 *
 * RED-on-revert: reverting `maxAmps` to the fixed 1.2 clamp makes a 2.97 A sample
 * and a 1.2 A sample both clamp to the top (identical y) — the flat-cap — and the
 * "not flat-capped" assertion below fails. Executed assertions on the real SVG,
 * no source scans.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { ChartPoint } from './ReactionWheelChart';
import { ReactionWheelSparkline } from './ReactionWheelSparkline';

afterEach(cleanup);

/** One sample: RW-1/RW-3 held at a constant 0.4 A (below the 1.2 A baseline),
 *  RW-2 the value under test. */
const pt = (i: number, rw2: number): ChartPoint => ({
  time: `t${i}`,
  rw1_amps: 0.4,
  rw2_amps: rw2,
  rw3_amps: 0.4,
});

/**
 * The y-coordinates of the RW-2 (fault) line, parsed from its SVG path `d`
 * attribute (`M x,y L x,y …`, values `.toFixed(1)`). The stroke #dc2626 is
 * unambiguous — it is the only red series (RW-1 #059669, RW-3 #0284c7).
 */
function rw2Ys(container: HTMLElement): number[] {
  const path = container.querySelector('path[stroke="#dc2626"]') as SVGPathElement | null;
  if (!path) throw new Error('RW-2 fault line path not found in the sparkline');
  const ys: number[] = [];
  const re = /[ML](\d+(?:\.\d+)?),(\d+(?:\.\d+)?)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(path.getAttribute('d') ?? '')) !== null) {
    ys.push(Number(m[2]));
  }
  return ys;
}

describe('ReactionWheelSparkline — the fallback domain auto-extends like the real chart', () => {
  it('does not flat-cap an RW-2 ramp that peaks above the 1.2 A baseline', () => {
    // The verified ramp shape: 0.38 A start, through 1.2 A, peaking at 2.97 A
    // (0.38 + (0.085 − 0.011) × 35). The peak and the 1.2 A sample must map to
    // DIFFERENT screen positions — the whole point of the auto-extend.
    const { container } = render(
      <ReactionWheelSparkline history={[pt(0, 0.38), pt(1, 1.2), pt(2, 2.97)]} />,
    );
    const ys = rw2Ys(container);
    expect(ys).toHaveLength(3);
    // RED-on-revert: with the fixed 1.2 A clamp, BOTH the 1.2 A and 2.97 A
    // samples clamp to the top (y === 4), so the ramp ran flat along the
    // ceiling — understating the fault ~2.5×.
    expect(ys[2], 'the 2.97 A sample must not be pegged at the same ceiling as 1.2 A').not.toBe(ys[1]);
    // The peak sits at the top of the strip (smallest y); the 1.2 A sample is BELOW it.
    expect(ys[2]).toBeLessThan(ys[1]);
    // And the 1.2 A sample is no longer itself pegged at the ceiling.
    expect(ys[1]).toBeGreaterThan(4);
  });

  it('still prints the TRUE RW-2 value in the annotation while the line auto-scales', () => {
    // The defect's sharpest symptom was the label contradicting the line: a
    // flat-capped line with a "2.97A" caption. The annotation must keep showing
    // the real latest value even now that the domain grows.
    render(<ReactionWheelSparkline history={[pt(0, 0.38), pt(1, 1.2), pt(2, 2.97)]} />);
    expect(screen.getByText('RW-2 2.97A')).toBeTruthy();
  });

  it('keeps the 1.2 A baseline for data that stays below it (no over-scale to a low peak)', () => {
    // The guard against over-correcting: a nominal 0.4 A line must NOT be
    // stretched to fill the strip as if 0.4 A were the ceiling. It draws on the
    // fixed 1.2 A baseline, sitting in the lower-middle of the strip.
    const { container } = render(
      <ReactionWheelSparkline history={[pt(0, 0.4), pt(1, 0.4)]} />,
    );
    const ys = rw2Ys(container);
    expect(ys).toHaveLength(2);
    // Not pegged at the top (which a data-peak-scaled domain of 0.4 A would do).
    expect(ys[0]).toBeGreaterThan(4);
    // 0.4 A on a [0, 1.2] scale: y = 120 − 4 − (0.4 / 1.2) × (120 − 8) ≈ 78.7.
    expect(ys[0]).toBeCloseTo(78.7, 0);
  });

  it('does not let a non-finite sample inflate the domain', () => {
    // A NaN on any channel must be ignored when sizing the domain (the reduce
    // skips non-finite values), not blow the ceiling to Infinity and collapse
    // the whole line to the bottom.
    const { container } = render(
      <ReactionWheelSparkline history={[pt(0, 0.4), { ...pt(1, 2.0), rw1_amps: Number.NaN }]} />,
    );
    const ys = rw2Ys(container);
    // The finite 2.0 A RW-2 sample still sizes the domain (not clamped at 1.2),
    // and every emitted y stays finite.
    for (const y of ys) expect(Number.isFinite(y)).toBe(true);
    expect(ys[1]).toBeLessThan(ys[0]);
  });
});
