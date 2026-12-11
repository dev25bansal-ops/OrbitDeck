/**
 * W47: dep-free JSONL persistence for after-action records (AARs).
 *
 * Storage format: one JSON object per line at
 *   <ORBITDECK_DATA_DIR>/aar.jsonl
 * (ORBITDECK_DATA_DIR env; default <repo-root>/data/ — the directory is
 * created lazily on the first append). Each line is an envelope of the shape
 *   { "storedAt": "<ISO timestamp>", "record": { ...the record the server persisted... } }
 * so the persisted payload can never collide with the storage metadata.
 *
 * AAR id uniqueness: the create route mints a crypto-UUID `record.id` and
 * ignores any client-supplied id, so every appended record carries a distinct,
 * server-assigned id and `getAar` can never be shadowed by a re-POSTed id.
 *
 * OPS NOTE (W47): the runtime `data/` directory holds mutable state and is
 * already covered by the repo-root .gitignore (`data/`, line 28) — nothing to
 * do here; this comment just records that the omission from git is intentional.
 *
 * Concurrency: ONE promise queue serializes every store operation — AAR
 * appends, pack writes, and also the pack read/delete that must never observe
 * a half-written file. Chaining always reads the queue tail at CALL time
 * (D-02: a captured snapshot would freeze the queue and give zero mutual
 * exclusion), so concurrent requests cannot interleave their fs writes and
 * `storedAt` ordering always matches file order. A failed operation rejects
 * only its own caller; the queue stays alive for the next writer.
 *
 * D-49: the ownership-guarded DELETE runs as ONE queued task
 * (`deleteScenarioPackAsOwner`): the owner read, the caller check and the
 * unlink share a single queue entry, so a publish that lands between them can
 * no longer swap the pack being authorized for deletion. The pack checked is
 * always the pack deleted.
 *
 * W54: the certificate-hash canonicalization below mirrors the client's
 * buildCertificateHashInput in
 * src/web/src/components/aar/QualificationCertificateModal.tsx — the
 * certificate PDF displays the client-computed SHA-256, so the server-side
 * recomputation must serialize the stored record with the EXACT same key
 * order (JSON key order is load-bearing in JSON.stringify).
 */
import fs from 'fs';
import path from 'path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'url';
import { openAarIndex, indexAar, getIndexedAar, pageIndexedAars, backfillAarIndex, indexedAarCount, trimIndexToCap, deleteAarRowsAbsentFromIds } from './aarIndex.js';
import { log } from './logger.js';
// ENH-10: single canonicalization shared with the client — kills the
// hand-mirrored buildCertificateHashInput drift class permanently.
import { buildCertificateHashInput } from '../../shared/aarCanonicalization.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface AarEntry {
  storedAt: string;
  record: Record<string, unknown>;
}

export interface AarPage {
  aars: AarEntry[];
  total: number;
}

// Repo-root resolution mirrors telemetry.ts resolveRepoRoot(): walk up from
// __dirname looking for the datasets/ anchor (dev machines), then for src/
// (committed, present on CI), else the corrected relative calculation.
//
// S1-1: the walk itself is the pure, testable `resolveRepoRootFrom(startDir)`.
// `__dirname` cannot be faked at runtime (and the shipped image's value —
// /app/dist/server/src — cannot be reproduced on a Windows dev box), so the
// image-layout arithmetic is pinned by calling the helper with a SYNTHETIC
// start directory. resolveRepoRoot() is now only the env check + delegation.
export function resolveRepoRootFrom(startDir: string): string {
  let dir = startDir;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'datasets'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  // datasets/ is gitignored — absent on CI. Walk for src/ (committed) instead.
  dir = startDir;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'src', 'server', 'src', 'server.ts'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  // S1-1: the legacy dist-relative fallback is only meaningful when it lands
  // ON a directory that can plausibly be a repo root. In the shipped image
  // __dirname is /app/dist/server/src, so four parents up is the filesystem
  // root — and '<root>/data' is neither the mounted /repo/data volume nor
  // writable by the unprivileged `node` user (mkdir EACCES). Returning the
  // root silently turned that into a data-loss bug; fail loudly instead and
  // name the two documented knobs that fix it. Dev trees never reach this
  // branch: they carry datasets/ or the committed src/server/src/server.ts
  // anchor above __dirname and returned from a walk above.
  const legacyRoot = path.resolve(startDir, '../../../..');
  if (path.dirname(legacyRoot) === legacyRoot) {
    throw new Error(
      `Could not locate the repository root from ${startDir}: the dist-relative fallback `
      + `resolved to the filesystem root (${legacyRoot}), which cannot hold the data directory. `
      + 'Set ORBITDECK_DATA_DIR (compose does: /repo/data) or ORBITDECK_REPO_ROOT explicitly.',
    );
  }
  return legacyRoot;
}

function resolveRepoRoot(): string {
  const envRoot = process.env.ORBITDECK_REPO_ROOT;
  if (envRoot) return path.resolve(envRoot);
  return resolveRepoRootFrom(__dirname);
}

// Read at CALL time (not module load) so tests can redirect the store per
// file via process.env.ORBITDECK_DATA_DIR before exercising the routes.
export function getDataDir(): string {
  const configured = process.env.ORBITDECK_DATA_DIR;
  if (configured && configured.trim().length > 0) return path.resolve(configured.trim());
  return path.join(resolveRepoRoot(), 'data');
}

export function getAarFilePath(): string {
  return path.join(getDataDir(), 'aar.jsonl');
}

// W47: the serialized store queue — every AAR append and every pack
// write/read/delete chains onto this single promise.
let writeQueue: Promise<void> = Promise.resolve();

/**
 * Chain one task onto the queue tail as it stands at CALL time. A task must
 * never await another queued operation from inside itself — that deadlocks.
 */
function enqueueStoreTask<T>(task: () => Promise<T>): Promise<T> {
  const run = writeQueue.then(task);
  // Swallow failures into the queue tail (the caller still sees the error) so
  // one bad write cannot poison every subsequent operation.
  writeQueue = run.then(() => undefined, () => undefined);
  return run;
}

/**
 * Append one AAR record as a single JSON line. Resolves with the stored
 * envelope (including the server-assigned storedAt). Creates the data
 * directory lazily on first use.
 *
 * K6R-09: the log is bounded — once it passes AAR_COMPACT_THRESHOLD_BYTES and
 * then AAR_RETAINED_RECORDS, the oldest records are dropped on this same
 * queued task, so a reader never observes a compaction in flight.
 */
export function appendAar(record: Record<string, unknown>): Promise<AarEntry> {
  return enqueueStoreTask(async () => {
    // Built INSIDE the queued closure so storedAt ordering equals file order.
    const entry: AarEntry = { storedAt: new Date().toISOString(), record };
    await fs.promises.mkdir(getDataDir(), { recursive: true }); // W47: lazy create
    // Item 1 (torn-tail separator): a crash mid-append leaves a partial final
    // line with NO trailing newline. Appending the next complete JSON line
    // directly onto those torn bytes merges the new record onto the malformed
    // line, and parseAarLine null-skips BOTH forever — one crash losing two
    // records. Before writing, ensure the file ends with '\n' — probed on
    // EVERY append (stat + 1-byte read of the last byte inside
    // ensureAarTailTerminated, deliberately uncached), prepending a
    // separator newline when a torn tail is found. The torn line itself stays
    // skipped; the new record lands on its own line. Queue serialization is
    // preserved (this runs inside the queued closure).
    const prefix = await ensureAarTailTerminated();
    await fs.promises.appendFile(getAarFilePath(), prefix + JSON.stringify(entry) + '\n', 'utf8');
    // G5: keep the SQLite index alongside the authoritative log. The file write
    // above is the durable one; the index is a query accelerator, so a failure
    // here is swallowed inside indexAar and never breaks the append.
    const idx = openAarIndex(getDataDir());
    if (idx) {
      const id = typeof record.id === 'string' ? record.id : undefined;
      if (id) {
        indexAar({
          id,
          storedAt: entry.storedAt,
          ownerOperatorId: typeof record.ownerOperatorId === 'string' ? record.ownerOperatorId : null,
          json: JSON.stringify(record),
        });
        // Retention: the index used to grow without bound because nothing ever
        // deleted rows (trimOwner had zero call sites). Trim it to the same
        // global cap the JSONL uses, inside the queued task that appended, so
        // the accelerator never outgrows the authoritative log.
        trimIndexToCap(aarIndexRetainedRecords());
      }
    }
    withdrawIndexVerified();
    // K6R-09: bound the log here, inside the queued task that appended.
    await compactAarLogIfNeeded();
    return entry;
  });
}

/**
 * K6R-09: retention cap for aar.jsonl, in RECORDS. The log is append-only and
 * every POST /api/aar adds a line, so an un-capped file grows without bound and
 * every read used to materialise all of it. Retention is the CONJUNCTION of this
 * count and the byte budget below: appendAar compacts inside the SAME queued
 * task that appended, keeping the newest records until either budget is reached,
 * so the file and the working set of a read both stay bounded. A file of very
 * few but very large records is bounded by the BYTE budget (the count never
 * reaches 10 000 on its own).
 */
export const AAR_RETAINED_RECORDS = 10_000;

/**
 * Retention cap for aar-index.db, in ROWS — mirrors AAR_RETAINED_RECORDS so the
 * accelerator is never allowed to hold records the JSONL has dropped.
 *
 * `ORBITDECK_AAR_INDEX_CAP` overrides it ONLY so tests can exercise the trim
 * with a handful of rows instead of inserting 10,001. It is not documented as an
 * operator knob (the .env.example explains that a shorter log is harmless — the
 * index just trims to match).
 */
export function aarIndexRetainedRecords(): number {
  const override = parseInt(process.env.ORBITDECK_AAR_INDEX_CAP ?? '', 10);
  return Number.isFinite(override) && override >= 0 ? override : AAR_RETAINED_RECORDS;
}
/**
 * Byte budget — doubles as the compaction trigger and as the byte half of the
 * retention policy. The trigger is a cheap stat() rather than a line count, so
 * the common append never re-reads the file just to discover it is under budget.
 */
const AAR_COMPACT_THRESHOLD_BYTES = 32 * 1024 * 1024;

/** Every non-blank line of aar.jsonl, oldest first. Read failure yields []. */
async function readAarLines(): Promise<string[]> {
  let raw: string;
  try {
    raw = await fs.promises.readFile(getAarFilePath(), 'utf8');
  } catch {
    return []; // store not created yet — an empty list, not an error
  }
  return raw.split('\n').filter((l) => l.trim().length > 0);
}

/**
 * Item 1: return '\n' when the next append must be preceded by a separator,
 * '' when the file already ends with a newline (or does not exist / is empty).
 * Callers must already hold the store queue (appendAar does).
 *
 * The probe reads only the last byte (stat + a 1-byte read at size-1), never
 * the whole file, and runs on every append inside the serialized queue — cheap
 * enough that no cross-append cache is worth the staleness reasoning. An
 * externally seeded torn tail is therefore always caught.
 */
async function ensureAarTailTerminated(): Promise<string> {
  const target = getAarFilePath();
  let size: number;
  try {
    size = (await fs.promises.stat(target)).size;
  } catch {
    return ''; // no file yet — the append creates it, empty tail needs no separator
  }
  if (size === 0) return '';
  try {
    const handle = await fs.promises.open(target, 'r');
    try {
      const buf = Buffer.alloc(1);
      await handle.read(buf, 0, 1, size - 1);
      return buf[0] !== 0x0a ? '\n' : ''; // torn final line — separate before the next record
    } finally {
      await handle.close();
    }
  } catch {
    return ''; // unreadable tail — fall through to the plain append (pre-fix behaviour)
  }
}

/** Parse one aar.jsonl line into its envelope, or null when malformed. */
function parseAarLine(line: string): AarEntry | null {
  try {
    const parsed = JSON.parse(line) as { storedAt?: unknown; record?: unknown };
    if (
      parsed && typeof parsed === 'object'
      && typeof parsed.storedAt === 'string'
      && parsed.record !== null && typeof parsed.record === 'object'
    ) {
      return { storedAt: parsed.storedAt, record: parsed.record as Record<string, unknown> };
    }
    // Malformed lines (e.g. a crash mid-append) are skipped, never fatal.
    return null;
  } catch { return null; /* skip malformed line */ }
}

/**
 * K6R-09: pick the lines to KEEP when the log has to be compacted.
 *
 * Retention is a CONJUNCTION of the two budgets, not a disjunction: walk back
 * from the newest line and stop at whichever ceiling binds first. The older
 * revision returned early when `lines.length <= AAR_RETAINED_RECORDS`, so a file
 * made of a handful of very large records (each a few hundred KB) sailed past
 * the byte gate forever — the count never reached 10 000, compaction never ran,
 * and the "bounded" log kept growing while every GET read it whole.
 *
 * The newest line is always kept: compaction runs inside the SAME queued task
 * as the append, so dropping the record that was just persisted would be
 * silent data loss. Returns oldest-first (input order preserved).
 */
export function selectRetainedAarLines(lines: string[]): string[] {
  const kept: string[] = [];
  let keptBytes = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (kept.length >= AAR_RETAINED_RECORDS) break;
    const cost = Buffer.byteLength(lines[i], 'utf8') + 1; // + the newline
    if (kept.length > 0 && keptBytes + cost > AAR_COMPACT_THRESHOLD_BYTES) break;
    kept.push(lines[i]);
    keptBytes += cost;
  }
  kept.reverse();
  return kept;
}

/**
 * K6R-09: bound the log once it passes AAR_COMPACT_THRESHOLD_BYTES.
 * tmp + rename, so a crash mid-compaction leaves the previous COMPLETE log in
 * place rather than a half-written one. Callers must already hold the queue.
 */
async function compactAarLogIfNeeded(): Promise<void> {
  const target = getAarFilePath();
  let size: number;
  try {
    size = (await fs.promises.stat(target)).size;
  } catch { return; }
  if (size <= AAR_COMPACT_THRESHOLD_BYTES) return;
  const lines = await readAarLines();
  const kept = selectRetainedAarLines(lines);
  if (kept.length === lines.length && kept.length > 0) return; // nothing to drop
  const tmp = target + '.tmp';
  await fs.promises.writeFile(tmp, kept.join('\n') + '\n', 'utf8');
  await fs.promises.rename(tmp, target);
}

/**
 * Newest first: index 0 is the most recently appended record. `total` counts
 * every parseable record in the file so clients can paginate honestly.
 *
 * K6R-09: the page is addressed by offset from the END of the file and only
 * the requested records are materialised. The previous implementation reversed
 * the fully-parsed array before slicing, so a large log built one object per
 * record in memory just to discard all but `limit` of them. `total` still
 * costs a parse per line — an honest count cannot know otherwise without a
 * side index — but the returned page is now proportional to `limit`.
 *
 * S2 (AAR ownership scoping): when `ownerOperatorId` is given, ONLY that
 * owner's records are counted and paged. Previously the route paged the WHOLE
 * store and then filtered by owner in the handler, so with enough records from
 * other operators a caller's own newest page came back empty while `total`
 * (the all-operator count) implied more — the honest fix is to filter here,
 * HOP-by-record, so `total` and the page both describe the caller's own store.
 * An owner predicate is applied at the per-record step, so a sparse owner
 * (records scattered through the log) still gets a full page.
 *
 * `offset` is measured in RAW store lines, newest first — malformed lines
 * included — whether or not an owner filter is supplied. That is the documented
 * paging contract (tests/persistenceDurability.test.ts pins `listAars(10, 1)`
 * skips one raw line, torn write and all). Skipping `offset` raw lines first,
 * then filtering the remaining window by owner and materialising up to `limit`,
 * keeps both contracts true at once. `total` is counted over the WHOLE file so
 * the owner's page ceiling stays honest even when older records are off-page.
 */
export async function listAars(
  limit: number = 50,
  offset: number = 0,
  ownerOperatorId?: string | null,
): Promise<AarPage> {
  // F3: serve the page from the SQLite index when it is open and its contents
  // are proven to mirror the file (see verifiedDir). Correctness comes first:
  // any doubt — index closed, failed to open, no proof — falls through to the
  // authoritative file scan below, so the index makes reads faster but never
  // different. An append withdraws the proof (withdrawIndexVerified), which
  // rules out the one ordering hazard: a storedAt TIE where the file walk
  // (last-line first) and the index (rowid fallback) could disagree. The
  // verified fast path never rescans, so an EXTERNAL truncation of the log
  // under a live proof is undetected until the proof is withdrawn (F5
  // residual — see healDivergentIndexFromFreshScan); internal compaction
  // never empties the log.
  //
  // F3 REGRESSION (H1/H2, found by a regression scout hours after shipping):
  // the proof used to be granted UNCONDITIONALLY after a scan. That was wrong
  // in two reproduced ways — with the index unopenable it granted a proof
  // over a null driver (every later read answered empty), and a store
  // backfilled only to the retention cap was treated as fully indexed (the
  // untouched history vanished on the second read). The proof is now granted
  // ONLY at the end of the scan and ONLY on a PROVABLE EQUALITY: the index is
  // open and its row count equals the parseable record count the scan just
  // measured. A partial backfill, a driver-less runtime, or a backfill/append
  // race cannot fake that equality; on any mismatch the next read rescans.
  const indexOpen = openAarIndex(getDataDir()) !== null;
  const verified = indexOpen && markIndexVerified(getDataDir());
  let backfill: Promise<void> | null = null;
  if (indexOpen && !verified && indexEmpty()) backfill = ensureIndexPopulated();
  if (verified) {
    const safeOffset = Math.max(0, offset);
    const safeLimit = Math.max(0, limit);
    const page = pageIndexedAars(safeLimit, safeOffset, ownerOperatorId ?? undefined);
    {
      const aars: AarEntry[] = [];
      let corrupt = false;
      for (const row of page.rows) {
        try {
          aars.push({ storedAt: row.storedAt, record: JSON.parse(row.json) as Record<string, unknown> });
        } catch {
          corrupt = true;
          break;
        }
      }
      if (!corrupt) return { aars, total: page.total };
    }
  }
  if (backfill) await backfill;
  const lines = await readAarLines();
  const safeOffset = Math.max(0, offset);
  const safeLimit = Math.max(0, limit);
  // Lines at index >= `end` are the newest `offset` raw lines to skip.
  const end = Math.max(0, lines.length - safeOffset);
  const aars: AarEntry[] = [];
  let total = 0;
  // Finding 2: the UNFILTERED parseable count — the proof denominator. The
  // index count is global (all owners), so the equality below must compare
  // against every parseable record in the log, collected here BEFORE the
  // owner filter — never against the owner-scoped `total`, which is the
  // RETURNED page's ceiling and nothing more.
  let parseable = 0;
  // Single newest-first pass over the WHOLE file: count every matching record
  // for `total`, but only materialise records INSIDE the post-offset window
  // (i < end) and stop paging once `limit` is reached.
  for (let i = lines.length - 1; i >= 0; i--) {
    const parsed = parseAarLine(lines[i]);
    if (!parsed) continue;
    parseable++;
    if (ownerOperatorId && parsed.record.ownerOperatorId !== ownerOperatorId) continue;
    total++;
    if (i < end && aars.length < safeLimit) aars.push(parsed);
  }
  // F3 regression fix: grant the index proof only when it is PROVABLE from
  // this scan — the index is open and holds exactly the parseable records the
  // file holds. A partial backfill (H1) or a closed/unopenable index (H2)
  // fails the equality and the next read simply rescans.
  if (indexOpen && indexedAarCount() === parseable) {
    setIndexVerified(getDataDir());
  } else if (indexOpen) {
    // Divergent: heal BEFORE granting — a ghost row would otherwise keep
    // failing this equality on every read forever (permanent full scans).
    // Finding 1: the purge must NOT run against the snapshot above — it was
    // taken OUTSIDE the store queue, so a concurrent append/indexAar can
    // have landed a real record that the stale scanIds would wrongly purge.
    // Re-scan + heal + proof-check INSIDE enqueueStoreTask, where appends
    // cannot interleave. The page computed above is still returned as-is
    // (scan-wins semantics unchanged); only heal/proof safety moves inside.
    await enqueueStoreTask(() => healDivergentIndexFromFreshScan());
  }
  return { aars, total };
}

/**
 * Fetch one record by its server-assigned `record.id` (see the create route:
 * the server replaces any client-supplied id with a crypto UUID). Newest-first
 * scan, so a duplicate id — which the server-minted UUIDs make impossible via
 * the normal route — would otherwise resolve to its latest stored copy.
 * Undefined when absent.
 */
export async function getAar(id: string): Promise<AarEntry | undefined> {
  // G5: indexed lookup first. The index is keyed on id, so this is O(log n)
  // rather than reading the file. Falls through to the scan below whenever the
  // index is unavailable — unopened, failed, or not yet backfilled — so a
  // missing index costs speed, never a record.
  //
  // Item 2 (retention ghosts): the index hit was trusted UNCONDITIONALLY, but
  // the two retention axes disagree — JSONL compaction keeps <10k lines by
  // BYTES (32 MiB) while the index trim (before compaction) kept 10k by COUNT.
  // A record dropped by byte-compaction could therefore still be served from
  // the index forever: a ghost listAars never shows (it is protected by its
  // count-equality proof) but getAar happily returned. Mirror that proof
  // here: an index hit is served only when the index is PROVEN to mirror the
  // file (markIndexVerified — no append since the proof — AND row count equals
  // the parseable record count a fresh scan just measured). Any doubt falls
  // through to the authoritative scan, which also covers pre-fix ghost rows
  // already sitting in deployed indexes. The scan is the price of the proof;
  // correctness first, exactly as listAars does.
  openAarIndex(getDataDir());
  const hit = await ensureIndexPopulated().then(() => getIndexedAar(id));
  if (hit && markIndexVerified(getDataDir())) {
    try {
      JSON.parse(hit.json) as Record<string, unknown>; // corrupt blob ⇒ catch ⇒ fall through to the scan
      // Authoritative scan is also the proof: count parseable records and
      // locate the id in one pass. The index hit is returned only on exact
      // count equality (ghost rows make the index count exceed the file's).
      const lines = await readAarLines();
      let parseable = 0;
      let found: AarEntry | undefined;
      for (let i = lines.length - 1; i >= 0; i--) {
        const parsed = parseAarLine(lines[i]);
        if (!parsed) continue;
        parseable++;
        if (!found && parsed.record.id === id) found = parsed;
      }
      if (indexedAarCount() === parseable) {
        // Proven mirror: answer from the scan just taken (the same record the
        // index holds, now verified against the authoritative log). If the id
        // is absent from the log the scan answer — undefined — wins even when
        // the counts coincide, so a coincidentally-equal ghost cannot leak.
        return found;
      }
      // Proof failed (a ghost or a stale row): heal, then return the
      // already-taken scan answer — undefined when the log dropped it. The
      // heal makes the proof re-grantable instead of failing it forever.
      // Finding 1: same discipline as listAars — the purge must run against a
      // FRESH scan inside the store queue, never against the snapshot above,
      // whose ids may already be stale (a concurrent append may have indexed
      // a real record after our read straddled it).
      await enqueueStoreTask(() => healDivergentIndexFromFreshScan());
      if (found) return found;
      return undefined;
    } catch {
      // A corrupt JSON blob in the index is not authoritative; fall through.
    }
  } else if (hit) {
    // Exists in the index but the mirror is unproven — never serve it blind.
    // Fall through to the scan, which finds the record iff the log holds it.
  }
  // Authoritative path (also the fallback). K6R-09: early-exit reverse scan.
  const lines = await readAarLines();
  for (let i = lines.length - 1; i >= 0; i--) {
    const parsed = parseAarLine(lines[i]);
    if (parsed && parsed.record.id === id) return parsed;
  }
  return undefined;
}

/**
 * G5: populate the index from the log the first time it is needed.
 *
 * An upgraded deployment has months of `aar.jsonl` and an empty index. Rather
 * than a migration step nobody runs, the first read backfills. Guarded so it
 * happens once per process, and idempotent by construction
 * (`INSERT OR REPLACE`), so a restart mid-backfill simply redoes it.
 */
/**
 * F3: read-path verification state for the index (see listAars).
 *
 * `verifiedDir` names the data dir whose index is proven to mirror the file:
 * set after a successful backfill (which built it FROM the file), after a
 * file-scan read whose count exactly equals the index row count, or after the
 * heal helper's fresh scan equally proves the mirror (inside the store queue
 * when healing, so no append can interleave the scan and the proof). The
 * proof is deliberately CONSERVATIVE: the very first append after
 * verification withdraws it, and it is re-granted ONLY on such a provable
 * count equality measured by a fresh scan — never carried across an append.
 * That makes the storedAt-tie hazard (file walks last-first; SQLite falls back
 * to rowid) impossible — between the proof and any indexed read there is no
 * new row at all. The cost is that an append-active store reads from the file;
 * that is the correct trade (a review board reading a big log is not the
 * writer that needs speed).
 */
let verifiedDir: string | null = null;
function markIndexVerified(dataDir: string): boolean {
  return verifiedDir === dataDir;
}
function setIndexVerified(dataDir: string): void {
  verifiedDir = dataDir;
}
function clearBackfillNeeded(dataDir: string): void {
  setIndexVerified(dataDir);
}
/** An append lands: the index may no longer provably mirror the file. */
function withdrawIndexVerified(): void {
  verifiedDir = null;
}

/**
 * Heal a divergent index from an authoritative scan: purge index rows whose
 * ids are absent from the scan, and backfill every scan record the index is
 * missing. Without this the 10k-count trim (which runs before byte
 * compaction) leaves a ghost row whose presence makes the count-equality
 * proof fail on EVERY subsequent read — the proof is withdrawn but nothing
 * deletes the row, so reads are permanent full-scans until a later trim
 * happens to evict the ghost. After a successful heal the counts are equal
 * again and `setIndexVerified` CAN re-grant the proof — both readers do so
 * in the same read when the post-heal equality holds (listAars, and getAar
 * via this helper). Verified reads never rescan, so the only re-grants are
 * the ones this heal path itself performs.
 *
 * FINDING 1 (queue discipline): callers must NEVER purge against a scan
 * taken OUTSIDE `enqueueStoreTask`. The scan snapshot races concurrent
 * appends: readAarLines can straddle an appendAar, whose queued
 * appendFile+indexAar then lands a REAL record before the reader's
 * continuation purges it as absent-from-scan (permanent verified-read
 * omission until the next append). So this helper runs its OWN fresh
 * readAarLines, and callers invoke it inside `enqueueStoreTask` — where
 * appends cannot interleave between the read and the purge. Missing scan
 * records are backfilled from the very lines just read, so the heal never
 * takes a second, racer-unsafe line read. Scan-wins correctness is
 * unchanged: the caller's snapshot scan still answers this read; only
 * heal/proof safety moves inside the queue.
 *
 * FINDING 5 (empty scan, minimal-safe): an empty scan conflates a
 * read-failure [] with a genuinely emptied log (readAarLines returns [] on
 * error). Healing a genuine empty log purges every row and withdraws the
 * proof; healing a read FAILURE must purge nothing. The fresh read above
 * cannot tell the two apart, so an empty fresh scan is verified by a
 * direct stat probe of the log file: present-and-zero-bytes ⇒ readable-
 * empty ⇒ purge; absent or non-zero (read failure) ⇒ leave the index
 * untouched. This distinguishes them WITHOUT changing readAarLines'
 * contract for its other callers.
 *
 * On a non-empty scan: purge absent rows, backfill missing records
 * (oldest-first — Finding 4, see below), then re-grant the proof iff the
 * post-heal index count equals the fresh scan's parseable count; otherwise
 * withdraw it. On a readable-empty scan: purge all rows and withdraw the
 * proof (counts equal at zero, but the proof is not RE-granted — the next
 * read re-verifies, still cheaply via the empty file). RESIDUAL (F5): an
 * EXTERNAL truncation of the log to empty while a proof is live is not
 * detected until that proof is withdrawn — listAars' verified fast path
 * answers from the index without rescanning — but internal compaction
 * never empties the log (the newest record is always kept), so only an
 * out-of-process truncation can strand a stale proof.
 */
async function healDivergentIndexFromFreshScan(): Promise<void> {
  const dataDir = getDataDir();
  const lines = await readAarLines();
  const scanIds = new Set<string>();
  const scanEntries: AarEntry[] = [];
  let parseable = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    const parsed = parseAarLine(lines[i]);
    if (!parsed) continue;
    parseable++;
    if (typeof parsed.record.id === 'string') scanIds.add(parsed.record.id);
    scanEntries.push(parsed);
  }

  if (scanIds.size === 0) {
    // Finding 5 gate: only a genuinely readable-empty log may purge.
    // Absent (never created / read failure) or non-zero (read failure on a
    // non-empty log) ⇒ the empty scan is untrustworthy ⇒ purge nothing.
    let readableEmpty = false;
    try {
      readableEmpty = (await fs.promises.stat(getAarFilePath())).size === 0;
    } catch {
      readableEmpty = false;
    }
    if (readableEmpty) {
      // Every row is a ghost. `deleteAarRowsAbsentFromIds(∅)` refuses an
      // empty keep-set by design, so reach the same total delete through
      // the existing global-cap seam: keep-newest-0 deletes every row.
      const removedAll = trimIndexToCap(0);
      if (removedAll > 0) {
        log.info(`[AAR] healed index: removed ${removedAll} divergent row(s) absent from aar.jsonl (log readable-empty)`);
      }
    }
    withdrawIndexVerified();
    return;
  }

  const removed = deleteAarRowsAbsentFromIds(scanIds);
  if (removed > 0) {
    log.info(`[AAR] healed index: removed ${removed} divergent row(s) absent from aar.jsonl`);
  }
  if (indexedAarCount() < scanIds.size) {
    // Finding 4: scanEntries is newest-first (the loop above walks backwards),
    // but backfill must insert OLDEST-first so rowid order mirrors file order —
    // pageIndexedAars breaks same-ms ties by rowid DESC, and a newest-first
    // backfill would reverse the tie order relative to the file scan. Same
    // order ensureIndexPopulated uses (raw lines, oldest first).
    const stamp = (e: AarEntry) => JSON.stringify(e);
    const n = backfillAarIndex(
      [...scanEntries].reverse().map(stamp),
      parseAarLine,
      (record) => (typeof record.id === 'string' ? record.id : undefined),
    );
    if (n > 0) log.info(`[AAR] healed index: backfilled ${n} missing record(s) from the scan`);
  }
  // Finding 3: re-grant on fresh equality — this is the single heal+grant
  // point both readers share (mirrors listAars' former inline behaviour and
  // fixes getAar, which previously withdrew the proof and never re-granted
  // it from its heal path).
  if (indexedAarCount() === parseable) {
    setIndexVerified(dataDir);
  } else {
    withdrawIndexVerified();
  }
}

/** True when the index holds no rows yet (first read of an upgraded store). */
function indexEmpty(): boolean {
  return indexedAarCount() === 0;
}

let backfillPromise: Promise<void> | null = null;
function ensureIndexPopulated(): Promise<void> {
  if (indexedAarCount() > 0) return Promise.resolve();
  if (backfillPromise) return backfillPromise;
  backfillPromise = (async () => {
    const lines = await readAarLines();
    if (lines.length === 0) return;
    const n = backfillAarIndex(
      lines,
      parseAarLine,
      (record) => (typeof record.id === 'string' ? record.id : undefined),
    );
    if (n > 0) log.info(`[AAR] backfilled index with ${n} record(s) from aar.jsonl`);
    clearBackfillNeeded(getDataDir());
  })().catch(() => { /* index unavailable — the file remains authoritative */ });
  return backfillPromise;
}

// W54 + ENH-10: buildCertificateHashInput is now single-sourced from
// src/shared/aarCanonicalization.ts (imported above) — previously mirrored by
// hand from the client, the exact duplication that silently invalidates every
// issued certificate hash when one side reorders a field. Re-exported so
// existing importers (server.ts, tests) keep their paths.
export { buildCertificateHashInput } from '../../shared/aarCanonicalization.js';

// W54: server-side SHA-256 over the same canonical string the client feeds to
// WebCrypto (computeCertificateHash in the modal). Both produce identical
// lowercase hex; node:crypto just does it synchronously. `certNumber` is the
// optional override documented on buildCertificateHashInput above.
export function computeCertificateHash(
  record: Record<string, unknown>,
  certNumber?: unknown,
): string {
  return createHash('sha256')
    .update(buildCertificateHashInput(record, certNumber), 'utf8')
    .digest('hex');
}

// ─── ENH-04: scenario pack persistence ─────────────────────────────────────
// Instructors author scenario YAMLs in the authoring studio and POST them to
// /api/scenarios/packs. Packs are stored as individual YAML files under
//   <ORBITDECK_DATA_DIR>/scenario-packs/
// (same JSONL-style data-dir discipline as aar.jsonl; gitignored via data/).
// GET /api/scenarios/packs lists every pack with server-side schema
// validation status so invalid packs surface with errors instead of being
// silently dropped. DELETE removes by filename through
// `deleteScenarioPackAsOwner` (D-49: owner read + caller check + unlink are one
// queued task, atomic with respect to publishes). Every pack operation — write,
// list, guarded delete — goes through the shared serialized queue, so
// concurrent POSTs never interleave and a read never sees a half-written file.

export interface ScenarioPackFile {
  /** Filename without the .yaml extension — also the pack id. */
  id: string;
  /** Raw YAML text exactly as persisted. */
  yaml: string;
  /** Server-side validation errors; empty array = valid. */
  errors: string[];
  /** ISO timestamp of when the pack was persisted. */
  storedAt: string;
  /**
   * A-5 (Wave 13): operatorId of the instructor who published the pack, read
   * from the `<id>.owner` sidecar. Undefined for packs persisted out-of-band
   * (hand-edited files predating ownership) — the DELETE route treats those as
   * unowned and lets any instructor remove them.
   */
  createdBy?: string;
  /**
   * S1-6: stat identity of the pack body — the cache key the listing route
   * uses so an unchanged pack's YAML is not re-parsed on every request.
   * Undefined on unreadable entries (there is no body to stat).
   */
  mtimeMs?: number;
  /** S1-6: file size in bytes, the second half of the cache key. */
  sizeBytes?: number;
}

function getScenarioPacksDir(): string {
  return path.join(getDataDir(), 'scenario-packs');
}

/** Sanitize an instructor-supplied pack id to a safe filename stem. */
export function sanitizePackId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  // Allow letters, digits, dash, underscore, dot (not leading); cap 64 chars.
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(trimmed)) return null;
  // No path traversal or Windows drive tricks.
  if (trimmed.includes('..') || trimmed.includes('/') || trimmed.includes('\\')) return null;
  return trimmed;
}

/** Path to a pack's YAML body. */
function packYamlPath(id: string): string {
  return path.join(getScenarioPacksDir(), `${id}.yaml`);
}
/**
 * A-5: path to a pack's ownership sidecar. Kept in a separate file so the raw
 * author YAML is never mutated and `listScenarioPacks` (which only reads
 * `.yaml`) is unaffected. Holds the publishing instructor's operatorId.
 */
function packOwnerPath(id: string): string {
  return path.join(getScenarioPacksDir(), `${id}.owner`);
}

/**
 * @deprecated D-49: unconditional overwrite path. This wrote BOTH the body and
 * the `.owner` sidecar with no ownership check, so a caller could clobber
 * another instructor's fault-routing YAML and steal their delete rights.
 * Production code MUST call `publishScenarioPackAsOwner` (ownership-checked).
 *
 * Retained ONLY as a test-arrangement helper for the D-02 queue-serialisation
 * cases, which use it to arrange state. It now DELEGATES, so a future caller
 * cannot reintroduce the overwrite-without-ownership bug; a foreign-owned pack
 * throws instead of being clobbered.
 */
export function appendScenarioPack(id: string, yaml: string, createdBy?: string): Promise<ScenarioPackFile> {
  return enqueueStoreTask(async () => {
    if (createdBy) {
      const { exists, createdBy: owner } = await readScenarioPackOwnership(id);
      if (exists && owner !== null && owner !== createdBy) {
        throw new Error(
          `appendScenarioPack (deprecated): pack ${id} is owned by ${owner}; use publishScenarioPackAsOwner`,
        );
      }
    }
    await fs.promises.mkdir(getScenarioPacksDir(), { recursive: true });
    const storedAt = new Date().toISOString();
    // R7: write the OWNER SIDECAR FIRST. The body used to be written first, so
    // a crash between the two writes left a pack with no owner file — and
    // `deleteScenarioPackAsOwner` treats a missing sidecar as UNOWNED, so the
    // next instructor could delete it. Writing the sidecar first means a crash
    // leaves an ORPHAN sidecar with no body, which `readScenarioPackOwnership`
    // reports as `{exists:false}` (the body stat fails first): invisible to
    // DELETE, and a retry simply rewrites both. This SHRINKS the window; two
    // files cannot be made atomic portably.
    if (createdBy) {
      await fs.promises.writeFile(packOwnerPath(id), createdBy, 'utf8');
    }
    await fs.promises.writeFile(packYamlPath(id), yaml, 'utf8');
    return { id, yaml, errors: [] as string[], storedAt, createdBy };
  });
}

/** Outcome of an ownership-checked publish. */
export type ScenarioPackPublishResult =
  | { outcome: 'published'; pack: ScenarioPackFile }
  | { outcome: 'conflict'; createdBy: string | null };

/**
 * Ownership-checked publish.
 *
 * D-49 class, sibling half: `appendScenarioPack` overwrote BOTH the body and the
 * `.owner` sidecar unconditionally, while DELETE went through
 * `deleteScenarioPackAsOwner`. So instructor B could POST over instructor A's
 * pack — clobbering the fault-routing YAML that the client compiles and
 * injects — and simultaneously steal delete rights, while A's DELETE then 403'd.
 *
 * The ownership read and the write happen inside ONE `enqueueStoreTask` entry,
 * mirroring `deleteScenarioPackAsOwner`. A two-entry read-then-write chain would
 * reintroduce exactly the TOCTOU window D-49 was created to close.
 */
export function publishScenarioPackAsOwner(
  id: string,
  yaml: string,
  operatorId: string | undefined,
): Promise<ScenarioPackPublishResult> {
  return enqueueStoreTask(async () => {
    const { exists, createdBy } = await readScenarioPackOwnership(id);
    // An unowned pack (no sidecar) is claimable by anyone; an owned pack is
    // writable only by its owner.
    if (exists && createdBy !== null && createdBy !== operatorId) {
      return { outcome: 'conflict', createdBy };
    }
    await fs.promises.mkdir(getScenarioPacksDir(), { recursive: true });
    const storedAt = new Date().toISOString();
    // R7: the OWNER SIDECAR is written FIRST. Body-first meant a crash between
    // the two writes left a pack whose owner file was missing, and
    // `deleteScenarioPackAsOwner` treats a missing sidecar as unowned — a
    // one-shot authorisation bypass. Sidecar-first instead leaves an orphan
    // sidecar with no body, which reads back as `{exists:false}`: invisible to
    // DELETE, and a retry rewrites both.
    if (operatorId) {
      await fs.promises.writeFile(packOwnerPath(id), operatorId, 'utf8');
    }
    await fs.promises.writeFile(packYamlPath(id), yaml, 'utf8');
    return {
      outcome: 'published',
      pack: { id, yaml, errors: [] as string[], storedAt, createdBy: operatorId },
    };
  });
}

/** Read every persisted pack. Queued so a listing can never observe a pack
 *  mid-write. A read failure on one file surfaces as that
 *  pack's error entry — the listing itself never throws. Validation is
 *  performed by the caller (server.ts owns the compiled schema validator so
 *  this module stays dep-free); this function returns raw YAML + read errors. */
export function listScenarioPacks(): Promise<ScenarioPackFile[]> {
  return enqueueStoreTask(readAllScenarioPacks);
}

/**
 * S1-6: count the packs owned by `operatorId`.
 *
 * POST /api/scenarios/packs had no per-operator quota, so one instructor could
 * fill the store (each pack up to 64 KB, and every public GET re-validates the
 * lot). The count is derived from the `.owner` sidecars — the same ownership
 * record publish and delete already enforce — rather than a separate counter
 * that could drift from the files. Queued with every other pack operation so a
 * concurrent publish cannot be missed. Packs persisted out-of-band (no
 * sidecar) count toward nobody.
 */
export function countScenarioPacksOwnedBy(operatorId: string): Promise<number> {
  return enqueueStoreTask(async () => {
    let files: string[];
    try {
      files = await fs.promises.readdir(getScenarioPacksDir());
    } catch {
      return 0; // directory not created yet
    }
    let owned = 0;
    for (const file of files) {
      if (!file.endsWith('.yaml')) continue;
      const id = file.slice(0, -5);
      try {
        const owner = (await fs.promises.readFile(packOwnerPath(id), 'utf8')).trim();
        if (owner === operatorId) owned += 1;
      } catch { /* no sidecar — unowned, counts toward nobody */ }
    }
    return owned;
  });
}

async function readAllScenarioPacks(): Promise<ScenarioPackFile[]> {
  let files: string[];
  try {
    files = await fs.promises.readdir(getScenarioPacksDir());
  } catch {
    return []; // directory not created yet — no packs, not an error
  }
  const packs: ScenarioPackFile[] = [];
  for (const file of files.sort()) {
    if (!file.endsWith('.yaml')) continue;
    const id = file.slice(0, -5);
    try {
      const stat = await fs.promises.stat(path.join(getScenarioPacksDir(), file));
      const yaml = await fs.promises.readFile(path.join(getScenarioPacksDir(), file), 'utf8');
      // A-5: best-effort owner read. A missing sidecar (out-of-band pack) is
      // not an error — createdBy stays undefined.
      let createdBy: string | undefined;
      try {
        const owner = (await fs.promises.readFile(packOwnerPath(id), 'utf8')).trim();
        if (owner) createdBy = owner;
      } catch { /* no sidecar — unowned */ }
      packs.push({ id, yaml, errors: [], storedAt: stat.mtime.toISOString(), createdBy, mtimeMs: stat.mtimeMs, sizeBytes: stat.size });
    } catch (err) {
      // S1-7: this listing is served by GET /api/scenarios/packs, which is
      // deliberately PUBLIC (the logged-out client fetches it at app start).
      // The raw fs message embeds the ABSOLUTE PATH of the pack, so an
      // anonymous caller could harvest the data-directory layout from one
      // unreadable file. Report the error CODE only (ENOENT/EACCES/EISDIR…)
      // — the honest, path-free signal — and log the full detail server-side
      // where an operator can see it. No code on the error (or a non-Error
      // throw) degrades to a fixed marker, never the message.
      const code = err instanceof Error && typeof (err as NodeJS.ErrnoException).code === 'string'
        ? (err as NodeJS.ErrnoException).code
        : undefined;
      log.warn({ err, id }, '[ScenarioPack] pack file is unreadable');
      packs.push({ id, yaml: '', errors: [code ? `unreadable: ${code}` : 'unreadable (no error code)'], storedAt: '' });
    }
  }
  return packs;
}

/**
 * A-5: read a pack's existence + owner in one shot so the DELETE route can
 * distinguish "not found" (404) from "owned by someone else" (403) before
 * removing anything. `exists` reflects the `.yaml` body; `createdBy` is the
 * sidecar owner or null when the pack exists but has no recorded owner. Queued
 * so the pair can never be read torn between the two writes of a publish.
 */
/** Read the owner recorded for a scenario pack.
 *
 *  W59/ISS-16 correction: this was catalogued as dead code on the grounds that
 *  `server.ts` imports it into its `__test__` surface but no production route
 *  calls it. That was wrong — it is a real persistence primitive with two
 *  passing tests (`persistenceDepth.test.ts`), not an orphan. What is true is
 *  narrower and worth stating: **the owner check it exists to serve is not yet
 *  enforced on the overwrite path.**
 *
 *  `POST /api/scenarios/packs` guards overwrites with its own owner lookup
 *  (409 on a foreign pack), so the protection is not absent — it is duplicated
 *  at the route rather than served from here. This function is the reusable
 *  form; a future route that needs the same check should call it instead of
 *  re-deriving the ownership rule a third time.
 */
export function getScenarioPackOwnership(id: string): Promise<{ exists: boolean; createdBy: string | null }> {
  return enqueueStoreTask(() => readScenarioPackOwnership(id));
}

async function readScenarioPackOwnership(id: string): Promise<{ exists: boolean; createdBy: string | null }> {
  try {
    await fs.promises.stat(packYamlPath(id));
  } catch {
    return { exists: false, createdBy: null };
  }
  try {
    const owner = (await fs.promises.readFile(packOwnerPath(id), 'utf8')).trim();
    return { exists: true, createdBy: owner || null };
  } catch {
    return { exists: true, createdBy: null };
  }
}

/**
 * D-49: outcome of an ownership-guarded delete. Maps 1:1 onto the DELETE
 * route's responses: 'not-found' → 404, 'forbidden' → 403, 'deleted' → 204.
 */
export interface ScenarioPackDeleteResult {
  outcome: 'deleted' | 'not-found' | 'forbidden';
  /** Owner recorded at the moment of the check (null = unowned sidecar). */
  createdBy: string | null;
}

/**
 * D-49: the authorization-checked delete. Reads the owner, checks the caller
 * and unlinks inside ONE store-queue entry, so it is atomic with respect to
 * concurrent pack writes. This is the only delete path production code may
 * call (`server.ts` DELETE /scenario-packs/:id already does).
 */
export function deleteScenarioPackAsOwner(
  id: string,
  operatorId: string | undefined,
): Promise<ScenarioPackDeleteResult> {
  return enqueueStoreTask(async () => {
    const { exists, createdBy } = await readScenarioPackOwnership(id);
    if (!exists) return { outcome: 'not-found', createdBy };
    if (createdBy !== null && createdBy !== operatorId) {
      return { outcome: 'forbidden', createdBy };
    }
    let removed = false;
    try {
      await fs.promises.unlink(packYamlPath(id));
      removed = true;
    } catch { /* the pack vanished out-of-band between the read and the unlink */ }
    // Best-effort sidecar cleanup; an orphan owner file is harmless because the
    // listing only surfaces `.yaml` bodies.
    await fs.promises.unlink(packOwnerPath(id)).catch(() => undefined);
    return { outcome: removed ? 'deleted' : 'not-found', createdBy };
  });
}

/**
 * @deprecated K6R-10: this LOW-LEVEL unlink performs NO authorization check,
 * so any caller can remove any instructor's pack. Delete flows MUST use
 * `deleteScenarioPackAsOwner`, which performs the ownership check and the
 * unlink inside a single store-queue entry (D-49).
 *
 * The export is retained ONLY because `tests/persistenceDepth.test.ts` still
 * calls it directly at three sites (deleteScenarioPack('doomed'),
 * deleteScenarioPack('ghost'), and the queue-ordering case); that file
 * belongs to a different folder, so deleting the export here would break a
 * test this change is not permitted to edit. Once those three call sites move
 * to `deleteScenarioPackAsOwner`, DELETE THIS EXPORT. Add no new callers.
 * Returns true when a file was removed.
 */
export function deleteScenarioPack(id: string): Promise<boolean> {
  return enqueueStoreTask(async () => {
    try {
      await fs.promises.unlink(packYamlPath(id));
    } catch {
      return false;
    }
    // Best-effort sidecar cleanup; an orphan owner file is harmless because the
    // listing only surfaces `.yaml` bodies.
    await fs.promises.unlink(packOwnerPath(id)).catch(() => undefined);
    return true;
  });
}

// ─── D-22: federated global store persistence ──────────────────────────────
// The learned global weights used to live ONLY in process memory — a restart
// silently reverted every accepted weightUpdate to the seeded priors. Loaded
// at boot, write-through on every accepted update, same data-dir convention
// as the AAR/pack stores (ORBITDECK_DATA_DIR, default <repo-root>/data/).
export interface FederatedGlobalPayload {
  version: number;
  subsystems: Record<string, { featureMeans: number[]; featureScales: number[]; samples: number }>;
}
function federatedStorePath(): string {
  return path.join(getDataDir(), 'federated-global.json');
}
export async function loadFederatedStore(): Promise<FederatedGlobalPayload | null> {
  try {
    const raw = await fs.promises.readFile(federatedStorePath(), 'utf8');
    const parsed = JSON.parse(raw) as Partial<FederatedGlobalPayload> | null;
    if (!parsed || typeof parsed.version !== 'number') return null;
    if (typeof parsed.subsystems !== 'object' || parsed.subsystems === null || Array.isArray(parsed.subsystems)) return null;
    return parsed as FederatedGlobalPayload;
  } catch {
    return null; // never written yet (or unreadable) — seeded priors stay authoritative
  }
}
export function saveFederatedStore(payload: FederatedGlobalPayload): Promise<void> {
  // K6R-07: was a bare, off-queue, non-atomic writeFile with a silent
  // `.catch(() => {})`. Two defects: (a) it raced the serialized write queue,
  // so two updates could interleave and the slower one could win outright;
  // (b) a crash mid-write truncated federated-global.json, and
  // loadFederatedStore swallows the parse error and returns null — so the
  // ENTIRE learned model silently reverted to the seeded priors, with no error
  // anywhere. Now tmp + rename inside one enqueueStoreTask, and the returned
  // promise REJECTS on failure instead of swallowing it.
  return enqueueStoreTask(async () => {
    const target = federatedStorePath();
    const tmp = target + '.tmp';
    await fs.promises.mkdir(getDataDir(), { recursive: true });
    await fs.promises.writeFile(tmp, JSON.stringify(payload) + '\n', 'utf8');
    await fs.promises.rename(tmp, target);
  });
}

// ─── W56 (audit item 2): last-known-good session checkpoint ──────────────────
// HONEST SCOPE — read this before assuming more was delivered.
//
// The Wave 51 item asked for "mission state survives failover via a checkpoint
// seed path that actually has a producer". Verified against the tree: there is
// NO checkpoint subsystem in this folder (`restoreCheckpoint`, `missionState`,
// `seedCheckpoint` have ZERO occurrences under src/server), and — decisively —
// the SERVER DOES NOT HOLD MISSION STATE AT ALL. The physics/sim twin is the
// hosting web client (`hostSocketId` in the RoomSession); the gateway relays
// mirror_state frames and journals a 1 Hz SAMPLE of them. There is therefore no
// server-side mission-state producer to checkpoint: writing one here would mean
// inventing state this process does not have, and the client-side producer
// belongs to src/web, which this wave assigns to another agent.
//
// What IS honestly fixable in-folder, and is implemented below: with no Redis
// configured, `activeSessions` is a pure in-memory Map (server.ts InMemorySession
// Store), so a restart or a failover loses EVERY live room — seats, faults, the
// journal, the chain head and now the signature. That is a real, reproducible
// data-loss window entirely inside this folder, and a last-known-good checkpoint
// written on shutdown is the strongest honest mitigation available here.
//
// Persistence discipline mirrors the K6R-07 fix above: tmp + rename inside ONE
// queued task, so a crash mid-write can never truncate the checkpoint, and the
// returned promise REJECTS rather than swallowing the error.
export interface SessionCheckpoint {
  /** Wall-clock when the checkpoint was taken. */
  savedAt: number;
  /** Why it was written — 'shutdown' in production, 'test' in suites. */
  reason: string;
  /** roomId → serializeSession() payload (exactly what Redis would hold). */
  sessions: Record<string, string>;
}
function sessionCheckpointPath(): string {
  return path.join(getDataDir(), 'session-checkpoint.json');
}
/**
 * Write the last-known-good session checkpoint atomically.
 *
 * `sessions` is a map of roomId → the already-serialized session payload, so
 * the caller keeps ownership of serialization (and the Set→array mapping that
 * only server.ts knows about).
 */
export function saveSessionCheckpoint(reason: string, sessions: Record<string, string>): Promise<void> {
  const payload: SessionCheckpoint = { savedAt: Date.now(), reason, sessions };
  return enqueueStoreTask(async () => {
    const target = sessionCheckpointPath();
    const tmp = target + '.tmp';
    await fs.promises.mkdir(getDataDir(), { recursive: true });
    await fs.promises.writeFile(tmp, JSON.stringify(payload) + '\n', 'utf8');
    // tmp + rename ⇒ a crash mid-write leaves the PREVIOUS checkpoint intact
    // rather than a truncated file that loadSessionCheckpoint would discard.
    await fs.promises.rename(tmp, target);
  });
}
/**
 * Shared checkpoint parsing core — raw text in, validated checkpoint (or null)
 * out. Both the peek loader and the atomic consume run this, so their notion
 * of "malformed" can never drift apart. A corrupt per-room entry (non-string)
 * is dropped rather than handed back as a session that would crash hydrate().
 */
function parseSessionCheckpoint(raw: string): SessionCheckpoint | null {
  let parsed: Partial<SessionCheckpoint> | null;
  try {
    parsed = JSON.parse(raw) as Partial<SessionCheckpoint> | null;
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  if (typeof parsed.savedAt !== 'number' || typeof parsed.sessions !== 'object' || parsed.sessions === null) return null;
  const sessions: Record<string, string> = {};
  for (const [roomId, value] of Object.entries(parsed.sessions as Record<string, unknown>)) {
    if (typeof value === 'string') sessions[roomId] = value;
  }
  return { savedAt: parsed.savedAt, reason: typeof parsed.reason === 'string' ? parsed.reason : 'unknown', sessions };
}
/**
 * Read the checkpoint back. Returns null when there is none, it is unreadable,
 * or it is malformed — the caller then falls back to an empty store rather than
 * crashing. Never throws. This is a non-consuming PEEK: the file is left in
 * place (round-trip tests, diagnostics).
 */
export async function loadSessionCheckpoint(): Promise<SessionCheckpoint | null> {
  try {
    const raw = await fs.promises.readFile(sessionCheckpointPath(), 'utf8');
    return parseSessionCheckpoint(raw);
  } catch {
    return null; // never written yet, or unreadable — an empty store is the honest fallback
  }
}
/**
 * Item 3 (zombie checkpoint): load AND consume in one ATOMIC queued step, for
 * the boot restore path. Read + parse + rename-away all happen inside ONE
 * `enqueueStoreTask` closure, so the consume is atomic against concurrent
 * saves and concurrent consumes: a saveSessionCheckpoint(B) cannot land
 * between the read and the rename (no load→rename gap for B to be renamed
 * away by), and a second consume queued behind the first finds the file
 * already moved aside and returns null instead of double-restoring.
 * A successful load moves the checkpoint to
 * `session-checkpoint.json.consumed`, so a restore can
 * never be replayed: shutdown writes A → boot restores A (consuming it) →
 * A is legitimately deleted during the run → SIGKILL writes no new
 * checkpoint → the next boot finds nothing instead of resurrecting zombie
 * A forever.
 *
 * Preservation on a repeat consume: if `.consumed` already exists — a
 * prior boot's preserved original — the checkpoint is instead retired to
 * `.consumed-<savedAt>` (the parsed checkpoint's savedAt; Date.now() when
 * the file was malformed and nothing parsed), appending `-2`, `-3`, … until
 * the name is free, so a second boot's consume of a remainder-only live
 * file can never destroy the first boot's preserved bytes. The existence
 * check and the rename run inside the same queued closure as the read, so
 * no concurrent save/consume can race the name choice. With no
 * pre-existing `.consumed`, the rename target is exactly
 * `session-checkpoint.json.consumed`, unchanged.
 *
 * Semantics: a malformed checkpoint yields null and is still moved aside (a
 * corrupt file must not be retried on every boot); an absent/unreadable one
 * yields null. A rename failure degrades to the old replayable behaviour —
 * the parsed checkpoint read inside the same closure is still returned, so
 * boot must not lose restorable sessions to a rename error.
 *
 * `loadSessionCheckpoint` above stays a non-consuming PEEK (round-trip tests
 * and diagnostics sanity-load before restoring). Production restore MUST call
 * this function instead — see the server.ts wiring in
 * restoreSessionCheckpoint, which peeks first, hydrates, and only then
 * consumes (DEFECT-1 ordering fix: a kill mid-hydrate must not lose
 * unrestored sessions).
 */
export function consumeSessionCheckpoint(): Promise<SessionCheckpoint | null> {
  return enqueueStoreTask(async () => {
    const target = sessionCheckpointPath();
    let loaded: SessionCheckpoint | null = null;
    try {
      loaded = parseSessionCheckpoint(await fs.promises.readFile(target, 'utf8'));
    } catch {
      loaded = null; // absent / unreadable — nothing to restore
    }
    // Retirement target: plain `.consumed` when free; otherwise a distinct
    // `.consumed-<savedAt>` name (suffixing -2, -3, … until free) so this
    // rename can never destroy a prior boot's preserved original. The
    // existence check and the rename are both inside this queued closure.
    let retiredTo = target + '.consumed';
    if (fs.existsSync(retiredTo)) {
      const stamp = loaded ? loaded.savedAt : Date.now();
      retiredTo = `${target}.consumed-${stamp}`;
      for (let n = 2; fs.existsSync(retiredTo); n += 1) {
        retiredTo = `${target}.consumed-${stamp}-${n}`;
      }
    }
    try {
      await fs.promises.rename(target, retiredTo);
    } catch {
      // Absent (already consumed / never written) or unmovable — nothing to do.
      // ENOENT is the expected case on a fresh install. On any other failure
      // the parsed checkpoint above is still returned.
    }
    return loaded;
  });
}
/** Remove the checkpoint (room lifecycle / operator-requested discard). */
export function clearSessionCheckpoint(): Promise<void> {
  return enqueueStoreTask(async () => {
    await fs.promises.unlink(sessionCheckpointPath()).catch(() => undefined);
  });
}

// ─── D-03: per-identity operator credential registry ───────────────────────
// The registration secret was ONE global credential: whoever held it could
// mint a token for ANY operatorId with ANY privileged role (impersonating a
// real instructor). The registry replaces that for day-2 operations: each
// privileged identity gets its OWN random credential (stored hashed), with
// rotation and revocation. The shared secret survives only as the BOOTSTRAP
// path for identities with no registry entry (and as the gate for
// /api/auth/register itself).
export interface OperatorCredential {
  credentialHash: string;
  role: string;
  createdAt: number;
  rotatedAt?: number;
  revokedAt?: number;
}
function credentialsPath(): string {
  return path.join(getDataDir(), 'credentials.json');
}
export async function loadOperatorCredentials(): Promise<Record<string, OperatorCredential> | null> {
  let raw: string;
  try {
    raw = await fs.promises.readFile(credentialsPath(), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    log.error({ err: err instanceof Error ? err.message : String(err), stack: err instanceof Error ? err.stack : undefined }, '[Persistence] failed to read operator credentials');
    throw err;
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, OperatorCredential> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed;
  } catch (err) {
    log.error({ err: err instanceof Error ? err.message : String(err), stack: err instanceof Error ? err.stack : undefined }, '[Persistence] operator credentials are corrupt');
    throw err;
  }
}
/**
 * WAVE-4: this was fire-and-forget with a silent `.catch(() => {})`, and the
 * default mode is 0644 (world-readable on a shared host).
 *
 * Two defects fixed:
 *  1. The caller returned 201 {credential} even when the write FAILED. Disk
 *     full → the operator is handed a credential that was never persisted, and
 *     every later mint with it is refused as 'Invalid credential' — the name is
 *     now in the in-memory map, so bootstrap re-registration is also blocked.
 *     Permanent lockout from a transient IO error. Now awaited; the caller
 *     returns 503.
 *  2. `mode` applies only when the file is CREATED, so an existing 0644 file
 *     keeps its permissions. The explicit chmod handles both cases.
 */
export async function saveOperatorCredentials(registry: Record<string, OperatorCredential>): Promise<void> {
  // K6R-08: serialized on the shared write queue and written tmp + rename.
  // The previous version was a bare writeFile straight to credentials.json: a
  // crash or a full disk left a TRUNCATED file, and loadOperatorCredentials
  // returns null on a parse failure — so the whole identity registry silently
  // reset to shared-secret bootstrap mode, re-enabling exactly the single
  // global-credential escalation D-03 removed. rename() is atomic on POSIX and
  // on Windows (MoveFileEx REPLACE_EXISTING), so a reader sees either the old
  // COMPLETE file or the new COMPLETE file, never a prefix of one.
  await enqueueStoreTask(async () => {
    const target = credentialsPath();
    const tmp = target + '.tmp';
    // `mode` applies on CREATION, and the tmp file is always new, so 0600 now
    // holds on every write rather than only on the first. rename() moves the
    // inode, so that mode carries over to the final name.
    await fs.promises.writeFile(tmp, JSON.stringify(registry, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    await fs.promises.rename(tmp, target);
    // Belt-and-braces for filesystems that do not preserve the mode across
    // rename. A no-op failure here is not fatal (Windows has no POSIX mode).
    await fs.promises.chmod(target, 0o600).catch((err: unknown) => {
      log.warn({ err: err instanceof Error ? err.message : String(err) }, '[Persistence] chmod failed after rename');
    });
  });
}
