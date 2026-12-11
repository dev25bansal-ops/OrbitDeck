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
 *  - AlarmItem carries the raise timestamp plus optional acknowledgedAt /
 *    clearedAt stamps on the SAME wall-clock epoch-ms clock (physicsEngine
 *    stamps `state.timestamp`, which update() sets to Date.now()). ACK/CLEAR
 *    events project those stamps when present; pre-stamp observations (older
 *    fixtures, multiplayer replays without ack kinds) project null and the UI
 *    renders '—' — this module NEVER fabricates a time. Ack latency is then
 *    simply acknowledgedAt − timestamp on that one clock.
 *  - The twin RETAINS cleared alarms in its list beside a fresh re-raise under
 *    the same stable id (clearFault marks cleared; the trigger dedupe guard
 *    blocks only uncleared ids, so a re-raise unshifts a NEW entry). The live
 *    list is therefore NEWEST-FIRST and, after a re-raise, carries several
 *    lifecycles of one id side by side. buildAlarmTimeline() accepts ordered
 *    observation snapshots AND a single newest-first batch: it orders each
 *    id's sightings chronologically (by raise timestamp, then flags) and
 *    splits them into ONE ENTRY PER LIFECYCLE — a sighting that succeeds a
 *    cleared entry, or whose raise time postdates that entry's clear stamp,
 *    starts a new lifecycle. The old merge-by-id folded the retained
 *    lifecycle's ACK/CLEAR stamps into the fresh entry and counted the fresh
 *    alarm as cleared.
 *
 * Merge rules (per lifecycle entry):
 *  - RAISED is emitted at FIRST sighting with the alarm's own timestamp.
 *  - ACK is emitted once, the first time a sighting shows acknowledged.
 *  - CLEAR is emitted once, the first time a sighting shows cleared.
 *  - A sighting of a previously-cleared id that is no longer cleared is a
 *    RE-RAISE: it starts a NEW lifecycle entry (fresh RAISED, its own raisedMs,
 *    ack/clear dedupe released) instead of appending to the finished one
 *    (K3-16 split).
 *  - Duplicate sightings of ONE lifecycle merge into one entry (first sighting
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

/** One alarm LIFECYCLE's merged timeline (a re-raise starts a new entry). */
export interface AlarmTimelineEntry {
  id: string;
  subsystem: SubsystemType;
  severity: AlarmItem['severity'];
  title: string;
  /** Timestamp of THIS lifecycle's raise (null when missing/non-finite — never fabricated). */
  raisedMs: number | null;
  /** 0 for the first lifecycle of this id, +1 per re-raise. Stable React-list key material. */
  lifecycleIndex: number;
  acknowledged: boolean;
  cleared: boolean;
  /** Lifecycle in observation order: RAISED first, then ACK / CLEAR as seen. */
  events: AlarmTimelineEvent[];
}

/** Review filter row. */
export type AlarmHistoryFilter = 'ALL' | 'ACTIVE' | 'CLEARED';

const isFiniteNumber = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);

/** Optional ack/clear stamp on the raise clock, or null when absent/non-finite (never fabricated). */
const stampOrNull = (v: unknown): number | null => (isFiniteNumber(v) ? v : null);

/** Stable ordering: raises first (chronological, lifecycle, id tie-break), missing last. */
function sortEntries(x: AlarmTimelineEntry, y: AlarmTimelineEntry): number {
  if (x.raisedMs === null && y.raisedMs === null) {
    return (
      (x.id < y.id ? -1 : x.id > y.id ? 1 : 0) || x.lifecycleIndex - y.lifecycleIndex
    );
  }
  if (x.raisedMs === null) return 1;
  if (y.raisedMs === null) return -1;
  return (
    x.raisedMs - y.raisedMs ||
    (x.id < y.id ? -1 : x.id > y.id ? 1 : 0) ||
    x.lifecycleIndex - y.lifecycleIndex
  );
}

/** One observed sighting, normalised for the chronological per-id walk. */
interface Sighting {
  item: AlarmItem;
  ts: number | null;
  /**
   * Globally first-seen sequence — last-resort tie-break for equal timestamps.
   * Finding 6 (4d5ab5 re-review): for sightings that share ONE batch the
   * tie-break is REVERSED (see compareSightings) — the twin list is
   * newest-first, so the head of a batch is the FRESH lifecycle and the tail
   * the retained one; walking first-seen order folded the retained cleared
   * lifecycle into the fresh entry's row.
   */
  seq: number;
  /** Batch ordinal within the observations array, for the equal-ts tie-break. */
  batch: number;
  /** Position within its batch (0 = head = newest in a newest-first list). */
  pos: number;
}

/**
 * Chronological order for one id's sightings: raise time ascending, missing
 * times LAST (they stay first-seen-ordered among themselves), then —
 * finding 6 (4d5ab5 re-review) — for equal timestamps FROM THE SAME BATCH,
 * REVERSE batch position: the twin list is newest-first, so in one batch the
 * head entry is the fresh lifecycle and a later position is the retained
 * older one; the walk must therefore visit the retained (higher pos) first
 * so it becomes lifecycle 0 and the fresh head splits off after it. Across
 * DIFFERENT batches first-seen order stands (chronological observations
 * already arrive oldest-first). Lifecycle progression within a lifecycle
 * (raise→ack→clear) is what the entry builder reads flags from, so a
 * newest-first twin batch walks oldest→newest exactly like ordered
 * observations did.
 */
function compareSightings(x: Sighting, y: Sighting): number {
  if (x.ts === null && y.ts === null) return x.seq - y.seq;
  if (x.ts === null) return 1;
  if (y.ts === null) return -1;
  if (x.ts !== y.ts) return x.ts - y.ts;
  if (x.batch === y.batch) return y.pos - x.pos;
  return x.seq - y.seq;
}

/**
 * Merge observed alarm sightings into a chronological per-lifecycle timeline,
 * sorted by raise time (missing times last). Pure: does not mutate the input.
 *
 * Sightings are grouped per alarm id and walked oldest→newest, so a single
 * newest-first live batch (the modal's `[alarms]` shape) reconstructs the
 * same lifecycles as a stream of chronological observations. A new lifecycle
 * starts when a sighting succeeds a cleared entry: either an uncleared
 * sighting after a cleared one, or a sighting whose raise time postdates the
 * current lifecycle's CLEAR stamp (a batch whose sightings were all captured
 * already-acked — the classic single-batch shape).
 */
export function buildAlarmTimeline(
  observations: readonly (readonly AlarmItem[])[],
): AlarmTimelineEntry[] {
  const byId = new Map<string, Sighting[]>();
  let seq = 0;
  observations.forEach((batch, batchIdx) => {
    if (!Array.isArray(batch)) return;
    batch.forEach((a, pos) => {
      if (!a || typeof a.id !== 'string') return;
      const s: Sighting = {
        item: a,
        ts: isFiniteNumber(a.timestamp) ? a.timestamp : null,
        seq: seq++,
        batch: batchIdx,
        pos,
      };
      const list = byId.get(a.id);
      if (list) list.push(s);
      else byId.set(a.id, [s]);
    });
  });

  const entries: AlarmTimelineEntry[] = [];
  for (const sightings of byId.values()) {
    sightings.sort(compareSightings);
    let entry: AlarmTimelineEntry | null = null;
    let ackSeen = false;
    let clearSeen = false;
    let lifecycleIndex = -1;

    for (const { item: a, ts } of sightings) {
      // New lifecycle? A cleared entry succeeded by a fresh sighting — either
      // an uncleared sighting (the chronological re-raise), or a sighting
      // raised after the current lifecycle's CLEAR stamp (a single-batch
      // newest-first list whose every sighting was captured post-ack).
      const clearedAt =
        entry && clearSeen
          ? [...entry.events].reverse().find((ev) => ev.transition === 'CLEAR')?.atMs ?? null
          : null;
      const startsNewLifecycle =
        entry !== null &&
        entry.cleared &&
        (!a.cleared ||
          (ts !== null && clearedAt !== null && ts > clearedAt) ||
          // Finding 3 (4d5ab5 re-review): a cleared sighting whose finite
          // raise stamp differs from the current entry's raise is a second
          // lifecycle even when the first lifecycle's CLEAR carries no stamp
          // (ts > clearedAt is unprovable then). Engine re-sightings of ONE
          // lifecycle item always carry its ORIGINAL raise stamp, so any
          // differing finite stamp is a different raise. The ts >= raisedMs
          // guard keeps an out-of-order older sighting (different stamp,
          // earlier) from splitting — the chronological walk already visits
          // older stamps first, so this only fires for a genuinely later
          // raise that sort order placed after the entry.
          (ts !== null &&
            entry.raisedMs !== null &&
            ts !== entry.raisedMs &&
            ts >= entry.raisedMs));

      if (entry === null || startsNewLifecycle) {
        lifecycleIndex += 1;
        entry = {
          id: a.id,
          subsystem: a.subsystem,
          severity: a.severity,
          title: a.title,
          raisedMs: ts,
          lifecycleIndex,
          acknowledged: Boolean(a.acknowledged),
          cleared: Boolean(a.cleared),
          events: [{ transition: 'RAISED', atMs: ts }],
        };
        ackSeen = false;
        clearSeen = false;
        entries.push(entry);
        if (entry.acknowledged) {
          entry.events.push({ transition: 'ACK', atMs: stampOrNull(a.acknowledgedAt) });
          ackSeen = true;
        }
        if (entry.cleared) {
          entry.events.push({ transition: 'CLEAR', atMs: stampOrNull(a.clearedAt) });
          clearSeen = true;
        }
        continue;
      }

      if (a.acknowledged && !entry.acknowledged) {
        entry.acknowledged = true;
        if (!ackSeen) {
          entry.events.push({ transition: 'ACK', atMs: stampOrNull(a.acknowledgedAt) });
          ackSeen = true;
        }
      }
      if (a.cleared && !entry.cleared) {
        entry.cleared = true;
        if (!clearSeen) {
          entry.events.push({ transition: 'CLEAR', atMs: stampOrNull(a.clearedAt) });
          clearSeen = true;
        }
      }
    }
  }

  return entries.sort(sortEntries);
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
