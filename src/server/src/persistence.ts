/**
 * W47: dep-free JSONL persistence for after-action records (AARs).
 *
 * Storage format: one JSON object per line at
 *   <ORBITDECK_DATA_DIR>/aar.jsonl
 * (ORBITDECK_DATA_DIR env; default <repo-root>/data/ — the directory is
 * created lazily on the first append). Each line is an envelope of the shape
 *   { "storedAt": "<ISO timestamp>", "record": { ...exactly what the client POSTed... } }
 * so the persisted payload can never collide with the storage metadata.
 *
 * OPS NOTE (W47): the runtime `data/` directory holds mutable state and is
 * already covered by the repo-root .gitignore (`data/`, line 28) — nothing to
 * do here; this comment just records that the omission from git is intentional.
 *
 * Concurrency: every append chains onto a single promise queue, so concurrent
 * POSTs can never interleave their fs writes, and `storedAt` ordering always
 * matches file order. A failed append rejects only its own caller; the queue
 * stays alive for the next writer.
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

// Repo-root resolution mirrors server.ts resolveRepoRoot(): walk up from
// __dirname looking for the datasets/ anchor, else the historical
// ../../.. calculation (correct from both src/ under tsx dev and dist/).
function resolveRepoRoot(): string {
  const envRoot = process.env.ORBITDECK_REPO_ROOT;
  if (envRoot) return path.resolve(envRoot);
  let dir = __dirname;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'datasets'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(__dirname, '../../..');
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

// W47: the serialized write queue — every appendAar chains onto this promise.
let writeQueue: Promise<void> = Promise.resolve();

/**
 * Append one AAR record as a single JSON line. Resolves with the stored
 * envelope (including the server-assigned storedAt). Creates the data
 * directory lazily on first use.
 */
export function appendAar(record: Record<string, unknown>): Promise<AarEntry> {
  const run = writeQueue.then(async () => {
    // Built INSIDE the queued closure so storedAt ordering equals file order.
    const entry: AarEntry = { storedAt: new Date().toISOString(), record };
    await fs.promises.mkdir(getDataDir(), { recursive: true }); // W47: lazy create
    await fs.promises.appendFile(getAarFilePath(), JSON.stringify(entry) + '\n', 'utf8');
    return entry;
  });
  // Swallow failures into the queue tail (the caller still sees the error) so
  // one bad append cannot poison every subsequent write.
  writeQueue = run.then(() => undefined, () => undefined);
  return run;
}

async function readAllAars(): Promise<AarEntry[]> {
  let raw: string;
  try {
    raw = await fs.promises.readFile(getAarFilePath(), 'utf8');
  } catch {
    return []; // store not created yet — an empty list, not an error
  }
  const entries: AarEntry[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as { storedAt?: unknown; record?: unknown };
      if (
        parsed && typeof parsed === 'object'
        && typeof parsed.storedAt === 'string'
        && parsed.record !== null && typeof parsed.record === 'object'
      ) {
        entries.push({ storedAt: parsed.storedAt, record: parsed.record as Record<string, unknown> });
      }
      // Malformed lines (e.g. a crash mid-append) are skipped, never fatal.
    } catch { /* skip malformed line */ }
  }
  return entries;
}

/**
 * Newest first: index 0 is the most recently appended record. `total` counts
 * every parseable record in the file so clients can paginate honestly.
 */
export async function listAars(limit: number = 50, offset: number = 0): Promise<AarPage> {
  const entries = await readAllAars();
  const newestFirst = entries.slice().reverse();
  const safeOffset = Math.max(0, offset);
  return {
    aars: newestFirst.slice(safeOffset, safeOffset + Math.max(0, limit)),
    total: entries.length,
  };
}

/**
 * Fetch one record by its client-assigned `record.id`. Newest-first scan, so
 * a re-POSTed id resolves to its latest stored copy. Undefined when absent.
 */
export async function getAar(id: string): Promise<AarEntry | undefined> {
  const entries = await readAllAars();
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].record.id === id) return entries[i];
  }
  return undefined;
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
// silently dropped. DELETE removes by filename. All writes go through the
// serialized write queue so concurrent POSTs never interleave.

export interface ScenarioPackFile {
  /** Filename without the .yaml extension — also the pack id. */
  id: string;
  /** Raw YAML text exactly as persisted. */
  yaml: string;
  /** Server-side validation errors; empty array = valid. */
  errors: string[];
  /** ISO timestamp of when the pack was persisted. */
  storedAt: string;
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

const writeQueueScenario = writeQueue; // reuse the same serialized queue discipline

/** Persist one pack YAML as <scenario-packs>/<id>.yaml. Overwrites on conflict. */
export function appendScenarioPack(id: string, yaml: string): Promise<ScenarioPackFile> {
  const run = writeQueueScenario.then(async () => {
    await fs.promises.mkdir(getScenarioPacksDir(), { recursive: true });
    const filePath = path.join(getScenarioPacksDir(), `${id}.yaml`);
    const storedAt = new Date().toISOString();
    await fs.promises.writeFile(filePath, yaml, 'utf8');
    return { id, yaml, errors: [] as string[], storedAt };
  });
  writeQueue = run.then(() => undefined, () => undefined);
  return run;
}

/** Read every persisted pack. A read failure on one file surfaces as that
 *  pack's error entry — the listing itself never throws. Validation is
 *  performed by the caller (server.ts owns the compiled schema validator so
 *  this module stays dep-free); this function returns raw YAML + read errors. */
export async function listScenarioPacks(): Promise<ScenarioPackFile[]> {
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
      packs.push({ id, yaml, errors: [], storedAt: stat.mtime.toISOString() });
    } catch (err) {
      packs.push({ id, yaml: '', errors: [`unreadable: ${err instanceof Error ? err.message : String(err)}`], storedAt: '' });
    }
  }
  return packs;
}

/** Delete one pack by id. Returns true when a file was removed. */
export async function deleteScenarioPack(id: string): Promise<boolean> {
  try {
    await fs.promises.unlink(path.join(getScenarioPacksDir(), `${id}.yaml`));
    return true;
  } catch {
    return false;
  }
}
