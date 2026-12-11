/**
 * G5 — a SQLite index over the AAR log, so a review board's records are
 * findable and no customer's records are evicted by another's activity.
 *
 * WHAT WAS ACTUALLY WRONG. The register said "in-memory", which was inaccurate:
 * AAR rows already persist to `aar.jsonl` on the named `/data` volume. The real
 * defects were two:
 *
 *   1. EVERY READ MATERIALISED THE WHOLE FILE. `getAar` reverse-scanned all
 *      lines to find one record; `listAars` read the file, then paged in
 *      memory. At 10,000 records that is fine; it does not scale, and it is the
 *      reason the store had to be globally capped in the first place.
 *   2. RETENTION WAS GLOBAL. The 10,000-record / 32 MiB cap drops oldest-first
 *      across ALL customers, so one busy organisation can evict another's
 *      records. That is the defect a paying review board actually cares about.
 *
 * WHY SQLITE AND NOT POSTGRES. `node:sqlite` is built into Node 22.5+ — no
 * dependency, which is what made this deferrable work now doable. It gives the
 * two things the JSONL could not: an index on `id` (O(log n) fetch) and a
 * per-owner retention query. It runs in the same process against a file on the
 * same `/data` volume.
 *
 * THE JSONL REMAINS AUTHORITATIVE. This is an INDEX, not a replacement. The
 * append path still writes `aar.jsonl` first; the index is updated after. If
 * the index is missing, corrupt, or fails to open, every read falls back to the
 * file exactly as before — a broken index must never lose a record or make the
 * store unreadable.
 */

import * as path from 'node:path';

/**
 * Minimal local typing for the subset of `node:sqlite` this module uses.
 *
 * WHY DECLARED HERE. The shipped image (Dockerfile `node:22-alpine`, >= 22.5)
 * and every CI job (`node-version: 22`) run Node 22, where `node:sqlite` is
 * available and round-trips a row, but the repo pins `@types/node@20.x`, which
 * predates the module. Dependency policy is owned by renovate, so bumping the
 * types is not this change's call. Declaring the exact surface used —
 * DatabaseSync with exec/prepare/close and a prepared statement with
 * run/get/all — keeps the code type-checked without a new dependency and
 * without `any`,
 *
 * This is intentionally NARROW: it covers only what aarIndex.ts calls. If a
 * future change needs more of the API, widen it here rather than casting.
 */
interface SqliteStatement {
  run(...params: (string | number | null)[]): { changes: number | bigint };
  get(...params: (string | number | null)[]): unknown;
  all(...params: (string | number | null)[]): unknown[];
}

interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

/* eslint-disable @typescript-eslint/no-require-imports */
// `node:sqlite` is ESM-only at the type level here and this package is
// `"type": "module"`, so `require()` is NOT defined (the prod-test-surface gate
// caught exactly that: "require is not defined in ES module scope"). Use
// createRequire, which is the ESM way to obtain a synchronous require.
//
// WHY THE LOAD IS GUARDED. `node:sqlite` exists only on Node >= 22.5. The
// shipped image (Dockerfile `node:22-alpine`) and every CI job
// (`node-version: 22`) satisfy that today, but the runtime is an operator
// choice — a downgrade, an older host, or a stripped build without the module
// must degrade, not crash. An unguarded top-level require throws
// ERR_UNKNOWN_BUILTIN_MODULE at IMPORT time — persistence.ts imports this
// module, server.ts imports persistence — so the server would die before any
// listener opened, and the "an index that fails must not take the store down"
// contract below would be bypassed before the first function ran. Binding null
// and letting openAarIndex() refuse is the honest degradation: the index is an
// accelerator, the JSONL is authoritative.
import { createRequire } from 'node:module';

function loadDatabaseSync(): DatabaseSyncCtor | null {
  try {
    const nodeRequire = createRequire(import.meta.url);
    return (nodeRequire('node:sqlite') as { DatabaseSync: DatabaseSyncCtor }).DatabaseSync;
  } catch {
    return null;
  }
}

type DatabaseSyncCtor = new (path: string) => SqliteDatabase;
const DATABASE_SYNC = loadDatabaseSync();
/* eslint-enable @typescript-eslint/no-require-imports */

type DatabaseSyncT = SqliteDatabase;

export interface AarIndexRow {
  id: string;
  storedAt: string;
  /** The owning operator, used for per-owner retention and scoped reads. */
  ownerOperatorId: string | null;
  /** Full serialised record, so a fetch by id needs no file read. */
  json: string;
}

let db: SqliteDatabase | null = null;
let dbPath: string | null = null;
let openFailed = false;

/**
 * Open (or create) the index at `<dataDir>/aar-index.db`.
 *
 * Returns null when SQLite is unavailable or the file cannot be opened. Every
 * caller must treat null as "no index" and fall back to the JSONL path — this
 * function never throws, because an index that fails must not take the store
 * down with it.
 */
export function openAarIndex(dataDir: string): SqliteDatabase | null {
  // No driver (Node < 22.5): the index is simply unavailable, and every caller
  // already treats null as "fall back to the JSONL". Not an error, not fatal.
  if (!DATABASE_SYNC) return null;
  const wanted = path.join(dataDir, 'aar-index.db');
  if (db && dbPath === wanted) return db;
  // A DIFFERENT data dir means a different store: close the old handle first.
  // Without this, a test that points ORBITDECK_DATA_DIR at a fresh temp dir
  // kept the previous handle open, and on Windows the old directory could not
  // be deleted (EPERM) because SQLite still held a file in it. That is a real
  // defect, not a test artefact — any deployment that reconfigures its data
  // path at runtime would leak handles the same way.
  if (db && dbPath !== wanted) closeAarIndex();
  if (openFailed && dbPath === wanted) return null;
  try {
    const handle = new DATABASE_SYNC(wanted);
    handle.exec(`
      CREATE TABLE IF NOT EXISTS aar (
        id TEXT PRIMARY KEY,
        stored_at TEXT NOT NULL,
        owner TEXT,
        json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS aar_owner ON aar(owner);
      CREATE INDEX IF NOT EXISTS aar_stored_at ON aar(stored_at);
    `);
    db = handle;
    dbPath = wanted;
    openFailed = false;
    return db;
  } catch {
    // Deliberately quiet at this layer: the caller falls back to the file, and
    // the route layer already logs store failures. A failed index is a
    // performance regression, not a data-loss event.
    openFailed = true;
    dbPath = wanted;
    return null;
  }
}

/** Close and forget the handle (tests, shutdown). Safe to call when unopened. */
export function closeAarIndex(): void {
  try { db?.close(); } catch { /* already closed */ }
  db = null;
  dbPath = null;
  openFailed = false;
}

// Release the file on process exit. Without this a graceful shutdown leaves the
// SQLite handle to the OS, and on Windows a directory containing it cannot be
// removed until the process is fully gone — the same EPERM that broke the AAR
// test teardown. `once` so a repeated signal does not double-close.
process.once('exit', () => {
  try { db?.close(); } catch { /* nothing to do at exit */ }
});

/** The open handle, or null. */
export function getAarIndexDb(): SqliteDatabase | null {
  return db;
}

/**
 * Insert or replace one record in the index.
 *
 * `INSERT OR REPLACE` rather than a plain insert: re-indexing a record that is
 * already present (a backfill after a restart, or a duplicate append in a
 * retry) must be idempotent, not an error.
 */
export function indexAar(row: AarIndexRow): void {
  if (!db) return;
  try {
    db.prepare(
      'INSERT OR REPLACE INTO aar (id, stored_at, owner, json) VALUES (?, ?, ?, ?)',
    ).run(row.id, row.storedAt, row.ownerOperatorId, row.json);
  } catch {
    // An index write failure must not fail the append that already succeeded on
    // disk. The record is on the JSONL; the index will catch up on next backfill.
  }
}

/** Fetch one record's JSON by id, or undefined. */
export function getIndexedAar(id: string): AarIndexRow | undefined {
  if (!db) return undefined;
  try {
    const row = db.prepare('SELECT id, stored_at, owner, json FROM aar WHERE id = ?').get(id) as
      | { id: string; stored_at: string; owner: string | null; json: string }
      | undefined;
    if (!row) return undefined;
    return { id: row.id, storedAt: row.stored_at, ownerOperatorId: row.owner, json: row.json };
  } catch {
    return undefined;
  }
}

/**
 * Newest-first page of records, optionally scoped to one owner.
 *
 * This is the query that replaces "read the whole file and slice it": the
 * `stored_at` index makes the ordering free and the LIMIT/OFFSET happens in the
 * database rather than in memory.
 */
export function pageIndexedAars(
  limit: number,
  offset: number,
  ownerOperatorId?: string | null,
): { rows: AarIndexRow[]; total: number } {
  if (!db) return { rows: [], total: 0 };
  try {
    // OFFSET IS MEASURED IN RAW ROWS, newest first — the documented paging
    // contract (tests/persistenceDurability.test.ts pins listAars(10, 1)
    // skipping one raw line, torn write and all). The index therefore pages
    // over ALL rows first and applies the owner filter to the WINDOW, exactly
    // as the file scan does; filtering before OFFSET would silently count a
    // different set (F3 regression H3, reproduced: file a2,a0 vs index a0).
    //
    // ROWID IS LOAD-BEARING FOR EQUIVALENCE. The file scan walks lines
    // newest-first, so two records sharing a stored_at (same millisecond)
    // come out in REVERSE INSERTION order; an unordered SQL tie falls back to
    // ascending rowid, i.e. insertion order, which would disagree. DESC rowid
    // reproduces the file scan exactly; it is also the natural order for
    // equal timestamps in a monotonically-appended log.
    const where = ownerOperatorId ? 'WHERE owner = ?' : '';
    const args: (string | number)[] = ownerOperatorId ? [ownerOperatorId] : [];
    const totalRow = db.prepare(`SELECT COUNT(*) AS n FROM aar ${where}`).get(...args) as { n: number };
    // Walk newest-first in chunks, mirroring the file scan exactly: skip
    // `offset` RAW rows (malformed-at-insert excluded already — the index
    // only holds parseable records), then owner-filter, then materialise up
    // to `limit` — and stop. The walk must NOT be capped at `limit + offset`
    // rows upfront: rows the filter drops still count toward the raw offset
    // window, so a pre-filter cap starves sparse owners (F3 regression H3:
    // file a2,a0 vs index a2 for limit 2 / offset 2 / owner op-a).
    const safeLimit = Math.max(0, limit);
    const safeOffset = Math.max(0, offset);
    const stmt = db.prepare('SELECT id, stored_at, owner, json FROM aar ORDER BY stored_at DESC, rowid DESC LIMIT ? OFFSET ?');
    const rows: AarIndexRow[] = [];
    const CHUNK = 512;
    let fetched = 0;
    let seen = 0;
    while (rows.length < safeLimit) {
      const chunk = stmt.all(CHUNK, fetched) as Array<{
        id: string; stored_at: string; owner: string | null; json: string;
      }>;
      if (chunk.length === 0) break;
      fetched += chunk.length;
      for (const r of chunk) {
        if (seen++ < safeOffset) continue;
        if (ownerOperatorId && r.owner !== ownerOperatorId) continue;
        rows.push({ id: r.id, storedAt: r.stored_at, ownerOperatorId: r.owner, json: r.json });
        if (rows.length >= safeLimit) break;
      }
      if (chunk.length < CHUNK) break;
    }
    return { rows, total: totalRow.n };
  } catch {
    return { rows: [], total: 0 };
  }
}

/**
 * Per-owner retention: keep the newest `keep` records for one owner, delete the
 * rest FROM THE INDEX.
 *
 * It deletes from the index only, never the JSONL — the log is append-only and
 * compaction of the file is a separate, already-existing concern. The purpose
 * here is that one organisation's activity cannot push another's records out of
 * the queryable window, which the global cap made impossible to avoid.
 *
 * Returns the number of rows removed.
 */
export function trimOwner(ownerOperatorId: string, keep: number): number {
  if (!db) return 0;
  try {
    // Same `stored_at DESC, rowid DESC` order as pageIndexedAars: equal
    // stored_at values (same millisecond) must keep the NEWEST insertions,
    // never whichever tie order the query plan happens to produce (R-F3-M4).
    const result = db.prepare(`
      DELETE FROM aar
      WHERE owner = ? AND id NOT IN (
        SELECT id FROM aar WHERE owner = ? ORDER BY stored_at DESC, rowid DESC LIMIT ?
      )
    `).run(ownerOperatorId, ownerOperatorId, Math.max(0, keep));
    return Number(result.changes ?? 0);
  } catch {
    return 0;
  }
}

/** How many records the index holds, for diagnostics and tests. */
export function indexedAarCount(): number {
  if (!db) return 0;
  try {
    return (db.prepare('SELECT COUNT(*) AS n FROM aar').get() as { n: number }).n;
  } catch {
    return 0;
  }
}

/**
 * GLOBAL retention for the index: keep only the newest `keep` rows and delete
 * the rest, oldest-first. Returns the number of rows removed.
 *
 * WHY THIS EXISTS ALONGSIDE `trimOwner`. `trimOwner` is per-owner, but the
 * index has no per-owner quota — a busy owner's rows simply accumulate, and
 * nothing called `trimOwner` at all, so `aar-index.db` grew without bound while
 * `aar.jsonl` self-capped. This is the bound the append path applies: the index
 * mirrors the JSONL's global record cap (`AAR_RETAINED_RECORDS`, 10,000), so it
 * can never hold rows the log has already dropped, and a caller paging the
 * newest records never sees an index-only ghost.
 *
 * Ordering is by `stored_at DESC, rowid DESC` — the SAME order pageIndexedAars
 * uses. The tiebreaker is load-bearing (R-F3-M4): a plain `stored_at DESC`
 * leaves ties between equal-millisecond records to the query plan — an index
 * scan happens to yield newest-rowid-first, but a temp B-tree sort yields
 * ascending rowid, the OPPOSITE of page order. At the 10,000 cap that let the
 * retained column disagree with the rows the store surfaces (and with what
 * file compaction keeps). With rowid DESC the trim keeps exactly the rows
 * pageIndexedAars would return first, under ANY plan. This matches the file
 * selector in persistence.ts (`selectRetainedAarLines` walks the log
 * last-line-first, i.e. newest append first — the same order as rowid DESC,
 * since both appendAar and the backfill process lines in file order). The
 * `aar_stored_at` index still makes the ordering cheap; the sub-select keeps
 * the newest `keep` ids and the outer DELETE removes the rest.
 * `NOT IN` with a NULL id can never match (ids are the PRIMARY KEY, non-null),
 * so the trim is total rather than escaping rows.
 */
export function trimIndexToCap(keep: number): number {
  if (!db) return 0;
  try {
    const total = (db.prepare('SELECT COUNT(*) AS n FROM aar').get() as { n: number }).n;
    const limit = Math.max(0, keep);
    if (total <= limit) return 0;
    const result = db.prepare(`
      DELETE FROM aar
      WHERE id NOT IN (
        SELECT id FROM aar ORDER BY stored_at DESC, rowid DESC LIMIT ?
      )
    `).run(limit);
    return Number(result.changes ?? 0);
  } catch {
    return 0;
  }
}

/**
 * Heal a divergent index: delete every row whose id is absent from the
 * authoritative scan's id set, so a ghost row (left behind when byte
 * compaction dropped its record from the JSONL while the count trim kept it)
 * cannot make the count-equality proof fail on every future read forever.
 *
 * `keepIds` is the scan's distinct record-id set: the caller has just taken
 * the authoritative file scan, so a row outside that set is provably not in
 * the log. Returns the number of rows removed. Same degradation contract as
 * every other export here — no open handle (or any failure) is a quiet 0, the
 * JSONL stays authoritative, and a failed purge simply leaves the next read
 * to rescan the file.
 *
 * The caller runs this inside the same synchronous step as the scan's
 * count/proof check — SQLite calls are synchronous, so no append can land
 * between the scan and the purge inside one healed read.
 */
export function deleteAarRowsAbsentFromIds(keepIds: ReadonlySet<string>): number {
  if (!db || keepIds.size === 0) return 0;
  try {
    const ids = (db.prepare('SELECT id FROM aar').all() as Array<{ id: string }>)
      .map((r) => r.id)
      .filter((id) => !keepIds.has(id));
    if (ids.length === 0) return 0;
    const result = db.prepare(
      `DELETE FROM aar WHERE id IN (${ids.map(() => '?').join(', ')})`,
    ).run(...ids);
    return Number(result.changes ?? 0);
  } catch {
    return 0;
  }
}

/**
 * Rebuild the index from the authoritative JSONL lines.
 *
 * Called lazily on first read when the index is empty but the file is not —
 * an upgraded deployment with months of existing `aar.jsonl`. Idempotent:
 * `INSERT OR REPLACE` means a second call is harmless.
 *
 * Returns how many records were indexed.
 */
export function backfillAarIndex(
  lines: readonly string[],
  parse: (line: string) => { storedAt: string; record: Record<string, unknown> } | null,
  idOf: (record: Record<string, unknown>) => string | undefined,
): number {
  if (!db) return 0;
  let n = 0;
  try {
    db.exec('BEGIN');
    const stmt = db.prepare('INSERT OR REPLACE INTO aar (id, stored_at, owner, json) VALUES (?, ?, ?, ?)');
    for (const line of lines) {
      const entry = parse(line);
      if (!entry) continue;
      const id = idOf(entry.record);
      if (!id) continue;
      const owner = typeof entry.record.ownerOperatorId === 'string' ? entry.record.ownerOperatorId : null;
      stmt.run(id, entry.storedAt, owner, JSON.stringify(entry.record));
      n += 1;
    }
    db.exec('COMMIT');
  } catch {
    try { db.exec('ROLLBACK'); } catch { /* connection already gone */ }
    return 0;
  }
  return n;
}
