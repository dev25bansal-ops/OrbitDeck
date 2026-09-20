/**
 * W30: POST /api/rooms HTTP matrix — real integration tests against the app
 * exported from server.ts (supertest, same pattern as tests/jwt.test.ts).
 *
 * Covers:
 *   - 401 without a bearer token / with a garbage token
 *   - 403 for authenticated non-instructor roles (trainee, observer)
 *   - 201 for an instructor (response shape: { roomId, createdBy })
 *   - 400 for a body that violates CreateRoomSchema
 *   - 409 when the roomId already exists
 *   - 429 ROOM_QUOTA on the 9th live room for one operator (SRV-M8)
 *   - the quota is per operatorId — a second instructor is unaffected
 *
 * Tokens are signed locally (never via /api/auth/token) so the auth route's
 * 20/min limiter stays untouched; the global 120/min limiter sees ~17
 * requests from this file, well under the cap.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import jwt from 'jsonwebtoken';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Freeze the JWT env BEFORE importing server — server.ts picks JWT_ALGO at
// module load. The repo ships keys/jwt_private.pem + jwt_public.pem (RS256);
// fall back to HS256 when a checkout omits them (same pattern as jwt.test.ts).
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

beforeAll(async () => {
  const supertestMod = await import('supertest');
  request = supertestMod.default;
  const mod = await import('../src/server.js');
  app = mod.__test__.app;
});

function mintToken(payload: { operatorId: string; role: 'instructor' | 'trainee' | 'observer'; callsign: string }): string {
  const key = HAS_RS256 ? process.env.JWT_PRIVATE_KEY! : process.env.JWT_SECRET!;
  const algo = HAS_RS256 ? 'RS256' : 'HS256';
  return jwt.sign(payload, key, { algorithm: algo as 'HS256' | 'RS256', expiresIn: '90m', issuer: 'orbitdeck-server', audience: 'orbitdeck-client' });
}

function createRoom(roomId: string, token?: string): Promise<import('supertest').Response> {
  const req = request(app).post('/api/rooms').send({ roomId, scenarioId: 'SCN-ADCS-01', spacecraftId: 'pixxel-firefly-01' });
  if (token) req.set('authorization', `Bearer ${token}`);
  return req;
}

describe('POST /api/rooms — auth gate', () => {
  it('returns 401 without a bearer token', async () => {
    const res = await createRoom('ROOMS-NOAUTH');
    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(/Authentication required/);
  });

  it('returns 401 for a garbage token', async () => {
    const res = await createRoom('ROOMS-BADTOKEN', 'not.a.jwt');
    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(/Authentication required/);
  });

  it('returns 403 for a valid trainee token', async () => {
    const trainee = mintToken({ operatorId: 'FC-ROOMS-TRAINEE', role: 'trainee', callsign: 'RT' });
    const res = await createRoom('ROOMS-TRAINEE-DENIED', trainee);
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/Only instructors may create rooms/);
  });

  it('returns 403 for an observer token (privileged but not instructor)', async () => {
    const observer = mintToken({ operatorId: 'FC-ROOMS-OBSERVER', role: 'observer', callsign: 'RO' });
    const res = await createRoom('ROOMS-OBSERVER-DENIED', observer);
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/Only instructors may create rooms/);
  });
});

describe('POST /api/rooms — validation and happy path', () => {
  it('returns 400 for a body violating CreateRoomSchema (bad roomId chars)', async () => {
    const instructor = mintToken({ operatorId: 'FC-ROOMS-INST-1', role: 'instructor', callsign: 'RI1' });
    const res = await createRoom('bad room id!', instructor);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Invalid body/);
  });

  it('returns 201 for an instructor with the documented response shape', async () => {
    const instructor = mintToken({ operatorId: 'FC-ROOMS-INST-2', role: 'instructor', callsign: 'RI2' });
    const res = await createRoom('ROOMS-HAPPY-1', instructor);
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ roomId: 'ROOMS-HAPPY-1', createdBy: 'FC-ROOMS-INST-2' });
  });

  it('returns 409 when the roomId already exists', async () => {
    const instructor = mintToken({ operatorId: 'FC-ROOMS-INST-3', role: 'instructor', callsign: 'RI3' });
    const first = await createRoom('ROOMS-DUP-1', instructor);
    expect(first.status).toBe(201);
    const second = await createRoom('ROOMS-DUP-1', instructor);
    expect(second.status).toBe(409);
    expect(second.body.error).toMatch(/already exists/);
  });
});

describe('POST /api/rooms — SRV-M8 per-operator live-room quota', () => {
  it('returns 429 ROOM_QUOTA on the 9th room for one operatorId', async () => {
    const instructor = mintToken({ operatorId: 'FC-ROOMS-QUOTA', role: 'instructor', callsign: 'RQ' });
    for (let i = 0; i < 8; i++) {
      const res = await createRoom(`ROOMS-QUOTA-${i}`, instructor);
      expect(res.status).toBe(201);
    }
    const ninth = await createRoom('ROOMS-QUOTA-8', instructor);
    expect(ninth.status).toBe(429);
    expect(ninth.body.code).toBe('ROOM_QUOTA');
    expect(ninth.body.error).toMatch(/max 8 live rooms per instructor/);
  });

  it('the quota is per operatorId — a second instructor can still create rooms', async () => {
    // FC-ROOMS-QUOTA is at its 8-room cap; a different operatorId must be
    // unaffected (proves the counter is keyed on createdBy, not global).
    const other = mintToken({ operatorId: 'FC-ROOMS-QUOTA-B', role: 'instructor', callsign: 'RQB' });
    const res = await createRoom('ROOMS-QUOTA-OTHER', other);
    expect(res.status).toBe(201);
    expect(res.body.createdBy).toBe('FC-ROOMS-QUOTA-B');
  });
});
