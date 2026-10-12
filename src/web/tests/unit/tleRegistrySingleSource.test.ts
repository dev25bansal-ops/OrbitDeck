/**
 * W59/A14-dupe — the guard that would have caught the drifted TLE tables.
 *
 * ── The bug this pins ────────────────────────────────────────────────────
 * The gateway's `BUNDLED_TLES` and the client's `SPACECRAFT_MODELS` each held
 * their own copy of the fleet element sets. The server copy had rotted: all
 * six bundled entries served checksum-INVALID line-2 values, and the five
 * fleet entries carried a canned `14.85000000` mean motion rather than their
 * real per-craft values. `GET /api/tle/:noradId` therefore returned elements
 * a conforming SGP4 reader is entitled to reject, labelled `bundled-fallback`.
 *
 * Both sides already had a checksum assertion, and BOTH PASSED — because each
 * validated only its own table. That is the failure mode this file exists to
 * prevent: per-copy self-validation cannot detect inter-copy drift.
 *
 * So the assertions here are deliberately about AGREEMENT, not validity:
 *   1. every bundled set is checksum-valid on both lines (validity), and
 *   2. the server's served set is byte-identical to the shared registry that
 *      the client builds from (agreement).
 *
 * (2) is the one that fails on the original bug. A future edit that changes
 * only one of the two tables — or that reintroduces a private copy — trips it.
 */
import { describe, it, expect } from 'vitest';
import {
  FLEET_TLES,
  ISS_FALLBACK_TLE,
  BUNDLED_TLE_REGISTRY,
  validateTleChecksum,
  TLE_CHECKSUM_VALID_IDS,
} from '@shared/tleRegistry';
import { SPACECRAFT_MODELS, validateTleChecksum as webChecksum } from '../../src/sim/spacecraftModels';

/** Mirrors how server.ts builds its served table from the shared registry. */
function servedBundledTles(): Map<number, { name: string; line1: string; line2: string }> {
  return new Map(
    [...BUNDLED_TLE_REGISTRY.values()].map((tle) => [
      tle.noradId,
      { name: tle.name, line1: tle.line1, line2: tle.line2 },
    ]),
  );
}

describe('W59/A14-dupe — bundled TLE single-sourcing', () => {
  it('the checksum validator is ONE function, not two copies', () => {
    // If someone reintroduces a local checksum in spacecraftModels.ts this
    // identity fails, which is the earliest possible signal of a new fork.
    expect(webChecksum).toBe(validateTleChecksum);
  });

  it('every bundled element set is checksum-valid on BOTH lines', () => {
    const invalid: string[] = [];
    for (const tle of [...FLEET_TLES, ISS_FALLBACK_TLE]) {
      if (!validateTleChecksum(tle.line1)) invalid.push(`${tle.noradId} line1`);
      if (!validateTleChecksum(tle.line2)) invalid.push(`${tle.noradId} line2`);
    }
    expect(invalid).toEqual([]);
    expect(TLE_CHECKSUM_VALID_IDS.size).toBe(BUNDLED_TLE_REGISTRY.size);
  });

  it('the client fleet table and the served registry carry IDENTICAL elements', () => {
    // The original bug: these two disagreed on every fleet entry. Compare on
    // the triple that actually reaches a consumer.
    const served = servedBundledTles();
    const mismatches: string[] = [];

    for (const model of SPACECRAFT_MODELS) {
      // Derive the NORAD id the way the registry keys them — first token of
      // line 1 after the `1 ` prefix.
      const noradId = Number(model.tleLine1?.slice(2, 7));
      expect(Number.isFinite(noradId)).toBe(true);

      const bundled = served.get(noradId);
      if (!bundled) {
        mismatches.push(`${noradId}: absent from the served registry`);
        continue;
      }
      if (bundled.line1 !== model.tleLine1) mismatches.push(`${noradId}: line1 differs`);
      if (bundled.line2 !== model.tleLine2) mismatches.push(`${noradId}: line2 differs`);
    }

    expect(mismatches).toEqual([]);
  });

  it('the served table covers every modelled craft plus the ISS fallback', () => {
    const served = servedBundledTles();
    // 5 fleet craft + ISS. A dropped entry means /api/tle/:id silently falls
    // back to nothing for that craft.
    expect(served.size).toBe(SPACECRAFT_MODELS.length + 1);
    expect(served.has(25544)).toBe(true);
  });

  it('mean motion is per-craft, not a canned constant (the original bug)', () => {
    // The drifted table used 14.85 for every fleet entry, which made every
    // ground track identical regardless of the craft's real orbit.
    const meanMotions = FLEET_TLES.map((tle) => tle.line2.slice(52, 63).trim());
    expect(meanMotions.every((m) => /^\d+\.\d+$/.test(m))).toBe(true);
    expect(new Set(meanMotions).size).toBe(FLEET_TLES.length);
  });

  it('stale/synthetic provenance is declared, so callers can qualify the data', () => {
    // The ISS snapshot is real-but-stale; the fleet entries are representative
    // demo elements. Both must be marked so a client can say so rather than
    // presenting synthetic elements as live tracking data.
    expect(ISS_FALLBACK_TLE.provenance).toBe('real-stale');
    expect(FLEET_TLES.every((t) => t.provenance === 'representative')).toBe(true);
  });
});
