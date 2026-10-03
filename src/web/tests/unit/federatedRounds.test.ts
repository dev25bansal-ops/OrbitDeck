/**
 * ADV-05 — federated round aggregation contract.
 *
 * Determinism is THE property (the spec requires round results reproducible
 * for tests): identical contribution sets in any arrival order must produce
 * bit-identical means and identical canonical digests. Plus: weighting,
 * subsystem partitioning, and the no-contributions edge.
 */
import { describe, expect, it } from 'vitest';
import {
  aggregateRound,
  l2ClipUnit,
  roundResultCanonical,
  weightDeltaNormIsBounded,
  type RoundContribution,
} from '@shared/federatedRounds';

/**
 * Fixtures clip through the SAME helper the production client uses.
 *
 * `aggregateRound` now enforces the unit-norm bound its own docstring
 * documents ("L2-clipped to unit norm"), so an unclipped fixture is not a
 * hostile contribution — it is an invalid one. Clipping here keeps every
 * existing expectation meaningful (the DIRECTION of each mean is preserved;
 * only the magnitude is normalised) and makes the fixtures represent what a
 * well-behaved seat actually submits.
 */
const contribution = (
  operatorId: string,
  samples: number,
  weightDelta: number[],
  subsystem: RoundContribution['subsystem'] = 'adcs',
): RoundContribution => ({
  operatorId,
  samples,
  subsystem,
  weightDelta: l2ClipUnit(weightDelta),
  receivedAt: 0,
});

/** Reference uncapped FedAvg — the audit regression asserts the cap binds.
 *  Deliberately does NOT clip or cap: it models what FedAvg would produce with
 *  no defences at all, which is the baseline the real aggregator must beat.
 *  K5-20: the channel width is a PARAMETER supplied by the caller from the
 *  production result rather than a hard-coded literal 6, so a channel-count
 *  change can no longer leave this reference on a stale width. */
function aggregateRoundUncapped(
  contributions: RoundContribution[],
  channelCount: number,
): { adcs: number[] } {
  const sorted = [...contributions].sort((a, b) => (a.operatorId < b.operatorId ? -1 : a.operatorId > b.operatorId ? 1 : 0));
  const sums = new Array<number>(channelCount).fill(0);
  let weights = 0;
  for (const c of sorted) {
    for (let i = 0; i < channelCount; i++) sums[i] += c.weightDelta[i] * c.samples;
    weights += c.samples;
  }
  return { adcs: sums.map((s) => s / weights) };
}

describe('ADV-05 aggregateRound (deterministic FedAvg)', () => {
  it('weights deltas by sample count', () => {
    // Both fixtures are ALREADY unit vectors, so the clip is a no-op and the
    // expected means are exact. The original fixtures ([1,0.5,…] and [3,2,…])
    // were unclipped and are no longer valid submissions.
    const r = aggregateRound([
      contribution('op-a', 100, [1, 0, 0, 0, 0, 0]),
      contribution('op-b', 300, [0, 1, 0, 0, 0, 0]),
    ]);
    expect(r.totalSamples).toBe(400);
    // Weighted mean must be sensitive to BOTH contributions:
    // index 0 = 1*100/400 = 0.25; index 1 = 1*300/400 = 0.75.
    expect(r.federatedMeans.adcs![0]).toBeCloseTo(0.25, 12);
    expect(r.federatedMeans.adcs![1]).toBeCloseTo(0.75, 12);
  });

  it('AGGREGATION ORDER DOES NOT MATTER: shuffled contributions produce bit-identical means', () => {
    const base = [
      contribution('alpha', 120, [0.5, -0.25, 0.1, 0.02, -0.05, 0.3]),
      contribution('bravo', 80, [-0.4, 0.15, 0.7, -0.02, 0.11, -0.2]),
      contribution('charlie', 200, [0.05, 0.4, -0.6, 0.25, -0.33, 0.1]),
      contribution('delta', 55, [1.0, -1.0, 0.5, -0.5, 0.9, -0.8]),
    ];
    const forward = aggregateRound(base);
    const reversed = aggregateRound([...base].reverse());
    const shuffled = aggregateRound([base[2], base[0], base[3], base[1]]);
    expect(forward.federatedMeans).toEqual(reversed.federatedMeans);
    expect(forward.federatedMeans).toEqual(shuffled.federatedMeans);
    expect(forward.totalSamples).toBe(shuffled.totalSamples);
    // Bit-identical, not just close.
    expect(forward.federatedMeans.adcs![0]).toBe(shuffled.federatedMeans.adcs![0]);
  });

  it('partitions by subsystem (one subsystem cannot bleed into another)', () => {
    // Orthogonal unit vectors: the eps seat writes ONLY to index 1, so if any
    // bleed existed adcs[1] would be non-zero. This is a STRONGER partition
    // assertion than the original equal-magnitude fixtures.
    const r = aggregateRound([
      contribution('op-a', 100, [1, 0, 0, 0, 0, 0], 'adcs'),
      contribution('op-b', 100, [0, 1, 0, 0, 0, 0], 'eps'),
    ]);
    expect(r.federatedMeans.adcs![0]).toBe(1);
    expect(r.federatedMeans.adcs![1]).toBe(0);
    expect(r.federatedMeans.eps![1]).toBe(1);
    expect(r.federatedMeans.eps![0]).toBe(0);
    expect(r.federatedMeans.thermal).toBeUndefined();
  });

  it('the SAME operator is deduped by the CALLER (the gateway Map contract) — aggregation gets the deduped list', () => {
    // The gateway keys its round contributions Map by operatorId (replace
    // semantics); aggregateRound receives the DEDUPED list. This test pins
    // the deduped-list contract, not fake replacement behavior.
    // A single unit vector, so the aggregated mean IS that vector.
    const r = aggregateRound([contribution('op-a', 50, [1, 0, 0, 0, 0, 0])]);
    expect(r.federatedMeans.adcs![0]).toBe(1);
    expect(r.totalSamples).toBe(50);
  });

  it('REGRESSION (audit): a single seat cannot dominate via inflated sample claims — influence is capped at median×4', () => {
    // Every fixture is a UNIT vector, so the mean's MAGNITUDE is bounded by the
    // cap arithmetic alone. The hostile seat's attack is the CLAIM (10000
    // samples), not the vector size.
    const honest = [
      contribution('op-honest-1', 50, [1, 0, 0, 0, 0, 0]),
      contribution('op-honest-2', 60, [1, 0, 0, 0, 0, 0]),
      contribution('op-honest-3', 55, [-1, 0, 0, 0, 0, 0]),
    ];
    const hostile = contribution('op-hostile', 10000, [1, 0, 0, 0, 0, 0]);
    const r = aggregateRound([...honest, hostile]);
    // Sorted claims [50, 55, 60, 10000] → median (55+60)/2 = 57.5 → cap = 230.
    // The hostile weight is capped at 230, not 10000 — its influence is large
    // but bounded. With NO cap the mean would be ≈ hostile's value almost exactly.
    expect(r.federatedMeans.adcs![0]).toBeGreaterThan(0); // honest-positive + hostile-positive
    // Direct cap invariant — independent of any reference implementation (K5-20):
    // the sorted claims are [50, 55, 60, 10000], so median = (55+60)/2 = 57.5 and
    // every contribution's effective weight is capped at 57.5 * 4 = 230. The
    // aggregated mean must therefore equal
    // (50*1 + 60*1 + 55*(-1) + 230*1) / (50 + 60 + 55 + 230) = 0.7215189873417722.
    const MEDIAN = (55 + 60) / 2;
    const CAP = MEDIAN * 4;
    expect(CAP).toBe(230);
    const expectedMean = (50 * 1 + 60 * 1 + 55 * -1 + CAP * 1) / (50 + 60 + 55 + CAP);
    expect(r.federatedMeans.adcs![0]).toBeCloseTo(expectedMean, 12);

    // Differential against the uncapped FedAvg; the width comes from the
    // production result rather than a literal.
    const uncapped = aggregateRoundUncapped([...honest, hostile], r.federatedMeans.adcs!.length);
    // The cap must make the aggregate weaker than the uncapped FedAvg would be.
    expect(Math.abs(r.federatedMeans.adcs![0])).toBeLessThan(Math.abs(uncapped.adcs![0]));
    // totalSamples is now the RAW sum: the median×4 cap bounds a seat's
    // INFLUENCE on the mean, it must not silently deflate the reported total.
    expect(r.totalSamples).toBe(50 + 60 + 55 + 10000);
  });

  it('a contribution outside the unit-norm bound is REJECTED, not silently averaged', () => {
    // The contract on `RoundContribution.weightDelta` is "L2-clipped to unit
    // norm", and it was enforced ONLY client-side. An unclipped delta could
    // dominate a FedAvg mean arbitrarily and land in the SIGNED round receipt.
    // `aggregateRound` is a pure exported function and must not rely on a caller
    // remembering to clip, so it now fails closed.
    const oversized = { operatorId: 'op-x', samples: 100, subsystem: 'adcs' as const, weightDelta: [10, 10, 10, 10, 10, 10], receivedAt: 0 };
    expect(weightDeltaNormIsBounded(oversized.weightDelta)).toBe(false);
    expect(() => aggregateRound([oversized])).toThrow(/unit-norm/i);

    // The legitimate path: clip first, then aggregate.
    const clipped = { ...oversized, weightDelta: l2ClipUnit(oversized.weightDelta) };
    expect(weightDeltaNormIsBounded(clipped.weightDelta)).toBe(true);
    expect(() => aggregateRound([clipped])).not.toThrow();

    // Non-finite input is rejected too — NaN would poison the subsystem mean
    // and the signed receipt that hashes it.
    const nan = { ...oversized, weightDelta: [Number.NaN, 0, 0, 0, 0, 0] };
    expect(weightDeltaNormIsBounded(nan.weightDelta)).toBe(false);
    expect(() => aggregateRound([nan])).toThrow(/unit-norm/i);
  });

  it('l2ClipUnit produces a unit vector and is a no-op inside the bound', () => {
    expect(l2ClipUnit([1, 0, 0, 0, 0, 0])).toEqual([1, 0, 0, 0, 0, 0]);
    const clipped = l2ClipUnit([3, 4, 0, 0, 0, 0]);
    expect(weightDeltaNormIsBounded(clipped)).toBe(true);
    expect(clipped[0]).toBeCloseTo(0.6, 12);
    expect(clipped[1]).toBeCloseTo(0.8, 12);
    // A zero vector must not manufacture NaN by dividing by a zero norm.
    expect(l2ClipUnit([0, 0, 0, 0, 0, 0])).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it('empty aggregation returns empty means and zero samples', () => {
    const r = aggregateRound([]);
    expect(r.totalSamples).toBe(0);
    expect(Object.keys(r.federatedMeans)).toHaveLength(0);
  });
});

describe('ADV-05 roundResultCanonical (receipt digest)', () => {
  it('is order-independent across subsystem insertion orders', () => {
    const a = roundResultCanonical({
      roundId: 'round-x',
      roomId: 'room-1',
      participants: ['a', 'b'],
      federatedMeans: { adcs: [1, 2], eps: [3, 4] },
      totalSamples: 10,
    });
    const b = roundResultCanonical({
      roundId: 'round-x',
      roomId: 'room-1',
      participants: ['a', 'b'],
      federatedMeans: { eps: [3, 4], adcs: [1, 2] },
      totalSamples: 10,
    });
    expect(a).toBe(b);
  });

  it('different results produce different canonical bytes', () => {
    const a = roundResultCanonical({
      roundId: 'r', roomId: 'room-1', participants: ['a'],
      federatedMeans: { adcs: [1] }, totalSamples: 1,
    });
    const b = roundResultCanonical({
      roundId: 'r', roomId: 'room-1', participants: ['a'],
      federatedMeans: { adcs: [2] }, totalSamples: 1,
    });
    expect(a).not.toBe(b);
  });
});
