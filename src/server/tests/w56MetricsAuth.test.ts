/**
 * W56 (Wave 51 High item 4): /metrics must not be an anonymous recon surface.
 *
 * Background — what was actually wrong (verified, not assumed):
 *   server.ts had `app.get('/metrics', (_req, res) => { ... })` with NO auth call
 *   and an unused `_req`. Anyone who could reach the port got live session
 *   counts, socket fan-out, HTTP status-class mix, rate-limiter rejections,
 *   event-loop lag and resident memory.
 *
 * A prior wave (GRAND_FLEET.md:1043) recorded /metrics as "confirmed standard
 * public-scrape pattern — no change", and deploy/nginx.conf:190-205 mitigates
 * it at the edge with an IP allowlist. That is defence at the proxy, not at the
 * application: the Dockerfile/compose notes (docker-compose.yml:21-25) say the
 * server is deliberately not published on the host, so the ONLY thing standing
 * between an anonymous client and the counters was nginx. Any direct-access
 * deployment (a dev box on a shared network, a mis-scoped ingress, a sidecar)
 * has no such protection. The application is the correct place to close it.
 *
 * The gate reuses the SAME mission-token auth (`verifyAuthHeader`) as every
 * other operational endpoint — no second secret to rotate, one identity model.
 * It is deliberately NOT instructor-only: a read-only Prometheus scrape is an
 * operator concern, and the mission token is the credential a scraper holds.
 *
 * FAILS WITHOUT THE FIX — the exact red input for each case:
 *   1. `GET /metrics` with NO Authorization header → pre-fix 200 + full body.
 *      Post-fix 401. Assertion `expect(res.status).toBe(401)` is red pre-fix.
 *   2. `GET /metrics` with a garbage token (`Bearer not-a-jwt`) → pre-fix 200.
 *      Post-fix 401.
 *   3. `GET /metrics` with a valid instructor token → 200 + Prometheus body.
 *      This case is GREEN pre-fix too; it is the non-regression guard proving
 *      the gate did not over-block and did not break the scrape contract.
 *   4. A revoked jti must still be refused (the shared auth path keeps D-03
 *      revocation intact) — red pre-fix, green post-fix.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import jwt from 'jsonwebtoken';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Freeze the JWT env BEFORE importing server — server.ts picks JWT_ALGO at
// module load (same pattern as metrics.test.ts / rooms.test.ts).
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

function mint(operatorId: string, role: 'instructor' | 'trainee' | 'observer', jti?: string): string {
  const key = HAS_RS256 ? process.env.JWT_PRIVATE_KEY! : process.env.JWT_SECRET!;
  const algo = HAS_RS256 ? 'RS256' : 'HS256';
  return jwt.sign({ operatorId, role, callsign: 'MX', ...(jti ? { jti } : {}) }, key, {
    algorithm: algo as 'HS256' | 'RS256',
    expiresIn: '90m',
    issuer: 'orbitdeck-server',
    audience: 'orbitdeck-client',
  });
}

describe('W56: /metrics is an authenticated operational endpoint', () => {
  it('refuses an anonymous scrape with 401 and discloses no metrics body', async () => {
    const res = await request(app).get('/metrics');
    // RED WITHOUT THE FIX: pre-fix this response was 200 with the full
    // Prometheus text body.
    expect(res.status).toBe(401);
    // The refusal must not leak a single counter value.
    expect(res.text).not.toContain('orbitdeck_active_sessions');
    expect(res.text).not.toContain('process_resident_memory_bytes');
    expect(res.text).not.toContain('orbitdeck_event_loop_lag_ms');
  });

  it('refuses a malformed/garbage bearer token with 401', async () => {
    const res = await request(app)
      .get('/metrics')
      .set('authorization', 'Bearer not-a-jwt');
    // RED WITHOUT THE FIX: signature/format is never inspected pre-fix, so the
    // route answered 200 for literally any (or no) Authorization header.
    expect(res.status).toBe(401);
  });

  it('serves a full Prometheus 0.0.4 body to an authenticated instructor scraper', async () => {
    const token = mint('W56-METRICS-SCRAPER', 'instructor');
    const res = await request(app)
      .get('/metrics')
      .set('authorization', `Bearer ${token}`);
    // GREEN PRE-FIX as well — this is the non-regression guard: the gate must
    // not break the scrape contract or the metric families.
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/plain');
    expect(res.headers['content-type']).toContain('version=0.0.4');
    expect(res.text).toContain('orbitdeck_active_sessions ');
    expect(res.text).toContain('process_resident_memory_bytes ');
  });

  it('accepts a non-instructor operator too — a read-only scrape is not privileged', async () => {
    const token = mint('W56-METRICS-TRAINEE', 'trainee');
    const res = await request(app)
      .get('/metrics')
      .set('authorization', `Bearer ${token}`);
    // GREEN PRE-FIX — guards against an over-broad "instructor-only" gate
    // being introduced later.
    expect(res.status).toBe(200);
  });

  it('still honours token revocation on the scrape path (D-03 is not bypassed)', async () => {
    const jti = 'w56-metrics-revoked-jti';
    const token = mint('W56-METRICS-REVOKED', 'instructor', jti);
    const mod = await import('../src/server.js');
    // server.ts exposes the live revocation map via __test__; populate it the
    // same way POST /api/admin/revoke does (server.ts:2478).
    const revoked = (mod.__test__ as unknown as { revokedTokenIds: Map<string, number> }).revokedTokenIds;
    revoked.set(jti, Date.now() + 90 * 60 * 1000);
    try {
      const res = await request(app)
        .get('/metrics')
        .set('authorization', `Bearer ${token}`);
      // RED WITHOUT THE FIX: pre-fix, revocation was irrelevant to /metrics
      // because the route never called verifyAuthHeader at all (200 for anyone).
      expect(res.status).toBe(401);
    } finally {
      revoked.delete(jti);
    }
  });
});