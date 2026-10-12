/**
 * W59 — annotationPointY unit tests.
 *
 * `annotationPointY` is the pure adapter the instructor-annotation overlay uses
 * to place a marker for a telemetry value, and the seam that keeps
 * `StripAnnotationLayer.tsx` exporting only components (Vite's Fast Refresh
 * refuses to hot-patch a module with non-component exports, so a one-line pure
 * function living in the `.tsx` was full-reloading the strip-chart chunk).
 *
 * It had no test of its own: `StripAnnotationLayer.test.tsx` exercised it only
 * incidentally, and only for values inside the lane. What matters to an operator
 * — that a marker sits exactly where the canvas drew the trace — is decided
 * entirely by this function's edge behaviour, which is where the canvas math is
 * sharpest: a degenerate range, a zero-height lane, and a non-finite reading.
 *
 * Contract pinned here: it must stay EXACTLY StripChart's `sampleToY`, because
 * StripChart paints the trace and this places the marker. A divergence between
 * the two is a marker floating off the line it annotates.
 */
import { describe, expect, it } from 'vitest';
import { annotationPointY } from './annotationPointY';
import { sampleToY } from './stripMath';

describe('annotationPointY — matches the canvas mapping exactly', () => {
  it('agrees with sampleToY across the range, including the clamped edges', () => {
    for (const [min, max] of [
      [0, 100],
      [-50, 50],
      [400, 700],
    ] as const) {
      for (const value of [min, min + 1, (min + max) / 2, max - 1, max]) {
        expect(annotationPointY(value, max, min, 120)).toBe(sampleToY(value, { min, max }, 120));
      }
    }
  });

  it('maps rangeMax to the top and rangeMin to the bottom of the lane', () => {
    expect(annotationPointY(700, 700, 400, 96)).toBe(0);
    expect(annotationPointY(400, 700, 400, 96)).toBe(96);
  });

  it('interpolates linearly through the lane', () => {
    // Mid-range value must land at exactly half the lane height.
    expect(annotationPointY(550, 700, 400, 96)).toBe(48);
  });

  it('clamps an out-of-range value to the lane edge, not beyond it', () => {
    // An excursion past the redline is still a real reading; its marker belongs
    // pinned to the edge it ran off, not drawn off-plot where nothing is visible.
    expect(annotationPointY(1_000, 700, 400, 96)).toBe(0);
    expect(annotationPointY(-50, 700, 400, 96)).toBe(96);
  });
});

describe('annotationPointY — degenerate geometry never yields a bad coordinate', () => {
  // A NaN y would place the marker at an undefined position: canvas silently
  // drops the vertex, so the annotation vanishes with no error anywhere.
  it('returns NaN for a non-finite reading (the "no reading here" signal)', () => {
    expect(annotationPointY(Number.NaN, 700, 400, 96)).toBeNaN();
    expect(annotationPointY(Number.POSITIVE_INFINITY, 700, 400, 96)).toBeNaN();
    expect(annotationPointY(Number.NEGATIVE_INFINITY, 700, 400, 96)).toBeNaN();
  });

  it('centres the marker for a degenerate (zero-span or inverted) range', () => {
    // A channel whose min === max is a flat channel, not a broken one: the
    // marker belongs in the middle of the lane rather than at some huge y.
    expect(annotationPointY(550, 550, 550, 96)).toBe(48);
    expect(annotationPointY(550, 400, 700, 96)).toBe(48); // inverted range
  });

  it('collapses to the lane height for a zero-height lane rather than dividing by zero', () => {
    // The y is a linear function of plotH with no division by it, so a collapsed
    // lane yields y = 0 — not NaN, not Infinity.
    expect(annotationPointY(550, 700, 400, 0)).toBe(0);
    expect(annotationPointY(700, 700, 400, 0)).toBe(0);
    expect(annotationPointY(400, 700, 400, 0)).toBe(0);
  });

  it('a negative lane height stays finite (no Infinity from a bad plot box)', () => {
    const y = annotationPointY(550, 700, 400, -10);
    expect(Number.isFinite(y)).toBe(true);
  });

  it('handles a reversed (max < min) range without producing Infinity', () => {
    const y = annotationPointY(1, 0, 100, 96);
    expect(Number.isFinite(y)).toBe(true);
  });
});