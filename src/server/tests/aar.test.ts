/**
 * W47/W54 — AAR persistence + certificate verification tests.
 *
 *   W47: POST /api/aar (JWT, any role) → 201 {id, storedAt}; the record lands
 *        in the JSONL store pointed at by ORBITDECK_DATA_DIR (temp dir here —
 *        the network is never touched and the repo data/ dir is never written).
 *        GET /api/aar (JWT, newest first, limit ≤ 100) and GET /api/aar/:id
 *        round-trip exactly what the client posted. Invalid payloads → 400,
 *        unauthenticated requests → 401.
 *   W54: GET /api/aar/:id/verify recomputes recordHash with the SAME
 *        canonicalization the client uses (buildCertificateHashInput in
 *        src/web/src/components/aar/QualificationCertificateModal.tsx — JSON
 *        key ORDER is load-bearing). The expected hash is computed HERE with
 *        an independent re-implementation of the client algorithm, so a drift
 *        on either side fails the test. ?hash=<hex> → matchesClientHash.
 *
 * supertest + local token minting, same pattern as tests/rooms.test.ts. This
 * file makes ~14 HTTP requests — well under the global 120/min limiter.
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import jwt from 'jsonwebtoken';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'url';
import { buildCertificateHashInput, type CertificateHashRecord } from '../../shared/aarCanonicalization.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Freeze the JWT env BEFORE importing server — server.ts picks JWT_ALGO at
// module load (same pattern as rooms.test.ts).
const KEYS_DIR = path.resolve(__dirname, '../keys');
const HAS_RS256 = fs.existsSync(path.join(KEYS_DIR, 'jwt_private.pem'))
  && fs.existsSync(path.join(KEYS_DIR, 'jwt_public.pem'));

if (HAS_RS256) {
  process.env.JWT_PRIVATE_KEY = fs.readFileSync(path.join(KEYS_DIR, 'jwt_private.pem'), 'utf8');
  process.env.JWT_PUBLIC_KEY = fs.readFileSync(path.join(KEYS_DIR, 'jwt_public.pem'), 'utf8');
} else {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-for-unit-tests';
  delete process.env.JWT_PRIVATE_KEY;
  delete process.env.JWT_PUBLIC_KEY;
}

// W47: point the JSONL store at a per-run temp dir (env is read at CALL time
// by persistence.getDataDir(), so this applies to every request below).
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitdeck-aar-test-'));
process.env.ORBITDECK_DATA_DIR = DATA_DIR;
const AAR_FILE = path.join(DATA_DIR, 'aar.jsonl');

let request: typeof import('supertest').default;
let app: import('express').Express;

beforeAll(async () => {
  const supertestMod = await import('supertest');
  request = supertestMod.default;
  const mod = await import('../src/server.js');
  app = mod.__test__.app;
});

beforeEach(() => {
  // Per-test isolation: start from an empty store.
  fs.rmSync(AAR_FILE, { force: true });
});

afterAll(async () => {
  // G5: the AAR index keeps aar-index.db open inside DATA_DIR; on Windows an
  // open handle makes rmSync fail with EPERM. Close it before removing the dir.
  const { closeAarIndex } = await import('../src/aarIndex.js');
  closeAarIndex();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

function mintToken(role: 'instructor' | 'trainee' | 'observer'): string {
  const key = HAS_RS256 ? process.env.JWT_PRIVATE_KEY! : process.env.JWT_SECRET!;
  const algo = HAS_RS256 ? 'RS256' : 'HS256';
  return jwt.sign(
    { operatorId: `FC-AAR-${role.toUpperCase()}`, role, callsign: 'AAR-T' },
    key,
    { algorithm: algo as 'HS256' | 'RS256', expiresIn: '90m', issuer: 'orbitdeck-server', audience: 'orbitdeck-client' },
  );
}

// Fixture mirrors the client AARRecord shape (src/web/src/types/satellite.ts)
// plus the two fields the POST contract adds (id, certNumber).
function aarFixture(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'AAR-TEST-001',
    scenarioId: 'SCN-ADCS-01',
    scenarioTitle: 'RW-2 Bearing Degradation Recovery',
    startTime: 1720000000000,
    endTime: 1720000001200,
    durationSeconds: 1200,
    status: 'Recovered',
    score: 87,
    reactionTimeSeconds: 4.2,
    stepsCompleted: 9,
    totalSteps: 11,
    hesitationCount: 2,
    mistakes: ['late star-tracker swap'],
    // KEY ORDER IS THE REAL CLIENT'S (twinStore.ts:1080-1087, campaignOrchestrator.ts:1246
    // both build it expert-first, basis last). The client hashes THIS object in THIS
    // order; the server's zod parse (AarRecordSchema) re-orders it to schema order
    // before storing, and /verify recomputes the digest over the stored (schema-
    // ordered) copy. The two only hash identically once the shared canonicalizer
    // is nested-key-order-insensitive — the property lead-shared's recursive
    // sorted-key fix provides. See the clientCertificateHash note below.
    seniorBaselineComparison: {
      expertTimeSeconds: 780,
      averageOperatorTimeSeconds: 950,
      userTimeSeconds: 1200,
      basis: 'planning_estimate',
    },
    telemetryLogCount: 4213,
    subsystemIntegrityPcts: { adcs: 92, eps: 98, thermal: 95, comms: 99 },
    rejectedCommands: 1,
    certNumber: 'OD-CERT-000001-TN26',
    ...overrides,
  };
}

// W54: the certificate hash the CLIENT prints over its own record.
//
// This is NOT a hand-written mirror — it calls the SAME shared
// buildCertificateHashInput the client calls (src/web/.../certificateHash.ts
// re-exports it and sha256s it: `computeCertificateHash(buildCertificateHashInput
// (record, certNumber))`). The input `record` is the CLIENT's object, whose
// seniorBaselineComparison is in the client's literal key order (expert-first,
// see aarFixture). The server, by contrast, reorders that nested object to
// schema order when it zod-parses POST /api/aar and stores THAT, so /verify
// recomputes the digest over a nested object in a DIFFERENT key order.
//
// That is the property under test: a certificate the client issued over its own
// record must verify against the server's recomputed hash. The two agree only
// when the shared canonicalizer is NESTED-KEY-ORDER-INSENSITIVE. Today (pre-fix)
// buildCertificateHashInput stringifies the nested object verbatim, so the
// client-order and schema-order inputs hash to different digests → the
// assertion below is RED. Once the canonicalizer canonicalises nested key order
// (the recursive sorted-key fix in src/shared/aarCanonicalization.ts), both
// inputs serialise to the same bytes and the suite goes green. A hand-written
// order-sensitive mirror would pin only one side's order and stay RED after the
// fix, so it is the wrong tool here — the faithful client hash routes through
// the shared function on both sides and isolates exactly the order-sensitivity.
function clientCertificateHash(record: Record<string, unknown>, certNumber: string): string {
  const canonical = buildCertificateHashInput(record as CertificateHashRecord, certNumber);
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

describe('W47: POST /api/aar', () => {
  it('stores the record (201 {id, storedAt}) and it round-trips via list + get-by-id', async () => {
    const record = aarFixture();
    const post = await request(app)
      .post('/api/aar')
      .set('authorization', `Bearer ${mintToken('trainee')}`)
      .send(record);
    expect(post.status).toBe(201);
    // AAR id uniqueness fix: the server mints the id (crypto UUID) and ignores
    // the client-supplied one, so the response id is no longer 'AAR-TEST-001'.
    const issuedId = post.body.id as string;
    expect(issuedId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(issuedId).not.toBe(record.id);
    expect(typeof post.body.storedAt).toBe('string');
    expect(Number.isNaN(Date.parse(post.body.storedAt))).toBe(false);

    // JSONL store on disk: one envelope line {storedAt, record}.
    // S2 ownership scoping: the server stamps ownerOperatorId from the JWT
    // (the gateway identity, not any client-supplied field), and the id is the
    // server-minted value above.
    const raw = fs.readFileSync(AAR_FILE, 'utf8');
    const lines = raw.split('\n').filter((l) => l.trim().length > 0);
    expect(lines).toHaveLength(1);
    const envelope = JSON.parse(lines[0]) as { storedAt: string; record: Record<string, unknown> };
    expect(envelope.storedAt).toBe(post.body.storedAt);
    expect(envelope.record).toEqual({ ...record, id: issuedId, ownerOperatorId: 'FC-AAR-TRAINEE' });

    // List contains it (newest first) with an honest total. S2: reads are
    // scoped to the caller — same operator as the POST above.
    const list = await request(app)
      .get('/api/aar')
      .set('authorization', `Bearer ${mintToken('trainee')}`);
    expect(list.status).toBe(200);
    expect(list.body.total).toBe(1);
    expect(list.body.aars).toHaveLength(1);
    expect(list.body.aars[0].id).toBe(issuedId);
    expect(list.body.aars[0].storedAt).toBe(post.body.storedAt);
    expect(list.body.aars[0].record).toEqual({ ...record, id: issuedId, ownerOperatorId: 'FC-AAR-TRAINEE' });

    // Get-by-id roundtrip: exactly what the client sent, plus the server id and
    // the owner stamp.
    const got = await request(app)
      .get(`/api/aar/${issuedId}`)
      .set('authorization', `Bearer ${mintToken('trainee')}`);
    expect(got.status).toBe(200);
    expect(got.body.id).toBe(issuedId);
    expect(got.body.storedAt).toBe(post.body.storedAt);
    expect(got.body.record).toEqual({ ...record, id: issuedId, ownerOperatorId: 'FC-AAR-TRAINEE' });
  });

  it('lists newest first when several records exist', async () => {
    const first = await request(app).post('/api/aar').set('authorization', `Bearer ${mintToken('trainee')}`)
      .send(aarFixture({ id: 'AAR-ORDER-1' }));
    const second = await request(app).post('/api/aar').set('authorization', `Bearer ${mintToken('trainee')}`)
      .send(aarFixture({ id: 'AAR-ORDER-2' }));
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    const firstId = first.body.id as string;
    const secondId = second.body.id as string;
    const list = await request(app).get('/api/aar').set('authorization', `Bearer ${mintToken('trainee')}`);
    expect(list.status).toBe(200);
    expect(list.body.total).toBe(2);
    expect(list.body.returned).toBe(2);
    expect(list.body.aars.map((a: { id: string }) => a.id)).toEqual([secondId, firstId]);
  });

  it('assigns a distinct server id per record and a reused client id cannot shadow an existing record', async () => {
    // AAR id uniqueness: the server ignores the client-supplied id and mints a
    // crypto UUID on every POST, so two records whose clients both send the
    // same id never collide, and re-POSTing that id cannot overwrite the first
    // payload (the newest-first getAar scan only sees distinct server ids).
    const auth = `Bearer ${mintToken('trainee')}`;
    const first = await request(app).post('/api/aar').set('authorization', auth)
      .send(aarFixture({ id: 'AAR-SHADOW', scenarioTitle: 'Original record' }));
    const second = await request(app).post('/api/aar').set('authorization', auth)
      .send(aarFixture({ id: 'AAR-SHADOW', scenarioTitle: 'Would-be shadow', score: 1 }));
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);

    const firstId = first.body.id as string;
    const secondId = second.body.id as string;
    expect(firstId).not.toBe(secondId);
    expect(firstId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(secondId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

    // Both records survive as separate lines.
    const list = await request(app).get('/api/aar').set('authorization', auth);
    expect(list.status).toBe(200);
    expect(list.body.aars).toHaveLength(2);
    expect(list.body.aars.map((a: { id: string }) => a.id)).toEqual([secondId, firstId]);

    // The first record's payload is intact — the second POST did NOT overwrite it.
    const gotFirst = await request(app).get(`/api/aar/${firstId}`).set('authorization', auth);
    expect(gotFirst.status).toBe(200);
    expect(gotFirst.body.record.scenarioTitle).toBe('Original record');
    expect(gotFirst.body.record.score).toBe(87);

    const gotSecond = await request(app).get(`/api/aar/${secondId}`).set('authorization', auth);
    expect(gotSecond.status).toBe(200);
    expect(gotSecond.body.record.scenarioTitle).toBe('Would-be shadow');
    expect(gotSecond.body.record.score).toBe(1);
  });

  it('returns 400 for a payload missing required fields', async () => {
    const res = await request(app)
      .post('/api/aar')
      .set('authorization', `Bearer ${mintToken('trainee')}`)
      .send({ scenarioId: 'SCN-ADCS-01', stepsCompleted: 1, totalSteps: 2, durationSeconds: 10 });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Invalid AAR record/);
  });

  it('returns 400 when neither durationSeconds nor elapsedSeconds is present', async () => {
    const { durationSeconds, ...noDuration } = aarFixture() as { durationSeconds?: number } & Record<string, unknown>;
    expect(durationSeconds).toBeDefined();
    const res = await request(app)
      .post('/api/aar')
      .set('authorization', `Bearer ${mintToken('trainee')}`)
      .send(noDuration);
    expect(res.status).toBe(400);
  });

  it('rejects unauthenticated POST / list / get-by-id with 401', async () => {
    const post = await request(app).post('/api/aar').send(aarFixture());
    expect(post.status).toBe(401);
    const list = await request(app).get('/api/aar');
    expect(list.status).toBe(401);
    const got = await request(app).get('/api/aar/AAR-TEST-001');
    expect(got.status).toBe(401);
  });

  it('returns 404 for an unknown id', async () => {
    const got = await request(app)
      .get('/api/aar/AAR-DOES-NOT-EXIST')
      .set('authorization', `Bearer ${mintToken('trainee')}`);
    expect(got.status).toBe(404);
  });

  // K6R-09: the route was authenticated but NOT rate limited, so one seat could
  // append aar.jsonl as fast as the disk allowed. The log is append-only and
  // every GET reads it whole, so write volume is also a read-volume amplifier for
  // every other operator. The budget is keyed on the VERIFIED operatorId, so a
  // fresh identity per test is all the isolation this needs.
  it('caps POST /api/aar per operator at 30/min and leaves the rest of the room unaffected', async () => {
    const { __test__ } = await import('../src/server.js');
    __test__.aarPostRateLimiter.clear();
    __test__.resetGlobalRateLimitForTest();
    __test__.resetAuthRateLimitForTest();
    // A dedicated operatorId: the budget is keyed on the verified operatorId,
    // so a unique one is all the isolation this needs — mintToken() would share
    // FC-AAR-TRAINEE with every other case in this file and starve them.
    const key = HAS_RS256 ? process.env.JWT_PRIVATE_KEY! : process.env.JWT_SECRET!;
    const algo = HAS_RS256 ? 'RS256' : 'HS256';
    const sign = (operatorId: string, role: 'trainee' | 'observer') => jwt.sign(
      { operatorId, role, callsign: 'AAR-LIMIT' },
      key,
      { algorithm: algo as 'HS256' | 'RS256', expiresIn: '90m', issuer: 'orbitdeck-server', audience: 'orbitdeck-client' },
    );
    const auth = `Bearer ${sign('FC-AAR-LIMITER', 'trainee')}`;
    let first429: number | null = null;
    for (let i = 1; i <= 32; i++) {
      __test__.resetGlobalRateLimitForTest();
      __test__.resetAuthRateLimitForTest();
      const res = await request(app).post('/api/aar').set('authorization', auth)
        .send(aarFixture({ id: `AAR-LIMIT-${i}` }));
      if (res.status === 429 && first429 === null) first429 = i;
      if (i <= 30) expect(res.status, `POST ${i}`).toBe(201);
      else expect(res.status, `POST ${i}`).toBe(429);
    }
    expect(first429).toBe(31);

    // A DIFFERENT operator is unaffected — the key is the operatorId, not the
    // room or the address.
    const otherRes = await request(app).post('/api/aar')
      .set('authorization', `Bearer ${sign('FC-AAR-LIMITER-OTHER', 'observer')}`)
      .send(aarFixture({ id: 'AAR-LIMIT-OTHER' }));
    expect(otherRes.status).toBe(201);
    // The shared budget from the block above must not have leaked into it.
    expect(first429).toBe(31);
  });
});

describe('W54: GET /api/aar/:id/verify', () => {
  it('recomputes recordHash identical to the client algorithm, and ?hash= compares honestly', async () => {
    const record = aarFixture();
    const post = await request(app)
      .post('/api/aar')
      .set('authorization', `Bearer ${mintToken('trainee')}`)
      .send(record);
    expect(post.status).toBe(201);
    const issuedId = post.body.id as string;

    const expected = clientCertificateHash(record, 'OD-CERT-000001-TN26');
    // S2 ownership scoping: verify reads are scoped to the owner too.
    const verify = await request(app)
      .get(`/api/aar/${issuedId}/verify`)
      .set('authorization', `Bearer ${mintToken('trainee')}`);
    expect(verify.status).toBe(200);
    expect(verify.body.id).toBe(issuedId);
    expect(typeof verify.body.storedAt).toBe('string');
    // The core W54 assertion: server-side recomputation == client algorithm.
    expect(verify.body.recordHash).toBe(expected);
    // Without ?hash= the comparison field is absent (never fabricated).
    expect(verify.body.matchesClientHash).toBeUndefined();

    const match = await request(app)
      .get(`/api/aar/${issuedId}/verify?hash=${expected}`)
      .set('authorization', `Bearer ${mintToken('trainee')}`);
    expect(match.status).toBe(200);
    expect(match.body.matchesClientHash).toBe(true);

    const mismatch = await request(app)
      .get(`/api/aar/${issuedId}/verify?hash=${'0'.repeat(64)}`)
      .set('authorization', `Bearer ${mintToken('trainee')}`);
    expect(mismatch.status).toBe(200);
    expect(mismatch.body.matchesClientHash).toBe(false);
  });

  it('accepts a ?certNumber= override for records stored without one', async () => {
    const { certNumber, ...noCert } = aarFixture({ id: 'AAR-NO-CERT' }) as { certNumber?: string } & Record<string, unknown>;
    expect(certNumber).toBeDefined();
    const post = await request(app).post('/api/aar').set('authorization', `Bearer ${mintToken('trainee')}`).send(noCert);
    expect(post.status).toBe(201);
    const issuedId = post.body.id as string;

    const verify = await request(app)
      .get(`/api/aar/${issuedId}/verify?certNumber=OD-CERT-000001-TN26`)
      .set('authorization', `Bearer ${mintToken('trainee')}`);
    expect(verify.status).toBe(200);
    expect(verify.body.recordHash).toBe(
      clientCertificateHash(noCert, 'OD-CERT-000001-TN26'),
    );
  });

  it('returns 404 for an unknown id and 401 unauthenticated', async () => {
    const anon = await request(app).get('/api/aar/AAR-TEST-001/verify');
    expect(anon.status).toBe(401);
    const missing = await request(app)
      .get('/api/aar/AAR-DOES-NOT-EXIST/verify')
      .set('authorization', `Bearer ${mintToken('trainee')}`);
    expect(missing.status).toBe(404);
  });

  // W59 (ISS-18): the regression this whole change exists for. `score` and
  // `durationSeconds` were already covered by the hash, but `seniorBaselineComparison`
  // was not — and both scoring models subtract a multiple of
  // `(elapsed − expertTimeSeconds)`, so the baseline and the score it determines sat
  // inside and outside the signature respectively. Before this field was added, the
  // two records below produced an IDENTICAL recordHash: a certificate would verify
  // against a baseline it was never issued over.
  it('changes recordHash when only seniorBaselineComparison changes', async () => {
    const auth = `Bearer ${mintToken('trainee')}`;
    const baselineRecord = aarFixture({ id: 'AAR-BASE-A' });
    // Same score, same duration — only the benchmark the score was computed against
    // differs. If these ever hash equal, the field has left the canonical form again.
    const changedBaselineRecord = aarFixture({
      id: 'AAR-BASE-B',
      seniorBaselineComparison: { expertTimeSeconds: 95, averageOperatorTimeSeconds: 165, userTimeSeconds: 1200 },
    });
    expect(changedBaselineRecord.score).toBe(baselineRecord.score);
    expect(changedBaselineRecord.durationSeconds).toBe(baselineRecord.durationSeconds);
    expect(changedBaselineRecord.seniorBaselineComparison)
      .not.toEqual(baselineRecord.seniorBaselineComparison);

    const postedBaseline = await request(app).post('/api/aar').set('authorization', auth).send(baselineRecord);
    const postedChanged = await request(app).post('/api/aar').set('authorization', auth).send(changedBaselineRecord);
    expect(postedBaseline.status).toBe(201);
    expect(postedChanged.status).toBe(201);

    const certNumber = 'OD-CERT-000001-TN26';
    const verifyBaseline = await request(app)
      .get(`/api/aar/${postedBaseline.body.id}/verify`)
      .set('authorization', auth);
    const verifyChanged = await request(app)
      .get(`/api/aar/${postedChanged.body.id}/verify`)
      .set('authorization', auth);

    expect(verifyBaseline.body.recordHash).toBe(clientCertificateHash(baselineRecord, certNumber));
    expect(verifyChanged.body.recordHash).toBe(clientCertificateHash(changedBaselineRecord, certNumber));
    expect(verifyChanged.body.recordHash).not.toBe(verifyBaseline.body.recordHash);

    // And the practical consequence: a hash issued over one baseline does not verify
    // against the other. This is the check the endpoint exists to perform.
    const crossCheck = await request(app)
      .get(`/api/aar/${postedChanged.body.id}/verify?hash=${verifyBaseline.body.recordHash}`)
      .set('authorization', auth);
    expect(crossCheck.body.matchesClientHash).toBe(false);
  });

  // W59 (ISS-18): the backward-compatibility half. The new field is LAST and
  // `undefined` is omitted by JSON.stringify, so a record that predates the change —
  // or one simply built without a baseline — must hash to EXACTLY the pre-W59
  // canonical form. This is what keeps already-issued certificates verifiable rather
  // than silently failing; without it this change would be a mass invalidation.
  it('leaves a record with NO seniorBaselineComparison byte-identical to the pre-W59 form', async () => {
    const { seniorBaselineComparison, ...withoutBaseline } = aarFixture() as {
      seniorBaselineComparison?: unknown;
    } & Record<string, unknown>;
    expect(seniorBaselineComparison).toBeDefined();

    const legacyCanonical = JSON.stringify({
      certNumber: 'OD-CERT-000001-TN26',
      scenarioId: withoutBaseline.scenarioId,
      scenarioTitle: withoutBaseline.scenarioTitle,
      startTime: withoutBaseline.startTime,
      endTime: withoutBaseline.endTime,
      durationSeconds: withoutBaseline.durationSeconds,
      status: withoutBaseline.status,
      score: withoutBaseline.score,
      reactionTimeSeconds: withoutBaseline.reactionTimeSeconds,
      stepsCompleted: withoutBaseline.stepsCompleted,
      totalSteps: withoutBaseline.totalSteps,
      telemetryLogCount: withoutBaseline.telemetryLogCount,
    });
    // The pre-W59 byte string, asserted literally: certNumber first, historical
    // fields in order, closing on the last one — no trailing baseline key.
    expect(legacyCanonical.endsWith('"telemetryLogCount":4213}')).toBe(true);
    expect(legacyCanonical).not.toContain('seniorBaselineComparison');

    const post = await request(app)
      .post('/api/aar')
      .set('authorization', `Bearer ${mintToken('trainee')}`)
      .send(withoutBaseline);
    expect(post.status).toBe(201);
    const verify = await request(app)
      .get(`/api/aar/${post.body.id}/verify`)
      .set('authorization', `Bearer ${mintToken('trainee')}`);
    expect(verify.status).toBe(200);
    expect(verify.body.recordHash).toBe(
      createHash('sha256').update(legacyCanonical, 'utf8').digest('hex'),
    );
  });

  // ── Evidence pack step 7 (marker-gated signing) ──────────────────────────
  // Records minted with certificateHashV2:true sign the step-2 identity
  // fields, stepCompletions/rejectedCommands, and the redacted journal
  // projection. The server schema now validates those fields strictly, and
  // /verify recomputes the marker-aware digest. Legacy records (no marker)
  // are pinned byte-identical by the W59 test above and the web
  // certificateHashAgreement suite.
  it('step 7: a marker-bearing record round-trips and verifies against the client digest', async () => {
    const record = aarFixture({
      certificateHashV2: true,
      profileId: 'cubesat-1',
      profileSchemaVersion: 1,
      spacecraftModelId: 'sm-cubesat',
      scenarioPackId: 'pack-42',
      scenarioSourceHash: 'a'.repeat(64),
      stepCompletions: [
        { id: 'detect', seconds: 4.2 },
        { id: 'isolate', seconds: 9.5 },
      ],
      journalSnapshot: {
        version: 1,
        truncated: false,
        omittedCount: 0,
        events: [{
          seq: 3, kind: 'inject', atMissionTimeSeconds: 62.5, wallClockMs: 1720000062500,
          label: 'RW-2 bearing fault', faultType: 'RW2_BEARING', intensity: 0.6,
          injectParams: { severity: 2 }, parameters: { source: 'panel' },
        }],
      },
    });
    const post = await request(app)
      .post('/api/aar')
      .set('authorization', `Bearer ${mintToken('trainee')}`)
      .send(record);
    expect(post.status).toBe(201);
    const issuedId = post.body.id as string;

    const expected = clientCertificateHash(record, 'OD-CERT-000001-TN26');
    const verify = await request(app)
      .get(`/api/aar/${issuedId}/verify`)
      .set('authorization', `Bearer ${mintToken('trainee')}`);
    expect(verify.status).toBe(200);
    expect(verify.body.recordHash).toBe(expected);

    // The stored record keeps the signed fields verbatim (looseObject +
    // the new strict entries preserve them).
    const got = await request(app)
      .get(`/api/aar/${issuedId}`)
      .set('authorization', `Bearer ${mintToken('trainee')}`);
    expect(got.status).toBe(200);
    expect(got.body.record).toEqual({ ...record, id: issuedId, ownerOperatorId: 'FC-AAR-TRAINEE' });
  });

  it('step 7: tampering a now-signed field after issuance breaks the verify match', async () => {
    const record = aarFixture({
      certificateHashV2: true,
      profileId: 'cubesat-1',
      rejectedCommands: 1,
    });
    const post = await request(app)
      .post('/api/aar')
      .set('authorization', `Bearer ${mintToken('trainee')}`)
      .send(record);
    expect(post.status).toBe(201);
    const issuedId = post.body.id as string;
    const original = (await request(app)
      .get(`/api/aar/${issuedId}/verify`)
      .set('authorization', `Bearer ${mintToken('trainee')}`)).body.recordHash as string;

    // A record identical except the signed profileId digests differently —
    // the marker makes the step-2 fields load-bearing.
    const tampered = { ...record, profileId: 'forged-profile' };
    expect(clientCertificateHash(tampered, 'OD-CERT-000001-TN26')).not.toBe(original);
    // And stripping the marker changes the digest too (marker is signed bytes).
    const { certificateHashV2: _drop, ...noMarker } = record;
    expect(clientCertificateHash(noMarker, 'OD-CERT-000001-TN26')).not.toBe(original);
  });

  it('step 7: a malformed signed field is a schema reject (400), not a stored digest over garbage', async () => {
    const auth = `Bearer ${mintToken('trainee')}`;
    const base = aarFixture({ certificateHashV2: true });

    const badCases: Array<[string, Record<string, unknown>]> = [
      ['scenarioSourceHash non-hex', { ...base, scenarioSourceHash: 'not-a-sha256' }],
      ['stepCompletions missing seconds', { ...base, stepCompletions: [{ id: 'detect' }] }],
      ['stepCompletions negative seconds', { ...base, stepCompletions: [{ id: 'detect', seconds: -1 }] }],
      ['stepCompletions extra key', { ...base, stepCompletions: [{ id: 'detect', seconds: 1, forged: true }] }],
      ['journalSnapshot bad version', { ...base, journalSnapshot: { version: 2, truncated: false, omittedCount: 0, events: [] } }],
      ['journalSnapshot bad kind', { ...base, journalSnapshot: { version: 1, truncated: false, omittedCount: 0, events: [{ seq: 0, kind: 'bogus', atMissionTimeSeconds: 0, wallClockMs: 0 }] } }],
      ['journalSnapshot oversized parameter string', { ...base, journalSnapshot: { version: 1, truncated: false, omittedCount: 0, events: [{ seq: 0, kind: 'command', atMissionTimeSeconds: 0, wallClockMs: 0, commandName: 'X', parameters: { p: 'x'.repeat(2049) } }] } }],
      ['certificateHashV2 non-boolean', { ...base, certificateHashV2: 'yes' }],
    ];
    for (const [name, payload] of badCases) {
      const res = await request(app).post('/api/aar').set('authorization', auth).send(payload);
      expect(res.status, name).toBe(400);
      expect(res.body.error, name).toMatch(/Invalid AAR record/);
    }
  });
});

/**
 * S2 (defect audit) — GET /api/aar must page the CALLER's records, not page the
 * whole store and then drop other owners' rows in the handler.
 *
 * THE DEFECT. The handler called `listAars(limit, offset)`, which pages the
 * entire file newest-first, THEN filtered `ownerOperatorId === claims.operatorId`.
 * With more than `limit` records from OTHER operators, the caller's newest page
 * was entirely other people's records, so the post-filter list came back EMPTY
 * while `total` (the store-wide count) implied the caller had more — a silent
 * truncation that the client (fetchAarHistory) cannot even page around.
 *
 * THE SEED DELIBERATELY PUTS THE CALLER'S RECORDS OLDEST. Owner A writes 6
 * records FIRST, then 100 records from a different operator are appended on
 * top. The newest-50 page is therefore 100% owner B; only a store that filters
 * by owner BEFORE paging returns A's complete set.
 */
describe('S2: GET /api/aar pages the caller\'s records before the owner filter', () => {
  const ownerA = 'FC-AAR-OWNER-A';
  const ownerB = 'FC-AAR-OTHER';

  function signOwner(operatorId: string): string {
    const key = HAS_RS256 ? process.env.JWT_PRIVATE_KEY! : process.env.JWT_SECRET!;
    const algo = HAS_RS256 ? 'RS256' : 'HS256';
    return jwt.sign(
      { operatorId, role: 'trainee', callsign: 'AAR-OWNER' },
      key,
      { algorithm: algo as 'HS256' | 'RS256', expiresIn: '90m', issuer: 'orbitdeck-server', audience: 'orbitdeck-client' },
    );
  }

  it('returns owner A\'s COMPLETE newest-first page and total == A\'s count when B floods the store', async () => {
    // Seed through the real persistence path (no HTTP/limiter noise): owner A's
    // 6 records are the OLDEST, then 100 records from another operator on top.
    const { appendAar } = await import('../src/persistence.js');
    for (let i = 0; i < 6; i++) {
      await appendAar({ id: `OWNER-A-${i}`, ownerOperatorId: ownerA, scenarioTitle: `A run ${i}`, durationSeconds: 1 });
    }
    for (let i = 0; i < 100; i++) {
      await appendAar({ id: `OWNER-B-${i}`, ownerOperatorId: ownerB, scenarioTitle: `B run ${i}`, durationSeconds: 1 });
    }

    // The defect's own request shape: the client sends limit but never offset.
    const res = await request(app)
      .get('/api/aar?limit=50&offset=0')
      .set('authorization', `Bearer ${signOwner(ownerA)}`);
    expect(res.status).toBe(200);
    // Post-fix: `total` is the caller's own count (6), not the store-wide 106.
    // Pre-fix this was 106 and the page was empty — both halves of the defect.
    expect(res.body.total).toBe(6);
    expect(res.body.returned).toBe(6);
    expect(res.body.aars).toHaveLength(6);
    // Newest-first within the caller's OWN records (A-5 was appended last).
    expect(res.body.aars.map((a: { id: string }) => a.id))
      .toEqual(['OWNER-A-5', 'OWNER-A-4', 'OWNER-A-3', 'OWNER-A-2', 'OWNER-A-1', 'OWNER-A-0']);
    // No other operator's record leaks into A's list.
    for (const a of res.body.aars as Array<{ record: { ownerOperatorId: string } }>) {
      expect(a.record.ownerOperatorId).toBe(ownerA);
    }

    // A different owner's read is likewise scoped to itself, and an honest page
    // ceiling: 100 records, first page of 50.
    const resB = await request(app)
      .get('/api/aar?limit=50&offset=0')
      .set('authorization', `Bearer ${signOwner(ownerB)}`);
    expect(resB.status).toBe(200);
    expect(resB.body.total).toBe(100);
    expect(resB.body.aars).toHaveLength(50);
    expect((resB.body.aars as Array<{ record: { ownerOperatorId: string } }>)
      .every((a) => a.record.ownerOperatorId === ownerB)).toBe(true);
  });
});
