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
 *
 * R-TR-2 (MCC review, 2026-12-02): values resolve through
 * `channelResolver.getPanelExtractor` — the SAME seam every strip and the trend
 * recorder use (imported recording → active profile → bundled catalog). Reading
 * `CHANNEL_EXTRACTORS` directly meant that with a recording loaded the wall
 * graded the SIMULATOR's live values (NOMINAL/CRITICAL lamps) while every strip
 * and the trend bank drew the recording for the same channel id — "two
 * surfaces, one id, different data". The recording extractor samples at the
 * playback clock, so the wall also subscribes to the recording store's CLOCK
 * revision: a seek must re-grade the row at the newly displayed time. When the
 * recording has no sample for a channel at that time the extractor yields a
 * non-finite value, which grades `nodata` — the existing NO DATA face, never an
 * invented value and never a simulator fall-through.
 */
import React, { useMemo, useSyncExternalStore } from 'react';
import { SUBSYSTEMS, gradeChannel, worstGrade, type Grade } from '../../data/subsystems';
import { getChannel, getPanelExtractor, isChannelTelemetered } from '../../data/channelResolver';
import { useTwinSlice } from '../../state/twinStoreHooks';
import {
  getRecordingClockRevision,
  getRecordingRevision,
  subscribeRecording,
  subscribeRecordingClock,
} from '../../state/recordingStore';

import { formatStripValue } from './stripMath';

/** Grade → the token colours the rest of the console uses for the same state. */
const GRADE_CLASS: Record<Grade, string> = {
  nominal: 'text-mcc-nominal',
  caution: 'text-mcc-caution',
  critical: 'text-mcc-critical',
  // W7: partial (some channels dark, none failing) reads as unverified, not a
  // pass — the same supporting tier the header already uses for NO DATA, so the
  // difference is in the WORD, not a colour that would overclaim.
  partial: 'text-mcc-dim',
  nodata: 'text-mcc-dim',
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

  // R-TR-2: re-derive when the recording's data changes (revision) AND when the
  // playback clock moves (clock revision). The store is a plain module-level
  // singleton — useSyncExternalStore is the React-correct subscription, and the
  // clock set is separate so this component re-grades at the playhead while the
  // strip banks (keyed on `revision` only) do not re-fold their full series.
  // The values are consumed as MEMO INPUTS below: a seek changes the clock
  // revision while `state` stays identical, and a memo keyed on `[state]` alone
  // would return the pre-seek rows (revision-pinning defect the REVIEW caught
  // in this very fix). Same reason `recRevision` is a dep in ConsoleLayout's
  // tiles: an external store needs its snapshot in the dependency list.
  const recRevision = useSyncExternalStore(subscribeRecording, getRecordingRevision);
  const clockRevision = useSyncExternalStore(subscribeRecordingClock, getRecordingClockRevision);

  const rows = useMemo(
    () =>
      SUBSYSTEMS.map((sub) => {
        // The panel seam, not the catalog: with a recording loaded these
        // extract the RECORDED value at the playback clock (or a non-finite
        // `no reading` marker when the recording omits the channel/time).
        const extractor = getPanelExtractor(sub.witnessChannel);
        const raw: unknown = extractor ? extractor(state as never) : null;
        const value = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
        const def = getChannel(sub.witnessChannel);
        // Grade every channel the subsystem owns, so one bad channel shows even
        // when the witness itself is still inside limits.
        const grades = sub.channels.map((id) => {
          const ex = getPanelExtractor(id);
          if (!ex || !isChannelTelemetered(id)) return 'nodata' as Grade;
          const v: unknown = ex(state as never);
          // gradeChannel's own finite guard maps an absent recorded sample to
          // nodata — the NO DATA face — never an invented value.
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
    [state, recRevision, clockRevision],
  );

  const overall = worstGrade(rows.map((r) => r.grade));

  return (
    <section
      className={`mcc-panel flex min-h-0 min-w-0 flex-col ${className}`}
      aria-label="Subsystem health"
      data-testid="subsystem-strip"
    >
      <header className="mcc-tile-head flex shrink-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-4 py-2.5">
        <h2 className="text-sm font-semibold text-mcc-text">Subsystem health</h2>
        <div className="flex items-baseline gap-2">
          <span className="text-xs text-mcc-dim">Overall</span>
          <span className={`text-[12px] font-semibold ${GRADE_CLASS[overall]}`} data-testid="subsystem-overall">
            {GRADE_TEXT[overall]}
          </span>
        </div>
      </header>
      <ul className="min-h-0 flex-1 divide-y divide-mcc-line overflow-y-auto">
        {rows.map((r) => (
          <li
            key={r.id}
            data-subsystem={r.id}
            data-grade={r.grade}
            className="grid grid-cols-[minmax(0,1fr)_auto_5.5rem] items-center gap-x-2 px-3 py-1.5"
          >
            <div className="min-w-0">
              <p className="truncate text-[13px] font-semibold text-mcc-text" title={r.label}>{r.label}</p>
              <p className="truncate text-xs text-mcc-dim" title={r.title}>{r.title}</p>
            </div>
            <span className="whitespace-nowrap font-mono text-[13px] tabular-nums text-mcc-text">
              {r.value === null ? '—' : formatStripValue(r.value)}
              <span className="ml-1 text-xs text-mcc-dim">{r.unit}</span>
            </span>
            <span className={`justify-self-end whitespace-nowrap text-[12px] font-semibold ${GRADE_CLASS[r.grade]}`}>
              <span className="mr-1.5 inline-block size-1.5 rounded-full bg-current align-middle" aria-hidden />
              {GRADE_TEXT[r.grade]}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
};

export default SubsystemStrip;
