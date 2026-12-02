/**
 * `/api/commercial/*` — the commercial HTTP surface.
 *
 * W59/ISS-08 (modularization): extracted from server.ts. The commercial layer
 * is the first part of the gateway split into modules that own a ROUTE GROUP
 * rather than a single endpoint.
 *
 * ── Why the dependencies are injected ───────────────────────────────────────
 * This module never imports the account store, the billing trail, the token
 * verifier or the session store. It takes them as `deps`, exactly as
 * `routes/metrics.ts` takes a snapshot instead of importing server state.
 * Two reasons, both load-bearing:
 *
 *   1. TESTABILITY. The route can be exercised against a temporary data
 *      directory, a fake clock and a fake store without booting the gateway,
 *      binding a port, or touching the process-wide session map. The
 *      commercial endpoints are the ones most worth testing precisely,
 *      because they are the ones that hand out capabilities.
 *   2. THE TURN. server.ts owns the session map and the token verifier. If
 *      this module imported either, the dependency would point at the one
 *      file in the server that is explicitly lead-owned and explicitly
 *      forbidden to be restructured by a parallel wave. Inversion keeps the
 *      blast radius of a commercial change at zero lines of server.ts beyond
 *      the one registration call.
 *
 * ── The plan is never in the token ──────────────────────────────────────────
 * A mission token carries an `accountId` POINTER and nothing else about the
 * subscription. Every request that needs to know what the caller has bought
 * re-resolves it from the account store (`resolveEntitlementsForSeat`). A
 * token that named a plan would keep granting a plan the customer had
 * downgraded for the token's remaining 90 minutes; a suspended organisation
 * would keep working until its token expired. The whole point of the
 * parallel ACCOUNT dimension is that the plan is server state, not client
 * state.
 *
 * ── Every refusal carries a code ────────────────────────────────────────────
 * A refusal without a code from the shared contract's `ENTITLEMENT_CODES` is
 * a refusal the client cannot explain — it degrades to a generic error and
 * the user sees "something went wrong" instead of "your plan allows 2 named
 * seats". `CommercialError` carries both the code and the HTTP status, so the
 * mapping (limit → 403, credentials → 401, malformed → 400) is a property of
 * the refusal rather than of each route.
 *
 * ── The public endpoint is genuinely public ─────────────────────────────────
 * `GET /api/commercial/plans` needs no auth. It is the price list. A
 * prospect must be able to read it before creating an account, and the
 * catalogue is public by construction (it lives in `src/shared/`), so
 * protecting it would buy nothing and cost a signup wall.
 */

import express, { type Express, type Request, type Response } from 'express';

import { qStr } from '../util.js';
import { log } from '../logger.js';
import type { RequestHandler } from 'express';
import { commercialAuthRateLimit } from '../rateLimiting.js';

// Auth-audit fix: the credential endpoints (account creation + session sign-in)
// are mounted with commercialAuthRateLimit (10/min/IP, rateLimiting.ts) so a
// credential-stuffing host is bounded well below the global 120/min. The
// middleware is bound INTO the route definitions here (not left to the host to
// add at mount time), so any future mount inherits it. An injected override via
// deps.commercialAuthRateLimit lets suites mount a fresh/resettable instance.
import {
  CommercialError,
  type CommercialAccountStore,
  type CommercialSeat,
} from '../commercial/accounts.js';
import {
  applyBillingEvent,
  parseBillingEvent,
  verifyBillingSignature,
  type BillingEventSink,
} from '../commercial/billing.js';
import {
  checkAccountActive,
  checkFeature,
} from '../commercial/entitlements.js';
import {
  COMMERCIAL_ENDPOINTS,
  PLANS,
  TRAINING_SKU,
  USD_PLANNING_RATE_INR,
  type EntitlementSet,
  type FeatureKey,
} from '../../../shared/commercial.js';

// ─── Dependencies ────────────────────────────────────────────────────────────

/**
 * Everything the commercial routes need from the host application.
 *
 * Injected, not imported — see the module header. Every field is required
 * except the two marked optional, so a wiring mistake is a TYPE ERROR at
 * registration rather than a runtime `undefined` on the first request.
 */
export interface CommercialRouteDeps {
  /**
   * The account ledger. Resolves a seat's plan, status and expiry from the
   * store on every call.
   */
  store: CommercialAccountStore;

  /**
   * The billing trail sink. Injected so a test can supply an in-memory
   * trail and assert replay refusal without touching the disk.
   */
  billingSink: BillingEventSink;

  /**
   * Verify a bearer token. Returns the claims, or null when the token is
   * absent, malformed, expired or revoked.
   */
  verifyAuthHeader: (authHeader: string | undefined) => { operatorId: string; accountId?: string } | null;

  /**
   * Mint a mission token for a named seat. Injected rather than imported
   * from `auth.ts` so the route owns no signing configuration; `auth.ts`
   * remains the single place that knows the issuer, the audience and the
   * algorithm.
   */
  signToken: (claims: {
    operatorId: string;
    role: 'instructor' | 'trainee' | 'observer';
    callsign: string;
    accountId?: string;
  }) => string;

  /**
   * The shared secret the billing provider signs with. Read from the
   * environment by server.ts and passed in, so this module never reads
   * `process.env` directly and a test can supply its own.
   */
  billingSecret: string;

  /**
   * How many live rooms the ACCOUNT currently holds. Used by the usage
   * endpoint. Optional: when absent, the usage report says the room count is
   * unavailable rather than reporting a wrong zero.
   */
  countAccountRooms?: (accountId: string) => number;

  /**
   * How many named seats the ACCOUNT currently holds. Optional: when absent,
   * the seat count is reported as null rather than as a misleading zero.
   * May be async — the store owns the roster and reads it from disk.
   */
  countAccountSeats?: (accountId: string) => number | Promise<number>;

  /**
   * Rate-limit middleware for the credential endpoints. Optional: when absent
   * the shared commercialAuthRateLimit (10/min/IP) from rateLimiting.ts is
   * used. Suites inject a fresh instance to avoid cross-test bucket bleed.
   */
  commercialAuthRateLimit?: RequestHandler;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * A refusal, rendered.
 *
 * The body shape is `{ error, code }`. `error` is safe to show in a UI;
 * `code` is what the client classifies on. Both are always present for a
 * refusal — a refusal without a code is a refusal the client cannot explain.
 */
function refuse(res: Response, code: string, message: string, status: number): void {
  res.status(status).json({ error: message, code });
}

/**
 * Run a handler and turn a `CommercialError` into a coded refusal.
 *
 * Every route goes through this so the error mapping lives in ONE place. A
 * route that forgot to catch would otherwise leak a 500 with a stack
 * message, which is both a worse experience and an information disclosure.
 */
async function guard(
  res: Response,
  handler: () => Promise<void>,
): Promise<void> {
  try {
    await handler();
  } catch (err) {
    if (err instanceof CommercialError) {
      refuse(res, err.code, err.message, err.status);
      return;
    }
    log.error({ err }, '[Commercial] unhandled error');
    // The message is deliberately generic: an unexpected error's text may
    // carry a path, a hash or a credential-adjacent value.
    refuse(res, 'ENTITLEMENT_DENIED', 'The commercial service could not complete that request', 500);
  }
}

/**
 * Read the auth claims, or answer 401.
 *
 * Returns null when the caller is unauthenticated, having already written
 * the response.
 */
function requireClaims(
  req: Request,
  res: Response,
  deps: CommercialRouteDeps,
): { operatorId: string; accountId?: string } | null {
  const claims = deps.verifyAuthHeader(req.headers.authorization as string | undefined);
  if (!claims) {
    refuse(res, 'ENTITLEMENT_DENIED', 'Authentication is required', 401);
    return null;
  }
  return claims;
}

/**
 * Resolve the entitlements of the calling seat.
 *
 * A seat with no `accountId` in its token is a TRIAL seat and keeps the
 * platform defaults it has always had — `resolveEntitlementsForSeat` in the
 * store handles that case, so this function has no special case of its own.
 */
async function entitlementsFor(
  store: CommercialAccountStore,
  operatorId: string,
  accountId: string | undefined,
): Promise<EntitlementSet> {
  return store.resolveEntitlementsForSeat(operatorId, accountId ?? null);
}

/**
 * Gate a feature-gated endpoint.
 *
 * Two checks, in this order, and the order is the point:
 *   1. the account must be in good standing — a suspended account reports
 *      `PLAN_INACTIVE`, not a misleading "your plan lacks this feature";
 *   2. the feature must be in force.
 *
 * Both refusals are 403 with a code, so the client can tell the customer
 * whether the problem is the licence or the plan.
 */
function requireFeature(
  res: Response,
  entitlements: EntitlementSet,
  feature: FeatureKey,
): boolean {
  const active = checkAccountActive(entitlements);
  if (!active.allowed) {
    refuse(res, active.code ?? 'PLAN_INACTIVE', active.message, 403);
    return false;
  }
  const gate = checkFeature(entitlements, feature);
  if (!gate.allowed) {
    refuse(res, gate.code ?? 'PLAN_FEATURE_REQUIRED', gate.message, 403);
    return false;
  }
  return true;
}

// ─── Request bodies ──────────────────────────────────────────────────────────

/** The body of `POST /api/commercial/account`. */
interface CreateAccountBody {
  name: string;
  email: string;
  password: string;
  displayName?: string;
  callsign?: string;
}

/** The body of `POST /api/commercial/session`. */
interface SessionBody {
  email: string;
  password: string;
}

/**
 * Read a required string field from a body.
 *
 * Rejects a non-string and an empty string with the SAME message, so the
 * response does not tell an attacker which validation rule they hit.
 */
function requiredString(body: unknown, field: string): string {
  const record = (body ?? {}) as Record<string, unknown>;
  const value = record[field];
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new CommercialError(`${field} is required`, 'ENTITLEMENT_DENIED', 400);
  }
  return value;
}

/** Read an optional string field from a body. */
function optionalString(body: unknown, field: string): string | undefined {
  const record = (body ?? {}) as Record<string, unknown>;
  const value = record[field];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') {
    throw new CommercialError(`${field} must be a string`, 'ENTITLEMENT_DENIED', 400);
  }
  return value;
}

// ─── Audit paging (S1-8) ─────────────────────────────────────────────────────

/**
 * Page bounds for GET /api/commercial/audit.
 *
 * Follows the AAR page contract (server.ts GET /api/aar): default limit 100,
 * hard ceiling 500 so one caller cannot drain a long ledger per request, and a
 * non-positive/unparseable value falls back to the default rather than
 * answering nothing.
 */
const AUDIT_PAGE_DEFAULT_LIMIT = 100;
const AUDIT_PAGE_MAX_LIMIT = 500;

function auditLimit(req: Request): number {
  const parsed = parseInt(qStr(req.query.limit) ?? '', 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return AUDIT_PAGE_DEFAULT_LIMIT;
  return Math.min(AUDIT_PAGE_MAX_LIMIT, parsed);
}

function auditOffset(req: Request): number {
  const parsed = parseInt(qStr(req.query.offset) ?? '', 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return parsed;
}

// ─── The registrar ───────────────────────────────────────────────────────────

/**
 * Register the commercial routes on an Express app.
 *
 * Called once, from server.ts, after `express.json()` is mounted. The
 * returned function is a no-op handle for the host's benefit (the server
 * does not need it, but a test can assert the registration took effect).
 */
export function registerCommercialRoutes(app: Express, deps: CommercialRouteDeps): void {
  const { store, billingSink } = deps;
  const commercialAuth = deps.commercialAuthRateLimit ?? commercialAuthRateLimit;

  // ── GET /api/commercial/plans ── PUBLIC ───────────────────────────────────
  // The price list. No auth: a prospect must be able to read it before
  // creating an account.
  app.get(COMMERCIAL_ENDPOINTS.plans, (_req: Request, res: Response) => {
    res.json({
      plans: PLANS,
      training: TRAINING_SKU,
      // The rate the catalogue converted USD prices at, so a client that
      // wants to show a dollar figure has the constant it was computed
      // with rather than guessing one.
      usdPlanningRateInr: USD_PLANNING_RATE_INR,
    });
  });

  // ── GET /api/commercial/entitlements ── AUTH ──────────────────────────────
  // What the calling seat may do right now.
  app.get(COMMERCIAL_ENDPOINTS.entitlements, (req: Request, res: Response) => {
    void guard(res, async () => {
      const claims = requireClaims(req, res, deps);
      if (!claims) return;
      const entitlements = await entitlementsFor(store, claims.operatorId, claims.accountId);
      res.json(entitlements);
    });
  });

  // ── POST /api/commercial/account ──────────────────────────────────────────
  // Create an organisation and its first named seat.
  app.post(COMMERCIAL_ENDPOINTS.createAccount, commercialAuth, (req: Request, res: Response) => {
    void guard(res, async () => {
      const body = req.body as CreateAccountBody;
      const name = requiredString(body, 'name');
      const email = requiredString(body, 'email');
      const password = requiredString(body, 'password');
      const displayName = optionalString(body, 'displayName');
      const callsign = optionalString(body, 'callsign');

      // The account starts on the free floor. A paid plan is reached by a
      // deliberate, auditable action (a settled invoice or a manual
      // activation), never by a field in a signup request — otherwise a
      // prospect could simply POST the plan they wanted.
      const account = await store.createAccount({ name });
      const seat = await store.provisionSeat(account.accountId, {
        email,
        password,
        ...(displayName ? { displayName } : {}),
        ...(callsign ? { callsign } : {}),
        role: 'trainee',
      });

      const token = deps.signToken({
        operatorId: seat.operatorId,
        role: seat.role,
        callsign: seat.callsign,
        accountId: account.accountId,
      });
      const entitlements = await entitlementsFor(store, seat.operatorId, account.accountId);

      res.status(201).json({
        account: {
          accountId: account.accountId,
          name: account.name,
          planId: account.planId,
          status: account.status,
          createdAt: account.createdAt,
          expiresAt: account.expiresAt,
        },
        seat: publicSeat(seat),
        token,
        entitlements,
      });
    });
  });

  // ── POST /api/commercial/session ──────────────────────────────────────────
  // Sign a named seat in.
  app.post(COMMERCIAL_ENDPOINTS.session, commercialAuth, (req: Request, res: Response) => {
    void guard(res, async () => {
      const body = req.body as SessionBody;
      const email = requiredString(body, 'email');
      const password = requiredString(body, 'password');

      const lookup = await store.verifySeatPassword(email, password);
      if (!lookup) {
        // One message for "no such email" and for "wrong password": the
        // response must not disclose which addresses hold seats.
        refuse(res, 'ENTITLEMENT_DENIED', 'Those credentials were not accepted', 401);
        return;
      }

      const token = deps.signToken({
        operatorId: lookup.seat.operatorId,
        role: lookup.seat.role,
        callsign: lookup.seat.callsign,
        accountId: lookup.account.accountId,
      });
      const entitlements = await entitlementsFor(
        store,
        lookup.seat.operatorId,
        lookup.account.accountId,
      );

      res.json({
        account: {
          accountId: lookup.account.accountId,
          name: lookup.account.name,
          planId: lookup.account.planId,
          status: lookup.account.status,
          createdAt: lookup.account.createdAt,
          expiresAt: lookup.account.expiresAt,
        },
        seat: publicSeat(lookup.seat),
        token,
        entitlements,
      });
    });
  });

  // ── GET /api/commercial/usage ── requires `apiAccess` ─────────────────────
  app.get(COMMERCIAL_ENDPOINTS.usage, (req: Request, res: Response) => {
    void guard(res, async () => {
      const claims = requireClaims(req, res, deps);
      if (!claims) return;
      const entitlements = await entitlementsFor(store, claims.operatorId, claims.accountId);
      if (!requireFeature(res, entitlements, 'apiAccess')) return;

      // A trial seat has no account, so there is no organisation usage to
      // report. That is a 403 on the feature gate above, not a zero here —
      // but the branch is kept explicit so the shape never lies.
      if (entitlements.trial || !claims.accountId) {
        res.json({ trial: true, namedSeatsUsed: 0, namedSeatsTotal: null, liveRooms: null });
        return;
      }

      const accountId = claims.accountId;
      const seatCount = deps.countAccountSeats
        ? await deps.countAccountSeats(accountId)
        : entitlements.namedSeatsUsed;
      // `entitlements.namedSeatsUsed` is the same number the resolver read
      // from the store, so the fallback is not a second opinion — it is the
      // same source, already resolved for this request.
      const roomCount = deps.countAccountRooms ? deps.countAccountRooms(accountId) : null;

      res.json({
        trial: false,
        accountId,
        planId: entitlements.planId,
        namedSeatsUsed: seatCount,
        namedSeatsTotal: entitlements.namedSeatsTotal,
        liveRooms: roomCount,
        expiresAt: entitlements.expiresAt,
      });
    });
  });

  // ── GET /api/commercial/audit ── requires `auditExport` ───────────────────
  app.get(COMMERCIAL_ENDPOINTS.audit, (req: Request, res: Response) => {
    void guard(res, async () => {
      const claims = requireClaims(req, res, deps);
      if (!claims) return;
      const entitlements = await entitlementsFor(store, claims.operatorId, claims.accountId);
      if (!requireFeature(res, entitlements, 'auditExport')) return;

      if (entitlements.trial || !claims.accountId) {
        res.json({ events: [], total: 0, returned: 0, limit: auditLimit(req), offset: auditOffset(req) });
        return;
      }

      // S1-8: the ledger is paged. It used to be returned whole, so a mature
      // organisation's export grew without bound and every request serialised
      // and mapped its entire history. Field names follow the AAR page
      // contract (server.ts GET /api/aar): `total`/`returned`/`limit`/`offset`,
      // so a client can tell "page ended" from "ledger ended".
      //
      // The ledger is the account's OWN history. It is read by account id,
      // never by operator id, so one organisation can never read another's.
      const limit = auditLimit(req);
      const offset = auditOffset(req);
      const events = await store.listLedgerEvents(claims.accountId);
      const page = events.slice(offset, offset + limit);
      res.json({
        accountId: claims.accountId,
        events: page.map((event) => ({
          id: event.id,
          at: event.at,
          kind: event.kind,
          accountId: event.accountId,
          detail: event.detail,
        })),
        total: events.length,
        returned: page.length,
        limit,
        offset,
      });
    });
  });

  // ── POST /api/commercial/billing/webhook ─────────────────────────────────
  // The provider's event. Signature-verified, then applied.
  app.post(
    COMMERCIAL_ENDPOINTS.billingWebhook,
    expressRawBody(deps.billingSecret),
    (req: Request, res: Response) => {
      void guard(res, async () => {
        // The signature covers the RAW body. A re-serialised body would
        // produce a different digest, so the raw bytes are the only thing
        // that can be verified — hence the `express.raw` capture.
        const raw = req.body as Buffer;
        const rawBody = Buffer.isBuffer(raw) ? raw : Buffer.from('');
        // An absent signature header is a verification FAILURE, not a
        // missing argument: `verifyBillingSignature` treats an empty
        // signature as a mismatch, which is the honest reading — the
        // provider did not prove it sent this body.
        const signature = qStr(req.headers['x-billing-signature']) ?? '';

        if (!deps.billingSecret) {
          // No secret configured means no provider can be trusted to write
          // to the ledger. Refuse rather than accept unsigned events.
          refuse(res, 'ENTITLEMENT_DENIED', 'Billing is not configured on this deployment', 503);
          return;
        }
        if (!verifyBillingSignature(rawBody, signature, deps.billingSecret)) {
          refuse(res, 'ENTITLEMENT_DENIED', 'The billing signature did not verify', 401);
          return;
        }

        const event = parseBillingEvent(rawBody);
        const result = await applyBillingEvent({ store, sink: billingSink }, event);
        res.json({
          applied: result.applied,
          duplicate: result.duplicate,
          accountId: result.accountId,
          planId: result.planId ?? null,
          status: result.status ?? null,
        });
      });
    },
  );
}

/**
 * The public shape of a named seat.
 *
 * NEVER includes the password hash or the salt. Those are the two fields
 * that must not leave the server, and the cleanest way to guarantee that is
 * to not have them on the object that is returned.
 */
function publicSeat(seat: CommercialSeat): Record<string, unknown> {
  return {
    operatorId: seat.operatorId,
    email: seat.email,
    displayName: seat.displayName,
    callsign: seat.callsign,
    role: seat.role,
    createdAt: seat.createdAt,
  };
}

/**
 * Capture the raw body for the webhook route.
 *
 * The webhook must verify an HMAC over the EXACT bytes the provider sent.
 * `express.json()` has already consumed the stream by the time a route
 * handler runs, so the bytes are captured with a small `express.raw()`
 * middleware mounted on this route only — the rest of the API keeps the
 * normal JSON parser and its 16kb limit.
 */
function expressRawBody(_secret: string) {
  return express.raw({ type: 'application/json', limit: '64kb' });
}
