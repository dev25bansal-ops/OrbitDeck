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
  /** Stable member key for the seat’s holder — the SAME id space
   *  `SeatMember.operatorId` uses. This is the identity the handover machine
   *  and findDoubleSeated key on; it is never a display string. */
  operatorId: string;
  /** Display label (displayName, else operatorId) — presentation only. */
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

/**
 * Up-to-two-letter initials for a display label ("Jane Doe" → "JD").
 *
 * Lowercase nobiliary particles ("van", "de", "la", …) carry no initial, so
 * they are skipped when choosing the given and surname words: a surname-only
 * label like "van der Berg" badges "BE" (Berg), not "VB". If every word IS a
 * particle the label is used verbatim (nothing is discarded). When only one
 * meaningful word survives, the single-word rule applies (first two letters
 * — "INSTRUCTOR" → "IN").
 */
const NAME_PARTICLES: ReadonlySet<string> = new Set([
  'van', 'von', 'de', 'del', 'der', 'di', 'da', 'la', 'le', 'den', 'ten', 'ter',
]);

export function initialsOf(label: string): string {
  const all = label.trim().split(/[\s·\-_/]+/).filter((w) => w.length > 0);
  const meaningful = all.filter((w) => !NAME_PARTICLES.has(w.toLowerCase()));
  const words = meaningful.length > 0 ? meaningful : all;
  if (words.length === 0) return '';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[words.length - 1][0]).toUpperCase();
}

/**
 * Derive the console-seat occupancy for a room roster. Pure and
 * deterministic: no Date.now(), no Math.random(), no input mutation.
 *
 * W59: the roster is de-duplicated by `operatorId` FIRST. The wire source
 * (useSeatOccupancy → rosterFromRaw) builds one row per entry in the gateway's
 * `traineeSocketIds[]` with no local dedupe, so a roster that repeats a socket
 * id — a reconnect that keeps a stale row, a gateway that echoes one id in two
 * `session_state_update` payloads — reached this function with the SAME person
 * listed twice. The pool loop then seated them twice: one operator showed a
 * badge at two desks (FLIGHT *and* GNC), TWO seats were burned for one person,
 * and findDoubleSeated reported a double-seating that this function had itself
 * just manufactured. De-duplicating by identity restores the invariant the
 * module is built on — one occupant record per seat, one seat per operator —
 * at the single source of truth, so no caller has to remember to dedupe.
 *
 * Which row wins a duplicate is deterministic and stable: the FIRST occurrence
 * in operatorId-sorted order, i.e. a member's ROLE survives a duplicate row
 * that would have re-labelled them (an instructor repeated as a trainee keeps
 * the instructor seat). Sorting happens before the dedupe precisely so that
 * choice does not depend on wire order.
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

  // W59: stable + deterministic, then dedupe by identity. Array.prototype.sort
  // is stable in every engine this ships to, so equal operatorIds keep their
  // input order and "first wins" is well-defined.
  const sorted: SeatMember[] = [];
  const seenOperatorIds = new Set<string>();
  for (const m of [...members].sort(compareByOperatorId)) {
    if (seenOperatorIds.has(m.operatorId)) continue;
    seenOperatorIds.add(m.operatorId);
    sorted.push(m);
  }

  const instructors = sorted.filter((m) => m.role === 'instructor');
  const observers = sorted.filter((m) => m.role === 'observer');
  const pool = sorted.filter((m) => m.role !== 'instructor' && m.role !== 'observer');

  const seat = (m: SeatMember, at: ConsolePositionId): boolean => {
    const i = openSeats.indexOf(at);
    if (i === -1) return false;
    openSeats.splice(i, 1);
    seats[at] = {
      operatorId: m.operatorId,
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
      operatorId: m.operatorId,
      occupant: occupantLabel(m),
      isMe: myOperatorId !== null && m.operatorId === myOperatorId,
    };
  }

  return { seats, overflow, overflowCount: overflow.length };
}

// ── W54-M8 (2026-09-24): operator-seat handover state machine ───────────────
//
// A shift change between seats must be DETERMINISTIC and ATOMIC. The machine
// is pure (no clock, no randomness, no input mutation) and works on a
// SeatOccupancy snapshot:
//
//  1. beginHandover(state, before, fromSeat, toSeat) — arms the handover and
//     freezes the PRE-swap seating (`before`) as its authority. While a
//     handover is pending, consumers keep rendering `before` — the pre-swap
//     state — so no seat ever appears half-handed-over mid-flight.
//  2. completeHandover(state) — applies the atomic swap to `before` in ONE
//     pure call (swapSeats) and returns the post-swap seating. Either the
//     pre-swap or the post-swap map is visible, never a mix.
//  3. cancelHandover(state) — abandons the pending swap; seats stay as
//     `before` (identical to the pre-swap state).
//
// Invariants (pinned by tests): exactly one occupant record per seat (the
// SeatOccupancy type is a single value per key by construction); the swap
// only permutes, so an identity can never end up double-seated
// (findDoubleSeated audits that); a handover to an EMPTY seat moves the
// occupant there and empties the source — the source is empty post-swap,
// never mid-way.
//
// Identity note (same contract as deriveOccupancy): the machine sees
// whatever id space it is handed and keys seats by the SeatOccupant’s
// `operatorId` — the stable member key deriveOccupancy already carries.
// The `occupant` label is PRESENTATION ONLY: two DIFFERENT operators can
// legitimately share one ("Guest"), so identity never keys off it.

/** One armed handover: the seat the operator leaves, the seat they take,
 *  and the PRE-swap seating snapshot captured at begin time — the
 *  deterministic authority completeHandover swaps against. */
export interface PendingHandover {
  fromSeat: ConsolePositionId;
  toSeat: ConsolePositionId;
  /** Pre-swap seating (seat → occupant or null), frozen by reference. */
  before: SeatOccupancy;
}

/** W54-M8: deterministic handover machine state. `pending === null` = idle. */
export interface HandoverState {
  pending: PendingHandover | null;
}

/** Result of applying a pending handover: the machine back to idle plus the
 *  post-swap seating the observer must now render. */
export interface HandoverCompletion {
  state: HandoverState;
  after: SeatOccupancy;
}

/** A fresh, idle handover machine (no pending swap). */
export function idleHandover(): HandoverState {
  return { pending: null };
}

const isSeatId = (id: ConsolePositionId): boolean =>
  (SEAT_ORDER as readonly string[]).includes(id);

/**
 * Arm a handover FROM `fromSeat` TO `toSeat` against the pre-swap seating
 * `before` (the hook passes the current deriveOccupancy seats). Deterministic
 * guards, all returning the SAME state reference (no-op):
 *  - an unknown seat id (cannot be typed at runtime boundaries);
 *  - fromSeat === toSeat — a self handover is meaningless;
 *  Otherwise the pending handover is (re)armed: a NEW begin while one is
 *  pending REPLACES the old armed handover atomically — the replaced swap
 *  never applied, so no seat ever changed (the invariant holds).
 * `before` is captured BY REFERENCE and never mutated.
 */
export function beginHandover(
  state: HandoverState,
  before: SeatOccupancy,
  fromSeat: ConsolePositionId,
  toSeat: ConsolePositionId,
): HandoverState {
  if (!isSeatId(fromSeat) || !isSeatId(toSeat) || fromSeat === toSeat) return state;
  return { pending: { fromSeat, toSeat, before } };
}

/** Abandon a pending handover. Idle → SAME state reference. Seats remain
 *  the pre-swap snapshot (the observer never rendered anything else). */
export function cancelHandover(state: HandoverState): HandoverState {
  return state.pending === null ? state : { pending: null };
}

/**
 * The seating an observer renders while a handover is pending — ALWAYS the
 * pre-swap snapshot (or null when idle, i.e. "no handover opinion"). This is
 * what makes the swap atomic from the outside: between begin and complete the
 * visible seats are exactly the pre-swap state, and completeHandover returns
 * the post-swap state in one call.
 */
export function handoverVisibleSeats(state: HandoverState): SeatOccupancy | null {
  return state.pending?.before ?? null;
}

/**
 * THE atomic swap: exchange the occupants of `fromSeat` and `toSeat` in one
 * pure call. Every other seat keeps its exact value; an empty seat swaps
 * with a null (move semantics — the occupant relocates, the source empties).
 * Unknown ids (runtime-only) → SAME reference no-op. Input never mutated.
 */
export function swapSeats(
  before: SeatOccupancy,
  fromSeat: ConsolePositionId,
  toSeat: ConsolePositionId,
): SeatOccupancy {
  if (!isSeatId(fromSeat) || !isSeatId(toSeat)) return before;
  if (before[fromSeat] === before[toSeat]) return before;
  const after: SeatOccupancy = { ...before };
  after[toSeat] = before[fromSeat];
  after[fromSeat] = before[toSeat];
  return after;
}

/**
 * Apply the pending handover: swaps the captured pre-swap seating and returns
 * the post-swap map, with the machine back to idle. Idle → null (nothing was
 * armed, nothing changed). The returned `after` is the ONLY state in which
 * the moved operators ever appear re-seated — there is no intermediate form.
 */
export function completeHandover(state: HandoverState): HandoverCompletion | null {
  const pending = state.pending;
  if (pending === null) return null;
  return {
    state: { pending: null },
    after: swapSeats(pending.before, pending.fromSeat, pending.toSeat),
  };
}

/**
 * Audit the double-seating invariant: operator ids that appear in MORE than
 * one seat, sorted. A healthy occupancy (and every swapSeats output, since
 * the swap only permutes) returns []. Identity space = the stable
 * `operatorId`, NOT the `occupant` display label: two DIFFERENT operators can
 * share a label ("Guest", or a role stub like "TRAINEE"), and keying the
 * audit on it reported a healthy room as double-seated.
 */
export function findDoubleSeated(seats: SeatOccupancy): string[] {
  const seen = new Set<string>();
  const doubled = new Set<string>();
  for (const seat of SEAT_ORDER) {
    const occ = seats[seat];
    if (occ === null || occ === undefined) continue;
    const id = occ.operatorId;
    if (seen.has(id)) doubled.add(id);
    else seen.add(id);
  }
  return [...doubled].sort();
}
