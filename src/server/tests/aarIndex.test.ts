/**
 * G5 — the SQLite AAR index.
 *
 * WHAT WAS ACTUALLY WRONG (the register said "in-memory", which was wrong):
 * AAR rows already persisted to `aar.jsonl`. The real defects were that every
 * read materialised the whole file, and that retention was GLOBAL — one busy
 * organisation's records could evict another's, because the 10,000-record cap
 * dropped oldest-first across all owners.
 *
 * WHAT THIS SUITE PINS:
 *   - index, fetch and page round-trip a record;
 *   - per-owner retention trims ONE owner without touching another's rows,
 *     which is the property the global cap could not provide;
 *   - an absent/idle index degrades to empty results rather than throwing, so
 *     the caller can fall back to the JSONL;
 *   - closing and reopening the same directory preserves what was indexed.
 *
 * The index is an ACCELERATOR, never the source of truth — the tests here use a
 * temp dir and close the handle in afterAll, because on Windows an open handle
 * makes directory removal fail with EPERM (a real defect this work already hit).
 */
import { describe, it, expect, afterAll, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  openAarIndex,
  closeAarIndex,
  indexAar,
  getIndexedAar,
  pageIndexedAars,
  trimOwner,
  indexedAarCount,
  backfillAarIndex,
} from '../src/aarIndex.js';

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitdeck-aar-index-'));

function row(id: string, owner: string | null, storedAt: string, payload: Record<string, unknown> = {}) {
  return { id, ownerOperatorId: owner, storedAt, json: JSON.stringify({ id, ownerOperatorId: owner, ...payload }) };
}

afterAll(() => {
  closeAarIndex();
  fs.rmSync(DIR, { recursive: true, force: true });
});

beforeEach(() => {
  closeAarIndex();
  fs.rmSync(path.join(DIR, 'aar-index.db'), { force: true });
  openAarIndex(DIR);
});

describe('index round-trip', () => {
  it('indexes a record and fetches it back by id', () => {
    indexAar(row('a', 'owner-1', '2026-01-01T00:00:00.000Z', { score: 71 }));
    const hit = getIndexedAar('a');
    expect(hit).toBeDefined();
    expect(hit!.ownerOperatorId).toBe('owner-1');
    expect(JSON.parse(hit!.json).score).toBe(71);
  });

  it('an unknown id returns undefined, not a throw', () => {
    expect(getIndexedAar('nope')).toBeUndefined();
  });

  it('re-indexing the same id is idempotent (INSERT OR REPLACE)', () => {
    indexAar(row('a', 'owner-1', '2026-01-01T00:00:00.000Z', { score: 1 }));
    indexAar(row('a', 'owner-1', '2026-01-02T00:00:00.000Z', { score: 2 }));
    expect(indexedAarCount()).toBe(1);
    expect(JSON.parse(getIndexedAar('a')!.json).score).toBe(2);
  });

  it('pages newest-first', () => {
    indexAar(row('old', 'o', '2026-01-01T00:00:00.000Z'));
    indexAar(row('new', 'o', '2026-01-03T00:00:00.000Z'));
    indexAar(row('mid', 'o', '2026-01-02T00:00:00.000Z'));
    const page = pageIndexedAars(2, 0);
    expect(page.total).toBe(3);
    expect(page.rows.map((r) => r.id)).toEqual(['new', 'mid']);
  });

  it('scopes a page to one owner', () => {
    indexAar(row('a1', 'owner-a', '2026-01-01T00:00:00.000Z'));
    indexAar(row('b1', 'owner-b', '2026-01-02T00:00:00.000Z'));
    const pageA = pageIndexedAars(10, 0, 'owner-a');
    expect(pageA.rows.map((r) => r.id)).toEqual(['a1']);
    expect(pageA.total).toBe(1);
  });
});

describe('per-owner retention — the gap the global cap left', () => {
  it('trims ONE owner to a count without touching another owner', () => {
    for (let i = 0; i < 5; i += 1) {
      indexAar(row(`a${i}`, 'owner-a', `2026-01-0${i + 1}T00:00:00.000Z`));
    }
    indexAar(row('b0', 'owner-b', '2026-01-01T00:00:00.000Z'));

    const removed = trimOwner('owner-a', 2);
    expect(removed).toBe(3);

    // owner-a keeps only its two NEWEST.
    const a = pageIndexedAars(10, 0, 'owner-a');
    expect(a.rows.map((r) => r.id)).toEqual(['a4', 'a3']);
    // owner-b is untouched — the whole point.
    expect(pageIndexedAars(10, 0, 'owner-b').rows.map((r) => r.id)).toEqual(['b0']);
  });

  it('trimming to a count at or above the row count removes nothing', () => {
    indexAar(row('a1', 'owner-a', '2026-01-01T00:00:00.000Z'));
    expect(trimOwner('owner-a', 5)).toBe(0);
    expect(indexedAarCount()).toBe(1);
  });
});

describe('degradation — a missing index never loses the store', () => {
  it('every read on a closed index returns empty rather than throwing', () => {
    closeAarIndex();
    expect(getIndexedAar('anything')).toBeUndefined();
    expect(pageIndexedAars(10, 0)).toEqual({ rows: [], total: 0 });
    expect(indexedAarCount()).toBe(0);
    // Writes are no-ops, not errors, so an append path can call them blindly.
    expect(() => indexAar(row('x', 'o', '2026-01-01T00:00:00.000Z'))).not.toThrow();
    expect(trimOwner('o', 1)).toBe(0);
  });

  it('reopening the same directory preserves the indexed rows', () => {
    indexAar(row('persist', 'o', '2026-01-01T00:00:00.000Z'));
    closeAarIndex();
    openAarIndex(DIR);
    expect(getIndexedAar('persist')).toBeDefined();
  });
});

describe('backfill from the authoritative log', () => {
  it('indexes valid lines and skips malformed ones', () => {
    const lines = [
      JSON.stringify({ storedAt: '2026-01-01T00:00:00.000Z', record: { id: 'r1', ownerOperatorId: 'o' } }),
      'not json at all',
      JSON.stringify({ storedAt: '2026-01-02T00:00:00.000Z', record: { id: 'r2', ownerOperatorId: 'o' } }),
    ];
    const parse = (line: string): { storedAt: string; record: Record<string, unknown> } | null => {
      try {
        const p = JSON.parse(line) as { storedAt: string; record: Record<string, unknown> };
        return p.storedAt && p.record ? p : null;
      } catch { return null; }
    };
    const n = backfillAarIndex(lines, parse, (r) => (typeof r.id === 'string' ? r.id : undefined));
    expect(n).toBe(2);
    expect(indexedAarCount()).toBe(2);
  });
});
