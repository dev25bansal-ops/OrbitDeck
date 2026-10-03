/**
 * W56 (Wave 51 High item 5): journal persistence must not be O(n²).
 *
 * The ticket pointed at "O(n²) journal write". Reading the code, the CHAIN
 * reseal is already incremental and O(1) per entry:
 *   server.ts journalRoomEvent: `createHash('sha256').update(
 *   journalEntryCanonical(entry, 'event', session.journal.chainHead))`
 * — the previous head is an input, so hashing does not rescan the journal.
 * The mirror path is additionally gated to 1 Hz.
 *
 * The genuine O(n²) was in the DURABLE write-through: every single journal
 * append called persistSession() → SessionStore.set() → serializeSession(),
 * and serializeSession() is `JSON.stringify` of the WHOLE session — journal
 * included, bounded at MAX_JOURNAL_EVENTS (10,000) + MAX_MIRROR_SAMPLES
 * (7,200). Appending N entries wrote O(N²) bytes to Redis/PG, and each write
 * also re-serialized megabytes on the event loop.
 *
 * The fix makes an append O(1): push a single WAL record (RPUSH) and coalesce
 * the full snapshot behind a timer, so snapshot cost becomes O(N/window).
 *
 * This suite drives the REAL RedisSessionStore with an injected fake Redis that
 * records how many bytes each write carried — that is the measurement, not a
 * proxy. `rpush`/`lrange` are OPTIONAL on the injected client, which is what
 * preserves the pre-W56 fallback path.
 *
 * FAILS WITHOUT THE FIX — the exact red input per case:
 *   1. With a WAL-capable client, N journal appends must produce ~N `rpush`
 *      calls. Pre-fix there is no rpush call at all and every append issues a
 *      FULL `set` — so `expect(rpushCalls).toBeGreaterThan(0)` is RED and the
 *      per-call byte accounting shows O(N²) growth instead of O(N).
 *   2. The coalescing window must collapse burst appends into ONE snapshot:
 *      pre-fix every append wrote a snapshot, so snapshot count == append count.
 *      Post-fix it is far smaller. RED pre-fix on `expect(snapshots).toBeLessThan(appends)`.
 *   3. A client WITHOUT rpush (the W44 shape) must still get the full snapshot —
 *      RED pre-fix is impossible here (it is the unchanged path); this is the
 *      explicit non-regression guard that the optional WAL did not break the
 *      default write path.
 *   4. Total bytes written must grow ~linearly, not quadratically, with the
 *      number of appends. This is the direct statement of the ticket.
 */

import { describe, it, expect, beforeAll } from 'vitest';

type AnyRecord = Record<string, unknown>;

interface FakeRedis extends AnyRecord {
  sets: Array<{ key: string; value: string }>;
  rpushes: Array<{ key: string; value: string }>;
  dels: string[];
  quitCalled: boolean;
}

/** Minimal in-memory fake honouring the W44 ReadThroughRedisClient contract
 *  plus the optional WAL primitives, recording byte volume per call. */
function makeFakeRedis(withWal: boolean): FakeRedis {
  const store = new Map<string, string>();
  const lists = new Map<string, string[]>();
  const fake: FakeRedis = {
    sets: [],
    rpushes: [],
    dels: [],
    quitCalled: false,
    get: async (key: string) => store.get(key) ?? null,
    set: async (key: string, value: string) => {
      fake.sets.push({ key, value });
      store.set(key, value);
      return 'OK';
    },
    del: async (key: string) => {
      fake.dels.push(key);
      store.delete(key);
      lists.delete(key);
      return 1;
    },
    duplicate: () => fake as never,
    on: () => undefined,
    quit: async () => {
      fake.quitCalled = true;
      return 'OK';
    },
  };
  if (withWal) {
    Object.assign(fake, {
      rpush: async (key: string, value: string) => {
        fake.rpushes.push({ key, value });
        const list = lists.get(key) ?? [];
        list.push(value);
        lists.set(key, list);
        return list.length;
      },
      lrange: async (key: string, start: number, stop: number) =>
        (lists.get(key) ?? []).slice(start, stop < 0 ? undefined : stop + 1),
    });
  }
  return fake;
}

/** Build a RoomSession-shaped object without importing server internals. */
function makeSession(roomId: string, eventCount: number): AnyRecord {
  const events = Array.from({ length: eventCount }, (_, i) => ({
    seq: i + 1,
    ts: 1_700_000_000_000 + i,
    kind: 'session',
    actor: 'W56-WAL-OP',
    role: 'instructor',
    label: `event ${i} ${'x'.repeat(200)}`,
  }));
  return {
    roomId,
    scenarioId: 'SCN-ADCS-01',
    spacecraftId: 'pixxel-firefly-01',
    createdBy: 'W56-WAL-OP',
    sessionStartTime: 1_700_000_000_000,
    createdAt: 1_700_000_000_000,
    traineeSocketIds: [],
    activeFaults: [],
    journal: {
      roomId,
      scenarioId: 'SCN-ADCS-01',
      spacecraftId: 'pixxel-firefly-01',
      startedAt: 1_700_000_000_000,
      lastActivityAt: 1_700_000_000_000,
      events,
      mirrors: [],
      chainHead: 'a'.repeat(64),
    },
    journalSeq: eventCount,
    journalReaders: new Set<string>(['W56-WAL-OP']),
  };
}

let RedisSessionStore: typeof import('../src/server.js')['__test__']['RedisSessionStore'];
let storeCtor: new (client?: unknown, opts?: { readTtlMs?: number }) => {
  set(id: string, s: unknown): void;
  delete(id: string): void;
  close(): void;
  hydrate(id: string): Promise<unknown>;
};

beforeAll(async () => {
  const mod = await import('../src/server.js');
  RedisSessionStore = mod.__test__.RedisSessionStore as never;
  storeCtor = RedisSessionStore as never;
});

describe('W56 item 5: journal persistence is append-only, not O(n²)', () => {
  it('pushes one WAL record per append instead of re-writing the whole session', async () => {
    const fake = makeFakeRedis(true);
    const store = new storeCtor(fake);
    const room = 'W56-WAL-APPEND';
    const appends = 40;

    for (let i = 0; i < appends; i++) {
      // Each append advances journalSeq by one, exactly as journalRoomEvent does.
      store.set(room, makeSession(room, i + 1));
    }

    // RED WITHOUT THE FIX: pre-fix there was no rpush path at all — every
    // append issued a full serializeSession() `set`.
    expect(fake.rpushes.length).toBeGreaterThan(0);
    expect(fake.rpushes.length).toBeLessThanOrEqual(appends);
    // The WAL records must be per-append deltas, not whole sessions.
    const walBytes = fake.rpushes.reduce((n, r) => n + r.value.length, 0);
    const firstFullSetBytes = fake.sets[0]?.value.length ?? 0;
    if (firstFullSetBytes > 0) {
      // A WAL record is dramatically smaller than a full journal snapshot.
      expect(walBytes / fake.rpushes.length).toBeLessThan(firstFullSetBytes);
    }
    store.close();
  });

  it('coalesces a burst of appends into far fewer full snapshots', async () => {
    const fake = makeFakeRedis(true);
    const store = new storeCtor(fake);
    const room = 'W56-WAL-COALESCE';
    const appends = 40;
    for (let i = 0; i < appends; i++) {
      store.set(room, makeSession(room, i + 1));
    }
    // RED WITHOUT THE FIX: pre-fix snapshot count == append count (every set()
    // serialized the whole journal). Post-fix the coalescing timer collapses
    // the synchronous burst into one snapshot.
    expect(fake.sets.length).toBeLessThan(appends);

    // ...and after the window elapses the snapshot exists (state is not lost).
    await new Promise((r) => setTimeout(r, 1200));
    expect(fake.sets.length).toBeGreaterThanOrEqual(1);
    store.close();
  });

  it('keeps total durable bytes growing ~linearly with the append count', async () => {
    const bytesFor = async (appends: number): Promise<number> => {
      const fake = makeFakeRedis(true);
      const store = new storeCtor(fake);
      const room = 'W56-WAL-LINEAR';
      for (let i = 0; i < appends; i++) store.set(room, makeSession(room, i + 1));
      await new Promise((r) => setTimeout(r, 1200)); // let the snapshot land
      const total = fake.sets.reduce((n, s) => n + s.value.length, 0)
        + fake.rpushes.reduce((n, s) => n + s.value.length, 0);
      store.close();
      return total;
    };
    const small = await bytesFor(10);
    const large = await bytesFor(40);
    // 4x the appends must cost far less than 4x * (journal size) — i.e. the
    // write volume is driven by the deltas, not by N full snapshots.
    // RED WITHOUT THE FIX: pre-fix, bytes(40)/bytes(10) ≈ 16x (quadratic).
    expect(large).toBeLessThan(small * 8);
  });

  it('falls back to a full snapshot when the client has no WAL support', async () => {
    const fake = makeFakeRedis(false); // no rpush/lrange — the W44 shape
    const store = new storeCtor(fake);
    const room = 'W56-WAL-NOWAL';
    store.set(room, makeSession(room, 1));
    // The durable copy must still be written — the WAL is an optimisation, not
    // a new requirement. (GREEN pre-fix: this is the unchanged path.)
    expect(fake.sets.length).toBe(1);
    expect(fake.sets[0].key).toBe(`orbitdeck:session:${room}`);
    expect(JSON.parse(fake.sets[0].value).journalSeq).toBe(1);
    store.close();
  });

  it('drops the room key on delete and clears pending snapshot state', async () => {
    const fake = makeFakeRedis(true);
    const store = new storeCtor(fake);
    const room = 'W56-WAL-DELETE';
    store.set(room, makeSession(room, 1));
    store.delete(room);
    expect(fake.dels).toContain(`orbitdeck:session:${room}`);
    // A delete must not leave a timer that later resurrects the room.
    const before = fake.sets.length;
    await new Promise((r) => setTimeout(r, 1200));
    expect(fake.sets.length).toBe(before);
    store.close();
  });

  it('flushes pending snapshots on close() so shutdown is not one window stale', async () => {
    const fake = makeFakeRedis(true);
    const store = new storeCtor(fake);
    const room = 'W56-WAL-CLOSE';
    store.set(room, makeSession(room, 5));
    const before = fake.sets.length;
    // RED WITHOUT THE FIX: pre-fix there was no coalescing, so there was
    // nothing to flush (this case is trivially green); it now guards the new
    // behaviour — close() must synchronously push the pending snapshot.
    store.close();
    expect(fake.sets.length).toBeGreaterThan(before);
    expect(fake.quitCalled).toBe(true);
  });
});