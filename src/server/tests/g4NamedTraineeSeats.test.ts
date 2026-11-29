/**
 * G4 — named, durable identities for TRAINEE seats.
 *
 * THE DEFECT (docs/pricing.md §8.1/§8.3): the trusted-name path in the token
 * mint is entered ONLY for privileged roles (instructor/observer). Every other
 * mint is issued `op-${randomUUID()}`, so a trainee seat cannot carry a stable
 * name: reload = new operator with empty AAR history.
 *
 * The commercial layer already provisions NAMED trainee seats
 * (`store.provisionSeat`) and mints account-scoped mission tokens on
 * `POST /api/commercial/session`. But nothing in the live gateway MOUNTED that
 * route group — `registerCommercialRoutes` was reachable only from its own
 * unit-test harness. So a seat provisioned in the commercial ledger could not
 * sign in at all: `/api/commercial/session` answered 404 on the real server.
 *
 * These tests boot the REAL gateway (the same `__test__.server` handle the
 * SEC-01 suite drives) so the assertions are about the shipped surface, not a
 * hand-built Express app:
 *
 *   (1) a trainee seat provisioned through the commercial layer signs in and
 *       receives its PROVISIONED operatorId — not `op-<uuid>`;
 *   (2) a SECOND sign-in (the reload case) returns the SAME operatorId, and an
 *       AAR filed with the first token is visible to the second — durable
 *       identity across a re-mint;
 *   (3) entitlements still resolve per request through the accountId pointer;
 *   (4) the anonymous `op-<uuid>` trial path is UNCHANGED — a mint with no
 *       account still gets a fresh server identity (pricing.md §8.4).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import { createHmac } from 'node:crypto';

// The commercial credential endpoints carry their own 10/min/IP limiter
// (rateLimiting.ts). This suite makes ~6 loopback requests, well under the
// cap, but the reset is imported rather than relied on because it is not part
// of server.ts's `__test__` surface.
import { resetCommercialAuthRateLimitForTest } from '../src/rateLimiting.js';

// The account ledger reads ORBITDECK_DATA_DIR at CALL time, and this suite runs
// in its own worker (pool: 'forks', fileParallelism: false), so a temp dir set
// before the server module is imported is the whole isolation story.
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitdeck-g4-named-seats-'));
process.env.ORBITDECK_DATA_DIR = DATA_DIR;

// The mount reads the secret at registration time, so it must be set before
// server.ts is imported. Tests/setup.ts does not define it.
const BILLING_SECRET = 'g4-billing-secret-for-the-webhook-mount';
process.env.BILLING_WEBHOOK_SECRET = BILLING_SECRET;

const PASSWORD = 'orbital-drill-password-1';

let serverUrl = '';
let httpServer: import('http').Server;
let __test__: typeof import('../src/server.js')['__test__'];

/** Mint through the REAL anonymous endpoint (no account). */
async function mintAnonymous(body: Record<string, unknown> = {}): Promise<{
  status: number;
  body: any;
}> {
  __test__.resetAuthRateLimitForTest();
  __test__.resetGlobalRateLimitForTest();
  const res = await fetch(`${serverUrl}/api/auth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ role: 'trainee', ...body }),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function post(
  url: string,
  body: unknown,
  token?: string,
): Promise<{ status: number; body: any }> {
  resetCommercialAuthRateLimitForTest();
  __test__.resetGlobalRateLimitForTest();
  const res = await fetch(`${serverUrl}${url}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function get(url: string, token: string): Promise<{ status: number; body: any }> {
  __test__.resetGlobalRateLimitForTest();
  const res = await fetch(`${serverUrl}${url}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

beforeAll(async () => {
  const mod = await import('../src/server.js');
  __test__ = mod.__test__;
  httpServer = mod.__test__.server;
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = httpServer.address();
  if (typeof addr === 'object' && addr) serverUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  // G5: the AAR index holds aar-index.db open in the temp data dir; on Windows
  // an open handle makes rmSync fail with EPERM. Close before removing it.
  (await import('../src/aarIndex.js')).closeAarIndex();
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

describe('G4 named trainee seats over the real gateway', () => {
  // THE FAILING TEST (before the fix): the commercial surface is not mounted,
  // so this 404s and no named trainee can ever sign in.
  it('a trainee seat provisioned through the commercial layer keeps its named operatorId across a re-mint, and its AAR follows it (1)(2)(3)', async () => {
    // Provision an organisation + its first named TRAINEE seat through the
    // shipped commercial route on the REAL gateway.
    const created = await post('/api/commercial/account', {
      name: 'G4 Named Seats Org',
      email: 'named-trainee@example.com',
      password: PASSWORD,
      displayName: 'Named Trainee',
      callsign: 'NAMED-1',
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const accountId: string = created.body.account.accountId;
    const provisionedOperatorId: string = created.body.seat.operatorId;
    expect(provisionedOperatorId).toBeTruthy();
    expect(provisionedOperatorId).not.toMatch(/^op-/);

    // (1) SIGN IN — the named seat receives its PROVISIONED identity, not a
    // fresh `op-<uuid>`. This is the assertion that fails while the commercial
    // routes are unmounted (404), and it is what makes the identity durable.
    const first = await post('/api/commercial/session', {
      email: 'named-trainee@example.com',
      password: PASSWORD,
    });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const firstClaims = jwt.decode(first.body.token) as {
      operatorId?: string;
      accountId?: string;
      role?: string;
    };
    expect(firstClaims.operatorId).toBe(provisionedOperatorId);
    expect(firstClaims.accountId).toBe(accountId);
    expect(firstClaims.role).toBe('trainee');
    expect(first.body.seat.operatorId).toBe(provisionedOperatorId);

    // (3) Entitlements resolve per request via the accountId pointer and mark
    // the seat as NAMED.
    const ent = await get('/api/commercial/entitlements', first.body.token);
    expect(ent.status, JSON.stringify(ent.body)).toBe(200);
    expect(ent.body.named).toBe(true);
    expect(ent.body.trial).toBe(false);
    expect(ent.body.planId).toBe('community');

    // File an AAR with the first token.
    const aar = await post(
      '/api/aar',
      {
        id: 'g4-aar-1',
        scenarioId: 'SCN-ADCS-01',
        durationSeconds: 120,
        stepsCompleted: 4,
        totalSteps: 8,
        certNumber: 'G4-NAMED-1',
      },
      first.body.token,
    );
    expect(aar.status, JSON.stringify(aar.body)).toBe(201);

    // (2) THE RELOAD CASE — sign in again. Same seat identity, same history.
    const second = await post('/api/commercial/session', {
      email: 'named-trainee@example.com',
      password: PASSWORD,
    });
    expect(second.status, JSON.stringify(second.body)).toBe(200);
    const secondClaims = jwt.decode(second.body.token) as { operatorId?: string };
    expect(secondClaims.operatorId).toBe(provisionedOperatorId);

    const mine = await get('/api/aar', second.body.token);
    expect(mine.status).toBe(200);
    const ids = (mine.body.aars as Array<{ record: { id: string; ownerOperatorId: string } }>).map(
      (entry) => entry.record.id,
    );
    expect(ids).toContain(aar.body.id);
    const record = (mine.body.aars as Array<{ record: { id: string; ownerOperatorId: string } }>).find(
      (entry) => entry.record.id === aar.body.id,
    );
    expect(record?.record.ownerOperatorId).toBe(provisionedOperatorId);
  });

  // SUCCESS CONDITION 2: the anonymous trial path is unchanged (pricing.md
  // §8.4). This passes before AND after the fix; it guards against a fix that
  // "names" every mint.
  it('the anonymous op-<uuid> trial path still mints a fresh server identity (4)', async () => {
    const a = await mintAnonymous();
    const b = await mintAnonymous();
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(a.body.operatorId).toMatch(
      /^op-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(b.body.operatorId).toMatch(
      /^op-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(a.body.operatorId).not.toBe(b.body.operatorId);
  });

  // Mounting the group also fixes the webhook's raw-body capture: the HMAC
  // must cover the bytes the provider SENT. routes/commercial.test.ts could
  // only document the production wiring as a bug because the group was never
  // mounted; on the real gateway the pre-parser capture makes it work.
  it('the billing webhook verifies its HMAC over the raw bytes under the real gateway', async () => {
    const account = await post('/api/commercial/account', {
      name: 'G4 Billing Org',
      email: 'billing-org@example.com',
      password: PASSWORD,
    });
    expect(account.status, JSON.stringify(account.body)).toBe(201);

    const raw = JSON.stringify({
      id: 'g4-evt-1',
      type: 'subscription.plan_changed',
      accountId: account.body.account.accountId,
      planId: 'pro',
    });
    const signature = createHmac('sha256', BILLING_SECRET).update(raw, 'utf8').digest('hex');

    const res = await fetch(`${serverUrl}/api/commercial/billing/webhook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-billing-signature': signature },
      body: raw,
    });
    const body = await res.json().catch(() => null);
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(body.applied).toBe(true);
    expect(body.planId).toBe('pro');
  });
});
