/**
 * The commercial HTTP surface — `/api/commercial/*`.
 *
 * `routes/commercial.ts` takes every dependency by injection (store, billing
 * sink, token verifier, token minter, billing secret), so the whole surface
 * can be exercised here without booting the gateway: a minimal express app, a
 * real file-backed account store pointed at a TEMPORARY data directory, and a
 * `signToken` stub that mints an opaque token into a map.
 *
 * The account store reads `ORBITDECK_DATA_DIR` at CALL time
 * (`persistence.ts:getDataDir`), so each test gets a fresh ledger by
 * swapping the environment variable — no module re-import, no shared state.
 *
 * HTTP budget: supertest binds an ephemeral port per request. This file makes
 * ~40 requests, which is well under the global limiter, and the limiter is
 * not even mounted on these minimal apps.
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import express, { type Express } from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { registerCommercialRoutes, type CommercialRouteDeps } from '../src/routes/commercial.js';
import { commercialAccounts } from '../src/commercial/accounts.js';
import { createBillingEventSink, signBillingPayload } from '../src/commercial/billing.js';
import { rateLimit } from 'express-rate-limit';
import {
  COMMERCIAL_ENDPOINTS,
  ENTITLEMENT_CODES,
  PLAN_IDS,
  TRIAL_LIMITS,
} from '../../shared/commercial.js';

let request: typeof import('supertest').default;

beforeAll(async () => {
  const supertestMod = await import('supertest');
  request = supertestMod.default;
});

const BILLING_SECRET = 'test-billing-secret-for-commercial-routes';
const PASSWORD = 'orbital-drill-password-1';

// ─── Temp data dir ───────────────────────────────────────────────────────────

const tempRoots: string[] = [];

beforeEach(() => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitdeck-commercial-routes-'));
  tempRoots.push(root);
  process.env.ORBITDECK_DATA_DIR = root;
});

afterAll(() => {
  for (const root of tempRoots) {
    fs.rmSync(root, { recursive: true, force: true });
  }
  delete process.env.ORBITDECK_DATA_DIR;
});

// ─── Harness ─────────────────────────────────────────────────────────────────

interface TokenClaims {
  operatorId: string;
  role: 'instructor' | 'trainee' | 'observer';
  callsign: string;
  accountId?: string;
}

interface Harness {
  deps: CommercialRouteDeps;
  /** Mint a token the route's `verifyAuthHeader` will accept. */
  mint: (claims: TokenClaims) => string;
}

function createHarness(overrides: Partial<CommercialRouteDeps> = {}): Harness {
  const tokens = new Map<string, TokenClaims>();
  let counter = 0;

  const mint = (claims: TokenClaims): string => {
    counter += 1;
    const token = `test-token-${counter}`;
    tokens.set(token, { ...claims });
    return token;
  };

  const deps: CommercialRouteDeps = {
    store: commercialAccounts,
    billingSink: createBillingEventSink(),
    verifyAuthHeader: (authHeader) => {
      if (typeof authHeader !== 'string') return null;
      const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
      if (!match) return null;
      const claims = tokens.get(match[1].trim());
      if (!claims) return null;
      return claims.accountId
        ? { operatorId: claims.operatorId, accountId: claims.accountId }
        : { operatorId: claims.operatorId };
    },
    signToken: (claims) => mint(claims),
    billingSecret: BILLING_SECRET,
    // Auth-audit: the credential endpoints now carry commercialAuthRateLimit
    // (10/min/IP). This harness makes dozens of loopback requests per file,
    // so it injects a per-harness limiter with a huge budget — the route
    // wiring is what's under test, not the production cap (which is asserted
    // separately against the shared instance in rateLimiting.ts).
    commercialAuthRateLimit: rateLimit({ windowMs: 60_000, limit: 100_000, standardHeaders: true, legacyHeaders: false }),
    ...overrides,
  };

  return { deps, mint };
}

/**
 * Build the app under test.
 *
 * `captureRawBody: false` (the default) mirrors what `server.ts` does today:
 * a GLOBAL `express.json()` (server.ts:237) is mounted first and
 * `registerCommercialRoutes` is called afterwards (server.ts:4218).
 *
 * `captureRawBody: true` mounts an `express.raw()` for the webhook path
 * BEFORE the JSON parser — the wiring the webhook's HMAC check needs. It is
 * used to show what the route does when it is actually handed the raw bytes.
 */
function buildApp(deps: CommercialRouteDeps, options: { captureRawBody?: boolean } = {}): Express {
  const app = express();
  if (options.captureRawBody) {
    app.use(
      COMMERCIAL_ENDPOINTS.billingWebhook,
      express.raw({ type: 'application/json', limit: '64kb' }),
    );
  }
  app.use(express.json({ limit: '16kb' }));
  registerCommercialRoutes(app, deps);
  return app;
}

/** Create an organisation + its first named seat through the public route. */
async function createAccountViaRoute(
  app: Express,
  email: string,
): Promise<{ accountId: string; token: string; body: Record<string, unknown> }> {
  const res = await request(app)
    .post(COMMERCIAL_ENDPOINTS.createAccount)
    .send({ name: `Org for ${email}`, email, password: PASSWORD, displayName: 'Test User' });
  expect(res.status, `account creation failed: ${res.text}`).toBe(201);
  const body = res.body as {
    account: { accountId: string };
    token: string;
  };
  return { accountId: body.account.accountId, token: body.token, body: res.body as Record<string, unknown> };
}

/** POST a billing event with an explicit signature over `raw`. */
function postBillingEvent(
  app: Express,
  raw: string,
  signature: string,
): request.Test {
  return request(app)
    .post(COMMERCIAL_ENDPOINTS.billingWebhook)
    .set('content-type', 'application/json')
    .set('x-billing-signature', signature)
    .send(raw);
}

// ─── 1. The price list is public ─────────────────────────────────────────────

describe('GET /api/commercial/plans', () => {
  it('serves the whole catalogue with no authentication', async () => {
    const { deps } = createHarness();
    const app = buildApp(deps);

    const res = await request(app).get(COMMERCIAL_ENDPOINTS.plans);

    expect(res.status).toBe(200);
    const ids = (res.body.plans as Array<{ id: string }>).map((plan) => plan.id);
    expect(ids).toEqual([...PLAN_IDS]);
    expect(res.body.usdPlanningRateInr).toBeGreaterThan(0);
  });
});

// ─── 2. Entitlements ─────────────────────────────────────────────────────────

describe('GET /api/commercial/entitlements', () => {
  it('refuses an unauthenticated read', async () => {
    const { deps } = createHarness();
    const app = buildApp(deps);

    const res = await request(app).get(COMMERCIAL_ENDPOINTS.entitlements);

    expect(res.status).toBe(401);
    expect(res.body.code).toBe('ENTITLEMENT_DENIED');
    expect(typeof res.body.error).toBe('string');
  });

  it('refuses a token it cannot verify', async () => {
    const { deps } = createHarness();
    const app = buildApp(deps);

    const res = await request(app)
      .get(COMMERCIAL_ENDPOINTS.entitlements)
      .set('authorization', 'Bearer not-a-real-token');

    expect(res.status).toBe(401);
    expect(res.body.code).toBe('ENTITLEMENT_DENIED');
  });

  it('resolves the platform defaults for a token with no account', async () => {
    const { deps, mint } = createHarness();
    const app = buildApp(deps);
    const token = mint({ operatorId: 'op-trial-1', role: 'trainee', callsign: 'TRIAL' });

    const res = await request(app)
      .get(COMMERCIAL_ENDPOINTS.entitlements)
      .set('authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.trial).toBe(true);
    expect(res.body.status).toBe('trial');
    // A trial seat keeps the platform defaults: the shared TRIAL_LIMITS.
    expect(res.body.limits).toEqual({ ...TRIAL_LIMITS });
  });
});

// ─── 3. Account creation ─────────────────────────────────────────────────────

describe('POST /api/commercial/account', () => {
  it('creates the account, the seat and the token without leaking password material', async () => {
    const { deps } = createHarness();
    const app = buildApp(deps);

    const res = await request(app)
      .post(COMMERCIAL_ENDPOINTS.createAccount)
      .send({
        name: 'Test Org',
        email: 'founder@example.com',
        password: PASSWORD,
        displayName: 'Founder',
        callsign: 'FND',
      });

    expect(res.status).toBe(201);
    expect(typeof res.body.account.accountId).toBe('string');
    expect(typeof res.body.token).toBe('string');
    expect(res.body.seat.email).toBe('founder@example.com');
    expect(res.body.entitlements).toBeDefined();

    // The seat object carries no password material.
    expect(res.body.seat).not.toHaveProperty('passwordHash');
    expect(res.body.seat).not.toHaveProperty('passwordSalt');

    // ...and neither does any part of the response body.
    expect(res.text).not.toContain(PASSWORD);
    expect(res.text).not.toContain('passwordHash');
    expect(res.text).not.toContain('passwordSalt');
  });

  it('ignores a plan asked for in the signup body', async () => {
    const { deps } = createHarness();
    const app = buildApp(deps);

    const res = await request(app)
      .post(COMMERCIAL_ENDPOINTS.createAccount)
      .send({
        name: 'Greedy Org',
        email: 'greedy@example.com',
        password: PASSWORD,
        planId: 'enterprise',
      });

    expect(res.status).toBe(201);
    // A paid plan is reached by a settled invoice, never by a signup field.
    expect(res.body.account.planId).toBe('community');
  });

  it('refuses a signup with no name', async () => {
    const { deps } = createHarness();
    const app = buildApp(deps);

    const res = await request(app)
      .post(COMMERCIAL_ENDPOINTS.createAccount)
      .send({ email: 'noname@example.com', password: PASSWORD });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('ENTITLEMENT_DENIED');
  });

  it('refuses a signup whose password is too short', async () => {
    const { deps } = createHarness();
    const app = buildApp(deps);

    const res = await request(app)
      .post(COMMERCIAL_ENDPOINTS.createAccount)
      .send({ name: 'Short Org', email: 'short@example.com', password: 'tooshort' });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('ENTITLEMENT_DENIED');
  });

  it('DOCUMENTS A HALF-APPLY: a duplicate email leaves the organisation behind', async () => {
    const { deps } = createHarness();
    const app = buildApp(deps);
    await createAccountViaRoute(app, 'twice@example.com');

    const res = await request(app)
      .post(COMMERCIAL_ENDPOINTS.createAccount)
      .send({ name: 'Second Org', email: 'twice@example.com', password: PASSWORD });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ENTITLEMENT_DENIED');

    // routes/commercial.ts:338-345 creates the ACCOUNT and only then
    // provisions the seat, so the seat clash (409) leaves a persisted,
    // seat-less organisation on the ledger. Documented, not fixed.
    const accounts = await commercialAccounts.listAccounts();
    const orphan = accounts.find((account) => account.name === 'Second Org');
    expect(orphan).toBeDefined();
    expect(orphan?.seats).toHaveLength(0);
  });
});

// ─── 4. Sessions ─────────────────────────────────────────────────────────────

describe('POST /api/commercial/session', () => {
  it('signs a named seat in with the right password', async () => {
    const { deps } = createHarness();
    const app = buildApp(deps);
    await createAccountViaRoute(app, 'pilot@example.com');

    const res = await request(app)
      .post(COMMERCIAL_ENDPOINTS.session)
      .send({ email: 'pilot@example.com', password: PASSWORD });

    expect(res.status).toBe(200);
    expect(typeof res.body.token).toBe('string');
    expect(res.body.seat).not.toHaveProperty('passwordHash');
    expect(res.body.seat).not.toHaveProperty('passwordSalt');
    expect(res.body.entitlements).toBeDefined();
    expect(res.text).not.toContain(PASSWORD);
  });

  it('refuses a wrong password with 401 ENTITLEMENT_DENIED', async () => {
    const { deps } = createHarness();
    const app = buildApp(deps);
    await createAccountViaRoute(app, 'pilot2@example.com');

    const res = await request(app)
      .post(COMMERCIAL_ENDPOINTS.session)
      .send({ email: 'pilot2@example.com', password: 'not-the-password-1' });

    // The real status for a rejected credential is 401 (routes/commercial.ts:383).
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('ENTITLEMENT_DENIED');
  });

  it('does not disclose whether the address holds a seat', async () => {
    const { deps } = createHarness();
    const app = buildApp(deps);
    await createAccountViaRoute(app, 'known@example.com');

    const wrongPassword = await request(app)
      .post(COMMERCIAL_ENDPOINTS.session)
      .send({ email: 'known@example.com', password: 'not-the-password-1' });
    const unknownEmail = await request(app)
      .post(COMMERCIAL_ENDPOINTS.session)
      .send({ email: 'ghost@example.com', password: PASSWORD });

    expect(wrongPassword.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    expect(unknownEmail.body.error).toBe(wrongPassword.body.error);
  });
});

// ─── 5 & 6. Feature-gated endpoints ──────────────────────────────────────────

describe('GET /api/commercial/usage and /api/commercial/audit', () => {
  it('refuses usage on an account without apiAccess', async () => {
    const { deps } = createHarness();
    const app = buildApp(deps);
    const created = await createAccountViaRoute(app, 'usage@example.com');

    const res = await request(app)
      .get(COMMERCIAL_ENDPOINTS.usage)
      .set('authorization', `Bearer ${created.token}`);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('PLAN_FEATURE_REQUIRED');
  });

  it('serves usage once the account carries apiAccess', async () => {
    const { deps } = createHarness();
    const app = buildApp(deps);
    const created = await createAccountViaRoute(app, 'usage2@example.com');

    // The plan is never in the token: it is re-resolved from the store on
    // every request, so a plan change takes effect on the NEXT call.
    await commercialAccounts.setAccountPlan(created.accountId, 'university');

    const res = await request(app)
      .get(COMMERCIAL_ENDPOINTS.usage)
      .set('authorization', `Bearer ${created.token}`);

    expect(res.status).toBe(200);
    expect(res.body.trial).toBe(false);
    expect(res.body.planId).toBe('university');
    expect(res.body.namedSeatsUsed).toBe(1);
    expect(res.body.namedSeatsTotal).toBe(25);
    // No room counter was injected, so the report says "unavailable"
    // rather than lying with a zero.
    expect(res.body.liveRooms).toBeNull();
  });

  it('refuses audit on an account without auditExport', async () => {
    const { deps } = createHarness();
    const app = buildApp(deps);
    const created = await createAccountViaRoute(app, 'audit@example.com');

    const res = await request(app)
      .get(COMMERCIAL_ENDPOINTS.audit)
      .set('authorization', `Bearer ${created.token}`);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('PLAN_FEATURE_REQUIRED');
  });

  it('serves audit once the account carries auditExport', async () => {
    const { deps } = createHarness();
    const app = buildApp(deps);
    const created = await createAccountViaRoute(app, 'audit2@example.com');
    await commercialAccounts.setAccountPlan(created.accountId, 'university');

    const res = await request(app)
      .get(COMMERCIAL_ENDPOINTS.audit)
      .set('authorization', `Bearer ${created.token}`);

    expect(res.status).toBe(200);
    expect(res.body.accountId).toBe(created.accountId);
    expect(Array.isArray(res.body.events)).toBe(true);
    expect((res.body.events as unknown[]).length).toBeGreaterThan(0);
  });

  it('refuses both endpoints without authentication', async () => {
    const { deps } = createHarness();
    const app = buildApp(deps);

    const usage = await request(app).get(COMMERCIAL_ENDPOINTS.usage);
    const audit = await request(app).get(COMMERCIAL_ENDPOINTS.audit);

    expect(usage.status).toBe(401);
    expect(audit.status).toBe(401);
    expect(usage.body.code).toBe('ENTITLEMENT_DENIED');
    expect(audit.body.code).toBe('ENTITLEMENT_DENIED');
  });
});

// ─── 7 & 8. The billing webhook ─────────────────────────────────────────────

describe('POST /api/commercial/billing/webhook', () => {
  it('accepts a correctly signed plan change and the account really moves', async () => {
    const { deps } = createHarness();
    // `captureRawBody: true` — the webhook path is handed the raw bytes.
    const app = buildApp(deps, { captureRawBody: true });
    const created = await createAccountViaRoute(app, 'paid@example.com');

    const raw = JSON.stringify({
      id: 'evt-paid-1',
      type: 'subscription.plan_changed',
      accountId: created.accountId,
      planId: 'pro',
    });
    const res = await postBillingEvent(app, raw, signBillingPayload(raw, BILLING_SECRET));

    expect(res.status).toBe(200);
    expect(res.body.applied).toBe(true);
    expect(res.body.duplicate).toBe(false);
    expect(res.body.planId).toBe('pro');
    expect(res.body.accountId).toBe(created.accountId);

    const after = await commercialAccounts.getAccount(created.accountId);
    expect(after?.planId).toBe('pro');
  });

  it('accepts a correctly signed suspension and the account really suspends', async () => {
    const { deps } = createHarness();
    const app = buildApp(deps, { captureRawBody: true });
    const created = await createAccountViaRoute(app, 'suspended@example.com');

    const raw = JSON.stringify({
      id: 'evt-suspend-1',
      type: 'subscription.suspended',
      accountId: created.accountId,
    });
    const res = await postBillingEvent(app, raw, signBillingPayload(raw, BILLING_SECRET));

    expect(res.status).toBe(200);
    expect(res.body.applied).toBe(true);
    expect(res.body.status).toBe('suspended');

    const after = await commercialAccounts.getAccount(created.accountId);
    expect(after?.status).toBe('suspended');
  });

  it('refuses a replayed event as a duplicate', async () => {
    const { deps } = createHarness();
    const app = buildApp(deps, { captureRawBody: true });
    const created = await createAccountViaRoute(app, 'replay@example.com');

    const raw = JSON.stringify({
      id: 'evt-replay-1',
      type: 'subscription.plan_changed',
      accountId: created.accountId,
      planId: 'starter',
    });
    const signature = signBillingPayload(raw, BILLING_SECRET);

    const first = await postBillingEvent(app, raw, signature);
    const second = await postBillingEvent(app, raw, signature);

    expect(first.status).toBe(200);
    expect(first.body.applied).toBe(true);
    expect(second.status).toBe(200);
    expect(second.body.duplicate).toBe(true);
    expect(second.body.applied).toBe(false);
  });

  it('refuses a badly signed event with 401 and changes nothing', async () => {
    const { deps } = createHarness();
    const app = buildApp(deps, { captureRawBody: true });
    const created = await createAccountViaRoute(app, 'badsig@example.com');

    const raw = JSON.stringify({
      id: 'evt-badsig-1',
      type: 'subscription.plan_changed',
      accountId: created.accountId,
      planId: 'pro',
    });
    const res = await postBillingEvent(
      app,
      raw,
      signBillingPayload('a-completely-different-body', BILLING_SECRET),
    );

    expect(res.status).toBe(401);
    expect(res.body.code).toBe('ENTITLEMENT_DENIED');

    const after = await commercialAccounts.getAccount(created.accountId);
    expect(after?.planId).toBe('community');
    expect(after?.status).toBe('active');
  });

  it('refuses an unsigned event with 503 when no billing secret is configured', async () => {
    const { deps } = createHarness({ billingSecret: '' });
    const app = buildApp(deps, { captureRawBody: true });
    const created = await createAccountViaRoute(app, 'nosecret@example.com');

    const raw = JSON.stringify({
      id: 'evt-nosecret-1',
      type: 'subscription.plan_changed',
      accountId: created.accountId,
      planId: 'pro',
    });
    // The signature is CORRECT — the deployment is simply not configured to
    // trust any provider, so the event must still be refused.
    const res = await postBillingEvent(app, raw, signBillingPayload(raw, BILLING_SECRET));

    expect(res.status).toBe(503);
    expect(res.body.code).toBe('ENTITLEMENT_DENIED');

    const after = await commercialAccounts.getAccount(created.accountId);
    expect(after?.planId).toBe('community');
  });

  it('DOCUMENTS A BUG: under the production wiring a correctly signed event is rejected', async () => {
    // server.ts mounts a GLOBAL `express.json({limit:'16kb'})` at
    // server.ts:237 and calls `registerCommercialRoutes` at server.ts:4218 —
    // so the route's own `express.raw()` (routes/commercial.ts:551) runs
    // AFTER body-parser has already consumed the stream. body-parser sets
    // `req._body = true`, so the raw middleware skips, `req.body` is the
    // PARSED OBJECT rather than a Buffer, and routes/commercial.ts:491-492
    // reduces it to `Buffer.from('')`. The HMAC is therefore computed over
    // ZERO bytes and a correctly signed event fails verification with 401.
    //
    // What it SHOULD be: the HMAC is computed over the bytes the provider
    // actually sent, so a correctly signed event is applied (200) and a
    // badly signed one is refused (401).
    const { deps } = createHarness();
    const app = buildApp(deps); // production wiring: global express.json() first
    const created = await createAccountViaRoute(app, 'bugwiring@example.com');

    const raw = JSON.stringify({
      id: 'evt-bugwiring-1',
      type: 'subscription.plan_changed',
      accountId: created.accountId,
      planId: 'pro',
    });
    const res = await postBillingEvent(app, raw, signBillingPayload(raw, BILLING_SECRET));

    expect(res.status).toBe(401);
    expect(res.body.code).toBe('ENTITLEMENT_DENIED');

    // ...and nothing was applied.
    const after = await commercialAccounts.getAccount(created.accountId);
    expect(after?.planId).toBe('community');
  });
});

// ─── 9. A suspended account is inactive, not feature-blocked ─────────────────

describe('a suspended account on a feature-gated endpoint', () => {
  it('reports PLAN_INACTIVE, not PLAN_FEATURE_REQUIRED', async () => {
    const { deps } = createHarness();
    const app = buildApp(deps);
    const created = await createAccountViaRoute(app, 'inactive@example.com');

    // The community plan has NEITHER apiAccess nor auditExport, so a
    // feature-blocked account would answer PLAN_FEATURE_REQUIRED. The
    // account check runs FIRST (routes/commercial.ts:230-234), so a
    // suspended account must answer PLAN_INACTIVE.
    await commercialAccounts.setAccountStatus(created.accountId, 'suspended');

    const res = await request(app)
      .get(COMMERCIAL_ENDPOINTS.usage)
      .set('authorization', `Bearer ${created.token}`);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('PLAN_INACTIVE');
    expect(res.body.code).not.toBe('PLAN_FEATURE_REQUIRED');
  });

  it('reports PLAN_INACTIVE even on a plan that carries the feature', async () => {
    const { deps } = createHarness();
    const app = buildApp(deps);
    const created = await createAccountViaRoute(app, 'inactive2@example.com');
    await commercialAccounts.setAccountPlan(created.accountId, 'university');
    await commercialAccounts.setAccountStatus(created.accountId, 'suspended');

    const res = await request(app)
      .get(COMMERCIAL_ENDPOINTS.audit)
      .set('authorization', `Bearer ${created.token}`);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('PLAN_INACTIVE');
  });
});

// ─── 10. Every refusal carries a code from the shared contract ──────────────

describe('every refusal carries a contract code', () => {
  it('sweeps the whole surface and checks every non-2xx body', async () => {
    const { deps, mint } = createHarness();
    const app = buildApp(deps, { captureRawBody: true });

    const created = await createAccountViaRoute(app, 'sweep@example.com');
    const trialToken = mint({ operatorId: 'op-sweep-trial', role: 'trainee', callsign: 'SWP' });

    const unknownAccount = JSON.stringify({
      id: 'evt-sweep-unknown',
      type: 'subscription.plan_changed',
      accountId: 'acct-does-not-exist',
      planId: 'pro',
    });
    const malformed = 'this is not json';
    const unknownPlan = JSON.stringify({
      id: 'evt-sweep-noplan',
      type: 'subscription.plan_changed',
      accountId: created.accountId,
    });

    const cases: Array<{ label: string; res: { status: number; body: { code?: string; error?: string } } }> = [
      { label: 'entitlements without auth', res: await request(app).get(COMMERCIAL_ENDPOINTS.entitlements) },
      {
        label: 'entitlements with a bad token',
        res: await request(app).get(COMMERCIAL_ENDPOINTS.entitlements).set('authorization', 'Bearer nope'),
      },
      {
        label: 'account without a name',
        res: await request(app).post(COMMERCIAL_ENDPOINTS.createAccount).send({ email: 'x@example.com' }),
      },
      {
        label: 'account with a short password',
        res: await request(app)
          .post(COMMERCIAL_ENDPOINTS.createAccount)
          .send({ name: 'X', email: 'y@example.com', password: 'short' }),
      },
      {
        label: 'session with a wrong password',
        res: await request(app)
          .post(COMMERCIAL_ENDPOINTS.session)
          .send({ email: 'sweep@example.com', password: 'not-the-password-1' }),
      },
      {
        label: 'session without an email',
        res: await request(app).post(COMMERCIAL_ENDPOINTS.session).send({ password: PASSWORD }),
      },
      {
        label: 'usage without auth',
        res: await request(app).get(COMMERCIAL_ENDPOINTS.usage),
      },
      {
        label: 'usage on a trial seat',
        res: await request(app)
          .get(COMMERCIAL_ENDPOINTS.usage)
          .set('authorization', `Bearer ${trialToken}`),
      },
      {
        label: 'usage on a community account',
        res: await request(app)
          .get(COMMERCIAL_ENDPOINTS.usage)
          .set('authorization', `Bearer ${created.token}`),
      },
      {
        label: 'audit on a community account',
        res: await request(app)
          .get(COMMERCIAL_ENDPOINTS.audit)
          .set('authorization', `Bearer ${created.token}`),
      },
      {
        label: 'webhook with a bad signature',
        res: await postBillingEvent(app, unknownAccount, signBillingPayload('other', BILLING_SECRET)),
      },
      {
        label: 'webhook with no signature header',
        res: await request(app)
          .post(COMMERCIAL_ENDPOINTS.billingWebhook)
          .set('content-type', 'application/json')
          .send(unknownAccount),
      },
      {
        label: 'webhook with a malformed body',
        res: await postBillingEvent(app, malformed, signBillingPayload(malformed, BILLING_SECRET)),
      },
      {
        label: 'webhook for an unknown account',
        res: await postBillingEvent(app, unknownAccount, signBillingPayload(unknownAccount, BILLING_SECRET)),
      },
      {
        label: 'webhook with no plan named',
        res: await postBillingEvent(app, unknownPlan, signBillingPayload(unknownPlan, BILLING_SECRET)),
      },
    ];

    // Every case above is expected to be a refusal.
    for (const testCase of cases) {
      expect(testCase.res.status, `${testCase.label} should be a refusal`).toBeGreaterThanOrEqual(400);
    }

    for (const testCase of cases) {
      expect(
        typeof testCase.res.body.code,
        `${testCase.label} must carry a code`,
      ).toBe('string');
      expect(
        (ENTITLEMENT_CODES as readonly string[]).includes(testCase.res.body.code as string),
        `${testCase.label} carries an unknown code: ${testCase.res.body.code}`,
      ).toBe(true);
      expect(typeof testCase.res.body.error, `${testCase.label} must carry a message`).toBe('string');
    }
  });
});
