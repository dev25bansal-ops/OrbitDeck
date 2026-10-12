/**
 * W59/ISS-07 — the anonymous dataset routes must be throttled.
 *
 * ── Why this exists ──────────────────────────────────────────────────────
 * The `/api/telemetry/*` read routes are deliberately UNAUTHENTICATED. That is
 * a sound decision for read-only public-agency data, and the one leak found on
 * them (K6R-01, an absolute server path echoed in a 503 body) was fixed by
 * scrubbing the body rather than by gating the route.
 *
 * What was missing is a THROTTLE. Unlike `GET /api/tle/:noradId` (10/min/IP) and
 * `GET /api/spaceweather` (30/min), the dataset routes inherited only the global
 * 120/min/IP limiter while doing far heavier work: paging an 18 MB CSV, building
 * a byte-offset index into a 378–510 MB ESA-ADB channel file, or reading a
 * 5,000-row slice into the JS heap. That is anonymous disk-I/O amplification.
 *
 * `GET /api/telemetry/datasets` is deliberately EXEMPT — it is the presence
 * probe, answers 200 even when nothing is installed, and costs one stat. Both
 * halves are asserted below, because "throttle everything" would silently break
 * the client's ability to tell an absent dataset from a dead gateway.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';

let request: typeof import('supertest').default;
let app: import('express').Express;
let telemetryRateLimiter: { hit(key: string): boolean; reset?(): void; clear?(): void };

/** The dataset data route (heavy) and the presence probe (exempt). */
const HEAVY = '/api/telemetry/opssat/channels';
const PROBE = '/api/telemetry/datasets';

beforeAll(async () => {
  const supertestMod = await import('supertest');
  request = supertestMod.default;
  const mod = await import('../src/server.js');
  app = mod.__test__.app;
  telemetryRateLimiter = (mod.__test__ as unknown as { telemetryRateLimiter: typeof telemetryRateLimiter })
    .telemetryRateLimiter;
});

beforeEach(() => {
  // Isolate each test's bucket: the limiter keys on req.ip, and supertest
  // gives every request the same loopback address.
  //
  // Must be `clear()`, not `reset()`: `reset(key)` deletes ONE key, and a
  // no-argument call is `map.delete(undefined)` — a no-op that silently leaves
  // the previous test's entire budget in place (the very "single reset key
  // would miss the real req.ip form" hazard clear()'s docstring, D-04,
  // documents).
  telemetryRateLimiter.clear?.();
});

afterEach(() => {
  telemetryRateLimiter.clear?.();
});

describe('W59/ISS-07 — anonymous dataset reads are throttled', () => {
  it('answers 429 once the per-IP budget is exhausted', async () => {
    // Drain the budget. 429 is the expected terminal state either way — the
    // route may also 503 when datasets are absent, and both count as "the
    // limiter let the request through to the handler".
    let sawRateLimit = false;
    for (let i = 0; i < 40; i++) {
      const res = await request(app).get(HEAVY);
      if (res.status === 429) {
        expect(res.headers['retry-after']).toBe('60');
        expect(res.body.error).toMatch(/rate limited/i);
        sawRateLimit = true;
        break;
      }
    }
    // THE regression assertion: before the throttle there was no 429 path at
    // all, so this loop ran 40 requests and saw none.
    expect(sawRateLimit).toBe(true);
  });

  it('the presence probe is EXEMPT — it must never be throttled', async () => {
    // Burn the entire dataset budget first…
    for (let i = 0; i < 40; i++) await request(app).get(HEAVY);

    // …then confirm the probe still answers. If it were throttled, the client
    // could no longer distinguish "datasets not installed" from "backend
    // unreachable", which is the exact misdiagnosis ISS-04 exists to prevent.
    const res = await request(app).get(PROBE);
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('opssat');
    expect(res.body).toHaveProperty('telemanom');
  });

  it('a 503 for absent datasets is NOT conflated with a rate limit', async () => {
    // Both are "no data", but they are different problems with different fixes
    // (install the dataset vs. wait a minute). The status code is what
    // distinguishes them, so the throttle must not overwrite a 503.
    const res = await request(app).get(HEAVY);
    expect([200, 429, 503]).toContain(res.status);
    if (res.status === 503) expect(res.body.error).not.toMatch(/rate limited/i);
  });
});
