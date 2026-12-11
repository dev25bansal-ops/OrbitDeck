/**
 * Idempotent client outbox — behaviour pins for the unwired pilot foundation
 * (`idempotentOutbox.ts`).
 *
 * This module is dead-until-wired by design; these tests are what make the
 * eventual wiring safe to do confidently. Every test runs against in-memory
 * adapters and a controllable client clock — no real IndexedDB, no timers,
 * no network. Each describe block names the failure it would catch: the
 * semantics below (FIFO order, ack-only deletion, never-expire, conflict
 * preservation) are exactly the properties that silently break an
 * at-least-once queue if a future edit "simplifies" them.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  IdempotentOutbox,
  InMemoryOutboxAdapter,
  IndexedDbOutboxAdapter,
  OutboxPersistenceError,
  createDefaultOutboxAdapter,
  createIdempotentOutbox,
  isPermanentFailureStatus,
  newIdempotencyKey,
  type OutboxEntry,
  type OutboxRecordType,
  type OutboxStorageAdapter,
} from './idempotentOutbox';
import { sha256HexOfSource } from './scenarioSourceHash';

const DAY_MS = 86_400_000;

function makeClock(start = 1_000_000) {
  let t = start;
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
    set: (ms: number) => {
      t = ms;
    },
  };
}

async function makeOutbox(opts: { adapter?: InMemoryOutboxAdapter; start?: number } = {}) {
  const clock = makeClock(opts.start);
  const adapter = opts.adapter ?? new InMemoryOutboxAdapter();
  const outbox = await createIdempotentOutbox(adapter, { now: clock.now });
  return { outbox, adapter, clock };
}

/** Drain helper: the exact awaited keys, in the order `peek()` yields them. */
async function drainKeysInFifoOrder(outbox: IdempotentOutbox): Promise<string[]> {
  const keys: string[] = [];
  for (;;) {
    const next = await outbox.peek();
    if (!next) return keys;
    keys.push(next.idempotencyKey);
    await outbox.markInflight(next.idempotencyKey);
    const acked = await outbox.deleteOnAck(next.idempotencyKey);
    expect(acked).toBe(true);
  }
}

describe('enqueue — new keys, minted keys, hash', () => {
  it('enqueues a new key as pending with attempts 0 and stamps the client clock', async () => {
    const { outbox } = await makeOutbox({ start: 42_000 });
    const result = await outbox.enqueue({ recordType: 'aar', payload: '{"a":1}', idempotencyKey: 'key-1' });
    expect(result.outcome).toBe('enqueued');
    expect(result.entry).toMatchObject({
      idempotencyKey: 'key-1',
      recordType: 'aar',
      payload: '{"a":1}',
      createdAtMs: 42_000,
      attempts: 0,
      state: 'pending',
      seq: 0,
    });
    expect(result.entry.payloadHash).toBe(sha256HexOfSource('{"a":1}'));
    expect(result.entry.lastAttemptAtMs).toBeUndefined();
    expect(result.entry.lastError).toBeUndefined();
  });

  it('payloadHash is exactly sha256HexOfSource(payload) — empty, ascii, and multi-block', async () => {
    const { outbox } = await makeOutbox();
    const payloads = ['', 'x', 'scenario_id: SCN-ADCS-01\n', 'é'.repeat(3000)];
    for (let i = 0; i < payloads.length; i++) {
      const { entry } = await outbox.enqueue({
        recordType: 'alert',
        payload: payloads[i],
        idempotencyKey: `hash-${i}`,
      });
      expect(entry.payloadHash, `payload ${i}`).toBe(sha256HexOfSource(payloads[i]));
      expect(entry.payloadHash).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('mints a UUIDv4-shaped key when the caller supplies none', async () => {
    const { outbox } = await makeOutbox();
    const first = await outbox.enqueue({ recordType: 'journal-entry', payload: 'one' });
    const second = await outbox.enqueue({ recordType: 'journal-entry', payload: 'two' });
    expect(first.entry.idempotencyKey).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(second.entry.idempotencyKey).not.toBe(first.entry.idempotencyKey);
  });

  it('rejects a non-string payload and an unknown record type rather than queueing garbage', async () => {
    const { outbox } = await makeOutbox();
    await expect(
      outbox.enqueue({ recordType: 'aar', payload: 42 as unknown as string }),
    ).rejects.toThrow(TypeError);
    await expect(
      outbox.enqueue({ recordType: 'telemetry' as OutboxRecordType, payload: '{}' }),
    ).rejects.toThrow(/unknown recordType/);
    await expect(
      outbox.enqueue({ recordType: 'aar', payload: '{}', idempotencyKey: '' }),
    ).rejects.toThrow(/non-empty/);
    expect((await outbox.list()).totalCount).toBe(0);
  });

  it('newIdempotencyKey returns distinct v4 UUIDs', () => {
    const a = newIdempotencyKey();
    const b = newIdempotencyKey();
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(b).not.toBe(a);
  });
});

describe('enqueue — dedupe: same key + same hash is a no-op', () => {
  it('returns the existing entry unchanged and stores no second copy', async () => {
    const { outbox, adapter } = await makeOutbox();
    const first = await outbox.enqueue({ recordType: 'aar', payload: 'bytes', idempotencyKey: 'dup' });
    const again = await outbox.enqueue({ recordType: 'aar', payload: 'bytes', idempotencyKey: 'dup' });
    expect(again.outcome).toBe('deduped');
    expect(again.entry).toEqual(first.entry);
    expect((await adapter.loadAll())).toHaveLength(1);
    expect((await outbox.list()).totalCount).toBe(1);
  });

  it('dedupe does not reset state or attempts on an entry that already moved', async () => {
    const { outbox } = await makeOutbox();
    await outbox.enqueue({ recordType: 'aar', payload: 'bytes', idempotencyKey: 'dup2' });
    await outbox.markInflight('dup2');
    await outbox.markTransientFailure('dup2', 'net down');
    const again = await outbox.enqueue({ recordType: 'aar', payload: 'bytes', idempotencyKey: 'dup2' });
    expect(again.outcome).toBe('deduped');
    expect(again.entry.state).toBe('pending');
    expect(again.entry.attempts).toBe(1);
    expect(again.entry.lastError).toBe('net down');
  });

  it('same-key re-enqueue with identical bytes does NOT clear a conflict parking', async () => {
    const { outbox } = await makeOutbox();
    await outbox.enqueue({ recordType: 'aar', payload: 'original', idempotencyKey: 'sticky' });
    await outbox.enqueue({ recordType: 'aar', payload: 'clobber', idempotencyKey: 'sticky' });
    // Re-sending the ORIGINAL bytes is still a dedupe against stored bytes —
    // the conflict flag must survive until an operator resolves it.
    const again = await outbox.enqueue({ recordType: 'aar', payload: 'original', idempotencyKey: 'sticky' });
    expect(again.outcome).toBe('deduped');
    expect(again.entry.state).toBe('conflict');
    expect((await outbox.peek())?.idempotencyKey).toBeUndefined();
  });
});

describe('enqueue — conflict: same key + different bytes never overwrites', () => {
  it('parks the entry as conflict, preserves the original payload, records the offending hash', async () => {
    const { outbox } = await makeOutbox();
    await outbox.enqueue({ recordType: 'aar', payload: 'original-bytes', idempotencyKey: 'clash' });
    const conflicted = await outbox.enqueue({ recordType: 'aar', payload: 'different-bytes', idempotencyKey: 'clash' });
    expect(conflicted.outcome).toBe('conflict');
    expect(conflicted.entry.state).toBe('conflict');
    expect(conflicted.entry.payload).toBe('original-bytes');
    expect(conflicted.entry.payloadHash).toBe(sha256HexOfSource('original-bytes'));
    expect(conflicted.entry.conflictingPayloadHash).toBe(sha256HexOfSource('different-bytes'));

    const stored = await outbox.get('clash');
    expect(stored?.payload).toBe('original-bytes');
    expect(stored?.state).toBe('conflict');
    // A conflicted entry is not deliverable.
    expect(await outbox.peek()).toBeUndefined();
    const view = await outbox.list();
    expect(view.conflicts.map((e) => e.idempotencyKey)).toEqual(['clash']);
    expect(view.conflicts[0].conflictingPayloadHash).toBe(sha256HexOfSource('different-bytes'));
  });

  it('same key + same bytes but a different record type is also a conflict', async () => {
    const { outbox } = await makeOutbox();
    await outbox.enqueue({ recordType: 'aar', payload: 'same', idempotencyKey: 'typed' });
    const result = await outbox.enqueue({ recordType: 'alert', payload: 'same', idempotencyKey: 'typed' });
    expect(result.outcome).toBe('conflict');
    expect(result.entry.recordType).toBe('aar');
  });

  it('retry() and transient/failed marking never clear a conflict', async () => {
    const { outbox } = await makeOutbox();
    await outbox.enqueue({ recordType: 'aar', payload: 'a', idempotencyKey: 'c1' });
    await outbox.enqueue({ recordType: 'aar', payload: 'b', idempotencyKey: 'c1' });
    expect((await outbox.retry('c1'))?.state).toBe('conflict');
    expect((await outbox.markTransientFailure('c1', 'x'))?.state).toBe('conflict');
    expect((await outbox.markFailedPermanent('c1', 'x'))?.state).toBe('conflict');
    expect(await outbox.markInflight('c1')).toBeUndefined();
  });
});

describe('FIFO — insertion order, preserved across transient failure', () => {
  it('peek returns entries in insertion order and never removes them', async () => {
    const { outbox } = await makeOutbox();
    for (const k of ['k1', 'k2', 'k3']) {
      await outbox.enqueue({ recordType: 'aar', payload: `p-${k}`, idempotencyKey: k });
    }
    expect((await outbox.peek())?.idempotencyKey).toBe('k1');
    expect((await outbox.peek())?.idempotencyKey, 'peek is non-destructive').toBe('k1');
    expect((await outbox.list()).totalCount).toBe(3);
  });

  it('a transient failure mid-drain keeps the entry at the head, in place', async () => {
    const { outbox } = await makeOutbox();
    for (const k of ['k1', 'k2', 'k3']) {
      await outbox.enqueue({ recordType: 'aar', payload: `p-${k}`, idempotencyKey: k });
    }
    await outbox.markInflight('k1');
    await outbox.markTransientFailure('k1', 'connection reset');

    // k1 is STILL first — a failed head does not rotate to the back.
    expect((await outbox.peek())?.idempotencyKey).toBe('k1');
    const failed = await outbox.get('k1');
    expect(failed?.state).toBe('pending');
    expect(failed?.attempts).toBe(1);
    expect(failed?.lastError).toBe('connection reset');
    expect(failed?.seq).toBe(0);

    // Full drain still yields strict insertion order.
    expect(await drainKeysInFifoOrder(outbox)).toEqual(['k1', 'k2', 'k3']);
  });

  it('an inflight head is skipped by peek until it fails back to pending', async () => {
    const { outbox } = await makeOutbox();
    for (const k of ['k1', 'k2']) {
      await outbox.enqueue({ recordType: 'alert', payload: k, idempotencyKey: k });
    }
    await outbox.markInflight('k1');
    expect((await outbox.peek())?.idempotencyKey).toBe('k2');
    await outbox.markTransientFailure('k1', 'timeout');
    expect((await outbox.peek())?.idempotencyKey).toBe('k1');
  });

  it('ordering follows insertion sequence, not the (skewable) client clock', async () => {
    const clock = makeClock(10_000);
    const outbox = await createIdempotentOutbox(new InMemoryOutboxAdapter(), { now: clock.now });
    await outbox.enqueue({ recordType: 'aar', payload: 'first', idempotencyKey: 'first' });
    clock.set(5); // device clock jumped backwards
    await outbox.enqueue({ recordType: 'aar', payload: 'second', idempotencyKey: 'second' });
    expect((await outbox.peek())?.idempotencyKey).toBe('first');
  });
});

describe('markInflight', () => {
  it('counts attempts and stamps lastAttemptAtMs; a repeat call does not double-count', async () => {
    const clock = makeClock(7_000);
    const outbox = await createIdempotentOutbox(new InMemoryOutboxAdapter(), { now: clock.now });
    await outbox.enqueue({ recordType: 'aar', payload: 'p', idempotencyKey: 'm1' });
    clock.set(9_000);
    const inflight = await outbox.markInflight('m1');
    expect(inflight?.state).toBe('inflight');
    expect(inflight?.attempts).toBe(1);
    expect(inflight?.lastAttemptAtMs).toBe(9_000);
    clock.set(11_000);
    const again = await outbox.markInflight('m1');
    expect(again?.attempts, 'already inflight: no second attempt counted').toBe(1);
    expect(again?.lastAttemptAtMs).toBe(9_000);
  });

  it('returns undefined for unknown keys and parked entries', async () => {
    const { outbox } = await makeOutbox();
    await outbox.enqueue({ recordType: 'aar', payload: 'p', idempotencyKey: 'parked' });
    await outbox.markFailedPermanent('parked', 'HTTP 400');
    expect(await outbox.markInflight('missing')).toBeUndefined();
    expect(await outbox.markInflight('parked')).toBeUndefined();
    expect((await outbox.get('parked'))?.attempts).toBe(0);
  });
});

describe('deleteOnAck — the only removal path', () => {
  it('an entry survives peek, inflight, transient failure, and failed-permanent marking', async () => {
    const { outbox, adapter } = await makeOutbox();
    await outbox.enqueue({ recordType: 'journal-entry', payload: 'entry', idempotencyKey: 'stay' });
    await outbox.peek();
    await outbox.markInflight('stay');
    await outbox.markTransientFailure('stay', 'offline');
    await outbox.markInflight('stay');
    await outbox.markFailedPermanent('stay', 'HTTP 422');
    await outbox.retry('stay');
    expect(await outbox.get('stay')).toBeDefined();
    expect((await adapter.loadAll()).map((e) => e.idempotencyKey)).toEqual(['stay']);
    expect((await outbox.list()).totalCount).toBe(1);
  });

  it('deleteOnAck removes the entry from memory and storage, and reports presence', async () => {
    const { outbox, adapter } = await makeOutbox();
    await outbox.enqueue({ recordType: 'aar', payload: 'p', idempotencyKey: 'gone' });
    await outbox.markInflight('gone');
    expect(await outbox.deleteOnAck('gone')).toBe(true);
    expect(await outbox.get('gone')).toBeUndefined();
    expect(await adapter.loadAll()).toEqual([]);
    expect(await outbox.deleteOnAck('gone')).toBe(false);
    expect(await outbox.peek()).toBeUndefined();
  });
});

describe('failed-permanent — parked out of peek until retried', () => {
  it('is excluded from peek until retry(), and retry restores its original position', async () => {
    const { outbox } = await makeOutbox();
    for (const k of ['a', 'b', 'c']) {
      await outbox.enqueue({ recordType: 'aar', payload: k, idempotencyKey: k });
    }
    await outbox.markInflight('a');
    await outbox.markFailedPermanent('a', 'HTTP 400: bad record');

    // Drain order skips the parked head entirely.
    expect((await outbox.peek())?.idempotencyKey).toBe('b');
    const view = await outbox.list();
    expect(view.failedPermanent.map((e) => e.idempotencyKey)).toEqual(['a']);
    expect(view.failedPermanent[0].lastError).toBe('HTTP 400: bad record');
    expect(view.countByState['failed-permanent']).toBe(1);

    expect(await drainKeysInFifoOrder(outbox)).toEqual(['b', 'c']);

    const retried = await outbox.retry('a');
    expect(retried?.state).toBe('pending');
    expect(retried?.seq, 'retry keeps the original FIFO position').toBe(0);
    expect((await outbox.peek())?.idempotencyKey).toBe('a');
  });

  it('the head of the queue is the retried entry only after earlier pending entries are gone', async () => {
    const { outbox } = await makeOutbox();
    await outbox.enqueue({ recordType: 'aar', payload: 'p', idempotencyKey: 'head' });
    await outbox.enqueue({ recordType: 'aar', payload: 'p', idempotencyKey: 'tail' });
    await outbox.markFailedPermanent('head', 'HTTP 409');
    await outbox.retry('head');
    // Original positions: head (seq 0) before tail (seq 1).
    expect((await outbox.peek())?.idempotencyKey).toBe('head');
  });

  it('retryAllFailedPermanent retries every parked entry and reports the count', async () => {
    const { outbox } = await makeOutbox();
    for (const k of ['x', 'y', 'z']) {
      await outbox.enqueue({ recordType: 'alert', payload: k, idempotencyKey: k });
    }
    await outbox.markFailedPermanent('x', 'HTTP 400');
    await outbox.markFailedPermanent('z', 'HTTP 403');
    expect(await outbox.retryAllFailedPermanent()).toBe(2);
    expect((await outbox.list()).failedPermanent).toEqual([]);
    expect(await drainKeysInFifoOrder(outbox)).toEqual(['x', 'y', 'z']);
    expect(await outbox.retryAllFailedPermanent()).toBe(0);
  });

  it('retry on a pending entry is a no-op that changes nothing', async () => {
    const { outbox } = await makeOutbox();
    await outbox.enqueue({ recordType: 'aar', payload: 'p', idempotencyKey: 'p1' });
    const before = await outbox.get('p1');
    expect(await outbox.retry('p1')).toEqual(before);
    expect(await outbox.retry('missing')).toBeUndefined();
  });

  it('isPermanentFailureStatus: 4xx permanent except 408/429; 5xx and others transient', () => {
    for (const s of [400, 401, 403, 404, 409, 422]) expect(isPermanentFailureStatus(s), `HTTP ${s}`).toBe(true);
    for (const s of [408, 429, 500, 502, 503, 0, 200, 302]) expect(isPermanentFailureStatus(s), `HTTP ${s}`).toBe(false);
  });
});

describe('no expiry — entries never time-expire (NO TTL)', () => {
  it('an entry survives arbitrary client-clock advance, in any state', async () => {
    const clock = makeClock(1_000);
    const outbox = await createIdempotentOutbox(new InMemoryOutboxAdapter(), { now: clock.now });
    await outbox.enqueue({ recordType: 'aar', payload: 'ancient', idempotencyKey: 'old' });
    await outbox.enqueue({ recordType: 'alert', payload: 'parked', idempotencyKey: 'parked' });
    await outbox.markFailedPermanent('parked', 'HTTP 400');

    clock.advance(365 * DAY_MS); // a year later, by the device clock
    expect((await outbox.peek())?.idempotencyKey).toBe('old');
    const view = await outbox.list();
    expect(view.totalCount).toBe(2);
    expect(view.oldestAgeMs).toBe(365 * DAY_MS);
    expect(view.failedPermanent.map((e) => e.idempotencyKey)).toEqual(['parked']);

    clock.advance(10 * 365 * DAY_MS); // a decade: still there
    expect((await outbox.get('old'))?.payload).toBe('ancient');
    expect((await outbox.list()).totalCount).toBe(2);
  });

  it('the entry shape carries no expiry field — there is nowhere for a TTL to hide', async () => {
    const { outbox } = await makeOutbox();
    const { entry } = await outbox.enqueue({ recordType: 'aar', payload: 'p', idempotencyKey: 'shape' });
    expect(Object.keys(entry).sort()).toEqual(
      ['attempts', 'createdAtMs', 'idempotencyKey', 'payload', 'payloadHash', 'recordType', 'seq', 'state'].sort(),
    );
  });
});

describe('persistence round-trip through the adapter snapshot', () => {
  it('snapshot → fromSnapshot → new outbox restores entries, order, attempts, and parked state', async () => {
    const clock = makeClock(50_000);
    const adapterA = new InMemoryOutboxAdapter();
    const outboxA = await createIdempotentOutbox(adapterA, { now: clock.now });
    await outboxA.enqueue({ recordType: 'aar', payload: '{"id":"a"}', idempotencyKey: 'r1' });
    await outboxA.enqueue({ recordType: 'journal-entry', payload: 'journal', idempotencyKey: 'r2' });
    await outboxA.enqueue({ recordType: 'alert', payload: 'alert!', idempotencyKey: 'r3' });
    await outboxA.markInflight('r1');
    await outboxA.markTransientFailure('r1', 'offline');
    await outboxA.markInflight('r1');
    await outboxA.markFailedPermanent('r1', 'HTTP 400');
    await outboxA.markInflight('r2'); // left inflight — page "dies" here

    const snapshot = adapterA.snapshot();
    const adapterB = InMemoryOutboxAdapter.fromSnapshot(snapshot);
    clock.advance(5 * DAY_MS);
    const outboxB = await createIdempotentOutbox(adapterB, { now: clock.now });

    expect(await outboxB.get('r1')).toMatchObject({
      payload: '{"id":"a"}',
      state: 'failed-permanent',
      attempts: 2,
      lastError: 'HTTP 400',
      seq: 0,
    });
    // The entry stranded inflight by the dead page is recovered to pending.
    expect(await outboxB.get('r2')).toMatchObject({ state: 'pending', attempts: 1, seq: 1 });
    expect((await outboxB.peek())?.idempotencyKey).toBe('r2');

    // Sequence assignment continues after the restored maximum seq.
    const { entry: next } = await outboxB.enqueue({ recordType: 'aar', payload: 'later', idempotencyKey: 'r4' });
    expect(next.seq).toBe(3);
    expect(await drainKeysInFifoOrderAfterRetry(outboxB)).toEqual(['r2', 'r3', 'r4']);
    await outboxB.retry('r1');
    expect((await outboxB.peek())?.idempotencyKey).toBe('r1');
  });

  async function drainKeysInFifoOrderAfterRetry(outbox: IdempotentOutbox): Promise<string[]> {
    return drainKeysInFifoOrder(outbox);
  }

  it('snapshot is exact JSON of the stored entries (round-trips losslessly)', async () => {
    const { outbox, adapter } = await makeOutbox();
    await outbox.enqueue({ recordType: 'alert', payload: 'é✓', idempotencyKey: 'u1' });
    const restored = await InMemoryOutboxAdapter.fromSnapshot(adapter.snapshot()).loadAll();
    expect(restored).toEqual(await adapter.loadAll());
    expect(restored[0].payload).toBe('é✓');
  });

  it('fromSnapshot refuses malformed snapshots instead of queueing garbage', () => {
    expect(() => InMemoryOutboxAdapter.fromSnapshot('not json')).toThrow(TypeError);
    expect(() => InMemoryOutboxAdapter.fromSnapshot('{"a":1}')).toThrow(TypeError);
    expect(() => InMemoryOutboxAdapter.fromSnapshot('[{"idempotencyKey":42}]')).toThrow(/malformed/);
  });

  it('loadAll returns clones — mutating a loaded entry cannot corrupt the store', async () => {
    const adapter = new InMemoryOutboxAdapter();
    const outbox = await createIdempotentOutbox(adapter, {});
    await outbox.enqueue({ recordType: 'aar', payload: 'safe', idempotencyKey: 's1' });
    const loaded = await adapter.loadAll();
    loaded[0].payload = 'tampered';
    loaded[0].state = 'pending';
    expect((await adapter.loadAll())[0].payload).toBe('safe');
    // And entries handed out by the outbox are clones too.
    const got = await outbox.get('s1');
    if (got) got.payload = 'tampered';
    expect((await outbox.get('s1'))?.payload).toBe('safe');
  });
});

describe('init / inflight recovery', () => {
  it('recovers a stranded inflight entry to pending at its original position', async () => {
    const adapter = new InMemoryOutboxAdapter();
    const first = await createIdempotentOutbox(adapter, {});
    await first.enqueue({ recordType: 'aar', payload: 'x', idempotencyKey: 'i1' });
    await first.enqueue({ recordType: 'aar', payload: 'y', idempotencyKey: 'i2' });
    await first.markInflight('i1');
    // Simulate reload: a brand-new outbox over the same adapter.
    const second = await createIdempotentOutbox(adapter, {});
    expect((await second.get('i1'))?.state).toBe('pending');
    expect((await second.peek())?.idempotencyKey).toBe('i1');
    expect((await second.get('i1'))?.attempts, 'the interrupted attempt stays counted').toBe(1);
  });

  it('operations before init() throw a clear error instead of acting on an empty queue', async () => {
    const outbox = new IdempotentOutbox(new InMemoryOutboxAdapter(), {});
    await expect(outbox.enqueue({ recordType: 'aar', payload: 'p' })).rejects.toThrow(/not initialized/);
    await expect(outbox.peek()).rejects.toThrow(/not initialized/);
    await expect(outbox.list()).rejects.toThrow(/not initialized/);
  });
});

describe('operator view — list()', () => {
  it('reports counts by record type and state, oldest age, and per-entry attempts/lastError', async () => {
    const clock = makeClock(100_000);
    const outbox = await createIdempotentOutbox(new InMemoryOutboxAdapter(), { now: clock.now });
    await outbox.enqueue({ recordType: 'aar', payload: 'a', idempotencyKey: 'v1' });
    clock.advance(1_000);
    await outbox.enqueue({ recordType: 'aar', payload: 'b', idempotencyKey: 'v2' });
    await outbox.enqueue({ recordType: 'journal-entry', payload: 'c', idempotencyKey: 'v3' });
    await outbox.enqueue({ recordType: 'alert', payload: 'd', idempotencyKey: 'v4' });
    await outbox.markInflight('v2');
    await outbox.markTransientFailure('v2', 'HTTP 503');
    await outbox.markFailedPermanent('v3', 'HTTP 400');

    clock.advance(60_000);
    const view = await outbox.list();
    expect(view.generatedAtMs).toBe(161_000);
    expect(view.totalCount).toBe(4);
    expect(view.countByRecordType).toEqual({ aar: 2, 'journal-entry': 1, alert: 1 });
    expect(view.countByState).toEqual({ pending: 3, inflight: 0, 'failed-permanent': 1, conflict: 0 });
    expect(view.oldestAgeMs).toBe(61_000);
    expect(view.entries.map((e) => e.idempotencyKey)).toEqual(['v1', 'v2', 'v3', 'v4']);
    expect(view.entries[1]).toMatchObject({ attempts: 1, lastError: 'HTTP 503', ageMs: 60_000 });
    expect(view.entries[0].lastAttemptAtMs).toBeNull();
    expect(view.entries[0].lastError).toBeNull();
    expect(view.entries[0].ageMs).toBe(61_000);
    expect(view.failedPermanent.map((e) => e.idempotencyKey)).toEqual(['v3']);
    expect(view.conflicts).toEqual([]);
  });

  it('is empty-queue safe: zero counts, null oldest age, empty sets', async () => {
    const { outbox } = await makeOutbox();
    const view = await outbox.list();
    expect(view.totalCount).toBe(0);
    expect(view.countByRecordType).toEqual({ aar: 0, 'journal-entry': 0, alert: 0 });
    expect(view.countByState).toEqual({ pending: 0, inflight: 0, 'failed-permanent': 0, conflict: 0 });
    expect(view.oldestAgeMs).toBeNull();
    expect(view.entries).toEqual([]);
  });

  it('is plain serializable data with no payload bytes leaked into the view', async () => {
    const { outbox } = await makeOutbox();
    await outbox.enqueue({ recordType: 'aar', payload: 'SECRET-PAYLOAD', idempotencyKey: 'ser' });
    const view = await outbox.list();
    expect(JSON.parse(JSON.stringify(view))).toEqual(view);
    expect(JSON.stringify(view)).not.toContain('SECRET-PAYLOAD');
  });

  it('clamps age at zero when the client clock moved backwards', async () => {
    const clock = makeClock(10_000);
    const outbox = await createIdempotentOutbox(new InMemoryOutboxAdapter(), { now: clock.now });
    await outbox.enqueue({ recordType: 'aar', payload: 'p', idempotencyKey: 'skew' });
    clock.set(4_000);
    const view = await outbox.list();
    expect(view.entries[0].ageMs).toBe(0);
    expect(view.oldestAgeMs).toBe(0);
  });
});

describe('adapters — selection and graceful degradation', () => {
  it('InMemoryOutboxAdapter reports volatile (non-persistent) semantics', () => {
    const adapter = new InMemoryOutboxAdapter();
    expect(adapter.kind).toBe('memory');
    expect(adapter.persistent).toBe(false);
  });

  it('createDefaultOutboxAdapter picks memory when IndexedDB is absent (jsdom/node)', () => {
    // vitest runs jsdom here, which exposes no indexedDB — this pins the
    // guarded `typeof indexedDB !== 'undefined'` fallback branch.
    expect(typeof indexedDB === 'undefined' || adapterIsIndexedDb(createDefaultOutboxAdapter())).toBe(true);
    const adapter = createDefaultOutboxAdapter();
    if (typeof indexedDB === 'undefined') {
      expect(adapter.kind).toBe('memory');
      expect(adapter.persistent).toBe(false);
    }
    function adapterIsIndexedDb(a: { kind: string }): boolean {
      return a.kind === 'indexeddb';
    }
  });

  it('IndexedDbOutboxAdapter without a real IndexedDB degrades to memory instead of throwing', async () => {
    // Whether jsdom provides indexedDB or not, constructing + using the
    // adapter must never throw, and entries written must read back — via
    // IndexedDB or via the in-memory fallback. No payload assertions about
    // cross-reload durability are made: that needs a real browser profile.
    const adapter = new IndexedDbOutboxAdapter();
    const entry: OutboxEntry = {
      idempotencyKey: 'idb-probe',
      recordType: 'alert',
      payload: 'probe',
      payloadHash: sha256HexOfSource('probe'),
      createdAtMs: 1,
      attempts: 0,
      state: 'pending',
      seq: 0,
    };
    const removeSpy = vi.spyOn(adapter, 'remove');
    await adapter.save(entry);
    const loaded = await adapter.loadAll();
    expect(loaded.some((e) => e.idempotencyKey === 'idb-probe')).toBe(true);
    await adapter.remove('idb-probe');
    expect(removeSpy).toHaveBeenCalledWith('idb-probe');
    expect((await adapter.loadAll()).some((e) => e.idempotencyKey === 'idb-probe')).toBe(false);
    void removeSpy.mockRestore();
  });
});

describe('unknown keys — every operation is a safe no-op', () => {
  it('get/mark/retry return undefined (or false) and store nothing', async () => {
    const { outbox } = await makeOutbox();
    expect(await outbox.get('nope')).toBeUndefined();
    expect(await outbox.markInflight('nope')).toBeUndefined();
    expect(await outbox.markTransientFailure('nope', 'x')).toBeUndefined();
    expect(await outbox.markFailedPermanent('nope', 'x')).toBeUndefined();
    expect(await outbox.retry('nope')).toBeUndefined();
    expect(await outbox.deleteOnAck('nope')).toBe(false);
    expect((await outbox.list()).totalCount).toBe(0);
  });
});

/**
 * Rejecting adapter for B1: wraps a real InMemoryOutboxAdapter but refuses
 * the NEXT save/remove on demand, so each mutation's failure path can be
 * pinned against memory/storage agreement afterwards.
 */
function makeRejectingAdapter(initial: readonly OutboxEntry[] = []) {
  const inner = new InMemoryOutboxAdapter(initial);
  let rejectNextSave = false;
  let rejectNextRemove = false;
  const adapter: typeof inner = {
    kind: 'memory',
    persistent: false,
    loadAll: () => inner.loadAll(),
    save: async (entry: OutboxEntry) => {
      if (rejectNextSave) {
        rejectNextSave = false;
        throw new Error('QuotaExceededError: simulated adapter rejection');
      }
      return inner.save(entry);
    },
    remove: async (key: string) => {
      if (rejectNextRemove) {
        rejectNextRemove = false;
        throw new Error('simulated remove rejection');
      }
      return inner.remove(key);
    },
  } as unknown as typeof inner;
  return {
    inner,
    adapter,
    rejectNextSave: () => {
      rejectNextSave = true;
    },
    rejectNextRemove: () => {
      rejectNextRemove = true;
    },
  };
}

describe('B1 — adapter rejection cannot diverge memory from storage', () => {
  it('enqueue: a rejected save leaves NO peekable/deduping ghost entry and burns no seq', async () => {
    const rig = makeRejectingAdapter();
    const outbox = await createIdempotentOutbox(rig.adapter, { now: makeClock(1_000).now });
    rig.rejectNextSave();
    await expect(
      outbox.enqueue({ recordType: 'aar', payload: 'p', idempotencyKey: 'ghost' }),
    ).rejects.toBeInstanceOf(OutboxPersistenceError);
    // Memory and storage agree: nothing queued anywhere.
    expect(await outbox.get('ghost')).toBeUndefined();
    expect(await outbox.peek()).toBeUndefined();
    expect(await rig.inner.loadAll()).toEqual([]);
    // The same enqueue now succeeds fresh — not "deduped" against a ghost.
    const retry = await outbox.enqueue({ recordType: 'aar', payload: 'p', idempotencyKey: 'ghost' });
    expect(retry.outcome).toBe('enqueued');
    expect(retry.entry.seq).toBe(0);
  });

  it('enqueue(conflict): a rejected save rolls the entry back to its pre-conflict state', async () => {
    const rig = makeRejectingAdapter();
    const outbox = await createIdempotentOutbox(rig.adapter, { now: makeClock(1_000).now });
    await outbox.enqueue({ recordType: 'aar', payload: 'orig', idempotencyKey: 'k' });
    rig.rejectNextSave();
    await expect(
      outbox.enqueue({ recordType: 'aar', payload: 'clobber', idempotencyKey: 'k' }),
    ).rejects.toBeInstanceOf(OutboxPersistenceError);
    // Not parked, no diagnostic recorded — in EITHER store.
    expect(await outbox.get('k')).toMatchObject({ state: 'pending', payload: 'orig' });
    expect((await outbox.get('k'))?.conflictingPayloadHash).toBeUndefined();
    expect((await rig.inner.loadAll())[0]).toMatchObject({ state: 'pending', payload: 'orig' });
    expect((await rig.inner.loadAll())[0].conflictingPayloadHash).toBeUndefined();
    expect((await outbox.peek())?.idempotencyKey).toBe('k');
  });

  it('markInflight: a rejected save leaves the entry pending (head NOT excluded from peek)', async () => {
    const rig = makeRejectingAdapter();
    const outbox = await createIdempotentOutbox(rig.adapter, { now: makeClock(1_000).now });
    await outbox.enqueue({ recordType: 'aar', payload: 'p', idempotencyKey: 'k' });
    rig.rejectNextSave();
    await expect(outbox.markInflight('k')).rejects.toBeInstanceOf(OutboxPersistenceError);
    expect(await outbox.get('k')).toMatchObject({ state: 'pending', attempts: 0 });
    expect((await outbox.get('k'))?.lastAttemptAtMs).toBeUndefined();
    expect((await rig.inner.loadAll())[0]).toMatchObject({ state: 'pending', attempts: 0 });
    expect((await outbox.peek())?.idempotencyKey).toBe('k');
  });

  it('deleteOnAck: a rejected remove RETAINS the entry — never told "acked" while storage keeps it', async () => {
    const rig = makeRejectingAdapter();
    const outbox = await createIdempotentOutbox(rig.adapter, { now: makeClock(1_000).now });
    await outbox.enqueue({ recordType: 'aar', payload: 'p', idempotencyKey: 'k' });
    rig.rejectNextRemove();
    await expect(outbox.deleteOnAck('k')).rejects.toBeInstanceOf(OutboxPersistenceError);
    // Still present in BOTH stores; the caller can retry the ack.
    expect(await outbox.get('k')).toBeDefined();
    expect((await rig.inner.loadAll()).map((e) => e.idempotencyKey)).toEqual(['k']);
    expect(await outbox.deleteOnAck('k')).toBe(true);
    expect(await outbox.get('k')).toBeUndefined();
    expect(await rig.inner.loadAll()).toEqual([]);
  });

  it('markTransientFailure / markFailedPermanent / retry roll back on a rejected save', async () => {
    const rig = makeRejectingAdapter();
    const outbox = await createIdempotentOutbox(rig.adapter, { now: makeClock(1_000).now });
    await outbox.enqueue({ recordType: 'aar', payload: 'p', idempotencyKey: 'k' });
    await outbox.markInflight('k');
    rig.rejectNextSave();
    await expect(outbox.markTransientFailure('k', 'net')).rejects.toBeInstanceOf(OutboxPersistenceError);
    expect(await outbox.get('k')).toMatchObject({ state: 'inflight' });
    expect((await outbox.get('k'))?.lastError).toBeUndefined();
    expect((await rig.inner.loadAll())[0]).toMatchObject({ state: 'inflight' });

    await outbox.markFailedPermanent('k', 'HTTP 400');
    rig.rejectNextSave();
    await expect(outbox.retry('k')).rejects.toBeInstanceOf(OutboxPersistenceError);
    expect(await outbox.get('k')).toMatchObject({ state: 'failed-permanent' });
    expect((await rig.inner.loadAll())[0]).toMatchObject({ state: 'failed-permanent' });

    rig.rejectNextSave();
    await expect(outbox.markFailedPermanent('k', 'HTTP 403')).rejects.toBeInstanceOf(OutboxPersistenceError);
    expect((await outbox.get('k'))?.lastError).toBe('HTTP 400');
    expect((await rig.inner.loadAll())[0].lastError).toBe('HTTP 400');
  });

  it('retryAllFailedPermanent: one rejected save throws, earlier retries stand in both stores, the failed one is restored', async () => {
    const rig = makeRejectingAdapter();
    const outbox = await createIdempotentOutbox(rig.adapter, { now: makeClock(1_000).now });
    for (const k of ['a', 'b']) await outbox.enqueue({ recordType: 'aar', payload: k, idempotencyKey: k });
    await outbox.markFailedPermanent('a', 'HTTP 400');
    await outbox.markFailedPermanent('b', 'HTTP 400');
    // Let the FIRST retry save through, reject the second.
    const realSave = rig.adapter.save.bind(rig.adapter);
    let saveCalls = 0;
    rig.adapter.save = async (entry: OutboxEntry) => {
      saveCalls += 1;
      if (saveCalls === 2) throw new Error('simulated mid-loop rejection');
      return realSave(entry);
    };
    await expect(outbox.retryAllFailedPermanent()).rejects.toBeInstanceOf(OutboxPersistenceError);
    rig.adapter.save = realSave;
    // 'a' retried in memory AND storage; 'b' parked in both. No divergence.
    expect((await outbox.get('a'))?.state).toBe('pending');
    expect((await outbox.get('b'))?.state).toBe('failed-permanent');
    const stored = await rig.inner.loadAll();
    expect(stored.find((e) => e.idempotencyKey === 'a')?.state).toBe('pending');
    expect(stored.find((e) => e.idempotencyKey === 'b')?.state).toBe('failed-permanent');
  });

  it('init inflight recovery: one rejected save does NOT reject init or lose the loaded entries', async () => {
    const clock = makeClock(5_000);
    const good: OutboxEntry[] = [
      {
        idempotencyKey: 'stranded', recordType: 'aar', payload: 'x',
        payloadHash: sha256HexOfSource('x'), createdAtMs: 1, attempts: 1,
        state: 'inflight', seq: 0,
      },
      {
        idempotencyKey: 'fine', recordType: 'alert', payload: 'y',
        payloadHash: sha256HexOfSource('y'), createdAtMs: 2, attempts: 0,
        state: 'pending', seq: 1,
      },
    ];
    const rig = makeRejectingAdapter(good);
    rig.rejectNextSave(); // the recovery save for 'stranded' fails
    const outbox = await createIdempotentOutbox(rig.adapter, { now: clock.now });
    // Init resolved; BOTH entries loaded. The stranded one stays inflight
    // (honest: still excluded from peek, still visible via list) rather
    // than vanishing or aborting the load.
    expect((await outbox.list()).totalCount).toBe(2);
    expect((await outbox.get('stranded'))?.state).toBe('inflight');
    expect((await outbox.peek())?.idempotencyKey).toBe('fine');
    // A second init over the same adapter now recovers it cleanly.
    const second = await createIdempotentOutbox(rig.adapter, { now: clock.now });
    expect((await second.get('stranded'))?.state).toBe('pending');
    expect((await second.peek())?.idempotencyKey).toBe('stranded');
  });
});

function healthyEntry(overrides: Partial<OutboxEntry> = {}): OutboxEntry {
  const payload = overrides.payload ?? 'healthy-bytes';
  return {
    idempotencyKey: 'h1',
    recordType: 'aar',
    payload,
    payloadHash: sha256HexOfSource(payload),
    createdAtMs: 1_000,
    attempts: 0,
    state: 'pending',
    seq: 0,
    ...overrides,
  };
}

describe('B2 — init() validates EVERY loaded entry, whatever the adapter', () => {
  async function initWith(entries: OutboxEntry[]): Promise<IdempotentOutbox> {
    return createIdempotentOutbox(new InMemoryOutboxAdapter(entries), {});
  }

  it('a healthy entry loads normally', async () => {
    const outbox = await initWith([healthyEntry()]);
    expect((await outbox.peek())?.idempotencyKey).toBe('h1');
  });

  it('non-finite seq (the 1e999 → Infinity poison) is rejected at load', async () => {
    await expect(initWith([healthyEntry({ seq: Number.POSITIVE_INFINITY })])).rejects.toThrow(/invalid numeric/);
    await expect(initWith([healthyEntry({ seq: Number.NaN })])).rejects.toThrow(/invalid numeric/);
  });

  it('negative seq/attempts/createdAtMs are rejected at load', async () => {
    await expect(initWith([healthyEntry({ seq: -1 })])).rejects.toThrow(/invalid numeric/);
    await expect(initWith([healthyEntry({ attempts: -1 })])).rejects.toThrow(/invalid numeric/);
    await expect(initWith([healthyEntry({ createdAtMs: -5 })])).rejects.toThrow(/invalid numeric/);
    await expect(initWith([healthyEntry({ attempts: Number.NaN })])).rejects.toThrow(/invalid numeric/);
  });

  it('a tampered payload under a foreign hash is rejected at load (payloadHash must equal sha256(payload))', async () => {
    const forged = healthyEntry({ payload: 'tampered-bytes', payloadHash: sha256HexOfSource('original-bytes') });
    await expect(initWith([forged])).rejects.toThrow(/payloadHash does not match/);
  });

  it('duplicate idempotency keys in the loaded set are rejected at load', async () => {
    const a = healthyEntry({ idempotencyKey: 'dup', seq: 0 });
    const b = healthyEntry({ idempotencyKey: 'dup', seq: 1, payload: 'other' });
    // A raw loadAll that returns both rows verbatim — the InMemory
    // adapter's Map would collapse the duplicate before init ever sees it
    // (exactly the storage-layer masking init()'s own check exists to catch).
    const rawAdapter = {
      kind: 'memory',
      persistent: false,
      loadAll: async () => [a, b].map((e) => ({ ...e })),
      save: async () => undefined,
      remove: async () => undefined,
    } as unknown as InMemoryOutboxAdapter;
    await expect(createIdempotentOutbox(rawAdapter, {})).rejects.toThrow(/duplicate idempotencyKey/);
  });

  it('the same hardening reaches fromSnapshot (shared validator)', () => {
    const poisoned = healthyEntry({ seq: Number.POSITIVE_INFINITY });
    // Infinity serializes to null in JSON — shape gate rejects it either way.
    expect(() => InMemoryOutboxAdapter.fromSnapshot(JSON.stringify([poisoned]))).toThrow(TypeError);
    const forged = healthyEntry({ payload: 'tampered', payloadHash: sha256HexOfSource('orig') });
    expect(() => InMemoryOutboxAdapter.fromSnapshot(JSON.stringify([forged]))).toThrow(/payloadHash does not match/);
    const neg = healthyEntry({ attempts: -2 });
    expect(() => InMemoryOutboxAdapter.fromSnapshot(JSON.stringify([neg]))).toThrow(/invalid numeric/);
  });
});

describe('B3 — IndexedDbOutboxAdapter reports persistence only after a proven open', () => {
  it('a fresh adapter reports memory/false until an open succeeds', () => {
    const adapter = new IndexedDbOutboxAdapter();
    expect(adapter.kind).toBe('memory');
    expect(adapter.persistent).toBe(false);
  });
});

describe('B4 — lone-surrogate payloads cannot dedupe-collide', () => {
  it('the collision pair really is hash-equal (why the guard exists)', () => {
    expect(sha256HexOfSource('bad\ud800x')).toBe(sha256HexOfSource('bad�x'));
  });

  it('enqueue refuses a lone-surrogate payload loudly and stores nothing', async () => {
    const { outbox, adapter } = await makeOutbox();
    await expect(
      outbox.enqueue({ recordType: 'aar', payload: 'bad\ud800x', idempotencyKey: 'surr' }),
    ).rejects.toThrow(/lone surrogate/);
    expect(await outbox.get('surr')).toBeUndefined();
    expect(await adapter.loadAll()).toEqual([]);
  });

  it('the replacement-char payload enqueues fine, and the lone-surrogate twin is still refused (never a silent dedupe)', async () => {
    const { outbox } = await makeOutbox();
    const first = await outbox.enqueue({ recordType: 'aar', payload: 'bad�x', idempotencyKey: 'pair' });
    expect(first.outcome).toBe('enqueued');
    await expect(
      outbox.enqueue({ recordType: 'aar', payload: 'bad\ud800x', idempotencyKey: 'pair' }),
    ).rejects.toThrow(/lone surrogate/);
    // The stored entry is untouched — not deduped, not conflicted.
    expect((await outbox.get('pair'))?.payload).toBe('bad�x');
    expect((await outbox.get('pair'))?.state).toBe('pending');
  });

  it('a well-formed surrogate pair (astral character) enqueues normally', async () => {
    const { outbox } = await makeOutbox();
    const result = await outbox.enqueue({ recordType: 'aar', payload: 'rocket 🚀', idempotencyKey: 'astro' });
    expect(result.outcome).toBe('enqueued');
    expect(result.entry.payload).toBe('rocket 🚀');
  });
});

describe('conflict diagnostic — the FIRST clash is kept, not the last (dropped 9th finding)', () => {
  it('repeated conflicting enqueues keep the first conflictingPayloadHash', async () => {
    const { outbox } = await makeOutbox();
    await outbox.enqueue({ recordType: 'aar', payload: 'orig', idempotencyKey: 'k9' });
    await outbox.enqueue({ recordType: 'aar', payload: 'clash-one', idempotencyKey: 'k9' });
    const second = await outbox.enqueue({ recordType: 'aar', payload: 'clash-two', idempotencyKey: 'k9' });
    expect(second.outcome).toBe('conflict');
    expect(second.entry.conflictingPayloadHash).toBe(sha256HexOfSource('clash-one'));
    expect((await outbox.get('k9'))?.conflictingPayloadHash).toBe(sha256HexOfSource('clash-one'));
    const view = await outbox.list();
    expect(view.conflicts[0].conflictingPayloadHash).toBe(sha256HexOfSource('clash-one'));
    // Still a conflict outcome for the second clash — only the diagnostic is sticky.
    expect((await outbox.get('k9'))?.state).toBe('conflict');
  });
});

/**
 * Review residuals (independent review of the XTCE/outbox lane):
 *   R1 (MEDIUM) blocked-reopen race — openDb() must synchronously leave
 *      'blocked' when it starts a retry, so concurrent post-blocked
 *      callers share ONE reopen instead of spawning orphans.
 *   R2 (MEDIUM) same-instance serialization — concurrent enqueues must
 *      mint distinct seqs in FIFO order, and a rollback must never
 *      clobber a sibling mutation that already persisted.
 *   R3 (LOW) init must reject duplicate seqs, not just duplicate keys.
 *   R4 (LOW) fromSnapshot must reject duplicate keys instead of letting
 *      Map.set silently collapse them.
 */
describe('R2 — concurrent same-instance operations are serialized', () => {
  it('Promise.all concurrent enqueues mint distinct seqs and FIFO order survives reload', async () => {
    // Pre-fix: both enqueues read nextSeq=0 before either save resolves,
    // both stored seq=0 — FIFO order then rides on storage iteration
    // order, and the R3 duplicate-seq guard would reject the reload.
    const adapter = new InMemoryOutboxAdapter();
    const outbox = await createIdempotentOutbox(adapter, { now: makeClock(1_000).now });
    const results = await Promise.all([
      outbox.enqueue({ recordType: 'aar', payload: 'one', idempotencyKey: 'cc1' }),
      outbox.enqueue({ recordType: 'aar', payload: 'two', idempotencyKey: 'cc2' }),
      outbox.enqueue({ recordType: 'aar', payload: 'three', idempotencyKey: 'cc3' }),
    ]);
    for (const r of results) expect(r.outcome).toBe('enqueued');
    expect(results.map((r) => r.entry.seq)).toEqual([0, 1, 2]);

    // FIFO order survives a reload over the same adapter.
    const reloaded = await createIdempotentOutbox(adapter, {});
    const drained: string[] = [];
    for (;;) {
      const next = await reloaded.peek();
      if (!next) break;
      drained.push(next.idempotencyKey);
      await reloaded.markInflight(next.idempotencyKey);
      await reloaded.deleteOnAck(next.idempotencyKey);
    }
    expect(drained).toEqual(['cc1', 'cc2', 'cc3']);
  });

  it('concurrent markInflight + markTransientFailure with the first save rejecting: memory == storage after both settle', async () => {
    // Pre-fix: both mutations snapshot the SAME pre-call entry; whichever
    // settles last wins in memory — if the failing mutation's rollback
    // lands after the sibling's save persisted, rollback resurrects the
    // pre-sibling snapshot in memory while storage holds the sibling's
    // mutation (divergence vs the :490-492 guarantee).
    const rig = makeRejectingAdapter();
    const outbox = await createIdempotentOutbox(rig.adapter, { now: makeClock(1_000).now });
    await outbox.enqueue({ recordType: 'aar', payload: 'p', idempotencyKey: 'race' });
    rig.rejectNextSave(); // the FIRST save to run rejects; the second persists
    const [inflightResult, transientResult] = await Promise.allSettled([
      outbox.markInflight('race'),
      outbox.markTransientFailure('race', 'net down'),
    ]);
    // markInflight ran first (call order) and its save was the rejected one.
    expect(inflightResult.status).toBe('rejected');
    expect(transientResult.status).toBe('fulfilled');
    const memory = await outbox.get('race');
    const stored = (await rig.inner.loadAll()).find((e) => e.idempotencyKey === 'race');
    expect(memory).toEqual(stored);
    // The surviving mutation is the transient failure applied to the
    // restored (pre-inflight) entry: pending with lastError, no attempt
    // counted by the rejected inflight save.
    expect(memory).toMatchObject({ state: 'pending', attempts: 0, lastError: 'net down' });
  });
});

describe('R3 — init rejects duplicate seq values', () => {
  it('two distinct keys both carrying seq=0 make init reject', async () => {
    // Pre-fix: init's dup check covered idempotencyKey only, so two
    // entries sharing seq=0 loaded silently and corrupted FIFO order.
    const a = healthyEntry({ idempotencyKey: 'seq-a', seq: 0 });
    const b = healthyEntry({ idempotencyKey: 'seq-b', seq: 0, payload: 'other-bytes' });
    const rawAdapter = {
      kind: 'memory',
      persistent: false,
      loadAll: async () => [a, b].map((e) => ({ ...e })),
      save: async () => undefined,
      remove: async () => undefined,
    } as unknown as InMemoryOutboxAdapter;
    await expect(createIdempotentOutbox(rawAdapter, {})).rejects.toThrow(/duplicate seq/);
  });
});

describe('R4 — fromSnapshot refuses duplicate keys instead of silently collapsing them', () => {
  it('a snapshot array carrying the same key twice (different payloads) throws', () => {
    // Pre-fix: the constructor seed loop's Map.set collapsed the second
    // entry over the first — the first entry vanished with no signal.
    const first = healthyEntry({ idempotencyKey: 'snap-dup', seq: 0, payload: 'first-bytes' });
    const second = healthyEntry({ idempotencyKey: 'snap-dup', seq: 1, payload: 'second-bytes' });
    expect(() =>
      InMemoryOutboxAdapter.fromSnapshot(JSON.stringify([first, second])),
    ).toThrow(/duplicate idempotencyKey/);
    // And the plain constructor seed path refuses duplicates too.
    expect(() => new InMemoryOutboxAdapter([first, second])).toThrow(/duplicate idempotencyKey/);
  });
});

describe('R1 — blocked-reopen race: only the first post-blocked caller reopens', () => {
  it('concurrent openDb callers after a blocked settle spawn exactly one reopen', async () => {
    // Drives the REAL IndexedDbOutboxAdapter against a fake
    // IDBFactory whose first open blocks (onblocked) and whose second
    // open stays pending until the test releases it. Pre-fix, both
    // concurrent callers saw backend==='blocked' (it only changed when
    // an open settled) and each nulled dbPromise + spawned its own
    // indexedDB.open — orphan connections, and either settle could flip
    // backend back to 'blocked' over 'indexeddb'.
    interface FakeRequest {
      result: unknown;
      error: unknown;
      onsuccess: (() => void) | null;
      onerror: (() => void) | null;
      onblocked: (() => void) | null;
      onupgradeneeded: (() => void) | null;
    }
    const requests: FakeRequest[] = [];
    let openCalls = 0;
    const fakeFactory = {
      open: () => {
        openCalls += 1;
        const req: FakeRequest = {
          result: undefined, error: null,
          onsuccess: null, onerror: null, onblocked: null, onupgradeneeded: null,
        };
        requests.push(req);
        // Fire asynchronously like a real IDBRequest.
        queueMicrotask(() => {
          if (openCalls === 1) req.onblocked?.();
          // the reopen (call 2+) stays pending until released below
        });
        return req;
      },
    };
    const g = globalThis as unknown as { indexedDB?: unknown };
    const saved = g.indexedDB;
    g.indexedDB = fakeFactory;
    try {
      const adapter = new IndexedDbOutboxAdapter();
      // First operation: open #1 blocks → settles backend='blocked',
      // operation falls back to memory.
      await adapter.loadAll();
      expect(openCalls).toBe(1);
      expect(adapter.kind).toBe('memory');

      // Two concurrent operations after the blocked settle: exactly ONE
      // reopen may be spawned (openCalls 1 → 2), and both must await the
      // same in-flight promise — neither resolves to the memory fallback
      // while the reopen is pending.
      let settledCount = 0;
      const p1 = adapter.loadAll().then((v) => { settledCount += 1; return v; });
      const p2 = adapter.loadAll().then((v) => { settledCount += 1; return v; });
      // Let both callers run their synchronous openDb() prefix.
      await Promise.resolve();
      await Promise.resolve();
      expect(openCalls).toBe(2);
      expect(settledCount).toBe(0);

      // Release the reopen successfully: both callers proceed against
      // the same connection; backend reports persistent IndexedDB.
      const fakeDb = {
        objectStoreNames: { contains: () => true },
        transaction: () => {
          throw new Error('no transaction expected in this pin');
        },
      };
      const reopen = requests[1];
      reopen.result = fakeDb;
      reopen.onsuccess?.();
      // loadAll proceeds to transaction() on the fake db — the throw
      // surfaces as a rejection of BOTH callers (not the fallback).
      const outcomes = await Promise.allSettled([p1, p2]);
      expect(outcomes.map((o) => o.status)).toEqual(['rejected', 'rejected']);
      expect(adapter.kind).toBe('indexeddb');
      expect(adapter.persistent).toBe(true);
      expect(openCalls).toBe(2);
    } finally {
      if (saved === undefined) delete g.indexedDB;
      else g.indexedDB = saved;
    }
  });
});

/**
 * Guard/cleanup lifecycle residuals (third review pass):
 *   G1 (MEDIUM) mutation PRECONDITIONS evaluated synchronously OUTSIDE the
 *      mutex — only the persist was chained, so guard and locked core
 *      decided on different snapshots. Concurrent same-key ops both passed
 *      their guards: double markInflight counted 2 attempts, a mark racing
 *      deleteOnAck hit the locked core's missing-entry plain Error, and two
 *      concurrent deleteOnAck both returned true.
 *   G2 (LOW) reads (get/peek/list) unchained while persistMutationLocked
 *      mutates memory BEFORE awaiting save — a read racing a persist could
 *      observe a mutation the adapter later rejects (unconfirmed state).
 *   G3 (LOW) init() unchained — a re-init racing live ops could clear()
 *      just-enqueued entries and reset nextSeq (seq reuse).
 * All three pins below FAIL on the pre-fix source and pass after: every
 * state precondition is re-read inside the serialized callback, reads are
 * chained through serialized(), and init() is chained (with a second
 * concurrent init serialized after it, never interleaved).
 */
describe('G1 — mutation preconditions are evaluated INSIDE the mutex', () => {
  it('two concurrent markInflight on a pending entry count exactly one attempt; the second returns the inflight entry', async () => {
    const { outbox, adapter } = await makeOutbox();
    await outbox.enqueue({ recordType: 'aar', payload: 'p', idempotencyKey: 'g1a' });
    const [first, second] = await Promise.all([
      outbox.markInflight('g1a'),
      outbox.markInflight('g1a'),
    ]);
    // The second caller observes the first's inflight state inside the lock:
    // no double-count (:785 contract), both callers get the inflight entry.
    expect(first?.state).toBe('inflight');
    expect(second?.state).toBe('inflight');
    expect(first?.attempts).toBe(1);
    expect(second?.attempts, 'second concurrent markInflight must not double-count').toBe(1);
    expect((await outbox.get('g1a'))?.attempts).toBe(1);
    expect((await adapter.loadAll()).find((e) => e.idempotencyKey === 'g1a')?.attempts).toBe(1);
  });

  it('markTransientFailure racing a preceding deleteOnAck resolves to undefined (documented no-op), never the locked-core missing-entry Error', async () => {
    const { outbox } = await makeOutbox();
    await outbox.enqueue({ recordType: 'aar', payload: 'p', idempotencyKey: 'g1b' });
    await expect(
      Promise.all([outbox.deleteOnAck('g1b'), outbox.markTransientFailure('g1b', 'net down')]),
    ).resolves.toEqual([true, undefined]);
    expect(await outbox.get('g1b')).toBeUndefined();
  });

  it('two concurrent deleteOnAck on one entry return [true, false] — exactly one caller is told the entry was deleted', async () => {
    const { outbox } = await makeOutbox();
    await outbox.enqueue({ recordType: 'aar', payload: 'p', idempotencyKey: 'g1c' });
    const results = await Promise.all([outbox.deleteOnAck('g1c'), outbox.deleteOnAck('g1c')]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(results).toEqual([true, false]);
    expect(await outbox.get('g1c')).toBeUndefined();
  });

  it('concurrent markFailedPermanent then retry: retry re-evaluates state inside the lock', async () => {
    // Pre-fix: retry's outer guard saw `pending` and returned a clone WITHOUT
    // chaining, while markFailedPermanent proceeded — the caller was told the
    // retry was a no-op against a snapshot that no longer existed by settle
    // time, and the final state stayed failed-permanent. Post-fix the retry
    // runs after the park inside the lock, observes failed-permanent (its
    // target state), and un-parks it to pending.
    const { outbox } = await makeOutbox();
    await outbox.enqueue({ recordType: 'aar', payload: 'p', idempotencyKey: 'g1d' });
    const [parked, retried] = await Promise.all([
      outbox.markFailedPermanent('g1d', 'HTTP 400'),
      outbox.retry('g1d'),
    ]);
    expect(parked?.state).toBe('failed-permanent');
    // Serialized after the park: retry sees failed-permanent and un-parks it.
    expect(retried?.state).toBe('pending');
    expect((await outbox.get('g1d'))?.state).toBe('pending');
  });
});

describe('G2 — reads are chained through the mutex (no unconfirmed mutations observed)', () => {
  it('get() issued while a markInflight save is pending waits for the chain and observes only the confirmed outcome', async () => {
    // Deferred-save adapter: the first save after arming blocks on a gate
    // the test releases. enqueue's save happens before arming.
    const inner = new InMemoryOutboxAdapter();
    let gate: Promise<void> | null = null;
    let release: ((v: void) => void) | null = null;
    const adapter: OutboxStorageAdapter = {
      kind: 'memory',
      persistent: false,
      loadAll: () => inner.loadAll(),
      save: async (entry) => {
        if (gate) await gate;
        return inner.save(entry);
      },
      remove: (key) => inner.remove(key),
    };
    const outbox = await createIdempotentOutbox(adapter, { now: makeClock(1_000).now });
    await outbox.enqueue({ recordType: 'aar', payload: 'p', idempotencyKey: 'g2' });

    // Arm the gate, start markInflight (memory mutates to inflight/attempts=1
    // synchronously inside persistMutationLocked, then awaits the gated save).
    gate = new Promise<void>((resolve) => { release = resolve; });
    const inflightP = outbox.markInflight('g2');
    // Let the locked op reach its awaited save.
    await Promise.resolve();
    await Promise.resolve();

    let readSettled = false;
    const readP = outbox.get('g2').then((v) => { readSettled = true; return v; });
    // Give the read every chance to (incorrectly) resolve early.
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(readSettled, 'get() must not resolve while the mutation it follows is still unconfirmed').toBe(false);

    // Release the gate: the save persists, the mutation confirms, and only
    // then may the chained read resolve — observing the confirmed state.
    release?.();
    gate = null;
    const inflight = await inflightP;
    expect(inflight?.state).toBe('inflight');
    const observed = await readP;
    expect(readSettled).toBe(true);
    expect(observed).toMatchObject({ state: 'inflight', attempts: 1 });
  });

  it('get() racing a markInflight whose gated save REJECTS observes the rolled-back pending state, never the unconfirmed inflight mutation', async () => {
    // Gated adapter whose save, once released, REJECTS: the mutation holds
    // the chain (memory already inflight/attempts=1, save pending), the read
    // is issued behind it, then the save fails and rollback runs. A chained
    // read observes pending/attempts=0 after rollback; an unchained read
    // resolves immediately with the unconfirmed inflight/attempts=1.
    const inner = new InMemoryOutboxAdapter();
    let gate: Promise<void> | null = null;
    let release: ((v: void) => void) | null = null;
    let armed = false;
    const adapter: OutboxStorageAdapter = {
      kind: 'memory',
      persistent: false,
      loadAll: () => inner.loadAll(),
      save: async (entry) => {
        if (armed && gate) await gate;
        if (armed) throw new Error('simulated gated save rejection');
        return inner.save(entry);
      },
      remove: (key) => inner.remove(key),
    };
    const outbox = await createIdempotentOutbox(adapter, { now: makeClock(1_000).now });
    await outbox.enqueue({ recordType: 'aar', payload: 'p', idempotencyKey: 'g2b' });

    armed = true;
    gate = new Promise<void>((resolve) => { release = resolve; });
    const inflightP = outbox.markInflight('g2b');
    // Let the locked op reach its gated save (memory already mutated).
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    let readSettled = false;
    const readP = outbox.get('g2b').then((v) => { readSettled = true; return v; });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(readSettled, 'chained get must wait for the gated mutation to settle').toBe(false);

    release?.();
    await expect(inflightP).rejects.toBeInstanceOf(OutboxPersistenceError);
    armed = false;
    gate = null;
    // Chained read ran after rollback: pending, attempts 0 — memory==storage.
    expect(await readP).toMatchObject({ state: 'pending', attempts: 0 });
    expect((await outbox.get('g2b'))?.state).toBe('pending');
    expect((await inner.loadAll())[0]).toMatchObject({ state: 'pending', attempts: 0 });
  });

  it('peek() and list() issued behind a pending mutation observe only settled state', async () => {
    const { outbox } = await makeOutbox();
    await outbox.enqueue({ recordType: 'aar', payload: 'p1', idempotencyKey: 'g2c1' });
    await outbox.enqueue({ recordType: 'aar', payload: 'p2', idempotencyKey: 'g2c2' });
    const [parked, peeked, view] = await Promise.all([
      outbox.markFailedPermanent('g2c1', 'HTTP 400'),
      outbox.peek(),
      outbox.list(),
    ]);
    expect(parked?.state).toBe('failed-permanent');
    // Both reads were chained AFTER the park: neither may surface g2c1 as
    // the head / as pending.
    expect(peeked?.idempotencyKey, 'peek chained after the park must skip the parked head').toBe('g2c2');
    expect(view.countByState['failed-permanent']).toBe(1);
    expect(view.countByState.pending).toBe(1);
  });
});

describe('G3 — re-init racing live ops is serialized (no clear()/nextSeq reset under live entries)', () => {
  it('a second init() issued after an enqueue does not wipe the just-enqueued entry or reuse its seq', async () => {
    // Gated adapter: save() blocks while armed. Pre-fix init() is UNCHAINED:
    // enqueue A (seq 0) persists; enqueue B starts, its save blocks on the
    // gate (B not yet in memory, nextSeq still 1); re-init() runs to
    // completion meanwhile — its clear() loads only [A] from storage and
    // resets nextSeq to 1; when B's save releases, B joins memory with the
    // STALE seq 1 captured before the reset — and a further enqueue then
    // reuses seq … deterministically caught below by the read-settled +
    // final-state assertions. Post-fix init() is chained behind B: the
    // re-init cannot clear()/reset until B has settled (and B's chained
    // slot precedes it), so storage holds [A, B] when the reload happens.
    const inner = new InMemoryOutboxAdapter();
    let gate: Promise<void> | null = null;
    let release: ((v: void) => void) | null = null;
    let armed = false;
    const adapter: OutboxStorageAdapter = {
      kind: 'memory',
      persistent: false,
      loadAll: () => inner.loadAll(),
      save: async (entry) => {
        if (armed && gate) await gate;
        return inner.save(entry);
      },
      remove: (key) => inner.remove(key),
    };
    const outbox = await createIdempotentOutbox(adapter, { now: makeClock(1_000).now });
    await outbox.enqueue({ recordType: 'aar', payload: 'live', idempotencyKey: 'g3-live' });

    armed = true;
    gate = new Promise<void>((resolve) => { release = resolve; });
    const enqP = outbox.enqueue({ recordType: 'aar', payload: 'after', idempotencyKey: 'g3-after' });
    // Let the enqueue reach its gated save.
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    let reinitSettled = false;
    const reinitP = outbox.init().then((v) => { reinitSettled = true; return v; });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(reinitSettled, 're-init must wait for the in-flight enqueue (chained), not clear() under it').toBe(false);

    release?.();
    armed = false;
    gate = null;
    const after = (await Promise.all([reinitP, enqP]))[1];
    expect(after.entry.seq).toBe(1);

    expect(await outbox.get('g3-live')).toBeDefined();
    expect(await outbox.get('g3-after')).toBeDefined();
    const third = await outbox.enqueue({ recordType: 'aar', payload: 'third', idempotencyKey: 'g3-third' });
    expect(third.entry.seq, 'nextSeq after re-init must continue past every loaded seq').toBe(2);
    // Storage and memory agree, seqs distinct (no reuse), FIFO intact.
    const stored = await inner.loadAll();
    expect(stored.map((e) => e.idempotencyKey)).toEqual(['g3-live', 'g3-after', 'g3-third']);
    expect(stored.map((e) => e.seq)).toEqual([0, 1, 2]);
    expect((await outbox.list()).totalCount).toBe(3);
  });

  it('two concurrent init() calls settle without interleaving clear()/load (second reloads the first\'s recovered state)', async () => {
    const adapter = new InMemoryOutboxAdapter();
    // Seed one inflight entry directly: chained inits must recover it once,
    // and the second init must observe the recovered pending state.
    const seeded = new InMemoryOutboxAdapter([
      healthyEntry({ idempotencyKey: 'g3-seed', seq: 0, state: 'inflight', attempts: 1 }),
    ]);
    void adapter;
    const outbox = new IdempotentOutbox(seeded, { now: makeClock(1_000).now });
    const [a, b] = await Promise.all([outbox.init(), outbox.init()]);
    expect(a).toBeInstanceOf(IdempotentOutbox);
    expect(b).toBeInstanceOf(IdempotentOutbox);
    expect((await outbox.get('g3-seed'))).toMatchObject({ state: 'pending', attempts: 1 });
    const { entry } = await outbox.enqueue({ recordType: 'aar', payload: 'next', idempotencyKey: 'g3-next' });
    expect(entry.seq).toBe(1);
  });

  it('ops issued while the FIRST init is still pending still throw not-initialized (chaining init must not queue ops across it)', async () => {
    // Gated loadAll: first init stays pending until released. assertReady()
    // must keep throwing synchronously for ops in that window — the fix
    // chains init for RE-init safety, it does not make pre-ready ops queue.
    const inner = new InMemoryOutboxAdapter();
    let releaseLoad: ((v: OutboxEntry[]) => void) | null = null;
    const adapter: OutboxStorageAdapter = {
      kind: 'memory',
      persistent: false,
      loadAll: () => new Promise<OutboxEntry[]>((resolve) => { releaseLoad = resolve; }),
      save: (e) => inner.save(e),
      remove: (k) => inner.remove(k),
    };
    const outbox = new IdempotentOutbox(adapter, { now: makeClock(1_000).now });
    const initP = outbox.init();
    await Promise.resolve();
    await expect(outbox.enqueue({ recordType: 'aar', payload: 'p' })).rejects.toThrow(/not initialized/);
    await expect(outbox.peek()).rejects.toThrow(/not initialized/);
    await expect(outbox.get('any')).rejects.toThrow(/not initialized/);
    releaseLoad?.([]);
    await initP;
    const { entry } = await outbox.enqueue({ recordType: 'aar', payload: 'p', idempotencyKey: 'g3-first' });
    expect(entry.seq).toBe(0);
  });
});
