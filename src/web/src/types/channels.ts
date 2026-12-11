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
 * Where a channel's displayed values come from — declared metadata for
 * display/scoring honesty, never a routing input (extractors are unchanged).
 *
 * The union names OrbitDeck's REAL value sources, read from the code:
 *  - `'measured'`  — a live twin value via a shipped extractor
 *    (`CHANNEL_EXTRACTORS`, `data/channelCatalog.ts`). "Measured" here means
 *    the twin's own telemetry state, simulated or real-fed alike.
 *  - `'estimated'` — model-derived, not sensed: the ML monitor's z-score
 *    fallback and the family-level Telemanom mapping are estimates, already
 *    labelled there via `MLInferenceResult.inferenceMode`/`inferenceNote`
 *    (`services/mlAnomalyDetectorService.ts`). An ML *flag* is never a
 *    channel value, so there is deliberately no `'flagged'` member — flags
 *    keep their own distinct type.
 *  - `'predicted'` — a forecast a profile author declares up front. No live
 *    channel producer emits predicted values today (SGP4 pass predictions
 *    live in `PassLutTable`, not in channels), so this member is
 *    declared-metadata-only until a producer exists.
 *
 * Absent (`undefined`) = undeclared, which is every shipped bundled def —
 * the field is optional-first so adding it did not disturb the compiled/
 * bundled equivalence. A recording replay is NOT a provenance: it is a
 * sampling source chosen at read time (`data/channelResolver.ts`
 * `getPanelExtractor`), so the same channel can be measured live and
 * recorded on replay without its definition changing.
 */
export type ChannelProvenance = 'measured' | 'estimated' | 'predicted';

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
  /**
   * Declared value origin (see {@link ChannelProvenance}). Optional and
   * absent on every shipped def; the profile compiler passes a YAML
   * declaration through unchanged and rejects unknown values whole-doc.
   */
  provenance?: ChannelProvenance;
}

/**
 * channel id → value extraction from a live twin state. Returns null when
 * the field is not present in this frame (unknown wheel id, empty cell
 * array, …) — callers must treat null as "no sample", never as 0.
 */
export type ChannelExtractor = (s: SatelliteState) => number | null;
