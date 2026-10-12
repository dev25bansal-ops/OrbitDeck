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