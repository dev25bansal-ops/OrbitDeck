/**
 * The join-failure classifier — BOTH directions.
 *
 * THE DEFECT THIS PINS
 * ─────────────────────
 * `isJoinFailure(code, message)` decided whether a gateway error meant "the
 * join failed". The set of codes it consulted was HAND-LISTED, and the list
 * had already drifted:
 *
 *  1. `HANDOVER_NOT_AUTHORIZED` was missing. The room admission gate emits it
 *     when a trainee tries to take over a room that already has an
 *     instructor (src/server/src/roomAdmission.ts). The client therefore
 *     read that refusal as "not a join failure" and neither reported it nor
 *     aborted the join — the request hung until the join timeout.
 *  2. The entitlement codes were absent entirely. A join refused because the
 *     seat has no plan, no named seat or lacks a capability is a join
 *     failure, and the shared contract already names those codes
 *     (`ENTITLEMENT_CODES` in @shared/commercial) — the contract's own
 *     comment says so: "The client's room-join path classifies failures by
 *     code (see `isJoinFailure` …), so an entitlement refusal MUST carry one
 *     of these or the client will read it as a generic, non-fatal error and
 *     hang until the join timeout."
 *
 * The fix DERIVES the set instead of maintaining it: room admission codes ∪
 * the contract's entitlement codes, minus the explicit exclusions.
 *
 * THE EXCLUSIONS ARE THE OTHER HALF OF THE CONTRACT
 * ──────────────────────────────────────────────────
 * `NOT_IN_ROOM`, `FORBIDDEN` and `RATE_LIMITED` are NOT join failures:
 *  - NOT_IN_ROOM is a request-scoped refusal, not an admission decision.
 *  - FORBIDDEN is the generic authorisation refusal — and entitlement
 *    refusals use it, so it must stay OUT of the join-failure set: an
 *    entitlement refusal is reported through the entitlement path.
 *  - RATE_LIMITED is a throttle. The client backs off and retries; aborting
 *    the join would punish a transient limit.
 *
 * Both directions are asserted: every code that MUST be a join failure is,
 * and every code that must NOT be, is not. A one-sided test would pass on a
 * classifier that returns `true` for everything.
 */
import { describe, expect, it, vi } from 'vitest';
import { ENTITLEMENT_CODES } from '@shared/commercial';

// socketService pulls in the socket transport and the session token at import
// time; neither is under test here, and the house pattern is to mock them.
vi.mock('socket.io-client', () => ({ io: vi.fn() }));
vi.mock('./apiAuth', () => ({
  getApiToken: vi.fn().mockResolvedValue('trainee-token'),
  clearApiToken: vi.fn(),
}));

import { isJoinFailure, JOIN_FAILURE_CODES } from './socketService';

/**
 * The room admission codes the gateway emits on the join path.
 * Written out here on purpose: this is the SERVER's truth, pinned
 * independently of the client's derivation, so the two cannot drift
 * together.
 */
const ROOM_ADMISSION_CODES = [
  'UNAUTHENTICATED',
  'UNAUTHORIZED',
  'ROOM_NOT_FOUND',
  'ROOM_HAS_INSTRUCTOR',
  'HANDOVER_NOT_AUTHORIZED',
  'NO_INSTRUCTOR',
  'ROOM_FULL',
  'JOIN_DENIED',
  'VALIDATION_ERROR',
  'CAPACITY',
] as const;

/** Codes that must never be classified as a join failure. */
const NOT_JOIN_FAILURE_CODES = ['NOT_IN_ROOM', 'FORBIDDEN', 'RATE_LIMITED'] as const;

describe('isJoinFailure — the codes that DO mean the join failed', () => {
  it('classifies every room admission refusal as a join failure', () => {
    for (const code of ROOM_ADMISSION_CODES) {
      expect(isJoinFailure(code, 'anything'), `${code} must be a join failure`).toBe(true);
    }
  });

  it('classifies HANDOVER_NOT_AUTHORIZED as a join failure (the drift that was there)', () => {
    // The specific defect: the hand-listed set never learned this code, so a
    // trainee trying to take over an instructor-owned room hung until timeout.
    expect(isJoinFailure('HANDOVER_NOT_AUTHORIZED', '')).toBe(true);
    expect(JOIN_FAILURE_CODES.has('HANDOVER_NOT_AUTHORIZED')).toBe(true);
  });

  it('classifies UNAUTHORIZED as a join failure (GAP-4 stale session token)', () => {
    // The gateway's per-event revalidation emits UNAUTHORIZED on join_room when
    // the session token went stale between connect and join; unregistered, the
    // join hung until timeout instead of settling by the error.
    expect(isJoinFailure('UNAUTHORIZED', 'Session token expired or revoked — reconnect with a fresh mission token')).toBe(true);
    expect(JOIN_FAILURE_CODES.has('UNAUTHORIZED')).toBe(true);
  });

  it('classifies every entitlement refusal as a join failure', () => {
    for (const code of ENTITLEMENT_CODES) {
      expect(isJoinFailure(code, 'anything'), `${code} must be a join failure`).toBe(true);
    }
  });

  it('has no entitlement code missing from the derived set', () => {
    for (const code of ENTITLEMENT_CODES) {
      expect(JOIN_FAILURE_CODES.has(code)).toBe(true);
    }
  });
});

describe('isJoinFailure — the codes that do NOT mean the join failed', () => {
  it('never classifies NOT_IN_ROOM, FORBIDDEN or RATE_LIMITED as a join failure', () => {
    for (const code of NOT_JOIN_FAILURE_CODES) {
      expect(isJoinFailure(code, 'anything'), `${code} must not be a join failure`).toBe(false);
      expect(JOIN_FAILURE_CODES.has(code)).toBe(false);
    }
  });

  it('keeps FORBIDDEN out even though it is the generic authorisation refusal', () => {
    // An entitlement refusal is reported through the entitlement path; if
    // FORBIDDEN were a join failure, every plan refusal would also abort the
    // join as a transport error.
    expect(isJoinFailure('FORBIDDEN', '')).toBe(false);
  });

  it('does not classify an unknown code as a join failure', () => {
    expect(isJoinFailure('SOMETHING_ELSE', '')).toBe(false);
    expect(isJoinFailure('INTERNAL_ERROR', '')).toBe(false);
  });
});

describe('isJoinFailure — the derived set is exactly the contract', () => {
  it('is the room admission codes ∪ the entitlement codes, minus the exclusions', () => {
    const expected = new Set<string>([
      ...ROOM_ADMISSION_CODES,
      ...ENTITLEMENT_CODES,
    ]);
    for (const code of NOT_JOIN_FAILURE_CODES) expected.delete(code);

    expect([...JOIN_FAILURE_CODES].sort()).toEqual([...expected].sort());
  });

  it('holds nothing beyond the two sources', () => {
    // No hand-added strays: the set is exactly what the two sources say.
    for (const code of JOIN_FAILURE_CODES) {
      const fromRoom = (ROOM_ADMISSION_CODES as readonly string[]).includes(code);
      const fromEntitlement = (ENTITLEMENT_CODES as readonly string[]).includes(code);
      expect(fromRoom || fromEntitlement, `${code} is in the set but in neither source`).toBe(true);
    }
  });
});

describe('isJoinFailure — the message fallback', () => {
  it('still recognises the gateway strings when there is no structured code', () => {
    expect(isJoinFailure(undefined, 'Room not found')).toBe(true);
    expect(isJoinFailure(undefined, 'Trainee cap reached')).toBe(true);
    expect(isJoinFailure(undefined, 'Room already has an instructor')).toBe(true);
    expect(isJoinFailure(undefined, 'No instructor present')).toBe(true);
  });

  it('does not guess from an unrelated message', () => {
    expect(isJoinFailure(undefined, 'Socket disconnected')).toBe(false);
    expect(isJoinFailure(undefined, '')).toBe(false);
  });

  it('prefers the structured code over the message', () => {
    // A code that IS a join failure wins even if the text reads otherwise…
    expect(isJoinFailure('ROOM_FULL', 'something unrelated')).toBe(true);
    // …and a code that is NOT one wins even if the text looks like a failure.
    expect(isJoinFailure('FORBIDDEN', 'room not found')).toBe(false);
  });
});
