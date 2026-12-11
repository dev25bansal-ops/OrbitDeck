import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { log, isTest } from './logger.js';
import { SERVER_PKG_DIR } from './paths.js';
import type { MissionRole } from '../../shared/roomEvents.js';

/**
 * MISSION-TOKEN AUTHENTICATION — extracted from `server.ts` (2026-10-20, ISS-08).
 *
 * WHY THIS EXISTED: `server.ts` was 4,539 lines and the whole credential
 * layer — key loading, algorithm selection, sign/verify options, the token
 * verifier and the revocation registry — lived inline in the middle of the
 * socket handler. That layer is the SECURITY-CRITICAL part of the gateway:
 * it decides who may hold an instructor seat (which carries inject / clear /
 * journal / round rights).
 *
 * The extraction is a no-op for behaviour: every rule, every fatal-abort
 * condition and every comment moved VERBATIM. What it buys:
 *
 *   1. The key-loading failure modes are unit-testable without booting the
 *      server (the half-pair abort, the unreadable-key abort, the orphan-half
 *      drop under test).
 *   2. `verifyToken` is testable as a PURE function over an injected
 *      revocation registry, so the "revoked jti fails closed" rule can be
 *      asserted directly instead of only through a live request.
 *   3. The sign/verify options are in ONE place, so the issuer/audience/
 *      maxAge triple cannot drift between the mint path and the verify path —
 *      which is precisely the class of bug SEC-09 was written to close.
 */

/**
 * The mission-token claims. Every field the gateway trusts is declared here;
 * `verifyToken` rejects a payload missing `operatorId` or `role`.
 */
export interface JwtPayload {
  operatorId: string;
  role: MissionRole;
  callsign: string;
  /**
   * The ACCOUNT (the paying organisation) this seat belongs to.
   *
   * OPTIONAL and ABSENT for every anonymous seat — which is the majority of
   * seats today, because `POST /api/auth/token` mints an unauthenticated
   * `op-<uuid>` identity for anyone who asks. An absent `accountId` means
   * "no organisation": the seat runs on the platform defaults and is not
   * governed by any plan's limits.
   *
   * `operatorId` remains what it always was — a SEAT identity, keyed by
   * `journalReaders`, `session.createdBy` and `session.hostedBy`. It is NOT
   * repurposed as a customer key. The ACCOUNT is a SECOND, parallel identity
   * dimension that hangs entitlements off; see
   * `src/shared/commercial.ts` for the catalogue and
   * `src/server/src/commercial/entitlements.ts` for the resolver.
   */
  accountId?: string;
  /**
   * Set ONLY on the synthetic guest user the socket handshake mints when no
   * token is presented and ALLOW_GUEST=true (server.ts io.use). It is a
   * SERVER-SIDE marker, never a token claim: refuseIfSessionTokenStale passes
   * a guest through on this flag alone — NOT on the absence of jti/exp,
   * which a verified token minted without those claims would also satisfy.
   */
  isGuest?: boolean;
  jti?: string;
  iat?: number;
  exp?: number;
}

// ─── Key material bootstrap ────────────────────────────────────────────────
// I4: Auto-load RS256 keys from keys/ folder if env vars not set (for local dev/Mumbai prod)
// A6 #8: this bootstrap is the SINGLE RS256 key loader — server.ts imports the
// exported JWT_* consts below and must not duplicate it (a second copy there
// only re-mutated process.env after these consts were captured).
// D-05: fail closed. The previous code swallowed any load failure and fell
// through to the dev HS256 fallback secret — a configured-but-broken RS256
// deployment silently downgraded to a shared, guessable credential. Now:
//   - one key file present without the other  → fatal (half-configured pair
//     would otherwise downgrade to HS256 with no signal)
//   - a read/parse failure on a present file → fatal
//   - neither file present                      → dev default (unchanged)
try {
  // JWT env half-key fail-closed (auth audit): exactly one of
  // JWT_PRIVATE_KEY / JWT_PUBLIC_KEY set in the environment is a half-configured
  // RS256 pair. Under RS256, JWT_ALGO is selected as RS256 only when BOTH are
  // present, so a single half would silently downgrade token verification to
  // HS256 with the shared secret — the same downgrade the file-pair guard below
  // refuses. Mirror it: refuse to start rather than verify with a weaker
  // algorithm than the operator configured. Empty strings count as unset (the
  // suites set '' explicitly when they mean "no RS256"), and like the file-pair
  // guard this is exempt under the test runner.
  if (!!process.env.JWT_PRIVATE_KEY !== !!process.env.JWT_PUBLIC_KEY && !isTest) {
    log.error(
      '[FATAL] exactly one of JWT_PRIVATE_KEY / JWT_PUBLIC_KEY is set in the environment — ' +
      'refusing the silent RS256→HS256 downgrade. Provide both env vars, or neither.',
    );
    process.exit(1);
  }
  const keyDir = path.resolve(SERVER_PKG_DIR, 'keys');
  const privateKeyPath = path.join(keyDir, 'jwt_private.pem');
  const publicKeyPath = path.join(keyDir, 'jwt_public.pem');
  const hasPrivateFile = fs.existsSync(privateKeyPath);
  const hasPublicFile = fs.existsSync(publicKeyPath);
  // FRESH-CLONE-1: the half-pair check must not fire under the test runner.
  //
  // NEITHER half is committed: both `jwt_private.pem` and `jwt_public.pem`
  // are gitignored (root .gitignore `*.pem` + `keys/`; `src/server/keys/`
  // tracks only .gitignore / README.md / rotate-keys.sh), so deployments and
  // CI mint per-run pairs locally. A fresh clone therefore normally has
  // neither file; a public-without-private pair arises only if a half is
  // provisioned or restored locally. This check runs at module load, before any listener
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

// I4: JWT hardening — support RS256 when keys provided, else HS256 with stronger enforcement
// Production requires JWT_SECRET or RS256 keys; expiry shortened to 90m (was 12h)
export const JWT_PRIVATE_KEY = process.env.JWT_PRIVATE_KEY; // PEM for RS256 signing
export const JWT_PUBLIC_KEY = process.env.JWT_PUBLIC_KEY;   // PEM for RS256 verification
export const JWT_ALGO = (JWT_PRIVATE_KEY && JWT_PUBLIC_KEY) ? 'RS256' as const : 'HS256' as const;
export const JWT_SECRET: string = process.env.JWT_SECRET || 'dev-only-insecure-fallback-do-not-use-in-prod';

/**
 * Minimum length, in characters, of an HS256 JWT_SECRET accepted in production.
 *
 * WHY 32. The secret is the HMAC-SHA256 key. A 256-bit key is the standard
 * strength for HMAC-SHA-256 (NIST SP 800-57), and 32 characters is the shortest
 * length that can carry 256 bits if every character is drawn uniformly at
 * random — which is why the documented recipe is `openssl rand -hex 32` (64 hex
 * characters). This is a FLOOR against placeholders and typos, not an entropy
 * proof: a secret of this length still needs proper randomness.
 */
export const JWT_SECRET_MIN_LENGTH = 32;

/**
 * Values that are publicly documented and therefore forgeable. Refusing these
 * in production closes the fail-open hole where a deploy that pastes the
 * template secret signs tokens anyone can reproduce.
 *
 *   - the internal dev fallback (auth.ts JWT_SECRET `||` default)
 *   - the OLD `src/server/.env.example` value (kept so existing pasted `.env`
 *     files are refused, not silently accepted — the example no longer ships
 *     this string; see .env.example)
 *
 * The current .env.example value is deliberately NOT a usable secret (it is an
 * empty `${…}` hint), so there is nothing further to list here for it.
 */
export const INSECURE_JWT_SECRET_PLACEHOLDERS: readonly string[] = [
  'dev-only-insecure-fallback-do-not-use-in-prod',
  'change-me-to-a-256-bit-random-string-in-production',
];

/** Outcome of inspecting the configured JWT secret for a production HS256 boot. */
export type JwtSecretVerdict =
  | { ok: true }
  | { ok: false; reason: 'missing' | 'placeholder' | 'too-short' };

/**
 * Decide whether the configured secret is safe to sign HS256 tokens with.
 *
 * Fails closed ONLY where it matters: a production deployment that will use
 * HS256. An RS256 deployment signs with the key pair, never JWT_SECRET, so a
 * default/empty secret must not block its boot; and non-production keeps the
 * documented insecure fallback (loudly warned about elsewhere). Pure, so the
 * three production outcomes are unit-testable without a live boot.
 */
export function evaluateJwtSecret(
  secret: string,
  opts: { algo: 'HS256' | 'RS256'; nodeEnv?: string },
): JwtSecretVerdict {
  if (opts.algo !== 'HS256' || opts.nodeEnv !== 'production') return { ok: true };
  if (!secret) return { ok: false, reason: 'missing' };
  if (INSECURE_JWT_SECRET_PLACEHOLDERS.includes(secret)) return { ok: false, reason: 'placeholder' };
  if (secret.length < JWT_SECRET_MIN_LENGTH) return { ok: false, reason: 'too-short' };
  return { ok: true };
}

const secretVerdict = evaluateJwtSecret(JWT_SECRET, { algo: JWT_ALGO, nodeEnv: process.env.NODE_ENV });
if (!secretVerdict.ok) {
  log.error(
    {
      missing: '[FATAL] JWT_SECRET or JWT_PRIVATE_KEY/PUBLIC_KEY required in production. Aborting.',
      placeholder:
        '[FATAL] JWT_SECRET is a well-known placeholder value — refusing to sign tokens with a publicly ' +
        'documented secret. Generate one with `openssl rand -hex 32`. Aborting.',
      'too-short':
        `[FATAL] JWT_SECRET is shorter than ${JWT_SECRET_MIN_LENGTH} characters — too weak for HS256 in ` +
        'production. Generate one with `openssl rand -hex 32`. Aborting.',
    }[secretVerdict.reason],
  );
  process.exit(1);
}
if (!process.env.JWT_SECRET && !JWT_PRIVATE_KEY) {
  log.warn('[WARN] JWT_SECRET not set — using insecure dev fallback. Set JWT_SECRET or JWT_PRIVATE_KEY in .env');
}

// SEC-09: deployment-scoped token context. Mint and verify share the same
// issuer/audience below so a token issued by one deployment (issuer) for one
// audience is rejected anywhere else instead of being accepted cross-environment.
export const JWT_ISSUER = process.env.JWT_ISSUER || 'orbitdeck-server';
export const JWT_AUDIENCE = process.env.JWT_AUDIENCE || 'orbitdeck-client';
export const JWT_TOKEN_EXPIRY_SECONDS = 5400; // 90m

export function getJwtSignOptions(): jwt.SignOptions {
  const context = { issuer: JWT_ISSUER, audience: JWT_AUDIENCE };
  if (JWT_ALGO === 'RS256' && JWT_PRIVATE_KEY) {
    return { algorithm: 'RS256', expiresIn: '90m', ...context };
  }
  return { algorithm: 'HS256', expiresIn: '90m', ...context };
}

export function getJwtVerifyOptions(): jwt.VerifyOptions {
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

export function getJwtVerifyKey(): string {
  if (JWT_ALGO === 'RS256' && JWT_PUBLIC_KEY) return JWT_PUBLIC_KEY;
  return JWT_SECRET;
}

/**
 * The key used to SIGN a token.
 *
 * This is deliberately a SEPARATE function from `getJwtVerifyKey()`: under
 * RS256 the two halves are different keys (private signs, public verifies), and
 * passing the public key to `jwt.sign` throws "secretOrPrivateKey must be an
 * asymmetric key when using RS256". The pre-extraction code computed this
 * selection INLINE at its one call site
 * (`JWT_ALGO === 'RS256' && JWT_PRIVATE_KEY ? JWT_PRIVATE_KEY : JWT_SECRET`);
 * having it here means the sign half and the verify half live side by side and
 * cannot drift, and a test can mint a token without re-deriving the rule.
 */
export function getJwtSignKey(): string {
  if (JWT_ALGO === 'RS256' && JWT_PRIVATE_KEY) return JWT_PRIVATE_KEY;
  return JWT_SECRET;
}

/**
 * Issued-token revocation: jti → exp. In-memory by design — tokens live 90 m,
 * so the set self-heals on restart and prunes on the 60 s sweeper.
 *
 * The registry is exported as a module-level singleton rather than injected,
 * because it is state that must survive across every call site in the
 * process (the HTTP verifier, the socket handshake verifier, the revoke route
 * and the metrics snapshot all read the same set).
 */
export const revokedTokenIds = new Map<string, number>();

export function pruneRevokedTokenIds(now: number = Date.now()): void {
  for (const [jti, exp] of revokedTokenIds) {
    if (exp <= now) revokedTokenIds.delete(jti);
  }
}

// The sweeper that keeps the registry bounded. It ran in server.ts before the
// extraction and was carried across verbatim: without it, a long-lived
// deployment accumulates one entry per revocation until the process restarts.
// `.unref()` so the timer never holds the event loop open (which would keep
// the test runner alive).
setInterval(() => pruneRevokedTokenIds(), 60_000).unref();

/**
 * The outcome of inspecting a token, INCLUDING why it failed.
 *
 * `verifyToken` deliberately collapses every failure into `null` — a caller
 * must not be able to distinguish "expired" from "wrong signature" by the
 * shape of its answer. The socket handshake path is the one place a reason is
 * safe to surface (an operator reading their own connection log, and the
 * `orbitdeck_socket_handshake_total{reason=...}` metric), so it uses this
 * richer form instead.
 */
export type TokenInspection =
  | { ok: true; claims: JwtPayload }
  | { ok: false; reason: 'expired' | 'invalid' | 'revoked' | 'incomplete' };

/**
 * Inspect a token and report the failure reason.
 *
 * The REJECTION ORDER matters and is part of the contract: the signature and
 * the expiry are checked by `jwt.verify` FIRST (so an expired-but-valid token
 * reports `expired`, not `invalid`), the claims shape is checked SECOND, and
 * the revocation registry is checked LAST — so a revoked token that is also
 * expired reports `expired`. That ordering is what the pre-extraction code
 * did, and the metrics label depends on it.
 */
export function inspectToken(token: string | undefined): TokenInspection {
  if (!token) return { ok: false, reason: 'invalid' };
  let decoded: JwtPayload;
  try {
    decoded = jwt.verify(token, getJwtVerifyKey() as string, getJwtVerifyOptions()) as JwtPayload;
  } catch (err) {
    // jsonwebtoken raises TokenExpiredError for an expired token; the message
    // check keeps this robust against a library reword.
    if (err instanceof Error && /expired/i.test(err.message)) return { ok: false, reason: 'expired' };
    return { ok: false, reason: 'invalid' };
  }
  if (!decoded.operatorId || !decoded.role) return { ok: false, reason: 'incomplete' };
  // D-03: a revoked token id fails closed even while the signature is valid.
  if (decoded.jti && revokedTokenIds.has(decoded.jti)) return { ok: false, reason: 'revoked' };
  return { ok: true, claims: decoded };
}

/**
 * Verify a bearer token and return its claims, or null when it is not a
 * usable credential.
 *
 * The null return covers every rejection reason indistinguishably — that is
 * deliberate and is the original behaviour: a caller must not be able to
 * distinguish "expired" from "wrong signature" from "revoked" by the shape of
 * the response. The specific reason is logged by the socket handshake path,
 * which is the only place a reason is safe to surface (an operator reading
 * their own connection log).
 */
export function verifyToken(token: string | undefined): JwtPayload | null {
  const result = inspectToken(token);
  return result.ok ? result.claims : null;
}

/**
 * Verify a raw `Authorization` header value.
 *
 * Returns null for anything that is not exactly a `Bearer <token>` header —
 * including a missing header, a wrong scheme, and an empty token.
 */
export function verifyAuthHeader(authHeader: string | undefined): JwtPayload | null {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  return verifyToken(authHeader.slice(7));
}

/**
 * Read a token out of a Socket.IO handshake `auth` payload.
 *
 * The client sends `{ token }`; the URL query-string fallback was removed
 * (SRV-M5) because tokens placed in the URL leak into reverse-proxy access
 * logs, browser history and Referer headers.
 */
export function readTokenFromAuth(auth: unknown): string | undefined {
  if (!auth || typeof auth !== 'object') return undefined;
  const token = (auth as { token?: unknown }).token;
  return typeof token === 'string' ? token : undefined;
}

/**
 * Sign a mission token.
 *
 * EXTRACTED so the commercial layer can mint an ACCOUNT-SCOPED token without
 * re-deriving the sign options. The mint options (algorithm, issuer,
 * audience, 90-minute expiry) are the ones `getJwtSignOptions()` already
 * owns, and a second copy of that triple would be exactly the drift SEC-09
 * was written to close — a token signed with the wrong audience would be
 * rejected by the one verifier that exists, and the failure would look like a
 * random 401.
 *
 * `accountId` is OPTIONAL. The anonymous mint path (the overwhelming
 * majority of seats today) does not pass one, and the resulting token is
 * byte-for-byte what it always was.
 */
export function signMissionToken(claims: {
  operatorId: string;
  role: MissionRole;
  callsign: string;
  accountId?: string;
}): string {
  const payload: JwtPayload = {
    operatorId: claims.operatorId,
    role: claims.role,
    callsign: claims.callsign,
    // Only set the claim when there IS one: `accountId: undefined` would be
    // serialised by jsonwebtoken into the token body as a null, which is a
    // different thing from an absent claim.
    ...(claims.accountId ? { accountId: claims.accountId } : {}),
  };
  const key = getJwtSignKey();
  return jwt.sign(payload, key as string, { ...getJwtSignOptions(), jwtid: randomUUID() });
}
