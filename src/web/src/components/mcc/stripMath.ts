/**
 * M08 stripMath — pure scaling / limit-band / sweep helpers for the MCC
 * engineering strip charts (sweeping ECG style).
 *
 * Everything here is DOM-free and canvas-free: pure functions over numbers
 * and plain sample arrays, unit-tested in stripMath.test.ts and consumed by
 * StripChart.tsx / StackedStripPanel.tsx. Keeping the math out of the render
 * loop makes the sweep geometry deterministic and reviewable.
 */
import type { StripLimits, StripRange, StripSample } from '../../types/channels';

// StripRange / StripLimits / StripSample moved to types/channels.ts in the
// architecture pass (the channel catalog in data/ needs them too, and data/
// must not import from components/). Re-exported here so every historical
// `from './stripMath'` import site keeps compiling unchanged.
export type { StripLimits, StripRange, StripSample };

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
  if (!(windowMs > 0) || !(widthPx > 0)) return 0;
  // K3-09: a non-finite epoch makes the modulo NaN, and NaN survives the
  // wrap normalisation — the head and every trace vertex would land at NaN px.
  if (!Number.isFinite(tMs) || !Number.isFinite(epochMs)) return 0;
  const offset = (((tMs - epochMs) % windowMs) + windowMs) % windowMs;
  return (offset / windowMs) * widthPx;
}

/**
 * Map an engineering value to a y pixel: `range.min` -> `heightPx` (bottom),
 * `range.max` -> 0 (top). Out-of-range values are clamped to the plot when
 * `clamp` is true (default); with clamp=false they project beyond the plot
 * (useful for hit-testing / annotations).
 *
 * K3-45: a NON-FINITE value now returns NaN — the caller-visible "no reading
 * here" signal — instead of the previous mid-plot fallback, which was
 * pixel-identical to a genuine 50 %-of-range sample and so painted a dropped
 * telemetry frame as a real mid-scale excursion. Canvas trace loops get a
 * no-op vertex from NaN (the 2D spec ignores non-finite coordinates) rather
 * than a fabricated one. A degenerate/inverted RANGE is a different case and
 * still centres, because there is no meaningful y to report either way.
 */
export function sampleToY(
  value: number,
  range: StripRange,
  heightPx: number,
  clamp = true,
): number {
  if (!Number.isFinite(value)) return Number.NaN;
  const span = range.max - range.min;
  if (!(span > 0)) return heightPx / 2;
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
 *
 * K3-41: a limit strictly OUTSIDE the display range is dropped by an explicit
 * check, not left to the zero-height fallback. The zero-height test only
 * caught the cases where the clamp cancelled out; a warnLow above range.max
 * clamped to a full-height band and washed the whole plot caution. The check
 * is strict, so a limit exactly ON range.max still bands (it really does
 * describe the whole plotted range).
 */
export function limitBandRects(
  limits: StripLimits,
  range: StripRange,
  widthPx: number,
  heightPx: number,
): BandRect[] {
  const rects: BandRect[] = [];
  const push = (kind: BandRect['kind'], lo: number, hi: number): void => {
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return;
    if (lo < range.min || hi > range.max) return; // limit outside the plot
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
 *
 * NIT-13: the gap is clamped to the plot width, so on very narrow plots a
 * large GAP_PX can never emit segments whose total width exceeds the paper
 * (which would paint over the just-drawn trace behind the head).
 */
export function sweepGapSegments(
  headX: number,
  gapPx: number,
  widthPx: number,
): GapSegment[] {
  if (!(gapPx > 0) || !(widthPx > 0)) return [];
  const gap = Math.min(gapPx, widthPx); // never erase more than the whole lap
  const head = (((headX % widthPx) + widthPx) % widthPx);
  const rest = widthPx - head;
  if (gap <= rest) return [{ x: head, w: gap }];
  return [{ x: head, w: rest }, { x: 0, w: gap - rest }];
}

/** Backward newest-timestamp jump that counts as a mission restart for the
 *  sweep clock (MAJOR-1). Smaller rewinds are treated as feed jitter. */
export const SWEEP_RESTART_BACK_MS = 5_000;

/** Sweep-clock state: the pinned paper origin + the last-seen newest time. */
export interface SweepClock {
  epochMs: number;
  latestMs: number;
}

/**
 * Pure sweep-epoch state machine for the StripChart write head (MAJOR-1).
 *
 * The classic bug this fixes: deriving the epoch from `samples[0].tMs` per
 * frame. The twin's history is a SLIDING 120-frame window, so once the run
 * passes one window the head pins to the left edge and the sweep freezes.
 * Instead the epoch is pinned once (first non-empty frame) and then only
 * re-pinned when:
 *  - `samples` becomes empty (paper reset / unmount-equivalent), or
 *  - the newest timestamp jumps backward by MORE than `restartBackMs`
 *    (mission restart — a fresh run's clock starts over).
 * Small backward steps (≤ restartBackMs) are jitter: epoch stays, head follows
 * the newest sample. Repeated calls with the same array are idempotent, so
 * the rAF loop can fold every frame without drift.
 */
export function advanceSweepClock(
  prev: SweepClock | null,
  samples: readonly StripSample[],
  restartBackMs: number = SWEEP_RESTART_BACK_MS,
): SweepClock | null {
  if (samples.length === 0) return null; // empty paper → clock cleared
  const oldest = samples[0].tMs;
  const latest = samples[samples.length - 1].tMs;
  // K3-09: `oldest` becomes epochMs, so a non-finite oldest poisons the paper
  // origin exactly as a non-finite latest poisons the head. Validate both and
  // hold the previous clock (the same "garbage frame → hold position" rule).
  if (!Number.isFinite(oldest) || !Number.isFinite(latest)) return prev;
  if (prev === null || latest < prev.latestMs - restartBackMs) {
    return { epochMs: oldest, latestMs: latest }; // pin / re-pin on restart
  }
  return { epochMs: prev.epochMs, latestMs: latest };
}

/**
 * Downsample guard for canvas strips: never draw more points than there are
 * columns. When `samples.length > maxPoints`, keep evenly-strided points;
 * the first and the newest are both retained WHENEVER maxPoints >= 2 (at
 * maxPoints === 1 the budget can only hold the newest, which is sacred).
 * Input at or under budget is returned unchanged (same reference). Assumes
 * samples are chronological.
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

/**
 * W59: the one engineering-precision rule for every strip-chart readout —
 * below this magnitude a value keeps one decimal, from it up it is rounded to
 * whole figures.
 *
 * WHY IT LIVES HERE: two panels on the same console render the SAME channel —
 * `StripChart` (the subsystem channel bank) and `TrendRecorder`'s
 * `OverlayStripChart` (the trend window). TrendRecorder was given this rule in
 * for K3R-37 ("one rounding rule per panel") at a threshold of 1000, but
 * StripChart kept its own private threshold of 100, so an altitude of 550.5 km
 * read "551" on one tile and "550.5" on the other. A single shared constant is
 * what makes that class of disagreement impossible to reintroduce: neither panel
 * can now state a threshold without the other's following.
 *
 * The value is the one TrendRecorder already shipped and pinned
 * (`TrendRecorderPanel.test.tsx`, K3R-37), so no displayed number moves except
 * in the 100..1000 band, which is exactly where the two panels disagreed.
 */
export const STRIP_DECIMAL_DROP_ABS = 1000;

/**
 * Compact engineering-precision formatting for strip readouts: one decimal
 * below {@link STRIP_DECIMAL_DROP_ABS}, whole figures from there up. The ONE
 * formatter every strip surface uses — StripChart's digital readout and axis
 * labels, TrendRecorder's readout/stats, and SubsystemStrip's witness values —
 * so the same channel can never read two ways on the same console. (The
 * SubsystemStrip wall previously rounded V/A to two decimals and everything
 * else to one, a private rule that bypassed this shared formatter.)
 */
export function formatStripValue(v: number): string {
  return Math.abs(v) >= STRIP_DECIMAL_DROP_ABS ? v.toFixed(0) : v.toFixed(1);
}
