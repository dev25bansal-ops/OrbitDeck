import { describe, expect, it } from 'vitest';
import {
  deriveOccupancy,
  findDoubleSeated,
  initialsOf,
  swapSeats,
  type SeatMember,
  type SeatOccupancy,
} from '../../src/components/mcc/seatOccupancy';
import type { ConsolePositionId } from '../../src/components/mcc/consolePositions';

const mem = (operatorId: string, displayName: string, role = 'trainee'): SeatMember => ({
  operatorId,
  displayName,
  role,
});

const full = (): SeatOccupancy => ({
  FLIGHT: null,
  GNC: null,
  EPS: null,
  TTC: null,
  COMMS: null,
  SCIENCE: null,
});

describe('K3-36 - identity keys on operatorId, never the display label', () => {
  it('two DIFFERENT operators sharing a display label are NOT double-seated', () => {
    const { seats } = deriveOccupancy([mem('ops-A', 'Guest'), mem('ops-B', 'Guest')], null);
    expect(seats.FLIGHT?.occupant).toBe('Guest');
    expect(seats.GNC?.occupant).toBe('Guest');
    // Pre-fix this returned ['Guest'] - a healthy room reported as broken.
    expect(findDoubleSeated(seats)).toEqual([]);
  });

  it('each seat carries the operatorId it was derived from', () => {
    const { seats } = deriveOccupancy([mem('i1', 'FLY', 'instructor'), mem('t1', 'T1'), mem('o1', 'OBS', 'observer')], 't1');
    expect(seats.FLIGHT?.operatorId).toBe('i1');
    expect(seats.GNC?.operatorId).toBe('t1');
    expect(seats.SCIENCE?.operatorId).toBe('o1');
    expect(seats.GNC?.isMe).toBe(true);
  });

  it('a genuine double-seat is still reported, keyed by operator id', () => {
    const seats = full();
    seats.FLIGHT = { operatorId: 'ops-A', occupant: 'Guest', isMe: false };
    seats.GNC = { operatorId: 'ops-A', occupant: 'Renamed', isMe: false };
    seats.EPS = { operatorId: 'ops-B', occupant: 'Guest', isMe: false };
    expect(findDoubleSeated(seats)).toEqual(['ops-A']);
  });

  it('swapping two same-named occupants keeps the identities distinct', () => {
    const { seats } = deriveOccupancy([mem('ops-A', 'Guest'), mem('ops-B', 'Guest')], null);
    const after = swapSeats(seats, 'FLIGHT', 'GNC');
    expect(after.FLIGHT?.operatorId).toBe('ops-B');
    expect(after.GNC?.operatorId).toBe('ops-A');
    expect(findDoubleSeated(after)).toEqual([]);
  });
});

describe('K3-37 - swapSeats rejects ids off the canonical roster', () => {
  it('"toString" is not a seat: same reference, no prototype method injected', () => {
    const before = full();
    before.FLIGHT = { operatorId: 'ops-A', occupant: 'Alice', isMe: false };
    before.GNC = { operatorId: 'ops-B', occupant: 'Bob', isMe: false };
    // Pre-fix `in` walked Object.prototype, so these PASSED the guard and the
    // returned map carried FLIGHT === Object.prototype.toString.
    const a = swapSeats(before, 'toString' as ConsolePositionId, 'GNC');
    expect(a).toBe(before);
    expect(a.FLIGHT?.operatorId).toBe('ops-A');
    expect(swapSeats(before, 'FLIGHT', 'toString' as ConsolePositionId)).toBe(before);
    expect(swapSeats(before, 'constructor' as ConsolePositionId, 'FLIGHT')).toBe(before);
  });

  it('the canonical roster still swaps normally', () => {
    const before = full();
    before.FLIGHT = { operatorId: 'ops-A', occupant: 'Alice', isMe: false };
    before.GNC = { operatorId: 'ops-B', occupant: 'Bob', isMe: false };
    const after = swapSeats(before, 'FLIGHT', 'GNC');
    expect(after).not.toBe(before);
    expect(after.FLIGHT?.operatorId).toBe('ops-B');
    expect(after.GNC?.operatorId).toBe('ops-A');
  });
});

describe('K3-65 - initialsOf ignores nobiliary particles', () => {
  it('a surname-only particle label badges the surname, not the particle', () => {
    expect(initialsOf('van der Berg')).toBe('BE');
    expect(initialsOf('de la Cruz')).toBe('CR');
  });

  it('given + surname across particles is unchanged', () => {
    expect(initialsOf('Juan de la Cruz')).toBe('JC');
    expect(initialsOf('Ludwig van Beethoven')).toBe('LB');
  });

  it('the pre-existing shapes are preserved', () => {
    expect(initialsOf('Jane Doe')).toBe('JD');
    expect(initialsOf('INSTRUCTOR')).toBe('IN');
    expect(initialsOf('TRAINEE·AB12')).toBe('TA');
    expect(initialsOf('  ')).toBe('');
  });
});