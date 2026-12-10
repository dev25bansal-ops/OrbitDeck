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

/**
 * A-05b: how long a successfully-fetched Kp / X-ray value may still be served
 * once the upstream stops answering. Beyond this the accessor returns null so
 * the caller falls back to its synthetic/quiet path instead of rendering a
 * value that is hours old but looks live. The 30 s fetch cadence is unchanged.
 * NEW-CGD-1 / NEW-LTS-1 (the accessor contract, restated and now enforced by
 * code): this module has NO change-detection counter. getCachedData() and the
 * A-05 `cached*Version` fields were deleted after being verified to have zero
 * callers, and they must not come back. A `version` that moves only when a value
 * is WRITTEN is not a staleness signal: the expiry test is `Date.now()` against
 * `cached*SetAtMs`, so a value can go stale while every retained field and every
 * counter stays put — a consumer keying on `prev.version !== next.version`
 * concludes "nothing changed" and keeps painting the last live reading past this
 * TTL. Expiry therefore has exactly one observable per feed — getCachedKp() /
 * getCachedXray() returning null — produced by kpCacheIsFresh() /
 * xrayCacheIsFresh(), ONE GATE PER FIELD. Any aggregate snapshot added back must
 * read through those accessors, never the raw cache fields, and must carry
 * staleness per field: not one shared counter, and not a combined boolean, since
 * the old cachedValuesFresh() ANDed the two ages so one expired feed blanked the
 * healthy field too.
 * Residual hazard this file cannot close: physicsEngine.ts keeps its OWN
 * `cachedLiveKp` / `cachedLiveXray` (physicsEngine.ts:198-201, 735-738) and
 * writes them into state.spaceWeather on every tick with no age attached, so the
 * last value it captured keeps painting after this TTL. That belongs to the
 * consumer; it is not a reason to add a counter back here.
 */
const CACHED_VALUE_TTL_MS = 10 * 60_000;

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
  private opssatRowsCache: OpssatFrame[] = [];
  private opssatCacheOffset = 0;
  private opssatCacheTotal = 0;
  // A-05b mirror for the OPS-SAT row cache: the wall-clock instant the last
  // GOOD page landed. A failed refresh never re-stamps it, so after
  // CACHED_VALUE_TTL_MS the frozen rows can be told apart from a live walk —
  // see opssatCacheIsFresh(). (The Kp/X-ray pair above uses the same
  // shape: value written and setAtMs stamped together, on the success path
  // only.)
  private opssatCacheSetAtMs = 0;
  // A-05c: single-flight latch for the OPS-SAT page fetch. See refreshOpssatCache.
  private opssatRefreshInFlight: Promise<void> | null = null;
  /** W59: outage latch — set on the first failed refresh, cleared on the next
   *  SUCCESSFUL one, so a 500 ms poll loop reports an outage once instead of
   *  twice a second. See the catch in refreshOpssatCache. */
  private opssatRefreshWarned = false;
  /**
   * Per-method outage latches for the catch{return null} fallbacks.
   *
   * These fetches are polled (5–30 s cadence), so an unconditional warn from
   * each would emit ~a line per poll and bury the one that matters. One
   * console.warn per METHOD per outage (cleared on the next success), same
   * pattern as `opssatRefreshWarned`.
   */
  private issProxyWarned = false;
  private kpIndexWarned = false;
  private xrayFluxWarned = false;
  private liveStreamsWarned = false;
  private fleetTlesWarned = false;
  private esaAdbCatalogWarned = false;
  private esaAdbChannelWarned = false;
  private esaAdbFrameWarned = false;
  private esaAdbLabelsWarned = false;
  private esaAdbTaxonomyWarned = false;
  private esaAdbChannels: string[] = [];
  private esaAdbChannelIdx = 0;
  private esaAdbRowOffset = 0;
  private cachedKpValue: number | null = null;
  // A-05b: staleness gate. The cached Kp/X-ray values are written into
  // state.spaceWeather on every 10 Hz tick with no age attached, so an
  // indefinitely-retained value renders as a live reading long after the
  // upstream stopped answering. Record when the cache was written and refuse
  // to serve it past CACHED_VALUE_TTL_MS.
  private cachedKpSetAtMs = 0;
  private cachedXrayValue: { fluxClass: 'A' | 'B' | 'C' | 'M' | 'X'; fluxMagnitude: number } | null = null;
  private cachedXraySetAtMs = 0;

  /**
   * A-05b / NEW-LTS-1: the Kp feed's own staleness gate — true while the cached
   * Kp value is written AND still inside CACHED_VALUE_TTL_MS. One field, one
   * gate: see the contract on CACHED_VALUE_TTL_MS for why the freshness decision
   * is per field and why no combined or counter-based form is allowed.
   */
  private kpCacheIsFresh(): boolean {
    return this.cachedKpSetAtMs !== 0 && Date.now() - this.cachedKpSetAtMs < CACHED_VALUE_TTL_MS;
  }

  /** A-05b / NEW-LTS-1: the X-ray feed's own staleness gate — see kpCacheIsFresh(). */
  private xrayCacheIsFresh(): boolean {
    return this.cachedXraySetAtMs !== 0 && Date.now() - this.cachedXraySetAtMs < CACHED_VALUE_TTL_MS;
  }

  /**
   * A-05b mirror for the OPS-SAT row cache — PUBLIC, because the OPS-SAT row
   * cache (unlike Kp/X-ray) is still SERVED after a failed refresh: the rows
   * are real corpus data and the documented degrade is to keep showing them
   * (see liveTelemetryService.outage.test.ts), not to blank them to NODATA.
   * The freshness verdict is therefore the consumer's responsibility, and the
   * consumer (RealDataStreamingModal) is the only place that can say so.
   * Same shape as kpCacheIsFresh(): stamped on a good page, 0 until then,
   * `Date.now()` against the stamp, same CACHED_VALUE_TTL_MS.
   */
  public opssatCacheIsFresh(): boolean {
    return this.opssatCacheSetAtMs !== 0 && Date.now() - this.opssatCacheSetAtMs < CACHED_VALUE_TTL_MS;
  }

  // Sync accessor for cached X-ray flux (Report 2: solar panel glow).
  // A-05b: returns null once the cached value is older than
  // CACHED_VALUE_TTL_MS, so a dead upstream stops masquerading as a live
  // reading. The consumer (physicsEngine) already handles a null.
  // NEW-LTS-1: the null IS the staleness signal — this module publishes no
  // version/age counter, so a caller cannot mistake "unchanged" for "fresh".
  public getCachedXray(): { fluxClass: 'A' | 'B' | 'C' | 'M' | 'X'; fluxMagnitude: number } | null {
    if (!this.xrayCacheIsFresh()) return null;
    return this.cachedXrayValue;
  }

  // Sync accessor for the last successfully-fetched Kp value.
  // Report 1 (Kp -> Aurora tint) needs this to avoid an extra fetch every 2s.
  // A-05b: TTL-gated for the same reason as getCachedXray.
  // NEW-LTS-1: null on expiry is the only staleness observable — see getCachedXray().
  public getCachedKp(): number | null {
    if (!this.kpCacheIsFresh()) return null;
    return this.cachedKpValue;
  }

  // 1. Fetch Real-Time Planetary Kp Index from NOAA Space Weather Prediction Center (SWPC)
  public async fetchRealKpIndex(): Promise<number | null> {
    try {
      const now = Date.now();
      // C-2/M-7 fix: return cached value during rate-limit window instead of null (prevents physicsEngine stale)
      // A-05b: the cached value is TTL-gated everywhere, including these early
      // returns, so a 30 s-gated fetch cannot hand back a 3-hour-old reading.
      if (now - this.lastKpFetch < 30000) return this.getCachedKp();
      this.lastKpFetch = now;

      const res = await fetch('https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json', { signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
      if (!res.ok) return this.getCachedKp();
      const data = await res.json();
      // B-08: dispatch to a pure helper so both NOAA shapes (string-tuple and
      // object form) are handled. If NOAA ever flips back to the legacy tuple
      // shape, this still parses correctly.
      const parsed = parseKpFromNoaa(data);
      if (parsed !== null) {
        this.kpIndexWarned = false;
        this.cachedKpValue = parsed;
        this.cachedKpSetAtMs = Date.now();
        return this.cachedKpValue;
      }
    } catch (err) {
      if (!this.kpIndexWarned) {
        this.kpIndexWarned = true;
        console.warn(
          `[LiveTelemetry] Kp index fetch failed (${err instanceof Error ? err.message : String(err)}); serving the cached value.`,
        );
      }
    }
    return this.getCachedKp();
  }

  // 2. Fetch Real-Time Solar X-Ray Flux from NOAA GOES-18 Primary Satellite Stream
  public async fetchRealXrayFlux(): Promise<{ fluxClass: 'A' | 'B' | 'C' | 'M' | 'X'; fluxMagnitude: number } | null> {
    try {
      const now = Date.now();
      // C-2/M-7 fix: return cached during rate-limit window (prevents 30s null storm)
      // A-05b: TTL-gated — see getCachedKp().
      if (now - this.lastXrayFetch < 30000) return this.getCachedXray();
      this.lastXrayFetch = now;

      const res = await fetch('https://services.swpc.noaa.gov/json/goes/primary/xrays-6-hour.json', { signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
      if (!res.ok) return this.getCachedXray();
      const data = await res.json();
      if (Array.isArray(data) && data.length > 0) {
        const latest: unknown = data[data.length - 1];
        // A row that is not an object (a bare string from an HTML error page
        // served as JSON, a nested array) has no flux key, and the old
        // `?? 1e-7` tail converted that absence into a reading the spacecraft
        // never had. Reject the row; keep serving the last real cache.
        if (latest === null || typeof latest !== 'object' || Array.isArray(latest)) {
          return this.getCachedXray();
        }
        const row = latest as Record<string, unknown>;
        // Upstream serves flux as a number or a numeric string; either way it has
        // to end up a positive finite number before it may classify. The old
        // `(raw as number)` cast accepted NaN, Infinity and `{}` alike.
        const val = readFluxWatts(row, 'flux') ?? readFluxWatts(row, 'observed_flux');
        if (val === null) return this.getCachedXray();
        let fluxClass: 'A' | 'B' | 'C' | 'M' | 'X' = 'B';
        if (val >= 1e-4) fluxClass = 'X';
        else if (val >= 1e-5) fluxClass = 'M';
        else if (val >= 1e-6) fluxClass = 'C';
        else if (val >= 1e-7) fluxClass = 'B';
        else fluxClass = 'A';
        this.xrayFluxWarned = false;
        this.cachedXrayValue = { fluxClass, fluxMagnitude: val };
        this.cachedXraySetAtMs = Date.now();
        return this.cachedXrayValue;
      }
    } catch (err) {
      if (!this.xrayFluxWarned) {
        this.xrayFluxWarned = true;
        console.warn(
          `[LiveTelemetry] X-ray flux fetch failed (${err instanceof Error ? err.message : String(err)}); serving the cached value.`,
        );
      }
    }
    return this.getCachedXray();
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
      this.issProxyWarned = false;
      return frame;
    } catch (err) {
      // Fallback gracefully — ISS proxy offline (silent-failure residual:
      // the null degrade is correct for physicsEngine, but it must be visible).
      if (!this.issProxyWarned) {
        this.issProxyWarned = true;
        console.warn(
          `[LiveTelemetry] ISS proxy fetch failed (${err instanceof Error ? err.message : String(err)}); keeping synthetic twin.`,
        );
      }
    }
    return null;
  }

  // 4. Stream Next Real ESA OPS-SAT On-Orbit Telemetry Frame — from backend API (real 18.5MB CSV)
  public async getNextEsaTelemetryFrame(): Promise<{ channel: string; timestamp: string; value: number; isAnomaly: boolean }> {
    try {
      // Lazy-load channel list + first page of rows from backend
      if (this.opssatChannelCache.length === 0) {
        const channelsRes = await fetch(`${API_BASE}/opssat/channels`, {
          signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
        });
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
    // A-05c: in-flight guard. getNextEsaTelemetryFrame() is driven by a 500 ms
    // setInterval in RealDataStreamingModal. Without this guard, N ticks can
    // each observe an empty cache, each fire a fetch, and then all N responses
    // each advance opssatCacheOffset — advancing the cursor N pages at once and
    // silently skipping rows. Mirrors the refreshInFlight pattern in
    // state/telemetryStore.ts.
    if (this.opssatRefreshInFlight) return this.opssatRefreshInFlight;
    const pending = (async (): Promise<void> => {
      try {
        const res = await fetch(`${API_BASE}/opssat?offset=${this.opssatCacheOffset}&limit=200`, {
          signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
        });
        if (res.ok) {
          const data = await res.json();
          const rows: OpssatFrame[] = Array.isArray(data.rows) ? data.rows : [];
          const returned = data.pagination?.returned ?? rows.length;
          const totalRows = data.pagination?.totalRows ?? 0;
          const reqOffset = data.pagination?.offset ?? this.opssatCacheOffset;
          // Never let an empty page destroy a good cache: the wedge below is
          // what made this terminal, and a transient empty page must not be
          // allowed to blank the stream either.
          if (rows.length > 0) {
            this.opssatRowsCache = rows;
            // A-05b mirror: stamp exactly where fresh data lands — the same
            // condition that stamps cachedKpSetAtMs/cachedXraySetAtMs (value
            // written and setAtMs written together, on the success path only).
            // A failed refresh never reaches this line, so after an outage
            // begins the stamp holds the last good page's instant until
            // isOpssatCacheFresh() expires it. An empty page (rows.length 0)
            // leaves both cache and stamp untouched.
            this.opssatCacheSetAtMs = Date.now();
          }
          // C-3 fix: advance offset by returned count, not by echoing the same
          // offset (was `offset || 0` → the same 200 rows forever).
          const nextOffset = reqOffset + returned;
          // A-05c CRITICAL: when the backend reports 0 rows returned (the short
          // final page, or a racing dataset swap), `nextOffset` never reaches
          // totalRows, so the old `totalRows > 0 && nextOffset >= totalRows ? 0`
          // check left the offset pinned and every subsequent tick re-requested
          // the same empty page — 2 req/s forever with zero telemetry and no
          // error surfaced. A zero-length advance is an unambiguous end-of-data
          // signal: wrap to the start so the stream cycles.
          const exhausted = returned === 0 || (totalRows > 0 && nextOffset >= totalRows);
          this.opssatCacheOffset = exhausted ? 0 : nextOffset;
          this.opssatCacheTotal = totalRows;
        }
        // Re-arm the outage warning on the next SUCCESSFUL refresh, so a
        // recovered-then-broken cycle is reported again rather than staying
        // silent forever. Deliberately NOT in a `finally`: that runs immediately
        // after the catch below, which would clear the latch within the same
        // tick and make the dedupe a no-op (one warn per tick — the exact noise
        // this change exists to remove).
        this.opssatRefreshWarned = false;
      } catch (err) {
        // W59: warn-with-context, ONCE per outage rather than per tick. The
        // rationale for keeping the stale cache is sound and is not what changed
        // — what changed is that a completely silent catch made an hour-long
        // gateway outage indistinguishable from healthy streaming: the cache
        // stays warm, so `getNextEsaTelemetryFrame` keeps serving the same frozen
        // 200 rows, and the modal's "Frames received" counter (which excludes
        // only the NODATA/ERROR sentinels) keeps incrementing. Nothing anywhere
        // says the data is stale.
        //
        // The latch matters: this runs on a 500 ms interval, so an un-deduped
        // warn would emit ~2 lines/second and train the console to ignore the one
        // line that matters — the same reasoning as
        // `federatedLearningService.fetchRoundAccounting`, which keeps a
        // console.debug for a per-tick poll failure.
        if (!this.opssatRefreshWarned) {
          this.opssatRefreshWarned = true;
          console.warn(
            `[liveTelemetryService] OPS-SAT refresh failed (${err instanceof Error ? err.message : String(err)}); serving the cached frame until the backend recovers.`,
          );
        }
      }
    })();
    this.opssatRefreshInFlight = pending;
    try { await pending; } finally { this.opssatRefreshInFlight = null; }
  }

  // 5. Get Corpus Metadata — real backend dataset status
  public async getCorpusMetadata() {
    try {
      const [datasetsRes, summaryRes] = await Promise.allSettled([
        fetch(`${API_BASE}/datasets`, { signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) }),
        fetch(`${API_BASE}/nasa-telemanom/summary`, { signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) }),
      ]);
      const datasets = datasetsRes.status === 'fulfilled' && datasetsRes.value.ok
        ? await datasetsRes.value.json() : null;
      const summary = summaryRes.status === 'fulfilled' && summaryRes.value.ok
        ? await summaryRes.value.json() : null;
      return {
        esa: datasets?.opssat || null,
        nasa: summary || null,
        dataSourceNames: [
          'ESA OPS-SAT On-Orbit Telemetry (Zenodo DOI: 10.5281/zenodo.12588358) — CC-BY-4.0',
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
      if (!res.ok) {
        if (!this.liveStreamsWarned) {
          this.liveStreamsWarned = true;
          console.warn(`[LiveTelemetry] Unified live streams request failed (HTTP ${res.status}); feeds read stale/absent.`);
        }
        return null;
      }
      const data = (await res.json()) as LiveStreamData;
      this.liveStreamsWarned = false;
      return data;
    } catch (err) {
      if (!this.liveStreamsWarned) {
        this.liveStreamsWarned = true;
        console.warn(
          `[LiveTelemetry] Unified live streams fetch failed (${err instanceof Error ? err.message : String(err)}); feeds read stale/absent.`,
        );
      }
      return null;
    }
  }

  // 7. Real CelesTrak TLEs for fleet satellites
  public async fetchFleetTles(): Promise<FleetTle[] | null> {
    try {
      const res = await fetch('/api/streams/tles', { signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
      if (!res.ok) {
        if (!this.fleetTlesWarned) {
          this.fleetTlesWarned = true;
          console.warn(`[LiveTelemetry] Fleet TLEs request failed (HTTP ${res.status}); ground track falls back to synthetic.`);
        }
        return null;
      }
      const data = await res.json();
      this.fleetTlesWarned = false;
      return data.satellites || null;
    } catch (err) {
      if (!this.fleetTlesWarned) {
        this.fleetTlesWarned = true;
        console.warn(
          `[LiveTelemetry] Fleet TLEs fetch failed (${err instanceof Error ? err.message : String(err)}); ground track falls back to synthetic.`,
        );
      }
      return null;
    }
  }

  // 7b. Server-side ISS mirror + SatNOGS TLE mirror via the unified snapshot.
  //
  // Both read through fetchLiveStreams() (one GET /api/streams/live) instead of
  // touching upstream directly, so per-field staleness stays single-sourced on
  // the server: a stale/absent feed is null here, never a defaulted fix. This
  // is the migration path off the direct wheretheiss.at call in
  // fetchLiveSatelliteCoordinates() above, which is retained for offline use.
  public async fetchIssMirror(): Promise<ServerIssPosition | null> {
    const snapshot = await this.fetchLiveStreams();
    return snapshot?.iss?.latest ?? null;
  }

  public async fetchSatnogsTles(): Promise<FleetTle[] | null> {
    const snapshot = await this.fetchLiveStreams();
    return snapshot?.satnogs?.satellites ?? null;
  }

  // 8. ESA-ADB Mission 1 — catalog of converted telemetry channels
  public async fetchEsaAdbCatalog(): Promise<EsaAdbCatalog | null> {
    try {
      const res = await fetch(`${API_BASE}/esaadb/catalog`, { signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
      if (!res.ok) {
        if (!this.esaAdbCatalogWarned) {
          this.esaAdbCatalogWarned = true;
          console.warn(`[LiveTelemetry] ESA-ADB catalog request failed (HTTP ${res.status}); channel walk stays empty.`);
        }
        return null;
      }
      const data = (await res.json()) as EsaAdbCatalog;
      this.esaAdbCatalogWarned = false;
      return data;
    } catch (err) {
      if (!this.esaAdbCatalogWarned) {
        this.esaAdbCatalogWarned = true;
        console.warn(
          `[LiveTelemetry] ESA-ADB catalog fetch failed (${err instanceof Error ? err.message : String(err)}); channel walk stays empty.`,
        );
      }
      return null;
    }
  }

  // 9. ESA-ADB channel frames — paginated real telemetry from converted pickle data
  public async fetchEsaAdbChannel(channel: string, offset = 0, limit = 100): Promise<EsaAdbPage | null> {
    try {
      const res = await fetch(`${API_BASE}/esaadb/${encodeURIComponent(channel)}?offset=${offset}&limit=${limit}`, { signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
      if (!res.ok) {
        if (!this.esaAdbChannelWarned) {
          this.esaAdbChannelWarned = true;
          console.warn(
            `[LiveTelemetry] ESA-ADB channel '${channel}' request failed (HTTP ${res.status}); frame reads no-data.`,
          );
        }
        return null;
      }
      const data = (await res.json()) as EsaAdbPage;
      this.esaAdbChannelWarned = false;
      return data;
    } catch (err) {
      if (!this.esaAdbChannelWarned) {
        this.esaAdbChannelWarned = true;
        console.warn(
          `[LiveTelemetry] ESA-ADB channel '${channel}' fetch failed (${err instanceof Error ? err.message : String(err)}); frame reads no-data.`,
        );
      }
      return null;
    }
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
      // W59: walk the channel using the SERVER'S row count, not a hardcoded 200.
      //
      // `EsaAdbPage.pagination.totalRows` is real data (the route computes it from
      // the channel's indexed line count, server/routes/telemetry.ts:923) and this
      // reader never read it. The old `offset % 200 === 0` therefore walked a fixed
      // 200 rows per channel regardless of size, and since every ESA-ADB channel
      // holds hundreds of thousands to ~19M rows (manifest.json: 76 channels,
      // 487,448–19,286,353 rows, none under 200), the cursor never ran out — it
      // just never left the FIRST channel. The "live" stream showed one frozen
      // channel for roughly 90 hours at the 700 ms poll cadence, with 75 real
      // channels never shown at all.
      //
      // Same shape as the sibling OPS-SAT reader (`refreshOpssatCache`, :421-462),
      // which already advances by `pagination.returned` and treats a zero-length
      // advance as end-of-data. Here the read is one row at a time, so the
      // per-channel budget is `totalRows` and the wrap is the real end of the file.
      const totalRows = page.pagination?.totalRows;
      const channelExhausted =
        typeof totalRows === 'number' && Number.isFinite(totalRows) && totalRows > 0
          ? this.esaAdbRowOffset >= totalRows
          : false;
      if (channelExhausted) {
        this.esaAdbChannelIdx += 1;
        this.esaAdbRowOffset = 0;
      }
      const row = page.rows[0];
      const value = readChannelValue(row.value);
      // This reader's documented no-data value is null (see its catch); a
      // non-numeric cell is exactly that, not a zero.
      if (value === null) return null;
      this.esaAdbFrameWarned = false;
      return {
        channel: page.channel,
        timestamp: String(row.time ?? row.timestamp ?? ''),
        value,
      };
    } catch (err) {
      if (!this.esaAdbFrameWarned) {
        this.esaAdbFrameWarned = true;
        console.warn(
          `[LiveTelemetry] ESA-ADB frame walk failed (${err instanceof Error ? err.message : String(err)}); stream reads no-data.`,
        );
      }
      return null;
    }
  }

  // 11. ESA-ADB anomaly labels
  public async fetchEsaAdbLabels(): Promise<{ totalLabels: number; rows: { ID: string; Channel: string; StartTime: string; EndTime: string }[] } | null> {
    try {
      const res = await fetch(`${API_BASE}/esaadb-labels`, { signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
      if (!res.ok) {
        if (!this.esaAdbLabelsWarned) {
          this.esaAdbLabelsWarned = true;
          console.warn(`[LiveTelemetry] ESA-ADB labels request failed (HTTP ${res.status}); anomaly overlay reads empty.`);
        }
        return null;
      }
      const data = (await res.json()) as {
        totalLabels: number;
        rows: { ID: string; Channel: string; StartTime: string; EndTime: string }[];
      };
      this.esaAdbLabelsWarned = false;
      return data;
    } catch (err) {
      if (!this.esaAdbLabelsWarned) {
        this.esaAdbLabelsWarned = true;
        console.warn(
          `[LiveTelemetry] ESA-ADB labels fetch failed (${err instanceof Error ? err.message : String(err)}); anomaly overlay reads empty.`,
        );
      }
      return null;
    }
  }

  // 12. ESA-ADB anomaly taxonomy — the published shape of what actually failed,
  // aggregated server-side. Used to state the modelling gap from the dataset
  // rather than from a hardcoded number.
  public async fetchEsaAdbTaxonomy(): Promise<EsaAdbTaxonomy | null> {
    try {
      const res = await fetch(`${API_BASE}/esaadb-taxonomy`, { signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
      if (!res.ok) {
        if (!this.esaAdbTaxonomyWarned) {
          this.esaAdbTaxonomyWarned = true;
          console.warn(`[LiveTelemetry] ESA-ADB taxonomy request failed (HTTP ${res.status}); coverage view reads unavailable.`);
        }
        return null;
      }
      const data = (await res.json()) as EsaAdbTaxonomy;
      this.esaAdbTaxonomyWarned = false;
      return data;
    } catch (err) {
      if (!this.esaAdbTaxonomyWarned) {
        this.esaAdbTaxonomyWarned = true;
        console.warn(
          `[LiveTelemetry] ESA-ADB taxonomy fetch failed (${err instanceof Error ? err.message : String(err)}); coverage view reads unavailable.`,
        );
      }
      return null;
    }
  }
}

/** ESA-ADB anomaly taxonomy, aggregated server-side (see /api/telemetry/esaadb-taxonomy). */
export interface EsaAdbTaxonomy {
  source: string;
  license: string;
  doi: string;
  totalTypes: number;
  /** Rows carrying all four axes; `Communication Gap` rows deliberately do not. */
  fullyTagged: number;
  byCategory: Record<string, number>;
  byDimensionality: Record<string, number>;
  byLocality: Record<string, number>;
  byLength: Record<string, number>;
  shape: { multivariateSubsequence: number; univariateSubsequence: number; point: number };
}

export interface LiveStreamData {
  status: string;
  // LANE-4 (web-spaceweather) defect 3: the gateway attaches `ageMs` + `stale`
  // to EVERY feed via `withFreshness()` (liveStreams.ts), but these five
  // primary feeds — the ones an operator actually reads — did not declare them,
  // so the freshness the server computed had no typed path into the store and
  // the HUD could not show it. The three optional hub feeds below already
  // carried the pair; this extends the same contract to the rest.
  //
  // Optional so existing fixtures that stub only the value keep compiling;
  // ABSENT means "this build predates the freshness pass-through", which the
  // consumers below treat as not-stale rather than as fresh-by-default.
  kp: { latest: { kp: number; timestamp: string }; history: { kp: number; timestamp: string }[]; fetchedAt: string; ageMs?: number; stale?: boolean } | null;
  xray: { latest: { fluxClass: string; fluxMagnitude: number; timestamp: string }; history: { fluxClass: string; fluxMagnitude: number; timestamp: string }[]; fetchedAt: string; ageMs?: number; stale?: boolean } | null;
  solarWind: { latest: { density: number | null; speed: number | null; temperature: number | null; timestamp: string }; history: unknown[]; fetchedAt: string; ageMs?: number; stale?: boolean } | null;
  f107: { latest: { flux: number; timestamp: string }; history: { flux: number; timestamp: string }[]; fetchedAt: string; ageMs?: number; stale?: boolean } | null;
  tles: { satellites: FleetTle[]; fetchedAt: string; ageMs?: number; stale?: boolean } | null;
  // B-plan hub feeds: optional so older snapshots (and existing test fixtures
  // that only stub kp) keep typechecking. Absent/null = stale, never defaulted.
  satnogs?: { satellites: FleetTle[]; fetchedAt: string; ageMs: number; stale: boolean } | null;
  iss?: { latest: ServerIssPosition; fetchedAt: string; ageMs: number; stale: boolean } | null;
  n2yo?: { satellites: FleetTle[]; fetchedAt: string; ageMs: number; stale: boolean } | null;
}

export interface ServerIssPosition {
  latitude: number;
  longitude: number;
  altitudeKm: number;
  velocityKmS: number;
  timestamp: string;
  fetchedAt: string;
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
    // A-05d: the memo is only allowed to hold a SUCCESSFUL probe. A server
    // that is merely restarting at boot answers 503, and the old code cached
    // that failure for the whole session — the operator was then told to install
    // a dataset that was already installed, with no path to recovery. Failures
    // reset the memo so the next caller retries.
    let settled = false;
    presencePromise = (async (): Promise<DatasetPresence> => {
      const absent: DatasetPresence = {
        opssat: false, telemanom: false, esaadb: false, probed: false, reasons: {},
      };
      try {
        const res = await fetch('/api/telemetry/datasets', { signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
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
        settled = true; // server answered — this result is cacheable
        return absent;
      } catch {
        return absent; // fetch threw → server unreachable → probed:false
      }
    })();
    presencePromise.catch(() => undefined); // never surface an unhandled rejection
    // Drop the memo if the probe never reached a verdict (throw or non-ok), so
    // the next call re-probes rather than pinning a transient outage.
    void presencePromise.finally(() => {
      if (!settled) presencePromise = null;
    }).catch(() => undefined);
  }
  return presencePromise;
}

/** ENH-09: test hook — clear the cached probe so a stubbed fetch can re-run it. */
export function __resetDatasetPresenceProbe(): void {
  presencePromise = null;
}
