/**
 * neighbourhoodBackdropLoader — state machine with fake fetch + fake IDB.
 *
 * Covers the CelesTrak discipline contract end-to-end (in miniature):
 * flag/tier gates spawn nothing and fetch nothing; a fresh cache suppresses
 * the fetch; a stale cache fetches once; a 5xx persists a ≥15 min halt;
 * failure with a stale cache serves the cache BADGED stale; failure with no
 * cache goes off-error with NO fabricated points. The Worker is faked —
 * the real worker path is covered by the core tests in csvToOmm.test.ts.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type {
  BackdropCacheEntry,
  BackdropIdb,
} from './neighbourhoodBackdropLoader';

/** Fresh module namespace per test (see beforeEach): the crash-latch and
 *  ensured latch are module state with no production reset, so each test
 *  re-imports a clean module instead of inheriting a poisoned latch. */
type LoaderModule = typeof import('./neighbourhoodBackdropLoader');
let loader: LoaderModule;
import type { PlainOmmObject } from './neighbourhoodBackdrop.worker';

const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);

function syntheticElement(norad: number): PlainOmmObject {
  return {
    OBJECT_NAME: `TESTSAT-${norad}`,
    NORAD_CAT_ID: norad,
    EPOCH: '2026-12-10T11:00:00',
    MEAN_MOTION: 15.5,
    ECCENTRICITY: 0.001,
    INCLINATION: 51.6,
    RA_OF_ASC_NODE: 120,
    ARG_OF_PERICENTER: 45,
    MEAN_ANOMALY: 10,
    MEAN_MOTION_DOT: 0.000167,
    MEAN_MOTION_DDOT: 0,
    BSTAR: 0.00012,
  };
}

const GP_CSV = [
  'OBJECT_NAME,OBJECT_ID,NORAD_CAT_ID,EPOCH,MEAN_MOTION,ECCENTRICITY,INCLINATION,RA_OF_ASC_NODE,ARG_OF_PERICENTER,MEAN_ANOMALY,MEAN_MOTION_DOT,MEAN_MOTION_DDOT,BSTAR,ELEMENT_SET_NO',
  'TESTSAT,2026-001A,99001,2026-12-10T12:00:00,15.50000000,0.0012345,51.6400,120.5000,45.0000,10.0000,0.00016700,0.00000000,0.00012340,100',
].join('\n');

class FakeIdb implements BackdropIdb {
  entry: BackdropCacheEntry | null = null;
  puts: BackdropCacheEntry[] = [];
  async get(): Promise<BackdropCacheEntry | null> {
    return this.entry;
  }
  async put(entry: BackdropCacheEntry): Promise<void> {
    this.entry = entry;
    this.puts.push(entry);
  }
}

export type FakeWorkerReadyReply =
  | { kind: 'ready'; count: number }
  | { kind: 'error-msg' }
  | null;

class FakeWorker {
  static instances: FakeWorker[] = [];
  /** Ready-reply count override; null → echo a sane count (1). */
  static readyCount: number | null = null;
  /** Per-load ready counts consumed in order; empty → readyCount ?? 1. */
  static readyCountQueue: number[] = [];
  /** When true, the 'load' message gets no ready reply (pending-load tests). */
  static holdReady = false;
  /** Per-load reply queue consumed BEFORE readyCountQueue; null entry = hold. */
  static readyReplyQueue: FakeWorkerReadyReply[] = [];
  messages: unknown[] = [];
  terminated = false;
  postedTypes: string[] = [];
  private listeners = new Map<string, Array<(ev: never) => void>>();
  constructor() {
    FakeWorker.instances.push(this);
  }
  addEventListener(type: string, fn: (ev: never) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  postMessage(msg: unknown): void {
    this.messages.push(msg);
    const m = msg as { type?: string; id?: number };
    if (typeof m.type === 'string') this.postedTypes.push(m.type);
    if (m.type === 'load' && !FakeWorker.holdReady) {
      const reply = FakeWorker.readyReplyQueue.shift();
      if (reply !== undefined) {
        if (reply === null) return;
        if (reply.kind === 'error-msg') {
          queueMicrotask(() =>
            this.emit('message', { data: { type: 'error', id: m.id, message: 'worker error' } }),
          );
          return;
        }
        queueMicrotask(() =>
          this.emit('message', { data: { type: 'ready', id: m.id, count: reply.count, skipped: 0 } }),
        );
        return;
      }
      const count = FakeWorker.readyCountQueue.shift() ?? FakeWorker.readyCount ?? 1;
      queueMicrotask(() =>
        this.emit('message', { data: { type: 'ready', id: m.id, count, skipped: 0 } }),
      );
    }
  }
  terminate(): void {
    this.terminated = true;
  }
  emit(type: string, ev: unknown): void {
    for (const fn of this.listeners.get(type) ?? []) fn(ev as never);
  }
}

function okFetch(): typeof fetch {
  return vi.fn(async () =>
    new Response(GP_CSV, { status: 200 }),
  ) as unknown as typeof fetch;
}

beforeEach(async () => {
  // Fresh module state per test: the loader's ensured latch and the
  // workerDeadForSession crash latch are module state with no production
  // reset (disposeBackdrop deliberately does not clear the crash latch —
  // ML semantics). Re-importing after resetModules gives each test a clean
  // module instead of inheriting a previous test's latched crash/off state.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
  vi.resetModules();
  loader = await import('./neighbourhoodBackdropLoader');
  loader.disposeBackdrop();
  FakeWorker.instances = [];
  FakeWorker.readyCount = null;
  FakeWorker.readyCountQueue = [];
  FakeWorker.readyReplyQueue = [];
  FakeWorker.holdReady = false;
  // jsdom has no Worker global; the loader's spawn gate checks
  // `typeof Worker === 'undefined'` (the ML permanent-off path), so stub a
  // constructor for the live-path tests. The factory injection still
  // controls WHICH fake instance is produced.
  (globalThis as { Worker?: unknown }).Worker = class {
    constructor() {
      return new FakeWorker() as unknown as object;
    }
  };
});

afterEach(() => {
  vi.useRealTimers();
  delete (globalThis as { Worker?: unknown }).Worker;
});

describe('gates: no fetch, no spawn while flag/tier off', () => {
  it('flag off → off/flag-off, Worker constructor never called, fetch never called', async () => {
    const fetchFn = okFetch();
    const factory = vi.fn(() => new FakeWorker() as unknown as Worker);
    const snap = await loader.ensureBackdrop({
      flagOn: false,
      tier: 2,
      fetchFn,
      idb: new FakeIdb(),
      now: () => NOW,
      workerFactory: factory,
    });
    expect(snap.status).toBe('off');
    expect(snap.offReason).toBe('flag-off');
    expect(factory).not.toHaveBeenCalled();
    expect(fetchFn).not.toHaveBeenCalled();
    expect(snap.badge).toContain(loader.BACKDROP_LABEL);
  });

  it('tier 0 (Safe) → off/tier-off even with the flag on', async () => {
    const fetchFn = okFetch();
    const factory = vi.fn(() => new FakeWorker() as unknown as Worker);
    const snap = await loader.ensureBackdrop({
      flagOn: true,
      tier: 0,
      fetchFn,
      idb: new FakeIdb(),
      now: () => NOW,
      workerFactory: factory,
    });
    expect(snap.status).toBe('off');
    expect(snap.offReason).toBe('tier-off');
    expect(factory).not.toHaveBeenCalled();
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe('cache → fetch discipline', () => {
  it('fresh cache (<2h) → live from cache, fetch NOT called', async () => {
    const idb = new FakeIdb();
    idb.entry = {
      elements: [syntheticElement(99001)],
      fetchedAtMs: NOW - 30 * 60_000,
      haltUntilMs: 0,
    };
    const fetchFn = okFetch();
    const snap = await loader.ensureBackdrop({
      flagOn: true,
      tier: 2,
      fetchFn,
      idb,
      now: () => NOW,
      workerFactory: () => new FakeWorker() as unknown as Worker,
    });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(snap.status).toBe('live');
    expect(snap.source).toBe('cache');
    expect(snap.stale).toBe(false);
    expect(snap.badge).toContain(loader.BACKDROP_LABEL);
    expect(snap.badge).toContain('CACHED');
  });

  it('stale cache + ok fetch → live from fetch, cache rewritten', async () => {
    const idb = new FakeIdb();
    idb.entry = {
      elements: [syntheticElement(99001)],
      fetchedAtMs: NOW - loader.BACKDROP_CACHE_TTL_MS - 60_000,
      haltUntilMs: 0,
    };
    const fetchFn = okFetch();
    const snap = await loader.ensureBackdrop({
      flagOn: true,
      tier: 2,
      fetchFn,
      idb,
      now: () => NOW,
      workerFactory: () => new FakeWorker() as unknown as Worker,
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(snap.status).toBe('live');
    expect(snap.source).toBe('fetch');
    expect(idb.puts.length).toBeGreaterThan(0);
    expect(idb.puts[idb.puts.length - 1].fetchedAtMs).toBe(NOW);
    // The fetch itself carries the M2M headers discipline.
    const [, init] = (fetchFn as unknown as { mock: { calls: unknown[][] } }).mock.calls[0];
    expect((init as { headers: Record<string, string> }).headers['Accept-Encoding']).toBe('gzip');
  });

  it('5xx → halt persisted ≥15min; reload inside the window refuses to fetch', async () => {
    const idb = new FakeIdb();
    const fetch503 = vi.fn(async () => new Response('busy', { status: 503 })) as unknown as typeof fetch;
    const snap1 = await loader.ensureBackdrop({
      flagOn: true,
      tier: 2,
      fetchFn: fetch503,
      idb,
      now: () => NOW,
      workerFactory: () => new FakeWorker() as unknown as Worker,
    });
    expect(snap1.status).toBe('off-error');
    expect(snap1.offReason).toBe('halted');
    expect(idb.entry?.haltUntilMs).toBeGreaterThanOrEqual(NOW + loader.BACKDROP_HALT_MS);

    loader.disposeBackdrop();
    const fetchOk = okFetch();
    const snap2 = await loader.ensureBackdrop({
      flagOn: true,
      tier: 2,
      fetchFn: fetchOk,
      idb,
      now: () => NOW + 5 * 60_000,
      workerFactory: () => new FakeWorker() as unknown as Worker,
    });
    expect(fetchOk).not.toHaveBeenCalled();
    expect(snap2.status).toBe('off');
    expect(snap2.offReason).toBe('halted');
  });

  it('fetch failure + stale cache → live BADGED stale (no fabricated freshness)', async () => {
    const idb = new FakeIdb();
    idb.entry = {
      elements: [syntheticElement(99001)],
      fetchedAtMs: NOW - loader.BACKDROP_CACHE_TTL_MS - 3_600_000,
      haltUntilMs: 0,
    };
    const fetchFail = vi.fn(async () => {
      throw new Error('network down');
    }) as unknown as typeof fetch;
    const snap = await loader.ensureBackdrop({
      flagOn: true,
      tier: 2,
      fetchFn: fetchFail,
      idb,
      now: () => NOW,
      workerFactory: () => new FakeWorker() as unknown as Worker,
    });
    expect(snap.status).toBe('live');
    expect(snap.source).toBe('cache');
    expect(snap.stale).toBe(true);
    expect(snap.badge).toContain('stale');
    expect(snap.badge).toContain(loader.BACKDROP_LABEL);
  });

  it('fetch failure + no cache → off-error, zero points, no worker spawn', async () => {
    const fetchFail = vi.fn(async () => {
      throw new Error('network down');
    }) as unknown as typeof fetch;
    const factory = vi.fn(() => new FakeWorker() as unknown as Worker);
    const snap = await loader.ensureBackdrop({
      flagOn: true,
      tier: 2,
      fetchFn: fetchFail,
      idb: new FakeIdb(),
      now: () => NOW,
      workerFactory: factory,
    });
    expect(snap.status).toBe('off-error');
    expect(snap.count).toBe(0);
    expect(factory).not.toHaveBeenCalled();
    expect(loader.getBackdropSnapshot().status).toBe('off-error');
  });

  it('an unusable (all-rows-skipped) fetch with no cache → off, never live', async () => {
    const garbage = vi.fn(async () => new Response('OBJECT_NAME\nX', { status: 200 })) as unknown as typeof fetch;
    const snap = await loader.ensureBackdrop({
      flagOn: true,
      tier: 2,
      fetchFn: garbage,
      idb: new FakeIdb(),
      now: () => NOW,
      workerFactory: () => new FakeWorker() as unknown as Worker,
    });
    expect(snap.status).toBe('off-error');
    expect(snap.count).toBe(0);
  });
});

describe('worker crash semantics (ML: terminate + OFF, never respawn)', () => {
  it('a worker error terminates it and latches OFF for the session', async () => {
    const idb = new FakeIdb();
    idb.entry = {
      elements: [syntheticElement(99001)],
      fetchedAtMs: NOW - 60_000,
      haltUntilMs: 0,
    };
    let lastWorker: FakeWorker | null = null;
    const factory = () => {
      lastWorker = new FakeWorker();
      return lastWorker as unknown as Worker;
    };
    const snap = await loader.ensureBackdrop({
      flagOn: true,
      tier: 2,
      fetchFn: okFetch(),
      idb,
      now: () => NOW,
      workerFactory: factory,
    });
    expect(snap.status).toBe('live');
    lastWorker!.emit('error', { message: 'boom' });
    const after = loader.getBackdropSnapshot();
    expect(lastWorker!.terminated).toBe(true);
    expect(after.status).toBe('off');
    expect(after.offReason).toBe('worker-crashed');
  });

  it('crash while live → dispose → re-ensure must NOT respawn (session latch survives dispose)', async () => {
    // Pin for the worker-'error' handler's `workerDeadForSession = true`:
    // disposeBackdrop resets `ensured` (allowing re-ensure) but deliberately
    // keeps the crash latch, so spawnWorker must refuse a second worker.
    // Without that latch assignment, deleted, the re-ensure below would
    // pass the spawn gate, call the factory a second time, and go live.
    const idb = new FakeIdb();
    idb.entry = {
      elements: [syntheticElement(99001)],
      fetchedAtMs: NOW - 60_000,
      haltUntilMs: 0,
    };
    let lastWorker: FakeWorker | null = null;
    const factory = vi.fn(() => {
      lastWorker = new FakeWorker();
      return lastWorker as unknown as Worker;
    });
    const snap = await loader.ensureBackdrop({
      flagOn: true,
      tier: 2,
      fetchFn: okFetch(),
      idb,
      now: () => NOW,
      workerFactory: factory,
    });
    expect(snap.status).toBe('live');
    expect(factory).toHaveBeenCalledTimes(1);

    // Crash while live, then unmount (dispose) and remount (re-ensure).
    lastWorker!.emit('error', { message: 'boom' });
    expect(loader.getBackdropSnapshot().status).toBe('off');
    expect(loader.getBackdropSnapshot().offReason).toBe('worker-crashed');

    loader.disposeBackdrop();
    const snap2 = await loader.ensureBackdrop({
      flagOn: true,
      tier: 2,
      fetchFn: okFetch(),
      idb,
      now: () => NOW,
      workerFactory: factory,
    });

    // (a) No respawn: the factory is never called a second time.
    expect(factory).toHaveBeenCalledTimes(1);
    expect(FakeWorker.instances).toHaveLength(1);
    // (b) The snapshot stays off/worker-crashed — never live again.
    expect(snap2.status).toBe('off');
    expect(snap2.offReason).toBe('worker-crashed');
    expect(loader.getBackdropSnapshot().status).toBe('off');
    expect(loader.getBackdropSnapshot().offReason).toBe('worker-crashed');
  });
});

describe('badge text states', () => {
  const base = { offReason: null, source: null, stale: false, fetchedAtMs: null, count: 0 } as const;
  it('live fetch badge: LIVE fetched HH:MM + label + count', () => {
    const text = loader.backdropBadgeText(
      { ...base, status: 'live', source: 'fetch', fetchedAtMs: NOW, count: 1234 },
      NOW,
    );
    expect(text).toContain(loader.BACKDROP_LABEL);
    expect(text).toContain('LIVE fetched');
    expect(text).toContain('1234 objects');
  });
  it('live cache badge: CACHED + age', () => {
    const text = loader.backdropBadgeText(
      { ...base, status: 'live', source: 'cache', fetchedAtMs: NOW - 5 * 60_000, count: 7 },
      NOW,
    );
    expect(text).toContain('CACHED 5m ago');
  });
  it('off badges name their reason and always carry the label', () => {
    expect(loader.backdropBadgeText({ ...base, status: 'off', offReason: 'tier-off' }, NOW)).toContain('Safe tier');
    expect(loader.backdropBadgeText({ ...base, status: 'off', offReason: 'halted' }, NOW)).toContain('halted');
    expect(loader.backdropBadgeText({ ...base, status: 'off', offReason: 'flag-off' }, NOW)).toContain(loader.BACKDROP_LABEL);
  });
});

describe('generation guard: dispose during in-flight load (finding 1)', () => {
  it('dispose during fetch → no worker spawn, no live snapshot, promise still settles', async () => {
    let resolveFetch: ((v: Response) => void) | null = null;
    const fetchFn = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    ) as unknown as typeof fetch;
    const factory = vi.fn(() => new FakeWorker() as unknown as Worker);
    const idb = new FakeIdb();

    const pending = loader.ensureBackdrop({
      flagOn: true,
      tier: 2,
      fetchFn,
      idb,
      now: () => NOW,
      workerFactory: factory,
    });
    // Let ensureBackdrop reach the fetch await (idb.get resolves first).
    await vi.waitFor(() => expect(fetchFn).toHaveBeenCalledTimes(1));

    loader.disposeBackdrop();
    expect(loader.getBackdropSnapshot().status).toBe('off');

    // The fetch resolves AFTER disposal: the stale continuation must abort.
    resolveFetch!(new Response(GP_CSV, { status: 200 }));
    const snap = await pending;

    expect(factory).not.toHaveBeenCalled();
    expect(snap.status).toBe('off');
    expect(loader.getBackdropSnapshot().status).toBe('off');
    expect(loader.getBackdropSnapshot().count).toBe(0);
  });

  it('dispose during idb.get → no fetch, no spawn, no live snapshot', async () => {
    let resolveGet: ((v: BackdropCacheEntry | null) => void) | null = null;
    const idb = new FakeIdb();
    idb.get = () =>
      new Promise<BackdropCacheEntry | null>((resolve) => {
        resolveGet = resolve;
      });
    const fetchFn = okFetch();
    const factory = vi.fn(() => new FakeWorker() as unknown as Worker);

    const pending = loader.ensureBackdrop({
      flagOn: true,
      tier: 2,
      fetchFn,
      idb,
      now: () => NOW,
      workerFactory: factory,
    });
    await vi.waitFor(() => expect(resolveGet).not.toBeNull());

    loader.disposeBackdrop();
    resolveGet!(null);
    const snap = await pending;

    expect(fetchFn).not.toHaveBeenCalled();
    expect(factory).not.toHaveBeenCalled();
    expect(snap.status).toBe('off');
  });

  it('dispose during idb.put (success path) → snapshot stays off, never pinned live', async () => {
    let resolvePut: (() => void) | null = null;
    const idb = new FakeIdb();
    idb.put = () =>
      new Promise<void>((resolve) => {
        resolvePut = resolve;
      });
    const factory = vi.fn(() => new FakeWorker() as unknown as Worker);

    const pending = loader.ensureBackdrop({
      flagOn: true,
      tier: 2,
      fetchFn: okFetch(),
      idb,
      now: () => NOW,
      workerFactory: factory,
    });
    await vi.waitFor(() => expect(resolvePut).not.toBeNull());

    loader.disposeBackdrop();
    resolvePut!();
    const snap = await pending;

    // The success put now runs inside goLive AFTER survivor confirmation, so
    // the worker WAS spawned (unavoidable: readyCount is the gate) — dispose
    // terminates it and the generation guard after the put must keep the
    // snapshot off: the badge never claims live for a disposed backdrop.
    expect(factory).toHaveBeenCalledTimes(1);
    expect(FakeWorker.instances[0].terminated).toBe(true);
    expect(snap.status).toBe('off');
    expect(loader.getBackdropSnapshot().status).toBe('off');
    expect(loader.getBackdropSnapshot().badge).not.toContain('LIVE');
  });

  it('dispose while live → snapshot resets to off (badge never claims live)', async () => {
    const idb = new FakeIdb();
    idb.entry = {
      elements: [syntheticElement(99001)],
      fetchedAtMs: NOW - 60_000,
      haltUntilMs: 0,
    };
    const snap = await loader.ensureBackdrop({
      flagOn: true,
      tier: 2,
      fetchFn: okFetch(),
      idb,
      now: () => NOW,
      workerFactory: () => new FakeWorker() as unknown as Worker,
    });
    expect(snap.status).toBe('live');

    loader.disposeBackdrop();
    const after = loader.getBackdropSnapshot();
    expect(after.status).toBe('off');
    expect(after.offReason).toBe('flag-off');
    expect(after.count).toBe(0);
    expect(after.badge).not.toContain('LIVE');
  });
});

describe('remount race: both ensure promises settle (finding 1)', () => {
  it('dispose + re-ensure while a load is pending settles the first promise', async () => {
    FakeWorker.holdReady = true;
    const idb = new FakeIdb();
    idb.entry = {
      elements: [syntheticElement(99001)],
      fetchedAtMs: NOW - 60_000,
      haltUntilMs: 0,
    };
    const factory = vi.fn(() => new FakeWorker() as unknown as Worker);

    const first = loader.ensureBackdrop({
      flagOn: true,
      tier: 2,
      fetchFn: okFetch(),
      idb,
      now: () => NOW,
      workerFactory: factory,
    });
    await vi.waitFor(() => expect(factory).toHaveBeenCalledTimes(1));
    const firstWorker = FakeWorker.instances[0];
    const firstLoadId = (firstWorker.messages.find(
      (m) => (m as { type?: string }).type === 'load',
    ) as { id: number }).id;

    // Unmount (dispose rejects the pending load) + remount (new worker load).
    loader.disposeBackdrop();
    FakeWorker.holdReady = false;
    const second = loader.ensureBackdrop({
      flagOn: true,
      tier: 2,
      fetchFn: okFetch(),
      idb,
      now: () => NOW,
      workerFactory: factory,
    });
    await vi.waitFor(() => expect(factory).toHaveBeenCalledTimes(2));

    // A stale ready for the FIRST (disposed) load must not settle the second.
    const secondWorker = FakeWorker.instances[1];
    secondWorker.emit('message', {
      data: { type: 'ready', id: firstLoadId, count: 0, skipped: 0 },
    });

    const [snap1, snap2] = await Promise.all([first, second]);
    // The first ensure settles (not off: it returns the CURRENT snapshot,
    // which the second ensure has already driven to 'checking' — the pin
    // is that it SETTLES at all and does not go live or hang).
    expect(snap1.status).not.toBe('live');
    expect(snap2.status).toBe('live');
    expect(loader.getBackdropSnapshot().status).toBe('live');
  });
});

describe('ready count is the snapshot truth (finding 4)', () => {
  it('snapshot count comes from the worker ready reply, not pre-parse length', async () => {
    FakeWorker.readyCount = 3;
    const idb = new FakeIdb();
    idb.entry = {
      elements: [syntheticElement(99001), syntheticElement(99002)],
      fetchedAtMs: NOW - 60_000,
      haltUntilMs: 0,
    };
    const snap = await loader.ensureBackdrop({
      flagOn: true,
      tier: 2,
      fetchFn: okFetch(),
      idb,
      now: () => NOW,
      workerFactory: () => new FakeWorker() as unknown as Worker,
    });
    expect(snap.status).toBe('live');
    expect(snap.count).toBe(3);
    expect(snap.badge).toContain('3 objects');
  });

  it('ready count 0 (all records skipped) → off/no-elements, never live, never cached', async () => {
    FakeWorker.readyCount = 0;
    const idb = new FakeIdb();
    const factory = () => new FakeWorker() as unknown as Worker;
    const snap = await loader.ensureBackdrop({
      flagOn: true,
      tier: 2,
      fetchFn: okFetch(),
      idb,
      now: () => NOW,
      workerFactory: factory,
    });
    expect(snap.status).toBe('off');
    expect(snap.offReason).toBe('no-elements');
    expect(snap.count).toBe(0);
    // Zero survivors must NEVER be persisted fresh: a fresh entry (elements
    // with fetchedAtMs = now) suppresses refetch for ≤2 h on every mount.
    // Gate: the success put runs only after goLive confirms readyCount > 0.
    expect(idb.puts).toHaveLength(0);
    expect(idb.entry).toBeNull();
    expect(loader.getBackdropSnapshot().status).toBe('off');
  });

  it('zero-survivor fetch → remount refetches (no fresh poisoned cache suppressing it)', async () => {
    const idb = new FakeIdb();
    const factory = () => new FakeWorker() as unknown as Worker;
    const fetchFn = okFetch();

    FakeWorker.readyCount = 0;
    const snap1 = await loader.ensureBackdrop({
      flagOn: true,
      tier: 2,
      fetchFn,
      idb,
      now: () => NOW,
      workerFactory: factory,
    });
    expect(snap1.status).toBe('off');
    expect(snap1.offReason).toBe('no-elements');
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(idb.puts).toHaveLength(0);

    // Remount (unmount = dispose, which resets the ensured latch). The csv
    // filter lets this fetch yield survivors, so it goes live AND caches.
    loader.disposeBackdrop();
    FakeWorker.readyCount = null;
    const snap2 = await loader.ensureBackdrop({
      flagOn: true,
      tier: 2,
      fetchFn,
      idb,
      now: () => NOW,
      workerFactory: factory,
    });
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(snap2.status).toBe('live');
    expect(snap2.source).toBe('fetch');
    expect(idb.entry?.fetchedAtMs).toBe(NOW);
    expect(idb.entry?.elements.length).toBeGreaterThan(0);

    // Third mount: the now-fresh cache serves without any refetch.
    loader.disposeBackdrop();
    const snap3 = await loader.ensureBackdrop({
      flagOn: true,
      tier: 2,
      fetchFn,
      idb,
      now: () => NOW,
      workerFactory: factory,
    });
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(snap3.status).toBe('live');
    expect(snap3.source).toBe('cache');
    expect(snap3.stale).toBe(false);
  });

  it('zero-survivor fetch with a stale cache → cache left untouched (stale fetchedAtMs kept)', async () => {
    FakeWorker.readyCount = 0;
    const idb = new FakeIdb();
    const staleFetchedAtMs = NOW - loader.BACKDROP_CACHE_TTL_MS - 3_600_000;
    idb.entry = {
      elements: [syntheticElement(99001)],
      fetchedAtMs: staleFetchedAtMs,
      haltUntilMs: 0,
    };
    const snap = await loader.ensureBackdrop({
      flagOn: true,
      tier: 2,
      fetchFn: okFetch(),
      idb,
      now: () => NOW,
      workerFactory: () => new FakeWorker() as unknown as Worker,
    });
    expect(snap.status).toBe('off');
    expect(snap.offReason).toBe('no-elements');
    // No success put: the stale entry survives verbatim, fetchedAtMs and all,
    // so the next mount still sees it as stale and re-fetches — the poisoned
    // fresh-empty entry never lands.
    expect(idb.puts).toHaveLength(0);
    expect(idb.entry?.fetchedAtMs).toBe(staleFetchedAtMs);
    expect(idb.entry?.elements).toHaveLength(1);
  });

  it('fresh cache with zero worker survivors falls through to fetch (regression)', async () => {
    // A set cached <2h ago (fresh, suppression satisfied) now parses to 0
    // survivors — worker parse tightened at deploy, or records expired by
    // epoch. Pre-fix: fresh branch hard-stopped off/no-elements and the
    // healthy network was never consulted until the entry aged past TTL.
    // Post-fix: falls through to fetch, goes live from fetch, and the fresh
    // entry is replaced only via the success put.
    FakeWorker.readyCountQueue = [0];
    const freshFetchedAtMs = NOW - 30 * 60_000;
    const idb = new FakeIdb();
    idb.entry = {
      elements: [syntheticElement(99001)],
      fetchedAtMs: freshFetchedAtMs,
      haltUntilMs: 0,
    };
    const fetchFn = okFetch();
    const snap = await loader.ensureBackdrop({
      flagOn: true,
      tier: 2,
      fetchFn,
      idb,
      now: () => NOW,
      workerFactory: () => new FakeWorker() as unknown as Worker,
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(snap.status).toBe('live');
    expect(snap.source).toBe('fetch');
    expect(snap.offReason).toBeNull();
    // Exactly one put — the success put inside goLive — replacing the fresh
    // entry (fetchedAtMs now NOW); no other write touches the entry.
    expect(idb.puts).toHaveLength(1);
    expect(idb.puts[0].fetchedAtMs).toBe(NOW);
    expect(idb.entry?.fetchedAtMs).toBe(NOW);
    expect(idb.entry?.elements.length).toBeGreaterThan(0);
  });
});

describe('badge freshness while live (finding 7)', () => {
  it('badge age + stale tag track the clock instead of freezing at go-live', async () => {
    // Pin the fake clock to NOW so the loader's Date.now()-reading badge
    // ticker and the injected `now` agree on one epoch.
    vi.setSystemTime(NOW);
    const idb = new FakeIdb();
    idb.entry = {
      elements: [syntheticElement(99001)],
      fetchedAtMs: NOW - 30 * 60_000,
      haltUntilMs: 0,
    };
    const snap = await loader.ensureBackdrop({
      flagOn: true,
      tier: 2,
      fetchFn: okFetch(),
      idb,
      now: () => NOW,
      workerFactory: () => new FakeWorker() as unknown as Worker,
    });
    expect(snap.status).toBe('live');
    expect(snap.badge).toContain('CACHED 30m ago');
    expect(snap.badge).not.toContain('stale');

    // The badge ticker must recompute the age from the CURRENT clock (not
    // freeze at go-live). The loader reads Date.now() for the ticker; with
    // Date faked and pinned above, advancing the fake clock by 2h31m moves
    // the ticker's now to NOW+2h31m — age 2h30m+30m = 'CACHED 3h 1m ago'
    // would be wrong; correct expectation: fetchedAtMs was NOW-30m, so at
    // NOW+2h31m the age is 3h1m. Advance only 2h so age = 2h30m.
    vi.advanceTimersByTime(loader.BACKDROP_CACHE_TTL_MS);
    const after = loader.getBackdropSnapshot();
    expect(after.badge).toContain('CACHED 2h 30m ago');
    // Age is now 2h30m > the 2h TTL: the ticker derives the effective stale
    // flag from the clock, so the "(stale)" tag flips on and is written back
    // to snapshot.stale instead of staying frozen at the go-live false.
    expect(after.badge).toContain('(stale)');
    expect(after.stale).toBe(true);
  });

  it('fresh fetch goes genuinely stale as the clock crosses the TTL while live', async () => {
    // Pin the fake clock so the injected `now` and the Date.now()-reading
    // badge ticker agree on one epoch. fetchedAtMs = NOW (fresh at go-live,
    // stale=false): the ticker must flip it once the age passes 2 h.
    vi.setSystemTime(NOW);
    const idb = new FakeIdb();
    const snap = await loader.ensureBackdrop({
      flagOn: true,
      tier: 2,
      fetchFn: okFetch(),
      idb,
      now: () => NOW,
      workerFactory: () => new FakeWorker() as unknown as Worker,
    });
    expect(snap.status).toBe('live');
    expect(snap.source).toBe('fetch');
    expect(snap.stale).toBe(false);
    expect(snap.badge).not.toContain('stale');

    // 2h past the fetch (one 30s ticker cadence boundary exists inside, but
    // the badge text only changes once the stale tag flips).
    vi.advanceTimersByTime(loader.BACKDROP_CACHE_TTL_MS + 60_000);
    const after = loader.getBackdropSnapshot();
    expect(after.badge).toContain('LIVE fetched');
    expect(after.badge).toContain('(stale)');
    expect(after.stale).toBe(true);
  });
});

describe('worker-crash races inside goLive (independent review)', () => {
  it('pin1: worker error event during the fetch-path success put must not go live', async () => {
    // Item 1: ready confirmed, IDB put in flight → worker 'error' fires
    // (latch + terminate + off/worker-crashed) → put resolves and the
    // generation is still current. Pre-fix: 'start' posted to the
    // terminated worker and the snapshot flipped live (permanently
    // live-badged corpse; the session latch blocks any respawn).
    let resolvePut: (() => void) | null = null;
    const idb = new FakeIdb();
    idb.put = () =>
      new Promise<void>((resolve) => {
        resolvePut = resolve;
      });
    const fetchFn = okFetch();
    const factory = vi.fn(() => new FakeWorker() as unknown as Worker);

    const pending = loader.ensureBackdrop({
      flagOn: true,
      tier: 2,
      fetchFn,
      idb,
      now: () => NOW,
      workerFactory: factory,
    });
    await vi.waitFor(() => expect(resolvePut).not.toBeNull());
    expect(factory).toHaveBeenCalledTimes(1);
    const w = FakeWorker.instances[0];

    // Crash the worker while the success-put await is still in flight.
    w.emit('error', { message: 'boom during put' });
    expect(w.terminated).toBe(true);
    expect(loader.getBackdropSnapshot().status).toBe('off');
    expect(loader.getBackdropSnapshot().offReason).toBe('worker-crashed');

    resolvePut!();
    const snap = await pending;

    expect(snap.status).toBe('off');
    expect(snap.offReason).toBe('worker-crashed');
    expect(snap.badge).not.toContain('LIVE');
    expect(loader.getBackdropSnapshot().status).toBe('off');
    expect(w.postedTypes).not.toContain('start');

    // Ticker not started: advancing the fake clock must not flip the
    // snapshot live/stale or resurrect a LIVE badge.
    vi.advanceTimersByTime(loader.BACKDROP_CACHE_TTL_MS + 60_000);
    const after = loader.getBackdropSnapshot();
    expect(after.status).toBe('off');
    expect(after.offReason).toBe('worker-crashed');
    expect(after.badge).not.toContain('LIVE');
  });

  it("pin2: worker {type:'error'} reply on the fresh-cache path must not fall through to fetch", async () => {
    // Item 2: a worker error MESSAGE rejects the load; the catch labels it
    // worker-crashed but (pre-fix) never latched workerDeadForSession, so
    // the fresh-cache fallthrough predicate passed and fetched anyway.
    // Post-fix the latch is set in the catch and no fetch happens.
    FakeWorker.readyReplyQueue = [{ kind: 'error-msg' }];
    const idb = new FakeIdb();
    idb.entry = {
      elements: [syntheticElement(99001)],
      fetchedAtMs: NOW - 30 * 60_000,
      haltUntilMs: 0,
    };
    const fetchFn = okFetch();
    const snap = await loader.ensureBackdrop({
      flagOn: true,
      tier: 2,
      fetchFn,
      idb,
      now: () => NOW,
      workerFactory: () => new FakeWorker() as unknown as Worker,
    });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(snap.status).toBe('off');
    expect(snap.offReason).toBe('worker-crashed');
    expect(loader.getBackdropSnapshot().status).toBe('off');
    expect(loader.getBackdropSnapshot().offReason).toBe('worker-crashed');
  });
});
