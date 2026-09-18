/**
 * M04 (2026-09-18): Master Alarm & Annunciator Panel — NASA-style MCC strip.
 *
 * Three-lamp annunciator (CRITICAL red / CAUTION amber / NOMINAL green) with
 * flash-until-ack semantics, MASTER ALARM (silence-all) and ACK (ack-next)
 * buttons wired to twinStore's existing acknowledge path, a compact scrolling
 * alarm list with T+ timestamps and severity chips, and a bell-mute toggle
 * over the aural annunciator (utils/mccTones).
 *
 * Render discipline: subscribes ONLY via useTwinAlarms() — the signature-
 * cached slice hook — so this panel re-renders exactly when an alarm is
 * raised/acked/cleared, never on the 10 Hz telemetry tick. All derivation
 * lives in the pure alarmLogic module (unit-tested); this file is markup +
 * effects only.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bell, BellOff } from 'lucide-react';
import { twinStore } from '../../state/twinStore';
import { useTwinAlarms } from '../../state/twinStoreHooks';
import type { AlarmItem } from '../../types/satellite';
import { mccTones } from '../../utils/mccTones';
import {
  computePanelState,
  formatAlarmTPlus,
  missionEpochFor,
  nextAckTarget,
  allAckTargets,
  sortForDisplay,
  type LampState,
} from './alarmLogic';

export interface MasterAlarmPanelProps {
  /** Optional wrapper classes (sizing/placement is the integrator's call). */
  className?: string;
}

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
      className="flex flex-col items-center justify-center gap-1 px-2 py-1.5 rounded-md border border-mcc-line bg-mcc-void select-none"
      aria-label={`${label} lamp ${state.toLowerCase()}`}
    >
      <span
        className={`w-8 h-8 rounded-full border-2 transition-colors duration-150 ${
          lit
            ? `${litClass} border-white/30 shadow-[0_0_14px_2px_rgba(255,255,255,0.15)] ${
                state === 'FLASH' ? 'animate-pulse' : ''
              }`
            : 'bg-mcc-panel2 border-mcc-line opacity-40'
        }`}
      />
      <span
        className={`text-[9px] font-mono font-bold tracking-widest ${
          lit ? textClass : 'text-mcc-dim'
        } ${state === 'FLASH' ? 'animate-pulse' : ''}`}
      >
        {label}
      </span>
    </div>
  );
};

// ── alarm row ────────────────────────────────────────────────────────────────
const SeverityChip: React.FC<{ severity: AlarmItem['severity'] }> = ({ severity }) => {
  const cls =
    severity === 'emergency'
      ? 'bg-mcc-critical/20 text-mcc-critical border-mcc-critical'
      : severity === 'critical'
        ? 'bg-mcc-critical/10 text-mcc-critical border-mcc-critical/60'
        : 'bg-mcc-caution/10 text-mcc-caution border-mcc-caution/60';
  const label = severity === 'emergency' ? 'EMRG' : severity === 'critical' ? 'CRIT' : 'CAUT';
  return (
    <span className={`shrink-0 px-1 py-0.5 rounded border text-[9px] font-mono font-bold ${cls}`}>
      {label}
    </span>
  );
};

const AlarmRow: React.FC<{
  alarm: AlarmItem;
  epochMs: number | null;
  onAck: (id: string) => void;
}> = ({ alarm, epochMs, onAck }) => (
  <li className="flex items-center gap-2 px-2 py-1 rounded border border-mcc-line bg-mcc-panel2 text-[10px] font-mono">
    <span className="text-mcc-info tabular-nums shrink-0">
      {epochMs === null ? 'T+00:00:00' : formatAlarmTPlus(alarm, epochMs)}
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

  // T+ epoch anchor: first (earliest) alarm of the run; sticky — never drifts
  // forward as old alarms clear. M11 NIT-1 fix: the sticky-epoch fold lives
  // in a useMemo keyed on `alarms` (recomputed only on real alarm changes)
  // instead of mutating a ref unconditionally during every render pass.
  const epochRef = useRef<number | null>(null);
  const epochMs = useMemo(() => {
    const next = missionEpochFor(alarms, epochRef.current);
    epochRef.current = next;
    return next;
  }, [alarms]);

  // Bell mute (mirrors the mccTones singleton so header/panel stay in sync).
  const [muted, setMuted] = useState<boolean>(mccTones.isMuted());
  useEffect(() => mccTones.subscribe(setMuted), []);

  // Aural annunciator: loop follows unacked counts; ACK/mute stops it. Re-runs
  // on mute flips so unmuting re-arms still-unacked tones.
  const { unackedCritical, unackedCaution } = panel;
  useEffect(() => {
    if (unackedCritical > 0) mccTones.start('critical');
    else mccTones.stop('critical');
    if (unackedCaution > 0) mccTones.start('caution');
    else mccTones.stop('caution');
  }, [unackedCritical, unackedCaution, muted]);

  // Stop tones when the panel unmounts (the singleton owns nothing otherwise).
  useEffect(() => () => mccTones.stopAll(), []);

  const ackOne = useCallback(() => {
    const target = nextAckTarget(twinStore.getSnapshot().alarms);
    if (target) twinStore.acknowledgeAlarm(target.id);
  }, []);

  const ackId = useCallback((id: string) => {
    twinStore.acknowledgeAlarm(id);
  }, []);

  const ackAll = useCallback(() => {
    const ids = allAckTargets(twinStore.getSnapshot().alarms);
    for (const id of ids) twinStore.acknowledgeAlarm(id);
  }, []);

  const hasUnacked = panel.masterLampState === 'FLASH';

  return (
    <section
      data-testid="master-alarm-panel"
      aria-label="Master alarm and annunciator panel"
      className={`flex flex-col gap-2 p-2 rounded-lg border border-mcc-line bg-mcc-panel font-mono ${className}`}
    >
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
            state={panel.nominal ? 'STEADY' : 'OFF'}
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
          className={`flex-1 px-2 py-1.5 rounded border text-[10px] font-bold tracking-widest transition-colors ${
            hasUnacked
              ? 'border-mcc-critical bg-mcc-critical/20 text-mcc-critical hover:bg-mcc-critical/30 animate-pulse'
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
          className={`flex-1 px-2 py-1.5 rounded border text-[10px] font-bold tracking-widest transition-colors ${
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
          className={`px-2.5 rounded border transition-colors ${
            muted
              ? 'border-mcc-line bg-mcc-panel2 text-mcc-dim'
              : 'border-mcc-info/50 bg-mcc-info/10 text-mcc-info'
          }`}
        >
          {muted ? <BellOff className="w-4 h-4" /> : <Bell className="w-4 h-4" />}
        </button>
      </div>

      {/* Scrolling alarm list — newest on top */}
      <div
        data-testid="alarm-list"
        className="max-h-44 overflow-y-auto rounded border border-mcc-line bg-mcc-void p-1"
        aria-label="Active alarm list"
      >
        {visible.length === 0 ? (
          <div className="px-2 py-2 text-[10px] text-mcc-nominal tracking-widest">
            ALL SYSTEMS NOMINAL
          </div>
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
