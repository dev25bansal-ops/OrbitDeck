/**
 * W59 — ground-station footprint GEOMETRY, extracted from GroundStationCones.tsx.
 *
 * WHY this split exists: `GroundStationCones.tsx` is a React component module, and
 * oxlint's `react(only-export-components)` rule (Vite Fast Refresh) fires on every
 * non-component export a component module carries. Three PURE functions — the horizon
 * law, the footprint radius and the folder's single lat/lon → scene-vector conversion
 * site — were exported from it, so the rule reported three warnings and, worse, Fast
 * Refresh could not hot-reload the component cleanly.
 *
 * They are moved here VERBATIM, into a `.ts` module with no React import at all. The
 * split direction is deliberate: helpers leave the component module, they do not
 * collapse into it. Nothing about the maths was rewritten — see the moved doc comments
 * for the convention and honesty contracts they carry.
 *
 * All existing importers (GroundStationBeams.tsx, the tests) keep working: the component
 * module re-exports each symbol below.
 */
import * as THREE from 'three';
import { EARTH_RADIUS_KM, SCENE_EARTH_RADIUS } from './tuning';
import { texUnitVector } from '../../utils/sunGeometry';

/** Documented fallback altitude (km) when the twin state has no altitude. */
export const DEFAULT_CONE_ALTITUDE_KM = 550;

/**
 * Pure: Earth central angle (radians) of the horizon for a circular orbit at
 * `altitudeKm`: psi = acos(Re / (Re + h)). Clamped so h <= 0 degrades to
 * psi = 0 (no footprint). Same horizon law as groundWallMath.ts
 * footprintCentralAngleDeg, expressed in radians.
 *
 * W59: the clamp now covers NON-FINITE altitudes too. `Math.max(0, NaN)` is
 * NaN — it does NOT return 0 — so before this the helper's own documented
 * contract ("clamped so h <= 0 degrades to psi = 0") held only for finite input,
 * and a NaN altitude returned NaN all the way into `CircleGeometry(radius)`,
 * where it makes the disc's vertex buffer degenerate and the footprint vanishes.
 * Both current callers (GroundStationCones, GroundStationBeams) happen to filter
 * NaN themselves, but this helper is the folder's single horizon law: a new
 * caller that trusts the documented clamp would inherit the NaN. That is not
 * hypothetical — `src/sim/orbitPropagator.ts` publishes satellite.js's
 * `positionGd.height` with no finite check, and satellite.js returns NaN for a
 * malformed TLE. Keep the guarantee in the one place that owns the law.
 */
export function horizonCentralAngleRad(
  altitudeKm: number,
  earthRadiusKm: number = EARTH_RADIUS_KM,
): number {
  // W59: `Number.isFinite` first, THEN clamp — `Math.max(0, NaN) === NaN`.
  const h = Number.isFinite(altitudeKm) ? Math.max(0, altitudeKm) : 0;
  const r = earthRadiusKm + h;
  // ...and the same for the radius: a zero or negative earthRadiusKm would put
  // `Re / r` outside acos's [-1, 1] domain (NaN) rather than saturating.
  if (!Number.isFinite(r) || r <= 0) return 0;
  return Math.acos(Math.max(-1, Math.min(1, earthRadiusKm / r)));
}

/**
 * Earth central angle (radians) at which a satellite at `altitudeKm` passes at
 * exactly `minElevationDeg` above the station horizon — the visibility
 * footprint for that station at that altitude.
 *
 * Closed form, from the same spherical geometry `orbitalGeometry.lookAngles`
 * evaluates forward (src/utils/orbitalGeometry.ts:70):
 *
 *     sinEl = (rs·cos(psi) − Re) / rho,   rho² = rs² + Re² − 2·rs·Re·cos(psi)
 *
 * Setting sinEl = sin(minEl), isolating (rs·cos(psi) − Re) = sinEl·rho and
 * squaring gives a quadratic in cos(psi):
 *
 *     a·cos²(psi) + b·cos(psi) + c = 0 with
 *       a = rs²,  b = −2·rs·Re·cos²El,  c = Re²·cos²El − rs²·sin²El
 *
 * discriminant Δ = b² − 4ac. Squaring admits a second, spurious root at the
 * same |sinEl| on the far side of the planet (negative elevation); the
 * physical footprint is the LARGER root, psi = acos((−b + √Δ) / 2a), which
 * additionally satisfies the unsquared sign condition rs·cos(psi) − Re ≥ 0.
 * The root is clamped, and any degenerate input (non-finite altitude or
 * radius, Δ < 0 — a min elevation the altitude can never reach) yields an
 * empty (zero-angle) footprint rather than NaN. At minEl = 0 the formula
 * reduces to the folder's horizon law `acos(Re / rs)`
 * (`horizonCentralAngleRad` above), which is used directly at elevation 0.
 */
export function minElevationCentralAngleRad(
  altitudeKm: number,
  minElevationDeg: number,
  earthRadiusKm: number = EARTH_RADIUS_KM,
): number {
  const h = Number.isFinite(altitudeKm) ? Math.max(0, altitudeKm) : 0;
  const rs = earthRadiusKm + h;
  if (!Number.isFinite(rs) || rs <= 0 || !Number.isFinite(earthRadiusKm) || earthRadiusKm <= 0) {
    return 0;
  }
  const elDeg = Number.isFinite(minElevationDeg)
    ? Math.min(90, Math.max(0, minElevationDeg))
    : 0;
  if (elDeg <= 0) return horizonCentralAngleRad(h, earthRadiusKm);
  if (elDeg >= 90) return 0;
  const el = (elDeg * Math.PI) / 180;
  const sinEl = Math.sin(el);
  const cosEl = Math.cos(el);
  const a = rs * rs;
  const b = -2 * earthRadiusKm * rs * cosEl * cosEl;
  const c = earthRadiusKm * earthRadiusKm * cosEl * cosEl - rs * rs * sinEl * sinEl;
  const disc = b * b - 4 * a * c;
  if (!Number.isFinite(disc) || disc < 0 || a === 0) return 0;
  // Larger root: the smaller one satisfies |sinEl| at a negative elevation
  // (the spurious far-side solution introduced by squaring) — see header doc.
  const root = (-b + Math.sqrt(disc)) / (2 * a);
  if (!Number.isFinite(root)) return 0;
  return Math.acos(Math.max(-1, Math.min(1, root)));
}

/**
 * Pure: footprint radius in SCENE units for the given altitude. The scene
 * globe has radius SCENE_EARTH_RADIUS (tuning.ts), so an angular footprint of
 * psi radians maps to an arc/chord disc of psi * SCENE_EARTH_RADIUS units.
 */
export function footprintConeRadiusUnits(
  altitudeKm: number,
  earthRadiusKm: number = EARTH_RADIUS_KM,
  sceneEarthRadius: number = SCENE_EARTH_RADIUS,
): number {
  const psi = horizonCentralAngleRad(altitudeKm, earthRadiusKm);
  // W59: same class of guard one level up — a non-finite scene radius must not
  // turn the disc radius into NaN after the horizon law has been made safe.
  const scale = Number.isFinite(sceneEarthRadius) ? Math.max(0, sceneEarthRadius) : 0;
  return psi * scale;
}

/**
 * Lat/lon (degrees) -> scene position, using the three.js SphereGeometry
 * equirectangular convention the Earth mesh is textured with.
 *
 * CONVENTION FIX (2026-09-21 "make it real" pass): the previous formula
 * (x = r·sinφ·sin(λ+180), z = r·sinφ·cos(λ+180)) put longitude 0 at −Z —
 * a 90° azimuth error against the actual geometry. Verified empirically
 * by sampling SphereGeometry vertices: uv(0.5,0.5) → (+X), north pole →
 * +Y, 90°E → −Z. The canonical mapping now lives in utils/sunGeometry
 * (texUnitVector, unit length) and this helper is just the radius scale.
 * Every 3D lat/lon consumer must go through this one helper — no second
 * conversion site is allowed in the 3d folder.
 */
export function latLonToSceneVec3(
  latDeg: number,
  lonDeg: number,
  radius: number = SCENE_EARTH_RADIUS,
): THREE.Vector3 {
  const [x, y, z] = texUnitVector(latDeg, lonDeg);
  return new THREE.Vector3(x * radius, y * radius, z * radius);
}