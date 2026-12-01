/**
 * SEC: the production HS256 startup guard must fail CLOSED on the template
 * placeholder and on any trivially short secret — not just the one internal
 * dev-fallback string it used to compare against.
 *
 * THE DEFECT. `auth.ts` compared `JWT_SECRET` to
 * 'dev-only-insecure-fallback-do-not-use-in-prod' ONLY. `src/server/.env.example`
 * told operators to paste a DIFFERENT placeholder
 * ('change-me-to-a-256-bit-random-string-in-production'), so a fresh production
 * deploy with no RS256 keys (auth.ts selects HS256 when the gitignored key pair
 * is absent) passed the guard and signed instructor tokens with a publicly
 * documented secret.
 *
 * WHY A PURE FUNCTION, NOT A LIVE BOOT PROBE. `auth.ts` picks RS256 vs HS256 at
 * MODULE LOAD from the key files on disk. This checkout ships `keys/*.pem`, so a
 * live import is RS256 and never reaches the HS256 guard; a fresh CI checkout has
 * no key files and is HS256. A live probe would therefore assert different things
 * on different machines. The guard's decision is extracted into
 * `evaluateJwtSecret(secret, { algo, nodeEnv })` — a pure function — so the three
 * production outcomes are pinned deterministically, and a source-contract test
 * proves the module actually calls it.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as auth from '../src/auth.js';

type Verdict = { ok: boolean; reason?: string };
type Evaluate = (secret: string, opts: { algo: 'HS256' | 'RS256'; nodeEnv?: string }) => Verdict;

const evaluate = (auth as unknown as { evaluateJwtSecret?: Evaluate }).evaluateJwtSecret;
const MIN = (auth as unknown as { JWT_SECRET_MIN_LENGTH?: number }).JWT_SECRET_MIN_LENGTH;
const PLACEHOLDERS = (auth as unknown as { INSECURE_JWT_SECRET_PLACEHOLDERS?: readonly string[] })
  .INSECURE_JWT_SECRET_PLACEHOLDERS;

const PROD_HS = { algo: 'HS256' as const, nodeEnv: 'production' };
const EXAMPLE_PLACEHOLDER = 'change-me-to-a-256-bit-random-string-in-production';
const DEV_FALLBACK = 'dev-only-insecure-fallback-do-not-use-in-prod';

describe('production HS256 secret guard fails closed', () => {
  it('the guard helper and its constants exist (non-vacuity for the cases below)', () => {
    expect(typeof evaluate).toBe('function');
    expect(typeof MIN).toBe('number');
    expect(Array.isArray(PLACEHOLDERS)).toBe(true);
  });

  it('refuses the .env.example placeholder in production', () => {
    expect(evaluate!(EXAMPLE_PLACEHOLDER, PROD_HS)).toEqual({ ok: false, reason: 'placeholder' });
  });

  it('refuses the internal dev fallback in production', () => {
    expect(evaluate!(DEV_FALLBACK, PROD_HS)).toEqual({ ok: false, reason: 'placeholder' });
  });

  it('refuses a too-short secret in production', () => {
    const short = 'a'.repeat((MIN ?? 32) - 1);
    expect(evaluate!(short, PROD_HS)).toEqual({ ok: false, reason: 'too-short' });
  });

  it('accepts a strong secret (>== the minimum) in production', () => {
    const strong = 'a'.repeat(MIN ?? 32);
    expect(evaluate!(strong, PROD_HS)).toEqual({ ok: true });
    // The docs' own recipe: `openssl rand -hex 32` → 64 hex characters.
    expect(evaluate!('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef', PROD_HS))
      .toEqual({ ok: true });
  });

  it('does NOT apply the HS256 guard to an RS256 deployment', () => {
    // RS256 signs with the key pair, never JWT_SECRET, so a default/empty
    // JWT_SECRET must not block an RS256-only boot.
    expect(evaluate!(EXAMPLE_PLACEHOLDER, { algo: 'RS256', nodeEnv: 'production' })).toEqual({ ok: true });
    expect(evaluate!('', { algo: 'RS256', nodeEnv: 'production' })).toEqual({ ok: true });
  });

  it('does not refuse outside production (dev keeps the insecure fallback)', () => {
    expect(evaluate!(DEV_FALLBACK, { algo: 'HS256', nodeEnv: 'development' })).toEqual({ ok: true });
  });
});

describe('auth.ts wires the guard (source contract)', () => {
  const SRC = fs.readFileSync(
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/auth.ts'),
    'utf8',
  );

  it('the placeholder set includes BOTH known ≥32-char placeholders', () => {
    expect(SRC).toContain(EXAMPLE_PLACEHOLDER);
    expect(PLACEHOLDERS).toContain(EXAMPLE_PLACEHOLDER);
    expect(PLACEHOLDERS).toContain(DEV_FALLBACK);
  });

  it('the startup guard calls evaluateJwtSecret and exits on a bad verdict', () => {
    const at = SRC.indexOf('evaluateJwtSecret(JWT_SECRET');
    expect(at, 'the production guard must call evaluateJwtSecret(JWT_SECRET, …)').toBeGreaterThan(-1);
    const region = SRC.slice(at, at + 1400);
    expect(region).toMatch(/process\.exit\(1\)/);
  });
});
