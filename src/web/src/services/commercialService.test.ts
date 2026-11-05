/**
 * The commercial client — the degrade that must never become an error.
 *
 * WHAT THIS PINS
 * ──────────────
 * A MISSING COMMERCIAL API IS A NORMAL CONDITION. The gateway this console
 * talks to may not have the commercial routes mounted at all (an older
 * deployment, a classroom install that predates the commercial build, a dev
 * proxy pointing at a server without it). In that case:
 *
 *   • `GET /api/commercial/entitlements` answers 404, OR
 *   • the fetch fails outright because nothing is listening, OR
 *   • there is no session token to send.
 *
 * All three resolve to the TRIAL entitlements — the same shape the server's
 * own `trialEntitlements()` produces — and NONE of them throws. A seat with
 * no account keeps the platform defaults it has always had, and a deployment
 * without the commercial layer is a deployment where every seat is a trial
 * seat. The console keeps working exactly as it did before the commercial
 * layer existed.
 *
 * The shape asserted here is the SERVER's shape, field for field:
 *   { planId: 'community', planName: 'Community', status: 'trial', trial: true,
 *     limits: TRIAL_LIMITS, features: [baseline], namedSeatsUsed: 0,
 *     namedSeatsTotal: null, expiresAt: null, named: false }
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BASELINE_FEATURES,
  DEFAULT_PLAN_ID,
  PLANS,
  TRIAL_LIMITS,
  getPlan,
} from '@shared/commercial';
import {
  CommercialApiError,
  describeEntitlementError,
  fetchEntitlements,
  fetchPlans,
  getCurrentEntitlements,
  getLastEntitlementError,
  refreshEntitlements,
  resetEntitlementsCache,
  subscribeEntitlements,
  trialEntitlements,
} from './commercialService';

vi.mock('./apiAuth', () => ({
  getApiToken: vi.fn().mockResolvedValue('test-token'),
  clearApiToken: vi.fn(),
}));

import { clearApiToken, getApiToken } from './apiAuth';

/** A fetch stub that answers with the given status/body for every request. */
function stubFetch(status: number, body: unknown): ReturnType<typeof vi.fn> {
  const mock = vi.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  })) as unknown as ReturnType<typeof vi.fn>;
  vi.stubGlobal('fetch', mock);
  return mock;
}

beforeEach(() => {
  resetEntitlementsCache();
  vi.mocked(getApiToken).mockReset().mockResolvedValue('test-token');
  vi.mocked(clearApiToken).mockClear();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The trial shape, asserted field for field. */
function expectTrialShape(entitlements: ReturnType<typeof trialEntitlements>): void {
  expect(entitlements.planId).toBe(DEFAULT_PLAN_ID);
  expect(entitlements.planName).toBe(getPlan(DEFAULT_PLAN_ID)!.name);
  expect(entitlements.status).toBe('trial');
  expect(entitlements.trial).toBe(true);
  expect(entitlements.limits).toEqual(TRIAL_LIMITS);
  expect(entitlements.features).toEqual([...getPlan(DEFAULT_PLAN_ID)!.features]);
  expect(entitlements.namedSeatsUsed).toBe(0);
  expect(entitlements.namedSeatsTotal).toBeNull();
  expect(entitlements.expiresAt).toBeNull();
  expect(entitlements.named).toBe(false);
}

describe('fetchEntitlements — a missing commercial API degrades to trial', () => {
  it('does not throw when the commercial API is not mounted (404)', async () => {
    stubFetch(404, { error: 'not found' });

    const entitlements = await fetchEntitlements();
    expectTrialShape(entitlements);
  });

  it('does not throw when the fetch fails outright (server down)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('Failed to fetch');
      }),
    );

    const entitlements = await fetchEntitlements();
    expectTrialShape(entitlements);
  });

  it('does not throw when there is no session token to send', async () => {
    vi.mocked(getApiToken).mockResolvedValue(null);

    const entitlements = await fetchEntitlements();
    expectTrialShape(entitlements);
  });

  it('does not throw when the server answers 500', async () => {
    stubFetch(500, { error: 'boom' });

    const entitlements = await fetchEntitlements();
    expectTrialShape(entitlements);
  });

  it('does not throw when the response body is not an entitlement set', async () => {
    stubFetch(200, { nonsense: true });

    const entitlements = await fetchEntitlements();
    expectTrialShape(entitlements);
  });

  it('clears the cached token on a 401 and still degrades to trial', async () => {
    stubFetch(401, { error: 'unauthenticated' });

    const entitlements = await fetchEntitlements();
    expectTrialShape(entitlements);
    expect(clearApiToken).toHaveBeenCalled();
  });

  it('records the refusal of a non-404 failure, and none for a missing API', async () => {
    stubFetch(503, { error: 'service unavailable' });
    await fetchEntitlements();
    expect(getLastEntitlementError()).toBeInstanceOf(CommercialApiError);
    expect(getLastEntitlementError()!.status).toBe(503);

    resetEntitlementsCache();
    stubFetch(404, { error: 'not found' });
    await fetchEntitlements();
    // A commercial API that is simply ABSENT is not a refusal.
    expect(getLastEntitlementError()).toBeNull();
  });
});

describe('refreshEntitlements — the cached accessor degrades too', () => {
  it('never rejects and caches the trial set', async () => {
    stubFetch(404, { error: 'not found' });

    const entitlements = await refreshEntitlements();
    expectTrialShape(entitlements);
    expect(getCurrentEntitlements()).toEqual(entitlements);
  });

  it('tells its subscribers about the degraded set', async () => {
    stubFetch(404, { error: 'not found' });
    const seen: unknown[] = [];
    const unsubscribe = subscribeEntitlements((e) => seen.push(e));

    await refreshEntitlements();
    unsubscribe();

    expect(seen).toHaveLength(1);
    expectTrialShape(seen[0] as ReturnType<typeof trialEntitlements>);
  });

  it('answers with the trial set before anything has been fetched', () => {
    expectTrialShape(getCurrentEntitlements());
  });
});

describe('fetchPlans — the public price list never goes missing', () => {
  it('falls back to the shared catalogue when the commercial API is absent', async () => {
    stubFetch(404, { error: 'not found' });

    const response = await fetchPlans();
    expect(response.plans).toEqual([...PLANS]);
    expect(response.usdPlanningRateInr).toBeGreaterThan(0);
  });

  it('falls back to the shared catalogue when the fetch fails outright', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('Failed to fetch');
      }),
    );

    const response = await fetchPlans();
    expect(response.plans).toEqual([...PLANS]);
  });
});

describe('describeEntitlementError — a refusal is readable', () => {
  it('prefers the server message, then the code, then the transport state', () => {
    expect(
      describeEntitlementError(
        new CommercialApiError('x', { status: 403, code: 'PLAN_LIMIT_SEATS', serverMessage: 'Seat limit hit' }),
      ),
    ).toBe('Seat limit hit');

    expect(describeEntitlementError(new CommercialApiError('x', { status: 403, code: 'PLAN_LIMIT_SEATS' }))).toBe(
      'Your plan has reached its named-seat limit.',
    );

    expect(describeEntitlementError(new CommercialApiError('x', { status: 500 }))).toContain('HTTP 500');
    expect(describeEntitlementError(new CommercialApiError('x', { status: 0 }))).toContain('unreachable');
  });

  it('carries the entitlement code and the status on the error itself', () => {
    const err = new CommercialApiError('nope', { status: 403, code: 'PLAN_FEATURE_REQUIRED' });
    expect(err.code).toBe('PLAN_FEATURE_REQUIRED');
    expect(err.status).toBe(403);
    expect(err).toBeInstanceOf(Error);
  });
});

describe('the baseline is never withheld from a trial seat', () => {
  it('carries every baseline capability', () => {
    const trial = trialEntitlements();
    for (const feature of BASELINE_FEATURES) {
      expect(trial.features).toContain(feature);
    }
  });
});
