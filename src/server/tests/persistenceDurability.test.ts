/**
 * K6R-07 / K6R-08 / K6R-09 — durability of the JSON stores in
 * src/server/src/persistence.ts.
 *
 * These are the tests the durability fixes shipped WITHOUT. All three findings
 * are invisible to a happy-path test: they only misbehave when the process dies
 * mid-write, so every case here INJECTS the failure explicitly (a torn write: a
 * prefix lands on the file, then the write throws, exactly what a full disk or a
 * SIGKILL mid-writeFile leaves behind).
 *
 *   K6R-07 — saveFederatedStore was a bare, off-queue `writeFile(...).catch(() => {})`.
 *            Truncation was swallowed AND loadFederatedStore returns null on a
 *            parse failure, so the entire learned model silently reverted to the
 *            seeded priors with no error anywhere.
 *   K6R-08 — saveOperatorCredentials was a bare, off-queue writeFile straight to
 *            credentials.json. A truncated file makes loadOperatorCredentials
 *            return null, which re-enables the single global bootstrap credential
 *            that D-03 removed.
 *   K6R-09 — aar.jsonl is append-only and was read whole into memory with no
 *            bound. The bound that shipped ANDed the byte gate with the record
 *            gate, so a file of few-but-large records never compacted.
 *
 * ORBITDECK_DATA_DIR points at a temp dir (read at CALL time by getDataDir()).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeAarIndex as __closeAarIndex, indexAar, openAarIndex, getIndexedAar, indexedAarCount } from '../src/aarIndex.js';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitdeck-durability-'));
process.env.ORBITDECK_DATA_DIR = dataDir;

let p: typeof import('../src/persistence.js');

beforeAll(async () => {
  p = await import('../src/persistence.js');
});

afterAll(async () => {
  // G5: the AAR index holds aar-index.db open in the temp data dir; on Windows
  // an open handle makes rmSync fail with EPERM. Close before removing it.
  (await import('../src/aarIndex.js')).closeAarIndex();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

/**
 * Replace fs.promises.writeFile for the duration of `run` so that a write to any
 * path matching `matcher` lands a PARTIAL PREFIX and then throws — the on-disk
 * shape of a process that died mid-write. Both the direct path and the
 * `path.tmp` staging path match, so the test does not assume an implementation
 * detail: what it asserts is that the FINAL file is never the torn one.
 */
async function withTornWrite(
  matcher: (target: string) => boolean,
  run: () => Promise<unknown>,
): Promise<unknown> {
  const real = fs.promises.writeFile;
  fs.promises.writeFile = (async (target: unknown, data: unknown, opts: unknown) => {
    if (matcher(String(target))) {
      await (real as (t: unknown, d: unknown, o: unknown) => Promise<void>)(
        target,
        '{"version":1,"subsy',
        opts,
      );
      throw new Error('EIO: simulated crash mid-write');
    }
    return (real as (t: unknown, d: unknown, o: unknown) => Promise<void>)(target, data, opts);
  }) as typeof fs.promises.writeFile;
  try {
    return await run();
  } finally {
    fs.promises.writeFile = real;
  }
}

const FED = (version: number) => ({
  version,
  subsystems: { adcs: { featureMeans: [1, 2, 3], featureScales: [0.1, 0.2, 0.3], samples: 10 * version } },
});

const CRED = (id: string) => ({ credentialHash: `hash-${id}`, role: 'instructor', createdAt: 1 });

beforeEach(() => {
  fs.rmSync(path.join(dataDir, 'federated-global.json'), { force: true });
  fs.rmSync(path.join(dataDir, 'federated-global.json.tmp'), { force: true });
  fs.rmSync(path.join(dataDir, 'credentials.json'), { force: true });
  fs.rmSync(path.join(dataDir, 'credentials.json.tmp'), { force: true });
  fs.rmSync(path.join(dataDir, 'aar.jsonl'), { force: true });
  fs.rmSync(path.join(dataDir, 'aar.jsonl.tmp'), { force: true });
  // Durability-Mediums checkpoint pins: no checkpoint may leak between cases.
  for (const f of ['session-checkpoint.json', 'session-checkpoint.json.tmp', 'session-checkpoint.json.consumed']) {
    fs.rmSync(path.join(dataDir, f), { force: true });
  }
  // F3: the SQLite accelerator must reset with the file. These tests delete
  // aar.jsonl directly, so an index left over from the previous test would
  // (once the read path serves it) describe records the file no longer has.
  // Closing also clears the module's verification proof (process-lifetime by
  // design). closeAarIndex is idempotent and sync; the afterAll's dynamic
  // import is unnecessary here.
  __closeAarIndex();
  // ...and the index FILE goes with it: closing a handle does not delete the
  // rows, so a later read would rebuild its proof over stale rows the deleted
  // JSONL never had.
  for (const f of ['aar-index.db', 'aar-index.db-journal', 'aar-index.db-wal']) {
    fs.rmSync(path.join(dataDir, f), { force: true });
  }
});

describe('K6R-07 saveFederatedStore durability', () => {
  it('a torn write leaves the PREVIOUS complete store readable (not a truncated one)', async () => {
    await p.saveFederatedStore(FED(1));
    expect((await p.loadFederatedStore())?.version).toBe(1);

    await withTornWrite(
      (t) => t.endsWith('federated-global.json') || t.endsWith('federated-global.json.tmp'),
      () => expect(p.saveFederatedStore(FED(2))).rejects.toThrow(/EIO/),
    );

    // The whole point: loadFederatedStore returns null on a parse failure, so a
    // truncated file is indistinguishable from "never written" — the learned
    // model silently reverts to the seeded priors. It must still be version 1.
    const loaded = await p.loadFederatedStore();
    expect(loaded, 'truncated federated-global.json would silently revert the model').not.toBeNull();
    expect(loaded?.version).toBe(1);
    expect(JSON.parse(fs.readFileSync(path.join(dataDir, 'federated-global.json'), 'utf8')).version).toBe(1);
  });

  it('concurrent saves are SERIALIZED — the later save wins, no interleaving', async () => {
    // Off-queue writes start together, so the fast one lands first and the file
    // ends up holding the EARLIER payload. On the shared queue the order is the
    // call order.
    const order: number[] = [];
    const real = fs.promises.writeFile;
    let delayed = true;
    fs.promises.writeFile = (async (target: unknown, data: unknown, opts: unknown) => {
      if (String(target).includes('federated-global.json') && delayed) {
        delayed = false;
        await new Promise((r) => setTimeout(r, 80));
      }
      return (real as (t: unknown, d: unknown, o: unknown) => Promise<void>)(target, data, opts);
    }) as typeof fs.promises.writeFile;
    try {
      await Promise.all([
        p.saveFederatedStore(FED(1)).then(() => order.push(1)),
        p.saveFederatedStore(FED(2)).then(() => order.push(2)),
      ]);
    } finally {
      fs.promises.writeFile = real;
    }
    expect(order).toEqual([1, 2]);
    expect((await p.loadFederatedStore())?.version).toBe(2);
  });

  it('a successful save leaves no staging file behind', async () => {
    await p.saveFederatedStore(FED(7));
    expect(fs.existsSync(path.join(dataDir, 'federated-global.json.tmp'))).toBe(false);
    expect((await p.loadFederatedStore())?.version).toBe(7);
  });
});

describe('K6R-08 saveOperatorCredentials durability', () => {
  it('a torn write does NOT reset the identity registry to bootstrap mode', async () => {
    const registry = { 'OP-DUR-A': CRED('A'), 'OP-DUR-B': CRED('B') };
    await p.saveOperatorCredentials(registry);
    expect(Object.keys(await p.loadOperatorCredentials() ?? {})).toEqual(['OP-DUR-A', 'OP-DUR-B']);

    await withTornWrite(
      (t) => t.endsWith('credentials.json') || t.endsWith('credentials.json.tmp'),
      () =>
        expect(
          p.saveOperatorCredentials({ ...registry, 'OP-DUR-C': CRED('C') }),
        ).rejects.toThrow(/EIO/),
    );

    // loadOperatorCredentials() === null is the failure mode that re-enables the
    // single global bootstrap credential D-03 removed.
    const loaded = await p.loadOperatorCredentials();
    expect(loaded, 'truncated credentials.json falls back to shared-secret bootstrap').not.toBeNull();
    expect(Object.keys(loaded!).sort()).toEqual(['OP-DUR-A', 'OP-DUR-B']);
  });

  it('a corrupt credentials.json throws (fail closed) instead of returning null', async () => {
    await p.saveOperatorCredentials({ 'OP-CORRUPT': CRED('X') });
    fs.writeFileSync(path.join(dataDir, 'credentials.json'), '{ this is not json', 'utf8');
    await expect(p.loadOperatorCredentials()).rejects.toThrow();
  });

  it('a missing credentials.json returns null (bootstrap mode)', async () => {
    fs.rmSync(path.join(dataDir, 'credentials.json'), { force: true });
    expect(await p.loadOperatorCredentials()).toBeNull();
  });

  it('a successful save replaces the file with no staging residue', async () => {
    await p.saveOperatorCredentials({ 'OP-DUR-1': CRED('1') });
    await p.saveOperatorCredentials({ 'OP-DUR-1': CRED('1'), 'OP-DUR-2': CRED('2') });
    expect(fs.existsSync(path.join(dataDir, 'credentials.json.tmp'))).toBe(false);
    expect(Object.keys((await p.loadOperatorCredentials())!).sort()).toEqual(['OP-DUR-1', 'OP-DUR-2']);
  });
});

describe('K6R-09 aar.jsonl retention', () => {
  it('selects at most AAR_RETAINED_RECORDS, keeping the newest and dropping the oldest', () => {
    const lines = Array.from({ length: p.AAR_RETAINED_RECORDS + 5 }, (_, i) => `line-${i}`);
    const kept = p.selectRetainedAarLines(lines);
    expect(kept).toHaveLength(p.AAR_RETAINED_RECORDS);
    expect(kept[0]).toBe('line-5');
    expect(kept[kept.length - 1]).toBe(`line-${p.AAR_RETAINED_RECORDS + 4}`);
  });

  it('the BYTE budget also binds when the log has FEWER records than the record cap', () => {
    // The regression: with 3 lines of ~17 MiB each the count gate
    // (3 <= AAR_RETAINED_RECORDS) never fired, so the "bounded" log kept
    // growing without limit while every read materialised all of it.
    const chunk = 'x'.repeat(17 * 1024 * 1024);
    const fat = (id: string) => `{"id":"${id}","blob":"${chunk}"}`;
    const budget = 32 * 1024 * 1024;

    // Newest is tiny, so it plus ONE fat record still fits; the second fat
    // record would push the file past the budget and is dropped.
    const kept = p.selectRetainedAarLines([fat('a'), fat('b'), '{"id":"c"}']);
    expect(kept).toHaveLength(2);
    expect(kept[0]).toBe(fat('b'));
    expect(kept[1]).toBe('{"id":"c"}');
    expect(kept.reduce((n, l) => n + Buffer.byteLength(l, 'utf8') + 1, 0)).toBeLessThanOrEqual(budget);

    // A single record that alone exceeds the budget: it is still kept (the
    // newest is never dropped) but nothing older survives.
    const huge = `{"id":"huge","blob":"${'y'.repeat(33 * 1024 * 1024)}"}`;
    expect(p.selectRetainedAarLines([fat('a'), huge, '{"id":"c"}'])).toEqual(['{"id":"c"}']);
  });

  it('appendAar compacts an oversize log back under the byte budget and keeps the newest record', async () => {
    const file = p.getAarFilePath();
    const fat = `{"storedAt":"2026-01-01T00:00:00.000Z","record":{"id":"FAT","blob":"${'x'.repeat(34 * 1024 * 1024)}"}}`;
    fs.writeFileSync(file, fat + '\n', 'utf8');
    expect(fs.statSync(file).size).toBeGreaterThan(32 * 1024 * 1024);

    await p.appendAar({ id: 'NEWEST' });

    expect(fs.statSync(file).size).toBeLessThanOrEqual(32 * 1024 * 1024);
    const kept = fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim().length > 0);
    expect(kept).toHaveLength(1);
    expect((JSON.parse(kept[0]) as { record: { id: string } }).record.id).toBe('NEWEST');
    expect(fs.existsSync(file + '.tmp')).toBe(false);
  });

  it('listAars total counts parseable records correctly even with malformed lines', async () => {
    // DEFECT: listAars().total was computed as two regions [0,end)+[0,offset) that only
    // partition correctly when every line parses. A malformed line at the NEWEST
    // position is double-counted (total inflated); one at the OLDEST is never counted
    // (total deflated). The module explicitly tolerates crash mid-write via
    // parseAarLine() returning null, so this regression guard is load-bearing.
    fs.rmSync(path.join(dataDir, 'aar.jsonl'), { force: true });
    for (let i = 0; i < 5; i++) await p.appendAar({ id: `x${i}` });
    // Inject a torn/malformed line at the NEWEST position (simulates crash mid-append)
    fs.appendFileSync(path.join(dataDir, 'aar.jsonl'), '{"storedAt":"2026-01-01T00:00:00.000Z","record":{', 'utf8');
    const page = await p.listAars(10, 1); // offset 1 → skip newest (malformed)
    // Total must count exactly the 5 parseable records, not inflate to 6 by double-counting
    expect(page.total).toBe(5);
    expect(page.aars.length).toBe(5); // x4..x0 all parseable, limit=10 covers all

    fs.rmSync(path.join(dataDir, 'aar.jsonl'), { force: true });
    // Malformed line at the OLDEST position (head of file)
    fs.writeFileSync(path.join(dataDir, 'aar.jsonl'), '{broken\n', 'utf8');
    for (let i = 0; i < 5; i++) await p.appendAar({ id: `y${i}` });
    const page2 = await p.listAars(10, 1); // offset 1 → skip newest (y4)
    expect(page2.total).toBe(5); // still 5 parseable, not undercounted
    expect(page2.aars.map((e) => e.record.id)).toEqual(['y3', 'y2', 'y1', 'y0']);
  });

  it('listAars pages by offset from the end and reports an honest total', async () => {
    for (let i = 0; i < 7; i++) await p.appendAar({ id: `R${i}` });
    const page0 = await p.listAars(3, 0);
    expect(page0.total).toBe(7);
    expect(page0.aars.map((e) => e.record.id)).toEqual(['R6', 'R5', 'R4']);
    const page1 = await p.listAars(3, 3);
    expect(page1.total).toBe(7);
    expect(page1.aars.map((e) => e.record.id)).toEqual(['R3', 'R2', 'R1']);
    const page2 = await p.listAars(3, 6);
    expect(page2.total).toBe(7);
    expect(page2.aars.map((e) => e.record.id)).toEqual(['R0']);
  });

  it('getAar finds a record by id without materialising the whole log', async () => {
    for (let i = 0; i < 5; i++) await p.appendAar({ id: `G${i}` });
    expect((await p.getAar('G0'))?.record.id).toBe('G0');
    expect((await p.getAar('G4'))?.record.id).toBe('G4');
    expect(await p.getAar('G-MISSING')).toBeUndefined();
  });
});

/**
 * Item 1 MED — torn-line poisoning (persistence.ts appendAar).
 *
 * A process that dies mid-appendFile leaves a torn final line: partial JSON,
 * no trailing newline. The NEXT appendAar wrote its complete JSON + '\n'
 * directly after those torn bytes, so the new (valid) record landed ON the
 * malformed line and parseAarLine null-skipped BOTH forever — one crash
 * silently lost two records. These pins seed the torn tail explicitly (the
 * on-disk shape of SIGKILL mid-write) and require the next append to be
 * readable again, with the complete records before the tear intact.
 *
 * RED pre-fix: the appended record merges onto the torn line and listAars /
 * getAar cannot see it.
 */
describe('Item 1 — torn aar.jsonl tail must not poison the next append', () => {
  const envelope = (id: string) =>
    JSON.stringify({ storedAt: '2026-01-01T00:00:00.000Z', record: { id } });

  it('a torn tail (no newline, partial JSON) does not swallow the next append', async () => {
    fs.writeFileSync(
      path.join(dataDir, 'aar.jsonl'),
      `${envelope('TORN-OLD-1')}\n${envelope('TORN-OLD-2')}\n{"storedAt":"2026-01-01T00:00:00.000Z","record":{"id":"TORN`,
      'utf8',
    );

    await p.appendAar({ id: 'TORN-NEW' });

    const page = await p.listAars(10, 0);
    expect(page.aars.map((e) => e.record.id)).toContain('TORN-NEW');
    expect(page.aars.map((e) => e.record.id)).toContain('TORN-OLD-1');
    expect(page.aars.map((e) => e.record.id)).toContain('TORN-OLD-2');
    expect((await p.getAar('TORN-NEW'))?.record.id).toBe('TORN-NEW');
    expect((await p.getAar('TORN-OLD-2'))?.record.id).toBe('TORN-OLD-2');
  });

  it('a second append after the separator also survives (repair sticks, no re-poisoning)', async () => {
    fs.writeFileSync(
      path.join(dataDir, 'aar.jsonl'),
      `${envelope('TORN2-OLD')}\n{"storedAt":"2026-01-01T00:00:00.000Z","rec`,
      'utf8',
    );

    await p.appendAar({ id: 'TORN2-NEW-1' });
    await p.appendAar({ id: 'TORN2-NEW-2' });

    const page = await p.listAars(10, 0);
    expect(page.aars.map((e) => e.record.id)).toEqual(
      expect.arrayContaining(['TORN2-NEW-1', 'TORN2-NEW-2', 'TORN2-OLD']),
    );
    expect((await p.getAar('TORN2-NEW-2'))?.record.id).toBe('TORN2-NEW-2');
  });
});

/**
 * Item 2 MED — retention ghosts (persistence.ts getAar × aarIndex.ts).
 *
 * Byte-compaction keeps <10k lines by BYTES (32 MiB) while the index trim ran
 * BEFORE compaction keeping 10k by COUNT, so getAar's index hit could return a
 * record the JSONL had already dropped — a ghost that listAars (protected by
 * its count-equality proof) never showed. The pin forces the divergence:
 * an index row whose record is absent from the retained file must NOT be
 * served by getAar.
 *
 * RED pre-fix: getAar returns the ghost straight from the index.
 */
describe('Item 2 — getAar must not serve a record compaction dropped from the JSONL', () => {
  it('under a granted proof, an index-only ghost is refused AND healed (row deleted, proof re-grantable)', async () => {
    await p.appendAar({ id: 'GHOST-KEPT' });
    await p.appendAar({ id: 'GHOST-NEWEST' });
    // Arrange VERIFIED state first: the appends withdrew the proof, so grant
    // it with a listAars scan (count equality). The ghost is then indexed
    // UNDER the live proof — the exact reviewer choreography. Pre-fix, the
    // appends had already withdrawn the proof and getAar fell into the
    // pre-existing `else if (hit)` fallthrough, so mutating the new gate back
    // to "return the index hit" kept this pin green.
    const warm = await p.listAars(10, 0);
    expect(warm.aars.map((e) => e.record.id)).toEqual(['GHOST-NEWEST', 'GHOST-KEPT']);
    // The ghost row: present in the index, absent from the authoritative log —
    // the exact state byte-compaction + count-trim used to leave behind.
    openAarIndex(dataDir);
    indexAar({
      id: 'GHOST-DROPPED',
      storedAt: '2026-01-01T00:00:00.000Z',
      ownerOperatorId: null,
      json: JSON.stringify({ id: 'GHOST-DROPPED' }),
    });
    expect(getIndexedAar('GHOST-DROPPED')).toBeDefined();

    // Mutating the gate to "return index hit" makes this return the ghost —
    // RED. Only the proof gate refuses it.
    expect(await p.getAar('GHOST-DROPPED')).toBeUndefined();
    // …and the proof failure HEALS: the ghost row is deleted, not just the
    // proof withdrawn. Pre-heal code left the row immortal (count equality
    // unreachable while it was counted), so this assertion went red forever.
    expect(getIndexedAar('GHOST-DROPPED')).toBeUndefined();
    expect(indexedAarCount()).toBe(2);
    // Records the log actually holds still resolve (via either path).
    expect((await p.getAar('GHOST-KEPT'))?.record.id).toBe('GHOST-KEPT');
    expect((await p.getAar('GHOST-NEWEST'))?.record.id).toBe('GHOST-NEWEST');
    // listAars already refused the ghost; getAar must agree with it — and the
    // proof is re-granted after the heal (no permanent full-scan).
    const page = await p.listAars(10, 0);
    expect(page.aars.map((e) => e.record.id)).not.toContain('GHOST-DROPPED');
    expect(indexedAarCount()).toBe(2);

    // Finding 6 (pin honesty): the assertions above pass on ANY scan, granted
    // proof or not. Prove the heal+grant OBSERVABLY, entered proof-ABSENT
    // through the HEAL path (the only entry where deleting the grant is
    // detectable — a heal entered proof-live leaves the pre-existing proof in
    // place either way, and a clean scan grants via the fast-equality branch):
    //   append (withdraws proof) + divergent ghost → listAars scan-HEALS
    //   (deletes ghost-2) and RE-GRANTS → index a THIRD ghost under the live
    //   proof → getAar refuses it VIA the verified branch AND heals it (row
    //   deleted). Without the re-grant, getAar falls through to the plain
    //   scan — also undefined, but the row SURVIVES.
    // Mutant that reds: deleting `setIndexVerified` from
    // healDivergentIndexFromFreshScan (the single heal+grant point).
    await p.appendAar({ id: 'GHOST-KEPT-3' }); // withdraws the proof; count 3
    indexAar({
      id: 'GHOST-DROPPED-2',
      storedAt: '2026-01-01T00:00:00.000Z',
      ownerOperatorId: null,
      json: JSON.stringify({ id: 'GHOST-DROPPED-2' }),
    });
    expect(indexedAarCount()).toBe(4); // divergent: heal (not fast-equality) must grant
    const rehealed = await p.listAars(10, 0);
    expect(rehealed.aars.map((e) => e.record.id)).not.toContain('GHOST-DROPPED-2');
    expect(getIndexedAar('GHOST-DROPPED-2')).toBeUndefined();
    expect(indexedAarCount()).toBe(3);
    indexAar({
      id: 'GHOST-DROPPED-3',
      storedAt: '2026-01-01T00:00:00.000Z',
      ownerOperatorId: null,
      json: JSON.stringify({ id: 'GHOST-DROPPED-3' }),
    });
    expect(getIndexedAar('GHOST-DROPPED-3')).toBeDefined();
    expect(await p.getAar('GHOST-DROPPED-3')).toBeUndefined();
    expect(getIndexedAar('GHOST-DROPPED-3')).toBeUndefined();
    expect(indexedAarCount()).toBe(3);
  });
});

/**
 * Finding 2 (Medium) — proof denominator: the index count is GLOBAL, so the
 * grant comparison must use the UNFILTERED parseable count, never the
 * owner-scoped `total` (which is the returned page's ceiling). Pre-fix, the
 * primary route always passes an owner (server.ts:3363), so on a multi-owner
 * store the equality could never hold: proof never re-granted (permanent
 * full scans) and the heal ran on every read.
 *
 * RED pre-fix: the two getAar calls below after the heal — without the
 * re-grant the second ghost is answered via the plain fallthrough scan
 * (which never heals), so its row survives and the deletion assertion REDs.
 */
describe('Finding 2 — owner-filtered listAars still grants the global proof', () => {
  it('with two owners, an owner-scoped listAars heals ghosts and re-grants (second ghost healed via the verified branch)', async () => {
    await p.appendAar({ id: 'OWN-A1', ownerOperatorId: 'owner-a' });
    await p.appendAar({ id: 'OWN-B1', ownerOperatorId: 'owner-b' });
    await p.appendAar({ id: 'OWN-A2', ownerOperatorId: 'owner-a' });

    // Ghost under no owner — present in the index, absent from the log.
    indexAar({
      id: 'GHOST-OWNED',
      storedAt: '2026-01-01T00:00:00.000Z',
      ownerOperatorId: 'owner-a',
      json: JSON.stringify({ id: 'GHOST-OWNED', ownerOperatorId: 'owner-a' }),
    });
    expect(getIndexedAar('GHOST-OWNED')).toBeDefined();
    expect(indexedAarCount()).toBe(4); // 3 real + 1 ghost; global ≠ owner-scoped total (2)

    // Owner-scoped read: page + total describe owner-a only…
    const scoped = await p.listAars(10, 0, 'owner-a');
    expect(scoped.total).toBe(2);
    expect(scoped.aars.map((e) => e.record.id)).toEqual(
      expect.arrayContaining(['OWN-A1', 'OWN-A2']),
    );
    expect(scoped.aars.map((e) => e.record.id)).not.toContain('GHOST-OWNED');
    // …and the heal ran against the GLOBAL scan, deleting the ghost.
    expect(getIndexedAar('GHOST-OWNED')).toBeUndefined();
    expect(indexedAarCount()).toBe(3);

    // The grant is observable: a second ghost indexed under the live proof
    // is refused VIA the verified branch and healed (row deleted). Without
    // the Finding-2 grant (owner-filtered denominator), getAar's plain
    // fallthrough scan answers undefined but leaves the row — RED there.
    indexAar({
      id: 'GHOST-OWNED-2',
      storedAt: '2026-01-01T00:00:00.000Z',
      ownerOperatorId: 'owner-a',
      json: JSON.stringify({ id: 'GHOST-OWNED-2' }),
    });
    expect(await p.getAar('GHOST-OWNED-2')).toBeUndefined();
    expect(getIndexedAar('GHOST-OWNED-2')).toBeUndefined();
    expect(indexedAarCount()).toBe(3);
  });
});

/**
 * Finding 3 (Low) — getAar's heal path must RE-GRANT the proof on fresh
 * equality (mirroring listAars), not merely withdraw it. Pre-fix, getAar
 * healed + withdrew and never re-granted; its fallthrough scan neither
 * healed nor granted. The docstring claimed a re-grant that never happened.
 *
 * RED pre-fix: deleting getAar's re-grant leaves the proof withdrawn, so the
 * second ghost below is answered by the plain fallthrough scan (undefined,
 * but the row SURVIVES) — the deletion assertion REDs.
 */
describe('Finding 3 — getAar heal re-grants the proof', () => {
  it('a ghost healed by getAar leaves the proof live — a second ghost is healed via the verified branch', async () => {
    await p.appendAar({ id: 'F3-KEPT' });
    const warm = await p.listAars(10, 0);
    expect(warm.aars.map((e) => e.record.id)).toEqual(['F3-KEPT']);

    indexAar({
      id: 'GHOST-F3-1',
      storedAt: '2026-01-01T00:00:00.000Z',
      ownerOperatorId: null,
      json: JSON.stringify({ id: 'GHOST-F3-1' }),
    });
    // getAar takes the verified branch (proof live from the warm scan),
    // refuses the ghost, and heals it — row deleted (not just proof withdrawn).
    expect(await p.getAar('GHOST-F3-1')).toBeUndefined();
    expect(getIndexedAar('GHOST-F3-1')).toBeUndefined();

    // Finding 3 core: the SHARED heal helper re-grants on fresh equality, so a
    // heal entered proof-ABSENT leaves the proof live. (A heal entered
    // proof-live cannot distinguish grant-vs-persist — the pre-existing proof
    // survives either way — so enter proof-absent: append withdraws, then a
    // diverging scan heals+grants, then a fresh ghost must be refused VIA the
    // verified branch and healed.) Mutant that reds: deleting
    // `setIndexVerified` from healDivergentIndexFromFreshScan — the second
    // ghost below then comes back via the plain fallthrough scan and its row
    // SURVIVES.
    await p.appendAar({ id: 'F3-KEPT-2' }); // withdraws proof; count 2
    indexAar({
      id: 'GHOST-F3-2',
      storedAt: '2026-01-01T00:00:00.000Z',
      ownerOperatorId: null,
      json: JSON.stringify({ id: 'GHOST-F3-2' }),
    });
    const healed = await p.listAars(10, 0); // scan-heal (deletes ghost) + re-grant
    expect(healed.aars.map((e) => e.record.id)).not.toContain('GHOST-F3-2');
    expect(getIndexedAar('GHOST-F3-2')).toBeUndefined();

    indexAar({
      id: 'GHOST-F3-3',
      storedAt: '2026-01-01T00:00:00.000Z',
      ownerOperatorId: null,
      json: JSON.stringify({ id: 'GHOST-F3-3' }),
    });
    expect(await p.getAar('GHOST-F3-3')).toBeUndefined();
    expect(getIndexedAar('GHOST-F3-3')).toBeUndefined();
    expect(indexedAarCount()).toBe(2);
  });
});

/**
 * Finding 5 (Low) — empty-scan guard: a genuinely emptied log (readable-
 * empty) must purge + withdraw; a read failure (absent/unreadable) must
 * purge NOTHING. Distinguished by a stat probe inside the heal — no change
 * to readAarLines' contract for its other callers.
 */
describe('Finding 5 — readable-empty log purges the index; read failure purges nothing', () => {
  it('externally emptied log (0 bytes) heals ghost rows away on the next scan read', async () => {
    await p.appendAar({ id: 'F5-KEPT' });
    // NO warm listAars: the append withdrew the proof, so the next read takes
    // the scan branch where the empty-scan heal lives. (With a live proof the
    // verified fast path serves from the index without scanning — external
    // truncation under a live proof is the documented residual; internal
    // compaction never empties the log.)
    expect(indexedAarCount()).toBe(1);

    // External truncation to a genuinely empty file — the only way the log
    // empties (internal compaction never empties it).
    fs.writeFileSync(path.join(dataDir, 'aar.jsonl'), '', 'utf8');

    // The scan-wins answer is unchanged (empty page)…
    const page = await p.listAars(10, 0);
    expect(page.aars).toHaveLength(0);
    expect(page.total).toBe(0);
    // …but the index is now purged — no ghost rows survive a readable-empty log.
    expect(indexedAarCount()).toBe(0);
    expect(getIndexedAar('F5-KEPT')).toBeUndefined();
  });

  it('absent log (read failure shape) purges nothing — index rows survive', async () => {
    await p.appendAar({ id: 'F5-ABSENT' });
    expect(indexedAarCount()).toBe(1);

    fs.rmSync(path.join(dataDir, 'aar.jsonl'), { force: true });

    const page = await p.listAars(10, 0);
    expect(page.aars).toHaveLength(0);
    // Read failure ⇒ untrustworthy empty scan ⇒ purge nothing (the index is
    // the only remaining copy; a transient read error must not destroy it).
    expect(indexedAarCount()).toBe(1);
    expect(getIndexedAar('F5-ABSENT')).toBeDefined();
  });
});

/**
 * Item 3 MED — zombie checkpoint (persistence.ts checkpoint restore).
 *
 * Graceful shutdown writes checkpoint{A}; boot restores A; A is legitimately
 * deleted during the run; SIGKILL writes no new checkpoint ⇒ the next boot
 * resurrected zombie A forever, because restore was unconditional and
 * clearSessionCheckpoint had zero production callers. The persistence-only
 * fix is a consume-once restore loader: a successful restore load moves the
 * checkpoint aside so a second load cannot resurrect it.
 *
 * RED pre-fix: consumeSessionCheckpoint does not exist, and a plain second
 * loadSessionCheckpoint() after a restore load still returns A.
 */
describe('Item 3 — checkpoint restore is consume-once (no zombie resurrection)', () => {
  const ckptPath = () => path.join(dataDir, 'session-checkpoint.json');

  it('save → consume-load → second consume-load returns empty', async () => {
    await p.saveSessionCheckpoint('test', { 'ROOM-ZOMBIE': '{"roomId":"ROOM-ZOMBIE"}' });

    const first = await p.consumeSessionCheckpoint();
    expect(first).not.toBeNull();
    expect(first!.sessions['ROOM-ZOMBIE']).toBe('{"roomId":"ROOM-ZOMBIE"}');

    const second = await p.consumeSessionCheckpoint();
    expect(second).toBeNull();
    expect(fs.existsSync(ckptPath())).toBe(false);
  });

  it('a consumed checkpoint cannot resurrect through the plain loader either', async () => {
    await p.saveSessionCheckpoint('test', { 'ROOM-ZOMBIE-2': '{"roomId":"ROOM-ZOMBIE-2"}' });

    const first = await p.consumeSessionCheckpoint();
    expect(first!.sessions['ROOM-ZOMBIE-2']).toBeDefined();

    // Simulates the zombie boot: restore again after the room was deleted and
    // the process died without writing a new checkpoint.
    expect(await p.loadSessionCheckpoint()).toBeNull();
    expect(await p.consumeSessionCheckpoint()).toBeNull();
  });

  it('a malformed checkpoint consumed at restore yields null and is cleared', async () => {
    fs.writeFileSync(ckptPath(), '{ this is not json', 'utf8');
    expect(await p.consumeSessionCheckpoint()).toBeNull();
    expect(fs.existsSync(ckptPath())).toBe(false);
    expect(await p.consumeSessionCheckpoint()).toBeNull();
  });
});

/**
 * Item 3 follow-up — consume must be ATOMIC vs saves and vs other consumes.
 *
 * The pre-fix consume awaited loadSessionCheckpoint() OFF the store queue and
 * only then enqueued the rename, capturing whatever the queue tail was at that
 * later moment. Two failure shapes fall out of that gap:
 *   (b) a saveSessionCheckpoint(B) landing between the load and the rename has
 *       its file renamed away to .consumed by the in-flight consume — the
 *       NEWEST checkpoint is destroyed and the caller still gets stale A.
 *   (c) two concurrent consumes both load A off-queue and both return it —
 *       a double restore of the same checkpoint.
 *
 * Both pins drive the interleaving deterministically by gating the FIRST
 * fs.promises.rename (the exact op the old code performed after the gap):
 * the consume is held mid-flight while the racing operation is issued.
 * RED pre-fix: (b) B is gone from session-checkpoint.json when the gate opens;
 * (c) both consumes resolve to A.
 */
describe('Item 3 — consumeSessionCheckpoint is atomic (no load→rename gap)', () => {
  const ckptPath = () => path.join(dataDir, 'session-checkpoint.json');

  /**
   * Gate the next fs.promises.rename: it signals `entered`, then waits for
   * `release()` before performing the real rename. Restore-all in finally.
   */
  async function withGatedFirstRename<T>(run: () => Promise<T>): Promise<T> {
    const realRename = fs.promises.rename;
    let enteredResolve!: () => void;
    let releaseResolve!: () => void;
    const entered = new Promise<void>((r) => { enteredResolve = r; });
    const gate = new Promise<void>((r) => { releaseResolve = r; });
    let gated = false;
    fs.promises.rename = (async (from: unknown, to: unknown, ...rest: unknown[]) => {
      if (!gated) {
        gated = true;
        enteredResolve();
        await gate;
      }
      return (realRename as (f: unknown, t: unknown, ...r: unknown[]) => Promise<void>)(from, to, ...rest);
    }) as typeof fs.promises.rename;
    const expose = { entered, release: () => releaseResolve() };
    (globalThis as { __ckptGate?: typeof expose }).__ckptGate = expose;
    try {
      return await run();
    } finally {
      fs.promises.rename = realRename;
      delete (globalThis as { __ckptGate?: unknown }).__ckptGate;
    }
  }

  it('(b) a save issued while consume is mid-flight survives on disk — consume never renames a checkpoint it did not read', async () => {
    await p.saveSessionCheckpoint('test', { 'ROOM-A': '{"roomId":"ROOM-A"}' });

    await withGatedFirstRename(async () => {
      const gate = (globalThis as { __ckptGate: { entered: Promise<void>; release: () => void } }).__ckptGate;
      const consuming = p.consumeSessionCheckpoint();
      // Wait until the consume is parked inside its rename — the exact point
      // where the old code had already loaded A off-queue and was about to
      // rename whatever session-checkpoint.json contained at that moment.
      await gate.entered;

      // The racing save lands B on disk while the consume is parked.
      const saving = p.saveSessionCheckpoint('test', { 'ROOM-B': '{"roomId":"ROOM-B"}' });
      gate.release();

      const consumed = await consuming;
      await saving;

      // The consume returned the checkpoint it actually read (A)…
      expect(consumed!.sessions['ROOM-A']).toBeDefined();
      expect(consumed!.sessions['ROOM-B']).toBeUndefined();
      // …and the newest checkpoint B SURVIVES on disk for the next boot —
      // the old code renamed B into .consumed here and destroyed it.
      const onDisk = await p.loadSessionCheckpoint();
      expect(onDisk, 'newest checkpoint B must survive on disk after the consume').not.toBeNull();
      expect(onDisk!.sessions['ROOM-B']).toBeDefined();
      expect(onDisk!.sessions['ROOM-A']).toBeUndefined();
    });
  });

  it('(c) two concurrent consumes — exactly one returns the checkpoint, the second returns null', async () => {
    await p.saveSessionCheckpoint('test', { 'ROOM-C': '{"roomId":"ROOM-C"}' });

    await withGatedFirstRename(async () => {
      const gate = (globalThis as { __ckptGate: { entered: Promise<void>; release: () => void } }).__ckptGate;
      const first = p.consumeSessionCheckpoint();
      await gate.entered;
      // Second consume issued while the first is parked mid-rename. The old
      // code loaded A off-queue for BOTH callers, so both resolved to A.
      const second = p.consumeSessionCheckpoint();
      gate.release();

      const [a, b] = await Promise.all([first, second]);
      const results = [a, b].filter((r) => r !== null);
      expect(results).toHaveLength(1);
      expect(results[0]!.sessions['ROOM-C']).toBeDefined();
      expect(fs.existsSync(ckptPath())).toBe(false);
    });
  });
});