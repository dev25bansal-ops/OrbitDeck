/**
 * F3 REGRESSION FIX — the index proof must be provable, not assumed.
 *
 * A read-only regression scout reproduced three High-severity defects in the
 * F3 index-served read path, hours after it shipped. Each is pinned here as a
 * red-first test; the fix grants verified status ONLY when the index is open
 * and its row count equals the file's parseable count measured in the same
 * scan — an equality that a partial backfill, an unopenable index, or a
 * backfill/append race can never fake.
 *
 *   H1: a store backfilled only to the retention cap was treated as fully
 *       indexed — every deployment upgraded from a >10k-record JSONL lost
 *       history on the second GET /api/aar.
 *   H2: verified was granted when the index could not open; pageIndexedAars
 *       returned empty and the whole history vanished after one read.
 *   H3 (offset semantics): the file path skips `offset` RAW lines then
 *       owner-filters; the index path owner-filtered then offset. Silent
 *       divergence for any offset-paging consumer.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeAarIndex } from '../src/aarIndex.js';

let DIR = '';

beforeEach(() => {
  DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitdeck-f3reg-'));
  process.env.ORBITDECK_DATA_DIR = DIR;
});

afterEach(() => {
  delete process.env.ORBITDECK_DATA_DIR;
  closeAarIndex();
});

async function loadPersistence() {
  vi.resetModules();
  return import('../src/persistence.js');
}

describe('F3 regression — the index proof cannot be granted over a partial or absent index', () => {
  it('H2: with the index unavailable, every read answers from the file (never empty)', async () => {
    // Deterministic driver-less world: patch the builtin require exactly the
    // way Node < 22.5 presents it, BEFORE the persistence graph is loaded.
    const Module = (await import('node:module')).default as unknown as {
      _load: (...a: unknown[]) => unknown;
    };
    const originalLoad = Module._load;
    Module._load = function (this: unknown, request: string, ...rest: unknown[]) {
      if (request === 'node:sqlite') {
        const err = new Error('No such built-in module: node:sqlite') as Error & { code?: string };
        err.code = 'ERR_UNKNOWN_BUILTIN_MODULE';
        throw err;
      }
      return originalLoad.call(this, request, ...rest);
    };
    try {
      const { appendAar, listAars } = await loadPersistence();
      for (let i = 0; i < 3; i++) await appendAar({ id: `r${i}`, ownerOperatorId: 'op-a' });

      const first = await listAars(10, 0, 'op-a');
      const second = await listAars(10, 0, 'op-a');
      expect(first.total, 'first read (file)').toBe(3);
      expect(second.total, 'second read must not go empty').toBe(3);
      expect(second.aars.map((a) => a.record.id)).toEqual(['r2', 'r1', 'r0']);
    } finally {
      Module._load = originalLoad;
    }
  });

  it('H1: a partially backfilled index is never granted verified status', async () => {
    // Realistic partial-index state: write the 4-record JSONL directly (as a
    // pre-index deployment would have), then let a "previous run" backfill
    // only ONE of them into the index. The append path is deliberately not
    // used — it keeps the index complete inline, which is not the scenario
    // H1 describes (a store backfilled only up to the retention cap).
    const now = new Date().toISOString();
    const lines: string[] = [];
    for (let i = 0; i < 4; i++) {
      const rec = { id: `r${i}`, ownerOperatorId: 'op-a' };
      lines.push(JSON.stringify({ storedAt: now, record: rec }));
    }
    fs.writeFileSync(path.join(DIR, 'aar.jsonl'), lines.join('\n') + '\n', 'utf8');

    // Fresh module graph: the H2 test above loaded aarIndex under a patched
    // loader (DATABASE_SYNC null) and vi.resetModules was not called since.
    vi.resetModules();
    const { openAarIndex, indexAar, indexedAarCount, closeAarIndex: close } =
      await import('../src/aarIndex.js');
    const db = openAarIndex(DIR);
    expect(db).not.toBeNull();
    indexAar({ id: 'r0', storedAt: now, ownerOperatorId: 'op-a', json: JSON.stringify({ id: 'r0', ownerOperatorId: 'op-a' }) });
    expect(indexedAarCount()).toBe(1);
    close();

    const { listAars } = await loadPersistence(); // fresh module graph: verifiedDir null
    const first = await listAars(10, 0, 'op-a');
    const second = await listAars(10, 0, 'op-a');
    expect(first.total).toBe(4);
    expect(second.total, 'partial index must not become the source of truth').toBe(4);
    expect(second.aars.map((a) => a.record.id).sort()).toEqual(['r0', 'r1', 'r2', 'r3']);
  });

  it('H3: offset paging is identical on the index path and the file path', async () => {
    const { appendAar, listAars } = await loadPersistence();
    // Interleaved owners: a, b, a, b, a, b (append order == file order).
    for (let i = 0; i < 6; i++) {
      await appendAar({ id: `${i % 2 === 0 ? 'a' : 'b'}${i}`, ownerOperatorId: i % 2 === 0 ? 'op-a' : 'op-b' });
    }
    // Warm the proof honestly (a scan), then compare both paths by forcing
    // the index path via a fresh module graph after a scan established proof.
    const filePage = await listAars(2, 2, 'op-a');
    const secondPage = await listAars(2, 2, 'op-a');
    const shape = (p: { aars: Array<{ record: Record<string, unknown> }>; total: number }) => ({
      ids: p.aars.map((a) => a.record.id),
      total: p.total,
    });
    expect(shape(secondPage)).toEqual(shape(filePage));
  });
});
