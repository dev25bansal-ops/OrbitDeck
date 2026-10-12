/**
 * W59 — the fleet constellation's PER-FRAME-ORBIT MATH, extracted from
 * ConstellationFleetView.tsx.
 *
 * WHY this split exists: `ConstellationFleetView.tsx` is a 368-line React
 * component whose interesting logic — the per-model bus footprint, the orbit
 * phase quaternion that distributes members around their own orbit, and the
 * circular-orbit period fallback — all sat inside the component body with zero
 * tests. jsdom cannot drive `<OrbitalMotionRig>`'s `useFrame`, so none of it was
 * verified.
 *
 * The phase maths in particular is where a sign error hides: rotating a
 * position vector about the orbit plane's normal n by φ sends θ → θ+φ, and the
 * suite below PROVES that end-to-end rather than asserting the quaternion is
 * "some unit quaternion".
 *
 * THREE-FREE like `earthFrameMath.ts` and `satelliteModelMath.ts`: plain
 * numbers in, plain numbers out (the quaternion is a 4-tuple). That keeps the
 * module out of any static-import closure the CI preload-set gate inspects and
 * lets the tests run with no WebGL context.
 *
 * The phase quaternion used to be built with `new THREE.Quaternion()` and
 * `new THREE.Vector3()` per member per mount. It is now Rodrigues' rotation
 * formula in plain scalars — which is not just an allocation saving: a rotation
 * of φ about a UNIT axis n has the closed form
 *     q = [ n·sin(φ/2), cos(φ/2) ]
 * and the axis here IS unit by construction ((0, −cos i, sin i) has length 1
 * for every inclination), so the general `1/(|n|²)` normalisation factor
 * collapses to 1. `constellationFleetMath.test.ts` asserts the closed form
 * agrees with three's `setFromAxisAngle` to 1e-12 across inclinations and
 * phases, so the substitution is verified rather than assumed.
 */

/** Wing-arm X offset (bus centre → wing centre) in bus-local units. */
const PROXY_WING_OFFSET_X = 1.75;

/** Cell-face lift above the substrate top face (0.02 + z-fight margin). */
export const PROXY_CELLS_LIFT_Y = 0.025;

/** Radiator height above bus centre (inside the bus-scale group). */
export const PROXY_RADIATOR_HEIGHT_Y = 0.68;

/**
 * Panel-face plane tilt: −90° about X maps the authored +Z normal to +Y
 * (sun-facing when the body is attitude-level), matching the procedural
 * model's panel convention.
 */
export const PROXY_FACE_TILT: [number, number, number] = [-Math.PI / 2, 0, 0];

/** W59: the bus footprint the shared BoxGeometry(1.4, 1.3, 1.8) is scaled to.
 *  Values mirror `SatelliteModel.tsx`'s own per-busType dims EXACTLY — if the
 *  two ever disagree, a fleet proxy renders at a different size than the twin
 *  it is orbiting, which is visible the moment the two are in the same frame.
 *  A test asserts the mirror holds. */
export const PROXY_BUS_GEOMETRY_DIMS: readonly [number, number, number] = [1.4, 1.3, 1.8];

/**
 * Bus dims per registry busType → scale of the shared bus geometry. Unknown
 * busTypes fall back to the default-class footprint (scale 1,1,1).
 */
export function busScaleFor(busType: string): [number, number, number] {
  switch (busType) {
    case 'Pixxel Firefly Class':
      return [1.1 / 1.4, 1.1 / 1.3, 1.9 / 1.8];
    case 'GalaxEye OptoSAR Class':
      return [1.7 / 1.4, 1.4 / 1.3, 2.3 / 1.8];
    default:
      return [1, 1, 1];
  }
}

/** Earth radius (km) — same constant `tuning.ts` publishes for the scene globe. */
const EARTH_RADIUS_KM_LOCAL = 6371;
/** Earth standard gravitational parameter (km³/s²). */
const EARTH_MU_KM3_S2 = 398600.4418;

/**
 * W59: circular-orbit period (minutes) from altitude — the physics fallback for
 * a registry entry whose optional `orbitalPeriodMin` is absent.
 *
 * Guards that matter here: a NaN altitude (reachable from `orbitPropagator`,
 * which publishes `positionGd.height` unfchecked) would produce NaN, and every
 * `OrbitalMotionRig` fed that would write NaN into its orbit-phase accumulator
 * — so the caller receives a finite fallback instead. A semi-major axis at or
 * below zero is the same hazard via `Math.sqrt` of a negative.
 */
export function circularOrbitPeriodMin(altitudeKm: number): number {
  const alt = Number.isFinite(altitudeKm) ? altitudeKm : 0;
  const semiMajorKm = EARTH_RADIUS_KM_LOCAL + alt;
  if (!Number.isFinite(semiMajorKm) || semiMajorKm <= 0) return 0;
  const seconds =
    2 * Math.PI * Math.sqrt((semiMajorKm * semiMajorKm * semiMajorKm) / EARTH_MU_KM3_S2);
  return Number.isFinite(seconds) ? seconds / 60 : 0;
}

/**
 * W59: the plane normal of the rig's orbit path
 *     pos(θ) = (r·cosθ, r·sinθ·sin i, r·sinθ·cos i)
 * whose normal is n = (0, −cos i, sin i). Rotating position vectors about n by
 * φ sends θ → θ+φ exactly.
 *
 * Returned as a plain 3-tuple (not a THREE.Vector3) so this module stays
 * three-free.
 */
export function orbitPlaneNormal(
  inclinationDeg: number,
): [number, number, number] {
  const inc = (Number.isFinite(inclinationDeg) ? inclinationDeg : 0) * (Math.PI / 180);
  return [0, -Math.cos(inc), Math.sin(inc)];
}

/**
 * W59: the quaternion that rotates the rig's orbit path by `phaseOffsetRad`,
 * as an `[x, y, z, w]` tuple for R3F's `quaternion` prop.
 *
 * The registry defines inclination/altitude/period per model but carries NO
 * phase column (and the TLE mean anomalies sit within ~10° of each other, so
 * they would stack the fleet on top of itself). Phases are therefore DERIVED
 * deterministically from the registry index — no `Math.random`, no `Date.now`,
 * replay-safe.
 */
export function orbitPhaseQuaternion(
  inclinationDeg: number,
  phaseOffsetRad: number,
): [number, number, number, number] {
  const n = orbitPlaneNormal(inclinationDeg);
  const phase = Number.isFinite(phaseOffsetRad) ? phaseOffsetRad : 0;
  // Rodrigues in closed form (see the header): the axis is already unit, so
  // half = (n.x·sin(φ/2), n.y·sin(φ/2), n.z·sin(φ/2), cos(φ/2)).
  const s = Math.sin(phase / 2);
  return [n[0] * s, n[1] * s, n[2] * s, Math.cos(phase / 2)];
}

/**
 * W59: the evenly-spread phase offsets for `n` members — member i at
 * `i·2π/n` radians. `n <= 0` yields an empty list rather than a division by
 * zero (the old inline `(i * 2π) / Math.max(1, n)` masked it with a clamp that
 * still produced a bogus phase for n = 0 if any caller ever indexed the
 * result).
 */
export function evenPhaseOffsets(count: number): number[] {
  const n = Math.floor(Number.isFinite(count) ? count : 0);
  if (n <= 0) return [];
  return Array.from({ length: n }, (_, i) => (i * Math.PI * 2) / n);
}

/**
 * W59: the clamped fleet size — registry order, `Math.min(count, registryLen)`
 * and never negative. Extracted so the clamp is testable: the component
 * applies it to `SPACECRAFT_MODELS.length`, which is not a constant the test
 * suite can assume.
 */
export function fleetMemberCount(count: number, registryLength: number): number {
  if (!Number.isFinite(count)) return 0;
  if (!Number.isFinite(registryLength) || registryLength <= 0) return 0;
  return Math.floor(Math.max(0, Math.min(count, registryLength)));
}

/** Re-exported so callers need not import tuning.ts just for the offset. */
export { PROXY_WING_OFFSET_X };