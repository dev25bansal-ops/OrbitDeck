/**
 * GuidanceVectors — body-frame orbital guidance arrows (Sun / Nadir /
 * Velocity) + the X/Y/Z body-axes indicator.
 *
 * Architecture pass (audit fix): this logic used to live inline in
 * SatelliteModel.tsx ONLY, so the shipped GLB path silently dropped the
 * `showVectors` prop and the viewer's "Toggle Orbital Guidance Vectors"
 * button was a no-op whenever satellite.glb loaded (the production path).
 * Both model paths now mount this one component inside their attitude group,
 * so the arrows are model-independent and the toggle is honest everywhere.
 *
 * Rendered contents:
 *  - body axes (X red / Y green / Z blue): always visible (mount-stable);
 *  - guidance trio: only while `showVectors` — objects persist (created
 *    once, disposed on unmount), visibility is the render gate.
 *
 * Frame loop: arrows are re-oriented from the LIVE attitude each frame via
 * the shared state ref (zero React renders for 10 Hz data), with scratch
 * vectors so nothing allocates per frame (B-06/P-01 discipline preserved).
 */
import React, { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { SatelliteState } from '../../types/satellite';
import {
  COLOR_SUN_VEC_AMBER,
  COLOR_NADIR_VEC_SKY,
  COLOR_VEL_VEC_GREEN,
  COLOR_X_AXIS_RED,
  COLOR_Y_AXIS_GREEN,
  COLOR_Z_AXIS_BLUE,
  VELOCITY_REF_KMS,
  VELOCITY_ARROW_MIN_SCALE,
  VELOCITY_ARROW_MAX_SCALE,
} from './tuning';
import { sceneSunState } from './RealisticSpaceEnvironment';
import { texUnitVector, solarDeclinationDeg, subsolarLongitudeDeg } from '../../utils/sunGeometry';

/**
 * D-32 fix — the guidance sun arrow now points at the SAME sun the scene
 * renders, using the SAME Euler convention the model applies. The arrows
 * are mounted INSIDE the attitude group, which the model rotates with
 * +Euler as X=pitch / Y=yaw / Z=roll (rotation.x/y/z). So:
 *
 *  1. direction source: `sceneSunState` — the LIVE world-space sun vector
 *     written every frame by RealisticSpaceEnvironment (built from
 *     utils/sunGeometry + the Earth orientation quaternion, the same math
 *     that lights the globe and draws the terminator). No hard-coded
 *     `(1,0.8,1)` that can drift from the rendered scene.
 *  2. convention: the world sun direction is brought into the arrow's
 *     local frame with the exact INVERSE of the model's +Euler rotation
 *     (built as the +Euler itself, then quaternion-inverted). The parent
 *     attitude group then re-applies that rotation, cancelling it exactly —
 *     an order-correct inverse, NOT the old per-axis negation
 *     `Euler(-p,-y,-r)`, which is not the inverse of `Euler(p,y,r)` under
 *     three's XYZ composition and made the arrow wobble with attitude.
 *
 * Fallback (environment not mounted, e.g. viewer without the Earth rig):
 * derive the direction from the same sunGeometry helpers against the live
 * mission clock — still the shared source, no magic constant.
 *
 * The pure helper is exported for the vitest contract suite
 * (GuidanceVectorsSun.test.ts).
 */

/** DEG2RAD used when reading attitude degrees (see SatelliteState.attitude). */
const DEG2RAD = Math.PI / 180;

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
 * D-32 fallback: world-space sun direction derived from the SAME
 * utils/sunGeometry helpers RealisticSpaceEnvironment uses (declination +
 * westward-drift sub-solar longitude), anchored on the live satellite
 * longitude and mission clock. Used only while the live environment sun
 * has not published yet — never a hard-coded vector.
 */
export function sunDirectionFromMissionTime(
  spacecraftLonDeg: number,
  missionTimeSeconds: number,
  epochMs: number,
  out: THREE.Vector3
): THREE.Vector3 {
  const decl = solarDeclinationDeg(epochMs);
  const sunLon = subsolarLongitudeDeg(spacecraftLonDeg, missionTimeSeconds);
  const [sx, sy, sz] = texUnitVector(decl, sunLon);
  return out.set(sx, sy, sz).normalize();
}

export interface GuidanceVectorsProps {
  /** LIVE twin state ref (read inside useFrame — never a render prop). */
  stateRef: React.MutableRefObject<SatelliteState>;
  showVectors: boolean;
}

export const GuidanceVectors: React.FC<GuidanceVectorsProps> = ({ stateRef, showVectors }) => {
  const arrowHelpers = useMemo(() => {
    // Seed from the single-source live sun state (D-32): the first frame
    // re-orients it anyway, and there is no hard-coded literal to drift.
    const sunArrow = new THREE.ArrowHelper(sceneSunState.dir.clone(), new THREE.Vector3(0, 0, 0), 2.5, COLOR_SUN_VEC_AMBER, 0.35, 0.18);
    const nadirArrow = new THREE.ArrowHelper(new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 0, 0), 2.2, COLOR_NADIR_VEC_SKY, 0.35, 0.18);
    const velArrow = new THREE.ArrowHelper(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 0), 2.0, COLOR_VEL_VEC_GREEN, 0.35, 0.18);
    return { sunArrow, nadirArrow, velArrow };
  }, []);

  const bodyAxes = useMemo(() => {
    const x = new THREE.ArrowHelper(new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 0), 0.5, COLOR_X_AXIS_RED, 0.12, 0.08);
    const y = new THREE.ArrowHelper(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 0), 0.5, COLOR_Y_AXIS_GREEN, 0.12, 0.08);
    const z = new THREE.ArrowHelper(new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, 0), 0.5, COLOR_Z_AXIS_BLUE, 0.12, 0.08);
    return { x, y, z };
  }, []);

  // B-06/P-01 fix: shared scratch vectors so no per-frame allocation.
  const tmpDirRef = useRef(new THREE.Vector3());
  const tmpEulerRef = useRef(new THREE.Euler());
  const tmpQuatRef = useRef(new THREE.Quaternion());

  // A16-M4 fix: ArrowHelpers are handed to <primitive>, which R3F never
  // auto-disposes — every mount/unmount leaked 6 Line+cone geometries and
  // materials. ArrowHelper.dispose() releases both children.
  useEffect(() => {
    return () => {
      for (const helper of [
        arrowHelpers.sunArrow,
        arrowHelpers.nadirArrow,
        arrowHelpers.velArrow,
        bodyAxes.x,
        bodyAxes.y,
        bodyAxes.z,
      ]) {
        try {
          helper.dispose();
        } catch {
          /* already disposed / older three */
        }
      }
    };
  }, [arrowHelpers, bodyAxes]);

  // B-06 fix: re-orient guidance arrows from the live body attitude and
  // scale the velocity arrow by velocityKmS (mirrors the model's own
  // rotation write — same Euler order, same frame).
  //
  // D-32 fix: the sun arrow consumes the SAME sun direction transform the
  // real scene renders and the SAME +Euler convention the model applies —
  // see `sunArrowWorldToLocal` above. No ad-hoc negation, no hard-coded
  // direction.
  useFrame(() => {
    const s = stateRef.current;
    const tmpDir = tmpDirRef.current;

    // Sun: world-space direction from the single source shared with the
    // rendered terminator. Fallback (environment absent): same sunGeometry
    // helpers against the live mission clock — still the shared source.
    if (sceneSunState.live) {
      tmpDir.copy(sceneSunState.dir);
    } else {
      // Environment not mounted / not yet published — derive from the same
      // sunGeometry helpers against the live mission clock (shared source,
      // no magic constant).
      sunDirectionFromMissionTime(s.longitudeDeg, s.missionTimeSeconds, Date.now(), tmpDir);
    }
    // Body → arrow-local: the exact inverse of the model's +Euler attitude
    // (X=pitch / Y=yaw / Z=roll). The parent attitude group re-applies that
    // rotation, so the arrow finishes pointing at the live sun in world
    // space without the old negated-Euler drift.
    sunArrowWorldToLocal(
      tmpDir,
      tmpEulerRef.current.set(
        s.attitude.pitchDeg * DEG2RAD,
        s.attitude.yawDeg * DEG2RAD,
        s.attitude.rollDeg * DEG2RAD,
        'XYZ'
      ),
      tmpQuatRef.current,
      tmpDir
    );
    arrowHelpers.sunArrow.setDirection(tmpDir);

    // Nadir is always -Z in body frame (Earth-pointing).
    arrowHelpers.nadirArrow.setDirection(tmpDir.set(0, 0, -1));

    // Velocity arrow: prograde (+Y in LVLH), scaled by velocity (7.5 km/s nominal).
    const vScale = THREE.MathUtils.clamp(s.velocityKmS / VELOCITY_REF_KMS, VELOCITY_ARROW_MIN_SCALE, VELOCITY_ARROW_MAX_SCALE);
    arrowHelpers.velArrow.setDirection(tmpDir.set(0, 1, 0));
    arrowHelpers.velArrow.setLength(2.0 * vScale, 0.35 * vScale, 0.18 * vScale);
  });

  return (
    <>
      {/* Guidance trio: mounted UNCONDITIONALLY and gated by `visible`,
          which is what the MOUNT CONTRACT above claims. `!!` is kept
          deliberately: three's renderer skips an object only on a strict
          `visible === false`, so an undefined prop must coerce to false or
          the arrows would render when the toggle is off. setDirection /
          setLength run every frame regardless (see useFrame above), so the
          arrows are already posed correctly on the frame they appear, and
          toggling costs a boolean write instead of 3 unmount/mount cycles. */}
      <group name="OrbitalVectors" visible={!!showVectors}>
        <primitive object={arrowHelpers.sunArrow} />
        <primitive object={arrowHelpers.nadirArrow} />
        <primitive object={arrowHelpers.velArrow} />
      </group>
      {/* 9. BODY-FRAME AXES INDICATOR (X red, Y green, Z blue) */}
      <group name="BodyAxes">
        <primitive object={bodyAxes.x} />
        <primitive object={bodyAxes.y} />
        <primitive object={bodyAxes.z} />
      </group>
    </>
  );
};

export default GuidanceVectors;
