/**
 * orbitalGeometry — shared spherical-Earth look-angle math.
 *
 * The azimuth/elevation/slant-range law-of-cosines was written THREE times
 * (physicsEngine.computeLookAngles, utils/groundPassPlanner.computeElevation,
 * utils/passLut.computeElevationDeg — the latter two comments even admitted
 * the copy). This module is now the canonical implementation.
 *
 *   - The ENGINE (physicsEngine.computeLookAngles) and the PLANNER
 *     (groundPassPlanner.computeElevation) DELEGATE to lookAngles, so they
 *     agree bit-for-bit BY CONSTRUCTION — no test can fork them.
 *
 *   - passLut keeps an INDEPENDENT copy (its own golden tests pin exact
 *     outputs). Two 1e-9 fences stop that copy drifting from the canonical
 *     math:
 *       · elevation: src/web/tests/unit/orbitalGeometry.test.ts
 *       · azimuth:   this file (src/utils/orbitalGeometry.test.ts) — the
 *         sub/anti-sub-point knife-edge is excluded: the azimuth there is
 *         ill-conditioned in the INPUT by ~1e-16° (one ULP of dLng flips
 *         the look vector's east-west sign) in BOTH formulas, so no
 *         finite-tolerance equality is meaningful there.
 *
 * `orbitalGeometry.test.ts` (this folder) cross-checks the canonical azimuth
 * against passLut's independent copy within 1e-9, and pins the geometric
 * invariants (overhead, antipode, station-altitude, wrap) directly.
 */

/** WGS84 EQUATORIAL radius in km (6378.137; the mean radius is 6371.0). */
export const EARTH_RADIUS_KM = 6378.137;

export interface LookAngles {
  /** Clockwise from true north, degrees [0, 360). */
  azimuthDeg: number;
  /** Station-local elevation of the satellite, degrees. */
  elevationDeg: number;
  /** Station→satellite distance, km. */
  slantRangeKm: number;
}

/**
 * Azimuth / elevation / slant range from a ground station to a satellite
 * (spherical Earth, per Vallado). RAW (unrounded) outputs — callers that
 * persist these into telemetry state apply their own display rounding.
 */
export function lookAngles(
  satLatDeg: number,
  satLngDeg: number,
  satAltKm: number,
  gsLatDeg: number,
  gsLngDeg: number,
  gsElevM: number,
): LookAngles {
  const R = EARTH_RADIUS_KM;
  const toRad = Math.PI / 180;
  const satLat = satLatDeg * toRad;
  const satLng = satLngDeg * toRad;
  const gsLat = gsLatDeg * toRad;
  const gsLng = gsLngDeg * toRad;
  const dLng = satLng - gsLng;
  const cosCentral = Math.sin(gsLat) * Math.sin(satLat) + Math.cos(gsLat) * Math.cos(satLat) * Math.cos(dLng);
  const central = Math.acos(Math.max(-1, Math.min(1, cosCentral)));
  const satR = R + satAltKm;
  const gsR = R + gsElevM / 1000;
  const slant = Math.sqrt(satR * satR + gsR * gsR - 2 * satR * gsR * Math.cos(central));
  // Elevation
  const sinEl = (satR * Math.cos(central) - gsR) / Math.max(1e-6, slant);
  const elevRad = Math.asin(Math.max(-1, Math.min(1, sinEl)));
  const elevationDeg = elevRad * 180 / Math.PI;
  // Azimuth
  const y = Math.sin(dLng) * Math.cos(satLat);
  const x = Math.cos(gsLat) * Math.sin(satLat) - Math.sin(gsLat) * Math.cos(satLat) * Math.cos(dLng);
  let az = Math.atan2(y, x) * 180 / Math.PI;
  az = (az + 360) % 360;
  return { azimuthDeg: az, elevationDeg, slantRangeKm: slant };
}
