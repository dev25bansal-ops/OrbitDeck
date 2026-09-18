/**
 * M07 (2026-09-18): unit suite for the pure launch/LEOP sequencer module.
 * Covers: computeSequenceView ordering + the DONE/ACTIVE/PENDING status
 * windows (incl. the 30 s boundary and the HOLDABLE hold-point special case),
 * nextMilestone/isTerminalReached, countdownController hold detection at
 * HOLD_POINT crossing, released-set suppression, the lapse grace window,
 * autoHold-off, and DEFAULT_PSLV_SEQUENCE invariants (monotonic tOffsetS,
 * LIFTOFF pinned at exactly 0, unique ids, >=1 HOLD_POINT).
 */
import { describe, expect, it } from 'vitest';
import {
  ACTIVE_WINDOW_S,
  DEFAULT_PSLV_SEQUENCE,
  HOLD_GRACE_S,
  computeSequenceView,
  countdownController,
  formatOffsetLabel,
  type Milestone,
} from './launchSequence';

let uid = 0;
const ms = (tOffsetS: number, over: Partial<Milestone> = {}): Milestone => ({
  id: over.id ?? `M-${++uid}`,
  tOffsetS,
  label: over.label ?? `NODE ${tOffsetS}`,
  owner: over.owner ?? 'FLIGHT',
  kind: over.kind ?? 'EVENT',
});

/** Fixed mini-timeline mirroring the PSLV shape (countdown -> liftoff). */
const GO = ms(-600, { id: 'go', kind: 'GO_NODE', label: 'SEQUENCER START' });
const HOLD = ms(-60, { id: 'hold', kind: 'HOLD_POINT', label: 'S1 PRESSURE' });
const IGN = ms(-15, { id: 'ign', kind: 'RECOGNITION', label: 'IGNITION' });
const LIFT = ms(0, { id: 'lift', kind: 'EVENT', label: 'LIFTOFF' });
const CLEAR = ms(20, { id: 'clear', kind: 'EVENT', label: 'TOWER CLEAR' });
const MINI = [GO, HOLD, IGN, LIFT, CLEAR];

const statusOf = (rows: { milestone: Milestone; status: string }[], id: string): string =>
  rows.find((r) => r.milestone.id === id)!.status;

describe('DEFAULT_PSLV_SEQUENCE invariants', () => {
  it('is strictly monotonic by tOffsetS', () => {
    for (let i = 1; i < DEFAULT_PSLV_SEQUENCE.length; i++) {
      expect(DEFAULT_PSLV_SEQUENCE[i]!.tOffsetS).toBeGreaterThan(
        DEFAULT_PSLV_SEQUENCE[i - 1]!.tOffsetS,
      );
    }
  });

  it('has a LIFTOFF milestone at exactly tOffsetS === 0', () => {
    const liftoff = DEFAULT_PSLV_SEQUENCE.filter((m) => m.tOffsetS === 0);
    expect(liftoff).toHaveLength(1);
    expect(liftoff[0]!.label).toMatch(/LIFTOFF/);
    expect(liftoff[0]!.kind).toBe('EVENT');
  });

  it('has unique ids and at least one HOLD_POINT and GO_NODE', () => {
    const ids = DEFAULT_PSLV_SEQUENCE.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(DEFAULT_PSLV_SEQUENCE.some((m) => m.kind === 'HOLD_POINT')).toBe(true);
    expect(DEFAULT_PSLV_SEQUENCE.some((m) => m.kind === 'GO_NODE')).toBe(true);
  });

  it('spans the terminal count through LEOP (T-600 .. T+3600)', () => {
    expect(DEFAULT_PSLV_SEQUENCE[0]!.tOffsetS).toBe(-600);
    const last = DEFAULT_PSLV_SEQUENCE[DEFAULT_PSLV_SEQUENCE.length - 1]!;
    expect(last.tOffsetS).toBeGreaterThanOrEqual(3600);
  });
});

describe('computeSequenceView - status windows', () => {
  it('DONE for milestones at/past the clock, PENDING beyond the window', () => {
    const v = computeSequenceView(MINI, -500);
    expect(statusOf(v.rows, 'go')).toBe('DONE'); // -600 passed
    expect(statusOf(v.rows, 'hold')).toBe('PENDING'); // 440 s ahead
    expect(statusOf(v.rows, 'ign')).toBe('PENDING');
    expect(statusOf(v.rows, 'lift')).toBe('PENDING');
  });

  it('ACTIVE within the 30 s approach window (boundary inclusive)', () => {
    expect(ACTIVE_WINDOW_S).toBe(30);
    const custom = [ms(-500, { id: 'now' }), ms(-470, { id: 'edge' }), ms(-480, { id: 'inside' })];
    const v = computeSequenceView(custom, -500);
    expect(statusOf(v.rows, 'edge')).toBe('ACTIVE'); // exactly 30 s ahead
    expect(statusOf(v.rows, 'inside')).toBe('ACTIVE'); // inside the window
    expect(statusOf(computeSequenceView([ms(-469, { id: 'out' })], -500).rows, 'out')).toBe(
      'PENDING',
    ); // 31 s ahead -> just outside
  });

  it('PENDING just beyond the window; DONE exactly at the node', () => {
    const v = computeSequenceView([ms(100, { id: 'far' }), ms(50, { id: 'at' })], 50);
    expect(statusOf(v.rows, 'at')).toBe('DONE'); // tSec === tOffsetS -> reached
    expect(statusOf(v.rows, 'far')).toBe('PENDING'); // 50 s ahead > 30 s window
  });

  it('not-yet-reached HOLD_POINTs inside the window are HOLDABLE, not ACTIVE', () => {
    const v = computeSequenceView(MINI, -70);
    expect(statusOf(v.rows, 'hold')).toBe('HOLDABLE');
    expect(v.rows.find((r) => r.milestone.id === 'hold')!.deltaS).toBe(10);
    // Past the hold point it becomes DONE (release bookkeeping is the
    // controller's job, not the view's).
    expect(statusOf(computeSequenceView(MINI, -50).rows, 'hold')).toBe('DONE');
  });

  it('normalises unsorted input into chronological rows', () => {
    const v = computeSequenceView([CLEAR, GO, LIFT, HOLD, IGN], -10);
    expect(v.rows.map((r) => r.milestone.tOffsetS)).toEqual([-600, -60, -15, 0, 20]);
  });

  it('nextMilestone is the first not-DONE node; null once all passed', () => {
    expect(computeSequenceView(MINI, -500).nextMilestone?.id).toBe('hold');
    expect(computeSequenceView(MINI, -70).nextMilestone?.id).toBe('hold');
    expect(computeSequenceView(MINI, 30).nextMilestone).toBeNull();
  });

  it('isTerminalReached flips at the LAST milestone only', () => {
    expect(computeSequenceView(MINI, 19).isTerminalReached).toBe(false);
    expect(computeSequenceView(MINI, 20).isTerminalReached).toBe(true);
    expect(computeSequenceView(MINI, 9999).isTerminalReached).toBe(true);
    expect(computeSequenceView([], 0).isTerminalReached).toBe(false);
  });
});

describe('countdownController - auto-hold arbiter', () => {
  it('silent before the HOLD_POINT crossing', () => {
    expect(countdownController(-70, true, MINI).shouldHold).toBeNull();
    expect(countdownController(-61, true, MINI).shouldHold).toBeNull();
  });

  it('fires at the crossing and stays live while the clock is frozen', () => {
    expect(countdownController(-60, true, MINI).shouldHold?.id).toBe('hold');
    expect(countdownController(-59.4, true, MINI).shouldHold?.id).toBe('hold');
    expect(countdownController(-60 + HOLD_GRACE_S, true, MINI).shouldHold?.id).toBe('hold');
  });

  it('lapses once the clock sails past the grace window unreleased', () => {
    expect(countdownController(-60 + HOLD_GRACE_S + 1, true, MINI).shouldHold).toBeNull();
    // ...and never demands a hold for the whole rest of the flight.
    expect(countdownController(0, true, MINI).shouldHold).toBeNull();
    expect(countdownController(1200, true, MINI).shouldHold).toBeNull();
  });

  it('released set suppresses re-hold at the same node', () => {
    const released = new Set(['hold']);
    expect(countdownController(-59, true, MINI, released).shouldHold).toBeNull();
    // A second, unreleased hold point still fires.
    const two = [...MINI, ms(300, { id: 'hold2', kind: 'HOLD_POINT' })];
    expect(countdownController(301, true, two, released).shouldHold?.id).toBe('hold2');
  });

  it('picks the earliest unreleased crossing when several are near', () => {
    const two = [
      ms(-100, { id: 'h1', kind: 'HOLD_POINT' }),
      ms(-50, { id: 'h2', kind: 'HOLD_POINT' }),
    ];
    expect(countdownController(-99, true, two).shouldHold?.id).toBe('h1');
    expect(countdownController(-49, true, two).shouldHold?.id).toBe('h2'); // h1 lapsed
  });

  it('autoHoldEnabled=false disables every demand', () => {
    expect(countdownController(-59, false, MINI).shouldHold).toBeNull();
  });

  it('ignores non-HOLD_POINT kinds entirely', () => {
    expect(countdownController(0, true, MINI).shouldHold).toBeNull(); // LIFTOFF at 0 is EVENT
    expect(countdownController(-14, true, MINI).shouldHold).toBeNull(); // IGNITION passed
  });

  it('defaults to DEFAULT_PSLV_SEQUENCE with an empty release set', () => {
    expect(countdownController(-60, true).shouldHold?.id).toBe('hold-s1-pressure');
    expect(countdownController(-61, true).shouldHold).toBeNull();
  });
});

describe('formatOffsetLabel', () => {
  it('renders T-/T+ stamps with total minutes', () => {
    expect(formatOffsetLabel(-600)).toBe('T-10:00');
    expect(formatOffsetLabel(-15)).toBe('T-00:15');
    // M11 NIT-2: the liftoff node is neither T- nor T+ — it stamps "TLO".
    expect(formatOffsetLabel(0)).toBe('TLO');
    expect(formatOffsetLabel(152)).toBe('T+02:32');
    expect(formatOffsetLabel(3600)).toBe('T+60:00');
  });
});
