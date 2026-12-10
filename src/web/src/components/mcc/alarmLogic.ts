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
import { CLOCK_2H, formatMissionClock } from './missionClockFormat';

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

/** Rank given to a severity string outside the known union — see severityRank. */
export const UNKNOWN_SEVERITY_RANK = 3;

/**
 * Numeric rank for ordering: warning < critical < emergency.
 *
 * FAIL-LOUD DEFAULT (must stay in step with {@link severityClass}): anything that
 * is not 'warning' is treated as the more severe class by severityClass, so an
 * unknown severity string must also rank at or above every known class here.
 * Returning 0 for it — the pre-fix behaviour — made the two mappings disagree:
 * an unrecognised severity lit the red CRITICAL lamp yet sorted LAST in
 * ackOrder and could never become `highestSeverity`, so the board flashed red
 * while the ACK queue and the highest-severity readout ignored it (K3-14).
 */
export function severityRank(sev: AlarmSeverity): number {
  switch (sev) {
    case 'warning':
      return 1;
    case 'critical':
      return 2;
    case 'emergency':
      return 3;
    default:
      return UNKNOWN_SEVERITY_RANK;
  }
}

/**
 * Map raw severity onto the two annunciator lamp classes.
 *
 * The `warning`-or-`critical` shape is deliberate and is the counterpart of
 * UNKNOWN_SEVERITY_RANK above: anything that is not 'warning' is deliberately
 * treated as the more severe class so a malformed payload cannot silently hide
 * behind the amber CAUTION lamp (K3-66).
 */
export function severityClass(sev: AlarmSeverity): SeverityClass {
  return sev === 'warning' ? 'caution' : 'critical';
}

/**
 * Single source of truth for a raw severity value, shared by severityRank,
 * severityClass and every consumer that needs a printable label (e.g.
 * alarmAnnounce's SEVERITY_LABEL). Routes all three through one validated
 * lookup so they cannot drift apart (K3-14 / K3-15).
 *
 * Unknown values resolve to `UNKNOWN_SEVERITY` — the deliberate fail-loud
 * class — rather than throwing, so a malformed alarm can still be annunciated.
 */
export const UNKNOWN_SEVERITY = 'emergency' as const satisfies AlarmSeverity;

/** The known raw severity vocabulary, narrowest-first for label resolution. */
export const ALARM_SEVERITIES = ['warning', 'critical', 'emergency'] as const;

/** Validate a raw severity, collapsing anything outside the union to UNKNOWN_SEVERITY. */
export function severityOf(sev: unknown): AlarmSeverity {
  return (ALARM_SEVERITIES as readonly string[]).includes(sev as string)
    ? (sev as AlarmSeverity)
    : UNKNOWN_SEVERITY;
}

/**
 * Printable class label for a raw severity. Always returns a defined string —
 * an out-of-union severity resolves to the 'Critical' label, never the literal
 * text "undefined alarm:" (K3-15).
 */
export function severityLabel(sev: unknown): string {
  const resolved = severityOf(sev);
  switch (resolved) {
    case 'warning':
      return 'Caution';
    case 'critical':
      return 'Critical';
    default:
      return 'Emergency';
  }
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

/**
 * Mission-elapsed clock: T+HH:MM:SS — the CANONICAL annunciator stamp.
 *
 * Canonical output format + hours-width (K3-21): hours field is TWO digits
 * (`T+01:02:03`, `T+99:59:59`), minutes/seconds always two digits, sign is
 * always `T+`, negative elapsed clamps to zero, and a non-finite input
 * renders the visibly-invalid `T+--:--:--` instead of the literal
 * "T+NaN:NaN:NaN" this module previously produced from `Math.floor(NaN)`.
 *
 * The arithmetic lives ONCE in ./missionClockFormat; this export is only the
 * annunciator's thin wrapper pinning the 2-hour contract (CLOCK_2H). Do NOT
 * re-derive the layout here or inline the padding: the folder once carried
 * four near-identical `formatTPlus` exports with three different output
 * contracts (2h/3h hours width, signed/unsigned, divergent non-finite
 * policies) — that census and the per-surface contracts are recorded in
 * missionClockFormat.ts. New surfaces MUST import from that module (picking
 * CLOCK_2H or CLOCK_3H explicitly) or wrap an existing per-surface export;
 * never start another copy.
 */
export function formatTPlus(totalSeconds: number): string {
  return formatMissionClock(totalSeconds, CLOCK_2H);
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
 * ── A04 MAJOR-M6 — LANDED 2026-12-10 (was: documented debt; ticket fulfilled)
 * Alarms never reached `cleared` after the underlying fault recovered, so an
 * acknowledged alarm held the panel at STEADY forever. The latch trace that
 * proved it (2026-09-19 audit, pre-fix line numbers):
 *   - The only `cleared` writers were the two raisers, both initialising it
 *     false: triggerAlarmIfNotExists and addAlarm — nothing set
 *     cleared=true anywhere in the engine.
 *   - clearFault flipped health/telemetry state but never touched the alarm
 *     list; clearAllFaults only WIPED it. acknowledgeAlarm set
 *     `acknowledged` only, and activeFaults had no getter, so alarmLogic
 *     (AlarmItem[] in, panel out) could not observe recovery at all.
 *   - The one store-side fault signal, twinStore.getActiveFaults(), is an
 *     authorised-intent ledger (injectFault/clearAllFaults only) that
 *     executeCommand never updates, yet command handlers call engine
 *     clearFault directly — a clear keyed on ledger-absence would have
 *     missed the flagship live recovery (RW-2 deselect) entirely. A
 *     telemetry-rederived clear would duplicate the engine FDIR latch in
 *     the UI; deliberately not done. That is why this module still takes
 *     the `cleared` flag as given and needed no change for the fix.
 * Landed (engine half, sim/physicsEngine.ts):
 *   - FAULT_ALARM_IDS (:216) maps each fault to the alarm ids its FDIR arm
 *     raises via triggerAlarmIfNotExists (defined :1767; addAlarm :1827).
 *     Faultless addAlarm event alarms are deliberately unmapped and never
 *     auto-clear: they record operator actions, not fault symptoms.
 *   - clearFault (:647) and clearAllFaults (:687) set cleared=true on the
 *     fault's mapped alarms — cleared ONLY, `acknowledged` never forced,
 *     entries RETAINED (clearAllFaults no longer wipes the list). Run
 *     boundaries still start empty: setSpacecraftModel (:451) and
 *     restoreCheckpoint (:2005) reset the list themselves.
 * Landed (consumer half, services/voiceIOService.ts):
 *   - observeAlarms (:203) deletes a cleared sighting's id from
 *     spokenAlarmIds (:210), so a same-run re-raise under the stable id is
 *     announced again instead of being swallowed as already-spoken.
 * Re-raise needs no special casing: the trigger dedupe guard (:1768) blocks
 * only uncleared ids, so a re-raised fault unshifts a NEW entry under the
 * same stable id beside the retained cleared one; the panel counts only
 * uncleared entries, and history merges by id (second RAISED). The T+ epoch
 * stays anchored at the run's first alarm while cleared entries are
 * retained (sticky min in missionEpochFor above) and releases at the next
 * empty snapshot / run-reset wipe — desired behaviour.
 * Pinned by: sim/alarmClearOnFaultClear.test.ts (engine: per-fault clear,
 * clearAll retention, command-handler clear, faultless never-clear,
 * re-raise, run-reset emptiness); tests/unit/voiceIO.test.ts (observeAlarms:
 * cleared sighting releases the id, re-raise re-announced); and the live
 * MAJOR-M6 case in components/mcc/alarmLogic.test.ts (real twin: inject →
 * raise → ACK STEADY → clearFault → panel OFF; the pre-fix pinned
 * characterization was rewritten as this live case).
 */
