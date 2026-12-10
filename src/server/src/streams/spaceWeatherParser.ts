/**
 * Canonical parser for NOAA SWPC space-weather responses.
 *
 * Both `services/session/src/server.ts` (/api/spaceweather) and
 * `apps/web/src/services/liveTelemetryService.ts` previously duplicated this
 * logic. This module is the single source of truth for the session service;
 * apps/web keeps a parallel copy (different package boundary — no shared
 * internal @orbitdeck/* package exists yet).
 *
 * NOAA Kp endpoint returns one of two shapes depending on upstream mirror:
 *   1. `string[][]` — header row followed by data rows (e.g.
 *      [["time_tag","Kp","a_running",...],["2026-08-27 12:00","2","12",...]])
 *   2. `Array<{time_tag, Kp, ...}>` — some mirrors/proxies return objects
 *
 * NOAA X-ray endpoint returns an array of objects like
 *   `{time_tag, flux, observed_flux, satellite, ...}` — we use `flux` first.
 */

export type XrayFluxClass = 'A' | 'B' | 'C' | 'M' | 'X';

export interface XraySample {
  fluxClass: XrayFluxClass;
  fluxMagnitude: number;
}

export interface KpHeaderRow extends Array<string> {}
export type KpRow = string[] | Record<string, unknown>;

function toFiniteNumber(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string') {
    const n = parseFloat(raw);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * ADV-10: Kp domain gate.
 *
 * `toFiniteNumber` only checked finiteness, so a NOAA payload carrying
 * `"Kp": "42"` produced `kpIndex: 42` and the route published it with no
 * schema. The client happens to defend itself (physicsEngine nulls anything
 * outside 0..9), but the honest validation belongs at the parser — the single
 * place both `/api/spaceweather` and `liveStreams.ts` read from.
 *
 * NOTE: the planetary K index is published in THIRDS (NOAA serves values like
 * 3.33), so this is a RANGE check, not an integer check — rejecting
 * non-integers would break a legitimate reading.
 */
function toKpNumber(raw: unknown): number | null {
  const n = toFiniteNumber(raw);
  if (n === null) return null;
  if (n < 0 || n > 9) return null;
  return n;
}

/** One parsed Kp sample, in the shape the liveStreams cache stores. */
export interface KpSample {
  kp: number;
  timestamp: string;
}

/**
 * Extract the Kp cell from a single data row, whatever shape the row has.
 *
 * K6R-25: this extraction used to exist TWICE - once here and once inline
 * inside pollKp - and the inline copy was laxer (it accepted out-of-range
 * readings and turned unparseable cells into 0). Both now read the cell
 * through here, so the two copies cannot drift.
 */
function readKpCell(row: unknown, header: unknown): unknown {
  // Form 1: string[][] - the Kp column is named by the header row.
  if (Array.isArray(row)) {
    const headerRow = Array.isArray(header) ? (header as string[]) : undefined;
    const found = headerRow ? headerRow.indexOf('Kp') : -1;
    const colIdx = found >= 0 ? found : 1;
    return (row as unknown[])[colIdx];
  }
  // Form 2: object array - read .Kp (case-sensitive NOAA convention), then .kp.
  if (row && typeof row === 'object') {
    const obj = row as Record<string, unknown>;
    return obj.Kp ?? obj.kp;
  }
  return undefined;
}

/** Read a row time tag; NOAA spells it `time_tag` (column 0 in Form 1). */
function readTimeTag(row: unknown): string | null {
  const raw = Array.isArray(row) ? row[0] : (row as Record<string, unknown> | null)?.time_tag;
  return typeof raw === 'string' && raw.length > 0 ? raw : null;
}

/**
 * Parse a whole Kp response into the sample list liveStreams caches.
 *
 * Applies the SAME toKpNumber domain gate as parseKpLatest - out-of-range
 * readings and unparseable cells are DROPPED, never defaulted. A defaulted
 * Kp of 0 reads on a space-weather display as "conditions are quiet" when
 * the truth is unknown, which is the failure mode K6R-25 describes.
 */
export function parseKpRows(data: unknown): KpSample[] {
  if (!Array.isArray(data)) return [];
  const header = data[0];
  // Form 1 leads with a header row; Form 2 has no header, so every row is data.
  const rows = Array.isArray(header) ? data.slice(1) : data;
  const out: KpSample[] = [];
  for (const row of rows) {
    const kp = toKpNumber(readKpCell(row, header));
    if (kp === null) continue;
    out.push({ kp, timestamp: readTimeTag(row) ?? new Date().toISOString() });
  }
  return out;
}

/**
 * Parse the latest Kp value from a NOAA `noaa-planetary-k-index.json` response.
 * Returns `null` if the response shape is unrecognized or the latest sample is
 * non-numeric.
 */
export function parseKpLatest(data: unknown): number | null {
  if (!Array.isArray(data) || data.length === 0) return null;
  // BUG-4 fix: the length guard is form-aware. Form 1 (string[][]) leads with a header row,
  // so a one-row payload is header-only and carries no sample. Form 2 (object array) has no
  // header — every row is data — so a single-sample payload is legitimate and its value is
  // the honest read. The old blanket `length < 2` rejected Form 2 one-sample responses
  // outright (tripwire: streams.test.ts). parseKpRows already gates this way.
  if (Array.isArray(data[0]) && data.length < 2) return null;
  // K6R-25: the cell extraction now lives in readKpCell, shared with the
  // row parser pollKp uses, so the two cannot drift apart again.
  return toKpNumber(readKpCell(data[data.length - 1], data[0]));
}

/** Classify a numeric X-ray flux magnitude (W/m^2) into an A/B/C/M/X class. */
export function classifyXray(flux: number): XrayFluxClass {
  if (flux >= 1e-4) return 'X';
  if (flux >= 1e-5) return 'M';
  if (flux >= 1e-6) return 'C';
  if (flux >= 1e-7) return 'B';
  return 'A';
}

/**
 * Parse the latest X-ray flux sample from a NOAA `xrays-6-hour.json` response.
 * Prefers `flux` over `observed_flux`.
 *
 * K6R-23: this used to substitute 1e-7 when neither field was numeric, which
 * classifies as B-class — i.e. it turned "upstream said nothing usable" into
 * "conditions are quiet". Because /api/spaceweather treats `null` as an
 * UNUSABLE leg, that fabricated reading also reset the SWPC exponential
 * backoff on every malformed response. An unparseable sample now returns
 * null so the backoff actually engages.
 */
export function parseXrayLatest(data: unknown): XraySample | null {
  if (!Array.isArray(data) || data.length === 0) return null;
  const latest = data[data.length - 1];
  if (!latest || typeof latest !== 'object') return null;

  const obj = latest as Record<string, unknown>;
  // A6 sweep: prefer `flux`, else fall back to `observed_flux`. The fallback
  // must fire on ANY non-numeric primary (string 'n/a', '', …), not only on
  // null/undefined — `obj.flux ?? obj.observed_flux` let a present-but-unusable
  // flux shadow a measured observed_flux and answer null. This mirrors the
  // selection pollXray/pollF107 already apply to the same fields in
  // liveStreams.ts (`typeof r.flux === 'number' ? r.flux : r.observed_flux`),
  // so both readers of the feed agree. Genuinely unusable stays null.
  const primary = toFiniteNumber(obj.flux);
  const val = primary ?? toFiniteNumber(obj.observed_flux);
  if (val === null) return null;
  return { fluxClass: classifyXray(val), fluxMagnitude: val };
}