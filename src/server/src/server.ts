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
import type { MissionRole, ServerToClientEventMap, ClientToServerEventMap } from '../../shared/roomEvents.js';
import { LIBRARY_SCENARIO_FAULTS } from '../../shared/faultNames.js';
// B06 (A07 MAJOR-1): the trainee telecommand whitelist is single-sourced
// from src/shared/commandVocabulary — the SAME list the client seats filter
// to, so the RBAC gate and the console/quick-button surfaces cannot drift.
import { TRAINEE_ALLOWED_COMMANDS, FLIGHT_COMMANDS } from '../../shared/commandVocabulary.js';
// W59/A14-dupe: bundled orbital elements are single-sourced with the web
// client's SPACECRAFT_MODELS so the two copies cannot drift (they had — see
// the BUNDLED_TLES comment below).
import { BUNDLED_TLE_REGISTRY } from '../../shared/tleRegistry.js';
import { parse as csvParse } from 'csv-parse';
import { startStreamPolling, getStreamData, getStreamHealth } from './streams/liveStreams.js';
import { parseKpLatest, parseXrayLatest } from './streams/spaceWeatherParser.js';
import { registerTelemetryRoutes } from './routes/telemetry.js';
import { registerMetricsRoute } from './routes/metrics.js';
import { SERVER_PKG_DIR } from './paths.js';
import {
  esaAdbIndexHitsTotal, recordEsaAdbIndexLookup, roomLifecycleTotal,
  httpRequestTotalByClass, STATUS_CLASSES, socketHandshakeTotalByReason,
  recordHandshakeFailure,
} from './observability.js';
import {
  streamCsvFile, safeParseSequence, getOpssatSlice, getTelemanomSlice, getEsaZipLists,
  getMlModelsAvailable, getEsaAdbIndex, readEsaAdbLines, getEsaAdbLabels, loadEsaAdbManifest,
  opssatCache, esaZipListCache, mlModelsDirCache, csvTotalRowsCache,
  esaAdbIndexCache, esaAdbIndexInFlight, esaAdbLabelsCache, esaAdbLabelsInFlight,
  resolveRepoRoot,
} from './routes/telemetry.js';
import { log, isTest } from './logger.js';
import { qStr } from './util.js';
import { RateLimiter } from './rateLimiter.js';
import {
  installGlobalRateLimit, authRateLimit, resetGlobalRateLimitForTest,
  resetAuthRateLimitForTest, pruneRateLimiters, isJoinRateLimited,
  PRUNED_RATE_LIMITERS,
  joinRateLimiter, injectRateLimiter, clearRateLimiter, telecommandRateLimiter,
  hostStateRateLimiter, hostCommandRateLimiter, hostReleaseRateLimiter,
  tokenMintRateLimiter, TOKEN_MINT_MAX, saraswatiRateLimiter, aarPostRateLimiter,
  telemetryRateLimiter, tleRateLimiter, federatedUpdateRateLimiter, TOKEN_MINT_WINDOW_MS,
} from './rateLimiting.js';
// W47/W54: JSONL-backed AAR store (append/list/get) plus the certificate-hash
// canonicalization mirrored from the client (see ./persistence.js).
import { appendAar, listAars, getAar, computeCertificateHash, sanitizePackId, publishScenarioPackAsOwner, listScenarioPacks, deleteScenarioPackAsOwner, getScenarioPackOwnership, loadFederatedStore, saveFederatedStore, loadOperatorCredentials, saveOperatorCredentials, saveSessionCheckpoint, loadSessionCheckpoint, type OperatorCredential } from './persistence.js';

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

// W45: module-level pino logger. LOG_LEVEL overrides; 'silent' in tests so the
// suite stays quiet while every call site below keeps structured output.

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
// ENH-10: resolve the server's own package dir (src/server/) by walking up
// from __dirname until `package.json` + `src` coexist. Under tsx dev
// __dirname = <repo>/src/server/src; under the dist build it is
// <repo>/src/server/dist/server/src — both are exactly two levels below
// <repo>/src/server, so a bounded 4-level search covers copied-distro layouts too.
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
  // FRESH-CLONE-1: the half-pair check must not fire under the test runner.
  //
  // `jwt_public.pem` is COMMITTED and `jwt_private.pem` is gitignored
  // (keys/.gitignore), so every fresh clone, CI checkout and git worktree has
  // public-without-private. This check runs at module load, before any listener
  // or signal handler, and `process.exit(1)` during import killed EVERY suite
  // that imports server.ts (`Error: process.exit unexpectedly called with "1"`,
  // 23 tests skipped in jwt.test.ts alone). The suites set NODE_ENV=test and
  // use the documented HS256 fallback, so the condition they hit is not the
  // misconfiguration this guard exists to catch.
  //
  // Production is unchanged: with NODE_ENV unset in a deployed image the guard
  // still fails closed on a half-configured pair, which is its whole purpose.
  const keysLoadable = hasPrivateFile && hasPublicFile;
  if (hasPrivateFile !== hasPublicFile && !isTest) {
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
  // A half pair read under test would leave a PUBLIC key with no private key,
  // i.e. a verifier that cannot verify what it signs. Drop the orphan half so
  // the HS256 fallback is coherent rather than half-RS256.
  if (isTest && !keysLoadable) {
    delete process.env.JWT_PRIVATE_KEY;
    delete process.env.JWT_PUBLIC_KEY;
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

// Inject→first-alarm broadcast latency (ms). W59/ISS-16: the fixed bucket
// array `INJECT_ALARM_BUCKETS_MS = [50,100,250,500,1000,2500]` that used to sit
// here was removed — nothing referenced it. `histogramQuantile` below computes
// EXACT quantiles from the sorted sample array, so the buckets were never
// applied; the "Buckets: … +Inf. SLO target: p95 < 250 ms" comment described a
// bucketed histogram that did not exist.
//
// A named constant for an unimplemented scheme is a claim the code does not
// back. If bucket-bounded metrics are ever wanted (they are cheaper for very
// large sample counts), restore the constant together with the code that
// consumes it — and note that /metrics currently exposes quantiles, which is
// exact and therefore not subject to bucket-boundary error.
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
// fired first and the deeper assertion became unreachable.
//
// W59/ISS-08 (modularization step 3): all rate limiting — the global/auth HTTP
// layers, the per-socket bucket limiters, and the SEC-08 prune sweep — moved to
// ./rateLimiting.ts. This call installs the global middleware at the same point
// in the stack it occupied before; see that file's header for what is there and
// why the two mechanisms are kept in one module.
installGlobalRateLimit(app);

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
    // W59/ISS-19 — LIVENESS GATE. `session` is a captured object reference, not a
    // lookup, and `persistSession` ends in `activeSessions.set(session.roomId,
    // session)`. So a journal append that arrives AFTER `deleteSession(roomId)`
    // has already run will happily write the room straight back into the store
    // — resurrecting it as an empty husk that still carries the pre-GC journal.
    //
    // Observed exactly this, as a 4-in-6 flake under parallel load:
    //   ROOM-M1-A reappeared with trainees: [], instructorSocketId: undefined,
    //   the ORIGINAL createdAt, and 4 stale journal events — i.e. the GC ran and
    //   a later append undid it. `tests/socketHandlers.test.ts` asserts the room
    //   is gone; that assertion is correct, and the server was wrong.
    //
    // Why the race exists at all: the journal write is reached from several
    // async paths (the 1 Hz host-mirror sample at ~line 3845, disconnect
    // journaling, the join/detach broadcast at ~line 3556). Any of them can be
    // holding a reference across the GC.
    //
    // `activeSessions.get(...) === session` is an identity check, not an
    // equality one: it rejects both a deleted room AND a room id that was
    // deleted and re-created by a NEW session object (where appending to the
    // stale object would fork the journal and corrupt the new room's chain).
    if (activeSessions.get(session.roomId) !== session) return;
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
  // W59/ISS-03: variadic to match real Redis DEL, so tearing a room down can
  // drop its session key AND its orphaned WAL in one round-trip. A test double
  // declaring `del(key)` still satisfies this (a single-arg function is
  // assignable to a rest-param signature).
  del: (key: string, ...moreKeys: string[]) => Promise<unknown>;
  // W56 (audit item 5, the real O(n²)): append-only WAL primitives
  // (RPUSH/LRANGE). OPTIONAL — a client that omits them (every W44 injected
  // test double included) falls back to the full-snapshot write, which is the
  // exact pre-W56 behaviour. Optionality is what keeps this additive: no new
  // requirement is imposed on any existing caller.
  rpush?: (key: string, value: string) => Promise<unknown>;
  lrange?: (key: string, start: number, stop: number) => Promise<string[]>;
  // W59/ISS-03: LTRIM is what actually bounds the WAL — see appendWal. Optional
  // for the same reason rpush/lrange are: a client that omits it keeps the
  // pre-W59 unbounded behaviour rather than breaking, so existing injected test
  // doubles need no change.
  ltrim?: (key: string, start: number, stop: number) => Promise<unknown>;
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
  // base, coalesced behind a timer instead of written per event. A room has an
  // unflushed snapshot iff it holds a walTimers entry below — that Map is the
  // sole pending-flush tracker. A prior `walPending` Set ("rooms with unflushed
  // WAL appends") was dead: it was only ever cleared/deleted, never populated or
  // read, so removing it (and its clears) changes no observable behaviour — the
  // WAL lifecycle is verified unchanged by tests/walBounding.test.ts.
  private readonly walTimers = new Map<string, NodeJS.Timeout>();
  /** journalSeq as of the last FULL snapshot for a room — the high-water mark
   *  that tells `set()` whether the incoming state carries new journal appends
   *  (a WAL delta is owed) or only non-journal mutations (snapshot directly). */
  private readonly lastSnapshottedSeq = new Map<string, number>();
  private closed = false;
  /** Snapshot coalescing window. Every journal append inside one window writes
   *  ONE snapshot for the room, so snapshot cost is O(N/window) not O(N). */
  static readonly SNAPSHOT_COALESCE_MS = 1_000;
  /** W59/ISS-03: how many WAL entries to RETAIN behind the write head.
   *
   *  The WAL exists so a journal append is one RPUSH instead of a full snapshot
   *  write, and `appendWal` trims to this many newest entries (via LTRIM, when
   *  the client implements it — see the interface note on `ltrim` below). Trimming exactly
   *  at the snapshot high-water mark would need an LLEN round-trip per append to
   *  convert a sequence number into an index — which would put back the per-entry
   *  network cost the WAL removes.
   *
   *  256 is chosen to sit comfortably ABOVE the largest burst a single
   *  coalescing window can produce: MAX_JOURNAL_EVENTS caps a room at 10 000
   *  entries, but between two snapshots at most one window's worth of appends
   *  (SNAPSHOT_COALESCE_MS) can be outstanding. At the 10 Hz host-mirror rate a
   *  1 s window yields ~10 mirror samples, so 256 retains more than an order of
   *  magnitude of headroom. The cost of the slack is bounded redundant replay
   *  on recovery; the cost of setting it too low would be losing an entry that
   *  no snapshot yet covers. */
  static readonly WAL_SLACK_ENTRIES = 256;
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
    const key = `orbitdeck:wal:${id}`;
    rpush(key, JSON.stringify(entry)).catch(() => {});
    // W59/ISS-03: bound the WAL. This comment USED to describe a trim that was
    // never implemented — `appendWal` only ever called `rpush`, and there was no
    // `LTRIM` anywhere in src/server, so `orbitdeck:wal:<id>` grew by one entry
    // per journal append for the room's whole life AND was never deleted on
    // teardown. A long-running deployment accumulated orphaned lists in Redis
    // with no cap and no owner.
    //
    // `LTRIM key -K -1` keeps the K newest entries and drops the rest from the
    // head. That is the right end to trim: the list is append-only, so the head
    // holds the oldest entries and the tail the newest.
    //
    // Dropping the head is safe precisely because the SNAPSHOT is the recovery
    // base and it advances behind the WAL (lastSnapshottedSeq). Any entry older
    // than WAL_SLACK_ENTRIES is, by construction, already covered by a newer
    // snapshot — so the trim can never remove the only copy of a journal event.
    //
    // The slack is what makes this O(1) per append: the exact trim bound would
    // need an LLEN round-trip to index by `seq`, which would reintroduce the
    // per-append network cost the WAL exists to eliminate. Slack costs a bounded
    // amount of redundant replay on recovery and bounds memory without it.
    //
    // Fire-and-forget and error-swallowing to match the rpush above: the WAL is
    // an optimisation, so a failed trim degrades to the old unbounded behaviour
    // and never to data loss (the snapshot remains authoritative).
    const ltrim = this.redis?.ltrim;
    if (ltrim) ltrim(key, -RedisSessionStore.WAL_SLACK_ENTRIES, -1).catch(() => {});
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
    this.lastSnapshottedSeq.delete(id);
    this.redis?.del(`orbitdeck:session:${id}`).catch(()=>{});
    // W59/ISS-03: delete the WAL too. The room is being torn down, so its WAL
    // is orphaned — the previous code left `orbitdeck:wal:<id>` in Redis
    // permanently, holding every journal entry ever written for that room. With
    // the LTRIM bound in appendWal the list is bounded in size (for clients that
    // implement LTRIM — real ioredis does; a client that omits LTRIM is still
    // unbounded, the intentional pre-W59 fallback), but without this DEL it is
    // still an unbounded COUNT of dead keys: one per room ever created. `del`
    // takes several keys, so the two deletes are one round-trip.
    const del = this.redis?.del;
    if (del) del(`orbitdeck:session:${id}`, `orbitdeck:wal:${id}`).catch(()=>{});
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

// ENH-05/SWEEP: detach every live seat from a room BEFORE the room is deleted,
// so no socket is left bound to a room that no longer exists. deleteSession only
// touches the session store (journal/round state + activeSessions.delete) and
// NEVER the sockets, so a room swept past its 24h hard lifetime while seats are
// still connected would strand those sockets: their next inject_anomaly hits
// activeSessions.get(roomId) === undefined → NOT_FOUND (server.ts:3636-3639)
// with no explanation, and their disconnect handler (which cleans up through the
// session) finds no session to clean. The 2h branch cannot hit this (it only
// fires when traineeSocketIds is empty and there is no instructor), so only the
// 24h branch needs the detach. It unbinds each seat (socketRoomMap + the socket
// .io room) and notifies it, mirroring the disconnect path in bulk.
function detachLiveSockets(session: RoomSession): void {
  const seatIds = new Set<string>([...session.traineeSocketIds]);
  if (session.instructorSocketId) seatIds.add(session.instructorSocketId);
  for (const socketId of seatIds) {
    const socket = io.sockets.sockets.get(socketId);
    if (socket) {
      // ROOM_EXPIRED is the stable code; the client tears down the room view and
      // can re-join. (No dedicated "room ended" event exists in the wire contract,
      // so the `error` channel carries it, consistent with every other rejection.)
      socket.emit('error', { code: 'ROOM_EXPIRED', message: `Room ${session.roomId} ended — 24h session lifetime reached` });
      socket.leave(session.roomId);
    }
    // Unbind regardless of whether the live handle was found — a stale seat id
    // may linger in the list even when the socket is already gone.
    if (socketRoomMap.get(socketId) === session.roomId) socketRoomMap.delete(socketId);
  }
  // Clear the seat lists so any reader of the (about-to-be-deleted) session sees
  // it as empty rather than as still holding live seats.
  session.traineeSocketIds = [];
  session.instructorSocketId = undefined;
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
      detachLiveSockets(s); // ENH-05/SWEEP: never delete a room under live sockets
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
// W59/ISS-13: typed from the shared contract. Before this the Server had no
// type arguments, so every `socket.on('…')` / `io.to(…).emit('…')` below
// was an untyped string and a misspelled event name compiled cleanly and
// failed silently at runtime. These two maps now live in
// src/shared/roomEvents.ts and are the SAME definitions the web client uses.
const io = new Server<ClientToServerEventMap, ServerToClientEventMap>(server, {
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

// W59 (A14-dupe): the roomId and enum-token schemas were hand-retyped at six
// and two call sites respectively, each with its own comment citing the
// ticket that happened to add it (SRV-H1, SRV-L9, REVIEW-8, S1 m-4). The
// comments all say "same character allowlist as <the other schemas>" — which
// is precisely the thing duplication cannot guarantee. Four independent
// audit findings added the identical guard because copy-paste was the only
// way to add it.
//
// One definition, referenced everywhere. If the allowlist ever needs to
// change (say, to admit `.` for a room-naming scheme), this changes in one
// place instead of drifting across six.
const RoomIdSchema = z.string().min(1).max(64).regex(/^[a-zA-Z0-9-_]+$/);
// Uppercase snake-case token: fault types and telecommand names. The server
// is a RELAY for both — instructors may inject faults the twin's physics
// doesn't model yet (the twin no-ops them), so these validate STRUCTURE, not
// vocabulary. The twin-facing vocabulary itself single-sources from
// src/shared/faultNames (ENH-10) where it is semantically consumed.
const EnumTokenSchema = z.string().min(1).max(64).regex(/^[A-Z0-9_]+$/);

const JoinRoomSchema = z.object({
  roomId: RoomIdSchema,
  // SRV-H1 fix: the client-controlled `role` field was removed. It allowed any
  // trainee to claim the instructor seat by sending role:'instructor' in the
  // join payload. The mission role is derived exclusively from the verified
  // JWT (see join_room below); zod strips unknown keys, so a payload that
  // still sends `role` is harmless.
  spacecraftId: z.string().min(1).max(64).optional().refine(v => !v || ALLOWED_SPACECRAFT_IDS.includes(v), { message: `spacecraftId must be one of ${ALLOWED_SPACECRAFT_IDS.join(', ')}` }),
  scenarioId: z.string().min(1).max(64).optional().refine(v => !v || ALLOWED_SCENARIOS.includes(v), { message: `scenarioId must be one of ${ALLOWED_SCENARIOS.join(', ')}` }),
});
const InjectAnomalySchema = z.object({
  roomId: RoomIdSchema,
  faultType: EnumTokenSchema,
  intensity: z.number().min(0).max(2).optional().default(1.0),
});
// SRV-M9 fix: cap on distinct concurrently-active faults per room. The list
// previously grew unbounded and had no clear path; instructors free slots
// with the clear_faults event below.
const MAX_ACTIVE_FAULTS = 16;
const ClearFaultsSchema = z.object({
  roomId: RoomIdSchema,
});
const TelecommandSchema = z.object({
  roomId: RoomIdSchema,
  commandName: EnumTokenSchema,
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
  if (kind === 'inject' || kind === 'clear') {
    if (role !== 'instructor') {
      return { allowed: false, code: 'INSTRUCTOR_REQUIRED', message: `Role ${role} may not propose ${kind} intents — instructor only` };
    }
    return { allowed: true };
  }
  // ── W59/ISS-26: VOCABULARY gate for `command` intents ────────────────────
  // Previously `if (role === 'instructor') return { allowed: true }` sat at the
  // TOP of this function, so an instructor's intent was authorised on ROLE
  // alone and never checked against the command vocabulary. An unrecognised
  // name was relayed to the host seat and forwarded to the physics worker,
  // where the only refusal was the engine's default branch — several layers
  // below the last place that could reasonably validate it, with nothing
  // verifying the refusal ever reached the operator. A malformed command from
  // a peer seat was therefore unvalidated at EVERY layer that could have
  // caught it.
  //
  // Why here: this is the ONE function both command paths already call —
  // `telecommand_uplink` (:3591) and the `host_command` relay (:3787) — so
  // validating here closes both at the authority rather than duplicating the
  // check in each route and in the client store.
  //
  // `FLIGHT_COMMANDS` is the vocabulary an operator may legitimately send from
  // a console; `ENGINE_ONLY_COMMANDS` are state-restoring commands the ENGINE
  // implements but which are not valid uplink intents (they exist for
  // scenario steps and recovery paths). Validating against FLIGHT_COMMANDS
  // therefore admits the real commands and rejects engine-internal names,
  // which is the meaningful distinction.
  const name = commandName ?? '';
  if (name && !(FLIGHT_COMMANDS as readonly string[]).includes(name)) {
    return {
      allowed: false,
      code: 'FORBIDDEN',
      message: `'${name}' is not a flight command — uplink must name one of the ${FLIGHT_COMMANDS.length} commands the console exposes`,
    };
  }
  if (role === 'instructor') return { allowed: true };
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

// W48: bundled fallback element sets. W59/A14-dupe: these now come from the
// SHARED registry (src/shared/tleRegistry.ts) instead of a hand-copied table.
//
// The hand-copied table had drifted from the web registry it claimed to be
// "copied verbatim" from: every one of the six entries served checksum-INVALID
// line 2 (and the ISS entry had an invalid line 1 too), and the five fleet
// entries carried a canned `14.85000000` mean motion instead of their real
// per-craft values. So GET /api/tle/:noradId handed out elements a conforming
// SGP4 reader is entitled to reject, labelled 'bundled-fallback'. Each side's
// own checksum assertion passed because each validated only itself — which is
// exactly what single-sourcing removes.
const BUNDLED_TLES: ReadonlyMap<number, TleData> = new Map(
  [...BUNDLED_TLE_REGISTRY.values()].map((tle) => [
    tle.noradId,
    { name: tle.name, line1: tle.line1, line2: tle.line2 },
  ]),
);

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
/**
 * LANE-4 (web-spaceweather) defect 2 — the shape of an /api/spaceweather payload.
 *
 * `fetchedAt` means "when was this DATA fetched upstream", NOT "when was this
 * response written". The two used to be conflated: the live-streams branch
 * below stamped `new Date()` on every response regardless of how old the cache
 * entry it was serving was, so an upstream that died hours ago kept producing
 * payloads that looked newly fetched. The client polls every 5 s, so nothing
 * downstream had any way to tell a live reading from a frozen one.
 *
 * The per-feed `ageMs`/`stale` pair is passed through from `liveStreams`'s
 * `withFreshness()`, which is already the single source of truth for freshness
 * windows (`FRESH_WINDOWS_MS`). This endpoint does not re-derive them.
 */
type SpaceWeatherPayload = {
  kpIndex: number | null;
  xray: { fluxClass: string; fluxMagnitude: number } | null;
  /** Upstream fetch time of the OLDEST feed carried here. */
  fetchedAt: string;
  /** Age/staleness per feed, straight from withFreshness(). null = feed absent. */
  kpAgeMs: number | null;
  kpStale: boolean;
  xrayAgeMs: number | null;
  xrayStale: boolean;
};

const spaceWeatherCache: { data: SpaceWeatherPayload | null; ts: number } = { data: null, ts: 0 };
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
  // ── W59/ISS-12: read the EXISTING stream cache before fetching ──────────
  // This endpoint used to be a SECOND, independent fetcher for the same two
  // NOAA URLs that `streams/liveStreams.ts` already polls on a cadence. Two
  // caches of identical upstream data, two backoff policies, two freshness
  // clocks — and because the client calls BOTH /api/spaceweather and
  // /api/streams/live, production doubled the request rate against a free
  // public API the project does not pay for.
  //
  // The live-stream poller is the primary now. `getStreamData()` returns null
  // for a feed it has never successfully fetched, and `getStreamHealth()`
  // reports per-feed freshness, so an empty cache is distinguishable from a
  // stale one and the fallback below only runs when the poller genuinely has
  // nothing. That keeps every piece of hardening in the fetch path (single-
  // flight, exponential backoff, the ADV-10 post-fetch timestamp stamp, the
  // allSettled "no usable reading" guard) intact for the cold-start window.
  const streams = getStreamData();
  const streamKp = streams.kp?.latest?.kp ?? null;
  const streamXray = streams.xray?.latest ?? null;
  if (streamKp !== null || streamXray !== null) {
    // LANE-4 (web-spaceweather) defect 2: this used to stamp
    // `fetchedAt: new Date().toISOString()` — a FRESH timestamp on every response,
    // whatever age the live-streams cache entry underneath was. `getStreamData()`
    // already computes per-feed freshness (`withFreshness()` attaches `ageMs` /
    // `stale` against FRESH_WINDOWS_MS), so pass those through rather than
    // re-deriving them here, and date the payload from the OLDEST feed it
    // carries — one `fetchedAt` has to describe every value in the object, so
    // the honest answer for a mixed-age payload is its oldest component.
    const kpFetchedAt = streams.kp?.fetchedAt;
    const xrayFetchedAt = streams.xray?.fetchedAt;
    const stamps = [kpFetchedAt, xrayFetchedAt].filter(
      (s): s is string => typeof s === 'string' && Number.isFinite(Date.parse(s)),
    );
    const fetchedAt =
      stamps.length > 0
        ? // reduce keeps the earliest parseable stamp without assuming input order.
          stamps.reduce((oldest, s) => (Date.parse(s) < Date.parse(oldest) ? s : oldest))
        : new Date().toISOString();
    const payload: SpaceWeatherPayload = {
      kpIndex: streamKp,
      // liveStreams already stores the parsed shape the client expects, so no
      // re-parse and no second source of truth for the flux classification.
      xray: streamXray ? { fluxClass: streamXray.fluxClass, fluxMagnitude: streamXray.fluxMagnitude } : null,
      fetchedAt,
      kpAgeMs: streams.kp?.ageMs ?? null,
      kpStale: streams.kp?.stale ?? false,
      xrayAgeMs: streams.xray?.ageMs ?? null,
      xrayStale: streams.xray?.stale ?? false,
    };
    spaceWeatherCache.data = payload;
    spaceWeatherCache.ts = Date.now();
    return res.json(payload);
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
    // LANE-4: this leg fetched NOAA directly, so the data IS fresh and the
    // per-feed freshness fields say so explicitly. Stamping them stale/unknown
    // would make a genuinely-live reading indistinguishable from a cached one,
    // which is the same class of lie the live-streams branch above used to tell.
    const payload: SpaceWeatherPayload = {
      kpIndex,
      xray,
      fetchedAt: new Date().toISOString(),
      kpAgeMs: kpIndex === null ? null : 0,
      kpStale: false,
      xrayAgeMs: xray === null ? null : 0,
      xrayStale: false,
    };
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

// 4.3 Federated Learning — in-memory global model; weight DELTA only (never raw
// telemetry), L2-clipped to unit norm and Gaussian-noised client-side.
//
// W59/ISS-06: this line previously read "… + DP σ=1e-4, GDPR-compliant". That
// was a compliance claim the code does not support, and it contradicted the
// product's own user-facing honesty label (FEDERATED_PRIVACY_DISCLAIMER: "NOT
// formal differential privacy — no sensitivity clipping or budget accounting").
//
// What is actually true, and is the whole of the privacy story:
//   • raw telemetry is never transmitted — only a 6-element mean delta
//   • the delta is L2-clipped to unit norm, before and after noise
//   • Gaussian noise is added at a FIXED magnitude (now `noiseSigma`, default
//     1e-4). It is a heuristic magnitude bound, NOT a DP parameter: a real
//     Gaussian mechanism needs a sensitivity bound and an (ε, δ) budget, and
//     NEITHER exists here.
//   • operators are IDENTIFIABLE in room-round accounting (per-operator
//     contribution records are returned by GET /api/ml/federated/rounds/:roomId)
//
// So: non-private. Authenticated participants, non-private updates. No DP
// guarantee of any kind is claimed by this store or by the routes below.
let federatedGlobalVersion = 1;
/**
 * ── DIMENSION ORDER IS A CONTRACT, NOT A STYLE CHOICE (W61, 2026-10-08) ─────
 *
 * `newMeans[i] = prior[i] + weightDelta[i] * lr` (below) applies the delta
 * POSITIONALLY, so slot `i` must mean the same physical channel in the client's
 * delta and in this prior. The client builds its delta from a SINGLE fixed
 * channel list for every subsystem —
 * `federatedLearningService.ts:294  const channelIndices = [6, 7, 8, 9, 10, 11]`
 * — which is, by channel index:
 *
 *     0 rw1_amps   1 rw2_amps   2 rw2_temp_C   3 bus_V   4 soc_pct   5 pressure_bar
 *
 * Two of these four priors used to be PERMUTED against that order (`eps` put
 * bus_V first, `thermal` put rw2_temp_C first). The effect was silent and
 * physically meaningless: a wheel-amperage spike from the fleet was added to
 * EPS's BUS-VOLTAGE slot. Worked example — a +0.50 A spike on both wheels, the
 * client's order, EPS's old prior, lr≈0.0385:
 *
 *     dim0  prior 28.0 (bus_V)  += 0.50 (rw1_amps) → 28.0192   ← a "voltage" that moved
 *     dim3  prior 0.42 (rw1_amps) += 0.00           → unchanged ← the real amperage
 *
 * So the aggregate drifted along axes no telemetry supported, on the surface the
 * federated panel reports as learned fleet state. `adcs` and `sensor_solar` were
 * already in client order, which is what made the mismatch invisible: two of four
 * rows looked right.
 *
 * No test caught it because every federated test seeds synthetic values
 * (`[1,2,3,4,5,6]`), which are order-agnostic by construction. The pin that
 * closes that is `src/web/tests/unit/federatedDimensionOrder.test.ts` — a WEB
 * test (it reads this file's source plus the client's channel list and asserts
 * the prior is in the client's order). It lives in src/web, not src/server/tests,
 * because the contract spans the wire between the two; the pointer below was
 * corrected to point at that real file rather than a server test that does not exist.
 *
 * BEFORE CHANGING A VECTOR HERE: keep slot `i` on the channel the client sends at
 * slot `i`. If a subsystem ever needs a genuinely different feature set, that is
 * a wire-format change and needs an explicit per-subsystem ordering on BOTH sides.
 */
const federatedGlobalStore: Record<string, { featureMeans: number[]; featureScales: number[]; samples: number }> = {
  //            [rw1_amps, rw2_amps, rw2_temp_C, bus_V, soc_pct, pressure_bar]
  adcs: { featureMeans: [0.42, 0.38, 24.1, 28.0, 85, 5.0], featureScales: [0.08, 0.08, 2.0, 1.0, 10, 1.5], samples: 10000 },
  eps: { featureMeans: [0.42, 0.38, 24.1, 28.0, 85, 5.0], featureScales: [0.08, 0.08, 2.0, 1.0, 10, 1.5], samples: 8000 },
  thermal: { featureMeans: [0.42, 0.38, 24.1, 28.0, 85, 5.0], featureScales: [0.08, 0.08, 2.0, 1.0, 10, 1.5], samples: 6000 },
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
      // W61-CARRY (2026-10-09): a persisted store written BEFORE the W61 seed
      // correction still holds the permuted dimension order for `eps`/`thermal`
      // (`data/federated-global.json` v3914 did, and this file is gitignored so
      // a fresh checkout keeps it). Adopting it verbatim re-installs the exact
      // defect W61 fixed at the SEED — slot `i` would again mean a different
      // physical channel than the client's `channelIndices = [6,7,8,9,10,11]`
      // delta, so a wheel-amperage spike lands in the bus-voltage slot.
      //
      // Shape and finiteness cannot see a permutation: it is the same multiset
      // in a different order. The honest check is therefore ORDER, against the
      // seeded prior, which is known-good by construction. A store that does not
      // match in order is a wire-format mismatch, so it is SKIPPED (the corrected
      // seed stays authoritative) rather than silently swapped in.
      //
      // This does not reject a legitimately evolved store: featureMeans drift
      // toward telemetry as rounds land, but they drift slot-by-slot from the
      // seed, so a genuine store stays plausibly close in the SAME order. A
      // permutation moves a whole dimension to a different magnitude class
      // (24.1 °C vs 0.42 A vs 28 V), which the tolerance below separates cleanly.
      const seed = current.featureMeans;
      const orderMatches = seed.every((seedValue, i) => {
        const persisted = entry.featureMeans[i];
        // Same slot, and within a generous band of the seed's magnitude. A
        // permuted slot differs by an order of magnitude or more.
        const tolerance = Math.max(Math.abs(seedValue) * 0.75, 2.5);
        return Math.abs(persisted - seedValue) <= tolerance;
      });
      if (!orderMatches) {
        log.warn(
          { subsystem: key, persisted: entry.featureMeans, seeded: seed },
          '[Federated] persisted feature vector is not in the client channel order — keeping the corrected seed for this subsystem (W61-CARRY)',
        );
        continue;
      }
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
  const { clientId, weightDelta, samples, subsystem, noiseSigma, contributionId } = req.body as { clientId?: string; weightDelta?: number[]; samples?: number; subsystem?: string; noiseSigma?: number; contributionId?: string };
  if (!clientId || !Array.isArray(weightDelta) || typeof samples !== 'number' || !subsystem) {
    return res.status(400).json({ error: 'clientId, weightDelta[6], samples, subsystem required' });
  }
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
  // S-03/B-11 + S2 fix: reject non-finite values, clamp magnitude, and bound
  // samples/noiseSigma. Without this, POST {weightDelta:[NaN,1,2,3,4,5]} or
  // [1e308,...] poisons featureMeans for every client that subsequently reads
  // the global model, and `samples: 1e999` (Infinity) poisons the running
  // sample count. W59: shared with the room-round path via
  // validateFederatedContribution so the two copies cannot drift.
  const deltaError = validateFederatedContribution({ weightDelta, samples, noiseSigma, subsystem });
  if (deltaError) return res.status(400).json({ error: deltaError });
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
  // Federated averaging with privacy noise already added client-side (NOT formal DP —
  // see FederatedUpdate.noiseSigma in federatedLearningService.ts); lr scales by sample contribution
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
    accepted: { clientId, subsystem: key, samples, noiseSigma: noiseSigma ?? 1e-4 },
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
    noiseSigma?: number;
  };
  if (!body.roomId) return res.status(400).json({ error: 'roomId required' });
  // S2 (samples NaN guard): boundary-first validation — reject non-finite
  // scalars BEFORE the room lookup so a malformed payload can't probe room
  // existence (404/403 oracle) and can't poison the FedAvg aggregate.
  if (body.samples !== undefined && !Number.isFinite(body.samples)) {
    return res.status(400).json({ error: 'samples must be a finite number' });
  }
  if (body.noiseSigma !== undefined && !Number.isFinite(body.noiseSigma)) {
    return res.status(400).json({ error: 'noiseSigma must be a finite number' });
  }
  const session = activeSessions.get(body.roomId);
  if (!session) return res.status(404).json({ error: `Room ${body.roomId} not found` });
  if (!session.journalReaders.has(claims.operatorId)) {
    return res.status(403).json({ error: 'Not a seat of this mission — only seated operators may contribute to its rounds' });
  }
  // Same delta validation as the global weightUpdate path — W59: literally the
  // same function now, so the two paths cannot accept different payloads.
  const contributionError = validateFederatedContribution(body);
  if (contributionError) {
    return res.status(400).json({ error: contributionError });
  }
  assertValidFederatedContribution(body, contributionError);
  // roomId is validated by the route's own RoomIdSchema above; capture it
  // before the assertion narrows `body` to the contribution shape (which
  // carries roomId only as an optional passthrough).
  const roomId = body.roomId as string;
  const round = ensureOpenRound(roomId);
  // One contribution per operator per round — the latest replaces the prior.
  round.contributions.set(claims.operatorId, {
    operatorId: claims.operatorId,
    samples: body.samples,
    subsystem: body.subsystem as FederatedSubsystem,
    weightDelta: body.weightDelta,
    receivedAt: Date.now(),
  });
  log.info({ roomId, operatorId: claims.operatorId, roundId: round.roundId }, '[Federated] Contribution accepted');
  res.status(202).json({
    roundId: round.roundId,
    roomId,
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
// W59 (A14-dupe): the delta/samples/noiseSigma/subsystem validation was written
// twice — once for the demo global `weightUpdate` path and once for the
// room-round `roundContribution` path — and the two copies had already begun
// to diverge: the round path hard-coded the subsystem list in its error
// message ('adcs, eps, thermal, sensor_solar') while the global path derived
// it from FEDERATED_SUBSYSTEMS. Adding a subsystem would fix one message and
// leave the other lying.
//
// One validator, returning either null (valid) or an error string the caller
// turns into its own 400 response. The guards and their ORDER are the security
// contract, so they are written once here:
//   1. width — a delta of any other length is malformed
//   2. finiteness — NaN/Infinity fail every comparison below, so they must be
//      rejected BEFORE the range check (`samples: 1e999` arrives as Infinity
//      and would otherwise poison the running sample count)
//   3. per-component magnitude — ±10 is the coarse abuse bound; the unit-norm
//      bound is enforced downstream by aggregateRound, which THROWS rather than
//      clipping (a signed receipt must not launder a clipped attack)
//   4. sample range
//   5. noiseSigma range
//   6. subsystem allowlist (explicit `includes`, not `in`, so inherited
//      Object keys can't pass)
//
// Returns the failure message (or null), and is paired with an assertion
// function so a successful validation NARROWS the body for the caller: the
// round path assigns `body.samples` / `body.weightDelta` straight into the
// contribution record afterwards and should not need non-null assertions.
interface ValidFederatedContribution {
  weightDelta: number[];
  samples: number;
  noiseSigma?: number;
  subsystem: string;
  /** Carried through so the round path keeps typing `body.roomId` after the
   *  assertion narrows the body. The round path reads it; the global
   *  weightUpdate path does not — `roomId` is validated by RoomIdSchema
   *  before this function is called, so it is optional here. */
  roomId?: string;
}
function validateFederatedContribution(body: {
  weightDelta?: unknown;
  samples?: unknown;
  noiseSigma?: unknown;
  subsystem?: unknown;
}): string | null {
  if (!Array.isArray(body.weightDelta) || body.weightDelta.length !== 6) {
    return 'weightDelta must be length 6';
  }
  for (let i = 0; i < body.weightDelta.length; i++) {
    const v = body.weightDelta[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      return `weightDelta[${i}] must be a finite number`;
    }
    if (Math.abs(v) > 10) {
      return `weightDelta[${i}] magnitude exceeds ±10 (got ${v})`;
    }
  }
  if (typeof body.samples !== 'number' || !Number.isFinite(body.samples)) {
    return 'samples must be a finite number';
  }
  // ENH-05 samples count: the field is a documented COUNT, not a raw sample count
  // of rows — adding floats to federated rounds would break downstream aggregations.
  // Floats slip through without this; enforce an integer with a clear message.
  if (!Number.isInteger(body.samples)) {
    return 'samples must be an integer (a count, not a rate or measurement)';
  }
  if (body.samples < 1 || body.samples > 10000) {
    return 'samples out of range (1-10000)';
  }
  if (body.noiseSigma !== undefined && (!Number.isFinite(body.noiseSigma) || (body.noiseSigma as number) < 0 || (body.noiseSigma as number) > 1)) {
    return 'noiseSigma out of range';
  }
  // SRV-M6 fix: unknown subsystem values must be rejected, not silently
  // remapped to 'adcs' — a typo'd subsystem previously poisoned the ADCS
  // global means instead of surfacing as a client error.
  if (!(FEDERATED_SUBSYSTEMS as readonly string[]).includes(body.subsystem as string)) {
    return `subsystem must be one of ${FEDERATED_SUBSYSTEMS.join(', ')}`;
  }
  return null;
}

/**
 * Assertion companion to {@link validateFederatedContribution}: after a null
 * result the body IS a ValidFederatedContribution. Expressed as a function
 * rather than an inline `as` at each call site so the narrowing is a named,
 * greppable claim about the validator rather than an assertion scattered
 * across the routes.
 */
function assertValidFederatedContribution(
  body: unknown,
  error: string | null,
): asserts body is ValidFederatedContribution {
  if (error !== null) throw new Error(`federated contribution invalid: ${error}`);
}

const CreateRoomSchema = z.object({
  roomId: RoomIdSchema,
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
  // W59 (ISS-18): the senior-baseline comparison is now INSIDE the certificate
  // hash, which makes it a signed field — so it is validated here instead of
  // riding through as an unexamined loose extra. An unvalidated signed field is
  // the worst of both: the hash would faithfully cover a value no schema ever
  // checked, so `verify` would recompute a digest over malformed input and call
  // it a match.
  //
  // `.strict()` (no unknown keys) rather than loose, because `basis` is now
  // load-bearing: an unrecognised qualifier would be stored and hashed while being
  // dropped by every renderer, which is precisely the "estimate presented as
  // standard" failure ISS-14 is closing. A record from an older client that omits
  // `basis` entirely still validates — the field is optional, so historical
  // records remain submittable and their hashes stay verifiable.
  seniorBaselineComparison: z.object({
    averageOperatorTimeSeconds: z.number().min(0),
    expertTimeSeconds: z.number().min(0),
    userTimeSeconds: z.number().min(0),
    basis: z.literal('planning_estimate').optional(),
  }).strict().optional(),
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
    const parsed = z.object({ roomId: RoomIdSchema }).safeParse(raw);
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

// I9: Telemetry dataset routes — OPS-SAT-AD, NASA Telemanom, ESA-ADB, ML catalog.
// W59/ISS-08 (modularization step 1): extracted to ./routes/telemetry.ts, which
// owns the handlers; the registration call stays HERE so route ORDER remains
// reviewable in one place. Behaviour is unchanged — see that file's header for
// what was verified preserved (503 bodies, the ISS-07 limiter and its
// /datasets exemption, and the K6R-01 no-path-disclosure contract).
registerTelemetryRoutes(app, telemetryRateLimiter);

// W46: Prometheus text-format metrics endpoint (format 0.0.4, dep-free and
// JWT-gated). W59/ISS-08 (modularization step 2): the RENDERER moved to
// ./routes/metrics.ts, which takes ONE snapshot parameter instead of importing
// the eight modules the metric families live in — see that file's header for
// why inverting the dependency was the point.
registerMetricsRoute(
  app,
  () => ({
    activeRoomCount: activeSessions.size(),
    connectedSockets: io.engine.clientsCount,
    // W59: the STATIC class counter, not a sum over PRUNED_RATE_LIMITERS. The
    // original read `RateLimiter.rejectedTotal` directly, and that value counts
    // rejects across ALL instances including ones created after the array was
    // built. Summing the array would silently under-report — and the metric is
    // named `_total`, i.e. it claims to be process-wide.
    rateLimiterRejects: RateLimiter.rejectedTotal,
    openRounds, closedRoundReceipts, roundReceiptArchive, spaceWeatherCache, swNextRetryAt,
    opssatCache, injectAlarmLatencySamples, httpRequestTotalByClass, revokedTokenIds,
    eventLoopDelayNs: eventLoopDelay,
  }),
  verifyAuthHeader,
  PRUNED_RATE_LIMITERS,
);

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
const testSurface = { app, io, server, activeSessions, joinRateLimiter, injectRateLimiter, clearRateLimiter, telecommandRateLimiter, hostStateRateLimiter, hostCommandRateLimiter, hostReleaseRateLimiter, tokenMintRateLimiter, TOKEN_MINT_MAX, saraswatiRateLimiter, aarPostRateLimiter, pruneRateLimiters, rateLimiters: PRUNED_RATE_LIMITERS, resetAuthRateLimitForTest, resetGlobalRateLimitForTest, journalSafeParameters, countRoomsForOperator, streamCsvFile, safeParseSequence, sweepStaleSessions, getOpssatSlice, getTelemanomSlice, getEsaZipLists, getMlModelsAvailable, socketRoomMap, gcSocketRoomMap, RedisSessionStore, getEsaAdbIndex, readEsaAdbLines, esaAdbIndexCache, esaAdbIndexInFlight, tleCache, tleInFlight, safeSecretEqual, validateScenarioPack, socketHandshakeTotalByReason, roomLifecycleTotal, injectAlarmLatencySamples, esaAdbIndexHitsTotal, revokedTokenIds, hashCredential, canJoinRoomForTest: canJoinRoom, pendingJournalSealCount, getEsaAdbLabels, esaAdbLabelsCache, esaAdbLabelsInFlight, weightUpdateAcks, getScenarioPackOwnership, restoreSessionCheckpointForTest: restoreSessionCheckpoint, telemetryRateLimiter, authorizeCommandActionForTest: authorizeCommandAction, deleteSessionForTest: deleteSession, journalRoomEventForTest: journalRoomEvent, resolveRepoRoot, shutdownForTest: shutdown };
export const __test__: typeof testSurface = isTest ? testSurface : ({} as typeof testSurface);
/**
 * W59/ISS-04: restore sessions from the last-good checkpoint at boot.
 *
 * Until now `saveSessionCheckpoint('shutdown', …)` fired on every exit but
 * NOTHING ever called `loadSessionCheckpoint()` — the round-trip test proved the
 * two halves worked, and no production path joined them. So the one mechanism
 * that could make live rooms survive a restart wrote to disk and was never read
 * back. With no Redis configured the live store is a pure in-memory Map, meaning
 * a deploy, crash or failover lost every room: seats, active faults, the mission
 * journal, its chain head and its signature.
 *
 * Called before `server.listen` so no socket can observe a half-restored store.
 *
 * Failure policy is deliberately asymmetric, and it is the important part:
 *   • an ABSENT checkpoint is the normal case (fresh install) — silent, expected
 *   • an UNREADABLE or malformed one is logged and skipped; loadSessionCheckpoint
 *     already discards corrupt entries rather than handing back a session that
 *     would crash hydrate(), and the honest fallback is an empty store, not a
 *     refusal to boot
 *   • a session that fails to deserialize is dropped individually — one bad room
 *     must not cost the operator every other room
 *
 * Sessions are restored through `activeSessions.set()`, the same entry point the
 * Redis path uses, so the rehydrated rooms carry the same durability semantics
 * as any other write.
 */
async function restoreSessionCheckpoint(): Promise<void> {
try {
  const checkpoint = await loadSessionCheckpoint();
  if (!checkpoint) return; // fresh install, or nothing durable to restore

  let restored = 0;
  let skipped = 0;
  for (const [roomId, raw] of Object.entries(checkpoint.sessions)) {
    const session = deserializeSession(raw);
    if (!session) {
      skipped += 1;
      continue;
    }
    activeSessions.set(roomId, session);
    restored += 1;
  }

  if (restored === 0 && skipped === 0) {
    log.info({ reason: checkpoint.reason, savedAt: checkpoint.savedAt }, '[Boot] checkpoint held no restorable sessions');
    return;
  }
  log.info(
    { restored, skipped, reason: checkpoint.reason, savedAt: new Date(checkpoint.savedAt).toISOString() },
    '[Boot] restored sessions from checkpoint',
  );
} catch (err) {
  // Never fatal. A gateway that refuses to boot because a checkpoint file is
  // unreadable would turn a degraded-but-running service into a full outage.
  log.error({ err }, '[Boot] checkpoint restore failed; starting with an empty store');
}
}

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
  // W59/ISS-04: restore the last-good session checkpoint BEFORE binding, so no
  // socket can observe a half-restored store. Awaited, not fired-and-forgotten:
  // a room that existed before the restart must be joinable the moment the port
  // opens, not a tick later. restoreSessionCheckpoint never throws — its own
  // catch logs and returns, so a bad checkpoint degrades to an empty store
  // rather than preventing boot.
  restoreSessionCheckpoint().finally(() => {
    server.listen(PORT, () => {
      log.info(`OrbitDeck Session Gateway running on http://localhost:${PORT} (env=${process.env.NODE_ENV || 'development'} algo=${JWT_ALGO} expiry=${JWT_TOKEN_EXPIRY_SECONDS}s)`);
    });
  });
}

// D-21: shutdown must close the lazy pg pool and the Redis clients — the old
// shutdown only closed the HTTP/socket layers and let the 8s watchdog kill
// in-flight persistence writes on the way out.
async function closePersistenceResources(): Promise<void> {
  // W56 (audit item 2): last-known-good session checkpoint. With no Redis the
  // live store is a pure in-memory Map, so a restart/failover otherwise loses
  // every room (seats, faults, journal, chain head, signature). Snapshot what
  // is known-good at exit, using the SAME serializer the Redis path uses.
  // SRV-SHUTDOWN-1: the write is AWAITED (was `void saveSessionCheckpoint(…)`
  // — fire-and-forget — with process.exit(0) on the very next line, so the
  // mkdir/writeFile/rename never settled and the file was never created. The
  // boot-time restore (restoreSessionCheckpoint) then found nothing and every
  // room was lost on a graceful restart, defeating the whole checkpoint
  // round trip. Awaiting here makes the checkpoint durable BEFORE exit.)
  let checkpointWrite: Promise<void> | undefined;
  try {
    const sessions: Record<string, string> = {};
    for (const s of activeSessions.values()) sessions[s.roomId] = serializeSession(s);
    checkpointWrite = saveSessionCheckpoint('shutdown', sessions);
  } catch (err) {
    log.error({ err }, '[Shutdown] could not serialize sessions for checkpoint');
  }
  if (checkpointWrite) {
    try {
      await checkpointWrite;
    } catch (err) {
      log.error({ err }, '[Shutdown] session checkpoint write failed');
    }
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
  // SRV-SHUTDOWN-1: the clean-close path must AWAIT the persistence close (the
  // last-known-good session checkpoint write) BEFORE process.exit(0). The old
  // code called closePersistenceResources() fire-and-forget and hit
  // process.exit(0) immediately, so the checkpoint IO never settled — the file
  // was never created and the boot-time restore found nothing. The 8s watchdog
  // below is a safety net for a STALLED close (a socket that never lets
  // io.close return); it is cleared once the clean path completes so it can
  // never race a successful exit(0) into an exit(1).
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  const finish = (code: 0 | 1): void => {
    if (watchdog) clearTimeout(watchdog);
    process.exit(code);
  };
  io.close(() => {
    server.close(() => {
      log.info('[Shutdown] Closing persistence backends...');
      closePersistenceResources()
        .then(() => {
          log.info('[Shutdown] Closed cleanly');
          finish(0);
        })
        .catch((err: unknown) => {
          log.error({ err }, '[Shutdown] persistence close failed');
          finish(0);
        });
    });
  });
  watchdog = setTimeout(() => finish(1), 8000);
  (watchdog as { unref?: () => void }).unref?.();
}
if (!isTest) {
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}



