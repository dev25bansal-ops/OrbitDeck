/**
 * StackedStripPanel's pure logic, extracted from the `.tsx` so the component
 * file exports components only (react/only-export-components — Fast Refresh
 * needs that to hot-patch markup edits instead of reloading the module).
 *
 * Same split the rest of this folder uses: `voiceUplink.tsx` ↔
 * `voiceLoopLogic.ts`, `StripChart.tsx` ↔ `stripMath.ts`.
 */
import type { StripLimits, StripRange, StripSample } from './StripChart';
import type { ChannelProvenance } from '../../types/channels';

export interface StripChannel {
  /** Stable React key + empty-state id (e.g. "eps-bus-v"). */
  id: string;
  title: string;
  unit: string;
  samples: StripSample[];
  range: StripRange;
  limits?: StripLimits;
  nominalValue?: number;
  /**
   * Dead duplicate copy of StackedStripPanel's StripChannel (see header):
   * keep the shape in sync anyway so channelStatusSummary/lapCaption accept
   * the same objects. Absent (every shipped def) = no badge downstream.
   */
  provenance?: ChannelProvenance;
  /** Per-channel override of the panel sweep window (seconds). */
  windowS?: number;
}

/**
 * Derive a one-glance channel health summary from the bank: counts of channels
 * currently in critical / caution / nominal state. Pure, exported for testing.
 *
 * A channel is CRITICAL if its latest non-finite-safe sample exceeds a
 * redline; CAUTION if it exceeds a warn band but not a redline; NOMINAL
 * otherwise. Channels with no limits or no samples are NOMINAL.
 */
export function channelStatusSummary(
  channels: readonly StripChannel[],
): { critical: number; caution: number; nominal: number } {
  let critical = 0;
  let caution = 0;
  let nominal = 0;
  for (const ch of channels) {
    const latest = ch.samples.length > 0 ? ch.samples[ch.samples.length - 1] : undefined;
    if (!latest || !Number.isFinite(latest.value) || !ch.limits) {
      nominal++;
      continue;
    }
    const v = latest.value;
    const lim = ch.limits;
    const isCritical =
      (lim.redlineHigh != null && v > lim.redlineHigh) ||
      (lim.redlineLow != null && v < lim.redlineLow);
    const isCaution =
      !isCritical &&
      ((lim.warnHigh != null && v > lim.warnHigh) ||
        (lim.warnLow != null && v < lim.warnLow));
    if (isCritical) critical++;
    else if (isCaution) caution++;
    else nominal++;
  }
  return { critical, caution, nominal };
}

/**
 * CORRECTNESS (F6): what the header's lap figure may claim.
 *
 * Report the chart's sweep duration, not the default when channels override it.
 * A mixed bank has no single sweep duration.
 *
 * The header prints the shared `{windowS}` while every chart below is rendered
 * with `ch.windowS ?? windowS` — so a single channel overriding its sweep made
 * the panel ADVERTISE a lap no chart in it was drawing. The operator reads that
 * figure to size the time span in front of them, so a wrong one is a fabricated
 * reading on the one number the panel states about itself.
 *
 * A mixed bank (some channels on `windowS`, some overriding) has no single true
 * figure, so it says 'Mixed sweep durations' rather than picking one and
 * hoping. One lap across the bank reports that lap.
 */
export function lapCaption(channels: readonly StripChannel[], windowS: number): string {
  if (channels.length === 0) return `${windowS} s sweep`;
  const laps = new Set(channels.map((ch) => ch.windowS ?? windowS));
  if (laps.size > 1) return 'Mixed sweep durations';
  return `${[...laps][0]} s sweep`;
}
