/**
 * OrbitDeck Real-Time Data Stream Service
 * Continuously polls public space agency feeds and caches for frontend consumption.
 *
 * Live sources (all public, no auth):
 *  - NOAA SWPC: planetary Kp index, GOES-18 solar X-ray flux, solar wind
 *  - CelesTrak: real NORAD TLEs for the fleet satellites
 *  - wheretheiss.at: live ISS sub-satellite point (fallback orbit check)
 */

// SRV-L1 fix: the X-ray flux classifier used to be duplicated here; import the
// canonical pure implementation from spaceWeatherParser instead.
import { classifyXray } from './spaceWeatherParser.js';
import pino from 'pino';

// Architecture pass: poll lines used to go through console.log/warn, bypassing
// the pino level control + JSON pipeline the rest of the gateway uses.
const log = pino({
  name: 'liveStreams',
  level: process.env.LOG_LEVEL ?? (process.env.NODE_ENV === 'test' ? 'silent' : 'info'),
});

const EXTERNAL = {
  kp: 'https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json',
  xray: 'https://services.swpc.noaa.gov/json/goes/primary/xrays-6-hour.json',
  solarWind: 'https://services.swpc.noaa.gov/json/rtsw/rtsw_wind_1m.json',
  f107: 'https://services.swpc.noaa.gov/json/f107_cm_flux.json',
};

interface Cached<T> { data: T | null; ts: number; lastError: string | null }

const cache: {
  kp: Cached<{ kp: number; timestamp: string }[]>;
  xray: Cached<{ fluxClass: string; fluxMagnitude: number; timestamp: string }[]>;
  solarWind: Cached<{ density: number | null; speed: number | null; temperature: number | null; timestamp: string }[]>;
  f107: Cached<{ flux: number; timestamp: string }[]>;
  tles: Cached<{ name: string; line1: string; line2: string; noradId: string; fetchedAt: string }[]>;
} = {
  kp: { data: null, ts: 0, lastError: null },
  xray: { data: null, ts: 0, lastError: null },
  solarWind: { data: null, ts: 0, lastError: null },
  f107: { data: null, ts: 0, lastError: null },
  tles: { data: null, ts: 0, lastError: null },
};

// Fleet NORAD IDs — real satellites tracked via CelesTrak
const FLEET_TLE_GROUPS = [
  { key: 'iss', name: 'ISS (ZARYA)', url: 'https://celestrak.org/NORAD/elements/gp.php?CATNR=25544&FORMAT=TLE' },
  { key: 'sentinel2a', name: 'SENTINEL-2A', url: 'https://celestrak.org/NORAD/elements/gp.php?CATNR=40697&FORMAT=TLE' },
  { key: 'landsat8', name: 'LANDSAT 8', url: 'https://celestrak.org/NORAD/elements/gp.php?CATNR=39084&FORMAT=TLE' },
  { key: 'terra', name: 'TERRA', url: 'https://celestrak.org/NORAD/elements/gp.php?CATNR=25994&FORMAT=TLE' },
  { key: 'resourcesat2', name: 'RESOURCESAT-2', url: 'https://celestrak.org/NORAD/elements/gp.php?CATNR=35943&FORMAT=TLE' },
  { key: 'cartosat2', name: 'CARTOSAT-2', url: 'https://celestrak.org/NORAD/elements/gp.php?CATNR=37486&FORMAT=TLE' },
];

async function fetchJson<T>(url: string, timeoutMs = 5000): Promise<T | null> {
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as T;
  } finally {
    clearTimeout(t);
  }
}

async function fetchText(url: string, timeoutMs = 5000): Promise<string | null> {
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(t);
  }
}

async function pollKp(): Promise<void> {
  try {
    const raw = await fetchJson<Array<{ time_tag?: string; Kp?: string | number; kp?: string | number }>>(EXTERNAL.kp);
    if (Array.isArray(raw) && raw.length > 1) {
      const rows = raw.slice(1).map(r => ({
        kp: typeof r.Kp === 'number' ? r.Kp : parseFloat(String(r.Kp ?? r.kp ?? '0')) || 0,
        timestamp: r.time_tag || new Date().toISOString(),
      })).filter(r => r.kp >= 0);
      cache.kp = { data: rows, ts: Date.now(), lastError: null };
      log.info(`[stream] Kp updated: latest ${rows[rows.length - 1]?.kp}`);
    }
  } catch (e) {
    cache.kp.lastError = String(e);
    log.warn({ err: e }, '[stream] Kp poll failed');
  }
}

async function pollXray(): Promise<void> {
  try {
    // Fetch as text first — undici res.json() can throw on large streaming bodies
    const text = await fetchText(EXTERNAL.xray, 10000);
    if (!text) throw new Error('empty response');
    const raw = JSON.parse(text) as Array<{ time_tag?: string; flux?: number; observed_flux?: number }>;
    if (Array.isArray(raw) && raw.length > 0) {
      const rows = raw.slice(-360).map(r => {
        const val = (typeof r.flux === 'number' ? r.flux : r.observed_flux) ?? 1e-7;
        return {
          fluxClass: classifyXray(val),
          fluxMagnitude: val,
          timestamp: r.time_tag || new Date().toISOString(),
        };
      });
      cache.xray = { data: rows, ts: Date.now(), lastError: null };
      log.info(`[stream] Xray updated: latest ${rows[rows.length - 1]?.fluxClass}-class`);
    }
  } catch (e) {
    cache.xray.lastError = String(e);
    log.warn({ err: e }, '[stream] Xray poll failed');
  }
}

async function pollSolarWind(): Promise<void> {
  try {
    // NASA WIND spacecraft realtime plasma (proton_speed in km/s, density in p/cc)
    const raw = await fetchJson<Array<{ time_tag?: string; proton_speed?: number | null; proton_density?: number | null; proton_temperature?: number | null }>>(EXTERNAL.solarWind);
    if (Array.isArray(raw) && raw.length > 0) {
      const rows = raw.slice(-60).map(r => ({
        density: r.proton_density ?? null,
        speed: r.proton_speed ?? null,
        temperature: r.proton_temperature ?? null,
        timestamp: r.time_tag || new Date().toISOString(),
      }));
      cache.solarWind = { data: rows, ts: Date.now(), lastError: null };
      log.info(`[stream] SolarWind updated: latest speed ${rows[rows.length - 1]?.speed} km/s`);
    }
  } catch (e) {
    cache.solarWind.lastError = String(e);
    log.warn({ err: e }, '[stream] SolarWind poll failed');
  }
}

async function pollF107(): Promise<void> {
  try {
    const raw = await fetchJson<Array<{ time_tag?: string; flux?: number; observed_flux?: number }>>(EXTERNAL.f107);
    if (Array.isArray(raw) && raw.length > 0) {
      const rows = raw.slice(-90).map(r => ({
        flux: (typeof r.flux === 'number' ? r.flux : r.observed_flux) ?? 142.5,
        timestamp: r.time_tag || new Date().toISOString(),
      }));
      cache.f107 = { data: rows, ts: Date.now(), lastError: null };
      log.info(`[stream] F10.7 updated: latest ${rows[rows.length - 1]?.flux} sfu`);
    }
  } catch (e) {
    cache.f107.lastError = String(e);
    log.warn({ err: e }, '[stream] F10.7 poll failed');
  }
}

async function pollTles(): Promise<void> {
  const results: { name: string; line1: string; line2: string; noradId: string; fetchedAt: string }[] = [];
  for (const sat of FLEET_TLE_GROUPS) {
    try {
      const text = await fetchText(sat.url, 6000);
      if (text) {
        const lines = text.split('\n').map(l => l.replace(/\r/g, '')).filter(l => l.trim().length > 0);
        // CelesTrak TLE format: triplets of name, line1 (starts '1 '), line2 (starts '2 ')
        for (let i = 0; i + 2 < lines.length + 1; i += 3) {
          const line1 = lines[i + 1];
          const line2 = lines[i + 2];
          if (line1?.startsWith('1 ') && line2?.startsWith('2 ')) {
            results.push({
              name: lines[i].trim() || sat.name,
              line1: line1.trim(),
              line2: line2.trim(),
              noradId: line1.substring(2, 7).trim(),
              fetchedAt: new Date().toISOString(),
            });
          }
        }
      }
    } catch (e) {
      log.warn({ err: e, sat: sat.name }, '[stream] TLE fetch failed');
    }
  }
  if (results.length > 0) {
    cache.tles = { data: results, ts: Date.now(), lastError: null };
    log.info(`[stream] TLEs updated: ${results.length} satellites`);
  }
}

export function startStreamPolling(): void {
  // Honor offline/test configuration before scheduling any network work.
  if (process.env.DISABLE_STREAMS === '1') return;
  // Initial poll
  pollKp(); pollXray(); pollSolarWind(); pollF107(); pollTles();

  // Cadences: NOAA updates ~1-5 min; TLEs 2x daily but poll 2h for freshness
  setInterval(pollKp, 60_000);
  setInterval(pollXray, 60_000);
  setInterval(pollSolarWind, 60_000);
  setInterval(pollF107, 30 * 60_000);
  setInterval(pollTles, 2 * 3600_000);
}

export function getStreamData() {
  return {
    kp: cache.kp.data ? { latest: cache.kp.data[cache.kp.data.length - 1], history: cache.kp.data.slice(-48), fetchedAt: new Date(cache.kp.ts).toISOString() } : null,
    xray: cache.xray.data ? { latest: cache.xray.data[cache.xray.data.length - 1], history: cache.xray.data.slice(-180), fetchedAt: new Date(cache.xray.ts).toISOString() } : null,
    solarWind: cache.solarWind.data ? { latest: cache.solarWind.data[cache.solarWind.data.length - 1], history: cache.solarWind.data.slice(-60), fetchedAt: new Date(cache.solarWind.ts).toISOString() } : null,
    f107: cache.f107.data ? { latest: cache.f107.data[cache.f107.data.length - 1], history: cache.f107.data.slice(-30), fetchedAt: new Date(cache.f107.ts).toISOString() } : null,
    tles: cache.tles.data ? { satellites: cache.tles.data, fetchedAt: new Date(cache.tles.ts).toISOString() } : null,
  };
}

export function getStreamHealth() {
  const now = Date.now();
  const fresh = (ts: number, maxAgeMs: number) => (now - ts) < maxAgeMs;
  const h = {
    kp: { fresh: fresh(cache.kp.ts, 10 * 60_000), error: cache.kp.lastError },
    xray: { fresh: fresh(cache.xray.ts, 10 * 60_000), error: cache.xray.lastError },
    solarWind: { fresh: fresh(cache.solarWind.ts, 10 * 60_000), error: cache.solarWind.lastError },
    f107: { fresh: fresh(cache.f107.ts, 2 * 3600_000), error: cache.f107.lastError },
    tles: { fresh: fresh(cache.tles.ts, 6 * 3600_000), error: cache.tles.lastError },
  };
  // P-08 fix: precompute anyFresh once per call. Object.values is cheap
  // but on a hot path the per-call allocation added up.
  let anyFresh = false;
  for (const k in h) { if (h[k as keyof typeof h].fresh) { anyFresh = true; break; } }
  return Object.assign(h, { anyFresh });
}
