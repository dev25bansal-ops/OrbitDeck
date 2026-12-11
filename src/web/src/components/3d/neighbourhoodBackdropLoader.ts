/**
 * Neighbourhood backdrop — loader state machine + store.
 *
 * THE HONESTY CONTRACT (non-negotiable):
 *   - RUNTIME FETCH ONLY. No snapshot, TLE, or element file is ever committed;
 *     the only persistence is the user's own IndexedDB cache, written at
 *     runtime from a live fetch.
 *   - The backdrop is ALWAYS labelled "estimated backdrop — not twin truth"
 *     (see {@link BACKDROP_LABEL}); it is context scenery, never data.
 *   - Default OFF. Enabling requires BOTH the opt-in flag
 *     (`?backdrop=1`, or the sticky localStorage token `orbitdeck.backdrop=1`
 *     which {@link isBackdropFlagOn} reads but no UI writes today —
 *     {@link persistBackdropFlag} exists for a future toggle and currently
 *     has no caller) AND a non-Safe quality tier (tier 0 off). No fetch and
 *     no worker spawn happen while either gate is closed.
 *
 * CELESTRAK M2M DISCIPLINE (terms of use):
 *   - ONE fetch per GROUP per update: {@link BACKDROP_GROUP} is the single
 *     discipline unit — this feature never fetches a second group.
 *   - Cache freshness floor: a cached element set younger than 2 h is used
 *     WITHOUT fetching (CelesTrak asks for at most one update per group per
 *     two hours from a given client).
 *   - FORMAT=csv, Accept-Encoding: gzip (transparently decompressed by fetch).
 *   - Stop-on-error: any fetch/parse failure moves to a terminal-for-this-
 *     load state; there is NO retry loop.
 *   - On a 5xx the client halts for ≥15 min ({@link BACKDROP_HALT_MS}); the
 *     halt-until timestamp is PERSISTED in IndexedDB meta so a reload inside
 *     the window still refuses to fetch.
 *
 * STATE MACHINE:
 *   off ──(flag+tier on)──▶ checking ──fresh cache──▶ live (cached)
 *                              │                          ▲
 *                              ├──stale/none──▶ fetching ──┤ ok (live fetch)
 *                              │                  │
 *                              │                  ├─fail + stale cache─▶ live (stale, badged)
 *                              │                  └─fail, no cache─────▶ off-error
 *   any ──(flag/tier off, or worker crash)──▶ off
 *
 * Worker semantics mirror the ML inference service: `typeof Worker ===
 * 'undefined'` means PERMANENT off for the session (badge shows why);
 * a worker crash terminates it and goes off for the session — NEVER a
 * respawn loop.
 *
 * The store follows the recordingStore idiom (module state + subscriber set
 * + monotonic revision) shaped as subscribe/getSnapshot for
 * useSyncExternalStore. The component reads badge state from here; the
 * loader is spawned lazily by `ensureBackdrop()` — importing this module
 * neither fetches nor spawns.
 */

import { csvToOmm, BACKDROP_MAX_OBJECTS } from './csvToOmm';
import type { PlainOmmObject } from './neighbourhoodBackdrop.worker';

/** The one label the backdrop may ever carry. */
export const BACKDROP_LABEL = 'estimated backdrop — not twin truth';

/** Sticky opt-in key, mirroring `orbitdeck.quality`. */
export const BACKDROP_STORAGE_KEY = 'orbitdeck.backdrop';

/**
 * The single CelesTrak GROUP this feature fetches — the one-fetch-per-update
 * discipline unit. 'active' is every catalogued active payload (the
 * neighbourhood a pilot user actually wants to see); swapping groups later
 * changes ONE constant, never the fetch discipline around it.
 */
export const BACKDROP_GROUP = 'active';

/** CelesTrak asks for ≤1 update per group per 2 h per client. */
export const BACKDROP_CACHE_TTL_MS = 2 * 60 * 60 * 1000;

/** 5xx halt floor: ≥15 min before the next fetch attempt is allowed. */
export const BACKDROP_HALT_MS = 15 * 60 * 1000;

export type BackdropStatus =
  | 'off'
  | 'checking'
  | 'fetching'
  | 'live'
  | 'off-error';

export type BackdropOffReason =
  | 'flag-off'
  | 'tier-off'
  | 'halted'
  | 'worker-unavailable'
  | 'worker-crashed'
  | 'fetch-failed'
  | 'no-elements';

export interface BackdropSnapshot {
  status: BackdropStatus;
  offReason: BackdropOffReason | null;
  /** Where the live elements came from, when live. */
  source: 'fetch' | 'cache' | null;
  /** True when rendering from a cache older than the 2 h freshness floor. */
  stale: boolean;
  /** Epoch ms of the last successful fetch (persisted), or null. */
  fetchedAtMs: number | null;
  /** Objects handed to the worker in the current load. */
  count: number;
  /** Badge text — always carries BACKDROP_LABEL when live. */
  badge: string;
  /** Monotonic revision (recordingStore idiom); bumps on every transition. */
  revision: number;
}

export interface BackdropCacheEntry {
  elements: PlainOmmObject[];
  fetchedAtMs: number;
  haltUntilMs: number;
}

/** Minimal IDB surface the loader needs (hand-rolled; no new deps). */
export interface BackdropIdb {
  get(): Promise<BackdropCacheEntry | null>;
  put(entry: BackdropCacheEntry): Promise<void>;
}

const IDB_DB_NAME = 'orbitdeck-backdrop';
const IDB_STORE = 'backdrop';
const IDB_KEY = 'backdrop-elements';

function openBackdropDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
  });
}

function idbRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

/** Default hand-rolled IDB adapter: one store, one key, meta beside elements. */
export const defaultBackdropIdb: BackdropIdb = {
  async get(): Promise<BackdropCacheEntry | null> {
    const db = await openBackdropDb();
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const [entry, meta] = await Promise.all([
        idbRequest(store.get(IDB_KEY)).catch(() => undefined) as Promise<
          { elements: PlainOmmObject[]; fetchedAtMs: number } | undefined
        >,
        idbRequest(store.get(`${IDB_KEY}-meta`)).catch(() => undefined) as Promise<
          { haltUntilMs?: number } | undefined
        >,
      ]);
      if (!entry || !Array.isArray(entry.elements) || entry.elements.length === 0) {
        // Even with no elements, a persisted halt must survive reloads.
        if (meta && typeof meta.haltUntilMs === 'number') {
          return { elements: [], fetchedAtMs: 0, haltUntilMs: meta.haltUntilMs };
        }
        return null;
      }
      return {
        elements: entry.elements,
        fetchedAtMs: typeof entry.fetchedAtMs === 'number' ? entry.fetchedAtMs : 0,
        haltUntilMs:
          meta && typeof meta.haltUntilMs === 'number' ? meta.haltUntilMs : 0,
      };
    } finally {
      db.close();
    }
  },
  async put(entry: BackdropCacheEntry): Promise<void> {
    const db = await openBackdropDb();
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      store.put(
        { elements: entry.elements, fetchedAtMs: entry.fetchedAtMs },
        IDB_KEY,
      );
      store.put({ haltUntilMs: entry.haltUntilMs }, `${IDB_KEY}-meta`);
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('IndexedDB put failed'));
      });
    } finally {
      db.close();
    }
  },
};

/**
 * The opt-in flag: `?backdrop=1` wins, else the sticky localStorage token —
 * the exact precedence qualityTiers.readOverride uses. VALUE-based (`=== '1'`,
 * the ?perf=1 lesson): `?backdrop=0` is an explicit OFF, not a presence hit.
 * Today only `?backdrop=1` enables the backdrop in practice: no UI writes
 * the localStorage token (see {@link persistBackdropFlag}).
 */
export function isBackdropFlagOn(): boolean {
  try {
    if (typeof window === 'undefined') return false;
    const q = new URLSearchParams(window.location.search).get('backdrop');
    if (q !== null) return q === '1';
    return window.localStorage.getItem(BACKDROP_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * Persist the sticky opt-in (best-effort; private mode never throws).
 * NOTE: exported for a future in-app toggle — no caller writes it today, so
 * `?backdrop=1` is currently the only way to enable the backdrop. Kept
 * because {@link isBackdropFlagOn} reads the token it writes; removing the
 * writer while keeping the reader would strand a half-contract.
 */
export function persistBackdropFlag(on: boolean): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(BACKDROP_STORAGE_KEY, on ? '1' : '0');
    }
  } catch {
    /* private mode — in-session only */
  }
}

function celestrakUrl(): string {
  return `https://celestrak.org/NORAD/elements/gp.php?GROUP=${BACKDROP_GROUP}&FORMAT=csv`;
}

function formatHHMM(epochMs: number): string {
  const d = new Date(epochMs);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function freshAgeText(ageMs: number): string {
  if (ageMs < 60_000) return 'just now';
  const mins = Math.round(ageMs / 60_000);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  const rest = mins % 60;
  return rest === 0 ? `${hours}h ago` : `${hours}h ${rest}m ago`;
}

export interface BackdropBadgeInput {
  status: BackdropStatus;
  offReason: BackdropOffReason | null;
  source: 'fetch' | 'cache' | null;
  stale: boolean;
  fetchedAtMs: number | null;
  count: number;
}

/** Badge text for every state. Live states ALWAYS carry BACKDROP_LABEL. */
export function backdropBadgeText(s: BackdropBadgeInput, nowMs: number): string {
  switch (s.status) {
    case 'live': {
      const when =
        s.source === 'fetch'
          ? `LIVE fetched ${s.fetchedAtMs !== null ? formatHHMM(s.fetchedAtMs) : ''}`.trim()
          : `CACHED ${s.fetchedAtMs !== null ? freshAgeText(Math.max(0, nowMs - s.fetchedAtMs)) : ''}`.trim();
      const staleTag = s.stale ? ' (stale)' : '';
      return `${BACKDROP_LABEL} — ${when}${staleTag} · ${s.count} objects`;
    }
    case 'checking':
      return `${BACKDROP_LABEL} — checking cache…`;
    case 'fetching':
      return `${BACKDROP_LABEL} — fetching ${BACKDROP_GROUP} group…`;
    case 'off-error':
      return `${BACKDROP_LABEL} — OFF (${s.offReason ?? 'error'})`;
    case 'off':
    default:
      switch (s.offReason) {
        case 'tier-off':
          return `${BACKDROP_LABEL} — OFF (Safe tier)`;
        case 'halted':
          return `${BACKDROP_LABEL} — OFF (fetch halted)`;
        case 'worker-unavailable':
          return `${BACKDROP_LABEL} — OFF (workers unavailable)`;
        case 'worker-crashed':
          return `${BACKDROP_LABEL} — OFF (worker stopped)`;
        case 'fetch-failed':
          return `${BACKDROP_LABEL} — OFF (fetch failed)`;
        case 'no-elements':
          return `${BACKDROP_LABEL} — OFF (no elements)`;
        case 'flag-off':
        default:
          return `${BACKDROP_LABEL} — OFF`;
      }
  }
}

/* ------------------------------------------------------------------ *
 * Store (recordingStore idiom, subscribe/getSnapshot shaped)
 * ------------------------------------------------------------------ */

let snapshot: BackdropSnapshot = {
  status: 'off',
  offReason: 'flag-off',
  source: null,
  stale: false,
  fetchedAtMs: null,
  count: 0,
  badge: backdropBadgeText(
    { status: 'off', offReason: 'flag-off', source: null, stale: false, fetchedAtMs: null, count: 0 },
    Date.now(),
  ),
  revision: 0,
};

/** The off/flag-off state dispose resets to (badge recomputed per reset). */
function offFlagOffSnapshot(revision: number, nowMs: number): BackdropSnapshot {
  const base = {
    status: 'off' as const,
    offReason: 'flag-off' as const,
    source: null,
    stale: false,
    fetchedAtMs: null,
    count: 0,
  };
  return { ...base, badge: backdropBadgeText(base, nowMs), revision };
}

/**
 * Generation token for {@link ensureBackdrop}: captured at entry, bumped by
 * {@link disposeBackdrop}. Every continuation after an `await` re-checks it —
 * a dispose during an in-flight fetch/idb round-trip must not let the stale
 * continuation spawn a worker or go live (orphan 1 Hz ticker forever).
 */
let backdropGeneration = 0;

const listeners = new Set<() => void>();
/**
 * Tick bridge: the worker's 1 Hz position posts land here. The renderer
 * component subscribes; the loader itself never renders. Listeners receive
 * the transferred Float32Array (ECI km triples, NaN = hidden point).
 */
const tickListeners = new Set<(positions: Float32Array, epochMs: number, seq: number) => void>();

export function subscribeBackdropTicks(
  listener: (positions: Float32Array, epochMs: number, seq: number) => void,
): () => void {
  tickListeners.add(listener);
  return () => tickListeners.delete(listener);
}

function emitTick(positions: Float32Array, epochMs: number, seq: number): void {
  for (const l of [...tickListeners]) {
    try {
      l(positions, epochMs, seq);
    } catch (err) {
      console.error('[backdropLoader] tick subscriber failed', err);
    }
  }
}

let ensured = false;
/** Session-latched: once the worker crashes we never respawn (ML semantics). */
let workerDeadForSession = false;
let worker: Worker | null = null;
let workerSeq = 0;
let pendingReady: {
  id: number;
  resolve: (info: { count: number; skipped: number }) => void;
  reject: (e: Error) => void;
} | null = null;
/** Live-badge refresh interval (badge age must not freeze while live). */
let badgeTimer: ReturnType<typeof setInterval> | null = null;

function setSnapshot(
  partial: Partial<Omit<BackdropSnapshot, 'badge' | 'revision'>>,
  nowMs: number = Date.now(),
): void {
  const next: BackdropSnapshot = {
    ...snapshot,
    ...partial,
    badge: '',
    revision: snapshot.revision + 1,
  };
  next.badge = backdropBadgeText(next, nowMs);
  snapshot = next;
  for (const l of [...listeners]) {
    try {
      l();
    } catch (err) {
      console.error('[backdropLoader] subscriber failed', err);
    }
  }
}

/**
 * While live, recompute the badge on a slow cadence so the cache age and the
 * "(stale)" tag track reality instead of freezing at the go-live instant.
 * The effective stale flag is derived from the clock (age > TTL) and written
 * back to the snapshot, so a cache that crosses the 2 h floor while live
 * flips the tag. Only the badge string (and that derived flag) churn — no
 * state-machine transition. Started by goLive, cleared by dispose and by the
 * worker-crash path.
 */
function startBadgeTicker(): void {
  stopBadgeTicker();
  badgeTimer = setInterval(() => {
    const nowMs = Date.now();
    const stale =
      snapshot.stale ||
      (snapshot.fetchedAtMs !== null && nowMs - snapshot.fetchedAtMs > BACKDROP_CACHE_TTL_MS);
    const badge = backdropBadgeText({ ...snapshot, stale }, nowMs);
    if (badge !== snapshot.badge) {
      snapshot = { ...snapshot, stale, badge, revision: snapshot.revision + 1 };
      for (const l of [...listeners]) {
        try {
          l();
        } catch (err) {
          console.error('[backdropLoader] subscriber failed', err);
        }
      }
    }
  }, 30_000);
}

function stopBadgeTicker(): void {
  if (badgeTimer !== null) {
    clearInterval(badgeTimer);
    badgeTimer = null;
  }
}

export function subscribeBackdrop(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getBackdropSnapshot(): BackdropSnapshot {
  return snapshot;
}

/** Current live elements (for the worker load); null when not live/loading. */
let liveElements: PlainOmmObject[] | null = null;
export function getBackdropElements(): PlainOmmObject[] | null {
  return liveElements;
}

export interface EnsureBackdropDeps {
  flagOn?: boolean;
  tier: number;
  fetchFn?: typeof fetch;
  idb?: BackdropIdb;
  now?: () => number;
  workerFactory?: () => Worker;
}

function defaultWorkerFactory(): Worker {
  return new Worker(new URL('./neighbourhoodBackdrop.worker.ts', import.meta.url), {
    type: 'module',
  });
}

function spawnWorker(factory: () => Worker): Worker | null {
  if (worker) return worker;
  if (workerDeadForSession) return null;
  if (typeof Worker === 'undefined') return null;
  try {
    worker = factory();
  } catch {
    workerDeadForSession = true;
    return null;
  }
  worker.addEventListener('message', (event: MessageEvent<unknown>) => {
    const data = event.data as
      | {
          type?: unknown;
          id?: unknown;
          count?: unknown;
          skipped?: unknown;
          positions?: unknown;
          epochMs?: unknown;
          seq?: unknown;
        }
      | null;
    if (data === null || typeof data !== 'object') return;
    if (data.type === 'tick') {
      if (data.positions instanceof Float32Array) {
        emitTick(
          data.positions,
          typeof data.epochMs === 'number' ? data.epochMs : Date.now(),
          typeof data.seq === 'number' ? data.seq : 0,
        );
      }
      return;
    }
    if (data.type === 'ready' && pendingReady) {
      // Correlate by id: a stale ready (previous generation's load) must not
      // settle the current load. Only the matching id resolves.
      if (data.id !== pendingReady.id) return;
      const p = pendingReady;
      pendingReady = null;
      p.resolve({
        count: typeof data.count === 'number' ? data.count : 0,
        skipped: typeof data.skipped === 'number' ? data.skipped : 0,
      });
    } else if (data.type === 'error' && pendingReady) {
      if (data.id !== pendingReady.id) return;
      const p = pendingReady;
      pendingReady = null;
      p.reject(new Error('backdrop worker error'));
    }
  });
  worker.addEventListener('error', () => {
    // ML semantics: crash → terminate + OFF for the session, never respawn.
    workerDeadForSession = true;
    stopBadgeTicker();
    try {
      worker?.terminate();
    } catch {
      /* already gone */
    }
    worker = null;
    if (pendingReady) {
      const p = pendingReady;
      pendingReady = null;
      p.reject(new Error('backdrop worker crashed'));
    }
    liveElements = null;
    setSnapshot({ status: 'off', offReason: 'worker-crashed', source: null, count: 0, stale: false });
  });
  return worker;
}

function loadElementsIntoWorker(
  w: Worker,
  elements: PlainOmmObject[],
): Promise<{ count: number; skipped: number }> {
  return new Promise((resolve, reject) => {
    workerSeq += 1;
    const id = workerSeq;
    // Single pending slot: a new load while one is pending must SETTLE the
    // old promise (reject), never orphan it — the remount-after-dispose race
    // previously overwrote the slot and left the first caller hanging.
    if (pendingReady) {
      const prev = pendingReady;
      pendingReady = null;
      prev.reject(new Error('backdrop load superseded'));
    }
    pendingReady = { id, resolve, reject };
    w.postMessage({ type: 'load', id, elements });
  });
}

/**
 * Drive the state machine once. Lazy: nothing runs until a caller (the
 * viewer, when the flag+tier allow) invokes this. Idempotent per session —
 * repeat calls while checking/fetching/live are no-ops; the ONLY re-entry
 * is an explicit reset via {@link disposeBackdrop}.
 */
export async function ensureBackdrop(deps: EnsureBackdropDeps): Promise<BackdropSnapshot> {
  const now = deps.now ?? Date.now;
  const flagOn = deps.flagOn ?? isBackdropFlagOn();
  const tier = deps.tier;

  if (!flagOn) {
    setSnapshot({ status: 'off', offReason: 'flag-off' }, now());
    return snapshot;
  }
  if (tier <= 0) {
    setSnapshot({ status: 'off', offReason: 'tier-off' }, now());
    return snapshot;
  }
  if (ensured) return snapshot;
  ensured = true;
  // Generation captured AFTER the latch: continuations of THIS call abort if
  // disposeBackdrop() bumps the counter while an await is in flight.
  const generation = backdropGeneration;
  const isStaleGeneration = (): boolean => generation !== backdropGeneration;

  const idb = deps.idb ?? defaultBackdropIdb;
  const fetchFn = deps.fetchFn ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const workerFactory = deps.workerFactory ?? defaultWorkerFactory;
  const nowMs = now();

  setSnapshot({ status: 'checking' }, nowMs);

  let cached: BackdropCacheEntry | null = null;
  try {
    cached = await idb.get();
  } catch {
    cached = null;
  }
  if (isStaleGeneration()) return snapshot;

  const haltUntil = cached?.haltUntilMs ?? 0;
  const fresh =
    cached !== null &&
    cached.elements.length > 0 &&
    cached.fetchedAtMs > 0 &&
    nowMs - cached.fetchedAtMs < BACKDROP_CACHE_TTL_MS;

  /**
   * Load `elements` into the worker and, on survivors, put + start + go live.
   * Resolves true iff the backdrop went live; false on every early exit
   * (stale generation, worker unavailable/crashed, zero survivors). The
   * FRESH-CACHE caller uses false-on-zero-survivors to fall through to the
   * fetch path instead of terminally returning the off snapshot; all other
   * callers ignore the value and the off snapshot set here stays terminal.
   */
  const goLive = async (
    elements: PlainOmmObject[],
    source: 'fetch' | 'cache',
    fetchedAtMs: number,
    isStale: boolean,
  ): Promise<boolean> => {
    if (isStaleGeneration()) return false;
    const w = spawnWorker(workerFactory);
    if (!w) {
      liveElements = null;
      setSnapshot({
        status: 'off',
        offReason: workerDeadForSession ? 'worker-crashed' : 'worker-unavailable',
        source: null,
        count: 0,
        stale: false,
        fetchedAtMs,
      }, now());
      return false;
    }
    let readyCount: number;
    try {
      const ready = await loadElementsIntoWorker(w, elements);
      readyCount = ready.count;
    } catch {
      if (isStaleGeneration()) return false;
      // A load rejection means the worker reported an error (message or
      // crash): latch dead-for-session so the label and the fresh-cache
      // fallthrough predicate agree — without this, an {type:'error'}
      // MESSAGE labelled worker-crashed here still let the fallthrough
      // predicate pass to fetch. The zero-survivor fresh-cache fallthrough
      // returns normally (not via this catch), so it is unaffected.
      workerDeadForSession = true;
      liveElements = null;
      setSnapshot(
        { status: 'off', offReason: 'worker-crashed', source: null, count: 0, stale: false, fetchedAtMs },
        now(),
      );
      return false;
    }
    if (isStaleGeneration()) return false;
    // The worker's surviving-record count is the truth: pre-parse
    // elements.length can overstate it when every record fails parse.
    // Zero survivors is terminal-off for the fetch/halt/stale fallbacks, but
    // the FRESH-CACHE caller falls through to fetch on false (see below) —
    // a set cached <2h ago can still parse to zero under a tightened worker
    // parse or epoch expiry, and must not dead-end the backdrop until TTL.
    if (readyCount === 0) {
      liveElements = null;
      setSnapshot(
        { status: 'off', offReason: 'no-elements', source: null, count: 0, stale: false, fetchedAtMs },
        now(),
      );
      return false;
    }
    liveElements = elements;
    // Start the 1 Hz ticker in the worker (first tick posts immediately) —
    // ordered BEFORE the live transition so a dispose landing between the
    // awaits can never leave a live snapshot with no ticker or vice versa.
    //
    // On the fetch path (source 'fetch'), persist ONLY now that the worker
    // confirmed survivors (readyCount > 0 — the 0 case returned above). The
    // put sits between the two generation guards so a dispose landing during
    // the await aborts before going live; the put itself landing after
    // dispose stays benign, same as the halt-put: it can only persist a set
    // the worker already validated. A zero-survivor fetch therefore never
    // poisons the cache with a fresh empty entry suppressing refetch ≤2 h,
    // and a stale cached entry keeps its old fetchedAtMs (still stale), so
    // the next mount re-fetches through the csv filter again.
    if (source === 'fetch' && !isStaleGeneration()) {
      try {
        await idb.put({ elements, fetchedAtMs, haltUntilMs: 0 });
      } catch {
        /* cache write best-effort — live rendering does not depend on it */
      }
      if (isStaleGeneration()) return false;
      // A worker crash DURING the put await latches workerDeadForSession,
      // terminates the worker and sets off/worker-crashed (the 'error'
      // handler) — but the generation can still be current, so without this
      // guard the continuation below would post start to the terminated
      // worker and flip the snapshot live: a permanently live-badged corpse
      // (zero ticks ever arrive, the latch blocks any respawn). `worker !== w`
      // covers the same crash via the module reference being nulled.
      if (workerDeadForSession || worker !== w) return false;
    }
    workerSeq += 1;
    w.postMessage({ type: 'start', id: workerSeq, epochMs: now() });
    setSnapshot(
      { status: 'live', offReason: null, source, stale: isStale, fetchedAtMs, count: readyCount },
      now(),
    );
    startBadgeTicker();
    return true;
  };

  if (fresh && cached) {
    const wentLive = await goLive(cached.elements, 'cache', cached.fetchedAtMs, false);
    // Fresh-cache zero-survivor falls through to fetch: a set cached <2h ago
    // can parse to 0 survivors under a tightened worker parse or epoch
    // expiry, and must not dead-end the backdrop until the entry ages past
    // TTL while a healthy network sits unconsulted. Only the zero-survivor
    // outcome falls through — generation-abort, worker-unavailable and
    // worker-crashed stay terminal (return the snapshot as-is). On
    // fallthrough the halt guard below still applies; a zero-survivor
    // fetch stays terminal-off and never overwrites the fresh entry (the
    // success put only runs after survivor confirmation).
    if (wentLive || isStaleGeneration() || workerDeadForSession || !worker) {
      return snapshot;
    }
  }

  // Halted (persisted 5xx window): never fetch. Serve stale cache if we have
  // one (badged), otherwise OFF-halted.
  if (haltUntil > nowMs) {
    if (cached && cached.elements.length > 0) {
      await goLive(cached.elements, 'cache', cached.fetchedAtMs, true);
    } else {
      setSnapshot({ status: 'off', offReason: 'halted' }, nowMs);
    }
    return snapshot;
  }

  setSnapshot({ status: 'fetching' }, now());
  let elements: PlainOmmObject[] | null = null;
  let is5xx = false;
  try {
    const res = await fetchFn(celestrakUrl(), {
      headers: { 'Accept-Encoding': 'gzip' },
    });
    if (isStaleGeneration()) return snapshot;
    if (res.status >= 500 && res.status < 600) {
      is5xx = true;
      throw new Error(`backdrop fetch HTTP ${res.status}`);
    }
    if (!res.ok) {
      throw new Error(`backdrop fetch HTTP ${res.status}`);
    }
    const text = await res.text();
    if (isStaleGeneration()) return snapshot;
    const parsed = csvToOmm(text, BACKDROP_MAX_OBJECTS);
    if (parsed.elements.length === 0) {
      throw new Error('backdrop fetch returned no usable elements');
    }
    elements = parsed.elements;
  } catch {
    elements = null;
  }
  if (isStaleGeneration()) return snapshot;

  if (elements === null) {
    if (is5xx) {
      // Persist the halt so a reload inside the window still refuses.
      try {
        await idb.put({
          elements: cached?.elements ?? [],
          fetchedAtMs: cached?.fetchedAtMs ?? 0,
          haltUntilMs: nowMs + BACKDROP_HALT_MS,
        });
      } catch {
        /* persistence best-effort; in-session state still halts */
      }
      if (isStaleGeneration()) return snapshot;
    }
    if (cached && cached.elements.length > 0) {
      await goLive(cached.elements, 'cache', cached.fetchedAtMs, true);
    } else {
      setSnapshot(
        {
          status: 'off-error',
          offReason: is5xx ? 'halted' : 'fetch-failed',
          source: null,
          count: 0,
          stale: false,
        },
        now(),
      );
    }
    return snapshot;
  }

  const fetchedAtMs = now();
  // Persist only after the worker confirms survivors, inside goLive
  // (readyCount > 0): putting the freshly fetched set here, before goLive,
  // would poison the cache with a fresh empty entry when every record fails
  // the worker parse, suppressing refetch for ≤2 h.
  await goLive(elements, 'fetch', fetchedAtMs, false);
  return snapshot;
}

/**
 * Terminate the worker and reset the session latch (unmount/off path).
 * Bumps the generation FIRST so any in-flight ensureBackdrop continuation
 * aborts at its next await instead of spawning a worker or going live
 * after disposal; resets the snapshot to off/flag-off so the badge never
 * claims "live" for a disposed backdrop.
 */
export function disposeBackdrop(): void {
  backdropGeneration += 1;
  ensured = false;
  liveElements = null;
  stopBadgeTicker();
  if (pendingReady) {
    const p = pendingReady;
    pendingReady = null;
    p.reject(new Error('backdrop disposed'));
  }
  if (worker) {
    try {
      worker.postMessage({ type: 'stop', id: ++workerSeq });
    } catch {
      /* worker may already be gone */
    }
    try {
      worker.terminate();
    } catch {
      /* already gone */
    }
    worker = null;
  }
  snapshot = offFlagOffSnapshot(snapshot.revision + 1, Date.now());
  for (const l of [...listeners]) {
    try {
      l();
    } catch (err) {
      console.error('[backdropLoader] subscriber failed', err);
    }
  }
}
