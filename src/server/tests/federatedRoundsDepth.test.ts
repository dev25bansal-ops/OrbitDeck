/**
 * D20: federatedRounds test depth.
 * Covers aggregateRound (FedAvg determinism, sample cap, subsystem grouping,
 * edge cases) and roundResultCanonical (key ordering, digest stability).
 */
import { describe, it, expect } from 'vitest';
import { aggregateRound, roundResultCanonical, type RoundContribution } from '../../shared/federatedRounds.js';

function contrib(operatorId: string, samples: number, subsystem: RoundContribution['subsystem'], delta: number[]): RoundContribution {
  return { operatorId, samples, subsystem, weightDelta: delta, receivedAt: 0 };
}

describe('D20: aggregateRound determinism', () => {
  it('produces identical results regardless of input order', () => {
    const a = contrib('OP-A', 100, 'adcs', [0.1, -0.1, 0.2, -0.2, 0.05, -0.05]);
    const b = contrib('OP-B', 200, 'adcs', [0.2, -0.2, 0.1, -0.1, 0.1, -0.1]);
    const r1 = aggregateRound([a, b]);
    const r2 = aggregateRound([b, a]);
    expect(r1.federatedMeans).toEqual(r2.federatedMeans);
    expect(r1.totalSamples).toBe(r2.totalSamples);
  });

  it('single contribution returns its own delta (weighted mean of one)', () => {
    const c = contrib('solo', 50, 'eps', [1, 2, 3, 4, 5, 6]);
    const r = aggregateRound([c]);
    expect(r.federatedMeans.eps).toEqual([1, 2, 3, 4, 5, 6]);
    expect(r.totalSamples).toBe(50);
  });

  it('empty contributions returns empty means and zero samples', () => {
    const r = aggregateRound([]);
    expect(r.federatedMeans).toEqual({});
    expect(r.totalSamples).toBe(0);
  });
});

describe('D20: sample cap (median × 4)', () => {
  it('caps a single huge contributor to median×4', () => {
    // 4 honest 50-sample seats + 1 dishonest 10000-sample seat
    const honest = [1, 2, 3, 4].map((i) => contrib(`H${i}`, 50, 'adcs', [0.1, 0, 0, 0, 0, 0]));
    const cheat = contrib('CHEAT', 10000, 'adcs', [100, 0, 0, 0, 0, 0]);
    const r = aggregateRound([...honest, cheat]);
    // The cheat's influence should be capped (median of [50,50,50,50,10000] = 50, cap = 200)
    // So cheat weight = min(10000, 200) = 200, honest = 50 each
    // Total = 4*50 + 200 = 400
    expect(r.totalSamples).toBe(400);
    // The first element should be heavily influenced by the cheat's 100 but capped
    expect(r.federatedMeans.adcs![0]).toBeGreaterThan(0.1);
    expect(r.federatedMeans.adcs![0]).toBeLessThan(100);
  });

  it('cap does not affect honest contributors (all similar samples)', () => {
    const a = contrib('A', 50, 'thermal', [1, 0, 0, 0, 0, 0]);
    const b = contrib('B', 55, 'thermal', [0, 1, 0, 0, 0, 0]);
    const r = aggregateRound([a, b]);
    // median = 55, cap = 220, both under cap
    expect(r.totalSamples).toBe(105);
  });
});

describe('D20: subsystem grouping', () => {
  it('separates contributions by subsystem', () => {
    const adcs = contrib('A', 100, 'adcs', [1, 0, 0, 0, 0, 0]);
    const eps = contrib('B', 100, 'eps', [0, 1, 0, 0, 0, 0]);
    const r = aggregateRound([adcs, eps]);
    expect(r.federatedMeans.adcs).toBeDefined();
    expect(r.federatedMeans.eps).toBeDefined();
    expect(r.federatedMeans.adcs![0]).toBe(1);
    expect(r.federatedMeans.eps![1]).toBe(1);
  });

  it('handles all 4 subsystems simultaneously', () => {
    const subs = ['adcs', 'eps', 'thermal', 'sensor_solar'] as const;
    const contributions = subs.map((s) => contrib(`OP-${s}`, 100, s, [1, 2, 3, 4, 5, 6]));
    const r = aggregateRound(contributions);
    for (const s of subs) {
      expect(r.federatedMeans[s]).toEqual([1, 2, 3, 4, 5, 6]);
    }
  });
});

describe('D20: roundResultCanonical', () => {
  it('produces stable JSON regardless of subsystem insertion order', () => {
    const r1 = roundResultCanonical({
      roundId: 'R1', roomId: 'ROOM', participants: ['A', 'B'],
      federatedMeans: { adcs: [1], eps: [2] }, totalSamples: 100,
    });
    const r2 = roundResultCanonical({
      roundId: 'R1', roomId: 'ROOM', participants: ['A', 'B'],
      federatedMeans: { eps: [2], adcs: [1] }, totalSamples: 100,
    });
    expect(r1).toBe(r2);
  });

  it('includes all required fields in the canonical string', () => {
    const json = roundResultCanonical({
      roundId: 'R42', roomId: 'RM', participants: ['X'],
      federatedMeans: { adcs: [0.5] }, totalSamples: 50,
    });
    const parsed = JSON.parse(json);
    expect(parsed.roundId).toBe('R42');
    expect(parsed.roomId).toBe('RM');
    expect(parsed.participants).toEqual(['X']);
    expect(parsed.totalSamples).toBe(50);
  });

  it('different rounds produce different digests', () => {
    const a = roundResultCanonical({ roundId: 'A', roomId: 'R', participants: [], federatedMeans: {}, totalSamples: 0 });
    const b = roundResultCanonical({ roundId: 'B', roomId: 'R', participants: [], federatedMeans: {}, totalSamples: 0 });
    expect(a).not.toBe(b);
  });
});
