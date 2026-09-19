/**
 * M04 (2026-09-18): Master alarm & annunciator panel — PURE logic module.
 *
 * Derives the master-annunciator state machine from the twinStore `AlarmItem`
 * list. No React, no DOM, no store imports (type-only import erased at build)
 * so it is trivially unit-testable and reusable by any surface (header strip,
 * mobile console, debrief replay).
 *
 * NASA/Apollo annunciator semantics implemented here:
 *  - Severity mapping: twinStore's 'emergency' | 'critical' both drive the
 *    red CRITICAL lamp; 'warning' drives the amber CAUTION lamp.
 *  - Lamp state per class: OFF (no active alarms of that class),
 *    FLASH (active + at least one UNACKNOWLEDGED — demands operator action),
 *    STEADY (active but fully acknowledged — fault persists, lit steady).
 *  - MASTER lamp aggregates both classes (any active unacked → FLASH).
 *  - NOMINAL (green) is lit iff there are zero active (uncleared) alarms.
 *  - ACK ordering: highest severity first, oldest-first (FIFO) within a
 *    severity — the operator always clears the most urgent stale alarm.
 */
import type { AlarmItem } from '../../types/satellite';

/** Raw severity vocabulary exposed by twinStore's AlarmItem. */
export type AlarmSeverity = AlarmItem['severity']; // 'warning' | 'critical' | 'emergency'

/** Annunciator lamp classes. */
export type SeverityClass = 'critical' | 'caution';

/** Three-state annunciator lamp. */
export type LampState = 'OFF' | 'STEADY' | 'FLASH';

export interface AlarmPanelState {
  /** Any active (uncleared) emergency/critical alarm. */
  criticalActive: boolean;
  /** Any active (uncleared) warning alarm. */
  cautionActive: boolean;
  /** Zero active alarms of any class (green NOMINAL lamp). */
  nominal: boolean;
  /** Count of active emergency/critical alarms not yet acknowledged. */
  unackedCritical: number;
  /** Count of active warning alarms not yet acknowledged. */
  unackedCaution: number;
  /** Aggregate master lamp (spans both classes). */
  masterLampState: LampState;
  /** Red CRITICAL lamp. */
  criticalLampState: LampState;
  /** Amber CAUTION lamp. */
  cautionLampState: LampState;
  /** Highest severity present among ACTIVE alarms, or null when none. */
  highestSeverity: AlarmSeverity | null;
  /** Active (uncleared) alarm count. */
  activeCount: number;
  /** Raw list length (active + cleared) — informational. */
  totalCount: number;
}

/** Numeric rank for ordering: warning < critical < emergency. */
export function severityRank(sev: AlarmSeverity): number {
  switch (sev) {
    case 'warning':
      return 1;
    case 'critical':
      return 2;
    case 'emergency':
      return 3;
    default:
      return 0;
  }
}

/** Map raw severity onto the two annunciator lamp classes. */
export function severityClass(sev: AlarmSeverity): SeverityClass {
  return sev === 'warning' ? 'caution' : 'critical';
}

/** An alarm is "active" while uncleared (acknowledged ones stay lit steady). */
export function isActiveAlarm(a: AlarmItem): boolean {
  return !a.cleared;
}

/** Lamp state for one class given (activeCount, unackedCount) for that class. */
export function lampStateFor(activeCount: number, unackedCount: number): LampState {
  if (activeCount === 0) return 'OFF';
  return unackedCount > 0 ? 'FLASH' : 'STEADY';
}

/**
 * Full panel derivation. Pure and allocation-light: single pass over the list.
 */
export function computePanelState(alarms: AlarmItem[]): AlarmPanelState {
  let criticalActiveCount = 0;
  let cautionActiveCount = 0;
  let unackedCritical = 0;
  let unackedCaution = 0;
  let highestRank = 0;
  let highestSeverity: AlarmSeverity | null = null;

  for (const a of alarms) {
    if (a.cleared) continue;
    const cls = severityClass(a.severity);
    const rank = severityRank(a.severity);
    if (rank > highestRank) {
      highestRank = rank;
      highestSeverity = a.severity;
    }
    if (cls === 'critical') {
      criticalActiveCount += 1;
      if (!a.acknowledged) unackedCritical += 1;
    } else {
      cautionActiveCount += 1;
      if (!a.acknowledged) unackedCaution += 1;
    }
  }

  const activeCount = criticalActiveCount + cautionActiveCount;
  const unackedTotal = unackedCritical + unackedCaution;

  return {
    criticalActive: criticalActiveCount > 0,
    cautionActive: cautionActiveCount > 0,
    nominal: activeCount === 0,
    unackedCritical,
    unackedCaution,
    masterLampState: lampStateFor(activeCount, unackedTotal),
    criticalLampState: lampStateFor(criticalActiveCount, unackedCritical),
    cautionLampState: lampStateFor(cautionActiveCount, unackedCaution),
    highestSeverity,
    activeCount,
    totalCount: alarms.length,
  };
}

/**
 * ACK ordering: active + unacknowledged alarms, highest severity first,
 * oldest timestamp first within a severity, id as stable tie-break.
 */
export function ackOrder(alarms: AlarmItem[]): AlarmItem[] {
  return alarms
    .filter((a) => !a.cleared && !a.acknowledged)
    .sort(
      (x, y) =>
        severityRank(y.severity) - severityRank(x.severity) ||
        x.timestamp - y.timestamp ||
        (x.id < y.id ? -1 : x.id > y.id ? 1 : 0),
    );
}

/** The alarm the next ACK press should acknowledge (null when nothing due). */
export function nextAckTarget(alarms: AlarmItem[]): AlarmItem | null {
  const order = ackOrder(alarms);
  return order.length > 0 ? order[0] : null;
}

/** IDs the MASTER ALARM (silence-all) press acknowledges in one shot. */
export function allAckTargets(alarms: AlarmItem[]): string[] {
  return ackOrder(alarms).map((a) => a.id);
}

/**
 * Display ordering: all ACTIVE alarms (acked and unacked), newest first —
 * the scrolling alarm list reads top-down as "most recent on top".
 */
export function sortForDisplay(alarms: AlarmItem[]): AlarmItem[] {
  return alarms
    .filter(isActiveAlarm)
    .sort(
      (x, y) =>
        y.timestamp - x.timestamp ||
        severityRank(y.severity) - severityRank(x.severity) ||
        (x.id < y.id ? -1 : x.id > y.id ? 1 : 0),
    );
}

/** Seconds elapsed since an epoch (clamped at 0). */
export function tPlusSeconds(alarmTimestampMs: number, epochMs: number): number {
  return Math.max(0, Math.round((alarmTimestampMs - epochMs) / 1000));
}

/** Mission-elapsed clock: T+HH:MM:SS. */
export function formatTPlus(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hh = String(Math.floor(s / 3600)).padStart(2, '0');
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `T+${hh}:${mm}:${ss}`;
}

/** Combined helper for the list rows: T+ of one alarm relative to an epoch. */
export function formatAlarmTPlus(alarm: AlarmItem, epochMs: number): string {
  return formatTPlus(tPlusSeconds(alarm.timestamp, epochMs));
}

/**
 * Mission epoch for the T+ clock: earliest active-or-not alarm timestamp seen,
 * i.e. the first alarm of the current run anchors T+00:00:00. Returns the
 * smaller of the two candidates so a caller-held previous value stays sticky
 * while alarms remain (the epoch must not drift forward as old alarms clear).
 *
 * A04 MINOR-m3: once the list EMPTIES the epoch is RELEASED (null), so the
 * next run's first alarm re-anchors at its own timestamp instead of inheriting
 * a stale T+ from a mission that is over.
 */
export function missionEpochFor(alarms: AlarmItem[], previousEpochMs: number | null): number | null {
  if (alarms.length === 0) return null;
  let min = previousEpochMs ?? Number.POSITIVE_INFINITY;
  for (const a of alarms) if (a.timestamp < min) min = a.timestamp;
  return Number.isFinite(min) ? min : null;
}

/*
 * ── DOCUMENTED DEBT (A04 MAJOR-M6, 2026-09-19) ──────────────────────────────
 * Alarms never reach `cleared` after the underlying fault recovers: the
 * engine gap is in sim/physicsEngine.ts, which is FROZEN for this fleet round
 * (owned by another builder), so its FDIR latch has no recovery path — once
 * raised, an alarm stays active until the run resets. Consequences:
 *   - the STEADY → OFF (fault recovered) leg of the lamp state machine is
 *     only reachable via scenario reset today, not via live recovery;
 *   - the T+ epoch re-anchor above therefore fires on run reset, not on
 *     natural alarm-list drain.
 * This module is CORRECT AS WRITTEN (the `cleared` flag is honoured
 * everywhere); the fix belongs in the engine: clear an alarm once its fault
 * condition stays below threshold for N consecutive ticks. Deliberately NOT
 * worked around here — no behavior change; tracked for the next fleet round.
 */
