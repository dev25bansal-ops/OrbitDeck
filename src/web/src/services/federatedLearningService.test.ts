/**
 * W59: the federated AGGREGATOR paths — everything that leaves the browser.
 *
 * tests/unit/federatedLearningService.test.ts covers `clipDeltaL2` and the whole
 * local-training story (`trainLocal`: baseline EMA, WEB-B16 contributing-frame
 * counts, WEB-B15 clip-then-noise ordering, the noiseSigma clamp). Nothing in it
 * touches `sendUpdate`, `trainAndContributeToRound`, `fetchRoundAccounting` or
 * `closeRound` — the four methods that actually make network calls. That is why
 * the module measured 48% lines / 38% branches with its entire server half
 * uncovered.
 *
 * The load-bearing behaviour pinned here:
 *  1. `sendUpdate`'s 401/403 → clearApiToken → re-mint → retry ONCE, with the
 *     IDENTICAL body (ADV-03 idempotency key) — and, new in W59, with a FRESH
 *     abort signal. A hoisted, already-spent signal would make the retry fail for
 *     a reason that has nothing to do with auth.
 *  2. The offline no-op vs the `FederatedAuthError` distinction, which is the only
 *     thing letting the UI tell "the aggregator is down" from "your token is bad".
 *  3. Every call carries an abort deadline.
 *
 * The two honesty STRINGS (`FEDERATED_PRIVACY_DISCLAIMER`,
 * `FEDERATED_ROUND_DISCLAIMER`) and the `noiseSigma` field name are pinned by
 * tests/unit/federatedLearningService.test.ts and src/shared — deliberately NOT
 * duplicated here, and deliberately NOT weakened by anything in this file.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TelemetryRingBuffer } from '../utils/telemetryRingBuffer';
import {
  FederatedLearningService,
  FederatedAuthError,
  RoundError,
  type FederatedUpdate,
} from './federatedLearningService';

// Channels 6..11 are the delta channels: rw1, rw2, rw2Temp, busV, soc, pressure.
const NOMINAL_FRAME = [0, 0, 0, 0, 0, 0, 0.42, 0.38, 24.1, 28.1, 91.3, 18.2];

function makeRing(frames: number[][]): TelemetryRingBuffer {
  const ring = new TelemetryRingBuffer(frames.length, 32);
  frames.forEach((vals, i) => ring.push(i, vals));
  return ring;
}
const nominalRing = (n = 60): TelemetryRingBuffer =>
  makeRing(Array.from({ length: n }, () => NOMINAL_FRAME));

/** A ready-to-send update, so the network tests do not depend on training. */
const update = (over: Partial<FederatedUpdate> = {}): FederatedUpdate => ({
  clientId: 'client-test',
  modelVersion: 0,
  subsystem: 'adcs',
  weightDelta: [0.1, 0, 0, 0, 0, 0],
  samples: 60,
  noiseSigma: 1e-4,
  timestamp: '2026-09-22T00:00:00.000Z',
  contributionId: 'contribution-fixed',
  ...over,
});

const res = (status: number, body: unknown = {}) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as unknown as Response;

const init = (body: Record<string, unknown> = {}) =>
  ({ ok: true, status: 200, json: async () => ({ token: 'tkt', expiresInSeconds: 5400, ...body }) }) as unknown as Response;

/** The room-scoped token is minted through socketService, which the other suites
 *  mock. Stub it here so the round paths can be exercised in isolation. */
vi.mock('./socketService', () => ({
  getRoomScopedApiToken: vi.fn(async () => 'seat-token'),
}));

/** apiAuth is mocked so the token lifecycle is observable without a gateway. The
 *  refresh-margin behaviour itself is pinned in src/services/apiAuth.test.ts. */
vi.mock('./apiAuth', () => ({
  getApiToken: vi.fn(async () => 'cached-token'),
  clearApiToken: vi.fn(),
}));

import { getApiToken, clearApiToken } from './apiAuth';
import { getRoomScopedApiToken } from './socketService';

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  vi.mocked(getApiToken).mockReset().mockResolvedValue('cached-token');
  vi.mocked(clearApiToken).mockClear();
  vi.mocked(getRoomScopedApiToken).mockResolvedValue('seat-token');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('sendUpdate — auth, retry and deadlines', () => {
  it('POSTs the update with the Bearer token and adopts the returned model version', async () => {
    fetchMock.mockResolvedValue(res(200, { version: 7, subsystems: {}, updatedAt: 'now' }));
    const svc = new FederatedLearningService();
    const global = await svc.sendUpdate(update());
    expect(global?.version).toBe(7);
    const [url, init2] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/ml/federated/weightUpdate');
    expect(init2.headers).toMatchObject({ Authorization: 'Bearer cached-token' });
    // W59: every aggregator call carries a live deadline.
    expect(init2.signal).toBeInstanceOf(AbortSignal);
    expect(init2.signal!.aborted).toBe(false);
  });

  it('retries once after a 401 with a FRESH signal and the IDENTICAL body', async () => {
    // RED WITHOUT THE FIX — exact input: first POST answers 401. The retry is the
    // whole point of the ADV-03 path (a stale token must not cost the contribution),
    // and the two properties that make it safe are: the body is byte-identical (so
    // the gateway's contributionId ack cache recognises it as the same contribution
    // rather than applying the delta twice at two learning rates), and the abort
    // signal is NOT reused (a spent one would abort the retry instantly).
    fetchMock.mockResolvedValueOnce(res(401)).mockResolvedValueOnce(res(200, { version: 9 }));
    const svc = new FederatedLearningService();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const sent = update();
    const global = await svc.sendUpdate(sent);

    expect(global?.version).toBe(9);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(clearApiToken).toHaveBeenCalledTimes(1);
    expect(vi.mocked(getApiToken).mock.calls.length).toBeGreaterThanOrEqual(2);
    const first = fetchMock.mock.calls[0]![1] as RequestInit;
    const second = fetchMock.mock.calls[1]![1] as RequestInit;
    expect(second.body).toBe(first.body);
    expect(second.signal).not.toBe(first.signal);
    expect(second.signal!.aborted).toBe(false);
  });

  it('throws FederatedAuthError when 401 survives the fresh-token retry', async () => {
    // The distinction that lets the UI say "re-sign in" rather than "aggregator
    // offline" — collapsing these two was the original defect.
    fetchMock.mockResolvedValue(res(401));
    const svc = new FederatedLearningService();
    await expect(svc.sendUpdate(update())).rejects.toBeInstanceOf(FederatedAuthError);
  });

  it('returns null (offline no-op) when no token can be minted at all', async () => {
    fetchMock.mockClear();
    vi.mocked(getApiToken).mockResolvedValue(null);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const svc = new FederatedLearningService();
    await expect(svc.sendUpdate(update())).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
  });

  it('returns null when the retry mint fails — still the offline no-op', async () => {
    fetchMock.mockResolvedValueOnce(res(403));
    vi.mocked(getApiToken).mockResolvedValueOnce('stale').mockResolvedValueOnce(null);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const svc = new FederatedLearningService();
    await expect(svc.sendUpdate(update())).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1); // the retry was never issued
  });

  it('warns and returns null on a non-auth server rejection', async () => {
    fetchMock.mockResolvedValue(res(429));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const svc = new FederatedLearningService();
    await expect(svc.sendUpdate(update())).resolves.toBeNull();
    expect(warn).toHaveBeenCalledWith('[Federated] Server rejected update', 429);
  });

  it('degrades to null on a network error rather than throwing', async () => {
    fetchMock.mockRejectedValue(new Error('network down'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const svc = new FederatedLearningService();
    await expect(svc.sendUpdate(update())).resolves.toBeNull();
    expect(warn).toHaveBeenCalled();
  });

  it('treats an unreadable 2xx body as unavailable instead of caching a NaN version', async () => {
    // W59: `.json()` rejects on a truncated body or an HTML page from a proxying
    // gateway. Unguarded that rejection was relabelled "Network error"; worse, a
    // JSON body of `{}` would have set `modelVersion = undefined`, which every
    // later update would then carry on the wire.
    fetchMock.mockResolvedValue(res(200, null));
    const svc = new FederatedLearningService();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(svc.sendUpdate(update())).resolves.toBeNull();
    expect(warn).toHaveBeenCalled();
  });
});

describe('trainAndContributeToRound — the room round path', () => {
  beforeEach(() => {
    // The room token is minted through socketService, which delegates to apiAuth
    // for the trainee role; the init response is what the mint consumes.
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).includes('/api/auth/token')) return init({});
      throw new Error(`unexpected fetch: ${String(url)}`);
    });
  });

  it('contributes the already-clipped delta and returns the ack', async () => {
    const svc = new FederatedLearningService();
    fetchMock.mockImplementation(async (url: string) => {
      const u = String(url);
      if (u.includes('/api/auth/token')) return init({});
      if (u.includes('roundContribution')) return res(202, { roundId: 'round-1', contributions: 3 });
      throw new Error(`unexpected fetch: ${u}`);
    });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await expect(svc.trainAndContributeToRound(nominalRing(), 'ROOM-1')).resolves.toEqual({
      roundId: 'round-1',
      contributions: 3,
    });
    const call = fetchMock.mock.calls.find((c) => String(c[0]).includes('roundContribution'))!;
    const init2 = call[1] as RequestInit;
    expect(init2.signal).toBeInstanceOf(AbortSignal);
    const body = JSON.parse(String(init2.body));
    // The contract is "delta, not raw telemetry": exactly these six keys, and a
    // 6-element weightDelta derived from the window — never the 12-channel frame
    // (a naive `JSON.stringify(body)).not.toContain(...)` on a numeric value is
    // not a usable check here, since any derived delta can coincidentally contain
    // those digits; the key set is the honest assertion).
    expect(Object.keys(body).sort()).toEqual([
      'noiseSigma',
      'roomId',
      'samples',
      'subsystem',
      'weightDelta',
    ]);
    expect(body.weightDelta).toHaveLength(6);
    // ADV-03: the caller's sigma is CLAMPED to the server's influence bound, so a
    // caller asking for a large perturbation cannot dominate the round.
    expect(body.samples).toBe(60);
    expect(body.noiseSigma).toBeGreaterThanOrEqual(0);
    expect(body.noiseSigma).toBeLessThanOrEqual(1e-3);
  });

  it('throws a RoundError carrying the SERVER reason (rate limit, not a generic string)', async () => {
    const svc = new FederatedLearningService();
    fetchMock.mockImplementation(async (url: string) => {
      const u = String(url);
      if (u.includes('/api/auth/token')) return init({});
      if (u.includes('roundContribution')) return res(429, { error: 'Federated contribution rate limited' });
      throw new Error(`unexpected fetch: ${u}`);
    });
    // The UI must be able to tell a rate limit (429) from dis-seating (403) from
    // room-gone (404) — collapsing them into one generic string was the defect.
    await expect(svc.trainAndContributeToRound(nominalRing(), 'ROOM-1')).rejects.toThrow(
      'Federated contribution rate limited (429)',
    );
  });

  it('throws a RoundError when there is no seat token', async () => {
    vi.mocked(getRoomScopedApiToken).mockResolvedValue(null);
    const svc = new FederatedLearningService();
    await expect(svc.trainAndContributeToRound(nominalRing(), 'ROOM-1')).rejects.toThrow(/seat token/i);
  });

  it('returns null (no contribution) when the window is too short', async () => {
    const svc = new FederatedLearningService();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(svc.trainAndContributeToRound(makeRing([NOMINAL_FRAME, NOMINAL_FRAME]), 'ROOM-1')).resolves.toBeNull();
    expect(warn).toHaveBeenCalled();
  });

  it('an unreadable ack is a RoundError, not a SyntaxError relabelled as a network error', async () => {
    const svc = new FederatedLearningService();
    fetchMock.mockImplementation(async (url: string) => {
      const u = String(url);
      if (u.includes('/api/auth/token')) return init({});
      if (u.includes('roundContribution')) {
        return {
          ok: true,
          status: 202,
          json: async () => {
            throw new SyntaxError('Unexpected token <');
          },
        } as unknown as Response;
      }
      throw new Error(`unexpected fetch: ${u}`);
    });
    await expect(svc.trainAndContributeToRound(nominalRing(), 'ROOM-1')).rejects.toBeInstanceOf(RoundError);
  });
});

describe('fetchRoundAccounting / closeRound', () => {
  it('returns null on a non-ok response and never throws', async () => {
    fetchMock.mockResolvedValue(res(404));
    const svc = new FederatedLearningService();
    await expect(svc.fetchRoundAccounting('ROOM-1')).resolves.toBeNull();
  });

  it('returns null rather than throwing when the body is unreadable', async () => {
    // W59: the bare `await res.json()` here rejected out of the function, so the
    // round panel's poll got an unhandled rejection instead of the documented
    // `null` that the caller already treats as "keep the last view".
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('Unexpected token <');
      },
    } as unknown as Response);
    const svc = new FederatedLearningService();
    await expect(svc.fetchRoundAccounting('ROOM-1')).resolves.toBeNull();
  });

  it('carries a deadline on the accounting read', async () => {
    fetchMock.mockResolvedValue(res(200, { openRound: null, latestReceipt: null, disclaimer: 'x' }));
    const svc = new FederatedLearningService();
    await svc.fetchRoundAccounting('ROOM-1');
    expect((fetchMock.mock.calls[0]![1] as RequestInit).signal).toBeInstanceOf(AbortSignal);
  });

  it('closeRound returns the signed receipt on success', async () => {
    fetchMock.mockResolvedValue(res(200, { roundId: 'r1', digest: 'abc', signature: 'sig' }));
    const svc = new FederatedLearningService();
    await expect(svc.closeRound('ROOM-1')).resolves.toEqual({
      ok: true,
      receipt: { roundId: 'r1', digest: 'abc', signature: 'sig' },
    });
    expect((fetchMock.mock.calls[0]![1] as RequestInit).signal).toBeInstanceOf(AbortSignal);
  });

  it('closeRound surfaces the server reason for a failure', async () => {
    fetchMock.mockResolvedValue(res(403, { error: 'Only the host seat may close a round' }));
    const svc = new FederatedLearningService();
    await expect(svc.closeRound('ROOM-1')).resolves.toEqual({
      ok: false,
      error: 'Only the host seat may close a round',
    });
  });

  it('closeRound reports a missing seat token without a request', async () => {
    vi.mocked(getRoomScopedApiToken).mockResolvedValue(null);
    fetchMock.mockClear();
    const svc = new FederatedLearningService();
    await expect(svc.closeRound('ROOM-1')).resolves.toEqual({
      ok: false,
      error: 'No seat token available',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('trainAndSend', () => {
  it('returns null when the window is too short, without a network call', async () => {
    const svc = new FederatedLearningService();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(svc.trainAndSend(makeRing([NOMINAL_FRAME]))).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('trains then sends in one call', async () => {
    fetchMock.mockResolvedValue(res(200, { version: 3 }));
    const svc = new FederatedLearningService();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const global = await svc.trainAndSend(nominalRing());
    expect(global?.version).toBe(3);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
