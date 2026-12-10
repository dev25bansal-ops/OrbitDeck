/**
 * Wave 54 (MCC audit, advanced #2): instructor annotation overlays for the
 * strip charts. A SIBLING SVG layer mounted over the canvas — the canvas
 * component contract is untouched (StripChart knows nothing about it).
 *
 * Pure mapping (`annotationPointY`) is exported as a DOM-free function so a
 * spec can pin it without rendering, and pointer-driven creation surfaces as
 * an `onAdd` callback so the parent decides where annotations live.
 *
 * HONESTY (K3-64, amended with NEW-PADL-1 / NEW-SAL-2 / NEW-SAL-4):
 * `StripAnnotationLayer.test.tsx` pins `annotationPointY` and the click →
 * (tMs, value) mapping. That is arithmetic and geometry-of-attributes only. It
 * does NOT prove the mapping is correct against the canvas, because three
 * assumptions are still held by convention, not by code: the host strip covers
 * `windowMs`; the time domain is an OFFSET in [-window, 0] rather than an epoch
 * timestamp; and the overlay is positioned over the canvas's content box
 * (`absolute inset-0` resolves against the containing block's PADDING box, so a
 * padded wrapper shifts every marker and every hit rect together). Nothing in
 * this file enforces any of that. The component is also mounted nowhere in the
 * app and has never been exercised in a browser.
 *
 * NEW-SAL-3 (a11y shape — DECIDED, deliberately NOT implemented here): the root
 * is `aria-hidden` and the hit <rect> has `onClick` and no `role`/`tabIndex`/key
 * handler, so click-to-annotate is pointer-only. That is not an oversight to
 * patch by making the rect focusable: the rect is `fill="transparent"`, so a
 * `role="button"` + `tabIndex` would be an announced control with no visible
 * focus location, one tab stop per lane, and an `aria-label` whose number is set
 * by the three assumptions above. `aria-hidden` is load-bearing — StripChart's
 * canvas already carries `role="img"` + a label, and this layer is a visual
 * duplicate of it. The accessible shape is the PARENT'S: one real button per
 * strip that calls this same `onAdd(stripId, tMs, value)`, plus an accessible
 * list with remove affordances (the layer has no delete path and, with
 * `pointer-events-none` on the root, never can). The spec pins the invariant
 * instead: no role-bearing or focusable descendant inside an `aria-hidden` root.
 *
 * NEW-SAL-5 (coordinate box — ONE, the canvas CONTENT box): every number here —
 * `x={PAD_L}`, `width={widthPx - PAD_L - PAD_R}`, `height={laneHeight}`, the
 * marker `y` — is expressed in the canvas content box, which is the box
 * StripChart measures (`canvas.clientWidth`/`clientHeight`) and whose gutter it
 * mirrors (PAD_L 34, plotW cssW-34-2). The SVG element's own box used to come
 * from a SECOND box: `absolute inset-0` + `h-full w-full` resolve against the
 * containing block's PADDING box. They are now derived from the same props as
 * the geometry, so this file has one coordinate system and the leftover host
 * obligation is a single pure translation rather than an ambiguous mixture.
 * StripChart supplies a positioned wrapper with zero padding and zero border
 * around the canvas itself; its outer padded wrapper is not positioned.
 * `plotTopPx` can carry a vertical inset; there is no
 * horizontal counterpart, so a padded wrapper misplaces every marker and every
 * hit rect by that pad-left for a reason no test here can see (jsdom does no
 * layout). Fixing it properly is a StripChart change, not a change to this file.
 */
import React from 'react';
// W59: `sampleToY` was only reached through `annotationPointY`, which now lives
// in `annotationPointY.ts`; this component renders the layer and never maps a
// value itself, so the import goes with it.

/**
 * AUDIT HIGH-6: this overlay had drifted from the canvas it annotates. It
 * hard-coded 24 / width−26 while StripChart.tsx paints its plot at
 * PAD_L = 34 with plotW = cssW − PAD_L − PAD_R (PAD_R = 2), so every marker
 * and every click-to-annotate landed ~10 px left of the value it labels.
 * These mirror StripChart's own constants — keep them in lockstep.
 */
const PAD_L = 34;
const PAD_R = 2;

/**
 * The strip window this layer assumes when mapping a click to a time. The
 * canvas owns the real window; a host whose strip is not 120 s wide must pass
 * `windowMs`, or every annotation is wrong by (realWindow / 120 s).
 */
const DEFAULT_WINDOW_MS = 120_000;

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));

export interface StripAnnotation {
  /**
   * WAVE-3: stable identity for React keys. Without it the layer had to key on
   * the array index, which breaks as soon as the list is filtered.
   */
  id?: string;
  tMs: number;
  value: number;
  label: string;
}

export interface AnnotationStripSpec {
  id: string;
  rangeMax: number;
  rangeMin: number;
  color: string;
}

/**
 * W59: `annotationPointY` moved to the sibling `annotationPointY.ts` so this
 * component module exports only components and keeps a working Fast Refresh
 * path. Re-exported here because `StripAnnotationLayer.test.tsx` and
 * `tests/unit/stripChartMotion.test.tsx` both import it (directly, and via a
 * dynamic import of this module) purely to pin the canvas mapping arithmetic.
 *
 * NOTE for the next reader of `StripAnnotationLayer.test.tsx`: that suite also
 * imports `./StripChart.tsx?raw` and asserts on the STRIP CHART's markup
 * (`<canvas …/>` classes, the `wrapRef` card div, role/aria-label), not on
 * anything in this file. This split cannot invalidate those string assertions.
 */
import { annotationPointY } from './annotationPointY';

interface StripAnnotationLayerProps {
  strips: ReadonlyArray<AnnotationStripSpec>;
  annotations: ReadonlyArray<{ stripId: string; ann: StripAnnotation }>;
  plotTopPx?: number;
  /** Height of the canvas CONTENT box the lanes tile (NEW-SAL-5: the same box
   *  StripChart measures as `canvas.clientHeight`). Not a CSS size for this
   *  element's ancestor — see the header's coordinate-box note. */
  plotHeightPx: number;
  /** Width of the canvas CONTENT box (StripChart's `canvas.clientWidth`).
   *  This, not an ancestor's padding box, is the only coordinate system this
   *  layer draws or measures in. */
  widthPx: number;
  /** Time span the strip covers, in ms. See DEFAULT_WINDOW_MS — the overlay
   *  cannot read the canvas's own window, so a host that is not 120 s must say
   *  so or the click→time mapping is silently scaled. */
  windowMs?: number;
  /** Optional callback — when provided the layer is interactive (click to
   *  place an annotation); when omitted it renders read-only. */
  onAdd?: (stripId: string, tMs: number, value: number) => void;
}

export const StripAnnotationLayer: React.FC<StripAnnotationLayerProps> = ({
  strips,
  annotations,
  plotTopPx = 0,
  plotHeightPx,
  widthPx,
  windowMs = DEFAULT_WINDOW_MS,
  onAdd,
}) => {
  // K3-12: every strip shared ONE hit rect at plotTopPx with the full
  // plotHeightPx. With two or more strips the rectangles overlapped exactly
  // and the last one painted on top swallowed every click — an operator
  // annotating the lower strip silently wrote the annotation to the top one,
  // and the lower strip's markers were likewise stacked on the top strip's
  // lane. Each strip now owns a lane: plotHeightPx split evenly over
  // `strips`, so rect i covers only its own lane and a click can only reach
  // the strip drawn under it. With a single strip laneHeight === plotHeightPx
  // and lane offset 0, so the previous layout is bit-for-bit unchanged.
  const laneHeight = plotHeightPx / Math.max(1, strips.length);

  const handleClick = (
    e: React.MouseEvent<SVGElement>,
    spec: AnnotationStripSpec,
  ): void => {
    if (!onAdd) return;
    // NEW-PADL-1: `currentTarget` is the hit <rect>, which is itself drawn at
    // x={PAD_L}, so its bounding left ALREADY includes the gutter. Subtracting
    // PAD_L a second time moved every annotation one full gutter to the left of
    // the pointer — 10.25 s of the 120 s window at the 434 px width pinned by
    // the spec, ~5.6 s at 760 px — and clamped the first 34 px of the plot onto
    // the left edge, so the click and the annotation were never the same point.
    const rect = e.currentTarget.getBoundingClientRect();
    // NEW-SAL-4 (a cold review of the fix above): both halves of every ratio
    // now come from the SAME painted box. A DOM-measured numerator over a
    // prop-derived denominator is only correct while the svg renders at exactly
    // `widthPx`; under page zoom, an ancestor transform, or a stale prop the two
    // scale apart, the error grows toward the right and bottom, and the clamps
    // below would hide it. The rect's own height is the lane the user clicked,
    // which is why the `laneH` parameter is gone rather than merely unused.
    if (!(rect.width > 0) || !(rect.height > 0)) return;
    const frac = clamp01((e.clientX - rect.left) / rect.width);
    // K3-63: the window is the last 120 s, so the range must be [-120 s, 0].
    // The pre-fix offset was -110_000, which made frac === 1 land 10 s in
    // the FUTURE — a click at the right edge (now) filed an annotation for a
    // time the strip has not reached yet, contradicting the comment beside it.
    const tMs = Math.round(frac * windowMs - windowMs);
    // NEW-SAL-2: the value used to be derived from the HORIZONTAL fraction
    // (`spec.rangeMin + (1 - frac) * (rangeMax - rangeMin)`), so a click could
    // only ever land on a diagonal and the vertical position the operator aimed
    // at was discarded entirely. Values now map from Y the same way
    // annotationPointY maps a marker: the top of the lane is rangeMax, the
    // bottom is rangeMin.
    const yFrac = clamp01((e.clientY - rect.top) / rect.height);
    const value = spec.rangeMax - yFrac * (spec.rangeMax - spec.rangeMin);
    onAdd(spec.id, tMs, value);
  };

  return (
    <svg
      // NEW-SAL-5: `absolute inset-0 h-full w-full` made this element's drawing
      // box the containing block's PADDING box while every rect, circle, line
      // and text inside it was laid out in prop pixels. One coordinate box now:
      // the SVG viewport is the canvas content box, from the same props as the
      // geometry. Anchored at the containing block's origin, which the host must
      // place at the canvas's content box with a zero-padding, zero-border
      // positioned wrapper — see the header.
      className="pointer-events-none absolute left-0 top-0"
      width={widthPx}
      height={plotTopPx + plotHeightPx}
      // NEW-SAL-3: `aria-hidden` is deliberate (this layer duplicates a canvas
      // that already carries role="img" + a label) and it is what forces the
      // creation control to live in the parent. The spec pins the invariant that
      // no role-bearing or focusable descendant may appear under this root;
      // making the rect focusable without un-hiding it goes red.
      aria-hidden
      data-testid="strip-annotation-layer"
    >
      {strips.map((spec, lane) => (
        <g key={spec.id}>
          {/* K3-12: the marker for strip `lane` is drawn inside that strip's own lane. */}
          {annotations
            .filter((a) => a.stripId === spec.id)
            .map(({ ann }) => {
              const y =
                plotTopPx +
                lane * laneHeight +
                annotationPointY(ann.value, spec.rangeMax, spec.rangeMin, laneHeight);
              return (
                // WAVE-3: was `key={i}`. The list is FILTERED, so when an
                // annotation leaves the visible window every later index shifts
                // and React reuses the wrong <text> node — a stale `ann.label`
                // then renders against a moved leader line. Key on the identity
                // of the annotation instead.
                <g key={ann.id ?? `${spec.id}:${ann.tMs}:${ann.label}`}>
                  <line x1={PAD_L} y1={y} x2={widthPx - PAD_R} y2={y} stroke={spec.color} strokeWidth={1} strokeDasharray="4 3" />
                  <circle cx={PAD_L} cy={y} r={4} fill="var(--color-mcc-void)" stroke={spec.color} strokeWidth={2} />
                  <text
                    x={PAD_L + 10}
                    y={Math.max(y - 6, plotTopPx + lane * laneHeight + 13)}
                    className="fill-mcc-text stroke-mcc-void font-sans text-xs font-semibold"
                    strokeWidth={4}
                    strokeLinejoin="round"
                    paintOrder="stroke"
                  >
                    {ann.label}
                  </text>
                </g>
              );
            })}
          {onAdd && (
            <rect
              data-testid={`annotation-hit-${spec.id}`}
              x={PAD_L}
              // K3-12: this strip's slice of the plot, not the whole plot.
              y={plotTopPx + lane * laneHeight}
              width={Math.max(1, widthPx - PAD_L - PAD_R)}
              height={laneHeight}
              fill="transparent"
              className="pointer-events-auto cursor-crosshair"
              onClick={(e) => handleClick(e, spec)}
            />
          )}
        </g>
      ))}
    </svg>
  );
};