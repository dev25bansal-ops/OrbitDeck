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
  it('pruneRateLimiters() empties expired entries from every per-socket limiter (list derived from the store)', async () => {
    const t = srvMod.__test__;
    // D-19: the sweep list comes from the SAME exported array pruneRateLimiters
    // iterates — a limiter registered in the server but missing from the sweep
    // (the old bug: 6 of 9) is now a failing length/graph assertion, not a
    // hand-maintained 6-entry copy.
    const limiters = [...t.rateLimiters];
    expect(limiters.length).toBeGreaterThanOrEqual(9);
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

  it('disconnect resets limiter entries immediately in all socket limiters', async () => {
    const t = srvMod.__test__;
    const limiters = [
      t.joinRateLimiter, t.injectRateLimiter, t.clearRateLimiter,
      t.telecommandRateLimiter, t.hostStateRateLimiter, t.hostCommandRateLimiter,
    ];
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

    // Seed all six maps with the socket's own id (join_room alone only
    // touches joinRateLimiter; the disconnect handler resets unconditionally).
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
    // All six maps must have dropped the socket's entries (the three SEC-08
    // additions included — before the fix only three were reset).
    expect(t.joinRateLimiter.size()).toBe(0);
    expect(t.injectRateLimiter.size()).toBe(0);
    expect(t.clearRateLimiter.size()).toBe(0);
    expect(t.telecommandRateLimiter.size()).toBe(0);
    expect(t.hostStateRateLimiter.size()).toBe(0);
    expect(t.hostCommandRateLimiter.size()).toBe(0);
  });
});
