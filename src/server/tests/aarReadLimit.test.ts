/**
 * F3/F4 — the AAR read route is bounded per operator, and the CI server job
 * evaluates coverage.
 *
 * WHY THIS EXISTS. GET /api/aar had NO per-operator limiter and parsed the
 * whole aar.jsonl per call (see aarReadIndexed.test.ts for the store half).
 * Trainee tokens are free and anonymous, so one client at the global IP budget
 * could saturate the event loop repeatedly. Separately, the server CI job ran
 * the suite without --coverage even though vitest.config.ts carries floors —
 * the gate failed open by omission.
 *
 * WHAT IS PINNED HERE. The route answers 429 past the operator's read budget
 * and another operator is unaffected in the same window. The limiter is the
 * same RateLimiter class every other per-operator gate uses (rateLimiting.ts).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { signMissionToken } from '../src/auth.js';

const HAS_RS256 = Boolean(process.env.JWT_PRIVATE_KEY);
if (!HAS_RS256) process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-for-unit-tests';

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitdeck-aar-limit-'));
process.env.ORBITDECK_DATA_DIR = DATA_DIR;

let request: typeof import('supertest').default;
let app: import('express').Express;
let aarReadRateLimiter: { reset(key: string): void };

beforeAll(async () => {
  const supertestMod = await import('supertest');
  request = supertestMod.default;
  const mod = await import('../src/server.js');
  app = mod.__test__.app;
  aarReadRateLimiter = mod.__test__.aarReadRateLimiter;
});

beforeEach(async () => {
  // D-04: the module singleton's window is 60 s and suites share the loopback
  // IP, so clear wholesale rather than per-key.
  (aarReadRateLimiter as unknown as { clear(): void }).clear();
});

afterAll(async () => {
  const { closeAarIndex } = await import('../src/aarIndex.js');
  closeAarIndex();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

function mint(operatorId: string): string {
  // The server's own signer — the verifier pins issuer + audience, which a
  // hand-rolled jwt.sign easily misses (observed: 401 on every call).
  return signMissionToken({ operatorId, role: 'trainee', callsign: 'AAR-T' });
}

describe('F3 — GET /api/aar is per-operator rate limited', () => {
  it('429s past the read budget while another operator is unaffected', async () => {
    const tokenA = mint('f3-op-a');
    const tokenB = mint('f3-op-b');

    // Exhaust A's per-operator budget at the limiter itself: 120 HTTP calls
    // would also burn the GLOBAL IP budget and make B's 429 ambiguous (it
    // would prove nothing about per-operator keying). Direct hits keep the
    // test deterministic and about exactly one mechanism.
    const limiter = aarReadRateLimiter as unknown as {
      hit(key: string): boolean;
      clear(): void;
      readonly opts: { cap: number };
    };
    for (let i = 0; i < limiter.opts.cap; i++) {
      expect(limiter.hit('f3-op-a'), `seed ${i}`).toBe(true);
    }

    const blocked = await request(app).get('/api/aar?limit=1').set('authorization', `Bearer ${tokenA}`);
    expect(blocked.status).toBe(429);

    const other = await request(app).get('/api/aar?limit=1').set('authorization', `Bearer ${tokenB}`);
    expect(other.status).toBe(200);
  }, 60_000);
});