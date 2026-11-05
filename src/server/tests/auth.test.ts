/**
 * ISS-08 (2026-10-20): unit tests for the extracted mission-token credential
 * layer (`src/auth.ts`).
 *
 * Before the extraction these rules were reachable only through a live HTTP
 * request or a live socket handshake. They are now PURE functions over an
 * exported key/config, so each branch is directly assertable — including the
 * ones that previously had NO test at all.
 *
 * The ENV FROZENING matters: `auth.ts` picks its algorithm at MODULE LOAD
 * (that is the whole point of the extraction — the selection is a
 * load-time decision, exactly as it was in server.ts). So the env must be set
 * BEFORE the import, and every test file that imports `auth.ts` shares that
 * one frozen configuration. This file therefore asserts the algorithm it
 * actually got, rather than assuming one.
 */

import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import { generateKeyPairSync } from 'node:crypto';

// Freeze the env BEFORE importing auth.ts.
const KEYS_DIR = path.resolve(__dirname, '..', 'keys');
const HAS_RS256 = fs.existsSync(path.join(KEYS_DIR, 'jwt_private.pem'));
process.env.JWT_PRIVATE_KEY = HAS_RS256 ? fs.readFileSync(path.join(KEYS_DIR, 'jwt_private.pem'), 'utf8') : '';
process.env.JWT_PUBLIC_KEY = HAS_RS256 ? fs.readFileSync(path.join(KEYS_DIR, 'jwt_public.pem'), 'utf8') : '';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-for-unit-tests';

import {
  inspectToken,
  verifyToken,
  verifyAuthHeader,
  readTokenFromAuth,
  revokedTokenIds,
  pruneRevokedTokenIds,
  JWT_ALGO,
  JWT_TOKEN_EXPIRY_SECONDS,
  JWT_ISSUER,
  JWT_AUDIENCE,
  getJwtSignKey,
  getJwtSignOptions,
  getJwtVerifyOptions,
  getJwtVerifyKey,
  type JwtPayload,
} from '../src/auth.js';

function mint(overrides: Partial<JwtPayload> = {}, opts: { expiresIn?: number; jti?: string } = {}): string {
  const payload: JwtPayload = {
    operatorId: 'OP-1',
    role: 'instructor' as JwtPayload['role'],
    callsign: 'FLIGHT-1',
    ...overrides,
  };
  const key = getJwtSignKey();
  const signOpts = getJwtSignOptions() as jwt.SignOptions;
  return jwt.sign(payload, key, {
    ...signOpts,
    ...(opts.expiresIn !== undefined ? { expiresIn: opts.expiresIn } : {}),
    ...(opts.jti ? { jwtid: opts.jti } : {}),
  });
}

/**
 * Mint a token with a DIFFERENT key, so the signature check is what rejects
 * it — not the claims, not the issuer, not the audience.
 *
 * Under RS256 a plain string is not a usable signing key ("secretOrPrivateKey
 * must be an asymmetric key when using RS256"), so the foreign key has to be
 * a real RSA pair. Under HS256 a foreign shared secret is enough. Either way
 * the result is a token that LOOKS right in every field except its signature.
 */
function forge(overrides: Partial<JwtPayload> = {}): string {
  const payload: JwtPayload = {
    operatorId: 'EVIL',
    role: 'instructor' as JwtPayload['role'],
    callsign: 'EVIL',
    ...overrides,
  };
  const signOpts = getJwtSignOptions() as jwt.SignOptions;
  if (JWT_ALGO === 'RS256') {
    const { privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    return jwt.sign(payload, privateKey, { ...signOpts, algorithm: 'RS256' } as jwt.SignOptions);
  }
  return jwt.sign(payload, 'not-the-real-secret', { ...signOpts, algorithm: 'HS256' } as jwt.SignOptions);
}

afterEach(() => {
  revokedTokenIds.clear();
});

describe('auth — the frozen configuration', () => {
  it('picks exactly one algorithm and pins it in the verify options', () => {
    expect(['RS256', 'HS256']).toContain(JWT_ALGO);
    expect(getJwtVerifyOptions().algorithms).toEqual([JWT_ALGO]);
  });

  it('pins the issuer and audience on BOTH the sign and verify side', () => {
    // SEC-09: mint and verify must agree on the deployment context. If the
    // sign side dropped the issuer while the verify side kept it, every token
    // would be rejected and the failure would look like a clock problem.
    const sign = getJwtSignOptions();
    const verify = getJwtVerifyOptions();
    expect(sign.issuer).toBe(JWT_ISSUER);
    expect(sign.audience).toBe(JWT_AUDIENCE);
    expect(verify.issuer).toBe(JWT_ISSUER);
    expect(verify.audience).toBe(JWT_AUDIENCE);
  });

  it('enforces a maxAge equal to the advertised expiry', () => {
    expect(getJwtVerifyOptions().maxAge).toBe(JWT_TOKEN_EXPIRY_SECONDS);
    expect(JWT_TOKEN_EXPIRY_SECONDS).toBe(5400);
  });

  it('signs with the algorithm it claims', () => {
    expect(getJwtSignOptions().algorithm).toBe(JWT_ALGO);
  });
});

describe('auth — verifyToken', () => {
  it('accepts a well-formed token and returns its claims', () => {
    const claims = verifyToken(mint({ operatorId: 'OP-X', callsign: 'ALPHA' }));
    expect(claims).not.toBeNull();
    expect(claims!.operatorId).toBe('OP-X');
    expect(claims!.callsign).toBe('ALPHA');
    expect(claims!.role).toBe('instructor');
  });

  it('rejects a missing token', () => {
    expect(verifyToken(undefined)).toBeNull();
    expect(verifyToken('')).toBeNull();
  });

  it('rejects a token signed with the wrong key', () => {
    const forged = forge();
    expect(verifyToken(forged)).toBeNull();
  });

  it('rejects a token whose claims are missing the operator identity', () => {
    // The claims shape check is a separate gate from the signature check: a
    // correctly-signed token with no operatorId must not authenticate.
    const token = mint({ operatorId: '' });
    expect(verifyToken(token)).toBeNull();
  });

  it('rejects a token whose claims are missing the role', () => {
    const token = mint({ role: '' as JwtPayload['role'] });
    expect(verifyToken(token)).toBeNull();
  });

  it('fails closed on a REVOKED jti even though the signature is valid', () => {
    // D-03: the revocation registry outranks the signature.
    const jti = 'auth-unit-revoked-jti';
    const token = mint({ operatorId: 'OP-REVOKED' }, { jti });
    expect(verifyToken(token)).not.toBeNull(); // valid before revocation
    revokedTokenIds.set(jti, Date.now() + 60_000);
    expect(verifyToken(token)).toBeNull(); // rejected after
  });

  it('ignores a revocation entry for a DIFFERENT jti', () => {
    const token = mint({ operatorId: 'OP-OK' }, { jti: 'auth-unit-live-jti' });
    revokedTokenIds.set('auth-unit-other-jti', Date.now() + 60_000);
    expect(verifyToken(token)).not.toBeNull();
  });

  it('rejects a token minted for a different audience', () => {
    const wrongAudience = jwt.sign(
      { operatorId: 'OP-1', role: 'instructor', callsign: 'X' },
      getJwtSignKey(),
      { ...getJwtSignOptions(), audience: 'some-other-deployment' } as jwt.SignOptions,
    );
    expect(verifyToken(wrongAudience)).toBeNull();
  });

  it('rejects a token minted for a different issuer', () => {
    const wrongIssuer = jwt.sign(
      { operatorId: 'OP-1', role: 'instructor', callsign: 'X' },
      getJwtSignKey(),
      { ...getJwtSignOptions(), issuer: 'some-other-deployment' } as jwt.SignOptions,
    );
    expect(verifyToken(wrongIssuer)).toBeNull();
  });
});

describe('auth — inspectToken (the reason-carrying form)', () => {
  it('reports the claims on success', () => {
    const r = inspectToken(mint({ operatorId: 'OP-OK' }));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.claims.operatorId).toBe('OP-OK');
  });

  it('reports `expired` for an expired token, not `invalid`', () => {
    // ENH-05: the handshake metric separates `token_expired` from
    // `invalid_token`. Getting this wrong turns an expiry storm into an
    // unexplained flood of "invalid" — which reads as an attack.
    const expired = mint({ operatorId: 'OP-EXP' }, { expiresIn: -10 });
    const r = inspectToken(expired);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('expired');
  });

  it('reports `invalid` for a bad signature', () => {
    const forged = forge();
    const r = inspectToken(forged);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('invalid');
  });

  it('reports `revoked` for a revoked jti', () => {
    const jti = 'auth-unit-inspect-revoked';
    const token = mint({ operatorId: 'OP-REV' }, { jti });
    revokedTokenIds.set(jti, Date.now() + 60_000);
    const r = inspectToken(token);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('revoked');
  });

  it('reports `incomplete` when the claims lack identity or role', () => {
    const token = mint({ operatorId: '' });
    const r = inspectToken(token);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('incomplete');
  });
});

describe('auth — verifyAuthHeader', () => {
  it('accepts a well-formed Bearer header', () => {
    const token = mint({ operatorId: 'OP-H' });
    const claims = verifyAuthHeader(`Bearer ${token}`);
    expect(claims?.operatorId).toBe('OP-H');
  });

  it('rejects a header with no Bearer scheme', () => {
    expect(verifyAuthHeader(mint())).toBeNull();
  });

  it('rejects a header with the wrong scheme', () => {
    expect(verifyAuthHeader(`Basic ${mint()}`)).toBeNull();
    expect(verifyAuthHeader(`bearer ${mint()}`)).toBeNull();
  });

  it('rejects a missing header', () => {
    expect(verifyAuthHeader(undefined)).toBeNull();
    expect(verifyAuthHeader('')).toBeNull();
  });

  it('rejects a Bearer header with an empty token', () => {
    expect(verifyAuthHeader('Bearer ')).toBeNull();
  });
});

describe('auth — readTokenFromAuth', () => {
  it('reads a string token from a handshake payload', () => {
    expect(readTokenFromAuth({ token: 'abc' })).toBe('abc');
  });

  it('returns undefined for a missing, non-object or non-string token', () => {
    expect(readTokenFromAuth(undefined)).toBeUndefined();
    expect(readTokenFromAuth(null)).toBeUndefined();
    expect(readTokenFromAuth('abc')).toBeUndefined();
    expect(readTokenFromAuth({})).toBeUndefined();
    expect(readTokenFromAuth({ token: 42 })).toBeUndefined();
    expect(readTokenFromAuth({ token: null })).toBeUndefined();
  });
});

describe('auth — the revocation registry', () => {
  it('prunes entries whose expiry has passed', () => {
    revokedTokenIds.set('expired-jti', Date.now() - 1);
    revokedTokenIds.set('live-jti', Date.now() + 60_000);
    pruneRevokedTokenIds();
    expect(revokedTokenIds.has('expired-jti')).toBe(false);
    expect(revokedTokenIds.has('live-jti')).toBe(true);
  });

  it('prunes against an explicit `now` so the test is deterministic', () => {
    revokedTokenIds.set('jti-a', 1000);
    revokedTokenIds.set('jti-b', 2000);
    pruneRevokedTokenIds(1500);
    expect(revokedTokenIds.has('jti-a')).toBe(false);
    expect(revokedTokenIds.has('jti-b')).toBe(true);
  });
});
