/**
 * W44 — Redis read-through session store tests (no real Redis required).
 *
 * RedisSessionStore's constructor accepts an injected `{ get, set, del }`
 * client, so these tests drive the read-through cache directly with a stub:
 *   - get()/hydrate() fall through to Redis on a local miss and cache the
 *     JSON-parsed value with a short TTL,
 *   - concurrent misses share ONE Redis GET (in-flight dedup),
 *   - has() serves from the local cache and warms it on a miss,
 *   - delete() invalidates the local cache AND writes the delete through,
 *   - values go through serializeSession (journalReaders Set → string[]),
 *   - a stale hydrated entry (past its TTL) re-reads Redis,
 *   - a failing Redis client degrades to a miss instead of throwing.
 */

import { describe, it, expect, vi, beforeAll } from 'vitest';
import type { ReadThroughRedisClient } from '../src/server.js';

type StoreCtor = typeof import('../src/server.js')['__test__']['RedisSessionStore'];
let RedisSessionStore: StoreCtor;

beforeAll(async () => {
  const mod = await import('../src/server.js');
  RedisSessionStore = mod.__test__.RedisSessionStore;
});

interface Stub {
  client: ReadThroughRedisClient;
  backing: Map<string, string>;
  getMock: ReturnType<typeof vi.fn>;
  setMock: ReturnType<typeof vi.fn>;
  delMock: ReturnType<typeof vi.fn>;
}

/** In-memory "Redis" with call-counting mocks, keyed like the real store. */
function stubRedis(): Stub {
  const backing = new Map<string, string>();
  const getMock = vi.fn(async (key: string) => backing.get(key) ?? null);
  const setMock = vi.fn(async (key: string, value: string) => { backing.set(key, value); });
  const delMock = vi.fn(async (key: string) => { backing.delete(key); });
  return { client: { get: getMock, set: setMock, del: delMock }, backing, getMock, setMock, delMock };
}

// RoomSession is plain JSON — strings, numbers and string arrays only. This
// factory doubles as the serializability fixture used in the write-through test.
function session(roomId: string) {
  return {
    roomId,
    scenarioId: 'SCN-ADCS-01',
    spacecraftId: 'pixxel-firefly-01',
    traineeSocketIds: ['sock-1', 'sock-2'],
    activeFaults: ['RW_FAILURE'],
    sessionStartTime: 1_700_000_000_000,
    createdAt: 1_700_000_000_000,
    createdBy: 'FC-W44-INST',
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('RedisSessionStore read-through (W44)', () => {
  it('falls through to redis on a local miss and caches the parsed value', async () => {
    const stub = stubRedis();
    stub.backing.set('orbitdeck:session:W44-A', JSON.stringify(session('W44-A')));
    const store = new RedisSessionStore(stub.client);

    const hydrated = await store.hydrate('W44-A');
    expect(hydrated).toMatchObject({ roomId: 'W44-A', createdBy: 'FC-W44-INST' });
    expect(stub.getMock).toHaveBeenCalledTimes(1);
    expect(stub.getMock).toHaveBeenCalledWith('orbitdeck:session:W44-A');

    // Now cached: get() and a second hydrate are served locally, no extra read.
    expect(store.get('W44-A')).toMatchObject({ roomId: 'W44-A' });
    await store.hydrate('W44-A');
    expect(stub.getMock).toHaveBeenCalledTimes(1);
  });

  it('get() on a hard miss returns undefined now and the value after hydration', async () => {
    const stub = stubRedis();
    stub.backing.set('orbitdeck:session:W44-B', JSON.stringify(session('W44-B')));
    const store = new RedisSessionStore(stub.client);

    // Sync interface: the miss returns undefined but kicks off the (dedup'd)
    // background read-through.
    expect(store.get('W44-B')).toBeUndefined();
    await vi.waitFor(() => {
      expect(store.get('W44-B')).toMatchObject({ roomId: 'W44-B' });
    });
    // Concurrent get() re-polls never duplicated the Redis read.
    expect(stub.getMock).toHaveBeenCalledTimes(1);
  });

  it('concurrent misses share ONE redis get (in-flight dedup)', async () => {
    const stub = stubRedis();
    stub.backing.set('orbitdeck:session:W44-C', JSON.stringify(session('W44-C')));
    const store = new RedisSessionStore(stub.client);

    const results = await Promise.all([
      store.hydrate('W44-C'),
      store.hydrate('W44-C'),
      store.hydrate('W44-C'),
    ]);
    for (const r of results) expect(r).toMatchObject({ roomId: 'W44-C' });
    expect(stub.getMock).toHaveBeenCalledTimes(1);
  });

  it('has() is a local check and warms the cache through redis on a miss', async () => {
    const stub = stubRedis();
    stub.backing.set('orbitdeck:session:W44-D', JSON.stringify(session('W44-D')));
    const store = new RedisSessionStore(stub.client);

    // Miss: sync false, but the read-through is triggered.
    expect(store.has('W44-D')).toBe(false);
    await vi.waitFor(() => expect(stub.getMock).toHaveBeenCalledWith('orbitdeck:session:W44-D'));
    await store.hydrate('W44-D'); // deterministic hydration
    expect(store.has('W44-D')).toBe(true);

    // A key absent from redis stays a miss even after the warm round-trip.
    expect(store.has('W44-NEVER')).toBe(false);
    await store.hydrate('W44-NEVER');
    expect(store.has('W44-NEVER')).toBe(false);
  });

  it('set() writes plain-JSON through and delete() invalidates locally and in redis', async () => {
    const stub = stubRedis();
    const store = new RedisSessionStore(stub.client);
    const s = session('W44-E');

    store.set('W44-E', s);
    // 24h TTL write-through. S2: the payload goes through serializeSession —
    // journalReaders (a Set) is stored as a string[]; a session without one
    // serializes to an empty array, so the exact string differs from a bare
    // JSON.stringify(s). Assert on the parsed shape instead of the raw string.
    expect(stub.setMock).toHaveBeenCalledWith(
      'orbitdeck:session:W44-E',
      expect.stringContaining('"roomId":"W44-E"'),
      'EX',
      86400,
    );
    const written = JSON.parse(stub.setMock.mock.calls[0][1] as string) as { journalReaders: unknown };
    expect(Array.isArray(written.journalReaders)).toBe(true);
    expect(store.has('W44-E')).toBe(true);

    store.delete('W44-E');
    expect(store.has('W44-E')).toBe(false);
    expect(store.get('W44-E')).toBeUndefined();
    expect(stub.delMock).toHaveBeenCalledWith('orbitdeck:session:W44-E');
    expect(stub.backing.has('orbitdeck:session:W44-E')).toBe(false);
    // A later read-through sees the authoritative miss, not a resurrected room.
    await store.hydrate('W44-E');
    expect(store.get('W44-E')).toBeUndefined();
  });

  it('a hydrated entry past its TTL re-reads redis (readTtlMs injectable)', async () => {
    const stub = stubRedis();
    stub.backing.set('orbitdeck:session:W44-F', JSON.stringify(session('W44-F')));
    const store = new RedisSessionStore(stub.client, { readTtlMs: 20 });

    await store.hydrate('W44-F');
    expect(stub.getMock).toHaveBeenCalledTimes(1);
    await sleep(40); // past the 20ms freshness window
    const again = await store.hydrate('W44-F');
    expect(again).toMatchObject({ roomId: 'W44-F' });
    expect(stub.getMock).toHaveBeenCalledTimes(2); // revalidated after TTL
  });

  it('a failing redis client degrades to a miss instead of throwing', async () => {
    const failing: ReadThroughRedisClient = {
      get: vi.fn(async () => { throw new Error('redis down'); }),
      set: vi.fn(async () => { throw new Error('redis down'); }),
      del: vi.fn(async () => { throw new Error('redis down'); }),
    };
    const store = new RedisSessionStore(failing);
    await expect(store.hydrate('W44-G')).resolves.toBeUndefined();
    // And the write path is fire-and-forget: set() must not throw either.
    expect(() => store.set('W44-G', session('W44-G'))).not.toThrow();
    expect(store.has('W44-G')).toBe(true); // local copy still authoritative
  });

  // D-01: the write-through depends on set() being re-invoked after in-place
  // session mutations (seats, faults, journal appends). A follow-up set() with
  // the SAME mutated object must overwrite the durable copy — the local map
  // holds the object by reference, so the re-persist must serialize the
  // mutated state and not a stale snapshot taken at creation.
  it('a re-persist after in-place mutation overwrites the durable copy (D-01 write-through)', async () => {
    const stub = stubRedis();
    const store = new RedisSessionStore(stub.client);
    const s = session('W44-D01');

    store.set('W44-D01', s);
    s.activeFaults.push('BATTERY_LOW');
    s.traineeSocketIds.push('sock-3');
    store.set('W44-D01', s);

    expect(stub.setMock).toHaveBeenCalledTimes(2);
    const durable = JSON.parse(stub.setMock.mock.calls[1][1] as string) as {
      activeFaults: string[];
      traineeSocketIds: string[];
    };
    expect(durable.activeFaults).toContain('BATTERY_LOW');
    expect(durable.traineeSocketIds).toContain('sock-3');
    expect(stub.backing.get('orbitdeck:session:W44-D01')).toContain('BATTERY_LOW');
  });
});
