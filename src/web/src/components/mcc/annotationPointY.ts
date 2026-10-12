/**
 * W59 — the annotation Y mapping extracted out of StripAnnotationLayer.tsx.
 *
 * WHY THIS FILE EXISTS: `annotationPointY` is a one-line PURE adapter over
 * `sampleToY` (from `stripMath.ts`, already a `.ts` leaf). It contains no React
 * and no JSX, so exporting it from the layer's `.tsx` only served to trip
 * `react/only-export-components` — and that rule is not cosmetic: Vite's Fast
 * Refresh refuses to hot-patch a module with non-component exports, so every
 * edit to the overlay's markup was forcing a full reload of the strip-chart
 * chunk.
 *
 * It is re-exported from StripAnnotationLayer.tsx because three suites reach
 * for it purely as a pure-arithmetic probe — `StripAnnotationLayer.test.tsx`
 * (the NEW-PADL-1 interior-point pins), `tests/unit/stripChartMotion.test.tsx`
 * (via a dynamic import of the layer module), and the layer's own consumers.
 * All three keep their existing import paths.
 *
 * The body is the original function verbatim; the parameter list, the NaN
 * behaviour inherited from `sampleToY`, and the return shape are unchanged.
 */
import { sampleToY } from './stripMath';

/** Y position (CSS px, top-down) for a value inside a plot of `plotH`
 *  px, matching StripChart's own sampleToY mapping. */
export function annotationPointY(
  value: number,
  rangeMax: number,
  rangeMin: number,
  plotH: number
): number {
  return sampleToY(value, { max: rangeMax, min: rangeMin }, plotH);
}