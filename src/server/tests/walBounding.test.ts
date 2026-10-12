/**
 * W59/ISS-03 — the Redis WAL must actually be bounded.
 *
 * ── The bug this pins ────────────────────────────────────────────────────
 * `RedisSessionStore.appendWal` carried a comment saying "Bound the WAL so an
 * abandoned room cannot grow the list without limit" — and then called only
 * `rpush`. There was no `LTRIM` anywhere in `src/server` (verified by grep
 * across the whole tree: zero matches). The comment described a control that
 * was never implemented.
 *
 * Two distinct leaks followed:
 *
 *   1. SIZE — one list entry per journal append, for the room's whole life,
 *      with no cap. Bounded per-room in memory by MAX_JOURNAL_EVENTS (10 000),
 *      but the Redis key is not.
 *   2. COUNT — `delete()` removed `orbitdeck:session:<id>` and left
 *      `orbitdeck:wal:<id>` behind forever. Every room ever created leaked a
 *      dead key holding its entire journal history.
 *
 * A size cap alone does not fix (2), and a delete alone does not fix (1).
 * Both are asserted here.
 *
 * ── Why the assertions are structural, not numeric ───────────────────────
 * These assert that the trim and the delete are CALLED with the right bounds,
 * rather than asserting a final list length — because the store is exercised
 * through an injected client (the SessionStore interface is synchronous by
 * design, W44), so there is no real Redis to measure against. Asserting
 * "length <= 256" against a fake would only prove the fake agrees with itself.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

type DelCall = { keys: string[] };
type TrimCall = { key: string; start: number; stop: number };
type PushCall = { key: string; value: string };

/** Minimal Redis double recording the commands under test. */
function makeFakeRedis(withLtrim = true) {
  const pushes: PushCall[] = [];
  const trims: TrimCall[] = [];
  const dels: DelCall[] = [];

  const base = {
    get: async () => null,
    set: async () => 'OK',
    del: async (key: string, ...rest: string[]) => {
      dels.push({ keys: [key, ...rest] });
      return 1;
    },
    duplicate: () => base,
    on: () => base,
    rpush: async (key: string, value: string) => {
      pushes.push({ key, value });
      return pushes.length;
    },
    lrange: async () => [] as string[],
  };
  const client = withLtrim
    ? { ...base, ltrim: async (key: string, start: number, stop: number) => {
        trims.push({ key, start, stop });
        return 'OK';
      } }
    : base;
  return { client, pushes, trims, dels };
}

/** A minimal but structurally complete RoomSession with one journal event.
 *  Shape mirrors tests/w56JournalWal.test.ts — `events`/`mirrors`/`chainHead`
 *  live INSIDE `journal`, not as siblings of it. */
function makeSession(roomId: string) {
  return {
    roomId,
    scenarioId: 'SCN-ADCS-01',
    spacecraftId: 'pixxel-firefly-01',
    createdBy: 'W59-WAL-OP',
    sessionStartTime: 1_700_000_000_000,
    createdAt: 1_700_000_000_000,
    traineeSocketIds: [],
    activeFaults: [],
    journalSeq: 1,
    journalReaders: new Set<string>(['W59-WAL-OP']),
    journal: {
      roomId,
      scenarioId: 'SCN-ADCS-01',
      spacecraftId: 'pixxel-firefly-01',
      startedAt: 1_700_000_000_000,
      lastActivityAt: 1_700_000_000_000,
      events: [{ seq: 1, kind: 'event', ts: 1_700_000_000_000, payload: { kind: 'inject' } }],
      mirrors: [],
      chainHead: 'a'.repeat(64),
    },
  };
}

const walKey = (id: string) => `orbitdeck:wal:${id}`;
/** rpush/ltrim/del are fire-and-forget; let the microtask queue drain. */
const settle = () => new Promise((r) => setTimeout(r, 0));

let storeCtor: new (client?: unknown, opts?: { readTtlMs?: number }) => {
  set(id: string, s: unknown): void;
  delete(id: string): void;
  close(): void;
};
let resolveRepoRoot: () => string;
let WAL_SLACK_ENTRIES: number;

beforeAll(async () => {
  const mod = await import('../src/server.js');
  storeCtor = mod.__test__.RedisSessionStore as never;
  WAL_SLACK_ENTRIES = (mod.__test__.RedisSessionStore as never as { WAL_SLACK_ENTRIES: number })
    .WAL_SLACK_ENTRIES;
  resolveRepoRoot = mod.__test__.resolveRepoRoot as never;
});

describe('W59/ISS-03 — the Redis WAL is bounded', () => {
  it('a journal append trims the WAL to the configured slack', async () => {
    const { client, pushes, trims } = makeFakeRedis();
    const store = new storeCtor(client);

    const roomId = 'wal-bounded-room';
    store.set(roomId, makeSession(roomId) as never);
    await settle();

    expect(pushes.length).toBeGreaterThan(0);
    expect(pushes[0].key).toBe(walKey(roomId));

    // LTRIM key -K -1: negative start indexes from the end, so this keeps the K
    // newest entries and drops the rest from the head. The head is the right
    // end to trim because the list is append-only and the snapshot (the
    // recovery base) advances behind the WAL.
    expect(trims.length).toBeGreaterThan(0);
    const trim = trims[0];
    expect(trim.key).toBe(walKey(roomId));
    expect(trim.stop).toBe(-1);
    expect(trim.start).toBe(-WAL_SLACK_ENTRIES);

    // Guard the slack itself. 0 or -1 would delete the whole list; a
    // non-positive value is a malformed LTRIM.
    expect(WAL_SLACK_ENTRIES).toBeGreaterThan(1);
  });

  it('repeated appends trim every time, so the bound does not depend on a flush', async () => {
    // A size cap enforced only on snapshot would let the list run unbounded
    // between snapshots — which is exactly the window a burst lands in.
    const { client, trims } = makeFakeRedis();
    const store = new storeCtor(client);

    const roomId = 'wal-burst-room';
    for (let i = 1; i <= 25; i++) {
      const session = makeSession(roomId) as never as {
        journalSeq: number;
        journal: {
          events: Array<{ seq: number; kind: string; ts: number; payload: unknown }>;
        };
      };
      session.journalSeq = i;
      session.journal.events = [{ seq: i, kind: 'event', ts: 1_700_000_000_000 + i, payload: { n: i } }];
      store.set(roomId, session as never);
    }
    await settle();

    // One trim per append — the bound is enforced continuously, not only when a
    // coalesced snapshot happens to fire.
    expect(trims.length).toBe(25);
  });

  it('tearing down a room deletes BOTH the session key and the orphaned WAL', async () => {
    const { client, dels } = makeFakeRedis();
    const store = new storeCtor(client);

    const roomId = 'wal-teardown-room';
    store.set(roomId, makeSession(roomId) as never);
    await settle();

    store.delete(roomId);
    await settle();

    const deleted = dels.flatMap((d) => d.keys);
    expect(deleted).toContain(`orbitdeck:session:${roomId}`);
    // THE regression assertion: this key used to be left behind forever, so
    // every room ever created leaked its entire journal history into Redis.
    expect(deleted).toContain(walKey(roomId));
  });

  it('a client WITHOUT ltrim still works — the fix is additive, not a new requirement', async () => {
    // Every W44-era injected test double omits ltrim. Optionality is what keeps
    // this change non-breaking: a store built against such a client must still
    // append (and let the coalesced snapshot cover the gap) rather than throw.
    const { client, pushes } = makeFakeRedis(false);
    const store = new storeCtor(client);

    store.set('no-ltrim-room', makeSession('no-ltrim-room') as never);
    await settle();

    expect(pushes.length).toBeGreaterThan(0);
  });
});

/**
 * A fake that ACTUALLY applies LTRIM semantics to an in-memory list, so a test
 * can measure whether the bound HOLDS — not just whether LTRIM is invoked. The
 * double above records `ltrim` calls but never trims its list, so it can only
 * prove "the trim was called with the right bounds," which is one step short of
 * "the list stops growing." Redis `LTRIM key start stop` keeps indices
 * start..stop inclusive, negative indices counting from the end.
 */
function makeEnforcingFakeRedis() {
  const lists = new Map<string, string[]>();
  let rpushCount = 0;
  function applyLtrim(list: string[], start: number, stop: number): string[] {
    const n = list.length;
    let s = start < 0 ? Math.max(0, n + start) : start;
    let e = stop < 0 ? n + stop : stop;
    if (e >= n) e = n - 1;
    if (e < 0 || s > e) return [];
    return list.slice(s, e + 1);
  }
  const client = {
    get: async () => null,
    set: async () => 'OK',
    del: async () => 1,
    duplicate: () => client,
    on: () => client,
    quit: async () => 'OK',
    rpush: async (key: string, value: string) => {
      rpushCount += 1;
      const list = lists.get(key) ?? [];
      list.push(value);
      lists.set(key, list);
      return list.length;
    },
    lrange: async (key: string) => lists.get(key) ?? [],
    ltrim: async (key: string, start: number, stop: number) => {
      const list = lists.get(key) ?? [];
      lists.set(key, applyLtrim(list, start, stop));
      return 'OK';
    },
  };
  return {
    client,
    listLen: (key: string) => lists.get(key)?.length ?? 0,
    rpushCount: () => rpushCount,
  };
}

describe('W59/ISS-03 — the bound HOLDS (measured), not just invoked', () => {
  it('appending well beyond the cap leaves the WAL at the cap, not growing unbounded', async () => {
    const { client, listLen, rpushCount } = makeEnforcingFakeRedis();
    const store = new storeCtor(client);
    const roomId = 'wal-measured-bounded';
    const appends = WAL_SLACK_ENTRIES + 144; // 400 — well past the 256 cap
    expect(appends).toBeGreaterThan(WAL_SLACK_ENTRIES); // non-vacuous: we really exceeded the cap
    for (let i = 1; i <= appends; i++) {
      const session = makeSession(roomId) as never as {
        journalSeq: number;
        journal: { events: Array<{ seq: number; kind: string; ts: number; payload: unknown }> };
      };
      session.journalSeq = i;
      session.journal.events = [{ seq: i, kind: 'event', ts: 1_700_000_000_000 + i, payload: { n: i } }];
      store.set(roomId, session as never);
    }
    await settle();

    // Every append issued a WAL push...
    expect(rpushCount()).toBe(appends);
    // ...and the list is capped at the slack, NOT at `appends`. RED-ON-REVERT:
    // if the `ltrim` call in appendWal is removed, this enforcing fake's list
    // grows to `appends` (400) and both assertions below fail.
    expect(listLen(walKey(roomId))).toBe(WAL_SLACK_ENTRIES);
    expect(listLen(walKey(roomId))).toBeLessThanOrEqual(WAL_SLACK_ENTRIES);
    store.close();
  });
});

/**
 * A server comment (the federated dimension-order note in server.ts) once
 * cited the pin for that behaviour as `tests/federatedDimensionOrder.test.ts` —
 * a path in src/server/tests where NO such file exists. The real pin is a WEB
 * test, because the dimension order is a WIRE contract the server cannot prove
 * alone (it must be compared against the client's channel list). This pin keeps
 * the citation honest: it must point at a file that actually exists.
 */
describe('finding — the federated dimension-order citation points at a real file', () => {
  it('cites src/web/tests/unit/federatedDimensionOrder.test.ts, which exists', () => {
    // resolveRepoRoot is exported precisely so tests can locate repo-root
    // files regardless of the cwd the runner starts in.
    const repoRoot = resolveRepoRoot();
    const serverSrc = readFileSync(resolve(repoRoot, 'src/server/src/server.ts'), 'utf8');

    // The real pin, and its location in the repo.
    const realPin = 'src/web/tests/unit/federatedDimensionOrder.test.ts';
    expect(existsSync(resolve(repoRoot, realPin))).toBe(true);

    // The citation must reference the real path.
    expect(serverSrc).toContain(realPin);
    // And it must NOT cite the phantom server-test path that used to be there.
    expect(serverSrc).not.toMatch(/tests\/federatedDimensionOrder\.test\.ts/);
  });
});