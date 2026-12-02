/**
 * M04 (2026-09-18): Master Alarm & Annunciator Panel — NASA-style MCC strip.
 *
 * Three-lamp annunciator (CRITICAL red / CAUTION amber / NOMINAL green) with
 * flash-until-ack semantics, MASTER ALARM (silence-all) and ACK (ack-next)
 * buttons wired to twinStore's existing acknowledge path, a compact scrolling
 * alarm list with T+ timestamps and severity chips, and a bell-mute toggle
 * over the aural annunciator (utils/mccTones).
 *
 * Render discipline: subscribes to the alarm list via useTwinAlarms() — the
 * signature-cached slice hook — plus a one-value version slice
 * (MCC F3: the feed-liveness gate; a primitive that moves only on real
 * commits), so this panel re-renders exactly when an alarm is
 * raised/acked/cleared or the feed's first frame lands, never on the 10 Hz
 * telemetry tick. All derivation lives in the pure alarmLogic module
 * (unit-tested); this file is markup + effects only.
 *
 * A04 audit fixes (2026-09-19):
 *  - MAJOR-M4: tones are consumed via ref-counted acquire/release with a
 *    per-mount owner token, so unmounting one panel (or one of two duplicate
 *    windows) never silences another panel's live bells.
 *  - MINOR-m2: twinStore acks are async (worker RPC), so a fast double-click
 *    used to re-target the SAME alarm. A local pendingAck set holds ids
 *    until the snapshot reflects them.
 *  - MINOR-m6: lamps read as role="img", the alarm list as a polite log.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bell, BellOff } from 'lucide-react';
import { twinStore } from '../../state/twinStore';
import { useTwinAlarms, useTwinSlice } from '../../state/twinStoreHooks';
import type { AlarmItem } from '../../types/satellite';
import { mccTones } from '../../utils/mccTones';
import {
  computePanelState,
  formatAlarmTPlus,
  missionEpochFor,
  nextAckTarget,
  allAckTargets,
  sortForDisplay,
  type AlarmPanelState,
  type LampState,
} from './alarmLogic';
import { buildAnnouncement, type AlarmAnnouncement } from './alarmAnnounce';
import { SeverityChip } from '../ui/SeverityChip';
import { getRoomRole, isRoomConnected } from '../../services/socketService';
import { consoleAccess } from './commandConsoleLogic';
import { isEditableTarget } from './windowUiMath';

export interface MasterAlarmPanelProps {
  /** Optional wrapper classes (sizing/placement is the integrator's call). */
  className?: string;
}

/**
 * MCC F3: the twinStore's cold-seed snapshot version (twinStore.ts:219 —
 * `version: 1` at construction). The commit counter only moves past this when
 * a real commit lands (the transport ingest or a post-feed mutation), so
 * `version === FEED_COLD_SEED_VERSION` is exactly "no frame was ever
 * committed" — the one deterministic "absent feed" signal the store exposes.
 * Duplicated as a named constant rather than imported so the panel does not
 * couple to store internals beyond the public snapshot field.
 */
const FEED_COLD_SEED_VERSION = 1;

// ── lamp cell ────────────────────────────────────────────────────────────────
interface LampProps {
  label: string;
  state: LampState;
  /** Tailwind classes for the LIT (steady) lamp face. */
  litClass: string;
  /** Tailwind text color when lit. */
  textClass: string;
  testId: string;
}

const Lamp: React.FC<LampProps> = ({ label, state, litClass, textClass, testId }) => {
  const lit = state !== 'OFF';
  return (
    <div
      data-testid={testId}
      data-lamp-state={state}
      role="img"
      className="flex flex-col items-center justify-center gap-1 px-2 py-1.5 border border-mcc-line bg-mcc-void select-none"
      aria-label={`${label} lamp ${state.toLowerCase()}`}
    >
      <span
        className={`w-8 h-8 rounded-full border-2 transition-colors duration-150 ${
          lit
            ? `${litClass} border-white/30 ${
                testId === 'lamp-nominal'
                  ? 'opacity-75'
                  : 'shadow-[0_0_14px_2px_rgba(255,255,255,0.15)]'
              } ${state === 'FLASH' ? 'animate-pulse motion-reduce:animate-none' : ''}`
            : 'bg-mcc-panel2 border-mcc-line opacity-40'
        }`}
      />
      <span
        className={`text-[9px] font-mono font-bold tracking-widest ${
          lit ? textClass : 'text-mcc-dim'
        } ${state === 'FLASH' ? 'animate-pulse motion-reduce:animate-none' : ''}`}
      >
        {label}
      </span>
    </div>
  );
};

// ── alarm row ────────────────────────────────────────────────────────────────
// SeverityChip moved to components/ui/SeverityChip.tsx (architecture pass):
// the same ternary was duplicated in AlarmHistoryModal, VoiceLoop, GoNoGoPoll
// and CommandConsole — one home now.

const AlarmRow: React.FC<{
  alarm: AlarmItem;
  epochMs: number | null;
  onAck: (id: string) => void;
}> = ({ alarm, epochMs, onAck }) => (
  <li className="flex items-center gap-2 px-2 py-1 rounded border border-mcc-line bg-mcc-panel2 text-[10px] font-mono">
    <span
      className="text-mcc-info tabular-nums shrink-0"
      title={epochMs === null ? 'No mission epoch — elapsed time unknown' : undefined}
    >
      {/* Honesty (same rule as AlarmHistoryModal): with no epoch there is no
          T+ value to print. The old literal 'T+00:00:00' FABRICATED a
          zero-met readout; the alarm's own timestamp is unknown instead. */}
      {epochMs === null ? '—' : formatAlarmTPlus(alarm, epochMs)}
    </span>
    <SeverityChip severity={alarm.severity} />
    <span className="text-mcc-dim uppercase shrink-0">[{alarm.subsystem}]</span>
    <span className="text-mcc-text truncate flex-1" title={alarm.message}>
      {alarm.title}
    </span>
    {alarm.acknowledged ? (
      <span className="text-mcc-dim shrink-0">ACK</span>
    ) : (
      <button
        type="button"
        onClick={() => onAck(alarm.id)}
        className="shrink-0 px-1.5 py-0.5 rounded border border-mcc-line bg-mcc-panel hover:bg-mcc-panel2 text-mcc-text font-bold"
        aria-label={`Acknowledge ${alarm.title}`}
      >
        ACK
      </button>
    )}
  </li>
);

// ── panel ────────────────────────────────────────────────────────────────────
export const MasterAlarmPanel: React.FC<MasterAlarmPanelProps> = ({ className = '' }) => {
  // Fine-grained slice: re-renders only on alarm raise/ack/clear transitions.
  const alarms = useTwinAlarms();
  const panel = useMemo(() => computePanelState(alarms), [alarms]);
  const visible = useMemo(() => sortForDisplay(alarms), [alarms]);

  // HONESTY (audit): is there an alarm FEED at all?
  //
  // `panel.nominal` is `activeCount === 0` — an empty list for ANY reason. The
  // twin seeds `alarms: []` at cold start, so before the console runs this panel
  // lit the green NOMINAL lamp and printed ALL SYSTEMS NOMINAL from a feed no
  // one had ever received. That is the "green all-clear from absent data"
  // class, and the annunciator must not claim all-clear from it — it shows the
  // explicit unavailable state below.
  //
  // MCC F3 (2026-12-02): the gate used to be `useMissionClock().running` —
  // countdown state. That is the WRONG signal, and the review caught it in
  // flight: the twin ticker and the boot fault run INDEPENDENTLY of BEGIN
  // COUNTDOWN (hooks/useSatelliteState.ts:36-42 arms a ~1.5 s startup fault
  // at mount), so a fresh pre-countdown MCC boot rang the bells for a live
  // crit alarm while this panel printed "NO DOWNLINK — ALARM FEED UNAVAILABLE"
  // and kept the NOMINAL lamp dark — the exact dishonesty this gate exists to
  // prevent, pointed the wrong way. Conversely a counting-down clock proves
  // nothing about the twin transport: a stopped worker mid-countdown feeds
  // this panel nothing.
  //
  // The honest signal is the TWIN SNAPSHOT's own provenance: `version` is the
  // store's commit counter and starts at its cold seed (1, twinStore.ts:219);
  // it only moves past the seed when a real commit lands (the transport
  // ingest at :543 or a post-feed mutation). `version === 1` therefore means
  // "no frame has ever been committed" — a genuinely absent feed, regardless
  // of what the mission clock is doing. What this deliberately does NOT do is
  // time-based staleness: no freshness timestamp is exposed by the store, and
  // inventing one here would re-render this panel on a timer and guess at an
  // age threshold. The countdown flag is no longer consulted at all.
  const feedVersion = useTwinSlice((s) => s.version, (v) => String(v));
  const hasDownlink = feedVersion > FEED_COLD_SEED_VERSION;

  // T+ epoch anchor: first (earliest) alarm of the run; sticky while alarms
  // remain — never drifts forward as old alarms clear — and released back to
  // null once the list empties so a fresh run re-anchors at its own first
  // alarm (A04 MINOR-m3; the rule lives in missionEpochFor, unit-tested).
  // M11 NIT-1 fix: the sticky-epoch fold is no longer a per-render ref write —
  // it is a one-time mount initializer plus an effect keyed on `alarms` (see
  // below), so it recomputes only on real alarm-list changes.
  //
  // W59 (first-paint): the epoch is LAZY-INITIALISED from the same fold at
  // mount — `useState(() => missionEpochFor(alarms, null))` — so the FIRST
  // committed frame already carries the real T+ stamp for a board that had
  // alarms at mount. The old `useState(null)` + effect form computed the epoch
  // only in a passive effect, which runs AFTER paint, so frame 1 rendered every
  // row "—" and the stamp appeared one frame late. The initializer is React's
  // own "run once, memoised" mount-time creation — it is NOT a per-render fold,
  // so the lint rationale for leaving the fold out of the render body stands:
  // it runs exactly once, on the mount render, and is rolled back with that
  // render if it is thrown away. The effect below still owns every
  // [alarms]-driven update after mount.
  const [epochMs, setEpochMs] = useState<number | null>(() => missionEpochFor(alarms, null));
  // W59 (react/refs): the sticky epoch was folded inside a useMemo that both READ
  // `epochRef.current` and WROTE it back during render. That is a real staleness
  // bug, not a style nit: the fold depends on the PREVIOUS render's value, so the
  // value the operator saw could be one render behind the alarms list driving it,
  // and under React 18/19's repeated render passes (StrictMode, concurrent
  // interruption/restart) the memo can run more than once per commit — and a
  // ref write is NOT rolled back when a render is thrown away. `missionEpochFor`
  // is MIN-dominant (it never returns a value above min(previous, alarms)), so a
  // discarded speculative pass could still permanently move the epoch forward.
  //
  // The epoch is deliberately EXCLUDED from the effect dependency array below —
  // not an oversight. Keying the effect on epochMs would feed the fold its own
  // output: `missionEpochFor` is idempotent for a sticky epoch (min(prev, same
  // alarms) === prev, so no setState and no loop), but if it ever returned a
  // different value the effect would retrigger and the fold would keep walking.
  // Keying on `alarms` — the only thing that can legitimately change the answer —
  // gives exactly one recomputation per alarm-list transition.
  useEffect(() => {
    setEpochMs((prev) => missionEpochFor(alarms, prev));
  }, [alarms]);

  // Bell mute (mirrors the mccTones singleton so header/panel stay in sync).
  const [muted, setMuted] = useState<boolean>(mccTones.isMuted());
  useEffect(() => mccTones.subscribe(setMuted), []);

  // A04 M4: per-mount owner token — the annunciator ref-counts consumers,
  // so this instance's acquire/release can never silence a sibling window.
  //
  // W59 (react/refs): this WAS `const toneOwner = useRef<object>({}).current;` —
  // a ref read during render, flagged 4x by the rule. The token's entire job is
  // to be a per-mount identity for mccTones' `Map<AnnunciatorTone, Set<ToneOwner>>`
  // ref-count, and the value never needs to be render data at all. useState's
  // lazy initialiser produces the identical "computed once, then frozen" lifetime
  // with no ref read: both give an object created once per mount and stable for
  // the component's whole life, which is the only property acquire/release needs
  // (Set.has is by identity). StrictMode double-mount behaves the same way in both
  // forms, since the mount-phase cleanup already releases the token.
  const [toneOwner] = useState<object>(() => ({}));

  // Aural annunciator: loop follows unacked counts; ACK/mute stops it. Re-runs
  // on mute flips so unmuting re-arms still-unacked tones.
  const { unackedCritical, unackedCaution } = panel;
  useEffect(() => {
    if (unackedCritical > 0) mccTones.acquire(toneOwner, 'critical');
    else mccTones.release(toneOwner, 'critical');
    if (unackedCaution > 0) mccTones.acquire(toneOwner, 'caution');
    else mccTones.release(toneOwner, 'caution');
  }, [unackedCritical, unackedCaution, muted, toneOwner]);

  // Retire THIS instance's tone interest on unmount (other panels' live
  // consumers keep ringing — A04 MAJOR-M4; the old stopAll() killed them).
  useEffect(() => () => mccTones.release(toneOwner), [toneOwner]);

  // A04 m2: acknowledgeAlarm is an async worker RPC — until the snapshot
  // reflects an ack, the alarms list still reads it unacked. Hold the ids
  // this panel has fired acks for so a double-click can't re-target the
  // same alarm; the effect below drops them once the store catches up (or
  // once they leave the list entirely).
  const pendingAckRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const pending = pendingAckRef.current;
    if (pending.size === 0) return;
    const live = new Map(alarms.map((a) => [a.id, a.acknowledged] as const));
    for (const id of [...pending]) {
      const acked = live.get(id);
      if (acked === true || acked === undefined) pending.delete(id);
    }
  }, [alarms]);

  // G01: assertive screen-reader annunciation. The alarm LIST is a polite log
  // (right for review), but a NEW raise and the return-to-nominal must be
  // SPOKEN, not just painted — the flashing lamp + bell are invisible to AT.
  // The decision lives in the pure alarmAnnounce module (unit-tested); this
  // effect only diffs alarm identities and feeds the result into the sr-only
  // live region rendered below.
  const [announcement, setAnnouncement] = useState<AlarmAnnouncement | null>(null);
  const announcedRef = useRef<Set<string>>(new Set());
  const seededRef = useRef(false);
  const prevPanelRef = useRef<AlarmPanelState | null>(null);

  useEffect(() => {
    // First commit adopts the session's in-flight alarms SILENTLY (the list and
    // tones already describe them) — mirrors voiceSession.boot: no replay storm.
    if (!seededRef.current) {
      seededRef.current = true;
      for (const a of alarms) if (!a.cleared && !a.acknowledged) announcedRef.current.add(a.id);
      prevPanelRef.current = panel;
      return;
    }
    // FORGET alarms that are no longer live. The engine reuses STABLE alarm ids
    // across clear cycles (physicsEngine.ts:944 'adcs_rw2_critical', :988, :1010,
    // :1034), so a set that only ever `add`s remembers a fault that was cleared
    // and re-injected — the lamp flashes but the bell NEVER rings again for the
    // rest of the session. Prune on BOTH signals: an explicit `cleared` flag
    // (a single alarm acknowledged/cleared) and absence from the list (the
    // whole-list wipe in `clearAllFaults`).
    const liveAlarmIds = new Set(alarms.filter((a) => !a.cleared).map((a) => a.id));
    for (const id of announcedRef.current) {
      if (!liveAlarmIds.has(id)) announcedRef.current.delete(id);
    }

    const newlyRaised = alarms.filter(
      (a) => !a.cleared && !a.acknowledged && !announcedRef.current.has(a.id),
    );
    for (const a of newlyRaised) announcedRef.current.add(a.id);

    const msg = buildAnnouncement({
      prevPanel: prevPanelRef.current,
      nextPanel: panel,
      newlyRaised,
    });
    prevPanelRef.current = panel;
    if (msg) setAnnouncement(msg);
  }, [alarms, panel]);

  /**
   * Seat authority for acknowledging alarms.
   *
   * Ack is a MUTATION of the spacecraft's alarm state, but it was reachable
   * from any seat: an OBSERVER could open a master-alarm window and press ACK,
   * dropping the alarm on their LOCAL twin while the host's twin still carried
   * it — so the two consoles in the same room now disagree about the state of
   * the spacecraft. The command path already gates on `consoleAccess`; reuse
   * that single policy rather than inventing a second one.
   */
  const [ackRefusal, setAckRefusal] = useState<string | null>(null);
  const permitAck = useCallback((): boolean => {
    const access = consoleAccess(getRoomRole(), isRoomConnected());
    if (access.canUplink) {
      setAckRefusal(null);
      return true;
    }
    setAckRefusal(`Acknowledge not permitted for this seat (${access.label}).`);
    return false;
  }, []);

  /**
   * Ack targets come from the SAME `alarms` list the panel renders from.
   *
   * The pre-fix version called `twinStore.getSnapshot().alarms` here while the
   * visible list came from the `useTwinAlarms()` subscription. Those are two
   * different reads of the same store: a window mounted before the last snapshot
   * arrived (or one whose subscription had not yet flushed) rendered the old
   * board while its ACK button targeted the new one, so the operator could
   * acknowledge an alarm that was not on the screen they were looking at, and
   * the "next ACK" order could silently disagree with the visible order.
   * Reusing the rendered list makes render and action provably consistent.
   */
  const ackCandidates = useCallback(
    () => alarms.filter((a) => !pendingAckRef.current.has(a.id)),
    [alarms],
  );

  const ackOne = useCallback(() => {
    if (!permitAck()) return;
    const target = nextAckTarget(ackCandidates());
    if (!target) return;
    pendingAckRef.current.add(target.id);
    twinStore.acknowledgeAlarm(target.id);
  }, [ackCandidates, permitAck]);

  const ackId = useCallback((id: string) => {
    if (!permitAck()) return;
    if (pendingAckRef.current.has(id)) return; // double-click guard
    pendingAckRef.current.add(id);
    twinStore.acknowledgeAlarm(id);
  }, [permitAck]);

  const ackAll = useCallback(() => {
    if (!permitAck()) return;
    const ids = allAckTargets(ackCandidates());
    for (const id of ids) pendingAckRef.current.add(id);
    for (const id of ids) twinStore.acknowledgeAlarm(id);
  }, [ackCandidates, permitAck]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key.toLowerCase() !== 'a' || !event.ctrlKey || !event.altKey) return;
      const target = event.target as HTMLElement | null;
      // Any element that legitimately consumes a keystroke excludes the shortcut.
      // The pre-fix guard listed INPUT and TEXTAREA but not SELECT, so while focus
      // sat in a <select> the Ctrl+Alt+A still silenced the whole board — an
      // acknowledgement the operator could not see happen and could not undo.
      // windowUiMath.keymapFor makes the same omission (K3-61); this is the
      // panel-local copy of the rule.
      // R-HK-5: the hand-rolled 4-tag copy is gone — one shared rule
      // (windowUiMath.isEditableTarget: chords are editable-only).
      if (isEditableTarget(target)) {
        return;
      }
      event.preventDefault();
      ackAll();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [ackAll]);

  const hasUnacked = panel.masterLampState === 'FLASH';

  return (
    <section
      data-testid="master-alarm-panel"
      aria-label="Master alarm and annunciator panel"
      className={`flex flex-col gap-2 p-2 border border-mcc-line bg-mcc-panel font-mono ${className}`}
    >
      {/* G01: visually-hidden live region — raises spoken assertively (alert),
          the return-to-nominal spoken politely (status). */}
      {announcement && (
        <span
          data-testid="alarm-announcer"
          role={announcement.assertive ? 'alert' : 'status'}
          className="sr-only"
        >
          {announcement.text}
        </span>
      )}

      {/* Annunciator strip: 3 lamps + controls */}
      <div className="flex items-stretch gap-2">
        <div className="grid grid-cols-3 gap-1.5 flex-1">
          <Lamp
            label="CRITICAL"
            state={panel.criticalLampState}
            litClass="bg-mcc-critical"
            textClass="text-mcc-critical"
            testId="lamp-critical"
          />
          <Lamp
            label="CAUTION"
            state={panel.cautionLampState}
            litClass="bg-mcc-caution"
            textClass="text-mcc-caution"
            testId="lamp-caution"
          />
          <Lamp
            label="NOMINAL"
            state={hasDownlink && panel.nominal ? 'STEADY' : 'OFF'}
            litClass="bg-mcc-nominal"
            textClass="text-mcc-nominal"
            testId="lamp-nominal"
          />
        </div>
      </div>

      {/* Control row: MASTER ALARM (silence-all) / ACK (next) / bell mute */}
      <div className="flex items-stretch gap-1.5">
        <button
          type="button"
          data-testid="master-alarm-btn"
          onClick={ackAll}
          disabled={!hasUnacked}
          aria-label="Master alarm: acknowledge all and silence tones"
          className={`flex-1 px-2 py-1.5 border text-[11px] font-bold tracking-widest transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent ${
            hasUnacked
              ? 'border-mcc-critical bg-mcc-critical/20 text-mcc-critical hover:bg-mcc-critical/30 animate-pulse motion-reduce:animate-none'
              : 'border-mcc-line bg-mcc-panel2 text-mcc-dim cursor-default'
          }`}
        >
          MASTER ALARM
        </button>
        <button
          type="button"
          data-testid="ack-btn"
          onClick={ackOne}
          disabled={!hasUnacked}
          aria-label="Acknowledge next alarm (highest severity, oldest first)"
          className={`flex-1 px-2 py-1.5 border text-[11px] font-bold tracking-widest transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent ${
            hasUnacked
              ? 'border-mcc-info bg-mcc-info/10 text-mcc-info hover:bg-mcc-info/20'
              : 'border-mcc-line bg-mcc-panel2 text-mcc-dim cursor-default'
          }`}
        >
          ACK
        </button>
        <button
          type="button"
          data-testid="mute-bell-btn"
          onClick={() => mccTones.toggleMute()}
          aria-label={muted ? 'Unmute aural annunciator' : 'Mute aural annunciator'}
          title={muted ? 'Bells OFF' : 'Bells ON'}
          className={`px-2.5 border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent ${
            muted
              ? 'border-mcc-line bg-mcc-panel2 text-mcc-dim'
              : 'border-mcc-info/50 bg-mcc-info/10 text-mcc-info'
          }`}
        >
          {muted ? <BellOff className="w-4 h-4" /> : <Bell className="w-4 h-4" />}
        </button>
      </div>

      {/* A refused acknowledge must be VISIBLE. Silently dropping the click
          leaves the operator believing the alarm was cleared. */}
      {ackRefusal && (
        <p
          data-testid="ack-status"
          role="status"
          className="px-2 py-1 text-[10px] tracking-wider text-mcc-caution border border-mcc-caution/50 bg-mcc-caution/10 rounded"
        >
          {ackRefusal}
        </p>
      )}

      {/* Alarm list: with no downlink, any stored alarms are last-known values,
          not a live feed. The list keeps showing what it has (it is still
          information) but the panel states plainly that the feed is absent, so
          an empty log can never be read as "all systems nominal". */}
      <div
        data-testid="alarm-list"
        role="log"
        aria-live="polite"
        // A scrollable region must be reachable by keyboard. Without tabIndex the
        // alarm log can only be scrolled with a pointer, so a keyboard-only
        // operator cannot review the alarms they are being shown.
        tabIndex={0}
        className="max-h-44 overflow-y-auto rounded border border-mcc-line bg-mcc-void p-1"
        aria-label="Active alarm list"
      >
        {!hasDownlink && (
          <div
            data-testid="alarm-feed-status"
            role="status"
            className="px-2 py-2 text-[10px] text-mcc-caution tracking-widest"
          >
            NO DOWNLINK — ALARM FEED UNAVAILABLE
          </div>
        )}
        {visible.length === 0 ? (
          hasDownlink ? (
            <div className="px-2 py-2 text-[10px] text-mcc-nominal tracking-widest">
              ALL SYSTEMS NOMINAL
            </div>
          ) : null
        ) : (
          <ul className="space-y-1">
            {visible.map((a) => (
              <AlarmRow key={a.id} alarm={a} epochMs={epochMs} onAck={ackId} />
            ))}
          </ul>
        )}
      </div>
    </section>
  );
};

export default MasterAlarmPanel;
