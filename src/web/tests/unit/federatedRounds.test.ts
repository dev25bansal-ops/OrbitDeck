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
  roundResultCanonical,
  type RoundContribution,
} from '@shared/federatedRounds';

const contribution = (
  operatorId: string,
  samples: number,
  weightDelta: number[],
  subsystem: RoundContribution['subsystem'] = 'adcs',
): RoundContribution => ({ operatorId, samples, subsystem, weightDelta, receivedAt: 0 });

/** Reference uncapped FedAvg — the audit regression asserts the cap binds. */
function aggregateRoundUncapped(contributions: RoundContribution[]): { adcs: number[] } {
  const sorted = [...contributions].sort((a, b) => (a.operatorId < b.operatorId ? -1 : a.operatorId > b.operatorId ? 1 : 0));
  const sums = new Array<number>(6).fill(0);
  let weights = 0;
  for (const c of sorted) {
    for (let i = 0; i < 6; i++) sums[i] += c.weightDelta[i] * c.samples;
    weights += c.samples;
  }
  return { adcs: sums.map((s) => s / weights) };
}

describe('ADV-05 aggregateRound (deterministic FedAvg)', () => {
  it('weights deltas by sample count', () => {
    const r = aggregateRound([
      contribution('op-a', 100, [1, 0.5, 0, 0, 0, 0]),
      contribution('op-b', 300, [3, 2, 0, 0, 0, 0]),
    ]);
    expect(r.totalSamples).toBe(400);
    // Weighted mean must be sensitive to BOTH contributions (non-zero fixtures):
    // (1*100 + 3*300)/400 = 2.5 on index 0; (0.5*100 + 2*300)/400 = 1.625 on index 1.
    expect(r.federatedMeans.adcs![0]).toBeCloseTo(2.5, 12);
    expect(r.federatedMeans.adcs![1]).toBeCloseTo(1.625, 12);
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
    const r = aggregateRound([
      contribution('op-a', 100, [1, 1, 1, 1, 1, 1], 'adcs'),
      contribution('op-b', 100, [2, 2, 2, 2, 2, 2], 'eps'),
    ]);
    expect(r.federatedMeans.adcs![0]).toBe(1);
    expect(r.federatedMeans.eps![0]).toBe(2);
    expect(r.federatedMeans.thermal).toBeUndefined();
  });

  it('the SAME operator is deduped by the CALLER (the gateway Map contract) — aggregation gets the deduped list', () => {
    // The gateway keys its round contributions Map by operatorId (replace
    // semantics); aggregateRound receives the DEDUPED list. This test pins
    // the deduped-list contract, not fake replacement behavior.
    const r = aggregateRound([contribution('op-a', 50, [1, 1, 1, 1, 1, 1])]);
    expect(r.federatedMeans.adcs![0]).toBe(1);
    expect(r.totalSamples).toBe(50);
  });

  it('REGRESSION (audit): a single seat cannot dominate via inflated sample claims — influence is capped at median×4', () => {
    const honest = [
      contribution('op-honest-1', 50, [1, 1, 1, 1, 1, 1]),
      contribution('op-honest-2', 60, [1, 1, 1, 1, 1, 1]),
      contribution('op-honest-3', 55, [-1, -1, -1, -1, -1, -1]),
    ];
    const hostile = contribution('op-hostile', 10000, [10, 10, 10, 10, 10, 10]);
    const r = aggregateRound([...honest, hostile]);
    // Sorted claims [50, 55, 60, 10000] → median (55+60)/2 = 57.5 → cap = 230.
    // The hostile weight is capped at 230, not 10000 — its influence is large
    // but bounded. With NO cap the mean would be ≈ hostile's value almost exactly.
    expect(r.federatedMeans.adcs![0]).toBeGreaterThan(0); // honest-positive + hostile-positive
    // Cap check: hostile's capped weight 230 vs uncapped 10000 — recompute
    // what the uncapped mean would be so the assertion is concrete:
    const uncapped = aggregateRoundUncapped([...honest, hostile]);
    expect(Math.abs(r.federatedMeans.adcs![0])).toBeLessThan(Math.abs(uncapped.adcs![0]));
    expect(r.totalSamples).toBeLessThan(10000 + 50 + 60 + 55);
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
