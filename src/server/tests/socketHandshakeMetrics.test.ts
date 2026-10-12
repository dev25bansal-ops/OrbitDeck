/**
 * S-TEST: socket handshake failure metrics must be observable via /metrics.
 *
 * Defect (VERIFIED FIXED): observability.socketHandshakeTotalByReason was declared
 * exported but server.ts redeclared it locally, so recorded failures were never
 * reported to /metrics. This test proves the fix: every handshake failure reason
 * becomes visible in the orbitdeck_socket_handshake_total metric family.
 */

import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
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
let app: import('express').Export;
let mod: typeof import('../src/server.js');

beforeAll(async () => {
  const supertestMod = await import('supertest');
  request = supertestMod.default;
  mod = await import('../src/server.js');
  app = mod.__test__.app;
});

function metricValue(body: string, samplePrefix: string): number {
  const line = body.split('\n').find((l) => l.startsWith(samplePrefix));
  return line ? Number(line!.split(' ').pop()) : -1;
}

describe('GET /metrics exposes socket handshake failures', () => {
  beforeEach(() => {
    Object.keys(mod.__test__.socketHandshakeTotalByReason).forEach(k => delete mod.__test__.socketHandshakeTotalByReason[k]);
  });

  it('exposes handshake counter module export when imported', async () => {
    const mod2 = await import('../src/server.js');
    expect(mod2.__test__.socketHandshakeTotalByReason).toBeDefined();
    expect(typeof mod2.__test__.socketHandshakeTotalByReason).toBe('object');
  });

  it('reports handshake failures after calling recordHandshakeFailure', async () => {
    // Directly call the recorder and check the counter updates
    const { recordHandshakeFailure } = await import('../src/observability.js');
    recordHandshakeFailure('missing_token');

    const algo = HAS_RS256 ? 'RS256' : 'HS256';
    const key = algo === 'RS256' ? process.env.JWT_PRIVATE_KEY! : process.env.JWT_SECRET!;
    const token = jwt.sign(
      { operatorId: 'X', role: 'instructor' },
      key,
      { expiresIn: '90m', issuer: 'orbitdeck-server', audience: 'orbitdeck-client', algorithm: algo as any }
    );

    const scrapeRes = await request(app).get('/metrics')
      .set('authorization', `Bearer ${token}`);
    expect(scrapeRes.status).toBe(200);

    const total = metricValue(scrapeRes.text, 'orbitdeck_socket_handshake_total{reason="missing_token"}');
    expect(total).toBeGreaterThanOrEqual(1);
  });

  it('records all three failure reasons correctly', async () => {
    const { recordHandshakeFailure } = await import('../src/observability.js');

    recordHandshakeFailure('missing_token');
    recordHandshakeFailure('invalid_token');
    recordHandshakeFailure('token_expired');

    const algo = HAS_RS256 ? 'RS256' : 'HS256';
    const key = algo === 'RS256' ? process.env.JWT_PRIVATE_KEY! : process.env.JWT_SECRET!;
    const token = jwt.sign(
      { operatorId: 'X', role: 'instructor' },
      key,
      { expiresIn: '90m', issuer: 'orbitdeck-server', audience: 'orbitdeck-client', algorithm: algo as any }
    );

    const scrapeRes = await request(app).get('/metrics')
      .set('authorization', `Bearer ${token}`);
    expect(scrapeRes.status).toBe(200);

    const missingToken = metricValue(scrapeRes.text, 'orbitdeck_socket_handshake_total{reason="missing_token"}');
    const invalidToken = metricValue(scrapeRes.text, 'orbitdeck_socket_handshake_total{reason="invalid_token"}');
    const expiredToken = metricValue(scrapeRes.text, 'orbitdeck_socket_handshake_total{reason="token_expired"}');

    expect(missingToken).toBeGreaterThanOrEqual(1);
    expect(invalidToken).toBeGreaterThanOrEqual(1);
    expect(expiredToken).toBeGreaterThanOrEqual(1);
  });

  it('aggregates counts across multiple calls', async () => {
    const { recordHandshakeFailure } = await import('../src/observability.js');

    recordHandshakeFailure('missing_token');
    recordHandshakeFailure('missing_token');
    recordHandshakeFailure('invalid_token');

    const algo = HAS_RS256 ? 'RS256' : 'HS256';
    const key = algo === 'RS256' ? process.env.JWT_PRIVATE_KEY! : process.env.JWT_SECRET!;
    const token = jwt.sign(
      { operatorId: 'X', role: 'instructor' },
      key,
      { expiresIn: '90m', issuer: 'orbitdeck-server', audience: 'orbitdeck-client', algorithm: algo as any }
    );

    const scrapeRes = await request(app).get('/metrics')
      .set('authorization', `Bearer ${token}`);
    expect(scrapeRes.status).toBe(200);

    const missingToken = metricValue(scrapeRes.text, 'orbitdeck_socket_handshake_total{reason="missing_token"}');
    const invalidToken = metricValue(scrapeRes.text, 'orbitdeck_socket_handshake_total{reason="invalid_token"}');

    expect(missingToken).toBe(2);
    expect(invalidToken).toBe(1);
  });
});
