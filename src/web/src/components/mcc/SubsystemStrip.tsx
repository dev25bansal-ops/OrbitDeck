/**
 * SubsystemStrip — ONE surface that shows the health of every subsystem.
 *
 * This is the unification the wall was missing. Before it, a control-room wall
 * could tell you the clock and where the satellite was, but not whether EPS was
 * about to brown out — the one thing a wall exists for. Meanwhile the MCC
 * console showed subsystem state in its own strip bank, the dashboard in its own
 * tabs, and the 3D view in its own hotspot pins: three private opinions.
 *
 * This reads SUBSYSTEMS (./data/subsystems) for the grouping and grades each
 * channel from its OWN published limits via the same `gradeChannel` helper, so
 * every surface that uses it grades identically. It shows one line per
 * subsystem — witness channel, value, and worst-of grade — which is what an
 * operator can actually absorb at wall distance.
 *
 * HONESTY: a dark channel grades `nodata`, never `nominal`. An absent reading is
 * a state, not a pass.
 */
import React, { useMemo } from 'react';
import { SUBSYSTEMS, gradeChannel, worstGrade, type Grade } from '../../data/subsystems';
import { getChannel, isChannelTelemetered } from '../../data/channelResolver';
import { CHANNEL_EXTRACTORS } from '../../data/channelCatalog';
import { useTwinSlice } from '../../state/twinStoreHooks';

/** Grade → the token colours the rest of the console uses for the same state. */
const GRADE_CLASS: Record<Grade, string> = {
  nominal: 'text-mcc-nominal border-mcc-nominal/40',
  caution: 'text-mcc-caution border-mcc-caution/50',
  critical: 'text-mcc-critical border-mcc-critical/60',
  // W7: partial (some channels dark, none failing) reads as unverified, not a
  // pass — the same faint tier the header already uses for NO DATA, so the
  // difference is in the WORD, not a colour that would overclaim.
  partial: 'text-mcc-faint border-mcc-line',
  nodata: 'text-mcc-faint border-mcc-line',
};

const GRADE_TEXT: Record<Grade, string> = {
  nominal: 'NOMINAL',
  caution: 'CAUTION',
  critical: 'CRITICAL',
  partial: 'PARTIAL',
  nodata: 'NO DATA',
};

export interface SubsystemStripProps {
  className?: string;
}

export const SubsystemStrip: React.FC<SubsystemStripProps> = ({ className = '' }) => {
  // One ~1 Hz slice carries every witness reading. The signature buckets on the
  // whole second so the wall does not re-render at physics rate (10 Hz) for a
  // surface a human reads at arm's length.
  const state = useTwinSlice(
    (s) => s.state,
    (st) => `t${Math.floor(st.timestamp / 1000)}`,
  );

  const rows = useMemo(
    () =>
      SUBSYSTEMS.map((sub) => {
        const extractor = CHANNEL_EXTRACTORS[sub.witnessChannel];
        const raw = extractor ? extractor(state as never) : null;
        const value = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
        const def = getChannel(sub.witnessChannel);
        // Grade every channel the subsystem owns, so one bad channel shows even
        // when the witness itself is still inside limits.
        const grades = sub.channels.map((id) => {
          const ex = CHANNEL_EXTRACTORS[id];
          if (!ex || !isChannelTelemetered(id)) return 'nodata' as Grade;
          const v = ex(state as never);
          return gradeChannel(id, typeof v === 'number' ? v : null);
        });
        return {
          id: sub.id,
          label: sub.label,
          title: def?.title ?? sub.witnessChannel,
          unit: def?.unit ?? '',
          value,
          grade: worstGrade(grades),
        };
      }),
    [state],
  );

  const overall = worstGrade(rows.map((r) => r.grade));

  return (
    <section
      className={`mcc-panel flex flex-col min-h-0 ${className}`}
      aria-label="Subsystem health"
      data-testid="subsystem-strip"
    >
      <header className="mcc-tile-head mcc-label flex items-baseline justify-between gap-2 px-2.5 py-1.5 shrink-0">
        <span className="text-[11px] font-semibold tracking-[0.14em] text-mcc-dim">SUBSYSTEMS</span>
        <span
          className={`text-[12px] font-bold tabular-nums ${
            overall === 'critical'
              ? 'text-mcc-critical'
              : overall === 'caution'
                ? 'text-mcc-caution'
                : overall === 'nodata' || overall === 'partial'
                  ? 'text-mcc-faint'
                  : 'text-mcc-nominal'
          }`}
          data-testid="subsystem-overall"
        >
          {GRADE_TEXT[overall]}
        </span>
      </header>
      <ul className="flex-1 min-h-0 overflow-y-auto flex flex-col">
        {rows.map((r) => (
          <li
            key={r.id}
            data-subsystem={r.id}
            data-grade={r.grade}
            className="flex items-center gap-2 px-2.5 py-1 border-b border-mcc-line/50 last:border-b-0"
          >
            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${
              r.grade === 'critical' ? 'bg-mcc-critical'
                : r.grade === 'caution' ? 'bg-mcc-caution'
                  : r.grade === 'nodata' || r.grade === 'partial' ? 'bg-mcc-line'
                    : 'bg-mcc-nominal'
            }`} aria-hidden />
            <span className="text-[11px] font-mono text-mcc-dim truncate flex-1">{r.label}</span>
            <span className="text-[11px] font-mono tabular-nums text-mcc-text shrink-0">
              {r.value === null ? '—' : `${r.value.toFixed(r.unit === 'V' || r.unit === 'A' ? 2 : 1)}`}
              <span className="text-mcc-faint ml-0.5">{r.unit}</span>
            </span>
            <span className={`text-[12px] font-bold tracking-wider shrink-0 px-1 border ${GRADE_CLASS[r.grade]}`}>
              {GRADE_TEXT[r.grade]}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
};

export default SubsystemStrip;
