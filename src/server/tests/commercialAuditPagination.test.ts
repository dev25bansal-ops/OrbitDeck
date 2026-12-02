/**
 * S1-8 (defect audit, Low P3) — GET /api/commercial/audit must page.
 *
 * THE DEFECT. The route returned the account's ENTIRE ledger in one response
 * (`routes/commercial.ts:484` → `store.listLedgerEvents(claims.accountId)` →
 * an unpaginated array), so a mature organisation's audit export grows without
 * bound and every request serialises and maps the whole history.
 *
 * THE CONTRACT PINNED HERE (field names follow the AAR page contract:
 * `total` / `returned` / `limit` / `offset`, server.ts GET /api/aar).
 *   • `limit` defaults to 100, is clamped to [1, 500];
 *   • `offset` defaults to 0, negatives clamp to 0;
 *   • `events` is the requested page (ledger append order), `returned` is
 *     `events.length`, `total` is the account-scoped event count — so a client
 *     can tell "page ended" from "ledger ended";
 *   • offset paging is stable: consecutive pages concatenate to the full
 *     ledger with no overlap and no gap.
 *
 * RED-FIRST EVIDENCE (pre-fix): an account with >300 events answered with ALL
 * of them; `returned`/`total`/`limit`/`offset` were undefined — captured in
 * the run log this file was landed with.
 *
 * The harness mirrors commercialRoutes.test.ts: a minimal express app, the
 * real file-backed store pointed at a TEMPORARY data dir via
 * ORBITDECK_DATA_DIR, and an opaque-token verifier.
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import express, { type Express } from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { registerCommercialRoutes, type CommercialRouteDeps } from '../src/routes/commercial.js';
import { commercialAccounts, getCommercialStorePath } from '../src/commercial/accounts.js';
import { createBillingEventSink } from '../src/commercial/billing.js';
import { rateLimit } from 'express-rate-limit';
import { COMMERCIAL_ENDPOINTS } from '../../shared/commercial.js';

let request: typeof import('supertest').default;

beforeAll(async () => {
  const supertestMod = await import('supertest');
  request = supertestMod.default;
});

const PASSWORD = 'orbital-drill-password-1';
const LEDGER_SIZE = 300;

const tempRoots: string[] = [];

beforeEach(() => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitdeck-commercial-audit-page-'));
  tempRoots.push(root);
  process.env.ORBITDECK_DATA_DIR = root;
});

afterAll(() => {
  for (const root of tempRoots) {
    fs.rmSync(root, { recursive: true, force: true });
  }
  delete process.env.ORBITDECK_DATA_DIR;
});

interface TokenClaims {
  operatorId: string;
  accountId?: string;
}

interface Harness {
  app: Express;
  mint: (claims: TokenClaims) => string;
}

function createHarness(): Harness {
  const tokens = new Map<string, TokenClaims>();
  let counter = 0;
  const mint = (claims: TokenClaims): string => {
    counter += 1;
    const token = `audit-page-token-${counter}`;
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
      return tokens.get(match[1].trim()) ?? null;
    },
    signToken: (claims) => mint(claims),
    billingSecret: 'audit-page-billing-secret',
    commercialAuthRateLimit: rateLimit({ windowMs: 60_000, limit: 100_000, standardHeaders: true, legacyHeaders: false }),
  };
  const app = express();
  app.use(express.json({ limit: '16kb' }));
  registerCommercialRoutes(app, deps);
  return { app, mint };
}

/**
 * Grow the account's ledger to LEDGER_SIZE entries in ONE atomic document
 * write (the store's on-disk format), rather than LEDGER_SIZE read-modify-
 * write cycles — 300 whole-document rewrites per seed dominated the test
 * wall time and made it timeout-sensitive. The route still reads the ledger
 * through the REAL store reader (`listLedgerEvents` → `readStore`), so the
 * production read path is what the assertions exercise.
 */
function seedLedger(accountId: string): void {
  const storePath = getCommercialStorePath();
  const store = JSON.parse(fs.readFileSync(storePath, 'utf8')) as {
    version: number;
    accounts: Array<{ accountId: string; seats: Array<{ operatorId: string }> }>;
    events: Array<Record<string, unknown>>;
  };
  for (let i = 0; i < LEDGER_SIZE; i++) {
    store.events.push({
      id: `seed-event-${i}`,
      at: new Date(1_700_000_000_000 + i * 1000).toISOString(),
      kind: 'audit.page_seed',
      accountId,
      detail: { index: i },
    });
  }
  fs.writeFileSync(storePath, `${JSON.stringify(store, null, 2)}\n`, 'utf8');
  const account = store.accounts.find((candidate) => candidate.accountId === accountId);
  expect(account, 'seeded account vanished from the store document').toBeDefined();
  expect(account!.seats.length).toBeGreaterThan(0);
}

/**
 * Create an account through the real route, move it to a plan carrying
 * `auditExport`, then grow its ledger past LEDGER_SIZE entries.
 */
async function seedAuditedAccount(
  harness: Harness,
): Promise<{ accountId: string; token: string; total: number }> {
  const created = await request(harness.app)
    .post(COMMERCIAL_ENDPOINTS.createAccount)
    .send({ name: 'Audit Pages Org', email: 'audit-pages@example.com', password: PASSWORD, displayName: 'Auditor' });
  expect(created.status, `account creation failed: ${created.text}`).toBe(201);
  const accountId = (created.body as { account: { accountId: string } }).account.accountId;

  // `university` carries auditExport (shared/commercial.ts plan catalogue).
  await commercialAccounts.setAccountPlan(accountId, 'university');

  seedLedger(accountId);

  // The caller's token: the seat provisioned by the route already owns an
  // operatorId; the route verifies the token and resolves entitlements from
  // the store, so the token just needs the real operatorId + accountId.
  const account = await commercialAccounts.getAccount(accountId);
  const seat = account!.seats[0]!;
  const token = harness.mint({ operatorId: seat.operatorId, accountId });
  return { accountId, token, total: (await commercialAccounts.listLedgerEvents(accountId)).length };
}

describe('S1-8: GET /api/commercial/audit is paginated', () => {
  it(`serves 100 events + total for a ${LEDGER_SIZE}+ event ledger, and pages without gaps or overlap`, async () => {
    const harness = createHarness();
    const { accountId, token, total } = await seedAuditedAccount(harness);
    expect(total).toBeGreaterThanOrEqual(LEDGER_SIZE);

    // Page 1 — defaults: limit 100, offset 0.
    const page1 = await request(harness.app)
      .get(COMMERCIAL_ENDPOINTS.audit)
      .set('authorization', `Bearer ${token}`);
    expect(page1.status).toBe(200);
    expect(page1.body.accountId).toBe(accountId);
    // RED-FIRST: pre-fix `total` is undefined and events holds all `total`.
    expect(page1.body.total).toBe(total);
    expect(page1.body.limit).toBe(100);
    expect(page1.body.offset).toBe(0);
    expect(page1.body.returned).toBe(100);
    expect((page1.body.events as Array<{ id: string }>).length).toBe(100);

    // Page 2 — an explicit limit + offset.
    const page2 = await request(harness.app)
      .get(`${COMMERCIAL_ENDPOINTS.audit}?limit=100&offset=100`)
      .set('authorization', `Bearer ${token}`);
    expect(page2.status).toBe(200);
    expect(page2.body.offset).toBe(100);
    expect(page2.body.returned).toBe(100);

    const ids1 = (page1.body.events as Array<{ id: string }>).map((e) => e.id);
    const ids2 = (page2.body.events as Array<{ id: string }>).map((e) => e.id);
    // No overlap between consecutive pages.
    expect(ids2.some((id) => ids1.includes(id))).toBe(false);

    // Full walk: every page concatenates to exactly the account's ledger,
    // in append order.
    const walked: string[] = [];
    for (let offset = 0; offset < total; offset += 100) {
      const page = await request(harness.app)
        .get(`${COMMERCIAL_ENDPOINTS.audit}?limit=100&offset=${offset}`)
        .set('authorization', `Bearer ${token}`);
      expect(page.status).toBe(200);
      walked.push(...(page.body.events as Array<{ id: string }>).map((e) => e.id));
      if (page.body.returned === 0) break;
    }
    const ledgerIds = (await commercialAccounts.listLedgerEvents(accountId)).map((e) => e.id);
    expect(walked).toEqual(ledgerIds);

    // Past the end: an empty page, but total still reports the ledger size.
    const beyond = await request(harness.app)
      .get(`${COMMERCIAL_ENDPOINTS.audit}?limit=100&offset=${total + 50}`)
      .set('authorization', `Bearer ${token}`);
    expect(beyond.status).toBe(200);
    expect(beyond.body.returned).toBe(0);
    expect((beyond.body.events as unknown[]).length).toBe(0);
    expect(beyond.body.total).toBe(total);
  });

  it('clamps limit to 500 and floors offset at 0', async () => {
    const harness = createHarness();
    const { token, total } = await seedAuditedAccount(harness);

    const huge = await request(harness.app)
      .get(`${COMMERCIAL_ENDPOINTS.audit}?limit=99999`)
      .set('authorization', `Bearer ${token}`);
    expect(huge.status).toBe(200);
    expect(huge.body.limit).toBe(500);
    expect(huge.body.returned).toBe(Math.min(500, total));

    const negative = await request(harness.app)
      .get(`${COMMERCIAL_ENDPOINTS.audit}?limit=-7&offset=-40`)
      .set('authorization', `Bearer ${token}`);
    expect(negative.status).toBe(200);
    // A non-positive or unparseable limit falls back to the default 100.
    expect(negative.body.limit).toBe(100);
    expect(negative.body.offset).toBe(0);
  });

  it("scopes total and pages to the caller's account only", async () => {
    const harness = createHarness();
    const first = await seedAuditedAccount(harness);
    // A second organisation with its own ledger.
    const secondAccount = await commercialAccounts.createAccount({ name: 'Other Org' });
    for (let i = 0; i < 5; i++) {
      await commercialAccounts.applyAccountChange(
        { accountId: secondAccount.accountId, status: 'active' },
        {
          id: `other-event-${i}`,
          at: new Date().toISOString(),
          kind: 'audit.other_seed',
          accountId: secondAccount.accountId,
          detail: { index: i },
        },
      );
    }

    const res = await request(harness.app)
      .get(`${COMMERCIAL_ENDPOINTS.audit}?limit=500`)
      .set('authorization', `Bearer ${first.token}`);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(first.total);
    const accountIds = (res.body.events as Array<{ accountId: string | null }>).map((e) => e.accountId);
    expect(accountIds.every((id) => id === first.accountId)).toBe(true);
  });
});