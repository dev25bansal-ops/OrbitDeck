/**
 * W61 (2026-10-08) — the federated feature-vector DIMENSION ORDER contract.
 *
 * ── why this file exists ────────────────────────────────────────────────────
 * `newMeans[i] = prior[i] + weightDelta[i] * lr` (server.ts) applies the client's
 * delta POSITIONALLY. Slot `i` must therefore mean the same physical channel on
 * both sides. The client has a single fixed list —
 *
 *     src/web/src/services/federatedLearningService.ts:294
 *     const channelIndices = [6, 7, 8, 9, 10, 11];
 *
 * — which is, by channel index: rw1_amps, rw2_amps, rw2_temp_C, bus_V, soc_pct,
 * pressure_bar.
 *
 * Two of the four server priors were PERMUTED against that order. The effect was
 * silent: a wheel-amperage delta was added to EPS's bus-voltage slot. Worked
 * example (both wheels +0.50 A, lr ≈ 0.0385):
 *
 *     old EPS prior      [28.0, 85, 24.1, 0.42, 0.38, 5.0]
 *     client delta       [0.50, 0.50, 0,    0,    0,    0]
 *     after              [28.0192, ...]   ← "bus_V" moved; rw1_amps did not
 *
 * Nothing caught it because every federated test seeds synthetic values
 * (`[1,2,3,4,5,6]`), which are order-agnostic BY CONSTRUCTION — a permuted
 * vector and a correct one are indistinguishable under such a fixture.
 *
 * ── what is pinned ──────────────────────────────────────────────────────────
 * The prior must be the same physical vector the client sends. The physical
 * identity of each slot is asserted by VALUE, because the values are the only
 * evidence of which channel a slot stands for (the store holds bare arrays).
 * Each subsystem's prior is the client's baseline vector; a permuted one fails.
 *
 * Sensitivity: restore `eps` to `[28.0, 85, 24.1, 0.42, 0.38, 5.0]` (the old
 * bytes) and the per-subsystem assertions go red naming the transposed slots.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * The client's fixed channel list, and the physical meaning of each slot.
 * Kept as data (not prose) so the mirror-check below can read the real source.
 */
const CLIENT_CHANNELS = [6, 7, 8, 9, 10, 11] as const;
const SLOT_MEANING = [
  'rw1_amps',
  'rw2_amps',
  'rw2_temp_C',
  'bus_V',
  'soc_pct',
  'pressure_bar',
] as const;

/** The baseline vector the client's z-score path uses, slot for slot. */
const EXPECTED_PRIOR = [0.42, 0.38, 24.1, 28.0, 85, 5.0];

const SERVER_SRC = readFileSync(
  resolve(process.cwd(), '../server/src/server.ts'),
  'utf8',
);
const CLIENT_SRC = readFileSync(
  resolve(process.cwd(), 'src/services/federatedLearningService.ts'),
  'utf8',
);

/** Pull one subsystem's seeded prior out of the server source. */
const priorOf = (subsystem: string): number[] => {
  const m = new RegExp(
    `^\\s*${subsystem}:\\s*\\{\\s*featureMeans:\\s*\\[([^\\]]+)\\]`,
    'm',
  ).exec(SERVER_SRC);
  if (!m) throw new Error(`no seeded featureMeans found for ${subsystem}`);
  return m[1].split(',').map((v) => Number(v.trim()));
};

describe('W61 — federated dimension order is a wire contract', () => {
  it('the client really does emit ONE fixed channel list for every subsystem', () => {
    // If the client ever gains per-subsystem ordering, the server priors below
    // must gain it too — so fail loudly here rather than assume.
    const m = /const channelIndices = \[([^\]]+)\]/.exec(CLIENT_SRC);
    expect(m, 'channelIndices not found — the client changed shape').not.toBeNull();
    const found = m![1].split(',').map((v) => Number(v.trim()));
    expect(found).toEqual([...CLIENT_CHANNELS]);
    expect(SLOT_MEANING).toHaveLength(found.length);
  });

  it('EVERY subsystem prior is in the client\'s channel order', () => {
    for (const subsystem of ['adcs', 'eps', 'thermal', 'sensor_solar']) {
      const prior = priorOf(subsystem);
      expect(prior, `${subsystem} prior width`).toHaveLength(6);

      // A permuted vector is a reordering of the SAME multiset, so width and
      // finiteness checks cannot see it — only the ordered comparison can.
      const transposed = SLOT_MEANING.map((meaning, i) =>
        prior[i] === EXPECTED_PRIOR[i] ? null : `slot ${i} should be ${meaning}=${EXPECTED_PRIOR[i]}, got ${prior[i]}`,
      ).filter((x): x is string => x !== null);

      expect(
        transposed,
        `${subsystem}.featureMeans is NOT in the client's channel order. The delta is `
          + `applied positionally, so a permuted prior silently adds each channel's drift to a `
          + `different physical quantity:\n  ${transposed.join('\n  ')}`,
      ).toEqual([]);
    }
  });

  it('the permutation this guards against is actually undetectable by value-multiset', () => {
    // Documents WHY the old test suite missed it: the old EPS prior and the
    // correct one are the same multiset, so any check that sorts, sums, or
    // compares set-membership passes on both.
    const correct = [...EXPECTED_PRIOR];
    const oldEps = [28.0, 85, 24.1, 0.42, 0.38, 5.0];
    expect([...oldEps].sort((a, b) => a - b)).toEqual([...correct].sort((a, b) => a - b));
    expect(oldEps.reduce((a, b) => a + b, 0)).toBeCloseTo(
      correct.reduce((a, b) => a + b, 0),
      10,
    );
    // ...and only the ORDERED comparison separates them, which is the assertion above.
    expect(oldEps).not.toEqual(correct);
  });

  it('a wheel-amperage spike lands on the amperage slot, not on a voltage', () => {
    // The behavioural consequence, stated as arithmetic on the SHIPPED prior, so
    // the pin fails if the prior is permuted even when the source shape passes.
    const prior = priorOf('eps');
    const clientDelta = [0.5, 0.5, 0, 0, 0, 0]; // both wheels drawing +0.5 A
    const samples = 5000;
    const lr = (samples / (8000 + samples)) * 0.1;
    const after = prior.map((m, i) => m + clientDelta[i] * lr);

    // rw1_amps (slot 0) must move; bus_V (slot 3) must not.
    expect(after[0] - prior[0]).toBeGreaterThan(0);
    expect(after[3] - prior[3]).toBe(0);
    // And slot 3 must still be a plausible bus voltage, not an amperage.
    expect(after[3]).toBeGreaterThan(20);
  });
});