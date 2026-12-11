/**
 * Idempotent client outbox — UNWIRED PILOT FOUNDATION.
 *
 * STATUS: dead-until-wired. No production code path imports this module yet;
 * a later integration lane owns wiring it into the AAR / journal / alert send
 * paths and into the server-side `Idempotency-Key` handling, which has not
 * landed. This file is the client store only: it performs no network I/O, has
 * no drain loop, and sends nothing. Dead-until-wired is deliberate — the
 * semantics below are pinned by `idempotentOutbox.test.ts` before any caller
 * depends on them.
 *
 * DELIVERY GUARANTEE: at-least-once. An entry leaves this queue only when the
 * caller explicitly acknowledges server acceptance (`deleteOnAck`). If the
 * send succeeded but the acknowledgement path was interrupted, the entry is
 * retried with the SAME idempotency key and the SAME payload bytes, and the
 * server is expected to dedupe on the key. Duplicates are therefore possible
 * by design; silent loss, from this module's side, is not — with one hard
 * limit:
 *
 *   browser-wipe-before-ack = loss. Entries live in IndexedDB (or in memory
 *   when IndexedDB is unavailable). Clearing site data, an incognito/private
 *   session ending, browser storage eviction, or a wiped profile destroys
 *   unacknowledged entries, and nothing here can recover them. Operators must
 *   be shown the pending count (`list()`) precisely because this window exists.
 *
 * NO TTL, EVER. Entries never time-expire. There is no expiry timestamp, no
 * max-age eviction, and no sweep — an entry stays queued until `deleteOnAck`
 * or until the browser storage itself is wiped (above). `createdAtMs` is a
 * client-clock timestamp used only for the operator "age" display; ordering
 * is by insertion sequence (`seq`), never by the clock, so a skewed device
 * clock can neither expire an entry nor reorder the queue.
 *
 * INTEGRATOR FLOW (for the future wiring lane):
 *   1. Serialize the record to its exact wire bytes (a string) FIRST.
 *   2. `enqueue({ recordType, payload })` — mints the idempotency key, or
 *      dedupes/conflicts against an existing entry for that key.
 *   3. `peek()` → `markInflight(key)` → send payload bytes verbatim with the
 *      idempotency key → on server ack `deleteOnAck(key)`; on a 4xx-class
 *      rejection `markFailedPermanent(key, err)`; on anything else
 *      `markTransientFailure(key, err)` (entry returns to pending in place).
 *   4. Show `list()` in the UI so pending / failed-permanent / conflict state
 *      is operator-visible, never silent.
 *
 * CONCURRENCY: one live `IdempotentOutbox` per browser profile is assumed.
 * Multi-tab coordination (locks, leader election) is out of scope for this
 * pilot; two instances sharing one adapter can race on sequence assignment.
 */
import { sha256HexOfSource } from './scenarioSourceHash';

/** Record kinds the outbox can carry. Adding a kind is a schema change. */
export type OutboxRecordType = 'aar' | 'journal-entry' | 'alert';

/**
 * Raised when the storage adapter rejects a mutation. Distinct type (not a
 * bare adapter error) so a caller cannot miss it: by the time this surfaces,
 * the in-memory entry has already been rolled back to its pre-call state —
 * memory and storage have NOT diverged — and the original adapter error is
 * preserved as `cause`.
 */
export class OutboxPersistenceError extends Error {
  readonly cause: unknown;
  constructor(message: string, cause: unknown) {
    super(message);
    this.name = 'OutboxPersistenceError';
    this.cause = cause;
  }
}

/**
 * Entry lifecycle:
 * - `pending`            — queued, eligible for `peek()`.
 * - `inflight`           — a send attempt has begun (`markInflight`); excluded
 *                          from `peek()` until it acks or fails. If the page
 *                          dies here, the next `init()` recovers it to
 *                          `pending` (at-least-once: the send may or may not
 *                          have reached the server; the server dedupes).
 * - `failed-permanent`   — the server rejected the bytes on a 4xx-class error;
 *                          retrying unchanged bytes will fail again, so the
 *                          entry is parked out of `peek()` until an operator
 *                          calls `retry()`. It is NOT deleted and NOT expired.
 * - `conflict`           — the idempotency key was reused with different bytes
 *                          (or a different record type). The original payload
 *                          is preserved untouched; the entry is parked until
 *                          an operator resolves it (resolution UI is a future
 *                          lane; `retry()` deliberately does not clear it).
 */
export type OutboxEntryState = 'pending' | 'inflight' | 'failed-permanent' | 'conflict';

/** One queued record. Plain serializable data — safe to persist as-is. */
export interface OutboxEntry {
  /** Client-minted UUIDv4; the server-side dedupe key once that work lands. */
  idempotencyKey: string;
  recordType: OutboxRecordType;
  /**
   * The exact string bytes to send. The caller serializes BEFORE enqueue;
   * this module never re-serializes or parses the payload, so a retry sends
   * byte-identical bytes under the same key.
   */
  payload: string;
  /** Sync SHA-256 hex of `payload` (UTF-8), via `sha256HexOfSource`. */
  payloadHash: string;
  /**
   * Enqueue time on the CLIENT clock (device time; may skew). Labelled
   * client-side everywhere it surfaces. Used only for operator age display —
   * never for expiry (there is none) and never for ordering (`seq` orders).
   */
  createdAtMs: number;
  /** Send attempts begun (`markInflight` count). Monotonic; never reset. */
  attempts: number;
  /** Client-clock time the most recent attempt began, if any. */
  lastAttemptAtMs?: number;
  /** Most recent failure message, if any. Retained across `retry()` as history. */
  lastError?: string;
  state: OutboxEntryState;
  /**
   * Client-assigned monotonic insertion sequence. The FIFO order key,
   * persisted with the entry so order survives reloads independent of the
   * (skewable) clock and of storage iteration order.
   */
  seq: number;
  /**
   * When a conflicting reuse of this key was observed, the payload hash of
   * the rejected conflicting bytes. Diagnostic only — the conflicting payload
   * itself is never stored over `payload`.
   */
  conflictingPayloadHash?: string;
}

const RECORD_TYPES: ReadonlySet<string> = new Set(['aar', 'journal-entry', 'alert']);
const ENTRY_STATES: ReadonlySet<string> = new Set(['pending', 'inflight', 'failed-permanent', 'conflict']);

/**
 * A fresh idempotency key: UUIDv4 from `crypto.randomUUID` where available.
 * Fallbacks (older engines, non-secure contexts): `crypto.getRandomValues`,
 * then `Math.random` bytes formatted as a v4 UUID. The fallback paths keep
 * the shape and practical uniqueness, not the cryptographic strength — the
 * key must be unique per logical record, and the server dedupe contract
 * rests on that uniqueness.
 */
export function newIdempotencyKey(): string {
  try {
    if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
      return globalThis.crypto.randomUUID();
    }
  } catch {
    // fall through to the byte-based paths
  }
  const c = typeof globalThis.crypto !== 'undefined' ? globalThis.crypto : undefined;
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === 'function') {
    c.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  // RFC 4122 version-4 / variant bits.
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = (b: Uint8Array, from: number, to: number) =>
    Array.from(b.subarray(from, to), (x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex(bytes, 0, 4)}-${hex(bytes, 4, 6)}-${hex(bytes, 6, 8)}-${hex(bytes, 8, 10)}-${hex(bytes, 10, 16)}`;
}

/**
 * Whether an HTTP error status is a permanent (4xx-class) rejection: resending
 * the identical bytes will be rejected again. 408 (Request Timeout) and 429
 * (Too Many Requests) are 4xx but TRANSIENT — the same bytes may succeed later —
 * so they classify as retryable, as do all 5xx and status-less network errors.
 * Only consulted for actual error responses; 2xx/3xx return false.
 */
export function isPermanentFailureStatus(status: number): boolean {
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
}

function errorMessage(error: string | Error): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Persistence seam. The outbox keeps its authoritative ordering in memory
 * after `init()` and writes every mutation through this adapter, so any
 * backend (IndexedDB, memory, a test fake) only has to store whole entries
 * keyed by `idempotencyKey`. `loadAll()` order is NOT relied on — the outbox
 * sorts by `seq` — but adapters should return entries in insertion order
 * where they can.
 */
export interface OutboxStorageAdapter {
  /** Which backend is actually serving. `memory` = volatile, loss on unload. */
  readonly kind: 'memory' | 'indexeddb';
  /** True only when entries survive a page reload (IndexedDB-backed). */
  readonly persistent: boolean;
  loadAll(): Promise<OutboxEntry[]>;
  /** Upsert one entry by idempotency key. */
  save(entry: OutboxEntry): Promise<void>;
  /** Remove one entry by idempotency key. Called only from `deleteOnAck`. */
  remove(idempotencyKey: string): Promise<void>;
}

function cloneEntry(entry: OutboxEntry): OutboxEntry {
  return { ...entry };
}

function validateEntryShape(value: unknown, where: string): OutboxEntry {
  if (typeof value !== 'object' || value === null) {
    throw new TypeError(`[idempotentOutbox] ${where}: entry is not an object`);
  }
  const e = value as Record<string, unknown>;
  if (
    typeof e.idempotencyKey !== 'string' || e.idempotencyKey === '' ||
    typeof e.recordType !== 'string' || !RECORD_TYPES.has(e.recordType) ||
    typeof e.payload !== 'string' ||
    typeof e.payloadHash !== 'string' ||
    typeof e.createdAtMs !== 'number' ||
    typeof e.attempts !== 'number' ||
    typeof e.seq !== 'number' ||
    typeof e.state !== 'string' || !ENTRY_STATES.has(e.state)
  ) {
    throw new TypeError(`[idempotentOutbox] ${where}: entry "${String(e.idempotencyKey)}" is malformed`);
  }
  // Numeric hardening: typeof alone admits NaN/Infinity/negatives, and one
  // stored `seq: 1e999` (Infinity after a JSON round-trip) would poison the
  // queue's ordering forever. seq/attempts are counters (>= 0 integers);
  // createdAtMs is a client-clock epoch ms (>= 0, may be fractional).
  const finiteNonNegative = (n: number) => Number.isFinite(n) && n >= 0;
  if (
    !finiteNonNegative(e.seq as number) || !Number.isInteger(e.seq) ||
    !finiteNonNegative(e.attempts as number) || !Number.isInteger(e.attempts) ||
    !finiteNonNegative(e.createdAtMs as number) ||
    (e.lastAttemptAtMs !== undefined &&
      (typeof e.lastAttemptAtMs !== 'number' || !finiteNonNegative(e.lastAttemptAtMs))) ||
    (e.lastError !== undefined && typeof e.lastError !== 'string') ||
    (e.conflictingPayloadHash !== undefined && typeof e.conflictingPayloadHash !== 'string')
  ) {
    throw new TypeError(`[idempotentOutbox] ${where}: entry "${String(e.idempotencyKey)}" has invalid numeric or optional fields`);
  }
  // Integrity: the stored hash must be the hash of the stored bytes, or a
  // tampered entry would dedupe against the wrong payload.
  if (e.payloadHash !== sha256HexOfSource(e.payload as string)) {
    throw new TypeError(`[idempotentOutbox] ${where}: entry "${String(e.idempotencyKey)}" payloadHash does not match payload`);
  }
  return value as unknown as OutboxEntry;
}

/**
 * Volatile adapter: entries live in a Map for the page's lifetime and are
 * gone on reload/unload. This is the fallback when IndexedDB is unavailable
 * (e.g. some incognito/private contexts) and the adapter tests inject. Its
 * `snapshot()` / `fromSnapshot()` pair exists so persistence round-trips can
 * be tested without a real IndexedDB.
 */
export class InMemoryOutboxAdapter implements OutboxStorageAdapter {
  readonly kind = 'memory' as const;
  readonly persistent = false;
  private readonly store = new Map<string, OutboxEntry>();

  constructor(initial: readonly OutboxEntry[] = []) {
    for (const entry of initial) {
      // Refuse duplicate keys instead of silently collapsing them via
      // Map.set (review residual R4): a snapshot array carrying the same
      // key twice (different payloads) used to lose the first entry with
      // no signal. fromSnapshot funnels through here, so both paths are
      // covered by this one check.
      if (this.store.has(entry.idempotencyKey)) {
        throw new TypeError(`[idempotentOutbox] duplicate idempotencyKey "${entry.idempotencyKey}" in adapter seed`);
      }
      this.store.set(entry.idempotencyKey, cloneEntry(entry));
    }
  }

  async loadAll(): Promise<OutboxEntry[]> {
    return [...this.store.values()].map(cloneEntry).sort((a, b) => a.seq - b.seq);
  }

  async save(entry: OutboxEntry): Promise<void> {
    this.store.set(entry.idempotencyKey, cloneEntry(entry));
  }

  async remove(idempotencyKey: string): Promise<void> {
    this.store.delete(idempotencyKey);
  }

  /** JSON snapshot of every entry, in insertion order. */
  snapshot(): string {
    const entries = [...this.store.values()].map(cloneEntry).sort((a, b) => a.seq - b.seq);
    return JSON.stringify(entries);
  }

  /** Rebuild an adapter from `snapshot()` output. Throws on malformed input. */
  static fromSnapshot(json: string): InMemoryOutboxAdapter {
    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch (err) {
      throw new TypeError(`[idempotentOutbox] snapshot is not valid JSON: ${errorMessage(err as Error)}`);
    }
    if (!Array.isArray(parsed)) {
      throw new TypeError('[idempotentOutbox] snapshot is not a JSON array of entries');
    }
    return new InMemoryOutboxAdapter(parsed.map((v, i) => validateEntryShape(v, `snapshot[${i}]`)));
  }
}

const OUTBOX_IDB_DB_NAME = 'orbitdeck-outbox';
const OUTBOX_IDB_VERSION = 1;
const OUTBOX_IDB_STORE = 'entries';

/**
 * IndexedDB adapter, guarded on `typeof indexedDB !== 'undefined'`. If the
 * API is absent, or opening the database fails (blocked storage, private
 * mode quirks), every operation transparently delegates to an in-memory
 * adapter instead of throwing — graceful degradation to "volatile for this
 * page only", which the operator surface reports via `persistent: false`.
 *
 * Honesty contract: `kind`/`persistent` report `indexeddb`/`true` ONLY
 * after an open has actually succeeded. Before that (construction through
 * first settle) they report the NOT-YET-PERSISTENT truth — `memory`/`false`
 * — so a UI reading them early can never claim durability that has not been
 * proven. If an open FAILS (error) but has not been blocked, the fallback is
 * sticky for this adapter's lifetime; if the open is BLOCKED, the next
 * operation RETRIES the open (the blocking tab may close), and any entries
 * written to the memory fallback in the meantime are NOT migrated on a
 * later success — retrying recovers persistence for new writes, it does not
 * rewrite history (pilot scope).
 */
export class IndexedDbOutboxAdapter implements OutboxStorageAdapter {
  /**
   * `unopened` until an open settles: `kind`/`persistent` report the
   * not-yet-persistent truth (`memory`/`false`) throughout. `memory` is
   * terminal (hard-error degradation); `blocked` is retryable (see openDb).
   */
  private backend: 'unopened' | 'indexeddb' | 'blocked' | 'memory' = 'unopened';
  private dbPromise: Promise<IDBDatabase | null> | null = null;
  private memoryFallback: InMemoryOutboxAdapter | null = null;

  get kind(): 'memory' | 'indexeddb' {
    return this.backend === 'indexeddb' ? 'indexeddb' : 'memory';
  }

  get persistent(): boolean {
    return this.backend === 'indexeddb';
  }

  private fallback(): InMemoryOutboxAdapter {
    if (!this.memoryFallback) this.memoryFallback = new InMemoryOutboxAdapter();
    return this.memoryFallback;
  }

  private openDb(): Promise<IDBDatabase | null> {
    if (this.backend === 'blocked') {
      this.dbPromise = null; // blocked is retryable: the next operation re-opens
      // Leave 'blocked' SYNCHRONOUSLY, before the new promise exists
      // (review residual R1): `backend` otherwise changes only when an
      // open SETTLES, so every concurrent post-blocked caller saw
      // 'blocked', nulled dbPromise, and spawned its own reopen —
      // orphan connections, and either loser could flip backend back to
      // 'blocked' over a winner's 'indexeddb'. Flipping to 'unopened'
      // here means only the FIRST post-blocked caller reopens; the rest
      // share its promise. 'unopened' reports the same not-yet-
      // persistent memory/false truth as 'blocked' did, so kind/
      // persistent are unchanged for any observer.
      this.backend = 'unopened';
    }
    if (!this.dbPromise) {
      this.dbPromise = new Promise<IDBDatabase | null>((resolve) => {
        if (typeof indexedDB === 'undefined') {
          this.backend = 'memory';
          resolve(null);
          return;
        }
        let settled = false;
        const settle = (db: IDBDatabase | null, outcome: 'indexeddb' | 'blocked' | 'memory') => {
          if (settled) return;
          settled = true;
          this.backend = outcome;
          resolve(db);
        };
        try {
          const request = indexedDB.open(OUTBOX_IDB_DB_NAME, OUTBOX_IDB_VERSION);
          request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains(OUTBOX_IDB_STORE)) {
              db.createObjectStore(OUTBOX_IDB_STORE, { keyPath: 'idempotencyKey' });
            }
          };
          request.onsuccess = () => settle(request.result, 'indexeddb');
          request.onerror = () => settle(null, 'memory');
          request.onblocked = () => settle(null, 'blocked');
        } catch {
          settle(null, 'memory');
        }
      });
    }
    return this.dbPromise;
  }

  private static requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('[idempotentOutbox] IndexedDB request failed'));
    });
  }

  private static transactionDone(tx: IDBTransaction): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('[idempotentOutbox] IndexedDB transaction failed'));
      tx.onabort = () => reject(tx.error ?? new Error('[idempotentOutbox] IndexedDB transaction aborted'));
    });
  }

  async loadAll(): Promise<OutboxEntry[]> {
    const db = await this.openDb();
    if (!db) return this.fallback().loadAll();
    const tx = db.transaction(OUTBOX_IDB_STORE, 'readonly');
    const entries = await IndexedDbOutboxAdapter.requestToPromise(
      tx.objectStore(OUTBOX_IDB_STORE).getAll() as IDBRequest<OutboxEntry[]>,
    );
    return entries.map(cloneEntry).sort((a, b) => a.seq - b.seq);
  }

  async save(entry: OutboxEntry): Promise<void> {
    const db = await this.openDb();
    if (!db) return this.fallback().save(entry);
    const tx = db.transaction(OUTBOX_IDB_STORE, 'readwrite');
    tx.objectStore(OUTBOX_IDB_STORE).put(cloneEntry(entry));
    await IndexedDbOutboxAdapter.transactionDone(tx);
  }

  async remove(idempotencyKey: string): Promise<void> {
    const db = await this.openDb();
    if (!db) return this.fallback().remove(idempotencyKey);
    const tx = db.transaction(OUTBOX_IDB_STORE, 'readwrite');
    tx.objectStore(OUTBOX_IDB_STORE).delete(idempotencyKey);
    await IndexedDbOutboxAdapter.transactionDone(tx);
  }
}

/**
 * The adapter a production caller should inject: IndexedDB when the browser
 * offers it, memory otherwise. The chosen backend is observable via
 * `adapter.kind` / `adapter.persistent` so the UI can warn correctly.
 */
export function createDefaultOutboxAdapter(): OutboxStorageAdapter {
  return typeof indexedDB !== 'undefined' ? new IndexedDbOutboxAdapter() : new InMemoryOutboxAdapter();
}

export interface EnqueueOutboxInput {
  recordType: OutboxRecordType;
  /** Exact wire bytes (already serialized by the caller). Hashed as UTF-8. */
  payload: string;
  /**
   * Optional caller-supplied key (e.g. a record id minted upstream). When
   * omitted, a fresh UUIDv4 is minted. Reusing a key is meaningful: same
   * bytes dedupe, different bytes conflict — see `enqueue`.
   */
  idempotencyKey?: string;
}

export type EnqueueOutboxResult =
  | { outcome: 'enqueued'; entry: OutboxEntry }
  | { outcome: 'deduped'; entry: OutboxEntry }
  | { outcome: 'conflict'; entry: OutboxEntry };

export interface IdempotentOutboxOptions {
  /** Client clock in ms. Injectable for tests; defaults to `Date.now`. */
  now?: () => number;
  /** Key minter. Injectable for tests; defaults to `newIdempotencyKey`. */
  newIdempotencyKey?: () => string;
}

/** Operator-facing per-entry projection. Deliberately excludes payload bytes. */
export interface OutboxOperatorEntryView {
  idempotencyKey: string;
  recordType: OutboxRecordType;
  state: OutboxEntryState;
  attempts: number;
  lastAttemptAtMs: number | null;
  lastError: string | null;
  /** Client-clock enqueue time (device time; may skew). */
  createdAtMs: number;
  /** `generatedAtMs - createdAtMs`, clamped at 0. Display only — never expiry. */
  ageMs: number;
  payloadHash: string;
  /** Present only on conflicted entries: hash of the rejected conflicting bytes. */
  conflictingPayloadHash?: string;
}

/** Operator view of the whole queue. Plain serializable data (JSON-safe). */
export interface OutboxOperatorView {
  /** Client-clock generation time. */
  generatedAtMs: number;
  totalCount: number;
  countByRecordType: Record<OutboxRecordType, number>;
  countByState: Record<OutboxEntryState, number>;
  /** Age of the oldest entry of any state; `null` when the queue is empty. */
  oldestAgeMs: number | null;
  /** Every entry, in FIFO (insertion) order. Payloads are not included. */
  entries: OutboxOperatorEntryView[];
  /** The `failed-permanent` subset, in FIFO order. */
  failedPermanent: OutboxOperatorEntryView[];
  /** The `conflict` subset, in FIFO order. */
  conflicts: OutboxOperatorEntryView[];
}

/**
 * The outbox store. Construct via `createIdempotentOutbox` (loads persisted
 * entries and recovers any `inflight` entries a dead page left behind), or
 * construct + `init()`. All operations persist through the injected adapter
 * before returning, so a returned entry is durable (to the adapter's
 * guarantee) from the caller's point of view. If the adapter REJECTS a
 * mutation, memory is rolled back to the pre-call state and an
 * `OutboxPersistenceError` is thrown — memory and storage never silently
 * diverge (see `persistMutation`); `init()`'s inflight recovery is the one
 * best-effort exception documented there.
 */
export class IdempotentOutbox {
  private readonly adapter: OutboxStorageAdapter;
  private readonly now: () => number;
  private readonly mintKey: () => string;
  private readonly entries = new Map<string, OutboxEntry>();
  private nextSeq = 0;
  private initialized = false;
  /**
   * Per-instance operation mutex (review residuals R2 + G1/G2/G3):
   * EVERY public operation — mutations, reads (get/peek/list), and init() —
   * runs inside this promise chain, and every state precondition is
   * evaluated INSIDE the serialized callback against the then-current
   * entry. Without that, concurrent same-instance calls interleave
   * between an outer guard/read and the locked core: two markInflight
   * calls both pass the pending guard on the same snapshot and double-count
   * attempts; a mark racing deleteOnAck hits the locked core's
   * missing-entry Error instead of the documented undefined; an unchained
   * read observes a mutation memory-first persist has applied but the
   * adapter has not yet confirmed (and may reject and roll back); and an
   * unchained re-init clear()s just-enqueued entries and resets nextSeq
   * (seq reuse) under live ops. Chaining reads is deadlock-safe: the
   * locked read bodies are synchronous clones over the in-memory map —
   * they call no public op and await no adapter — so a read slot can
   * never wait on a mutation that is waiting on it (post-fix call graph:
   * public op → serialized slot → private locked core → adapter
   * save/remove/loadAll; locked cores never call public ops).
   * `init()` chained the same way serializes a RE-init behind live ops;
   * the first init still gates readiness — `initialized` flips only at
   * its end, so ops issued while it is pending throw via assertReady()
   * and never queue across it.
   */
  private opChain: Promise<unknown> = Promise.resolve();

  constructor(adapter: OutboxStorageAdapter, opts: IdempotentOutboxOptions = {}) {
    this.adapter = adapter;
    this.now = opts.now ?? (() => Date.now());
    this.mintKey = opts.newIdempotencyKey ?? newIdempotencyKey;
  }

  /**
   * Load persisted entries (sorted by `seq` for FIFO) and recover `inflight`
   * entries to `pending`: a previous page died between `markInflight` and an
   * outcome, so the send is unknown — at-least-once means resending under the
   * same key and letting the server dedupe. Recovered entries keep their
   * attempt count and position.
   */
  async init(): Promise<this> {
    // Chained (G3): a RE-init racing live ops must not clear()/reset
    // nextSeq underneath them. The first init is the bootstrap — there is
    // nothing before it on the chain, so it still runs immediately; ops
    // issued while it is pending throw via assertReady() (initialized
    // flips only at the end, below) rather than queueing across it.
    return this.serialized(() => this.initLocked());
  }

  /** Lock-free core of `init()`; callers must already hold the chain. */
  private async initLocked(): Promise<this> {
    const loaded = await this.adapter.loadAll();
    // Validate EVERY loaded entry, whatever the adapter: the IndexedDB
    // clone path and a hand-built InMemory adapter both bypass
    // fromSnapshot's shape gate, and one poisoned entry (non-finite seq,
    // tampered payload under a foreign hash, duplicate key) must fail the
    // load loudly here — never enter the queue and corrupt FIFO/dedupe.
    const validated = loaded.map((entry, i) => validateEntryShape(entry, `loadAll[${i}]`));
    const seenKeys = new Set<string>();
    const seenSeqs = new Set<number>();
    for (const entry of validated) {
      if (seenKeys.has(entry.idempotencyKey)) {
        throw new TypeError(`[idempotentOutbox] loadAll: duplicate idempotencyKey "${entry.idempotencyKey}"`);
      }
      seenKeys.add(entry.idempotencyKey);
      // Duplicate seq corrupts FIFO order exactly as a duplicate key
      // corrupts dedupe (review residual R3): two entries sharing one
      // seq have no defined order between them.
      if (seenSeqs.has(entry.seq)) {
        throw new TypeError(`[idempotentOutbox] loadAll: duplicate seq ${entry.seq}`);
      }
      seenSeqs.add(entry.seq);
    }
    const sorted = [...validated].sort((a, b) => a.seq - b.seq);
    this.entries.clear();
    let maxSeq = -1;
    for (const entry of sorted) {
      this.entries.set(entry.idempotencyKey, cloneEntry(entry));
      if (entry.seq > maxSeq) maxSeq = entry.seq;
    }
    this.nextSeq = maxSeq + 1;
    // Inflight recovery is per-entry isolated: one rejected save must not
    // reject the whole init and lose every other loaded entry. A failed
    // recovery save leaves the entry `inflight` in memory (still visible
    // via list()/get(); excluded from peek(), exactly like a live send) —
    // the next init() retries the recovery. Best-effort is honest here:
    // the state is not hidden, and no entry is dropped.
    for (const entry of this.entries.values()) {
      if (entry.state === 'inflight') {
        try {
          await this.adapter.save({ ...cloneEntry(entry), state: 'pending' });
          entry.state = 'pending';
        } catch {
          // keep 'inflight'; see above
        }
      }
    }
    this.initialized = true;
    return this;
  }

  private assertReady(): void {
    if (!this.initialized) {
      throw new Error('[idempotentOutbox] not initialized — await init() (or use createIdempotentOutbox) first');
    }
  }

  /**
   * Run `op` after every previously-chained operation on this instance
   * settles (fulfilled OR rejected — one failed op must not poison the
   * queue for the next). The chain itself never rejects: the caller
   * receives `op`'s own outcome via the returned promise.
   */
  private serialized<T>(op: () => Promise<T>): Promise<T> {
    const result = this.opChain.then(op, op);
    this.opChain = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  /**
   * Strategy note (reviewer findings B1 + G1/G2): memory-first +
   * rollback, NOT persist-first. Concurrent operations are serialized per
   * instance (review residuals R2/G1/G2 — see `serialized`): within any
   * one operation the event loop still interleaves at awaits, but no
   * sibling can observe or mutate the entry between this op's snapshot
   * and its persist/rollback — reads (get/peek/list) are chained too, so
   * no reader can observe the unconfirmed in-memory mutation applied
   * below before the adapter save settles — and every state precondition
   * is (re-)evaluated inside the serialized callback, so guard and locked
   * core decide on the SAME snapshot. The rollback below therefore
   * restores exactly the state this op pre-empted. A persist-first
   * `enqueue` would leave `nextSeq` semantics and concurrent-enqueue
   * determinism (already pinned) at the mercy of adapter latency. So:
   * snapshot the in-memory entry, apply the mutation, persist, and on
   * adapter rejection RESTORE the snapshot (or remove the half-added
   * entry) before rethrowing as `OutboxPersistenceError`. Memory and
   * storage therefore cannot silently diverge: a thrown mutation leaves
   * memory exactly as it was, and the caller who catches (or not) can
   * never be told an operation succeeded that storage rejected — the
   * deleteOnAck-resurrection case in particular: a rejected remove
   * RESTORES the entry in memory, so the caller is never told "acked"
   * while the adapter still holds the bytes.
   *
   * Callers must already hold the instance chain (`serialized`): this
   * lock-free core is what the public wrappers chain onto, and
   * `retryAllFailedPermanent` chains its whole loop once and calls it
   * per entry.
   */
  private async persistMutationLocked(
    idempotencyKey: string,
    mutate: (entry: OutboxEntry) => void,
    opLabel: string,
  ): Promise<OutboxEntry> {
    const entry = this.entries.get(idempotencyKey);
    if (!entry) throw new Error(`[idempotentOutbox] persistMutationLocked on missing entry "${idempotencyKey}"`);
    const snapshot = cloneEntry(entry);
    mutate(entry);
    try {
      await this.adapter.save(cloneEntry(entry));
    } catch (err) {
      const restored = cloneEntry(snapshot);
      this.entries.set(idempotencyKey, restored);
      throw new OutboxPersistenceError(
        `[idempotentOutbox] ${opLabel}: adapter rejected save for key "${idempotencyKey}"; in-memory state rolled back`,
        err,
      );
    }
    return cloneEntry(entry);
  }

  /**
   * Queue a record for delivery.
   * - New key: stored `pending` at the tail of the FIFO; `enqueued`.
   * - Same key + same payload hash + same record type: dedupe no-op;
   *   `deduped` returns the existing entry completely unchanged (including
   *   its state — a matching re-enqueue does not clear a `conflict` or a
   *   `failed-permanent` parking; those need `retry()` / operator action).
   * - Same key + different hash (or different record type): the original
   *   payload is NEVER overwritten. The entry is parked as `conflict` with
   *   the offending hash recorded for diagnosis; `conflict` returns it.
   */
  async enqueue(input: EnqueueOutboxInput): Promise<EnqueueOutboxResult> {
    this.assertReady();
    return this.serialized(() => this.enqueueLocked(input));
  }

  private async enqueueLocked(input: EnqueueOutboxInput): Promise<EnqueueOutboxResult> {
    if (typeof input.payload !== 'string') {
      throw new TypeError('[idempotentOutbox] payload must be a string of exact wire bytes');
    }
    if (!RECORD_TYPES.has(input.recordType)) {
      throw new TypeError(`[idempotentOutbox] unknown recordType "${String(input.recordType)}"`);
    }
    const idempotencyKey = input.idempotencyKey ?? this.mintKey();
    if (typeof idempotencyKey !== 'string' || idempotencyKey === '') {
      throw new TypeError('[idempotentOutbox] idempotencyKey must be a non-empty string');
    }
    // Lone-surrogate guard (B4): TextEncoder maps a lone surrogate to
    // U+FFFD, so 'bad\ud800x' and 'bad\u{FFFD}x' hash EQUAL — comparing
    // hashes alone would silently discard the second, DISTINCT payload as
    // a dedupe. Refuse lone surrogates at the door (a well-formed
    // surrogate pair is fine); dedupe below also compares payload strings
    // directly, so even a stored entry whose bytes pair this way cannot
    // swallow a different payload.
    for (const ch of input.payload) {
      const cp = ch.codePointAt(0) as number;
      if (cp >= 0xd800 && cp <= 0xdfff) {
        throw new TypeError(
          '[idempotentOutbox] payload contains a lone surrogate and cannot be hashed unambiguously; enqueue the well-formed string instead',
        );
      }
    }
    const payloadHash = sha256HexOfSource(input.payload);

    const existing = this.entries.get(idempotencyKey);
    if (existing) {
      // Hash AND payload-string compare: equal hashes with different
      // strings (the lone-surrogate collision above, or any future hash
      // weakness) are a CONFLICT, never a silent dedupe.
      if (existing.payloadHash === payloadHash && existing.payload === input.payload && existing.recordType === input.recordType) {
        return { outcome: 'deduped', entry: cloneEntry(existing) };
      }
      const conflicted = await this.persistMutationLocked(idempotencyKey, (e) => {
        e.state = 'conflict';
        // First diagnostic wins (dropped 9th finding): repeated clashing
        // enqueues must not let the LAST clash overwrite the record of the
        // FIRST — the earliest rejected bytes are the provenance an
        // operator needs.
        if (e.conflictingPayloadHash === undefined) e.conflictingPayloadHash = payloadHash;
      }, 'enqueue(conflict)');
      return { outcome: 'conflict', entry: conflicted };
    }

    // Persist-first-then-commit for the insert path: the entry joins memory
    // only AFTER the adapter accepts it, so a rejected save leaves no
    // peekable/deduping ghost entry. seq is consumed only on success — a
    // failed enqueue burns no sequence number (gaps would be harmless, but
    // reuse keeps the sequence dense and the failure invisible to FIFO).
    const entry: OutboxEntry = {
      idempotencyKey,
      recordType: input.recordType,
      payload: input.payload,
      payloadHash,
      createdAtMs: this.now(),
      attempts: 0,
      state: 'pending',
      seq: this.nextSeq,
    };
    try {
      await this.adapter.save(cloneEntry(entry));
    } catch (err) {
      throw new OutboxPersistenceError(
        `[idempotentOutbox] enqueue: adapter rejected save for key "${idempotencyKey}"; entry not queued`,
        err,
      );
    }
    this.entries.set(idempotencyKey, entry);
    this.nextSeq += 1;
    return { outcome: 'enqueued', entry: cloneEntry(entry) };
  }

  /**
   * One entry by key (clone), or `undefined`. Any state. Chained (G2):
   * a read must never observe an in-memory mutation whose persist has not
   * yet settled — the locked body below is a synchronous clone over the
   * map (no public-op call, no adapter await), so chaining it cannot
   * deadlock against the writer ahead of it.
   */
  async get(idempotencyKey: string): Promise<OutboxEntry | undefined> {
    this.assertReady();
    return this.serialized(async () => {
      const entry = this.entries.get(idempotencyKey);
      return entry ? cloneEntry(entry) : undefined;
    });
  }

  private pendingInOrder(): OutboxEntry[] {
    return [...this.entries.values()]
      .filter((e) => e.state === 'pending')
      .sort((a, b) => a.seq - b.seq);
  }

  /**
   * The next deliverable entry: oldest `pending` entry in insertion order.
   * Non-destructive — peeking never removes or mutates anything. `inflight`,
   * `failed-permanent`, and `conflict` entries are excluded. Chained (G2)
   * like every read: see `get`.
   */
  async peek(): Promise<OutboxEntry | undefined> {
    this.assertReady();
    return this.serialized(async () => {
      const next = this.pendingInOrder()[0];
      return next ? cloneEntry(next) : undefined;
    });
  }

  /**
   * Begin a send attempt: `pending` → `inflight`, `attempts` += 1,
   * `lastAttemptAtMs` = client clock now. Calling it on an already-`inflight`
   * entry is a no-op returning the entry (no double-count). Returns
   * `undefined` for unknown keys and for parked (`failed-permanent` /
   * `conflict`) entries, which must be retried/resolved first.
   */
  async markInflight(idempotencyKey: string): Promise<OutboxEntry | undefined> {
    this.assertReady();
    // Precondition INSIDE the chain (G1): re-read the entry here so two
    // concurrent calls decide on the same snapshot — the second observes
    // the first's inflight state and no-ops instead of double-counting.
    return this.serialized(async () => {
      const entry = this.entries.get(idempotencyKey);
      if (!entry) return undefined;
      if (entry.state === 'inflight') return cloneEntry(entry);
      if (entry.state !== 'pending') return undefined;
      return this.persistMutationLocked(idempotencyKey, (e) => {
        e.state = 'inflight';
        e.attempts += 1;
        e.lastAttemptAtMs = this.now();
      }, 'markInflight');
    });
  }

  /**
   * The ONLY removal path: the caller asserts the server acknowledged this
   * key, and the entry is deleted. Nothing else deletes — not peek, not
   * failure marking, not the passage of time (there is no TTL). Returns
   * whether an entry was present to delete.
   */
  async deleteOnAck(idempotencyKey: string): Promise<boolean> {
    this.assertReady();
    // Adapter-first: memory is deleted only after the remove succeeds. A
    // rejected remove throws OutboxPersistenceError with the entry still in
    // memory — the caller is never told "acked" while the adapter retains
    // the entry (the resurrect-after-ack divergence), and a retry of the
    // ack is still possible. Serialized like every other mutation (R2):
    // a concurrent persistMutation rollback must not resurrect an entry
    // this delete already removed from storage. Presence is re-checked
    // INSIDE the chain (G1): two concurrent deletes must not both report
    // true — the second observes the first's removal and returns false
    // without issuing a second adapter remove.
    return this.serialized(async () => {
      if (!this.entries.has(idempotencyKey)) return false;
      try {
        await this.adapter.remove(idempotencyKey);
      } catch (err) {
        throw new OutboxPersistenceError(
          `[idempotentOutbox] deleteOnAck: adapter rejected remove for key "${idempotencyKey}"; entry retained in memory`,
          err,
        );
      }
      this.entries.delete(idempotencyKey);
      return true;
    });
  }

  /**
   * Record a transient failure (network error, 5xx, 408, 429, …): the entry
   * returns to `pending` — keeping its exact FIFO position — with `lastError`
   * set, ready to be peeked and resent. The attempt was already counted by
   * `markInflight`. Parked entries are left untouched.
   */
  async markTransientFailure(
    idempotencyKey: string,
    error: string | Error,
  ): Promise<OutboxEntry | undefined> {
    this.assertReady();
    // Precondition inside the chain (G1): an entry deleted by a concurrent
    // deleteOnAck ahead of us resolves to the documented undefined, never
    // the locked core's missing-entry Error.
    return this.serialized(async () => {
      const entry = this.entries.get(idempotencyKey);
      if (!entry) return undefined;
      if (entry.state === 'failed-permanent' || entry.state === 'conflict') return cloneEntry(entry);
      return this.persistMutationLocked(idempotencyKey, (e) => {
        e.state = 'pending';
        e.lastError = errorMessage(error);
      }, 'markTransientFailure');
    });
  }

  /**
   * Park an entry after a permanent (4xx-class) rejection — see
   * `isPermanentFailureStatus` for the classification. The entry leaves
   * `peek()` eligibility and is retained (never deleted, never expired) until
   * an operator calls `retry()`. Classify transient failures with
   * `markTransientFailure` instead; this method trusts the caller's call.
   */
  async markFailedPermanent(
    idempotencyKey: string,
    error: string | Error,
  ): Promise<OutboxEntry | undefined> {
    this.assertReady();
    // Precondition inside the chain (G1): see markTransientFailure.
    return this.serialized(async () => {
      const entry = this.entries.get(idempotencyKey);
      if (!entry) return undefined;
      if (entry.state === 'conflict') return cloneEntry(entry);
      return this.persistMutationLocked(idempotencyKey, (e) => {
        e.state = 'failed-permanent';
        e.lastError = errorMessage(error);
      }, 'markFailedPermanent');
    });
  }

  /**
   * Return a `failed-permanent` entry to `pending` (keeping its original FIFO
   * position and its attempt history), making it peekable again. No-op for
   * entries in any other state — in particular `conflict` is sticky and is
   * never cleared here, because resolving it is an operator decision about
   * which payload was intended.
   */
  async retry(idempotencyKey: string): Promise<OutboxEntry | undefined> {
    this.assertReady();
    // Precondition inside the chain (G1): see markTransientFailure. A retry
    // chained behind a concurrent park observes failed-permanent and
    // un-parks it, instead of no-op-ing on a stale pending snapshot.
    return this.serialized(async () => {
      const entry = this.entries.get(idempotencyKey);
      if (!entry) return undefined;
      if (entry.state !== 'failed-permanent') return cloneEntry(entry);
      return this.persistMutationLocked(idempotencyKey, (e) => {
        e.state = 'pending';
      }, 'retry');
    });
  }

  /** Retry every `failed-permanent` entry. Returns how many were retried. */
  async retryAllFailedPermanent(): Promise<number> {
    this.assertReady();
    // The whole loop chains once (R2): chained per-entry it would still
    // serialize, but a sibling op could interleave between entries and
    // observe a half-retried set. One chain slot = atomic loop.
    return this.serialized(async () => {
      let retried = 0;
      for (const entry of [...this.entries.values()].sort((a, b) => a.seq - b.seq)) {
        if (entry.state !== 'failed-permanent') continue;
        // Per-entry rollback via persistMutationLocked: a mid-loop adapter
        // rejection throws (entries already retried stay retried in BOTH
        // memory and storage; the failing one is restored in both).
        await this.persistMutationLocked(entry.idempotencyKey, (e) => {
          e.state = 'pending';
        }, 'retryAllFailedPermanent');
        retried += 1;
      }
      return retried;
    });
  }

  /**
   * Operator view: counts by record type and by state (zero-filled), the
   * oldest entry age, the failed-permanent and conflict sets, and a
   * per-entry projection (attempts / lastError / age) in FIFO order. Plain
   * serializable objects; payload bytes are deliberately excluded. Ages are
   * computed from stamped client-clock times against one `now()` sample.
   * Chained (G2) like every read: see `get` — the locked body below is
   * synchronous (no public-op call, no adapter await), so it cannot
   * deadlock against the writer ahead of it.
   */
  async list(): Promise<OutboxOperatorView> {
    this.assertReady();
    return this.serialized(async () => this.listLocked());
  }

  /** Lock-free core of `list()`; callers must already hold the chain. */
  private async listLocked(): Promise<OutboxOperatorView> {
    const generatedAtMs = this.now();
    const countByRecordType: Record<OutboxRecordType, number> = {
      aar: 0,
      'journal-entry': 0,
      alert: 0,
    };
    const countByState: Record<OutboxEntryState, number> = {
      pending: 0,
      inflight: 0,
      'failed-permanent': 0,
      conflict: 0,
    };
    const ordered = [...this.entries.values()].sort((a, b) => a.seq - b.seq);
    let oldestAgeMs: number | null = null;
    const view = (e: OutboxEntry): OutboxOperatorEntryView => {
      const ageMs = Math.max(0, generatedAtMs - e.createdAtMs);
      if (oldestAgeMs === null || ageMs > oldestAgeMs) oldestAgeMs = ageMs;
      const v: OutboxOperatorEntryView = {
        idempotencyKey: e.idempotencyKey,
        recordType: e.recordType,
        state: e.state,
        attempts: e.attempts,
        lastAttemptAtMs: e.lastAttemptAtMs ?? null,
        lastError: e.lastError ?? null,
        createdAtMs: e.createdAtMs,
        ageMs,
        payloadHash: e.payloadHash,
      };
      if (e.conflictingPayloadHash !== undefined) v.conflictingPayloadHash = e.conflictingPayloadHash;
      return v;
    };
    const entries = ordered.map((e) => {
      countByRecordType[e.recordType] += 1;
      countByState[e.state] += 1;
      return view(e);
    });
    return {
      generatedAtMs,
      totalCount: entries.length,
      countByRecordType,
      countByState,
      oldestAgeMs,
      entries,
      failedPermanent: entries.filter((e) => e.state === 'failed-permanent'),
      conflicts: entries.filter((e) => e.state === 'conflict'),
    };
  }
}

/** Construct + `init()` in one step (load + inflight recovery). */
export async function createIdempotentOutbox(
  adapter: OutboxStorageAdapter,
  opts: IdempotentOutboxOptions = {},
): Promise<IdempotentOutbox> {
  return new IdempotentOutbox(adapter, opts).init();
}
