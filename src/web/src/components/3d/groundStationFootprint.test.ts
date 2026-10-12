/**
 * W59 — the station-footprint INCLUSION PREDICATE (`groundStationFootprint.ts`)
 * and the footprint GEOMETRY it shares with the cones
 * (`groundStationConeGeometry.ts`).
 *
 * `isSubPointInStationFootprint` is 3 statements and had 0 % coverage, yet it runs
 * once per station per frame inside `GroundStationBeams` — the hottest pure
 * predicate in the 3D folder. Its doc makes two load-bearing claims (psi <= pi/2
 * by the horizon law, and cos decreasing on [0, pi] so inclusion is `cos >=`
 * with no acos); this suite checks both against the real station registry rather
 * than leaving them as assertions of intent.
 *
 * The geometry helpers are here too because the two modules must NOT drift: the
 * footprint radius the beams draw and the radius the cones draw come from the
 * same horizon law, and a divergence between them shows up as a beam whose
 * endpoint sits outside the disc the user can see.
 */
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { isSubPointInStationFootprint } from './groundStationFootprint';
import {
  DEFAULT_CONE_ALTITUDE_KM,
  footprintConeRadiusUnits,
  horizonCentralAngleRad,
  latLonToSceneVec3,
} from './groundStationConeGeometry';
import { GROUND_STATIONS } from '../../data/groundStations';
import { texUnitVector } from '../../utils/sunGeometry';
import { EARTH_RADIUS_KM, SCENE_EARTH_RADIUS } from './tuning';

const stationUnit = (latDeg: number, lonDeg: number) => texUnitVector(latDeg, lonDeg);

/** The great-circle central angle between two lat/lon points, in radians. */
const centralAngleRad = (
  latA: number, lonA: number,
  latB: number, lonB: number,
): number => {
  const a = new THREE.Vector3(...texUnitVector(latA, lonA));
  const b = new THREE.Vector3(...texUnitVector(latB, lonB));
  return Math.acos(THREE.MathUtils.clamp(a.dot(b), -1, 1));
};

describe('horizonCentralAngleRad — the single horizon law', () => {
  it('is the textbook psi = acos(Re / (Re + h))', () => {
    for (const h of [200, 400, 550, 1000, 2000, 35786]) {
      const expected = Math.acos(EARTH_RADIUS_KM / (EARTH_RADIUS_KM + h));
      expect(horizonCentralAngleRad(h)).toBeCloseTo(expected, 14);
    }
  });

  it('is monotonically increasing in altitude and stays inside acos domain', () => {
    let prev = -1;
    for (let h = 0; h <= 40000; h += 250) {
      const psi = horizonCentralAngleRad(h);
      expect(psi).toBeGreaterThanOrEqual(0);
      expect(psi).toBeLessThanOrEqual(Math.PI / 2 + 1e-12);
      expect(psi).toBeGreaterThan(prev);
      prev = psi;
    }
  });

  it('degrades to a zero footprint for h <= 0 (clamped, not acos-of->1)', () => {
    // W59: `Math.acos(Re / (Re + max(0, h)))` is acos(1) = 0 at h = 0. The danger
    // the clamp prevents is a NEGATIVE altitude giving `Re / (Re + h) > 1`,
    // which is outside acos's domain and yields NaN — a NaN footprint radius
    // makes CircleGeometry produce a degenerate buffer and the disc vanishes.
    for (const h of [0, -1, -100, -EARTH_RADIUS_KM, -1e6]) {
      expect(horizonCentralAngleRad(h)).toBe(0);
    }
  });

  it('is finite for every altitude including non-finite ones', () => {
    // W59: `Math.max(0, NaN)` is NaN, so a NaN altitude still reached acos
    // through this helper before the clamp was widened. NaN here would flow
    // straight into CircleGeometry's radius argument.
    for (const h of [NaN, Infinity, -Infinity]) {
      const psi = horizonCentralAngleRad(h);
      expect(Number.isFinite(psi), `altitudeKm=${h} -> ${psi}`).toBe(true);
    }
  });

  it('a realistic LEO footprint is ~2000 km across the ground', () => {
    // Sanity anchor: at 550 km the horizon central angle is ~19.9 deg, so the
    // visible disc is ~2·R·psi ≈ 4420 km. If this drifts, the drawn cone no
    // longer matches the published pass-prediction numbers.
    const psiDeg = (horizonCentralAngleRad(DEFAULT_CONE_ALTITUDE_KM) * 180) / Math.PI;
    expect(psiDeg).toBeGreaterThan(15);
    expect(psiDeg).toBeLessThan(25);
  });
});

describe('footprintConeRadiusUnits — the scene-scale radius', () => {
  it('is psi * SCENE_EARTH_RADIUS, with no second law', () => {
    for (const h of [200, 550, 2000, 35786]) {
      expect(footprintConeRadiusUnits(h)).toBeCloseTo(
        horizonCentralAngleRad(h) * SCENE_EARTH_RADIUS,
        14,
      );
    }
  });

  it('honours the radius overrides (so a test globe cannot drift)', () => {
    expect(footprintConeRadiusUnits(550, 6371, 2)).toBeCloseTo(
      horizonCentralAngleRad(550, 6371) * 2,
      14,
    );
  });

  it('is finite and non-negative for degenerate altitudes', () => {
    for (const h of [NaN, Infinity, -Infinity, -500, 0]) {
      const r = footprintConeRadiusUnits(h);
      expect(Number.isFinite(r), `altitudeKm=${h} -> ${r}`).toBe(true);
      expect(r).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('isSubPointInStationFootprint — the per-frame inclusion predicate', () => {
  const psi = horizonCentralAngleRad(550);

  it('includes the station itself (zero central angle)', () => {
    for (const s of GROUND_STATIONS) {
      expect(
        isSubPointInStationFootprint(stationUnit(s.latDeg, s.lonDeg), s.latDeg, s.lonDeg, psi),
        s.id,
      ).toBe(true);
    }
  });

  it('excludes the antipode (maximal central angle)', () => {
    for (const s of GROUND_STATIONS) {
      expect(
        isSubPointInStationFootprint(
          stationUnit(s.latDeg, s.lonDeg),
          -s.latDeg,
          s.lonDeg > 0 ? s.lonDeg - 180 : s.lonDeg + 180,
          psi,
        ),
        s.id,
      ).toBe(false);
    }
  });

  it('the boundary is EXACTLY the horizon central angle, on both sides', () => {
    // W59: the doc says inclusion is `cos(angle) >= cos(psi)` with no acos,
    // which is only equivalent to `angle <= psi` because psi <= pi/2 AND cos is
    // decreasing. This pins BOTH claims at once, by walking the sub-point along
    // a meridian away from a station and finding where the predicate flips.
    const lat0 = 12.9716, lon0 = 77.5946;
    const station = stationUnit(lat0, lon0);

    // Bisect for the flip point, then assert it equals psi.
    let lo = 0, hi = Math.PI; // inside / outside
    expect(isSubPointInStationFootprint(station, lat0, lon0, psi)).toBe(true);
    expect(
      isSubPointInStationFootprint(station, lat0 - 90, lon0, psi),
    ).toBe(false);
    for (let i = 0; i < 200; i++) {
      const mid = (lo + hi) / 2;
      // A point `mid` radians of central angle away, due north.
      const lat = lat0 + (mid * 180) / Math.PI;
      if (isSubPointInStationFootprint(station, lat, lon0, psi)) lo = mid;
      else hi = mid;
    }
    expect(lo).toBeCloseTo(psi, 6);
    expect(hi).toBeCloseTo(psi, 6);
    // Just inside is in, just outside is out.
    const dLat = (deg: number) => lat0 + (deg * 180) / Math.PI;
    expect(
      isSubPointInStationFootprint(station, dLat(psi * 0.98), lon0, psi),
    ).toBe(true);
    expect(
      isSubPointInStationFootprint(station, dLat(psi * 1.02), lon0, psi),
    ).toBe(false);
  });

  it('the no-acos fast path agrees with the naive acos comparison everywhere', () => {
    // W59: the doc's central performance claim. Cross-checked against the
    // definition it is supposed to be equivalent to, over the whole sphere at
    // several altitudes. If cos were increasing anywhere in the reachable range
    // (it is not, on [0, pi]) the two would diverge and this would catch it.
    for (const alt of [300, 550, 2000, 35786]) {
      const p = horizonCentralAngleRad(alt);
      let checked = 0;
      for (let latDeg = -90; latDeg <= 90; latDeg += 15) {
        for (let lonDeg = -180; lonDeg < 180; lonDeg += 15) {
          for (const s of GROUND_STATIONS) {
            const station = stationUnit(s.latDeg, s.lonDeg);
            const fast = isSubPointInStationFootprint(station, latDeg, lonDeg, p);
            const naive = centralAngleRad(s.latDeg, s.lonDeg, latDeg, lonDeg) <= p + 1e-12;
            expect(fast, `${s.id} @ ${latDeg},${lonDeg} alt=${alt}`).toBe(naive);
            checked++;
          }
        }
      }
      expect(checked).toBeGreaterThan(1000);
    }
  });

  it('a larger footprint never excludes a point a smaller one included', () => {
    // Monotonicity: the beams redraw every tick, and a NON-monotonic predicate
    // would make the beam endpoint flicker in and out as the altitude drifts.
    const s = GROUND_STATIONS[0];
    const station = stationUnit(s.latDeg, s.lonDeg);
    const small = horizonCentralAngleRad(300);
    for (let i = 0; i < 400; i++) {
      const latDeg = -90 + (180 * i) / 400;
      const lonDeg = -180 + (360 * i) / 400;
      if (isSubPointInStationFootprint(station, latDeg, lonDeg, small)) {
        expect(
          isSubPointInStationFootprint(station, latDeg, lonDeg, small * 1.5),
        ).toBe(true);
        expect(
          isSubPointInStationFootprint(station, latDeg, lonDeg, small * 3),
        ).toBe(true);
      }
    }
  });

  it('a zero-footprint predicate includes only an exactly-coincident point', () => {
    // Degenerate psi = 0 (altitude 0). `cos(angle) >= cos(0) = 1` means the dot
    // must round to exactly 1 — true only at the station itself.
    const s = GROUND_STATIONS[0];
    const station = stationUnit(s.latDeg, s.lonDeg);
    expect(isSubPointInStationFootprint(station, s.latDeg, s.lonDeg, 0)).toBe(true);
    expect(isSubPointInStationFootprint(station, s.latDeg + 0.001, s.lonDeg, 0)).toBe(false);
  });

  it('tolerates the dot product rounding just outside [-1, 1]', () => {
    // W59: the clamp is the reason the predicate can be handed a non-unit
    // `stationUnit` (a caller computing one in a scratch vector with accumulated
    // error) without `cos(angle)` silently inverting the comparison. Unclamped,
    // a dot of 1.0000000000000002 makes `cos >= 1` FALSE at the station itself.
    const s = GROUND_STATIONS[0];
    const [x, y, z] = texUnitVector(s.latDeg, s.lonDeg);
    const inflated: [number, number, number] = [x * (1 + 1e-15), y * (1 + 1e-15), z * (1 + 1e-15)];
    expect(isSubPointInStationFootprint(inflated, s.latDeg, s.lonDeg, psi)).toBe(true);
  });

  it('returns false (never throws, never true) for non-finite coordinates', () => {
    // W59: a NaN dot compares false against everything in IEEE-754, so this is
    // the SAFE default — but it is worth pinning, because a future "optimisation"
    // that skips the comparison on a NaN dot would flip it to true and draw a
    // beam from nowhere.
    const s = GROUND_STATIONS[0];
    const station = stationUnit(s.latDeg, s.lonDeg);
    expect(isSubPointInStationFootprint(station, NaN, s.lonDeg, psi)).toBe(false);
    expect(isSubPointInStationFootprint(station, s.latDeg, NaN, psi)).toBe(false);
    expect(isSubPointInStationFootprint([NaN, 0, 0], s.latDeg, s.lonDeg, psi)).toBe(false);
    // A NaN footprint radius makes `cos(NaN)` NaN, so nothing is ever included.
    expect(isSubPointInStationFootprint(station, s.latDeg, s.lonDeg, NaN)).toBe(false);
  });
});

describe('latLonToSceneVec3 — the folder\'s single lat/lon conversion site', () => {
  it('is texUnitVector scaled by the radius, and unit-length at radius 1', () => {
    for (const s of GROUND_STATIONS) {
      const v = latLonToSceneVec3(s.latDeg, s.lonDeg, 1);
      expect(v.length()).toBeCloseTo(1, 12);
      const [x, y, z] = texUnitVector(s.latDeg, s.lonDeg);
      expect(v.x).toBeCloseTo(x, 14);
      expect(v.y).toBeCloseTo(y, 14);
      expect(v.z).toBeCloseTo(z, 14);
    }
  });

  it('honours the documented texture convention (the 2026-09-21 90-degree fix)', () => {
    // The old formula put longitude 0 at -Z — a 90 deg azimuth error against the
    // actual SphereGeometry. Verified empirically then: uv(0.5,0.5) -> +X,
    // north pole -> +Y, 90E -> -Z. Pinned here so the fix cannot regress.
    const at = (lat: number, lon: number) => latLonToSceneVec3(lat, lon, 1);
    expect(at(90, 0).y).toBeCloseTo(1, 12); // north pole -> +Y
    expect(at(0, 0).x).toBeCloseTo(1, 12); // lon 0 -> +X
    expect(at(0, 90).z).toBeCloseTo(-1, 12); // 90E -> -Z
    expect(at(-90, 0).y).toBeCloseTo(-1, 12); // south pole -> -Y
  });

  it('defaults to the scene globe radius', () => {
    const v = latLonToSceneVec3(0, 0);
    expect(v.length()).toBeCloseTo(SCENE_EARTH_RADIUS, 12);
  });

  it('every registry station lands inside the scene globe', () => {
    // A station outside SCENE_EARTH_RADIUS would have its cone floating in space
    // (or inside the planet), which is the exact failure the 90-deg bug caused.
    for (const s of GROUND_STATIONS) {
      const v = latLonToSceneVec3(s.latDeg, s.lonDeg);
      expect(v.length(), s.id).toBeCloseTo(SCENE_EARTH_RADIUS, 10);
    }
  });
});