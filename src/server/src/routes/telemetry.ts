/**
 * Telemetry dataset routes — OPS-SAT-AD, NASA Telemanom, ESA-ADB, ML catalog.
 *
 * W59/ISS-08 (modularization, step 1 of N): extracted verbatim from server.ts.
 *
 * ── Why this seam first ───────────────────────────────────────────────────
 * Of the ten seams the structural map identified, this one had the least
 * coupling: of everything it touches outside itself only `log` and `qStr` are
 * real. No session store, no socket, no auth verifier, no journal; the rate
 * limiter is passed IN rather than imported. A seam that clean is worth proving
 * the extraction pattern on before attempting a coupled one.
 *
 * ── Structure ─────────────────────────────────────────────────────────────
 * Module scope holds the DATA layer (path resolution, the streaming CSV reader,
 * the byte-offset ESA-ADB index, the per-dataset TTL/mtime caches) and
 * `registerTelemetryRoutes` holds the ROUTE registrations. Handlers close over
 * the module-scope helpers, so nothing needed to be threaded through a parameter
 * list — which is what keeps this a move rather than a rewrite.
 *
 * ── Behaviour preserved exactly ────────────────────────────────────────────
 * - Every route still answers 503 with the same body when its dataset is absent.
 * - The W59/ISS-07 route-scoped limiter still runs ahead of the data routes, and
 *   /api/telemetry/datasets stays exempt so the client presence probe — the thing
 *   that distinguishes "datasets not installed" from "backend down" — keeps working.
 * - Route REGISTRATION order is unchanged: server.ts still owns the call site.
 * - The 503 bodies still disclose no filesystem path (K6R-01).
 * - The startup CSV pre-warm still fires on module load, as it did before.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { parse as csvParse } from 'csv-parse';
import type { Express } from 'express';

import { log } from '../logger.js';
import { qStr } from '../util.js';
import { SERVER_PKG_DIR } from '../paths.js';
import { recordEsaAdbIndexLookup } from '../observability.js';
import type { RateLimiter } from '../rateLimiter.js';

// The package is `"type": "module"` — `__dirname` does NOT exist as a global in
// an ES module, and referencing it throws `ReferenceError: __dirname is not
// defined in ES module scope` at module-evaluation time. TypeScript cannot
// catch this: `__dirname` is a legal identifier, only its VALUE is missing, so
// `tsc --noEmit` passed while `npm run dev` and `npm start` both died before
// the server ever listened. paths.ts:5, persistence.ts:48 and server.ts:93 all
// derive it this way; this module was the sole holdout (fixed W60).
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// I9: Telemetry data endpoints — serve real disk datasets with pagination
// Datasets live at: D:/OrbitDeck/datasets/raw/
// SRV-M10 fix: the old `path.resolve(__dirname, '../../../datasets/raw')` was
// only correct when __dirname is dist/; under tsx dev (src/server/src) it
// resolved to a nonexistent directory and every telemetry endpoint 503'd.
// Resolution order (cached in a const at module load):
//   1. ORBITDECK_REPO_ROOT env var — explicit anchor, useful when running from
//      a copied dist whose parents contain no datasets/ directory
//   2. walk up from __dirname looking for the `datasets/` directory (bounded)
//      — present on dev machines, but gitignored (never on a CI checkout)
//   3. walk up looking for `src/` (a COMMITTED directory present on every
//      checkout, including CI) — the reliable anchor when datasets/ is absent
//   4. fall back to the historical dist-relative calculation (corrected depth)
export function resolveRepoRoot(): string {
  const envRoot = process.env.ORBITDECK_REPO_ROOT;
  if (envRoot) return path.resolve(envRoot);
  let dir = __dirname;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'datasets'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  // datasets/ is gitignored — absent on CI. Walk for src/ (committed) instead.
  dir = __dirname;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'src', 'server', 'src', 'server.ts'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  // __dirname under tsx dev is src/server/src/routes; the repo root is four
  // levels up (routes -> src -> server -> src -> <root>). The old ../../..
  // stopped one level short (at src/), producing src/src/server/... ENOENTs.
  return path.resolve(__dirname, '../../../..');
}
export const REPO_ROOT = resolveRepoRoot();
const DATASETS_DIR = path.join(REPO_ROOT, 'datasets', 'raw');
const OPS_SAT_CSV = path.join(DATASETS_DIR, 'opssat_segments.csv');
const TELEMANOM_CSV = path.join(DATASETS_DIR, 'nasa_telemanom_labeled_anomalies.csv');

// PERF-01: Fast line count cache to avoid parsing entire 18 MB CSVs up to EOF on every cache miss
export const csvTotalRowsCache = new Map<string, { mtimeMs: number; totalRows: number }>();
const csvTotalRowsInFlight = new Map<string, Promise<number>>();

export async function getFastCsvTotalRows(filePath: string): Promise<number> {
  let mtimeMs = -1;
  try {
    mtimeMs = fs.statSync(filePath).mtimeMs;
  } catch {
    return 0;
  }
  const cached = csvTotalRowsCache.get(filePath);
  if (cached && cached.mtimeMs === mtimeMs) {
    return cached.totalRows;
  }
  const inFlight = csvTotalRowsInFlight.get(filePath);
  if (inFlight) return inFlight;

  const countPromise = (async () => {
    try {
      const total = await new Promise<number>((resolve) => {
        let count = 0;
        // BUG-18 fix (2026-09-09): 'binary' (latin1) guarantees one code unit per
        // byte, so newline scanning is byte-exact even when a chunk boundary
        // lands inside a multi-byte UTF-8 character — the previous default-utf8
        // decode could distort counts at boundaries. The handler accepts the
        // string|Buffer union the stream types declare (fixes the TS2345 that
        // broke `tsc --noEmit` / CI).
        const stream = fs.createReadStream(filePath, { highWaterMark: 1024 * 1024, encoding: 'binary' });
        stream.on('data', (chunk: Buffer | string) => {
          if (typeof chunk === 'string') {
            for (let i = 0; i < chunk.length; i++) {
              if (chunk.charCodeAt(i) === 0x0A) count++;
            }
          } else {
            for (let i = 0; i < chunk.length; i++) {
              if (chunk[i] === 0x0A) count++;
            }
          }
        });
        stream.on('end', () => resolve(Math.max(0, count - 1)));
        stream.on('error', () => resolve(0));
      });
      csvTotalRowsCache.set(filePath, { mtimeMs, totalRows: total });
      return total;
    } finally {
      csvTotalRowsInFlight.delete(filePath);
    }
  })();

  csvTotalRowsInFlight.set(filePath, countPromise);
  return countPromise;
}

// T-02: Streamed CSV reader using csv-parse + a Readable backed by the file.
// No full-file buffering: rows arrive one at a time and we honour a configurable
// in-memory row cap per request (default 1024 records ≈ a few hundred KB).
// The previous implementation did an 18 MB readFileSync + split + manual
// per-character CSV parser; this also fixed a buggy `parts.push(current)` loop
// in parseCsvLine that produced `row[k]=k` pairs.
export async function streamCsvFile(
  filePath: string,
  opts: { maxRows?: number; signal?: AbortSignal; filter?: (row: Record<string, string>) => boolean; skip?: number } = {},
): Promise<{ headers: string[]; rows: Record<string, string>[]; totalRows: number } | null> {
  if (!fs.existsSync(filePath)) return null;
  const maxRows = opts.maxRows ?? 1024;
  // csv-parse Parser extends stream.Transform; pipe a fs read stream into it.
  const parser = csvParse({
    bom: true,
    skip_empty_lines: true,
    relax_quotes: true,
    relax_column_count: true,
    trim: true,
    // Cap memory: each chunk buffer is bounded below.
  }) as unknown as NodeJS.ReadWriteStream;
  const fileStream = fs.createReadStream(filePath, { highWaterMark: 256 * 1024 });
  if (opts.signal) {
    if (opts.signal.aborted) {
      fileStream.destroy();
      return null;
    }
    opts.signal.addEventListener('abort', () => fileStream.destroy(), { once: true });
  }
  const rows: Record<string, string>[] = [];
  let headers: string[] = [];
  let totalRows = 0;
  // F3-mirror filtered page (census fix): when `filter` is supplied the walk
  // applies the predicate HOP-by-record BEFORE the maxRows cap — `totalRows`
  // counts MATCHING rows only, the first `skip` matches are walked past, and
  // materialisation stops at `maxRows` MATCHES (not raw rows). With no filter
  // the walk is byte-identical to the historical slice behaviour.
  const skip = Math.max(0, Math.floor(opts.skip ?? 0));
  let matchedSeen = 0;
  return await new Promise((resolve) => {
    let settled = false;
    const done = (res: { headers: string[]; rows: Record<string, string>[]; totalRows: number } | null) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };

    // SRV-H5 fix: the source fs read stream had no 'error' listener (only the
    // parser did). Any read failure (truncated/rotated file, EACCES, EISDIR)
    // emitted an unhandled 'error' event, which crashes the Node process.
    // Destroy the parser and settle gracefully with the existing resolve(null)
    // pattern. Registration here is race-free: stream errors are always
    // delivered on a later tick than createReadStream().
    fileStream.on('error', (e: unknown) => {
      log.error({ err: e, filePath }, `[CSV Stream] Source read failed ${filePath}`);
      (parser as unknown as { destroy: (e?: Error) => void }).destroy();
      done(null);
    });
    fileStream.pipe(parser as unknown as NodeJS.WritableStream);
    (parser as unknown as NodeJS.ReadableStream).on('data', async (record: unknown) => {
      const vals = record as string[];
      if (headers.length === 0) {
        headers = vals.map((h) => h.replace(/^"|"$/g, ''));
        return;
      }
      if (opts.filter) {
        const probe: Record<string, string> = {};
        for (let i = 0; i < headers.length; i++) {
          probe[headers[i]] = (vals[i] ?? '').replace(/^"|"$/g, '');
        }
        if (!opts.filter(probe)) return;
        totalRows++;
        matchedSeen++;
        if (matchedSeen <= skip) return;
        // Materialise up to maxRows matches; past the page the walk still
        // continues to EOF so `totalRows` counts every match (no early
        // destroy on this path — the count IS the contract).
        if (rows.length < maxRows) rows.push(probe);
        return;
      }
      totalRows++;
      if (rows.length < maxRows) {
        const row: Record<string, string> = {};
        for (let i = 0; i < headers.length; i++) {
          row[headers[i]] = (vals[i] ?? '').replace(/^"|"$/g, '');
        }
        rows.push(row);
        if (rows.length >= maxRows) {
          // PERF-01 fix: early stream exit once maxRows is reached, counting true total quickly
          fileStream.destroy();
          (parser as unknown as { destroy: (e?: Error) => void }).destroy();
          const trueTotal = await getFastCsvTotalRows(filePath);
          done({ headers, rows, totalRows: Math.max(totalRows, trueTotal) });
        }
      }
    });
    (parser as unknown as NodeJS.ReadableStream).on('error', (e: unknown) => {
      if (settled) return;
      log.error({ err: e, filePath }, `[CSV Stream] Failed ${filePath}`);
      done(null);
    });
    (parser as unknown as NodeJS.ReadableStream).on('end', () => {
      // SRV-M11 fix: the parser already walks to EOF to count totalRows —
      // return that count instead of discarding it (`void totalRows`), so the
      // telemetry routes can report the true dataset size rather than the
      // length of the maxRows-capped slice.
      done({ headers, rows, totalRows });
    });
  });
}

// SRV-M11 fix: module-level TTL cache for the OPS-SAT slice. Every
// /api/telemetry/opssat request used to re-stream and re-parse the whole
// maxRows slice (plus the full-file row count) from disk. The cache is keyed
// by file mtime, so an updated dataset invalidates it immediately; the TTL
// bounds staleness for in-place rewrites that keep the same mtime granularity.
const OPS_SAT_CACHE_TTL_MS = 5 * 60 * 1000;
const OPS_SAT_CACHE_MAX_ROWS = 5000;
interface OpssatCacheEntry {
  headers: string[];
  rows: Record<string, string>[];
  totalRows: number;
  mtimeMs: number;
  fetchedAt: number;
}
export let opssatCache: OpssatCacheEntry | null = null;
export async function getOpssatSlice(): Promise<OpssatCacheEntry | null> {
  let mtimeMs = -1;
  try {
    mtimeMs = fs.statSync(OPS_SAT_CSV).mtimeMs;
  } catch {
    return null; // dataset missing — same 503 path as before
  }
  if (opssatCache && opssatCache.mtimeMs === mtimeMs && Date.now() - opssatCache.fetchedAt < OPS_SAT_CACHE_TTL_MS) {
    return opssatCache;
  }
  const data = await streamCsvFile(OPS_SAT_CSV, { maxRows: OPS_SAT_CACHE_MAX_ROWS });
  if (!data) return null;
  opssatCache = {
    headers: data.headers,
    rows: data.rows,
    totalRows: data.totalRows,
    mtimeMs,
    fetchedAt: Date.now(),
  };
  return opssatCache;
}

// Pre-warm streamed CSVs at startup (best-effort). This populates OS page cache
// rather than loading the entire dataset into JS heap.
setTimeout(() => {
  void streamCsvFile(OPS_SAT_CSV, { maxRows: 1 });
  void streamCsvFile(TELEMANOM_CSV, { maxRows: 1 });
}, 0);

// D-23: the two telemanom endpoints re-streamed 2,000 rows per request with
// no cache (unlike the opssat slice). Same TTL + mtime cache pattern.
const TELEMANOM_CACHE_TTL_MS = 60 * 1000;
let telemanomCache: OpssatCacheEntry | null = null;
export async function getTelemanomSlice(): Promise<OpssatCacheEntry | null> {
  let mtimeMs = -1;
  try {
    mtimeMs = fs.statSync(TELEMANOM_CSV).mtimeMs;
  } catch {
    return null;
  }
  if (telemanomCache && telemanomCache.mtimeMs === mtimeMs && Date.now() - telemanomCache.fetchedAt < TELEMANOM_CACHE_TTL_MS) {
    return telemanomCache;
  }
  const data = await streamCsvFile(TELEMANOM_CSV, { maxRows: 2000 });
  if (!data) return null;
  telemanomCache = { headers: data.headers, rows: data.rows, totalRows: data.totalRows, mtimeMs, fetchedAt: Date.now() };
  return telemanomCache;
}

// F3-mirror filtered pages (census fix). The cached slices above cap RAW rows
// BEFORE the `?channel=` / `?spacecraft=` filter, so a filter matching only
// past the cap returned an empty page with totalRows 0. Filtered requests
// bypass the slice and walk the file with the predicate applied hop-by-record
// (persistence.ts listAars S2): skip `offset` MATCHING rows, collect `limit`
// MATCHING rows, and count every match for `totalRows`. The unfiltered
// cached-slice fast path is untouched.
export async function getOpssatFilteredPage(
  channel: string, offset: number, limit: number,
): Promise<{ headers: string[]; rows: Record<string, string>[]; totalRows: number } | null> {
  return streamCsvFile(OPS_SAT_CSV, {
    maxRows: limit, skip: offset, filter: (row) => row.channel === channel,
  });
}

export async function getTelemanomFilteredPage(
  spacecraft: string, offset: number, limit: number,
): Promise<{ headers: string[]; rows: Record<string, string>[]; totalRows: number } | null> {
  return streamCsvFile(TELEMANOM_CSV, {
    maxRows: limit, skip: offset, filter: (row) => row.spacecraft === spacecraft,
  });
}

// D-23: the ESA-ADB zip listings were two readdirSync calls per datasets
// request. TTL-cache the listings (directory contents change only when new
// data is installed).
const ESA_ZIPS_CACHE_TTL_MS = 30 * 1000;
export let esaZipListCache: { fetchedAt: number; channelZips: string[]; telecommandZips: string[] } | null = null;
export function getEsaZipLists(): { channelZips: string[]; telecommandZips: string[] } {
  const now = Date.now();
  if (esaZipListCache && now - esaZipListCache.fetchedAt < ESA_ZIPS_CACHE_TTL_MS) {
    return { channelZips: esaZipListCache.channelZips, telecommandZips: esaZipListCache.telecommandZips };
  }
  const esaAdbDir = path.resolve(DATASETS_DIR, 'esa_adb/ESA-Mission1');
  const channelZips = fs.existsSync(path.join(esaAdbDir, 'channels'))
    ? fs.readdirSync(path.join(esaAdbDir, 'channels')).filter((f) => f.endsWith('.zip'))
    : [];
  const telecommandZips = fs.existsSync(path.join(esaAdbDir, 'telecommands'))
    ? fs.readdirSync(path.join(esaAdbDir, 'telecommands')).filter((f) => f.endsWith('.zip'))
    : [];
  esaZipListCache = { fetchedAt: now, channelZips, telecommandZips };
  return { channelZips, telecommandZips };
}

// D-23: /api/ml/models readdirSync per request — TTL cache like the csv totals.
export let mlModelsDirCache: { fetchedAt: number; available: string[] } | null = null;
export function getMlModelsAvailable(): string[] {
  const now = Date.now();
  if (mlModelsDirCache && now - mlModelsDirCache.fetchedAt < 30_000) return mlModelsDirCache.available;
  const modelsDir = MODELS_ML_DIR;
  const available = fs.existsSync(modelsDir)
    ? fs.readdirSync(modelsDir).filter((f) => f.endsWith('.joblib')).map((f) => f.replace('detector_', '').replace('.joblib', ''))
    : [];
  mlModelsDirCache = { fetchedAt: now, available };
  return available;
}



// SRV-H4 fix: guarded JSON.parse for the telemanom `anomaly_sequences` column.
// The list route parsed this unguarded, so a single malformed cell
// (hand-edited CSV, truncated export) threw inside the async handler and
// crashed the whole process (Express 4 does not catch async errors). The
// summary route had a guarded twin; both now share this helper.
export function safeParseSequence(value: unknown): unknown[] {
  if (typeof value !== 'string' || value.trim().length === 0) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch { /* malformed row */ return []; }
}




// ML model catalog — tells frontend which subsystems have trained models available
// SRV-M10 fix: `../../models/ml` only worked by coincidence of src/ and dist/
// being at the same depth under src/server; anchor it to REPO_ROOT (the
// resolver above) with the historical relative path as fallback.
const MODELS_ML_DIR = fs.existsSync(path.join(REPO_ROOT, 'src', 'models', 'ml'))
  ? path.join(REPO_ROOT, 'src', 'models', 'ml')
  : path.resolve(SERVER_PKG_DIR, '../models/ml');

// PERF-02: Read dynamic sample counts from metadata JSON rather than hardcoding stale figures
const ML_METADATA_FILE = path.join(REPO_ROOT, 'src', 'web', 'src', 'data', 'mlTrainedModelsMetadata.json');
type ModelCatalogSamples = Record<string, { trainingSamples: number; featuresCount: number }>;
const ML_METADATA_FALLBACK: ModelCatalogSamples = {
  ADCS: { trainingSamples: 51512, featuresCount: 26 },
  POWER_EPS: { trainingSamples: 64024, featuresCount: 26 },
  THERMAL: { trainingSamples: 36357, featuresCount: 26 },
  SENSOR_SOLAR: { trainingSamples: 59232, featuresCount: 26 },
};

// PERF-12: bounded mtime-keyed cache. The metadata JSON is immutable at runtime;
// the cache is keyed on its mtime so a re-deploy that touches the file invalidates
// automatically (no manual flush needed). Reads are async off the request path.
export let mlMetadataCache: { mtimeMs: number; value: ModelCatalogSamples } = { mtimeMs: -1, value: ML_METADATA_FALLBACK };
let mlMetadataInFlight: Promise<ModelCatalogSamples> | null = null;

export async function getTrainedModelCatalogSamples(): Promise<ModelCatalogSamples> {
  let mtimeMs = -1;
  try {
    mtimeMs = fs.statSync(ML_METADATA_FILE).mtimeMs;
  } catch {
    // File absent/unreadable: serve the documented fallback, cached forever.
    return ML_METADATA_FALLBACK;
  }
  if (mlMetadataCache.mtimeMs === mtimeMs) {
    return mlMetadataCache.value;
  }
  if (mlMetadataInFlight) return mlMetadataInFlight;
  mlMetadataInFlight = (async () => {
    try {
      const raw = await fs.promises.readFile(ML_METADATA_FILE, 'utf8');
      const meta = JSON.parse(raw) as { subsystems?: Record<string, { trainingSamples?: number; featuresCount?: number }> };
      const sub = meta.subsystems ?? {};
      const value: ModelCatalogSamples = {
        ADCS: { trainingSamples: sub.ADCS?.trainingSamples ?? ML_METADATA_FALLBACK.ADCS.trainingSamples, featuresCount: sub.ADCS?.featuresCount ?? ML_METADATA_FALLBACK.ADCS.featuresCount },
        POWER_EPS: { trainingSamples: sub.POWER_EPS?.trainingSamples ?? ML_METADATA_FALLBACK.POWER_EPS.trainingSamples, featuresCount: sub.POWER_EPS?.featuresCount ?? ML_METADATA_FALLBACK.POWER_EPS.featuresCount },
        THERMAL: { trainingSamples: sub.THERMAL?.trainingSamples ?? ML_METADATA_FALLBACK.THERMAL.trainingSamples, featuresCount: sub.THERMAL?.featuresCount ?? ML_METADATA_FALLBACK.THERMAL.featuresCount },
        SENSOR_SOLAR: { trainingSamples: sub.SENSOR_SOLAR?.trainingSamples ?? ML_METADATA_FALLBACK.SENSOR_SOLAR.trainingSamples, featuresCount: sub.SENSOR_SOLAR?.featuresCount ?? ML_METADATA_FALLBACK.SENSOR_SOLAR.featuresCount },
      };
      mlMetadataCache = { mtimeMs, value };
      return value;
    } catch {
      // Malformed JSON: keep the last good value (or fallback) — never 500 the
      // catalog because the metadata file is corrupt.
      return mlMetadataCache.value;
    } finally {
      mlMetadataInFlight = null;
    }
  })();
  return mlMetadataInFlight;
}


// ESA-ADB Mission 1 — converted CSV channels (from ESA Zenodo pickles, CC-BY-3.0 IGO)
const ESA_ADB_CSV_DIR = path.join(DATASETS_DIR, 'esa_adb', 'csv');

interface EsaAdbManifestEntry {
  channel: string; rows: number; columns: string[];
  startTime: string | null; endTime: string | null;
}
type EsaAdbManifest = { converted: EsaAdbManifestEntry[]; failed: unknown[]; telecommandsConverted?: number };
// PERF-12: bounded mtime-keyed cache + async read, same contract as the ML
// metadata cache. Invalidation is automatic on mtime change (re-conversion).
export let esaAdbManifestCache: { mtimeMs: number; value: EsaAdbManifest | null } = { mtimeMs: -1, value: null };
let esaAdbManifestInFlight: Promise<EsaAdbManifest | null> | null = null;
export async function loadEsaAdbManifest(): Promise<EsaAdbManifest | null> {
  const p = path.join(ESA_ADB_CSV_DIR, 'manifest.json');
  let mtimeMs = -1;
  try {
    mtimeMs = fs.statSync(p).mtimeMs;
  } catch {
    // No manifest: the conversion has not run. Cache the null result so repeated
    // catalog polls don't all hit stat — but a later conversion changes mtime.
    return null;
  }
  if (esaAdbManifestCache.mtimeMs === mtimeMs) {
    return esaAdbManifestCache.value;
  }
  if (esaAdbManifestInFlight) return esaAdbManifestInFlight;
  esaAdbManifestInFlight = (async () => {
    try {
      const raw = await fs.promises.readFile(p, 'utf8');
      const value = JSON.parse(raw) as EsaAdbManifest;
      esaAdbManifestCache = { mtimeMs, value };
      return value;
    } catch {
      // Malformed manifest: keep the last known-good (or null), never 500.
      return esaAdbManifestCache.value;
    } finally {
      esaAdbManifestInFlight = null;
    }
  })();
  return esaAdbManifestInFlight;
}

// Byte-offset index for paged access into huge channel CSVs (up to 500MB each).
// Records the byte offset of every INDEX_STRIDE-th line on first access, cached in memory.
const ESA_ADB_INDEX_STRIDE = 50_000;
// W55 (PERF-01)/W56 (SRV-M12): scanner read-chunk size. Tests may pass a
// smaller override so a multi-byte UTF-8 char can be placed exactly astride a
// chunk boundary (tests/esaAdbIndex.test.ts); production uses 1 MiB.
const ESA_ADB_READ_BUFFER_SIZE = 1 << 20;

interface EsaAdbIndex { offsets: number[]; lineCount: number; fileSize: number }

export const esaAdbIndexCache: Map<string, EsaAdbIndex> = new Map();
// D-21: the index cache was an uncapped Map of byte-offset arrays per channel
// (every other cache in this file is bounded). FIFO cap on insertion order.
// S1-5: the cap of 32 was BELOW the channel universe — the Mission 1
// conversion ships 76 channels (datasets/raw/esa_adb/csv/manifest.json), so
// warming a 33rd channel silently evicted an earlier one, and the anonymous
// /api/telemetry/esaadb/:channel route accepts an attacker-chosen (but real)
// channel name — cycling names forced a fresh full scan of a 129-510 MB CSV
// per request. Size the cache ABOVE the universe so one warm pass sticks;
// each entry is tiny (the largest channel, 19.3M rows, records
// ceil(19.3M / 50_000) + 1 ≈ 387 offsets ≈ a few KB, so the whole universe
// is well under 1 MB). Eviction is LRU (see getEsaAdbIndex) so a sweep of
// cold channels cannot evict a hot one.
export const ESA_ADB_INDEX_CACHE_CAP = 128;
// W55 (PERF-01): in-flight dedup — concurrent first requests for the same
// channel share ONE build instead of each running its own full pass over the
// file. The slot is removed on settle (success or failure) so a failed build
// can be retried by the next request.
export const esaAdbIndexInFlight: Map<string, Promise<EsaAdbIndex | null>> = new Map();

// W55 (PERF-01) — approach: async `fs.promises` reads, NOT a worker_threads
// Worker. Each 1 MiB `fd.read` runs on the libuv threadpool and every `await`
// yields the event loop, so the old first-request stall (synchronous
// openSync/readSync loop over a 378-510 MB CSV) collapses from seconds to the
// ~1 ms it takes to scan one 1 MiB buffer for newlines. A Worker was judged
// higher-risk for the same win (extra file + worker lifecycle + structured-
// clone of the offsets array + a main-thread fallback path); the cache and
// route contract are unchanged — only the sync call became an awaited,
// dedup'd promise.
// W56 (SRV-M12): the scan is pure byte math — 0x0A can never occur inside a
// multi-byte UTF-8 sequence (continuation bytes are 0x80-0xBF), so newline
// scanning is exact and the offsets below are true byte positions. The old
// string-based version was wrong twice over: it added `carry.length` (UTF-16
// code units, not bytes) into the offset math, corrupting offsets after any
// chunk containing a multi-byte char, AND it summed `consumed + idx` (idx is
// already absolute within the assembled text), over-counting every stride
// offset recorded after a chunk's first newline by up to a full buffer —
// readEsaAdbLines' stride jumps then landed mid-line. There is no string
// decode here at all (only readEsaAdbLines decodes, and only newline-bounded
// byte ranges). `chunk` is always freshly allocated (Buffer.concat copies) so
// the retained `carry` view never aliases the read buffer the next fd.read
// overwrites.
async function buildEsaAdbIndex(filePath: string, bufferSize: number): Promise<EsaAdbIndex | null> {
  let fileSize: number;
  try {
    fileSize = (await fs.promises.stat(filePath)).size;
  } catch {
    return null; // missing/unreadable file — callers map null to 503
  }
  const offsets: number[] = [0]; // byte offset of header line (line 0)
  let lineNo = 0;
  let pos = 0;
  let carry: Buffer = Buffer.alloc(0); // raw bytes after the last scanned newline
  // Wave 53 (audit B-3): the open sat OUTSIDE the try block, so an EACCES /
  // ENOENT raised here had no local catch and (with no process-level handler)
  // killed the whole gateway. A missing/unreadable channel is a 503, not a
  // process fault — name the file and keep the failure in the data path.
  let fd: fs.promises.FileHandle;
  try {
    fd = await fs.promises.open(filePath, 'r');
  } catch (err) {
    throw new Error(
      `esaAdb index: cannot open ${filePath}: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  try {
    const buf = Buffer.alloc(bufferSize);
    while (true) {
      const { bytesRead } = await fd.read(buf, 0, buf.length, pos);
      if (bytesRead === 0) break;
      const chunk = Buffer.concat([carry, buf.subarray(0, bytesRead)]);
      const carryLen = carry.length;
      let consumed = 0;
      let nl: number;
      while ((nl = chunk.indexOf(0x0a, consumed)) !== -1) {
        lineNo++;
        // Absolute byte position of the first byte after this newline
        const absPos = pos - carryLen + nl + 1;
        if (lineNo % ESA_ADB_INDEX_STRIDE === 0) offsets.push(absPos);
        consumed = nl + 1;
      }
      // Everything after the last newline stays RAW carry: a multi-byte char
      // split across two reads is never handled in isolation — it is scanned
      // whole on the next iteration.
      carry = chunk.subarray(consumed);
      pos += bytesRead;
    }
  } finally {
    await fd.close();
  }
  return { offsets, lineCount: lineNo, fileSize };
}

// Cache hit → the already-built entry; miss → the channel's single in-flight
// build promise. Non-async on purpose: concurrent first callers get the SAME
// promise object (asserted in tests), not N wrappers around one build.
// `filePath`/`bufferSize` are W56 test hooks — production callers omit them.
export function getEsaAdbIndex(
  channel: string,
  filePath: string = path.join(ESA_ADB_CSV_DIR, 'channels', `${channel}.csv`),
  bufferSize: number = ESA_ADB_READ_BUFFER_SIZE,
): Promise<EsaAdbIndex | null> {
  const cached = esaAdbIndexCache.get(channel);
  if (cached) {
    // S1-5: LRU — a hit refreshes recency, so a sweep of cold channels cannot
    // evict a channel that is actively being read. (Map iteration order is
    // insertion order; re-inserting moves the entry to the youngest slot.)
    esaAdbIndexCache.delete(channel);
    esaAdbIndexCache.set(channel, cached);
    recordEsaAdbIndexLookup(true); // ENH-05: index cache hit
    return Promise.resolve(cached);
  }
  const inFlight = esaAdbIndexInFlight.get(channel);
  if (inFlight) return inFlight;
  recordEsaAdbIndexLookup(false); // ENH-05: index build (cache miss)
  const build = buildEsaAdbIndex(filePath, bufferSize)
    .then((entry) => {
      if (entry) {
        if (!esaAdbIndexCache.has(channel)) {
          // S1-5: LRU eviction — the FIRST key of the Map is the least
          // recently used (hits and insertions both move an entry to the
          // tail), not merely the first inserted.
          while (esaAdbIndexCache.size >= ESA_ADB_INDEX_CACHE_CAP) {
            const oldest = esaAdbIndexCache.keys().next().value;
            if (oldest === undefined) break;
            esaAdbIndexCache.delete(oldest);
          }
        }
        esaAdbIndexCache.set(channel, entry);
      }
      return entry;
    })
    .catch((err: unknown) => {
      // An async build must never reject into the route (Express 4 does not
      // propagate async handler errors) — degrade to the existing 503 path.
      log.error({ err, channel }, `[ESA-ADB] Index build failed for ${channel}`);
      return null;
    })
    .finally(() => { esaAdbIndexInFlight.delete(channel); });
  esaAdbIndexInFlight.set(channel, build);
  return build;
}

// Read lines [startLine, startLine+count) deterministically via the byte index,
// then parse them through csv-parse so quoted commas / escapes are handled
// correctly (a raw `line.split(',')` would corrupt any value containing a comma).
// W56 (SRV-M12): each chunk is decoded only up to its LAST complete newline;
// the trailing raw bytes stay a Buffer for the next iteration, so a multi-byte
// char split at a chunk boundary is decoded whole instead of becoming U+FFFD.
// Line counting runs on raw bytes (0x0A never occurs inside a multi-byte
// sequence), so line numbers stay exact too. `filePath`/`bufferSize` are W56
// test hooks — production callers omit them.
export async function readEsaAdbLines(
  channel: string,
  startLine: number,
  count: number,
  filePath: string = path.join(ESA_ADB_CSV_DIR, 'channels', `${channel}.csv`),
  bufferSize: number = ESA_ADB_READ_BUFFER_SIZE,
): Promise<string[]> {
  const index = esaAdbIndexCache.get(channel);
  if (!index) return [];
  // SRV-H6 (defect audit): `startByte` below is clamped to the LAST recorded
  // stride offset when the requested bucket exceeds the recorded offsets — but
  // the unclamped `lineNo = bucket * STRIDE` then labels that in-file tail with
  // line numbers >= startLine, so a startLine beyond EOF returned the file's
  // last rows instead of []. Clamp the starting line to lineCount first, so the
  // line math and the byte math agree: beyond-EOF is empty, exactly as the
  // opssat slice route reports (SRV-M11, offset-beyond-slice → empty page).
  const clampedStartLine = Math.min(Math.max(0, Math.floor(startLine)), index.lineCount);
  const bucket = Math.floor(clampedStartLine / ESA_ADB_INDEX_STRIDE);
  const startByte = index.offsets[Math.min(bucket, index.offsets.length - 1)];
  const lines: string[] = [];
  // PERF-04: async file IO — the previous openSync/readSync loop blocked the
  // request-path event loop for the duration of every page read. The byte math
  // and newline/UTF-8 handling below are UNCHANGED; only the fd open/read are
  // awaited so each chunk yields to the event loop (mirrors buildEsaAdbIndex).
  // Wave 53 (audit B-3): same unguarded-open shape as buildEsaAdbIndex above —
  // now named and wrapped so a channel permission error cannot kill the process.
  let fd: fs.promises.FileHandle;
  try {
    fd = await fs.promises.open(filePath, 'r');
  } catch (err) {
    throw new Error(
      `esaAdb: cannot open ${filePath}: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  try {
    const buf = Buffer.alloc(bufferSize);
    let pos = startByte;
    let carry: Buffer = Buffer.alloc(0);
    let lineNo = bucket * ESA_ADB_INDEX_STRIDE;
    outer: while (true) {
      const { bytesRead } = await fd.read(buf, 0, buf.length, pos);
      if (bytesRead === 0) break;
      // Fresh allocation (Buffer.concat copies) so the retained carry never
      // aliases `buf`, which the next read overwrites.
      const chunk = Buffer.concat([carry, buf.subarray(0, bytesRead)]);
      const lastNl = chunk.lastIndexOf(0x0a);
      if (lastNl !== -1) {
        // Decode only the newline-bounded prefix — complete UTF-8 sequences.
        const completeLines = chunk.subarray(0, lastNl + 1).toString('utf8').split('\n');
        completeLines.pop(); // the '' after the final '\n' is not a line
        for (const line of completeLines) {
          if (lineNo >= clampedStartLine && lines.length < count) lines.push(line);
          lineNo++;
          if (lines.length >= count) break outer;
          if (lineNo > clampedStartLine + count) break outer;
        }
        carry = chunk.subarray(lastNl + 1);
      } else {
        carry = chunk; // no complete line in this chunk — keep accumulating raw bytes
      }
      pos += bytesRead;
    }
  } finally { await fd.close(); }
  return lines;
}

// T-02: ESA-ADB channel reads use csv-parse — feed the byte-indexed chunk
// straight through a parser stream so quotes/escapes are handled correctly
// and the response shape stays backwards-compatible (`headers` + `rows`).
// SRV-L2 fix: the return type is now an honest Promise<Record<string,string>[]>
// — the old signature claimed a sync array return but actually returned a
// Promise hidden behind an `as unknown as Record<string,string>[]` cast. The
// call site in GET /api/telemetry/esaadb/:channel already awaits this.
function parseEsaAdbChunk(rawLines: string[], headers: string[]): Promise<Record<string, string>[]> {
  if (rawLines.length === 0) return Promise.resolve([]);
  const parser = csvParse({
    bom: true,
    skip_empty_lines: true,
    relax_quotes: true,
    relax_column_count: true,
    trim: true,
  }) as unknown as NodeJS.ReadWriteStream;
  const source = Readable.from(rawLines.map((l) => l + '\n'));
  const out: Record<string, string>[] = [];
  return new Promise<Record<string, string>[]>((resolve) => {
    source.pipe(parser as unknown as NodeJS.WritableStream);
    (parser as unknown as NodeJS.ReadableStream).on('data', (record: unknown) => {
      const vals = record as string[];
      const row: Record<string, string> = {};
      for (let j = 0; j < headers.length; j++) {
        row[headers[j]] = (vals[j] ?? '').replace(/^"|"$/g, '');
      }
      out.push(row);
    });
    (parser as unknown as NodeJS.ReadableStream).on('error', () => resolve(out));
    (parser as unknown as NodeJS.ReadableStream).on('end', () => resolve(out));
  });
}

// Catalog of all ESA-ADB channels with row counts and time ranges

// Anomaly TAXONOMY for ESA-ADB (anomaly_types.csv: ID,Class,Subclass,Category,
// Dimensionality,Locality,Length). Same cache shape as the labels slice above
// and for the same reason: this file is small but it is parsed on every request
// otherwise, and the route is anonymous.
//
// Why the server returns COUNTS and not the 200 raw rows: the shipped twin
// models seven single-component faults, so what a buyer actually needs from
// this file is "how much of what really happened does that cover". Computing
// the gap here means the number in the UI is derived from the dataset on disk,
// not typed into a component where it would silently rot the moment a mission
// is added or the taxonomy is revised.
const ESA_ADB_TAXONOMY_CACHE_TTL_MS = 60_000;
export let esaAdbTaxonomyCache: OpssatCacheEntry | null = null;
export let esaAdbTaxonomyInFlight: Promise<OpssatCacheEntry | null> | null = null;
export async function getEsaAdbTaxonomy(): Promise<OpssatCacheEntry | null> {
  const taxonomyPath = path.join(DATASETS_DIR, 'esa_adb', 'ESA-Mission1', 'anomaly_types.csv');
  let mtimeMs = -1;
  try {
    mtimeMs = fs.statSync(taxonomyPath).mtimeMs;
  } catch {
    return null;
  }
  if (esaAdbTaxonomyCache && esaAdbTaxonomyCache.mtimeMs === mtimeMs
    && Date.now() - esaAdbTaxonomyCache.fetchedAt < ESA_ADB_TAXONOMY_CACHE_TTL_MS) {
    return esaAdbTaxonomyCache;
  }
  if (esaAdbTaxonomyInFlight) return esaAdbTaxonomyInFlight;
  const pending = (async (): Promise<OpssatCacheEntry | null> => {
    const data = await streamCsvFile(taxonomyPath, { maxRows: 2_000 });
    if (!data) return null;
    esaAdbTaxonomyCache = {
      headers: data.headers,
      rows: data.rows,
      totalRows: data.totalRows,
      mtimeMs,
      fetchedAt: Date.now(),
    };
    return esaAdbTaxonomyCache;
  })();
  esaAdbTaxonomyInFlight = pending;
  try {
    return await pending;
  } finally {
    if (esaAdbTaxonomyInFlight === pending) esaAdbTaxonomyInFlight = null;
  }
}

/**
 * Count a column's values, preserving first-seen order so the response is
 * stable across requests (a Map iterates in insertion order) rather than
 * reshuffling under the UI on every poll.
 */
function countBy(rows: Record<string, string>[], key: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const row of rows) {
    const value = (row[key] ?? '').trim();
    if (value === '') continue; // blank cells are absence, not a category
    out[value] = (out[value] ?? 0) + 1;
  }
  return out;
}

// Paginated channel telemetry — byte-indexed paged reads (handles 500MB channel files)

// Anomaly labels for ESA-ADB (labels.csv: ID,Channel,StartTime,EndTime)
// R2: this route re-streamed and re-parsed up to 5000 CSV rows on EVERY request,
// unauthenticated and uncached — 120 req/min from one client is 600k rows
// parsed per minute, inside the global rate limit. Every sibling slice is
// cached; this one was not. Mirrors getOpssatSlice's mtime+TTL cache, plus the
// in-flight dedup that the async path needs.
const ESA_ADB_LABELS_CACHE_TTL_MS = 60_000;
const ESA_ADB_LABELS_MAX_ROWS = 5_000;
export let esaAdbLabelsCache: OpssatCacheEntry | null = null;
export let esaAdbLabelsInFlight: Promise<OpssatCacheEntry | null> | null = null;
export async function getEsaAdbLabels(): Promise<OpssatCacheEntry | null> {
  const labelsPath = path.join(DATASETS_DIR, 'esa_adb', 'ESA-Mission1', 'labels.csv');
  let mtimeMs = -1;
  try {
    mtimeMs = fs.statSync(labelsPath).mtimeMs;
  } catch {
    return null; // dataset missing — same 503 path as before
  }
  if (esaAdbLabelsCache && esaAdbLabelsCache.mtimeMs === mtimeMs
    && Date.now() - esaAdbLabelsCache.fetchedAt < ESA_ADB_LABELS_CACHE_TTL_MS) {
    return esaAdbLabelsCache;
  }
  if (esaAdbLabelsInFlight) return esaAdbLabelsInFlight; // one build, many waiters
  const pending = (async (): Promise<OpssatCacheEntry | null> => {
    const data = await streamCsvFile(labelsPath, { maxRows: ESA_ADB_LABELS_MAX_ROWS });
    if (!data) return null;
    esaAdbLabelsCache = {
      headers: data.headers,
      rows: data.rows,
      totalRows: data.totalRows,
      mtimeMs,
      fetchedAt: Date.now(),
    };
    return esaAdbLabelsCache;
  })();
  esaAdbLabelsInFlight = pending;
  try {
    return await pending;
  } finally {
    if (esaAdbLabelsInFlight === pending) esaAdbLabelsInFlight = null;
  }
}

/**
 * Register every telemetry route on `app`.
 *
 * Exported and invoked explicitly rather than registering at module scope, so
 * importing this module has NO side effect on the app singleton — which keeps
 * this a route LIBRARY rather than a second entry point, and lets tests import
 * it in isolation.
 */
export function registerTelemetryRoutes(app: Express, telemetryRateLimiter: RateLimiter): void {
  // W59/ISS-07: throttle the anonymous dataset routes. Mounted as a scoped
  // middleware rather than a guard repeated in each handler, so a route added
  // later is covered by default instead of being forgotten — the failure mode
  // that let seven unthrottled endpoints accumulate.
  //
  // `/api/telemetry/datasets` is excluded by path: it is the presence probe, it
  // answers 200 when nothing is installed, and it does no more disk work than a
  // stat. It must stay reachable so the client can distinguish an absent dataset
  // from an unreachable gateway (see telemetryStore.refreshDatasetPresence).
  app.use('/api/telemetry', (req, res, next) => {
    if (req.path === '/datasets' || req.path === '/datasets/') return next();
    if (!telemetryRateLimiter.hit(req.ip ?? 'unknown')) {
      res.set('Retry-After', '60');
      return res.status(429).json({
        error: 'Telemetry dataset reads rate limited: max 30 per minute per IP',
      });
    }
    return next();
  });

app.get('/api/telemetry/opssat', async (req, res) => {
  const offset = Math.max(0, parseInt(qStr(req.query.offset) ?? '') || 0);
  const limit = Math.min(200, Math.max(1, parseInt(qStr(req.query.limit) ?? '') || 50));
  const channel = qStr(req.query.channel);

  // Filtered requests walk the file with the predicate (F3-mirror): the
  // cached slice's raw-row cap must not precede the filter that determines
  // page membership. Unfiltered requests keep the cached-slice fast path
  // exactly (SRV-M11: offsets beyond the slice return an empty page with the
  // true total — the pinned slice contract).
  if (channel) {
    const filtered = await getOpssatFilteredPage(channel, offset, limit);
    if (!filtered) return res.status(503).json({ error: 'OPS-SAT dataset not available on server' });
    return res.json({
      source: 'ESA OPS-SAT On-Orbit Telemetry (Zenodo DOI: 10.5281/zenodo.15108715)',
      license: 'CC-BY-4.0',
      pagination: { offset, limit, returned: filtered.rows.length, totalRows: filtered.totalRows },
      headers: filtered.headers,
      rows: filtered.rows,
    });
  }

  // SRV-M11 fix: serve the cached maxRows slice (re-streamed only when the
  // file's mtime changes or the TTL lapses) instead of re-parsing per request.
  const data = await getOpssatSlice();
  // K6R-01 (Wave 13 audit): this route is UNAUTHENTICATED and its 503 body
  // echoed `path: OPS_SAT_CSV` — an absolute server directory layout
  // (REPO_ROOT/datasets/raw/...) handed to any anonymous caller. The sibling
  // /api/telemetry/opssat/channels 503 below already answers with the bare
  // message, so drop the path rather than gate the whole read-only route.
  if (!data) return res.status(503).json({ error: 'OPS-SAT dataset not available on server' });

  // Unfiltered tail (channel already handled above): the unfiltered total
  // is the true row count of the whole CSV (streamCsvFile counts to EOF),
  // not the length of the cached 5000-row slice. Offsets beyond the slice
  // still return an empty page, but the reported total no longer lies about
  // how much data exists.
  const totalRows = data.totalRows;
  const page = data.rows.slice(offset, offset + limit);

  res.json({
    source: 'ESA OPS-SAT On-Orbit Telemetry (Zenodo DOI: 10.5281/zenodo.15108715)',
    license: 'CC-BY-4.0',
    pagination: { offset, limit, returned: page.length, totalRows },
    headers: data.headers,
    rows: page,
  });
});

app.get('/api/telemetry/opssat/channels', async (_req, res) => {
  // SRV-M11 fix: shared TTL cache instead of a per-request re-parse.
  const data = await getOpssatSlice();
  if (!data) return res.status(503).json({ error: 'Dataset not available' });
  const channels = Array.from(new Set(data.rows.map((r) => r.channel))).sort();
  res.json({ channels, totalChannels: channels.length });
});

app.get('/api/telemetry/nasa-telemanom', async (req, res) => {
  const offset = Math.max(0, parseInt(qStr(req.query.offset) ?? '') || 0);
  const limit = Math.min(100, Math.max(1, parseInt(qStr(req.query.limit) ?? '') || 20));
  const spacecraft = qStr(req.query.spacecraft);

  // Filtered requests walk the file with the predicate (F3-mirror) — see the
  // opssat route above. Unfiltered requests keep the cached-slice path.
  if (spacecraft) {
    const filtered = await getTelemanomFilteredPage(spacecraft, offset, limit);
    if (!filtered) return res.status(503).json({ error: 'NASA Telemanom dataset not available' });
    return res.json({
      source: 'NASA JPL SMAP/MSL Telemanom (Hundman et al., KDD 2018)',
      license: 'Apache-2.0 (Caltech/JPL)',
      pagination: { offset, limit, returned: filtered.rows.length, totalRows: filtered.totalRows },
      headers: filtered.headers,
      rows: filtered.rows.map((r) => ({
        ...r,
        anomaly_sequences: safeParseSequence(r.anomaly_sequences),
      })),
    });
  }

  const data = await getTelemanomSlice();
  if (!data) return res.status(503).json({ error: 'NASA Telemanom dataset not available' });

  const page = data.rows.slice(offset, offset + limit);

  res.json({
    source: 'NASA JPL SMAP/MSL Telemanom (Hundman et al., KDD 2018)',
    license: 'Apache-2.0 (Caltech/JPL)',
    pagination: { offset, limit, returned: page.length, totalRows: data.rows.length },
    headers: data.headers,
    rows: page.map((r) => ({
      ...r,
      // SRV-H4 fix: guarded parse — a malformed cell now degrades to [] instead of crashing.
      anomaly_sequences: safeParseSequence(r.anomaly_sequences),
    })),
  });
});

app.get('/api/telemetry/nasa-telemanom/summary', async (_req, res) => {
  const data = await getTelemanomSlice();
  if (!data) return res.status(503).json({ error: 'Dataset not available' });

  const spacecrafts = Array.from(new Set(data.rows.map((r) => r.spacecraft))).sort();
  const channels = Array.from(new Set(data.rows.map((r) => r.chan_id))).sort();
  let totalSequences = 0;
  for (const r of data.rows) {
    // SRV-H4 fix: shared guarded helper replaces the inline try/catch twin.
    totalSequences += safeParseSequence(r.anomaly_sequences).length;
  }

  res.json({
    source: 'NASA JPL Telemanom',
    totalChannels: channels.length,
    totalAnomalySequences: totalSequences,
    spacecrafts,
    channels,
  });
});

app.get('/api/telemetry/datasets', async (_req, res) => {
  // D-23: four full CSV passes per request -> cached slices + mtime-cached totals.
  const [opssatSlice, telemanomSlice, opssatTotalRows, telemanomTotalRows] = await Promise.all([
    getOpssatSlice(),
    getTelemanomSlice(),
    getFastCsvTotalRows(OPS_SAT_CSV),
    getFastCsvTotalRows(TELEMANOM_CSV),
  ]);
  const opssatRowCount = opssatTotalRows > 0 ? opssatTotalRows : (opssatSlice?.rows.length ?? 0);
  const telemanomRowCount = telemanomTotalRows > 0 ? telemanomTotalRows : (telemanomSlice?.rows.length ?? 0);
  // ESA-ADB Mission 1 — real pickled pandas channels (76) + telecommand logs (698)
  const { channelZips: esaChannelZips, telecommandZips: esaTelecommandZips } = getEsaZipLists();
  res.json({
    opssat: {
      available: !!opssatSlice,
      totalRows: opssatRowCount,
      source: 'ESA OPS-SAT On-Orbit Telemetry',
      doi: '10.5281/zenodo.15108715',
      license: 'CC-BY-4.0',
    },
    telemanom: {
      available: !!telemanomSlice,
      totalRows: telemanomRowCount,
      source: 'NASA JPL SMAP/MSL Telemanom',
      reference: 'Hundman et al. (KDD 2018)',
      license: 'Apache-2.0',
      npyChannels: {
        train: 82,
        test: 82,
        note: 'Full npy corpus at datasets/raw/telemanom_full/data/data (261MB)',
      },
    },
    esaAdb: {
      available: esaChannelZips.length > 0,
      mission: 'ESA Mission 1 (2004 anomaly data)',
      channels: esaChannelZips.length,
      telecommandLogs: esaTelecommandZips.length,
      doi: '10.5281/zenodo.12528696',
      license: 'CC-BY-3.0 IGO',
    },
  });
});

app.get('/api/ml/models', async (_req, res) => {
  const available = getMlModelsAvailable();
  const sampleCounts = await getTrainedModelCatalogSamples();
  res.json({
    inferenceMode: available.length > 0 ? 'backend-isolation-forest' : 'frontend-z-score',
    note: available.length > 0
      ? 'Trained IsolationForest models exist on server. Frontend should use z-score fallback until WASM/ONNX transpilation is deployed.'
      : 'No trained models on server — frontend z-score baseline active.',
    models: {
      ADCS: { available: available.includes('adcs'), modelType: 'IsolationForest(100 Trees) + StandardScaler', trainingSamples: sampleCounts.ADCS.trainingSamples, featuresCount: sampleCounts.ADCS.featuresCount },
      POWER_EPS: { available: available.includes('power_eps'), modelType: 'IsolationForest(100 Trees) + StandardScaler', trainingSamples: sampleCounts.POWER_EPS.trainingSamples, featuresCount: sampleCounts.POWER_EPS.featuresCount },
      THERMAL: { available: available.includes('thermal'), modelType: 'IsolationForest(100 Trees) + StandardScaler', trainingSamples: sampleCounts.THERMAL.trainingSamples, featuresCount: sampleCounts.THERMAL.featuresCount },
      SENSOR_SOLAR: { available: available.includes('sensor_solar'), modelType: 'IsolationForest(100 Trees) + StandardScaler', trainingSamples: sampleCounts.SENSOR_SOLAR.trainingSamples, featuresCount: sampleCounts.SENSOR_SOLAR.featuresCount },
    },
    availableModels: available,
  });
});

app.get('/api/telemetry/esaadb/catalog', async (_req, res) => {
  const manifest = await loadEsaAdbManifest();
  if (!manifest) return res.status(503).json({ error: 'ESA-ADB CSV conversion not complete. Run models/ml/convert_esaadb.py' });
  res.json({
    source: 'ESA Anomaly Dataset — Mission 1 (Zenodo DOI: 10.5281/zenodo.12528696)',
    license: 'CC-BY-3.0 IGO',
    totalChannels: manifest.converted.length,
    totalRows: manifest.converted.reduce((s, c) => s + c.rows, 0),
    channels: manifest.converted,
  });
});

app.get('/api/telemetry/esaadb/:channel', async (req, res) => {
  try {
    const channel = req.params.channel.replace(/[^a-zA-Z0-9_-]/g, '');
    const offset = Math.max(0, parseInt(qStr(req.query.offset) ?? '') || 0);
    const limit = Math.min(500, Math.max(1, parseInt(qStr(req.query.limit) ?? '') || 100));
    const channelPath = path.join(ESA_ADB_CSV_DIR, 'channels', `${channel}.csv`);
    if (!fs.existsSync(channelPath)) return res.status(404).json({ error: `Channel ${channel} not found` });

    // W55 (PERF-01): the index build is async (yields between 1 MiB reads) and
    // dedup'd — concurrent first requests for a channel share one build.
    const index = await getEsaAdbIndex(channel);
    if (!index) return res.status(503).json({ error: 'Failed to index channel file' });
    // lineNo 0 = header; data lines start at 1
    const dataStart = Math.max(1, offset + 1);
    const raw = await readEsaAdbLines(channel, dataStart, limit);
    const headers = ['time', 'value'];
    const rows = await parseEsaAdbChunk(raw, headers);
    res.json({
      source: 'ESA Anomaly Dataset — Mission 1 (DOI: 10.5281/zenodo.12528696)',
      license: 'CC-BY-3.0 IGO',
      channel,
      pagination: { offset, limit, returned: rows.length, totalRows: Math.max(0, index.lineCount - 1) },
      headers,
      rows,
    });
  } catch (err) {
    // Express 4 does not forward a rejected async handler to the error
    // middleware, so an un-caught throw here (readEsaAdbLines rethrows on a
    // file-I/O failure — EISDIR/EIO/EACCES) left the request hanging with no
    // response ever sent. Name the channel, answer a fixed 500, and never
    // echo the filesystem path (K6R-01).
    log.error({ err, channel: req.params.channel }, '[ESA-ADB] Channel read failed');
    if (!res.headersSent) res.status(500).json({ error: 'Failed to read channel data' });
  }
});

app.get('/api/telemetry/esaadb-labels', async (_req, res) => {
  const data = await getEsaAdbLabels();
  if (!data) return res.status(503).json({ error: 'labels.csv not found or unreadable' });
  res.json({
    source: 'ESA ADB Mission 1 Anomaly Labels',
    license: 'CC-BY-3.0 IGO',
    totalLabels: data.rows.length,
    rows: data.rows,
  });
});

// The published distribution of what actually failed on ESA's spacecraft,
// aggregated for the coverage view. Counts only — see getEsaAdbTaxonomy's
// header for why the gap is computed here and not in the component.
app.get('/api/telemetry/esaadb-taxonomy', async (_req, res) => {
  const data = await getEsaAdbTaxonomy();
  if (!data) return res.status(503).json({ error: 'anomaly_types.csv not found or unreadable' });

  const byCategory = countBy(data.rows, 'Category');
  const byDimensionality = countBy(data.rows, 'Dimensionality');
  const byLocality = countBy(data.rows, 'Locality');
  const byLength = countBy(data.rows, 'Length');

  // "Fully tagged" means the row carries all four axes. The Communication Gap
  // rows deliberately do not (a gap is an absence of data, so there is no
  // dimensionality to record), and counting them as univariate would invent one.
  const fullyTagged = data.rows.filter(
    (r) => (r.Dimensionality ?? '').trim() !== '' && (r.Length ?? '').trim() !== '',
  );
  const multivariate = fullyTagged.filter(
    (r) => r.Dimensionality === 'Multivariate' && r.Length === 'Subsequence',
  ).length;
  const univariate = fullyTagged.filter(
    (r) => r.Dimensionality === 'Univariate' && r.Length === 'Subsequence',
  ).length;
  const point = fullyTagged.filter((r) => r.Length === 'Point').length;

  res.json({
    source: 'ESA ADB Mission 1 Anomaly Taxonomy',
    license: 'CC-BY-3.0 IGO',
    doi: '10.5281/zenodo.12528696',
    totalTypes: data.rows.length,
    fullyTagged: fullyTagged.length,
    byCategory,
    byDimensionality,
    byLocality,
    byLength,
    shape: {
      multivariateSubsequence: multivariate,
      univariateSubsequence: univariate,
      point,
    },
  });
});
}
