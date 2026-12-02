/**
 * C06 (2026-09-19): Alarm History Review modal — post-scenario timeline of
 * alarms for the current mission run.
 *
 * Markup + local state only: all merging/sorting/filtering lives in the pure
 * alarmHistory module (unit-tested), same discipline as MasterAlarmPanel +
 * alarmLogic. This window is NOT in the modal registry, so it renders its own
 * fixed overlay and must therefore declare the dialog semantics itself — the
 * shared <Modal> primitive in ModalLayer only wraps registry-owned dialogs.
 * The overlay root below carries role="dialog" + aria-modal="true" to match
 * what it actually paints. (Esc-to-close stays with the host window manager.)
 *
 * Data reality (honesty contract): AlarmItem carries ONE timestamp (raise
 * time). ACK/CLEAR transition times are unknown to the data model, so those
 * cells render '—' rather than a fabricated clock. Alarms observed without a
 * usable timestamp sort to the end of the timeline, also with '—'.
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
  onClose: () => void;
}

const FILTERS: readonly AlarmHistoryFilter[] = ['ALL', 'ACTIVE', 'CLEARED'];

const filterButtonClass = (selected: boolean): string =>
  `px-2.5 py-1 border text-[10px] font-mono font-bold tracking-widest transition-colors ${
    selected
      ? 'border-mcc-info bg-mcc-info/15 text-mcc-info'
      : 'border-mcc-line bg-mcc-panel2 text-mcc-dim hover:bg-mcc-line hover:text-mcc-text'
  }`;

// severityChipClass / SEVERITY_LABEL now come from the shared ui primitive
// (architecture pass — this file and MasterAlarmPanel carried identical
// ternaries).

const TRANSITION_STYLE: Record<string, string> = {
  RAISED: 'text-mcc-critical',
  ACK: 'text-mcc-info',
  CLEAR: 'text-mcc-nominal',
};

/** Compact transitions cell: "T+00:12 RAISED · — ACK · — CLEAR". */
const TransitionsCell: React.FC<{ entry: AlarmTimelineEntry; epochMs: number | null }> = ({
  entry,
  epochMs,
}) => (
  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
    {/* Keyed on the transition's ordinal within THIS entry, not the array index
        alone: React reuses DOM nodes by key, and with a bare `i` the cell for a
        RAISED that later gains an ACK and a CLEAR reused the first span's node
        for the new event, so the transition text could momentarily render under
        the previous event's styling before the browser settled (K3R-52). The
        id+transition pair is unique per lifecycle event and stable across
        re-renders. */}
    {entry.events.map((ev) => (
      <span key={`${entry.id}-${ev.transition}`} className="whitespace-nowrap">
        <span className="text-mcc-text tabular-nums">{formatTransitionTime(ev.atMs, epochMs)}</span>{' '}
        <span className={`font-bold ${TRANSITION_STYLE[ev.transition] ?? 'text-mcc-dim'}`}>
          {ev.transition}
        </span>
      </span>
    ))}
  </div>
);

export const AlarmHistoryModal: React.FC<AlarmHistoryModalProps> = ({ onClose }) => {
  const dialogRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  // MCC a11y (WindowManagerShell:383-421 pattern): Escape closes, initial focus
  // lands on the dialog, and Tab is trapped within it. This modal is NOT a
  // registry modal (no <Modal> primitive), so it must wire these itself.
  useEffect(() => {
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
  }, []);
  // Signature-cached alarm slice — re-renders only on raise/ack/clear, never
  // on the 10 Hz tick. The store keeps the LIVE list (active ∪ cleared);
  // this timeline reviews whatever the current run has surfaced.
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
      role="dialog"
      aria-modal="true"
      aria-label="Alarm history review"
      ref={dialogRef}
      tabIndex={-1}
      // F7: the overlay follows the mcc modal convention
      // (bg-mcc-void/80, as QualificationCertificateModal ships) instead of
      // the raw bg-slate-900/60.
      className="fixed inset-0 z-50 flex items-center justify-center bg-mcc-void/80 p-4 focus:outline-none"
    >
      <div className="flex flex-col w-full max-w-3xl max-h-[85vh] border border-mcc-line bg-mcc-panel shadow-2xl">
        {/* Header */}
        <div className="flex items-center gap-2 px-4 py-3 border-b border-mcc-line">
          <History className="w-4 h-4 text-mcc-info" aria-hidden="true" />
          <h2 className="flex-1 text-sm font-mono font-bold tracking-widest text-mcc-text">
            ALARM HISTORY — MISSION TIMELINE
          </h2>
          <span className="text-[10px] font-mono text-mcc-dim" aria-live="polite">
            {activeCount} ACTIVE · {clearedCount} CLEARED
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close alarm history"
            data-testid="alarm-history-close"
            className="p-1 border border-mcc-line bg-mcc-panel2 hover:bg-mcc-line text-mcc-text transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Filter row (ALL / ACTIVE / CLEARED) */}
        <div
          role="group"
          aria-label="Filter alarm history"
          className="flex items-center gap-1.5 px-4 py-2 border-b border-mcc-line"
        >
          {FILTERS.map((f) => (
            <button
              key={f}
              type="button"
              onClick={() => setFilter(f)}
              aria-pressed={filter === f}
              className={filterButtonClass(filter === f)}
            >
              {f}
            </button>
          ))}
          <span className="ml-auto text-[10px] font-mono text-mcc-dim">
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
          <div className="flex-1 flex items-center justify-center px-4 py-10 text-[11px] font-mono tracking-widest text-mcc-nominal">
            No alarms recorded this mission
          </div>
        ) : (
          <div
            className="flex-1 overflow-y-auto p-2 focus:outline-none focus-visible:ring-1 focus-visible:ring-mcc-info"
            tabIndex={0}
            role="region"
            aria-label="Alarm lifecycle history"
            data-testid="alarm-history-scroll"
          >
            <table className="w-full text-left text-[10px] font-mono border-collapse">
              <thead>
                <tr className="text-mcc-dim tracking-widest">
                  <th scope="col" className="px-2 py-1.5 border-b border-mcc-line w-24">TIME</th>
                  <th scope="col" className="px-2 py-1.5 border-b border-mcc-line w-16">SEV</th>
                  <th scope="col" className="px-2 py-1.5 border-b border-mcc-line">ALARM</th>
                  <th scope="col" className="px-2 py-1.5 border-b border-mcc-line w-20">SUBSYS</th>
                  <th scope="col" className="px-2 py-1.5 border-b border-mcc-line">TRANSITIONS</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((e) => (
                  <tr
                    key={`${e.id}-${e.raisedMs ?? 'na'}`}
                    data-testid="alarm-history-row"
                    className={e.cleared ? 'opacity-60' : ''}
                  >
                    <td className="px-2 py-1.5 border-b border-mcc-line/50 text-mcc-info tabular-nums align-top">
                      {formatTransitionTime(e.raisedMs, epochMs)}
                    </td>
                    <td className="px-2 py-1.5 border-b border-mcc-line/50 align-top">
                      <SeverityChip severity={e.severity} />
                    </td>
                    <td className="px-2 py-1.5 border-b border-mcc-line/50 text-mcc-text align-top">
                      <span className="block truncate" title={e.title}>{e.title}</span>
                      <span className="block text-mcc-dim text-[9px]">{e.id}</span>
                    </td>
                    <td className="px-2 py-1.5 border-b border-mcc-line/50 text-mcc-dim uppercase align-top">
                      {e.subsystem}
                    </td>
                    <td className="px-2 py-1.5 border-b border-mcc-line/50 align-top">
                      <TransitionsCell entry={e} epochMs={epochMs} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Footer note — honesty about missing timestamps */}
        <div className="px-4 py-2 border-t border-mcc-line text-[9px] font-mono text-mcc-dim">
          '—' marks transitions without a recorded time (the alarm model stores the
          raise time only).
        </div>
      </div>
    </section>
  );
};

export default AlarmHistoryModal;
