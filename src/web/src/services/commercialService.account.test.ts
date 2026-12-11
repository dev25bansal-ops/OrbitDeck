/**
 * The commercial ACCOUNT block — dormant, credential-bearing, pinned on purpose.
 *
 * WHY THIS FILE EXISTS
 * ────────────────────
 * `createAccount`, `createSession`, `gatedFetch`, `fetchUsage` and `fetchAudit`
 * in `commercialService.ts` have ZERO production importers today (only the
 * entitlements/plans surface is wired into the console). They are shipped code
 * that handles passwords and session tokens, including the 401-retry-once
 * credential logic in `gatedFetch`. A parent delete-or-wire decision on this
 * block is queued; until it lands, these tests pin the code AS IT STANDS so it
 * cannot rot silently — a wire-up later inherits verified request shapes, and
 * a delete later removes tested code rather than unknown code.
 *
 * WHAT THIS PINS (against the real production module, `vi.mock('./apiAuth')`
 * only — the `tests/unit/aarPersist.test.ts` hoisted-mutable-token style,
 * adapted because `commercialService` has no fetchImpl seam and overrides are
 * out of scope here; the global fetch is stubbed per test and every call's
 * url/init is captured and asserted):
 *
 *   • `createAccount` — POST shape (url, JSON content type, full input body
 *     incl. password), success passthrough, refusal mapping (status + code +
 *     server message), unusable-success-body refusal, transport failure →
 *     `CommercialApiError` status 0.
 *   • `createSession` — same contract on the session endpoint.
 *   • `gatedFetch` (via `fetchUsage`/`fetchAudit`) — `Authorization: Bearer`
 *     on every attempt; 401 → `clearApiToken()` → re-mint → retry ONCE with
 *     the fresh token; a second 401 surfaces the refusal (no infinite retry);
 *     a re-mint that returns the SAME token or null does not retry; a
 *     non-401 refusal is never retried and carries its entitlement code; no
 *     token at all fails before any fetch is sent.
 *   • `fetchUsage` / `fetchAudit` happy paths and their unusable-body refusals.
 *
 * The password appears ONLY in the request body assertions on purpose: that is
 * the one place it may appear. Nothing here logs, snapshots or echoes it
 * anywhere else.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Hoisted mutable-token mock (the aarPersist pattern): `vi.mock` is hoisted
// above the imports, so the factory closes over this `let` only, and each
// test assigns the token outcome before invoking the code under test.
let mockToken: string | null = 'test-token';
let mockClearCalls = 0;
vi.mock('./apiAuth', () => ({
  getApiToken: async () => mockToken,
  clearApiToken: () => {
    mockClearCalls++;
  },
}));

import {
  CommercialApiError,
  createAccount,
  createSession,
  fetchAudit,
  fetchUsage,
  trialEntitlements,
  type CommercialSessionResult,
  type CreateAccountInput,
} from './commercialService';
import { COMMERCIAL_ENDPOINTS } from '@shared/commercial';

interface CapturedCall {
  url: string;
  init: RequestInit | undefined;
}

/** Stub the global fetch, recording every call's url/init for shape assertions. */
function stubFetchSequence(respond: (callIndex: number) => Response | Promise<Response>): CapturedCall[] {
  const calls: CapturedCall[] = [];
  const mock = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    calls.push({ url: String(url), init });
    return respond(calls.length - 1);
  };
  vi.stubGlobal('fetch', mock);
  return calls;
}

/** A JSON response the way the server sends one. */
function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * A session-result body satisfying the client's usability gate
 * (`typeof token === 'string'` and a truthy `entitlements`).
 */
function sessionBody(token = 'session-token-1'): CommercialSessionResult {
  return {
    account: {
      accountId: 'acct-1',
      name: 'Orbit Works Ltd',
      planId: 'community',
      status: 'trial',
      createdAt: '2026-12-10T00:00:00Z',
      expiresAt: null,
    },
    seat: {
      operatorId: 'op-1',
      email: 'operator@example.test',
      role: 'admin',
      createdAt: '2026-12-10T00:00:00Z',
    },
    token,
    entitlements: trialEntitlements(),
  };
}

const ACCOUNT_INPUT: CreateAccountInput = {
  name: 'Orbit Works Ltd',
  email: 'operator@example.test',
  password: 'correct-horse-battery-staple',
  displayName: 'Test Operator',
  callsign: 'OD-OPS-1',
};

beforeEach(() => {
  mockToken = 'test-token';
  mockClearCalls = 0;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('createAccount — the sign-up POST and its refusal mapping', () => {
  it('POSTs the full input as JSON to the account endpoint and returns the session result', async () => {
    const body = sessionBody();
    const calls = stubFetchSequence(() => jsonResponse(201, body));

    const result = await createAccount(ACCOUNT_INPUT);

    expect(result).toEqual(body);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(COMMERCIAL_ENDPOINTS.createAccount);
    expect(calls[0].url).toBe('/api/commercial/account');
    expect(calls[0].init?.method).toBe('POST');
    expect(calls[0].init?.headers).toEqual({ 'Content-Type': 'application/json' });
    // The password rides in the JSON body — the one place it may appear.
    expect(JSON.parse(String(calls[0].init?.body))).toEqual(ACCOUNT_INPUT);
    // A fresh deadline signal per attempt, never a reused one.
    expect(calls[0].init?.signal).toBeInstanceOf(AbortSignal);
    // Sign-up is pre-authentication: no bearer token is sent.
    expect(JSON.stringify(calls[0].init?.headers)).not.toContain('Authorization');
  });

  it('maps a refusal to a CommercialApiError carrying status, code and the server message', async () => {
    stubFetchSequence(() =>
      jsonResponse(403, { error: 'This account already exists.', code: 'ENTITLEMENT_DENIED' }),
    );

    const err = await createAccount(ACCOUNT_INPUT).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(CommercialApiError);
    const refusal = err as CommercialApiError;
    expect(refusal.status).toBe(403);
    expect(refusal.code).toBe('ENTITLEMENT_DENIED');
    expect(refusal.serverMessage).toBe('This account already exists.');
    expect(refusal.message).toBe('This account already exists.');
  });

  it('falls back to a status-derived message when the refusal carries no server message', async () => {
    stubFetchSequence(() => jsonResponse(400, {}));

    const err = await createAccount(ACCOUNT_INPUT).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(CommercialApiError);
    const refusal = err as CommercialApiError;
    expect(refusal.status).toBe(400);
    expect(refusal.code).toBeNull();
    expect(refusal.serverMessage).toBeNull();
    expect(refusal.message).toBe('Commercial request failed (HTTP 400).');
  });

  it('refuses a 2xx whose body is not a usable session result', async () => {
    stubFetchSequence(() => jsonResponse(200, { account: { accountId: 'acct-1' } }));

    const err = await createAccount(ACCOUNT_INPUT).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(CommercialApiError);
    const refusal = err as CommercialApiError;
    expect(refusal.message).toBe('The account response was not usable.');
    expect(refusal.status).toBe(200);
  });

  it('refuses a 2xx whose token is not a string, even with entitlements present', async () => {
    stubFetchSequence(() => jsonResponse(200, { ...sessionBody(), token: 42 }));

    const err = await createAccount(ACCOUNT_INPUT).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(CommercialApiError);
    expect((err as CommercialApiError).message).toBe('The account response was not usable.');
  });

  it('maps a transport failure to a status-0 CommercialApiError', async () => {
    stubFetchSequence(() => {
      throw new Error('Failed to fetch');
    });

    const err = await createAccount(ACCOUNT_INPUT).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(CommercialApiError);
    const refusal = err as CommercialApiError;
    expect(refusal.status).toBe(0);
    expect(refusal.code).toBeNull();
    expect(refusal.message).toBe('Failed to fetch');
    // The transport error must not echo the request body (and its password).
    expect(refusal.message).not.toContain(ACCOUNT_INPUT.password);
  });
});

describe('createSession — the sign-in POST and its refusal semantics', () => {
  const credentials = { email: 'operator@example.test', password: 'correct-horse-battery-staple' };

  it('POSTs the credentials as JSON to the session endpoint and returns the session result', async () => {
    const body = sessionBody('session-token-2');
    const calls = stubFetchSequence(() => jsonResponse(200, body));

    const result = await createSession(credentials);

    expect(result).toEqual(body);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(COMMERCIAL_ENDPOINTS.session);
    expect(calls[0].url).toBe('/api/commercial/session');
    expect(calls[0].init?.method).toBe('POST');
    expect(calls[0].init?.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(String(calls[0].init?.body))).toEqual(credentials);
    expect(calls[0].init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('surfaces a bad-credentials refusal (401) instead of degrading', async () => {
    stubFetchSequence(() => jsonResponse(401, { error: 'Invalid email or password.' }));

    const err = await createSession(credentials).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(CommercialApiError);
    const refusal = err as CommercialApiError;
    expect(refusal.status).toBe(401);
    expect(refusal.code).toBeNull();
    expect(refusal.serverMessage).toBe('Invalid email or password.');
  });

  it('refuses a 2xx whose body is not a usable session result', async () => {
    stubFetchSequence(() => jsonResponse(200, { token: 'tok-only' }));

    const err = await createSession(credentials).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(CommercialApiError);
    const refusal = err as CommercialApiError;
    expect(refusal.message).toBe('The sign-in response was not usable.');
    expect(refusal.status).toBe(200);
  });

  it('maps a transport failure to a status-0 CommercialApiError without echoing the password', async () => {
    stubFetchSequence(() => {
      throw new Error('Network request failed');
    });

    const err = await createSession(credentials).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(CommercialApiError);
    const refusal = err as CommercialApiError;
    expect(refusal.status).toBe(0);
    expect(refusal.message).toBe('Network request failed');
    expect(refusal.message).not.toContain(credentials.password);
  });
});

describe('gatedFetch via fetchUsage — the bearer header and the 401 retry-once', () => {
  const USAGE_BODY = {
    trial: false,
    accountId: 'acct-1',
    planId: 'team',
    namedSeatsUsed: 2,
    namedSeatsTotal: 5,
    liveRooms: 1,
    expiresAt: null,
  };

  it('sends the bearer token and returns the parsed usage on a clean 200', async () => {
    const calls = stubFetchSequence(() => jsonResponse(200, USAGE_BODY));

    const usage = await fetchUsage();

    expect(usage).toEqual(USAGE_BODY);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(COMMERCIAL_ENDPOINTS.usage);
    expect(calls[0].url).toBe('/api/commercial/usage');
    expect(calls[0].init?.headers).toEqual({ Authorization: 'Bearer test-token' });
    expect(calls[0].init?.signal).toBeInstanceOf(AbortSignal);
    expect(mockClearCalls).toBe(0);
  });

  it('on a 401 clears the token, re-mints, and retries exactly once with the fresh bearer', async () => {
    // First mint: the stale cached token. The module-level mock reads
    // `mockToken`, so flipping it while the first fetch is in flight makes
    // the post-clear re-mint return the NEW token the retry must carry.
    mockToken = 'stale-token';
    const calls = stubFetchSequence((i) =>
      i === 0 ? jsonResponse(401, { error: 'unauthenticated' }) : jsonResponse(200, USAGE_BODY),
    );
    const resultPromise = fetchUsage();
    mockToken = 'fresh-token';
    const usage = await resultPromise;

    expect(usage).toEqual(USAGE_BODY);
    expect(calls).toHaveLength(2);
    expect(calls[0].init?.headers).toEqual({ Authorization: 'Bearer stale-token' });
    expect(calls[1].url).toBe(COMMERCIAL_ENDPOINTS.usage);
    expect(calls[1].init?.headers).toEqual({ Authorization: 'Bearer fresh-token' });
    // Each attempt mints its own deadline signal.
    expect(calls[0].init?.signal).not.toBe(calls[1].init?.signal);
    expect(mockClearCalls).toBe(1);
  });

  it('on a second 401 surfaces the refusal after exactly one retry — no infinite retry', async () => {
    mockToken = 'stale-token';
    const calls = stubFetchSequence(() => jsonResponse(401, { error: 'unauthenticated' }));
    const promise = fetchUsage();
    mockToken = 'fresh-token';

    const err = await promise.catch((e: unknown) => e);

    expect(err).toBeInstanceOf(CommercialApiError);
    const refusal = err as CommercialApiError;
    expect(refusal.status).toBe(401);
    expect(refusal.serverMessage).toBe('unauthenticated');
    // One retry, never more: two fetches total, one clear.
    expect(calls).toHaveLength(2);
    expect(mockClearCalls).toBe(1);
  });

  it('does not retry when the re-mint returns the SAME token that was just rejected', async () => {
    // mockToken stays 'test-token'; the 401 reject and the re-mint return the
    // identical string, so gatedFetch must NOT burn a second request on a
    // credential it already knows the server refused.
    const calls = stubFetchSequence(() => jsonResponse(401, { error: 'unauthenticated' }));

    const err = await fetchUsage().catch((e: unknown) => e);

    expect(err).toBeInstanceOf(CommercialApiError);
    expect((err as CommercialApiError).status).toBe(401);
    expect(calls).toHaveLength(1);
    expect(mockClearCalls).toBe(1);
  });

  it('does not retry when the re-mint returns no token at all', async () => {
    mockToken = 'stale-token';
    const calls = stubFetchSequence(() => jsonResponse(401, { error: 'unauthenticated' }));
    const promise = fetchUsage();
    mockToken = null;

    const err = await promise.catch((e: unknown) => e);

    expect(err).toBeInstanceOf(CommercialApiError);
    expect((err as CommercialApiError).status).toBe(401);
    expect(calls).toHaveLength(1);
    expect(mockClearCalls).toBe(1);
  });

  it('never retries a non-401 refusal and carries its entitlement code', async () => {
    const calls = stubFetchSequence(() =>
      jsonResponse(403, { error: 'API access is not included in your plan.', code: 'PLAN_FEATURE_REQUIRED' }),
    );

    const err = await fetchUsage().catch((e: unknown) => e);

    expect(err).toBeInstanceOf(CommercialApiError);
    const refusal = err as CommercialApiError;
    expect(refusal.status).toBe(403);
    expect(refusal.code).toBe('PLAN_FEATURE_REQUIRED');
    expect(refusal.serverMessage).toBe('API access is not included in your plan.');
    // A plan decision is final: exactly one fetch, no token clearing.
    expect(calls).toHaveLength(1);
    expect(mockClearCalls).toBe(0);
  });

  it('fails before any fetch when no session token can be minted', async () => {
    mockToken = null;
    const calls = stubFetchSequence(() => jsonResponse(200, USAGE_BODY));

    const err = await fetchUsage().catch((e: unknown) => e);

    expect(err).toBeInstanceOf(CommercialApiError);
    const refusal = err as CommercialApiError;
    expect(refusal.status).toBe(0);
    expect(refusal.message).toBe('Not signed in — the session token could not be minted.');
    // Never an anonymous gated request.
    expect(calls).toHaveLength(0);
  });

  it('refuses a 200 whose body is not usable JSON', async () => {
    stubFetchSequence(() => new Response('not json', { status: 200 }));

    const err = await fetchUsage().catch((e: unknown) => e);

    expect(err).toBeInstanceOf(CommercialApiError);
    const refusal = err as CommercialApiError;
    expect(refusal.message).toBe('The usage response was not usable.');
    expect(refusal.status).toBe(200);
  });
});

describe('fetchAudit — the gated audit export', () => {
  const AUDIT_BODY = {
    accountId: 'acct-1',
    events: [
      { id: 'evt-1', at: '2026-12-10T00:00:00Z', kind: 'session.created', accountId: 'acct-1', detail: 'seat signed in' },
      { id: 'evt-2', at: '2026-12-10T01:00:00Z', kind: 'plan.refused', accountId: null, detail: 'apiAccess required' },
    ],
  };

  it('sends the bearer token to the audit endpoint and returns the events', async () => {
    const calls = stubFetchSequence(() => jsonResponse(200, AUDIT_BODY));

    const audit = await fetchAudit();

    expect(audit).toEqual(AUDIT_BODY);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(COMMERCIAL_ENDPOINTS.audit);
    expect(calls[0].url).toBe('/api/commercial/audit');
    expect(calls[0].init?.headers).toEqual({ Authorization: 'Bearer test-token' });
  });

  it('refuses a 200 whose events are not an array', async () => {
    stubFetchSequence(() => jsonResponse(200, { accountId: 'acct-1', events: 'nope' }));

    const err = await fetchAudit().catch((e: unknown) => e);

    expect(err).toBeInstanceOf(CommercialApiError);
    const refusal = err as CommercialApiError;
    expect(refusal.message).toBe('The audit response was not usable.');
    expect(refusal.status).toBe(200);
  });

  it('refuses a 200 with no events field at all', async () => {
    stubFetchSequence(() => jsonResponse(200, { accountId: 'acct-1' }));

    const err = await fetchAudit().catch((e: unknown) => e);

    expect(err).toBeInstanceOf(CommercialApiError);
    expect((err as CommercialApiError).message).toBe('The audit response was not usable.');
  });

  it('surfaces a plan refusal with its entitlement code and never retries', async () => {
    const calls = stubFetchSequence(() =>
      jsonResponse(403, { error: 'Audit export is not included in your plan.', code: 'PLAN_FEATURE_REQUIRED' }),
    );

    const err = await fetchAudit().catch((e: unknown) => e);

    expect(err).toBeInstanceOf(CommercialApiError);
    const refusal = err as CommercialApiError;
    expect(refusal.status).toBe(403);
    expect(refusal.code).toBe('PLAN_FEATURE_REQUIRED');
    expect(calls).toHaveLength(1);
    expect(mockClearCalls).toBe(0);
  });

  it('retries once on a 401 with a freshly minted token, exactly like usage', async () => {
    mockToken = 'stale-token';
    const calls = stubFetchSequence((i) =>
      i === 0 ? jsonResponse(401, { error: 'unauthenticated' }) : jsonResponse(200, AUDIT_BODY),
    );
    const promise = fetchAudit();
    mockToken = 'fresh-token';

    const audit = await promise;

    expect(audit).toEqual(AUDIT_BODY);
    expect(calls).toHaveLength(2);
    expect(calls[0].init?.headers).toEqual({ Authorization: 'Bearer stale-token' });
    expect(calls[1].init?.headers).toEqual({ Authorization: 'Bearer fresh-token' });
    expect(mockClearCalls).toBe(1);
  });
});
