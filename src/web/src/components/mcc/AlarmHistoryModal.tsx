/**
 * C06 (2026-09-19): Alarm History Review modal — post-scenario timeline of
 * alarms for the current mission run.
 *
 * Markup + local state only: all merging/sorting/filtering lives in the pure
 * alarmHistory module (unit-tested), same discipline as MasterAlarmPanel +
 * alarmLogic. A standalone overlay owns its dialog semantics; when it is
 * launched through Tools, the shared Modal boundary owns those semantics.
 *
 * Data reality (honesty contract): AlarmItem carries the raise time plus
 * optional acknowledgedAt / clearedAt stamps on the same clock, so stamped
 * ACK/CLEAR transitions render their T+ time (and ack latency); observations
 * without a stamp (older fixtures, multiplayer replays) render '—' rather
 * than a fabricated clock. Alarms observed without a usable timestamp sort
 * to the end of the timeline, also with '—'.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { History, X } from 'lucide-react';
import { useTwinAlarms } from '../../state/twinStoreHooks';
import { queryFocusable, tabWrapTarget } from '../layout/modalFocusTrap';
import { MODAL_DEFS, modalDefVisible } from '../layout/modalRegistry';
import { useModalStore } from '../../state/modalStore';

/**
 * R-ESC-3: true when some OTHER registry modal is open — i.e. this captured
 * Escape belongs to a dialog layered above the alarm history. The registry's
 * own visibility rule is the single source of truth (no second state), and a
 * separate instance of THIS modal does not count (a bare history modal is
 * topmost by definition).
 */
function isAnotherRegistryModalOpen(): boolean {
  const open = useModalStore.getState().open;
  return MODAL_DEFS.some(
    (d) => d.id !== 'alarmHistory' && modalDefVisible(d, open, { aarRecord: null } as never),
  );
}
import {
  buildAlarmTimeline,
  filterTimeline,
  formatTransitionTime,
  timelineEpoch,
  type AlarmHistoryFilter,
  type AlarmTimelineEntry,
} from './alarmHistory';
import { SeverityChip } from '../ui/SeverityChip';

export interface AlarmHistoryModalProps {
  /** ModalLayer owns the role and focus when this tool is hosted there. */
  hostedByModal?: boolean;
  onClose: () => void;
}

const FILTERS: readonly AlarmHistoryFilter[] = ['ALL', 'ACTIVE', 'CLEARED'];

const filterButtonClass = (selected: boolean): string =>
  `od-control${selected ? ' od-control-primary' : ''}`;

// severityChipClass / SEVERITY_LABEL now come from the shared ui primitive
// (architecture pass — this file and MasterAlarmPanel carried identical
// ternaries).

const TRANSITION_STYLE: Record<string, string> = {
  RAISED: 'text-mcc-critical',
  ACK: 'text-mcc-info',
  CLEAR: 'text-mcc-nominal',
};

/** Compact transitions cell: "T+00:12 RAISED · T+00:47 ACK (+00:35) · — CLEAR". */
const TransitionsCell: React.FC<{ entry: AlarmTimelineEntry; epochMs: number | null }> = ({
  entry,
  epochMs,
}) => (
  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
    {/* Keyed on lifecycle ordinal + transition + time: React reuses DOM nodes
        by key, and with a bare `i` the cell for a RAISED that later gains an
        ACK and a CLEAR reused the first span's node for the new event, so the
        transition text could momentarily render under the previous event's
        styling before the browser settled (K3R-52). The old id+transition pair
        was unique per lifecycle event pre-split; after the per-lifecycle split
        (step-5 fix (1)) the same id legitimately carries several lifecycles,
        so the lifecycle ordinal + atMs ride along to keep keys unique across
        re-raises (step-5 fix (5)). */}
    {entry.events.map((ev, i) => (
      <span key={`${entry.id}-${entry.lifecycleIndex}-${ev.transition}-${ev.atMs ?? 'na'}-${i}`} className="whitespace-nowrap">
        {/* Finding 5 (4d5ab5 re-review): a stamp EARLIER than the epoch is
            clock skew — tPlusSeconds clamps the negative delta to 0, which
            fabricated T+00:00:00 for a transition the data places before
            mission start. The latency parenthetical below already suppressed
            negative deltas (fix (4)); the time cell itself must be honest
            too: '—' when the stamp predates the epoch (or this lifecycle's
            own raise). */}
        <span className="font-mono text-mcc-text tabular-nums">
          {ev.atMs !== null && epochMs !== null && ev.atMs < epochMs ? '—' : ev.transition !== 'RAISED' && ev.atMs !== null && entry.raisedMs !== null && ev.atMs < entry.raisedMs ? '—' : formatTransitionTime(ev.atMs, epochMs)}
        </span>{' '}
        <span className={`font-bold ${TRANSITION_STYLE[ev.transition] ?? 'text-mcc-dim'}`}>
          {ev.transition}
        </span>
        {/* Ack latency on the one shared clock: acknowledgedAt minus THE
            PRECEDING RAISED event within THIS lifecycle (step-5 fix (2)) —
            never entry.raisedMs's first-ever raise, which inflated a second
            lifecycle's latency by the whole first lifecycle. Suppressed when
            the delta is negative (step-5 fix (4)): tPlusSeconds clamps to 0,
            which would fabricate an instant (+00:00:00) ack. Rendered only
            when both stamps exist and the delta is non-negative. */}
        {ev.transition === 'ACK' &&
          ev.atMs !== null &&
          (() => {
            const raise = [...entry.events]
              .slice(0, i)
              .reverse()
              .find((e) => e.transition === 'RAISED');
            return raise?.atMs != null && ev.atMs - raise.atMs >= 0 ? (
              <span className="font-mono text-mcc-dim tabular-nums">
                {' '}(+{formatTransitionTime(ev.atMs - raise.atMs, 0).slice(2)})
              </span>
            ) : null;
          })()}
      </span>
    ))}
  </div>
);

export const AlarmHistoryModal: React.FC<AlarmHistoryModalProps> = ({ onClose, hostedByModal = false }) => {
  const dialogRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  // Keep the standalone keyboard behavior without competing with ModalLayer.
  useEffect(() => {
    if (hostedByModal) return;
    const el = dialogRef.current;
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    el?.focus({ preventScroll: true });
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        // R-ESC-3: one Escape, one consumer — and the consumer is the TOPMOST
        // overlay, which this capture-phase handler is not authoritative for.
        // Acting here unconditionally closed a BURIED history panel while the
        // visible dialog (an AAR opened above it) stayed, so Escape looked
        // dead. Defer to the registry: if any OTHER registry modal is open it
        // owns the keypress (ModalLayer closes it in the window/bubble phase);
        // otherwise this instance is the topmost and closes itself as before.
        if (isAnotherRegistryModalOpen()) return;
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab' || !el) return;
      const focusables = queryFocusable(el);
      const target = tabWrapTarget(el, focusables, document.activeElement, e.shiftKey);
      if (target) {
        e.preventDefault();
        target.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      if (previouslyFocused?.isConnected) previouslyFocused.focus();
    };
  }, [hostedByModal]);
  // Signature-cached alarm slice — re-renders only on raise/ack/clear, never
  // on the 10 Hz tick. The store keeps the LIVE list (active ∪ cleared,
  // newest-first, several lifecycles of one id side by side after a
  // re-raise); buildAlarmTimeline orders each id's sightings chronologically
  // and splits them per lifecycle (step-5 fix (1)), so this one batch is
  // enough — the fresh re-raise must not inherit the retained entry's stamps
  // or be counted as cleared.
  const alarms = useTwinAlarms();
  const [filter, setFilter] = useState<AlarmHistoryFilter>('ALL');

  const timeline = useMemo(() => buildAlarmTimeline([alarms]), [alarms]);
  const epochMs = useMemo(() => timelineEpoch(timeline), [timeline]);
  const visible = useMemo(() => filterTimeline(timeline, filter), [timeline, filter]);

  const activeCount = useMemo(() => timeline.filter((e) => !e.cleared).length, [timeline]);
  const clearedCount = timeline.length - activeCount;

  return (
    <section
      data-testid="alarm-history-modal"
      role={hostedByModal ? undefined : "dialog"}
      aria-modal={hostedByModal ? undefined : true}
      aria-label={hostedByModal ? undefined : "Alarm history review"}
      ref={dialogRef}
      tabIndex={-1}
      className="od-dialog-backdrop fixed inset-0 z-50 flex items-center justify-center p-4 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mcc-info"
    >
      <div className="od-dialog-surface flex min-w-0 flex-col w-full max-w-4xl max-h-[85dvh]">
        <header className="od-dialog-header flex items-start gap-3 px-4 py-4 sm:px-6">
          <History className="mt-1 size-5 shrink-0 text-mcc-info" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <h2 className="text-xl font-semibold text-mcc-text">Alarm history</h2>
            <p className="text-sm text-mcc-dim">Alarm lifecycle for this mission run</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close alarm history"
            data-testid="alarm-history-close"
            className="od-icon-button shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </header>

        <div className="grid grid-cols-2 divide-x divide-mcc-line border-b border-mcc-line bg-mcc-panel2" aria-live="polite">
          <div className="px-4 py-3 sm:px-6">
            <div className="text-sm text-mcc-dim">Active alarms</div>
            <div className="font-mono text-2xl tabular-nums text-mcc-text">{activeCount}</div>
          </div>
          <div className="px-4 py-3 sm:px-6">
            <div className="text-sm text-mcc-dim">Cleared alarms</div>
            <div className="font-mono text-2xl tabular-nums text-mcc-text">{clearedCount}</div>
          </div>
        </div>

        {/* Filter row (ALL / ACTIVE / CLEARED) */}
        <div
          role="group"
          aria-label="Filter alarm history"
          className="flex flex-wrap items-center gap-2 px-4 py-3 sm:px-6 border-b border-mcc-line"
        >
          {FILTERS.map((f) => (
            <button
              key={f}
              type="button"
              onClick={() => setFilter(f)}
              aria-pressed={filter === f}
              aria-label={f}
              className={filterButtonClass(filter === f)}
            >
              {f[0]}{f.slice(1).toLowerCase()}
            </button>
          ))}
          <span className="text-sm tabular-nums text-mcc-dim sm:ml-auto">
            {visible.length} shown
          </span>
        </div>

        {/* Timeline table. The scrollable region below is `overflow-y-auto` alone in
            the pre-fix markup: that gives mouse-wheel scrolling only, so a
            keyboard user who tabs into this dialog had no way to reach rows
            below the fold and a long mission's history was unreachable without
            a mouse. tabIndex={0} makes the region itself focusable so arrow and
            Page keys scroll it, and role+aria-label name it for assistive tech
            (K3R-51). */}
        {visible.length === 0 ? (
          <div className="flex-1 px-4 py-10 text-center text-sm text-mcc-dim">
            {timeline.length === 0 ? 'No alarms recorded this mission' : 'No alarms match this filter'}
          </div>
        ) : (
          <div
            className="flex-1 min-h-0 min-w-0 overflow-x-auto overflow-y-auto scroll-pt-12 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mcc-info"
            tabIndex={0}
            role="region"
            aria-label="Alarm lifecycle history"
            data-testid="alarm-history-scroll"
          >
            <table className="w-full min-w-[36rem] text-left text-sm border-collapse">
              <thead className="sticky top-0 bg-mcc-panel2">
                <tr className="text-mcc-dim">
                  <th scope="col" className="px-4 py-3 border-b border-mcc-line w-24">Time</th>
                  <th scope="col" className="px-4 py-3 border-b border-mcc-line w-16">Severity</th>
                  <th scope="col" className="px-4 py-3 border-b border-mcc-line">Alarm</th>
                  <th scope="col" className="px-4 py-3 border-b border-mcc-line w-20">Subsystem</th>
                  <th scope="col" className="px-4 py-3 border-b border-mcc-line">Transitions</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((e) => (
                  <tr
                    key={`${e.id}-${e.lifecycleIndex}-${e.raisedMs ?? 'na'}`}
                    data-testid="alarm-history-row"
                    className={e.cleared ? 'bg-mcc-void/25' : ''}
                  >
                    <td className="px-4 py-3 border-b border-mcc-line/50 font-mono text-mcc-text tabular-nums align-top">
                      {formatTransitionTime(e.raisedMs, epochMs)}
                    </td>
                    <td className="px-4 py-3 border-b border-mcc-line/50 align-top">
                      <SeverityChip severity={e.severity} />
                    </td>
                    <td className="px-4 py-3 border-b border-mcc-line/50 text-mcc-text align-top">
                      <span className="block break-words font-semibold" title={e.title}>{e.title}</span>
                      <span className="block break-all font-mono text-mcc-dim text-xs">{e.id}</span>
                    </td>
                    <td className="px-4 py-3 border-b border-mcc-line/50 text-mcc-dim uppercase align-top">
                      {e.subsystem}
                    </td>
                    <td className="px-4 py-3 border-b border-mcc-line/50 align-top">
                      <TransitionsCell entry={e} epochMs={epochMs} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Footer note — honesty about missing timestamps */}
        <div className="px-4 py-3 sm:px-6 border-t border-mcc-line text-sm text-mcc-dim">
          '—' marks transitions without a recorded time; stamped ACK/CLEAR times show
          their T+ and the ack latency in parentheses (acknowledgedAt − raisedAt, one clock).
        </div>
      </div>
    </section>
  );
};

export default AlarmHistoryModal;
