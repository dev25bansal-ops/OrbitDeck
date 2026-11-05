/**
 * COMMERCIAL CLIENT — the web half of the commercial layer.
 *
 * ── The one behaviour that matters most here ───────────────────────────────
 * A MISSING COMMERCIAL API IS A NORMAL CONDITION, NOT AN ERROR.
 *
 * The gateway this console talks to may not have the commercial routes
 * mounted at all (an older deployment, a classroom install that never took
 * the commercial build, a dev proxy pointing at a server that predates it).
 * In that case `GET /api/commercial/entitlements` answers 404, or the fetch
 * fails outright because nothing is listening.
 *
 * Both of those resolve to the TRIAL entitlements — the same shape the
 * server's own `trialEntitlements()` produces — because a trial seat is
 * exactly what such a deployment has. A seat with no account keeps the
 * platform defaults it has always had, and a deployment without the
 * commercial layer is a deployment where every seat is a trial seat.
 *
 * Therefore: this module NEVER throws for a missing/unreachable commercial
 * API, and it NEVER surfaces an error state for one. The console keeps
 * working exactly as it did before the commercial layer existed.
 *
 * ── What is a real error ──────────────────────────────────────────────────
 * A REFUSAL. The server answers a refusal with `{ error, code }` where the
 * code is one of `ENTITLEMENT_CODES`. That is a decision about the
 * CUSTOMER's plan ("your plan does not include this"), not about the
 * network — and it must be distinguishable from "the server is down".
 * `CommercialApiError` carries both the HTTP status and the entitlement
 * code, and `describeEntitlementError()` turns either into a sentence a
 * human can read.
 *
 * ── What is never re-derived here ─────────────────────────────────────────
 * The catalogue, the limits, the feature keys and the codes all come from
 * `@shared/commercial`. This client does not hold a second copy of the
 * price list, and it does not do currency maths: USD comes from
 * `priceUsdYear`, which the shared contract already computed.
 */
import {
  COMMERCIAL_ENDPOINTS,
  DEFAULT_PLAN_ID,
  ENTITLEMENT_CODES,
  PLANS,
  TRAINING_SKU,
  TRIAL_LIMITS,
  USD_PLANNING_RATE_INR,
  getPlan,
  type AccountStatus,
  type EntitlementCode,
  type EntitlementSet,
  type PlanDefinition,
  type PlanId,
} from '@shared/commercial';
import { clearApiToken, getApiToken } from './apiAuth';
import { deadlineSignal } from './httpDeadline';

/** Deadline on every commercial call — same house pattern as the other services. */
const COMMERCIAL_TIMEOUT_MS = 10_000;

/**
 * A refusal (or a transport failure) from the commercial API.
 *
 * `code` is the entitlement code when the server supplied one — that is the
 * "your plan lacks this" signal. `status` is the HTTP status; `status === 0`
 * means the request never produced a response (network down, server not
 * listening), which is the "the network is down" signal.
 */
export class CommercialApiError extends Error {
  /** The entitlement code, when the server refused with one. */
  readonly code: EntitlementCode | null;
  /** HTTP status, or 0 when no response was produced. */
  readonly status: number;
  /** The server's own message, verbatim, when it sent one. */
  readonly serverMessage: string | null;

  constructor(
    message: string,
    options: {
      status?: number;
      code?: EntitlementCode | null;
      serverMessage?: string | null;
    } = {},
  ) {
    super(message);
    this.name = 'CommercialApiError';
    this.status = options.status ?? 0;
    this.code = options.code ?? null;
    this.serverMessage = options.serverMessage ?? null;
  }
}

/** Is this string one of the shared entitlement codes? */
export function isEntitlementCode(value: unknown): value is EntitlementCode {
  return typeof value === 'string' && (ENTITLEMENT_CODES as readonly string[]).includes(value);
}

/**
 * One human sentence per entitlement code.
 *
 * Kept next to the error class rather than in a UI component so the wording
 * is the same wherever a refusal is surfaced.
 */
const CODE_MESSAGES: Record<EntitlementCode, string> = {
  ENTITLEMENT_DENIED: 'Your plan does not allow this action.',
  PLAN_LIMIT_ROOMS: 'Your plan has reached its live-room limit.',
  PLAN_LIMIT_SEATS: 'Your plan has reached its named-seat limit.',
  PLAN_LIMIT_TRAINEES: 'Your plan has reached its trainee limit for this room.',
  PLAN_FEATURE_REQUIRED: 'This capability is not part of your plan.',
  PLAN_INACTIVE: 'This subscription is not active.',
  ACCOUNT_REQUIRED: 'This action needs an organisation account.',
};

/**
 * Turn an error into something a person can read.
 *
 * Preference order: the SERVER's message (it knows the specifics), then the
 * sentence for the entitlement code, then a sentence derived from the
 * transport state.
 */
export function describeEntitlementError(err: unknown): string {
  if (err instanceof CommercialApiError) {
    if (err.serverMessage) return err.serverMessage;
    if (err.code) return CODE_MESSAGES[err.code];
    if (err.status > 0) return `The commercial service refused the request (HTTP ${err.status}).`;
    return 'The commercial service is unreachable.';
  }
  if (err instanceof Error && err.message) return err.message;
  return 'Something went wrong.';
}

// ─── The trial fallback ─────────────────────────────────────────────────────

/**
 * The entitlements of a seat with NO account.
 *
 * Mirrors the server's `trialEntitlements()` exactly: the default plan is
 * the plan in force, the `trial` flag is what says "this is not an
 * account", and the limits are the platform defaults — NOT the default
 * plan's limits, which would cap named seats at 2 and hide org history
 * after 30 days. A trial seat must never be worse off than it was before
 * the commercial layer existed.
 */
export function trialEntitlements(): EntitlementSet {
  const plan = getPlan(DEFAULT_PLAN_ID)!;
  return {
    planId: DEFAULT_PLAN_ID,
    planName: plan.name,
    status: 'trial',
    trial: true,
    limits: { ...TRIAL_LIMITS },
    features: [...plan.features],
    namedSeatsUsed: 0,
    namedSeatsTotal: null,
    expiresAt: null,
    named: false,
  };
}

// ─── The cached current-entitlement accessor ────────────────────────────────

/** The last resolved entitlement set, or null when nothing has been fetched yet. */
let cachedEntitlements: EntitlementSet | null = null;

/**
 * The last refusal seen on the entitlements path, kept so a caller can tell
 * "your plan lacks this" from "the network is down" even though the fetch
 * itself degrades rather than throwing.
 */
let lastEntitlementError: CommercialApiError | null = null;

type EntitlementListener = (entitlements: EntitlementSet) => void;
const entitlementListeners = new Set<EntitlementListener>();

/**
 * The current entitlement set, from cache.
 *
 * Synchronous by design: it is a cache read, and a header badge must not
 * wait on the network to render. Before the first fetch it answers with the
 * trial entitlements, which is the honest answer for a seat that has not yet
 * been told otherwise.
 */
export function getCurrentEntitlements(): EntitlementSet {
  return cachedEntitlements ?? trialEntitlements();
}

/** The last refusal seen while resolving entitlements (null if there was none). */
export function getLastEntitlementError(): CommercialApiError | null {
  return lastEntitlementError;
}

/**
 * Subscribe to entitlement changes. Returns an unsubscribe function.
 *
 * The listener is called with the resolved set on every successful refresh.
 * A listener that throws is logged and skipped — one bad subscriber must
 * not stop the others, and it must not fail the refresh.
 */
export function subscribeEntitlements(cb: EntitlementListener): () => void {
  entitlementListeners.add(cb);
  return () => {
    entitlementListeners.delete(cb);
  };
}

/** Drop the cached entitlement set (sign-out, or a test that needs a clean slate). */
export function resetEntitlementsCache(): void {
  cachedEntitlements = null;
  lastEntitlementError = null;
}

// ─── Transport helpers ──────────────────────────────────────────────────────

/** The body of a refusal: `{ error, code }`, both optional. */
interface RefusalBody {
  error?: unknown;
  code?: unknown;
}

async function readRefusal(res: Response): Promise<RefusalBody> {
  const body = (await res.json().catch(() => ({}))) as RefusalBody;
  return body ?? {};
}

function serverMessageOf(body: RefusalBody): string | null {
  return typeof body.error === 'string' && body.error.length > 0 ? body.error : null;
}

/**
 * Turn a non-OK response into a `CommercialApiError` that carries the
 * entitlement code when the server supplied one.
 */
function refusalError(res: Response, body: RefusalBody): CommercialApiError {
  const code = isEntitlementCode(body.code) ? body.code : null;
  const serverMessage = serverMessageOf(body);
  return new CommercialApiError(serverMessage ?? `Commercial request failed (HTTP ${res.status}).`, {
    status: res.status,
    code,
    serverMessage,
  });
}

// ─── Plans (public, no authentication) ──────────────────────────────────────

export interface CommercialPlansResponse {
  plans: PlanDefinition[];
  training: typeof TRAINING_SKU;
  usdPlanningRateInr: number;
}

/**
 * The public price list.
 *
 * PUBLIC: no authentication, because it is the pricing page's data. If the
 * commercial API is not mounted, this resolves with the shared catalogue —
 * the catalogue is public information by construction and the client is
 * explicitly allowed to hold it, so a deployment without the commercial
 * routes still shows the correct price list.
 */
export async function fetchPlans(): Promise<CommercialPlansResponse> {
  const local: CommercialPlansResponse = {
    plans: [...PLANS],
    training: TRAINING_SKU,
    usdPlanningRateInr: USD_PLANNING_RATE_INR,
  };
  try {
    const res = await fetch(COMMERCIAL_ENDPOINTS.plans, { signal: deadlineSignal(COMMERCIAL_TIMEOUT_MS) });
    if (!res.ok) {
      console.warn(
        `[commercialService] Price list request failed (HTTP ${res.status}); using the shared catalogue.`,
      );
      return local;
    }
    const data = (await res.json().catch(() => null)) as {
      plans?: PlanDefinition[];
      training?: typeof TRAINING_SKU;
      usdPlanningRateInr?: number;
    } | null;
    if (!data || !Array.isArray(data.plans)) {
      console.warn('[commercialService] Price list response was not usable; using the shared catalogue.');
      return local;
    }
    return {
      plans: data.plans,
      training: data.training ?? TRAINING_SKU,
      usdPlanningRateInr:
        typeof data.usdPlanningRateInr === 'number' && Number.isFinite(data.usdPlanningRateInr)
          ? data.usdPlanningRateInr
          : USD_PLANNING_RATE_INR,
    };
  } catch (err) {
    console.warn(
      `[commercialService] Price list request failed (${err instanceof Error ? err.message : String(err)}); using the shared catalogue.`,
    );
    return local;
  }
}

// ─── Entitlements (authenticated, degrading) ────────────────────────────────

function isEntitlementSet(value: unknown): value is EntitlementSet {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<EntitlementSet>;
  return (
    typeof candidate.planId === 'string' &&
    typeof candidate.planName === 'string' &&
    typeof candidate.trial === 'boolean' &&
    Array.isArray(candidate.features)
  );
}

/**
 * The signed-in seat's resolved entitlements.
 *
 * DEGRADES, NEVER THROWS. A 404 (commercial API absent), a 401 (no session
 * token), a 5xx, a malformed body, a failed fetch and a missing token all
 * resolve to the trial entitlements. A refusal that carries an entitlement
 * code is recorded in `getLastEntitlementError()` and also degrades — the
 * entitlements endpoint has no "your plan lacks this" case of its own, and
 * a caller that needs to know can read the recorded refusal.
 */
export async function fetchEntitlements(): Promise<EntitlementSet> {
  const token = await getApiToken();
  if (!token) {
    console.warn('[commercialService] No session token; resolving trial entitlements.');
    lastEntitlementError = null;
    return trialEntitlements();
  }

  let res: Response;
  try {
    res = await fetch(COMMERCIAL_ENDPOINTS.entitlements, {
      headers: { Authorization: `Bearer ${token}` },
      signal: deadlineSignal(COMMERCIAL_TIMEOUT_MS),
    });
  } catch (err) {
    console.warn(
      `[commercialService] Entitlements request failed (${err instanceof Error ? err.message : String(err)}); resolving trial entitlements.`,
    );
    lastEntitlementError = new CommercialApiError(
      err instanceof Error ? err.message : String(err),
      { status: 0 },
    );
    return trialEntitlements();
  }

  if (res.status === 404) {
    console.warn('[commercialService] Commercial API not mounted; resolving trial entitlements.');
    lastEntitlementError = null;
    return trialEntitlements();
  }
  if (res.status === 401) {
    // The cached token was rejected — drop it so the next call mints a fresh
    // one, exactly as the other services do on a 401.
    clearApiToken();
    console.warn('[commercialService] Entitlements request was not authenticated; resolving trial entitlements.');
    lastEntitlementError = null;
    return trialEntitlements();
  }
  if (!res.ok) {
    const body = await readRefusal(res);
    const code = isEntitlementCode(body.code) ? body.code : null;
    const serverMessage = serverMessageOf(body);
    console.warn(
      `[commercialService] Entitlements request failed (HTTP ${res.status}${code ? ` ${code}` : ''}); resolving trial entitlements.`,
    );
    lastEntitlementError = new CommercialApiError(
      serverMessage ?? `Entitlements request failed (HTTP ${res.status}).`,
      { status: res.status, code, serverMessage },
    );
    return trialEntitlements();
  }

  const data = (await res.json().catch(() => null)) as EntitlementSet | null;
  if (!isEntitlementSet(data)) {
    console.warn('[commercialService] Entitlements response was not usable; resolving trial entitlements.');
    lastEntitlementError = null;
    return trialEntitlements();
  }
  lastEntitlementError = null;
  return data;
}

/**
 * Re-resolve the entitlements, update the cache and notify subscribers.
 *
 * Never rejects: a missing commercial API resolves to the trial entitlements
 * and the subscribers are told so, because a badge that says "Trial" is a
 * correct thing to show, not an error to display.
 */
export async function refreshEntitlements(): Promise<EntitlementSet> {
  const next = await fetchEntitlements();
  cachedEntitlements = next;
  for (const listener of entitlementListeners) {
    try {
      listener(next);
    } catch (err) {
      console.error('[commercialService] entitlement listener threw', err);
    }
  }
  return next;
}

// ─── Account + session ──────────────────────────────────────────────────────

export interface CreateAccountInput {
  name: string;
  email: string;
  password: string;
  displayName?: string;
  callsign?: string;
}

export interface CommercialAccountView {
  accountId: string;
  name: string;
  planId: PlanId;
  status: AccountStatus | 'trial';
  createdAt: string;
  expiresAt: string | null;
}

export interface CommercialSeatView {
  operatorId: string;
  email: string;
  displayName?: string;
  callsign?: string;
  role: string;
  createdAt: string;
}

export interface CommercialSessionResult {
  account: CommercialAccountView;
  seat: CommercialSeatView;
  token: string;
  entitlements: EntitlementSet;
}

/** The refusal a failed sign-up / sign-in produced. */
async function sessionRefusal(res: Response): Promise<CommercialApiError> {
  const body = await readRefusal(res);
  return refusalError(res, body);
}

/**
 * Create an organisation and its first named seat.
 *
 * Unlike the entitlements read, this DOES surface its failures: a caller
 * asked for an account, and silently handing back trial entitlements would
 * be a lie. 400 (malformed) / 401 (bad credentials) / 403 (refusal) are
 * reported as a `CommercialApiError`.
 */
export async function createAccount(input: CreateAccountInput): Promise<CommercialSessionResult> {
  let res: Response;
  try {
    res = await fetch(COMMERCIAL_ENDPOINTS.createAccount, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      signal: deadlineSignal(COMMERCIAL_TIMEOUT_MS),
    });
  } catch (err) {
    throw new CommercialApiError(
      err instanceof Error ? err.message : String(err),
      { status: 0 },
    );
  }
  if (!res.ok) throw await sessionRefusal(res);
  const data = (await res.json().catch(() => null)) as CommercialSessionResult | null;
  if (!data || typeof data.token !== 'string' || !data.entitlements) {
    throw new CommercialApiError('The account response was not usable.', { status: res.status });
  }
  return data;
}

/**
 * Sign a named seat in. Same body shape as `createAccount`'s response.
 */
export async function createSession(credentials: {
  email: string;
  password: string;
}): Promise<CommercialSessionResult> {
  let res: Response;
  try {
    res = await fetch(COMMERCIAL_ENDPOINTS.session, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(credentials),
      signal: deadlineSignal(COMMERCIAL_TIMEOUT_MS),
    });
  } catch (err) {
    throw new CommercialApiError(
      err instanceof Error ? err.message : String(err),
      { status: 0 },
    );
  }
  if (!res.ok) throw await sessionRefusal(res);
  const data = (await res.json().catch(() => null)) as CommercialSessionResult | null;
  if (!data || typeof data.token !== 'string' || !data.entitlements) {
    throw new CommercialApiError('The sign-in response was not usable.', { status: res.status });
  }
  return data;
}

// ─── Feature-gated surfaces (these DO refuse, and the refusal is meaningful) ─

export interface CommercialUsage {
  trial: boolean;
  accountId?: string;
  planId?: PlanId;
  namedSeatsUsed: number;
  namedSeatsTotal: number | null;
  liveRooms: number;
  expiresAt: string | null;
}

export interface CommercialAuditEvent {
  id: string;
  at: string;
  kind: string;
  accountId: string | null;
  detail: string;
}

export interface CommercialAudit {
  accountId?: string;
  events: CommercialAuditEvent[];
}

/**
 * gatedFetch 401 retry (P2 residual).
 *
 * The old gatedFetch threw a refusalError on ANY !res.ok, so a 401 (stale or
 * rejected cached token) was surfaced as a CommercialApiError with status 401
 * — indistinguishable from a plan refusal in the UI. A 401 is not a plan
 * decision; it is the credential. Retry once with a freshly minted token
 * (clearApiToken + getApiToken), the house pattern the other services use on
 * a 401. Only a SECOND failure is surfaced, and it is surfaced as the refusal
 * it is. A non-401 refusal is never retried — a plan decision is final.
 */
async function gatedFetch(path: string): Promise<Response> {
  const token = await getApiToken();
  if (!token) {
    throw new CommercialApiError('Not signed in — the session token could not be minted.', { status: 0 });
  }
  const doFetch = (bearer: string) =>
    fetch(path, {
      headers: { Authorization: `Bearer ${bearer}` },
      signal: deadlineSignal(COMMERCIAL_TIMEOUT_MS),
    });
  let res = await doFetch(token);
  if (res.status === 401) {
    // Drop the rejected credential and re-mint exactly once.
    clearApiToken();
    const fresh = await getApiToken();
    if (fresh && fresh !== token) {
      res = await doFetch(fresh);
    }
  }
  if (!res.ok) throw refusalError(res, await readRefusal(res));
  return res;
}

/**
 * The organisation's usage summary. Requires the `apiAccess` feature — a
 * refusal here is a PLAN decision, so it throws a `CommercialApiError`
 * carrying the entitlement code.
 */
export async function fetchUsage(): Promise<CommercialUsage> {
  const res = await gatedFetch(COMMERCIAL_ENDPOINTS.usage);
  const data = (await res.json().catch(() => null)) as CommercialUsage | null;
  if (!data) throw new CommercialApiError('The usage response was not usable.', { status: res.status });
  return data;
}

/**
 * The organisation-wide after-action audit export. Requires the
 * `auditExport` feature.
 */
export async function fetchAudit(): Promise<CommercialAudit> {
  const res = await gatedFetch(COMMERCIAL_ENDPOINTS.audit);
  const data = (await res.json().catch(() => null)) as CommercialAudit | null;
  if (!data || !Array.isArray(data.events)) {
    throw new CommercialApiError('The audit response was not usable.', { status: res.status });
  }
  return data;
}
