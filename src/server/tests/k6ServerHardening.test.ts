/**
 * K6-11 / K6R-03 / K6R-04 - server.ts hardening regressions.
 *
 * Each test names the exact input that makes it fail against the pre-fix bytes
 * (backup/F-server/server.ts.orig in the audit output tree).
 *
 *   K6-11  25 malformed host_command frames (> the 20/10s cap) followed by one
 *          WELL-FORMED command from the same seat.
 *          pre-fix  -> the seat answered RATE_LIMITED (garbage ate the budget)
 *          post-fix -> the relay answers NOT_IN_ROOM (the budget was refunded)
 *   K6R-03 POST /api/auth/token with body { role: 'trainee' }, no credential.
 *          pre-fix  -> body.algo is HS256 or RS256
 *          post-fix -> body has no algo key
 *   K6R-04 server.ts containing a one-line res.status(500).json({ error:
 *          String(e) }) response - the admin jwks-rotation-status route.
 *          pre-fix  -> that line is present, the gate fails
 *          post-fix -> no route stringifies an Error into its JSON body
 *
 * Static source gates follow the house pattern already used by
 * sec08LimiterPrune.test.ts, which derives its expectations from server.ts
 * rather than hand-listing them.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client';
import jwt from 'jsonwebtoken';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVER_TS = path.resolve(__dirname, '../src/server.ts');
const KEYS_DIR = path.resolve(__dirname, '../keys');
const HAS_RS256 = fs.existsSync(path.join(KEYS_DIR, 'jwt_private.pem'))
  && fs.existsSync(path.join(KEYS_DIR, 'jwt_public.pem'));

if (HAS_RS256) {
  process.env.JWT_PRIVATE_KEY = fs.readFileSync(path.join(KEYS_DIR, 'jwt_private.pem'), 'utf8');
  process.env.JWT_PUBLIC_KEY = fs.readFileSync(path.join(KEYS_DIR, 'jwt_public.pem'), 'utf8');
} else {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-for-unit-tests';
}

let httpServer: import('http').Server;
let io: import('socket.io').Server;
let serverUrl = '';

function mintToken(payload: object): string {
  const key = HAS_RS256 ? process.env.JWT_PRIVATE_KEY! : process.env.JWT_SECRET!;
  const algo = HAS_RS256 ? 'RS256' : 'HS256';
  return jwt.sign(payload, key, { algorithm: algo as 'HS256' | 'RS256', expiresIn: '90m', issuer: 'orbitdeck-server', audience: 'orbitdeck-client' });
}

function connect(token: string): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const sock = ioClient(serverUrl, {
      auth: { token },
      forceNew: true,
      reconnection: false,
      transports: ['websocket'],
    });
    const t = setTimeout(() => reject(new Error('connect timeout')), 3000);
    sock.on('connect', () => { clearTimeout(t); resolve(sock); });
    sock.on('connect_error', (err) => { clearTimeout(t); reject(err); });
  });
}

const settle = (ms = 400) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  const mod = await import('../src/server.js');
  io = mod.__test__.io;
  httpServer = mod.__test__.server;
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = httpServer.address();
  if (typeof addr === 'object' && addr) serverUrl = 'http://127.0.0.1:' + addr.port;
});

afterAll(async () => {
  io.close();
  (httpServer as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
});


describe('K6-11 host_command does not charge the rate limit for unparseable payloads', () => {
  it('25 malformed frames (cap is 20/10s) must not starve a later valid command', async () => {
    const sock = await connect(mintToken({ operatorId: 'K6-11-TRAINEE', role: 'trainee', callsign: 'K6' }));
    try {
      const errors: Array<{ code?: string }> = [];
      sock.on('error', (e: { code?: string }) => errors.push(e));

      // kind 'explode' fails HostCommandSchema (the enum is inject/clear/command).
      for (let i = 0; i < 25; i++) sock.emit('host_command', { kind: 'explode' });
      await settle();

      // Every frame is a parse failure, so every frame must have been refunded.
      expect(errors.length).toBe(25);
      expect(errors.every((e) => e.code === 'VALIDATION_ERROR')).toBe(true);

      // A well-formed command from the SAME seat is now the limiter's 1st
      // charge. RBAC lets a trainee send this whitelisted command, and the seat
      // is in no room, so the relay answers NOT_IN_ROOM. Pre-fix, the 25 garbage
      // frames had already filled the 20/10s budget and this very command came
      // back RATE_LIMITED instead.
      sock.emit('host_command', { kind: 'command', commandName: 'TELEMETRY_QUERY_ADCS_SUBSYSTEM' });
      await settle();
      expect(errors).toHaveLength(26);
      expect(errors[25].code).toBe('NOT_IN_ROOM');
    } finally {
      sock.disconnect();
    }
  });
});

describe('K6R-03 the anonymous token route must not disclose the signing algorithm', () => {
  it('POST /api/auth/token with no credential returns no algo field', async () => {
    const res = await fetch(serverUrl + '/api/auth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ role: 'trainee' }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(typeof body.token).toBe('string');
    expect(body).not.toHaveProperty('algo');
    expect(body.expiresInSeconds).toBe(5400);
  });
});

describe('K6R-04 no route stringifies a raw Error into its JSON body', () => {
  it('server.ts has no one-line .json({ error: String(...) }) response', () => {
    const offenders = fs.readFileSync(SERVER_TS, 'utf8').split(/\r?\n/)
      .map((line, i) => ({ n: i + 1, line }))
      .filter(({ line }) => /\.json\(\{[^}]*error:\s*String\(/.test(line));
    expect(offenders.map((o) => o.n + ': ' + o.line.trim())).toEqual([]);
  });

  it('the admin jwks-rotation-status success shape is unchanged', async () => {
    const token = mintToken({ operatorId: 'K6R-04-INSTR', role: 'instructor', callsign: 'I' });
    const res = await fetch(serverUrl + '/api/admin/jwks-rotation-status', {
      headers: { authorization: 'Bearer ' + token },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['algo', 'jwksExists', 'jwksMtime', 'rotationCron']);
  });
});
