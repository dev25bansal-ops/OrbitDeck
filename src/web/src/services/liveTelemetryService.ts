import { SatelliteState, SpacecraftModel } from '../types/satellite';

export interface RealStreamStatus {
  source: string;
  isOnline: boolean;
  lastUpdated: string;
  bytesReceived: number;
  activeFeedName: string;
}

interface OpssatFrame {
  channel: string;
  timestamp: string;
  value: number;
  label?: string;
  anomaly: number;
  segment: string;
  train: string;
}

interface TelemanomChannel {
  chan_id: string;
  spacecraft: string;
  anomaly_sequences: [number, number][];
  class: string[];
  num_values: number;
}

/** One validated sub-satellite fix — the shape physicsEngine writes into the twin. */
export interface LiveSatelliteFrame {
  lat: number;
  lng: number;
  altKm: number;
  velKmS: number;
}

const API_BASE = '/api/telemetry';

/**
 * D-51: a deadline for every public-internet fetch in this module. `/api/streams/live`
 * already carried one (8 s) while NOAA and wheretheiss.at did not, so a hung
 * upstream left the request open indefinitely and the 30 s poller queued behind
 * it. Local proxy calls are excluded: the server owns its own upstream backoff
 * and negative cache (see the /api/spaceweather failure path in server.ts).
 */
const UPSTREAM_TIMEOUT_MS = 8_000;

// ─── D-09 sibling site: validate untrusted upstream JSON at the boundary ─────
// physicsEngine.pollLiveExternalFeeds() writes these returns straight into the
// twin — `kpIndex` / `solarXrayMagnitude`, and `latitudeDeg` / `longitudeDeg`
// behind a gate that is only `liveCoords !== null` plus
// `Math.abs(altKm - modelAlt) < 150`. The twin is not owned here, so this file
// owns the assumption those callers make: non-null means every field is usable.
// Absence-only guards leaked two ways, both live in this file:
//   * `typeof x === 'number'` and `!Number.isNaN(x)` both accept Infinity, and
//     `1e400` is valid JSON that decodes to Infinity (the parser never throws),
//     so `{"latitude":1e400}` used to read back as a clean fix.
//   * unchecked fields were poisoned by this file's own arithmetic:
//     `(undefined + 360) % 360` → NaN, `'abc' / 3600` → NaN, and a flux-less row
//     `?? 1e-7` → a quiet-sun reading that never happened.
// Fail closed to the documented "no data" value, naming only the offending
// fields — an upstream body can echo tokens, so values are never logged.

/** Degrees north — the only latitude the twin can render. */
const LATITUDE_LIMIT_DEG = { min: -90, max: 90 } as const;
// Upstream (wheretheiss.at) publishes -180..180; the twin stores the 0..360 form
// normaliseLongitudeDeg() produces. Accept the union; reject what is neither.
const LONGITUDE_LIMIT_DEG = { min: -180, max: 360 } as const;
/** Planetary K index domain — see types/satellite.ts: `kpIndex: number; // 0 to 9`. */
const PLANETARY_KP_LIMITS = { min: 0, max: 9 } as const;

/** A JSON number that survives arithmetic: a real number, finite, so not NaN. */
const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A magnitude (altitude, orbital speed, flux): finite and strictly above zero. */
const isPositiveFiniteNumber = (v: unknown): v is number => isFiniteNumber(v) && v > 0;

/**
 * A finite number inside `limits`, read from a parsed JSON value. No coercion:
 * `'41.2'`, `[41.2]` and `{ km: 420 }` are rejections, not numbers in disguise.
 * null means "unusable" — callers throw the whole frame away so a
 * partially-populated object can never leave this module.
 */
function boundedFinite(value: unknown, limits: { min: number; max: number }): number | null {
  if (!isFiniteNumber(value)) return null;
  return value >= limits.min && value <= limits.max ? value : null;
}

function readBoundedNumber(
  source: Record<string, unknown>,
  key: string,
  limits: { min: number; max: number },
): number | null {
  return boundedFinite(source[key], limits);
}

function readPositiveNumber(source: Record<string, unknown>, key: string): number | null {
  const raw = source[key];
  return isPositiveFiniteNumber(raw) ? raw : null;
}

/**
 * GOES X-ray flux in W/m² — positive and finite, but tolerant of the numeric
 * string form SWPC mirrors serve, as Kp is. That tolerance is what made the
 * field dangerous: `parseFloat('abc')` is NaN and `parseFloat('1e999')` is
 * Infinity, so parseFloat cannot be the whole check.
 */
function readFluxWatts(source: Record<string, unknown>, key: string): number | null {
  const raw = source[key];
  const parsed = typeof raw === 'string' ? parseFloat(raw) : raw;
  return isPositiveFiniteNumber(parsed) ? parsed : null;
}

/** Kp, string-tolerant like readFluxWatts and gated on the same 0..9 domain. */
function readKpValue(raw: unknown): number | null {
  return boundedFinite(typeof raw === 'string' ? parseFloat(raw) : raw, PLANETARY_KP_LIMITS);
}

/**
 * D-52: a channel reading. The readers used `parseFloat(String(v)) || 0`, which
 * turns a non-numeric field into a plausible ZERO — the one value a real sensor
 * also produces, so a dead channel looked like a healthy one reading nil.
 * Numeric strings are still accepted (these upstreams serve them), but via
 * `Number`, not `parseFloat`: `parseFloat('41.2deg')` yields 41.2 and
 * `parseFloat('')` yields NaN while `Number('')` is 0 — so blanks are excluded
 * explicitly. Anything not finite is no data, and each caller's own documented
 * no-data shape decides what that means.
 */
function readChannelValue(raw: unknown): number | null {
  const parsed = typeof raw === 'string' ? (raw.trim() === '' ? Number.NaN : Number(raw)) : raw;
  return isFiniteNumber(parsed) ? parsed : null;
}

/**
 * Validate one sub-satellite fix. `frame` is non-null only when every field the
 * twin consumes is a finite, in-domain number (so the caller's `!== null` check
 * keeps meaning "usable numbers"); `rejectedFields` names what was wrong.
 */
function parseLiveSatelliteFrame(data: unknown): { frame: LiveSatelliteFrame | null; rejectedFields: string[] } {
  // `{}`, `null` and an array body carry no fields at all. Rejecting the shape
  // here is what stops absent values from becoming NaN in the arithmetic below.
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    return { frame: null, rejectedFields: ['payload'] };
  }
  const src = data as Record<string, unknown>;
  const lat = readBoundedNumber(src, 'latitude', LATITUDE_LIMIT_DEG);
  const rawLng = readBoundedNumber(src, 'longitude', LONGITUDE_LIMIT_DEG);
  // A non-positive altitude is not an orbit, and `altKm` is the value the
  // caller's LEO window check trusts before it writes lat/lng into the twin.
  const altKm = readPositiveNumber(src, 'altitude');
  const velKmH = readPositiveNumber(src, 'velocity');
  if (lat === null || rawLng === null || altKm === null || velKmH === null) {
    const rejectedFields: string[] = [];
    if (lat === null) rejectedFields.push('latitude');
    if (rawLng === null) rejectedFields.push('longitude');
    if (altKm === null) rejectedFields.push('altitude');
    if (velKmH === null) rejectedFields.push('velocity');
    return { frame: null, rejectedFields };
  }
  return {
    frame: {
      lat,
      lng: normaliseLongitudeDeg(rawLng),
      altKm,
      velKmS: velKmH / 3600, // km/h → km/s
    },
    rejectedFields: [],
  };
}

/** The 0..360 form the twin stores; identity for a value already normalised. */
function normaliseLongitudeDeg(lng: number): number {
  return (lng + 360) % 360;
}

// B-08: Pure Kp parsing helper — exported for unit tests. NOAA SWPC has served
// the planetary-K-index response in TWO different shapes over the years:
//   1. String-tuple form: [["time_tag","Kp","a_running",...],["2026-08-27 12:00","2","12",...]]
//      — the historical SWPC JSON format.
//   2. Object form:        [{Kp: 2, time_tag: "2026-08-27 12:00", a_running: "12", ...}]
//      — some mirrors and the new SWPC API surface return this shape.
// This helper accepts both and returns the most recent Kp value as a number,
// or `null` when the shape is unrecognised / contains no numeric Kp.
export function parseKpFromNoaa(data: unknown): number | null {
  if (!Array.isArray(data) || data.length < 2) return null;
  const headerRow = data[0];
  const latest = data[data.length - 1] as unknown;
  // Form 1: string-tuple — every row is an array of strings
  if (Array.isArray(latest) && Array.isArray(headerRow)) {
    const headerIdx = (headerRow as unknown[]).findIndex(
      (h) => typeof h === 'string' && h.toLowerCase() === 'kp',
    );
    const colIdx = headerIdx >= 0 ? headerIdx : 1; // default to index 1 (legacy NOAA order)
    return readKpValue((latest as unknown[])[colIdx]);
  }
  // Form 2: object — rows are {Kp, time_tag, a_running, ...}
  if (latest && typeof latest === 'object') {
    const obj = latest as Record<string, unknown>;
    if ('Kp' in obj || 'kp' in obj) {
      return readKpValue('Kp' in obj ? obj.Kp : obj.kp);
    }
    return null;
  }
  return null;
}

class LiveTelemetryService {
  private lastKpFetch = 0;
  private lastXrayFetch = 0;
  private lastOrbitFetch = 0;
  private opssatFrameIndex = 0;
  private opssatChannelCache: string[] = [];
  private telemanomSummaryCache: { channels: string[]; spacecrafts: string[]; totalAnomalySequences: number } | null = null;
  private opssatRowsCache: OpssatFrame[] = [];
  private opssatCacheOffset = 0;
  private opssatCacheTotal = 0;
  private esaAdbChannels: string[] = [];
  private esaAdbChannelIdx = 0;
  private esaAdbRowOffset = 0;
  private cachedKpValue: number | null = null;
  private cachedKpVersion = 0;
  private cachedXrayValue: { fluxClass: 'A' | 'B' | 'C' | 'M' | 'X'; fluxMagnitude: number } | null = null;
  private cachedXrayVersion = 0;
  // A-05: per-cache version counters so React consumers can detect changes
  // and re-render. Each successful cache write bumps the version. The combined
  // top-level version (returned by getCachedData) is the sum of all per-cache
  // versions — cheap O(1) check for "anything changed".
  private cachedAggregateVersion = 0;

  // Sync accessor for cached X-ray flux (Report 2: solar panel glow)
  public getCachedXray(): { fluxClass: 'A' | 'B' | 'C' | 'M' | 'X'; fluxMagnitude: number } | null {
    return this.cachedXrayValue;
  }

  // Sync accessor for the last successfully-fetched Kp value.
  // Report 1 (Kp -> Aurora tint) needs this to avoid an extra fetch every 2s.
  public getCachedKp(): number | null {
    return this.cachedKpValue;
  }

  /**
   * A-05: Single cache snapshot accessor. Returns every cached value alongside
   * a top-level `version` counter (sum of per-cache versions) so React consumers
   * can do `prev.version !== next.version` to detect changes. Existing callers
   * (getCachedKp / getCachedXray) are unchanged — they just keep returning the
   * underlying value without the version field.
   */
  public getCachedData(): {
    kp: { value: number | null; version: number };
    xray: { value: { fluxClass: 'A' | 'B' | 'C' | 'M' | 'X'; fluxMagnitude: number } | null; version: number };
    solarWind: { value: null; version: number };
    f107: { value: null; version: number };
    tles: { value: null; version: number };
    version: number;
  } {
    return {
      kp: { value: this.cachedKpValue, version: this.cachedKpVersion },
      xray: { value: this.cachedXrayValue, version: this.cachedXrayVersion },
      // solarWind / f107 / tles are not cached on the client today — fetchLiveStreams
      // proxies the backend's cached payload. Their `version` keys are exposed so
      // the consumer shape is stable; they remain at 0 until those caches move
      // client-side (tracked separately).
      solarWind: { value: null, version: 0 },
      f107: { value: null, version: 0 },
      tles: { value: null, version: 0 },
      version: this.cachedAggregateVersion,
    };
  }

  // 1. Fetch Real-Time Planetary Kp Index from NOAA Space Weather Prediction Center (SWPC)
  public async fetchRealKpIndex(): Promise<number | null> {
    try {
      const now = Date.now();
      // C-2/M-7 fix: return cached value during rate-limit window instead of null (prevents physicsEngine stale)
      if (now - this.lastKpFetch < 30000) return this.cachedKpValue;
      this.lastKpFetch = now;

      const res = await fetch('https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json', { signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
      if (!res.ok) return this.cachedKpValue;
      const data = await res.json();
      // B-08: dispatch to a pure helper so both NOAA shapes (string-tuple and
      // object form) are handled. If NOAA ever flips back to the legacy tuple
      // shape, this still parses correctly.
      const parsed = parseKpFromNoaa(data);
      if (parsed !== null) {
        this.cachedKpValue = parsed;
        // A-05: bump version on every successful cache write
        this.cachedKpVersion++;
        this.cachedAggregateVersion++;
        return this.cachedKpValue;
      }
    } catch {
      // Fallback gracefully — NOAA rate limited or offline
    }
    return this.cachedKpValue;
  }

  // 2. Fetch Real-Time Solar X-Ray Flux from NOAA GOES-18 Primary Satellite Stream
  public async fetchRealXrayFlux(): Promise<{ fluxClass: 'A' | 'B' | 'C' | 'M' | 'X'; fluxMagnitude: number } | null> {
    try {
      const now = Date.now();
      // C-2/M-7 fix: return cached during rate-limit window (prevents 30s null storm)
      if (now - this.lastXrayFetch < 30000) return this.cachedXrayValue;
      this.lastXrayFetch = now;

      const res = await fetch('https://services.swpc.noaa.gov/json/goes/primary/xrays-6-hour.json', { signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
      if (!res.ok) return this.cachedXrayValue;
      const data = await res.json();
      if (Array.isArray(data) && data.length > 0) {
        const latest: unknown = data[data.length - 1];
        // A row that is not an object (a bare string from an HTML error page
        // served as JSON, a nested array) has no flux key, and the old
        // `?? 1e-7` tail converted that absence into a reading the spacecraft
        // never had. Reject the row; keep serving the last real cache.
        if (latest === null || typeof latest !== 'object' || Array.isArray(latest)) {
          return this.cachedXrayValue;
        }
        const row = latest as Record<string, unknown>;
        // Upstream serves flux as a number or a numeric string; either way it has
        // to end up a positive finite number before it may classify. The old
        // `(raw as number)` cast accepted NaN, Infinity and `{}` alike.
        const val = readFluxWatts(row, 'flux') ?? readFluxWatts(row, 'observed_flux');
        if (val === null) return this.cachedXrayValue;
        let fluxClass: 'A' | 'B' | 'C' | 'M' | 'X' = 'B';
        if (val >= 1e-4) fluxClass = 'X';
        else if (val >= 1e-5) fluxClass = 'M';
        else if (val >= 1e-6) fluxClass = 'C';
        else if (val >= 1e-7) fluxClass = 'B';
        else fluxClass = 'A';
        this.cachedXrayValue = { fluxClass, fluxMagnitude: val };
        // A-05: bump version on every successful cache write
        this.cachedXrayVersion++;
        this.cachedAggregateVersion++;
        return this.cachedXrayValue;
      }
    } catch {
      // Fallback gracefully — SWPC rate limited
    }
    return this.cachedXrayValue;
  }

  // 3. Fetch Live Sub-Satellite Coordinates from Real-Time Orbit Tracker (ISS / LEO Proxy)
  public async fetchLiveSatelliteCoordinates(): Promise<LiveSatelliteFrame | null> {
    try {
      const now = Date.now();
      if (now - this.lastOrbitFetch < 4000) return null; // 4s cadence
      this.lastOrbitFetch = now;

      const res = await fetch('https://api.wheretheiss.at/v1/satellites/25544', { signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
      if (!res.ok) return null;
      // D-09 sibling: the only gate physicsEngine has on this value is
      // `liveCoords !== null`, so nothing unusable may come back from here.
      const { frame, rejectedFields } = parseLiveSatelliteFrame(await res.json());
      if (frame === null) {
        // Field names only — an upstream body can echo tokens or user data.
        console.warn(`[LiveTelemetry] ISS proxy frame rejected (unusable ${rejectedFields.join(', ')}) — keeping synthetic twin`);
        return null;
      }
      return frame;
    } catch {
      // Fallback gracefully — ISS proxy offline
    }
    return null;
  }

  // 4. Stream Next Real ESA OPS-SAT On-Orbit Telemetry Frame — from backend API (real 18.5MB CSV)
  public async getNextEsaTelemetryFrame(): Promise<{ channel: string; timestamp: string; value: number; isAnomaly: boolean }> {
    try {
      // Lazy-load channel list + first page of rows from backend
      if (this.opssatChannelCache.length === 0) {
        const channelsRes = await fetch(`${API_BASE}/opssat/channels`);
        if (channelsRes.ok) {
          const data = await channelsRes.json();
          this.opssatChannelCache = data.channels || [];
        }
      }
      if (this.opssatRowsCache.length === 0) {
        await this.refreshOpssatCache();
      }
      if (this.opssatRowsCache.length === 0) {
        return { channel: 'NODATA', timestamp: new Date().toISOString(), value: 0, isAnomaly: false };
      }
      const frame = this.opssatRowsCache[this.opssatFrameIndex % this.opssatRowsCache.length];
      this.opssatFrameIndex++;
      // Refresh cache when we've cycled through all rows
      if (this.opssatFrameIndex > 0 && this.opssatFrameIndex % this.opssatRowsCache.length === 0) {
        await this.refreshOpssatCache();
      }
      const value = readChannelValue(frame.value);
      if (value === null) {
        // Unusable is not zero: report the file's own no-data shape (the same
        // one an empty cache returns) instead of a fabricated nil reading.
        return { channel: 'NODATA', timestamp: new Date().toISOString(), value: 0, isAnomaly: false };
      }
      return {
        channel: frame.channel,
        timestamp: frame.timestamp,
        value,
        isAnomaly: Boolean(frame.anomaly),
      };
    } catch {
      return { channel: 'ERROR', timestamp: new Date().toISOString(), value: 0, isAnomaly: false };
    }
  }

  private async refreshOpssatCache(): Promise<void> {
    try {
      const res = await fetch(`${API_BASE}/opssat?offset=${this.opssatCacheOffset}&limit=200`);
      if (res.ok) {
        const data = await res.json();
        this.opssatRowsCache = data.rows || [];
        const returned = data.pagination?.returned ?? this.opssatRowsCache.length;
        const totalRows = data.pagination?.totalRows ?? 0;
        const reqOffset = data.pagination?.offset ?? this.opssatCacheOffset;
        // C-3 fix: advance offset by returned count, not by echoing same offset (was `offset || 0` → infinite same-page loop)
        // Previously: this.opssatCacheOffset = data.pagination?.offset || 0  → always 0 → same 200 rows forever
        const nextOffset = reqOffset + returned;
        this.opssatCacheOffset = totalRows > 0 && nextOffset >= totalRows ? 0 : nextOffset;
        this.opssatCacheTotal = totalRows;
      }
    } catch { /* keep stale cache */ }
  }

  // 5. Get Corpus Metadata — real backend dataset status
  public async getCorpusMetadata() {
    try {
      const [datasetsRes, summaryRes] = await Promise.allSettled([
        fetch(`${API_BASE}/datasets`),
        fetch(`${API_BASE}/nasa-telemanom/summary`),
      ]);
      const datasets = datasetsRes.status === 'fulfilled' && datasetsRes.value.ok
        ? await datasetsRes.value.json() : null;
      const summary = summaryRes.status === 'fulfilled' && summaryRes.value.ok
        ? await summaryRes.value.json() : null;
      return {
        esa: datasets?.opssat || null,
        nasa: summary || null,
        dataSourceNames: [
          'ESA OPS-SAT On-Orbit Telemetry (Zenodo DOI: 10.5281/zenodo.15108715) — CC-BY-4.0',
          'NASA JPL Telemanom Labeled Spacecraft Telemetry (SMAP / MSL) — Apache-2.0',
          'NOAA Space Weather Prediction Center (GOES-18 Primary X-Ray) — Public Domain',
          'Live NORAD Two-Line Element (TLE) LEO Orbit Tracker — CelesTrak',
        ],
      };
    } catch {
      return {
        esa: null, nasa: null,
        dataSourceNames: [
          'ESA OPS-SAT On-Orbit Telemetry (backend streaming)',
          'NASA JPL Telemanom (backend streaming)',
          'NOAA Space Weather Prediction Center',
          'Live LEO Orbit Coordinates',
        ],
      };
    }
  }

  // 6. Unified live stream data — all agency feeds via backend server-side polling
  public async fetchLiveStreams(): Promise<LiveStreamData | null> {
    try {
      // WEB-B21: bound the call with an 8 s timeout so a hung backend request
      // cannot pin the 5 s poll loop (paired with the in-flight guard in
      // telemetryStore.refreshTelemetrySnapshot). Timeout applies to this call only.
      const res = await fetch('/api/streams/live', { signal: AbortSignal.timeout(8000) });
      if (!res.ok) return null;
      return await res.json();
    } catch { return null; }
  }

  // 7. Real CelesTrak TLEs for fleet satellites
  public async fetchFleetTles(): Promise<FleetTle[] | null> {
    try {
      const res = await fetch('/api/streams/tles');
      if (!res.ok) return null;
      const data = await res.json();
      return data.satellites || null;
    } catch { return null; }
  }

  // 8. ESA-ADB Mission 1 — catalog of converted telemetry channels
  public async fetchEsaAdbCatalog(): Promise<EsaAdbCatalog | null> {
    try {
      const res = await fetch(`${API_BASE}/esaadb/catalog`);
      if (!res.ok) return null;
      return await res.json();
    } catch { return null; }
  }

  // 9. ESA-ADB channel frames — paginated real telemetry from converted pickle data
  public async fetchEsaAdbChannel(channel: string, offset = 0, limit = 100): Promise<EsaAdbPage | null> {
    try {
      const res = await fetch(`${API_BASE}/esaadb/${encodeURIComponent(channel)}?offset=${offset}&limit=${limit}`);
      if (!res.ok) return null;
      return await res.json();
    } catch { return null; }
  }

  // 10. ESA-ADB next frame stream — cycles through converted channels like OPSSAT
  public async getNextEsaAdbFrame(): Promise<{ channel: string; timestamp: string; value: number } | null> {
    try {
      if (this.esaAdbChannels.length === 0) {
        const catalog = await this.fetchEsaAdbCatalog();
        if (catalog?.channels) this.esaAdbChannels = catalog.channels.map(c => c.channel);
      }
      if (this.esaAdbChannels.length === 0) return null;
      const channel = this.esaAdbChannels[this.esaAdbChannelIdx % this.esaAdbChannels.length];
      const page = await this.fetchEsaAdbChannel(channel, this.esaAdbRowOffset, 1);
      if (!page || page.rows.length === 0) return null;
      this.esaAdbRowOffset += 1;
      // Jump to next channel after 200 rows of current
      if (this.esaAdbRowOffset % 200 === 0) {
        this.esaAdbChannelIdx += 1;
        this.esaAdbRowOffset = 0;
      }
      const row = page.rows[0];
      const value = readChannelValue(row.value);
      // This reader's documented no-data value is null (see its catch); a
      // non-numeric cell is exactly that, not a zero.
      if (value === null) return null;
      return {
        channel: page.channel,
        timestamp: String(row.time ?? row.timestamp ?? ''),
        value,
      };
    } catch { return null; }
  }

  // 11. ESA-ADB anomaly labels
  public async fetchEsaAdbLabels(): Promise<{ totalLabels: number; rows: { ID: string; Channel: string; StartTime: string; EndTime: string }[] } | null> {
    try {
      const res = await fetch(`${API_BASE}/esaadb-labels`);
      if (!res.ok) return null;
      return await res.json();
    } catch { return null; }
  }
}

export interface LiveStreamData {
  status: string;
  kp: { latest: { kp: number; timestamp: string }; history: { kp: number; timestamp: string }[]; fetchedAt: string } | null;
  xray: { latest: { fluxClass: string; fluxMagnitude: number; timestamp: string }; history: { fluxClass: string; fluxMagnitude: number; timestamp: string }[]; fetchedAt: string } | null;
  solarWind: { latest: { density: number | null; speed: number | null; temperature: number | null; timestamp: string }; history: unknown[]; fetchedAt: string } | null;
  f107: { latest: { flux: number; timestamp: string }; history: { flux: number; timestamp: string }[]; fetchedAt: string } | null;
  tles: { satellites: FleetTle[]; fetchedAt: string } | null;
}

export interface FleetTle {
  name: string;
  line1: string;
  line2: string;
  noradId: string;
  fetchedAt: string;
}

export interface EsaAdbCatalog {
  source: string;
  license: string;
  totalChannels: number;
  totalRows: number;
  channels: { channel: string; rows: number; columns: string[]; startTime: string | null; endTime: string | null }[];
}

export interface EsaAdbPage {
  source: string;
  license: string;
  channel: string;
  pagination: { offset: number; limit: number; returned: number; totalRows: number };
  headers: string[];
  rows: Record<string, string | number>[];
}

/** ENH-09: dataset presence probe result — cached after one boot-time fetch. */
export interface DatasetPresence {
  opssat: boolean;
  telemanom: boolean;
  esaadb: boolean;
  /** True when the probe itself ran (server answered — even if all datasets are absent). */
  probed: boolean;
  /** Human-readable absent reason when a dataset is missing, for pre-emptive UI. */
  reasons: { opssat?: string; telemanom?: string; esaadb?: string };
}

const DATASET_ABSENT_REASON =
  'Dataset not installed — see docs/installation.md §5, then run: python tools/convert_esaadb.py --download';

export const liveTelemetryService = new LiveTelemetryService();

// ─── ENH-09: boot-time dataset capability probe ────────────────────────────
// One fire-and-forget GET /api/telemetry/datasets; cached for the session so
// every modal renders its designed "not installed" state without re-fetching.
// A server that is DOWN is not the same as a dataset that is absent — the
// probe reports probed:false so callers can fall back to their existing
// generic error surface instead of a misleading install hint.
let presencePromise: Promise<DatasetPresence> | null = null;

export function probeDatasetPresence(): Promise<DatasetPresence> {
  if (!presencePromise) {
    presencePromise = (async (): Promise<DatasetPresence> => {
      const absent: DatasetPresence = {
        opssat: false, telemanom: false, esaadb: false, probed: false, reasons: {},
      };
      try {
        const res = await fetch('/api/telemetry/datasets');
        if (!res.ok) return absent; // server down / 5xx → probed stays false
        const data = (await res.json()) as {
          opssat?: { available?: boolean; totalRows?: number };
          telemanom?: { available?: boolean; totalRows?: number };
          esaAdb?: { available?: boolean; channels?: number };
        };
        absent.probed = true;
        // ENH-01 PERF-01 follow-up: totalRows now reports the REAL line counts
        // (0 only when the file is truly absent), so availability is the
        // primary signal with rows as a sanity backstop.
        absent.opssat = Boolean(data.opssat?.available) && (data.opssat?.totalRows ?? 0) > 0;
        absent.telemanom = Boolean(data.telemanom?.available) && (data.telemanom?.totalRows ?? 0) > 0;
        absent.esaadb = Boolean(data.esaAdb?.available) && (data.esaAdb?.channels ?? 0) > 0;
        if (!absent.opssat) absent.reasons.opssat = DATASET_ABSENT_REASON;
        if (!absent.telemanom) absent.reasons.telemanom = DATASET_ABSENT_REASON;
        if (!absent.esaadb) absent.reasons.esaadb = DATASET_ABSENT_REASON;
        return absent;
      } catch {
        return absent; // fetch threw → server unreachable → probed:false
      }
    })();
    presencePromise.catch(() => undefined); // never surface an unhandled rejection
  }
  return presencePromise;
}

/** ENH-09: test hook — clear the cached probe so a stubbed fetch can re-run it. */
export function __resetDatasetPresenceProbe(): void {
  presencePromise = null;
}
