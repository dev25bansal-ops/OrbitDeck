import { describe, it, expect } from 'vitest';
import { OrbitPropagator } from '../../src/sim/orbitPropagator';
import {
  predictPasses,
  planCampaignPasses,
  toPlannerStation,
  type GroundStation,
} from '../../src/utils/groundPassPlanner';
import { getStation } from '../../src/data/groundStations';

// W31: pass-window math for groundPassPlanner (pure SGP4 sampling — fixed TLE,
// fixed window dates, no wall clock, fully deterministic).
//
// Strategy: instead of hand-crafting a TLE that passes over a chosen point, we
// propagate the reference ISS TLE to a fixed epoch, read the sub-satellite point,
// and DEFINE the test ground station to sit exactly under it. That guarantees a
// near-zenith pass at T0 without depending on any real station's schedule.
// Same TLE/epoch pattern as orbitPropagator.test.ts.

const TLE1 = '1 25544U 98067A   25238.50000000  .00016717  00000-0  10270-3 0  9991';
const TLE2 = '2 25544  51.6400  45.0000 0004000  90.0000 270.0000 15.50000000 12345';

const T0 = new Date('2025-08-26T13:00:00Z'); // on the 10 s sampling grid

function makeStation(id: string, name: string, lat: number, lng: number, minElevationDeg = 0): GroundStation {
  return { id, name, latitude: lat, longitude: lng, elevationM: 0, minElevationDeg };
}

// Sub-satellite point at T0 — computed once at module load from the same fixed TLE.
const prop = new OrbitPropagator(TLE1, TLE2);
const subPoint = prop.propagate(T0);
if (!subPoint) {
  throw new Error('reference TLE failed to propagate — fixture is broken');
}

const OVERHEAD = makeStation('test-overhead', 'Under the Track', subPoint.latitudeDeg, subPoint.longitudeDeg);
const ANTIPODAL = makeStation(
  'test-antipodal',
  'Opposite Side of Earth',
  -subPoint.latitudeDeg,
  (subPoint.longitudeDeg + 180) % 360,
);

const MIN = 60_000;

describe('groundPassPlanner.predictPasses (W31)', () => {
  it('finds a near-zenith pass for a station pinned under the ground track', () => {
    const passes = predictPasses(TLE1, TLE2, OVERHEAD, new Date(T0.getTime() - 30 * MIN), new Date(T0.getTime() + 30 * MIN));

    // Within +/-30 min (less than half the ~93 min orbit) the satellite is near this
    // station exactly once — no double-counting.
    expect(passes).toHaveLength(1);
    const p = passes[0];
    expect(p.stationId).toBe('test-overhead');
    expect(p.stationName).toBe('Under the Track');
    // T0 sits at the sub-satellite point: max elevation ~90 (round-tripped through toFixed(1)).
    expect(p.maxElevationDeg).toBeGreaterThan(60);
    expect(p.maxElevationDeg).toBeLessThanOrEqual(90);
    expect(p.aos.getTime()).toBeLessThan(p.los.getTime());
    // LEO pass above 0° elevation lasts a plausible 5-12 min (quantized by the 10 s step).
    expect(p.durationSeconds).toBeGreaterThanOrEqual(300);
    expect(p.durationSeconds).toBeLessThanOrEqual(720);
    // Mission-relative stamps consistent with the absolute ones.
    expect(p.aosMissionSec).toBeGreaterThanOrEqual(0);
    expect(p.losMissionSec).toBeGreaterThan(p.aosMissionSec);
    const winStart = T0.getTime() - 30 * MIN;
    expect(p.aos.getTime() - winStart).toBeCloseTo(p.aosMissionSec * 1000, 0);
    expect(p.los.getTime() - winStart).toBeCloseTo(p.losMissionSec * 1000, 0);
    // durationSeconds mirrors los - aos.
    expect(p.durationSeconds).toBeCloseTo((p.los.getTime() - p.aos.getTime()) / 1000, 6);
  });

  it('truncates a pass that is still open at windowEnd (los = windowEnd)', () => {
    // Window ends exactly at the zenith moment: the LOS crossing lies beyond the
    // horizon-scan, so the pass must be closed artificially at the window edge.
    const winStart = new Date(T0.getTime() - 30 * MIN);
    const passes = predictPasses(TLE1, TLE2, OVERHEAD, winStart, T0);

    expect(passes).toHaveLength(1);
    const p = passes[0];
    expect(p.los.getTime()).toBe(T0.getTime());
    expect(p.losMissionSec).toBeCloseTo(30 * 60, 0); // full window length
    // Only the inbound half of the pass fits before the cut.
    expect(p.durationSeconds).toBeGreaterThan(200);
    expect(p.durationSeconds).toBeLessThan(30 * 60);
    expect(p.aos.getTime()).toBeGreaterThanOrEqual(winStart.getTime());
  });

  it('returns no pass for an antipodal station (never above the horizon in-window)', () => {
    // The satellite comes near the antipodal point only around T0 +/- ~46.5 min
    // (half an orbit) — comfortably outside the +/-30 min scan window.
    const passes = predictPasses(TLE1, TLE2, ANTIPODAL, new Date(T0.getTime() - 30 * MIN), new Date(T0.getTime() + 30 * MIN));
    expect(passes).toEqual([]);
  });

  it('honours minElevationDeg: a raised mask shortens the same pass', () => {
    const wide = predictPasses(TLE1, TLE2, OVERHEAD, new Date(T0.getTime() - 30 * MIN), new Date(T0.getTime() + 30 * MIN))[0];
    const masked = makeStation('test-masked', 'Masked Station', subPoint.latitudeDeg, subPoint.longitudeDeg, 30);
    const narrow = predictPasses(TLE1, TLE2, masked, new Date(T0.getTime() - 30 * MIN), new Date(T0.getTime() + 30 * MIN));

    expect(narrow).toHaveLength(1);
    expect(narrow[0].maxElevationDeg).toBeGreaterThan(30);
    expect(narrow[0].durationSeconds).toBeLessThan(wide.durationSeconds);
    expect(narrow[0].aos.getTime()).toBeGreaterThanOrEqual(wide.aos.getTime());
    expect(narrow[0].los.getTime()).toBeLessThanOrEqual(wide.los.getTime());
  });

  it('is deterministic: two identical runs produce identical pass lists', () => {
    const a = predictPasses(TLE1, TLE2, OVERHEAD, new Date(T0.getTime() - 30 * MIN), new Date(T0.getTime() + 30 * MIN));
    const b = predictPasses(TLE1, TLE2, OVERHEAD, new Date(T0.getTime() - 30 * MIN), new Date(T0.getTime() + 30 * MIN));
    expect(b).toEqual(a);
  });

  it('A06 T1: throws TypeError for a non-positive stepSeconds', () => {
    const wStart = new Date(T0.getTime() - MIN);
    const wEnd = new Date(T0.getTime() + MIN);
    expect(() => predictPasses(TLE1, TLE2, OVERHEAD, wStart, wEnd, 0)).toThrow(TypeError);
    expect(() => predictPasses(TLE1, TLE2, OVERHEAD, wStart, wEnd, -10)).toThrow(TypeError);
    expect(() => predictPasses(TLE1, TLE2, OVERHEAD, wStart, wEnd, Number.NaN)).toThrow(TypeError);
    // Positive steps still work.
    expect(() => predictPasses(TLE1, TLE2, OVERHEAD, wStart, wEnd, 5)).not.toThrow();
  });
});

// A06 N3: data/groundStations.ts is the registry of truth; toPlannerStation
// adapts its entries to the planner-local flat shape (pure field rename).
describe('groundPassPlanner.toPlannerStation adapter (A06 N3)', () => {
  it('maps an M05a registry station to the planner shape without data drift', () => {
    const reg = getStation('istrac-blr')!;
    const p = toPlannerStation(reg);
    expect(p).toEqual({
      id: reg.id,
      name: reg.name,
      latitude: reg.latDeg,
      longitude: reg.lonDeg,
      elevationM: reg.altM,
      minElevationDeg: reg.minElevationDeg,
    });
    expect(p.latitude).toBe(12.9716);
    expect(p.longitude).toBe(77.5946);
  });
});

describe('groundPassPlanner.planCampaignPasses (W31)', () => {
  it('plans <=3 passes per station keyed by station id over the 12 h campaign', () => {
    const start = new Date(T0.getTime() - 30 * MIN);
    const result = planCampaignPasses(TLE1, TLE2, [OVERHEAD, ANTIPODAL], start, 12);

    expect(Object.keys(result).sort()).toEqual(['test-antipodal', 'test-overhead']);
    // The zenith pass inside the first hour guarantees >= 1 for the overhead station.
    expect(result['test-overhead'].length).toBeGreaterThanOrEqual(1);
    expect(result['test-overhead'].length).toBeLessThanOrEqual(3); // "next 3 passes" contract
    expect(result['test-antipodal'].length).toBeLessThanOrEqual(3);
    // Passes are chronologically ordered and inside the campaign window.
    for (const p of result['test-overhead']) {
      expect(p.aosMissionSec).toBeGreaterThanOrEqual(0);
      expect(p.losMissionSec).toBeLessThanOrEqual(12 * 3600);
    }
    for (let i = 1; i < result['test-overhead'].length; i++) {
      expect(result['test-overhead'][i].aos.getTime()).toBeGreaterThan(
        result['test-overhead'][i - 1].los.getTime(),
      );
    }
  });
});
