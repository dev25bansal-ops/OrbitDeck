/**
 * W5B (2026-09-19): seatOccupancy — pure derivation of MCC console-seat
 * occupancy from a multiplayer room roster ("who is sitting at which desk").
 *
 * The MCC workspace tabs (FLIGHT/GNC/EPS/TTC/COMMS/SCIENCE, M03) gain a live
 * crew overlay: each room member is deterministically assigned a console
 * seat so a trainee can SEE that GNC is occupied by the instructor's peer,
 * not guess. Rules (fixed, no clock, no randomness — same roster in, same
 * seats out, every call):
 *
 *  1. Members are ordered by operatorId (plain string compare).
 *  2. The first instructor (in that order) ALWAYS pins to FLIGHT — the
 *     flight-director desk is the instructor's seat by MCC convention.
 *     Additional instructors fall back into the general pool.
 *  3. Observers take the LAST seats, filling the canonical order in reverse
 *     (SCIENCE, then COMMS, then TTC, …) — observers watch over the room's
 *     shoulder from the back row.
 *  4. Everyone else fills the remaining open seats in canonical order
 *     (FLIGHT, GNC, EPS, TTC, COMMS, SCIENCE), skipping taken seats.
 *  5. More members than six seats → the tail is unassigned (overflow),
 *     reported via overflowCount + the overflow list for the "+n" chip.
 *
 * Note on identity: the gateway's session broadcast keys seats by SOCKET id
 * (the wire never carries per-member operatorId/displayName), so the hook
 * feeds socket ids in as `operatorId` and honest role labels as
 * `displayName`. This module does not care which id space it is given — it
 * only needs a stable one.
 */
import { CONSOLE_POSITION_IDS, type ConsolePositionId } from './consolePositions';

/**
 * Canonical seat order — IS the roster tuple from consolePositions.ts (single
 * source of truth for console identity). Aliasing it here keeps the seating
 * rules in lock-step with the roster by construction: adding a console to
 * CONSOLE_POSITION_IDS extends the seat map automatically.
 */
export const SEAT_ORDER: readonly ConsolePositionId[] = CONSOLE_POSITION_IDS;

/** One room member as seen by the occupancy layer. */
export interface SeatMember {
  /** Stable member key (socket id on the wire, operatorId elsewhere). */
  operatorId: string;
  /** Human label for badges/tooltips; falls back to operatorId. */
  displayName?: string;
  /** Gateway role: 'instructor' | 'trainee' | 'observer' (other strings
   *  behave like trainees — canonical-order pool). */
  role: string;
}

/** Who sits at one console seat. */
export interface SeatOccupant {
  /** Display label (displayName, else operatorId). */
  occupant: string;
  /** True when this seat is occupied by the local console. */
  isMe: boolean;
}

export type SeatOccupancy = Record<ConsolePositionId, SeatOccupant | null>;

export interface OccupancyResult {
  seats: SeatOccupancy;
  /** Members with no seat left (deterministic: pool tail after seats run out). */
  overflow: SeatMember[];
  overflowCount: number;
}

function compareByOperatorId(a: SeatMember, b: SeatMember): number {
  if (a.operatorId < b.operatorId) return -1;
  if (a.operatorId > b.operatorId) return 1;
  return 0;
}

/** Label shown on badges/tooltips for one member. */
export function occupantLabel(m: Pick<SeatMember, 'operatorId' | 'displayName'>): string {
  const name = m.displayName?.trim();
  return name && name.length > 0 ? name : m.operatorId;
}

/** Up-to-two-letter initials for a display label ("Jane Doe" → "JD"). */
export function initialsOf(label: string): string {
  const words = label.trim().split(/[\s·\-_/]+/).filter((w) => w.length > 0);
  if (words.length === 0) return '';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[words.length - 1][0]).toUpperCase();
}

/**
 * Derive the console-seat occupancy for a room roster. Pure and
 * deterministic: no Date.now(), no Math.random(), no input mutation.
 */
export function deriveOccupancy(
  members: readonly SeatMember[],
  myOperatorId: string | null,
): OccupancyResult {
  const seats = {} as SeatOccupancy;
  for (const id of SEAT_ORDER) seats[id] = null;

  // Working copy: open seats tracked in canonical order.
  const openSeats: ConsolePositionId[] = [...SEAT_ORDER];
  const overflow: SeatMember[] = [];

  const sorted = [...members].sort(compareByOperatorId); // stable + deterministic
  const instructors = sorted.filter((m) => m.role === 'instructor');
  const observers = sorted.filter((m) => m.role === 'observer');
  const pool = sorted.filter((m) => m.role !== 'instructor' && m.role !== 'observer');

  const seat = (m: SeatMember, at: ConsolePositionId): boolean => {
    const i = openSeats.indexOf(at);
    if (i === -1) return false;
    openSeats.splice(i, 1);
    seats[at] = {
      occupant: occupantLabel(m),
      isMe: myOperatorId !== null && m.operatorId === myOperatorId,
    };
    return true;
  };

  // 1) Instructor pins to FLIGHT (first instructor in operatorId order).
  if (instructors.length > 0) {
    const [lead, ...rest] = instructors;
    if (!seat(lead, 'FLIGHT')) overflow.push(lead);
    if (rest.length > 0) {
      pool.push(...rest); // extra instructors behave like ordinary members
      pool.sort(compareByOperatorId);
    }
  }

  // 2) Observers take the LAST open seats (reverse canonical order).
  const reverseOrder: readonly ConsolePositionId[] = [...SEAT_ORDER].reverse();
  for (const obs of observers) {
    const target = reverseOrder.find((s) => openSeats.includes(s));
    if (!target || !seat(obs, target)) overflow.push(obs);
  }

  // 3) The pool fills the remaining seats in canonical order.
  for (const m of pool) {
    const next = openSeats.shift();
    if (!next) {
      overflow.push(m); // 5) no seats left → overflow tail
      continue;
    }
    seats[next] = {
      occupant: occupantLabel(m),
      isMe: myOperatorId !== null && m.operatorId === myOperatorId,
    };
  }

  return { seats, overflow, overflowCount: overflow.length };
}
