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
 * Parse the latest Kp value from a NOAA `noaa-planetary-k-index.json` response.
 * Returns `null` if the response shape is unrecognized or the latest sample is
 * non-numeric.
 */
export function parseKpLatest(data: unknown): number | null {
  if (!Array.isArray(data) || data.length < 2) return null;
  const latest = data[data.length - 1];

  // Form 1: string[][] — find 'Kp' column in header row, read that cell.
  if (Array.isArray(latest)) {
    const headerRow = data[0];
    const kpIdx = Array.isArray(headerRow) ? (headerRow as string[]).indexOf('Kp') : 1;
    const colIdx = kpIdx >= 0 ? kpIdx : 1;
    return toFiniteNumber((latest as unknown[])[colIdx]);
  }

  // Form 2: object array — read `.Kp` property (case-sensitive NOAA convention).
  if (latest && typeof latest === 'object') {
    const obj = latest as Record<string, unknown>;
    return toFiniteNumber(obj.Kp ?? obj.kp);
  }

  return null;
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
 * Prefers `flux` over `observed_flux`; falls back to 1e-7 (B-class baseline)
 * if both fields are missing so downstream classification always succeeds.
 */
export function parseXrayLatest(data: unknown): XraySample | null {
  if (!Array.isArray(data) || data.length === 0) return null;
  const latest = data[data.length - 1];
  if (!latest || typeof latest !== 'object') return null;

  const obj = latest as Record<string, unknown>;
  const raw = obj.flux ?? obj.observed_flux ?? 1e-7;
  const val = toFiniteNumber(raw) ?? 1e-7;
  return { fluxClass: classifyXray(val), fluxMagnitude: val };
}