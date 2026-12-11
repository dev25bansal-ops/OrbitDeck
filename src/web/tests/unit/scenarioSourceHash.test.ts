/**
 * Evidence-pack step 2 — the synchronous source digest must agree with the
 * shared async one.
 *
 * `sha256HexOfSource` (services/scenarioSourceHash.ts) is a local pure-JS
 * copy because `sha256HexPureJs` is not exported from `@shared/missionJournal`
 * (and `src/shared` is out of scope for this step). A hand-copied SHA-256 is
 * exactly the kind of thing that drifts by one transposed constant and then
 * stamps plausible-but-wrong hashes forever — so this pin compares the local
 * digest against the shared `sha256Hex` (WebCrypto where available) for
 * representative inputs, including a multi-block one. If it ever disagrees,
 * the local copy is wrong and must not ship.
 */
import { describe, it, expect } from 'vitest';
import { sha256Hex } from '@shared/missionJournal';
import { sha256HexOfSource } from '../../src/services/scenarioSourceHash';

const INPUTS: Array<{ label: string; text: string }> = [
  { label: 'empty string', text: '' },
  { label: 'short ascii', text: 'scenario_id: SCN-ADCS-01\n' },
  { label: 'multi-block YAML-ish source', text: 'x'.repeat(5000) },
  { label: 'non-ascii UTF-8', text: 'RW-2 bearing — désynchronisé ✓' },
];

describe('sha256HexOfSource', () => {
  it.each(INPUTS)('matches the shared sha256Hex for $label', async ({ text }) => {
    expect(sha256HexOfSource(text)).toMatch(/^[0-9a-f]{64}$/);
    expect(sha256HexOfSource(text)).toBe(await sha256Hex(text));
  });

  it('matches the known FIPS 180-4 vector for "abc"', () => {
    // Independent vector (not derived from either implementation in-tree):
    // SHA-256("abc") per FIPS 180-4 Appendix B.1.
    expect(sha256HexOfSource('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});
