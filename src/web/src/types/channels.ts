/**
 * Channel domain types (leaf module — no imports beyond satellite types).
 *
 * These moved out of components/mcc/stripMath.ts and consolePositions.ts as
 * part of the architecture pass: the engineering-channel catalog now lives in
 * `data/channelCatalog.ts` (single source of truth for BOTH the plot
 * definition and the twin-state extractor), and both the MCC UI and the
 * state-layer trend recorder consume it from there. The types must sit below
 * both, hence this leaf home. stripMath re-exports StripRange/StripLimits so
 * every historical `from './stripMath'` import site keeps compiling.
 */
import type { SatelliteState } from './satellite';

/** Flight-rule plot domain (y axis) for one engineering channel. */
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

/** One telemetry point on a strip channel (wall-clock ms + engineering value). */
export interface StripSample {
  tMs: number;
  value: number;
}

/**
 * Engineering channel definition: how to plot it, not where the bits come
 * from (the extraction side lives next to the catalog in
 * data/channelCatalog.ts so the two can never drift apart).
 */
export interface ChannelDef {
  id: string;
  title: string;
  unit: string;
  /** Flight-rule plot domain (y axis). */
  range: StripRange;
  /** Optional caution/redline bands. */
  limits?: StripLimits;
  /** Dashed green nominal reference. */
  nominalValue?: number;
}

/**
 * channel id → value extraction from a live twin state. Returns null when
 * the field is not present in this frame (unknown wheel id, empty cell
 * array, …) — callers must treat null as "no sample", never as 0.
 */
export type ChannelExtractor = (s: SatelliteState) => number | null;
