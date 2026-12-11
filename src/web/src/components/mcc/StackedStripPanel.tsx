/**
 * M08 StackedStripPanel — a subsystem's channel list rendered as a compact
 * vertical column of StripCharts (e.g. the EPS position shows BUS V / BATT
 * SOC / HEATER CURRENT stacked). Pure layout + header; all chart behaviour
 * lives in StripChart. Console positions (M03/M10) mount one of these per
 * flight position.
 */
import { StripChart, type StripLimits, type StripRange, type StripSample } from './StripChart';
import { lapCaption } from './stackedStripPanelLogic';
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
  /** Declared value origin; absent (every shipped def) renders no badge. */
  provenance?: ChannelProvenance;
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
        'mcc-panel min-w-0 flex flex-col divide-y divide-mcc-line',
        className ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
      aria-label={`${subsystem} engineering strips`}
    >
      <header className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-3 py-2.5">
        <h3 className="text-sm font-semibold text-mcc-text">{subsystem} strips</h3>
        <span className="text-xs text-mcc-dim">
          {channels.length} {channels.length === 1 ? 'channel' : 'channels'} · {lapCaption(channels, windowS)}
        </span>
      </header>
      {channels.length === 0 ? (
        <div className="px-3 py-4">
          <p className="text-sm font-semibold text-mcc-text">No channels docked</p>
          <p className="mt-1 text-[13px] text-mcc-dim">This strip bank has no channels assigned.</p>
        </div>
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
            provenance={ch.provenance}
            windowS={ch.windowS ?? windowS}
          />
        ))
      )}
    </section>
  );
}

export default StackedStripPanel;
