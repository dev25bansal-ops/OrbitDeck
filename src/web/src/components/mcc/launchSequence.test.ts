/**
 * M07 (2026-09-18): unit suite for the pure launch/LEOP sequencer module.
 * Covers: computeSequenceView ordering + the DONE/ACTIVE/PENDING status
 * windows (incl. the 30 s boundary and the HOLDABLE hold-point special case),
 * nextMilestone/isTerminalReached, countdownController hold detection at
 * HOLD_POINT crossing, released-set suppression, the lapse grace window,
 * autoHold-off, and DEFAULT_PSLV_SEQUENCE invariants (monotonic tOffsetS,
 * LIFTOFF pinned at exactly 0, unique ids, >=1 HOLD_POINT). A05 adds:
 * PHASE_CROSSINGS integrity (MINOR-9), the shared holdCoordinator singleton
 * (BLOCKER-1b) and the sub-second TLO pin (NIT-10).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ACTIVE_WINDOW_S,
  DEFAULT_PSLV_SEQUENCE,
  HOLD_GRACE_S,
  PHASE_CROSSINGS,
  computeSequenceView,
  countdownController,
  formatOffsetLabel,
  holdCoordinator,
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

describe('non-finite clock guard (K3-33)', () => {
  it('computeSequenceView shows an explicitly-idle board for a clock that is not reporting', () => {
    // Pre-fix, tSec=+Infinity made every `deltaS <= 0` comparison true, so a
    // malformed clock rendered the WHOLE sequence PASS with
    // isTerminalReached=true — a plausible-looking GO board built from a
    // broken clock. A clock that is not reporting must never read as
    // "every node is done".
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const v = computeSequenceView(MINI, bad);
      expect(v.rows.every((r) => r.status === 'PENDING')).toBe(true);
      expect(v.isTerminalReached).toBe(false);
      expect(v.nextMilestone?.id).toBe('go');
    }
  });

  it('drops milestones with a non-finite tOffsetS instead of sorting on NaN', () => {
    const polluted = [...MINI, ms(Number.NaN, { id: 'bad-clock' })];
    const v = computeSequenceView(polluted, 0);
    expect(v.rows.map((r) => r.milestone.id)).toEqual(['go', 'hold', 'ign', 'lift', 'clear']);
    expect(v.rows.every((r) => Number.isFinite(r.deltaS))).toBe(true);
  });

  it('countdownController never demands a hold from a broken clock', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(countdownController(bad, true, MINI).shouldHold).toBeNull();
    }
  });

  it('a HOLD_POINT with a non-finite tOffsetS is not arbitrated', () => {
    const bad = ms(Number.NaN, { id: 'hold-bad', kind: 'HOLD_POINT' });
    expect(countdownController(0, true, [bad, ...MINI]).shouldHold).toBeNull();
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

  it('A05 NIT-10: sub-second offsets stamp TLO (pinned intent)', () => {
    // floor(|t|) === 0 → the node is within the same second as liftoff;
    // "T-00:00"/"T+00:00" would be noise, TLO is the intended stamp.
    expect(formatOffsetLabel(0.5)).toBe('TLO');
    expect(formatOffsetLabel(-0.5)).toBe('TLO');
    expect(formatOffsetLabel(0.999)).toBe('TLO');
    expect(formatOffsetLabel(-0.999)).toBe('TLO');
    // Exactly one second either way flips to the signed minute form.
    expect(formatOffsetLabel(1)).toBe('T+00:01');
    expect(formatOffsetLabel(-1)).toBe('T-00:01');
  });
});

describe('PHASE_CROSSINGS (A05 MINOR-9)', () => {
  it('every crossing id exists in DEFAULT_PSLV_SEQUENCE', () => {
    const ids = new Set(DEFAULT_PSLV_SEQUENCE.map((m) => m.id));
    for (const { id } of PHASE_CROSSINGS) {
      expect(ids.has(id), `PHASE_CROSSINGS references unknown milestone "${id}"`).toBe(true);
    }
  });

  it('crossings are chronological and never target PRELAUNCH/COUNTDOWN/HELD', () => {
    const offsets = PHASE_CROSSINGS.map(
      ({ id }) => DEFAULT_PSLV_SEQUENCE.find((m) => m.id === id)!.tOffsetS,
    );
    for (let i = 1; i < offsets.length; i++) {
      expect(offsets[i]).toBeGreaterThan(offsets[i - 1]!);
    }
    for (const { phase } of PHASE_CROSSINGS) {
      expect(['ASCENT', 'NOMINAL_OPS', 'LEOP']).toContain(phase);
    }
    // The handoffs land on the two tail nodes: power-positive → NOMINAL_OPS,
    // telem-nominal → LEOP (chronological, no backwards walk).
    expect(PHASE_CROSSINGS.map((c) => c.id)).toEqual(['power-positive', 'telem-nominal']);
  });
});

describe('holdCoordinator (A05 BLOCKER-1b: shared released/ack truth)', () => {
  afterEach(() => {
    holdCoordinator.reset();
  });

  it('release marks the id released and is idempotent', () => {
    expect(holdCoordinator.isReleased('h1')).toBe(false);
    holdCoordinator.release('h1');
    expect(holdCoordinator.isReleased('h1')).toBe(true);
    const snap = holdCoordinator.getSnapshot();
    holdCoordinator.release('h1'); // no change → no new snapshot identity
    expect(holdCoordinator.getSnapshot()).toBe(snap);
  });

  it('release clears a latched ack; ack is idempotent and single', () => {
    holdCoordinator.ack('h1');
    expect(holdCoordinator.isAcked('h1')).toBe(true);
    holdCoordinator.ack('h2'); // only one latch at a time
    expect(holdCoordinator.isAcked('h1')).toBe(false);
    expect(holdCoordinator.isAcked('h2')).toBe(true);
    holdCoordinator.release('h2');
    expect(holdCoordinator.isAcked('h2')).toBe(false);
  });

  it('subscribers are notified on every mutation and can unsubscribe', () => {
    const seen = vi.fn();
    const unsub = holdCoordinator.subscribe(seen);
    holdCoordinator.release('h1');
    expect(seen).toHaveBeenCalledTimes(1);
    holdCoordinator.ack('h2');
    expect(seen).toHaveBeenCalledTimes(2);
    holdCoordinator.reset();
    expect(seen).toHaveBeenCalledTimes(3);
    unsub();
    holdCoordinator.release('h3');
    expect(seen).toHaveBeenCalledTimes(3); // silent after unsubscribe
  });

  it('the released set is shared across readers (multi-instance fix)', () => {
    holdCoordinator.release('hold-s1-pressure');
    // A second "instance" reading the singleton sees the release, so
    // countdownController in that instance can never re-demand the hold.
    expect(
      countdownController(-59, true, DEFAULT_PSLV_SEQUENCE, holdCoordinator.getSnapshot().released)
        .shouldHold,
    ).toBeNull();
  });

  it('reset returns to cold bookkeeping and is a no-op when already cold', () => {
    const cold = holdCoordinator.getSnapshot();
    holdCoordinator.reset();
    expect(holdCoordinator.getSnapshot()).toBe(cold); // identity stable when nothing changed
    holdCoordinator.release('x');
    holdCoordinator.reset();
    expect(holdCoordinator.isReleased('x')).toBe(false);
    expect(holdCoordinator.getSnapshot().ackId).toBeNull();
  });
});
