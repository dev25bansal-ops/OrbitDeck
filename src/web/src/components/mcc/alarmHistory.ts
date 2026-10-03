/**
 * C06 (2026-09-19): alarm history review — PURE timeline module.
 *
 * Post-scenario review surface: reconstructs a chronological per-alarm
 * lifecycle timeline from the alarm data a consumer has observed during a
 * mission (active alarms ∪ past sightings). No React, no DOM, no store
 * imports (type-only import erased at build) — same discipline as
 * alarmLogic.ts / launchSequence.ts so it is trivially unit-testable.
 *
 * Data reality (documented, not worked around):
 *  - twinStore's AlarmItem carries ONE timestamp (the raise time). There is
 *    NO ack/cleared timestamp in the model, so ACK/CLEAR transitions are
 *    emitted with atMs = null — the UI renders them honestly as '—' and this
 *    module NEVER fabricates a time.
 *  - The twin keeps cleared alarms in its list (documented debt in
 *    alarmLogic.ts: alarms never clear live), but clearAllFaults() wipes the
 *    whole list on a run reset — so a consumer that wants a full-mission
 *    timeline must accumulate observations. buildAlarmTimeline() therefore
 *    accepts an ordered list of observed alarm snapshots (batches) and merges
 *    them per alarm id.
 *
 * Merge rules:
 *  - RAISED is emitted at FIRST sighting with the alarm's own timestamp.
 *  - ACK is emitted once, the first time a sighting shows acknowledged.
 *  - CLEAR is emitted once, the first time a sighting shows cleared.
 *  - A sighting of a previously-cleared id that is no longer cleared is a
 *    RE-RAISE: a second RAISED event is appended (timestamp from that
 *    sighting when finite), the entry becomes active again, and the ACK dedupe
 *    key is released too so the re-raised alarm can emit its OWN ACK in the new
 *    lifecycle (K3-16).
 *  - Duplicate ids within one batch merge into one entry (first sighting
 *    wins the raise time; later flags still merge).
 *  - Missing/non-finite timestamps sort to the END of the timeline and never
 *    receive a fabricated time.
 */
import type { AlarmItem, SubsystemType } from '../../types/satellite';
import { formatTPlus, tPlusSeconds } from './alarmLogic';

/** Lifecycle transitions recorded per alarm. */
export type AlarmTransition = 'RAISED' | 'ACK' | 'CLEAR';

/** One lifecycle event. `atMs === null` means "no timestamp in the data". */
export interface AlarmTimelineEvent {
  transition: AlarmTransition;
  /** Mission-anchored epoch ms, or null when the source carries no time. */
  atMs: number | null;
}

/** One alarm's merged lifecycle across all observations. */
export interface AlarmTimelineEntry {
  id: string;
  subsystem: SubsystemType;
  severity: AlarmItem['severity'];
  title: string;
  /** Timestamp of the FIRST raise (null when missing/non-finite — never fabricated). */
  raisedMs: number | null;
  acknowledged: boolean;
  cleared: boolean;
  /** Lifecycle in observation order: RAISED first, then ACK / CLEAR as seen. */
  events: AlarmTimelineEvent[];
}

/** Review filter row. */
export type AlarmHistoryFilter = 'ALL' | 'ACTIVE' | 'CLEARED';

const isFiniteNumber = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);

/** Stable ordering: raises first (chronological, id tie-break), missing timestamps last. */
function sortEntries(x: AlarmTimelineEntry, y: AlarmTimelineEntry): number {
  if (x.raisedMs === null && y.raisedMs === null) {
    return x.id < y.id ? -1 : x.id > y.id ? 1 : 0;
  }
  if (x.raisedMs === null) return 1;
  if (y.raisedMs === null) return -1;
  return x.raisedMs - y.raisedMs || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0);
}

/**
 * Merge ordered observation snapshots into a chronological per-alarm
 * lifecycle timeline, sorted by first-raise time (missing times last).
 * Pure: does not mutate the input batches.
 */
export function buildAlarmTimeline(
  observations: readonly (readonly AlarmItem[])[],
): AlarmTimelineEntry[] {
  const byId = new Map<string, AlarmTimelineEntry>();
  const order: string[] = [];
  const ackSeen = new Set<string>();
  const clearSeen = new Set<string>();

  for (const batch of observations) {
    if (!Array.isArray(batch)) continue;
    for (const a of batch) {
      if (!a || typeof a.id !== 'string') continue;
      const ts = isFiniteNumber(a.timestamp) ? a.timestamp : null;
      const entry = byId.get(a.id);

      if (!entry) {
        const created: AlarmTimelineEntry = {
          id: a.id,
          subsystem: a.subsystem,
          severity: a.severity,
          title: a.title,
          raisedMs: ts,
          acknowledged: Boolean(a.acknowledged),
          cleared: Boolean(a.cleared),
          events: [{ transition: 'RAISED', atMs: ts }],
        };
        if (created.acknowledged) {
          created.events.push({ transition: 'ACK', atMs: null });
          ackSeen.add(a.id);
        }
        if (created.cleared) {
          created.events.push({ transition: 'CLEAR', atMs: null });
          clearSeen.add(a.id);
        }
        byId.set(a.id, created);
        order.push(a.id);
        continue;
      }

      // Duplicate id, later sighting. Re-raise after a clear → append RAISED.
      //
      // A re-raise starts a NEW lifecycle, so BOTH the ack and clear dedupe
      // state must be released here. The pre-fix code released only `clearSeen`
      // and left `entry.acknowledged` at `true` from the finished lifecycle, so
      // the later sighting's ACK hit the `a.acknowledged && !entry.acknowledged`
      // guard below and was silently dropped — the reviewed lifecycle showed
      // RAISED, CLEAR, RAISED and never the operator's second ACK (K3-16).
      //
      // Resetting `entry.acknowledged` is the load-bearing part: a fault that
      // re-raises is demanding operator attention again, so the lamp must go
      // back to FLASH and the flag must read false. Releasing `ackSeen` alone
      // (the obvious-looking one-line fix) is dead code, because the outer guard
      // never lets the ACK branch run.
      if (entry.cleared && !a.cleared) {
        entry.cleared = false;
        entry.acknowledged = Boolean(a.acknowledged);
        clearSeen.delete(a.id);
        ackSeen.delete(a.id);
        entry.events.push({ transition: 'RAISED', atMs: ts });
        if (entry.acknowledged) {
          // The re-raise sighting is itself already acknowledged.
          entry.events.push({ transition: 'ACK', atMs: null });
          ackSeen.add(a.id);
        }
      }
      if (a.acknowledged && !entry.acknowledged) {
        entry.acknowledged = true;
        if (!ackSeen.has(a.id)) {
          entry.events.push({ transition: 'ACK', atMs: null });
          ackSeen.add(a.id);
        }
      }
      if (a.cleared && !entry.cleared) {
        entry.cleared = true;
        if (!clearSeen.has(a.id)) {
          entry.events.push({ transition: 'CLEAR', atMs: null });
          clearSeen.add(a.id);
        }
      }
    }
  }

  return order.map((id) => byId.get(id)!).sort(sortEntries);
}

/** Apply the review filter. */
export function filterTimeline(
  entries: AlarmTimelineEntry[],
  filter: AlarmHistoryFilter,
): AlarmTimelineEntry[] {
  if (filter === 'ACTIVE') return entries.filter((e) => !e.cleared);
  if (filter === 'CLEARED') return entries.filter((e) => e.cleared);
  return entries;
}

/**
 * Mission epoch for the T+ column: the earliest finite raise across the
 * timeline (the first alarm of the run anchors T+00:00:00). null when the
 * timeline is empty or carries no finite raise times.
 */
export function timelineEpoch(entries: readonly AlarmTimelineEntry[]): number | null {
  let min: number | null = null;
  for (const e of entries) {
    if (e.raisedMs !== null && (min === null || e.raisedMs < min)) min = e.raisedMs;
  }
  return min;
}

/**
 * Format one transition's time cell: T+HH:MM:SS relative to the epoch, or an
 * honest '—' when either the event or the epoch has no usable time.
 */
export function formatTransitionTime(atMs: number | null, epochMs: number | null): string {
  if (atMs === null || epochMs === null) return '—';
  return formatTPlus(tPlusSeconds(atMs, epochMs));
}
