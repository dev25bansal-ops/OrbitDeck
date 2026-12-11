import React from 'react';
import {
  LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, Brush
} from 'recharts';
import { Activity } from 'lucide-react';

/**
 * ReactionWheelChart — reaction-wheel motor-current strip chart (recharts).
 *
 * Extracted from TelemetryDashboard so the dashboard can React.lazy() the
 * chart: the dashboard renders immediately while this subtree streams in
 * behind a lightweight SVG sparkline that keeps the ADCS tab live.
 *
 * Data consumed directly: `history` (ChartPoint[]) drives the three Line
 * series and the sr-only data table below.
 *
 * A11y (audited):
 *  - the chart itself is an interactive SVG (tooltip + Brush). It is NOT
 *    exposed to assistive tech as role="img" — screen readers would get a
 *    caption with no data. Instead an sr-only table under the chart carries
 *    every RW series value in DOM order, so the data is readable without
 *    the graphical chart.
 *  - the Brush travellers are pointer-drag surfaces at 8 px wide, below
 *    the 24 px WCAG target; keyboard users use the table above instead.
 */
export interface ChartPoint {
  time: string;
  rw1_amps: number;
  rw2_amps: number;
  rw3_amps: number;
}

interface ReactionWheelChartProps {
  history: ChartPoint[];
}

/**
 * ABSENT-SAMPLE (audit 2026-12-01): translate a history sample into the shape recharts plots.
 *
 * An absent reading arrives from the dashboard accumulator as a non-finite marker (NaN), never
 * a fabricated zero. Recharts draws a NaN unpredictably — it can plot it at 0 — so map every
 * non-finite channel to `null` here and pair it with `connectNulls={false}` on each <Line>: the
 * line BREAKS across a dropped frame instead of drawing a flat, real-looking 0 A line. A genuine
 * `0` is finite and stays `0` (a real measurement plots on the baseline, not as a gap).
 *
 * Exported and pure so the absent→gap / zero→line contract is pinnable without a rendered SVG
 * (recharts' ResponsiveContainer renders no line paths under jsdom's zero-width layout).
 */
export interface ChartDatum extends Omit<ChartPoint, 'rw1_amps' | 'rw2_amps' | 'rw3_amps'> {
  rw1_amps: number | null;
  rw2_amps: number | null;
  rw3_amps: number | null;
}

export function toChartData(history: ChartPoint[]): ChartDatum[] {
  return history.map((p) => ({
    ...p,
    rw1_amps: Number.isFinite(p.rw1_amps) ? p.rw1_amps : null,
    rw2_amps: Number.isFinite(p.rw2_amps) ? p.rw2_amps : null,
    rw3_amps: Number.isFinite(p.rw3_amps) ? p.rw3_amps : null,
  }));
}

export const ReactionWheelChart: React.FC<ReactionWheelChartProps> = ({ history }) => {
  // ABSENT-SAMPLE (audit 2026-12-01): see toChartData above — non-finite → null; the <Line>s
  // below carry connectNulls={false} so the series breaks at an absent sample.
  const chartData = toChartData(history);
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
      <div className="h-52 min-w-0 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={chartData}>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--color-mcc-line)" />
            <XAxis dataKey="time" minTickGap={24} stroke="var(--color-mcc-faint)" tick={{ fontSize: 12 }} />
            <YAxis width={34} domain={[0, 1.2]} stroke="var(--color-mcc-faint)" tick={{ fontSize: 12 }} />
            <Tooltip contentStyle={{ backgroundColor: 'var(--color-mcc-panel2)', borderColor: 'var(--color-mcc-line)', color: 'var(--color-mcc-text)', fontSize: '12px', borderRadius: '6px' }} />
            {/* ABSENT-SAMPLE: connectNulls={false} breaks the line at a null (absent) sample,
                so a dropped frame is a visible gap, not a flat zero. */}
            <Line type="monotone" dataKey="rw1_amps" stroke="var(--color-mcc-nominal)" strokeDasharray="6 3" strokeWidth={2} dot={false} isAnimationActive={false} connectNulls={false} name="RW-1 (Nominal)" />
            <Line type="monotone" dataKey="rw2_amps" stroke="var(--color-mcc-critical)" strokeWidth={2.5} dot={false} isAnimationActive={false} connectNulls={false} name="RW-2 (Fault)" />
            <Line type="monotone" dataKey="rw3_amps" stroke="var(--color-mcc-crew)" strokeDasharray="2 3" strokeWidth={2} dot={false} isAnimationActive={false} connectNulls={false} name="RW-3 (Nominal)" />
            {/* History scrubber — drag the handles to inspect a sub-range of
                the rolling 30-sample window. The travellers stay 8 px: they
                are pointer accelerators only; the sr-only table below is the
                keyboard path, so enlarging them would buy pointer comfort at
                the cost of a misleading announced control. */}
            <Brush
              dataKey="time"
              height={22}
              travellerWidth={8}
              stroke="var(--color-mcc-line-strong)"
              fill="var(--color-mcc-panel2)"
              tickFormatter={() => ''}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
      {/* Screen-reader data table: the chart above is an interactive SVG with
          pointer-only Brush travellers; the table carries every series value
          so no data is chart-only. */}
      <div className="sr-only">
        <table aria-label="Reaction wheel motor current data (amps)">
          <caption>
            Reaction wheel motor current in amps, by telemetry sample. Rows are most recent last.
          </caption>
          <thead>
            <tr>
              <th scope="col">Time</th>
              <th scope="col">RW-1 (Nominal)</th>
              <th scope="col">RW-2 (Fault)</th>
              <th scope="col">RW-3 (Nominal)</th>
            </tr>
          </thead>
          <tbody>
            {history.map((p, i) => (
              <tr key={i}>
                <th scope="row">{p.time}</th>
                <td>{Number.isFinite(p.rw1_amps) ? p.rw1_amps.toFixed(2) : 'NO DATA'}</td>
                <td>{Number.isFinite(p.rw2_amps) ? p.rw2_amps.toFixed(2) : 'NO DATA'}</td>
                <td>{Number.isFinite(p.rw3_amps) ? p.rw3_amps.toFixed(2) : 'NO DATA'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export default ReactionWheelChart;
