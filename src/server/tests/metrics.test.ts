/**
 * W45/W46 observability tests:
 *   - GET /metrics returns Prometheus text format (0.0.4) with every required
 *     metric family, and orbitdeck_active_sessions matches __test__ state.
 *   - orbitdeck_http_requests_total counts by status class via the finish hook.
 *   - orbitdeck_rate_limited_total mirrors RateLimiter.rejectedTotal after a
 *     limiter rejects (reuses the rateLimiter.test.ts hit-over-cap pattern).
 *   - the request-ID middleware echoes x-request-id (W45).
 *
 * supertest + local token minting, same pattern as tests/rooms.test.ts. This
 * file makes ~8 HTTP requests — well under the global 120/min limiter.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import jwt from 'jsonwebtoken';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Freeze the JWT env BEFORE importing server — server.ts picks JWT_ALGO at
// module load (same pattern as rooms.test.ts).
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
let testState: typeof import('../src/server.js')['__test__'];

beforeAll(async () => {
  const supertestMod = await import('supertest');
  request = supertestMod.default;
  const mod = await import('../src/server.js');
  app = mod.__test__.app;
  testState = mod.__test__;
});

function mintInstructor(operatorId: string): string {
  const key = HAS_RS256 ? process.env.JWT_PRIVATE_KEY! : process.env.JWT_SECRET!;
  const algo = HAS_RS256 ? 'RS256' : 'HS256';
  return jwt.sign({ operatorId, role: 'instructor', callsign: 'MX' }, key, {
    algorithm: algo as 'HS256' | 'RS256', expiresIn: '90m', issuer: 'orbitdeck-server', audience: 'orbitdeck-client',
  });
}

/** Pull the numeric value out of a `<name>{labels} <value>` sample line. */
function metricValue(body: string, samplePrefix: string): number {
  const line = body.split('\n').find((l) => l.startsWith(samplePrefix));
  expect(line, `expected a /metrics sample line starting with "${samplePrefix}"`).toBeDefined();
  return Number(line!.split(' ').pop());
}

/** W56: /metrics is now behind the same mission-token auth as the other
 *  operational endpoints (server.ts app.get('/metrics')). Every scrape below
 *  therefore presents a token. This STRENGTHENS the suite: it still asserts the
 *  full 200 + Prometheus body, and it now additionally proves the gated path
 *  serves authenticated scrapers (the unauthenticated contract is asserted in
 *  tests/w56MetricsAuth.test.ts). */
function scrape(operatorId = 'FC-METRICS-SCRAPE'): request.Test {
  return request(app)
    .get('/metrics')
    .set('authorization', `Bearer ${mintInstructor(operatorId)}`);
}

describe('GET /metrics (W46)', () => {
  it('returns 200 with Prometheus text format and every required metric family', async () => {
    const res = await scrape();
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/plain');
    expect(res.headers['content-type']).toContain('version=0.0.4');
    // Sample lines (not just HELP) must exist for every family; the labeled
    // families are probed via one representative label set.
    for (const sample of [
      'orbitdeck_active_sessions ',
      'orbitdeck_sockets_connected ',
      'orbitdeck_http_requests_total{status_class="2xx"} ',
      'orbitdeck_http_requests_total{status_class="4xx"} ',
      'orbitdeck_rate_limited_total ',
      'orbitdeck_event_loop_lag_ms{quantile="0.5"} ',
      'orbitdeck_event_loop_lag_ms{quantile="0.95"} ',
      'orbitdeck_event_loop_lag_ms{quantile="1"} ',
      'process_resident_memory_bytes ',
      'orbitdeck_spaceweather_cache_age_seconds ',
      'orbitdeck_spaceweather_backoff_active ',
      'orbitdeck_opssat_cache_age_seconds ',
    ]) {
      expect(res.text).toContain(sample);
    }
  });

  it('reports orbitdeck_active_sessions matching the __test__ session store', async () => {
    const token = mintInstructor('FC-METRICS-INST');
    const created = await request(app)
      .post('/api/rooms')
      .set('authorization', `Bearer ${token}`)
      .send({ roomId: 'METRICS-ROOM-1', scenarioId: 'SCN-ADCS-01', spacecraftId: 'pixxel-firefly-01' });
    expect(created.status).toBe(201);
    const res = await scrape('FC-METRICS-INST');
    expect(metricValue(res.text, 'orbitdeck_active_sessions '))
      .toBe(testState.activeSessions.size());
    expect(metricValue(res.text, 'orbitdeck_active_sessions ')).toBeGreaterThanOrEqual(1);
  });

  it('counts completed requests by status class (2xx and 4xx)', async () => {
    await request(app).get('/api/health'); // 200 → 2xx
    await request(app).get('/api/definitely-not-a-route'); // 404 → 4xx
    const res = await scrape();
    expect(metricValue(res.text, 'orbitdeck_http_requests_total{status_class="2xx"}')).toBeGreaterThanOrEqual(1);
    expect(metricValue(res.text, 'orbitdeck_http_requests_total{status_class="4xx"}')).toBeGreaterThanOrEqual(1);
  });

  it('mirrors RateLimiter.rejectedTotal after a limiter rejects a hit', async () => {
    const { RateLimiter } = await import('../src/rateLimiter');
    const rl = new RateLimiter({ cap: 1, windowMs: 60_000 });
    const before = RateLimiter.rejectedTotal;
    expect(rl.hit('metrics-probe-key')).toBe(true);
    expect(rl.hit('metrics-probe-key')).toBe(false); // over cap → rejected
    expect(RateLimiter.rejectedTotal).toBe(before + 1);
    const res = await scrape();
    expect(metricValue(res.text, 'orbitdeck_rate_limited_total ')).toBe(RateLimiter.rejectedTotal);
  });

  it('exposes numeric event-loop lag quantiles and resident memory', async () => {
    const res = await scrape();
    const p50 = metricValue(res.text, 'orbitdeck_event_loop_lag_ms{quantile="0.5"}');
    const p95 = metricValue(res.text, 'orbitdeck_event_loop_lag_ms{quantile="0.95"}');
    const max = metricValue(res.text, 'orbitdeck_event_loop_lag_ms{quantile="1"}');
    for (const v of [p50, p95, max]) {
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(0);
    }
    expect(metricValue(res.text, 'process_resident_memory_bytes ')).toBeGreaterThan(0);
  });
});

describe('W45 request-ID middleware', () => {
  it('echoes a per-request x-request-id header', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    const requestId = res.headers['x-request-id'];
    expect(typeof requestId).toBe('string');
    // randomUUID format: 8-4-4-4-12 hex groups.
    expect(requestId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  });

  it('mints a distinct x-request-id per request', async () => {
    const a = await request(app).get('/api/health');
    const b = await request(app).get('/api/health');
    expect(a.headers['x-request-id']).toBeTruthy();
    expect(b.headers['x-request-id']).toBeTruthy();
    expect(a.headers['x-request-id']).not.toBe(b.headers['x-request-id']);
  });
});
