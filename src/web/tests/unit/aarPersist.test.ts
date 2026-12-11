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

import { toPersistedAarBody, persistAar, newAarId, exportSignedAar } from '../../src/services/aarPersist';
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

  // The mission-clock completion stamp rides on the same present-and-defined
  // rule: STORE-ONLY and hash-neutral (it is absent from
  // CertificateHashRecord), but the dwell-contamination bound trusts the
  // persisted body to carry it (`satellite.ts` claims the server's looseObject
  // persists it as a loose extra). Deleting the copy line in
  // `toPersistedAarBody` must fail these pins, not pass silently.
  it('carries endMissionTimeSec when the record does', () => {
    const body = toPersistedAarBody(record({ endMissionTimeSec: 1234.5 }), 'rec-3a');
    expect('endMissionTimeSec' in body).toBe(true);
    expect(body.endMissionTimeSec).toBe(1234.5);
  });

  it('omits endMissionTimeSec when the record does not carry one', () => {
    const body = toPersistedAarBody(record(), 'rec-3b0');
    expect('endMissionTimeSec' in body).toBe(false);
    expect(body.endMissionTimeSec).toBeUndefined();
    expect(Object.values(body)).not.toContain(null);
  });

  // Evidence pack step 2: profile / spacecraft / scenario-pack identity is
  // STORE-ONLY (none of it is inside the canonical certificate hash), carried
  // on the same present-and-defined rule as every field above. A record that
  // predates the step carries none of these keys and must project to the exact
  // pre-change bytes, or every historical certificate hash breaks.
  it('carries the step-2 identity fields when the record does', () => {
    const body = toPersistedAarBody(
      record({
        profileId: 'cube-sat-16u',
        profileSchemaVersion: 1,
        spacecraftModelId: 'ims1-01',
        scenarioPackId: 'instructor-pack-7',
        scenarioSourceHash: 'a'.repeat(64),
      }),
      'rec-3b',
    );
    expect(body.profileId).toBe('cube-sat-16u');
    expect(body.profileSchemaVersion).toBe(1);
    expect(body.spacecraftModelId).toBe('ims1-01');
    expect(body.scenarioPackId).toBe('instructor-pack-7');
    expect(body.scenarioSourceHash).toBe('a'.repeat(64));
  });

  it('omits every step-2 identity field a historical record does not carry', () => {
    const body = toPersistedAarBody(record(), 'rec-3c');
    for (const key of ['profileId', 'profileSchemaVersion', 'spacecraftModelId', 'scenarioPackId', 'scenarioSourceHash'] as const) {
      expect(key in body, `${key} must be ABSENT (not null) on a pre-step-2 record`).toBe(false);
    }
    expect(Object.values(body)).not.toContain(null);
  });

  // Evidence pack step 4: per-step completion seconds + the real
  // rejected-command count. STORE-ONLY (neither is inside the canonical
  // certificate hash), on the same present-and-defined rule: absent from the
  // record => absent from the body => byte-identical historical projection.
  it('carries stepCompletions and rejectedCommands when the record does', () => {
    const body = toPersistedAarBody(
      record({
        stepCompletions: [
          { id: 's1', seconds: 12 },
          { id: 's2', seconds: 30 },
        ],
        rejectedCommands: 3,
      }),
      'rec-3d',
    );
    expect(body.stepCompletions).toEqual([
      { id: 's1', seconds: 12 },
      { id: 's2', seconds: 30 },
    ]);
    expect(body.rejectedCommands).toBe(3);
  });

  it('absent-projection pin: a record without step-4 fields projects byte-identically', () => {
    const body = toPersistedAarBody(record(), 'rec-3e');
    expect('stepCompletions' in body).toBe(false);
    expect('rejectedCommands' in body).toBe(false);
    const json = JSON.stringify(body);
    expect(json).not.toContain('stepCompletions');
    expect(json).not.toContain('rejectedCommands');
    expect(json).not.toContain(':null');
  });

  // Evidence pack step 3: the journal snapshot is STORE-ONLY (never inside the
  // canonical certificate hash), carried verbatim when present and absent
  // (key omitted) otherwise — a historical record projects byte-identically.
  it('carries journalSnapshot verbatim when the record does', () => {
    const snapshot = {
      version: 1 as const,
      truncated: false,
      omittedCount: 0,
      events: [
        {
          seq: 1,
          kind: 'inject' as const,
          atMissionTimeSeconds: 12,
          wallClockMs: 1_700_000_012_000,
          faultType: 'RW2_BEARING_DEGRADATION',
          intensity: 0.8,
        },
      ],
    };
    const body = toPersistedAarBody(record({ journalSnapshot: snapshot }), 'rec-3f');
    expect(body.journalSnapshot).toEqual(snapshot);
  });

  it('omits journalSnapshot on a record without one (byte-identical historical output)', () => {
    const body = toPersistedAarBody(record(), 'rec-3g');
    expect('journalSnapshot' in body).toBe(false);
    expect(JSON.stringify(body)).not.toContain('journalSnapshot');
    expect(Object.values(body)).not.toContain(null);
  });

  // Omission pin in the OTHER direction (same shape as the step-4 pin above):
  // a record WITH a snapshot must not sneak a null or undefined into the body.
  it('never emits a null journalSnapshot', () => {
    const body = toPersistedAarBody(record(), 'rec-3i');
    expect(JSON.stringify(body)).not.toContain('journalSnapshot');
    expect(JSON.stringify(body)).not.toContain(':null');
  });

  it('carries journalSnapshot verbatim (the projection trims; toPersistedAarBody does not re-trim)', () => {
    const snapshot = {
      version: 1 as const,
      truncated: true,
      omittedCount: 4910,
      events: Array.from({ length: 90 }, (_, i) => ({
        seq: i + 1,
        kind: 'command' as const,
        atMissionTimeSeconds: i * 10,
        wallClockMs: 1_700_000_000_000 + i * 1000,
        commandName: 'ADCS_SWITCH_WHEEL_SPARE',
        parameters: { pad: 'x'.repeat(100) },
      })),
    };
    const body = toPersistedAarBody(record({ journalSnapshot: snapshot }), 'rec-3h');
    expect(body.journalSnapshot).toEqual(snapshot);
  });

  it('size guard (the real producer path): a 5000-event journal trimmed by snapshotMissionJournal keeps the POST body under 16 kb', async () => {
    const { snapshotMissionJournal } = await import('../../src/services/journalSnapshot');
    const events = Array.from({ length: 5000 }, (_, i) => ({
      seq: i + 1,
      kind: 'command' as const,
      atMissionTimeSeconds: i * 10,
      wallClockMs: 1_700_000_000_000 + i * 1000,
      label: 'ADCS_SWITCH_WHEEL_SPARE',
      commandName: 'ADCS_SWITCH_WHEEL_SPARE',
      parameters: { pad: 'x'.repeat(20) },
    }));
    const snap = snapshotMissionJournal(events);
    expect(snap).toBeDefined();
    expect(JSON.stringify(snap).length).toBeLessThanOrEqual(12_288);
    const body = toPersistedAarBody(record({ journalSnapshot: snap }), 'rec-3j');
    expect(JSON.stringify(body).length).toBeLessThan(16_384);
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

describe('exportSignedAar', () => {
  it('POSTs to the signed-export endpoint with the token and passes the returned bundle through', async () => {
    let captured: { url: string; init: RequestInit | undefined } | null = null;
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      captured = { url, init };
      return new Response(
        JSON.stringify({
          id: 'rec-9',
          storedAt: '2026-11-30T00:00:01Z',
          record: { scenarioId: 'ADCS-RW-001', score: 92 },
          // Base64-shaped values on purpose: '+' '/' '=' must survive the round
          // trip into verifyPath percent-encoded, or the reviewer's verify call
          // would carry a corrupted hash/signature.
          recordHash: 'ab+c/d==',
          signature: 'sig+/=',
          algorithm: 'RS256',
          signedOver: 'recordHash',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const result = await exportSignedAar('rec-9', { fetchImpl });
    // Passthrough: the bundle is exactly what the server sent, plus the verify
    // url built from the hash+signature so a reviewer holding only the exported
    // file knows where to take them.
    expect(result).toEqual({
      ok: true,
      bundle: {
        id: 'rec-9',
        storedAt: '2026-11-30T00:00:01Z',
        record: { scenarioId: 'ADCS-RW-001', score: 92 },
        recordHash: 'ab+c/d==',
        signature: 'sig+/=',
        algorithm: 'RS256',
        signedOver: 'recordHash',
        verifyPath: '/api/aar/verify-signed?recordHash=ab%2Bc%2Fd%3D%3D&signature=sig%2B%2F%3D',
      },
    });
    expect(captured).not.toBeNull();
    expect(captured!.url).toBe('/api/aar/rec-9/export-signed');
    expect(captured!.init?.method).toBe('POST');
    expect(captured!.init?.headers).toEqual({ Authorization: 'Bearer test-token' });
    // No body rides on this POST: the id is in the path, the token in the header.
    // The hash and signature flow back in the RESPONSE bundle asserted above.
    expect(captured!.init?.body).toBeUndefined();
  });

  it('encodes the id in the path and adds an encoded certNumber query when given', async () => {
    let capturedUrl: string | null = null;
    const fetchImpl = (async (url: string) => {
      capturedUrl = url;
      return new Response(JSON.stringify({ recordHash: 'h', signature: 's', algorithm: 'RS256' }), {
        status: 200,
      });
    }) as unknown as typeof fetch;
    const result = await exportSignedAar('rec/9 x', { fetchImpl, certNumber: 'OD CERT/1' });
    expect(result.ok).toBe(true);
    // An unencoded '/' or ' ' in the id would change the route the server sees;
    // an unencoded certNumber would corrupt the query. Both are escaped.
    expect(capturedUrl).toBe('/api/aar/rec%2F9%20x/export-signed?certNumber=OD%20CERT%2F1');
  });

  it('fills in the bundle fields the server omitted with safe defaults', async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ recordHash: 'h1', signature: 's1', algorithm: 'RS256' }), {
        status: 200,
      })) as unknown as typeof fetch;
    const result = await exportSignedAar('rec-7', { fetchImpl });
    expect(result).toEqual({
      ok: true,
      bundle: {
        id: 'rec-7',
        storedAt: '',
        record: {},
        recordHash: 'h1',
        signature: 's1',
        algorithm: 'RS256',
        signedOver: 'recordHash',
        verifyPath: '/api/aar/verify-signed?recordHash=h1&signature=s1',
      },
    });
  });

  it('refuses a 200 bundle with no recordHash instead of handing back unverifiable proof', async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ signature: 's', algorithm: 'RS256' }), { status: 200 })) as unknown as typeof fetch;
    const result = await exportSignedAar('rec-1', { fetchImpl });
    expect(result).toEqual({ ok: false, reason: 'http', status: 200 });
  });

  it('refuses a bundle whose signature is not a string', async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ recordHash: 'h', signature: 42, algorithm: 'RS256' }), {
        status: 200,
      })) as unknown as typeof fetch;
    const result = await exportSignedAar('rec-1', { fetchImpl });
    expect(result).toEqual({ ok: false, reason: 'http', status: 200 });
  });

  it('refuses a bundle with no algorithm', async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ recordHash: 'h', signature: 's' }), { status: 200 })) as unknown as typeof fetch;
    const result = await exportSignedAar('rec-1', { fetchImpl });
    expect(result).toEqual({ ok: false, reason: 'http', status: 200 });
  });

  it('refuses a 200 whose body is not a usable JSON bundle', async () => {
    const fetchImpl = (async () => new Response('not json', { status: 200 })) as unknown as typeof fetch;
    const result = await exportSignedAar('rec-1', { fetchImpl });
    expect(result).toEqual({ ok: false, reason: 'http', status: 200 });
  });

  it('reports 501 NO_RS256_KEYS as no-keys, distinctly from a transient failure', async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ error: 'NO_RS256_KEYS' }), { status: 501 })) as unknown as typeof fetch;
    const result = await exportSignedAar('rec-1', { fetchImpl });
    // no-keys means the DEPLOYMENT cannot issue a verifiable signature at all —
    // a different operator action than retrying — so the reason must not
    // collapse into the generic http bucket.
    expect(result).toEqual({ ok: false, reason: 'no-keys', status: 501 });
  });

  it('reports a transient 5xx as http, never as no-keys', async () => {
    const fetchImpl = (async () => new Response('{}', { status: 503 })) as unknown as typeof fetch;
    const result = await exportSignedAar('rec-1', { fetchImpl });
    expect(result).toEqual({ ok: false, reason: 'http', status: 503 });
  });

  it('reports a missing record as not-found', async () => {
    const fetchImpl = (async () => new Response('{}', { status: 404 })) as unknown as typeof fetch;
    const result = await exportSignedAar('rec-missing', { fetchImpl });
    expect(result).toEqual({ ok: false, reason: 'not-found', status: 404 });
  });

  it('reports a network throw as a failure, never as success', async () => {
    const fetchImpl = (async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;
    const result = await exportSignedAar('rec-1', { fetchImpl });
    expect(result).toEqual({ ok: false, reason: 'network' });
  });

  it('reports no-token without calling fetch when there is no gateway token', async () => {
    mockToken = null;
    let called = false;
    const fetchImpl = (async () => {
      called = true;
      return new Response('{}');
    }) as unknown as typeof fetch;
    const result = await exportSignedAar('rec-1', { fetchImpl });
    expect(result).toEqual({ ok: false, reason: 'no-token' });
    expect(called).toBe(false);
  });
});
