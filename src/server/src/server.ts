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
import { createHash, createHmac, createSign, createPublicKey, randomUUID, timingSafeEqual, sign as cryptoSign, verify as cryptoVerify, constants as cryptoConstants } from 'node:crypto';
// W46: event-loop lag histogram for /metrics (started at boot, see below).
import { monitorEventLoopDelay } from 'node:perf_hooks';
// W45: structured logging. pino replaces the console.* call sites; the level
// defaults to silent under test (no output spam) and info otherwise.
import pino from 'pino';
import { fileURLToPath } from 'url';
import { Server, type Socket } from 'socket.io';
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
import { journalEntryCanonical, sampleChannels, signJournalHeadSignature, signJournalHeadSignatureOutcome, verifyJournalChain, type JournalEvent, type JournalMirrorSample, type RoomJournal } from '../../shared/missionJournal.js';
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
import { LIBRARY_SCENARIO_FAULTS, normalizeFaultType } from '../../shared/faultNames.js';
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
import { registerCommercialRoutes, type CommercialRouteDeps } from './routes/commercial.js';
import { commercialAccounts } from './commercial/accounts.js';
import { createBillingEventSink } from './commercial/billing.js';
import {
  RedisSessionStore, InMemorySessionStore, serializeSession, deserializeSession,
  watchRedisClient, getRedisHealth, closePgPool, type IoRedisModule, type SocketIoRedisAdapterModule,
  type ReadThroughRedisClient, type RoomSession, type SessionStore,
} from './rooms/sessionStore.js';
// Re-exported so existing imports via src/server.js (tests, s2Hygiene, etc.) keep working.
export { RedisSessionStore, InMemorySessionStore, serializeSession, deserializeSession, watchRedisClient } from './rooms/sessionStore.js';
export type { ReadThroughRedisClient, RoomSession, SessionStore } from './rooms/sessionStore.js';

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
  esaAdbIndexCache, esaAdbIndexInFlight, esaAdbLabelsCache, esaAdbLabelsInFlight, getEsaAdbTaxonomy, esaAdbTaxonomyCache, esaAdbTaxonomyInFlight,
  resolveRepoRoot,
} from './routes/telemetry.js';
import { log, isTest } from './logger.js';
import {
  JWT_PRIVATE_KEY, JWT_PUBLIC_KEY, JWT_ALGO, JWT_SECRET,
  JWT_ISSUER, JWT_AUDIENCE, JWT_TOKEN_EXPIRY_SECONDS,
  getJwtVerifyOptions, getJwtVerifyKey,
  revokedTokenIds, pruneRevokedTokenIds,
  verifyAuthHeader, inspectToken, verifyToken, readTokenFromAuth, signMissionToken,
  type JwtPayload,
} from './auth.js';
import { canJoinRoom, type CanJoinRoomResult } from './roomAdmission.js';
import { qStr } from './util.js';
import { RateLimiter } from './rateLimiter.js';
import {
  installGlobalRateLimit, authRateLimit, resetGlobalRateLimitForTest,
  resetAuthRateLimitForTest, resetCommercialAuthRateLimitForTest, pruneRateLimiters, isJoinRateLimited,
  isOperatorJoinRateLimited, operatorJoinRateLimiter,
  PRUNED_RATE_LIMITERS,
  joinRateLimiter, injectRateLimiter, clearRateLimiter, telecommandRateLimiter,
  hostStateRateLimiter, hostCommandRateLimiter, hostReleaseRateLimiter,
  tokenMintRateLimiter, TOKEN_MINT_MAX, saraswatiRateLimiter, aarPostRateLimiter, aarReadRateLimiter,
  telemetryRateLimiter, tleRateLimiter, federatedUpdateRateLimiter, TOKEN_MINT_WINDOW_MS,
  recordAuthFailure, clearAuthFailureBackoff, resetAuthFailureBackoffForTest,
} from './rateLimiting.js';
// W47/W54: JSONL-backed AAR store (append/list/get) plus the certificate-hash
// canonicalization mirrored from the client (see ./persistence.js).
import { appendAar, listAars, getAar, computeCertificateHash, sanitizePackId, publishScenarioPackAsOwner, listScenarioPacks, countScenarioPacksOwnedBy, deleteScenarioPackAsOwner, getScenarioPackOwnership, loadFederatedStore, saveFederatedStore, loadOperatorCredentials, saveOperatorCredentials, saveSessionCheckpoint, consumeSessionCheckpoint, loadSessionCheckpoint, type OperatorCredential } from './persistence.js';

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
// RS256 key loading is single-sourced in auth.ts (A6 queue #8): the keys/
// PEM auto-load, the env half-key fail-closed guard, and the file half-pair
// guard all run as a module-load side effect of the './auth.js' import above,
// and every consumer uses the exported JWT_* consts captured there. A second
// copy used to live here; it only re-mutated process.env after those consts
// were frozen, so it changed no observable behavior. Do not re-add it.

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

// ─── Auth ────────────────────────────────────────────────────────────────────
// The JWT credential layer lives in ./auth.ts (single source; see that file's
// header). server.ts imports it — it no longer re-declares JWT_PRIVATE_KEY /
// JWT_ALGO / sign/verify options / verifyAuthHeader / revokedTokenIds inline,
// which had drifted into a dead duplicate of the module the commercial routes
// and the unit suites actually use.

const ALLOWED_ORIGINS: string[] = (process.env.ALLOWED_ORIGINS || 'http://localhost:5173,http://localhost:3000')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

if (process.env.NODE_ENV === 'production' && ALLOWED_ORIGINS.includes('*')) {
  log.warn('[WARN] ALLOWED_ORIGINS contains * in production — restrict to explicit origins');
}

// I4: Helmet hardening — HSTS + no sniff + frame guard
// M-9 fix: enable CSP (was false) → mitigates XSS data exfil with socket.io credentials:true
//
// Exported so a test can pin the directives against the ACTUAL configuration
// rather than a hand-copied duplicate (see tests/cspMediaSrc.test.ts).
export const CSP_DIRECTIVES = {
  defaultSrc: ["'self'"],
  scriptSrc: ["'self'"],
  styleSrc: ["'self'", "'unsafe-inline'", 'https:'],
  imgSrc: ["'self'", 'data:', 'https:'],
  // mediaSrc: the landing page plays public-domain NASA footage hosted on
  // images-assets.nasa.gov. Without this directive a <video> falls back to
  // defaultSrc 'self' and the external MP4 is REFUSED in production (dev is
  // unaffected — Vite serves no CSP — so the failure would only appear after
  // deploy). Exactly one host is allowlisted on purpose: a blanket 'https:'
  // here would let any origin serve resources tagged as media.
  mediaSrc: ["'self'", 'https://images-assets.nasa.gov'],
  connectSrc: ["'self'", 'https://services.swpc.noaa.gov', 'https://api.wheretheiss.at', 'ws:', 'wss:'],
  fontSrc: ["'self'", 'https:', 'data:'],
  objectSrc: ["'none'"],
  baseUri: ["'self'"],
  frameAncestors: ["'none'"],
} as const;

app.use(helmet({
  crossOriginEmbedderPolicy: false,
  hsts: { maxAge: 31536000, includeSubDomains: true },
  contentSecurityPolicy: {
    directives: CSP_DIRECTIVES,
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
// G4: the billing webhook's HMAC covers the RAW bytes the provider sent, so
// its parser must run BEFORE the global JSON parser consumes the stream.
// Mounting it here keeps the capture adjacent to the parser it precedes; the
// route group itself is registered later with the other extracted routes.
// Without this mount, `routes/commercial.ts`'s own `express.raw()` would see
// `req._body` already set, skip, and verify the HMAC over zero bytes — the
// defect its own suite documents as "DOCUMENTS A BUG".
app.use('/api/commercial/billing/webhook', express.raw({ type: 'application/json', limit: '64kb' }));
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
// a drift hazard against the web client's role union). JwtPayload comes from
// ./auth.ts (imported above) — the local duplicate interface was removed with
// the inline verifier.

/**
 * Q-03: typed Socket.IO handshake auth contract. Socket.IO types `handshake.auth`
 * as `Record<string, any>`; this interface narrows the fields we actually read so
 * downstream code (the auth middleware below) can drop the `as string | undefined`
 * casts and instead use the field access directly.
 */
export interface SocketAuth {
  token?: string;
}

// readTokenFromAuth is imported from ./auth.ts (single source) — the inline
// duplicate was deleted with the inline verifier.


// ─── ADV-02: room session journal ─────────────────────────────────────────
/** Bounded journal storage: events cap + a guard against pathological
 *  parameter blobs (the gateway relays up to ~1 MB socket frames; a hostile
 *  member must not be able to OOM the room's evidence record). */
const MAX_JOURNAL_EVENTS = 10_000;
// S1-3 (server sweep, Medium P2): the event COUNT cap alone does not bound the
// journal's size. With the per-event parameter ceiling at
// MAX_JOURNAL_PARAM_TOTAL_BYTES (16 KiB), 10 000 events can hold ~160 MB of
// parameter blobs in one room's heap (and the mirrors ride on top), so a member
// at the global budget could force multi-second JSON.stringify blocks of the
// event loop on every journal read — eight rooms per operator reaches ~1 GB.
// This per-room BYTE ceiling bounds the journal body itself: an append that
// would push the journal past it is REFUSED (dropped, chain stops advancing),
// mirroring the MAX_JOURNAL_EVENTS contract exactly — never a head-eviction,
// which would fork the chain the verifier re-derives from the stored events.
const MAX_JOURNAL_TOTAL_BYTES = 8 * 1024 * 1024;
// S1-2 (server sweep, High): membership churn must not consume the evidence
// budget. Any free trainee token could previously freeze a room's journal:
// join_room journals a seat event and disconnect journals the departure, the
// append is silently DROPPED at MAX_JOURNAL_EVENTS with the hash chain left
// nowhere to advance, and the join limiter was per-socket + reset on
// disconnect while POST /api/auth/token mints unlimited anonymous identities.
// Scripted join/disconnect churn therefore truncated every later piece of
// debrief evidence (injects, uplinks, clears).
//
// The fix journals the first JOIN_CHURN_JOURNAL_BUDGET *membership* events
// per room individually (joins AND leaves — a leave is evidence of who was
// still seated when), then rolls ALL further membership churn into ONE
// counter event that says how many changes it stands for, then stays quiet:
//   • a rolled-up count is honest (the journal states exactly what it did not
//     record individually); a silent drop past 10 000 is what this fixes;
//   • the constant bounds the ROOM's evidence record, not any operator's
//     first arrival — a genuine second participant is never starved by an
//     earlier participant's churn (pinned by journalChurnBudget.test.ts);
//   • journalReaders entries are AGED OUT (pruneJournalReaders) once their
//     operator's last journal appearance predates the retention window — the
//     secondary finding (one reader entry per join, never pruned).
// Privileged mutations (inject/clear/command/round/session-start) never touch
// this budget.
const JOIN_CHURN_JOURNAL_BUDGET = 16;
const MAX_JOURNAL_PARAM_BYTES = 2048;
// D-20: per-EVENT key-count and total-payload budgets. The gateway relays up
// to ~1 MB socket frames, and a hostile member could otherwise grow one
// journal entry to ~GB of key names across the 10,000-event journal.
const MAX_JOURNAL_PARAM_KEYS = 64;
const MAX_JOURNAL_PARAM_TOTAL_BYTES = 16 * 1024;
// S1 wave (A10 m-7): per-VALUE cap for relayed parameter objects, shared by
// HostCommandSchema and (S1-4) TelecommandSchema so the two wire caps cannot
// drift apart.
const HOST_PARAM_VALUE_MAX_CHARS = 256;

// ─── S1-2: membership-churn budget state ────────────────────────────────────
// Retention window for journalReaders aging (S1-2(c)): a reader whose last
// seat/privileged journal event is older than this is pruned.
const SESSION_CHURN_ACTIVITY_RETENTION_MS = 30 * 60 * 1000;
/** S1-2: name of the single per-room roll-up event, so it is greppable. */
const CHURN_ROLLUP_ACTOR = 'room-churn';
/** Count of journalReaders entries dropped by pruneJournalReaders. */
let journalReadersPrunedTotal = 0;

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
      // W59/ISS-19b — LIVENESS GATE for the async seal. `journalRoomEvent` gates
      // its own persistSession on `activeSessions.get(roomId) === session`, but
      // this promise resolves OFF the critical path, so a seal queued before a
      // `deleteSession(roomId)` used to persistSession() the deleted room back
      // into the store as an empty husk (present, trainees [], no instructor,
      // original createdAt) — the exact resurrection the sync gate above
      // documents, through the one path it did not cover. Identity check, same
      // as the sync gate: rejects both a deleted room and a re-created one
      // whose new session object must not receive the stale signature.
      if (activeSessions.get(session.roomId) !== session) return;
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

// S1-3: default/max page sizes for GET /api/rooms/:roomId/journal.
const JOURNAL_PAGE_DEFAULT_LIMIT = 200;
const JOURNAL_PAGE_MAX_LIMIT = 1000;

/** S1-3: serialized size of the room journal as the READ path must ship it.
 *  `JSON.stringify(journal).length` — exact for the non-ASCII/UTF-16 cases that
 *  matter here (the route's own response is built by the same stringify), and
 *  bounded in cost because the write path refuses appends past the ceiling. */
function journalBodyBytes(journal: RoomJournal): number {
  return JSON.stringify(journal).length;
}

/** S1-3: running byte accounting for the append paths.
 *
 *  Recomputing journalBodyBytes() on EVERY append would itself be O(journal)
 *  serialisation per entry (the hot path is the 1 Hz mirror sampler and the
 *  inject/command relays). Instead the first append on a session DERIVES the
 *  size once, and each accepted append adds its own serialized entry (+1 for
 *  the comma separator; the first-entry case over-counts by one byte, which is
 *  the safe direction). The WeakMap keys on the session OBJECT: a hydrated
 *  session (Redis hydrate / checkpoint restore) is a fresh object and derives
 *  its size on first use. `recordChurnRollup` mutates an entry in place and
 *  invalidates this cache, so the next append re-derives (that path already
 *  costs O(journal) in rebuildChainHead, so no new asymptote).
 *
 *  Every accepted append keeps the ENTIRE serialized journal — envelope,
 *  events AND mirrors — at or under MAX_JOURNAL_TOTAL_BYTES; that is the
 *  property the S1-3 store test pins. */
const journalBytesCache = new WeakMap<RoomSession, number>();
/** Slack for JSON punctuation between entries and the envelope's array
 *  brackets — absorbed so the ceiling is never exceeded by an off-by-a-few. */
const JOURNAL_BYTES_SLACK = 16;

/** S1-3: would appending `entry` push the whole journal body past the ceiling?
 *  Pure so both append paths (events and mirror samples) share one rule. */
function journalAppendFits(session: RoomSession, entrySerializedBytes: number): { fits: boolean; bytesAfter: number } {
  const current = journalBytesCache.get(session) ?? journalBodyBytes(session.journal);
  const bytesAfter = current + entrySerializedBytes + 1;
  return { fits: bytesAfter + JOURNAL_BYTES_SLACK <= MAX_JOURNAL_TOTAL_BYTES, bytesAfter };
}

/** Record an event in the room's session journal and reseal the hash chain.
 *  Never throws into the caller: a journaling failure must not fail the
 *  command that produced the event. When the event cap is reached the entry
 *  is DROPPED (not silently merged) and the chain stops advancing — the
 *  journal is full, which the debrief audience must see rather than a
 *  chain that quietly diverges. */
function journalRoomEvent(session: RoomSession, ev: Omit<JournalEvent, 'seq' | 'ts'> & { ts?: number }): void {
  try {
    // W59/ISS-19 — LIVENESS GATE (see writeJournalEvent's body). MUST run
    // before the churn branch too: a rolled-up write must never resurrect a
    // deleted room any more than an individual append may.
    if (activeSessions.get(session.roomId) !== session) return;
    // S1-2: membership churn goes through the per-room/per-operator budget.
    // The roll-up write below re-enters this function with the roll-up actor,
    // which is never subject to the churn gate (checked FIRST so it cannot
    // recurse). Privileged/one-shot events are not membership churn and take
    // the plain append path.
    if (isMembershipChurnEvent(ev) && ev.actor !== CHURN_ROLLUP_ACTOR && shouldRollUpMembership(session, ev.actor)) {
      recordChurnRollup(session, ev);
      return;
    }
    writeJournalEvent(session, ev);
  } catch {
    log.warn({ roomId: session.roomId }, 'journal write failed (chain not advanced)');
  }
}

/** The actual append. journalRoomEvent owns the liveness gate and the churn
 *  budget; this function is the raw, guarded write.
 *
 *  W59/ISS-19 — LIVENESS GATE (kept from the pre-S1-2 single function).
 *  `session` is a captured object reference, not a lookup, and
 *  `persistSession` ends in `activeSessions.set(session.roomId, session)`. A
 *  journal append that arrives AFTER `deleteSession(roomId)` will happily
 *  write the room straight back into the store — resurrecting it as an empty
 *  husk that still carries the pre-GC journal.
 *
 *  Observed exactly this, as a 4-in-6 flake under parallel load:
 *    ROOM-M1-A reappeared with trainees: [], instructorSocketId: undefined,
 *    the ORIGINAL createdAt, and 4 stale journal events — i.e. the GC ran and
 *    a later append undid it. `tests/socketHandlers.test.ts` asserts the room
 *    is gone; that assertion is correct, and the server was wrong.
 *
 *  `activeSessions.get(...) === session` is an identity check, not an
 *  equality one: it rejects both a deleted room AND a room id that was
 *  deleted and re-created by a NEW session object (where appending to the
 *  stale object would fork the journal and corrupt the new room's chain). */
function writeJournalEvent(session: RoomSession, ev: Omit<JournalEvent, 'seq' | 'ts'> & { ts?: number }): void {
  if (activeSessions.get(session.roomId) !== session) return;
  if (session.journal.events.length >= MAX_JOURNAL_EVENTS) return;
    const candidate: JournalEvent = {
      ...ev,
      parameters: journalSafeParameters(ev.parameters),
      seq: session.journalSeq + 1,
      ts: ev.ts ?? Date.now(),
    };
    // S1-3: per-room journal BYTE ceiling. Same contract as the count cap
    // above — a refused append is DROPPED, the chain stops advancing, and the
    // per-room seq is NOT consumed (refusal happens before the increment), so
    // a gapless counter keeps the verifier's seq merge honest. Never a
    // head-eviction: the verifier re-derives the chain from the STORED
    // events, so dropping the oldest would fork it. The size test runs on the
    // entry AFTER parameter shrinking, so a hostile blob that the shrinker
    // already bounded does not count against the room's budget.
    const fit = journalAppendFits(session, JSON.stringify(candidate).length);
    if (!fit.fits) return;
    session.journalSeq += 1;
    const entry: JournalEvent = { ...candidate, seq: session.journalSeq };
    session.journal.events.push(entry);
    journalBytesCache.set(session, fit.bytesAfter);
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
}

/** S1-3: the mirror-sample append, extracted from the host_state handler so the
 *  byte ceiling is exercised at BOTH journal write paths. Contract is the
 *  pre-extraction handler body verbatim: samples are never trimmed and simply
 *  stop at MAX_MIRROR_SAMPLES, so the chain always covers exactly the retained
 *  entries; each sample draws its seq from the SAME per-room counter as events;
 *  a sample that advances the chain is sealed for durability (W56). */
function appendMirrorSampleForTest(
  session: RoomSession,
  missionTime: number,
  nowMs: number,
  state: Record<string, unknown>,
  alarmCount: number,
): boolean {
  if (session.journal.mirrors.length >= MAX_MIRROR_SAMPLES) return false;
  const sample: JournalMirrorSample = {
    seq: session.journalSeq + 1,
    t: missionTime,
    wallClockMs: nowMs,
    channels: sampleChannels(state),
    alarms: alarmCount,
  };
  // S1-3: the mirror stream pays into the SAME per-room byte ceiling as
  // events — a sample is a chain entry like any other. Refused (not trimmed):
  // recording simply stops at the ceiling, exactly as it stops at
  // MAX_MIRROR_SAMPLES, so the chain always covers the retained entries.
  const fit = journalAppendFits(session, JSON.stringify(sample).length);
  if (!fit.fits) return false;
  session.journalSeq += 1;
  session.journal.mirrors.push(sample);
  journalBytesCache.set(session, fit.bytesAfter);
  session.journal.lastActivityAt = nowMs;
  session.journal.chainHead = createHash('sha256')
    .update(journalEntryCanonical(sample, 'mirror', session.journal.chainHead))
    .digest('hex');
  // W56 (audit item 3): same durable seal as the event path — a mirror
  // sample also advances the chain, so it must also carry a signature.
  sealJournalHead(session);
  return true;
}

/** S1-2: is this a MEMBERSHIP churn event — a seat join or leave? Only those
 *  are subject to the room's churn budget; session-start, host handover/
 *  release, round and other 'session'-kind events are one-shot/privileged
 *  evidence and always append individually. */
function isMembershipChurnEvent(ev: { kind: string; label?: string; actor?: string }): boolean {
  if (ev.actor === CHURN_ROLLUP_ACTOR) return false;
  return ev.kind === 'session'
    && (/\bseat joined\b/.test(ev.label ?? '') || /\bseat left\b/.test(ev.label ?? ''));
}

/** S1-2: resolved churn budget for this room. `total` caps individually
 *  journaled membership events per room (a hard bound on how much of the
 *  MAX_JOURNAL_EVENTS evidence budget membership churn can ever consume);
 *  `perOperator` caps them per operatorId, so one identity cannot spend the
 *  room's whole budget in a single connect/disconnect burst and a genuine
 *  second participant is never starved by the first one's churn (pinned by
 *  journalChurnBudget.test.ts). */
function churnAppendBudget(): { total: number; perOperator: number } {
  return {
    total: JOIN_CHURN_JOURNAL_BUDGET,
    perOperator: Math.max(2, Math.floor(JOIN_CHURN_JOURNAL_BUDGET / 2)),
  };
}

/** S1-2: should this membership event roll up instead of being appended?
 *  One O(events) scan of the room journal; membership joins/leaves are the
 *  only callers (never privileged evidential events). */
function shouldRollUpMembership(session: RoomSession, actor: string): boolean {
  const budget = churnAppendBudget();
  let total = 0;
  let forActor = 0;
  for (const e of session.journal.events) {
    if (!isMembershipChurnEvent(e)) continue;
    total++;
    if (e.actor === actor) forActor++;
  }
  return total >= budget.total || forActor >= budget.perOperator;
}

/** S1-2(c): prune journalReaders for operators whose last seat/privileged
 *  journal event is older than the retention window. This is AGING ONLY — it
 *  never rewrites who was granted access by a journaled seat claim, so the
 *  debrief-reader contract (any journaled seat reads) is preserved; it bounds
 *  the set for operators who churned and left long ago. The room creator is
 *  never pruned (debrief identity); a CURRENT seat holder is never pruned.
 *  Returns the number of entries removed; `nowMs` injectable for store-level
 *  tests. */
function pruneJournalReaders(roomId: string, nowMs: number = Date.now()): number {
  const session = activeSessions.get(roomId);
  if (!session) return 0;
  const lastSeen = new Map<string, number>();
  for (const ev of session.journal.events) {
    if (!ev.actor) continue;
    const prev = lastSeen.get(ev.actor) ?? 0;
    if (ev.ts > prev) lastSeen.set(ev.actor, ev.ts);
  }
  const floor = session.journal.startedAt;
  let pruned = 0;
  for (const operatorId of [...session.journalReaders]) {
    if (operatorId === session.createdBy) continue;
    if (session.instructorOperatorId === operatorId) continue;
    const seen = lastSeen.get(operatorId) ?? floor;
    if (nowMs - seen > SESSION_CHURN_ACTIVITY_RETENTION_MS) {
      session.journalReaders.delete(operatorId);
      pruned++;
    }
  }
  if (pruned > 0) {
    journalReadersPrunedTotal += pruned;
    persistSession(session);
  }
  return pruned;
}

/** S1-2: the single roll-up event. It states how many membership changes it
 *  stands for — a rolled-up count is an honest record; silently dropping past
 *  10 000 is what this fixes. It is UPDATED in place while churn continues
 *  (ONE journal slot for the room's whole lifetime); its `seq`/`ts` stay
 *  stable and the chain is re-derived deterministically from the stored
 *  payloads (rebuildChainHead walks the same merged seq order the verifier
 *  uses — see shared/missionJournal verifyJournalChain). */
function recordChurnRollup(session: RoomSession, ev: Omit<JournalEvent, 'seq' | 'ts'> & { ts?: number }): void {
  const rollUp = session.journal.events.find((e) => e.actor === CHURN_ROLLUP_ACTOR);
  if (rollUp) {
    const prior = typeof rollUp.parameters?.rolledUp === 'number' ? rollUp.parameters.rolledUp : 0;
    rollUp.parameters = { rolledUp: prior + 1 };
    // S1-3: the in-place payload edit changes the body's size; invalidate the
    // running byte accounting so the next append re-derives it (this path
    // already costs O(journal) in rebuildChainHead below, so no new asymptote).
    journalBytesCache.delete(session);
    session.journal.lastActivityAt = Date.now();
    // The roll-up payload is inside the chain, so changing the count re-derives
    // every digest from it onward. Pruning keeps events PERMANENTLY bound only
    // to membership, so after this exists the journal is flattened first —
    // structured appends keep rolling up without an O(journal)-copy per churn
    // frame, while privileged events and mirrors after the roll-up append
    // through the normal chain extension (their prevHead is the roll-up head).
    rebuildChainHead(session);
    sealJournalHead(session);
    persistSession(session);
    return;
  }
  writeJournalEvent(session, {
    kind: 'session',
    actor: CHURN_ROLLUP_ACTOR,
    role: 'system',
    label: 'Membership churn rolled up: further seat joins/leaves are counted here, not individually journaled',
    parameters: { rolledUp: 1, budget: JOIN_CHURN_JOURNAL_BUDGET },
    ts: ev.ts,
  });
}

/** Recompute journal.chainHead over events+mirrors merged by seq — the exact
 *  order verifyJournalChain merges on. Only called when the roll-up payload
 *  changes (see recordChurnRollup). */
function rebuildChainHead(session: RoomSession): void {
  const merged: Array<{ seq: number; kind: 'event' | 'mirror'; payload: JournalEvent | JournalMirrorSample }> = [
    ...session.journal.events.map((e) => ({ seq: e.seq, kind: 'event' as const, payload: e })),
    ...session.journal.mirrors.map((m) => ({ seq: m.seq, kind: 'mirror' as const, payload: m })),
  ];
  merged.sort((a, b) => a.seq - b.seq);
  let head = 'GENESIS';
  for (const item of merged) {
    head = createHash('sha256')
      .update(journalEntryCanonical(item.payload, item.kind, head))
      .digest('hex');
  }
  session.journal.chainHead = head;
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
/**
 * ADV-02 fix: how long a retired journal must stay retrievable regardless of
 * churn. The FIFO eviction this replaced dropped the OLDEST entry whenever the
 * cap was exceeded, so 64 further retirements destroyed a journal that had not
 * been debriefed yet — the archive existed to protect exactly that evidence.
 *
 * A bigger cap only moves the cliff, so retention is now by AGE first: an
 * entry younger than this window is never evicted. The cap still applies as a
 * hard memory ceiling and evicts oldest-first only among entries that have
 * outlived the window; `JOURNAL_ARCHIVE_HARD_CAP` is the absolute bound that
 * holds even if every entry is young (a churn storm still cannot leak).
 */
const JOURNAL_ARCHIVE_RETENTION_MS = 30 * 60 * 1000;
const JOURNAL_ARCHIVE_HARD_CAP = 512;
const journalArchivedAt = new Map<string, number>();
const journalArchive = new Map<string, RoomJournal>();
const archivedJournalReaders = new Map<string, Set<string>>();

// ADV-05: retired-room receipts follow the journal archive pattern — the
// signed round result must survive room teardown for the debrief window.
const ROUND_RECEIPT_ARCHIVE_CAP = 64;
/** Same ADV-05 fix, same reasoning as the journal archive above. Receipts and
 *  journals retire together in deleteSession, so a retention window shorter
 *  than the journal's would strand a debrief with a journal but no receipt. */
const ROUND_RECEIPT_ARCHIVE_RETENTION_MS = JOURNAL_ARCHIVE_RETENTION_MS;
const ROUND_RECEIPT_ARCHIVE_HARD_CAP = JOURNAL_ARCHIVE_HARD_CAP;
const roundReceiptArchivedAt = new Map<string, number>();
const roundReceiptArchive = new Map<string, RoundReceipt>();

/**
 * ADV-02 eviction. Two rules, in this order:
 *  1. HARD CEILING — never exceed the hard cap, whatever the ages. A churn
 *     storm must not leak memory, so this is checked first and evicts
 *     oldest-first among ALL entries.
 *  2. AGE FLOOR — below the hard cap, only entries that have outlived the
 *     retention window may be dropped. This is the actual fix: a journal
 *     retired seconds ago survives 63 further retirements, which the old FIFO
 *     did not do.
 * The soft `_CAP` constants remain the size at which age-based pruning starts
 * looking for expired entries, so normal operation keeps the archive small
 * without ever dropping something young.
 */
function evictJournalArchive(): void {
  const now = Date.now();
  if (journalArchive.size > JOURNAL_ARCHIVE_HARD_CAP) {
    while (journalArchive.size > JOURNAL_ARCHIVE_HARD_CAP) {
      const oldest = journalArchive.keys().next().value;
      if (oldest === undefined) break;
      journalArchive.delete(oldest);
      archivedJournalReaders.delete(oldest);
      journalArchivedAt.delete(oldest);
    }
    return;
  }
  if (journalArchive.size <= JOURNAL_ARCHIVE_CAP) return;
  for (const [id, at] of journalArchivedAt) {
    if (journalArchive.size <= JOURNAL_ARCHIVE_CAP) break;
    if (now - at < JOURNAL_ARCHIVE_RETENTION_MS) continue; // still in its debrief window
    journalArchive.delete(id);
    archivedJournalReaders.delete(id);
    journalArchivedAt.delete(id);
  }
}

/** ADV-05 eviction — identical policy to the journal archive. */
function evictRoundReceiptArchive(): void {
  const now = Date.now();
  if (roundReceiptArchive.size > ROUND_RECEIPT_ARCHIVE_HARD_CAP) {
    while (roundReceiptArchive.size > ROUND_RECEIPT_ARCHIVE_HARD_CAP) {
      const oldest = roundReceiptArchive.keys().next().value;
      if (oldest === undefined) break;
      roundReceiptArchive.delete(oldest);
      roundReceiptArchivedAt.delete(oldest);
    }
    return;
  }
  if (roundReceiptArchive.size <= ROUND_RECEIPT_ARCHIVE_CAP) return;
  for (const [id, at] of roundReceiptArchivedAt) {
    if (roundReceiptArchive.size <= ROUND_RECEIPT_ARCHIVE_CAP) break;
    if (now - at < ROUND_RECEIPT_ARCHIVE_RETENTION_MS) continue;
    roundReceiptArchive.delete(id);
    roundReceiptArchivedAt.delete(id);
  }
}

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
      journalArchivedAt.set(roomId, Date.now());
      evictJournalArchive();
    }
    // ADV-05: round state must die WITH the room incarnation — an open round
    // cannot contaminate a re-created room with the same id, and the closed
    // receipt retires into a bounded archive (the debrief audience reads it
    // through the archive fallback in the rounds GET endpoint).
    const receipt = closedRoundReceipts.get(roomId);
    if (receipt) {
      roundReceiptArchive.set(roomId, receipt);
      roundReceiptArchivedAt.set(roomId, Date.now());
      evictRoundReceiptArchive();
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
// CAPITAL: fault vocabulary is validated at the SERVER boundary (not relay
// structure): InjectAnomalySchema / HostCommandSchema normalize through
// normalizeFaultType (src/shared/faultNames) and REJECT unknown tokens with
// VALIDATION_ERROR before any mutation, broadcast, or journal write. Aliases
// — including the library YAML physical names — canonicalize to the twin fault
// name at this boundary, so the session list, both broadcasts, the journal,
// and the host relay all carry the ONE canonical token. (Pre-canonicalization
// the relay path journaled/broadcast the raw token while the hosting client
// substituted its own — the two records of the same injection disagreed.)
// Telecommand commandName keeps EnumTokenSchema structure-only here; its
// vocabulary is enforced per role by authorizeCommandAction.
const EnumTokenSchema = z.string().min(1).max(64).regex(/^[A-Z0-9_]+$/);

const JoinRoomSchema = z.object({
  roomId: RoomIdSchema,
  // SRV-H1 fix: the client-controlled `role` field was removed. It allowed any
  // trainee to claim the instructor seat by sending role:'instructor' in the
  // join payload. The mission role is derived exclusively from the verified
  // JWT (see join_room below); zod strips unknown keys, so a payload that
  // still sends `role` is harmless.
  // Join values NEVER mutate the session: the session's spacecraftId /
  // scenarioId come from room creation (CreateRoomSchema, which keeps the
  // allowlist), and the join copy is only journaled. So no allowlist refine
  // here — a join must not be rejected over a discarded value (e.g. a client
  // whose spacecraft/scenario catalogs have moved past this server's list).
  // The length bounds stay: this is still an untrusted payload.
  spacecraftId: z.string().min(1).max(64).optional(),
  scenarioId: z.string().min(1).max(64).optional(),
});
const InjectAnomalySchema = z.object({
  roomId: RoomIdSchema,
  // Canonicalized at parse: known tokens and aliases map through
  // normalizeFaultType to the twin's canonical fault name; unknown tokens do
  // not parse (VALIDATION_ERROR — same shape as every other bad payload) and
  // therefore never reach activeFaults, the broadcasts, or the journal.
  faultType: EnumTokenSchema.transform((raw) => normalizeFaultType(raw) ?? raw),
  intensity: z.number().min(0).max(2).optional().default(1.0),
}).superRefine((val, ctx) => {
  if (normalizeFaultType(val.faultType) === null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['faultType'],
      message: `'${val.faultType}' is not a known fault type — inject one of the canonical twin faults (or a recognized alias)`,
    });
  }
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
  // S1-4: byte-bound the relay payload, mirroring HostCommandSchema. D-20
  // capped the key count and key length but left every VALUE as z.unknown(),
  // so a ~900 KB string (or an arbitrarily large nested object) passed
  // safeParse and was relayed to the host and broadcast room-wide before
  // journalSafeParameters ever ran — and that shrinker only bounds the
  // journaled COPY, so the D-20 claim "the relay must reject the pathological
  // payload" was true for key floods only. Values are now scalars only, each
  // <= HOST_PARAM_VALUE_MAX_CHARS (the SAME constant HostCommandSchema uses),
  // and the whole object is capped at MAX_JOURNAL_PARAM_TOTAL_BYTES (16 KiB).
  parameters: z
    .record(
      z.string().max(128),
      z.union([z.number().finite(), z.string().max(HOST_PARAM_VALUE_MAX_CHARS), z.boolean()]),
    )
    .optional()
    .default({})
    .refine((p) => Object.keys(p).length <= MAX_JOURNAL_PARAM_KEYS, {
      message: `parameter key count exceeds the ${MAX_JOURNAL_PARAM_KEYS}-key cap`,
    })
    .refine((p) => {
      let bytes: number;
      try {
        bytes = Buffer.byteLength(JSON.stringify(p), 'utf8');
      } catch {
        return false; // unserializable (cycles cannot occur via JSON wire, defensive)
      }
      return bytes <= MAX_JOURNAL_PARAM_TOTAL_BYTES;
    }, {
      message: `parameter byte count exceeds the ${MAX_JOURNAL_PARAM_TOTAL_BYTES}-byte cap`,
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
    // Same canonicalization as InjectAnomalySchema: the raw enum charset
    // stays, but a KNOWN token (canonical or alias) rewrites to the canonical
    // twin fault name — and the unknown-token rejection below drops unmapped
    // tokens before this frame can be relayed or journaled.
    faultType: z.string().regex(/^[A-Z0-9_]{1,64}$/).optional().transform((raw) => (raw === undefined ? undefined : normalizeFaultType(raw) ?? raw)),
    intensity: z.number().min(0).max(2).optional(),
    commandName: z.string().regex(/^[A-Z0-9_]{1,64}$/).optional(),
    // D-20 wire caps: <=64 keys / <=16 KiB whole payload. journalSafeParameters
    // truncation now dead but intentional — writer defense-in-depth net. The
    // relay rejects the pathological payload instead of silently truncating
    // the evidence record post-hoc. Mirrors HostStateSchema's whole-object
    // byte budget (K6R-05).
    parameters: z
      .record(
        z.string().max(64),
        z.union([z.number().finite(), z.string().max(HOST_PARAM_VALUE_MAX_CHARS), z.boolean()])
      )
      .optional()
      .refine((p) => !p || Object.keys(p).length <= MAX_JOURNAL_PARAM_KEYS, {
        message: 'parameter key count exceeds the 64-key cap',
      }),
  })
  .superRefine((val, ctx) => {
    // Per-kind required fields (the old hand-rolled checks).
    if (val.kind === 'command' && !val.commandName) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['commandName'], message: 'commandName is required for kind=command' });
    }
    if (val.kind === 'inject' && !val.faultType) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['faultType'], message: 'faultType is required for kind=inject' });
    }
    // Canonical-fault gate (mirrors InjectAnomalySchema): an inject intent
    // naming a fault the twin does not model is refused HERE — never relayed
    // to the host seat, never journaled as injected. The transform above has
    // already canonicalized known tokens/aliases, so anything unmapped here
    // is unknown by definition. command/clear kinds do not carry a fault and
    // are unaffected.
    if (val.kind === 'inject' && val.faultType && normalizeFaultType(val.faultType) === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['faultType'],
        message: `'${val.faultType}' is not a known fault type — inject one of the canonical twin faults (or a recognized alias)`,
      });
    }
    if (val.parameters) {
      let bytes = 0;
      try {
        bytes = Buffer.byteLength(JSON.stringify(val.parameters), 'utf8');
      } catch {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['parameters'], message: 'parameters is not serializable' });
        return;
      }
      if (bytes > MAX_JOURNAL_PARAM_TOTAL_BYTES) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['parameters'], message: 'parameter byte count exceeds the 16 KiB cap' });
      }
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
let credentialsLoadFailed = false;
void loadOperatorCredentials()
  .then((loaded) => {
    if (loaded) {
      operatorCredentials = loaded;
      log.info({ identities: Object.keys(loaded).length }, '[Auth] Operator credential registry hydrated');
    }
  })
  .catch((err: unknown) => {
    credentialsLoadFailed = true;
    log.error({ err: err instanceof Error ? err.message : String(err) }, '[Auth] operator credential registry failed to load — failing closed');
    process.exitCode = 1;
  });
function hashCredential(credential: string): string {
  return createHash('sha256').update(`orbitdeck-cred:${credential}`).digest('hex');
}
/** WAVE-4: now returns a promise so the register route can await durability. */
function persistCredentials(): Promise<void> {
  return saveOperatorCredentials(operatorCredentials);
}
// Issued-token revocation (jti → exp) + its 60 s sweeper live in
// ./auth.ts (imported above). The inline duplicate was deleted with the
// inline verifier — one registry, not two.

app.get('/api/health', (_req, res) => {
  // SRV-L5 fix: this endpoint used to disclose the full ALLOWED_ORIGINS list,
  // the JWT algorithm and the token expiry to anonymous callers. Trim to the
  // minimal liveness fields (a grep of src/web confirmed no client reads the
  // removed fields). SRV-L3/L14: `redis` surfaces shared Redis client health.
  res.json({
    status: 'OPERATIONAL',
    activeSessionCount: activeSessions.size(),
    uptime: process.uptime(),
    redis: getRedisHealth(),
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
    // SEC (defect audit): the raw `aggregateRound` message includes the
    // offending contributor's operatorId and internal widths — echoing it to
    // the caller discloses another seat's identity and internal detail. Log it
    // server-side (where an operator can act on it) and return a fixed string.
    log.error({ err, roomId, by: claims.operatorId }, '[Federated] Round aggregation rejected');
    return res.status(422).json({
      error: 'Round aggregation failed: a contribution violates the aggregation contract (weightDelta must be uniform width and L2 norm <= 1). Re-submit a corrected contribution, then close again.',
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

// verifyAuthHeader is imported from ./auth.ts (single source; the inline
// duplicate was deleted with the inline verifier).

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
  // SEC audit #1+#2: every privileged-mint refusal answers the SAME generic
  // 403 body. The old per-branch messages were an enumeration oracle (unknown
  // vs revoked vs wrong-role vs bad-secret vs bad-credential were
  // distinguishable at a glance). The precise reason is kept server-side in
  // the log; the wire only ever sees "Invalid credentials". Each failure also
  // records a per-operatorId backoff (rateLimiting.ts) so guessing against
  // one name slows exponentially. failPrivileged never touches the 400/429/
  // 503 paths — malformed bodies, an exhausted mint budget, and a registry
  // that failed to load keep their distinct, non-credential answers.
  const failPrivileged = (reason: string): void => {
    const delayMs = operatorId ? recordAuthFailure(operatorId) : 0;
    log.warn({ operatorId: operatorId ?? '(none)', reason, delayMs }, '[auth/token] privileged mint refused');
    if (delayMs > 0) {
      setTimeout(() => res.status(403).json({ error: 'Invalid credentials' }), delayMs);
    } else {
      res.status(403).json({ error: 'Invalid credentials' });
    }
  };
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
    if (credentialsLoadFailed) {
      return res.status(503).json({ error: 'Operator credential registry failed to load — service unavailable' });
    }
    if (entry) {
      // D-03: the identity is registered — the per-identity credential is the
      // ONLY thing that authenticates it. The shared secret is no longer
      // accepted for registered names (rotation/revocation must be
      // meaningful).
      if (entry.revokedAt) {
        return failPrivileged('identity-revoked');
      }
      if (!credential || !safeSecretEqual(hashCredential(credential), entry.credentialHash)) {
        return failPrivileged('invalid-credential');
      }
      if (entry.role !== requestedRole) {
        return failPrivileged('role-mismatch');
      }
    } else {
      // D-03 bootstrap: an unregistered privileged name falls back to the
      // shared secret — identical to the pre-registry flow, so existing
      // deployments and tests keep working. Registering the identity
      // (POST /api/auth/register) then moves it onto the per-identity
      // credential path, at which point the shared secret stops working for
      // it.
      if (!TOKEN_REGISTRATION_SECRET) {
        return failPrivileged('registration-secret-not-configured');
      }
      if (!safeSecretEqual(registrationSecret, TOKEN_REGISTRATION_SECRET)) {
        return failPrivileged('invalid-registration-secret');
      }
    }
    // A valid credential (or bootstrap secret) authenticates the caller, so
    // the named identity it supplies is trusted.
    operatorIdTrusted = true;
    if (operatorId) clearAuthFailureBackoff(operatorId);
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
  // F5: sign through auth.ts's SINGLE source. signMissionToken() derives the
  // key from the real key material and the options from the shared sign
  // options, and adds the fresh jti. The inline key selection that lived here
  // was a second copy of the rule the SEC-09 extraction exists to keep in one
  // place; both copies agreed, which is exactly why the drift was invisible —
  // a future key-material change in one path would have silently 401'd every
  // minted token, and it would have looked like a clock problem.
  // tests/f5MintSignerDelegation.test.ts guards this region against
  // re-inlining the selection.
  const token = signMissionToken({
    operatorId: operatorIdValue,
    role: requestedRole,
    callsign: callsign || 'FLIGHT-1',
  });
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
  res.json({ token, operatorId: operatorIdValue, role: requestedRole, expiresInSeconds: JWT_TOKEN_EXPIRY_SECONDS });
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

/** Parse one non-negative integer paging query parameter.
 *  Absent → undefined; present but not a plain non-negative integer → null
 *  (the caller answers 400 — silently clamping 'abc' to the default would make
 *  a mistyped page look like a real one). */
function parsePagingInt(value: string | undefined): number | undefined | null {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : null;
}

/**
 * GET /api/rooms/:roomId/journal — membership-gated, PAGINATED journal read.
 *
 * S1-3(b) (server sweep): this route used to serialise the WHOLE journal —
 * every event plus every mirror sample, up to 10 000 events and 2 h of 1 Hz
 * samples — in one JSON.stringify + one socket write, with no pagination. Any
 * seat could repeat the read and pin the event loop for seconds per request.
 *
 * CONTRACT (the events window is in FILE / true append order):
 *   • no params      → the LAST `JOURNAL_PAGE_DEFAULT_LIMIT` (200) events —
 *                      the newest tail a debrief opens on. Backward compatible:
 *                      the body is still the RoomJournal shape the web client
 *                      (MissionTheaterModal) parses — `events` remains an
 *                      array under the same key — PLUS page metadata.
 *   • `?limit=N`     → page size; clamped to [1, JOURNAL_PAGE_MAX_LIMIT (1000)].
 *   • `?before=<seq>`→ only events with seq STRICTLY below `seq` (walk newest
 *                      to oldest without repeats at page boundaries).
 *   • `?offset=N`    → file-order offset into the event array (mutually
 *                      exclusive with `before`).
 *   • malformed numeric params → 400.
 *
 * RESPONSE: the journal identity fields + the whole (bounded: 2 h) mirror
 * stream + the paged `events` window, and:
 *   total            — TOTAL events in the stored journal (not the page size)
 *   returned         — events in this page
 *   eventsOffset     — file-order offset of the window's first event
 *   eventsLimit      — resolved page size
 *   eventsTruncated  — true when the response holds less than `total`
 *   chain            — { ok, reason? } verdict over the WHOLE stored journal
 *                      (events + mirrors, merged on seq), so a truncated page
 *                      still states honestly whether the recording verifies.
 *                      It is the chain-only verdict: a forged head over a
 *                      recomputed chain needs the RS256 signature, which the
 *                      signature fields on the body carry for clients that
 *                      check it (Mission Theater does, via verifySignedJournal
 *                      when the gateway key is fetchable).
 */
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
  // S1-3(b): resolve the paging window BEFORE the signature work, so a
  // malformed request never costs an RSA op.
  const limitParam = parsePagingInt(qStr(req.query.limit));
  const beforeParam = parsePagingInt(qStr(req.query.before));
  const offsetParam = parsePagingInt(qStr(req.query.offset));
  if (limitParam === null || beforeParam === null || offsetParam === null) {
    return res.status(400).json({ error: 'limit, before and offset must be non-negative integers' });
  }
  if (beforeParam !== undefined && offsetParam !== undefined) {
    return res.status(400).json({ error: 'before and offset are mutually exclusive' });
  }
  const limit = Math.min(JOURNAL_PAGE_MAX_LIMIT, Math.max(1, limitParam ?? JOURNAL_PAGE_DEFAULT_LIMIT));
  const allEvents = journal.events;
  const total = allEvents.length;
  // `before` names a seq boundary; translate it to a file-order position
  // (events are append-ordered, so the first event with seq >= before starts
  // the older-than window). A before= smaller than every seq yields an empty
  // page rather than an error — the walk simply ends.
  let end: number;
  if (beforeParam !== undefined) {
    end = allEvents.findIndex((e) => e.seq >= beforeParam);
    if (end === -1) end = total; // every event is older than the boundary
  } else {
    end = total; // the newest tail (or offset, clamped below)
  }
  let start: number;
  if (offsetParam !== undefined) {
    start = Math.min(offsetParam, end);
  } else {
    start = Math.max(0, end - limit);
  }
  const pageEnd = Math.min(end, start + limit);
  const page = allEvents.slice(start, pageEnd);
  // Chain verdict over the WHOLE stored journal — CHAIN-ONLY by construction:
  // only events/mirrors/chainHead are handed to the verifier, so the signature
  // is never fed a head it is not checked against here (the client owns the
  // RS256 check via the JWKS + verifySignedJournal; a server-side chain-only
  // verdict that failed closed on a signature it did not check would report
  // every signed journal as unverifiable).
  const verdict = await verifyJournalChain({ events: journal.events, mirrors: journal.mirrors, chainHead: journal.chainHead });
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
  let chainHeadSig = journal.chainHeadSig;
  let chainHeadSigAlgorithm = journal.chainHeadSigAlgorithm;
  if (JWT_ALGO === 'RS256' && JWT_PRIVATE_KEY) {
    const sig = await signJournalHeadSignature(journal.chainHead, JWT_PRIVATE_KEY);
    if (sig) {
      chainHeadSig = sig;
      chainHeadSigAlgorithm = 'RS256';
    }
  }
  res.json({
    ...journal,
    events: page,
    chainHeadSig,
    chainHeadSigAlgorithm,
    total,
    returned: page.length,
    eventsOffset: start,
    eventsLimit: limit,
    eventsTruncated: page.length < total,
    chain: verdict,
  });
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
  // Evidence pack step 7: the step-2/3/4 fields are now SIGNED for records
  // minted with certificateHashV2:true (see aarCanonicalization.ts), so they
  // stop riding through as unexamined loose extras (the same reason
  // seniorBaselineComparison is validated above) and get strict sub-schemas
  // mirroring it. A malformed value in a now-signed field is a schema reject,
  // not a digest over garbage. Bounds mirror the producers:
  //   - stepCompletions: twinStore/campaignOrchestrator emit at most one
  //     entry per checklist step; 512 is a generous ceiling no real run
  //     reaches (a longer list is a fabricated record, not evidence).
  //   - journalSnapshot: snapshotMissionJournal caps parameter strings at
  //     2048 chars / 64 keys and labels at 256 chars, trims to 12,288
  //     serialized bytes total; injected parameters are bounded scalars.
  // Legacy records (no marker) are unaffected: every entry stays optional.
  certificateHashV2: z.boolean().optional(),
  profileId: z.string().min(1).max(128).optional(),
  spacecraftModelId: z.string().min(1).max(128).optional(),
  scenarioPackId: z.string().min(1).max(128).optional(),
  scenarioSourceHash: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  profileSchemaVersion: z.number().int().min(0).optional(),
  stepCompletions: z.array(z.object({
    id: z.string().min(1).max(128),
    seconds: z.number().min(0),
  }).strict()).max(512).optional(),
  journalSnapshot: z.object({
    version: z.literal(1),
    truncated: z.boolean(),
    omittedCount: z.number().int().min(0),
    events: z.array(z.object({
      seq: z.number().int().min(0),
      kind: z.enum(['inject', 'clear', 'command']),
      atMissionTimeSeconds: z.number().min(0),
      wallClockMs: z.number().min(0),
      label: z.string().max(256).optional(),
      faultType: z.string().max(128).optional(),
      intensity: z.number().min(0).optional(),
      injectParams: z.record(
        z.string(),
        z.union([z.number().finite(), z.boolean()]),
      ).refine((o) => Object.keys(o).length <= 64, { message: 'injectParams exceeds 64 keys' }).optional(),
      commandName: z.string().max(128).optional(),
      parameters: z.record(
        z.string(),
        z.union([
          z.number().finite(),
          z.boolean(),
          z.string().max(2048),
        ]),
      ).refine((o) => Object.keys(o).length <= 64, { message: 'parameters exceeds 64 keys' }).optional(),
    }).strict()).max(512),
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
  // F3: per-operator read budget, charged AFTER auth so the key is a verified
  // operatorId. The store page is index-backed (persistence.listAars), so this
  // bounds a client that would otherwise re-read the whole log repeatedly.
  if (!aarReadRateLimiter.hit(claims.operatorId)) {
    return res.status(429).json({ error: 'Too many AAR reads; retry shortly' });
  }
  // W47: newest first, hard cap limit ≤ 100 so one caller can't drain the file.
  const limit = Math.min(100, Math.max(1, parseInt(qStr(req.query.limit) ?? '') || 50));
  const offset = Math.max(0, parseInt(qStr(req.query.offset) ?? '') || 0);
  // S2 (AAR ownership scoping): page ONLY the caller's records — the owner
  // filter runs BEFORE paging in the store, so a caller with records scattered
  // through a log full of other operators' activity still gets a full, newest-
  // first page of its own. `total` therefore counts the CALLER's records (an
  // honest page ceiling), not the store-wide line count.
  listAars(limit, offset, claims.operatorId)
    .then(({ aars, total }) => {
      res.json({
        aars: aars.map((e) => ({ id: e.record.id, storedAt: e.storedAt, record: e.record })),
        total,
        returned: aars.length,
        limit,
        offset,
      });
    })
    .catch((err: unknown) => {
      log.error({ err }, '[AAR] Failed to read store');
      res.status(500).json({ error: 'Failed to read AAR store' });
    });
});

// ─── AAR certificate: signed, third-party-verifiable export ────────────────
//
// WHY THIS EXISTS. `GET /api/aar/:id/verify` is owner-scoped: it 404s any
// record the caller does not own (see the S2 gate above), so a review board or
// external auditor — a different operator — could not check a certificate. The
// one-pager sold that chain as "a review board can verify", which was false.
//
// The fix uses key material that already exists: auth.ts loads an RS256 pair
// (keys/jwt_private.pem / jwt_public.pem) or falls back to HS256. An RS256
// signature is checkable with only the PUBLIC key, which is the standard
// verifiable-credential shape (W3C VC): the issuer signs, anyone holding the
// public key verifies, no bearer token required.
//
// FAIL-CLOSED: if the deployment is on HS256 (no key pair), we REFUSE to issue
// a signature. An HS256 signature is not publicly verifiable — emitting one
// would recreate the exact overstatement this endpoint exists to fix.
//
// EXPORT (`POST /api/aar/:id/export-signed`, owner only) returns a bundle:
//   { record: <canonical record>, recordHash: <sha256 hex>, signature: <base64> }
// signed over `recordHash` with SHA256, so the signature covers the canonical
// form, not a re-serialisation that might differ.
//
// VERIFY (`GET /api/aar/verify-signed?recordHash=…&signature=…`) is PUBLIC and
// answers only "does this signature cover this hash under our public key". It
// deliberately does NOT look up the record: a verifier holding a bundle can
// check it offline-equivalently without the server disclosing any owner's data.
// Associating a hash with a stored record still requires that owner's token
// through the existing route — verification and disclosure are separate.

/** True when this deployment can issue publicly-verifiable signatures. */
function canSignPublicly(): boolean {
  return JWT_ALGO === 'RS256' && !!JWT_PRIVATE_KEY && !!JWT_PUBLIC_KEY;
}

app.post('/api/aar/:id/export-signed', (req, res) => {
  const claims = verifyAuthHeader(qStr(req.headers.authorization));
  if (!claims) return res.status(401).json({ error: 'Authentication required: missing or invalid mission token' });
  if (!canSignPublicly()) {
    return res.status(501).json({
      error: 'Signed export unavailable: this deployment has no RS256 key pair, so it cannot issue a publicly verifiable signature.',
      code: 'NO_RS256_KEYS',
    });
  }
  getAar(req.params.id)
    .then((entry) => {
      if (!entry || entry.record.ownerOperatorId !== claims.operatorId) {
        return res.status(404).json({ error: `AAR record ${req.params.id} not found` });
      }
      const recordHash = computeCertificateHash(entry.record, qStr(req.query.certNumber));
      const signature = cryptoSign('sha256', Buffer.from(recordHash, 'utf8'), {
        key: JWT_PRIVATE_KEY!,
        padding: cryptoConstants.RSA_PKCS1_PADDING,
      }).toString('base64');
      res.json({
        id: entry.record.id,
        storedAt: entry.storedAt,
        record: entry.record,
        recordHash,
        signature,
        algorithm: 'RS256',
        signedOver: 'recordHash',
      });
    })
    .catch((err: unknown) => {
      log.error({ err }, '[AAR] Failed to read store for signed export');
      res.status(500).json({ error: 'Failed to read AAR store' });
    });
});

// PUBLIC. No auth: the whole point is that a verifier who is not the owner and
// holds no mission token can check a signature the owner handed them.
app.get('/api/aar/verify-signed', (req, res) => {
  const recordHash = qStr(req.query.recordHash);
  const signature = qStr(req.query.signature);
  if (!recordHash || !signature) {
    return res.status(400).json({ error: 'Both recordHash and signature are required' });
  }
  if (!canSignPublicly()) {
    return res.status(501).json({
      error: 'Signed verification unavailable: this deployment has no RS256 public key.',
      code: 'NO_RS256_KEYS',
    });
  }
  let valid = false;
  try {
    valid = cryptoVerify(
      'sha256',
      Buffer.from(recordHash, 'utf8'),
      { key: JWT_PUBLIC_KEY!, padding: cryptoConstants.RSA_PKCS1_PADDING },
      Buffer.from(signature, 'base64'),
    );
  } catch {
    // A malformed signature is a VERIFICATION FAILURE, not a server error —
    // a verifier must not be able to distinguish "bad signature" from "bad
    // encoding" by status code, or the endpoint leaks a tamper oracle.
    valid = false;
  }
  res.json({
    valid,
    algorithm: 'RS256',
    signedOver: 'recordHash',
    note: valid
      ? 'This signature was issued by an OrbitDeck deployment over the given record hash. It proves integrity and issuance, not that the underlying claims are true.'
      : 'Signature does not verify against this deployment\'s public key.',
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

/** S1-6(a): per-pack validation cache.
 *
 *  GET /api/scenarios/packs is PUBLIC and used to YAML-parse + schema-validate
 *  EVERY stored pack on EVERY request; with N packs of up to 64 KB each, one
 *  anonymous caller repeating the listing is O(N × 64 KB) of CPU-bound parse
 *  work per request. The cache keys on the pack's STAT IDENTITY — a listing
 *  stat()s each file anyway (for storedAt), so an unchanged pack costs a map
 *  lookup, and a modified one (mtimeMs OR size changed) re-validates exactly
 *  once. Entries are dropped on publish and delete (see the routes) and pruned
 *  to the current listing, so a pack removed out-of-band cannot be served
 *  from a stale entry. */
const scenarioPackValidationCache = new Map<string, { mtimeMs: number; sizeBytes: number; errors: string[] }>();

/** S1-6(a): validation errors for one listed pack, re-validating only when
 *  the packed file's identity changed since the cached run. Validation goes
 *  through the `packValidators` indirection so tests can observe (and count)
 *  every real invocation. An entry with no stat identity (unreadable body —
 *  it already carries its own error list) is never cached. */
function cachedPackValidationErrors(pack: { id: string; yaml: string; errors: string[]; mtimeMs?: number; sizeBytes?: number }): string[] {
  if (pack.errors.length > 0) return pack.errors;
  if (pack.mtimeMs === undefined || pack.sizeBytes === undefined) {
    return packValidators.validateScenarioPack(pack.yaml);
  }
  const cached = scenarioPackValidationCache.get(pack.id);
  if (cached && cached.mtimeMs === pack.mtimeMs && cached.sizeBytes === pack.sizeBytes) {
    return cached.errors;
  }
  const errors = packValidators.validateScenarioPack(pack.yaml);
  scenarioPackValidationCache.set(pack.id, { mtimeMs: pack.mtimeMs, sizeBytes: pack.sizeBytes, errors });
  return errors;
}

/** S1-6: the INDIRECTION the validation cache calls through.
 *
 *  The cache's contract — "a cached entry means the validator was NOT invoked"
 *  — must be provable by a test that spies on the validator itself, and a
 *  module-internal call inside the same file is not interceptable. Every
 *  production caller (the GET listing's cache miss path and the POST publish
 *  pre-check) invokes THIS binding, never `validateScenarioPack` directly, so
 *  `vi.spyOn(server.__test__.packValidators, 'validateScenarioPack')` observes
 *  every real validation. A JS object property is deliberate: an ESM namespace
 *  import is frozen and cannot be spied on. */
const packValidators = { validateScenarioPack };

/** S1-6: per-operator scenario-pack quota.
 *
 *  Pack COUNT and per-request listing cost were unbounded: POST had no quota,
 *  and GET re-parsed every stored pack's YAML on every (unauthenticated)
 *  request. The count check is per-operator (the .owner sidecar decides which
 *  packs an operator already holds; an overwrite of one's OWN pack does not
 *  spend quota), so one instructor cannot fill the disk at another's expense.
 *  50 is far above a real authoring studio's working set. */
const MAX_PACKS_PER_OPERATOR = 50;

/** S1-6: decide whether a publish may proceed, ahead of `publishScenarioPackAsOwner`.
 *
 *  `exists`/`ownerOf` are the store's ownership read and `ownedCount` the
 *  caller's current pack count (both supplied by the route; this helper stays
 *  pure so every branch is unit-testable without fs). Policy:
 *    • new pack, owner under quota            → 'allowed' (publish)
 *    • new pack, owner AT quota               → 'quota' (route answers 429 PACK_QUOTA)
 *    • existing pack owned by the caller      → 'allowed' (an overwrite: a
 *      rewrite of their own pack; the count is unchanged, so no charge)
 *    • existing pack owned by someone else    → 'conflict' (the existing 409
 *      path decides the response; the store re-checks atomically on publish)
 *    • existing unowned pack                  → quota-checked like a new pack
 *      (claiming a leftover file is how out-of-band packs enter ownership)
 */
type PackQuotaDecision =
  | { outcome: 'allowed' }
  | { outcome: 'conflict' }
  | { outcome: 'quota'; limit: number; owned: number };

function reservePackPublishQuota(
  exists: boolean,
  ownerOf: string | null,
  caller: string,
  ownedCount: number,
): PackQuotaDecision {
  const limit = MAX_PACKS_PER_OPERATOR;
  if (exists && ownerOf !== null && ownerOf !== caller) return { outcome: 'conflict' };
  if (exists && ownerOf === caller) return { outcome: 'allowed' }; // overwrite of own pack
  if (ownedCount >= limit) return { outcome: 'quota', limit, owned: ownedCount };
  return { outcome: 'allowed' };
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
      // S1-6(a): validation is CACHED by (mtimeMs, size) — an unchanged pack
      // is not re-parsed on every request; a modified/deleted one re-validates
      // (or leaves the listing) because the stat identity changed or the pack
      // is gone. Prune cache entries for packs no longer listed so the map is
      // bounded by the store, not by every id ever seen.
      const liveIds = new Set(packs.map((p) => p.id));
      for (const id of scenarioPackValidationCache.keys()) {
        if (!liveIds.has(id)) scenarioPackValidationCache.delete(id);
      }
      // Raw YAML is included so the client compiles with its own shared
      // fault-routing gate (resolveScenarioFault stays the single compile gate).
      res.json({
        total: packs.length,
        packs: packs.map(({ createdBy: _owner, mtimeMs: _mtime, sizeBytes: _size, ...rest }) => ({
          ...rest,
          errors: rest.errors.length ? rest.errors : cachedPackValidationErrors({ id: rest.id, yaml: rest.yaml, errors: rest.errors, mtimeMs: _mtime, sizeBytes: _size }),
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
  const errors = packValidators.validateScenarioPack(parsed.data.yaml);
  if (errors.length) {
    return res.status(422).json({ error: 'Scenario YAML failed schema validation', errors });
  }
  // S1-6(b): per-operator pack quota. The ownership read and the owned-count
  // are queued store reads; the decision itself is the pure
  // reservePackPublishQuota (see its contract). The store's publish re-checks
  // ownership atomically, so a race here can only under- or over-admit within
  // one request's gap — the durable guard against clobbering stays
  // publishScenarioPackAsOwner's.
  Promise.all([getScenarioPackOwnership(safeId), countScenarioPacksOwnedBy(claims.operatorId)])
    .then(([ownership, ownedCount]) => {
      const decision = reservePackPublishQuota(ownership.exists, ownership.createdBy, claims.operatorId, ownedCount);
      if (decision.outcome === 'conflict') {
        return res.status(409).json({
          error: `Scenario pack ${safeId} is owned by another instructor`,
          owner: ownership.createdBy,
        });
      }
      if (decision.outcome === 'quota') {
        return res.status(429).json({
          error: `Pack quota exceeded: max ${decision.limit} packs per instructor`,
          code: 'PACK_QUOTA',
        });
      }
      return publishScenarioPackAsOwner(safeId, parsed.data.yaml, claims.operatorId)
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
          // S1-6(a): the body changed on disk, so the cached validation of the
          // OLD content must never be served for the new one.
          scenarioPackValidationCache.delete(safeId);
          const pack = result.pack;
          log.info({ id: safeId, operatorId: claims.operatorId }, `[ScenarioPack] Published ${safeId} by ${claims.operatorId}`);
          res.status(201).json({ id: pack.id, storedAt: pack.storedAt, errors: [] });
        })
        .catch((err: unknown) => {
          log.error({ err, id: safeId }, '[ScenarioPack] Failed to persist');
          res.status(500).json({ error: 'Failed to persist scenario pack' });
        });
    })
    .catch((err: unknown) => {
      log.error({ err, id: safeId }, '[ScenarioPack] Failed to check quota');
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
      // S1-6(a): the pack is gone — its cached validation must not outlive it.
      scenarioPackValidationCache.delete(safeId);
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
//
// WHICH certNumber IS HASHED. The client now mints the number at completion and
// stores it ON the record, so the default must be the record's own number — not
// `undefined`. Before, a no-override verify hashed a record with NEITHER certNumber
// nor successAssessment while the PDF hashed both, so the two digests could never
// agree. The `?certNumber=` query still wins (old clients / old records that were
// stored without theirs), and an override-absent, record-without-certNumber verify
// still hashes the exact historical bytes.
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
      // Query override first (keeps old clients working), else the stored record's
      // own certNumber (what export-signed computes over). Both `undefined` falls
      // back to the historical, certNumber-less canonical bytes.
      const recordHash = computeCertificateHash(
        entry.record,
        certNumberOverride ?? entry.record.certNumber,
      );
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
      socket.data.user = { operatorId: `GUEST-${socket.id.slice(0, 4).toUpperCase()}`, role: 'trainee' as MissionRole, callsign: 'GUEST', isGuest: true } as JwtPayload;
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
    // isGuest is a server-side-only marker (JwtPayload, auth.ts): the sole
    // lawful source is the synthetic guest minted in the no-token branch above.
    // A verified token carrying isGuest:true must not smuggle the guest
    // passthrough in refuseIfSessionTokenStale (which skips exp/revocation on
    // that flag) — strip it before assignment, so no token claim can ever set it.
    delete decoded.isGuest;
    socket.data.user = decoded;
    return next();
  } catch (err) {
    // ENH-05: classify expired vs invalid so token-expiry storms are greppable.
    recordHandshakeFailure(err instanceof Error && /expired/i.test(err.message) ? 'token_expired' : 'invalid_token');
    return next(new Error('Authentication failed: Invalid mission token'));
  }
});

// ─── Room admission ──────────────────────────────────────────────────────────
// canJoinRoom + its result type live in ./roomAdmission.ts (imported above,
// single source). The inline duplicate (canJoinRoom / instructorSeatAuthorized
// / CanJoinRoomResult — S-04 gate, W53/W56 rules) was deleted: the extracted
// module carries the rules verbatim and is what roomAdmission.test.ts pins.
// server.ts supplies the room lookup (`activeSessions`) at the call site.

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

// ─── Socket session-token revalidation (GAP-4) ───────────────────────────────
// The handshake middleware (io.use above) verifies the token ONCE, at connect
// time. A socket that stays connected past its token's exp — or whose jti is
// revoked mid-session (logout / credential rotation, which lands in
// revokedTokenIds) — would otherwise keep full command rights until the
// transport drops. Every state-mutating handler below calls this first: on a
// stale token it emits UNAUTHORIZED (the stale-session code — the client
// classifiers in commandConsoleLogic / socketService / MultiplayerRoomModal
// register it as a refusal), force-disconnects, and returns true so the
// handler aborts. Guest seats pass through ONLY on the explicit `isGuest`
// flag set by the ALLOW_GUEST branch above (on the server-constructed object,
// never on a decoded token — the handshake strips any isGuest claim before
// assignment above) — never on the absence of jti/exp:
// the handshake requires only operatorId/role, so a verified token minted
// without exp/jti (an external signer sharing the HS256 secret, or the dev
// fallback) would satisfy an absence test and sail through forever. A
// non-guest token with no numeric exp is therefore stale by definition.
function refuseIfSessionTokenStale(socket: Socket, user: JwtPayload): boolean {
  if (user?.isGuest) return false; // guest seat — nothing to revalidate
  const expired = typeof user?.exp !== 'number' || user.exp * 1000 <= Date.now();
  const revoked = Boolean(user?.jti && revokedTokenIds.has(user.jti));
  if (!expired && !revoked) return false;
  socket.emit('error', { code: 'UNAUTHORIZED', message: 'Session token expired or revoked — reconnect with a fresh mission token' });
  socket.disconnect(true);
  return true;
}

io.on('connection', (socket) => {
  const user: JwtPayload = socket.data.user;
  log.info({ operatorId: user?.operatorId || socket.id, role: user?.role, socketId: socket.id, algo: JWT_ALGO }, `[Socket Connected] Operator: ${user?.operatorId || socket.id} Role: ${user?.role} Algo:${JWT_ALGO}`);

  socket.on('join_room', (raw: unknown) => {
    if (refuseIfSessionTokenStale(socket, user)) return;
    // S1-2(b): the join budget must survive reconnects. The per-socket bucket
    // alone is reset on disconnect (SEC-08 contract), so a reconnect loop got
    // a fresh 10-join budget on every socket. The verified operatorId from
    // the handshake now also charges a per-operator bucket that is NOT reset
    // on disconnect (pruned only by the 60s sweep) — and if a socket somehow
    // has no identity (the auth middleware rejects those), fall back to the
    // per-socket bucket alone, preserving the old semantics for that case.
    const joinLimited = isJoinRateLimited(socket.id)
      || Boolean(user?.operatorId && isOperatorJoinRateLimited(user.operatorId));
    if (joinLimited) {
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
    const gate = canJoinRoom(socket, roomId, (id) => activeSessions.get(id));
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
    journalRoomEvent(session, {
      kind: 'session',
      actor: user.operatorId,
      role: effectiveRole,
      label: `${effectiveRole} seat joined${parsed.data.spacecraftId ? ` (spacecraft ${parsed.data.spacecraftId})` : ''}`,
    });
    // S1-2(c): a joining operator is a reader; the aged-out churn tail is
    // pruned on the same pass so readers do not accumulate forever. Bounding
    // the set by the churn budget itself is deliberately NOT done here: read
    // access is granted by the journaled seat claim, and a rolled-up join is
    // the evidence loss this whole fix exists to prevent — not a licence to
    // revoke an already-recorded reader.
    session.journalReaders.add(user.operatorId);
    pruneJournalReaders(roomId);
    io.to(roomId).emit('session_state_update', roomSessionBroadcast(session));
    log.info({ socketId: socket.id, operatorId: user.operatorId, roomId, role: effectiveRole }, `[Room Joined] ${socket.id} (${user.operatorId}) entered ${roomId} as ${effectiveRole}`);
  });

  socket.on('inject_anomaly', (raw: unknown) => {
    if (refuseIfSessionTokenStale(socket, user)) return;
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
    if (refuseIfSessionTokenStale(socket, user)) return;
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
    if (refuseIfSessionTokenStale(socket, user)) return;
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
    if (refuseIfSessionTokenStale(socket, user)) return;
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
      appendMirrorSampleForTest(session, missionTime, nowMs, state as Record<string, unknown>, alarms.length);
      persistSession(session); // D-01: mirror samples + sample clock mutate the session
    }
  });

  socket.on('host_command', (raw: unknown) => {
    if (refuseIfSessionTokenStale(socket, user)) return;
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
    if (refuseIfSessionTokenStale(socket, user)) return;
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
            // S1-2(c): prune stale readers on the path churn actually drives.
            if (user?.operatorId) pruneJournalReaders(roomId);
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

// ─── W59/ISS-08 step 3: the commercial surface ──────────────────────────────
// G4 (named trainee seats): `routes/commercial.ts` has owned this route group
// since the modularization pass, but nothing ever MOUNTED it — the registrar
// was reachable only from its own unit-test harness, so `/api/commercial/*`
// answered 404 on the live gateway. That is what made a named trainee seat
// impossible in the shipped build: `store.provisionSeat` could create one, and
// `POST /api/commercial/session` could mint its account-scoped token, but no
// client could reach either. Registering here (after the body parsers, before
// the JSON 404 catch-all) is the whole wiring; every dependency below is the
// production implementation, never a stub.
//
// The webhook's raw-body capture is mounted EARLIER, before the global
// `express.json()` — see the note at that mount. A parser here would be too
// late: body-parser flags `req._body`, so the route's own `express.raw()`
// would skip and the HMAC would be computed over zero bytes.
registerCommercialRoutes(app, {
  store: commercialAccounts,
  billingSink: createBillingEventSink(),
  verifyAuthHeader: (authHeader) => {
    const claims = verifyAuthHeader(authHeader);
    if (!claims) return null;
    return claims.accountId
      ? { operatorId: claims.operatorId, accountId: claims.accountId }
      : { operatorId: claims.operatorId };
  },
  signToken: signMissionToken,
  billingSecret: process.env.BILLING_WEBHOOK_SECRET || '',
  // The usage report asks how many named seats the ACCOUNT holds. The store
  // owns that roster, so it answers directly rather than trusting the
  // entitlement view's snapshot.
  countAccountSeats: (accountId) => commercialAccounts.countSeats(accountId),
  // `countAccountRooms` is deliberately omitted: RoomSession has a `createdBy`
  // OPERATOR and no account dimension, so there is no honest per-account room
  // count today. Omitting it makes the usage report say "unavailable" rather
  // than report a wrong zero. Revisit when rooms become organisation-owned.
} satisfies CommercialRouteDeps);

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
const testSurface = { app, io, server, activeSessions, joinRateLimiter, operatorJoinRateLimiter, injectRateLimiter, clearRateLimiter, telecommandRateLimiter, hostStateRateLimiter, hostCommandRateLimiter, hostReleaseRateLimiter, tokenMintRateLimiter, TOKEN_MINT_MAX, saraswatiRateLimiter, aarPostRateLimiter, aarReadRateLimiter, pruneRateLimiters, rateLimiters: PRUNED_RATE_LIMITERS, resetAuthRateLimitForTest, resetAuthFailureBackoffForTest, resetGlobalRateLimitForTest, journalSafeParameters, countRoomsForOperator, streamCsvFile, safeParseSequence, sweepStaleSessions, getOpssatSlice, getTelemanomSlice, getEsaZipLists, getMlModelsAvailable, socketRoomMap, gcSocketRoomMap, RedisSessionStore, getEsaAdbIndex, readEsaAdbLines, esaAdbIndexCache, esaAdbIndexInFlight, tleCache, tleInFlight, safeSecretEqual, validateScenarioPack, socketHandshakeTotalByReason, roomLifecycleTotal, injectAlarmLatencySamples, esaAdbIndexHitsTotal, revokedTokenIds, hashCredential, canJoinRoomForTest: (socket: Parameters<typeof canJoinRoom>[0], roomId: string) => canJoinRoom(socket, roomId, (id) => activeSessions.get(id)), pendingJournalSealCount, getEsaAdbLabels, esaAdbLabelsCache, esaAdbLabelsInFlight, weightUpdateAcks, getScenarioPackOwnership, restoreSessionCheckpointForTest: restoreSessionCheckpoint, telemetryRateLimiter, authorizeCommandActionForTest: authorizeCommandAction, deleteSessionForTest: deleteSession, journalRoomEventForTest: journalRoomEvent, resolveRepoRoot, MAX_JOURNAL_EVENTS, MAX_JOURNAL_TOTAL_BYTES, journalBodyBytes, JOURNAL_PAGE_DEFAULT_LIMIT, JOURNAL_PAGE_MAX_LIMIT, MAX_MIRROR_SAMPLES, packValidators, reservePackPublishQuota, MAX_PACKS_PER_OPERATOR, appendMirrorSampleForTest, JOIN_CHURN_JOURNAL_BUDGET, journalReadersPrunedTotalForTest: () => journalReadersPrunedTotal, pruneJournalReadersForTest: pruneJournalReaders, shouldRollUpMembershipForTest: shouldRollUpMembership, recordChurnRollupForTest: recordChurnRollup, isMembershipChurnEventForTest: isMembershipChurnEvent, CHURN_ROLLUP_ACTOR_FOR_TEST: CHURN_ROLLUP_ACTOR, TelecommandSchemaForTest: TelecommandSchema, reconnectRoomForTest: (roomId: string) => { const existing = activeSessions.get(roomId); if (existing) activeSessions.set(roomId, existing); }, shutdownForTest: shutdown, journalArchive, archivedJournalReaders, journalArchivedAt, roundReceiptArchive, roundReceiptArchivedAt, JOURNAL_ARCHIVE_CAP, JOURNAL_ARCHIVE_RETENTION_MS, JOURNAL_ARCHIVE_HARD_CAP, evictJournalArchive, evictRoundReceiptArchive, openRounds };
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
  // DEFECT-1 ordering fix: PEEK first, hydrate, consume ONLY after a
  // successful hydrate. Consuming before deserialize (the old order) renamed
  // the checkpoint to .consumed before anything was restored, so a kill /
  // power-loss (or an unflushed Redis snapshot) mid-loop lost every
  // unrestored session forever. With peek-first, a mid-hydrate death leaves
  // the checkpoint on disk and the next boot retries it.
  const checkpoint = await loadSessionCheckpoint();
  if (!checkpoint) return; // fresh install, or nothing durable to restore

  let restored = 0;
  let skipped = 0;
  // Sessions that fail to deserialize are NOT silently destroyed: they are
  // re-saved as the remainder checkpoint below so the next boot retries them.
  const remainder: Record<string, string> = {};
  for (const [roomId, raw] of Object.entries(checkpoint.sessions)) {
    const session = deserializeSession(raw);
    if (!session) {
      skipped += 1;
      remainder[roomId] = raw;
      continue;
    }
    activeSessions.set(roomId, session);
    restored += 1;
  }

  if (Object.keys(remainder).length > 0) {
    // W4 byte-preservation (remainder path): retire the PEEKED original via
    // consume FIRST (rename live → .consumed, queued ahead of the save —
    // sequential awaits on the ONE store queue, persistence.ts
    // enqueueStoreTask), preserving the FULL {good, corrupt} bytes in
    // .consumed for manual recovery, and ONLY THEN save the remainder-only
    // file as the new live checkpoint (tmp + rename). Consuming AFTER the
    // re-save would rename the remainder file itself aside and destroy the
    // very sessions this boot failed to restore — the conditional below
    // exists for that. Best-effort like the rest of restore: a failed
    // remainder re-save is logged, never fatal (this boot's sessions are in
    // memory; the next boot retries nothing — see the kill-window table in
    // the W4 fix report).
    try {
      await consumeSessionCheckpoint(); // ignore return: already peeked+hydrated
      await saveSessionCheckpoint('restore-remainder', remainder);
    } catch (err) {
      log.error({ err, skipped }, '[Boot] could not re-save unrestored checkpoint remainder');
    }
  }

  // Hydrate succeeded — consume the checkpoint this boot actually read, but
  // ONLY on the clean path (nothing skipped), where the file still holds
  // exactly what was peeked and restored. On the remainder path the consume
  // already ran ABOVE, BEFORE the remainder re-save: consumeSessionCheckpoint
  // is atomic inside the store queue (read + parse + rename in ONE queued
  // closure) and retires whatever file is current at its turn, so running it
  // again now would rename the freshly saved remainder live file aside and
  // destroy the very sessions this boot failed to restore. Running it FIRST
  // (remainder path) instead parks the peeked original in .consumed
  // (W4 byte-preservation) and leaves the remainder as the final live file.
  if (Object.keys(remainder).length === 0) {
    await consumeSessionCheckpoint();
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
  // DEFECT-1: any failure above leaves the peeked checkpoint on disk (consume
  // has not run yet, or the remainder was re-saved), so the next boot retries
  // the unrestored sessions instead of losing them forever.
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
  await closePgPool();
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



