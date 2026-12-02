/**
 * SEC-08 (2026-09-17): the 60s prune sweep must cover ALL RateLimiter
 * instances — clearRateLimiter, hostStateRateLimiter and hostCommandRateLimiter
 * were previously missing, so entries from rotated sockets accumulated forever
 * (slow OOM on long-lived gateways; self-mintable tokens made it anonymous).
 *
 * Two observable contracts:
 *   1. pruneRateLimiters() (the exact sweep the 60s interval runs) empties
 *      every per-socket limiter of expired entries;
 *   2. socket disconnect resets entries immediately in ALL socket limiters.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client';
import jwt from 'jsonwebtoken';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const KEYS_DIR = path.resolve(__dirname, '../keys');
const HAS_RS256 = fs.existsSync(path.join(KEYS_DIR, 'jwt_private.pem'))
  && fs.existsSync(path.join(KEYS_DIR, 'jwt_public.pem'));

if (HAS_RS256) {
  process.env.JWT_PRIVATE_KEY = fs.readFileSync(path.join(KEYS_DIR, 'jwt_private.pem'), 'utf8');
  process.env.JWT_PUBLIC_KEY = fs.readFileSync(path.join(KEYS_DIR, 'jwt_public.pem'), 'utf8');
} else {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-for-unit-tests';
}

type TestExports = Record<string, any>;

/**
 * K6-02 / K6-03: the two contracts below were asserted against a list derived
 * from the SAME array the sweep iterates, which makes the assertion
 * unfalsifiable — a limiter registered in the server but missing from the
 * sweep (the original SEC-08 bug) was invisible to it. These helpers read the
 * source and cross-reference the declarations independently.
 *
 * W59/ISS-08: the declarations MOVED to src/rateLimiting.ts during
 * modularization, so this file reads THAT, not server.ts. The scan is unchanged
 * and still cross-references two independent sources (the `new RateLimiter(`
 * declarations vs. the names listed in PRUNED_RATE_LIMITERS) — which is the
 * property that makes the assertion falsifiable.
 */
const SERVER_TS = path.resolve(__dirname, '../src/rateLimiting.ts');
/** The composition root: where the socket handlers live and key the limiters. */
const SERVER_ENTRY = path.resolve(__dirname, '../src/server.ts');

/** Every `<name> = new RateLimiter(` declaration, in source order. */
function declaredRateLimiters(): string[] {
  const lines = fs.readFileSync(SERVER_TS, 'utf8').split(/\r?\n/);
  return lines
    // W59/ISS-08: the visibility modifier is now PART OF THE DECLARATION, not
    // incidental — the limiters moved to a module, so each is `export const`.
    // The previous `^\s*const` anchor matched NONE of them and the suite failed
    // with a count of 0, which reads like "no limiters exist" rather than
    // "the scan stopped matching" — the failure mode ISS-24 documented, in a
    // different file. Accepting an optional `export` keeps the scan honest
    // across the extraction.
    .map((l) => l.match(/^\s*(?:export\s+)?const\s+(\w+)\s*=\s*new RateLimiter\(/))
    .filter((m): m is RegExpMatchArray => m !== null)
    .map((m) => m[1]);
}

/** The names listed in PRUNED_RATE_LIMITERS (the array the sweep iterates). */
function sweptRateLimiterNames(): string[] {
  const lines = fs.readFileSync(SERVER_TS, 'utf8').split(/\r?\n/);
  const start = lines.findIndex((l) => l.includes('const PRUNED_RATE_LIMITERS = ['));
  expect(start).toBeGreaterThan(-1);
  const names: string[] = [];
  for (let i = start + 1; i < lines.length && !/\]/.test(lines[i]); i++) {
    const name = lines[i].trim().replace(/,$/, '');
    if (/^\w+$/.test(name)) names.push(name);
  }
  return names;
}

/**
 * Limiters keyed by socket id — derived from server.ts, not hand-listed.
 *
 * K6-03: the disconnect test previously enumerated 6 of these by hand and
 * omitted hostReleaseRateLimiter, so the A-7 reset added at server.ts:3406
 * had NO reset coverage at all.
 */
function socketKeyedRateLimiters(): string[] {
  // W59/ISS-08: this needs BOTH files. The DECLARATIONS moved to
  // src/rateLimiting.ts, but the `.hit(...)` / `.reset(...)` CALL SITES stay in
  // server.ts. Reading only the declaration file — the obvious single-file
  // simplification — returns an EMPTY list, because a limiter is "socket-keyed"
  // by how the socket layer keys it, not by where it was declared.
  //
  // Two call shapes must both match:
  //   direct:    `xRateLimiter.hit(socket.id)` / `.reset(socket.id)`
  //   predicate: `isXRateLimited(socketId)` wraps the hit, so the socket key
  //              arrives as a plain parameter and `.hit(socketId)` is what the
  //              scanner sees. Matching only the direct form returns [] for
  //              every limiter routed through a predicate — which is most of them.
  // readFileSync(path, 'utf8') already returns a string — no .join() needed.
  const callSites = fs.readFileSync(SERVER_ENTRY, 'utf8');
  return declaredRateLimiters().filter((name) =>
    new RegExp(name + '\\.(hit|reset)\\(\\s*socket(\\.id|Id|socketId)\\s*\\)').test(callSites),
  );
}
let srvMod: { __test__: TestExports };
let httpServer: import('http').Server;
let io: import('socket.io').Server;
let serverUrl = '';
const openSockets: ClientSocket[] = [];

function mintToken(payload: object): string {
  const key = HAS_RS256 ? process.env.JWT_PRIVATE_KEY! : process.env.JWT_SECRET!;
  const algo = HAS_RS256 ? 'RS256' : 'HS256';
  return jwt.sign(payload, key, { algorithm: algo as 'HS256' | 'RS256', expiresIn: '90m', issuer: 'orbitdeck-server', audience: 'orbitdeck-client' });
}

beforeAll(async () => {
  const mod = await import('../src/server.js');
  srvMod = mod;
  io = mod.__test__.io;
  httpServer = mod.__test__.server;
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = httpServer.address();
  if (typeof addr === 'object' && addr) serverUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  for (const s of openSockets) {
    try { s.disconnect(); } catch { /* already gone */ }
  }
  io.close();
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
});

describe('SEC-08 limiter prune coverage', () => {
  it('K6-02: the sweep covers EVERY RateLimiter declared in server.ts', () => {
    // The old assertion (`toBeGreaterThanOrEqual(9)` over the SAME array the
    // sweep iterates) could not fail: the real count is 12 and the array is the
    // one under test. Cross-reference two independent sources instead.
    const declared = declaredRateLimiters();
    const swept = sweptRateLimiterNames();

    // Exact, not a floor — a floor can never catch an omission.
    expect(swept).toHaveLength(declared.length);
    // Every declaration appears in the sweep, and the sweep invents nothing.
    expect([...swept].sort()).toEqual([...declared].sort());
    // Pin the measured value so a later ADD that forgets the sweep is red.
    //
    // W59/ISS-07 bumped this 12 → 13 when `telemetryRateLimiter` was added for
    // the anonymous dataset routes. F3 bumped 13 → 14 when
    // `aarReadRateLimiter` was added for GET /api/aar (per-operator read
    // budget; the sweep and declaration list agreed at lines 117-119 and this
    // pin is the human acknowledgment). S1-2 bumped 14 → 15 when
    // `operatorJoinRateLimiter` was added — the per-OPERATOR join budget that
    // survives reconnects (the per-socket joinRateLimiter is reset on
    // disconnect, which let a reconnect loop refill the join budget). It is
    // registered in the sweep (aged out by prune, never reset on disconnect)
    // and is NOT in the socket-keyed set below, exactly like the other
    // identity-keyed limiters. Keep in step with `declaredRateLimiters()`.
    expect(declared).toHaveLength(15);
    expect(swept).toContain('telemetryRateLimiter');
    expect(swept).toContain('aarReadRateLimiter');
    expect(swept).toContain('hostReleaseRateLimiter');
    expect(swept).toContain('operatorJoinRateLimiter');

    // And the exported runtime array matches the source list.
    expect(srvMod.__test__.rateLimiters).toHaveLength(declared.length);
  });

  it('pruneRateLimiters() empties expired entries from every limiter in the sweep', async () => {
    const t = srvMod.__test__;
    // The functional half: drive the exact sweep the 60s interval runs over the
    // exported array and prove it actually prunes.
    const limiters = [...t.rateLimiters];
    // Seed each limiter with an entry stamped in the past window so the
    // current-time sweep must expire it. (Seeding at Date.now() and pruning
    // with a stale timestamp would classify the entry as "recent" — wrong
    // direction; prune(now) drops everything older than now - windowMs.)
    for (const rl of limiters) {
      expect(rl.hit('sec08-probe', Date.now() - 24 * 3600 * 1000)).toBe(true);
      expect(rl.size()).toBeGreaterThanOrEqual(1);
    }
    // Run the exact sweep the server interval runs (default now).
    t.pruneRateLimiters();
    for (const rl of limiters) {
      expect(rl.size()).toBe(0);
    }
  });

  it('K6-03: the socket-keyed limiter set is derived, not hand-listed', () => {
    // The old list named 6 limiters and omitted hostReleaseRateLimiter, so the
    // A-7 release-budget reset at server.ts:3406 had no coverage. Deriving the
    // set from server.ts means a new socket-keyed limiter cannot slip through.
    expect(socketKeyedRateLimiters().sort()).toEqual([
      'clearRateLimiter',
      'hostCommandRateLimiter',
      'hostReleaseRateLimiter',
      'hostStateRateLimiter',
      'injectRateLimiter',
      'joinRateLimiter',
      'telecommandRateLimiter',
    ]);
    expect(socketKeyedRateLimiters()).toHaveLength(7);
  });

  it('disconnect resets limiter entries immediately in ALL socket limiters', async () => {
    const t = srvMod.__test__;
    const limiters = socketKeyedRateLimiters().map((name) => t[name]);
    expect(limiters).toHaveLength(7);
    // Every one is actually exported (an undefined here would throw on .reset).
    for (const rl of limiters) expect(rl).toBeDefined();
    for (const rl of limiters) rl.reset('sec08-dc'); // clean slate

    const token = mintToken({ operatorId: 'FC-SEC08-DC', role: 'trainee', callsign: 'S8' });
    const sock = ioClient(serverUrl, {
      auth: { token },
      forceNew: true,
      reconnection: false,
      transports: ['websocket'],
    });
    openSockets.push(sock);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('connect timeout')), 3000);
      sock.on('connect', () => { clearTimeout(timer); resolve(); });
      sock.on('connect_error', (err) => { clearTimeout(timer); reject(err); });
    });

    // Seed every socket-keyed map with the socket's own id (join_room alone
    // only touches joinRateLimiter; the disconnect handler resets unconditionally).
    sock.emit('join_room', { roomId: 'ROOM-SEC08-NOREAL' });
    await new Promise((r) => setTimeout(r, 150));
    for (const rl of limiters) {
      rl.hit(sock.id);
      expect(rl.size()).toBeGreaterThanOrEqual(1);
    }

    // Wait until the SERVER has observed the disconnect (server-side handler
    // runs after the client fires 'disconnect'), then assert the resets.
    const serverPeerCount = io.engine.clientsCount;
    const dc = new Promise<void>((resolve) => {
      const check = () => {
        if (io.engine.clientsCount < serverPeerCount) return resolve();
        setTimeout(check, 50);
      };
      check();
    });
    sock.disconnect();
    await dc;
    await new Promise((r) => setTimeout(r, 100)); // handler runs on next tick
    // ALL socket-keyed maps must have dropped the socket's entries — the three
    // SEC-08 additions and the A-7 host_release reset included.
    for (const name of socketKeyedRateLimiters()) {
      expect(t[name].size(), name).toBe(0);
    }
    // Named explicitly as well, so a silent rename cannot empty the loop.
    expect(t.joinRateLimiter.size()).toBe(0);
    expect(t.injectRateLimiter.size()).toBe(0);
    expect(t.clearRateLimiter.size()).toBe(0);
    expect(t.telecommandRateLimiter.size()).toBe(0);
    expect(t.hostStateRateLimiter.size()).toBe(0);
    expect(t.hostCommandRateLimiter.size()).toBe(0);
    expect(t.hostReleaseRateLimiter.size()).toBe(0);
  });
});
