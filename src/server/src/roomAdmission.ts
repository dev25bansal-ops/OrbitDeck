/**
 * ROOM ADMISSION CONTROL — extracted from `server.ts` (2026-10-20, ISS-08).
 *
 * WHY THIS EXISTED: `server.ts` was 4,593 lines — 59% of the whole server
 * source — and the room-admission rules were buried in the middle of the
 * socket handler. Those rules are the SECURITY-CRITICAL part of the gateway:
 * they decide who may take the instructor seat (which carries inject /
 * clear / journal / round rights) and who may join as a trainee.
 *
 * The extraction is a no-op for behaviour: every rule, every gate code and
 * every comment moved VERBATIM. What it buys is that the rules can now be
 * unit-tested as PURE functions — no `activeSessions` map, no socket, no
 * server — and read in one place.
 *
 * The `activeSessions` lookup is injected as a callback rather than imported,
 * so this module has no dependency on the server module and no circular
 * import. The caller passes a lookup that returns undefined for a missing
 * room.
 */

/** The minimal identity shape the admission rules need. */
export interface AdmissionUser {
  operatorId: string;
  role: string;
}

/** The minimal seat state the admission rules need. */
export interface AdmissionSession {
  createdBy: string;
  instructorSocketId?: string;
  traineeSocketIds: string[];
  handover?: {
    grantedTo: string[];
    revoked: string[];
  };
}

/** The socket facts the admission rules need. */
export interface AdmissionSocket {
  id: string;
  data: { user?: AdmissionUser };
}

export interface CanJoinRoomResult {
  ok: boolean;
  reason?: string;
  code?: string;
}

/** The trainee cap: a room holds at most this many non-instructor seats. */
export const MAX_TRAINEES = 16;

/**
 * Instructor-seat authorization.
 *
 * Three tiers, in order:
 *   1. The room's creator is always authorized.
 *   2. A durable REVOCATION always denies, even against an active grant.
 *   3. Otherwise, if the session has an explicit `handover` grant, only an
 *      allowlisted operator may take over; everyone else is denied.
 * With NO `handover` object at all, tier 3 does not run and the original
 * anyone-may-claim behaviour applies — which preserves every pre-existing
 * reclaim case exactly.
 */
export function instructorSeatAuthorized(session: AdmissionSession, operatorId: string): boolean {
  if (session.createdBy === operatorId) return true;
  const grant = session.handover;
  if (!grant) return true; // no explicit narrowing ⇒ deployed reclaim contract
  if (grant.revoked.includes(operatorId)) return false;
  return grant.grantedTo.includes(operatorId);
}

/**
 * Can this socket take a seat in this room?
 *
 * `lookupRoom` returns the room's session, or undefined when the room does
 * not exist. Injecting it keeps this module free of the server's session
 * store (and of any circular import).
 */
export function canJoinRoom(
  socket: AdmissionSocket,
  roomId: string,
  lookupRoom: (roomId: string) => AdmissionSession | undefined,
): CanJoinRoomResult {
  const user = socket.data.user;
  if (!user || !user.role) {
    return { ok: false, code: 'UNAUTHENTICATED', reason: 'Socket missing JWT payload' };
  }
  const session = lookupRoom(roomId);
  if (!session) {
    return { ok: false, code: 'ROOM_NOT_FOUND', reason: `Room ${roomId} does not exist` };
  }
  // Role-bound ownership: instructor owns the room; trainees/observers may
  // only join if the instructor is present and there is room for them.
  // Wave 53 (audit B-6): while the creating instructor still HOLDS the seat,
  // nobody else may take it — before this check any instructor JWT could seat
  // a room another instructor created and inherit its inject/clear/journal/
  // round rights. Ownership is intentionally released when the creator's seat
  // is released on disconnect (the deployed reclaim contract: a room whose
  // instructor drops is instructor-claimable again), so the guard is scoped
  // to the live-seat case, not to the room's lifetime.
  if (user.role === 'instructor') {
    // Deployed contract: a room with SOME instructor seated reports
    // ROOM_HAS_INSTRUCTOR (gateCodes pins this code).
    //
    // W53 (audit B-6) considered a hard `createdBy` refusal here and measured
    // why it is wrong: the shipped reclaim contract (gateCodes "instructor
    // disconnect releases the seat; the surviving room is instructor-claimable
    // again") is intentional product behaviour — rooms are reusable. What the
    // audit's evidence actually shows is an ACCOUNTABILITY gap, not a join
    // gap: a different instructor could inherit inject/clear/journal/round
    // rights with nothing in the record saying the leadership changed. That is
    // closed at the seat-assignment site, which journals the handover.
    if (session.instructorSocketId && session.instructorSocketId !== socket.id) {
      return { ok: false, code: 'ROOM_HAS_INSTRUCTOR', reason: 'Room already has an instructor; only one instructor per mission' };
    }
    // W56 (audit item 1): the FREE-seat case is where cross-instructor seizure
    // actually lived. Before this, ANY instructor could take over a room
    // created by someone else the moment its instructor dropped — inheriting
    // inject/clear/journal/round rights. `createdBy` is still not a hard gate
    // (that would break the pinned reclaim contract above), so the narrowing is
    // EXPLICIT and opt-in: it applies only when the session carries a `handover`
    // grant. With no grant, behaviour is byte-for-byte the pre-W56 contract.
    if (!instructorSeatAuthorized(session, user.operatorId)) {
      return {
        ok: false,
        code: 'HANDOVER_NOT_AUTHORIZED',
        reason: 'Instructor handover for this room has not been authorized; ask the room\'s creator to authorize you',
      };
    }
    return { ok: true };
  }
  // Trainee / observer paths
  if (!session.instructorSocketId) {
    return { ok: false, code: 'NO_INSTRUCTOR', reason: 'Room has no instructor present; trainees cannot join an unowned room' };
  }
  if (session.traineeSocketIds.length >= MAX_TRAINEES) {
    return { ok: false, code: 'ROOM_FULL', reason: `Trainee cap reached (${MAX_TRAINEES})` };
  }
  return { ok: true };
}
