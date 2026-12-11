/**
 * C06 (2026-09-19): unit suite for the pure alarm-history timeline module.
 * Covers: raise/ack/clear merging across observation batches, chronological
 * sort with missing timestamps pinned to the end, duplicate-id merging,
 * clear-before-ack ordering, re-raise after clear (per-lifecycle split,
 * step-5 fix (1)), filter behavior, the
 * timeline epoch fold, and honest '—' time formatting (never fabricated).
 */
import { describe, expect, it } from 'vitest';
import type { AlarmItem } from '../../types/satellite';
import {
  buildAlarmTimeline,
  filterTimeline,
  formatTransitionTime,
  timelineEpoch,
  type AlarmTimelineEntry,
} from './alarmHistory';

const BASE = 1_700_000_000_000; // fixed epoch — tests must not depend on wall clock

let seq = 0;
const makeAlarm = (over: Partial<AlarmItem> = {}): AlarmItem => ({
  id: over.id ?? `AL-${++seq}`,
  timestamp: over.timestamp ?? BASE,
  // Step-5 stamps pass through only when the caller supplies them, so
  // omission-when-absent stays the default shape for every other pin.
  ...(over.acknowledgedAt !== undefined ? { acknowledgedAt: over.acknowledgedAt } : {}),
  ...(over.clearedAt !== undefined ? { clearedAt: over.clearedAt } : {}),
  subsystem: over.subsystem ?? 'adcs',
  component: over.component ?? 'RW-2',
  severity: over.severity ?? 'warning',
  title: over.title ?? 'Test alarm',
  message: over.message ?? 'test',
  acknowledged: over.acknowledged ?? false,
  cleared: over.cleared ?? false,
});

const transitionsOf = (e: AlarmTimelineEntry): string[] => e.events.map((ev) => ev.transition);

describe('buildAlarmTimeline — merge basics', () => {
  it('empty observations → empty timeline', () => {
    expect(buildAlarmTimeline([])).toEqual([]);
  });

  it('single sighting emits one RAISED at the alarm timestamp', () => {
    const a = makeAlarm({ id: 'X1', timestamp: BASE + 1000 });
    const tl = buildAlarmTimeline([[a]]);
    expect(tl).toHaveLength(1);
    expect(tl[0].id).toBe('X1');
    expect(tl[0].raisedMs).toBe(BASE + 1000);
    expect(tl[0].events).toEqual([{ transition: 'RAISED', atMs: BASE + 1000 }]);
    expect(tl[0].acknowledged).toBe(false);
    expect(tl[0].cleared).toBe(false);
  });

  it('merge across batches: RAISED then ACK then CLEAR in observation order', () => {
    const id = 'MERGE1';
    const tl = buildAlarmTimeline([
      [makeAlarm({ id, timestamp: BASE })],
      [makeAlarm({ id, timestamp: BASE, acknowledged: true })],
      [makeAlarm({ id, timestamp: BASE, acknowledged: true, cleared: true })],
    ]);
    expect(tl).toHaveLength(1);
    expect(transitionsOf(tl[0])).toEqual(['RAISED', 'ACK', 'CLEAR']);
    expect(tl[0].acknowledged).toBe(true);
    expect(tl[0].cleared).toBe(true);
  });

  it('ACK and CLEAR are emitted exactly once even across many sightings', () => {
    const id = 'ONCE1';
    const tl = buildAlarmTimeline([
      [makeAlarm({ id, timestamp: BASE })],
      [makeAlarm({ id, timestamp: BASE, acknowledged: true })],
      [makeAlarm({ id, timestamp: BASE, acknowledged: true })],
      [makeAlarm({ id, timestamp: BASE, acknowledged: true, cleared: true })],
      [makeAlarm({ id, timestamp: BASE, acknowledged: true, cleared: true })],
    ]);
    expect(transitionsOf(tl[0])).toEqual(['RAISED', 'ACK', 'CLEAR']);
  });
});

describe('buildAlarmTimeline — sorting and missing timestamps', () => {
  it('sorts entries chronologically by raise time', () => {
    const later = makeAlarm({ id: 'L', timestamp: BASE + 5000 });
    const earlier = makeAlarm({ id: 'E', timestamp: BASE + 1000 });
    const tl = buildAlarmTimeline([[later, earlier]]);
    expect(tl.map((e) => e.id)).toEqual(['E', 'L']);
  });

  it('non-finite timestamps sort to the END and keep raisedMs null (no fabrication)', () => {
    const timed = makeAlarm({ id: 'T', timestamp: BASE + 2000 });
    const noTime = makeAlarm({ id: 'N', timestamp: Number.NaN });
    const tl = buildAlarmTimeline([[noTime, timed]]);
    expect(tl.map((e) => e.id)).toEqual(['T', 'N']);
    expect(tl[1].raisedMs).toBeNull();
    expect(tl[1].events[0]).toEqual({ transition: 'RAISED', atMs: null });
  });

  it('entries whose raise time is missing stay at the end even when later ids sort earlier', () => {
    const timed = makeAlarm({ id: 'AAA', timestamp: BASE });
    const noTime = makeAlarm({ id: 'ZZZ', timestamp: Number.NaN });
    const tl = buildAlarmTimeline([[noTime], [timed]]);
    expect(tl.map((e) => e.id)).toEqual(['AAA', 'ZZZ']);
  });
});

describe('buildAlarmTimeline — duplicate ids and re-raise', () => {
  it('duplicate id within one batch merges into one entry (first raise time wins, flags merge)', () => {
    const dupes = [
      makeAlarm({ id: 'D1', timestamp: BASE + 100 }),
      makeAlarm({ id: 'D1', timestamp: BASE + 900, acknowledged: true, cleared: true }),
    ];
    const tl = buildAlarmTimeline([dupes]);
    expect(tl).toHaveLength(1);
    expect(tl[0].raisedMs).toBe(BASE + 100);
    expect(transitionsOf(tl[0])).toEqual(['RAISED', 'ACK', 'CLEAR']);
  });

  it('duplicate id across batches keeps the earliest raise time', () => {
    const id = 'D2';
    const tl = buildAlarmTimeline([
      [makeAlarm({ id, timestamp: BASE + 500 })],
      [makeAlarm({ id, timestamp: BASE + 7000 })],
    ]);
    expect(tl).toHaveLength(1);
    expect(tl[0].raisedMs).toBe(BASE + 500);
    // No re-raise: still uncleared in the second sighting.
    expect(transitionsOf(tl[0])).toEqual(['RAISED']);
  });

  it('re-raise after clear splits into a SECOND lifecycle entry (own raisedMs, first stays anchored)', () => {
    const id = 'R1';
    const tl = buildAlarmTimeline([
      [makeAlarm({ id, timestamp: BASE })],
      [makeAlarm({ id, timestamp: BASE, cleared: true })],
      [makeAlarm({ id, timestamp: BASE + 3000 })],
    ]);
    // Step-5 fix (1): the re-raise is a NEW entry, not a second RAISED appended
    // to the finished lifecycle — the finished one keeps raisedMs at BASE and
    // the fresh one carries its own raise time.
    expect(tl).toHaveLength(2);
    expect(tl[0].raisedMs).toBe(BASE);
    expect(tl[0].cleared).toBe(true);
    expect(transitionsOf(tl[0])).toEqual(['RAISED', 'CLEAR']);
    expect(tl[1].raisedMs).toBe(BASE + 3000);
    expect(tl[1].cleared).toBe(false);
    expect(transitionsOf(tl[1])).toEqual(['RAISED']);
  });
});

/**
 * K3-16 / K3R-15: the re-raise branch released only `clearSeen`, leaving
 * `ackSeen` holding the id from the finished lifecycle. A re-raised alarm the
 * operator acknowledged again therefore never emitted its second ACK, and the
 * reviewed lifecycle silently lost the ACK. K3R-15 separately noted that
 * re-raise-then-ACK had no coverage at all.
 *
 * Step-5 fix (1) subsumes the mechanism: the split gives the second lifecycle
 * its OWN entry with fresh ack/clear dedupe, so the second ACK lands on the
 * new entry (tl[1]) instead of never landing at all.
 */
describe('buildAlarmTimeline — re-raise then re-ack (K3-16)', () => {
  it('a re-raised alarm emits its OWN second ACK (on the second lifecycle entry)', () => {
    const id = 'RR-ACK';
    const tl = buildAlarmTimeline([
      // 1. raised
      [makeAlarm({ id, timestamp: BASE })],
      // 2. acked (first lifecycle)
      [makeAlarm({ id, timestamp: BASE, acknowledged: true })],
      // 3. cleared
      [makeAlarm({ id, timestamp: BASE, acknowledged: true, cleared: true })],
      // 4. re-raised — a NEW lifecycle
      [makeAlarm({ id, timestamp: BASE + 5000 })],
      // 5. acked again
      [makeAlarm({ id, timestamp: BASE + 5000, acknowledged: true })],
    ]);
    expect(tl).toHaveLength(2);
    expect(transitionsOf(tl[0])).toEqual(['RAISED', 'ACK', 'CLEAR']);
    expect(transitionsOf(tl[1])).toEqual(['RAISED', 'ACK']);
  });

  it('the re-raise sighting alone does not invent an ACK for the new lifecycle', () => {
    const id = 'RR-NOACK';
    const tl = buildAlarmTimeline([
      [makeAlarm({ id, timestamp: BASE, acknowledged: true })],
      [makeAlarm({ id, timestamp: BASE, acknowledged: true, cleared: true })],
      [makeAlarm({ id, timestamp: BASE + 5000 })],
    ]);
    expect(tl).toHaveLength(2);
    expect(transitionsOf(tl[0])).toEqual(['RAISED', 'ACK', 'CLEAR']);
    expect(transitionsOf(tl[1])).toEqual(['RAISED']);
  });

  it('a re-raise whose sighting is already acknowledged still emits the ACK (on the new entry)', () => {
    const id = 'RR-IMMEDIATE';
    const tl = buildAlarmTimeline([
      [makeAlarm({ id, timestamp: BASE, acknowledged: true, cleared: true })],
      [makeAlarm({ id, timestamp: BASE + 1000, acknowledged: true })],
    ]);
    expect(tl).toHaveLength(2);
    expect(transitionsOf(tl[0])).toEqual(['RAISED', 'ACK', 'CLEAR']);
    expect(transitionsOf(tl[1])).toEqual(['RAISED', 'ACK']);
  });
});

describe('buildAlarmTimeline — ordering edge cases', () => {
  it('alarm cleared before ack: CLEAR precedes ACK, and a later ack still records', () => {
    const id = 'CBF1';
    const tl = buildAlarmTimeline([
      [makeAlarm({ id, timestamp: BASE })],
      [makeAlarm({ id, timestamp: BASE, cleared: true })],
      [makeAlarm({ id, timestamp: BASE, cleared: true, acknowledged: true })],
    ]);
    expect(tl).toHaveLength(1);
    expect(transitionsOf(tl[0])).toEqual(['RAISED', 'CLEAR', 'ACK']);
    expect(tl[0].acknowledged).toBe(true);
  });

  it('batch seen first while already acked+cleared emits RAISED → ACK → CLEAR (null times on transitions)', () => {
    const a = makeAlarm({ id: 'LATE', timestamp: BASE, acknowledged: true, cleared: true });
    const tl = buildAlarmTimeline([[a]]);
    expect(transitionsOf(tl[0])).toEqual(['RAISED', 'ACK', 'CLEAR']);
    expect(tl[0].events.slice(1).every((ev) => ev.atMs === null)).toBe(true);
  });

  it('does not mutate the input batches', () => {
    const a = makeAlarm({ id: 'IMM', timestamp: BASE });
    const batch = [a];
    buildAlarmTimeline([batch]);
    expect(batch[0].acknowledged).toBe(false);
    expect(batch[0].cleared).toBe(false);
  });
});

describe('filterTimeline', () => {
  const tl = () =>
    buildAlarmTimeline([
      [makeAlarm({ id: 'A1', timestamp: BASE })],
      [makeAlarm({ id: 'A2', timestamp: BASE + 1000, cleared: true })],
    ]);

  it('ALL keeps every entry', () => {
    expect(filterTimeline(tl(), 'ALL')).toHaveLength(2);
  });

  it('ACTIVE keeps only uncleared entries', () => {
    expect(filterTimeline(tl(), 'ACTIVE').map((e) => e.id)).toEqual(['A1']);
  });

  it('CLEARED keeps only cleared entries', () => {
    expect(filterTimeline(tl(), 'CLEARED').map((e) => e.id)).toEqual(['A2']);
  });
});

describe('timelineEpoch and time formatting', () => {
  it('epoch anchors at the earliest finite raise', () => {
    const tl = buildAlarmTimeline([
      [makeAlarm({ id: 'E1', timestamp: BASE + 4000 })],
      [makeAlarm({ id: 'E2', timestamp: BASE + 1000 })],
    ]);
    expect(timelineEpoch(tl)).toBe(BASE + 1000);
  });

  it('epoch is null when no finite raise times exist', () => {
    const tl = buildAlarmTimeline([[makeAlarm({ id: 'N1', timestamp: Number.NaN })]]);
    expect(timelineEpoch(tl)).toBeNull();
  });

  it('formatTransitionTime renders T+ against the epoch and honest — otherwise', () => {
    expect(formatTransitionTime(BASE + 75_000, BASE)).toBe('T+00:01:15');
    expect(formatTransitionTime(null, BASE)).toBe('—');
    expect(formatTransitionTime(BASE, null)).toBe('—');
    expect(formatTransitionTime(null, null)).toBe('—');
  });
});

/**
 * Step-5 evidence pack: acknowledgement/clear stamps end to end. The engine
 * stamps acknowledgedAt/clearedAt on the SAME clock as the raise timestamp
 * (state.timestamp — see physicsEngine acknowledgeAlarm/clearFault), so ack
 * latency is derivable as acknowledgedAt − timestamp. Pins: stamped events
 * project their stamp (latency exact on known timestamps), absent stamps stay
 * null (never fabricated), and historical AlarmItem literals without the new
 * optional fields still parse (omission-when-absent).
 */
describe('buildAlarmTimeline — ack/clear stamps (step 5)', () => {
  it('projects acknowledgedAt/clearedAt onto ACK/CLEAR events when present', () => {
    const tl = buildAlarmTimeline([
      [makeAlarm({ id: 'S1', timestamp: BASE })],
      [makeAlarm({ id: 'S1', timestamp: BASE, acknowledged: true, acknowledgedAt: BASE + 35_000 })],
      [
        makeAlarm({
          id: 'S1',
          timestamp: BASE,
          acknowledged: true,
          acknowledgedAt: BASE + 35_000,
          cleared: true,
          clearedAt: BASE + 90_000,
        }),
      ],
    ]);
    const ev = tl[0].events;
    expect(ev).toEqual([
      { transition: 'RAISED', atMs: BASE },
      { transition: 'ACK', atMs: BASE + 35_000 },
      { transition: 'CLEAR', atMs: BASE + 90_000 },
    ]);
    // Latency on the one shared clock: ackAt − raisedAt = exactly 35 s.
    expect(ev[1].atMs! - tl[0].raisedMs!).toBe(35_000);
  });

  it('an acknowledged alarm without a stamp projects null (never fabricated)', () => {
    const tl = buildAlarmTimeline([
      [makeAlarm({ id: 'S2', timestamp: BASE, acknowledged: true })],
      [makeAlarm({ id: 'S2', timestamp: BASE, acknowledged: true, cleared: true })],
    ]);
    expect(tl[0].events).toEqual([
      { transition: 'RAISED', atMs: BASE },
      { transition: 'ACK', atMs: null },
      { transition: 'CLEAR', atMs: null },
    ]);
  });

  it('non-finite stamps project null, not NaN/Infinity', () => {
    const tl = buildAlarmTimeline([
      [
        makeAlarm({
          id: 'S3',
          timestamp: BASE,
          acknowledged: true,
          acknowledgedAt: Number.NaN,
          cleared: true,
          clearedAt: Number.POSITIVE_INFINITY,
        }),
      ],
    ]);
    expect(tl[0].events.map((e) => e.atMs)).toEqual([BASE, null, null]);
  });

  it('first sighting already stamped projects immediately; later sightings do not overwrite', () => {
    const tl = buildAlarmTimeline([
      [makeAlarm({ id: 'S4', timestamp: BASE, acknowledged: true, acknowledgedAt: BASE + 10_000 })],
      [makeAlarm({ id: 'S4', timestamp: BASE, acknowledged: true, acknowledgedAt: BASE + 99_000 })],
    ]);
    expect(tl[0].events).toEqual([
      { transition: 'RAISED', atMs: BASE },
      { transition: 'ACK', atMs: BASE + 10_000 },
    ]);
  });

  it('re-raise stamps the NEW lifecycle ACK, not the finished one (step-5 fix (1): split entries)', () => {
    const id = 'S5';
    const tl = buildAlarmTimeline([
      [makeAlarm({ id, timestamp: BASE, acknowledged: true, acknowledgedAt: BASE + 5_000, cleared: true, clearedAt: BASE + 8_000 })],
      [makeAlarm({ id, timestamp: BASE + 20_000, acknowledged: true, acknowledgedAt: BASE + 26_000 })],
    ]);
    expect(tl).toHaveLength(2);
    expect(tl[0].events).toEqual([
      { transition: 'RAISED', atMs: BASE },
      { transition: 'ACK', atMs: BASE + 5_000 },
      { transition: 'CLEAR', atMs: BASE + 8_000 },
    ]);
    expect(tl[1].events).toEqual([
      { transition: 'RAISED', atMs: BASE + 20_000 },
      { transition: 'ACK', atMs: BASE + 26_000 },
    ]);
  });

  it('step-5 fix (1): a single newest-first batch — fresh re-raise beside retained cleared entry — splits into TWO entries', () => {
    // The modal feeds ONE batch (the live twin list, newest-first because the
    // engine unshifts fresh raises). After a re-raise the list carries BOTH
    // lifecycles under one id: [fresh uncleared, retained cleared]. The old
    // merge-by-id folded the retained sighting's ACK/CLEAR stamps into the
    // fresh entry and marked it cleared. Splitting per lifecycle must yield
    // two entries: the fresh one ACTIVE with no stamps, the retained one
    // CLEARED carrying the old stamps.
    const retained = makeAlarm({
      id: 'RRX',
      timestamp: BASE,
      acknowledged: true,
      acknowledgedAt: BASE + 5_000,
      cleared: true,
      clearedAt: BASE + 8_000,
    });
    const fresh = makeAlarm({ id: 'RRX', timestamp: BASE + 20_000 });
    const tl = buildAlarmTimeline([[fresh, retained]]);
    expect(tl).toHaveLength(2);
    expect(tl[0].events).toEqual([
      { transition: 'RAISED', atMs: BASE },
      { transition: 'ACK', atMs: BASE + 5_000 },
      { transition: 'CLEAR', atMs: BASE + 8_000 },
    ]);
    expect(tl[0].cleared).toBe(true);
    expect(tl[1].events).toEqual([{ transition: 'RAISED', atMs: BASE + 20_000 }]);
    expect(tl[1].cleared).toBe(false);
    expect(tl[1].raisedMs).toBe(BASE + 20_000);
    expect(tl[1].lifecycleIndex).toBe(1);
  });

  it('step-5 fix (1): chronological observations of a re-raise also split (second RAISED after CLEAR starts a new entry)', () => {
    const id = 'RRX2';
    const tl = buildAlarmTimeline([
      [makeAlarm({ id, timestamp: BASE, acknowledged: true, acknowledgedAt: BASE + 5_000, cleared: true, clearedAt: BASE + 8_000 })],
      [makeAlarm({ id, timestamp: BASE + 20_000 })],
    ]);
    expect(tl).toHaveLength(2);
    expect(tl.map((e) => e.lifecycleIndex)).toEqual([0, 1]);
    expect(tl[1].raisedMs).toBe(BASE + 20_000);
  });

  it('step-5 fix (1): three lifecycles of one id in one newest-first batch split three ways, sorted chronologically', () => {
    const at = (raise: number, over: Partial<AlarmItem> = {}): AlarmItem =>
      makeAlarm({ id: 'RRX3', timestamp: BASE + raise, ...over });
    const tl = buildAlarmTimeline([
      [
        at(40_000),
        at(30_000, { acknowledged: true, acknowledgedAt: BASE + 35_000, cleared: true, clearedAt: BASE + 38_000 }),
        at(20_000),
        at(10_000, { acknowledged: true, acknowledgedAt: BASE + 12_000, cleared: true, clearedAt: BASE + 15_000 }),
        at(0),
      ],
    ]);
    expect(tl).toHaveLength(3);
    expect(tl.map((e) => e.raisedMs)).toEqual([BASE, BASE + 20_000, BASE + 40_000]);
    expect(tl.map((e) => e.lifecycleIndex)).toEqual([0, 1, 2]);
    expect(tl.map((e) => e.cleared)).toEqual([true, true, false]);
  });

  it('step-5 fix (1)+(5): unstamped duplicate sightings within one batch still merge into ONE lifecycle entry', () => {
    // Regression guard for the existing duplicate-merge pins: two sightings of
    // the same lifecycle with no stamps carry no lifecycle evidence, so they
    // must not split (the atMs=null ordering keeps first-sighting-wins).
    const dupes = [
      makeAlarm({ id: 'DUP1', timestamp: BASE + 100 }),
      makeAlarm({ id: 'DUP1', timestamp: BASE + 900, acknowledged: true, cleared: true }),
    ];
    const tl = buildAlarmTimeline([dupes]);
    expect(tl).toHaveLength(1);
    expect(tl[0].raisedMs).toBe(BASE + 100);
    expect(transitionsOf(tl[0])).toEqual(['RAISED', 'ACK', 'CLEAR']);
  });

  it('historical AlarmItem literals (no acknowledgedAt/clearedAt keys) still parse', () => {
    // The exact pre-step-5 shape carried by fixtures/older observations.
    const historical: AlarmItem = {
      id: 'HIST-1',
      timestamp: BASE,
      subsystem: 'eps',
      component: 'BAT-1',
      severity: 'warning',
      title: 'Old alarm',
      message: 'fixture',
      acknowledged: true,
      cleared: true,
    };
    expect('acknowledgedAt' in historical).toBe(false);
    expect('clearedAt' in historical).toBe(false);
    const tl = buildAlarmTimeline([[historical]]);
    expect(tl[0].events.map((e) => e.atMs)).toEqual([BASE, null, null]);
  });

  it('finding 3: a cleared second lifecycle splits off a first lifecycle whose CLEAR carries no stamp', () => {
    // Failover shape: L1 cleared BEFORE the failover (its clearedAt was
    // stripped on replay, or never recorded) so the entry's CLEAR event has
    // atMs null; L2 was raised after and cleared LIVE (stamped). Both
    // sightings are already-cleared, so the pre-fix split rule — uncleared
    // sighting OR ts > clearedAtStamp — never fired (clearedAt is null) and
    // L2's ACK/CLEAR folded into L1's row. Engine re-sightings of ONE item
    // carry its original raise stamp, so a finite ts ≠ entry raise is a new
    // lifecycle.
    const l1 = makeAlarm({
      id: 'F3',
      timestamp: BASE,
      acknowledged: true,
      acknowledgedAt: BASE + 5_000,
      cleared: true,
      // no clearedAt — failover-stripped
    });
    const l2 = makeAlarm({
      id: 'F3',
      timestamp: BASE + 20_000,
      acknowledged: true,
      // no acknowledgedAt — older capture shape for the second lifecycle
      cleared: true,
      clearedAt: BASE + 25_000,
    });
    const tl = buildAlarmTimeline([[l2, l1]]);
    expect(tl).toHaveLength(2);
    expect(tl[0].lifecycleIndex).toBe(0);
    expect(tl[0].raisedMs).toBe(BASE);
    expect(tl[0].events).toEqual([
      { transition: 'RAISED', atMs: BASE },
      { transition: 'ACK', atMs: BASE + 5_000 },
      { transition: 'CLEAR', atMs: null },
    ]);
    expect(tl[1].lifecycleIndex).toBe(1);
    expect(tl[1].raisedMs).toBe(BASE + 20_000);
    expect(tl[1].events).toEqual([
      { transition: 'RAISED', atMs: BASE + 20_000 },
      { transition: 'ACK', atMs: null },
      { transition: 'CLEAR', atMs: BASE + 25_000 },
    ]);
  });

  it('finding 6: equal-timestamp lifecycles in a newest-first batch split — fresh row first, retained row second', () => {
    // Two lifecycles raised in the SAME tick (same timestamp) share a ts, so
    // chronological order cannot separate them; the batch position must. The
    // twin list is newest-first: the fresh lifecycle precedes the retained
    // cleared one. lifecycleIndex is assigned oldest-first, so the retained
    // (later batch position) is lifecycle 0 and the fresh head is 1.
    const fresh = makeAlarm({ id: 'F6', timestamp: BASE });
    const retained = makeAlarm({
      id: 'F6',
      timestamp: BASE,
      acknowledged: true,
      acknowledgedAt: BASE + 5_000,
      cleared: true,
      clearedAt: BASE + 8_000,
    });
    const tl = buildAlarmTimeline([[fresh, retained]]);
    expect(tl).toHaveLength(2);
    expect(tl[0].lifecycleIndex).toBe(0);
    expect(tl[0].cleared).toBe(true);
    expect(tl[0].events).toEqual([
      { transition: 'RAISED', atMs: BASE },
      { transition: 'ACK', atMs: BASE + 5_000 },
      { transition: 'CLEAR', atMs: BASE + 8_000 },
    ]);
    expect(tl[1].lifecycleIndex).toBe(1);
    expect(tl[1].cleared).toBe(false);
    expect(tl[1].events).toEqual([{ transition: 'RAISED', atMs: BASE }]);
  });
});
