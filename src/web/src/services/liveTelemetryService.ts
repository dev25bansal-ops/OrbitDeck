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

const API_BASE = '/api/telemetry';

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
    const raw = (latest as unknown[])[colIdx];
    const parsed = typeof raw === 'string' ? parseFloat(raw) : (raw as number | undefined);
    if (typeof parsed === 'number' && !Number.isNaN(parsed)) return parsed;
    return null;
  }
  // Form 2: object — rows are {Kp, time_tag, a_running, ...}
  if (latest && typeof latest === 'object') {
    const obj = latest as Record<string, unknown>;
    if ('Kp' in obj || 'kp' in obj) {
      const raw = ('Kp' in obj ? obj.Kp : obj.kp) as unknown;
      const parsed = typeof raw === 'string' ? parseFloat(raw) : (raw as number | undefined);
      if (typeof parsed === 'number' && !Number.isNaN(parsed)) return parsed;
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

      const res = await fetch('https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json');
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

      const res = await fetch('https://services.swpc.noaa.gov/json/goes/primary/xrays-6-hour.json');
      if (!res.ok) return this.cachedXrayValue;
      const data = await res.json();
      if (Array.isArray(data) && data.length > 0) {
        const latest = data[data.length - 1] as Record<string, unknown>;
        const raw = (latest.flux ?? latest.observed_flux ?? 1e-7) as unknown;
        const val = typeof raw === 'string' ? parseFloat(raw) : (raw as number);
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
  public async fetchLiveSatelliteCoordinates(): Promise<{ lat: number; lng: number; altKm: number; velKmS: number } | null> {
    try {
      const now = Date.now();
      if (now - this.lastOrbitFetch < 4000) return null; // 4s cadence
      this.lastOrbitFetch = now;

      const res = await fetch('https://api.wheretheiss.at/v1/satellites/25544');
      if (!res.ok) return null;
      const data = await res.json();
      if (data && typeof data.latitude === 'number') {
        return {
          lat: data.latitude,
          lng: (data.longitude + 360) % 360,
          altKm: data.altitude,
          velKmS: data.velocity / 3600, // convert km/h to km/s
        };
      }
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
      return {
        channel: frame.channel,
        timestamp: frame.timestamp,
        value: typeof frame.value === 'number' ? frame.value : parseFloat(String(frame.value)) || 0,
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
      return {
        channel: page.channel,
        timestamp: String(row.time ?? row.timestamp ?? ''),
        value: typeof row.value === 'number' ? row.value : parseFloat(String(row.value)) || 0,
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
