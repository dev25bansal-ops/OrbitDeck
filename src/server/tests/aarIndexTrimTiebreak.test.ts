/**
 * R-F3-M4 — the retention trim must keep exactly the rows page order surfaces.
 *
 * THE DEFECT. `pageIndexedAars` orders `stored_at DESC, rowid DESC` (the file
 * scan walks newest-first, so records sharing one stored_at millisecond — the
 * bulk-backfill shape — come out in REVERSE INSERTION order). `trimIndexToCap`
 * kept its newest `keep` rows with `ORDER BY stored_at DESC LIMIT ?` and NO
 * tiebreaker, so which members of a same-millisecond tie survive was whatever
 * plan SQLite picked: an index scan happens to yield rowid DESC on current
 * builds, but a temp B-tree sort yields ASC rowid — the OPPOSITE of page order
 * (measured by the audit: the tie order inside the LIMIT subquery is ascending
 * rowid). At the 10 000 cap that lets the column of retained rows disagree
 * with what the file compaction kept, so the boundary row (10 000 / 10 001)
 * can differ between file and index.
 *
 * THE FIX (aarIndex.ts): the retention subquery carries the SAME
 * `stored_at DESC, rowid DESC` order, so trim keeps exactly the rows
 * pageIndexedAars would surface first under ANY query plan.
 *
 * WHY ONE CASE DROPS aar_stored_at. SQL semantics leave ties between equal
 * ORDER BY keys unordered, so a correctness test cannot depend on which plan a
 * given SQLite build chooses. Dropping the performance index forces the temp
 * B-tree path the audit measured — deterministically, on every SQLite version —
 * and that is the plan under which the PRE-FIX trim kept R0..R3 (ASC rowid)
 * while page order surfaces R7..R4. The schema contract is that the
 * accelerator's plan never changes WHICH records survive; the fixed query
 * honours that because its tiebreaker is explicit.
 *
 * The cap comes from `aarIndexRetainedRecords()` (persistence.ts) with
 * `ORBITDECK_AAR_INDEX_CAP` overridden to a handful of rows, mirroring how
 * `appendAar` wires the trim.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  openAarIndex,
  closeAarIndex,
  getAarIndexDb,
  indexAar,
  pageIndexedAars,
  trimIndexToCap,
  trimOwner,
  indexedAarCount,
} from '../src/aarIndex.js';
import { aarIndexRetainedRecords } from '../src/persistence.js';

let DIR = '';
const CAP = 4;
const TOTAL = 8;
/** One millisecond for EVERY record — the bulk-backfill tie shape. */
const TIE = '2026-01-01T00:00:00.000Z';

beforeEach(() => {
  DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitdeck-f3m4-'));
  process.env.ORBITDECK_DATA_DIR = DIR;
  process.env.ORBITDECK_AAR_INDEX_CAP = String(CAP);
  closeAarIndex();
  const db = openAarIndex(DIR);
  expect(db, 'the index driver must be available for this suite (Node >= 22.13)').not.toBeNull();
});

afterEach(() => {
  closeAarIndex();
  delete process.env.ORBITDECK_DATA_DIR;
  delete process.env.ORBITDECK_AAR_INDEX_CAP;
  fs.rmSync(DIR, { recursive: true, force: true });
});

/** Seed TOTAL records sharing one stored_at; insertion order R0..R{TOTAL-1}. */
function seedTies(owner = 'op'): void {
  for (let i = 0; i < TOTAL; i++) {
    indexAar({ id: `R${i}`, storedAt: TIE, ownerOperatorId: owner, json: JSON.stringify({ id: `R${i}` }) });
  }
}

/** The retained column in PAGE ORDER — the order the store surfaces records. */
function retainedInPageOrder(): string[] {
  return pageIndexedAars(TOTAL, 0).rows.map((r) => r.id);
}

describe('R-F3-M4 — trimIndexToCap keeps the rows page order surfaces', () => {
  it('same-stored_at ties: the cap override applies and trim keeps the page-first set', () => {
    seedTies();
    expect(aarIndexRetainedRecords()).toBe(CAP);
    // Page order over the full tie group: newest insertion first.
    expect(pageIndexedAars(CAP, 0).rows.map((r) => r.id)).toEqual(['R7', 'R6', 'R5', 'R4']);

    expect(trimIndexToCap(aarIndexRetainedRecords())).toBe(TOTAL - CAP);
    expect(indexedAarCount()).toBe(CAP);
    expect(
      retainedInPageOrder(),
      'retention must keep exactly the rows pageIndexedAars would return first',
    ).toEqual(['R7', 'R6', 'R5', 'R4']);
  });

  it('keeps page order even under the temp B-tree tie plan the audit measured', () => {
    // Force the plan the audit measured (LIMIT-subquery ties resolving ASC
    // rowid, opposite page order) by removing the performance index. The
    // retention contract must be plan-independent; pre-fix this kept the
    // OLDEST tie members R0..R3, post-fix it keeps R7..R4.
    seedTies();
    const db = getAarIndexDb();
    expect(db).not.toBeNull();
    db!.exec('DROP INDEX aar_stored_at');

    const expected = pageIndexedAars(CAP, 0).rows.map((r) => r.id);
    expect(expected).toEqual(['R7', 'R6', 'R5', 'R4']);

    expect(trimIndexToCap(aarIndexRetainedRecords())).toBe(TOTAL - CAP);
    expect(
      retainedInPageOrder(),
      'trim kept the OLDEST tie members (ASC rowid) although page order surfaces the newest',
    ).toEqual(expected);
  });

  it('trimOwner carries the same tiebreaker: a per-owner trim keeps the page-first set', () => {
    // trimOwner's subquery had the identical missing tiebreaker. It has no
    // production caller today, but it is the reusable primitive for per-owner
    // retention and must not disagree with page order either.
    seedTies('owner-a');
    const db = getAarIndexDb();
    expect(db).not.toBeNull();
    db!.exec('DROP INDEX aar_stored_at'); // same forced-plan argument as above
    expect(trimOwner('owner-a', CAP)).toBe(TOTAL - CAP);
    expect(retainedInPageOrder()).toEqual(['R7', 'R6', 'R5', 'R4']);
  });
});
