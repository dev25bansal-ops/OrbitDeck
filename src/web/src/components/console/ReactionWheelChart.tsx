import React from 'react';
import {
  LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, Brush
} from 'recharts';
import { Activity } from 'lucide-react';

/**
 * PERF-01 (2026-09-13): the recharts strip chart used to live inline in
 * TelemetryDashboard, which is statically imported by WorkspaceGrid → App
 * entry. That single eager consumer kept the entire recharts + d3 + redux
 * stack (~400 KB min / ~114 KB gz) on the critical path via the entry's
 * static `charts-*` import and its modulepreload link.
 *
 * Extracted here so the dashboard can `React.lazy()` the chart (see
 * WorkspaceGrid-style lazy pattern: React.lazy + Suspense at the panel
 * boundary). The dashboard itself renders immediately; the chart subtree
 * streams in while a lightweight SVG sparkline keeps the ADCS tab live.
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

export const ReactionWheelChart: React.FC<ReactionWheelChartProps> = ({ history }) => {
  // A07 MAJOR-6: dark MCC conversion. The chart used to render a light-theme
  // island (bg-white / slate text / #e2e8f0 grid) inside the dark console.
  // Surfaces now use the mcc tokens (panel #0b1018, line #1e2a3a, panel2
  // #131c2a); the recharts API, series colors, names and layout are
  // otherwise untouched.
  return (
    <div className="bg-mcc-panel p-3 rounded-xl border border-mcc-line shadow-sm">
      <div className="flex items-center justify-between mb-2">
        <span className="text-xs font-mono font-bold text-mcc-text flex items-center space-x-1.5">
          <Activity className="w-3.5 h-3.5 text-mcc-info" />
          <span>REACTION WHEEL MOTOR CURRENT STRIP CHART (AMPS)</span>
        </span>
        <span className="text-[10px] font-mono text-mcc-dim">10 Hz Telemetry Streaming</span>
      </div>
      <div className="h-44 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={history}>
            <CartesianGrid strokeDasharray="3 3" stroke="#1e2a3a" />
            <XAxis dataKey="time" stroke="#64748b" tick={{ fontSize: 10 }} />
            <YAxis domain={[0, 1.2]} stroke="#64748b" tick={{ fontSize: 10 }} />
            <Tooltip contentStyle={{ backgroundColor: '#0b1018', borderColor: '#1e2a3a', color: '#cfe3f5', fontSize: '11px', borderRadius: '8px', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.4)' }} />
            <Line type="monotone" dataKey="rw1_amps" stroke="#059669" strokeWidth={2} dot={false} name="RW-1 (Nominal)" />
            <Line type="monotone" dataKey="rw2_amps" stroke="#dc2626" strokeWidth={2.5} dot={false} name="RW-2 (Fault)" />
            <Line type="monotone" dataKey="rw3_amps" stroke="#0284c7" strokeWidth={2} dot={false} name="RW-3 (Nominal)" />
            {/* §3.D quick-win: history scrubber — drag the handles to inspect a
                sub-range of the rolling 30-sample window (the cap in the
                accumulator above is untouched; Brush only selects a slice). */}
            <Brush
              dataKey="time"
              height={22}
              travellerWidth={8}
              stroke="#0284c7"
              fill="#131c2a"
              tickFormatter={() => ''}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
};

export default ReactionWheelChart;
