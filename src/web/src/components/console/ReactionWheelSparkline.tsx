import React from 'react';
import { Activity } from 'lucide-react';
import type { ChartPoint } from './ReactionWheelChart';

/**
 * PERF-01 (2026-09-13): dependency-free stand-in rendered while the recharts
 * strip chart chunk streams in (React.lazy boundary in TelemetryDashboard).
 * Pure inline SVG — no chart library, no layout shift (same header + h-44
 * box as the real chart), and it keeps the ADCS tab visually live because it
 * renders the SAME rolling window the full chart will show.
 */
export const ReactionWheelSparkline: React.FC<{ history: ChartPoint[] }> = ({ history }) => {
  const w = 600;
  const h = 120; // the chart's h-44 content box ≈ 120px of plot area
  const pad = 4;
  // The full chart's Y domain is [0, 1.2] with allowDataOverflow=false (the recharts
  // default), so recharts EXTENDS the domain to fit any sample above 1.2 A — e.g. the
  // RW-2 fault ramp that peaks near 3 A. A fixed 1.2 A ceiling here would flat-cap that
  // ramp at the top of the strip while the annotation below still printed the true
  // "2.97A": the label would contradict its own line, and a moment later the recharts
  // chunk lands and the line "jumps" up. Mirror the chart's auto-extend: the baseline
  // domain stays 1.2 A, but it grows to the peak of the window actually being drawn
  // (across all three channels, which share the chart's single Y axis), so the fallback
  // and the real chart agree and the line lands at the value the chunk will draw.
  const peakAmps = history.reduce((m, p) => {
    for (const v of [p.rw1_amps, p.rw2_amps, p.rw3_amps]) {
      if (Number.isFinite(v) && v > m) m = v;
    }
    return m;
  }, 0);
  const maxAmps = Math.max(1.2, peakAmps);

  const n = history.length;
  const x = (i: number) => (n <= 1 ? pad : pad + (i * (w - 2 * pad)) / (n - 1));
  const y = (v: number) => h - pad - Math.min(1, Math.max(0, v / maxAmps)) * (h - 2 * pad);

  // ABSENT-SAMPLE (audit 2026-12-01): an absent reading arrives as a non-finite marker (NaN).
  // A raw `y(NaN)` would emit "NaN" into the SVG path `d`, collapsing/corrupting the line and
  // drawing a bogus segment over a dropped frame. Skip non-finite samples and restart the
  // subpath after the gap (the `started` flag re-issues 'M') so the line BREAKS — a visible gap,
  // never a fabricated zero. A genuine 0 is finite and still draws at the baseline.
  const line = (key: 'rw1_amps' | 'rw2_amps' | 'rw3_amps') => {
    let started = false;
    return history
      .map((p, i) => {
        const v = p[key];
        if (!Number.isFinite(v)) {
          started = false;
          return '';
        }
        const d = `${started ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
        started = true;
        return d;
      })
      .filter(Boolean)
      .join(' ');
  };

  const lastIdx = history.length - 1;
  const rw2Latest = lastIdx >= 0 && Number.isFinite(history[lastIdx].rw2_amps)
    ? history[lastIdx].rw2_amps
    : null;

  return (
    <div className="mcc-inset min-w-0 p-3">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <Activity className="size-4 shrink-0 text-mcc-faint" aria-hidden="true" />
          Reaction wheel motor current (A)
        </h3>
        <span className="text-xs text-mcc-dim">30-sample window · 1 Hz nominal</span>
      </div>
      <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-mcc-dim">
        <span className="flex items-center gap-1.5"><span className="w-4 border-t-2 border-dashed border-mcc-nominal" aria-hidden="true" />RW-1</span>
        <span className="flex items-center gap-1.5"><span className="w-4 border-t-2 border-mcc-critical" aria-hidden="true" />RW-2</span>
        <span className="flex items-center gap-1.5"><span className="w-4 border-t-2 border-dotted border-mcc-crew" aria-hidden="true" />RW-3</span>
      </div>
      <div className="h-52 min-w-0 w-full flex items-center justify-center">
        {n === 0 ? (
          <span className="text-sm text-mcc-dim">Acquiring telemetry…</span>
        ) : (
          <svg
            viewBox={`0 0 ${w} ${h}`}
            className="w-full h-32"
            role="img"
            aria-label="Reaction wheel current sparkline (full chart loading)"
          >
            {/* nominal RW-1 / RW-3 */}
            <path d={line('rw1_amps')} fill="none" stroke="#059669" className="stroke-mcc-nominal" strokeDasharray="5 2" strokeWidth="1.5" />
            <path d={line('rw3_amps')} fill="none" stroke="#0284c7" className="stroke-mcc-crew" strokeDasharray="1.5 2" strokeWidth="1.5" />
            {/* fault channel RW-2 */}
            <path d={line('rw2_amps')} fill="none" stroke="#dc2626" className="stroke-mcc-critical" strokeWidth="2" />
            {rw2Latest !== null && (
              <text x={w - pad} y={Math.max(10, y(rw2Latest))} textAnchor="end" fontSize="9" fill="#dc2626" className="fill-mcc-critical" fontFamily="monospace">
                RW-2 {rw2Latest.toFixed(2)}A
              </text>
            )}
          </svg>
        )}
      </div>
    </div>
  );
};

export default ReactionWheelSparkline;
