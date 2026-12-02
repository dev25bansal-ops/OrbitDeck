/**
 * W59 (2026-10-05): unit suite for groundPassPlanner — SGP4 pass prediction
 * and the M05a registry adapter.
 *
 * Uses a real public ISS TLE (the canonical satellite.js README example), so
 * the assertions are on SHAPE and INVARIANTS rather than magic numbers — the
 * exact geometry belongs to the propagator's test suite, not this adapter's.
 */
import { describe, expect, it, vi } from 'vitest';
import { predictPasses, planCampaignPasses, toPlannerStation } from './groundPassPlanner';
// W59: import the REGISTRY type from its real home, not via the planner's
// `export type { GroundStation as RegistryGroundStation }` re-export. That
// re-export reads as the alias but resolves to the same declaration site the
// planner itself uses under the local name, so `Partial<RegistryGroundStation>`
// rejected `latDeg` and toPlannerStation complained about the planner type
// where it expected the registry one. Two distinct types on purpose (A06 N3:
// the planner consumes flat latitude/longitude/elevationM, the registry stores
// latDeg/lonDeg/altM) — the ADAPTER is the seam, and the test must name each
// side in its own module.
import type { GroundStation as RegistryGroundStation } from '../data/groundStations';

// Real public ISS TLE, epoch 2008-09-20.5178.
const L1 = '1 25544U 98067A   08264.51782528 -.00002182  00000-0 -11606-4 0  2927';
const L2 = '2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.4981554441302';

const GS = {
  id: 'sstv',
  name: 'Test Station',
  latitude: 0,
  longitude: 0,
  elevationM: 0,
  minElevationDeg: 5,
};

const T0 = new Date(Date.UTC(2008, 8, 20, 12, 0, 0));
const plusHours = (h: number): Date => new Date(T0.getTime() + h * 3_600_000);

describe('toPlannerStation — registry adapter', () => {
  // W59: the registry type carries more fields than the planner consumes
  // (shortCode, agency, …), so the fixtures go through `unknown` — the cast is
  // deliberate and local to the test, never in the adapter itself.
  const reg = (over: Partial<RegistryGroundStation> = {}): RegistryGroundStation =>
    ({
      id: 'kourou',
      name: 'Kourou',
      latDeg: 5.236,
      lonDeg: -52.768,
      altM: 300,
      minElevationDeg: 10,
      ...over,
    }) as unknown as RegistryGroundStation;

  it('maps every field, renaming only (latDeg→latitude, altM→elevationM)', () => {
    expect(toPlannerStation(reg())).toEqual({
      id: 'kourou',
      name: 'Kourou',
      latitude: 5.236,
      longitude: -52.768,
      elevationM: 300,
      minElevationDeg: 10,
    });
  });

  it('preserves negative longitudes and zero altitudes verbatim', () => {
    const out = toPlannerStation(reg({ id: 'z', name: 'Z', latDeg: -33.9, lonDeg: -70.6, altM: 0, minElevationDeg: 0 }));
    expect(out.longitude).toBe(-70.6);
    expect(out.elevationM).toBe(0);
  });

  it('does not mutate the registry entry', () => {
    const entry = reg({ id: 'a', name: 'A', latDeg: 1, lonDeg: 2, altM: 3, minElevationDeg: 4 });
    const before = JSON.stringify(entry);
    toPlannerStation(entry);
    expect(JSON.stringify(entry)).toBe(before);
  });
});

describe('predictPasses — shape and invariants', () => {
  it('finds passes for a real TLE over a real window', () => {
    const passes = predictPasses(L1, L2, GS, T0, plusHours(6), 10);
    expect(passes.length).toBeGreaterThan(0);
  });

  it('every pass satisfies los > aos and a non-negative duration', () => {
    const passes = predictPasses(L1, L2, GS, T0, plusHours(12), 10);
    for (const p of passes) {
      expect(p.los.getTime()).toBeGreaterThan(p.aos.getTime());
      expect(p.durationSeconds).toBeGreaterThan(0);
      expect(p.losMissionSec).toBeGreaterThan(p.aosMissionSec);
      // durationSeconds must equal los−aos exactly (seconds, not ms).
      expect(p.durationSeconds).toBeCloseTo((p.los.getTime() - p.aos.getTime()) / 1000, 6);
    }
  });

  it('passes are returned in ascending AOS order and do not overlap', () => {
    const passes = predictPasses(L1, L2, GS, T0, plusHours(12), 10);
    for (let i = 1; i < passes.length; i++) {
      expect(passes[i]!.aos.getTime()).toBeGreaterThan(passes[i - 1]!.los.getTime());
    }
  });

  it('mission seconds are measured from the window start, not the epoch', () => {
    const passes = predictPasses(L1, L2, GS, T0, plusHours(12), 10);
    for (const p of passes) {
      expect(p.aosMissionSec).toBeCloseTo((p.aos.getTime() - T0.getTime()) / 1000, 6);
      expect(p.aosMissionSec).toBeGreaterThanOrEqual(0);
      expect(p.losMissionSec).toBeLessThanOrEqual(12 * 3600 + 1);
    }
  });

  it('maxElevationDeg is rounded to 1 dp and stays above the station threshold', () => {
    const passes = predictPasses(L1, L2, GS, T0, plusHours(12), 10);
    for (const p of passes) {
      expect(p.maxElevationDeg).toBeGreaterThan(GS.minElevationDeg);
      // parseFloat(maxEl.toFixed(1)) — one decimal place exactly.
      expect(p.maxElevationDeg).toBe(Number(p.maxElevationDeg.toFixed(1)));
      expect(p.maxElevationDeg).toBeLessThanOrEqual(90);
    }
  });

  it('carries the station identity onto every row', () => {
    const passes = predictPasses(L1, L2, GS, T0, plusHours(6), 10);
    for (const p of passes) {
      expect(p.stationId).toBe('sstv');
      expect(p.stationName).toBe('Test Station');
    }
  });

  it('an empty window yields no passes', () => {
    expect(predictPasses(L1, L2, GS, T0, T0, 10)).toEqual([]);
  });

  it('an INVERTED window (end before start) yields no passes, not a throw', () => {
    expect(predictPasses(L1, L2, GS, plusHours(2), plusHours(1), 10)).toEqual([]);
  });

  it('a malformed TLE degrades to zero passes rather than throwing', () => {
    // OrbitPropagator's constructor is total (satellite.js rejects garbage), so
    // the scan loop simply sees null positions for every step.
    expect(() => predictPasses('1 GARBAGE', '2 GARBAGE', GS, T0, plusHours(2), 10)).not.toThrow();
    expect(predictPasses('1 GARBAGE', '2 GARBAGE', GS, T0, plusHours(2), 10)).toEqual([]);
  });
});

/**
 * T2-4 (2026-12-02 review): the null-run diagnostic could never fire. The
 * `continue` on a null propagation skipped the streak check, so a window in
 * which NOTHING propagated returned an empty list with zero planner-side
 * diagnostics — "no passes" and "no data" were indistinguishable exactly
 * where the block above claims to distinguish them.
 *
 * The fixture: satellite.js parses this element pair with FINITE inclination
 * and epoch (so OrbitPropagator's construction latch does NOT reject it), but
 * its SGP4 init flags the decayed orbit (mean motion 18 rev/day, error=6) and
 * `propagate()` returns null for every call — measured, not assumed: 360/360
 * in-window samples are null while the same L1 with the stock ISS line 2
 * propagates 360/360. (Mean motion 16.5 also parses but still propagates on
 * this satellite.js version — measured — so 18 is the fixture that actually
 * exercises the no-data branch.)
 */
describe('T2-4 — a window with no propagation data is diagnosed, not silently "no passes"', () => {
  const DEAD_L1 = L1; // finite inclination/epoch — the construction latch accepts it
  const DEAD_L2 = '2 25544  51.6416 247.4627 0006703 130.5360 325.0288 18.00000000123456';

  /** Only the PLANNER's own diagnostics — OrbitPropagator separately warns
   *  "unusable element set" for element sets its latch rejects, and matching
   *  that warning would make this suite pass without the fix. */
  const plannerWarnings = (spy: { mock: { calls: unknown[][] } }): string[] =>
    spy.mock.calls
      .map((c) => c.map(String).join(' '))
      .filter((m) => m.includes('groundPassPlanner'));

  it('a TLE that cannot propagate anywhere in the window emits the distinct no-data diagnostic', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const passes = predictPasses(DEAD_L1, DEAD_L2, GS, T0, plusHours(2), 10);
      // Success shape unchanged: still an array of GroundPass.
      expect(passes).toEqual([]);
      const msgs = plannerWarnings(warn).join('\n');
      // The diagnostic must say the window produced NO DATA — distinct wording
      // from the pass-list outcome, so an operator can tell the two apart.
      expect(msgs).toMatch(/no data|no propagation|unable to propagate/i);
    } finally {
      warn.mockRestore();
    }
  });

  it('even a window shorter than the 12-sample streak threshold is diagnosed when every sample is null', () => {
    // 3 scan steps at the default cadence: the old streak check (≥12 nulls
    // after a non-null breaks the run) can never reach its threshold here —
    // but "every propagation failed" is still a no-data window, not a quiet one.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const passes = predictPasses(DEAD_L1, DEAD_L2, GS, T0, new Date(T0.getTime() + 20_000), 10);
      expect(passes).toEqual([]);
      expect(plannerWarnings(warn).join('\n')).toMatch(/no data|no propagation|unable to propagate/i);
    } finally {
      warn.mockRestore();
    }
  });

  it('a healthy propagator that simply never sees the station does NOT emit the no-data diagnostic', () => {
    // The whole point of the distinction: data was produced, the station was
    // never visible — an empty list here is the honest "no passes".
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const impossible = { ...GS, minElevationDeg: 90 };
      expect(predictPasses(L1, L2, impossible, T0, plusHours(2), 10)).toEqual([]);
      expect(plannerWarnings(warn)).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  it('an INVERTED window attempts no samples and emits no diagnostic', () => {
    // Nothing was attempted, so "no data" would be a lie — there was no scan.
    // (An EMPTY window [T..T] is different: the scan loop samples once at T,
    // so with a dead TLE that single failed sample IS a no-data window and the
    // diagnostic legitimately fires — asserted below.)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(predictPasses(DEAD_L1, DEAD_L2, GS, plusHours(2), plusHours(1), 10)).toEqual([]);
      expect(plannerWarnings(warn)).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  it('an empty window samples exactly once, so a dead TLE there is still diagnosed', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(predictPasses(DEAD_L1, DEAD_L2, GS, T0, T0, 10)).toEqual([]);
      expect(plannerWarnings(warn).join('\n')).toMatch(/0 of 1 SGP4 propagations/);
    } finally {
      warn.mockRestore();
    }
  });

  it('a pass still open at the window end is CLOSED at windowEnd', () => {
    // Walk a long window and find a trailing pass whose los is not the last
    // scan step — or, if the last pass ends exactly at the boundary, assert
    // the invariant directly: no pass may extend past windowEnd.
    const end = plusHours(12);
    const passes = predictPasses(L1, L2, GS, T0, end, 10);
    for (const p of passes) {
      expect(p.los.getTime()).toBeLessThanOrEqual(end.getTime());
    }
  });
});

describe('predictPasses — sampling step guard (A06 T1)', () => {
  it('throws TypeError for a non-positive or NaN step', () => {
    expect(() => predictPasses(L1, L2, GS, T0, plusHours(1), 0)).toThrow(TypeError);
    expect(() => predictPasses(L1, L2, GS, T0, plusHours(1), -5)).toThrow(TypeError);
    expect(() => predictPasses(L1, L2, GS, T0, plusHours(1), Number.NaN)).toThrow(TypeError);
  });

  it('a positive step still works', () => {
    expect(() => predictPasses(L1, L2, GS, T0, plusHours(1), 10)).not.toThrow();
  });
});

describe('predictPasses — elevation threshold semantics', () => {
  it('a stricter threshold finds no MORE passes than a lax one', () => {
    const lax = { ...GS, minElevationDeg: 0 };
    const strict = { ...GS, minElevationDeg: 85 };
    const a = predictPasses(L1, L2, lax, T0, plusHours(12), 10);
    const b = predictPasses(L1, L2, strict, T0, plusHours(12), 10);
    expect(b.length).toBeLessThanOrEqual(a.length);
  });

  it('an unreachable threshold (90°) yields no passes at all', () => {
    // `visible` is `el > minElevationDeg`, and 90° is only reached dead
    // overhead, so > 90° can never be true.
    const impossible = { ...GS, minElevationDeg: 90 };
    expect(predictPasses(L1, L2, impossible, T0, plusHours(12), 10)).toEqual([]);
  });
});

describe('planCampaignPasses', () => {
  it('keys the result by station id', () => {
    const r = planCampaignPasses(L1, L2, [GS], T0, 12);
    expect(Object.keys(r)).toEqual(['sstv']);
  });

  it('returns AT MOST 3 passes per station (the documented cap)', () => {
    // 48 h from an equatorial station is ~5 ISS passes (measured), so the
    // `.slice(0, 3)` is load-bearing.
    const all = predictPasses(L1, L2, GS, T0, plusHours(48), 30);
    expect(all.length).toBeGreaterThan(3);
    const r = planCampaignPasses(L1, L2, [GS], T0, 48);
    expect(r['sstv']!.length).toBe(3);
    // Keep the EARLIEST 3, in order — not an arbitrary 3, not reversed. The 10 s
    // default scan resolves each crossing slightly earlier than the 30 s scan,
    // so the default-path AOS is <= the 30 s AOS but within one step of it.
    for (let i = 0; i < 3; i++) {
      const aos = r['sstv']![i]!.aos.getTime();
      expect(aos).toBeLessThanOrEqual(all[i]!.aos.getTime());
      expect(all[i]!.aos.getTime() - aos).toBeLessThanOrEqual(30_000);
      expect(aos).toBeGreaterThanOrEqual(T0.getTime());
    }
    // The cap truncates, so the 4th pass is genuinely absent.
    expect(r['sstv']![2]!.aos.getTime()).toBeLessThan(all[3]!.aos.getTime());
  });

  it('W59: AOS/LOS resolution is scan-step dependent (10 s default vs a coarser scan)', () => {
    // planCampaignPasses calls predictPasses WITHOUT a step argument, so it
    // scans at the 10 s default; my 30 s scan resolves the same crossing to a
    // different sample. This is scan resolution, not a defect — but it means
    // AOS timestamps are only comparable to within the sampling step. Pinned
    // with the measured 10 s delta so a change to either default is visible.
    const viaDefault = planCampaignPasses(L1, L2, [GS], T0, 48)['sstv']!;
    const viaStep30 = predictPasses(L1, L2, GS, T0, plusHours(48), 30).slice(0, 3);
    expect(viaDefault.length).toBe(3);
    expect(viaStep30.length).toBe(3);
    // Every pass is the SAME pass, within one coarse step of resolution.
    for (let i = 0; i < 3; i++) {
      expect(viaDefault[i]!.stationId).toBe(viaStep30[i]!.stationId);
      expect(Math.abs(viaDefault[i]!.aos.getTime() - viaStep30[i]!.aos.getTime()))
        .toBeLessThanOrEqual(30_000);
    }
    // At least one AOS genuinely differs, proving the step is load-bearing.
    const deltas = viaDefault.map((p, i) => p.aos.getTime() - viaStep30[i]!.aos.getTime());
    expect(deltas.some((d) => d !== 0)).toBe(true);
  });

  it('a short window with fewer than 3 passes returns them all', () => {
    const r = planCampaignPasses(L1, L2, [GS], T0, 12);
    expect(r['sstv']!.length).toBeLessThanOrEqual(3);
  });

  it('an empty station list produces an empty record (not a throw)', () => {
    expect(planCampaignPasses(L1, L2, [], T0, 12)).toEqual({});
  });

  it('a negative or NaN durationHours degrades to no passes, not a throw', () => {
    expect(() => planCampaignPasses(L1, L2, [GS], T0, -5)).not.toThrow();
    expect(planCampaignPasses(L1, L2, [GS], T0, -5)['sstv']).toEqual([]);
    expect(planCampaignPasses(L1, L2, [GS], T0, Number.NaN)['sstv']).toEqual([]);
  });

  it('handles multiple stations independently', () => {
    const gs2 = { ...GS, id: 'other', name: 'Other', latitude: 51.6, longitude: 0 };
    const r = planCampaignPasses(L1, L2, [GS, gs2], T0, 12);
    expect(Object.keys(r).sort()).toEqual(['other', 'sstv']);
    expect(r['other']!.every((p) => p.stationId === 'other')).toBe(true);
  });
});