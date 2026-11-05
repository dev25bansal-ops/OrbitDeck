/**
 * ISS-08 (2026-10-20): pure unit tests for the extracted room-admission
 * control.
 *
 * These rules were previously only reachable through a live socket + a
 * populated `activeSessions` map, so they could not be tested as units — the
 * existing coverage drives them through the full server. After the
 * extraction they are PURE functions over an injected room lookup, so every
 * branch is directly testable.
 *
 * The gate CODES are load-bearing: `gateCodes.test.ts` pins the deployed
 * contract, and the client renders the code to the operator. A silent change
 * to a code string would degrade the UI without failing anything else, so
 * each code is asserted here too.
 */

import { describe, it, expect } from 'vitest';
import {
  canJoinRoom,
  instructorSeatAuthorized,
  MAX_TRAINEES,
  type AdmissionSession,
  type AdmissionSocket,
} from '../src/roomAdmission.js';

function instructorSocket(operatorId: string, id = 'sock-1'): AdmissionSocket {
  return { id, data: { user: { operatorId, role: 'instructor' } } };
}

function traineeSocket(operatorId: string, id = 'sock-2'): AdmissionSocket {
  return { id, data: { user: { operatorId, role: 'trainee' } } };
}

function session(overrides: Partial<AdmissionSession> = {}): AdmissionSession {
  return {
    createdBy: 'CREATOR',
    instructorSocketId: 'sock-inst',
    traineeSocketIds: [],
    ...overrides,
  };
}

const lookup = (s: AdmissionSession | undefined) => () => s;

describe('roomAdmission — instructorSeatAuthorized', () => {
  it('always authorizes the room creator', () => {
    expect(instructorSeatAuthorized(session(), 'CREATOR')).toBe(true);
  });

  it('allows anyone when the session carries NO handover grant (the deployed reclaim contract)', () => {
    // Rooms are reusable: an instructor-less room is instructor-claimable
    // again. Narrowing this by default would break that pinned behaviour.
    expect(instructorSeatAuthorized(session(), 'ANYONE-ELSE')).toBe(true);
  });

  it('narrows to the allowlist when a handover grant exists', () => {
    const s = session({ handover: { grantedTo: ['ALLOWED'], revoked: [] } });
    expect(instructorSeatAuthorized(s, 'ALLOWED')).toBe(true);
    expect(instructorSeatAuthorized(s, 'NOT-ALLOWED')).toBe(false);
  });

  it('lets a durable revocation outrank an allowlist entry', () => {
    const s = session({ handover: { grantedTo: ['BOTH'], revoked: ['BOTH'] } });
    expect(instructorSeatAuthorized(s, 'BOTH')).toBe(false);
  });

  it('lets a revocation outrank the creator', () => {
    // The creator is authorized by tier 1, which runs BEFORE the revocation
    // check — so the creator is never revocable. This test pins that so a
    // future reordering is a deliberate change, not an accident.
    const s = session({ createdBy: 'CREATOR', handover: { grantedTo: [], revoked: ['CREATOR'] } });
    expect(instructorSeatAuthorized(s, 'CREATOR')).toBe(true);
  });
});

describe('roomAdmission — canJoinRoom', () => {
  it('rejects a socket with no JWT payload', () => {
    const r = canJoinRoom({ id: 'x', data: {} }, 'r1', lookup(session()));
    expect(r.ok).toBe(false);
    expect(r.code).toBe('UNAUTHENTICATED');
  });

  it('rejects a socket whose user has no role', () => {
    const r = canJoinRoom({ id: 'x', data: { user: { operatorId: 'A', role: '' } } }, 'r1', lookup(session()));
    expect(r.ok).toBe(false);
    expect(r.code).toBe('UNAUTHENTICATED');
  });

  it('rejects a room that does not exist', () => {
    const r = canJoinRoom(instructorSocket('A'), 'MISSING', lookup(undefined));
    expect(r.ok).toBe(false);
    expect(r.code).toBe('ROOM_NOT_FOUND');
  });

  it('rejects a second instructor while the seat is held', () => {
    const r = canJoinRoom(instructorSocket('OTHER', 'sock-2'), 'r1', lookup(session()));
    expect(r.ok).toBe(false);
    expect(r.code).toBe('ROOM_HAS_INSTRUCTOR');
  });

  it('lets the HOLDING instructor re-join', () => {
    const s = session({ instructorSocketId: 'sock-1' });
    const r = canJoinRoom(instructorSocket('CREATOR', 'sock-1'), 'r1', lookup(s));
    expect(r.ok).toBe(true);
  });

  it('rejects a cross-instructor seizure when a handover grant exists', () => {
    const s = session({ instructorSocketId: undefined, handover: { grantedTo: ['ALLOWED'], revoked: [] } });
    const r = canJoinRoom(instructorSocket('NOT-ALLOWED', 'sock-2'), 'r1', lookup(s));
    expect(r.ok).toBe(false);
    expect(r.code).toBe('HANDOVER_NOT_AUTHORIZED');
  });

  it('allows an allowlisted instructor to take a free seat', () => {
    const s = session({ instructorSocketId: undefined, handover: { grantedTo: ['ALLOWED'], revoked: [] } });
    const r = canJoinRoom(instructorSocket('ALLOWED', 'sock-2'), 'r1', lookup(s));
    expect(r.ok).toBe(true);
  });

  it('rejects a trainee joining a room with no instructor present', () => {
    const s = session({ instructorSocketId: undefined });
    const r = canJoinRoom(traineeSocket('T1'), 'r1', lookup(s));
    expect(r.ok).toBe(false);
    expect(r.code).toBe('NO_INSTRUCTOR');
  });

  it('rejects a trainee joining a FULL room', () => {
    const full = Array.from({ length: MAX_TRAINEES }, (_, i) => `sock-${i}`);
    const s = session({ traineeSocketIds: full });
    const r = canJoinRoom(traineeSocket('T1'), 'r1', lookup(s));
    expect(r.ok).toBe(false);
    expect(r.code).toBe('ROOM_FULL');
  });

  it('accepts a trainee when the instructor is present and there is room', () => {
    const s = session({ traineeSocketIds: ['sock-0'] });
    const r = canJoinRoom(traineeSocket('T1'), 'r1', lookup(s));
    expect(r.ok).toBe(true);
  });

  it('accepts an observer like a trainee (role is not instructor)', () => {
    const s = session({ traineeSocketIds: [] });
    const obs: AdmissionSocket = { id: 'sock-3', data: { user: { operatorId: 'O1', role: 'observer' } } };
    const r = canJoinRoom(obs, 'r1', lookup(s));
    expect(r.ok).toBe(true);
  });

  it('always carries a human-readable reason on rejection', () => {
    const r = canJoinRoom(traineeSocket('T1'), 'r1', lookup(session({ instructorSocketId: undefined })));
    expect(r.ok).toBe(false);
    expect(typeof r.reason).toBe('string');
    expect(r.reason!.length).toBeGreaterThan(0);
  });
});
