/**
 * W5D (2026-09-19): TrendRecorder — MCC long-horizon trend window.
 *
 * Shows 30 minutes of per-channel history (state/trendRecorder rings) far
 * beyond the twin's 120-frame presentation window, with a big sweeping
 * StripChart, zoom buttons (1/5/15/30 min lap) and live MIN/MAX/AVG/N
 * engineering stats. Render discipline: the ONLY subscription is the
 * recorder's 1 Hz version counter (via useTrendRecorder) — this window never
 * touches the 10 Hz store path, and StripChart's rAF loop does the painting.
 *
 * Honesty rule (mirrors the console strips): an empty ring renders
 * "NO HISTORY — recorder armed" rather than a fabricated baseline.
 */
import { useState } from 'react';
import { useTrendRecorder } from '../../hooks/useTrendRecorder';
import { TREND_CHANNEL_IDS } from '../../state/trendRecorder';
import { getChannel } from './consolePositions';
import { StripChart } from './StripChart';

export interface TrendRecorderProps {
  className?: string;
  /** Initially selected recorded channel id (default: first). */
  channelId?: string;
  /** Initial sweep/stats window in seconds (default: 300 = 5 min). */
  windowS?: number;
}

/** Zoom presets: sweep lap duration + stats window together. */
const WINDOWS: readonly { label: string; s: number }[] = [
  { label: '1 MIN', s: 60 },
  { label: '5 MIN', s: 300 },
  { label: '15 MIN', s: 900 },
  { label: '30 MIN', s: 1800 },
];

const DEFAULT_CHANNEL = TREND_CHANNEL_IDS[0];
const DEFAULT_WINDOW_S = 300;

/** Stats readout formatting: compact engineering precision. */
const fmt = (v: number, n: number): string =>
  n === 0 || !Number.isFinite(v) ? '----' : Math.abs(v) >= 1000 ? v.toFixed(0) : v.toFixed(1);

const chipBase =
  'px-1.5 py-0.5 text-[9px] font-mono font-bold tracking-wider rounded-sm border transition-colors';
const chipOn = 'border-mcc-info text-mcc-void bg-mcc-info';
const chipOff = 'border-mcc-line text-mcc-dim hover:text-mcc-text bg-mcc-void';

export function TrendRecorder({ className = '', channelId, windowS }: TrendRecorderProps) {
  const { getSeries, stats, isRecording } = useTrendRecorder();
  const [selChannel, setSelChannel] = useState(channelId ?? DEFAULT_CHANNEL);
  const [selWindow, setSelWindow] = useState(windowS ?? DEFAULT_WINDOW_S);

  const def = getChannel(selChannel);
  const samples = getSeries(selChannel);
  const st = stats(selChannel, selWindow);
  const unit = def?.unit ?? '';

  return (
    <section
      className={`mcc-panel bg-mcc-panel border border-mcc-line rounded-md flex flex-col min-h-0 overflow-hidden ${className}`}
      aria-label="Trend recorder"
    >
      {/* header: title + REC indicator */}
      <header className="flex items-center justify-between gap-2 px-2.5 py-1.5 border-b border-mcc-line shrink-0">
        <span className="mcc-label text-[10px] font-bold tracking-[0.18em] text-mcc-text">
          TREND RECORDER
        </span>
        <span
          className="flex items-center gap-1.5"
          data-testid="trend-rec"
          title={isRecording ? 'Twin live — recording at 1 Hz' : 'Twin paused — recorder armed'}
        >
          <span
            aria-hidden
            data-testid="trend-rec-dot"
            className={`inline-block w-2 h-2 rounded-full ${
              isRecording ? 'bg-mcc-critical animate-pulse' : 'bg-mcc-line'
            }`}
          />
          <span
            className={`text-[9px] font-mono font-bold tracking-widest ${
              isRecording ? 'text-mcc-critical' : 'text-mcc-dim'
            }`}
          >
            {isRecording ? 'REC' : 'STBY'}
          </span>
        </span>
      </header>

      <div className="flex-1 min-h-0 p-2 flex flex-col gap-2 overflow-y-auto">
        {/* channel picker chips */}
        <div className="flex flex-wrap gap-1" role="group" aria-label="Trend channel">
          {TREND_CHANNEL_IDS.map((id) => {
            const ch = getChannel(id);
            if (!ch) return null;
            const active = id === selChannel;
            return (
              <button
                key={id}
                type="button"
                data-testid={`trend-channel-${id}`}
                onClick={() => setSelChannel(id)}
                className={`${chipBase} ${active ? chipOn : chipOff}`}
                aria-pressed={active}
              >
                {ch.title}
              </button>
            );
          })}
        </div>

        {/* zoom window buttons */}
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="History window">
          <span className="text-[9px] font-mono tracking-widest text-mcc-dim mr-1">WINDOW</span>
          {WINDOWS.map((w) => {
            const active = w.s === selWindow;
            return (
              <button
                key={w.s}
                type="button"
                data-testid={`trend-window-${w.s}`}
                onClick={() => setSelWindow(w.s)}
                className={`${chipBase} ${active ? chipOn : chipOff}`}
                aria-pressed={active}
              >
                {w.label}
              </button>
            );
          })}
        </div>

        {/* the big strip — or the honest empty state */}
        {samples.length === 0 ? (
          <div
            data-testid="trend-no-history"
            className="h-28 shrink-0 flex items-center justify-center border border-dashed border-mcc-line rounded-sm bg-mcc-void px-3 text-center"
          >
            <span className="text-[10px] font-mono tracking-widest text-mcc-caution">
              NO HISTORY — RECORDER ARMED, WAITING FOR TELEMETRY
            </span>
          </div>
        ) : (
          <StripChart
            title={def?.title ?? selChannel}
            unit={unit}
            samples={samples}
            range={def?.range ?? { min: 0, max: 1 }}
            limits={def?.limits}
            windowS={selWindow}
            nominalValue={def?.nominalValue}
          />
        )}

        {/* live engineering stats over the selected window */}
        <div
          data-testid="trend-stats"
          className="grid grid-cols-4 gap-1 shrink-0"
          aria-label={`Trend statistics, last ${selWindow / 60} minutes`}
        >
          {(
            [
              ['MIN', st.min],
              ['MAX', st.max],
              ['AVG', st.avg],
            ] as const
          ).map(([label, v]) => (
            <div
              key={label}
              className="bg-mcc-void border border-mcc-line rounded-sm px-1.5 py-1 text-center"
            >
              <div className="text-[8px] font-mono tracking-widest text-mcc-dim">{label}</div>
              <div className="text-sm font-mono tabular-nums text-mcc-info leading-tight">
                {fmt(v, st.n)}
                <span className="text-[8px] text-mcc-dim ml-0.5">{st.n > 0 ? unit : ''}</span>
              </div>
            </div>
          ))}
          <div className="bg-mcc-void border border-mcc-line rounded-sm px-1.5 py-1 text-center">
            <div className="text-[8px] font-mono tracking-widest text-mcc-dim">N</div>
            <div className="text-sm font-mono tabular-nums text-mcc-text leading-tight">
              {st.n}
              <span className="text-[8px] text-mcc-dim ml-0.5">smp</span>
            </div>
          </div>
        </div>

        <div className="text-[8px] font-mono tracking-wider text-mcc-dim shrink-0">
          30-MIN RING @ 1 Hz — {samples.length} SAMPLES HELD
        </div>
      </div>
    </section>
  );
}

export default TrendRecorder;
