/**
 * ENH-04/ENH-05 tests:
 *   - Scenario pack routes (GET list, POST publish with server-side schema
 *     validation, instructor-only RBAC, 422 error lists, DELETE).
 *   - validateScenarioPack contract with the web app's loader validator.
 *   - ENH-05 metrics: socket handshake failures, room lifecycle totals,
 *     inject→alarm latency histogram, ESA-ADB index hit/miss counters.
 *
 * supertest + local token minting, same pattern as metrics.test.ts. This file
 * makes ~12 HTTP requests — under the global 120/min limiter.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import jwt from 'jsonwebtoken';
import fs from 'fs';
import path from 'path';
import os from 'os';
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
const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitdeck-pack-tests-'));
process.env.ORBITDECK_DATA_DIR = tempDataDir;

let request: typeof import('supertest').default;
let app: import('express').Express;
let testState: typeof import('../src/server.js')['__test__'];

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

function mint(role: 'instructor' | 'trainee' | 'observer', operatorId: string): string {
  const key = HAS_RS256 ? process.env.JWT_PRIVATE_KEY! : process.env.JWT_SECRET!;
  const algo = HAS_RS256 ? 'RS256' : 'HS256';
  return jwt.sign({ operatorId, role, callsign: 'MX' }, key, {
    algorithm: algo as 'HS256' | 'RS256', expiresIn: '90m', issuer: 'orbitdeck-server', audience: 'orbitdeck-client',
  });
}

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

const INVALID_PACK_YAML = `scenario_id: WRONG
title: "Missing required fields"
`;

describe('ENH-04: validateScenarioPack (server-side schema mirror)', () => {
  it('accepts a fully valid scenario YAML with zero errors', () => {
    expect(testState.validateScenarioPack(VALID_PACK_YAML)).toEqual([]);
  });

  it('reports path-qualified errors for missing required fields', () => {
    const errors = testState.validateScenarioPack(INVALID_PACK_YAML);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some((e) => e.includes('required field missing'))).toBe(true);
  });

  it('rejects malformed YAML with a parse error', () => {
    // Unbalanced flow indicators + bad indentation — the yaml package throws on this
    // (plain-string scalars like ":::x" do NOT throw, they parse as strings, and
    // the validator's mapping check catches those instead).
    const errors = testState.validateScenarioPack('a: [1, 2\nb: }{');
    expect(errors.some((e) => e.includes('yaml parse error') || e.includes('must be a mapping'))).toBe(true);
  });

  it('enforces the SCN-<SUBSYSTEM>-<NN> scenario_id pattern', () => {
    const bad = VALID_PACK_YAML.replace('SCN-ADCS-05', 'ADCS-FIVE');
    const errors = testState.validateScenarioPack(bad);
    expect(errors.some((e) => e.startsWith('/scenario_id:'))).toBe(true);
  });

  it('rejects lowercase canonical IDs that the formal schema does not permit', () => {
    const errors = testState.validateScenarioPack(VALID_PACK_YAML.replace('SCN-ADCS-05', 'scn-adcs-05'));
    expect(errors).toContain('/scenario_id: must match SCN-<SUBSYSTEM>-<NN> (e.g. SCN-ADCS-01)');
  });
});

describe('ENH-04: scenario pack routes', () => {
  it('GET /api/scenarios/packs lists published packs with validation status', async () => {
    const token = mint('instructor', 'FC-PACK-INST');
    const publish = await request(app)
      .post('/api/scenarios/packs')
      .set('authorization', `Bearer ${token}`)
      .send({ id: 'adcs-rw-005', yaml: VALID_PACK_YAML });
    expect(publish.status).toBe(201);

    const list = await request(app).get('/api/scenarios/packs');
    expect(list.status).toBe(200);
    const body = list.body as { total: number; packs: Array<{ id: string; errors: string[] }> };
    expect(body.total).toBeGreaterThanOrEqual(1);
    const published = body.packs.find((p) => p.id === 'adcs-rw-005');
    expect(published).toBeDefined();
    expect(published!.errors).toEqual([]);
  });

  it('POST rejects invalid YAML with 422 and the full error list', async () => {
    const token = mint('instructor', 'FC-PACK-INST');
    const res = await request(app)
      .post('/api/scenarios/packs')
      .set('authorization', `Bearer ${token}`)
      .send({ id: 'invalid-pack', yaml: INVALID_PACK_YAML });
    expect(res.status).toBe(422);
    const body = res.body as { errors: string[] };
    expect(Array.isArray(body.errors)).toBe(true);
    expect(body.errors.length).toBeGreaterThan(0);
  });

  it('POST rejects non-instructor roles with 403 (RBAC)', async () => {
    const trainee = mint('trainee', 'FC-PACK-TRN');
    const res = await request(app)
      .post('/api/scenarios/packs')
      .set('authorization', `Bearer ${trainee}`)
      .send({ id: 'trainee-attempt', yaml: VALID_PACK_YAML });
    expect(res.status).toBe(403);
  });

  it('POST rejects path-traversal pack ids with 400', async () => {
    const token = mint('instructor', 'FC-PACK-INST');
    const res = await request(app)
      .post('/api/scenarios/packs')
      .set('authorization', `Bearer ${token}`)
      .send({ id: '../evil', yaml: VALID_PACK_YAML });
    expect(res.status).toBe(400);
  });

  it('POST rejects unauthenticated callers with 401', async () => {
    const res = await request(app)
      .post('/api/scenarios/packs')
      .send({ id: 'anon', yaml: VALID_PACK_YAML });
    expect(res.status).toBe(401);
  });

  it('DELETE removes a pack (instructor) and 404s on the second call', async () => {
    const token = mint('instructor', 'FC-PACK-INST');
    await request(app)
      .post('/api/scenarios/packs')
      .set('authorization', `Bearer ${token}`)
      .send({ id: 'to-delete', yaml: VALID_PACK_YAML });
    const del = await request(app)
      .delete('/api/scenarios/packs/to-delete')
      .set('authorization', `Bearer ${token}`);
    expect(del.status).toBe(204);
    const again = await request(app)
      .delete('/api/scenarios/packs/to-delete')
      .set('authorization', `Bearer ${token}`);
    expect(again.status).toBe(404);
  });

  it('A-5: a different instructor cannot delete another instructor\'s pack', async () => {
    const instructorA = mint('instructor', 'FC-PACK-OWNER-A');
    const instructorB = mint('instructor', 'FC-PACK-INTRUDER-B');
    const pub = await request(app)
      .post('/api/scenarios/packs')
      .set('authorization', `Bearer ${instructorA}`)
      .send({ id: 'owned-by-a', yaml: VALID_PACK_YAML });
    expect(pub.status).toBe(201);

    // Instructor B (not the creator) is forbidden.
    const denied = await request(app)
      .delete('/api/scenarios/packs/owned-by-a')
      .set('authorization', `Bearer ${instructorB}`);
    expect(denied.status).toBe(403);

    // The pack survives the denied attempt (still deletable by its owner).
    const list = await request(app).get('/api/scenarios/packs');
    expect((list.body as { packs: Array<{ id: string }> }).packs.some((p) => p.id === 'owned-by-a')).toBe(true);

    // The original creator succeeds.
    const allowed = await request(app)
      .delete('/api/scenarios/packs/owned-by-a')
      .set('authorization', `Bearer ${instructorA}`);
    expect(allowed.status).toBe(204);
  });

  it('ADV-10: a different instructor cannot OVERWRITE another instructor\'s pack', async () => {
    // The D-49 sibling defect: POST rewrote the body AND the `.owner` sidecar
    // unconditionally while DELETE was owner-guarded. Instructor B could
    // clobber instructor A's fault-routing YAML (which the client compiles and
    // injects) and simultaneously steal delete rights.
    const instructorA = mint('instructor', 'FC-PACK-OVW-A');
    const instructorB = mint('instructor', 'FC-PACK-OVW-B');
    const pub = await request(app)
      .post('/api/scenarios/packs')
      .set('authorization', `Bearer ${instructorA}`)
      .send({ id: 'ovw-target', yaml: VALID_PACK_YAML });
    expect(pub.status).toBe(201);

    // B tries to publish over A's pack id.
    const hijack = await request(app)
      .post('/api/scenarios/packs')
      .set('authorization', `Bearer ${instructorB}`)
      .send({ id: 'ovw-target', yaml: VALID_PACK_YAML });
    expect(hijack.status).toBe(409);

    // A's body survived the denied attempt. The public listing deliberately
    // strips `createdBy` (operator identity on an unauthenticated route), so
    // ownership is asserted through the ownership read, not the listing.
    const list = await request(app).get('/api/scenarios/packs');
    const pack = (list.body as { packs: Array<{ id: string; createdBy?: string }> }).packs.find((p) => p.id === 'ovw-target');
    expect(pack).toBeDefined();
    expect(pack!.createdBy).toBeUndefined();
    expect((await testState.getScenarioPackOwnership('ovw-target')).createdBy).toBe('FC-PACK-OVW-A');

    // A can still overwrite their own pack.
    const ownUpdate = await request(app)
      .post('/api/scenarios/packs')
      .set('authorization', `Bearer ${instructorA}`)
      .send({ id: 'ovw-target', yaml: VALID_PACK_YAML });
    expect(ownUpdate.status).toBe(201);

    // And A can still delete it.
    const del = await request(app)
      .delete('/api/scenarios/packs/ovw-target')
      .set('authorization', `Bearer ${instructorA}`);
    expect(del.status).toBe(204);
  });

  it('ADV-10: an unowned pack stays claimable by any instructor (backward compat)', async () => {
    // A pack persisted out-of-band has no `.owner` sidecar. Ownership must not
    // turn into a lock-out: the first instructor to publish it claims it.
    const instructorC = mint('instructor', 'FC-PACK-CLAIM-C');
    fs.writeFileSync(
      path.join(tempDataDir, 'scenario-packs', 'orphan.yaml'),
      VALID_PACK_YAML,
      'utf8',
    );
    const claim = await request(app)
      .post('/api/scenarios/packs')
      .set('authorization', `Bearer ${instructorC}`)
      .send({ id: 'orphan', yaml: VALID_PACK_YAML });
    expect(claim.status).toBe(201);
    const list = await request(app).get('/api/scenarios/packs');
    const pack = (list.body as { packs: Array<{ id: string; createdBy?: string }> }).packs.find((p) => p.id === 'orphan');
    expect(pack!.createdBy).toBeUndefined();
    expect((await testState.getScenarioPackOwnership('orphan')).createdBy).toBe('FC-PACK-CLAIM-C');
  });

  it('D-50: the public listing NEVER leaks an instructor operatorId', async () => {
    // The route is intentionally unauthenticated (the web client fetches packs
    // at boot before any token exists), so it used to hand every anonymous
    // caller the `createdBy` of every instructor pack — the identity used for
    // pack ownership and journal authorship. It is now stripped.
    const token = mint('instructor', 'FC-PACK-LEAK-C');
    await request(app)
      .post('/api/scenarios/packs')
      .set('authorization', `Bearer ${token}`)
      .send({ id: 'owner-visible', yaml: VALID_PACK_YAML });
    const list = await request(app).get('/api/scenarios/packs');
    const pack = (list.body as { packs: Array<{ id: string; createdBy?: string }> }).packs.find((p) => p.id === 'owner-visible');
    expect(pack).toBeDefined();
    expect(pack!.createdBy).toBeUndefined();
    // And the body must not contain the operatorId string anywhere.
    expect(JSON.stringify(list.body)).not.toContain('FC-PACK-LEAK-C');
    // Ownership is still recorded, and still enforced.
    expect((await testState.getScenarioPackOwnership('owner-visible')).createdBy).toBe('FC-PACK-LEAK-C');
  });

  it('GET lists an invalid pack (persisted out-of-band) with its errors, never silently', async () => {
    // Write an invalid pack directly to the store dir (bypassing POST validation)
    // to simulate a hand-edited file — the listing must surface its errors.
    fs.writeFileSync(
      path.join(tempDataDir, 'scenario-packs', 'hand-edited.yaml'),
      INVALID_PACK_YAML,
      'utf8',
    );
    const list = await request(app).get('/api/scenarios/packs');
    const body = list.body as { packs: Array<{ id: string; errors: string[] }> };
    const handEdited = body.packs.find((p) => p.id === 'hand-edited');
    expect(handEdited).toBeDefined();
    expect(handEdited!.errors.length).toBeGreaterThan(0);
  });
});

describe('ENH-05: demo-critical metrics', () => {
  // W56: /metrics is gated behind the mission-token auth (server.ts
  // app.get('/metrics')). The two scrapes below present a token; their bodies
  // are asserted exactly as before, and the unauthenticated 401 contract lives
  // in tests/w56MetricsAuth.test.ts.
  function scrape(): request.Test {
    return request(app)
      .get('/metrics')
      .set('authorization', `Bearer ${mint('instructor', 'FC-ENH05-SCRAPE')}`);
  }

  it('renders the four new metric families on /metrics', async () => {
    const res = await scrape();
    expect(res.status).toBe(200);
    for (const sample of [
      'orbitdeck_room_lifecycle_total{phase="created"} ',
      'orbitdeck_room_lifecycle_total{phase="ended"} ',
      'orbitdeck_room_lifecycle_total{phase="expired"} ',
      'orbitdeck_inject_alarm_ms{quantile="0.5"} ',
      'orbitdeck_inject_alarm_ms{quantile="0.95"} ',
      'orbitdeck_inject_alarm_ms_count ',
      'orbitdeck_esaadb_index_lookups_total{outcome="hit"} ',
      'orbitdeck_esaadb_index_lookups_total{outcome="miss"} ',
    ]) {
      expect(res.text).toContain(sample);
    }
  });

  it('room creation increments the created lifecycle counter', async () => {
    const token = mint('instructor', 'FC-LIFE-INST');
    const before = testState.roomLifecycleTotal.created;
    const res = await request(app)
      .post('/api/rooms')
      .set('authorization', `Bearer ${token}`)
      .send({ roomId: 'LIFECYCLE-ROOM-1', scenarioId: 'SCN-ADCS-01', spacecraftId: 'pixxel-firefly-01' });
    expect(res.status).toBe(201);
    expect(testState.roomLifecycleTotal.created).toBe(before + 1);
  });

  it('stale-session sweep increments the expired counter', () => {
    const before = testState.roomLifecycleTotal.expired;
    // Create a room, backdate it past the 24h hard lifetime, sweep.
    const token = mint('instructor', 'FC-SWEEP-INST');
    return request(app)
      .post('/api/rooms')
      .set('authorization', `Bearer ${token}`)
      .send({ roomId: 'SWEEP-ROOM-1', scenarioId: 'SCN-ADCS-01', spacecraftId: 'pixxel-firefly-01' })
      .then(() => {
        const session = testState.activeSessions.get('SWEEP-ROOM-1');
        expect(session).toBeDefined();
        session!.sessionStartTime = Date.now() - 25 * 3600 * 1000; // backdate past 24h
        const pruned = (testState as unknown as { sweepStaleSessions: (now?: number) => number }).sweepStaleSessions();
        expect(pruned).toBeGreaterThanOrEqual(1);
        expect(testState.roomLifecycleTotal.expired).toBeGreaterThan(before);
      });
  });

  it('inject→alarm latency samples render as numeric quantiles', async () => {
    // Directly push a sample through the exported counter (the socket path is
    // covered by the room-lifecycle test; here we verify the histogram render).
    const push = testState.injectAlarmLatencySamples;
    push.push(10, 20, 30);
    const res = await scrape();
    const countLine = res.text.split('\n').find((l) => l.startsWith('orbitdeck_inject_alarm_ms_count'));
    expect(countLine).toBeDefined();
    expect(Number(countLine!.split(' ').pop())).toBeGreaterThanOrEqual(3);
  });

  it('ESA-ADB index lookups record hits and misses through getEsaAdbIndex', async () => {
    // Drive the real lookup path: build a temp index once (miss), then look up
    // the same channel again (hit) — the exported counters must move.
    const os2 = await import('os');
    const fs2 = await import('fs');
    const p2 = await import('path');
    const tempDir = fs2.mkdtempSync(p2.join(os2.tmpdir(), 'esaadb-metrics-'));
    const channel = 'metrics-probe-ch';
    const csvPath = p2.join(tempDir, `${channel}.csv`);
    // Small multi-line CSV so the index builder has real byte offsets to scan.
    const lines = Array.from({ length: 50 }, (_, i) => `ts_${i},value_${i}`);
    fs2.writeFileSync(csvPath, lines.join('\n') + '\n', 'utf8');

    const missBefore = testState.esaAdbIndexHitsTotal.miss;
    const hitBefore = testState.esaAdbIndexHitsTotal.hit;
    const first = await testState.getEsaAdbIndex(channel, csvPath, 16);
    expect(first).not.toBeNull();
    expect(testState.esaAdbIndexHitsTotal.miss).toBe(missBefore + 1); // build = miss
    const second = await testState.getEsaAdbIndex(channel, csvPath, 16);
    expect(second).not.toBeNull();
    expect(testState.esaAdbIndexHitsTotal.hit).toBe(hitBefore + 1); // cached = hit
    fs2.rmSync(tempDir, { recursive: true, force: true });
  });
});
