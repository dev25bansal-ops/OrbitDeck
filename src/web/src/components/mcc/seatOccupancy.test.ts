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
  deriveOccupancy,
  initialsOf,
  occupantLabel,
  type SeatMember,
} from './seatOccupancy';
import { CONSOLE_POSITIONS } from './consolePositions';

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
    expect(seats.FLIGHT).toEqual({ occupant: 'MINE', isMe: true });
    expect(seats.GNC).toEqual({ occupant: 'THEIRS', isMe: false });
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
    expect(seats.FLIGHT).toEqual({ occupant: 'I', isMe: true });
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
