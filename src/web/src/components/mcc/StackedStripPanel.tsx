/**
 * M08 StackedStripPanel — a subsystem's channel list rendered as a compact
 * vertical column of StripCharts (e.g. the EPS position shows BUS V / BATT
 * SOC / HEATER CURRENT stacked). Pure layout + header; all chart behaviour
 * lives in StripChart. Console positions (M03/M10) mount one of these per
 * flight position.
 */
import { StripChart, type StripLimits, type StripRange, type StripSample } from './StripChart';

export interface StripChannel {
  /** Stable React key + empty-state id (e.g. "eps-bus-v"). */
  id: string;
  title: string;
  unit: string;
  samples: StripSample[];
  range: StripRange;
  limits?: StripLimits;
  nominalValue?: number;
  /** Per-channel override of the panel sweep window (seconds). */
  windowS?: number;
}

export interface StackedStripPanelProps {
  /** Subsystem label shown in the panel header (e.g. "EPS"). */
  subsystem: string;
  channels: StripChannel[];
  /** Shared sweep window in seconds (default 60 s per lap). */
  windowS?: number;
  className?: string;
}

const DEFAULT_WINDOW_S = 60;

/**
 * CORRECTNESS (F6): what the header's lap figure may claim.
 *
 * The header printed the shared `{windowS}` while every chart below is rendered
 * with `ch.windowS ?? windowS` — so a single channel overriding its sweep made
 * the panel ADVERTISE a lap no chart in it was drawing. The operator reads that
 * figure to size the time span in front of them, so a wrong one is a fabricated
 * reading on the one number the panel states about itself.
 *
 * A mixed bank (some channels on `windowS`, some overriding) has no single true
 * figure, so it says `MIXED` rather than picking one and hoping. One lap across
 * the bank reports that lap.
 */
function lapCaption(channels: readonly StripChannel[], windowS: number): string {
  if (channels.length === 0) return `${windowS}s LAP`;
  const laps = new Set(channels.map((ch) => ch.windowS ?? windowS));
  if (laps.size > 1) return 'MIXED LAP';
  return `${[...laps][0]}s LAP`;
}

export function StackedStripPanel({
  subsystem,
  channels,
  windowS = DEFAULT_WINDOW_S,
  className,
}: StackedStripPanelProps) {
  return (
    <section
      className={[
        'bg-mcc-void border border-mcc-line rounded-md p-2 flex flex-col gap-2',
        className ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
      aria-label={`${subsystem} engineering strips`}
    >
      <header className="flex items-baseline justify-between px-0.5">
        <h3 className="text-[11px] font-mono font-bold tracking-[0.18em] text-mcc-dim uppercase">
          {subsystem} STRIPS
        </h3>
        <span className="text-[9px] font-mono text-mcc-dim tabular-nums">
          {channels.length} CH · {lapCaption(channels, windowS)}
        </span>
      </header>
      {channels.length === 0 ? (
        <div className="text-[10px] font-mono text-mcc-dim px-1 pb-1">NO CHANNELS DOCKED</div>
      ) : (
        channels.map((ch) => (
          <StripChart
            key={ch.id}
            title={ch.title}
            unit={ch.unit}
            samples={ch.samples}
            range={ch.range}
            limits={ch.limits}
            nominalValue={ch.nominalValue}
            windowS={ch.windowS ?? windowS}
          />
        ))
      )}
    </section>
  );
}

export default StackedStripPanel;
