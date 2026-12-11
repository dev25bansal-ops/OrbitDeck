/**
 * Neighbourhood backdrop — propagation worker (Eye-of-Horus-style pilot).
 *
 * This is the ONLY module in the backdrop feature that imports satellite.js,
 * and it does so with NAMED imports ({ json2satrec, propagate, gstime,
 * eciToGeodetic }) so the library lands in this worker's chunk alone and can
 * never be pulled into the main bundle by a namespace import. (`src/sim/
 * orbitPropagator.ts:1` is the existing namespace import — pinned by a test
 * and deliberately untouched by this feature.)
 *
 * PROTOCOL (main → worker):
 *   { type: 'load',  id, elements: PlainOmmObject[] }  — replace the element set
 *   { type: 'start', id, epochMs }                     — start the 1 Hz ticker
 *   { type: 'stop',  id }                              — halt the ticker
 * PROTOCOL (worker → main):
 *   { type: 'ready', id, count, skipped }              — load accepted
 *   { type: 'tick',  id, seq, epochMs,
 *     positions: Float32Array }                        — TRANSFERRED buffer,
 *                                                        [x,y,z] per object in
 *                                                        KM in ECI (TEME), scene
 *                                                        mapping is main-thread
 *   { type: 'error', id, message }
 *
 * `positions` carries one triple per LOADED record, in load order. A record
 * whose propagation fails or comes back non-finite is emitted as NaN triples —
 * the main thread hides those points (never a (0,0,0) fabrication at the Earth
 * centre). `skipped` on the ready message counts records json2satrec could
 * not parse; the tick carries `nanCount` for per-frame failures.
 *
 * The pure core ({@link parseElements}, {@link propagateEpoch}) is exported so
 * unit tests can drive propagation without a Worker global; the message
 * plumbing at the bottom is the only part that needs `self`.
 */

import { json2satrec, propagate, gstime, eciToGeodetic } from 'satellite.js';
import type { SatRec } from 'satellite.js';

// The spec fixes this worker's named-import surface to
// {json2satrec, propagate, gstime, eciToGeodetic}. The backdrop propagates in
// ECI and never needs geodetic conversion today, so the last two are
// referenced (not called) to keep the import explicit and the lint honest —
// removing them would re-open the namespace-import footgun the spec bans.
void gstime;
void eciToGeodetic;

/** Plain OMM object as produced by the CSV adapter — numeric fields typed. */
export interface PlainOmmObject {
  OBJECT_NAME?: string;
  NORAD_CAT_ID: number;
  EPOCH: string;
  MEAN_MOTION: number;
  ECCENTRICITY: number;
  INCLINATION: number;
  RA_OF_ASC_NODE: number;
  ARG_OF_PERICENTER: number;
  MEAN_ANOMALY: number;
  MEAN_MOTION_DOT: number;
  MEAN_MOTION_DDOT: number;
  BSTAR: number;
  ELEMENT_SET_NO?: number;
  [key: string]: unknown;
}

export type BackdropWorkerRequest =
  | { type: 'load'; id: number; elements: PlainOmmObject[] }
  | { type: 'start'; id: number; epochMs: number }
  | { type: 'stop'; id: number };

export type BackdropWorkerResponse =
  | { type: 'ready'; id: number; count: number; skipped: number }
  | {
      type: 'tick';
      id: number;
      seq: number;
      epochMs: number;
      positions: Float32Array;
      nanCount: number;
    }
  | { type: 'error'; id: number; message: string };

/** 1 Hz propagation cadence — backdrop points are context, not telemetry. */
export const BACKDROP_TICK_MS = 1000;

interface ParsedElements {
  records: SatRec[];
  skipped: number;
}

/**
 * Convert plain OMM objects to satrecs. json2satrec never throws on bad
 * numbers — it yields NaN fields (the same failure shape orbitPropagator
 * guards against via inclo/jdsatepoch) — so both a throw AND a non-finite
 * key field count as a skip. Returns null-records filtered out; the caller
 * keeps load order for the survivors.
 *
 * Range gate: json2satrec/sgp4init leave `rec.error` non-zero (1 = mean
 * eccentricity out of range, 2 = mean motion below zero) — or `rec.no`
 * NaN — for out-of-range elements WITHOUT touching inclo/jdsatepoch, so an
 * inclo-only check waves them through to propagate to NaN forever. Gate on
 * `rec.error === 0 && Number.isFinite(rec.no)` as well. (csvToOmm range-
 * checks at ingest; this is the defence-in-depth half for cached elements
 * written by an older adapter.)
 */
export function parseElements(elements: PlainOmmObject[]): ParsedElements {
  const records: SatRec[] = [];
  let skipped = 0;
  for (const el of elements) {
    try {
      const rec = json2satrec(el as never);
      if (
        rec.error !== 0 ||
        !Number.isFinite(rec.no) ||
        !Number.isFinite(rec.inclo) ||
        !Number.isFinite(rec.jdsatepoch)
      ) {
        skipped += 1;
        continue;
      }
      records.push(rec);
    } catch {
      skipped += 1;
    }
  }
  return { records, skipped };
}

/**
 * Propagate every record to one epoch. Returns a fresh Float32Array of
 * [x,y,z] ECI km triples (length = records.length * 3); failures are NaN
 * triples and counted in `nanCount` — NEVER (0,0,0).
 */
export function propagateEpoch(
  records: readonly SatRec[],
  epochMs: number,
): { positions: Float32Array; nanCount: number } {
  const positions = new Float32Array(records.length * 3);
  const date = new Date(epochMs);
  let nanCount = 0;
  for (let i = 0; i < records.length; i++) {
    const o = i * 3;
    let x = NaN;
    let y = NaN;
    let z = NaN;
    try {
      const pv = propagate(records[i], date);
      const pos = pv?.position;
      // satellite.js returns null components (not a throw) for a decayed or
      // undetermined orbit — reading .x of null would throw, so gate first.
      if (pos && typeof pos === 'object') {
        x = pos.x;
        y = pos.y;
        z = pos.z;
      }
    } catch {
      /* fall through to the NaN triple */
    }
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
      positions[o] = x;
      positions[o + 1] = y;
      positions[o + 2] = z;
    } else {
      positions[o] = NaN;
      positions[o + 1] = NaN;
      positions[o + 2] = NaN;
      nanCount += 1;
    }
  }
  return { positions, nanCount };
}

/**
 * Runtime validation modelled on mlInference.worker.ts:186-195 — `ev.data`
 * is untyped, and a malformed payload must be DROPPED, never answered with
 * an id that was never allocated.
 */
export function validateBackdropRequest(data: unknown): BackdropWorkerRequest | null {
  if (data === null || typeof data !== 'object') return null;
  const req = data as { type?: unknown; id?: unknown };
  if (typeof req.id !== 'number' || !Number.isFinite(req.id)) return null;
  if (req.type === 'load') {
    const elements = (data as { elements?: unknown }).elements;
    if (!Array.isArray(elements)) return null;
    return { type: 'load', id: req.id, elements: elements as PlainOmmObject[] };
  }
  if (req.type === 'start') {
    const epochMs = (data as { epochMs?: unknown }).epochMs;
    if (typeof epochMs !== 'number' || !Number.isFinite(epochMs)) return null;
    return { type: 'start', id: req.id, epochMs };
  }
  if (req.type === 'stop') return { type: 'stop', id: req.id };
  return null;
}

/** Narrow scope typing (mlInference precedent): DOM lib types `self` as Window. */
interface WorkerScope {
  onmessage: ((ev: MessageEvent<unknown>) => void) | null;
  postMessage(msg: BackdropWorkerResponse, transfer?: Transferable[]): void;
}

const ctx = self as unknown as WorkerScope;

let records: SatRec[] = [];
let timer: ReturnType<typeof setInterval> | null = null;
let seq = 0;
let lastId = 0;

function stopTicker(): void {
  if (timer !== null) {
    clearInterval(timer);
    timer = null;
  }
}

function tick(id: number): void {
  const epochMs = Date.now();
  const { positions, nanCount } = propagateEpoch(records, epochMs);
  seq += 1;
  // Transfer the buffer: the worker owns it for exactly one tick.
  ctx.postMessage(
    { type: 'tick', id, seq, epochMs, positions, nanCount },
    [positions.buffer as ArrayBuffer],
  );
}

ctx.onmessage = (ev: MessageEvent<unknown>) => {
  const req = validateBackdropRequest(ev.data);
  if (req === null) return;
  lastId = req.id;
  try {
    if (req.type === 'load') {
      const parsed = parseElements(req.elements);
      records = parsed.records;
      ctx.postMessage({
        type: 'ready',
        id: req.id,
        count: records.length,
        skipped: parsed.skipped,
      });
    } else if (req.type === 'start') {
      stopTicker();
      tick(req.id);
      timer = setInterval(() => tick(lastId), BACKDROP_TICK_MS);
    } else {
      stopTicker();
    }
  } catch (e) {
    ctx.postMessage({
      type: 'error',
      id: req.id,
      message: e instanceof Error ? e.message : String(e),
    });
  }
};
