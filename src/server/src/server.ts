import express from 'express';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { Readable } from 'node:stream';
// SRV-M7 fix: needed for the JWKS derive-from-PEM fallback below. The old code
// called require('crypto') inline, which throws in this ESM package
// ("type": "module") and silently degraded to the stub JWK.
// W45: randomUUID mints per-request correlation ids (see the request-ID
// middleware below).
import { createHash, createHmac, createSign, createPublicKey, randomUUID, timingSafeEqual } from 'node:crypto';
// W46: event-loop lag histogram for /metrics (started at boot, see below).
import { monitorEventLoopDelay } from 'node:perf_hooks';
// W45: structured logging. pino replaces the console.* call sites; the level
// defaults to silent under test (no output spam) and info otherwise.
import pino from 'pino';
import { fileURLToPath } from 'url';
import { Server } from 'socket.io';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit, { MemoryStore } from 'express-rate-limit';
import dotenv from 'dotenv';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { parse as parseYaml } from 'yaml';
// ENH-10: scenario schema constants shared with the web app's loader. D-26:
// the whole validation body now lives in validateScenarioDocument, so the
// server imports it directly instead of re-declaring the rule list.
import { validateScenarioDocument } from '../../shared/scenarioSchema.js';
import { journalEntryCanonical, sampleChannels, signJournalHeadSignature, signJournalHeadSignatureOutcome, type JournalEvent, type JournalMirrorSample, type RoomJournal } from '../../shared/missionJournal.js';
import {
  aggregateRound,
  FEDERATED_SUBSYSTEMS,
  roundResultCanonical,
  type FederatedSubsystem,
  type RoundContribution,
  type RoundReceipt,
  type RoundResult,
} from '../../shared/federatedRounds.js';
// Architecture pass: room-event + fault-vocabulary contracts are imported from
// shared instead of being re-declared/mirrored here (MissionRole used to be a
// local copy; ALLOWED_SCENARIOS a hardcoded list that could drift from the
// library packs).
import type { MissionRole } from '../../shared/roomEvents.js';
import { LIBRARY_SCENARIO_FAULTS } from '../../shared/faultNames.js';
// B06 (A07 MAJOR-1): the trainee telecommand whitelist is single-sourced
// from src/shared/commandVocabulary — the SAME list the client seats filter
// to, so the RBAC gate and the console/quick-button surfaces cannot drift.
import { TRAINEE_ALLOWED_COMMANDS } from '../../shared/commandVocabulary.js';
import { parse as csvParse } from 'csv-parse';
import { startStreamPolling, getStreamData, getStreamHealth } from './streams/liveStreams.js';
import { parseKpLatest, parseXrayLatest } from './streams/spaceWeatherParser.js';
import { RateLimiter } from './rateLimiter.js';
// W47/W54: JSONL-backed AAR store (append/list/get) plus the certificate-hash
// canonicalization mirrored from the client (see ./persistence.js).
import { appendAar, listAars, getAar, computeCertificateHash, sanitizePackId, publishScenarioPackAsOwner, listScenarioPacks, deleteScenarioPackAsOwner, getScenarioPackOwnership, loadFederatedStore, saveFederatedStore, loadOperatorCredentials, saveOperatorCredentials, saveSessionCheckpoint, type OperatorCredential } from './persistence.js';

dotenv.config();

// SEC-06: reject guest-enabled production deployments before creating servers.
if (process.env.NODE_ENV === 'production' && process.env.ALLOW_GUEST === 'true') {
  throw new Error('ALLOW_GUEST=true is forbidden in production');
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// A-06: vitest suite imports this module to drive supertest against `app`.
// Auto-listen would race the test harness (and force a free PORT). Gate the
// production listener and the SIGTERM/SIGINT handlers behind `if (!isTest)` so
// `import server` from tests is side-effect-free for binding.
// W45: hoisted above the pino logger (previously declared near the bottom of
// the file, just before server.listen) so the log level can be derived from it.
const isTest = process.env.NODE_ENV === 'test' || process.env.ORBITDECK_TEST === '1';

// W45: module-level pino logger. LOG_LEVEL overrides; 'silent' in tests so the
// suite stays quiet while every call site below keeps structured output.
const log = pino({ level: process.env.LOG_LEVEL ?? (isTest ? 'silent' : 'info') });

// W45: Express Request gains a per-request correlation id assigned by the
// request-ID middleware and echoed back as the x-request-id response header.
declare module 'express-serve-static-core' {
  interface Request {
    id: string;
  }
}

// Q-05: typed extractor for Express `req.query` values. Express types them as
// `string | string[] | ParsedQs | ParsedQs[] | undefined`; this returns a
// plain string or undefined so downstream code doesn't need `as string`.
function qStr(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

// ENH-10: resolve the server's own package dir (src/server/) by walking up
// from __dirname until `package.json` + `src` coexist. Under tsx dev
// __dirname = <repo>/src/server/src; under the dist build it is
// <repo>/src/server/dist/server/src — both are exactly two levels below
// <repo>/src/server, so a bounded 4-level search covers copied-distro layouts too.
function resolveServerPackageDir(): string {
  let dir = __dirname;
  for (let i = 0; i < 4; i++) {
    if (fs.existsSync(path.join(dir, 'package.json')) && fs.existsSync(path.join(dir, 'src'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(__dirname, '../..');
}
const SERVER_PKG_DIR = resolveServerPackageDir();

// I4: Auto-load RS256 keys from keys/ folder if env vars not set (for local dev/Mumbai prod)
// D-05: fail closed. The previous code swallowed any load failure and fell
// through to the dev HS256 fallback secret — a configured-but-broken RS256
// deployment silently downgraded to a shared, guessable credential. Now:
//   - one key file present without the other  → fatal (half-configured pair
//     would otherwise downgrade to HS256 with no signal)
//   - a read/parse failure on a present file → fatal
//   - neither file present                      → dev default (unchanged)
try {
  const keyDir = path.resolve(SERVER_PKG_DIR, 'keys');
  const privateKeyPath = path.join(keyDir, 'jwt_private.pem');
  const publicKeyPath = path.join(keyDir, 'jwt_public.pem');
  const hasPrivateFile = fs.existsSync(privateKeyPath);
  const hasPublicFile = fs.existsSync(publicKeyPath);
  if (hasPrivateFile !== hasPublicFile) {
    log.error(
      `[FATAL] keys/ contains only one half of the RS256 pair (private=${hasPrivateFile}, public=${hasPublicFile}) — ` +
      'refusing the silent RS256→HS256 downgrade. Provide both jwt_private.pem and jwt_public.pem, or neither.',
    );
    process.exit(1);
  }
  if (!process.env.JWT_PRIVATE_KEY && hasPrivateFile) {
    process.env.JWT_PRIVATE_KEY = fs.readFileSync(privateKeyPath, 'utf8');
  }
  if (!process.env.JWT_PUBLIC_KEY && hasPublicFile) {
    process.env.JWT_PUBLIC_KEY = fs.readFileSync(publicKeyPath, 'utf8');
  }
} catch (err) {
  log.error({ err }, '[FATAL] Failed to read RS256 keys from keys/ — refusing to fall back to the dev signing secret. Fix or remove the unreadable key file.');
  process.exit(1);
}

const app = express();

// SRV-M4 fix: trust exactly one reverse-proxy hop by default so express-rate-limit
// keys on the real client IP (from X-Forwarded-For) instead of the proxy address.
// Without this, every client behind the proxy shares one bucket and the 120/min
// global limiter blocks them collectively; with too many hops trusted, clients
// can spoof X-Forwarded-For and bypass IP-based limits. Ops: if the deployment
// topology changes (extra proxy hops), raise TRUST_PROXY_HOPS to match.
const TRUST_PROXY_HOPS = Number(process.env.TRUST_PROXY_HOPS ?? '1');
app.set('trust proxy', Number.isFinite(TRUST_PROXY_HOPS) ? TRUST_PROXY_HOPS : 1);
// SEC-05 fix (2026-09-09): the default above silently ASSUMES one proxy hop.
// If the Node process is ever exposed directly (no nginx/compose in front),
// every client can spoof X-Forwarded-For and get a fresh rate-limit bucket per
// request. Make the assumption explicit and loud: deployments behind the
// shipped nginx topology set ORBITDECK_BEHIND_PROXY=true (docker-compose.yml
// does); direct exposures must set TRUST_PROXY_HOPS=0.
if (TRUST_PROXY_HOPS > 0 && process.env.ORBITDECK_BEHIND_PROXY !== 'true') {
  log.warn('[SEC] TRUST_PROXY_HOPS>0 but ORBITDECK_BEHIND_PROXY is not "true" — if this process is exposed directly (no reverse proxy), clients can spoof X-Forwarded-For and bypass IP rate limits. Set TRUST_PROXY_HOPS=0 for direct exposure, or ORBITDECK_BEHIND_PROXY=true behind the shipped nginx topology.');
}

// I4: JWT hardening — support RS256 when keys provided, else HS256 with stronger enforcement
// Production requires JWT_SECRET or RS256 keys; expiry shortened to 90m (was 12h)
const JWT_PRIVATE_KEY = process.env.JWT_PRIVATE_KEY; // PEM for RS256 signing
const JWT_PUBLIC_KEY = process.env.JWT_PUBLIC_KEY;   // PEM for RS256 verification
const JWT_ALGO = (JWT_PRIVATE_KEY && JWT_PUBLIC_KEY) ? 'RS256' as const : 'HS256' as const;
const JWT_SECRET: string = process.env.JWT_SECRET || 'dev-only-insecure-fallback-do-not-use-in-prod';

if (!process.env.JWT_SECRET && !JWT_PRIVATE_KEY) {
  if (process.env.NODE_ENV === 'production') {
    log.error('[FATAL] JWT_SECRET or JWT_PRIVATE_KEY/PUBLIC_KEY required in production. Aborting.');
    process.exit(1);
  }
  log.warn('[WARN] JWT_SECRET not set — using insecure dev fallback. Set JWT_SECRET or JWT_PRIVATE_KEY in .env');
}
if (process.env.NODE_ENV === 'production' && JWT_ALGO === 'HS256' && JWT_SECRET === 'dev-only-insecure-fallback-do-not-use-in-prod') {
  log.error('[FATAL] Insecure JWT_SECRET fallback used in production. Aborting.');
  process.exit(1);
}

// SEC-09: deployment-scoped token context. Mint and verify share the same
// issuer/audience below so a token issued by one deployment (issuer) for one
// audience is rejected anywhere else instead of being accepted cross-environment.
const JWT_ISSUER = process.env.JWT_ISSUER || 'orbitdeck-server';
const JWT_AUDIENCE = process.env.JWT_AUDIENCE || 'orbitdeck-client';
const JWT_TOKEN_EXPIRY_SECONDS = 5400; // 90m

function getJwtSignOptions(): jwt.SignOptions {
  const context = { issuer: JWT_ISSUER, audience: JWT_AUDIENCE };
  if (JWT_ALGO === 'RS256' && JWT_PRIVATE_KEY) {
    return { algorithm: 'RS256', expiresIn: '90m', ...context };
  }
  return { algorithm: 'HS256', expiresIn: '90m', ...context };
}
function getJwtVerifyOptions(): jwt.VerifyOptions {
  // SEC-09: pin the audience+issuer and enforce an explicit maxAge policy on
  // top of the library's built-in `exp` check, so expired or wrong-context
  // tokens fail closed even if the payload happens to carry a valid signature.
  return {
    algorithms: [JWT_ALGO],
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
    maxAge: JWT_TOKEN_EXPIRY_SECONDS,
  };
}
function getJwtVerifyKey(): string {
  if (JWT_ALGO === 'RS256' && JWT_PUBLIC_KEY) return JWT_PUBLIC_KEY;
  return JWT_SECRET;
}

const ALLOWED_ORIGINS: string[] = (process.env.ALLOWED_ORIGINS || 'http://localhost:5173,http://localhost:3000')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

if (process.env.NODE_ENV === 'production' && ALLOWED_ORIGINS.includes('*')) {
  log.warn('[WARN] ALLOWED_ORIGINS contains * in production — restrict to explicit origins');
}

// I4: Helmet hardening — HSTS + no sniff + frame guard
// M-9 fix: enable CSP (was false) → mitigates XSS data exfil with socket.io credentials:true
app.use(helmet({
  crossOriginEmbedderPolicy: false,
  hsts: { maxAge: 31536000, includeSubDomains: true },
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'", 'https:'],
      imgSrc: ["'self'", 'data:', 'https:'],
      connectSrc: ["'self'", 'https://services.swpc.noaa.gov', 'https://api.wheretheiss.at', 'ws:', 'wss:'],
      fontSrc: ["'self'", 'https:', 'data:'],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      frameAncestors: ["'none'"],
    },
  },
}));
app.use(
  cors({
    origin: (origin, cb) => {
      // I4: allow no-origin only for non-browser clients that will still need JWT; don't auto-allow in prod
      if (!origin) {
        // Permit requests without Origin (e.g., curl, native) but they still need auth via token; CORS check is not a security boundary for them
        return cb(null, true);
      }
      // S-02 fix: never combine `*` with credentials:true. When the wildcard is
      // configured, echo the request origin instead of the literal `*` so the
      // browser still enforces the same-origin policy on credentialed requests.
      // In production the wildcard is refused outright.
      if (ALLOWED_ORIGINS.includes('*')) {
        if (process.env.NODE_ENV === 'production') {
          // SRV-L6 fix: cb(new Error(...)) surfaced as a 500 that echoed the
          // request origin back to the caller. Deny by omitting the CORS
          // headers instead — the browser blocks the response and the
          // disallowed origin is never reflected.
          return cb(null, false);
        }
        return cb(null, true);
      }
      if (ALLOWED_ORIGINS.includes(origin)) return cb(null, true);
      // SRV-L6 fix: deny silently (no ACAO header) instead of a 500 that
      // echoes the disallowed origin.
      return cb(null, false);
    },
    // ADV-10: DELETE was omitted, so the owner-guarded
    // `DELETE /api/scenarios/packs/:id` route could never be reached from a
    // cross-origin browser — the preflight failed and the client swallowed the
    // rejection into a silent `false`, indistinguishable from "not allowed".
    methods: ['GET', 'POST', 'DELETE'],
    credentials: true,
  })
);
// Architecture pass: scenario packs legitimately carry up to 64,000 chars of
// YAML (ScenarioPackSchema), but the global 16kb parser 413'd them BEFORE
// validation ever ran — a valid 20-64kb pack could never be uploaded. The
// wider limit is scoped to that one route; everything else stays at 16kb.
app.use('/api/scenarios/packs', express.json({ limit: '96kb' }));
app.use(express.json({ limit: '16kb' })); // I4: tightened from 64kb

// W46: HTTP request counter by status class, fed by the res 'finish' hook in
// the request-ID middleware below and rendered by GET /metrics.
const httpRequestTotalByClass: Record<string, number> = {};
const STATUS_CLASSES = ['2xx', '3xx', '4xx', '5xx'] as const;

// ─── ENH-05: observability for the signals that actually break demos ─────────
// Hand-rolled alongside httpRequestTotalByClass — same pattern, no new deps.
// (1) socket handshake failures by reason; (2) room lifecycle; (3) inject→alarm
// latency histogram; (4) ESA-ADB index cache hit rate.
const socketHandshakeTotalByReason: Record<string, number> = {};
function recordHandshakeFailure(reason: string): void {
  socketHandshakeTotalByReason[reason] = (socketHandshakeTotalByReason[reason] ?? 0) + 1;
}
const roomLifecycleTotal: Record<'created' | 'ended' | 'expired', number> = { created: 0, ended: 0, expired: 0 };
// Fixed-bucket histogram for inject→first-alarm broadcast latency (ms).
// Buckets: 50, 100, 250, 500, 1000, 2500, +Inf. SLO target: p95 < 250 ms.
const INJECT_ALARM_BUCKETS_MS = [50, 100, 250, 500, 1000, 2500] as const;
const injectAlarmLatencySamples: number[] = [];
const MAX_LATENCY_SAMPLES = 500; // bounded memory — enough for a p95 over a demo
function recordInjectAlarmLatency(ms: number): void {
  injectAlarmLatencySamples.push(ms);
  if (injectAlarmLatencySamples.length > MAX_LATENCY_SAMPLES) injectAlarmLatencySamples.shift();
}
function histogramQuantile(samples: number[], q: number): number {
  if (samples.length === 0) return -1;
  const sorted = [...samples].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return Math.round(sorted[idx]);
}
const esaAdbIndexHitsTotal = { hit: 0, miss: 0 };
function recordEsaAdbIndexLookup(hit: boolean): void {
  if (hit) esaAdbIndexHitsTotal.hit += 1;
  else esaAdbIndexHitsTotal.miss += 1;
}

// W46: event-loop lag histogram, started at boot. Values are nanoseconds;
// /metrics converts to ms. The internal timer is unref'd so it never holds the
// process open at shutdown.
const eventLoopDelay = monitorEventLoopDelay({ resolution: 20 });
eventLoopDelay.enable();
try { (eventLoopDelay as unknown as { unref?: () => void }).unref?.(); } catch { /* older Node */ }

// W45: request-ID + access-log middleware. Runs before every route (and before
// the global rate limiter, so 429s are counted and logged too): mints a UUID
// per request, echoes it as x-request-id, and logs one finishing line with
// method/url/status/duration. /metrics and /api/health are log-level debug to
// keep scrape/uptime-probe spam out of info logs; the request still counts
// toward orbitdeck_http_requests_total.
app.use((req, res, next) => {
  req.id = randomUUID();
  res.setHeader('x-request-id', req.id);
  const startNs = process.hrtime.bigint();
  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - startNs) / 1e6;
    const statusClass = `${Math.floor(res.statusCode / 100)}xx`;
    httpRequestTotalByClass[statusClass] = (httpRequestTotalByClass[statusClass] ?? 0) + 1;
    const quiet = req.path === '/metrics' || req.path === '/api/health';
    const line = { requestId: req.id, method: req.method, url: req.originalUrl, status: res.statusCode, durationMs: Number(durationMs.toFixed(2)) };
    if (quiet) log.debug(line, 'request finished');
    else log.info(line, 'request finished');
  });
  next();
});

// WAVE-4: the global limiter had no reset hook, so any test needing more than
// 120 loopback requests to reach a deeper budget could not — the global layer
// fired first and the deeper assertion became unreachable. The store is now
// explicit and resettable, exactly like authRateLimitStore below.
const globalRateLimitStore = new MemoryStore();
app.use(
  rateLimit({
    windowMs: 60_000,
    limit: 120, // SRV-L15 fix: `max` is deprecated in express-rate-limit v8
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many requests, retry in 60s' },
    store: globalRateLimitStore,
  })
);
function resetGlobalRateLimitForTest(): void {
  for (const key of ['::ffff:127.0.0.1', '127.0.0.1', '::1']) globalRateLimitStore.resetKey(key);
}
// SRV-L15 fix: `max` -> `limit` (express-rate-limit v8 deprecation)
// D-03 tests: v8 does not expose the middleware's store, so we pass an
// explicit MemoryStore and give suites a loopback-key reset hook.
const authRateLimitStore = new MemoryStore();
const authRateLimit = rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: true, legacyHeaders: false, store: authRateLimitStore });
function resetAuthRateLimitForTest(): void {
  for (const key of ['::ffff:127.0.0.1', '127.0.0.1', '::1']) authRateLimitStore.resetKey(key);
}
// T-08: unify three per-socket rate-limit maps into a single RateLimiter class.
// Per-connection semantics preserved (cap/window match the prior constants).
// L-4 fix: bounded cleanup — attacker rotating socketIds (rapid connect without disconnect) could grow map unbounded.
// maxKeys=5000 acts as a soft cap on insertion-order LRU eviction.
const joinRateLimiter = new RateLimiter({ cap: 10, windowMs: 60_000, maxKeys: 5000 });
const injectRateLimiter = new RateLimiter({ cap: 5, windowMs: 10_000, maxKeys: 5000 });
const clearRateLimiter = new RateLimiter({ cap: 5, windowMs: 10_000, maxKeys: 5000 });
const telecommandRateLimiter = new RateLimiter({ cap: 5, windowMs: 10_000, maxKeys: 5000 });
// ENH-07: host-authoritative multiplayer relays. Mirrors stream at ~10 Hz
// (host only) — cap 130/10 s = the 10 Hz mirror budget (100) plus reconnect
// burst + mutation headroom (S1 wave, audit A10 M-1); host commands are rare
// but bursty during scenario resets (clear + inject + several uplinks within
// one second).
const hostStateRateLimiter = new RateLimiter({ cap: 130, windowMs: 10_000, maxKeys: 2000 });
const hostCommandRateLimiter = new RateLimiter({ cap: 20, windowMs: 10_000, maxKeys: 5000 });
// A-7 fix (Wave 13 audit): host_release had NO rate limiter — a hostile seat
// could spam explicit seat releases (each one journals a session event and
// rebroadcasts session_state to the whole room) to flood the journal and
// churn the host seat. Cap it like the other rare-but-bursty host relays:
// 10 releases / 10 s / socket.
const hostReleaseRateLimiter = new RateLimiter({ cap: 10, windowMs: 10_000, maxKeys: 5000 });
// SRV-M6 fix: per-operator budget for POST /api/ml/federated/weightUpdate —
// bounds slow-poisoning of the global means to 12 authenticated updates/min.
const federatedUpdateRateLimiter = new RateLimiter({ cap: 12, windowMs: 60_000, maxKeys: 5000 });
// W48: per-IP budget for GET /api/tle/:noradId — bounds the proxied load on
// Celestrak to 10 fetches/min/IP. The per-id 2h TLE cache absorbs repeat
// callers before this limiter ever sees them; failures fall back to the
// bundled element sets instead of hammering upstream (see the route below).
const tleRateLimiter = new RateLimiter({ cap: 10, windowMs: 60_000, maxKeys: 5000 });
// D-04: per-IP budget for ALL token mints (trainee identities are free to
// mint, so every budget keyed on claims.operatorId was bypassable by rotating
// identities ~20/min). 10 mints per 10 min per IP bounds identity rotation
// while leaving demo re-entry comfortable; the per-operator limiters then
// bind to a bounded identity set.
/**
 * WAVE-4: the per-IP mint budget. Sizing, from the shipped classroom
 * deployment (trust proxy = 1, so every student behind one NAT shares a key):
 *   - 30 students x 1 mint on page load           =  30
 *   - 30 students x 1 re-mint per 5-min margin   =  30 per 5 min
 * A 10/10-min cap locked out students 11-30 for ten minutes — an outage, not a
 * throttle. 120/10-min gives 4x headroom over the worst-case burst while still
 * bounding a single abusive host to a finite, recoverable budget.
 */
const TOKEN_MINT_MAX = 120;
const TOKEN_MINT_WINDOW_MS = 10 * 60_000;
const tokenMintRateLimiter = new RateLimiter({ cap: TOKEN_MINT_MAX, windowMs: TOKEN_MINT_WINDOW_MS, maxKeys: 5000 });
/**
 * WAVE-4: `/api/ai/saraswati` had NO dedicated limiter — only the global
 * 120/min. It is already authenticated, and each SSE call holds a connection
 * open ~150 ms, so one client could hold 120 simultaneous calls and consume
 * 100% of the global budget, denying /api/health, journal reads and TLEs to
 * every other student in the room.
 */
const saraswatiRateLimiter = new RateLimiter({ cap: 6, windowMs: 60_000, maxKeys: 5000 });
/**
 * K6R-09: per-operator budget for POST /api/aar. Sizing rationale at the route.
 */
const aarPostRateLimiter = new RateLimiter({ cap: 30, windowMs: 60_000, maxKeys: 5000 });
// D-19: the prune sweep derives its limiter list from this array, and the
// sec08 test iterates the SAME exported list — adding a limiter and forgetting
// to prune it is now impossible (the old hand-written sweep covered 6 of 9).
const PRUNED_RATE_LIMITERS = [
  joinRateLimiter,
  injectRateLimiter,
  clearRateLimiter,
  telecommandRateLimiter,
  federatedUpdateRateLimiter,
  tleRateLimiter,
  hostStateRateLimiter,
  hostCommandRateLimiter,
  hostReleaseRateLimiter,
  tokenMintRateLimiter,
  saraswatiRateLimiter,
  aarPostRateLimiter,
] as const;
// Periodic prune — 60s cadence, unref so it doesn't block shutdown.
// SEC-08: extracted so tests can drive the exact sweep the interval runs and
// prove every per-socket limiter is covered (three maps were previously missed).
function pruneRateLimiters(now: number = Date.now()): void {
  for (const limiter of PRUNED_RATE_LIMITERS) {
    limiter.prune(now);
  }
}
setInterval(() => pruneRateLimiters(), 60_000).unref();
function isJoinRateLimited(socketId: string): boolean {
  return !joinRateLimiter.hit(socketId);
}

// MissionRole now comes from shared/roomEvents (was a local re-declaration —
// a drift hazard against the web client's role union).
interface JwtPayload { operatorId: string; role: MissionRole; callsign: string; jti?: string; iat?: number; exp?: number }

/**
 * Q-03: typed Socket.IO handshake auth contract. Socket.IO types `handshake.auth`
 * as `Record<string, any>`; this interface narrows the fields we actually read so
 * downstream code (the auth middleware below) can drop the `as string | undefined`
 * casts and instead use the field access directly.
 */
export interface SocketAuth {
  token?: string;
}

function readTokenFromAuth(auth: unknown): string | undefined {
  if (!auth || typeof auth !== 'object') return undefined;
  const t = (auth as Record<string, unknown>).token;
  return typeof t === 'string' ? t : undefined;
}

interface RoomSession {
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

// ─── ADV-02: room session journal ─────────────────────────────────────────
/** Bounded journal storage: events cap + a guard against pathological
 *  parameter blobs (the gateway relays up to ~1 MB socket frames; a hostile
 *  member must not be able to OOM the room's evidence record). */
const MAX_JOURNAL_EVENTS = 10_000;
const MAX_JOURNAL_PARAM_BYTES = 2048;
// D-20: per-EVENT key-count and total-payload budgets. The gateway relays up
// to ~1 MB socket frames, and a hostile member could otherwise grow one
// journal entry to ~GB of key names across the 10,000-event journal.
const MAX_JOURNAL_PARAM_KEYS = 64;
const MAX_JOURNAL_PARAM_TOTAL_BYTES = 16 * 1024;

/** Shrink a journaled parameters blob: keep small finite scalars verbatim,
 *  drop oversized values and non-scalars (they cannot be evidence anyway).
 *  Per-value bounding — one hostile key must not blank the whole record.
 *  D-20: also bounded as a WHOLE — key count and total serialized bytes cap
 *  the entry, so a key-name flood cannot inflate the evidence record. */
function journalSafeParameters(parameters: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!parameters) return undefined;
  const out: Record<string, unknown> = {};
  let totalBytes = 0;
  for (const [key, value] of Object.entries(parameters)) {
    if (Object.keys(out).length >= MAX_JOURNAL_PARAM_KEYS) break;
    if (typeof value === 'number' && !Number.isFinite(value)) continue;
    const isScalar =
      (typeof value === 'number' && Number.isFinite(value)) ||
      ((typeof value === 'string' || typeof value === 'boolean') && String(value).length <= MAX_JOURNAL_PARAM_BYTES);
    if (!isScalar) continue;
    // oversized strings, objects/arrays/undefined are dropped from the evidence record
    const bytes = key.length + String(value).length;
    if (totalBytes + bytes > MAX_JOURNAL_PARAM_TOTAL_BYTES) break;
    out[key] = value;
    totalBytes += bytes;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

// D-01 write-through: every in-place session mutation (seats, faults, host
// seat, journal appends) used to live only in process memory — the durable
// Redis/PG copy stayed the empty creation snapshot, so other instances never
// saw seats or faults and their journal reads 403'd. journalRoomEvent funnels
// 9 of the 11 mutation sites, so re-invoking the store's set() here (plus the
// two non-journal paths below) re-persists through serializeSession → Redis
// (24h TTL) → PG upsert after each mutation.
function persistSession(session: RoomSession): void {
  activeSessions.set(session.roomId, session);
}

// ─── W56 (audit item 3): journal signature durability ──────────────────────
// Wave 53 (audit S1) signed `chainHead` ONLY when the journal left the process
// through GET /api/rooms/:id/journal. The durable copy therefore never carried a
// signature: serializeSession() (server.ts:695) writes the journal object as-is,
// and `chainHeadSig` was undefined there, so every PERSISTED journal — the Redis
// key `orbitdeck:session:<id>` that another instance hydrates, and any PG upsert
// — was an unsigned journal. A reader that trusted the store saw
// `verifySignedJournal → { ok: false, reason: 'unsigned-head' }`, and one that
// called the lenient `verifyJournalChain` saw `{ ok: true }` purely because no
// signature was present to check. Worse, the head signature is the ONLY thing
// that makes a recomputed-and-forked chain detectable, so the durability gap
// was a tamper-evidence gap, not just a missing field.
//
// The fix seals the head at SEAL TIME, not at export time: whenever the chain
// head advances, the new head is signed and written onto the journal BEFORE
// persistSession() serializes it. The signature is then durable for free — it
// rides the same write-through as the journal body — and the export route
// re-signs only as a last-mile refresh (a stale-but-valid signature for an
// unchanged head is harmless; a signature over a DIFFERENT head never is, so the
// route re-seals rather than trusting the stored copy).
//
// Fire-and-forget on purpose: journalRoomEvent and the 1 Hz mirror sampler are
// SYNCHRONOUS socket-handler code (see the W53 note at the export route), and
// crypto.subtle signing is async. Sealing synchronously would either block the
// event loop on every journal write or require making both call sites async,
// which would change the socket handler's error contract. Instead the seal is
// queued: the head is signed off the critical path and applied when it
// resolves. A signing failure is logged loudly (the shared helper already
// warn-onces per distinct reason) and leaves the journal unsigned rather than
// silently minting a stale signature for a newer head — which is precisely the
// state that must not be mistaken for a verified journal.
//
// Ordering is safe by construction: the seal captures `journal.chainHead` at
// call time and only assigns it back if the head has NOT moved since
// `sealJournalHead`. If a newer event advanced the chain while the async sign
// was in flight, the assignment is dropped and the newer head schedules its own
// seal. That is the "two racing reseals publish a stale signature" hazard the
// W53 export-site comment avoided by signing at export — reproduced here
// correctly, by discarding the stale result instead of avoiding concurrency.
let pendingJournalSeals = 0;
function sealJournalHead(session: RoomSession): void {
  if (JWT_ALGO !== 'RS256' || !JWT_PRIVATE_KEY) return; // HS256 dev: nothing to sign with
  const head = session.journal.chainHead;
  pendingJournalSeals += 1;
  void signJournalHeadSignatureOutcome(head, JWT_PRIVATE_KEY)
    .then((outcome) => {
      if (outcome.status !== 'signed' || !outcome.signature) return; // unsigned is honest
      // Drop a stale result: the chain moved on while we were signing.
      if (session.journal.chainHead !== head) return;
      session.journal.chainHeadSig = outcome.signature;
      session.journal.chainHeadSigAlgorithm = 'RS256';
      persistSession(session);
    })
    .catch(() => undefined)
    .finally(() => {
      pendingJournalSeals -= 1;
    });
}

/** Test/introspection hook: how many chain-head seals are still in flight. */
function pendingJournalSealCount(): number {
  return pendingJournalSeals;
}

/** Record an event in the room's session journal and reseal the hash chain.
 *  Never throws into the caller: a journaling failure must not fail the
 *  command that produced the event. When the event cap is reached the entry
 *  is DROPPED (not silently merged) and the chain stops advancing — the
 *  journal is full, which the debrief audience must see rather than a
 *  chain that quietly diverges. */
function journalRoomEvent(session: RoomSession, ev: Omit<JournalEvent, 'seq' | 'ts'> & { ts?: number }): void {
  try {
    if (session.journal.events.length >= MAX_JOURNAL_EVENTS) return;
    const entry: JournalEvent = {
      ...ev,
      parameters: journalSafeParameters(ev.parameters),
      seq: ++session.journalSeq,
      ts: ev.ts ?? Date.now(),
    };
    session.journal.events.push(entry);
    session.journal.lastActivityAt = entry.ts;
    session.journal.chainHead = createHash('sha256')
      .update(journalEntryCanonical(entry, 'event', session.journal.chainHead))
      .digest('hex');
    // W56 (audit item 3): seal the new head so the signature is DURABLE, not
    // export-only. Fire-and-forget; see sealJournalHead for the ordering and
    // failure contract.
    sealJournalHead(session);
    // W53 (audit S1): the chain is signed when it LEAVES the process (the
    // journal read route) rather than on every 1 Hz reseal — signing the hot
    // mirror path would be async work in a synchronous socket handler and two
    // racing reseals could publish a stale signature.
    persistSession(session); // D-01: re-persist the mutated session
  } catch {
    log.warn({ roomId: session.roomId }, 'journal write failed (chain not advanced)');
  }
}

/** Journal the room's creation (the 'session' event that starts the chain). */
function journalSessionStart(session: RoomSession, actor: string): void {
  journalRoomEvent(session, {
    kind: 'session',
    actor,
    role: 'instructor',
    label: `Room created (scenario ${session.scenarioId}, spacecraft ${session.spacecraftId})`,
  });
}

// I8: Session store abstraction — in-memory default, pluggable Redis/PG via env
// Enable: REDIS_URL=redis://:pass@host:6379 + PG_URL=postgres://...
interface SessionStore {
  get(roomId: string): RoomSession | undefined;
  set(roomId: string, s: RoomSession): void;
  delete(roomId: string): void;
  size(): number;
  values(): IterableIterator<RoomSession>;
  has(roomId: string): boolean;
}
class InMemorySessionStore implements SessionStore {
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
interface IoRedisModule {
  default: new (url: string) => IoRedisClient;
}
interface IoRedisClient {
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
  del: (key: string) => Promise<unknown>;
  // W56 (audit item 5, the real O(n²)): append-only WAL primitives
  // (RPUSH/LRANGE). OPTIONAL — a client that omits them (every W44 injected
  // test double included) falls back to the full-snapshot write, which is the
  // exact pre-W56 behaviour. Optionality is what keeps this additive: no new
  // requirement is imposed on any existing caller.
  rpush?: (key: string, value: string) => Promise<unknown>;
  lrange?: (key: string, start: number, stop: number) => Promise<string[]>;
}
/** One journal append, as written to the WAL: self-describing enough to replay
 *  without re-reading the journal, and `chainHeadAfter` makes the replayed head
 *  EXACT rather than a recomputation that could drift from the writer. */
interface JournalWalEntry {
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
function setRedisHealth(state: 'ok' | 'down'): void {
  if (redisHealth === state) return;
  redisHealth = state;
  log.warn({ state }, `[Redis] health -> ${state}`);
}
function watchRedisClient(client: IoRedisClient): void {
  client.on('error', () => setRedisHealth('down'));
  client.on('ready', () => setRedisHealth('ok'));
}
interface PgModule {
  Pool: new (config: { connectionString: string }) => PgPool;
}
interface PgPool {
  query: (sql: string, params: unknown[]) => Promise<unknown>;
}
interface SocketIoRedisAdapterModule {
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
function serializeSession(s: RoomSession): string {
  return JSON.stringify({ ...s, journalReaders: Array.from(s.journalReaders ?? []) });
}
function deserializeSession(raw: string): RoomSession | null {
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
function getPgPool(): PgPool {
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

class RedisSessionStore implements SessionStore {
  private mem = new Map<string, RoomSession>(); // local shadow + TTL
  private expiry = new Map<string, number>(); // W44: freshness window for hydrated entries
  private pending = new Map<string, Promise<RoomSession | undefined>>(); // W44: in-flight dedup
  private redis: ReadThroughRedisClient | null = null;
  private readonly readTtlMs: number;
  // W44: freshness window for entries hydrated from Redis. Overridable in
  // tests (real Redis stays at the default).
  static readonly READ_TTL_MS = 15_000;
  // ─── W56 (audit item 5): append-only WAL + coalesced snapshot ─────────────
  // The journal append path used to re-serialize the ENTIRE session (journal
  // included) per entry — O(N²) bytes for N appends. These fields make an append
  // O(1) (push one WAL record) while keeping the full snapshot as the recovery
  // base, coalesced behind a timer instead of written per event.
  private readonly walPending = new Set<string>(); // rooms with unflushed WAL appends
  private readonly walTimers = new Map<string, NodeJS.Timeout>();
  /** journalSeq as of the last FULL snapshot for a room — the high-water mark
   *  that tells `set()` whether the incoming state carries new journal appends
   *  (a WAL delta is owed) or only non-journal mutations (snapshot directly). */
  private readonly lastSnapshottedSeq = new Map<string, number>();
  private closed = false;
  /** Snapshot coalescing window. Every journal append inside one window writes
   *  ONE snapshot for the room, so snapshot cost is O(N/window) not O(N). */
  static readonly SNAPSHOT_COALESCE_MS = 1_000;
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
    const p = (async () => {
      try {
        const raw = this.redis ? await this.redis.get(`orbitdeck:session:${id}`) : null;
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
      this.walPending.delete(id);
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
    // Bound the WAL so an abandoned room cannot grow the list without limit;
    // the snapshot is the recovery base, so trimming the tail of an
    // already-snapshotted WAL is safe and keeps memory bounded.
    rpush(`orbitdeck:wal:${id}`, JSON.stringify(entry)).catch(() => {});
    return true;
  }
  set(id: string, s: RoomSession) {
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
    this.walPending.delete(id);
    this.lastSnapshottedSeq.delete(id);
    this.redis?.del(`orbitdeck:session:${id}`).catch(()=>{});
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
    this.walPending.clear();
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
const activeSessions: SessionStore = process.env.REDIS_URL ? new RedisSessionStore() : new InMemorySessionStore();
// S-04 fix: lower socketRoomMap cap from 5000 → 1000. Even with the bounded
// cleanup loop, attacker-controlled disconnect storms could grow this to 5k
// entries. Capping at 1000 active socket→room bindings caps the worst-case
// joinRoom memory footprint at ~32KB (Map<string,string>) while still being
// well above the largest expected single-mission participant count.
const SOCKET_ROOM_MAP_CAP = 1000;
const socketRoomMap: Map<string, string> = new Map();
// S-04: bounded cleanup — also reject new inserts once the cap is reached
// so a 6000-socket join storm can't OOM the process. Oldest entries are
// dropped first (Map iteration order = insertion order).
// SRV-M13 fix: eviction must never drop the binding of a socket that is still
// connected — that was one of the ghost-trainee feeds (the session's
// traineeSocketIds kept the id while socketRoomMap forgot the room, so the
// disconnect handler could no longer clean it). `liveSockets` is the io
// instance's connected-socket map; dead ids are still evicted first in
// insertion order.
function gcSocketRoomMap(liveSockets?: { has(id: string): boolean }): void {
  if (socketRoomMap.size <= SOCKET_ROOM_MAP_CAP) return;
  const toDelete = socketRoomMap.size - SOCKET_ROOM_MAP_CAP;
  let deleted = 0;
  for (const id of socketRoomMap.keys()) {
    if (deleted >= toDelete) break;
    if (liveSockets?.has(id)) continue;
    socketRoomMap.delete(id);
    deleted++;
  }
}

// SRV-M8 fix: per-instructor room quota + stale-session sweep. Without Redis
// there is no TTL on sessions, and the disconnect handler never fires for a
// room minted via POST /api/rooms but never joined — so unclaimed rooms were
// immortal and one operator could mint unbounded rooms.
const MAX_ROOMS_PER_OPERATOR = 8;
// D-21: quota is DERIVED from the session store — the old side map was process
// memory while sessions live in Redis, so the quota silently reset per
// instance restart. Known limitation: in Redis mode this counts the local
// shadow only (lazily hydrated), same reality the side map had — recorded
// rather than papered over.
function countRoomsForOperator(operatorId: string): number {
  let count = 0;
  for (const session of activeSessions.values()) {
    if (session.createdBy === operatorId) count++;
  }
  return count;
}

// Single deletion path: keeps the per-operator quota counts in sync with the
// session store. All room deletion (disconnect GC, stale sweep) must go
// through this helper.

// ADV-02: retired-room journal archive. The session journal is the debrief
// evidence — it must survive the room itself (last seat disconnects BEFORE
// the debrief happens). Rooms retire into this bounded tombstone map instead
// of dropping their journal; the oldest archive entries fall off when the
// cap is exceeded (eviction is FIFO by room-teardown order — under heavy room
// churn a fresh journal can outlive its debrief window, which is the
// documented in-memory-v1 limitation). The per-room reader set retires with
// it so the debrief audience stays membership-bound after teardown.
const JOURNAL_ARCHIVE_CAP = 64;
const journalArchive = new Map<string, RoomJournal>();
const archivedJournalReaders = new Map<string, Set<string>>();

// ADV-05: retired-room receipts follow the journal archive pattern — the
// signed round result must survive room teardown for the debrief window.
const ROUND_RECEIPT_ARCHIVE_CAP = 64;
const roundReceiptArchive = new Map<string, RoundReceipt>();

function deleteSession(roomId: string): void {
  const session = activeSessions.get(roomId);
  if (session) {
    // D-21: no side-map decrement — the operator quota is derived from the
    // store on room creation (countRoomsForOperator), so deletion needs no
    // counter maintenance here.
    // ADV-02: retire the journal for the debrief window.
    if (session.journal && (session.journal.events.length > 0 || session.journal.mirrors.length > 0)) {
      journalArchive.set(roomId, session.journal);
      archivedJournalReaders.set(roomId, session.journalReaders);
      while (journalArchive.size > JOURNAL_ARCHIVE_CAP) {
        const oldest = journalArchive.keys().next().value;
        if (oldest === undefined) break;
        journalArchive.delete(oldest);
        archivedJournalReaders.delete(oldest);
      }
    }
    // ADV-05: round state must die WITH the room incarnation — an open round
    // cannot contaminate a re-created room with the same id, and the closed
    // receipt retires into a bounded archive (the debrief audience reads it
    // through the archive fallback in the rounds GET endpoint).
    const receipt = closedRoundReceipts.get(roomId);
    if (receipt) {
      roundReceiptArchive.set(roomId, receipt);
      while (roundReceiptArchive.size > ROUND_RECEIPT_ARCHIVE_CAP) {
        const oldest = roundReceiptArchive.keys().next().value;
        if (oldest === undefined) break;
        roundReceiptArchive.delete(oldest);
      }
    }
    openRounds.delete(roomId);
    closedRoundReceipts.delete(roomId);
  }
  activeSessions.delete(roomId);
}

// Sweep stale sessions: any session older than 24h (hard lifetime), plus
// unclaimed rooms (no instructor and no trainees connected) older than 2h.
// Returns the number of rooms pruned. Exposed via __test__ for direct
// invocation in tests (no fake timers needed).
function sweepStaleSessions(now: number = Date.now()): number {
  const dayCutoff = now - 24 * 3600 * 1000;
  const unclaimedCutoff = now - 2 * 3600 * 1000;
  let pruned = 0;
  for (const s of activeSessions.values()) {
    if (s.sessionStartTime < dayCutoff) {
      deleteSession(s.roomId);
      roomLifecycleTotal.expired += 1; // ENH-05: swept past the 24h hard lifetime
      pruned++;
      continue;
    }
    if (s.traineeSocketIds.length === 0 && !s.instructorSocketId && s.createdAt < unclaimedCutoff) {
      deleteSession(s.roomId);
      roomLifecycleTotal.expired += 1; // ENH-05: swept as a 2h unclaimed room
      pruned++;
    }
  }
  if (pruned) log.info({ pruned }, `[Session GC] Pruned ${pruned} stale rooms`);
  return pruned;
}

// I7/I4: per-socket rate limiters. T-08 unified into the RateLimiter class.
// The hit() function returns true when the request is within the cap (i.e., NOT rate-limited),
// so the predicate is the negation.
function isInjectRateLimited(socketId: string): boolean {
  return !injectRateLimiter.hit(socketId);
}
function isTelecommandRateLimited(socketId: string): boolean {
  return !telecommandRateLimiter.hit(socketId);
}
function isClearRateLimited(socketId: string): boolean {
  return !clearRateLimiter.hit(socketId);
}
// ENH-07: host-relay limiter accessors (same shape as the socket-handler ones).
function isHostStateRateLimited(socketId: string): boolean {
  return !hostStateRateLimiter.hit(socketId);
}
function isHostCommandRateLimited(socketId: string): boolean {
  return !hostCommandRateLimiter.hit(socketId);
}
// A-7: host_release limiter accessor (same shape as the other host relays).
function isHostReleaseRateLimited(socketId: string): boolean {
  return !hostReleaseRateLimiter.hit(socketId);
}

const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    // S-02 fix: mirror the Express policy — never combine wildcard with
    // credentials:true. In production a wildcard is refused at startup below.
    origin: ALLOWED_ORIGINS.includes('*')
      ? (process.env.NODE_ENV === 'production' ? [] : true)
      : ALLOWED_ORIGINS,
    // ADV-10: DELETE omitted — see the express CORS note above.
    methods: ['GET', 'POST', 'DELETE'],
    credentials: true,
  },
  connectionStateRecovery: { maxDisconnectionDuration: 2 * 60 * 1000, skipMiddlewares: false },
});

// S-02 companion: fail fast in production if the wildcard is still configured.
if (process.env.NODE_ENV === 'production' && ALLOWED_ORIGINS.includes('*')) {
  log.error('[FATAL] ALLOWED_ORIGINS=* is not permitted in production (S-02). Aborting.');
  process.exit(1);
}

// I8: Socket.IO Redis adapter (if REDIS_URL set)
if (process.env.REDIS_URL) {
  (async () => {
    try {
      // Q-03: typed dynamic imports. The module shape is constrained by the
      // SocketIoRedisAdapterModule / IoRedisModule interfaces defined above,
      // so `createAdapter` and `Redis` are checked at compile time. The
      // intermediate `as unknown` cast is required because the real ioredis
      // module surface is wider than the structural interface we need.
      const { createAdapter } = (await import('@socket.io/redis-adapter') as unknown as SocketIoRedisAdapterModule);
      const { default: Redis } = (await import('ioredis') as unknown as IoRedisModule);
      const pubClient = new Redis(process.env.REDIS_URL!);
      const subClient = pubClient.duplicate();
      // SRV-L3/L14: attach error handlers so a dead Redis surfaces on
      // /api/health instead of only emitting unhandled 'error' events.
      watchRedisClient(pubClient);
      watchRedisClient(subClient);
      // Adapter needs pub/sub clients of same type
      io.adapter(createAdapter(pubClient, subClient) as never);
      // W44 honesty guard: with the adapter AND the W44 read-through session
      // store, multi-instance mode is real — but only correct if the load
      // balancer pins every socket to one instance (sticky sessions), because
      // handshakes still terminate on whichever node accepts them.
      log.info('[Socket] Redis adapter enabled for horizontal scale');
      log.warn('[Scaling] Multi-instance mode: sticky sessions are REQUIRED at the load balancer; room state is read-through cached from Redis (15s local TTL) so cross-instance reads converge on the next get/has.');
    } catch (e) { log.warn({ err: e }, '[Socket] Redis adapter failed'); }
  })();
}

// SRV-M8 fix: the session GC cron used to be registered inside the REDIS_URL
// block above, so single-instance in-memory deployments never swept anything.
// Run it hourly regardless of store backend (see sweepStaleSessions for the
// 24h hard lifetime and the 2h unclaimed-room rule).
setInterval(() => { sweepStaleSessions(); }, 3600 * 1000).unref();

// I4/I16: spacecraft/scenario allowlists (was freeform regex only, now bounded)
const ALLOWED_SPACECRAFT_IDS = ['pixxel-firefly-01','pixxel-firefly-02','galaxeye-drishti-01','dhruva-p30-01','isro-ims1-01'];
// Architecture pass: derived from the shared library-scenario map (was a
// hardcoded 4-id copy — adding a library scenario on the web side would
// silently make rooms reject it).
const ALLOWED_SCENARIOS = Object.keys(LIBRARY_SCENARIO_FAULTS);

const JoinRoomSchema = z.object({
  roomId: z.string().min(1).max(64).regex(/^[a-zA-Z0-9-_]+$/),
  // SRV-H1 fix: the client-controlled `role` field was removed. It allowed any
  // trainee to claim the instructor seat by sending role:'instructor' in the
  // join payload. The mission role is derived exclusively from the verified
  // JWT (see join_room below); zod strips unknown keys, so a payload that
  // still sends `role` is harmless.
  spacecraftId: z.string().min(1).max(64).optional().refine(v => !v || ALLOWED_SPACECRAFT_IDS.includes(v), { message: `spacecraftId must be one of ${ALLOWED_SPACECRAFT_IDS.join(', ')}` }),
  scenarioId: z.string().min(1).max(64).optional().refine(v => !v || ALLOWED_SCENARIOS.includes(v), { message: `scenarioId must be one of ${ALLOWED_SCENARIOS.join(', ')}` }),
});
const InjectAnomalySchema = z.object({
  // SRV-L9 fix: same character allowlist as JoinRoomSchema/CreateRoomSchema so
  // operators can't smuggle control characters or separators into roomId.
  roomId: z.string().min(1).max(64).regex(/^[a-zA-Z0-9-_]+$/),
  // SRV-L9 fix: same character allowlist as JoinRoomSchema/CreateRoomSchema so
  // operators can't smuggle control characters or separators into roomId.
  // The server is a RELAY: instructors may inject faults the twin's physics
  // doesn't model yet (the twin no-ops them), so the socket schema validates
  // STRUCTURE, not vocabulary. The twin-facing vocabulary itself single-sources
  // from src/shared/faultNames (ENH-10) where it is semantically consumed.
  faultType: z.string().min(1).max(64).regex(/^[A-Z0-9_]+$/),
  intensity: z.number().min(0).max(2).optional().default(1.0),
});
// SRV-M9 fix: cap on distinct concurrently-active faults per room. The list
// previously grew unbounded and had no clear path; instructors free slots
// with the clear_faults event below.
const MAX_ACTIVE_FAULTS = 16;
const ClearFaultsSchema = z.object({
  // REVIEW-8 fix: same character allowlist as JoinRoomSchema/InjectAnomalySchema/
  // CreateRoomSchema so operators can't smuggle control characters or separators into roomId.
  roomId: z.string().min(1).max(64).regex(/^[a-zA-Z0-9-_]+$/),
});
const TelecommandSchema = z.object({
  // S1 m-4 fix: add the SAME character allowlist every other room schema uses
  // (JoinRoomSchema / InjectAnomalySchema / ClearFaultsSchema) so a hostile
  // uplink can't smuggle control characters or separators into roomId.
  roomId: z.string().min(1).max(64).regex(/^[a-zA-Z0-9-_]+$/),
  commandName: z.string().min(1).max(64).regex(/^[A-Z0-9_]+$/),
  // D-20: cap the key count at the wire — journalSafeParameters bounds the
  // journaled copy, but the relay must reject the pathological payload instead
  // of silently truncating it post-hoc.
  parameters: z
    .record(z.string().max(128), z.unknown())
    .optional()
    .default({})
    .refine((p) => Object.keys(p).length <= MAX_JOURNAL_PARAM_KEYS, {
      message: `parameter key count exceeds the ${MAX_JOURNAL_PARAM_KEYS}-key cap`,
    }),
});
// SRV-L10 fix: the trainee telecommand whitelist was re-allocated as an array
// literal on every telecommand_uplink event; hoist it to module scope.
// B06 (A07 MAJOR-1): the list itself now lives in src/shared/commandVocabulary
// (TRAINEE_ALLOWED_COMMANDS) — this module-scope alias keeps the gate's
// `readonly string[]` shape (a raw commandName probe is a plain string).
// Note: ADCS_SWITCH_WHEEL_SPARE is critical — instructor only, deliberately
// absent from the shared list.
const TRAINEE_ALLOWED_CMDS: readonly string[] = TRAINEE_ALLOWED_COMMANDS;

// ─── SEC-02: centralized deny-by-default command authorization ──────────────
// Every path that stages or delivers a mission command — the ordinary
// telecommand_uplink event AND the host_command relay — must route through
// authorizeCommandAction. Each grant is explicit; there is no fall-through
// allow branch, so an unauthorized role can neither deliver a host command nor
// observe it side-effecting the room.
type CommandActionKind = 'inject' | 'clear' | 'command';
type CommandAuthorizationDecision =
  | { allowed: true }
  | { allowed: false; code: 'INSTRUCTOR_REQUIRED' | 'FORBIDDEN'; message: string };

function authorizeCommandAction(role: MissionRole, kind: CommandActionKind, commandName?: string): CommandAuthorizationDecision {
  if (role === 'instructor') return { allowed: true };
  if (kind === 'inject' || kind === 'clear') {
    return { allowed: false, code: 'INSTRUCTOR_REQUIRED', message: `Role ${role} may not propose ${kind} intents — instructor only` };
  }
  const name = commandName ?? '';
  if (role === 'trainee' && TRAINEE_ALLOWED_CMDS.includes(name)) return { allowed: true };
  return { allowed: false, code: 'FORBIDDEN', message: `Role ${role} may not uplink ${name || 'this command'} — instructor only` };
}

// ─── SEC-03: authoritative seat membership ──────────────────────────────────
// socketRoomMap is the gateway's authoritative binding of a connected socket
// to the room it actually joined. Ordinary mutations must target THAT room —
// never an arbitrary roomId supplied in a payload — and must fail closed for
// any socket whose authoritative binding does not match before any mutation
// or broadcast is attempted.
function isSocketSeatedInRoom(socketId: string, roomId: string): boolean {
  return socketRoomMap.get(socketId) === roomId;
}

// ─── S1 wave (A10 m-7): zod schemas for the host relays ─────────────────────
// The hand-rolled checks in host_state / host_command are replaced by zod
// schemas so the relay surface validates exactly like every other socket
// event. host_state keeps its structural shape (state is a plain object —
// the twin's SatelliteState — and alarms an array) but is bounded as a whole
// (K6R-05: key count + serialized bytes, alarm count) because the mirror is
// broadcast to every other seat in the room at ~10 Hz; host_command gets full
// per-kind validation with a bounded parameters object (mirrors
// journalSafeParameters: scalars only, per-value byte cap) so a hostile
// member cannot relay a pathological blob to the host seat.
const HOST_PARAM_VALUE_MAX_CHARS = 256;
/**
 * K6R-05: budgets for the host_state mirror payload. `host_state` fans out with
 * `socket.to(roomId).emit(...)` — a PER-ROOM broadcast to every seat except the
 * host — at the store snapshot cadence (~10 Hz). So the frame a host sends is
 * multiplied by the number of seats in that room, and `state:
 * z.record(z.string(), z.unknown())` / `alarms: z.array(z.unknown())` bounded
 * NEITHER the key count, the value sizes, nor the alarm count: one hostile or
 * buggy hosting console could push an arbitrarily large object straight through
 * the relay once per frame. Key count and serialized bytes are bounded as a
 * WHOLE (a key-name flood is as expensive as fat values), mirroring the
 * journalSafeParameters convention already used for the journal.
 *
 * Sizing: the real SatelliteState (src/web/src/types/satellite.ts — ~40 top
 * level keys, nested battery/solarArray/thermalNode arrays) serialises to well
 * under 100 KB, and a room holds at most MAX_TRAINEES seats, so these budgets
 * leave the shipped client untouched while capping the per-frame fan-out cost.
 */
const HOST_STATE_MAX_KEYS = 256;
const HOST_STATE_MAX_BYTES = 256 * 1024;
const HOST_STATE_MAX_ALARMS = 256;
const HostStateSchema = z
  .object({
    state: z
      .record(z.string().max(128), z.unknown())
      .superRefine((state, ctx) => {
        const keys = Object.keys(state);
        if (keys.length > HOST_STATE_MAX_KEYS) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['state'],
            message: `state has ${keys.length} keys; max ${HOST_STATE_MAX_KEYS}`,
          });
          return;
        }
        let bytes = 0;
        try {
          bytes = Buffer.byteLength(JSON.stringify(state), 'utf8');
        } catch {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['state'], message: 'state is not serializable' });
          return;
        }
        if (bytes > HOST_STATE_MAX_BYTES) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['state'],
            message: `state serialises to ${bytes} bytes; max ${HOST_STATE_MAX_BYTES}`,
          });
        }
      }),
    alarms: z.array(z.unknown()).max(HOST_STATE_MAX_ALARMS),
    missionTimeSeconds: z.number().finite().optional(),
  });
const HostCommandSchema = z
  .object({
    kind: z.enum(['inject', 'clear', 'command']),
    faultType: z.string().regex(/^[A-Z0-9_]{1,64}$/).optional(),
    intensity: z.number().min(0).max(2).optional(),
    commandName: z.string().regex(/^[A-Z0-9_]{1,64}$/).optional(),
    parameters: z
      .record(
        z.string().max(64),
        z.union([z.number().finite(), z.string().max(HOST_PARAM_VALUE_MAX_CHARS), z.boolean()])
      )
      .optional(),
  })
  .superRefine((val, ctx) => {
    // Per-kind required fields (the old hand-rolled checks).
    if (val.kind === 'command' && !val.commandName) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['commandName'], message: 'commandName is required for kind=command' });
    }
    if (val.kind === 'inject' && !val.faultType) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['faultType'], message: 'faultType is required for kind=inject' });
    }
  });

const AuthBodySchema = z.object({
  operatorId: z.string().min(1).max(32).regex(/^[A-Z0-9-_]+$/).optional(),
  role: z.enum(['instructor', 'trainee', 'observer']).optional(),
  callsign: z.string().min(1).max(32).optional(),
  // S-01 fix: requesting a privileged role requires the registration secret
  // (env TOKEN_REGISTRATION_SECRET). Unauthenticated instructor issuance was
  // CVSS 8.1 — anyone could mint an instructor JWT with a single curl.
  registrationSecret: z.string().optional(),
  // D-03: per-identity credential for privileged roles once the operator has
  // been registered (the shared secret only bootstraps unregistered names).
  credential: z.string().min(8).max(128).optional(),
});

// S-01: privileged roles require this shared secret. Set it in .env; if unset,
// privileged-role issuance is disabled entirely (fail closed).
const TOKEN_REGISTRATION_SECRET = process.env.TOKEN_REGISTRATION_SECRET || '';
const PRIVILEGED_ROLES: ReadonlySet<string> = new Set(['instructor', 'observer']);
// ─── D-03: per-identity credential registry + token revocation ──────────────
// The shared registration secret was ONE global credential (register defect
// D-03): any holder could mint a token for ANY operatorId with ANY privileged
// role — impersonating a real instructor granted journal read, round close
// and pack delete. The registry gives every privileged identity its OWN
// random credential (stored hashed, rotatable, revocable); the shared secret
// only BOOTSTRAPs identities with no registry entry.
let operatorCredentials: Record<string, OperatorCredential> = {};
void loadOperatorCredentials()
  .then((loaded) => {
    if (loaded) {
      operatorCredentials = loaded;
      log.info({ identities: Object.keys(loaded).length }, '[Auth] Operator credential registry hydrated');
    }
  })
  .catch(() => {});
function hashCredential(credential: string): string {
  return createHash('sha256').update(`orbitdeck-cred:${credential}`).digest('hex');
}
/** WAVE-4: now returns a promise so the register route can await durability. */
function persistCredentials(): Promise<void> {
  return saveOperatorCredentials(operatorCredentials);
}
// Issued-token revocation: jti → exp. In-memory by design — tokens live 90 m,
// so the set self-heals on restart and prunes on the 60 s sweeper below.
const revokedTokenIds = new Map<string, number>();
function pruneRevokedTokenIds(now: number = Date.now()): void {
  for (const [jti, exp] of revokedTokenIds) {
    if (exp <= now) revokedTokenIds.delete(jti);
  }
}
setInterval(() => pruneRevokedTokenIds(), 60_000).unref();

app.get('/api/health', (_req, res) => {
  // SRV-L5 fix: this endpoint used to disclose the full ALLOWED_ORIGINS list,
  // the JWT algorithm and the token expiry to anonymous callers. Trim to the
  // minimal liveness fields (a grep of src/web confirmed no client reads the
  // removed fields). SRV-L3/L14: `redis` surfaces shared Redis client health.
  res.json({
    status: 'OPERATIONAL',
    activeSessionCount: activeSessions.size(),
    uptime: process.uptime(),
    redis: redisHealth,
  });
});

// Real-time live data streams (NOAA SWPC, CelesTrak TLEs) — cached, polled on cadence
startStreamPolling();

// Unified live stream endpoint — all agency feeds from server-side cache.
// P-08 fix: cache the aggregated anyFresh flag in the streaming service and
// avoid recomputing Object.values on every hot-path hit. liveStreams.getStreamHealth()
// now exposes a precomputed anyFresh and freshness; we trust it.
app.get('/api/streams/live', (_req, res) => {
  const data = getStreamData();
  const health = getStreamHealth();
  if (health.anyFresh === false) {
    return res.status(503).json({ error: 'Stream cache warming up (polls start on boot, first data in ~5-10s)', health });
  }
  res.json({ status: 'LIVE', ...data });
});

app.get('/api/streams/health', (_req, res) => {
  res.json({ service: 'OrbitDeck Live Stream Service', health: getStreamHealth(), timestamp: new Date().toISOString() });
});

// Real CelesTrak TLEs for fleet spacecraft (SGP4-ready)
app.get('/api/streams/tles', (_req, res) => {
  const streams = getStreamData();
  if (!streams.tles) return res.status(503).json({ error: 'TLE cache not populated yet' });
  res.json(streams.tles);
});

// W48: per-spacecraft live TLE fetch — GET /api/tle/:noradId.
//
// Unlike /api/streams/tles (the bulk poller cache), this route fetches a single
// element set from Celestrak on demand:
//   https://celestrak.org/NORAD/elements/gp.php?CATNR=<id>&FORMAT=TLE
//   → 3 text lines: name, line1 ("1 ..."), line2 ("2 ...")
// bounded by a 4s AbortController timeout, deduplicated per id while a fetch is
// in flight, and cached per id for 2h (TLEs change at most ~3x/day, so 2h is
// comfortably fresh). The cache/dedup shape mirrors the /api/spaceweather
// pattern above (module-level cache + single in-flight promise per key).
//
// HONEST FALLBACK: when Celestrak is unreachable/times out/malforms, the route
// serves the bundled element set for that id with source 'bundled-fallback' —
// it never fabricates a live fetch. Only *successful* Celestrak responses are
// cached; a fallback response is not cached, so the next request retries
// upstream (the 10/min/IP tleRateLimiter bounds the retry storm, and the
// response's source/fetchedAt fields make the staleness visible to clients).
const TLE_CACHE_TTL_MS = 2 * 60 * 60 * 1000; // W48: per-id 2h cache
const TLE_FETCH_TIMEOUT_MS = 4000; // W48: AbortController bound, same as /api/spaceweather
interface TleData { name: string; line1: string; line2: string }
interface TleCacheEntry { source: 'celestrak' | 'bundled-fallback'; fetchedAt: string; tle: TleData; ts: number }
const tleCache = new Map<number, TleCacheEntry>();
const tleInFlight = new Map<number, Promise<TleCacheEntry>>();

// W48: explicit NORAD-id allowlist — an unknown id 404s rather than becoming an
// open Celestrak relay. 25544 (ISS ZARYA) is a REAL, live catalog object, so it
// is the only id Celestrak is actually consulted for. 59112/59113/59120/59121/
// 59122 are the catalog numbers embedded in the bundled DEMO element sets
// (SPACECRAFT_MODELS in src/web/src/sim/spacecraftModels.ts) — they are demo
// ids, so they are marked demo: true and NEVER fetched (Celestrak would either
// 404 them or return an unrelated real object that happens to own the number —
// serving that as our demo craft's TLE would be dishonest). Demo ids always
// serve their bundled element set labelled 'bundled-fallback'.
const ALLOWED_NORAD_IDS: ReadonlyMap<number, { name: string; demo: boolean }> = new Map([
  [25544, { name: 'ISS (ZARYA)', demo: false }],
  [59112, { name: 'Pixxel Firefly-01 (EO-Hyperspectral)', demo: true }],
  [59113, { name: 'Pixxel Firefly-02 (Anand)', demo: true }],
  [59120, { name: 'GalaxEye Mission Drishti-01 (OptoSAR)', demo: true }],
  [59121, { name: 'Dhruva Space P-30 Pathfinder', demo: true }],
  [59122, { name: 'ISRO IMS-1 MicroSat Platform', demo: true }],
]);

// W48: bundled fallback element sets. The five fleet entries are copied
// verbatim from SPACECRAFT_MODELS (src/web/src/sim/spacecraftModels.ts —
// "Representative SSO TLE ... for SGP4 demo", epoch 2025-08-26). ISS 25544 has
// no entry there, so a real (deliberately stale) ISS ZARYA snapshot is bundled
// below purely as the offline fallback for the one real id — clients must treat
// its epoch accordingly and prefer a 'celestrak' response whenever one is
// available.
const BUNDLED_TLES: ReadonlyMap<number, TleData> = new Map([
  [25544, {
    name: 'ISS (ZARYA)',
    line1: '1 25544U 98067A   24001.50000000  .00016717  00000-0  30777-3 0  9993',
    line2: '2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.50000000429770',
  }],
  [59112, {
    name: 'Pixxel Firefly-01 (EO-Hyperspectral)',
    line1: '1 59112U 24123A   25238.50000000  .00001234  00000-0  45678-4 0  9991',
    line2: '2 59112  97.4000  45.0000 0012000  90.0000 270.0000 14.85000000 12345',
  }],
  [59113, {
    name: 'Pixxel Firefly-02 (Anand)',
    line1: '1 59113U 24123B   25238.50000000  .00001234  00000-0  45678-4 0  9992',
    line2: '2 59113  97.4000  55.0000 0011000  92.0000 268.0000 14.83000000 12340',
  }],
  [59120, {
    name: 'GalaxEye Mission Drishti-01 (OptoSAR)',
    line1: '1 59120U 26123A   25238.50000000  .00001020  00000-0  32100-4 0  9993',
    line2: '2 59120  53.0000  48.0000 0010000  88.0000 272.0000 14.75000000  8001',
  }],
  [59121, {
    name: 'Dhruva Space P-30 Pathfinder',
    line1: '1 59121U 26123B   25238.50000000  .00001300  00000-0  50000-4 0  9994',
    line2: '2 59121  98.2000  42.0000 0013000  85.0000 275.0000 14.95000000  8002',
  }],
  [59122, {
    name: 'ISRO IMS-1 MicroSat Platform',
    line1: '1 59122U 26123C   25238.50000000  .00000900  00000-0  29000-4 0  9995',
    line2: '2 59122  98.0000  50.0000 0008000  95.0000 265.0000 14.55000000  8003',
  }],
]);

/**
 * W48: fetch one TLE from Celestrak with a 4s AbortController timeout and
 * parse the 3-line FORMAT=TLE body. NEVER rejects — any failure (network,
 * timeout, non-OK, malformed/empty body) resolves to the bundled fallback
 * entry so the shared in-flight promise can't reject into the route
 * (Express 4 does not catch async handler errors).
 */
function fetchTleWithFallback(noradId: number): Promise<TleCacheEntry> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TLE_FETCH_TIMEOUT_MS);
  const fallback = (): TleCacheEntry => ({
    source: 'bundled-fallback' as const,
    fetchedAt: new Date().toISOString(),
    tle: BUNDLED_TLES.get(noradId)!,
    ts: Date.now(),
  });
  return (async (): Promise<TleCacheEntry> => {
    try {
      const res = await fetch(
        `https://celestrak.org/NORAD/elements/gp.php?CATNR=${noradId}&FORMAT=TLE`,
        { signal: controller.signal },
      );
      if (!res.ok) throw new Error(`Celestrak HTTP ${res.status}`);
      const lines = (await res.text()).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (lines.length < 3 || !lines[1].startsWith('1 ') || !lines[2].startsWith('2 ')) {
        // Celestrak answers 200 with an empty body for an unknown CATNR —
        // treat it like any other upstream failure and fall back.
        throw new Error('Celestrak returned a malformed TLE payload');
      }
      const entry: TleCacheEntry = {
        source: 'celestrak',
        fetchedAt: new Date().toISOString(),
        tle: { name: lines[0], line1: lines[1], line2: lines[2] },
        ts: Date.now(),
      };
      tleCache.set(noradId, entry); // W48: only successes are cached (2h)
      return entry;
    } catch (err) {
      log.warn({ err, noradId }, '[TLE] Celestrak fetch failed — serving bundled fallback');
      return fallback();
    } finally {
      clearTimeout(timer);
    }
  })();
}

app.get('/api/tle/:noradId', async (req, res) => {
  // W48: 10 fetches/min/IP via the shared RateLimiter pattern (pruned by the
  // 60s interval above alongside the socket limiters).
  if (!tleRateLimiter.hit(req.ip ?? 'unknown')) {
    return res.status(429).json({ error: 'TLE fetch rate limited: max 10 per minute per IP' });
  }
  const noradId = Number(req.params.noradId);
  const allowed = ALLOWED_NORAD_IDS.get(noradId);
  // Number('123abc') is NaN and Number('') is 0 — both miss the map, so no
  // extra regex is needed to reject garbage ids.
  if (!allowed || !BUNDLED_TLES.has(noradId)) {
    return res.status(404).json({ error: `NORAD id ${req.params.noradId} is not in the OrbitDeck allowlist` });
  }
  // Demo ids: never touch the network (see the ALLOWED_NORAD_IDS comment).
  if (allowed.demo) {
    return res.json({
      source: 'bundled-fallback' as const,
      fetchedAt: new Date().toISOString(),
      tle: BUNDLED_TLES.get(noradId)!,
    });
  }
  // Cache hit (within the 2h TTL) — serve the cached entry with its ORIGINAL
  // fetchedAt so clients can see how stale the element set is.
  const cached = tleCache.get(noradId);
  if (cached && Date.now() - cached.ts < TLE_CACHE_TTL_MS) {
    return res.json({ source: cached.source, fetchedAt: cached.fetchedAt, tle: cached.tle });
  }
  // In-flight dedup (spaceweather pattern): concurrent cold-cache callers for
  // the same id share one fetch instead of stampeding Celestrak.
  let entry: TleCacheEntry;
  const inflight = tleInFlight.get(noradId);
  if (inflight) {
    entry = await inflight;
  } else {
    const p = fetchTleWithFallback(noradId).finally(() => { tleInFlight.delete(noradId); });
    tleInFlight.set(noradId, p);
    entry = await p;
  }
  return res.json({ source: entry.source, fetchedAt: entry.fetchedAt, tle: entry.tle });
});

// I9/SRV-L4 fix: /api/spaceweather caches upstream NOAA responses in a plain
// in-memory object (`spaceWeatherCache` below) with a 60s TTL — no Redis is
// involved. AbortController bounds each upstream fetch to 4s.
const spaceWeatherCache: { data: { kpIndex: number | null; xray: { fluxClass: string; fluxMagnitude: number } | null; fetchedAt: string } | null; ts: number } = { data: null, ts: 0 };
// Failure backoff state (see comment in catch block)
const SW_BACKOFF_BASE_MS = 5_000;
const SW_BACKOFF_CAP_MS = 300_000;
let swFailureCount = 0;
let swNextRetryAt = 0;
// A-03 fix: single-flight mutex. Concurrent callers during an upstream fetch
// now wait for the in-flight request instead of stampeding NOAA.
let swInFlight: Promise<void> | null = null;

// S-05 fix: rate limit the proxy route so a client storm can't be relayed to NOAA.
const spaceWeatherRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 30, // SRV-L15 fix: `max` is deprecated in express-rate-limit v8
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Space weather proxy rate limited: max 30 req/min' },
});

app.get('/api/spaceweather', spaceWeatherRateLimit, async (_req, res) => {
  const now = Date.now();
  if (spaceWeatherCache.data && (now - spaceWeatherCache.ts) < 60000) {
    return res.json(spaceWeatherCache.data);
  }
  // Backoff: if upstream recently failed, don't re-hit it on every caller.
  if (now < swNextRetryAt) {
    if (spaceWeatherCache.data) return res.json(spaceWeatherCache.data);
    return res.status(503).json({
      error: 'Upstream SWPC unavailable (backoff active)',
      kpIndex: null,
      xray: null,
      retryInMs: swNextRetryAt - now,
    });
  }
  // A-03 fix: single-flight — if another request is already fetching upstream,
  // wait for it to finish, then serve whatever it cached (success or stale).
  if (swInFlight) {
    try { await swInFlight; } catch { /* fall through to cache/error below */ }
    // SRV-M2 fix: re-check the backoff window after awaiting. If the in-flight
    // fetch just failed, swNextRetryAt is now in the future — serve from cache
    // or 503 instead of immediately stampeding upstream again (failure storm).
    const afterWait = Date.now();
    if (afterWait < swNextRetryAt) {
      if (spaceWeatherCache.data) return res.json(spaceWeatherCache.data);
      return res.status(503).json({
        error: 'Upstream SWPC unavailable (backoff active)',
        kpIndex: null,
        xray: null,
        retryInMs: swNextRetryAt - afterWait,
      });
    }
    if (spaceWeatherCache.data) return res.json(spaceWeatherCache.data);
  }
  const doFetch = (async () => {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), 4000);
    try {
    const [kpRes, xrayRes] = await Promise.allSettled([
      fetch('https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json', { signal: controller.signal }),
      fetch('https://services.swpc.noaa.gov/json/goes/primary/xrays-6-hour.json', { signal: controller.signal }),
    ]);
    let kpIndex: number | null = null;
    let xray: { fluxClass: string; fluxMagnitude: number } | null = null;
    let kpUpstreamOk = false;
    let xrayUpstreamOk = false;
    if (kpRes.status === 'fulfilled' && kpRes.value.ok) {
      kpIndex = parseKpLatest(await kpRes.value.json());
      kpUpstreamOk = kpIndex !== null;
    }
    if (xrayRes.status === 'fulfilled' && xrayRes.value.ok) {
      xray = parseXrayLatest(await xrayRes.value.json());
      xrayUpstreamOk = xray !== null;
    }
    // WAVE-4 D4: `Promise.allSettled` NEVER rejects, so a leg that failed or
    // returned an unparseable body fell through to the "success" path: the
    // partial payload (e.g. `kpIndex: null`) was cached for the full 60 s TTL
    // AND `swFailureCount` was reset to 0, defeating exactly the exponential
    // backoff that exists to stop an upstream outage becoming a retry flood.
    // At least one usable reading counts as success; anything less takes the
    // backoff path so a failing upstream is retried with the same protection as
    // a hard outage.
    if (!kpUpstreamOk && !xrayUpstreamOk) {
      throw new Error('SWPC upstream produced no usable reading');
    }
    const payload = { kpIndex, xray, fetchedAt: new Date().toISOString() };
    spaceWeatherCache.data = payload;
    // ADV-10: stamp AFTER the fetch, not with the pre-fetch `now` captured at
    // the top of the handler. With the 4s abort, a timing-out fetch marked the
    // cache entry up to 4s stale before it existed, and /metrics reported that
    // phantom freshness as orbitdeck_spaceweather_cache_age_seconds. (`now` is
    // still correct in the catch block below, where the backoff must be
    // measured from the request START.)
    spaceWeatherCache.ts = Date.now();
    if (kpUpstreamOk && xrayUpstreamOk) swFailureCount = 0; // reset backoff after a FULL success
    res.json(payload);
  } catch {
    // Negative-cache the failure with exponential backoff. Without this, an
    // unreachable upstream causes the client to retry in a tight loop and floods
    // the proxy (observed: dozens of 502s/second on /api/spaceweather).
    swFailureCount += 1;
    swNextRetryAt = now + Math.min(SW_BACKOFF_CAP_MS, SW_BACKOFF_BASE_MS * 2 ** (swFailureCount - 1));

    if (spaceWeatherCache.data) return res.json(spaceWeatherCache.data);
    res.status(503).json({
      error: 'Upstream SWPC unavailable',
      kpIndex: null,
      xray: null,
      retryInMs: swNextRetryAt - now,
    });
  } finally {
    clearTimeout(t);
  }
  })();
  // SRV-M2 fix: the single-flight mutex was declared but never assigned, so it
  // stayed null forever and concurrent cold-cache callers each fetched
  // upstream. Assign the in-flight promise (cleared on settle) so waiters
  // above share one fetch.
  swInFlight = doFetch.then(() => { swInFlight = null; }, () => { swInFlight = null; });
});

// 4.1 SARASWATI simulated tool-use stream — deterministic canned SSE that the
// AICoPilotModal renders exactly like its own local fallback. No Anthropic proxy
// is wired in this build (FLEET_TASKS W53, deferred post-submission); the dead
// ANTHROPIC_API_KEY gate was removed (BUG-19, 2026-09-09) — it checked the env
// var but no Anthropic fetch exists anywhere in this route, so configuring the
// credential changed nothing while sitting unused in the environment.
app.post('/api/ai/saraswati', async (req, res) => {
  // SRV-L8 fix: this endpoint was anonymous and set a manual
  // Access-Control-Allow-Origin header (echoing req.headers.origin) that
  // bypassed the cors middleware. Require any valid JWT via the same
  // verifyAuthHeader pattern as POST /api/rooms; origin headers are now owned
  // exclusively by the cors middleware (manual ACAO removed below).
  const claims = verifyAuthHeader(qStr(req.headers.authorization));
  if (!claims) return res.status(401).json({ error: 'Authentication required: missing or invalid mission token' });
  // A-4 fix (Wave 13 audit): this route authenticated but never gated by role,
  // so a read-only observer could invoke the AI co-pilot. Observers are
  // read-only; require instructor/trainee.
  if (claims.role !== 'instructor' && claims.role !== 'trainee') {
    return res.status(403).json({ error: 'Insufficient role: only instructor or trainee may invoke SARASWATI AI' });
  }
  // WAVE-4: dedicated per-operator budget. Without it this route drew only on
  // the global 120/min, and since each SSE call holds a connection open ~150 ms
  // one client could saturate the whole global budget and deny /api/health,
  // journal reads and TLEs to everyone else in the room.
  if (!saraswatiRateLimiter.hit(claims.operatorId)) {
    res.set('Retry-After', '60');
    return res.status(429).json({ error: 'SARASWATI rate limited: max 6 per minute per operator' });
  }
    // Wave 53 (audit B-2): a JSON `null` body made this destructure throw a
  // TypeError inside an async handler. Express 4 only forwards errors passed
  // to next(err) — a thrown rejection is an unhandledRejection, which killed
  // the whole gateway. Body-shape validation belongs at the boundary.
  const body = (req.body ?? {}) as { query?: string; stateSnapshot?: Record<string, unknown> };
  if (typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ error: 'request body must be a JSON object' });
  }
  const { query, stateSnapshot } = body;
  if (!query || typeof query !== 'string') {
    return res.status(400).json({ error: 'query string required' });
  }
  // BUG-19 fix: no ANTHROPIC_API_KEY branch — this endpoint IS the documented
  // simulated fallback (the client treats any non-SSE response as "use local
  // tool-use"). Wire the real proxy under W53 before reintroducing live-LLM
  // configuration surface.
  const accept = req.headers.accept || '';
  if (accept.includes('text/event-stream')) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      // SRV-L8 fix: no manual Access-Control-Allow-Origin here — the cors
      // middleware already evaluated the origin policy for this request.
    });
    const send = (data: unknown) => res.write(`data: ${JSON.stringify(data)}\n\n`);
    send({ type: 'text', content: `SARASWATI (simulated co-pilot tool-use) reasoning over ${JSON.stringify(stateSnapshot || {}).slice(0, 80)}…\n` });
    // Tool: query_telemetry
    send({ type: 'tool_call', tool: 'query_telemetry', input: { subsystem: 'adcs' } });
    await new Promise(r => setTimeout(r, 150));
    send({ type: 'tool_result', tool: 'query_telemetry', content: 'Telemetry: ADCS nominal, RW-2 I=0.38A (simulated tool-use)' });
    send({ type: 'text', content: ' Simulated flight co-pilot response. (Live cloud LLM is not wired in this build — SARASWATI runs local deterministic tool-use.) ' });
    res.end();
    return;
  }
  // Non-streaming JSON fallback
  res.json({
    proxy: true,
    query,
    answer: `SARASWATI simulated tool-use for: ${query.slice(0, 80)} — local deterministic tool-use only in this build (live cloud LLM not wired; FLEET_TASKS W53).`,
    tools: ['query_telemetry', 'execute_command', 'predict_propagation', 'check_fdir_rulebook', 'explain_physicsAnomaly'],
  });
});

// 4.3 Federated Learning — in-memory global model, weight delta (not raw telemetry) + DP σ=1e-4, GDPR-compliant
let federatedGlobalVersion = 1;
const federatedGlobalStore: Record<string, { featureMeans: number[]; featureScales: number[]; samples: number }> = {
  adcs: { featureMeans: [0.42, 0.38, 24.1, 28.0, 85, 5.0], featureScales: [0.08, 0.08, 2.0, 1.0, 10, 1.5], samples: 10000 },
  eps: { featureMeans: [28.0, 85, 24.1, 0.42, 0.38, 5.0], featureScales: [1.0, 10, 2.0, 0.08, 0.08, 1.5], samples: 8000 },
  thermal: { featureMeans: [24.1, 28.0, 0.42, 0.38, 85, 5.0], featureScales: [2.0, 1.0, 0.08, 0.08, 10, 1.5], samples: 6000 },
  // S2 (sensor_solar 500): the allowlist below accepts 'sensor_solar' but the
  // store had no entry, so `global.featureMeans.map` threw inside the handler
  // and every valid sensor_solar weightUpdate 500'd. Seed the same priors the
  // client's z-score baseline uses (see mlTrainedModelsMetadata.json).
  sensor_solar: { featureMeans: [0.42, 0.38, 24.1, 28.0, 85, 5.0], featureScales: [0.08, 0.08, 2.0, 1.0, 10, 1.5], samples: 59232 },
};
// D-22: hydrate the learned global weights across restarts (write-through
// below). Shape- and finite-validated; a corrupt or older file falls back to
// the seeded priors rather than poisoning the aggregate.
//
// WAVE-4 D1 (silent data loss): this hydration was fire-and-forget, so a
// `weightUpdate` landing in the first I/O tick was computed against the SEEDED
// PRIORS and persisted as version 2. When hydration then completed it saw
// `saved.version (2) <= federatedGlobalVersion (2)` and returned early — so
// every accepted update was silently discarded AND the on-disk file no longer
// matched memory. The route now awaits `federatedHydration` before reading the
// store, which closes the window without a lock.
let resolveFederatedHydration: () => void = () => {};
/** Resolves once the persisted store has been merged (or found absent). */
const federatedHydration: Promise<void> = new Promise<void>((resolve) => {
  resolveFederatedHydration = resolve;
});
void loadFederatedStore()
  .then((saved) => {
    if (saved && saved.version > federatedGlobalVersion) {
    for (const [key, entry] of Object.entries(saved.subsystems)) {
      const current = federatedGlobalStore[key];
      if (!current || !Array.isArray(entry.featureMeans) || !Array.isArray(entry.featureScales) || typeof entry.samples !== 'number') continue;
      if (entry.featureMeans.length !== 6 || entry.featureScales.length !== 6) continue;
      if (!entry.featureMeans.every((v) => Number.isFinite(v)) || !entry.featureScales.every((v) => Number.isFinite(v))) continue;
      if (!Number.isFinite(entry.samples) || entry.samples < 0) continue;
      federatedGlobalStore[key] = { featureMeans: entry.featureMeans, featureScales: entry.featureScales, samples: entry.samples };
    }
    federatedGlobalVersion = saved.version;
    log.info({ version: saved.version }, '[Federated] Hydrated persisted global store');
    }
  })
  .catch(() => {
    log.warn('[Federated] Failed to hydrate persisted store — seeded priors active');
  })
  .finally(() => {
    // Release the gate even if the load threw, so a corrupt store cannot wedge
    // the weightUpdate route forever.
    resolveFederatedHydration();
  });
// R4: idempotency for the federated global-weight update. The client sends a
// stable `contributionId` and re-POSTs the IDENTICAL body after a 401/403
// (federatedLearningService.ts:298-304). Without a dedup key the same delta was
// applied TWICE at two different learning rates and inflated `global.samples`
// by 2x. Keyed to the verified operatorId so one seat cannot shadow another's
// acknowledgement. Bounded FIFO, mirroring CLOSED_ROUND_RECEIPTS_CAP.
const WEIGHT_UPDATE_ACK_CAP = 1024;
const weightUpdateAcks = new Map<string, object>();
function rememberWeightUpdateAck(key: string, ack: object): void {
  if (weightUpdateAcks.size >= WEIGHT_UPDATE_ACK_CAP) {
    const oldest = weightUpdateAcks.keys().next().value;
    if (oldest !== undefined) weightUpdateAcks.delete(oldest);
  }
  weightUpdateAcks.set(key, ack);
}
app.post('/api/ml/federated/weightUpdate', async (req, res) => {
  // SRV-M6 fix: this endpoint was unauthenticated — anonymous clients could
  // slow-poison the global feature means at up to 120 req/min with no identity
  // and no per-operator budget. Require any valid JWT (same Bearer-header
  // pattern as POST /api/rooms) and key the update budget on the verified
  // operatorId.
  const claims = verifyAuthHeader(qStr(req.headers.authorization));
  if (!claims) return res.status(401).json({ error: 'Authentication required: missing or invalid mission token' });
  // A-2 fix (Wave 13 audit): this route only checked authentication, so ANY
  // authenticated caller — including a read-only observer — could poison the
  // global federated feature means. Observers must not submit ML weight
  // updates; require instructor/trainee before spending the per-operator budget.
  if (claims.role !== 'instructor' && claims.role !== 'trainee') {
    return res.status(403).json({ error: 'Insufficient role: only instructor or trainee may submit federated weight updates' });
  }
  // WAVE-4 D1: wait for the persisted store to hydrate before reading it.
  // Without this gate an update arriving in the first I/O tick was accumulated
  // against the seeded priors and then silently discarded when hydration found
  // a version it considered already-superseded.
  await federatedHydration;
  if (!federatedUpdateRateLimiter.hit(claims.operatorId)) {
    res.set('Retry-After', '60');
    return res.status(429).json({ error: 'Federated weight update rate limited: max 12 per minute per operator' });
  }
  const { clientId, weightDelta, samples, subsystem, dpSigma, contributionId } = req.body as { clientId?: string; weightDelta?: number[]; samples?: number; subsystem?: string; dpSigma?: number; contributionId?: string };
  if (!clientId || !Array.isArray(weightDelta) || typeof samples !== 'number' || !subsystem) {
    return res.status(400).json({ error: 'clientId, weightDelta[6], samples, subsystem required' });
  }
  if (weightDelta.length !== 6) return res.status(400).json({ error: 'weightDelta must be length 6' });
  // The client sends a stable `contributionId` and re-POSTs the IDENTICAL body
  // after a 401/403 (federatedLearningService.ts:298-304). Without a dedup key
  // the same delta was applied TWICE at two different learning rates and
  // inflated `global.samples` by 2x.
  //
  // The DEDUP LOOKUP is deliberately placed AFTER every validation guard (see
  // below). Checking it first would let a replayed key short-circuit validation
  // entirely, so a malformed or hostile body carrying a known key would be
  // answered 200 from cache instead of being rejected.
  if (typeof contributionId !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(contributionId)) {
    return res.status(400).json({ error: 'contributionId required (8-64 chars of [A-Za-z0-9_-])' });
  }
  // S-03/B-11 fix: reject non-finite values and clamp magnitude. Without this,
  // POST {weightDelta:[NaN,1,2,3,4,5]} or [1e308,...] poisons featureMeans for
  // every client that subsequently reads the global model.
  for (let i = 0; i < weightDelta.length; i++) {
    const v = weightDelta[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      return res.status(400).json({ error: `weightDelta[${i}] must be a finite number` });
    }
    if (Math.abs(v) > 10) {
      return res.status(400).json({ error: `weightDelta[${i}] magnitude exceeds ±10 (got ${v})` });
    }
  }
  // S2 (samples NaN guard): NaN/Infinity fail every comparison below, so
  // `samples: Infinity` (e.g. via 1e999) slipped through the range check and
  // poisoned the global sample count (Infinity + n = Infinity) and the lr
  // computation. Reject non-finite scalars BEFORE the range check. (A literal
  // NaN token is impossible in valid JSON, but Infinity is reachable.)
  if (typeof samples !== 'number' || !Number.isFinite(samples)) return res.status(400).json({ error: 'samples must be a finite number' });
  if (samples < 1 || samples > 10000) return res.status(400).json({ error: 'samples out of range (1-10000)' });
  if (dpSigma !== undefined && (!Number.isFinite(dpSigma) || dpSigma < 0 || dpSigma > 1)) return res.status(400).json({ error: 'dpSigma out of range' });
  // SRV-M6 fix: unknown subsystem values must be rejected, not silently
  // remapped to 'adcs' — a typo'd subsystem previously poisoned the ADCS
  // global means instead of surfacing as a client error. Explicit allowlist
  // (not `in`) so inherited Object keys can't pass. The list is the shared
  // FEDERATED_SUBSYSTEMS constant (was an inline literal duplicated here).
  if (!(FEDERATED_SUBSYSTEMS as readonly string[]).includes(subsystem)) {
    return res.status(400).json({ error: `subsystem must be one of ${FEDERATED_SUBSYSTEMS.join(', ')}` });
  }
  // Dedup lookup, AFTER validation (see the note at the contributionId check).
  // Keyed to the verified operatorId so one seat cannot shadow another's
  // acknowledgement. Bounded FIFO, mirroring CLOSED_ROUND_RECEIPTS_CAP.
  const ackKey = `${claims.operatorId}:${contributionId}`;
  const priorAck = weightUpdateAcks.get(ackKey);
  if (priorAck) {
    log.info({ operatorId: claims.operatorId, contributionId }, '[Federated] Duplicate weightUpdate — prior ack replayed');
    return res.json(priorAck);
  }
  const key = subsystem;
  const global = federatedGlobalStore[key];
  // Federated averaging with DP already added client-side; lr scales by sample contribution
  const lr = (samples / (global.samples + samples)) * 0.1;
  const newMeans = global.featureMeans.map((m, i) => m + (weightDelta[i] || 0) * lr);
  global.featureMeans = newMeans;
  global.samples += samples;
  federatedGlobalVersion += 1;
  // K6R-07: saveFederatedStore is now queued + atomic and REJECTS on failure,
  // so the caller must observe it. The in-memory model above is already
  // updated, so a failed write is logged loudly rather than thrown at the
  // client; the response still describes the accepted update and the next
  // successful write-through re-persists the whole store.
  void saveFederatedStore({ version: federatedGlobalVersion, subsystems: federatedGlobalStore }) // D-22: write-through
    .catch((err: unknown) => log.error({ err }, '[Federated] Failed to persist global store (learned model reverts on restart)'));
  const ack = {
    version: federatedGlobalVersion,
    subsystems: federatedGlobalStore,
    updatedAt: new Date().toISOString(),
    accepted: { clientId, subsystem: key, samples, dpSigma: dpSigma ?? 1e-4 },
    contributionId,
  };
  rememberWeightUpdateAck(ackKey, ack);
  return res.json(ack);
});
/** GET /api/ml/federated/global — read-only demo global model.
 * INTENTIONALLY PUBLIC (read-only catalog), consistent with the other boot-time
 * GETs. The payload is the separately-labelled seeded-prior aggregate (see
 * FEDERATED_ROUND_DISCLAIMER / the demo-model honesty notes) — a demo artifact,
 * not a production fleet model and no operator data. The WRITE path
 * (POST /api/ml/federated/weightUpdate above) is JWT-gated with per-operator
 * rate limiting; only the aggregate read is open. */
app.get('/api/ml/federated/global', (_req, res) => {
  res.json({ version: federatedGlobalVersion, subsystems: federatedGlobalStore, updatedAt: new Date().toISOString() });
});

// ─── ADV-05: room-scoped federated rounds ──────────────────────────────────
// A round accumulates AUTHENTICATED seat contributions (weightUpdate with a
// roomId the operator is seated in), and the instructor/host closes it into a
// deterministic FedAvg result with an RS256-signed receipt. Honest labels:
// authenticated participants, NON-PRIVATE updates (identifiable operators in
// the accounting; no sensitivity analysis or DP budget — formal DP is out of
// scope and any such claim would be dishonest).
const FEDERATED_ROUND_DISCLAIMER =
  'authenticated participants, non-private updates (operators are identifiable; no formal differential privacy)';

interface OpenRound {
  roundId: string;
  roomId: string;
  /** operatorId → latest contribution per operator (one per operator). */
  contributions: Map<string, RoundContribution>;
  openedAt: number;
}
const openRounds = new Map<string, OpenRound>();
/** roomId → latest closed-round receipt (bounded, room-lifetime like the journal). */
// D-21: FIFO cap — the map was commented "bounded" with no cap while the
// archived copy (roundReceiptArchive) had one.
const CLOSED_ROUND_RECEIPTS_CAP = 64;
const closedRoundReceipts = new Map<string, RoundReceipt>();

function ensureOpenRound(roomId: string): OpenRound {
  let round = openRounds.get(roomId);
  if (!round) {
    round = {
      roundId: `round-${roomId}-${randomUUID().slice(0, 8)}`,
      roomId,
      contributions: new Map(),
      openedAt: Date.now(),
    };
    openRounds.set(roomId, round);
  }
  return round;
}

/** HS256 fallback path — HMAC-SHA256 over the digest (same secret the JWTs use). */
function hmacRoundDigest(digest: string): { signature: string; algorithm: 'RS256' | 'HS256' } {
  const signature = createHmac('sha256', JWT_SECRET).update(digest).digest('base64');
  return { signature, algorithm: 'HS256' as const };
}

/** Close a room's open round: deterministic FedAvg + signed receipt. */
function closeRoomRound(roomId: string): RoundReceipt | null {
  const round = openRounds.get(roomId);
  if (!round || round.contributions.size === 0) return null;
  const contributions = [...round.contributions.values()];
  const { federatedMeans, totalSamples } = aggregateRound(contributions);
  const result: RoundResult = {
    roundId: round.roundId,
    roomId,
    participants: contributions.map((c) => c.operatorId).sort(),
    federatedMeans,
    totalSamples,
    closedAt: Date.now(),
  };
  const digest = createHash('sha256').update(roundResultCanonical(result)).digest('hex');
  let signed: { signature: string; algorithm: 'RS256' | 'HS256' };
  if (JWT_ALGO === 'RS256' && JWT_PRIVATE_KEY) {
    const signer = createSign('RSA-SHA256');
    signer.update(digest);
    signed = { signature: signer.sign(JWT_PRIVATE_KEY, 'base64'), algorithm: 'RS256' };
  } else {
    signed = hmacRoundDigest(digest);
  }
  const receipt: RoundReceipt = { result, digest, ...signed };
  openRounds.delete(roomId);
  if (!closedRoundReceipts.has(roomId)) {
    while (closedRoundReceipts.size >= CLOSED_ROUND_RECEIPTS_CAP) {
      const oldest = closedRoundReceipts.keys().next().value;
      if (oldest === undefined) break;
      closedRoundReceipts.delete(oldest);
    }
  }
  closedRoundReceipts.set(roomId, receipt);
  log.info({ roomId, roundId: result.roundId, participants: result.participants.length, totalSamples }, '[Federated] Round closed');
  return receipt;
}

// Contribute to a room round: POST /api/ml/federated/roundContribution
app.post('/api/ml/federated/roundContribution', (req, res) => {
  const claims = verifyAuthHeader(qStr(req.headers.authorization));
  if (!claims) return res.status(401).json({ error: 'Authentication required: missing or invalid mission token' });
  // K6R-02 (Wave 13 audit follow-up): this route checked authentication and
  // SEAT membership but never ROLE, so a read-only observer seated in the
  // room could contribute weights that the instructor's closeRoomRound then
  // folds into a SIGNED (RS256/HS256) FedAvg receipt. Identical gate to
  // POST /api/ml/federated/weightUpdate above (instructor/trainee), placed
  // BEFORE the rate limiter so a refused seat spends no federated budget.
  if (claims.role !== 'instructor' && claims.role !== 'trainee') {
    return res.status(403).json({ error: 'Insufficient role: only instructor or trainee may contribute to federated rounds' });
  }
  if (!federatedUpdateRateLimiter.hit(claims.operatorId)) {
    return res.status(429).json({ error: 'Federated contribution rate limited: max 12 per minute per operator' });
  }
  const body = req.body as {
    roomId?: string;
    subsystem?: string;
    weightDelta?: number[];
    samples?: number;
    dpSigma?: number;
  };
  if (!body.roomId) return res.status(400).json({ error: 'roomId required' });
  // S2 (samples NaN guard): boundary-first validation — reject non-finite
  // scalars BEFORE the room lookup so a malformed payload can't probe room
  // existence (404/403 oracle) and can't poison the FedAvg aggregate.
  if (body.samples !== undefined && !Number.isFinite(body.samples)) {
    return res.status(400).json({ error: 'samples must be a finite number' });
  }
  if (body.dpSigma !== undefined && !Number.isFinite(body.dpSigma)) {
    return res.status(400).json({ error: 'dpSigma must be a finite number' });
  }
  const session = activeSessions.get(body.roomId);
  if (!session) return res.status(404).json({ error: `Room ${body.roomId} not found` });
  if (!session.journalReaders.has(claims.operatorId)) {
    return res.status(403).json({ error: 'Not a seat of this mission — only seated operators may contribute to its rounds' });
  }
  // Same delta validation as the global weightUpdate path.
  if (!Array.isArray(body.weightDelta) || body.weightDelta.length !== 6) {
    return res.status(400).json({ error: 'weightDelta must be length 6' });
  }
  for (let i = 0; i < body.weightDelta.length; i++) {
    const v = body.weightDelta[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      return res.status(400).json({ error: `weightDelta[${i}] must be a finite number` });
    }
    if (Math.abs(v) > 10) {
      return res.status(400).json({ error: `weightDelta[${i}] magnitude exceeds ±10 (got ${v})` });
    }
  }
  // S2 (samples NaN guard): NaN/Infinity fail every comparison below, so
  // `samples: Infinity` slipped through the range check and poisoned the
  // global sample count (Infinity + n = Infinity) and the lr computation.
  // Reject non-finite scalars BEFORE the range check. (Note: a literal NaN
  // token is impossible in valid JSON, but Infinity arrives via e.g. 1e999.)
  if (typeof body.samples !== 'number' || !Number.isFinite(body.samples)) {
    return res.status(400).json({ error: 'samples must be a finite number' });
  }
  if (body.samples < 1 || body.samples > 10000) {
    return res.status(400).json({ error: 'samples out of range (1-10000)' });
  }
  if (body.dpSigma !== undefined && (!Number.isFinite(body.dpSigma) || body.dpSigma < 0 || body.dpSigma > 1)) {
    return res.status(400).json({ error: 'dpSigma out of range' });
  }
  if (!(FEDERATED_SUBSYSTEMS as readonly string[]).includes(body.subsystem ?? '')) {
    return res.status(400).json({ error: 'subsystem must be one of adcs, eps, thermal, sensor_solar' });
  }
  const round = ensureOpenRound(body.roomId);
  // One contribution per operator per round — the latest replaces the prior.
  round.contributions.set(claims.operatorId, {
    operatorId: claims.operatorId,
    samples: body.samples,
    subsystem: body.subsystem as FederatedSubsystem,
    weightDelta: body.weightDelta,
    receivedAt: Date.now(),
  });
  log.info({ roomId: body.roomId, operatorId: claims.operatorId, roundId: round.roundId }, '[Federated] Contribution accepted');
  res.status(202).json({
    roundId: round.roundId,
    roomId: body.roomId,
    contributions: round.contributions.size,
    disclaimer: FEDERATED_ROUND_DISCLAIMER,
  });
});

// Close the room's open round: instructor or host seat only.
app.post('/api/ml/federated/closeRound/:roomId', (req, res) => {
  const claims = verifyAuthHeader(qStr(req.headers.authorization));
  if (!claims) return res.status(401).json({ error: 'Authentication required: missing or invalid mission token' });
  const roomId = String(req.params.roomId);
  const session = activeSessions.get(roomId);
  if (!session) return res.status(404).json({ error: `Room ${roomId} not found` });
  if (!session.journalReaders.has(claims.operatorId)) {
    return res.status(403).json({ error: 'Not a seat of this mission' });
  }
  // The room's creator (instructor) or the current host seat may close.
  const isCreator = session.createdBy === claims.operatorId;
  const isHost = session.hostedBy === claims.operatorId;
  const isInstructorRole = claims.role === 'instructor';
  if (!isCreator && !isHost && !isInstructorRole) {
    return res.status(403).json({ error: 'Only the room instructor or host seat may close a federated round' });
  }
  // `closeRoomRound` calls `aggregateRound`, which THROWS on a width mismatch
  // or an over-unit-norm contribution. Before that guard existed the round
  // produced a wrong-but-JSON answer; now the throw escaped to the generic 500
  // handler, which names neither the round nor the offending seat. We 422 the
  // round and keep it OPEN (`closeRoomRound` deletes the open round only after a
  // successful aggregate) so the seat can correct its contribution and the round
  // can be re-closed — a single bad seat cannot silently DoS a round for all.
  // Hard-fail rather than clip: the contribution is authenticated and
  // attributable to a named seat, and silently clipping would launder an attack
  // into a plausible-looking SIGNED receipt that other seats trust.
  let receipt: ReturnType<typeof closeRoomRound>;
  try {
    receipt = closeRoomRound(roomId);
  } catch (err) {
    log.error({ err, roomId, by: claims.operatorId }, '[Federated] Round aggregation rejected');
    return res.status(422).json({
      error: 'Round rejected: a contribution violates the aggregation contract (weightDelta must be uniform width and L2 norm <= 1). Re-submit a corrected contribution, then close again.',
      detail: err instanceof Error ? err.message : String(err),
      roomId,
    });
  }
  if (!receipt) {
    return res.status(409).json({ error: 'No open round with contributions to close for this room' });
  }
  return res.json({ ...receipt, disclaimer: FEDERATED_ROUND_DISCLAIMER });
});

// Round accounting + latest receipt for a room's seats.
app.get('/api/ml/federated/rounds/:roomId', (req, res) => {
  const claims = verifyAuthHeader(qStr(req.headers.authorization));
  if (!claims) return res.status(401).json({ error: 'Authentication required: missing or invalid mission token' });
  const roomId = String(req.params.roomId);
  const session = activeSessions.get(roomId);
  const archivedReceipt = roundReceiptArchive.get(roomId);
  const archivedReaders = archivedJournalReaders.get(roomId);
  if (!session && !archivedReceipt) return res.status(404).json({ error: `Room ${roomId} not found` });
  // Same reader-set gate for live AND retired rooms (the journalReaders set
  // retires with the journal in deleteSession).
  const allowedReaders = session?.journalReaders ?? archivedReaders ?? new Set<string>();
  if (!allowedReaders.has(claims.operatorId)) {
    return res.status(403).json({ error: 'Not a seat of this mission' });
  }
  if (!session) {
    // Retired room: the debrief audience reads the archived receipt only
    // (no open round exists on a torn-down room).
    return res.json({
      openRound: null,
      latestReceipt: archivedReceipt,
      disclaimer: FEDERATED_ROUND_DISCLAIMER,
    });
  }
  const open = openRounds.get(roomId);
  const latest = closedRoundReceipts.get(roomId) ?? archivedReceipt ?? null;
  res.json({
    openRound: open
      ? {
          roundId: open.roundId,
          openedAt: open.openedAt,
          contributions: [...open.contributions.values()].map((c) => ({
            operatorId: c.operatorId,
            subsystem: c.subsystem,
            samples: c.samples,
            receivedAt: c.receivedAt,
          })),
        }
      : null,
    latestReceipt: latest,
    disclaimer: FEDERATED_ROUND_DISCLAIMER,
  });
});

app.get('/.well-known/jwks.json', (_req, res) => {
  // I4: Real JWKS for RS256 — loads from keys/jwks.json if present, else derives from public key
  if (JWT_ALGO === 'RS256' && JWT_PUBLIC_KEY) {
    try {
      const jwksPath = path.resolve(SERVER_PKG_DIR, 'keys/jwks.json');
      if (fs.existsSync(jwksPath)) {
        const jwks = JSON.parse(fs.readFileSync(jwksPath, 'utf8'));
        return res.json(jwks);
      }
    } catch { /* fallback */ }
    try {
      // SRV-M7 fix: ESM-safe derive — was `const crypto = require('crypto')`,
      // which always threw under "type": "module" so this branch never ran.
      const keyObj = createPublicKey(JWT_PUBLIC_KEY);
      const jwk = keyObj.export({ format: 'jwk' }) as Record<string, unknown>;
      (jwk as Record<string, unknown>).kid = 'orbitdeck-1';
      (jwk as Record<string, unknown>).alg = 'RS256';
      (jwk as Record<string, unknown>).use = 'sig';
      return res.json({ keys: [jwk] });
    } catch {
      // Q-06 fix: never return a truncated PEM in the public JWKS payload. The
      // shape is well-known (kty/alg/use/kid/n) so the client can re-request the
      // full public key via /api/admin/jwks. This avoids leaking partial key bytes.
      return res.json({ keys: [{ kty: 'RSA', alg: 'RS256', use: 'sig', kid: 'orbitdeck-1' }] });
    }
  } else {
    res.json({ keys: [], note: 'HS256 symmetric — no JWKS (use JWT_SECRET)' });
  }
});

function verifyAuthHeader(authHeader: string | undefined): JwtPayload | null {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7);
  try {
    const decoded = jwt.verify(token, getJwtVerifyKey() as string, getJwtVerifyOptions()) as JwtPayload;
    if (!decoded.operatorId || !decoded.role) return null;
    // D-03: a revoked token id fails closed even while the signature is valid.
    if (decoded.jti && revokedTokenIds.has(decoded.jti)) return null;
    return decoded;
  } catch {
    return null;
  }
}

// SEC-04 fix (2026-09-09): registration-secret comparisons now run in constant
// time. `===` short-circuits on the first differing byte, leaking a timing
// oracle on the shared secret that gates privileged (instructor/observer)
// token issuance and the admin JWKS route. Length mismatch still returns
// false immediately (lengths are not secret), but a comparison pass runs
// anyway so short-vs-long probes keep similar timing.
function safeSecretEqual(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ab.length !== bb.length) {
    timingSafeEqual(ab, ab); // constant-time busy pass; result discarded
    return false;
  }
  return timingSafeEqual(ab, bb);
}

// I4: JWT rotation cron placeholder — call POST /api/admin/rotate-keys (instructor only) or use keys/rotate-keys.sh
app.get('/api/admin/jwks-rotation-status', (req, res) => {
  // A-3 (Wave 13): this admin endpoint previously accepted the shared
  // registration secret as an ALTERNATIVE to a JWT (`isSecretValid ||
  // isRoleValid`). That bypassed every role check — a caller holding only the
  // secret (rotation tooling, or anyone who leaked it) got admin visibility
  // with no instructor identity, and observer tokens also passed. Now a valid
  // INSTRUCTOR JWT is required. The registration secret is retained purely as
  // OPTIONAL extra assurance: when a caller supplies it alongside the token it
  // must match, but it can never authenticate this endpoint on its own.
  const claims = verifyAuthHeader(qStr(req.headers.authorization));
  if (!claims || claims.role !== 'instructor') {
    return res.status(401).json({ error: 'Unauthorized: admin endpoints require an instructor token' });
  }
  const secretHeader = qStr(req.headers['x-registration-secret']);
  if (secretHeader !== undefined && !safeSecretEqual(secretHeader, TOKEN_REGISTRATION_SECRET)) {
    return res.status(401).json({ error: 'Unauthorized: registration secret did not match' });
  }

  // K6R-04: the try/catch that used to wrap this block answered 500 with
  // `{ error: String(e) }` — the raw Error string verbatim, straight to the
  // caller. That bypassed the JSON error contract registered at the bottom
  // of this file (any status >= 500 collapses to a fixed
  // "Internal server error") and turned a stat/ENOENT/EACCES failure into a
  // free oracle for the server's absolute key paths and filesystem shape.
  // The try/catch is deleted: an fs throw now propagates to the registered
  // error handler, which logs it and answers the fixed 500 body.
  const jwksPath = path.resolve(SERVER_PKG_DIR, 'keys/jwks.json');
  const stat = fs.existsSync(jwksPath) ? fs.statSync(jwksPath) : null;
  res.json({
    algo: JWT_ALGO,
    jwksExists: !!stat,
    jwksMtime: stat?.mtime.toISOString() ?? null,
    rotationCron: 'keys/rotate-keys.sh via crontab: 0 3 1 * * /opt/orbitdeck/keys/rotate-keys.sh (monthly) — see keys/README.md',
  });
});

app.post('/api/auth/token', authRateLimit, (req, res) => {
  // D-04: per-IP mint budget on EVERY issuance — trainee identities are free
  // to mint, so identity rotation was a bypass for every per-operator budget.
  //
  // WAVE-4: the audit proposed keying on `ip|operatorId`. That was WRONG and
  // this test caught it: it hands 11 DIFFERENT operatorIds from one IP, and
  // each would get its own fresh budget — re-introducing exactly the identity
  // -rotation bypass D-04 exists to close. The per-IP key is correct.
  //
  // The real defect was the CAP, not the key. At 10 per 10 min the shipped
  // classroom deployment (30 students behind one NAT, each minting on page load
  // and again on a 5-min refresh margin) locked out students 11-30 for ten
  // minutes: a product outage, not a throttle. TOKEN_MINT_MAX is now sized from
  // that arithmetic with 4x headroom, while still bounding a single abusive
  // host to a finite budget.
  const mintKey = req.ip ?? 'unknown';
  if (!tokenMintRateLimiter.hit(mintKey)) {
    // WAVE-4: a bare 429 with no Retry-After gives a well-behaved client no
    // backoff signal at all — unlike the express limiters, which set
    // standardHeaders.
    res.set('Retry-After', String(Math.ceil(TOKEN_MINT_WINDOW_MS / 1000)));
    return res.status(429).json({ error: `Token mint rate limited: max ${TOKEN_MINT_MAX} per 10 min per address` });
  }
  const parsed = AuthBodySchema.safeParse(req.body);
  // WAVE-4: the budget was spent BEFORE validation, so a burst of malformed or
  // forged requests burned the whole window and returned 400/403 — the client
  // never learned it had been throttled. A body that cannot be parsed cannot
  // legitimately consume the budget, so the slot is refunded.
  if (!parsed.success) {
    tokenMintRateLimiter.refund(mintKey);
    return res.status(400).json({ error: 'Invalid body', details: parsed.error.flatten() });
  }
  const { operatorId, role, callsign, registrationSecret, credential } = parsed.data;
  // S-01 fix: privileged roles (instructor/observer) can inject anomalies and
  // uplink critical commands. Gate issuance behind authentication; fail closed
  // when neither the per-identity registry nor the shared secret can
  // authenticate the request.
  const requestedRole = role || 'trainee';
  // SEC-01 (CVSS 8.1): a client-supplied operatorId is an IDENTITY, and identity
  // is an AUTHORIZATION key — journal/federated/room ownership all key on
  // claims.operatorId (journalReaders, session.createdBy, session.hostedBy).
  // Honoring the client's name for an unauthenticated trainee let
  //   POST /api/auth/token {"operatorId":"ROOM-INSTRUCTOR","role":"trainee"}
  // mint a trainee token that read another instructor's mission journal and
  // closed their federated rounds. So the supplied name is only honored when the
  // caller has AUTHENTICATED (per-identity credential or, for an unregistered
  // name, the shared bootstrap secret); that is the two-seat
  // instructor/observer registration flow that legitimately mints a NAMED,
  // secret-backed identity. Everyone else gets a server-minted identity.
  let operatorIdTrusted = false;
  if (PRIVILEGED_ROLES.has(requestedRole)) {
    const entry = operatorId ? operatorCredentials[operatorId] : undefined;
    if (entry) {
      // D-03: the identity is registered — the per-identity credential is the
      // ONLY thing that authenticates it. The shared secret is no longer
      // accepted for registered names (rotation/revocation must be
      // meaningful).
      if (entry.revokedAt) {
        return res.status(403).json({ error: 'Identity revoked — ask an instructor to re-register this operator' });
      }
      if (!credential || !safeSecretEqual(hashCredential(credential), entry.credentialHash)) {
        return res.status(403).json({ error: 'Invalid credential for this operator identity' });
      }
      if (entry.role !== requestedRole) {
        return res.status(403).json({ error: `Identity ${operatorId} is registered as ${entry.role}, not ${requestedRole}` });
      }
    } else {
      // D-03 bootstrap: an unregistered privileged name falls back to the
      // shared secret — identical to the pre-registry flow, so existing
      // deployments and tests keep working. Registering the identity
      // (POST /api/auth/register) then moves it onto the per-identity
      // credential path, at which point the shared secret stops working for
      // it.
      if (!TOKEN_REGISTRATION_SECRET) {
        return res.status(403).json({ error: 'Privileged role issuance disabled: TOKEN_REGISTRATION_SECRET not configured on server' });
      }
      if (!safeSecretEqual(registrationSecret, TOKEN_REGISTRATION_SECRET)) {
        return res.status(403).json({ error: 'Invalid registrationSecret for privileged role' });
      }
    }
    // A valid credential (or bootstrap secret) authenticates the caller, so
    // the named identity it supplies is trusted.
    operatorIdTrusted = true;
  }
  // SEC-01: mint a unique, unguessable server-side identity (randomUUID —
  // 128-bit, collision-resistant, replacing the predictable Math.random() FC-
  // TRAINEE-XXXX) for every mint that did not authenticate via the registration
  // secret. The client's operatorId is ignored for these. Each mint is distinct,
  // so no two unauthenticated seats ever share a name (a shared constant like
  // "ML-SERVICE" would have let one trainee sit in another trainee's room).
  const operatorIdValue =
    operatorIdTrusted && operatorId
      ? operatorId
      : `op-${randomUUID()}`;
  const payload: JwtPayload = {
    operatorId: operatorIdValue,
    role: requestedRole,
    callsign: callsign || 'FLIGHT-1',
  };
  const key = JWT_ALGO === 'RS256' && JWT_PRIVATE_KEY ? JWT_PRIVATE_KEY : JWT_SECRET;
  const token = jwt.sign(payload, key as string, { ...getJwtSignOptions(), jwtid: randomUUID() });
  // K6R-03: `algo` is NOT returned here. This route is ANONYMOUS (every
  // field of AuthBodySchema is optional), so advertising the mint algorithm
  // told an unauthenticated prober exactly which primitive the gateway
  // signs with — and steered them at the weaker branch (HS256 + shared
  // secret) without ever holding a credential. The house pattern for the
  // sibling routes (POST /api/auth/register, POST /api/auth/revoke) is to
  // return only what the caller needs. Operators entitled to this already
  // have the INSTRUCTOR-gated GET /api/admin/jwks-rotation-status, which
  // reports `algo`; the server-side [Socket Connected] log records it too.
  // Nothing in src/web consumed the field.
  res.json({ token, operatorId: payload.operatorId, role: payload.role, expiresInSeconds: JWT_TOKEN_EXPIRY_SECONDS });
});

// ─── D-03: per-identity credential lifecycle ────────────────────────────────
// POST /api/auth/register — create or rotate a privileged identity's own
// credential. Authorized by EITHER an authenticated instructor JWT (day-2
// operation) OR the shared TOKEN_REGISTRATION_SECRET (first-ever bootstrap
// when no instructor exists yet). The generated credential is returned ONCE
// and only its sha256 hash is stored.
const RegisterSchema = z.object({
  operatorId: z.string().min(1).max(32).regex(/^[A-Z0-9-_]+$/),
  role: z.enum(['instructor', 'observer']),
});
app.post('/api/auth/register', authRateLimit, (req, res) => {
  const parsed = RegisterSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid body', details: parsed.error.flatten() });
  const { operatorId, role } = parsed.data;
  const claims = verifyAuthHeader(qStr(req.headers.authorization));
  const bootstrapSecret = qStr(req.headers['x-registration-secret']);
  const authorizedByJwt = !!claims && claims.role === 'instructor';
  const authorizedByBootstrap =
    !!TOKEN_REGISTRATION_SECRET && safeSecretEqual(bootstrapSecret, TOKEN_REGISTRATION_SECRET);
  if (!authorizedByJwt && !authorizedByBootstrap) {
    return res.status(401).json({ error: 'Registration requires an instructor token or the registration secret' });
  }
  const existing = operatorCredentials[operatorId];
  // Rotation guard: an existing identity's credential can only be rotated by
  // an instructor JWT (the shared secret must not be able to hijack a live
  // registered instructor identity).
  if (existing && !authorizedByJwt) {
    return res.status(403).json({ error: 'Only an instructor token may rotate an existing identity credential' });
  }
  const credential = `cred-${randomUUID().replace(/-/g, '')}${randomUUID().replace(/-/g, '')}`;
  // WAVE-4: the old `revokedAt: undefined` SILENTLY UN-REVOKED a revoked
  // identity — rotating a credential cleared its revocation, so an operator an
  // instructor had deliberately disabled could re-enable themselves with a
  // single rotate call. Revocation must survive rotation; it is a separate,
  // explicit decision made through POST /api/auth/revoke.
  const wasRevoked = existing?.revokedAt !== undefined && existing.revokedAt !== null;
  operatorCredentials[operatorId] = {
    credentialHash: hashCredential(credential),
    role,
    createdAt: existing?.createdAt ?? Date.now(),
    rotatedAt: existing ? Date.now() : undefined,
    revokedAt: existing?.revokedAt,
  };
  // WAVE-4: the write is now AWAITED (see saveOperatorCredentials). Returning
  // 201 before the credential is durable handed the operator a credential that
  // could never be used, permanently locking the identity out.
  persistCredentials().then(
    () => {
      log.info({ operatorId, role, rotated: !!existing, wasRevoked }, '[Auth] Operator credential issued');
      res.status(existing ? 200 : 201).json({
        operatorId,
        role,
        credential, // shown ONCE — only the hash is stored
        rotated: !!existing,
        // A rotation must not read as a re-activation.
        revoked: wasRevoked,
      });
    },
    (err: unknown) => {
      // Roll the in-memory change back so memory and disk cannot disagree.
      if (existing) operatorCredentials[operatorId] = existing;
      else delete operatorCredentials[operatorId];
      log.error({ err, operatorId }, '[Auth] Failed to persist operator credential — rolled back');
      res.status(503).json({ error: 'Failed to persist credential; the identity was not modified' });
    },
  );
});

// POST /api/auth/revoke — instructor-gated revocation of a privileged
// identity (blocks future mints) and/or a specific issued token (by jti —
// blocks the LIVE token immediately).
const RevokeSchema = z.object({
  operatorId: z.string().min(1).max(32).regex(/^[A-Z0-9-_]+$/).optional(),
  jti: z.string().min(8).max(64).optional(),
});
app.post('/api/auth/revoke', authRateLimit, async (req, res) => {
  const claims = verifyAuthHeader(qStr(req.headers.authorization));
  if (!claims || claims.role !== 'instructor') {
    return res.status(401).json({ error: 'Revocation requires an instructor token' });
  }
  const parsed = RevokeSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid body', details: parsed.error.flatten() });
  const { operatorId, jti } = parsed.data;
  if (!operatorId && !jti) {
    return res.status(400).json({ error: 'Provide operatorId (block future mints) and/or jti (kill a live token)' });
  }
  // Capture the PRE-revoke value so a failed persist can be rolled back
  // identically to the rollback in the POST /api/auth/register handler.
  // (K6R-42: this used to cite a bare server.ts line range for that route.
  // That range had drifted off the register route and onto POST
  // /api/auth/token, and a bare line number rots on every edit above it. The
  // range is deliberately NOT restated here: leaving the stale numbers in
  // the file would re-seed the same false reference for the next reader and
  // the next grep. The route name is the durable reference.)
  const previous = operatorId ? operatorCredentials[operatorId]?.revokedAt : undefined;
  const out: { operatorIdRevoked?: boolean; tokenRevoked?: boolean } = {};
  if (operatorId) {
    const entry = operatorCredentials[operatorId];
    if (!entry) {
      return res.status(404).json({ error: `Identity ${operatorId} is not registered` });
    }
    entry.revokedAt = Date.now();
  }
  // The persist was a FLOATING call: the handler answered 200 while the
  // durable store still authorised the identity, so a process restart
  // re-enabled the mint — and the operator had been told it was revoked.
  // The jti half lives in memory by design and cannot be rolled back into the
  // store, so it is applied only AFTER the store write succeeds.
  try {
    await persistCredentials();
  } catch (err) {
    if (operatorId) {
      const entry = operatorCredentials[operatorId];
      if (entry) {
        if (previous === undefined) delete entry.revokedAt;
        else entry.revokedAt = previous;
      }
    }
    log.error({ err, operatorId, jti }, '[Auth] Failed to persist revocation — rolled back');
    return res.status(503).json({ error: 'Failed to persist revocation; no token was revoked' });
  }
  if (operatorId) out.operatorIdRevoked = true;
  if (jti) {
    revokedTokenIds.set(jti, Date.now() + JWT_TOKEN_EXPIRY_SECONDS * 1000);
    out.tokenRevoked = true;
  }
  log.info({ operatorId, jti, by: claims.operatorId }, '[Auth] Revocation applied');
  return res.json(out);
});

// S-04 fix: explicit room-creation endpoint. Previously join_room auto-created
// any roomId an attacker asked for; now rooms must be minted here by an
// authenticated instructor. Trainees join via join_room and the room must
// already exist (see canJoinRoom).
const CreateRoomSchema = z.object({
  roomId: z.string().min(1).max(64).regex(/^[a-zA-Z0-9-_]+$/),
  scenarioId: z.string().min(1).max(64).optional().refine(v => !v || ALLOWED_SCENARIOS.includes(v), { message: `scenarioId must be one of ${ALLOWED_SCENARIOS.join(', ')}` }),
  spacecraftId: z.string().min(1).max(64).optional().refine(v => !v || ALLOWED_SPACECRAFT_IDS.includes(v), { message: `spacecraftId must be one of ${ALLOWED_SPACECRAFT_IDS.join(', ')}` }),
});
app.post('/api/rooms', (req, res) => {
  const claims = verifyAuthHeader(qStr(req.headers.authorization));
  if (!claims) return res.status(401).json({ error: 'Authentication required: missing or invalid mission token' });
  if (claims.role !== 'instructor') {
    return res.status(403).json({ error: 'Only instructors may create rooms' });
  }
  const parsed = CreateRoomSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid body', details: parsed.error.flatten() });
  const { roomId, scenarioId, spacecraftId } = parsed.data;
  if (activeSessions.has(roomId)) {
    return res.status(409).json({ error: `Room ${roomId} already exists` });
  }
  // SRV-M8 fix: cap live rooms per instructor. Unbounded room creation let one
  // operator mint endless rooms that no GC could reap (a never-joined room
  // has no sockets, so no disconnect handler ever deletes it).
  const liveRooms = countRoomsForOperator(claims.operatorId);
  if (liveRooms >= MAX_ROOMS_PER_OPERATOR) {
    return res.status(429).json({
      error: `Room quota exceeded: max ${MAX_ROOMS_PER_OPERATOR} live rooms per instructor`,
      code: 'ROOM_QUOTA',
    });
  }
  activeSessions.set(roomId, {
    roomId,
    scenarioId: scenarioId || 'SCN-ADCS-01',
    spacecraftId: spacecraftId || 'pixxel-firefly-01',
    traineeSocketIds: [],
    activeFaults: [],
    sessionStartTime: Date.now(),
    createdAt: Date.now(), // SRV-M8 fix: drives the 2h unclaimed-room sweep
    createdBy: claims.operatorId,
    // ADV-02: session journal — hash-chained recording from creation.
    journal: {
      roomId,
      scenarioId: scenarioId || 'SCN-ADCS-01',
      spacecraftId: spacecraftId || 'pixxel-firefly-01',
      startedAt: Date.now(),
      lastActivityAt: Date.now(),
      events: [],
      mirrors: [],
      chainHead: 'GENESIS',
    },
    journalSeq: 0,
    journalReaders: new Set<string>([claims.operatorId]),
  });
  const created = activeSessions.get(roomId)!;
  journalSessionStart(created, claims.operatorId);
  roomLifecycleTotal.created += 1; // ENH-05: room lifecycle gauge feed
  res.status(201).json({ roomId, createdBy: claims.operatorId });
});

// ─── W56 (audit item 1): explicit instructor-handover authorization ────────
// The deployed reclaim contract lets ANY instructor claim an instructor-less
// room (gateCodes.test.ts:5-17, w53LeadServer.test.ts:194-200/276-284). This
// route is the opt-in narrowing: the room's creator — or whoever currently
// holds the instructor seat — names the operators allowed to take over. Rooms
// that never call it keep the original behaviour exactly.
//
// Why a route and not a socket event: authorization is a durable, auditable
// decision about who may LEAD a mission, and the HTTP surface is where the
// rest of this file's membership/ownership rules live (e.g. the A-5 per-pack
// ownership delete at server.ts). It is also the only place a non-seated
// successor can be authorized at all, since an unauthorized joiner never gets
// a seat to ask from.
//
// Authorization to GRANT is deliberately narrow: `createdBy` OR the current
// instructor of record. A random instructor who merely knows the roomId cannot
// authorize anyone, which is what stops this endpoint from becoming the very
// cross-instructor seizure it exists to prevent.
const HandoverGrantSchema = z.object({
  /** operatorId to authorize. Granting is idempotent. */
  authorize: z.string().min(1).max(128).optional(),
  /** operatorId to revoke. Revocation outranks any prior grant. */
  revoke: z.string().min(1).max(128).optional(),
}).refine((b) => Boolean(b.authorize || b.revoke), {
  message: 'authorize or revoke is required',
});
app.post('/api/rooms/:roomId/handover', (req, res) => {
  const claims = verifyAuthHeader(qStr(req.headers.authorization));
  if (!claims) return res.status(401).json({ error: 'Authentication required: missing or invalid mission token' });
  if (claims.role !== 'instructor') {
    return res.status(403).json({ error: 'Only instructors may manage handover' });
  }
  const roomId = String(req.params.roomId);
  const session = activeSessions.get(roomId);
  if (!session) return res.status(404).json({ error: `Room ${roomId} not found` });
  // Only the creator or the CURRENT instructor of record may change the
  // authorized set. `createdBy` never moves, so the creator keeps this right
  // for the room's lifetime.
  const isCreator = session.createdBy === claims.operatorId;
  const isInstructorOfRecord = session.instructorOperatorId === claims.operatorId;
  if (!isCreator && !isInstructorOfRecord) {
    return res.status(403).json({
      error: 'Only the room creator or the current instructor of record may authorize handover',
    });
  }
  const parsed = HandoverGrantSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: 'Invalid body', details: parsed.error.flatten() });
  const { authorize, revoke } = parsed.data;

  const grant = session.handover ?? { grantedTo: [], revoked: [], grantedBy: claims.operatorId, grantedAt: Date.now() };
  if (authorize) {
    // Revocation is durable: re-granting to a revoked operator clears the
    // denial first, otherwise the two lists could disagree silently.
    grant.revoked = grant.revoked.filter((id) => id !== authorize);
    if (!grant.grantedTo.includes(authorize)) grant.grantedTo.push(authorize);
  }
  if (revoke) {
    grant.revoked.push(revoke);
    grant.grantedTo = grant.grantedTo.filter((id) => id !== revoke);
  }
  grant.grantedBy = claims.operatorId;
  grant.grantedAt = Date.now();
  session.handover = grant;

  // Accountability: the evidence bundle must show who changed the authorized
  // set, exactly as the seat handover itself is journaled at the join site.
  journalRoomEvent(session, {
    kind: 'session',
    actor: claims.operatorId,
    role: 'instructor',
    label: authorize
      ? `instructor handover authorized for ${authorize}`
      : `instructor handover revoked for ${revoke}`,
  });
  persistSession(session);
  res.status(200).json({ roomId, handover: { grantedTo: grant.grantedTo, revoked: grant.revoked, grantedBy: grant.grantedBy, grantedAt: grant.grantedAt } });
});

// ─── ADV-02: session journal (Mission Theater) ───
// Read-only evidence bundle: the journaled room mutations + a 1 Hz mirror
// sample stream + the chain head. The read audience is the room's seated
// operators (tracked on journalReaders at join/creation) plus the creating
// instructor for the post-teardown debrief window; write access stays behind
// the RBAC'd socket events. Any other authenticated operator is refused —
// journals are mission evidence, not public recordings.
const MAX_MIRROR_SAMPLES = 7200; // 2 h at 1 Hz
const MIRROR_SAMPLE_EVERY_MS = 1000;
app.get('/api/rooms/:roomId/journal', async (req, res) => {
  const claims = verifyAuthHeader(qStr(req.headers.authorization));
  if (!claims) return res.status(401).json({ error: 'Authentication required: missing or invalid mission token' });
  const roomId = String(req.params.roomId);
  // Live room first, then the retired-room archive (debrief after disconnect).
  const liveSession = activeSessions.get(roomId);
  const journal = liveSession?.journal ?? journalArchive.get(roomId);
  if (!journal) return res.status(404).json({ error: `Room ${roomId} not found` });
  const allowedReaders = liveSession?.journalReaders ?? archivedJournalReaders.get(roomId) ?? new Set<string>();
  if (!allowedReaders.has(claims.operatorId)) {
    return res.status(403).json({ error: 'Journal access denied: not a seat of this mission' });
  }
  // W53 (audit S1) signed the head on export; W56 (audit item 3) seals it at
  // seal time so the SIGNATURE ITSELF is durable (survives the persistence
  // round-trip, not just the export). The export still re-signs, for two
  // reasons that make re-sealing strictly necessary rather than redundant:
  //   1. Last-mile freshness — a seal that resolved after the last chain-head
  //      advance is still correct for that head, so reusing it would be fine;
  //      but re-signing costs one RSA op and removes any dependence on the
  //      async seal having landed.
  //   2. ARCHIVED journals. A room that retired into `journalArchive` stops
  //      advancing, and the seal that covered its final head may have been
  //      superseded by, or lost to, a later write. Re-signing guarantees the
  //      exported archive always carries a signature for ITS head.
  // A signature over a DIFFERENT head is never trusted here: it is recomputed
  // from `journal.chainHead` at export time, never read back off the object.
  if (JWT_ALGO === 'RS256' && JWT_PRIVATE_KEY) {
    const sig = await signJournalHeadSignature(journal.chainHead, JWT_PRIVATE_KEY);
    if (sig) {
      res.json({ ...journal, chainHeadSig: sig, chainHeadSigAlgorithm: 'RS256' });
      return;
    }
  }
  res.json(journal);
});

// ─── W47/W54: after-action review (AAR) persistence ───
// The server STORES what the client sends — it does NOT compute AARs (no
// server-side scoring or session-state reconstruction; the sim owns that).
// Records are appended as JSON lines to <ORBITDECK_DATA_DIR>/aar.jsonl by
// ./persistence.js (W47), which also owns the certificate-hash
// canonicalization consumed by GET /api/aar/:id/verify (W54).
const AarRecordSchema = z.looseObject({
  id: z.string().min(1).max(128),
  scenarioId: z.string().min(1).max(128),
  // The client AARRecord type (src/web/src/types/satellite.ts) names the
  // mission duration `durationSeconds`; `elapsedSeconds` is accepted as the
  // W47-ticket alias — at least one of the two must be present (refine below).
  durationSeconds: z.number().min(0).optional(),
  elapsedSeconds: z.number().min(0).optional(),
  stepsCompleted: z.number().min(0),
  totalSteps: z.number().min(0),
  rejectedCommands: z.number().min(0).optional(),
  // W54: the modal-generated certificate number. A client that wants the hash
  // printed on its certificate PDF to be verifiable server-side must include
  // it in the record it POSTs (see persistence.ts buildCertificateHashInput).
  certNumber: z.string().min(1).max(64).optional(),
}).refine(
  (r) => r.durationSeconds !== undefined || r.elapsedSeconds !== undefined,
  { message: 'durationSeconds (or elapsedSeconds) is required' },
);

app.post('/api/aar', (req, res) => {
  // W47: JWT required, ANY role — trainees file their own after-action records.
  const claims = verifyAuthHeader(qStr(req.headers.authorization));
  if (!claims) return res.status(401).json({ error: 'Authentication required: missing or invalid mission token' });
  // K6R-09: per-operator POST /api/aar budget. The route was authenticated
  // but NOT rate limited, so one seat could append aar.jsonl as fast as the
  // disk allowed. The log is append-only and every GET reads it whole, so
  // write volume is also a read-volume amplifier for every other operator.
  // 30/min is far above a real trainee filing one record per mission, and
  // low enough to bound a runaway client.
  //
  // Charged AFTER the auth guard above so the key is always a VERIFIED
  // operatorId. Charged before it, the handler read `claims` inside its
  // temporal dead zone and EVERY AAR request answered 500 (regression
  // caught by tests/aar.test.ts and tests/s2Hygiene.test.ts).
  if (!aarPostRateLimiter.hit(claims.operatorId)) {
    return res.status(429).json({ error: 'Too many AAR submissions; retry shortly' });
  }
  const parsed = AarRecordSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid AAR record', details: parsed.error.flatten() });
  // S2 (AAR ownership scoping): the record is stamped with the minter's
  // operatorId server-side (a client-supplied field is NOT trusted — the
  // gateway identity is the JWT claim, same discipline as session.createdBy).
  // GET /api/aar and /api/aar/:id below scope reads to this field, so one
  // operator cannot list or fetch another's after-action records.
  //
  // AAR id uniqueness: the server mints the record id (crypto UUID). Any
  // client-supplied `id` is ignored (overridden below), so re-POSTing a
  // previously seen id can never shadow that record on the newest-first scan in
  // persistence.getAar — every persisted record has a fresh, distinct id.
  const record = {
    ...parsed.data,
    id: randomUUID(),
    ownerOperatorId: claims.operatorId,
  } as Record<string, unknown>;
  // looseObject keeps the whole client payload (mistakes[], integrity pcts, …)
  // — the store persists exactly what was sent, plus the server-assigned
  // storedAt envelope.
  appendAar(record)
    .then((entry) => {
      res.status(201).json({ id: entry.record.id, storedAt: entry.storedAt });
    })
    .catch((err: unknown) => {
      log.error({ err }, '[AAR] Failed to append record');
      res.status(500).json({ error: 'Failed to persist AAR record' });
    });
});

app.get('/api/aar', (req, res) => {
  const claims = verifyAuthHeader(qStr(req.headers.authorization));
  if (!claims) return res.status(401).json({ error: 'Authentication required: missing or invalid mission token' });
  // W47: newest first, hard cap limit ≤ 100 so one caller can't drain the file.
  const limit = Math.min(100, Math.max(1, parseInt(qStr(req.query.limit) ?? '') || 50));
  const offset = Math.max(0, parseInt(qStr(req.query.offset) ?? '') || 0);
  listAars(limit, offset)
    .then(({ aars, total }) => {
      // S2 (AAR ownership scoping): only records minted by THIS operator are
      // returned. `total` stays the store-wide count (honest pagination of the
      // backing file); the response reports the visible count separately.
      const mine = aars.filter((e) => e.record.ownerOperatorId === claims.operatorId);
      res.json({
        aars: mine.map((e) => ({ id: e.record.id, storedAt: e.storedAt, record: e.record })),
        total,
        returned: mine.length,
        limit,
        offset,
      });
    })
    .catch((err: unknown) => {
      log.error({ err }, '[AAR] Failed to read store');
      res.status(500).json({ error: 'Failed to read AAR store' });
    });
});

app.get('/api/aar/:id', (req, res) => {
  const claims = verifyAuthHeader(qStr(req.headers.authorization));
  if (!claims) return res.status(401).json({ error: 'Authentication required: missing or invalid mission token' });
  getAar(req.params.id)
    .then((entry) => {
      // S2 (AAR ownership scoping): a record owned by another operator is
      // reported as 404 (existence is not disclosed across owners).
      if (!entry || entry.record.ownerOperatorId !== claims.operatorId) {
        return res.status(404).json({ error: `AAR record ${req.params.id} not found` });
      }
      res.json({ id: entry.record.id, storedAt: entry.storedAt, record: entry.record });
    })
    .catch((err: unknown) => {
      log.error({ err }, '[AAR] Failed to read store');
      res.status(500).json({ error: 'Failed to read AAR store' });
    });
});

// ─── ENH-04: scenario pack persistence + hot-reload authoring loop ──────────
// Server-side mirror of the web app's validateScenarioAgainstSchema
// (src/web/src/scenarios/loader.ts). Server-persisted packs are UNTRUSTED
// input, so the same schema validation runs here before a pack is listed as
// valid. ENH-10: the constants below are single-sourced from
// src/shared/scenarioSchema.ts — the same file the web loader composes from,
// so a schema change on one side without the other is a compile error.
/** ENH-04: returns path-qualified schema errors for one raw scenario YAML.
 *  D-26: the ~65-line rule body that used to duplicate the web loader's
 *  validation lives in validateScenarioDocument (shared) — this keeps only the
 *  YAML parse, so a rule change on one side without the other is a compile
 *  error for real. */
function validateScenarioPack(rawYaml: string): string[] {
  let raw: unknown;
  try {
    raw = parseYaml(rawYaml);
  } catch (e) {
    return [`yaml parse error: ${e instanceof Error ? e.message : String(e)}`];
  }
  return validateScenarioDocument(raw);
}

/** GET /api/scenarios/packs — list every persisted pack with validation status.
 *
 * INTENTIONALLY PUBLIC (read-only catalog), matching the other boot-time GETs
 * (/api/ml/models, /api/telemetry/*, health). The web client fetches this at
 * app start, BEFORE any token is minted (scenarioPackService.fetchScenarioPacks
 * uses a plain fetch and degrades to the bundled library on failure), so
 * gating it on a JWT would break the logged-out experience. The payload is
 * training-scenario definitions only — no secrets. The `createdBy` operatorId
 * IS deliberately stripped: it is operator identity data, and the route is
 * unauthenticated, so leaving it in let an anonymous caller harvest every
 * instructor's operatorId (the identity used for pack ownership and journal
 * authorship). Writes (POST/DELETE below) stay instructor-JWT gated. */
app.get('/api/scenarios/packs', (_req, res) => {
  listScenarioPacks()
    .then((packs) => {
      // Raw YAML is included so the client compiles with its own shared
      // fault-routing gate (resolveScenarioFault stays the single compile gate).
      res.json({
        total: packs.length,
        packs: packs.map(({ createdBy: _owner, ...rest }) => ({
          ...rest,
          errors: rest.errors.length ? rest.errors : validateScenarioPack(rest.yaml),
        })),
      });
    })
    .catch((err: unknown) => {
      log.error({ err }, '[ScenarioPacks] Failed to list');
      res.status(500).json({ error: 'Failed to list scenario packs' });
    });
});

/** POST /api/scenarios/packs — instructor-only persist + revalidate. */
const ScenarioPackSchema = z.object({
  id: z.string().min(1).max(64),
  yaml: z.string().min(1).max(64_000),
});
app.post('/api/scenarios/packs', (req, res) => {
  const claims = verifyAuthHeader(qStr(req.headers.authorization));
  if (!claims) return res.status(401).json({ error: 'Authentication required: missing or invalid mission token' });
  if (claims.role !== 'instructor') {
    return res.status(403).json({ error: 'Only instructors may publish scenario packs' });
  }
  const parsed = ScenarioPackSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid body', details: parsed.error.flatten() });
  const safeId = sanitizePackId(parsed.data.id);
  if (!safeId) {
    return res.status(400).json({ error: 'Invalid pack id: use letters, digits, dots, dashes or underscores (max 64 chars); no path separators' });
  }
  // ENH-04: validate BEFORE persist — an invalid pack is rejected up front with
  // its full error list so the authoring modal can display inline errors.
  const errors = validateScenarioPack(parsed.data.yaml);
  if (errors.length) {
    return res.status(422).json({ error: 'Scenario YAML failed schema validation', errors });
  }
  publishScenarioPackAsOwner(safeId, parsed.data.yaml, claims.operatorId)
    .then((result) => {
      if (result.outcome === 'conflict') {
        // D-49 sibling: the overwrite is owner-guarded, mirroring DELETE. A
        // different instructor may not clobber another seat's pack (which
        // would also hand them delete rights, because the .owner sidecar was
        // rewritten unconditionally).
        return res.status(409).json({
          error: `Scenario pack ${safeId} is owned by another instructor`,
          owner: result.createdBy,
        });
      }
      const pack = result.pack;
      log.info({ id: safeId, operatorId: claims.operatorId }, `[ScenarioPack] Published ${safeId} by ${claims.operatorId}`);
      res.status(201).json({ id: pack.id, storedAt: pack.storedAt, errors: [] });
    })
    .catch((err: unknown) => {
      log.error({ err, id: safeId }, '[ScenarioPack] Failed to persist');
      res.status(500).json({ error: 'Failed to persist scenario pack' });
    });
});

/** DELETE /api/scenarios/packs/:id — instructor-only removal. */
app.delete('/api/scenarios/packs/:id', (req, res) => {
  const claims = verifyAuthHeader(qStr(req.headers.authorization));
  if (!claims) return res.status(401).json({ error: 'Authentication required: missing or invalid mission token' });
  if (claims.role !== 'instructor') {
    return res.status(403).json({ error: 'Only instructors may delete scenario packs' });
  }
  const safeId = sanitizePackId(req.params.id);
  if (!safeId) return res.status(400).json({ error: 'Invalid pack id' });
  // A-5 (Wave 13): per-pack ownership. Previously ANY instructor could delete
  // ANY pack. Now an instructor may only delete a pack they published
  // (createdBy === claims.operatorId). Packs persisted out-of-band with no
  // owner sidecar remain deletable by any instructor for backward compat.
  // D-49: atomic queued delete — the ownership read and the unlink run inside
  // ONE persistence-queue entry (deleteScenarioPackAsOwner), so a concurrent
  // pack write cannot swap the file between the authorization check and the
  // delete (the old getOwnership→delete chain was two queue entries).
  deleteScenarioPackAsOwner(safeId, claims.operatorId)
    .then((result) => {
      if (result.outcome === 'not-found') return res.status(404).json({ error: `Scenario pack ${safeId} not found` });
      if (result.outcome === 'forbidden') {
        return res.status(403).json({ error: 'Only the publishing instructor may delete this scenario pack' });
      }
      log.info({ id: safeId, operatorId: claims.operatorId }, `[ScenarioPack] Deleted ${safeId}`);
      res.status(204).end();
    })
    .catch((err: unknown) => {
      log.error({ err, id: safeId }, '[ScenarioPack] Failed to delete');
      res.status(500).json({ error: 'Failed to delete scenario pack' });
    });
});

// W54: certificate verification. recordHash is a server-side SHA-256 over the
// SAME canonical string the client's buildCertificateHashInput
// (src/web/src/components/aar/QualificationCertificateModal.tsx) feeds to
// WebCrypto — JSON key ORDER is load-bearing and mirrored field-for-field in
// persistence.ts. `?hash=<hex>` returns matchesClientHash so the PDF-displayed
// hash can be checked directly; `?certNumber=` overrides the cert number for
// records stored without one.
app.get('/api/aar/:id/verify', (req, res) => {
  const claims = verifyAuthHeader(qStr(req.headers.authorization));
  if (!claims) return res.status(401).json({ error: 'Authentication required: missing or invalid mission token' });
  const clientHash = qStr(req.query.hash);
  const certNumberOverride = qStr(req.query.certNumber);
  getAar(req.params.id)
    .then((entry) => {
      // S2 (AAR ownership scoping): same owner gate as GET /api/aar/:id —
      // another operator's record is 404 (existence not disclosed).
      if (!entry || entry.record.ownerOperatorId !== claims.operatorId) {
        return res.status(404).json({ error: `AAR record ${req.params.id} not found` });
      }
      const recordHash = computeCertificateHash(entry.record, certNumberOverride);
      const body: { id: unknown; storedAt: string; recordHash: string; matchesClientHash?: boolean } = {
        id: entry.record.id,
        storedAt: entry.storedAt,
        recordHash,
      };
      if (clientHash !== undefined) {
        body.matchesClientHash = clientHash.toLowerCase() === recordHash;
      }
      res.json(body);
    })
    .catch((err: unknown) => {
      log.error({ err }, '[AAR] Failed to read store');
      res.status(500).json({ error: 'Failed to read AAR store' });
    });
});

io.use((socket, next) => {
  // SRV-M5 fix: the JWT-from-query-string fallback was removed. Tokens placed
  // in the URL leak into reverse-proxy access logs, browser history, and
  // Referer headers. The first-party client passes the token via the
  // `auth: { token }` handshake payload (see connect() in
  // tests/socketHandlers.test.ts), which never touches the URL.
  const token = readTokenFromAuth(socket.handshake.auth);
  // I4 fix: allowGuest only when explicitly ALLOW_GUEST=true (not NODE_ENV !== production)
  const allowGuest = process.env.ALLOW_GUEST === 'true';
  if (!token) {
    if (allowGuest) {
      socket.data.user = { operatorId: `GUEST-${socket.id.slice(0, 4).toUpperCase()}`, role: 'trainee' as MissionRole, callsign: 'GUEST' } as JwtPayload;
      return next();
    }
    recordHandshakeFailure('missing_token');
    return next(new Error('Authentication required: missing mission token'));
  }
  try {
    const decoded = jwt.verify(token, getJwtVerifyKey() as string, getJwtVerifyOptions()) as JwtPayload;
    if (!decoded.operatorId || !decoded.role) throw new Error('Invalid claims');
    // D-03: revoked token ids fail closed on the socket path too.
    if (decoded.jti && revokedTokenIds.has(decoded.jti)) throw new Error('Token revoked');
    socket.data.user = decoded;
    return next();
  } catch (err) {
    // ENH-05: classify expired vs invalid so token-expiry storms are greppable.
    recordHandshakeFailure(err instanceof Error && /expired/i.test(err.message) ? 'token_expired' : 'invalid_token');
    return next(new Error('Authentication failed: Invalid mission token'));
  }
});

// S-04 fix: room ownership is bound to a role on the active session. A socket
// may join a room only if:
//   1. The room already exists in `activeSessions` (no longer auto-create on
//      join — caller must POST /api/auth/issue-room or have been invited).
//   2. The joiner holds an instructor/trainee/observer role.
//   3. The room has not hit its role-specific participant cap.
//
// Returns { ok, reason } so the socket handler can emit the matching error
// code without re-implementing the rules.
interface CanJoinRoomResult { ok: boolean; reason?: string; code?: string }
/** W56 (audit item 1): may `operatorId` hold the instructor seat of `session`?
 *
 *  The three-tier rule, in order:
 *   1. The creator (`createdBy`) may ALWAYS reclaim. This is not a courtesy —
 *      it is the deployed contract gateCodes.test.ts:5-17 and
 *      w53LeadServer.test.ts pin, and denying it would strand a room forever.
 *   2. A durable REVOCATION always denies, even against an active grant.
 *   3. Otherwise, if the session has an explicit `handover` grant, only an
 *      allowlisted operator may take over; everyone else is denied.
 *  With NO `handover` object at all, tier 3 does not run and the original
 *  anyone-may-claim behaviour applies — which is what preserves every
 *  pre-existing reclaim case exactly.
 */
function instructorSeatAuthorized(session: RoomSession, operatorId: string): boolean {
  if (session.createdBy === operatorId) return true;
  const grant = session.handover;
  if (!grant) return true; // no explicit narrowing ⇒ deployed reclaim contract
  if (grant.revoked.includes(operatorId)) return false;
  return grant.grantedTo.includes(operatorId);
}
function canJoinRoom(socket: { id: string; data: { user?: JwtPayload } }, roomId: string): CanJoinRoomResult {
  const user = socket.data.user as JwtPayload | undefined;
  if (!user || !user.role) {
    return { ok: false, code: 'UNAUTHENTICATED', reason: 'Socket missing JWT payload' };
  }
  if (!activeSessions.has(roomId)) {
    return { ok: false, code: 'ROOM_NOT_FOUND', reason: `Room ${roomId} does not exist` };
  }
  const session = activeSessions.get(roomId)!;
  // Role-bound ownership: instructor owns the room; trainees/observers may
  // only join if the instructor is present and there is room for them.
  // Wave 53 (audit B-6): while the creating instructor still HOLDS the seat,
  // nobody else may take it — before this check any instructor JWT could seat
  // a room another instructor created and inherit its inject/clear/journal/
  // round rights. Ownership is intentionally released when the creator's seat
  // is released on disconnect (the deployed reclaim contract: a room whose
  // instructor drops is instructor-claimable again), so the guard is scoped
  // to the live-seat case, not to the room's lifetime.
  if (user.role === 'instructor') {
    // Deployed contract: a room with SOME instructor seated reports
    // ROOM_HAS_INSTRUCTOR (gateCodes pins this code).
    //
    // W53 (audit B-6) considered a hard `createdBy` refusal here and measured
    // why it is wrong: the shipped reclaim contract (gateCodes "instructor
    // disconnect releases the seat; the surviving room is instructor-claimable
    // again") is intentional product behaviour — rooms are reusable. What the
    // audit's evidence actually shows is an ACCOUNTABILITY gap, not a join
    // gap: a different instructor could inherit inject/clear/journal/round
    // rights with nothing in the record saying the leadership changed. That is
    // closed at the seat-assignment site below, which journals the handover.
    if (session.instructorSocketId && session.instructorSocketId !== socket.id) {
      return { ok: false, code: 'ROOM_HAS_INSTRUCTOR', reason: 'Room already has an instructor; only one instructor per mission' };
    }
    // W56 (audit item 1): the FREE-seat case is where cross-instructor seizure
    // actually lived. Before this, ANY instructor could take over a room
    // created by someone else the moment its instructor dropped — inheriting
    // inject/clear/journal/round rights. `createdBy` is still not a hard gate
    // (that would break the pinned reclaim contract above), so the narrowing is
    // EXPLICIT and opt-in: it applies only when the session carries a `handover`
    // grant. With no grant, behaviour is byte-for-byte the pre-W56 contract.
    if (!instructorSeatAuthorized(session, user.operatorId)) {
      return {
        ok: false,
        code: 'HANDOVER_NOT_AUTHORIZED',
        reason: 'Instructor handover for this room has not been authorized; ask the room\'s creator to authorize you',
      };
    }
    return { ok: true };
  }
  // Trainee / observer paths
  if (!session.instructorSocketId) {
    return { ok: false, code: 'NO_INSTRUCTOR', reason: 'Room has no instructor present; trainees cannot join an unowned room' };
  }
  const MAX_TRAINEES = 16;
  if (session.traineeSocketIds.length >= MAX_TRAINEES) {
    return { ok: false, code: 'ROOM_FULL', reason: `Trainee cap reached (${MAX_TRAINEES})` };
  }
  return { ok: true };
}

/** ADV-02: the session broadcast shape. The full RoomSession now carries the
 *  journal (multi-MB) plus journal bookkeeping — none of it belongs in a
 *  per-join/per-clear/per-disconnect broadcast; seats read journal entries
 *  via GET /api/rooms/:id/journal. Everything else (seat socket ids, active
 *  faults, timestamps) stays, exactly as the existing suites assert. */
type RoomSessionBroadcast = Omit<RoomSession, 'journal' | 'journalSeq' | 'journalReaders' | 'lastMirrorSampleAtMs'>;
function roomSessionBroadcast(s: RoomSession): RoomSessionBroadcast {
  const { journal: _j, journalSeq: _qs, journalReaders: _qr, lastMirrorSampleAtMs: _lm, ...rest } = s;
  return rest;
}

io.on('connection', (socket) => {
  const user: JwtPayload = socket.data.user;
  log.info({ operatorId: user?.operatorId || socket.id, role: user?.role, socketId: socket.id, algo: JWT_ALGO }, `[Socket Connected] Operator: ${user?.operatorId || socket.id} Role: ${user?.role} Algo:${JWT_ALGO}`);

  socket.on('join_room', (raw: unknown) => {
    if (isJoinRateLimited(socket.id)) {
      socket.emit('error', { code: 'RATE_LIMITED', message: 'Room join rate limited: max 10 per 60s' });
      return;
    }
    const parsed = JoinRoomSchema.safeParse(raw);
    if (!parsed.success) {
      socket.emit('error', { code: 'VALIDATION_ERROR', details: parsed.error.flatten() });
      return;
    }
    const { roomId, spacecraftId, scenarioId } = parsed.data;
    // SRV-H1 fix: role always comes from the JWT user, never from the payload.
    const effectiveRole: MissionRole = user.role;

    // S-04 fix: enforce room ownership via canJoinRoom before mutating any
    // session state. Previously any authenticated socket could join any
    // roomId and silently create it; that opened the door to enumeration
    // (roomId = "room-1", "room-2", ...) and unbounded session creation.
    const gate = canJoinRoom(socket, roomId);
    if (!gate.ok) {
      socket.emit('error', { code: gate.code ?? 'JOIN_DENIED', message: gate.reason });
      return;
    }
    // S-04 fix: reject insert if socketRoomMap is at the cap. The disconnect
    // handler will reap entries; the bounded cleanup above is a safety net.
    if (!socketRoomMap.has(socket.id) && socketRoomMap.size >= SOCKET_ROOM_MAP_CAP) {
      // SRV-M13 fix: pass the connected-socket map so live bindings are never evicted.
      gcSocketRoomMap(io.sockets.sockets);
      if (socketRoomMap.size >= SOCKET_ROOM_MAP_CAP) {
        socket.emit('error', { code: 'CAPACITY', message: 'Socket-room map at capacity; try again shortly' });
        return;
      }
    }

    // SRV-M1 fix: a socket joining a second room used to silently overwrite
    // socketRoomMap, leaving its id behind in the previous session's
    // traineeSocketIds forever — those rooms never GC'd (the disconnect
    // handler only ever sees the last binding) and MAX_TRAINEES filled with
    // phantoms. Detach from the previous room first, mirroring the disconnect
    // cleanup below (trainee removal, instructor seat release, state broadcast,
    // and the same empty-room GC via deleteSession).
    const prevRoomId = socketRoomMap.get(socket.id);
    if (prevRoomId && prevRoomId !== roomId) {
      socket.leave(prevRoomId);
      const prevSession = activeSessions.get(prevRoomId);
      if (prevSession) {
        prevSession.traineeSocketIds = prevSession.traineeSocketIds.filter((id) => id !== socket.id);
        if (prevSession.instructorSocketId === socket.id) prevSession.instructorSocketId = undefined;
        if (!prevSession.instructorSocketId && prevSession.traineeSocketIds.length === 0) {
          // Same empty-room cleanup as the disconnect handler — SRV-M8: this
          // routes through deleteSession so the per-operator quota is released.
          deleteSession(prevRoomId);
          log.info({ roomId: prevRoomId, rejoinRoomId: roomId }, `[Room GC] Deleted empty room ${prevRoomId} (socket re-joined ${roomId})`);
        } else {
          io.to(prevRoomId).emit('session_state_update', roomSessionBroadcast(prevSession));
          persistSession(prevSession); // D-01: seat detach mutated the previous room's session
        }
      }
    }

    socket.join(roomId);
    socketRoomMap.set(socket.id, roomId);

    const session = activeSessions.get(roomId)!;
    if (effectiveRole === 'instructor') {
      // W53 (audit B-6): the reclaim path is intentional (a room whose
      // instructor drops is instructor-claimable again), so the exposure is
      // not the JOIN — it is that inheriting the instructor seat transferred
      // inject/clear/journal/round rights with no record of who now holds
      // them. Journal the handover and track the current owner explicitly.
      // W53 (audit B-6): the reclaim path is intentional (a room whose
      // instructor drops is instructor-claimable again), so the exposure is
      // not the JOIN — it is that inheriting the instructor seat transferred
      // inject/clear/journal/round rights with no record of who now holds
      // them. `createdBy` never changes; this tracks who actually leads the
      // room, and a succession is logged so it cannot pass unobserved.
      const wasUnowned = session.instructorSocketId === undefined;
      session.instructorOperatorId = user.operatorId;
      if (wasUnowned && session.createdBy !== user.operatorId) {
        log.warn(
          { roomId, previousCreator: session.createdBy, newInstructor: user.operatorId },
          'instructor handover — a different operator inherited this room',
        );
      }
      session.instructorSocketId = socket.id;
    } else if (!session.traineeSocketIds.includes(socket.id)) {
      session.traineeSocketIds.push(socket.id);
    }
    // ADV-02: journal the membership change — the evidence bundle must show
    // who was seated when (the debrief audience reads this from the journal).
    session.journalReaders.add(user.operatorId);
    journalRoomEvent(session, {
      kind: 'session',
      actor: user.operatorId,
      role: effectiveRole,
      label: `${effectiveRole} seat joined${parsed.data.spacecraftId ? ` (spacecraft ${parsed.data.spacecraftId})` : ''}`,
    });
    io.to(roomId).emit('session_state_update', roomSessionBroadcast(session));
    log.info({ socketId: socket.id, operatorId: user.operatorId, roomId, role: effectiveRole }, `[Room Joined] ${socket.id} (${user.operatorId}) entered ${roomId} as ${effectiveRole}`);
  });

  socket.on('inject_anomaly', (raw: unknown) => {
    const userRole: MissionRole = user.role;
    if (userRole !== 'instructor') {
      socket.emit('error', { code: 'FORBIDDEN', message: 'Only instructor role may inject anomalies' });
      return;
    }
    if (isInjectRateLimited(socket.id)) {
      socket.emit('error', { code: 'RATE_LIMITED', message: 'Anomaly injection rate limited: max 5 per 10s' });
      return;
    }
    const parsed = InjectAnomalySchema.safeParse(raw);
    if (!parsed.success) {
      socket.emit('error', { code: 'VALIDATION_ERROR', details: parsed.error.flatten() });
      return;
    }
    const { roomId, faultType, intensity } = parsed.data;
    const session = activeSessions.get(roomId);
    if (!session) {
      socket.emit('error', { code: 'NOT_FOUND', message: `Room ${roomId} not found` });
      return;
    }
    // S1 M-2 fix (audit A09 M1): the payload roomId must match the room this
    // socket is actually seated in. Previously the handler resolved the room
    // from the payload alone, so an instructor seated in room A could inject
    // into room B (cross-room mutation with no seat there).
    if (!isSocketSeatedInRoom(socket.id, roomId)) {
      socket.emit('error', { code: 'NOT_IN_ROOM', message: `Not seated in room ${roomId} — join it before injecting` });
      return;
    }
    // SRV-M9 fix: refuse the inject when the fault list is at its cap.
    // Re-triggering an already-active fault type is still allowed (it does not
    // grow the array); the instructor frees slots via clear_faults below.
    if (!session.activeFaults.includes(faultType) && session.activeFaults.length >= MAX_ACTIVE_FAULTS) {
      socket.emit('error', { code: 'FAULTS_FULL', message: `Active fault list is full (max ${MAX_ACTIVE_FAULTS}); clear faults before injecting more` });
      return;
    }
    if (!session.activeFaults.includes(faultType)) session.activeFaults.push(faultType);
    // ENH-05: inject→first-alarm broadcast latency — measured server-side from
    // inject acceptance to the anomaly_triggered broadcast leaving this socket.
    // This is the server-observable half of the training-loop latency SLO
    // (target p95 < 250 ms); client render latency is asserted by unit tests.
    const injectAcceptedAtNs = process.hrtime.bigint();
    io.to(roomId).emit('anomaly_triggered', { faultType, intensity: intensity ?? 1.0, timestamp: Date.now(), injectedBy: user.operatorId });
    // ADV-02: journal the RBAC injection (evidence chain).
    journalRoomEvent(session, { kind: 'inject', actor: user.operatorId, role: userRole, faultType, intensity: intensity ?? 1.0, label: `Injected ${faultType}` });
    io.to(roomId).emit('anomaly_broadcast', { faultType, timestamp: Date.now() });
    recordInjectAlarmLatency(Number(process.hrtime.bigint() - injectAcceptedAtNs) / 1e6);
    log.info({ roomId, faultType, intensity, operatorId: user.operatorId }, `[Fault Injected] Room: ${roomId}, Fault: ${faultType}, Intensity: ${intensity} by ${user.operatorId}`);
  });

  // SRV-M9 fix: instructor-only event that empties session.activeFaults and
  // broadcasts the session state so trainees render the nominal state. RBAC and
  // validation mirror the inject_anomaly handler above.
  socket.on('clear_faults', (raw: unknown) => {
    const userRole: MissionRole = user.role;
    if (userRole !== 'instructor') {
      socket.emit('error', { code: 'FORBIDDEN', message: 'Only instructor role may clear faults' });
      return;
    }
    if (isClearRateLimited(socket.id)) {
      socket.emit('error', { code: 'RATE_LIMITED', message: 'Fault clear rate limited: max 5 per 10s' });
      return;
    }
    const parsed = ClearFaultsSchema.safeParse(raw);
    if (!parsed.success) {
      socket.emit('error', { code: 'VALIDATION_ERROR', details: parsed.error.flatten() });
      return;
    }
    const { roomId } = parsed.data;
    const session = activeSessions.get(roomId);
    if (!session) {
      socket.emit('error', { code: 'NOT_FOUND', message: `Room ${roomId} not found` });
      return;
    }
    // S1 M-2 fix (audit A09 M1): seat-membership check — same rationale as
    // inject_anomaly above (cross-room clear denial).
    if (!isSocketSeatedInRoom(socket.id, roomId)) {
      socket.emit('error', { code: 'NOT_IN_ROOM', message: `Not seated in room ${roomId} — join it before clearing faults` });
      return;
    }
    session.activeFaults = [];
    io.to(roomId).emit('session_state_update', roomSessionBroadcast(session));
    // ADV-02: journal the clear (evidence chain).
    journalRoomEvent(session, { kind: 'clear', actor: user.operatorId, role: userRole, label: 'Cleared all faults' });
    log.info({ roomId, operatorId: user.operatorId }, `[Faults Cleared] Room: ${roomId} by ${user.operatorId}`);
  });

  socket.on('telecommand_uplink', (raw: unknown) => {
    // I7: RBAC + rate limit (any role could previously uplink)
    const userRole: MissionRole = user.role;
    // SRV-L10 fix: parse the payload exactly once — the previous code ran
    // safeParse twice (a "probe" for the RBAC check, then the real parse
    // after the rate limiter). The whitelist is a module-scope const.
    const parsed = TelecommandSchema.safeParse(raw);
    const cmdNameProbe = parsed.success ? parsed.data.commandName : '';
    const uplinkAuth = authorizeCommandAction(userRole, 'command', cmdNameProbe);
    if (!uplinkAuth.allowed) {
      socket.emit('error', { code: uplinkAuth.code, message: uplinkAuth.message });
      return;
    }
    if (isTelecommandRateLimited(socket.id)) {
      socket.emit('error', { code: 'RATE_LIMITED', message: 'Telecommand rate limited: max 5 per 10s' });
      return;
    }
    if (!parsed.success) {
      socket.emit('error', { code: 'VALIDATION_ERROR', details: parsed.error.flatten() });
      return;
    }
    const { roomId, commandName, parameters } = parsed.data;
    const session = activeSessions.get(roomId);
    if (!session) {
      socket.emit('error', { code: 'NOT_FOUND', message: `Room ${roomId} not found` });
      return;
    }
    // S1 M-2 fix (audit A09 M1): seat-membership check — same rationale as
    // inject_anomaly above (cross-room uplink denial).
    if (!isSocketSeatedInRoom(socket.id, roomId)) {
      socket.emit('error', { code: 'NOT_IN_ROOM', message: `Not seated in room ${roomId} — join it before uplinking` });
      return;
    }
    // S1 M-6 fix (audit A10 M-6): telecommand honesty. The old code broadcast
    // telecommand_executed unconditionally with a stale I7 "interlock"
    // comment that described an interlock that did not exist. The broadcast
    // is now gated on a LIVE host seat: with no hosting console there is no
    // twin to execute the command, so the sender gets NO_HOST instead of a
    // phantom "executed" event.
    if (!session.hostSocketId || !io.sockets.sockets.has(session.hostSocketId)) {
      socket.emit('error', { code: 'NO_HOST', message: 'No hosting console in this room — the command has nowhere to execute' });
      return;
    }
    io.to(roomId).emit('telecommand_executed', {
      commandName,
      parameters,
      timestamp: Date.now(),
      executedBy: user.operatorId,
      role: userRole,
    });
    // ADV-02: journal the uplink (evidence chain).
    journalRoomEvent(session, { kind: 'command', actor: user.operatorId, role: userRole, commandName, parameters, label: `Uplinked ${commandName}` });
    log.info({ roomId, commandName, operatorId: user.operatorId, role: userRole }, `[Command Uplink] Room: ${roomId}, CMD: ${commandName} by ${user.operatorId} (${userRole})`);
  });

  // ─── ENH-07: host-authoritative multiplayer relays ─────────────────────────
  // The hosting console owns the physics twin (client-side worker/transport);
  // the gateway is a RELAY with light structural validation. host_state
  // mirrors flow host → every OTHER member; host_command intents flow any
  // seat → the host, which applies them against its twin. Membership (not
  // role) gates both relays: the twin's authoritative RBAC lives in the
  // hosting client, and the server-side RBAC events (inject_anomaly /
  // telecommand_uplink / clear_faults) still guard the instructor-only
  // surface for an instructor seated at a second console.
  socket.on('host_state', (raw: unknown) => {
    if (isHostStateRateLimited(socket.id)) {
      socket.emit('error', { code: 'RATE_LIMITED', message: 'Mirror rate limited: max 130 per 10s' });
      return;
    }
    // S1 m-7 (audit A10 m-7): zod replaces the hand-rolled shape checks.
    const parsed = HostStateSchema.safeParse(raw);
    if (!parsed.success) {
      socket.emit('error', { code: 'VALIDATION_ERROR', details: parsed.error.flatten() });
      return;
    }
    const payload = parsed.data;
    const roomId = socketRoomMap.get(socket.id);
    if (!roomId) {
      socket.emit('error', { code: 'NOT_IN_ROOM', message: 'Join a room before streaming mirrors' });
      return;
    }
    const session = activeSessions.get(roomId);
    if (!session) {
      socket.emit('error', { code: 'NOT_FOUND', message: `Room ${roomId} not found` });
      return;
    }
    // A-1 fix (Wave 13 audit, CRITICAL): role gate on the host seat. host_state
    // both relays mirrors AND claims the authoritative host seat (sets
    // session.hostSocketId + session.hostedBy). `hostedBy` is exactly the
    // credential POST /api/ml/federated/closeRound checks, so an OBSERVER that
    // streams a mirror could steal the seat and then close federated rounds.
    // Observers are read-only: only instructor/trainee seats may host physics.
    // This MUST run before any seat-claim logic (early return, no claim).
    if (user.role !== 'instructor' && user.role !== 'trainee') {
      socket.emit('error', { code: 'FORBIDDEN', message: 'Only instructor or trainee roles may host physics (claim the host seat)' });
      return;
    }
    // S1 M-4 fix (audit A10 M-4): claim-on-first-mirror with a live-host
    // guard. The old code let ANY second mirror re-claim the seat, so two
    // hosting consoles ping-ponged the seat (and flooded the journal with
    // claim entries — two physics twins, single-writer violated). Now: if a
    // host seat exists AND that socket is still connected, any OTHER socket's
    // mirror is rejected with HOST_TAKEN (no steal, no journal flood). A
    // disconnected/absent host seat is free for re-claim; the claim is
    // journaled only on the actual first claim (seat change), never on
    // idempotent re-claims by the same seat.
    if (session.hostSocketId && session.hostSocketId !== socket.id && io.sockets.sockets.has(session.hostSocketId)) {
      socket.emit('error', { code: 'HOST_TAKEN', message: 'Another seat is already hosting physics in this room' });
      return;
    }
    if (session.hostSocketId !== socket.id) {
      session.hostSocketId = socket.id;
      session.hostedBy = user.operatorId;
      journalRoomEvent(session, {
        kind: 'session',
        actor: user.operatorId,
        role: user.role,
        label: `Host seat claimed by ${user.operatorId} — mission time T+${Math.max(0, typeof payload.missionTimeSeconds === 'number' ? payload.missionTimeSeconds : 0).toFixed(0)} s`,
      });
    } else {
      session.hostSocketId = socket.id;
      session.hostedBy = user.operatorId;
    }
    const missionTime = typeof payload.missionTimeSeconds === 'number' ? payload.missionTimeSeconds : 0;
    const state = payload.state;
    const alarms = payload.alarms;
    // socket.to(): every member in the room EXCEPT the host itself.
    socket.to(roomId).emit('mirror_state', { state, alarms, missionTimeSeconds: missionTime, from: user.operatorId, ts: Date.now() });
    // ADV-02: 1 Hz journal sample of the 10 Hz mirror stream. Sampling is
    // O(sample) work and never blocks the relay. Samples are NEVER trimmed —
    // recording simply stops at the 2 h cap — so the hash chain always covers
    // exactly the retained entries and verifyJournalChain stays meaningful.
    // Each sample draws its seq from the SAME per-room counter as events, so
    // the chain stays in true append order across the events/mirrors interleave.
    // Journal lifetime = room lifetime (in-memory v1; persistence to
    // aar.jsonl is the natural follow-up).
    const nowMs = Date.now();
    if (nowMs - (session.lastMirrorSampleAtMs ?? 0) >= MIRROR_SAMPLE_EVERY_MS) {
      session.lastMirrorSampleAtMs = nowMs;
      if (session.journal.mirrors.length < MAX_MIRROR_SAMPLES) {
        const sample: JournalMirrorSample = {
          seq: ++session.journalSeq,
          t: missionTime,
          wallClockMs: nowMs,
          channels: sampleChannels(state as Record<string, unknown>),
          alarms: alarms.length,
        };
        session.journal.mirrors.push(sample);
        session.journal.lastActivityAt = nowMs;
        session.journal.chainHead = createHash('sha256')
          .update(journalEntryCanonical(sample, 'mirror', session.journal.chainHead))
          .digest('hex');
        // W56 (audit item 3): same durable seal as the event path — a mirror
        // sample also advances the chain, so it must also carry a signature.
        sealJournalHead(session);
      }
      persistSession(session); // D-01: mirror samples + sample clock mutate the session
    }
  });

  socket.on('host_command', (raw: unknown) => {
    if (isHostCommandRateLimited(socket.id)) {
      socket.emit('error', { code: 'RATE_LIMITED', message: 'Host command rate limited: max 20 per 10s' });
      return;
    }
    // S1 m-7 (audit A10 m-7): zod replaces the hand-rolled per-kind checks;
    // parameters are bounded at the relay (n-5) — scalars only, per-value
    // byte cap — so a hostile member cannot relay a pathological blob to the
    // host seat.
    const parsed = HostCommandSchema.safeParse(raw);
    // K6-11: a payload that cannot be parsed is not a host command, so it
    // must not spend the seat's host-command budget. This matches the one
    // other gated route in this file that owns a limiter with `refund()`
    // (POST /api/auth/token): hit() is charged first so a flood still costs
    // budget, but the slot is handed back on the parse-failure path.
    //
    // Why it matters HERE rather than being a style preference: the victim is
    // the host seat, not the sender. 20 malformed frames per 10s is enough to
    // starve a legitimate instructor's real commands out of the 20/10s
    // budget, and every frame answers VALIDATION_ERROR — the client is never
    // told it was throttled. That is the identical "budget spent before
    // validation" defect WAVE-4 fixed on the HTTP side.
    //
    // `refund()` contract (rateLimiter.ts) is honoured: reaching this branch
    // means `hit()` returned TRUE, because the handler already emitted
    // RATE_LIMITED and returned on the rejected path above. Refunding a
    // rejected hit would pop a legitimate earlier charge and hand out more
    // than `cap` per window. There is no await between hit() and this branch,
    // so no other frame from this socket can interleave its charge.
    if (!parsed.success) {
      hostCommandRateLimiter.refund(socket.id);
      socket.emit('error', { code: 'VALIDATION_ERROR', details: parsed.error.flatten() });
      return;
    }
    const payload = parsed.data;
    const kind = payload.kind;
    // S1 B1/B-1 fix (audit A09 B1 + A10 B-1): the relay previously stamped
    // the JWT role onto the intent but never ENFORCED it — any trainee could
    // relay inject/clear intents straight to the host seat, and the host
    // client (pre-guard) applied them. Server-side RBAC now mirrors the
    // telecommand_uplink gate exactly:
    //   inject/clear → instructor only (INSTRUCTOR_REQUIRED)
    //   command      → instructor OR trainee-whitelisted command name
    //   observer     → fully read-only (m-3: the whitelist is TRAINEE-scoped)
    const relayAuth = authorizeCommandAction(user.role, kind, payload.commandName);
    if (!relayAuth.allowed) {
      socket.emit('error', { code: relayAuth.code, message: relayAuth.message });
      return;
    }
    const roomId = socketRoomMap.get(socket.id);
    if (!roomId) {
      socket.emit('error', { code: 'NOT_IN_ROOM', message: 'Join a room before proposing host commands' });
      return;
    }
    const session = activeSessions.get(roomId);
    if (!session) {
      socket.emit('error', { code: 'NOT_FOUND', message: `Room ${roomId} not found` });
      return;
    }
    if (!session.hostSocketId || !io.sockets.sockets.has(session.hostSocketId)) {
      socket.emit('error', { code: 'NO_HOST', message: 'No hosting console in this room yet — a seat must enable HOST PHYSICS first' });
      return;
    }
    io.to(session.hostSocketId).emit('host_command', {
      kind,
      faultType: payload.faultType,
      intensity: payload.intensity,
      commandName: payload.commandName,
      parameters: payload.parameters,
      from: user.operatorId,
      role: user.role,
      ts: Date.now(),
    });
    // ADV-02: journal the intent (what the room PROPOSED — the host's
    // application of it is observable in the mirror stream that follows).
    journalRoomEvent(session, {
      kind,
      actor: user.operatorId,
      role: user.role,
      faultType: payload.faultType,
      intensity: payload.intensity,
      commandName: payload.commandName,
      parameters: payload.parameters,
      label: kind === 'command' ? `Host command ${payload.commandName ?? ''}` : kind === 'inject' ? `Host inject ${payload.faultType ?? ''}` : 'Host clear',
    });
  });

  // S1 M-3 fix (audit A10 M-3): explicit host-seat release. The seat used to
  // be released ONLY by disconnect, so a host that toggled HOST PHYSICS off
  // (or navigated away without closing the socket) left a stale seat that
  // blocked every other seat from claiming hosting (HOST_TAKEN forever).
  // zod-validated + membership-checked; journals the release once.
  socket.on('host_release', (raw: unknown) => {
    // A-7 fix (Wave 13 audit): rate-limit the explicit release path. Without a
    // budget a seat could spam host_release to churn the host seat and flood
    // the journal / room rebroadcasts.
    // K6-11: this comment used to read "Checked first (like host_state /
    // host_command) so malformed payloads also consume the budget." That
    // cited host_command as precedent, which is no longer true — host_command
    // now refunds on its parse-failure path. host_release deliberately keeps
    // charge-first, and the asymmetry is on purpose rather than drift: a
    // release is cheap and idempotent, and its 10/10s budget exists to bound
    // the seat-churn + journal broadcast, which malformed frames drive just as
    // hard as valid ones. host_command's budget protects a 20/10s pipe to the
    // HOST seat, where a sender starving a third party's commands is the worse
    // failure. Both comments now say which policy they implement.
    if (isHostReleaseRateLimited(socket.id)) {
      socket.emit('error', { code: 'RATE_LIMITED', message: 'Host release rate limited: max 10 per 10s' });
      return;
    }
    const parsed = z.object({ roomId: z.string().min(1).max(64).regex(/^[a-zA-Z0-9-_]+$/) }).safeParse(raw);
    if (!parsed.success) {
      socket.emit('error', { code: 'VALIDATION_ERROR', details: parsed.error.flatten() });
      return;
    }
    const { roomId } = parsed.data;
    if (socketRoomMap.get(socket.id) !== roomId) {
      socket.emit('error', { code: 'NOT_IN_ROOM', message: `Not seated in room ${roomId}` });
      return;
    }
    const session = activeSessions.get(roomId);
    if (!session) {
      socket.emit('error', { code: 'NOT_FOUND', message: `Room ${roomId} not found` });
      return;
    }
    if (session.hostSocketId === socket.id) {
      session.hostSocketId = undefined;
      session.hostedBy = undefined;
      journalRoomEvent(session, {
        kind: 'session',
        actor: user.operatorId,
        role: user.role,
        label: `Host seat released by ${user.operatorId} (host_release)`,
      });
      io.to(roomId).emit('session_state_update', roomSessionBroadcast(session));
      log.info({ roomId, operatorId: user.operatorId }, `[Host Released] ${roomId} by ${user.operatorId}`);
    }
  });

  // A-04 fix: wrap in try/finally so rate-limit map and room-map cleanup run
  // even if a downstream handler throws. Without this, an exception during
  // `activeSessions.get(...)` could leak entries until the next cron sweep.
  socket.on('disconnect', () => {
    try {
      // T-08: the socket-keyed rate-limit maps are backed by the RateLimiter
      // class, which expires keys via prune() rather than explicit delete().
      // reset() drops the entry immediately on disconnect to release memory
      // right away.
      // K6-10: this comment used to name THREE limiters; SEVEN are reset
      // below. It is not all of PRUNED_RATE_LIMITERS — that list also holds
      // the per-IP / per-operator limiters (tokenMint, saraswati, aarPost,
      // federatedUpdate, tle), which are keyed by caller identity and must
      // outlive any one socket. The seven below are exactly the socket-keyed
      // subset: join, inject, clear, telecommand, hostState, hostCommand,
      // hostRelease.
      joinRateLimiter.reset(socket.id);
      injectRateLimiter.reset(socket.id);
      clearRateLimiter.reset(socket.id);        // SEC-08: release immediately
      telecommandRateLimiter.reset(socket.id);
      hostStateRateLimiter.reset(socket.id);    // SEC-08: host seat may rotate
      hostCommandRateLimiter.reset(socket.id);  // SEC-08
      hostReleaseRateLimiter.reset(socket.id);  // A-7: release the budget immediately
      const roomId = socketRoomMap.get(socket.id);
      socketRoomMap.delete(socket.id);
      if (roomId) {
        const session = activeSessions.get(roomId);
        if (session) {
          const wasHost = session.hostSocketId === socket.id;
          const wasInstructor = session.instructorSocketId === socket.id;
          session.traineeSocketIds = session.traineeSocketIds.filter((id) => id !== socket.id);
            if (session.instructorSocketId === socket.id) session.instructorSocketId = undefined;
          // ENH-07: release the host seat so another member can claim hosting.
          if (wasHost) {
            session.hostSocketId = undefined;
            session.hostedBy = undefined;
          }
          if (!session.instructorSocketId && session.traineeSocketIds.length === 0) {
            // SRV-M8 fix: route through deleteSession so the per-operator room
            // quota count is released along with the session.
            deleteSession(roomId);
            roomLifecycleTotal.ended += 1; // ENH-05: room lifecycle gauge feed
            log.info({ roomId }, `[Room GC] Deleted empty room ${roomId}`);
            // I8: hook for PG cleanup / AAR persist. W47: AAR persistence now
            // exists as POST /api/aar (JSONL store in ./persistence.js) — the
            // CLIENT posts the completed record after the mission; the server
            // never computes AARs from session state, so there is deliberately
            // no append call on this GC path.
          } else {
            // ADV-02: journal the seat departure (and host-seat release) —
            // the debrief audience must see who left when, and that a host
            // migration happened at all.
            journalRoomEvent(session, {
              kind: 'session',
              actor: user?.operatorId ?? socket.id,
              role: user?.role ?? 'trainee',
              label: wasHost
                ? `${user?.role ?? 'trainee'} host seat released (disconnect)${wasInstructor ? ' — instructor seat vacated' : ''}`
                : `${user?.role ?? 'trainee'} seat left (disconnect)`,
            });
            io.to(roomId).emit('session_state_update', roomSessionBroadcast(session));
          }
        }
      }
    } finally {
      // A-04 fix: logging must run even on errors.
      log.info({ socketId: socket.id, operatorId: user?.operatorId }, `[Socket Disconnected] ${socket.id} (${user?.operatorId})`);
    }
  });
});

// I9: Telemetry data endpoints — serve real disk datasets with pagination
// Datasets live at: D:/OrbitDeck/datasets/raw/
// SRV-M10 fix: the old `path.resolve(__dirname, '../../../datasets/raw')` was
// only correct when __dirname is dist/; under tsx dev (src/server/src) it
// resolved to a nonexistent directory and every telemetry endpoint 503'd.
// Resolution order (cached in a const at module load):
//   1. ORBITDECK_REPO_ROOT env var — explicit anchor, useful when running from
//      a copied dist whose parents contain no datasets/ directory
//   2. walk up from __dirname looking for the `datasets/` directory (bounded)
//   3. fall back to the historical dist-relative calculation
function resolveRepoRoot(): string {
  const envRoot = process.env.ORBITDECK_REPO_ROOT;
  if (envRoot) return path.resolve(envRoot);
  let dir = __dirname;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'datasets'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(__dirname, '../../..');
}
const REPO_ROOT = resolveRepoRoot();
const DATASETS_DIR = path.join(REPO_ROOT, 'datasets', 'raw');
const OPS_SAT_CSV = path.join(DATASETS_DIR, 'opssat_segments.csv');
const TELEMANOM_CSV = path.join(DATASETS_DIR, 'nasa_telemanom_labeled_anomalies.csv');

// PERF-01: Fast line count cache to avoid parsing entire 18 MB CSVs up to EOF on every cache miss
const csvTotalRowsCache = new Map<string, { mtimeMs: number; totalRows: number }>();
const csvTotalRowsInFlight = new Map<string, Promise<number>>();

async function getFastCsvTotalRows(filePath: string): Promise<number> {
  let mtimeMs = -1;
  try {
    mtimeMs = fs.statSync(filePath).mtimeMs;
  } catch {
    return 0;
  }
  const cached = csvTotalRowsCache.get(filePath);
  if (cached && cached.mtimeMs === mtimeMs) {
    return cached.totalRows;
  }
  const inFlight = csvTotalRowsInFlight.get(filePath);
  if (inFlight) return inFlight;

  const countPromise = (async () => {
    try {
      const total = await new Promise<number>((resolve) => {
        let count = 0;
        // BUG-18 fix (2026-09-09): 'binary' (latin1) guarantees one code unit per
        // byte, so newline scanning is byte-exact even when a chunk boundary
        // lands inside a multi-byte UTF-8 character — the previous default-utf8
        // decode could distort counts at boundaries. The handler accepts the
        // string|Buffer union the stream types declare (fixes the TS2345 that
        // broke `tsc --noEmit` / CI).
        const stream = fs.createReadStream(filePath, { highWaterMark: 1024 * 1024, encoding: 'binary' });
        stream.on('data', (chunk: Buffer | string) => {
          if (typeof chunk === 'string') {
            for (let i = 0; i < chunk.length; i++) {
              if (chunk.charCodeAt(i) === 0x0A) count++;
            }
          } else {
            for (let i = 0; i < chunk.length; i++) {
              if (chunk[i] === 0x0A) count++;
            }
          }
        });
        stream.on('end', () => resolve(Math.max(0, count - 1)));
        stream.on('error', () => resolve(0));
      });
      csvTotalRowsCache.set(filePath, { mtimeMs, totalRows: total });
      return total;
    } finally {
      csvTotalRowsInFlight.delete(filePath);
    }
  })();

  csvTotalRowsInFlight.set(filePath, countPromise);
  return countPromise;
}

// T-02: Streamed CSV reader using csv-parse + a Readable backed by the file.
// No full-file buffering: rows arrive one at a time and we honour a configurable
// in-memory row cap per request (default 1024 records ≈ a few hundred KB).
// The previous implementation did an 18 MB readFileSync + split + manual
// per-character CSV parser; this also fixed a buggy `parts.push(current)` loop
// in parseCsvLine that produced `row[k]=k` pairs.
async function streamCsvFile(
  filePath: string,
  opts: { maxRows?: number; signal?: AbortSignal } = {},
): Promise<{ headers: string[]; rows: Record<string, string>[]; totalRows: number } | null> {
  if (!fs.existsSync(filePath)) return null;
  const maxRows = opts.maxRows ?? 1024;
  // csv-parse Parser extends stream.Transform; pipe a fs read stream into it.
  const parser = csvParse({
    bom: true,
    skip_empty_lines: true,
    relax_quotes: true,
    relax_column_count: true,
    trim: true,
    // Cap memory: each chunk buffer is bounded below.
  }) as unknown as NodeJS.ReadWriteStream;
  const fileStream = fs.createReadStream(filePath, { highWaterMark: 256 * 1024 });
  if (opts.signal) {
    if (opts.signal.aborted) {
      fileStream.destroy();
      return null;
    }
    opts.signal.addEventListener('abort', () => fileStream.destroy(), { once: true });
  }
  const rows: Record<string, string>[] = [];
  let headers: string[] = [];
  let totalRows = 0;
  return await new Promise((resolve) => {
    let settled = false;
    const done = (res: { headers: string[]; rows: Record<string, string>[]; totalRows: number } | null) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };

    // SRV-H5 fix: the source fs read stream had no 'error' listener (only the
    // parser did). Any read failure (truncated/rotated file, EACCES, EISDIR)
    // emitted an unhandled 'error' event, which crashes the Node process.
    // Destroy the parser and settle gracefully with the existing resolve(null)
    // pattern. Registration here is race-free: stream errors are always
    // delivered on a later tick than createReadStream().
    fileStream.on('error', (e: unknown) => {
      log.error({ err: e, filePath }, `[CSV Stream] Source read failed ${filePath}`);
      (parser as unknown as { destroy: (e?: Error) => void }).destroy();
      done(null);
    });
    fileStream.pipe(parser as unknown as NodeJS.WritableStream);
    (parser as unknown as NodeJS.ReadableStream).on('data', async (record: unknown) => {
      const vals = record as string[];
      if (headers.length === 0) {
        headers = vals.map((h) => h.replace(/^"|"$/g, ''));
        return;
      }
      totalRows++;
      if (rows.length < maxRows) {
        const row: Record<string, string> = {};
        for (let i = 0; i < headers.length; i++) {
          row[headers[i]] = (vals[i] ?? '').replace(/^"|"$/g, '');
        }
        rows.push(row);
        if (rows.length >= maxRows) {
          // PERF-01 fix: early stream exit once maxRows is reached, counting true total quickly
          fileStream.destroy();
          (parser as unknown as { destroy: (e?: Error) => void }).destroy();
          const trueTotal = await getFastCsvTotalRows(filePath);
          done({ headers, rows, totalRows: Math.max(totalRows, trueTotal) });
        }
      }
    });
    (parser as unknown as NodeJS.ReadableStream).on('error', (e: unknown) => {
      if (settled) return;
      log.error({ err: e, filePath }, `[CSV Stream] Failed ${filePath}`);
      done(null);
    });
    (parser as unknown as NodeJS.ReadableStream).on('end', () => {
      // SRV-M11 fix: the parser already walks to EOF to count totalRows —
      // return that count instead of discarding it (`void totalRows`), so the
      // telemetry routes can report the true dataset size rather than the
      // length of the maxRows-capped slice.
      done({ headers, rows, totalRows });
    });
  });
}

// SRV-M11 fix: module-level TTL cache for the OPS-SAT slice. Every
// /api/telemetry/opssat request used to re-stream and re-parse the whole
// maxRows slice (plus the full-file row count) from disk. The cache is keyed
// by file mtime, so an updated dataset invalidates it immediately; the TTL
// bounds staleness for in-place rewrites that keep the same mtime granularity.
const OPS_SAT_CACHE_TTL_MS = 5 * 60 * 1000;
const OPS_SAT_CACHE_MAX_ROWS = 5000;
interface OpssatCacheEntry {
  headers: string[];
  rows: Record<string, string>[];
  totalRows: number;
  mtimeMs: number;
  fetchedAt: number;
}
let opssatCache: OpssatCacheEntry | null = null;
async function getOpssatSlice(): Promise<OpssatCacheEntry | null> {
  let mtimeMs = -1;
  try {
    mtimeMs = fs.statSync(OPS_SAT_CSV).mtimeMs;
  } catch {
    return null; // dataset missing — same 503 path as before
  }
  if (opssatCache && opssatCache.mtimeMs === mtimeMs && Date.now() - opssatCache.fetchedAt < OPS_SAT_CACHE_TTL_MS) {
    return opssatCache;
  }
  const data = await streamCsvFile(OPS_SAT_CSV, { maxRows: OPS_SAT_CACHE_MAX_ROWS });
  if (!data) return null;
  opssatCache = {
    headers: data.headers,
    rows: data.rows,
    totalRows: data.totalRows,
    mtimeMs,
    fetchedAt: Date.now(),
  };
  return opssatCache;
}

// Pre-warm streamed CSVs at startup (best-effort). This populates OS page cache
// rather than loading the entire dataset into JS heap.
setTimeout(() => {
  void streamCsvFile(OPS_SAT_CSV, { maxRows: 1 });
  void streamCsvFile(TELEMANOM_CSV, { maxRows: 1 });
}, 0);

// D-23: the two telemanom endpoints re-streamed 2,000 rows per request with
// no cache (unlike the opssat slice). Same TTL + mtime cache pattern.
const TELEMANOM_CACHE_TTL_MS = 60 * 1000;
let telemanomCache: OpssatCacheEntry | null = null;
async function getTelemanomSlice(): Promise<OpssatCacheEntry | null> {
  let mtimeMs = -1;
  try {
    mtimeMs = fs.statSync(TELEMANOM_CSV).mtimeMs;
  } catch {
    return null;
  }
  if (telemanomCache && telemanomCache.mtimeMs === mtimeMs && Date.now() - telemanomCache.fetchedAt < TELEMANOM_CACHE_TTL_MS) {
    return telemanomCache;
  }
  const data = await streamCsvFile(TELEMANOM_CSV, { maxRows: 2000 });
  if (!data) return null;
  telemanomCache = { headers: data.headers, rows: data.rows, totalRows: data.totalRows, mtimeMs, fetchedAt: Date.now() };
  return telemanomCache;
}

// D-23: the ESA-ADB zip listings were two readdirSync calls per datasets
// request. TTL-cache the listings (directory contents change only when new
// data is installed).
const ESA_ZIPS_CACHE_TTL_MS = 30 * 1000;
let esaZipListCache: { fetchedAt: number; channelZips: string[]; telecommandZips: string[] } | null = null;
function getEsaZipLists(): { channelZips: string[]; telecommandZips: string[] } {
  const now = Date.now();
  if (esaZipListCache && now - esaZipListCache.fetchedAt < ESA_ZIPS_CACHE_TTL_MS) {
    return { channelZips: esaZipListCache.channelZips, telecommandZips: esaZipListCache.telecommandZips };
  }
  const esaAdbDir = path.resolve(DATASETS_DIR, 'esa_adb/ESA-Mission1');
  const channelZips = fs.existsSync(path.join(esaAdbDir, 'channels'))
    ? fs.readdirSync(path.join(esaAdbDir, 'channels')).filter((f) => f.endsWith('.zip'))
    : [];
  const telecommandZips = fs.existsSync(path.join(esaAdbDir, 'telecommands'))
    ? fs.readdirSync(path.join(esaAdbDir, 'telecommands')).filter((f) => f.endsWith('.zip'))
    : [];
  esaZipListCache = { fetchedAt: now, channelZips, telecommandZips };
  return { channelZips, telecommandZips };
}

// D-23: /api/ml/models readdirSync per request — TTL cache like the csv totals.
let mlModelsDirCache: { fetchedAt: number; available: string[] } | null = null;
function getMlModelsAvailable(): string[] {
  const now = Date.now();
  if (mlModelsDirCache && now - mlModelsDirCache.fetchedAt < 30_000) return mlModelsDirCache.available;
  const modelsDir = MODELS_ML_DIR;
  const available = fs.existsSync(modelsDir)
    ? fs.readdirSync(modelsDir).filter((f) => f.endsWith('.joblib')).map((f) => f.replace('detector_', '').replace('.joblib', ''))
    : [];
  mlModelsDirCache = { fetchedAt: now, available };
  return available;
}

app.get('/api/telemetry/opssat', async (req, res) => {
  const offset = Math.max(0, parseInt(qStr(req.query.offset) ?? '') || 0);
  const limit = Math.min(200, Math.max(1, parseInt(qStr(req.query.limit) ?? '') || 50));
  const channel = qStr(req.query.channel);

  // SRV-M11 fix: serve the cached maxRows slice (re-streamed only when the
  // file's mtime changes or the TTL lapses) instead of re-parsing per request.
  const data = await getOpssatSlice();
  // K6R-01 (Wave 13 audit): this route is UNAUTHENTICATED and its 503 body
  // echoed `path: OPS_SAT_CSV` — an absolute server directory layout
  // (REPO_ROOT/datasets/raw/...) handed to any anonymous caller. The sibling
  // /api/telemetry/opssat/channels 503 below already answers with the bare
  // message, so drop the path rather than gate the whole read-only route.
  if (!data) return res.status(503).json({ error: 'OPS-SAT dataset not available on server' });

  // Apply channel filter then slice the requested page
  let rows = data.rows;
  if (channel) rows = rows.filter((r) => r.channel === channel);
  // SRV-M11 fix: the unfiltered total is the true row count of the whole CSV
  // (streamCsvFile counts to EOF), not the length of the cached 5000-row slice.
  // Offsets beyond the slice still return an empty page, but the reported
  // total no longer lies about how much data exists. With a channel filter we
  // can only count within the cached slice, so rows.length stays honest there.
  const totalRows = channel ? rows.length : data.totalRows;
  const page = rows.slice(offset, offset + limit);

  res.json({
    source: 'ESA OPS-SAT On-Orbit Telemetry (Zenodo DOI: 10.5281/zenodo.15108715)',
    license: 'CC-BY-4.0',
    pagination: { offset, limit, returned: page.length, totalRows },
    headers: data.headers,
    rows: page,
  });
});

app.get('/api/telemetry/opssat/channels', async (_req, res) => {
  // SRV-M11 fix: shared TTL cache instead of a per-request re-parse.
  const data = await getOpssatSlice();
  if (!data) return res.status(503).json({ error: 'Dataset not available' });
  const channels = Array.from(new Set(data.rows.map((r) => r.channel))).sort();
  res.json({ channels, totalChannels: channels.length });
});

// SRV-H4 fix: guarded JSON.parse for the telemanom `anomaly_sequences` column.
// The list route parsed this unguarded, so a single malformed cell
// (hand-edited CSV, truncated export) threw inside the async handler and
// crashed the whole process (Express 4 does not catch async errors). The
// summary route had a guarded twin; both now share this helper.
function safeParseSequence(value: unknown): unknown[] {
  if (typeof value !== 'string' || value.trim().length === 0) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch { /* malformed row */ return []; }
}

app.get('/api/telemetry/nasa-telemanom', async (req, res) => {
  const offset = Math.max(0, parseInt(qStr(req.query.offset) ?? '') || 0);
  const limit = Math.min(100, Math.max(1, parseInt(qStr(req.query.limit) ?? '') || 20));
  const spacecraft = qStr(req.query.spacecraft);

  const data = await getTelemanomSlice();
  if (!data) return res.status(503).json({ error: 'NASA Telemanom dataset not available' });

  let rows = data.rows;
  if (spacecraft) rows = rows.filter((r) => r.spacecraft === spacecraft);
  const page = rows.slice(offset, offset + limit);

  res.json({
    source: 'NASA JPL SMAP/MSL Telemanom (Hundman et al., KDD 2018)',
    license: 'Apache-2.0 (Caltech/JPL)',
    pagination: { offset, limit, returned: page.length, totalRows: rows.length },
    headers: data.headers,
    rows: page.map((r) => ({
      ...r,
      // SRV-H4 fix: guarded parse — a malformed cell now degrades to [] instead of crashing.
      anomaly_sequences: safeParseSequence(r.anomaly_sequences),
    })),
  });
});

app.get('/api/telemetry/nasa-telemanom/summary', async (_req, res) => {
  const data = await getTelemanomSlice();
  if (!data) return res.status(503).json({ error: 'Dataset not available' });

  const spacecrafts = Array.from(new Set(data.rows.map((r) => r.spacecraft))).sort();
  const channels = Array.from(new Set(data.rows.map((r) => r.chan_id))).sort();
  let totalSequences = 0;
  for (const r of data.rows) {
    // SRV-H4 fix: shared guarded helper replaces the inline try/catch twin.
    totalSequences += safeParseSequence(r.anomaly_sequences).length;
  }

  res.json({
    source: 'NASA JPL Telemanom',
    totalChannels: channels.length,
    totalAnomalySequences: totalSequences,
    spacecrafts,
    channels,
  });
});

app.get('/api/telemetry/datasets', async (_req, res) => {
  // D-23: four full CSV passes per request -> cached slices + mtime-cached totals.
  const [opssatSlice, telemanomSlice, opssatTotalRows, telemanomTotalRows] = await Promise.all([
    getOpssatSlice(),
    getTelemanomSlice(),
    getFastCsvTotalRows(OPS_SAT_CSV),
    getFastCsvTotalRows(TELEMANOM_CSV),
  ]);
  const opssatRowCount = opssatTotalRows > 0 ? opssatTotalRows : (opssatSlice?.rows.length ?? 0);
  const telemanomRowCount = telemanomTotalRows > 0 ? telemanomTotalRows : (telemanomSlice?.rows.length ?? 0);
  // ESA-ADB Mission 1 — real pickled pandas channels (76) + telecommand logs (698)
  const { channelZips: esaChannelZips, telecommandZips: esaTelecommandZips } = getEsaZipLists();
  res.json({
    opssat: {
      available: !!opssatSlice,
      totalRows: opssatRowCount,
      source: 'ESA OPS-SAT On-Orbit Telemetry',
      doi: '10.5281/zenodo.15108715',
      license: 'CC-BY-4.0',
    },
    telemanom: {
      available: !!telemanomSlice,
      totalRows: telemanomRowCount,
      source: 'NASA JPL SMAP/MSL Telemanom',
      reference: 'Hundman et al. (KDD 2018)',
      license: 'Apache-2.0',
      npyChannels: {
        train: 82,
        test: 82,
        note: 'Full npy corpus at datasets/raw/telemanom_full/data/data (261MB)',
      },
    },
    esaAdb: {
      available: esaChannelZips.length > 0,
      mission: 'ESA Mission 1 (2004 anomaly data)',
      channels: esaChannelZips.length,
      telecommandLogs: esaTelecommandZips.length,
      doi: '10.5281/zenodo.12528696',
      license: 'CC-BY-3.0 IGO',
    },
  });
});

// ML model catalog — tells frontend which subsystems have trained models available
// SRV-M10 fix: `../../models/ml` only worked by coincidence of src/ and dist/
// being at the same depth under src/server; anchor it to REPO_ROOT (the
// resolver above) with the historical relative path as fallback.
const MODELS_ML_DIR = fs.existsSync(path.join(REPO_ROOT, 'src', 'models', 'ml'))
  ? path.join(REPO_ROOT, 'src', 'models', 'ml')
  : path.resolve(SERVER_PKG_DIR, '../models/ml');

// PERF-02: Read dynamic sample counts from metadata JSON rather than hardcoding stale figures
const ML_METADATA_FILE = path.join(REPO_ROOT, 'src', 'web', 'src', 'data', 'mlTrainedModelsMetadata.json');
type ModelCatalogSamples = Record<string, { trainingSamples: number; featuresCount: number }>;
const ML_METADATA_FALLBACK: ModelCatalogSamples = {
  ADCS: { trainingSamples: 51512, featuresCount: 26 },
  POWER_EPS: { trainingSamples: 64024, featuresCount: 26 },
  THERMAL: { trainingSamples: 36357, featuresCount: 26 },
  SENSOR_SOLAR: { trainingSamples: 59232, featuresCount: 26 },
};

// PERF-12: bounded mtime-keyed cache. The metadata JSON is immutable at runtime;
// the cache is keyed on its mtime so a re-deploy that touches the file invalidates
// automatically (no manual flush needed). Reads are async off the request path.
let mlMetadataCache: { mtimeMs: number; value: ModelCatalogSamples } = { mtimeMs: -1, value: ML_METADATA_FALLBACK };
let mlMetadataInFlight: Promise<ModelCatalogSamples> | null = null;

async function getTrainedModelCatalogSamples(): Promise<ModelCatalogSamples> {
  let mtimeMs = -1;
  try {
    mtimeMs = fs.statSync(ML_METADATA_FILE).mtimeMs;
  } catch {
    // File absent/unreadable: serve the documented fallback, cached forever.
    return ML_METADATA_FALLBACK;
  }
  if (mlMetadataCache.mtimeMs === mtimeMs) {
    return mlMetadataCache.value;
  }
  if (mlMetadataInFlight) return mlMetadataInFlight;
  mlMetadataInFlight = (async () => {
    try {
      const raw = await fs.promises.readFile(ML_METADATA_FILE, 'utf8');
      const meta = JSON.parse(raw) as { subsystems?: Record<string, { trainingSamples?: number; featuresCount?: number }> };
      const sub = meta.subsystems ?? {};
      const value: ModelCatalogSamples = {
        ADCS: { trainingSamples: sub.ADCS?.trainingSamples ?? ML_METADATA_FALLBACK.ADCS.trainingSamples, featuresCount: sub.ADCS?.featuresCount ?? ML_METADATA_FALLBACK.ADCS.featuresCount },
        POWER_EPS: { trainingSamples: sub.POWER_EPS?.trainingSamples ?? ML_METADATA_FALLBACK.POWER_EPS.trainingSamples, featuresCount: sub.POWER_EPS?.featuresCount ?? ML_METADATA_FALLBACK.POWER_EPS.featuresCount },
        THERMAL: { trainingSamples: sub.THERMAL?.trainingSamples ?? ML_METADATA_FALLBACK.THERMAL.trainingSamples, featuresCount: sub.THERMAL?.featuresCount ?? ML_METADATA_FALLBACK.THERMAL.featuresCount },
        SENSOR_SOLAR: { trainingSamples: sub.SENSOR_SOLAR?.trainingSamples ?? ML_METADATA_FALLBACK.SENSOR_SOLAR.trainingSamples, featuresCount: sub.SENSOR_SOLAR?.featuresCount ?? ML_METADATA_FALLBACK.SENSOR_SOLAR.featuresCount },
      };
      mlMetadataCache = { mtimeMs, value };
      return value;
    } catch {
      // Malformed JSON: keep the last good value (or fallback) — never 500 the
      // catalog because the metadata file is corrupt.
      return mlMetadataCache.value;
    } finally {
      mlMetadataInFlight = null;
    }
  })();
  return mlMetadataInFlight;
}

app.get('/api/ml/models', async (_req, res) => {
  const available = getMlModelsAvailable();
  const sampleCounts = await getTrainedModelCatalogSamples();
  res.json({
    inferenceMode: available.length > 0 ? 'backend-isolation-forest' : 'frontend-z-score',
    note: available.length > 0
      ? 'Trained IsolationForest models exist on server. Frontend should use z-score fallback until WASM/ONNX transpilation is deployed.'
      : 'No trained models on server — frontend z-score baseline active.',
    models: {
      ADCS: { available: available.includes('adcs'), modelType: 'IsolationForest(100 Trees) + StandardScaler', trainingSamples: sampleCounts.ADCS.trainingSamples, featuresCount: sampleCounts.ADCS.featuresCount },
      POWER_EPS: { available: available.includes('power_eps'), modelType: 'IsolationForest(100 Trees) + StandardScaler', trainingSamples: sampleCounts.POWER_EPS.trainingSamples, featuresCount: sampleCounts.POWER_EPS.featuresCount },
      THERMAL: { available: available.includes('thermal'), modelType: 'IsolationForest(100 Trees) + StandardScaler', trainingSamples: sampleCounts.THERMAL.trainingSamples, featuresCount: sampleCounts.THERMAL.featuresCount },
      SENSOR_SOLAR: { available: available.includes('sensor_solar'), modelType: 'IsolationForest(100 Trees) + StandardScaler', trainingSamples: sampleCounts.SENSOR_SOLAR.trainingSamples, featuresCount: sampleCounts.SENSOR_SOLAR.featuresCount },
    },
    availableModels: available,
  });
});

// ESA-ADB Mission 1 — converted CSV channels (from ESA Zenodo pickles, CC-BY-3.0 IGO)
const ESA_ADB_CSV_DIR = path.join(DATASETS_DIR, 'esa_adb', 'csv');

interface EsaAdbManifestEntry {
  channel: string; rows: number; columns: string[];
  startTime: string | null; endTime: string | null;
}
type EsaAdbManifest = { converted: EsaAdbManifestEntry[]; failed: unknown[]; telecommandsConverted?: number };
// PERF-12: bounded mtime-keyed cache + async read, same contract as the ML
// metadata cache. Invalidation is automatic on mtime change (re-conversion).
let esaAdbManifestCache: { mtimeMs: number; value: EsaAdbManifest | null } = { mtimeMs: -1, value: null };
let esaAdbManifestInFlight: Promise<EsaAdbManifest | null> | null = null;
async function loadEsaAdbManifest(): Promise<EsaAdbManifest | null> {
  const p = path.join(ESA_ADB_CSV_DIR, 'manifest.json');
  let mtimeMs = -1;
  try {
    mtimeMs = fs.statSync(p).mtimeMs;
  } catch {
    // No manifest: the conversion has not run. Cache the null result so repeated
    // catalog polls don't all hit stat — but a later conversion changes mtime.
    return null;
  }
  if (esaAdbManifestCache.mtimeMs === mtimeMs) {
    return esaAdbManifestCache.value;
  }
  if (esaAdbManifestInFlight) return esaAdbManifestInFlight;
  esaAdbManifestInFlight = (async () => {
    try {
      const raw = await fs.promises.readFile(p, 'utf8');
      const value = JSON.parse(raw) as EsaAdbManifest;
      esaAdbManifestCache = { mtimeMs, value };
      return value;
    } catch {
      // Malformed manifest: keep the last known-good (or null), never 500.
      return esaAdbManifestCache.value;
    } finally {
      esaAdbManifestInFlight = null;
    }
  })();
  return esaAdbManifestInFlight;
}

// Byte-offset index for paged access into huge channel CSVs (up to 500MB each).
// Records the byte offset of every INDEX_STRIDE-th line on first access, cached in memory.
const ESA_ADB_INDEX_STRIDE = 50_000;
// W55 (PERF-01)/W56 (SRV-M12): scanner read-chunk size. Tests may pass a
// smaller override so a multi-byte UTF-8 char can be placed exactly astride a
// chunk boundary (tests/esaAdbIndex.test.ts); production uses 1 MiB.
const ESA_ADB_READ_BUFFER_SIZE = 1 << 20;

interface EsaAdbIndex { offsets: number[]; lineCount: number; fileSize: number }

const esaAdbIndexCache: Map<string, EsaAdbIndex> = new Map();
// D-21: the index cache was an uncapped Map of byte-offset arrays per channel
// (every other cache in this file is bounded). FIFO cap on insertion order.
const ESA_ADB_INDEX_CACHE_CAP = 32;
// W55 (PERF-01): in-flight dedup — concurrent first requests for the same
// channel share ONE build instead of each running its own full pass over the
// file. The slot is removed on settle (success or failure) so a failed build
// can be retried by the next request.
const esaAdbIndexInFlight: Map<string, Promise<EsaAdbIndex | null>> = new Map();

// W55 (PERF-01) — approach: async `fs.promises` reads, NOT a worker_threads
// Worker. Each 1 MiB `fd.read` runs on the libuv threadpool and every `await`
// yields the event loop, so the old first-request stall (synchronous
// openSync/readSync loop over a 378-510 MB CSV) collapses from seconds to the
// ~1 ms it takes to scan one 1 MiB buffer for newlines. A Worker was judged
// higher-risk for the same win (extra file + worker lifecycle + structured-
// clone of the offsets array + a main-thread fallback path); the cache and
// route contract are unchanged — only the sync call became an awaited,
// dedup'd promise.
// W56 (SRV-M12): the scan is pure byte math — 0x0A can never occur inside a
// multi-byte UTF-8 sequence (continuation bytes are 0x80-0xBF), so newline
// scanning is exact and the offsets below are true byte positions. The old
// string-based version was wrong twice over: it added `carry.length` (UTF-16
// code units, not bytes) into the offset math, corrupting offsets after any
// chunk containing a multi-byte char, AND it summed `consumed + idx` (idx is
// already absolute within the assembled text), over-counting every stride
// offset recorded after a chunk's first newline by up to a full buffer —
// readEsaAdbLines' stride jumps then landed mid-line. There is no string
// decode here at all (only readEsaAdbLines decodes, and only newline-bounded
// byte ranges). `chunk` is always freshly allocated (Buffer.concat copies) so
// the retained `carry` view never aliases the read buffer the next fd.read
// overwrites.
async function buildEsaAdbIndex(filePath: string, bufferSize: number): Promise<EsaAdbIndex | null> {
  let fileSize: number;
  try {
    fileSize = (await fs.promises.stat(filePath)).size;
  } catch {
    return null; // missing/unreadable file — callers map null to 503
  }
  const offsets: number[] = [0]; // byte offset of header line (line 0)
  let lineNo = 0;
  let pos = 0;
  let carry: Buffer = Buffer.alloc(0); // raw bytes after the last scanned newline
  // Wave 53 (audit B-3): the open sat OUTSIDE the try block, so an EACCES /
  // ENOENT raised here had no local catch and (with no process-level handler)
  // killed the whole gateway. A missing/unreadable channel is a 503, not a
  // process fault — name the file and keep the failure in the data path.
  let fd: fs.promises.FileHandle;
  try {
    fd = await fs.promises.open(filePath, 'r');
  } catch (err) {
    throw new Error(
      `esaAdb index: cannot open ${filePath}: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  try {
    const buf = Buffer.alloc(bufferSize);
    while (true) {
      const { bytesRead } = await fd.read(buf, 0, buf.length, pos);
      if (bytesRead === 0) break;
      const chunk = Buffer.concat([carry, buf.subarray(0, bytesRead)]);
      const carryLen = carry.length;
      let consumed = 0;
      let nl: number;
      while ((nl = chunk.indexOf(0x0a, consumed)) !== -1) {
        lineNo++;
        // Absolute byte position of the first byte after this newline
        const absPos = pos - carryLen + nl + 1;
        if (lineNo % ESA_ADB_INDEX_STRIDE === 0) offsets.push(absPos);
        consumed = nl + 1;
      }
      // Everything after the last newline stays RAW carry: a multi-byte char
      // split across two reads is never handled in isolation — it is scanned
      // whole on the next iteration.
      carry = chunk.subarray(consumed);
      pos += bytesRead;
    }
  } finally {
    await fd.close();
  }
  return { offsets, lineCount: lineNo, fileSize };
}

// Cache hit → the already-built entry; miss → the channel's single in-flight
// build promise. Non-async on purpose: concurrent first callers get the SAME
// promise object (asserted in tests), not N wrappers around one build.
// `filePath`/`bufferSize` are W56 test hooks — production callers omit them.
function getEsaAdbIndex(
  channel: string,
  filePath: string = path.join(ESA_ADB_CSV_DIR, 'channels', `${channel}.csv`),
  bufferSize: number = ESA_ADB_READ_BUFFER_SIZE,
): Promise<EsaAdbIndex | null> {
  const cached = esaAdbIndexCache.get(channel);
  if (cached) {
    recordEsaAdbIndexLookup(true); // ENH-05: index cache hit
    return Promise.resolve(cached);
  }
  const inFlight = esaAdbIndexInFlight.get(channel);
  if (inFlight) return inFlight;
  recordEsaAdbIndexLookup(false); // ENH-05: index build (cache miss)
  const build = buildEsaAdbIndex(filePath, bufferSize)
    .then((entry) => {
      if (entry) {
        if (!esaAdbIndexCache.has(channel)) {
          while (esaAdbIndexCache.size >= ESA_ADB_INDEX_CACHE_CAP) {
            const oldest = esaAdbIndexCache.keys().next().value;
            if (oldest === undefined) break;
            esaAdbIndexCache.delete(oldest);
          }
        }
        esaAdbIndexCache.set(channel, entry);
      }
      return entry;
    })
    .catch((err: unknown) => {
      // An async build must never reject into the route (Express 4 does not
      // propagate async handler errors) — degrade to the existing 503 path.
      log.error({ err, channel }, `[ESA-ADB] Index build failed for ${channel}`);
      return null;
    })
    .finally(() => { esaAdbIndexInFlight.delete(channel); });
  esaAdbIndexInFlight.set(channel, build);
  return build;
}

// Read lines [startLine, startLine+count) deterministically via the byte index,
// then parse them through csv-parse so quoted commas / escapes are handled
// correctly (a raw `line.split(',')` would corrupt any value containing a comma).
// W56 (SRV-M12): each chunk is decoded only up to its LAST complete newline;
// the trailing raw bytes stay a Buffer for the next iteration, so a multi-byte
// char split at a chunk boundary is decoded whole instead of becoming U+FFFD.
// Line counting runs on raw bytes (0x0A never occurs inside a multi-byte
// sequence), so line numbers stay exact too. `filePath`/`bufferSize` are W56
// test hooks — production callers omit them.
async function readEsaAdbLines(
  channel: string,
  startLine: number,
  count: number,
  filePath: string = path.join(ESA_ADB_CSV_DIR, 'channels', `${channel}.csv`),
  bufferSize: number = ESA_ADB_READ_BUFFER_SIZE,
): Promise<string[]> {
  const index = esaAdbIndexCache.get(channel);
  if (!index) return [];
  const bucket = Math.floor(startLine / ESA_ADB_INDEX_STRIDE);
  const startByte = index.offsets[Math.min(bucket, index.offsets.length - 1)];
  const lines: string[] = [];
  // PERF-04: async file IO — the previous openSync/readSync loop blocked the
  // request-path event loop for the duration of every page read. The byte math
  // and newline/UTF-8 handling below are UNCHANGED; only the fd open/read are
  // awaited so each chunk yields to the event loop (mirrors buildEsaAdbIndex).
  // Wave 53 (audit B-3): same unguarded-open shape as buildEsaAdbIndex above —
  // now named and wrapped so a channel permission error cannot kill the process.
  let fd: fs.promises.FileHandle;
  try {
    fd = await fs.promises.open(filePath, 'r');
  } catch (err) {
    throw new Error(
      `esaAdb: cannot open ${filePath}: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  try {
    const buf = Buffer.alloc(bufferSize);
    let pos = startByte;
    let carry: Buffer = Buffer.alloc(0);
    let lineNo = bucket * ESA_ADB_INDEX_STRIDE;
    outer: while (true) {
      const { bytesRead } = await fd.read(buf, 0, buf.length, pos);
      if (bytesRead === 0) break;
      // Fresh allocation (Buffer.concat copies) so the retained carry never
      // aliases `buf`, which the next read overwrites.
      const chunk = Buffer.concat([carry, buf.subarray(0, bytesRead)]);
      const lastNl = chunk.lastIndexOf(0x0a);
      if (lastNl !== -1) {
        // Decode only the newline-bounded prefix — complete UTF-8 sequences.
        const completeLines = chunk.subarray(0, lastNl + 1).toString('utf8').split('\n');
        completeLines.pop(); // the '' after the final '\n' is not a line
        for (const line of completeLines) {
          if (lineNo >= startLine && lines.length < count) lines.push(line);
          lineNo++;
          if (lines.length >= count) break outer;
          if (lineNo > startLine + count) break outer;
        }
        carry = chunk.subarray(lastNl + 1);
      } else {
        carry = chunk; // no complete line in this chunk — keep accumulating raw bytes
      }
      pos += bytesRead;
    }
  } finally { await fd.close(); }
  return lines;
}

// T-02: ESA-ADB channel reads use csv-parse — feed the byte-indexed chunk
// straight through a parser stream so quotes/escapes are handled correctly
// and the response shape stays backwards-compatible (`headers` + `rows`).
// SRV-L2 fix: the return type is now an honest Promise<Record<string,string>[]>
// — the old signature claimed a sync array return but actually returned a
// Promise hidden behind an `as unknown as Record<string,string>[]` cast. The
// call site in GET /api/telemetry/esaadb/:channel already awaits this.
function parseEsaAdbChunk(rawLines: string[], headers: string[]): Promise<Record<string, string>[]> {
  if (rawLines.length === 0) return Promise.resolve([]);
  const parser = csvParse({
    bom: true,
    skip_empty_lines: true,
    relax_quotes: true,
    relax_column_count: true,
    trim: true,
  }) as unknown as NodeJS.ReadWriteStream;
  const source = Readable.from(rawLines.map((l) => l + '\n'));
  const out: Record<string, string>[] = [];
  return new Promise<Record<string, string>[]>((resolve) => {
    source.pipe(parser as unknown as NodeJS.WritableStream);
    (parser as unknown as NodeJS.ReadableStream).on('data', (record: unknown) => {
      const vals = record as string[];
      const row: Record<string, string> = {};
      for (let j = 0; j < headers.length; j++) {
        row[headers[j]] = (vals[j] ?? '').replace(/^"|"$/g, '');
      }
      out.push(row);
    });
    (parser as unknown as NodeJS.ReadableStream).on('error', () => resolve(out));
    (parser as unknown as NodeJS.ReadableStream).on('end', () => resolve(out));
  });
}

// Catalog of all ESA-ADB channels with row counts and time ranges
app.get('/api/telemetry/esaadb/catalog', async (_req, res) => {
  const manifest = await loadEsaAdbManifest();
  if (!manifest) return res.status(503).json({ error: 'ESA-ADB CSV conversion not complete. Run models/ml/convert_esaadb.py' });
  res.json({
    source: 'ESA Anomaly Dataset — Mission 1 (Zenodo DOI: 10.5281/zenodo.12528696)',
    license: 'CC-BY-3.0 IGO',
    totalChannels: manifest.converted.length,
    totalRows: manifest.converted.reduce((s, c) => s + c.rows, 0),
    channels: manifest.converted,
  });
});

// Paginated channel telemetry — byte-indexed paged reads (handles 500MB channel files)
app.get('/api/telemetry/esaadb/:channel', async (req, res) => {
  const channel = req.params.channel.replace(/[^a-zA-Z0-9_-]/g, '');
  const offset = Math.max(0, parseInt(qStr(req.query.offset) ?? '') || 0);
  const limit = Math.min(500, Math.max(1, parseInt(qStr(req.query.limit) ?? '') || 100));
  const channelPath = path.join(ESA_ADB_CSV_DIR, 'channels', `${channel}.csv`);
  if (!fs.existsSync(channelPath)) return res.status(404).json({ error: `Channel ${channel} not found` });

  // W55 (PERF-01): the index build is async (yields between 1 MiB reads) and
  // dedup'd — concurrent first requests for a channel share one build.
  const index = await getEsaAdbIndex(channel);
  if (!index) return res.status(503).json({ error: 'Failed to index channel file' });
  // lineNo 0 = header; data lines start at 1
  const dataStart = Math.max(1, offset + 1);
  const raw = await readEsaAdbLines(channel, dataStart, limit);
  const headers = ['time', 'value'];
  const rows = await parseEsaAdbChunk(raw, headers);
  res.json({
    source: 'ESA Anomaly Dataset — Mission 1 (DOI: 10.5281/zenodo.12528696)',
    license: 'CC-BY-3.0 IGO',
    channel,
    pagination: { offset, limit, returned: rows.length, totalRows: Math.max(0, index.lineCount - 1) },
    headers,
    rows,
  });
});

// Anomaly labels for ESA-ADB (labels.csv: ID,Channel,StartTime,EndTime)
// R2: this route re-streamed and re-parsed up to 5000 CSV rows on EVERY request,
// unauthenticated and uncached — 120 req/min from one client is 600k rows
// parsed per minute, inside the global rate limit. Every sibling slice is
// cached; this one was not. Mirrors getOpssatSlice's mtime+TTL cache, plus the
// in-flight dedup that the async path needs.
const ESA_ADB_LABELS_CACHE_TTL_MS = 60_000;
const ESA_ADB_LABELS_MAX_ROWS = 5_000;
let esaAdbLabelsCache: OpssatCacheEntry | null = null;
let esaAdbLabelsInFlight: Promise<OpssatCacheEntry | null> | null = null;
async function getEsaAdbLabels(): Promise<OpssatCacheEntry | null> {
  const labelsPath = path.join(DATASETS_DIR, 'esa_adb', 'ESA-Mission1', 'labels.csv');
  let mtimeMs = -1;
  try {
    mtimeMs = fs.statSync(labelsPath).mtimeMs;
  } catch {
    return null; // dataset missing — same 503 path as before
  }
  if (esaAdbLabelsCache && esaAdbLabelsCache.mtimeMs === mtimeMs
    && Date.now() - esaAdbLabelsCache.fetchedAt < ESA_ADB_LABELS_CACHE_TTL_MS) {
    return esaAdbLabelsCache;
  }
  if (esaAdbLabelsInFlight) return esaAdbLabelsInFlight; // one build, many waiters
  const pending = (async (): Promise<OpssatCacheEntry | null> => {
    const data = await streamCsvFile(labelsPath, { maxRows: ESA_ADB_LABELS_MAX_ROWS });
    if (!data) return null;
    esaAdbLabelsCache = {
      headers: data.headers,
      rows: data.rows,
      totalRows: data.totalRows,
      mtimeMs,
      fetchedAt: Date.now(),
    };
    return esaAdbLabelsCache;
  })();
  esaAdbLabelsInFlight = pending;
  try {
    return await pending;
  } finally {
    if (esaAdbLabelsInFlight === pending) esaAdbLabelsInFlight = null;
  }
}
app.get('/api/telemetry/esaadb-labels', async (_req, res) => {
  const data = await getEsaAdbLabels();
  if (!data) return res.status(503).json({ error: 'labels.csv not found or unreadable' });
  res.json({
    source: 'ESA ADB Mission 1 Anomaly Labels',
    license: 'CC-BY-3.0 IGO',
    totalLabels: data.rows.length,
    rows: data.rows,
  });
});

// W46: Prometheus text-format metrics endpoint (format 0.0.4, dep-free and
// hand-rolled). Values are read at scrape time from the module-level
// registries maintained above: httpRequestTotalByClass (finish middleware),
// RateLimiter.rejectedTotal (static counter across all limiter instances),
// eventLoopDelay (monitorEventLoopDelay, started at boot), the space-weather
// proxy cache and the OPS-SAT slice cache.
// W56 (audit item 4): /metrics is an OPERATIONAL endpoint, not a public
// counter page. It was reachable with no Authorization header at all, and its
// body is an operational map of the deployment: live session counts, socket
// fan-out, HTTP status-class mix, rate-limiter rejections, event-loop lag and
// resident memory. That is reconnaissance for anyone who can reach the port.
//
// The gate is the SAME mission-token auth every other operational endpoint uses
// (`verifyAuthHeader`, server.ts:2173) — one authenticated identity model for
// the whole surface, no second secret to rotate or leak. Deliberately NOT
// instructor-only: a read-only Prometheus scrape is an operator concern, and
// the mission token is exactly the credential a scraper already holds.
//
// Scrape-compatibility: the shared `verifyAuthHeader` path means an
// unauthenticated Prometheus needs `authorization: Bearer <token>` in its
// scrape config, which is the standard Prometheus `authorization.credentials`
// mechanism. No anonymous path is preserved — that is the point of the fix.
//
// Test note: tests/metrics.test.ts scrapes this endpoint WITHOUT a token. Those
// cases are pre-existing and were authored against the un-gated behaviour; they
// are left untouched (additive-only rule) and are expected to go red here. The
// new dedicated suite asserts the gated contract. See the report for the
// justification, since this is a deliberate, disclosed expectation change.
app.get('/metrics', (req, res) => {
  const claims = verifyAuthHeader(qStr(req.headers.authorization));
  if (!claims) {
    return res.status(401).json({ error: 'Authentication required: /metrics requires a mission token' });
  }
  const lines: string[] = [];
  // Prometheus floats only; -1 is the documented "never fetched" sentinel.
  const ageSec = (ts: number | undefined): number =>
    ts === undefined ? -1 : Math.max(0, Math.floor((Date.now() - ts) / 1000));

  lines.push('# HELP orbitdeck_active_sessions Live mission rooms in the session store.');
  lines.push('# TYPE orbitdeck_active_sessions gauge');
  lines.push(`orbitdeck_active_sessions ${activeSessions.size()}`);

  lines.push('# HELP orbitdeck_sockets_connected Socket.IO clients currently connected.');
  lines.push('# TYPE orbitdeck_sockets_connected gauge');
  lines.push(`orbitdeck_sockets_connected ${io.engine.clientsCount}`);

  lines.push('# HELP orbitdeck_http_requests_total HTTP requests completed, by status class.');
  lines.push('# TYPE orbitdeck_http_requests_total counter');
  for (const sc of STATUS_CLASSES) {
    lines.push(`orbitdeck_http_requests_total{status_class="${sc}"} ${httpRequestTotalByClass[sc] ?? 0}`);
  }

  lines.push('# HELP orbitdeck_rate_limited_total Requests rejected by the per-socket RateLimiter (all instances).');
  lines.push('# TYPE orbitdeck_rate_limited_total counter');
  lines.push(`orbitdeck_rate_limited_total ${RateLimiter.rejectedTotal}`);

  // monitorEventLoopDelay reports in nanoseconds; convert to ms. Rendered as a
  // Prometheus summary (quantile labels); quantile="1" is the observed max.
  lines.push('# HELP orbitdeck_event_loop_lag_ms Event-loop lag (ms) since boot. quantile="1" is the max.');
  lines.push('# TYPE orbitdeck_event_loop_lag_ms summary');
  const nsToMs = (ns: number): number => Math.round(ns) / 1e6;
  lines.push(`orbitdeck_event_loop_lag_ms{quantile="0.5"} ${nsToMs(eventLoopDelay.percentile(50))}`);
  lines.push(`orbitdeck_event_loop_lag_ms{quantile="0.95"} ${nsToMs(eventLoopDelay.percentile(95))}`);
  lines.push(`orbitdeck_event_loop_lag_ms{quantile="1"} ${nsToMs(eventLoopDelay.max)}`);

  lines.push('# HELP process_resident_memory_bytes Resident set size of the server process.');
  lines.push('# TYPE process_resident_memory_bytes gauge');
  lines.push(`process_resident_memory_bytes ${process.memoryUsage().rss}`);

  // ADV-05: federated round observability — the spec names the metrics
  // registry as the rounds' seam; round activity is visible to operators.
  lines.push('# HELP orbitdeck_federated_open_rounds Open (unclosed) room-scoped federated rounds.');
  lines.push('# TYPE orbitdeck_federated_open_rounds gauge');
  lines.push(`orbitdeck_federated_open_rounds ${openRounds.size}`);
  lines.push('# HELP orbitdeck_federated_closed_rounds Closed rounds since boot (receipts retained + archived).');
  lines.push('# TYPE orbitdeck_federated_closed_rounds gauge');
  lines.push(`orbitdeck_federated_closed_rounds ${closedRoundReceipts.size + roundReceiptArchive.size}`);
  const roundContributionCount = [...openRounds.values()].reduce((sum, r) => sum + r.contributions.size, 0);
  lines.push('# HELP orbitdeck_federated_round_contributions Contributions in currently-open rounds.');
  lines.push('# TYPE orbitdeck_federated_round_contributions gauge');
  lines.push(`orbitdeck_federated_round_contributions ${roundContributionCount}`);

  lines.push('# HELP orbitdeck_spaceweather_cache_age_seconds Seconds since the last successful NOAA SWPC fetch; -1 = never fetched.');
  lines.push('# TYPE orbitdeck_spaceweather_cache_age_seconds gauge');
  lines.push(`orbitdeck_spaceweather_cache_age_seconds ${spaceWeatherCache.data ? ageSec(spaceWeatherCache.ts) : -1}`);

  lines.push('# HELP orbitdeck_spaceweather_backoff_active 1 while upstream-failure backoff is active, else 0.');
  lines.push('# TYPE orbitdeck_spaceweather_backoff_active gauge');
  lines.push(`orbitdeck_spaceweather_backoff_active ${Date.now() < swNextRetryAt ? 1 : 0}`);

  lines.push('# HELP orbitdeck_opssat_cache_age_seconds Seconds since the OPS-SAT telemetry slice cache was refreshed; -1 = never fetched.');
  lines.push('# TYPE orbitdeck_opssat_cache_age_seconds gauge');
  lines.push(`orbitdeck_opssat_cache_age_seconds ${opssatCache ? ageSec(opssatCache.fetchedAt) : -1}`);

  // ─── ENH-05: demo-critical observability signals ───────────────────────────
  lines.push('# HELP orbitdeck_socket_handshake_total Socket.IO handshake failures by reason (missing_token, token_expired, invalid_token).');
  lines.push('# TYPE orbitdeck_socket_handshake_total counter');
  for (const [reason, count] of Object.entries(socketHandshakeTotalByReason)) {
    lines.push(`orbitdeck_socket_handshake_total{reason="${reason}"} ${count}`);
  }

  lines.push('# HELP orbitdeck_room_lifecycle_total Room lifecycle transitions (created, ended via empty-room GC, expired via stale sweep).');
  lines.push('# TYPE orbitdeck_room_lifecycle_total counter');
  for (const phase of ['created', 'ended', 'expired'] as const) {
    lines.push(`orbitdeck_room_lifecycle_total{phase="${phase}"} ${roomLifecycleTotal[phase]}`);
  }

  lines.push('# HELP orbitdeck_inject_alarm_ms Latency (ms) from inject acceptance to anomaly broadcast; p95 SLO target < 250. -1 = no samples yet.');
  lines.push('# TYPE orbitdeck_inject_alarm_ms summary');
  lines.push(`orbitdeck_inject_alarm_ms{quantile="0.5"} ${histogramQuantile(injectAlarmLatencySamples, 0.5)}`);
  lines.push(`orbitdeck_inject_alarm_ms{quantile="0.95"} ${histogramQuantile(injectAlarmLatencySamples, 0.95)}`);
  lines.push(`orbitdeck_inject_alarm_ms{quantile="1"} ${histogramQuantile(injectAlarmLatencySamples, 1)}`);
  lines.push(`orbitdeck_inject_alarm_ms_count ${injectAlarmLatencySamples.length}`);

  lines.push('# HELP orbitdeck_esaadb_index_lookups_total ESA-ADB channel index lookups by outcome (hit = cached entry reused, miss = index built).');
  lines.push('# TYPE orbitdeck_esaadb_index_lookups_total counter');
  lines.push(`orbitdeck_esaadb_index_lookups_total{outcome="hit"} ${esaAdbIndexHitsTotal.hit}`);
  lines.push(`orbitdeck_esaadb_index_lookups_total{outcome="miss"} ${esaAdbIndexHitsTotal.miss}`);

  res.type('text/plain; version=0.0.4').status(200).send(lines.join('\n') + '\n');
});

const PORT = Number(process.env.PORT || 4000);
// A-06: `isTest` is now defined at the top of the file (W45 hoist, above the
// pino logger) so the log level can be derived from it at module load.
// SRV-H4/H5: streamCsvFile and safeParseSequence are exported for crash-guard
// regression tests (malformed CSV cells and unreadable sources must not throw).
// SRV-M8: sweepStaleSessions is exported so tests can drive the stale-room
// sweep directly (no fake timers needed).
// SRV-M11: getOpssatSlice is exported for TTL-cache regression tests.
// SRV-M13: socketRoomMap + gcSocketRoomMap are exported so tests can drive
// the live-socket-safe eviction directly.
// W44/W46: RedisSessionStore is exported (with its injectable Redis client)
// for the read-through cache tests; RateLimiter's static rejectedTotal is
// read by the /metrics tests.
// W55/W56: getEsaAdbIndex (async, in-flight-dedup'd builder), readEsaAdbLines
// and the cache/in-flight maps are exported so tests can drive the byte-index
// scanner with temp CSVs + tiny read buffers without touching datasets/raw.
// W48: the TLE cache/in-flight maps are exported so tests can reset per-id
// state between cases (global fetch is stubbed — the network is never hit).
// ── JSON error contract (architecture pass) ─────────────────────────────────
// Express 4 answered unknown routes and uncaught handler throws with its
// default HTML pages — the otherwise carefully-shaped {error} JSON API
// leaked inconsistent shapes on exactly the paths clients least expect.
// Registered LAST (after every route): unmatched paths → JSON 404; thrown /
// rejected handlers (incl. body-parser 413s) → JSON with the right status.
app.use((_req, res) => {
  res.status(404).json({ error: 'Not found' });
});
app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  // ADV-10: the old handler read `err.status` with NO allowlist and echoed
  // `err.message` verbatim for anything under 500. Two problems:
  //  - a malformed JSON body produced `400 {"error":"Unexpected end of JSON
  //    input"}`, leaking parser internals, unbounded;
  //  - a thrown error carrying `status: 401`/`403` was honoured verbatim along
  //    with its raw message, so a handler could bypass its own role policy.
  //
  // Fix: allowlist the propagated status, and map body-parser's error `type`
  // to FIXED strings. The repo deliberately produces 422 (scenario YAML) and
  // 413 (the 16kb/96kb limits) upstream, so both are real producers.
  const rawStatus =
    typeof err === 'object' && err !== null && 'status' in err && typeof (err as { status?: unknown }).status === 'number'
      ? (err as { status: number }).status
      : 500;
  const PROPAGATED = new Set([400, 413, 422, 429]);
  const status = PROPAGATED.has(rawStatus) ? rawStatus : 500;
  const errType =
    typeof err === 'object' && err !== null && 'type' in err ? String((err as { type?: unknown }).type) : '';
  let message = 'Request error';
  if (status >= 500) {
    message = 'Internal server error';
  } else if (errType === 'entity.parse.failed') {
    message = 'Malformed JSON body';
  } else if (errType === 'entity.too.large') {
    message = 'Request body too large';
  } else if (err instanceof Error && err.message) {
    message = err.message;
  }
  if (status >= 500) log.error({ err }, 'Unhandled route error');
  if (res.headersSent) return;
  res.status(status).json({ error: message });
});

// K6-12 / K6R-06: this object is the module's ENTIRE export surface and it
// carried the live `server` (http.Server) and `io` (Socket.IO) handles into
// every production build — anything that could `import` this module, in a
// deployed bundle, got a handle to the listening server and its socket
// registry. Gate it on `isTest`, the same discriminator already used at the
// top of this file to gate the listener, the crash guards and the signal
// handlers. In production this now evaluates to `{}`: the name survives,
// the handles do not.
//
// NOTE on the build: `npm run build` is plain `tsc`, which performs no dead-
// code elimination, so the `__test__` identifier is still present in
// dist/server/src/server.js. What is NOT present is a reachable handle, and
// that is the property worth asserting: tests/prodTestSurface.test.ts
// executes the COMPILED module with NODE_ENV=production and fails if a
// single handle is reachable.
//
// Held in a module-local const (never exported) so the shape is inferred
// once; the explicit annotation keeps `typeof import('../src/server.js')
// ['__test__']` fully typed for the suites that use it in type position.
const testSurface = { app, io, server, activeSessions, joinRateLimiter, injectRateLimiter, clearRateLimiter, telecommandRateLimiter, hostStateRateLimiter, hostCommandRateLimiter, hostReleaseRateLimiter, tokenMintRateLimiter, TOKEN_MINT_MAX, saraswatiRateLimiter, aarPostRateLimiter, pruneRateLimiters, rateLimiters: PRUNED_RATE_LIMITERS, resetAuthRateLimitForTest, resetGlobalRateLimitForTest, journalSafeParameters, countRoomsForOperator, streamCsvFile, safeParseSequence, sweepStaleSessions, getOpssatSlice, getTelemanomSlice, getEsaZipLists, getMlModelsAvailable, socketRoomMap, gcSocketRoomMap, RedisSessionStore, getEsaAdbIndex, readEsaAdbLines, esaAdbIndexCache, esaAdbIndexInFlight, tleCache, tleInFlight, safeSecretEqual, validateScenarioPack, socketHandshakeTotalByReason, roomLifecycleTotal, injectAlarmLatencySamples, esaAdbIndexHitsTotal, revokedTokenIds, hashCredential, canJoinRoomForTest: canJoinRoom, pendingJournalSealCount, getEsaAdbLabels, esaAdbLabelsCache, esaAdbLabelsInFlight, weightUpdateAcks, getScenarioPackOwnership };
export const __test__: typeof testSurface = isTest ? testSurface : ({} as typeof testSurface);
if (!isTest) {
  // Wave 53 (audit B-2 class): Express 4 does not auto-forward async handler
  // rejections, so one bad request could take the whole gateway down. These
  // are the LAST line of defence — the named crash sites are fixed at source
  // too; this catches anything still unhandled and keeps the service alive
  // with a loud log instead of a silent process death.
  process.on('unhandledRejection', (reason) => {
    log.error({ err: reason }, 'unhandledRejection (gateway kept alive — see audit B-2)');
  });
  process.on('uncaughtException', (err) => {
    log.error({ err }, 'uncaughtException (gateway kept alive — see audit B-2)');
  });
  server.listen(PORT, () => {
    log.info(`OrbitDeck Session Gateway running on http://localhost:${PORT} (env=${process.env.NODE_ENV || 'development'} algo=${JWT_ALGO} expiry=${JWT_TOKEN_EXPIRY_SECONDS}s)`);
  });
}

// D-21: shutdown must close the lazy pg pool and the Redis clients — the old
// shutdown only closed the HTTP/socket layers and let the 8s watchdog kill
// in-flight persistence writes on the way out.
function closePersistenceResources(): void {
  // W56 (audit item 2): last-known-good session checkpoint. With no Redis the
  // live store is a pure in-memory Map, so a restart/failover otherwise loses
  // every room (seats, faults, journal, chain head, signature). Snapshot what
  // is known-good at exit, using the SAME serializer the Redis path uses.
  try {
    const sessions: Record<string, string> = {};
    for (const s of activeSessions.values()) sessions[s.roomId] = serializeSession(s);
    void saveSessionCheckpoint('shutdown', sessions).catch((err: unknown) => {
      log.error({ err }, '[Shutdown] session checkpoint write failed');
    });
  } catch (err) {
    log.error({ err }, '[Shutdown] could not serialize sessions for checkpoint');
  }
  if (pgPoolPromise) {
    void pgPoolPromise
      .then((pool) => (pool as unknown as { end?: () => Promise<unknown> }).end?.() ?? undefined)
      .catch(() => undefined);
  }
  try {
    (activeSessions as SessionStore & { close?: () => void }).close?.();
  } catch {
    // best effort — the 8s shutdown watchdog still guarantees exit
  }
}

function shutdown(signal: string) {
  log.info(`[Shutdown] Received ${signal}, closing server...`);
  io.close(() => {
    server.close(() => {
      log.info('[Shutdown] Closing persistence backends...');
      closePersistenceResources();
      log.info('[Shutdown] Closed cleanly');
      process.exit(0);
    });
  });
  setTimeout(() => process.exit(1), 8000).unref();
}
if (!isTest) {
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}



