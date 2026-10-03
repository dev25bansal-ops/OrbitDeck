/**
 * C06 (2026-09-19): unit suite for the pure alarm-history timeline module.
 * Covers: raise/ack/clear merging across observation batches, chronological
 * sort with missing timestamps pinned to the end, duplicate-id merging,
 * clear-before-ack ordering, re-raise after clear, filter behavior, the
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

  it('re-raise after clear appends a second RAISED and re-activates the entry', () => {
    const id = 'R1';
    const tl = buildAlarmTimeline([
      [makeAlarm({ id, timestamp: BASE })],
      [makeAlarm({ id, timestamp: BASE, cleared: true })],
      [makeAlarm({ id, timestamp: BASE + 3000 })],
    ]);
    expect(tl).toHaveLength(1);
    expect(transitionsOf(tl[0])).toEqual(['RAISED', 'CLEAR', 'RAISED']);
    expect(tl[0].cleared).toBe(false);
    // raise time stays anchored at the FIRST sighting
    expect(tl[0].raisedMs).toBe(BASE);
  });
});

/**
 * K3-16 / K3R-15: the re-raise branch released only `clearSeen`, leaving
 * `ackSeen` holding the id from the finished lifecycle. A re-raised alarm the
 * operator acknowledged again therefore never emitted its second ACK, and the
 * reviewed lifecycle silently lost the ACK. K3R-15 separately noted that
 * re-raise-then-ACK had no coverage at all.
 */
describe('buildAlarmTimeline — re-raise then re-ack (K3-16)', () => {
  it('a re-raised alarm emits its OWN second ACK', () => {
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
    expect(tl).toHaveLength(1);
    expect(transitionsOf(tl[0])).toEqual(['RAISED', 'ACK', 'CLEAR', 'RAISED', 'ACK']);
  });

  it('the fourth sighting (re-raise) alone does not invent an ACK', () => {
    const id = 'RR-NOACK';
    const tl = buildAlarmTimeline([
      [makeAlarm({ id, timestamp: BASE, acknowledged: true })],
      [makeAlarm({ id, timestamp: BASE, acknowledged: true, cleared: true })],
      [makeAlarm({ id, timestamp: BASE + 5000 })],
    ]);
    expect(transitionsOf(tl[0])).toEqual(['RAISED', 'ACK', 'CLEAR', 'RAISED']);
  });

  it('a re-raise whose sighting is already acknowledged still emits the ACK', () => {
    const id = 'RR-IMMEDIATE';
    const tl = buildAlarmTimeline([
      [makeAlarm({ id, timestamp: BASE, acknowledged: true, cleared: true })],
      [makeAlarm({ id, timestamp: BASE + 1000, acknowledged: true })],
    ]);
    expect(transitionsOf(tl[0])).toEqual(['RAISED', 'ACK', 'CLEAR', 'RAISED', 'ACK']);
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
