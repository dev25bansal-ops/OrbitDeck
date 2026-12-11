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
import {
  getActiveProfile,
  getChannel,
  getChannelCatalog,
  getPanelExtractor,
  getProfileRevision,
  isChannelTelemetered,
  subscribeProfileChanged,
} from '../../data/channelResolver';
import { useTwinSlice } from '../../state/twinStoreHooks';
import {
  getRecordingClockRevision,
  getRecordingRevision,
  subscribeRecording,
  subscribeRecordingClock,
} from '../../state/recordingStore';

import { formatStripValue } from './stripMath';

/** Grade → the token colours the rest of the console uses for the same state. */const GRADE_CLASS: Record<Grade, string> = {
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

/**
 * Active-profile witness fallback (G1 roster rule): choose the shipped witness
 * when it is in the active catalog, else the first telemetered channel the
 * subsystem owns ∩ catalog, else the first owned ∩ catalog channel. Called
 * only after the non-empty intersection is known, so the last branch always
 * exists. `isChannelTelemetered` is resolver-aware, so a present-but-untelemetered
 * declared channel — presence is roster, telemetry is grading — is skipped as a
 * witness in favour of a live peer in the same subsystem.
 */
function pickWitnessChannel(sub: (typeof SUBSYSTEMS)[number], activeChannels: readonly string[]): string {
  if (activeChannels.includes(sub.witnessChannel) && isChannelTelemetered(sub.witnessChannel)) {
    return sub.witnessChannel;
  }
  return (
    activeChannels.find((id) => isChannelTelemetered(id)) ?? activeChannels[0] ?? sub.witnessChannel
  );
}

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

  // Profile revision (G1): boot renders with the bundled catalog and swaps the
  // active profile in when the fetch settles — without this subscription a
  // memoized roster survives the swap with the curated list forever. The 1 Hz
  // tick usually masks that, but a PAUSED wall (or a tick that lands on the same
  // second bucket) would keep grading subsystems this spacecraft does not have.
  // Same pattern as ConsoleLayout.tsx:205, and the revision joins the rows memo
  // deps below for the same seek reason as clockRevision.
  const profileRevision = useSyncExternalStore(subscribeProfileChanged, getProfileRevision);

  // ROSTER (G1, catalog-enumeration scoping §3-T2). With no profile the roster
  // is the curated SUBSYSTEMS list, byte-identical to before. With a profile
  // active the roster is `curated ∩ activeCatalog` per subsystem: a subsystem
  // whose channel intersection is EMPTY is omitted silently — its absence says
  // "this spacecraft has no such subsystem", which is NOT a NO DATA claim about
  // a subsystem that exists but is dark. A subsystem that survives (≥1 declared
  // channel) grades ONLY its declared channels — so a profile-owned eps-batt-t2
  // grades against the profile's own limits instead of the bundled eps-bus-v
  // the spacecraft never declared. Present-but-dark declared channels keep
  // their nodata grading (subsystems.ts worstGrade PARTIAL); they are row
  // members, not roster excuses. The WITNESS falls back when the shipped one
  // is absent from the catalog (or declared dark): first telemetered owned
  // channel, else first owned — so under the example profile EPS witnesses on
  // eps-batt-t2 rather than eps-bus-v, and never wears a false PARTIAL off a
  // channel id the spacecraft does not carry.
  const roster = useMemo(
    () => {
      const hasProfile = getActiveProfile() !== null;
      if (!hasProfile) {
        return SUBSYSTEMS.map((sub) => ({
          id: sub.id,
          label: sub.label,
          witnessChannel: sub.witnessChannel,
          channels: sub.channels,
        }));
      }
      const catalogIds = new Set(getChannelCatalog().map((d) => d.id));
      return SUBSYSTEMS.flatMap((sub) => {
        const activeChannels = sub.channels.filter((id) => catalogIds.has(id));
        if (activeChannels.length === 0) return [];
        return [{
          id: sub.id,
          label: sub.label,
          witnessChannel: pickWitnessChannel(sub, activeChannels),
          channels: activeChannels,
        }];
      });
    },
    // profileRevision is the external-store snapshot input: it must invalidate
    // even though the callback reads `state` indirectly via the resolver.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [profileRevision],
  );

  const rows = useMemo(
    () =>
      roster.map((sub) => {
        // The panel seam, not the catalog: with a recording loaded these
        // extract the RECORDED value at the playback clock (or a non-finite
        // `no reading` marker when the recording omits the channel/time).
        const extractor = getPanelExtractor(sub.witnessChannel);
        const raw: unknown = extractor ? extractor(state as never) : null;
        const value = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
        const def = getChannel(sub.witnessChannel);
        // Grade every channel the roster grants this subsystem (all owned
        // channels by default; only the profile-declared subset under a
        // profile), so one bad channel shows even when the witness itself is
        // still inside limits.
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
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- recRevision/clockRevision are external-store snapshot inputs: they must invalidate even though the callback reads `state` (seek changes clockRevision while state is identical)
    [state, recRevision, clockRevision, roster],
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
