/**
 * AAR index retention — aar-index.db must be BOUNDED, mirroring the JSONL's
 * record cap, while `aar.jsonl` stays authoritative.
 *
 * THE DEFECT. `appendAar` wrote every record into aar-index.db via `indexAar`
 * but nothing ever deleted index rows: `trimOwner()` was exported and called
 * from ZERO sites. The per-owner retention guarantee was inert, so the index
 * grew without bound while `aar.jsonl` self-capped at 10,000 records / 32 MiB
 * (and the never-trimmed index could even serve records the log had dropped).
 *
 * THE FIX. The append path trims the index to a GLOBAL cap that mirrors
 * `AAR_RETAINED_RECORDS` (10,000), oldest-first, preserving the owner column for
 * the rows that remain. The cap is overridable with `ORBITDECK_AAR_INDEX_CAP`
 * ONLY so this suite can exercise the trim with a handful of rows instead of
 * inserting 10,001. The JSONL's own retention is untouched.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitdeck-aar-retention-'));
const CAP = 5;
const TOTAL = CAP + 3; // more appends than the cap
process.env.ORBITDECK_DATA_DIR = DIR;
process.env.ORBITDECK_AAR_INDEX_CAP = String(CAP);

let p: typeof import('../src/persistence.js');
let idx: typeof import('../src/aarIndex.js');

beforeAll(async () => {
  p = await import('../src/persistence.js');
  idx = await import('../src/aarIndex.js');
});

afterAll(() => {
  idx.closeAarIndex();
  delete process.env.ORBITDECK_DATA_DIR;
  delete process.env.ORBITDECK_AAR_INDEX_CAP;
  fs.rmSync(DIR, { recursive: true, force: true });
});

beforeEach(() => {
  idx.closeAarIndex();
  fs.rmSync(path.join(DIR, 'aar.jsonl'), { force: true });
  fs.rmSync(path.join(DIR, 'aar-index.db'), { force: true });
  idx.openAarIndex(DIR);
});

interface Line { storedAt: string; record: { id?: string; ownerOperatorId?: string } }

function jsonlLines(): Line[] {
  return fs.readFileSync(path.join(DIR, 'aar.jsonl'), 'utf8')
    .split('\n')
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l) as Line);
}

/**
 * Append TOTAL records with DISTINCT stored_at milliseconds so the index's
 * `ORDER BY stored_at DESC` trim is deterministic. R0..R2 belong to owner-a,
 * R3..R7 to owner-b (so the newest CAP rows are all owner-b).
 */
async function seed(): Promise<void> {
  for (let i = 0; i < TOTAL; i++) {
    await p.appendAar({ id: `R${i}`, ownerOperatorId: i < 3 ? 'owner-a' : 'owner-b', scenarioId: 'SCN-1' });
    await new Promise((r) => setTimeout(r, 5)); // distinct storedAt ms
  }
}

describe('aar-index.db stays bounded while the JSONL stays authoritative', () => {
  it('the index holds no more than the cap after more appends than the cap', async () => {
    await seed();
    expect(idx.indexedAarCount()).toBeLessThanOrEqual(CAP);
    expect(idx.indexedAarCount()).toBe(CAP);
  });

  it('the JSONL keeps EVERY record (index retention never truncates the log)', async () => {
    await seed();
    const lines = jsonlLines();
    expect(lines).toHaveLength(TOTAL);
    expect(lines.map((e) => e.record.id)).toEqual(
      Array.from({ length: TOTAL }, (_, i) => `R${i}`),
    );
  });

  it('a record evicted from the index still resolves from the authoritative log', async () => {
    await seed();
    expect(idx.getIndexedAar('R0')).toBeUndefined(); // evicted from the accelerator
    const hit = await p.getAar('R0');                // …but still in aar.jsonl
    expect(hit?.record.id).toBe('R0');
  });

  it('a specific owner keeps its newest records within the cap', async () => {
    await seed();
    // The newest CAP records are R3..R7 — all owner-b — and must survive.
    for (let i = TOTAL - 1; i >= 3; i--) {
      expect(idx.getIndexedAar(`R${i}`), `R${i} (owner-b) must survive the trim`).toBeDefined();
    }
    // owner-a's older rows are gone from the index but still in the log.
    expect(idx.getIndexedAar('R0')).toBeUndefined();
    expect(jsonlLines().some((e) => e.record.id === 'R0')).toBe(true);
  });
});

describe('the index cap mirrors the JSONL retention default', () => {
  it('defaults to AAR_RETAINED_RECORDS when no env override is set', async () => {
    const resolve = (p as unknown as { aarIndexRetainedRecords?: () => number }).aarIndexRetainedRecords;
    expect(typeof resolve).toBe('function');
    const saved = process.env.ORBITDECK_AAR_INDEX_CAP;
    delete process.env.ORBITDECK_AAR_INDEX_CAP;
    try {
      expect(resolve!()).toBe(p.AAR_RETAINED_RECORDS);
      expect(p.AAR_RETAINED_RECORDS).toBe(10_000);
    } finally {
      if (saved !== undefined) process.env.ORBITDECK_AAR_INDEX_CAP = saved;
    }
  });

  it('trimIndexToCap keeps the newest N and deletes the rest (unit)', () => {
    const trim = (idx as unknown as { trimIndexToCap?: (keep: number) => number }).trimIndexToCap;
    expect(typeof trim).toBe('function');
    for (let i = 0; i < 6; i++) {
      idx.indexAar({
        id: `U${i}`,
        storedAt: `2026-01-0${i + 1}T00:00:00.000Z`,
        ownerOperatorId: 'o',
        json: JSON.stringify({ id: `U${i}` }),
      });
    }
    expect(idx.indexedAarCount()).toBe(6);
    expect(trim!(4)).toBe(2);
    expect(idx.indexedAarCount()).toBe(4);
    expect(idx.getIndexedAar('U5')).toBeDefined();
    expect(idx.getIndexedAar('U0')).toBeUndefined();
  });
});
