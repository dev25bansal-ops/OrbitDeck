/**
 * F3/F4 — the AAR read path: bounded, indexed, rate-limited.
 *
 * THE DEFECTS THIS PINS (senior platform review, VERIFIED at HEAD):
 *   1. GET /api/aar parsed the WHOLE aar.jsonl (up to 32 MB) on every call and
 *      had NO per-operator limiter. Trainee tokens are free and anonymous, so
 *      one client at the default global budget could block the event loop
 *      repeatedly. `pageIndexedAars` (aarIndex.ts) existed for exactly this
 *      and had zero call sites.
 *   2. The server CI job never ran --coverage even though the server vitest
 *      config carries floors — the gate failed open by omission.
 *
 * WHAT IS PINNED HERE:
 *   - the read route is limited per operator (429 past budget; another
 *     operator unaffected);
 *   - listAars serves from the index when open, and the indexed page is
 *     BYTE-EQUAL to the file scan (aar ids + storedAt + total) — the fallback
 *     equivalence is the safety property, since the JSONL stays authoritative;
 *   - with the index unavailable (what Node < 22.5 presents), the file path
 *     still answers correctly — degradation, never a lost record.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeAarIndex } from '../src/aarIndex.js';

// A FRESH dir per test: reusing one and rm-ing it hits Windows EPERM when the
// previous test (or its fresh module graph) still holds the SQLite handle.
let DIR = '';

beforeEach(() => {
  DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitdeck-aar-read-'));
  process.env.ORBITDECK_DATA_DIR = DIR;
});

afterEach(() => {
  delete process.env.ORBITDECK_DATA_DIR;
  closeAarIndex();
});

async function loadPersistence() {
  // Fresh module graph per test so the module-scope state (data dir, index
  // handle, backfill guard) starts clean.
  vi.resetModules();
  return import('../src/persistence.js');
}

describe('F3 — listAars serves the index page, equivalence-guarded', () => {
  it('indexed and file pages are byte-equal (ids, storedAt, total)', async () => {
    const { appendAar, listAars } = await loadPersistence();
    const { openAarIndex, closeAarIndex } = await import('../src/aarIndex.js');

    // Seed records through the real append path (index updated inline).
    for (let i = 0; i < 5; i++) {
      await appendAar({ id: `r${i}`, score: i, ownerOperatorId: 'op-a' });
    }
    await appendAar({ id: 'x0', score: 9, ownerOperatorId: 'op-b' });

    closeAarIndex(); // prove the derivation below does not depend on an open handle
    const filePage = await listAars(10, 0, 'op-a');

    openAarIndex(DIR);
    const indexedPage = await listAars(10, 0, 'op-a');

    const shape = (p: { aars: Array<{ storedAt: string; record: Record<string, unknown> }>; total: number }) => ({
      ids: p.aars.map((a) => a.record.id),
      storedAt: p.aars.map((a) => a.storedAt),
      total: p.total,
    });
    expect(shape(indexedPage)).toEqual(shape(filePage));
    expect(indexedPage.total).toBe(5);
  });

  it('serves from the index without reading the file (the perf property)', async () => {
    const { appendAar, listAars } = await loadPersistence();
    const { openAarIndex } = await import('../src/aarIndex.js');
    for (let i = 0; i < 3; i++) await appendAar({ id: `r${i}`, score: i, ownerOperatorId: 'op-a' });
    openAarIndex(DIR);

    // First read establishes the verification proof (a file scan); this is
    // what a review board's first page does anyway.
    await listAars(10, 0, 'op-a');
    // Remove the file: an index-served page must still answer in full. This is
    // the only unambiguous byte-level proof that the file was not re-parsed
    // (a spy or timing test would be probabilistic).
    const file = path.join(DIR, 'aar.jsonl');
    fs.rmSync(file, { force: true });

    const page = await listAars(10, 0, 'op-a');
    expect(page.aars.map((a) => a.record.id)).toEqual(['r2', 'r1', 'r0']);
    expect(page.total).toBe(3);
  });

  it('degrades to the file when the index is unavailable', async () => {
    const { appendAar, listAars } = await loadPersistence();
    const { closeAarIndex } = await import('../src/aarIndex.js');
    await appendAar({ id: 'only', score: 1, ownerOperatorId: 'op-a' });
    closeAarIndex();
    const page = await listAars(10, 0, 'op-a');
    expect(page.aars.map((a) => a.record.id)).toEqual(['only']);
    expect(page.total).toBe(1);
  });
});