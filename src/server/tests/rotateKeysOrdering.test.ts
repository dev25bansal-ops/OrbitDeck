/**
 * K6R-21 — publish ordering in src/server/keys/rotate-keys.sh.
 *
 * This test NEVER runs the script and NEVER reads, creates, moves or deletes a
 * key file. rotate-keys.sh manages RSA signing material; executing it (or even
 * touching keys/) is out of bounds for a test suite. It parses the script TEXT
 * and asserts the ORDER of the publish steps, which is the whole defect: the
 * script used to `mv` the private key into place BEFORE publishing jwks.json,
 * so a crash in between left the published JWKS advertising a public key the
 * verifier no longer held.
 *
 * Why the order matters (stated in the script itself and asserted below):
 * src/server.ts resolves its verifier from jwt_public.pem via getJwtVerifyKey()
 * and never performs a JWKS lookup, so the JWKS is ADVISORY. A stale JWKS entry
 * is harmless; a stale verifier is not. Publishing the JWKS first therefore
 * collapses the crash window to "the old public key is still live", which
 * fails loudly (bad signature) rather than silently.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SCRIPT_PATH = path.resolve(__dirname, '../keys/rotate-keys.sh');
const script = fs.readFileSync(SCRIPT_PATH, 'utf8');
const lines = script.split(/\r?\n/);

/** A line that MOVES/INSTALLS something ONTO a given final path in $KEY_DIR. */
const publishStep = (finalName: string): number =>
  lines.findIndex((l) => new RegExp(`^\\s*(mv|install)\\b.*"\\$KEY_DIR/${finalName}"\\s*$`).test(l));

describe('K6R-21 rotate-keys.sh publish ordering', () => {
  it('locates every publish step it reasons about (guards a vacuous pass)', () => {
    expect(publishStep('jwks.json'), 'no line publishes jwks.json').toBeGreaterThanOrEqual(0);
    expect(publishStep('jwt_private.pem'), 'no line installs jwt_private.pem').toBeGreaterThanOrEqual(0);
    expect(publishStep('jwt_public.pem'), 'no line installs jwt_public.pem').toBeGreaterThanOrEqual(0);
  });

  it('publishes jwks.json BEFORE the private key is swapped in', () => {
    const jwks = publishStep('jwks.json');
    const priv = publishStep('jwt_private.pem');
    expect(jwks).toBeGreaterThanOrEqual(0);
    expect(priv).toBeGreaterThanOrEqual(0);
    // The regression: HEAD had `mv … jwt_private.pem.new … jwt_private.pem` on
    // the line BEFORE the jwks.json publish.
    expect(
      jwks,
      `jwks.json must be published before the private key (found jwks at line ${jwks + 1}, private at line ${priv + 1})`,
    ).toBeLessThan(priv);
  });

  it('installs the private key before the matching public key (never a split pair in the other order)', () => {
    const priv = publishStep('jwt_private.pem');
    const pub = publishStep('jwt_public.pem');
    expect(pub).toBeGreaterThanOrEqual(0);
    expect(priv).toBeLessThan(pub);
  });

  it('the ordering fix did not delete the key rotation itself', () => {
    // A "fix" that simply stopped swapping keys would satisfy the ordering
    // assertions vacuously. These keep the rotation real.
    expect(script).toMatch(/generateKeyPairSync\(/);
    expect(script).toMatch(/jwks\.keys/);
    expect(script).toMatch(/set -euo pipefail/);
  });

  it('stages the private key outside the working tree (a crash leaves no loose .pem.new in keys/)', () => {
    expect(script).toMatch(/mktemp -d/);
    // Executable lines only — the comment that NAMES the old staging file
    // ("jwt_private.pem.new") is exactly what must still be mentioned.
    const executable = lines.filter((l) => !/^\s*#/.test(l)).join('\n');
    expect(executable).not.toMatch(/jwt_private\.pem\.new/);
  });
});