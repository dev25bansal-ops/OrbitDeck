/**
 * OrbitDeck Real-Time Data Stream Service
 * Continuously polls public space agency feeds and caches for frontend consumption.
 *
 * Live sources (all public, no auth unless noted):
 *  - NOAA SWPC: planetary Kp index, GOES-18 solar X-ray flux, solar wind
 *  - CelesTrak: real NORAD TLEs for the fleet satellites
 *  - SatNOGS DB: crowdsourced TLE mirror (no-auth, 2h cadence)
 *  - wheretheiss.at: live ISS sub-satellite point, server-side mirror (no-auth, 15s)
 *  - N2YO: keyed TLE source, polled ONLY when N2YO_API_KEY is set (hourly cap)
 */

// SRV-L1 fix: the X-ray flux classifier used to be duplicated here; import the
// canonical pure implementation from spaceWeatherParser instead.
//
// K6R-25: the Kp parsers were NOT single-sourced — pollKp re-implemented the
// Kp rule inline and did it more leniently than toKpNumber (it accepted
// out-of-range readings and coerced unparseable cells to 0). It now calls
// the shared parsers, so the declared dependency actually does the work.
import { classifyXray, parseKpLatest, parseKpRows } from './spaceWeatherParser.js';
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
  satnogsTle: 'https://db.satnogs.org/api/tle/?format=json',
  issPosition: 'https://api.wheretheiss.at/v1/satellites/25544',
};

const N2YO_ISS_TLE_URL = 'https://api.n2yo.com/rest/v1/satellite/tle/25544';

export interface IssPosition {
  latitude: number;
  longitude: number;
  altitudeKm: number;
  velocityKmS: number;
  timestamp: string;
  fetchedAt: string;
}

export interface TleEntry {
  name: string;
  line1: string;
  line2: string;
  noradId: string;
  fetchedAt: string;
}

interface Cached<T> { data: T | null; ts: number; lastError: StreamErrorKind | null }

const cache: {
  kp: Cached<{ kp: number; timestamp: string }[]>;
  xray: Cached<{ fluxClass: string; fluxMagnitude: number; timestamp: string }[]>;
  solarWind: Cached<{ density: number | null; speed: number | null; temperature: number | null; timestamp: string }[]>;
  f107: Cached<{ flux: number; timestamp: string }[]>;
  tles: Cached<TleEntry[]>;
  satnogs: Cached<TleEntry[]>;
  iss: Cached<IssPosition>;
  n2yo: Cached<TleEntry[]>;
} = {
  kp: { data: null, ts: 0, lastError: null },
  xray: { data: null, ts: 0, lastError: null },
  solarWind: { data: null, ts: 0, lastError: null },
  f107: { data: null, ts: 0, lastError: null },
  tles: { data: null, ts: 0, lastError: null },
  satnogs: { data: null, ts: 0, lastError: null },
  iss: { data: null, ts: 0, lastError: null },
  n2yo: { data: null, ts: 0, lastError: null },
};

// ---------------------------------------------------------------- error codes
// K6R-28: /api/streams/health is registered with no auth guard (server.ts), so
// whatever this module stores in `lastError` is served to the public. Raw upstream
// messages carry URLs, DNS and TLS detail, so the cache holds a bounded kind and
// the raw value is written to the server log only (log.warn({ err: e })).
export type StreamErrorKind = 'timeout' | 'http' | 'network' | 'parse' | 'unknown';

/** Map any thrown value onto the bounded StreamErrorKind union. */
export function classifyStreamError(e: unknown): StreamErrorKind {
  if (e instanceof Error && (e.name === 'AbortError' || e.name === 'TimeoutError')) return 'timeout';
  if (e instanceof SyntaxError) return 'parse';
  const msg = e instanceof Error ? e.message : String(e);
  if (/^HTTP \d{3}$/.test(msg)) return 'http';
  if (/fetch failed|ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENETUNREACH|socket hang up|network/i.test(msg)) return 'network';
  return 'unknown';
}

/** Strict finite-number coercion: anything else is ABSENT data, never a default. */
function finiteNumberOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

// One table of per-feed freshness windows, shared by getStreamHealth() and
// getStreamData() so the served snapshot and /health can never disagree.
const FRESH_WINDOWS_MS = {
  kp: 10 * 60_000,
  xray: 10 * 60_000,
  solarWind: 10 * 60_000,
  f107: 2 * 3600_000,
  tles: 6 * 3600_000,
  satnogs: 6 * 3600_000,
  iss: 60_000,
  n2yo: 6 * 3600_000,
} as const;

// Fleet NORAD IDs — real satellites tracked via CelesTrak
const FLEET_TLE_GROUPS = [
  { key: 'iss', name: 'ISS (ZARYA)', url: 'https://celestrak.org/NORAD/elements/gp.php?CATNR=25544&FORMAT=TLE' },
  { key: 'sentinel2a', name: 'SENTINEL-2A', url: 'https://celestrak.org/NORAD/elements/gp.php?CATNR=40697&FORMAT=TLE' },
  { key: 'landsat8', name: 'LANDSAT 8', url: 'https://celestrak.org/NORAD/elements/gp.php?CATNR=39084&FORMAT=TLE' },
  { key: 'terra', name: 'TERRA', url: 'https://celestrak.org/NORAD/elements/gp.php?CATNR=25994&FORMAT=TLE' },
  { key: 'resourcesat2', name: 'RESOURCESAT-2', url: 'https://celestrak.org/NORAD/elements/gp.php?CATNR=35943&FORMAT=TLE' },
  { key: 'cartosat2', name: 'CARTOSAT-2', url: 'https://celestrak.org/NORAD/elements/gp.php?CATNR=37486&FORMAT=TLE' },
];

// The allowed-NORAD set for the merge, derived from FLEET_TLE_GROUPS — the
// SAME const that drives the poll loop, so a group added to the fleet is
// automatically allowed and no second list can drift out of sync. The NORAD
// id is the CATNR query parameter each group URL already carries.
const FLEET_NORAD_IDS = new Set(
  FLEET_TLE_GROUPS.map((g) => g.url.match(/CATNR=(\d+)/)?.[1]).filter((n): n is string => n !== undefined),
);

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
    // K6R-25: parseKpRows applies the SAME toKpNumber gate as the
    // /api/spaceweather route (0..9, finite, non-empty) and DROPS rows that
    // fail it. The old inline rule defaulted every unparseable cell to 0 and
    // admitted values like 42, so a malformed upstream payload reached the
    // console as a plausible-looking reading.
    const raw = await fetchJson<unknown>(EXTERNAL.kp);
    const rows = parseKpRows(raw);
    if (rows.length > 0) {
      cache.kp = { data: rows, ts: Date.now(), lastError: null };
      log.info(`[stream] Kp updated: latest ${parseKpLatest(raw) ?? rows[rows.length - 1].kp}`);
    }
  } catch (e) {
    cache.kp.lastError = classifyStreamError(e);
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
      // NEW-XRAY-1: the old expression ended in `?? 1e-7`, and 1e-7 is EXACTLY
      // the classifyXray B-class boundary — so a row whose flux was missing or
      // non-numeric was cached as a real "quiet B" measurement that no downstream
      // consumer could distinguish from a true reading. Over slice(-360) a single
      // malformed response fabricated up to 360 such samples.
      // Same defect class as K6R-26 (pollF107, below) and K6R-23 (parseXrayLatest
      // in spaceWeatherParser.ts): unusable samples are DROPPED rather than
      // defaulted, and an emptied window leaves the previous cache untouched
      // instead of being filled with invented flux.
      const rows = raw
        .slice(-360)
        .map((r) => ({
          flux: finiteNumberOrNull(typeof r.flux === 'number' ? r.flux : r.observed_flux),
          timestamp: r.time_tag,
        }))
        .filter((r): r is { flux: number; timestamp: string | undefined } => r.flux !== null)
        .map((r) => ({
          fluxClass: classifyXray(r.flux),
          fluxMagnitude: r.flux,
          timestamp: r.timestamp || new Date().toISOString(),
        }));
      if (rows.length > 0) {
        cache.xray = { data: rows, ts: Date.now(), lastError: null };
        log.info(`[stream] Xray updated: latest ${rows[rows.length - 1]?.fluxClass}-class`);
      }
    }
  } catch (e) {
    cache.xray.lastError = classifyStreamError(e);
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
    cache.solarWind.lastError = classifyStreamError(e);
    log.warn({ err: e }, '[stream] SolarWind poll failed');
  }
}

async function pollF107(): Promise<void> {
  try {
    const raw = await fetchJson<Array<{ time_tag?: string; flux?: number; observed_flux?: number }>>(EXTERNAL.f107);
    if (Array.isArray(raw) && raw.length > 0) {
      // K6R-26: this substituted 142.5 sfu (a plausible quiet-day F10.7) whenever
      // neither `flux` nor `observed_flux` was a number, so an unparseable or
      // "n/a" upstream cell reached the console indistinguishable from a real
      // measurement. Unusable samples are now DROPPED; if that empties the window
      // the previous cache is left untouched rather than filled with invented flux.
      const rows = raw
        .slice(-90)
        .map(r => ({
          flux: finiteNumberOrNull(typeof r.flux === 'number' ? r.flux : r.observed_flux),
          timestamp: r.time_tag,
        }))
        .filter((r): r is { flux: number; timestamp: string | undefined } => r.flux !== null)
        .map(r => ({ flux: r.flux, timestamp: r.timestamp || new Date().toISOString() }));
      if (rows.length > 0) {
        cache.f107 = { data: rows, ts: Date.now(), lastError: null };
        log.info(`[stream] F10.7 updated: latest ${rows[rows.length - 1]?.flux} sfu`);
      }
    }
  } catch (e) {
    cache.f107.lastError = classifyStreamError(e);
    log.warn({ err: e }, '[stream] F10.7 poll failed');
  }
}

async function pollTles(): Promise<void> {
  const results: { name: string; line1: string; line2: string; noradId: string; fetchedAt: string }[] = [];
  let firstError: unknown = null;
  // Failure accounting is per GROUP, not a TLE count. The old
  // `failed = FLEET_TLE_GROUPS.length - results.length` was wrong in both
  // directions: a group can legitimately answer with MORE than one TLE (the
  // triple loop below), which deflated `failed` below zero and hid real HTTP
  // failures as a healthy round; and a fetch that succeeds with an EMPTY body
  // never throws, so an all-empty round reached the total-failure branch with
  // firstError === null and served classifyStreamError(null) = 'unknown' — a
  // fabricated kind for a round in which no fetch failed.
  let failedGroups = 0;
  let emptyGroups = 0;
  for (const sat of FLEET_TLE_GROUPS) {
    try {
      const text = await fetchText(sat.url, 6000);
      const groupTles: typeof results = [];
      if (text) {
        const lines = text.split('\n').map(l => l.replace(/\r/g, '')).filter(l => l.trim().length > 0);
        // CelesTrak TLE format: triplets of name, line1 (starts '1 '), line2 (starts '2 ')
        for (let i = 0; i + 2 < lines.length + 1; i += 3) {
          const line1 = lines[i + 1];
          const line2 = lines[i + 2];
          if (line1?.startsWith('1 ') && line2?.startsWith('2 ')) {
            groupTles.push({
              name: lines[i].trim() || sat.name,
              line1: line1.trim(),
              line2: line2.trim(),
              noradId: line1.substring(2, 7).trim(),
              fetchedAt: new Date().toISOString(),
            });
          }
        }
      }
      // Upstream answered (HTTP 200) but yielded zero usable TLEs — a
      // parse-family signal, the same bucket pollSatnogsTle uses.
      if (groupTles.length === 0) emptyGroups += 1;
      results.push(...groupTles);
    } catch (e) {
      if (firstError === null) firstError = e;
      failedGroups += 1;
      log.warn({ err: e, sat: sat.name }, '[stream] TLE fetch failed');
    }
  }
  const errorKind = failedGroups > 0
    ? classifyStreamError(firstError)
    : (emptyGroups > 0 ? 'parse' : null);
  if (results.length > 0) {
    // Backlog-7: a partial round must MERGE with the previous cache instead
    // of replacing it — satellites that failed this round keep their last
    // known-good TLE (keyed by noradId), so a transient outage cannot drop
    // the rest of the fleet from the mission console. A fully successful
    // round clears the error like every sibling poller.
    const merged = new Map(results.map((r) => [r.noradId, r]));
    const droppedIds: string[] = [];
    for (const prev of cache.tles.data ?? []) {
      // FLEET-DRIFT: a cache entry whose NORAD id no longer exists in ANY
      // upstream body (decommissioned satellite, CelesTrak id change, or a
      // spoofed upstream) must not survive the merge — the merge exists to
      // ride out a FAILED group, not to resurrect ids the fleet never polled.
      // Without this guard every cached id is permanent: the first poll seeds
      // it, and it can never be evicted because the merge only ADDS. The filter
      // applies ONLY to these cache re-adoptions, never to the freshly-parsed
      // `results` above: a group can legitimately answer with more than one TLE
      // (debris children), and those live child objects must not be dropped.
      if (FLEET_NORAD_IDS.has(prev.noradId) && !merged.has(prev.noradId)) {
        merged.set(prev.noradId, prev);
      } else if (!merged.has(prev.noradId)) {
        droppedIds.push(prev.noradId);
      }
    }
    if (droppedIds.length > 0) {
      log.warn(`[stream] TLE merge: dropped ${droppedIds.length} cached satellite(s) absent from every FLEET_TLE_GROUPS upstream: ${droppedIds.join(', ')}`);
    }
    cache.tles = {
      data: Array.from(merged.values()),
      ts: Date.now(),
      lastError: errorKind,
    };
    log.info(`[stream] TLEs updated: ${results.length} satellites${errorKind ? ` (${errorKind})` : ''}`);
  } else if (errorKind !== null) {
    // A totally failed round: record the error like every sibling poller
    // (pollKp/pollXray/pollF107 all set lastError in their catch), keeping
    // the previous data. Without this, /api/streams/health reports
    // tles.error: null on a dead feed.
    cache.tles.lastError = errorKind;
  }
}

/** Parse one candidate TLE triple. Returns null when the lines are not a
 *  valid NORAD pair — unusable samples are DROPPED, never defaulted. */
function toTleEntry(name: unknown, line1: unknown, line2: unknown): TleEntry | null {
  if (typeof line1 !== 'string' || typeof line2 !== 'string') return null;
  const l1 = line1.trim();
  const l2 = line2.trim();
  if (!l1.startsWith('1 ') || !l2.startsWith('2 ')) return null;
  const label = typeof name === 'string' && name.trim().length > 0 ? name.trim() : 'UNKNOWN';
  return {
    name: label,
    line1: l1,
    line2: l2,
    noradId: l1.substring(2, 7).trim(),
    fetchedAt: new Date().toISOString(),
  };
}

async function pollSatnogsTle(): Promise<void> {
  try {
    // SatNOGS DB is paginated ({results:[...]}) but a bare array is accepted
    // so a proxy that unwraps the envelope keeps working.
    const raw = await fetchJson<{ results?: unknown } | unknown[]>(EXTERNAL.satnogsTle, 8000);
    const list: unknown[] = Array.isArray(raw)
      ? raw
      : (raw && typeof raw === 'object' && Array.isArray((raw as { results?: unknown }).results)
        ? ((raw as { results: unknown[] }).results)
        : []);
    const results: TleEntry[] = [];
    for (const item of list) {
      if (results.length >= 500) break; // bound memory: mirror, not archive
      if (item && typeof item === 'object') {
        const r = item as Record<string, unknown>;
        const entry = toTleEntry(
          r.tle0 ?? r.name ?? r.satellite ?? r.norad_name,
          r.tle1 ?? r.line1 ?? r.tle_line1,
          r.tle2 ?? r.line2 ?? r.tle_line2,
        );
        if (entry) results.push(entry);
      }
    }
    if (results.length > 0) {
      cache.satnogs = { data: results, ts: Date.now(), lastError: null };
      log.info(`[stream] SatNOGS TLEs updated: ${results.length} entries`);
    } else {
      cache.satnogs.lastError = 'parse';
    }
  } catch (e) {
    cache.satnogs.lastError = classifyStreamError(e);
    log.warn({ err: e }, '[stream] SatNOGS TLE poll failed');
  }
}

async function pollIssPosition(): Promise<void> {
  try {
    const raw = await fetchJson<{
      latitude?: unknown; longitude?: unknown; altitude?: unknown;
      velocity?: unknown; timestamp?: unknown;
    }>(EXTERNAL.issPosition, 8000);
    const lat = typeof raw?.latitude === 'number' && Number.isFinite(raw.latitude) ? raw.latitude : null;
    const lng = typeof raw?.longitude === 'number' && Number.isFinite(raw.longitude) ? raw.longitude : null;
    const alt = typeof raw?.altitude === 'number' && Number.isFinite(raw.altitude) ? raw.altitude : null;
    const vel = typeof raw?.velocity === 'number' && Number.isFinite(raw.velocity) ? raw.velocity : null;
    // Domain gate: a non-finite or out-of-range fix is ABSENT data, never a
    // defaulted (0,0) point that would render the ISS off Africa.
    if (lat === null || lng === null || alt === null || vel === null
      || lat < -90 || lat > 90 || lng < -180 || lng > 180 || alt <= 0) {
      cache.iss.lastError = 'parse';
      return;
    }
    const stamp = typeof raw?.timestamp === 'number' && Number.isFinite(raw.timestamp)
      ? new Date(raw.timestamp * 1000).toISOString()
      : new Date().toISOString();
    cache.iss = {
      data: {
        latitude: lat, longitude: lng, altitudeKm: alt, velocityKmS: vel,
        timestamp: stamp, fetchedAt: new Date().toISOString(),
      },
      ts: Date.now(),
      lastError: null,
    };
  } catch (e) {
    // Negative cache: retain the previous fix, record only the bounded kind.
    cache.iss.lastError = classifyStreamError(e);
    log.warn({ err: e }, '[stream] ISS position poll failed');
  }
}

async function pollN2yoTle(): Promise<void> {
  // Keyed source with an hourly transaction cap: absent key means skipped,
  // never failed — the cache stays null and health reports not-fresh.
  const apiKey = process.env.N2YO_API_KEY?.trim();
  if (!apiKey) return;
  try {
    // N2YO REST v1: the key is a QUERY PARAMETER. N2YO_ISS_TLE_URL has no
    // pre-existing query string, so the separator must be "?" — the old
    // `&apiKey=` put the key in the PATH, every request was keyless, and
    // the service 403'd the whole keyed feed.
    const sep = N2YO_ISS_TLE_URL.includes('?') ? '&' : '?';
    const raw = await fetchJson<{ tle?: unknown }>(`${N2YO_ISS_TLE_URL}${sep}apiKey=${encodeURIComponent(apiKey)}`, 8000);
    const tle = typeof raw?.tle === 'string' ? raw.tle : null;
    if (!tle) {
      cache.n2yo.lastError = 'parse';
      return;
    }
    const lines = tle.split('\n').map((l) => l.replace(/\r/g, '')).filter((l) => l.trim().length > 0);
    const line1 = lines.find((l) => l.trim().startsWith('1 '));
    const line2 = lines.find((l) => l.trim().startsWith('2 '));
    const entry = toTleEntry('ISS (ZARYA)', line1, line2);
    if (!entry) {
      cache.n2yo.lastError = 'parse';
      return;
    }
    cache.n2yo = { data: [entry], ts: Date.now(), lastError: null };
    log.info('[stream] N2YO TLE updated: ISS');
  } catch (e) {
    cache.n2yo.lastError = classifyStreamError(e);
    log.warn({ err: e }, '[stream] N2YO TLE poll failed');
  }
}

export function startStreamPolling(): void {
  // Honor offline/test configuration before scheduling any network work.
  if (process.env.DISABLE_STREAMS === '1') return;
  // Initial poll
  pollKp(); pollXray(); pollSolarWind(); pollF107(); pollTles();
  pollSatnogsTle(); pollIssPosition(); pollN2yoTle();

  // Cadences: NOAA updates ~1-5 min; TLEs 2x daily but poll 2h for freshness;
  // ISS position moves ~7.6 km/s so mirror at 15 s with a 60 s fresh window.
  // K6R-29: unref-ed like every interval in server.ts. Without this the five
  // pollers are the only live handles holding the event loop open, so a script
  // or test that imports this module can never exit on its own.
  setInterval(pollKp, 60_000).unref();
  setInterval(pollXray, 60_000).unref();
  setInterval(pollSolarWind, 60_000).unref();
  setInterval(pollF107, 30 * 60_000).unref();
  setInterval(pollTles, 2 * 3600_000).unref();
  setInterval(pollSatnogsTle, 2 * 3600_000).unref();
  setInterval(pollIssPosition, 15_000).unref();
  setInterval(pollN2yoTle, 2 * 3600_000).unref();
}

/**
 * Attach a feed own freshness verdict to a snapshot body.
 *
 * K6R-27: getStreamData() returned whatever was cached with no age at all, so a feed
 * that had been failing for an hour was indistinguishable from a live one. The window
 * table is shared with getStreamHealth() so the served snapshot and
 * /api/streams/health can never disagree about what is fresh.
 */
// W59/ISS-12: `body` is generic rather than `Record<string, unknown>` so the
// payload type SURVIVES the spread. It was `Record<string, unknown>`, which
// widened every field to `unknown` and made the return type
// `Record<string, unknown> & {ageMs, stale}` — so `streams.kp.latest.kp` did
// not type-check for consumers, and server.ts had to cast. The runtime
// behaviour is unchanged: the object is still `{...body, ageMs, stale}`.
function withFreshness<K extends keyof typeof FRESH_WINDOWS_MS, B extends object>(
  key: K,
  body: B,
): B & { ageMs: number; stale: boolean } {
  const ageMs = Math.max(0, Date.now() - cache[key].ts);
  return { ...body, ageMs, stale: ageMs >= FRESH_WINDOWS_MS[key] };
}

// W59/ISS-12: the explicit return type is load-bearing, not decoration.
// `withFreshness` is generic, so without an annotation the ternary's inferred
// type widened to `{}` at the call site in server.ts and `streams.kp.latest.kp`
// stopped type-checking. Naming the shape here makes the contract explicit for
// every consumer — server.ts reads kp/xray, the web client reads solarWind/f107.
export interface StreamData {
  kp: { latest: { kp: number; timestamp: string }; history: Array<{ kp: number; timestamp: string }>; fetchedAt: string; ageMs: number; stale: boolean } | null;
  xray: { latest: { fluxClass: string; fluxMagnitude: number; timestamp: string }; history: Array<{ fluxClass: string; fluxMagnitude: number; timestamp: string }>; fetchedAt: string; ageMs: number; stale: boolean } | null;
  solarWind: { latest: { density: number | null; speed: number | null; temperature: number | null; timestamp: string }; history: unknown[]; fetchedAt: string; ageMs: number; stale: boolean } | null;
  f107: { latest: { flux: number; timestamp: string }; history: unknown[]; fetchedAt: string; ageMs: number; stale: boolean } | null;
  tles: { satellites: TleEntry[]; fetchedAt: string; ageMs: number; stale: boolean } | null;
  satnogs: { satellites: TleEntry[]; fetchedAt: string; ageMs: number; stale: boolean } | null;
  iss: { latest: IssPosition; fetchedAt: string; ageMs: number; stale: boolean } | null;
  n2yo: { satellites: TleEntry[]; fetchedAt: string; ageMs: number; stale: boolean } | null;
}

export function getStreamData(): StreamData {
  return {
    kp: cache.kp.data ? withFreshness('kp', { latest: cache.kp.data[cache.kp.data.length - 1], history: cache.kp.data.slice(-48), fetchedAt: new Date(cache.kp.ts).toISOString() }) : null,
    xray: cache.xray.data ? withFreshness('xray', { latest: cache.xray.data[cache.xray.data.length - 1], history: cache.xray.data.slice(-180), fetchedAt: new Date(cache.xray.ts).toISOString() }) : null,
    solarWind: cache.solarWind.data ? withFreshness('solarWind', { latest: cache.solarWind.data[cache.solarWind.data.length - 1], history: cache.solarWind.data.slice(-60), fetchedAt: new Date(cache.solarWind.ts).toISOString() }) : null,
    f107: cache.f107.data ? withFreshness('f107', { latest: cache.f107.data[cache.f107.data.length - 1], history: cache.f107.data.slice(-30), fetchedAt: new Date(cache.f107.ts).toISOString() }) : null,
    tles: cache.tles.data ? withFreshness('tles', { satellites: cache.tles.data, fetchedAt: new Date(cache.tles.ts).toISOString() }) : null,
    satnogs: cache.satnogs.data ? withFreshness('satnogs', { satellites: cache.satnogs.data, fetchedAt: new Date(cache.satnogs.ts).toISOString() }) : null,
    iss: cache.iss.data ? withFreshness('iss', { latest: cache.iss.data, fetchedAt: new Date(cache.iss.ts).toISOString() }) : null,
    n2yo: cache.n2yo.data ? withFreshness('n2yo', { satellites: cache.n2yo.data, fetchedAt: new Date(cache.n2yo.ts).toISOString() }) : null,
  };
}

export function getStreamHealth() {
  const now = Date.now();
  const fresh = (ts: number, key: keyof typeof FRESH_WINDOWS_MS) => (now - ts) < FRESH_WINDOWS_MS[key];
  const h = {
    kp: { fresh: fresh(cache.kp.ts, 'kp'), error: cache.kp.lastError },
    xray: { fresh: fresh(cache.xray.ts, 'xray'), error: cache.xray.lastError },
    solarWind: { fresh: fresh(cache.solarWind.ts, 'solarWind'), error: cache.solarWind.lastError },
    f107: { fresh: fresh(cache.f107.ts, 'f107'), error: cache.f107.lastError },
    tles: { fresh: fresh(cache.tles.ts, 'tles'), error: cache.tles.lastError },
    satnogs: { fresh: fresh(cache.satnogs.ts, 'satnogs'), error: cache.satnogs.lastError },
    iss: { fresh: fresh(cache.iss.ts, 'iss'), error: cache.iss.lastError },
    n2yo: { fresh: fresh(cache.n2yo.ts, 'n2yo'), error: cache.n2yo.lastError },
  };
  // P-08 fix: precompute anyFresh once per call. Object.values is cheap
  // but on a hot path the per-call allocation added up.
  let anyFresh = false;
  for (const k in h) { if (h[k as keyof typeof h].fresh) { anyFresh = true; break; } }
  return Object.assign(h, { anyFresh });
}
