import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import {
  horizonCentralAngleRad,
  footprintConeRadiusUnits,
  latLonToSceneVec3,
  DEFAULT_CONE_ALTITUDE_KM,
} from '../../src/components/3d/groundStationConeGeometry';
import { GROUND_STATIONS } from '../../src/data/groundStations';
import { EARTH_RADIUS_KM, SCENE_EARTH_RADIUS } from '../../src/components/3d/tuning';

/**
 * C05 — unit tests for the ground-station footprint-cone pure math.
 *
 * The component itself is a thin R3F wrapper; everything testable lives in
 * the exported pure helpers:
 *  - horizonCentralAngleRad: psi = acos(Re / (Re + h)) horizon law
 *  - footprintConeRadiusUnits: psi -> scene-unit disc radius
 *  - latLonToSceneVec3: the single lat/lon -> scene position conversion,
 *    asserted against THREE.Spherical (the convention three.js SphereGeometry
 *    uses to texture the Earth mesh) and against real registry stations.
 */

const DEG = Math.PI / 180;

describe('horizonCentralAngleRad — psi = acos(Re/(Re+h))', () => {
  it('matches the closed-form horizon law at 550 km LEO (~23.0 deg)', () => {
    const psi = horizonCentralAngleRad(550);
    // acos(6371/6921) = 22.998... deg — the same value groundWallMath quotes.
    expect(psi / DEG).toBeCloseTo(22.998, 2);
  });

  it('is monotonically increasing with altitude', () => {
    expect(horizonCentralAngleRad(400)).toBeLessThan(horizonCentralAngleRad(550));
    expect(horizonCentralAngleRad(550)).toBeLessThan(horizonCentralAngleRad(1200));
  });

  it('degrades to zero footprint at or below the surface', () => {
    expect(horizonCentralAngleRad(0)).toBe(0);
    expect(horizonCentralAngleRad(-50)).toBe(0);
  });

  it('approaches 90 deg as altitude grows without bound', () => {
    expect(horizonCentralAngleRad(1e9) / DEG).toBeGreaterThan(89.9);
  });
});

describe('footprintConeRadiusUnits — psi -> scene units', () => {
  it('scales the central angle by the scene globe radius', () => {
    const psi = horizonCentralAngleRad(550);
    expect(footprintConeRadiusUnits(550)).toBeCloseTo(psi * SCENE_EARTH_RADIUS, 9);
  });

  it('uses the documented 550 km default constant', () => {
    expect(DEFAULT_CONE_ALTITUDE_KM).toBe(550);
    // 550 km -> ~14.5 scene units on the 36-unit globe.
    expect(footprintConeRadiusUnits(DEFAULT_CONE_ALTITUDE_KM)).toBeGreaterThan(14);
    expect(footprintConeRadiusUnits(DEFAULT_CONE_ALTITUDE_KM)).toBeLessThan(15);
  });

  it('respects custom Earth/scene radii (dependency injection)', () => {
    // 1:1 km-to-unit globe: 550 km footprint arc = 22.998 units.
    expect(footprintConeRadiusUnits(550, 6371, 6371)).toBeCloseTo(
      horizonCentralAngleRad(550) * 6371,
      9,
    );
  });
});

describe('latLonToSceneVec3 — matches the three.js spherical convention', () => {
  it('equals THREE.Spherical.setFromVector3 round-trip for arbitrary points', () => {
    const samples: Array<[number, number]> = [
      [12.9716, 77.5946], // ISTRAC Bengaluru
      [78.2232, 15.6267], // Svalbard
      [-33.4489, -70.6693], // Santiago
      [0, 0],
      [45, 180],
      [-60, -120],
      [89, 179.9],
    ];
    for (const [lat, lon] of samples) {
      const v = latLonToSceneVec3(lat, lon);
      const sph = new THREE.Spherical().setFromVector3(v);
      // phi = colatitude, theta = azimuth — exactly the convention the
      // component documents (and the one SphereGeometry's UV mapping uses).
      // Spherical.setFromVector3 derives theta via atan2, so its range is
      // (-pi, pi]; compare modulo 2π (the 3D point is identical either way).
      expect(sph.phi).toBeCloseTo((90 - lat) * DEG, 9);
      // EMPIRICALLY VERIFIED convention (node sample of SphereGeometry:
      // uv(0.5,0.5) → +X, north → +Y): Spherical theta = lon + 90°.
      // The old (lon + 180) expectation pinned the 90°-off helper bug.
      const dTheta = Math.abs(sph.theta - (lon + 90) * DEG) % (2 * Math.PI);
      expect(Math.min(dTheta, 2 * Math.PI - dTheta)).toBeCloseTo(0, 9);
    }
  });

  it('places every registry station on the sphere surface within epsilon', () => {
    for (const station of GROUND_STATIONS) {
      const v = latLonToSceneVec3(station.latDeg, station.lonDeg);
      expect(v.length()).toBeCloseTo(SCENE_EARTH_RADIUS, 6);
    }
  });

  it('maps a known station (ISTRAC Bengaluru) to its expected scene position', () => {
    const blr = GROUND_STATIONS.find((s) => s.id === 'istrac-blr')!;
    const v = latLonToSceneVec3(blr.latDeg, blr.lonDeg);
    const expected = new THREE.Vector3().setFromSphericalCoords(
      SCENE_EARTH_RADIUS,
      (90 - blr.latDeg) * DEG,
      (blr.lonDeg + 90) * DEG, // verified convention (see above)
    );
    expect(v.distanceTo(expected)).toBeLessThan(1e-9);
  });

  it('keeps antipodal longitudes distinct (no wrap collapse)', () => {
    const a = latLonToSceneVec3(0, 0);
    const b = latLonToSceneVec3(0, 180);
    expect(a.distanceTo(b)).toBeCloseTo(2 * SCENE_EARTH_RADIUS, 6);
  });

  it('supports custom radii (surface lift) without changing direction', () => {
    const base = latLonToSceneVec3(35.4267, -116.89); // Goldstone
    const lifted = latLonToSceneVec3(35.4267, -116.89, SCENE_EARTH_RADIUS * 1.002);
    expect(lifted.length()).toBeCloseTo(SCENE_EARTH_RADIUS * 1.002, 6);
    // Same direction: normalized vectors coincide.
    expect(lifted.normalize().dot(base.clone().normalize())).toBeCloseTo(1, 9);
  });
});

describe('registry + scene constants coherence', () => {
  it('the registry is non-empty and every station has finite coords', () => {
    expect(GROUND_STATIONS.length).toBeGreaterThan(0);
    for (const s of GROUND_STATIONS) {
      expect(Number.isFinite(s.latDeg)).toBe(true);
      expect(Number.isFinite(s.lonDeg)).toBe(true);
      expect(Math.abs(s.latDeg)).toBeLessThanOrEqual(90);
      expect(Math.abs(s.lonDeg)).toBeLessThanOrEqual(180);
    }
  });

  it('scene globe radius is smaller than the real Earth radius (km->unit compression)', () => {
    expect(SCENE_EARTH_RADIUS).toBeLessThan(EARTH_RADIUS_KM);
  });
});
