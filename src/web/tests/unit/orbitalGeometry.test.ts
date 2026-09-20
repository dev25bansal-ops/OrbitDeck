/**
 * orbitalGeometry — canonical look-angle math + constant pinning.
 *
 * Guards the architecture-pass dedup: the engine (via the shared module),
 * groundPassPlanner (now delegating) and passLut (independent copy, own
 * golden tests) must agree; a future edit that forks the formula again or
 * changes EARTH_RADIUS_KM breaks here, not in silently divergent consoles.
 */
import { describe, expect, it } from 'vitest';
import { EARTH_RADIUS_KM, lookAngles } from '../../src/utils/orbitalGeometry';
import { computeElevationDeg } from '../../src/utils/passLut';

describe('orbitalGeometry', () => {
  it('pins the WGS84 equatorial radius used across sim + LUT + planner', () => {
    expect(EARTH_RADIUS_KM).toBe(6378.137);
  });

  it('zenith geometry: station directly under the satellite → el 90, slant = alt', () => {
    const la = lookAngles(12.9716, 77.5946, 520, 12.9716, 77.5946, 920);
    // asin() is numerically soft near 1 (sin²+cos² is 1±1e-16), so el lands
    // within ~1e-6° of 90 — 4 decimals is the honest tolerance.
    expect(la.elevationDeg).toBeCloseTo(90, 4);
    expect(la.slantRangeKm).toBeCloseTo(520 - 0.92, 6);
  });

  it('antipodal geometry: elevation is negative (below horizon)', () => {
    const la = lookAngles(0, 0, 550, 0, 170, 0);
    expect(la.elevationDeg).toBeLessThan(0);
    expect(la.azimuthDeg).toBeGreaterThanOrEqual(0);
    expect(la.azimuthDeg).toBeLessThan(360);
  });

  it('agrees with the passLut elevation copy to 1e-9 (duplication fence)', () => {
    const cases: Array<[number, number, number, number, number, number]> = [
      [12.97, 77.59, 550, 13.72, 80.23, 26], // BLR vs SHAR
      [-33.45, -70.67, 520, -33.45, -70.67, 570], // over Santiago
      [78.22, 15.63, 524, 6.87, 79.88, 8], // Svalbard vs Colombo
      [45, 90, 500, -45, -90, 100], // far antipodal-ish
    ];
    for (const [satLat, satLng, alt, gsLat, gsLng, gsElev] of cases) {
      const shared = lookAngles(satLat, satLng, alt, gsLat, gsLng, gsElev).elevationDeg;
      const lut = computeElevationDeg(satLat, satLng, { latDeg: gsLat, lonDeg: gsLng, altM: gsElev }, alt);
      expect(Math.abs(shared - lut)).toBeLessThan(1e-9);
    }
  });
});
