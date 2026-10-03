/**
 * W5B (2026-09-19): seatOccupancy — deterministic console-seat assignment
 * from a multiplayer room roster.
 *
 * Pure suite (no DOM, no sockets): the tab-bar crew overlay must be stable
 * across renders, so every rule (canonical order, instructor→FLIGHT pin,
 * observers take the last seats, isMe flag, overflow tail, empty roster)
 * is pinned here, plus determinism under shuffled input.
 */
import { describe, expect, it } from 'vitest';
import {
  SEAT_ORDER,
  beginHandover,
  cancelHandover,
  completeHandover,
  deriveOccupancy,
  findDoubleSeated,
  handoverVisibleSeats,
  idleHandover,
  initialsOf,
  occupantLabel,
  swapSeats,
  type SeatMember,
  type SeatOccupancy,
  type SeatOccupant,
} from './seatOccupancy';
import { CONSOLE_POSITIONS, type ConsolePositionId } from './consolePositions';

const m = (operatorId: string, role: string, displayName?: string): SeatMember => ({
  operatorId,
  role,
  ...(displayName !== undefined ? { displayName } : {}),
});

describe('SEAT_ORDER', () => {
  it('matches the canonical CONSOLE_POSITIONS roster order', () => {
    expect([...SEAT_ORDER]).toEqual(CONSOLE_POSITIONS.map((p) => p.id));
    expect(SEAT_ORDER).toHaveLength(6);
  });
});

describe('deriveOccupancy — canonical order', () => {
  it('fills seats FLIGHT→SCIENCE in operatorId order for plain members', () => {
    const { seats } = deriveOccupancy(
      [m('ops-C', 'trainee', 'C'), m('ops-A', 'trainee', 'A'), m('ops-B', 'trainee', 'B')],
      null,
    );
    expect(seats.FLIGHT?.occupant).toBe('A');
    expect(seats.GNC?.occupant).toBe('B');
    expect(seats.EPS?.occupant).toBe('C');
    expect(seats.TTC).toBeNull();
    expect(seats.COMMS).toBeNull();
    expect(seats.SCIENCE).toBeNull();
  });

  it('six members fill all seats with zero overflow', () => {
    const members = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => m(id, 'trainee', id.toUpperCase()));
    const { seats, overflowCount } = deriveOccupancy(members, null);
    for (const seat of SEAT_ORDER) expect(seats[seat], seat).not.toBeNull();
    expect(overflowCount).toBe(0);
    // sorted by operatorId: a→FLIGHT … f→SCIENCE
    expect(seats.FLIGHT?.occupant).toBe('A');
    expect(seats.SCIENCE?.occupant).toBe('F');
  });
});

describe('deriveOccupancy — instructor pin', () => {
  it('instructor always takes FLIGHT even when others sort first', () => {
    const { seats } = deriveOccupancy(
      [m('aaa-trainee', 'trainee', 'T'), m('zzz-instr', 'instructor', 'I')],
      null,
    );
    expect(seats.FLIGHT?.occupant).toBe('I');
    expect(seats.GNC?.occupant).toBe('T'); // trainee falls to next open seat
  });

  it('multiple instructors: first pins FLIGHT, the rest join the pool', () => {
    const { seats } = deriveOccupancy(
      [m('i2', 'instructor', 'I2'), m('i1', 'instructor', 'I1'), m('t0', 'trainee', 'T0')],
      null,
    );
    expect(seats.FLIGHT?.occupant).toBe('I1'); // first instructor by operatorId
    expect(seats.GNC?.occupant).toBe('I2'); // second instructor, pool order (i2 < t0)
    expect(seats.EPS?.occupant).toBe('T0');
  });
});

describe('deriveOccupancy — observers take last seats', () => {
  it('one observer lands on SCIENCE, trainees fill from FLIGHT', () => {
    const { seats } = deriveOccupancy(
      [m('o1', 'observer', 'O'), m('t1', 'trainee', 'T1'), m('t2', 'trainee', 'T2')],
      null,
    );
    expect(seats.SCIENCE?.occupant).toBe('O');
    expect(seats.FLIGHT?.occupant).toBe('T1');
    expect(seats.GNC?.occupant).toBe('T2');
    expect(seats.EPS).toBeNull();
  });

  it('observers fill the tail in reverse canonical order (SCIENCE, COMMS)', () => {
    const { seats } = deriveOccupancy(
      [m('oA', 'observer', 'OA'), m('oB', 'observer', 'OB')],
      null,
    );
    expect(seats.SCIENCE?.occupant).toBe('OA'); // first observer (sorted) → last seat
    expect(seats.COMMS?.occupant).toBe('OB'); // second → second-to-last seat
    expect(seats.FLIGHT).toBeNull();
  });

  it('instructor + observer + trainee: FLIGHT pinned, SCIENCE tail, middle pool', () => {
    const { seats } = deriveOccupancy(
      [m('t1', 'trainee', 'T'), m('o1', 'observer', 'O'), m('i1', 'instructor', 'I')],
      null,
    );
    expect(seats.FLIGHT?.occupant).toBe('I');
    expect(seats.SCIENCE?.occupant).toBe('O');
    expect(seats.GNC?.occupant).toBe('T');
  });
});

describe('deriveOccupancy — isMe flag', () => {
  it('marks exactly the seat whose operatorId matches myOperatorId', () => {
    const { seats } = deriveOccupancy(
      [m('me-1', 'trainee', 'MINE'), m('other-2', 'trainee', 'THEIRS')],
      'me-1',
    );
    expect(seats.FLIGHT).toEqual({ operatorId: 'me-1', occupant: 'MINE', isMe: true });
    expect(seats.GNC).toEqual({ operatorId: 'other-2', occupant: 'THEIRS', isMe: false });
  });

  it('null myOperatorId → no seat is ever isMe', () => {
    const { seats } = deriveOccupancy([m('x', 'instructor', 'X')], null);
    expect(seats.FLIGHT?.isMe).toBe(false);
  });

  it('isMe works on the instructor-pinned FLIGHT seat too', () => {
    const { seats } = deriveOccupancy(
      [m('instr-id', 'instructor', 'I'), m('a-trainee', 'trainee', 'T')],
      'instr-id',
    );
    expect(seats.FLIGHT).toEqual({ operatorId: 'instr-id', occupant: 'I', isMe: true });
    expect(seats.GNC?.isMe).toBe(false);
  });
});

describe('deriveOccupancy — overflow', () => {
  it('members beyond six seats overflow in deterministic order', () => {
    const members = [
      m('s1', 'trainee', '1'), m('s2', 'trainee', '2'), m('s3', 'trainee', '3'),
      m('s4', 'trainee', '4'), m('s5', 'trainee', '5'), m('s6', 'trainee', '6'),
      m('s7', 'trainee', '7'), m('s8', 'trainee', '8'),
    ];
    const { seats, overflow, overflowCount } = deriveOccupancy(members, null);
    expect(overflowCount).toBe(2);
    expect(overflow.map(occupantLabel)).toEqual(['7', '8']); // sorted tail
    for (const seat of SEAT_ORDER) expect(seats[seat], seat).not.toBeNull();
  });

  it('an overflowed member never appears in any seat', () => {
    const members = Array.from({ length: 7 }, (_, i) =>
      m(`u${i}`, 'trainee', `U${i}`),
    );
    const { seats, overflow } = deriveOccupancy(members, 'u6');
    expect(overflow.map((o) => o.operatorId)).toEqual(['u6']);
    const occupants = SEAT_ORDER.map((s) => seats[s]?.occupant);
    expect(occupants).not.toContain('U6');
  });
});

describe('deriveOccupancy — empty roster', () => {
  it('no members → every seat null, zero overflow', () => {
    const { seats, overflowCount, overflow } = deriveOccupancy([], 'nobody');
    for (const seat of SEAT_ORDER) expect(seats[seat], seat).toBeNull();
    expect(overflowCount).toBe(0);
    expect(overflow).toEqual([]);
  });
});

describe('deriveOccupancy — determinism', () => {
  it('shuffled input yields identical results across calls', () => {
    const base: SeatMember[] = [
      m('k-obs', 'observer', 'OB'),
      m('a-instr', 'instructor', 'IN'),
      m('z-train', 'trainee', 'ZT'),
      m('m-train', 'trainee', 'MT'),
    ];
    const first = deriveOccupancy(base, 'm-train');
    const shuffled = [base[2], base[0], base[3], base[1]]; // different input order
    const second = deriveOccupancy(shuffled, 'm-train');
    expect(second).toEqual(first);
    // and a third call is identical too (pure, no hidden state)
    expect(deriveOccupancy([...shuffled].reverse(), 'm-train')).toEqual(first);
  });

  it('does not mutate the input array', () => {
    const members = [m('b', 'trainee'), m('a', 'instructor', 'A')];
    const snapshot = members.map((x) => ({ ...x }));
    deriveOccupancy(members, 'a');
    expect(members).toEqual(snapshot);
  });

  it('displayName falls back to operatorId when absent or blank', () => {
    const { seats } = deriveOccupancy([m('op-42', 'trainee'), m('op-43', 'trainee', '   ')], null);
    expect(seats.FLIGHT?.occupant).toBe('op-42');
    expect(seats.GNC?.occupant).toBe('op-43');
  });
});

describe('initialsOf', () => {
  it('derives up-to-two-letter initials for tooltips', () => {
    expect(initialsOf('Jane Doe')).toBe('JD');
    expect(initialsOf('INSTRUCTOR')).toBe('IN');
    expect(initialsOf('TRAINEE·AB12')).toBe('TA'); // · splits words
    expect(initialsOf('  ')).toBe('');
  });
});

// ══ W54-M8 (2026-09-24): operator-seat handover state machine ══════════════
// Additive suite: beginHandover / completeHandover / swapSeats and the
// atomicity invariants. Existing assertions above are untouched.

const occ = (label: string, isMe = false, operatorId = label): SeatOccupant => ({
  operatorId,
  occupant: label,
  isMe,
});

/** Build a full seat map from a sparse seat → label table (rest null). */
const makeSeats = (entries: Partial<Record<ConsolePositionId, string>>): SeatOccupancy => {
  const seats: SeatOccupancy = {
    FLIGHT: null,
    GNC: null,
    EPS: null,
    TTC: null,
    COMMS: null,
    SCIENCE: null,
  };
  for (const id of SEAT_ORDER) {
    const label = entries[id];
    if (label !== undefined) seats[id] = occ(label);
  }
  return seats;
};

describe('W54-M8 beginHandover', () => {
  it('arms a pending swap that freezes the PRE-swap snapshot by reference', () => {
    const before = makeSeats({ FLIGHT: 'Alice', GNC: 'Bob' });
    const h = beginHandover(idleHandover(), before, 'FLIGHT', 'GNC');
    expect(h.pending).not.toBeNull();
    expect(h.pending?.fromSeat).toBe('FLIGHT');
    expect(h.pending?.toSeat).toBe('GNC');
    expect(h.pending?.before).toBe(before); // captured, not copied
  });

  it('while pending, the visible seats ARE the pre-swap map (no half state)', () => {
    const before = makeSeats({ FLIGHT: 'Alice', GNC: 'Bob' });
    const h = beginHandover(idleHandover(), before, 'FLIGHT', 'GNC');
    expect(handoverVisibleSeats(h)).toBe(before);
    expect(handoverVisibleSeats(idleHandover())).toBeNull(); // idle → no opinion
  });

  it('self handover (from === to) and unknown seats are same-reference no-ops', () => {
    const idle = idleHandover();
    const before = makeSeats({ FLIGHT: 'Alice' });
    expect(beginHandover(idle, before, 'FLIGHT', 'FLIGHT')).toBe(idle);
    expect(beginHandover(idle, before, 'HOLODECK' as ConsolePositionId, 'GNC')).toBe(idle);
    expect(beginHandover(idle, before, 'FLIGHT', 'HOLODECK' as ConsolePositionId)).toBe(idle);
    expect(idle.pending).toBeNull();
  });

  it('begin while pending REPLACES the armed handover; the old never applied', () => {
    const before = makeSeats({ FLIGHT: 'Alice', GNC: 'Bob', EPS: 'Cara' });
    let h = beginHandover(idleHandover(), before, 'FLIGHT', 'GNC');
    h = beginHandover(h, before, 'FLIGHT', 'EPS');
    const comp = completeHandover(h);
    expect(comp).not.toBeNull();
    expect(comp!.after.EPS?.occupant).toBe('Alice');
    expect(comp!.after.FLIGHT?.occupant).toBe('Cara');
    expect(comp!.after.GNC?.occupant).toBe('Bob'); // GNC untouched by the doomed swap
  });
});

describe('W54-M8 completeHandover — deterministic atomic swap', () => {
  it('both-occupied: the two occupants exchange seats, all others identical', () => {
    const before = makeSeats({
      FLIGHT: 'Alice',
      GNC: 'Bob',
      EPS: 'Cara',
      COMMS: 'Dev',
    });
    const h = beginHandover(idleHandover(), before, 'FLIGHT', 'GNC');
    const comp = completeHandover(h);
    expect(comp).not.toBeNull();
    expect(comp!.state.pending).toBeNull(); // machine back to idle
    const after = comp!.after;
    expect(after.FLIGHT?.occupant).toBe('Bob');
    expect(after.GNC?.occupant).toBe('Alice');
    expect(after.EPS?.occupant).toBe('Cara'); // untouched
    expect(after.COMMS?.occupant).toBe('Dev');
    expect(after.TTC).toBeNull();
    expect(after.SCIENCE).toBeNull();
    // exactly-one-operator-per-seat + never-double-seated, held post-swap
    expect(findDoubleSeated(after)).toEqual([]);
    // the authority snapshot was never mutated
    expect(before.FLIGHT?.occupant).toBe('Alice');
    expect(before.GNC?.occupant).toBe('Bob');
  });

  it('empty target seat: the occupant MOVES and the source empties — never mid-way', () => {
    const before = makeSeats({ FLIGHT: 'Alice', SCIENCE: 'Zed' });
    const h = beginHandover(idleHandover(), before, 'FLIGHT', 'GNC');
    const after = completeHandover(h)!.after;
    expect(after.FLIGHT).toBeNull(); // empty AFTER the swap completes
    expect(after.GNC?.occupant).toBe('Alice');
    // during the pending phase the ONLY visible state is `before`, where
    // FLIGHT was still occupied — no silent empty anywhere in between
    expect(handoverVisibleSeats(h)?.FLIGHT?.occupant).toBe('Alice');
    expect(findDoubleSeated(after)).toEqual([]);
  });

  it('cancelled handover: machine idle again, the pre-swap seating never changed', () => {
    const before = makeSeats({ FLIGHT: 'Alice', GNC: 'Bob' });
    const h = beginHandover(idleHandover(), before, 'FLIGHT', 'GNC');
    const cancelled = cancelHandover(h);
    expect(cancelled.pending).toBeNull();
    expect(handoverVisibleSeats(cancelled)).toBeNull();
    expect(completeHandover(cancelled)).toBeNull(); // nothing armed to apply
    // the observer kept rendering `before` throughout — seats never changed
    expect(before.FLIGHT?.occupant).toBe('Alice');
    expect(before.GNC?.occupant).toBe('Bob');
  });

  it('complete on an idle machine returns null; cancel on idle keeps the SAME reference', () => {
    const idle = idleHandover();
    expect(completeHandover(idle)).toBeNull();
    expect(cancelHandover(idle)).toBe(idle);
  });

  it('is an involution: swapping back restores the EXACT original seating', () => {
    const original = makeSeats({ FLIGHT: 'Alice', GNC: 'Bob', TTC: 'Cara' });
    const one = completeHandover(beginHandover(idleHandover(), original, 'FLIGHT', 'TTC'))!.after;
    const back = completeHandover(beginHandover(idleHandover(), one, 'TTC', 'FLIGHT'))!.after;
    expect(back).toEqual(original);
  });

  it('never mutates the snapshot it swaps (purity)', () => {
    const original = makeSeats({ FLIGHT: 'Alice', GNC: 'Bob' });
    const snapshot = structuredClone(original);
    const one = completeHandover(beginHandover(idleHandover(), original, 'FLIGHT', 'GNC'))!.after;
    expect(original).toEqual(snapshot);
    // the AFTER map is a NEW object — the machine never edits in place
    expect(one).not.toBe(original);
    expect(one.FLIGHT).not.toBe(original.FLIGHT);
  });

  it('deterministic: the same pre-swap and seats yield identical results every call', () => {
    const run = (): SeatOccupancy => {
      const before = makeSeats({ FLIGHT: 'Alice', GNC: 'Bob', EPS: 'Cara' });
      return completeHandover(beginHandover(idleHandover(), before, 'EPS', 'GNC'))!.after;
    };
    expect(run()).toEqual(run());
    expect(run()).toEqual(run());
  });
});

describe('W54-M8 swapSeats (the atomic op)', () => {
  it('changes EXACTLY the two named seats and leaves every other value identical', () => {
    const before = makeSeats({ FLIGHT: 'Alice', GNC: 'Bob', EPS: 'Cara' });
    const after = swapSeats(before, 'FLIGHT', 'GNC');
    expect(after.FLIGHT?.occupant).toBe('Bob');
    expect(after.GNC?.occupant).toBe('Alice');
    for (const seat of SEAT_ORDER) {
      if (seat === 'FLIGHT' || seat === 'GNC') continue;
      expect(after[seat]).toEqual(before[seat]);
    }
  });

  it('identical values (both empty) → SAME reference; unknown ids → SAME reference', () => {
    const empty = makeSeats({});
    expect(swapSeats(empty, 'TTC', 'COMMS')).toBe(empty);
    const one = makeSeats({ FLIGHT: 'Alice' });
    expect(swapSeats(one, 'HOLODECK' as ConsolePositionId, 'GNC')).toBe(one);
  });
});

describe('W54-M8 findDoubleSeated (handover safety audit)', () => {
  it('a healthy occupancy lists no doubled identities', () => {
    expect(findDoubleSeated(makeSeats({ FLIGHT: 'A', GNC: 'B', EPS: 'C' }))).toEqual([]);
    const swapped = swapSeats(makeSeats({ FLIGHT: 'A', GNC: 'B' }), 'FLIGHT', 'GNC');
    expect(findDoubleSeated(swapped)).toEqual([]);
  });

  it('detects the same identity in two seats (sorted), ignoring empty seats', () => {
    const seats = makeSeats({ FLIGHT: 'Dup', GNC: 'Dup', EPS: 'Dup2' });
    expect(findDoubleSeated(seats)).toEqual(['Dup']);
  });
});
