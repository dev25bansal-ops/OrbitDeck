/**
 * W56 (Wave 51 High item 1): cross-instructor room seizure on the FREE seat.
 *
 * What the code actually did before this fix (verified by reading
 * server.ts canJoinRoom, not by trusting the ticket):
 *   - A HELD instructor seat already returned ROOM_HAS_INSTRUCTOR (server.ts
 *     canJoinRoom). That case was fine.
 *   - A FREE instructor seat returned `{ ok: true }` for ANY instructor — the
 *     "deployed reclaim contract" that gateCodes.test.ts:5-17 and
 *     w53LeadServer.test.ts:194-200/276-284 deliberately pin. So ANY instructor
 *     could walk into someone else's room the instant its instructor dropped,
 *     inheriting inject / clear_faults / journal / federated-round rights.
 *   - The Wave 53 comment in that function had already considered a hard
 *     `createdBy` gate and REJECTED it as breaking the reclaim contract. That
 *     rejection is correct, so a hard gate is NOT implemented here.
 *
 * The narrowing implemented instead is EXPLICIT and OPT-IN: a session may
 * carry a `handover` grant naming who may take over. Absent that grant, every
 * pre-existing behaviour is preserved byte-for-byte — which is precisely why
 * the pinned suites above stay green.
 *
 * FAILS WITHOUT THE FIX — the exact red input per case:
 *   1. Free seat + `handover` present + a NON-allowlisted instructor calls
 *      canJoinRoomForTest → pre-fix `{ ok: true }` (the `handover` field does
 *      not even exist, so any instructor is admitted). Post-fix `{ ok:false,
 *      code:'HANDOVER_NOT_AUTHORIZED' }`.
 *   2. Free seat + `handover` naming the caller in `grantedTo` → GREEN pre-fix
 *      too (anyone was admitted); it is the non-regression guard proving the
 *      grant path actually opens.
 *   3. Free seat, caller IS `createdBy`, `handover` present but not listing
 *      them → RED pre-fix in spirit (pre-fix admits anyone, so this case only
 *      becomes meaningful post-fix); it pins that the creator is never locked
 *      out of their own room, which is the contract gateCodes depends on.
 *   4. POST /api/rooms/:id/handover by a stranger → RED pre-fix: the route did
 *      not exist, so supertest returned 404, not 200/403.
 *   5. Grant/revoke must appear in GET /api/rooms/:id/journal → RED pre-fix
 *      (route absent ⇒ no journal entry).
 *
 * NOT weakened or deleted: this file only ADDS cases. gateCodes.test.ts,
 * w53LeadServer.test.ts and rooms.test.ts are untouched and are run alongside
 * this suite to prove the reclaim contract still holds.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import jwt from 'jsonwebtoken';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const KEYS_DIR = path.resolve(__dirname, '../keys');
const HAS_RS256 = fs.existsSync(path.join(KEYS_DIR, 'jwt_private.pem'))
  && fs.existsSync(path.join(KEYS_DIR, 'jwt_public.pem'));

if (HAS_RS256) {
  process.env.JWT_PRIVATE_KEY = fs.readFileSync(path.join(KEYS_DIR, 'jwt_private.pem'), 'utf8');
  process.env.JWT_PUBLIC_KEY = fs.readFileSync(path.join(KEYS_DIR, 'jwt_public.pem'), 'utf8');
} else {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-for-unit-tests';
  delete process.env.JWT_PRIVATE_KEY;
  delete process.env.JWT_PUBLIC_KEY;
}

let request: typeof import('supertest').default;
let app: import('express').Express;
let mod: typeof import('../src/server.js');

beforeAll(async () => {
  const supertestMod = await import('supertest');
  request = supertestMod.default;
  mod = await import('../src/server.js');
  app = mod.__test__.app;
});

function mint(operatorId: string, role: 'instructor' | 'trainee' | 'observer' = 'instructor'): string {
  const key = HAS_RS256 ? process.env.JWT_PRIVATE_KEY! : process.env.JWT_SECRET!;
  const algo = HAS_RS256 ? 'RS256' : 'HS256';
  return jwt.sign({ operatorId, role, callsign: 'MX' }, key, {
    algorithm: algo as 'HS256' | 'RS256',
    expiresIn: '90m',
    issuer: 'orbitdeck-server',
    audience: 'orbitdeck-client',
  });
}

type Session = ReturnType<typeof mod.__test__.activeSessions.get> & {
  handover?: { grantedTo: string[]; revoked: string[]; grantedBy: string; grantedAt: number };
};

async function createRoom(roomId: string, owner: string): Promise<string> {
  const token = mint(owner);
  const res = await request(app)
    .post('/api/rooms')
    .set('authorization', `Bearer ${token}`)
    .send({ roomId, scenarioId: 'SCN-ADCS-01', spacecraftId: 'pixxel-firefly-01' });
  expect(res.status).toBe(201);
  return token;
}

/** canJoinRoom takes a socket-shaped object; only id + data.user are read. */
function ruleFor(socketId: string, operatorId: string) {
  return mod.__test__.canJoinRoomForTest(
    { id: socketId, data: { user: { operatorId, role: 'instructor' } } },
    CURRENT_ROOM,
  );
}
let CURRENT_ROOM = '';

describe('W56 item 1: explicit handover authorization', () => {
  it('refuses a non-allowlisted instructor taking over a free seat when a grant exists', async () => {
    CURRENT_ROOM = 'W56-HANDOVER-DENY';
    await createRoom(CURRENT_ROOM, 'W56-CREATOR');
    const session = mod.__test__.activeSessions.get(CURRENT_ROOM) as Session;
    // Seat becomes free (the creator's instructor dropped).
    session.instructorSocketId = undefined;
    // The room explicitly narrows who may lead it — and does NOT include the outsider.
    session.handover = { grantedTo: ['W56-DESIGNATED'], revoked: [], grantedBy: 'W56-CREATOR', grantedAt: Date.now() };

    const verdict = ruleFor('sock-outsider', 'W56-OUTSIDER');
    // RED WITHOUT THE FIX: pre-fix canJoinRoom returned { ok: true } for any
    // instructor on a free seat (the `handover` field did not exist).
    expect(verdict.ok).toBe(false);
    expect(verdict.code).toBe('HANDOVER_NOT_AUTHORIZED');
    // The room must keep its existing instructor of record.
    expect(session.instructorSocketId).toBeUndefined();
  });

  it('admits an explicitly authorized successor (grant path actually opens)', async () => {
    CURRENT_ROOM = 'W56-HANDOVER-ALLOW';
    await createRoom(CURRENT_ROOM, 'W56-CREATOR-2');
    const session = mod.__test__.activeSessions.get(CURRENT_ROOM) as Session;
    session.instructorSocketId = undefined;
    session.handover = { grantedTo: ['W56-DESIGNATED-2'], revoked: [], grantedBy: 'W56-CREATOR-2', grantedAt: Date.now() };

    const verdict = ruleFor('sock-designated', 'W56-DESIGNATED-2');
    // GREEN PRE-FIX as well — guards against the gate over-blocking.
    expect(verdict.ok).toBe(true);
  });

  it('never locks the original creator out of their own room', async () => {
    CURRENT_ROOM = 'W56-HANDOVER-CREATOR';
    await createRoom(CURRENT_ROOM, 'W56-CREATOR-3');
    const session = mod.__test__.activeSessions.get(CURRENT_ROOM) as Session;
    session.instructorSocketId = undefined;
    // A grant that names somebody else must not exclude the creator.
    session.handover = { grantedTo: ['W56-SOMEONE-ELSE'], revoked: ['W56-CREATOR-3'], grantedBy: 'W56-SOMEONE-ELSE', grantedAt: Date.now() };

    const verdict = ruleFor('sock-creator', 'W56-CREATOR-3');
    // The reclaim contract gateCodes.test.ts depends on: the creator reclaims
    // even when a (hostile) grant tries to lock them out.
    expect(verdict.ok).toBe(true);
  });

  it('keeps the original no-grant reclaim contract (rooms stay reusable)', async () => {
    CURRENT_ROOM = 'W56-HANDOVER-NOGRANT';
    await createRoom(CURRENT_ROOM, 'W56-CREATOR-4');
    const session = mod.__test__.activeSessions.get(CURRENT_ROOM) as Session;
    session.instructorSocketId = undefined;
    // NO handover field at all — this is the deployed behaviour and must not change.
    const verdict = ruleFor('sock-anyone', 'W56-COMPLETE-STRANGER');
    expect(verdict.ok).toBe(true);
  });

  it('revocation outranks an active grant', async () => {
    CURRENT_ROOM = 'W56-HANDOVER-REVOKED';
    await createRoom(CURRENT_ROOM, 'W56-CREATOR-5');
    const session = mod.__test__.activeSessions.get(CURRENT_ROOM) as Session;
    session.instructorSocketId = undefined;
    // Same operator appears in BOTH lists: revocation must win.
    session.handover = { grantedTo: ['W56-BOTH'], revoked: ['W56-BOTH'], grantedBy: 'W56-CREATOR-5', grantedAt: Date.now() };
    const verdict = ruleFor('sock-both', 'W56-BOTH');
    expect(verdict.ok).toBe(false);
    expect(verdict.code).toBe('HANDOVER_NOT_AUTHORIZED');
  });

  it('still reports ROOM_HAS_INSTRUCTOR when the seat is HELD (unchanged)', async () => {
    CURRENT_ROOM = 'W56-HANDOVER-SEATED';
    await createRoom(CURRENT_ROOM, 'W56-CREATOR-6');
    const session = mod.__test__.activeSessions.get(CURRENT_ROOM) as Session;
    session.instructorSocketId = 'sock-someone-else';
    session.handover = { grantedTo: ['W56-DESIGNATED-3'], revoked: [], grantedBy: 'W56-CREATOR-6', grantedAt: Date.now() };
    const verdict = ruleFor('sock-designated-3', 'W56-DESIGNATED-3');
    // The held-seat case is unchanged even for an authorized successor.
    expect(verdict.ok).toBe(false);
    expect(verdict.code).toBe('ROOM_HAS_INSTRUCTOR');
  });
});

describe('W56 item 1: the handover route', () => {
  it('lets the creator authorize a successor and journals the grant', async () => {
    const room = 'W56-ROUTE-GRANT';
    const ownerToken = await createRoom(room, 'W56-ROUTE-OWNER');
    const res = await request(app)
      .post(`/api/rooms/${room}/handover`)
      .set('authorization', `Bearer ${ownerToken}`)
      .send({ authorize: 'W56-ROUTE-SUCCESSOR' });
    // RED WITHOUT THE FIX: the route did not exist pre-fix, so supertest
    // returned 404 rather than 200.
    expect(res.status).toBe(200);
    expect(res.body.handover.grantedTo).toContain('W56-ROUTE-SUCCESSOR');

    // Accountability: the grant is in the evidence bundle.
    const journal = await request(app)
      .get(`/api/rooms/${room}/journal`)
      .set('authorization', `Bearer ${ownerToken}`);
    expect(journal.status).toBe(200);
    const labels = (journal.body.events as Array<{ label?: string }>).map((e) => e.label ?? '');
    expect(labels.some((l) => l.includes('W56-ROUTE-SUCCESSOR') && l.includes('authorized'))).toBe(true);
  });

  it('refuses a stranger who merely knows the roomId', async () => {
    const room = 'W56-ROUTE-STRANGER';
    await createRoom(room, 'W56-ROUTE-OWNER-2');
    const strangerToken = mint('W56-ROUTE-STRANGER-CALLER');
    const res = await request(app)
      .post(`/api/rooms/${room}/handover`)
      .set('authorization', `Bearer ${strangerToken}`)
      .send({ authorize: 'W56-ROUTE-SOMEONE' });
    // RED WITHOUT THE FIX: 404 pre-fix; now an explicit 403.
    expect(res.status).toBe(403);
  });

  it('requires authentication', async () => {
    const room = 'W56-ROUTE-ANON';
    await createRoom(room, 'W56-ROUTE-OWNER-3');
    const res = await request(app)
      .post(`/api/rooms/${room}/handover`)
      .send({ authorize: 'W56-X' });
    expect(res.status).toBe(401);
  });

  it('revoke removes the successor from the allowlist and journals it', async () => {
    const room = 'W56-ROUTE-REVOKE';
    const ownerToken = await createRoom(room, 'W56-ROUTE-OWNER-4');
    await request(app)
      .post(`/api/rooms/${room}/handover`)
      .set('authorization', `Bearer ${ownerToken}`)
      .send({ authorize: 'W56-REVOKE-TARGET' });
    const res = await request(app)
      .post(`/api/rooms/${room}/handover`)
      .set('authorization', `Bearer ${ownerToken}`)
      .send({ revoke: 'W56-REVOKE-TARGET' });
    expect(res.status).toBe(200);
    expect(res.body.handover.grantedTo).not.toContain('W56-REVOKE-TARGET');
    expect(res.body.handover.revoked).toContain('W56-REVOKE-TARGET');

    // And the revoked successor is now refused at the join gate.
    const session = mod.__test__.activeSessions.get(room) as Session;
    session.instructorSocketId = undefined;
    CURRENT_ROOM = room;
    const verdict = ruleFor('sock-revoked', 'W56-REVOKE-TARGET');
    expect(verdict.ok).toBe(false);
    expect(verdict.code).toBe('HANDOVER_NOT_AUTHORIZED');
  });

  it('rejects a body naming neither authorize nor revoke', async () => {
    const room = 'W56-ROUTE-EMPTY';
    const ownerToken = await createRoom(room, 'W56-ROUTE-OWNER-5');
    const res = await request(app)
      .post(`/api/rooms/${room}/handover`)
      .set('authorization', `Bearer ${ownerToken}`)
      .send({});
    expect(res.status).toBe(400);
  });
});