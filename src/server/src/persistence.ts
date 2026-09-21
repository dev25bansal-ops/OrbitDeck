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
 */
export function appendAar(record: Record<string, unknown>): Promise<AarEntry> {
  return enqueueStoreTask(async () => {
    // Built INSIDE the queued closure so storedAt ordering equals file order.
    const entry: AarEntry = { storedAt: new Date().toISOString(), record };
    await fs.promises.mkdir(getDataDir(), { recursive: true }); // W47: lazy create
    await fs.promises.appendFile(getAarFilePath(), JSON.stringify(entry) + '\n', 'utf8');
    return entry;
  });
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
 * Fetch one record by its server-assigned `record.id` (see the create route:
 * the server replaces any client-supplied id with a crypto UUID). Newest-first
 * scan, so a duplicate id — which the server-minted UUIDs make impossible via
 * the normal route — would otherwise resolve to its latest stored copy.
 * Undefined when absent.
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
 * Persist one pack YAML as <scenario-packs>/<id>.yaml. Overwrites on conflict.
 * When `createdBy` is supplied (the authenticated instructor's operatorId) it
 * is written to the `<id>.owner` sidecar so the DELETE route can enforce
 * per-pack ownership (A-5).
 */
export function appendScenarioPack(id: string, yaml: string, createdBy?: string): Promise<ScenarioPackFile> {
  return enqueueStoreTask(async () => {
    await fs.promises.mkdir(getScenarioPacksDir(), { recursive: true });
    const storedAt = new Date().toISOString();
    await fs.promises.writeFile(packYamlPath(id), yaml, 'utf8');
    if (createdBy) {
      await fs.promises.writeFile(packOwnerPath(id), createdBy, 'utf8');
    }
    return { id, yaml, errors: [] as string[], storedAt, createdBy };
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
      packs.push({ id, yaml, errors: [], storedAt: stat.mtime.toISOString(), createdBy });
    } catch (err) {
      packs.push({ id, yaml: '', errors: [`unreadable: ${err instanceof Error ? err.message : String(err)}`], storedAt: '' });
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
 * D-49: read-owner → check-caller → delete as ONE queued task. Previously the
 * route ran `getScenarioPackOwnership` and `deleteScenarioPack` as two queue
 * entries, so a concurrent publish landing between them could replace the pack
 * (and its `<id>.owner` sidecar) after the owner read — the delete then removed
 * a pack whose owner the caller's role check NEVER saw. Inside a single queue
 * entry nothing else can interleave between the read and the unlink, so the
 * pack checked is the pack deleted.
 *
 * Ownership rule mirrors the A-5 route: only the recorded owner may delete an
 * owned pack; packs persisted out-of-band with no sidecar stay deletable by any
 * caller for backward compat. `operatorId` being undefined fails closed for
 * owned packs (a missing caller can only remove unowned packs).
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
 * Delete one pack by id (and its ownership sidecar). Returns true when a file
 * was removed. D-49: this is now the LOW-LEVEL unlink only — authorization
 * flows must go through `deleteScenarioPackAsOwner`, which performs the
 * ownership check and the unlink inside a single queue entry.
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
export function saveFederatedStore(payload: FederatedGlobalPayload): void {
  void fs.promises.writeFile(federatedStorePath(), JSON.stringify(payload) + '\n').catch(() => {});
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
  try {
    const raw = await fs.promises.readFile(credentialsPath(), 'utf8');
    const parsed = JSON.parse(raw) as Record<string, OperatorCredential> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed;
  } catch {
    return null; // no registry yet — shared-secret bootstrap stays authoritative
  }
}
export function saveOperatorCredentials(registry: Record<string, OperatorCredential>): void {
  void fs.promises.writeFile(credentialsPath(), JSON.stringify(registry, null, 2) + '\n').catch(() => {});
}
