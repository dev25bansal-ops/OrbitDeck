/**
 * W60 sessionStore seam: rooms/sessionStore.ts — Redis/PG snapshot + WAL rpush/ltrim + delete/quit.
 *
 * Extracted verbatim from server.ts (RoomSession, SessionStore, InMemorySessionStore,
 * ReadThroughRedisClient, RedisSessionStore, serialize/deserializeSession, getPgPool,
 * redis health). Import paths adjusted one level deeper (rooms/ -> ../ & ../../../).
 * Behavior and metrics identical; server.ts re-exports this module so tests that import
 * via src/server.js keep working.
 *
 * Three adaptations vs a pure byte-move (see server.ts diff):
 *  1. redisHealth is now surfaced via getRedisHealth() (a moved `let` cannot be re-exported by value).
 *  2. pgPoolPromise is now surfaced via closePgPool() for shutdown.
 *  3. activeSessions instantiation stays in server.ts — ES module imports are hoisted,
 *     so `new RedisSessionStore()` here would evaluate before dotenv.config() and miss REDIS_URL.
 */

import { log } from '../logger.js';
import type { JournalEvent, JournalMirrorSample, RoomJournal } from '../../../shared/missionJournal.js';

export interface RoomSession {
  roomId: string;
  scenarioId: string;
  spacecraftId: string;
  instructorSocketId?: string;
  // W53 (audit B-6): the operatorId currently holding the instructor seat.
  // `createdBy` never changes (the reclaim contract keeps rooms reusable);
  // this records who actually leads the room right now, and a handover is
  // journaled so the evidence bundle shows the succession.
  instructorOperatorId?: string;
  // W56 (audit item 1): EXPLICIT handover authorization. `createdBy` never
  // changes, so "who may lead this room after the current instructor drops"
  // cannot be answered by it alone — the deployed reclaim contract
  // (gateCodes.test.ts:5-17) deliberately lets ANY instructor claim an
  // instructor-less room. This field is the opt-in narrowing of that: an
  // instructor who is neither `createdBy` nor listed here may NOT take over,
  // even on a free seat. Undefined/empty ⇒ the original reclaim contract
  // applies unchanged, which is what keeps every pre-existing case green.
  //
  // `grantedTo` is an ALLOWLIST of operatorIds; `revoked` is a durable denial
  // that outranks it, so a revoke can never be undone by re-adding to
  // `grantedTo`. Both are explicit: nothing is authorized by omission.
  handover?: {
    /** operatorIds explicitly authorized to take the instructor seat. */
    grantedTo: string[];
    /** operatorIds explicitly denied — wins over grantedTo. */
    revoked: string[];
    /** who authorized the handover (accountability in the journal). */
    grantedBy: string;
    grantedAt: number;
  };
  traineeSocketIds: string[];
  activeFaults: string[];
  sessionStartTime: number;
  // SRV-M8 fix: wall-clock creation time. sessionStartTime is consumed by the
  // client for mission-elapsed time; createdAt drives the stale-room sweep so
  // the two lifetimes can evolve independently.
  createdAt: number;
  createdBy: string;
  // ENH-07: host-authoritative multiplayer. The hosting console (any member
  // seat) owns the physics twin and streams host_state mirrors; non-host
  // seats receive room-wide mirror_state events. Tracking the host seat lets
  // the relay skip echoing mirrors back to the host and lets host_command
  // intents be addressed; on disconnect the seat is released so any member
  // can claim hosting.
  hostSocketId?: string;
  hostedBy?: string;
  // ADV-02: session journal (recording for the Mission Theater debrief).
  journal: RoomJournal;
  /** ADV-02: shared seq counter for ALL journal entries (events + mirrors) —
   *  the chain seals in true append order, so verification merges on it. */
  journalSeq: number;
  /** ADV-02: last 1 Hz mirror-sample wall-clock (sampling gate). */
  lastMirrorSampleAtMs?: number;
  /** ADV-02: operatorIds entitled to read the journal (seats + creator). */
  journalReaders: Set<string>;
}

// I8: Session store abstraction — in-memory default, pluggable Redis/PG via env
// Enable: REDIS_URL=redis://:pass@host:6379 + PG_URL=postgres://...
export interface SessionStore {
  get(roomId: string): RoomSession | undefined;
  set(roomId: string, s: RoomSession): void;
  delete(roomId: string): void;
  size(): number;
  values(): IterableIterator<RoomSession>;
  has(roomId: string): boolean;
}
export class InMemorySessionStore implements SessionStore {
  private map = new Map<string, RoomSession>();
  get(id: string) { return this.map.get(id); }
  set(id: string, s: RoomSession) { this.map.set(id, s); }
  delete(id: string) { this.map.delete(id); }
  size() { return this.map.size; }
  values() { return this.map.values(); }
  has(id: string) { return this.map.has(id); }
}
// I8: Redis-backed store (optional, falls back to memory if REDIS_URL not set or ioredis missing)
// Q-03: typed shapes for the dynamically imported modules. The `await import(...)`
// returns `any` at the call site; these interfaces let us drop the `as unknown`
// casts on the imported module shape and catch field typos at compile time.
export interface IoRedisModule {
  default: new (url: string) => IoRedisClient;
}
export interface IoRedisClient {
  // W44: `get` backs the read-through cache in RedisSessionStore below.
  get: (key: string) => Promise<string | null>;
  set: (key: string, value: string, mode: string, ttl: number) => Promise<unknown>;
  del: (key: string) => Promise<unknown>;
  duplicate: () => IoRedisClient;
  // SRV-L3/L14: needed to attach the health 'error'/'ready' listeners below.
  on: (event: string, listener: (...args: unknown[]) => void) => unknown;
}
// W44: minimal async Redis surface the read-through cache needs. The
// RedisSessionStore constructor accepts an injected implementation so tests
// can exercise the read-through path without a real Redis.
// S2 serialization note: RoomSession is ALMOST plain JSON, but journalReaders
// is a Set<string> — JSON.stringify(Set) silently yields `{}`, so a naive
// round-trip dropped every journal reader and hydrate() handed back a session
// whose journalReaders.has(...) crashed the membership-gated routes. set() and
// hydrate() therefore go through serializeSession/deserializeSession below,
// which map the Set to/from a string[] explicitly.
export interface ReadThroughRedisClient {
  get: (key: string) => Promise<string | null>;
  set: (key: string, value: string, mode: string, ttl: number) => Promise<unknown>;
  // W59/ISS-03: variadic to match real Redis DEL, so tearing a room down can
  // drop its session key AND its orphaned WAL in one round-trip. A test double
  // declaring `del(key)` still satisfies this (a single-arg function is
  // assignable to a rest-param signature).
  del: (key: string, ...moreKeys: string[]) => Promise<unknown>;
  // W56 (audit item 5, the real O(n²)): append-only WAL primitives
  // (RPUSH/LRANGE). OPTIONAL — a client that omits them (every W44 injected
  // test double included) falls back to the full-snapshot write, which is the
  // exact pre-W56 behaviour. Optionality is what keeps this additive: no new
  // requirement is imposed on any existing caller.
  rpush?: (key: string, value: string) => Promise<unknown>;
  lrange?: (key: string, start: number, stop: number) => Promise<string[]>;
  // W59/ISS-03: LTRIM is what actually bounds the WAL — see appendWal. Optional
  // for the same reason rpush/lrange are: a client that omits it keeps the
  // pre-W59 unbounded behaviour rather than breaking, so existing injected test
  // doubles need no change.
  ltrim?: (key: string, start: number, stop: number) => Promise<unknown>;
}
/** One journal append, as written to the WAL: self-describing enough to replay
 *  without re-reading the journal, and `chainHeadAfter` makes the replayed head
 *  EXACT rather than a recomputation that could drift from the writer. */
export interface JournalWalEntry {
  seq: number;
  kind: 'event' | 'mirror';
  payload: JournalEvent | JournalMirrorSample;
  chainHeadAfter: string;
  ts: number;
}
// SRV-L3/L14: shared Redis client health, surfaced on /api/health as
// 'ok' | 'down' | 'disabled'. ioredis emits 'error' on every failed reconnect
// attempt, so the listeners log once per state change instead of per event.
let redisHealth: 'ok' | 'down' | 'disabled' = process.env.REDIS_URL ? 'ok' : 'disabled';
export function getRedisHealth(): 'ok' | 'down' | 'disabled' { return redisHealth; }
function setRedisHealth(state: 'ok' | 'down'): void {
  if (redisHealth === state) return;
  redisHealth = state;
  log.warn({ state }, `[Redis] health -> ${state}`);
}
export function watchRedisClient(client: IoRedisClient): void {
  client.on('error', () => setRedisHealth('down'));
  client.on('ready', () => setRedisHealth('ok'));
}
export interface PgModule {
  Pool: new (config: { connectionString: string }) => PgPool;
}
export interface PgPool {
  query: (sql: string, params: unknown[]) => Promise<unknown>;
}
export interface SocketIoRedisAdapterModule {
  createAdapter: (pub: IoRedisClient, sub: IoRedisClient) => unknown;
}
// W44 read-through design: the SessionStore interface is synchronous (every
// internal call site — join_room, inject_anomaly, deleteSession, canJoinRoom —
// reads it without await), so get()/has() cannot await Redis. Instead, on a
// local miss or a stale read-hydrated entry they kick off `hydrate()`
// fire-and-forget; the next call after the Redis round-trip sees the value.
// Entries written by set() are locally authoritative (no TTL); entries
// hydrated from Redis get a short READ_TTL_MS freshness window so writes made
// on another instance converge instead of being shadowed forever. Concurrent
// misses share one in-flight promise (`pending` map) so a join storm costs one
// Redis GET, not N.
// S2 (Redis Set serialization): RoomSession.journalReaders is a Set<string>.
// JSON.stringify(Set) silently produces `{}` and JSON.parse cannot restore a
// Set, so a naive round-trip through Redis dropped every journal reader and
// hydrate() returned a session whose journalReaders.has(...) crashed the
// membership-gated routes (journal GET, federated rounds). These two helpers
// are the ONLY serialization path for session payloads: the Set is stored as
// a plain string[] under the same key and rebuilt on read. Unknown shapes
// degrade to null (treated as a cache miss by hydrate()).
export function serializeSession(s: RoomSession): string {
  return JSON.stringify({ ...s, journalReaders: Array.from(s.journalReaders ?? []) });
}
export function deserializeSession(raw: string): RoomSession | null {
  try {
    const parsed = JSON.parse(raw) as RoomSession & { journalReaders?: unknown };
    if (!parsed || typeof parsed !== 'object' || typeof parsed.roomId !== 'string') return null;
    parsed.journalReaders = new Set<string>(
      Array.isArray(parsed.journalReaders) ? parsed.journalReaders.filter((x): x is string => typeof x === 'string') : []
    );
    return parsed;
  } catch {
    return null;
  }
}

// SRV-H3 fix: module-level lazy pg Pool singleton. Previously every
// RedisSessionStore.set() with PG_URL set constructed a fresh Pool (dynamic
// import + `new Pool(...)`), leaking one pool per session write — each pool
// keeps idle clients and timers alive. One process-wide pool is created on
// first use and reused for every subsequent write.
let pgPoolPromise: Promise<PgPool> | null = null;
export function getPgPool(): PgPool {
  if (!pgPoolPromise) {
    const pgUrl = process.env.PG_URL as string;
    const created: Promise<PgPool> = import('pg').then((mod: unknown) => {
      const Pool = (mod as PgModule).Pool;
      return new Pool({ connectionString: pgUrl });
    });
    created.catch(() => { pgPoolPromise = null; }); // allow retry after a failed import
    pgPoolPromise = created;
  }
  const poolPromise = pgPoolPromise;
  return {
    // PgPool is the sync-query interface the store uses; the singleton wraps
    // the async pool creation so the first write races are absorbed by the
    // shared promise (later writes reuse the resolved pool).
    query: (sql: string, params: unknown[]) => poolPromise.then((p) => p.query(sql, params)),
  };
}

export class RedisSessionStore implements SessionStore {
  private mem = new Map<string, RoomSession>(); // local shadow + TTL
  private expiry = new Map<string, number>(); // W44: freshness window for hydrated entries
  private pending = new Map<string, Promise<RoomSession | undefined>>(); // W44: in-flight dedup
  // AUTH-AUDIT (delete/hydrate race): per-room generation counter. get()/has()
  // fire hydrate() in the background and the Redis round-trip can span a
  // delete(); without this guard the in-flight hydrate would resurrect a
  // deleted room into `mem` inside the 15s READ_TTL window, re-admitting it.
  // set()/delete() bump the counter; hydrate() captures it before the Redis
  // read and discards the result if it moved. The entry is dropped when the
  // in-flight hydrate settles and the room is absent locally, so the map
  // stays bounded by in-flight hydrates rather than room-lifetime.
  private generations = new Map<string, number>();
  private bumpGeneration(id: string): void {
    this.generations.set(id, (this.generations.get(id) ?? 0) + 1);
  }
  private redis: ReadThroughRedisClient | null = null;
  private readonly readTtlMs: number;
  // W44: freshness window for entries hydrated from Redis. Overridable in
  // tests (real Redis stays at the default).
  static readonly READ_TTL_MS = 15_000;
  // ─── W56 (audit item 5): append-only WAL + coalesced snapshot ─────────────
  // The journal append path used to re-serialize the ENTIRE session (journal
  // included) per entry — O(N²) bytes for N appends. These fields make an append
  // O(1) (push one WAL record) while keeping the full snapshot as the recovery
  // base, coalesced behind a timer instead of written per event. A room has an
  // unflushed snapshot iff it holds a walTimers entry below — that Map is the
  // sole pending-flush tracker. A prior `walPending` Set ("rooms with unflushed
  // WAL appends") was dead: it was only ever cleared/deleted, never populated or
  // read, so removing it (and its clears) changes no observable behaviour — the
  // WAL lifecycle is verified unchanged by tests/walBounding.test.ts.
  private readonly walTimers = new Map<string, NodeJS.Timeout>();
  /** journalSeq as of the last FULL snapshot for a room — the high-water mark
   *  that tells `set()` whether the incoming state carries new journal appends
   *  (a WAL delta is owed) or only non-journal mutations (snapshot directly). */
  private readonly lastSnapshottedSeq = new Map<string, number>();
  private closed = false;
  /** Snapshot coalescing window. Every journal append inside one window writes
   *  ONE snapshot for the room, so snapshot cost is O(N/window) not O(N). */
  static readonly SNAPSHOT_COALESCE_MS = 1_000;
  /** W59/ISS-03: how many WAL entries to RETAIN behind the write head.
   *
   *  The WAL exists so a journal append is one RPUSH instead of a full snapshot
   *  write, and `appendWal` trims to this many newest entries (via LTRIM, when
   *  the client implements it — see the interface note on `ltrim` below). Trimming exactly
   *  at the snapshot high-water mark would need an LLEN round-trip per append to
   *  convert a sequence number into an index — which would put back the per-entry
   *  network cost the WAL removes.
   *
   *  256 is chosen to sit comfortably ABOVE the largest burst a single
   *  coalescing window can produce: MAX_JOURNAL_EVENTS caps a room at 10 000
   *  entries, but between two snapshots at most one window's worth of appends
   *  (SNAPSHOT_COALESCE_MS) can be outstanding. At the 10 Hz host-mirror rate a
   *  1 s window yields ~10 mirror samples, so 256 retains more than an order of
   *  magnitude of headroom. The cost of the slack is bounded redundant replay
   *  on recovery; the cost of setting it too low would be losing an entry that
   *  no snapshot yet covers. */
  static readonly WAL_SLACK_ENTRIES = 256;
  constructor(injectedClient?: ReadThroughRedisClient, opts?: { readTtlMs?: number }) {
    this.readTtlMs = opts?.readTtlMs ?? RedisSessionStore.READ_TTL_MS;
    if (injectedClient) {
      // W44: test injection — no REDIS_URL / dynamic import needed.
      this.redis = injectedClient;
      return;
    }
    const url = process.env.REDIS_URL;
    if (url) {
      // Q-03: type-checked dynamic import. The shape of `mod` is constrained by
      // the IoRedisModule interface above, so we no longer need the
      // `as unknown as { default: ... }` cast and any drift in the field names
      // will surface at compile time.
      import('ioredis').then((mod: unknown) => {
        const Redis = (mod as IoRedisModule).default;
        const client = new Redis(url);
        // SRV-L3/L14: track connection health for /api/health.
        watchRedisClient(client);
        this.redis = client;
        log.info({ url: url.replace(/:[^@]+@/, ':***@') }, '[SessionStore] Redis connected');
        // Hydrate on reconnect: SCAN keys orbitdeck:session:*
      }).catch(() => log.warn('[SessionStore] ioredis not installed — falling back to memory'));
    }
  }
  /**
   * W44: read-through. On a fresh local hit, returns the cached value without
   * touching Redis. On a miss (or a hydrated copy past its TTL), fetches from
   * Redis, JSON-parses into the local cache with a fresh TTL window, and
   * returns the value. Concurrent callers share one in-flight promise.
   * get()/has() call this fire-and-forget because the SessionStore interface
   * they implement is synchronous.
   */
  async hydrate(id: string): Promise<RoomSession | undefined> {
    const exp = this.expiry.get(id);
    if (this.mem.has(id) && (exp === undefined || exp > Date.now())) return this.mem.get(id);
    const inflight = this.pending.get(id);
    if (inflight) return inflight;
    const gen = this.generations.get(id) ?? 0;
    const p = (async () => {
      try {
        const raw = this.redis ? await this.redis.get(`orbitdeck:session:${id}`) : null;
        // A set()/delete() while the Redis read was in flight moved the
        // generation: the value just read is stale relative to local intent
        // (or the room was deleted locally and the authoritative copy may not
        // reflect that yet). Discard it instead of resurrecting the room.
        if ((this.generations.get(id) ?? 0) !== gen) return undefined;
        if (raw == null) {
          // Deleted (or never written) on the authoritative store — drop any
          // stale local shadow so a later get()/has() sees the miss.
          this.mem.delete(id);
          this.expiry.delete(id);
          return undefined;
        }
        const s = deserializeSession(raw);
        if (!s) {
          // Malformed payload — treat as a miss and drop any stale shadow.
          this.mem.delete(id);
          this.expiry.delete(id);
          return undefined;
        }
        this.mem.set(id, s);
        this.expiry.set(id, Date.now() + this.readTtlMs);
        return s;
      } catch {
        // Redis down — treat as a miss; the 15s TTL bounds any stale shadow a
        // concurrent delete could theoretically race back into the map.
        return undefined;
      } finally {
        this.pending.delete(id);
        // Generation entries are only needed while a hydrate is in flight or
        // the room is present; drop dead entries so deleted room ids do not
        // accumulate one counter forever.
        if (!this.mem.has(id) && !this.pending.has(id)) this.generations.delete(id);
      }
    })();
    this.pending.set(id, p);
    return p;
  }
  get(id: string): RoomSession | undefined {
    const exp = this.expiry.get(id);
    if (this.mem.has(id) && (exp === undefined || exp > Date.now())) return this.mem.get(id);
    // Miss or stale hydrated copy: warm the cache in the background. This call
    // still returns the current local answer (undefined on a hard miss); the
    // dedup'd hydrate makes the value visible to the next call.
    void this.hydrate(id);
    return this.mem.get(id);
  }
  /** Write the full session snapshot (recovery base) for a room. */
  private writeSnapshot(id: string, s: RoomSession): void {
    // W44: locally written — authoritative, no read-through TTL needed.
    // Async persist (fire-and-forget) with 24h TTL. S2: serializeSession maps
    // the journalReaders Set to a string[] (JSON.stringify(Set) yields `{}`).
    this.redis?.set(`orbitdeck:session:${id}`, serializeSession(s), 'EX', 86400).catch(()=>{});
    // PG hook (if PG_URL set) — INSERT INTO sessions (room_id, scenario_id, spacecraft_id, created_by, payload) ...
    // SRV-H3 fix: the pg Pool is a module-level lazy singleton (getPgPool
    // below). The old code constructed a fresh Pool per set() call, leaking
    // one pool (and its idle-client timers) per session write.
    if (process.env.PG_URL) {
      const pool = getPgPool();
      pool.query('INSERT INTO sessions (room_id, payload) VALUES ($1,$2) ON CONFLICT (room_id) DO UPDATE SET payload=$2', [id, serializeSession(s)]).catch(()=>{});
    }
  }
  /** Schedule a coalesced snapshot for a room. Repeated appends inside one
   *  window collapse into a SINGLE full write, which is what turns the
   *  snapshot cost from O(N) writes into O(N/window). */
  private scheduleSnapshot(id: string, s: RoomSession): void {
    if (this.walTimers.has(id)) return; // a flush is already pending for this room
    const timer = setTimeout(() => {
      this.walTimers.delete(id);
      const latest = this.mem.get(id);
      if (latest) {
        // Advance the high-water mark so later set() calls for this room know
        // the snapshot now covers every journal entry written so far.
        this.lastSnapshottedSeq.set(id, latest.journalSeq);
        this.writeSnapshot(id, latest);
      }
    }, RedisSessionStore.SNAPSHOT_COALESCE_MS);
    // Never hold the process open for a snapshot.
    timer.unref?.();
    this.walTimers.set(id, timer);
  }
  /** Append-only WAL write. Returns false when the client has no WAL support,
   *  so the caller falls back to the full snapshot (pre-W56 behaviour). */
  private appendWal(id: string, entry: JournalWalEntry): boolean {
    const rpush = this.redis?.rpush;
    if (!rpush || !this.redis) return false;
    const key = `orbitdeck:wal:${id}`;
    rpush(key, JSON.stringify(entry)).catch(() => {});
    // W59/ISS-03: bound the WAL. This comment USED to describe a trim that was
    // never implemented — `appendWal` only ever called `rpush`, and there was no
    // `LTRIM` anywhere in src/server, so `orbitdeck:wal:<id>` grew by one entry
    // per journal append for the room's whole life AND was never deleted on
    // teardown. A long-running deployment accumulated orphaned lists in Redis
    // with no cap and no owner.
    //
    // `LTRIM key -K -1` keeps the K newest entries and drops the rest from the
    // head. That is the right end to trim: the list is append-only, so the head
    // holds the oldest entries and the tail the newest.
    //
    // Dropping the head is safe precisely because the SNAPSHOT is the recovery
    // base and it advances behind the WAL (lastSnapshottedSeq). Any entry older
    // than WAL_SLACK_ENTRIES is, by construction, already covered by a newer
    // snapshot — so the trim can never remove the only copy of a journal event.
    //
    // The slack is what makes this O(1) per append: the exact trim bound would
    // need an LLEN round-trip to index by `seq`, which would reintroduce the
    // per-append network cost the WAL exists to eliminate. Slack costs a bounded
    // amount of redundant replay on recovery and bounds memory without it.
    //
    // Fire-and-forget and error-swallowing to match the rpush above: the WAL is
    // an optimisation, so a failed trim degrades to the old unbounded behaviour
    // and never to data loss (the snapshot remains authoritative).
    const ltrim = this.redis?.ltrim;
    if (ltrim) ltrim(key, -RedisSessionStore.WAL_SLACK_ENTRIES, -1).catch(() => {});
    return true;
  }
  set(id: string, s: RoomSession) {
    this.bumpGeneration(id);
    this.mem.set(id, s);
    // W44: locally written — authoritative, no read-through TTL needed.
    this.expiry.delete(id);
    // W56: non-journal mutations (seat join/leave, host seat, fault set) must
    // still be reflected in the durable copy immediately — there is no WAL delta
    // for them, so they write the snapshot directly.
    const journalDelta = s.journalSeq - (this.lastSnapshottedSeq.get(id) ?? 0);
    const hasDelta = journalDelta > 0;
    if (hasDelta && this.appendWal(id, this.pendingWalEntry(id, s))) {
      // O(1) append + coalesced snapshot.
      this.scheduleSnapshot(id, s);
    } else {
      // No WAL support, or a non-journal mutation: write the snapshot now.
      this.lastSnapshottedSeq.set(id, s.journalSeq);
      this.writeSnapshot(id, s);
    }
  }
  /** Build the WAL delta for the most recent journal append on this room. */
  private pendingWalEntry(id: string, s: RoomSession): JournalWalEntry {
    const lastEvent = s.journal.events[s.journal.events.length - 1];
    const lastMirror = s.journal.mirrors[s.journal.mirrors.length - 1];
    const useMirror = lastMirror !== undefined
      && (lastEvent === undefined || lastMirror.seq > lastEvent.seq);
    const payload = useMirror ? lastMirror : lastEvent;
    if (!payload) {
      // Defensive: a delta was computed but no entry exists (should be
      // unreachable). Fall back to a snapshot rather than write a hole.
      this.lastSnapshottedSeq.set(id, s.journalSeq);
      return { seq: s.journalSeq, kind: 'event', payload: null as never, chainHeadAfter: s.journal.chainHead, ts: Date.now() };
    }
    return {
      seq: payload.seq,
      kind: useMirror ? 'mirror' : 'event',
      payload,
      chainHeadAfter: s.journal.chainHead,
      // The two entry kinds carry their timestamp under different fields;
      // `useMirror` (not a `kind` property — JournalMirrorSample has none)
      // is what discriminates them here.
      ts: useMirror ? (payload as JournalMirrorSample).wallClockMs : (payload as JournalEvent).ts,
    };
  }
  delete(id: string) {
    // W44: deleting invalidates the local read-through cache (value + TTL
    // window) AND writes the delete through to Redis, so other instances'
    // next hydrate sees the miss instead of resurrecting the room.
    this.mem.delete(id);
    this.expiry.delete(id);
    // W56: cancel any pending coalesced snapshot and drop the WAL high-water
    // mark, so a room id reused after deletion does not skip its first snapshot.
    const timer = this.walTimers.get(id);
    if (timer) { clearTimeout(timer); this.walTimers.delete(id); }
    this.lastSnapshottedSeq.delete(id);
    this.redis?.del(`orbitdeck:session:${id}`).catch(()=>{});
    // W59/ISS-03: delete the WAL too. The room is being torn down, so its WAL
    // is orphaned — the previous code left `orbitdeck:wal:<id>` in Redis
    // permanently, holding every journal entry ever written for that room. With
    // the LTRIM bound in appendWal the list is bounded in size (for clients that
    // implement LTRIM — real ioredis does; a client that omits LTRIM is still
    // unbounded, the intentional pre-W59 fallback), but without this DEL it is
    // still an unbounded COUNT of dead keys: one per room ever created. `del`
    // takes several keys, so the two deletes are one round-trip.
    const del = this.redis?.del;
    if (del) del(`orbitdeck:session:${id}`, `orbitdeck:wal:${id}`).catch(()=>{});
  }
  // D-21: shutdown hook — quit the Redis client so in-flight writes are not
  // dropped inside the 8s exit window.
  // W56: flush pending coalesced snapshots BEFORE quitting, otherwise every
  // journal append inside the last coalescing window is lost on shutdown —
  // the durable copy would be one window stale exactly when the process exits.
  close(): void {
    this.closed = true;
    for (const [id, timer] of this.walTimers) {
      clearTimeout(timer);
      const latest = this.mem.get(id);
      if (latest) {
        this.lastSnapshottedSeq.set(id, latest.journalSeq);
        this.writeSnapshot(id, latest);
      }
    }
    this.walTimers.clear();
    const client = this.redis as ({ quit?: () => Promise<unknown> } | null) | null;
    client?.quit?.().catch(() => {});
  }
  size() { return this.mem.size; }
  values() { return this.mem.values(); }
  has(id: string) {
    if (this.mem.has(id)) return true;
    // W44: not cached locally — trigger a background read-through so the room
    // (if it exists on the authoritative store) is visible to the next call.
    // The sync interface cannot await the round-trip here.
    void this.hydrate(id);
    return false;
  }
}

/** Shutdown hook: end the lazy pg pool if it was ever created. Called by server.ts closePersistenceResources. */
export async function closePgPool(): Promise<void> {
  if (pgPoolPromise) {
    try {
      const pool = await pgPoolPromise;
      await (pool as unknown as { end?: () => Promise<unknown> }).end?.();
    } catch { /* best effort */ }
  }
}
