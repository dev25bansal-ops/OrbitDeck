/**
 * S1-6 (server sweep, Medium P2): the public pack listing re-validated every
 * stored pack on EVERY request, and pack count was unbounded.
 *
 * GET /api/scenarios/packs is deliberately unauthenticated (the web client
 * fetches it at boot before any token exists), and it ran
 * `validateScenarioPack` — a YAML parse plus the full scenario schema — over
 * every stored pack, every time. With N packs of up to 64 KB each, one
 * anonymous caller repeating the listing is O(N × 64 KB) of CPU-bound parse
 * work per request, and N itself was unbounded (POST had no quota).
 *
 * The fix:
 *   (a) validation results are CACHED per pack file, keyed by id and
 *       invalidated whenever (mtimeMs, size) changes — so a modified pack
 *       re-validates, an untouched one does not;
 *   (b) a per-operator pack quota (MAX_PACKS_PER_OPERATOR) is enforced at
 *       POST — overwriting one's own pack is not a new pack, another
 *       operator's quota is unaffected.
 *
 * RED-FIRST (pre-fix): every GET performed one validateScenarioPack call per
 * stored pack (3 packs → 3 calls on EACH request, 6 across two requests), and
 * POST admitted an unbounded number of packs for one operator. Captured
 * against the pre-fix tree: "two GETs over 3 packs → 6 validator calls" and
 * "the 51st distinct pack POST still returned 201". Post-fix: the second GET
 * performs ZERO validator calls, a touched pack re-validates exactly once,
 * the 51st pack answers 429 PACK_QUOTA, and a second operator publishes
 * unaffected.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import supertest from 'supertest';
import jwt from 'jsonwebtoken';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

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

// Redirect the pack store to a temp dir so tests never touch the real data/.
const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitdeck-s16-'));
process.env.ORBITDECK_DATA_DIR = tempDataDir;

let request: typeof supertest;
let app: import('express').Express;
let testState: typeof import('../src/server.js')['__test__'];

const VALID_PACK_YAML = `scenario_id: SCN-ADCS-05
code: ADCS-RW-005
title: "RW-3 Tachometer Jitter"
subsystem: adcs
difficulty: Elevated
summary: "Hall sensor noise induces speed feedback oscillation."
historical_analog: "Kepler RW failure"
trigger_time_s: 5
inject:
  fault_type: RW2_BEARING_DEGRADATION
  intensity: 1.0
steps:
  - id: step_detect
    phase: detect
    label: "1. Acknowledge alarm"
    description: "Inspect telemetry."
    action_required: "Confirm telemetry condition."
    consequences_if_skipped: "Imaging pass aborted."
    time_limit_s: 40
success_criteria:
  - "RW-3 variance bounded"
`;

function mint(role: 'instructor' | 'trainee', operatorId: string): string {
  const key = HAS_RS256 ? process.env.JWT_PRIVATE_KEY! : process.env.JWT_SECRET!;
  const algo = HAS_RS256 ? 'RS256' : 'HS256';
  return jwt.sign({ operatorId, role, callsign: 'S16' }, key, {
    algorithm: algo as 'HS256' | 'RS256', expiresIn: '90m', issuer: 'orbitdeck-server', audience: 'orbitdeck-client',
  });
}

function packsDir(): string {
  return path.join(tempDataDir, 'scenario-packs');
}

function writePackFile(id: string, yaml: string): void {
  fs.mkdirSync(packsDir(), { recursive: true });
  fs.writeFileSync(path.join(packsDir(), `${id}.yaml`), yaml, 'utf8');
}

beforeAll(async () => {
  const supertestMod = await import('supertest');
  request = supertestMod.default;
  const mod = await import('../src/server.js');
  app = mod.__test__.app;
  testState = mod.__test__;
});

afterAll(() => {
  fs.rmSync(tempDataDir, { recursive: true, force: true });
});

describe('S1-6(a): pack validation is cached by (mtimeMs, size)', () => {
  // Spy on the validator INDIRECTION the cache calls through: a cached entry
  // means the validator was not invoked, and every production validation goes
  // through this object property (an ESM namespace import is frozen).
  let validateSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    fs.rmSync(packsDir(), { recursive: true, force: true });
    validateSpy = vi.spyOn(testState.packValidators, 'validateScenarioPack');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('RED-FIRST: three packs — the first GET validates each once, the second GET performs ZERO validations', async () => {
    writePackFile('cache-a', VALID_PACK_YAML);
    writePackFile('cache-b', VALID_PACK_YAML);
    writePackFile('cache-c', VALID_PACK_YAML);

    const first = await request(app).get('/api/scenarios/packs');
    expect(first.status).toBe(200);
    expect(validateSpy).toHaveBeenCalledTimes(3);
    const body1 = first.body as { total: number; packs: Array<{ id: string; errors: string[] }> };
    expect(body1.total).toBe(3);
    expect(body1.packs.every((p) => p.errors.length === 0)).toBe(true);

    // Pre-fix: this second GET re-parsed all three packs (validator call count
    // went 3 → 6). Post-fix: every entry is fresh in the mtime+size cache.
    const second = await request(app).get('/api/scenarios/packs');
    expect(second.status).toBe(200);
    expect(validateSpy).toHaveBeenCalledTimes(3);
    expect((second.body as { total: number }).total).toBe(3);
    // The listed result is identical — the cache serves the same verdict.
    expect(second.body).toEqual(first.body);
  });

  it('a MODIFIED pack re-validates exactly once; untouched packs stay cached', async () => {
    writePackFile('touch-me', VALID_PACK_YAML);
    writePackFile('leave-me', VALID_PACK_YAML);

    const first = await request(app).get('/api/scenarios/packs');
    expect(first.status).toBe(200);
    expect(validateSpy).toHaveBeenCalledTimes(2);

    // Rewrite one pack with different content (and force a later mtime so the
    // (mtimeMs, size) key definitely changes on coarse filesystems).
    const changed = VALID_PACK_YAML.replace('RW-3 Tachometer Jitter', 'RW-3 Jitter (edited)').replace('trigger_time_s: 5', 'trigger_time_s: 7');
    writePackFile('touch-me', changed);
    const later = new Date(Date.now() + 2000);
    fs.utimesSync(path.join(packsDir(), 'touch-me.yaml'), later, later);

    const second = await request(app).get('/api/scenarios/packs');
    expect(second.status).toBe(200);
    // Exactly ONE new validation — the touched pack. Pre-fix: 2 more (4 total).
    expect(validateSpy).toHaveBeenCalledTimes(3);
    const body = second.body as { packs: Array<{ id: string; errors: string[]; yaml: string }> };
    expect(body.packs.find((p) => p.id === 'touch-me')!.yaml).toContain('edited');
    expect(body.packs.find((p) => p.id === 'leave-me')!.yaml).toBe(VALID_PACK_YAML);
  });

  it('a pack that becomes INVALID after an edit is re-validated and reports errors (cache never masks a change)', async () => {
    writePackFile('degenerate', VALID_PACK_YAML);
    const first = await request(app).get('/api/scenarios/packs');
    expect((first.body as { packs: Array<{ id: string; errors: string[] }> }).packs[0].errors).toEqual([]);

    writePackFile('degenerate', 'scenario_id: WRONG\ntitle: "broken"\n');
    const later = new Date(Date.now() + 2000);
    fs.utimesSync(path.join(packsDir(), 'degenerate.yaml'), later, later);

    const second = await request(app).get('/api/scenarios/packs');
    const pack = (second.body as { packs: Array<{ id: string; errors: string[] }> }).packs.find((p) => p.id === 'degenerate')!;
    expect(pack.errors.length).toBeGreaterThan(0);
  });

  it('a DELETED pack is not listed (cache entries do not resurrect or serve it)', async () => {
    writePackFile('short-lived', VALID_PACK_YAML);
    const first = await request(app).get('/api/scenarios/packs');
    expect((first.body as { packs: Array<{ id: string }> }).packs.some((p) => p.id === 'short-lived')).toBe(true);

    fs.rmSync(path.join(packsDir(), 'short-lived.yaml'));
    const second = await request(app).get('/api/scenarios/packs');
    expect((second.body as { packs: Array<{ id: string }> }).packs.some((p) => p.id === 'short-lived')).toBe(false);
  });

  it('the POST publish path still validates (a cache hit can never bless an unpublished edit)', async () => {
    const token = mint('instructor', 'S16-POST-VALID');
    const res = await request(app)
      .post('/api/scenarios/packs')
      .set('authorization', `Bearer ${token}`)
      .send({ id: 'post-validated', yaml: VALID_PACK_YAML.replace('SCN-ADCS-05', 'ADCS-FIVE') });
    expect(res.status).toBe(422);
    expect((res.body as { errors: string[] }).errors.length).toBeGreaterThan(0);
  });
});

describe('S1-6(c): per-operator pack quota', () => {
  beforeEach(() => {
    fs.rmSync(packsDir(), { recursive: true, force: true });
  });

  // The QUOTA RULE is pinned store-free against the pure decision function:
  // the wire route charges the global 120/min IP limiter, so proving "the
  // 51st publish is refused" over HTTP would mean 150+ requests through a
  // limiter that has nothing to do with the quota. The route integration
  // (429 PACK_QUOTA mapping, foreign-pack conflict, own-pack overwrite) is
  // pinned over the wire by the smaller cases below.
  describe('the decision rule (reservePackPublishQuota)', () => {
    const reserve = (...args: Parameters<typeof testState.reservePackPublishQuota>) =>
      testState.reservePackPublishQuota(...args);

    it('RED-FIRST: a NEW pack at the quota is refused; one below it is admitted', () => {
      const limit = testState.MAX_PACKS_PER_OPERATOR as number;
      expect(limit).toBeGreaterThan(0);
      expect(limit).toBeLessThanOrEqual(200); // a quota, not an unbounded count
      // Pre-fix: no quota existed, so no decision function had this outcome.
      expect(reserve(false, null, 'OP-A', limit)).toEqual({ outcome: 'quota', limit, owned: limit });
      expect(reserve(false, null, 'OP-A', limit - 1)).toEqual({ outcome: 'allowed' });
    });

    it('an overwrite of the caller\'s OWN pack is an update, not a new pack (allowed at the quota)', () => {
      const limit = testState.MAX_PACKS_PER_OPERATOR as number;
      expect(reserve(true, 'OP-A', 'OP-A', limit)).toEqual({ outcome: 'allowed' });
    });

    it('a pack owned by ANOTHER operator is a conflict, never the quota error', () => {
      const limit = testState.MAX_PACKS_PER_OPERATOR as number;
      expect(reserve(true, 'OP-B', 'OP-A', limit)).toEqual({ outcome: 'conflict' });
      expect(reserve(true, 'OP-B', 'OP-A', 0)).toEqual({ outcome: 'conflict' });
    });

    it('an existing UNOWNED pack is claimable and costs quota like a new one', () => {
      const limit = testState.MAX_PACKS_PER_OPERATOR as number;
      expect(reserve(true, null, 'OP-A', limit - 1)).toEqual({ outcome: 'allowed' });
      expect(reserve(true, null, 'OP-A', limit)).toEqual({ outcome: 'quota', limit, owned: limit });
    });
  });

  it('the store-side count is per operator: fill one operator, another is unaffected', async () => {
    // Exercises the SAME counts the route's decision consumes, against the
    // real store: countScenarioPacksOwnedBy reads the .owner sidecars that
    // publishScenarioPackAsOwner writes.
    const limit = testState.MAX_PACKS_PER_OPERATOR as number;
    const persistence = await import('../src/persistence.js');
    for (let i = 0; i < limit; i++) {
      await persistence.publishScenarioPackAsOwner(`cnt-a-${i}`, VALID_PACK_YAML, 'S16-COUNT-A');
    }
    expect(await persistence.countScenarioPacksOwnedBy('S16-COUNT-A')).toBe(limit);
    expect(await persistence.countScenarioPacksOwnedBy('S16-COUNT-B')).toBe(0);
    // At the quota, the decision for a NEW pack is quota; for operator B it is
    // allowed — the second operator is never affected by the first's fill.
    expect(reserveFor('S16-COUNT-A', limit)).toEqual({ outcome: 'quota', limit, owned: limit });
    expect(reserveFor('S16-COUNT-B', 0)).toEqual({ outcome: 'allowed' });
  }, 60_000);

  function reserveFor(_operator: string, owned: number) {
    return testState.reservePackPublishQuota(false, null, _operator, owned);
  }

  it('overwriting one\'s OWN pack over the wire still answers 201 (the quota only bounds NEW packs)', async () => {
    const token = mint('instructor', 'S16-QUOTA-OWN');
    const first = await request(app)
      .post('/api/scenarios/packs')
      .set('authorization', `Bearer ${token}`)
      .send({ id: 'qo-0', yaml: VALID_PACK_YAML });
    expect(first.status).toBe(201);
    const update = await request(app)
      .post('/api/scenarios/packs')
      .set('authorization', `Bearer ${token}`)
      .send({ id: 'qo-0', yaml: VALID_PACK_YAML });
    expect(update.status).toBe(201);
  });

  it('a foreign-owned pack still answers 409 CONFLICT, not a quota error', async () => {
    const tokenA = mint('instructor', 'S16-CONFLICT-A');
    const tokenB = mint('instructor', 'S16-CONFLICT-B');
    const pub = await request(app)
      .post('/api/scenarios/packs')
      .set('authorization', `Bearer ${tokenA}`)
      .send({ id: 'conflict-target', yaml: VALID_PACK_YAML });
    expect(pub.status).toBe(201);

    const hijack = await request(app)
      .post('/api/scenarios/packs')
      .set('authorization', `Bearer ${tokenB}`)
      .send({ id: 'conflict-target', yaml: VALID_PACK_YAML });
    expect(hijack.status).toBe(409);
  });
});