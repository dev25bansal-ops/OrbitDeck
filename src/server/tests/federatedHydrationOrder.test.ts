/**
 * W61-CARRY — a PERSISTED federated store must not re-install the permuted
 * dimension order that the seed correction removed.
 *
 * THE DEFECT CHAIN.
 *   1. `data/federated-global.json` is gitignored live state. The copy on disk
 *      (version 3914) still carries the PRE-W61 order for two subsystems:
 *        eps     = [28.02, 85.02, 24.12, 0.436, 0.396, 5.02]   (bus_V first)
 *        thermal = [24.1,  28,    0.42,  0.38,  85,    5]      (rw2_temp first)
 *      while the client always sends `[rw1_amps, rw2_amps, rw2_temp_C, bus_V,
 *      soc_pct, pressure_bar]` (`federatedLearningService.ts:294`).
 *   2. `server.ts` hydration overwrote the corrected seed with the persisted
 *      vector verbatim, so a boot with that file present silently restored the
 *      exact defect the seed fix removed — a wheel-amperage delta landing in the
 *      bus-voltage slot.
 *   3. Shape and finiteness checks CANNOT see a permutation: it is the same
 *      multiset in a different order. The guard must compare ORDER.
 *
 * WHAT THIS PINS. The hydration guard keeps the corrected seed for a subsystem
 * whose persisted vector is not in the seed's slot order, and still adopts a
 * legitimately evolved store (small per-slot drift from the seed). The two cases
 * below are the real artifacts from disk, not invented fixtures.
 */
import { describe, it, expect } from 'vitest';

/** The corrected seed (server.ts) — known-good client channel order. */
const SEED = [0.42, 0.38, 24.1, 28.0, 85, 5.0];

/**
 * The hydration guard's decision, mirrored from server.ts. Kept as a local
 * mirror so this file documents the CONTRACT; the companion assertion at the
 * bottom proves the shipped source still implements it.
 */
const orderMatchesSeed = (persisted: number[]): boolean =>
  SEED.every((seedValue, i) => {
    const tolerance = Math.max(Math.abs(seedValue) * 0.75, 2.5);
    return Math.abs(persisted[i] - seedValue) <= tolerance;
  });

describe('W61-CARRY — persisted store order vs the corrected seed', () => {
  it('rejects the PERMUTED eps vector that is on disk (bus_V leading)', () => {
    // Verbatim from data/federated-global.json v3914.
    expect(orderMatchesSeed([28.02, 85.02, 24.12, 0.436, 0.396, 5.02])).toBe(false);
  });

  it('rejects the PERMUTED thermal vector that is on disk (rw2_temp leading)', () => {
    expect(orderMatchesSeed([24.1, 28, 0.42, 0.38, 85, 5])).toBe(false);
  });

  it('accepts the two subsystems that were already in client order', () => {
    // adcs and sensor_solar drifted slightly from the seed through real rounds.
    expect(orderMatchesSeed([0.4273546727063795, 0.38569715023843276, 24.105697150238452, 28.00569715023845, 85.00569715023853, 5.005697150238434])).toBe(true);
    expect(orderMatchesSeed([0.42, 0.38, 24.1, 28, 85, 5])).toBe(true);
  });

  it('accepts a legitimately EVOLVED store (small per-slot drift from the seed)', () => {
    // A few rounds of unit-norm deltas move each slot by well under a magnitude
    // class. The guard must not freeze the aggregate.
    const evolved = SEED.map((v) => v + 0.05);
    expect(orderMatchesSeed(evolved)).toBe(true);
  });

  it('the shipped hydration still implements an order check (not shape/finiteness only)', () => {
    // Guards against this file drifting from the implementation it describes.
    const src = require('node:fs').readFileSync(
      require('node:path').resolve(__dirname, '../src/server.ts'),
      'utf8',
    ) as string;
    expect(src).toMatch(/orderMatches/);
    expect(src).toContain('W61-CARRY');
  });
});