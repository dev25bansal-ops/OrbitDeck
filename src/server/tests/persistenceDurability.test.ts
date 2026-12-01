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
import { closeAarIndex as __closeAarIndex } from '../src/aarIndex.js';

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