/**
 * M08 stripMath — pure scaling / limit-band / sweep helpers for the MCC
 * engineering strip charts (sweeping ECG style).
 *
 * Everything here is DOM-free and canvas-free: pure functions over numbers
 * and plain sample arrays, unit-tested in stripMath.test.ts and consumed by
 * StripChart.tsx / StackedStripPanel.tsx. Keeping the math out of the render
 * loop makes the sweep geometry deterministic and reviewable.
 */

/** One telemetry point on a strip channel (wall-clock ms + engineering value). */
export interface StripSample {
  tMs: number;
  value: number;
}

/** Plot value domain (y axis). */
export interface StripRange {
  min: number;
  max: number;
}

/** Flight-rule limits. Bands are derived: warn..redline = caution (amber),
 *  beyond redline = critical (red). Any subset may be omitted. */
export interface StripLimits {
  warnLow?: number;
  warnHigh?: number;
  redlineLow?: number;
  redlineHigh?: number;
}

/**
 * Linear map from a timestamp to an x pixel inside a static window:
 * `windowStartMs` -> 0 and `windowStartMs + windowMs` -> `widthPx`.
 * Values outside the window project outside [0, widthPx] (no clamping —
 * callers window-filter first via {@link selectWindowSamples}).
 */
export function timeToX(
  tMs: number,
  windowStartMs: number,
  windowMs: number,
  widthPx: number,
): number {
  if (!(windowMs > 0) || !Number.isFinite(tMs)) return 0;
  return ((tMs - windowStartMs) / windowMs) * widthPx;
}

/**
 * Like {@link timeToX} but wraps into [0, widthPx): the position of a
 * timestamp on the sweeping strip paper relative to a fixed epoch. This is
 * what produces the classic MCC sweep — the trace advances left→right and
 * re-enters at the left edge after a full lap.
 */
export function wrapTimeToX(
  tMs: number,
  epochMs: number,
  windowMs: number,
  widthPx: number,
): number {
  if (!(windowMs > 0) || !(widthPx > 0) || !Number.isFinite(tMs)) return 0;
  const offset = (((tMs - epochMs) % windowMs) + windowMs) % windowMs;
  return (offset / windowMs) * widthPx;
}

/**
 * Map an engineering value to a y pixel: `range.min` -> `heightPx` (bottom),
 * `range.max` -> 0 (top). Out-of-range values are clamped to the plot when
 * `clamp` is true (default); with clamp=false they project beyond the plot
 * (useful for hit-testing / annotations). Non-finite values land mid-plot.
 */
export function sampleToY(
  value: number,
  range: StripRange,
  heightPx: number,
  clamp = true,
): number {
  const span = range.max - range.min;
  if (!(span > 0) || !Number.isFinite(value)) return heightPx / 2;
  let v = value;
  if (clamp) {
    if (v < range.min) v = range.min;
    if (v > range.max) v = range.max;
  }
  return (1 - (v - range.min) / span) * heightPx;
}

/** A full-width shaded rectangle inside the plot, tagged by severity. */
export interface BandRect {
  kind: 'caution' | 'critical';
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Derive the shaded limit-band rectangles for a plot.
 *
 * Upper side: critical = redlineHigh..range.max; caution = warnHigh..redlineHigh
 * (or warnHigh..range.max when no redline is defined). Lower side mirrors.
 * Degenerate/contradictory bands (e.g. warnHigh >= redlineHigh, or a limit at
 * or beyond the range edge) collapse to zero height and are dropped.
 */
export function limitBandRects(
  limits: StripLimits,
  range: StripRange,
  widthPx: number,
  heightPx: number,
): BandRect[] {
  const rects: BandRect[] = [];
  const push = (kind: BandRect['kind'], lo: number, hi: number): void => {
    const top = sampleToY(hi, range, heightPx);
    const bottom = sampleToY(lo, range, heightPx);
    const h = bottom - top;
    if (h > 0 && widthPx > 0) rects.push({ kind, x: 0, y: top, w: widthPx, h });
  };
  const { warnLow, warnHigh, redlineLow, redlineHigh } = limits;

  if (redlineHigh != null) {
    push('critical', redlineHigh, range.max);
    if (warnHigh != null && warnHigh < redlineHigh) push('caution', warnHigh, redlineHigh);
  } else if (warnHigh != null) {
    push('caution', warnHigh, range.max);
  }

  if (redlineLow != null) {
    push('critical', range.min, redlineLow);
    if (warnLow != null && warnLow > redlineLow) push('caution', redlineLow, warnLow);
  } else if (warnLow != null) {
    push('caution', range.min, warnLow);
  }

  return rects;
}

/**
 * Advance a wrap-around write cursor (ring index or sweep column) by
 * `advance` steps within [0, capacity). Handles negative advances and
 * non-finite inputs safely; capacity <= 0 pins to 0.
 */
export function nextSweepCursor(
  current: number,
  advance: number,
  capacity: number,
): number {
  if (!(capacity > 0)) return 0;
  const c = Number.isFinite(current) ? current : 0;
  const a = Number.isFinite(advance) ? advance : 0;
  return (((c + a) % capacity) + capacity) % capacity;
}

/** One contiguous x-range of the erase gap ahead of the write head. */
export interface GapSegment {
  x: number;
  w: number;
}

/**
 * The erase gap AHEAD of the write head — [headX, headX + gapPx) — split into
 * at most two segments when it wraps past the right edge. This is what gives
 * the sweep its "eraser travels ahead of the pen" look.
 */
export function sweepGapSegments(
  headX: number,
  gapPx: number,
  widthPx: number,
): GapSegment[] {
  if (!(gapPx > 0) || !(widthPx > 0)) return [];
  const head = (((headX % widthPx) + widthPx) % widthPx);
  const rest = widthPx - head;
  if (gapPx <= rest) return [{ x: head, w: gapPx }];
  return [{ x: head, w: rest }, { x: 0, w: gapPx - rest }];
}

/**
 * Downsample guard for canvas strips: never draw more points than there are
 * columns. When `samples.length > maxPoints`, keep evenly-strided points
 * (first and newest always retained). Input at or under budget is returned
 * unchanged (same reference). Assumes samples are chronological.
 */
export function downsampleSamples(
  samples: StripSample[],
  maxPoints: number,
): StripSample[] {
  if (!(maxPoints > 0) || !Number.isFinite(maxPoints)) return [];
  if (samples.length <= maxPoints) return samples;
  if (maxPoints === 1) return [samples[samples.length - 1]];
  const out: StripSample[] = [];
  const stride = (samples.length - 1) / (maxPoints - 1);
  for (let i = 0; i < maxPoints; i++) {
    out.push(samples[Math.round(i * stride)]);
  }
  out[out.length - 1] = samples[samples.length - 1]; // newest is sacred
  return out;
}

/**
 * Samples inside the rolling window (rightEdgeMs - windowMs, rightEdgeMs].
 * Keeps the sweep drawing only the latest lap of the strip.
 */
export function selectWindowSamples(
  samples: StripSample[],
  rightEdgeMs: number,
  windowMs: number,
): StripSample[] {
  if (!(windowMs > 0) || !Number.isFinite(rightEdgeMs)) return [];
  const start = rightEdgeMs - windowMs;
  return samples.filter((s) => s.tMs > start && s.tMs <= rightEdgeMs);
}

/** True when `value` breaches a redline (drives the digital-readout flash). */
export function isRedlineExceeded(
  value: number | undefined | null,
  limits?: StripLimits,
): boolean {
  if (value == null || !Number.isFinite(value) || !limits) return false;
  if (limits.redlineHigh != null && value > limits.redlineHigh) return true;
  if (limits.redlineLow != null && value < limits.redlineLow) return true;
  return false;
}
