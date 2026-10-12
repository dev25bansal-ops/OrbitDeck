/**
 * W59 — the chart-recorder wrap-break decision extracted out of StripChart.tsx.
 *
 * WHY THIS FILE EXISTS: `shouldLiftPen` is a PURE predicate over two
 * timestamps plus the sweep geometry — no React, no JSX, no canvas, no DOM.
 * Exported from the component `.tsx` it was the sole reason that module failed
 * `react/only-export-components`, and the failure is not cosmetic: Vite's Fast
 * Refresh refuses to hot-patch any module with a non-component export, so the
 * entire strip-chart chunk was full-reloading on every edit.
 *
 * It is re-exported from StripChart.tsx because `stripChartLapBreak.test.ts` —
 * the colocated EQUIVALENCE spec that proves this predicate is exactly the old
 * pixel-space expression, including the guard semantics — imports it from
 * './StripChart'. That path stays valid; the spec does not need to know that the
 * arithmetic now lives next door.
 *
 * The body below is the original K3-10 implementation, comments included,
 * verbatim. Nothing about the decision changed.
 */

/**
 * K3-10: pure wrap-break decision in TIME terms, exported for the colocated
 * equivalence spec. The old expression `|x - prevX| > plotW * 0.5` with
 * x = plotX + wrapTimeToX(tMs, epoch, windowMs, plotW) reduces exactly to
 * `|offset(curr) - offset(prev)| > windowMs / 2` — the plot width cancels, so
 * a "narrow plot" can never cause the break; the true trigger is a
 * sample-to-sample advance of more than half the window. Both of
 * wrapTimeToX's guard semantics are reproduced: a non-positive window or
 * width maps every sample to the same x (delta 0, the pen never lifts), and
 * a non-finite sample maps to x = plotX, which is the null pipeline below.
 */
export function shouldLiftPen(
  prevTMs: number,
  currTMs: number,
  epochMs: number,
  windowMs: number,
  widthPx: number,
): boolean {
  if (!(windowMs > 0)) return false;
  if (!(widthPx > 0)) return false;
  const offset = (tMs: number): number | null =>
    Number.isFinite(tMs) && Number.isFinite(epochMs)
      ? (((tMs - epochMs) % windowMs) + windowMs) % windowMs
      : null;
  const a = offset(prevTMs);
  const b = offset(currTMs);
  if (a === null && b === null) return false;
  const pa = a === null ? 0 : a;
  const pb = b === null ? 0 : b;
  return Math.abs(pb - pa) > windowMs / 2;
}