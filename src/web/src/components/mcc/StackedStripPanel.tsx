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
          {channels.length} CH · {windowS}s LAP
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
