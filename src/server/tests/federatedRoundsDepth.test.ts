/**
 * D20: federatedRounds test depth.
 * Covers aggregateRound (FedAvg determinism, sample cap, subsystem grouping,
 * edge cases) and roundResultCanonical (key ordering, digest stability).
 */
import { describe, it, expect } from 'vitest';
import { aggregateRound, l2ClipUnit, roundResultCanonical, type RoundContribution } from '../../shared/federatedRounds.js';

/**
 * Fixtures clip through the SAME helper the production client uses.
 *
 * `aggregateRound` enforces the unit-norm bound its own docstring documents
 * ("L2-clipped to unit norm"), so an unclipped fixture is not a hostile
 * contribution - it is an invalid one. Clipping here keeps each expectation
 * meaningful: the DIRECTION and relative magnitude of every mean are
 * preserved, and only the absolute scale is normalised.
 *
 * The sample-cap fixtures below point each seat at a DIFFERENT unit axis on
 * purpose. With every seat on [1,0,0,0,0,0] the weighted mean is 1 under ANY
 * weighting, so a round that ignored the cap entirely, or that used the
 * upper-median estimator, produced byte-identical output and every assertion
 * stayed green. Distinct axes make each mean component equal to one seat's
 * capped-weight share of the round, so the cap and the weighting rule are
 * both observable. Do not collapse these back to a single axis.
 */
function contrib(operatorId: string, samples: number, subsystem: RoundContribution['subsystem'], delta: number[]): RoundContribution {
  return { operatorId, samples, subsystem, weightDelta: l2ClipUnit(delta), receivedAt: 0 };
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
    // A UNIT vector, so the clip is a no-op and the mean IS the delta.
    const c = contrib('solo', 50, 'eps', [1, 0, 0, 0, 0, 0]);
    const r = aggregateRound([c]);
    expect(r.federatedMeans.eps).toEqual([1, 0, 0, 0, 0, 0]);
    expect(r.totalSamples).toBe(50);
  });

  it('empty contributions returns empty means and zero samples', () => {
    const r = aggregateRound([]);
    expect(r.federatedMeans).toEqual({});
    expect(r.totalSamples).toBe(0);
  });

  it('rejects invalid sample counts (NaN, non-finite, zero, negative) rather than poisoning FedAvg means', () => {
    const badNan = contrib('bad-nan', NaN, 'adcs', [1, 0, 0, 0, 0, 0]);
    expect(() => aggregateRound([badNan])).toThrow(/invalid sample count/);

    const badZero = contrib('bad-zero', 0, 'adcs', [1, 0, 0, 0, 0, 0]);
    expect(() => aggregateRound([badZero])).toThrow(/invalid sample count/);

    const badNeg = contrib('bad-neg', -10, 'adcs', [1, 0, 0, 0, 0, 0]);
    expect(() => aggregateRound([badNeg])).toThrow(/invalid sample count/);

    const badInf = contrib('bad-inf', Infinity, 'adcs', [1, 0, 0, 0, 0, 0]);
    expect(() => aggregateRound([badInf])).toThrow(/invalid sample count/);
  });
});

describe('D20: sample cap (median × 4)', () => {
  it('caps a single huge contributor to median×4', () => {
    // 4 honest 50-sample seats on axis 1 + 1 dishonest 10000-sample seat on axis 0.
    const honest = [1, 2, 3, 4].map((i) => contrib(`H${i}`, 50, 'adcs', [0, 1, 0, 0, 0, 0]));
    const cheat = contrib('CHEAT', 10000, 'adcs', [1, 0, 0, 0, 0, 0]);
    const r = aggregateRound([...honest, cheat]);
    // The cap bounds a seat's INFLUENCE on the mean; it does not deflate the
    // reported sample total, which is the raw sum: 4*50 + 10000.
    expect(r.totalSamples).toBe(4 * 50 + 10000);
    // median(50,50,50,50,10000) = 50 -> cap 200. Capped weights 50,50,50,50,200
    // total 400, so axis 0 carries 200/400 and axis 1 carries 200/400.
    expect(r.federatedMeans.adcs![0]).toBeCloseTo(200 / 400, 10);
    expect(r.federatedMeans.adcs![1]).toBeCloseTo(200 / 400, 10);
    // An UNCAPPED round over the same inputs reports 10000/10200 = 0.98039 on
    // axis 0 and 200/10200 = 0.01961 on axis 1 - both of the assertions above
    // go red against it, which is the entire point of the distinct axes.
  });

  it('cap does not bind honest contributors (all similar samples)', () => {
    const a = contrib('A', 50, 'thermal', [1, 0, 0, 0, 0, 0]);
    const b = contrib('B', 55, 'thermal', [0, 1, 0, 0, 0, 0]);
    const r = aggregateRound([a, b]);
    // median(50,55) = 52.5 -> cap 210, so neither seat is clipped and the result
    // is the plain SAMPLE-WEIGHTED mean: 50/105 and 55/105.
    expect(r.totalSamples).toBe(105);
    // Distinct axes make the weighting rule observable: a round that weighted
    // every seat equally would report [0.5, 0.5, ...] and fail both of these.
    expect(r.federatedMeans.thermal![0]).toBeCloseTo(50 / 105, 10);
    expect(r.federatedMeans.thermal![1]).toBeCloseTo(55 / 105, 10);
  });
});

describe('D20/D-24: median sample cap — even vs odd contributor counts', () => {
  it('even count averages the two middle claims before the ×4 cap', () => {
    // Sorted claims [50, 60, 70, 10000] → median (60+70)/2 = 65 → cap 260, so
    // the hostile seat contributes weight 260 (the upper-element estimator
    // would have allowed 280).
    //
    // Every vector is a UNIT vector and each seat sits on its OWN axis, so the
    // attack is purely the CLAIM and every mean component is exactly that
    // seat's capped-weight share of the round.
    const r = aggregateRound([
      contrib('a-hostile', 10000, 'adcs', [1, 0, 0, 0, 0, 0]),
      contrib('h1', 50, 'adcs', [0, 1, 0, 0, 0, 0]),
      contrib('h2', 60, 'adcs', [0, 0, 1, 0, 0, 0]),
      contrib('h3', 70, 'adcs', [0, 0, 0, 1, 0, 0]),
    ]);
    // totalSamples is the RAW sum, not the capped weight: the median×4 cap
    // bounds a seat's INFLUENCE, it must not deflate the reported total.
    expect(r.totalSamples).toBe(10000 + 50 + 60 + 70);
    // Capped weights 260,50,60,70 total 440, so axis 0 is 260/440 and axes
    // 1..3 are 50/440, 60/440, 70/440.
    expect(r.federatedMeans.adcs![0]).toBeCloseTo(260 / 440, 10);
    expect(r.federatedMeans.adcs![1]).toBeCloseTo(50 / 440, 10);
    expect(r.federatedMeans.adcs![2]).toBeCloseTo(60 / 440, 10);
    expect(r.federatedMeans.adcs![3]).toBeCloseTo(70 / 440, 10);
    // The two regressions this fixture now detects: the upper-element
    // estimator (cap 280 → 280/460 = 0.608695) and no cap at all
    // (10000/10180 = 0.982318).
  });

  it('the averaged even-count median keeps the cap arrival-order independent', () => {
    const base = [
      contrib('h1', 50, 'adcs', [0, 1, 0, 0, 0, 0]),
      contrib('h2', 60, 'adcs', [0, 0, 1, 0, 0, 0]),
      contrib('h3', 70, 'adcs', [0, 0, 0, 1, 0, 0]),
      contrib('hz', 10000, 'adcs', [1, 0, 0, 0, 0, 0]),
    ];
    const forward = aggregateRound(base);
    const reversed = aggregateRound([...base].reverse());
    expect(reversed.totalSamples).toBe(forward.totalSamples);
    expect(reversed.federatedMeans.adcs![0]).toBe(forward.federatedMeans.adcs![0]);
    expect(forward.totalSamples).toBe(10000 + 50 + 60 + 70);
    // Pinned to a value, not merely self-compared: with every seat on one axis
    // the mean would read 1 under any median estimator and the permutation
    // comparison alone would prove nothing about the cap.
    expect(forward.federatedMeans.adcs![0]).toBeCloseTo(260 / 440, 10);
  });

  it('odd count takes the true middle claim (behaviour unchanged by D-24)', () => {
    // [100, 100, 10000] → median 100 → cap 400 → hostile weight 400.
    // Unit vectors, one per axis: the hostile seat claims the same round but
    // 100× the samples, and the cap limits how much that claim moves the mean.
    const r = aggregateRound([
      contrib('a', 100, 'eps', [0, 1, 0, 0, 0, 0]),
      contrib('b', 100, 'eps', [0, 0, 1, 0, 0, 0]),
      contrib('hz', 10000, 'eps', [1, 0, 0, 0, 0, 0]),
    ]);
    expect(r.totalSamples).toBe(100 + 100 + 10000);
    // Capped weights 100,100,400 total 600 → axis 0 is 400/600, axes 1 and 2
    // are 100/600. Uncapped this would be 10000/10200 on axis 0.
    expect(r.federatedMeans.eps![0]).toBeCloseTo(400 / 600, 10);
    expect(r.federatedMeans.eps![1]).toBeCloseTo(100 / 600, 10);
    expect(r.federatedMeans.eps![2]).toBeCloseTo(100 / 600, 10);
  });

  it('two contributors: cap sits between the claims and cannot bind either', () => {
    // median(100, 900) = 500 → cap 2000. With exactly two seats the cap is
    // 2×(a+b) ≥ 2×max(a,b), so it never clips — the result is the plain
    // sample-weighted FedAvg: 900/1000 and 100/1000.
    const r = aggregateRound([
      contrib('big', 900, 'thermal', [1, 0, 0, 0, 0, 0]),
      contrib('small', 100, 'thermal', [0, 1, 0, 0, 0, 0]),
    ]);
    expect(r.totalSamples).toBe(1000);
    // Both fixtures clip to unit vectors, so the DIRECTION is what the
    // weighting is under test for. Distinct axes keep that observable — the
    // raw 3:1 magnitude ratio is normalised away by the unit-norm contract.
    // The cap itself is unobservable at two seats (uncapped and upper-median
    // rounds give the same number here); pinning it is what the even/odd
    // cases above are for.
    expect(r.federatedMeans.thermal![0]).toBeCloseTo(900 / 1000, 10);
    expect(r.federatedMeans.thermal![1]).toBeCloseTo(100 / 1000, 10);
  });

  it('single contributor: length-1 median is its own claim, nothing clipped', () => {
    // ‖[2,4,6,8,10,12]‖ ≈ 18.7, so the clip scales it; the single-contributor
    // mean is then that unit vector, unchanged in DIRECTION.
    const r = aggregateRound([contrib('solo', 900, 'sensor_solar', [2, 4, 6, 8, 10, 12])]);
    expect(r.totalSamples).toBe(900);
    expect(r.federatedMeans.sensor_solar).toEqual(l2ClipUnit([2, 4, 6, 8, 10, 12]));
    // Every component is the clipped value divided by the original norm.
    const norm = Math.hypot(2, 4, 6, 8, 10, 12);
    expect(r.federatedMeans.sensor_solar![0]).toBeCloseTo(2 / norm, 10);
    expect(r.federatedMeans.sensor_solar![5]).toBeCloseTo(12 / norm, 10);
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
    // Unit vector: [1,0,0,0,0,0] is already in bounds, so the clip is a no-op
    // and the expected value is exact.
    const contributions = subs.map((s) => contrib(`OP-${s}`, 100, s, [1, 0, 0, 0, 0, 0]));
    const r = aggregateRound(contributions);
    for (const s of subs) {
      expect(r.federatedMeans[s]).toEqual([1, 0, 0, 0, 0, 0]);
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
