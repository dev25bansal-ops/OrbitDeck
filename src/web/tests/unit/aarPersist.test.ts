/**
 * The AAR persistence contract.
 *
 * THE DEFECT THIS PINS. Before `services/aarPersist.ts`, the web client built an
 * `AARRecord` in `twinStore.handleScenarioComplete`, handed it to `setAarRecord`,
 * and stopped. The server's durable store (`POST /api/aar`), the certificate
 * hash a reviewer verifies, and the signed export all shipped — and none of them
 * ever received a record from the product. A rehearsal's after-action review
 * existed only until the tab reloaded.
 *
 * These tests are written so they FAIL against that pre-change tree:
 *  - `toPersistedAarBody` did not exist, so the import fails to resolve.
 *  - The happy-path POST could not succeed because nothing called `/api/aar`.
 *
 * They are NOT satisfied by asserting the function exists. Each asserts a
 * behaviour the product needs: the body matches the server's accepted shape, a
 * missing token degrades to an honest "not stored" rather than a throw, and a
 * rejected POST is reported as a failure rather than swallowed as success.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// A mutable token the hoisted mock reads, so one module-level `vi.mock` can
// serve the token-present and token-absent cases without re-importing. `vi.mock`
// is hoisted above the imports by Vitest, which is why the factory must not close
// over an import — it references only this `let`, which the test assigns before
// calling the code under test.
let mockToken: string | null = 'test-token';
vi.mock('../../src/services/apiAuth', () => ({
  getApiToken: async () => mockToken,
}));

import { toPersistedAarBody, persistAar, newAarId } from '../../src/services/aarPersist';
import type { AARRecord } from '../../src/types/satellite';

beforeEach(() => {
  mockToken = 'test-token';
});

function record(over: Partial<AARRecord> = {}): AARRecord {
  return {
    scenarioId: 'ADCS-RW-001',
    scenarioTitle: 'Reaction Wheel Bearing Degradation',
    startTime: 1_700_000_000_000,
    endTime: 1_700_000_058_000,
    durationSeconds: 58,
    status: 'Recovered',
    score: 92,
    reactionTimeSeconds: 21,
    stepsCompleted: 4,
    totalSteps: 4,
    hesitationCount: 0,
    mistakes: [],
    seniorBaselineComparison: {
      averageOperatorTimeSeconds: 165,
      expertTimeSeconds: 95,
      userTimeSeconds: 58,
      basis: 'planning_estimate',
    },
    telemetryLogCount: 580,
    subsystemIntegrityPcts: { adcs: 96, eps: 96, thermal: 98, comms: 100 },
    ...over,
  };
}

describe('toPersistedAarBody', () => {
  it('carries every field the certificate hash and the server schema need', () => {
    const body = toPersistedAarBody(record(), 'rec-1');
    expect(body.id).toBe('rec-1');
    expect(body.scenarioId).toBe('ADCS-RW-001');
    expect(body.stepsCompleted).toBe(4);
    expect(body.totalSteps).toBe(4);
    expect(body.durationSeconds).toBe(58);
    expect(body.score).toBe(92);
    // The baseline is INSIDE the certificate hash (W59/ISS-18): a body that drops
    // it would make the server recompute a different digest than the client's PDF
    // displayed, i.e. a "false" verify on an untampered record.
    expect(body.seniorBaselineComparison).toEqual({
      averageOperatorTimeSeconds: 165,
      expertTimeSeconds: 95,
      userTimeSeconds: 58,
      basis: 'planning_estimate',
    });
  });

  it('omits a field the record does not carry, rather than sending null', () => {
    // HISTORICAL-SAFETY CONTRACT (unchanged): a record missing an optional field
    // must produce a body with that key ABSENT, matching the canonicalization rule
    // that an absent key is not a null key. This is what keeps a record stored
    // before successAssessment/certNumber existed byte-identical — every already-
    // issued certificate hash stays verifiable.
    const body = toPersistedAarBody(record(), 'rec-2');
    expect('successAssessment' in body).toBe(false);
    expect('certNumber' in body).toBe(false);
    expect(Object.values(body)).not.toContain(null);
  });

  // DELIBERATE CONTRACT CHANGE (audited; see tests/unit/certificateHashAgreement.test.ts).
  // `successAssessment` and `certNumber` are BOTH inside the canonical certificate
  // hash. Dropping them here was the defect: the server recomputed a digest over a
  // stored record missing these fields, so the PDF's hash could never match. A
  // record that CARRIES them must now project them.
  it('carries successAssessment and certNumber when the record does', () => {
    const body = toPersistedAarBody(
      record({ certNumber: 'OD-CERT-123456-TN26', successAssessment: '{"outcome":"verified"}' }),
      'rec-2b',
    );
    expect(body.certNumber).toBe('OD-CERT-123456-TN26');
    expect(body.successAssessment).toBe('{"outcome":"verified"}');
  });

  it('never invents a certNumber — one is carried when the record has it, otherwise absent', () => {
    // The record now mints its certNumber at completion (twinStore), so the
    // projection carries it; but a record WITHOUT one must not have a value
    // fabricated here — the key is simply absent.
    const body = toPersistedAarBody(record(), 'rec-3');
    expect((body as unknown as Record<string, unknown>).certNumber).toBeUndefined();
  });
});

describe('newAarId', () => {
  it('returns distinct non-empty ids', () => {
    const a = newAarId();
    const b = newAarId();
    expect(a.length).toBeGreaterThan(0);
    expect(a).not.toBe(b);
  });
});

describe('persistAar', () => {
  it('POSTs the record to /api/aar with the token and reports the stored id', async () => {
    let captured: { url: string; init: RequestInit | undefined } | null = null;
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      captured = { url, init };
      return new Response(JSON.stringify({ id: 'srv-rec-9', storedAt: '2026-11-30T00:00:00Z' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    const result = await persistAar(record(), { id: 'rec-9', fetchImpl });
    expect(result).toEqual({ ok: true, id: 'srv-rec-9', storedAt: '2026-11-30T00:00:00Z' });
    expect(captured).not.toBeNull();
    expect(captured!.url).toBe('/api/aar');
    expect(captured!.init?.method).toBe('POST');
    const sent = JSON.parse(String(captured!.init?.body));
    expect(sent.id).toBe('rec-9');
    // The body the wire carried must equal the pure projection — no field drift
    // between "what we tested" and "what we send".
    expect(sent).toEqual(toPersistedAarBody(record(), 'rec-9'));
  });

  it('reports "not stored" without throwing when there is no gateway token', async () => {
    mockToken = null;
    let called = false;
    const fetchImpl = (async () => {
      called = true;
      return new Response('{}');
    }) as unknown as typeof fetch;
    const result = await persistAar(record(), { fetchImpl });
    expect(result).toEqual({ ok: false, reason: 'no-token' });
    // A missing token must short-circuit BEFORE any fetch — there is nothing to
    // authenticate, so sending an unauthenticated POST would be the wrong shape.
    expect(called).toBe(false);
  });

  it('reports an HTTP failure as a failure, never as success', async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ error: 'Invalid AAR record' }), { status: 400 })) as unknown as typeof fetch;
    const result = await persistAar(record(), { fetchImpl });
    expect(result).toEqual({ ok: false, reason: 'http', status: 400 });
  });

  it('reports a network throw as a failure, never as success', async () => {
    const fetchImpl = (async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;
    const result = await persistAar(record(), { fetchImpl });
    expect(result).toEqual({ ok: false, reason: 'network' });
  });
});
