/**
 * W59 — PURE sun-direction math for the guidance arrows, extracted from
 * GuidanceVectors.tsx.
 *
 * WHY this split exists: both helpers below are exported from a React component module,
 * so oxlint's `react(only-export-components)` rule (Vite Fast Refresh) reported them and
 * blocked clean hot-reload of the component. They are pure coordinate transforms over
 * three.js math — they have no React or R3F dependency whatsoever — so they now live in
 * this `.ts` sibling. The code moved VERBATIM (see the D-32 comments, which document the
 * Euler-inverse convention and the shared-sunGeometry source); only the home changed.
 *
 * The component re-exports both symbols, so `GuidanceVectorsSun.test.ts` and any future
 * importer keep their existing import path.
 */
import * as THREE from 'three';
import { texUnitVector, solarDeclinationDeg, subsolarLongitudeDeg } from '../../utils/sunGeometry';

/**
 * Transform a WORLD-space sun direction into the LOCAL frame of the
 * guidance arrows (children of the attitude group). `attitudeEuler` must
 * be the model's own Euler — `Euler(pitch, yaw, roll, 'XYZ')`, the exact
 * convention SatelliteModel / SatelliteModelGLTF write to the group — and
 * the result is that Euler's true quaternion inverse applied to the sun
 * vector. When the parent group re-applies the attitude rotation the arrow
 * lands on the world sun direction exactly, for any angle combination.
 */
export function sunArrowWorldToLocal(
  sunWorldDir: Readonly<THREE.Vector3>,
  attitudeEuler: THREE.Euler,
  scratchQuat: THREE.Quaternion,
  out: THREE.Vector3
): THREE.Vector3 {
  scratchQuat.setFromEuler(attitudeEuler).invert();
  return out.copy(sunWorldDir).applyQuaternion(scratchQuat).normalize();
}

/**
 * W59: the velocity arrow's length scale, from the live velocity reading.
 *
 * WHY THIS NEEDS A GUARD: `GuidanceVectors`' frame loop wrote
 *
 *     const vScale = clamp(s.velocityKmS / 7.5, 0.5, 1.5);
 *     velArrow.setLength(2.0 * vScale, 0.35 * vScale, 0.18 * vScale);
 *
 * and BOTH halves go NaN on a single poisoned field. `src/sim/
 * orbitPropagator.ts` publishes `velocityKmS` straight from satellite.js'
 * ECI velocity — W59 added a `Number.isFinite` gate on that quartet, but it is
 * an upstream contract the 3D folder cannot rely on, and three's own
 * `MathUtils.clamp` is `max(min, min(max, v))`, which PROPAGATES NaN rather
 * than folding it. So `setLength(NaN, NaN, NaN)` writes an all-NaN scale on
 * the arrow's line and cone — the cannot-recover class of failure
 * `earthFrameMath` documents for the Earth: three never recomputes that
 * `matrixWorld` from finite numbers again.
 *
 * The clamp is written longhand (not via `THREE.MathUtils.clamp`) precisely so
 * a non-finite reading folds to the MINIMUM scale: a NaN velocity should read
 * as "no usable velocity reading" and draw the shortest permitted arrow, not
 * a full-length one (which would claim the nominal 7.5 km/s the engine never
 * reported) and certainly not NaN.
 */
export function velocityArrowScale(
  velocityKmS: number,
  referenceKmS: number,
  minScale: number,
  maxScale: number,
): number {
  if (!Number.isFinite(velocityKmS) || !Number.isFinite(referenceKmS) || referenceKmS === 0) {
    return minScale;
  }
  const t = velocityKmS / referenceKmS;
  if (!Number.isFinite(t)) return minScale;
  return Math.max(minScale, Math.min(maxScale, t));
}

/**
 * W59: the FULL velocity-arrow pose (direction + length triplet) written in one
 * call, so the three scale components can never disagree with each other. The
 * 0.35 / 0.18 head ratios are the ones the component passed inline; hoisting
 * them here makes a scaling change a single edit.
 *
 * The direction is CONSTANT (+Y prograde in LVLH): the velocity arrow shows
 * direction-of-flight, not the instantaneous velocity vector, because the
 * model is drawn in the LVLH body frame where prograde is always body +Y. That
 * is why the arrow needs no attitude input, and why the scale is the only
 * thing the live reading can influence.
 */
export function applyVelocityArrowPose(
  arrow: {
    setDirection(d: THREE.Vector3): void;
    setLength(l: number, h?: number, w?: number): void;
  },
  scratchDir: THREE.Vector3,
  velocityKmS: number,
  referenceKmS: number,
  minScale: number,
  maxScale: number,
  baseLength = 2.0,
): number {
  const vScale = velocityArrowScale(velocityKmS, referenceKmS, minScale, maxScale);
  arrow.setDirection(scratchDir.set(0, 1, 0));
  arrow.setLength(baseLength * vScale, 0.35 * vScale, 0.18 * vScale);
  return vScale;
}

/**
 * D-32 fallback: world-space sun direction derived from the SAME
 * utils/sunGeometry helpers RealisticSpaceEnvironment uses (declination +
 * westward-drift sub-solar longitude), anchored on the live satellite
 * longitude and mission clock. Used only while the live environment sun
 * has not published yet — never a hard-coded vector.
 *
 * W59: the twin's `spacecraftLonDeg` and `missionTimeSeconds` are LIVE telemetry,
 * and a non-finite value (seeking into an empty history slot — the state the
 * environment's `lonFinite` guard and the OrbitalMotionRig seed guard both
 * defend against) used to walk through `texUnitVector` as `(NaN,·,NaN)`, which
 * the trailing `.normalize()` turned into an all-NaN direction. The frame loop
 * hands that straight to `ArrowHelper.setDirection`, which writes an all-NaN
 * quaternion on the sun arrow — three never recomputes that `matrixWorld` from
 * finite numbers again, so the arrow vanishes for the rest of the session. A
 * non-finite field therefore folds to 0 (the mission-start / longitude-0
 * anchor), matching the fold-to-0 convention the sibling pure modules already
 * use for their telemetry inputs (`safeAttitudeRad`, `orbitPhaseQuaternion`,
 * `orbitPlaneNormal`) — and keeping this helper's documented contract
 * ("returns a finite unit vector") true for ANY input, not just finite ones.
 * The `epochMs` is a wall-clock `Date.now()` from the caller, always finite.
 */
export function sunDirectionFromMissionTime(
  spacecraftLonDeg: number,
  missionTimeSeconds: number,
  epochMs: number,
  out: THREE.Vector3
): THREE.Vector3 {
  const lon = Number.isFinite(spacecraftLonDeg) ? spacecraftLonDeg : 0;
  const t = Number.isFinite(missionTimeSeconds) ? missionTimeSeconds : 0;
  const decl = solarDeclinationDeg(epochMs);
  const sunLon = subsolarLongitudeDeg(lon, t);
  const [sx, sy, sz] = texUnitVector(decl, sunLon);
  return out.set(sx, sy, sz).normalize();
}