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
    // median = (50+55)/2 = 52.5, cap = 210, both under cap
    expect(r.totalSamples).toBe(105);
  });
});

describe('D20/D-24: median sample cap — even vs odd contributor counts', () => {
  it('even count averages the two middle claims before the ×4 cap', () => {
    // Sorted claims [50, 60, 70, 10000] → median (60+70)/2 = 65 → cap 260, so
    // the hostile seat contributes weight 260 (the upper-element estimator
    // would have allowed 280).
    const r = aggregateRound([
      contrib('a-hostile', 10000, 'adcs', [100, 0, 0, 0, 0, 0]),
      contrib('h1', 50, 'adcs', [1, 0, 0, 0, 0, 0]),
      contrib('h2', 60, 'adcs', [1, 0, 0, 0, 0, 0]),
      contrib('h3', 70, 'adcs', [1, 0, 0, 0, 0, 0]),
    ]);
    expect(r.totalSamples).toBe(440);
    expect(r.federatedMeans.adcs![0]).toBeCloseTo(59.5, 10);
    expect(r.federatedMeans.adcs![1]).toBe(0);
  });

  it('the averaged even-count median keeps the cap arrival-order independent', () => {
    const base = [
      contrib('h1', 50, 'adcs', [1, 0, 0, 0, 0, 0]),
      contrib('h2', 60, 'adcs', [1, 0, 0, 0, 0, 0]),
      contrib('h3', 70, 'adcs', [1, 0, 0, 0, 0, 0]),
      contrib('hz', 10000, 'adcs', [100, 0, 0, 0, 0, 0]),
    ];
    const forward = aggregateRound(base);
    const reversed = aggregateRound([...base].reverse());
    expect(reversed.totalSamples).toBe(forward.totalSamples);
    expect(reversed.federatedMeans.adcs![0]).toBe(forward.federatedMeans.adcs![0]);
    expect(forward.totalSamples).toBe(440);
  });

  it('odd count takes the true middle claim (behaviour unchanged by D-24)', () => {
    // [100, 100, 10000] → median 100 → cap 400 → hostile weight 400.
    const r = aggregateRound([
      contrib('a', 100, 'eps', [1, 1, 1, 1, 1, 1]),
      contrib('b', 100, 'eps', [1, 1, 1, 1, 1, 1]),
      contrib('hz', 10000, 'eps', [10, 10, 10, 10, 10, 10]),
    ]);
    expect(r.totalSamples).toBe(600);
    expect(r.federatedMeans.eps![0]).toBeCloseTo(7, 10);
  });

  it('two contributors: cap sits between the claims and cannot bind either', () => {
    // median(100, 900) = 500 → cap 2000. With exactly two seats the cap is
    // 2×(a+b) ≥ 2×max(a,b), so it never clips — the result is the plain
    // sample-weighted FedAvg.
    const r = aggregateRound([
      contrib('big', 900, 'thermal', [3, 0, 0, 0, 0, 0]),
      contrib('small', 100, 'thermal', [1, 0, 0, 0, 0, 0]),
    ]);
    expect(r.totalSamples).toBe(1000);
    expect(r.federatedMeans.thermal![0]).toBeCloseTo(2.8, 10);
  });

  it('single contributor: length-1 median is its own claim, nothing clipped', () => {
    const r = aggregateRound([contrib('solo', 900, 'sensor_solar', [2, 4, 6, 8, 10, 12])]);
    expect(r.totalSamples).toBe(900);
    expect(r.federatedMeans.sensor_solar).toEqual([2, 4, 6, 8, 10, 12]);
  });

  it('empty input never reaches the median and aggregates to zero', () => {
    const r = aggregateRound([]);
    expect(r.federatedMeans).toEqual({});
    expect(r.totalSamples).toBe(0);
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
