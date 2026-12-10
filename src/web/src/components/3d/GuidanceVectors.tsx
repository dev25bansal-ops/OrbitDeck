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
 *  - body axes (X red / Y green / Z blue) + guidance trio (Sun / Nadir /
 *    Velocity): BOTH gated by `showVectors` — the axes used to render
 *    unconditionally, so turning the Vectors toggle off left three stray
 *    RGB arrows on screen. Objects persist (created once, disposed on
 *    unmount), visibility is the render gate.
 *
 * NOTE (deferred): the arrows are THREE.ArrowHelper 1px lines. Replacing
 * them with cylinder+cone meshes for constant screen thickness is a
 * contained follow-up in this file, but it changes the disposal contract
 * (A16-M4) and the frame-loop pose helpers, so it is not bundled with the
 * toggle fix above.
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
import { sceneSunState } from './sceneSunState';
// W59: the two PURE sun-direction transforms and the velocity-arrow scale live
// in a sibling `.ts` module so this component module exports only components —
// Fast Refresh (`react/only-export-components`) cannot hot-reload a file that
// mixes the two. Pure three.js math, zero React.
import {
  applyVelocityArrowPose,
  sunArrowWorldToLocal,
  sunDirectionFromMissionTime,
} from './guidanceVectorMath';
// W59 CORRECTION: the two transforms were also re-exported here so
// `GuidanceVectorsSun.test.ts` could keep its old import path; a re-export
// re-triggers the rule rather than silencing it, so that suite now imports
// from `guidanceVectorMath` directly.
// W63: the models' shared NaN-safe attitude conversion. The frame loop below
// converts the live attitude degrees through it, so a poisoned angle degrades
// the arrows to a level attitude instead of writing an all-NaN quaternion —
// the exact inconsistency vs the models that `safeAttitudeRad` exists to
// prevent (it folds a non-finite degree to 0; three's Euler does not).
import { safeAttitudeRad } from './satelliteModelMath';

/* W59: `sunArrowWorldToLocal` and `sunDirectionFromMissionTime` moved verbatim to
 * ./guidanceVectorMath together with the D-32 comment above that documents their
 * shared-source and Euler-inverse contracts. The long D-32 rationale that introduced
 * them stays here, since it explains how the ARROWS use these two functions. */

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
  // W59 follow-up: the wall-clock epoch behind the mission-time fallback's
  // solar declination, captured ONCE per remount instead of reading the wall
  // clock inside the ~60 Hz frame body. The per-frame read was the same defect
  // class the env's W59 fix removed from RealisticSpaceEnvironment (a Date
  // allocated every frame, against this component's own
  // zero-per-frame-allocation contract — `solarDeclinationDeg` routes through
  // `dayOfYear`, which constructs a `new Date(epochMs)` on every call). The
  // env caches its declination for the tab's lifetime behind a null latch;
  // this is the same steady state reached the simple way: capture the epoch
  // once at mount via a zero-dep memo, so the frame body reads a NUMBER and
  // never touches the wall clock. Declination moves <0.4 deg/day, so
  // once-per-remount is behaviour-identical at the 5-second Kp-poll
  // granularity the README documents for time-dependent visuals.
  const fallbackEpochMs = useMemo(() => Date.now(), []);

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
      // no magic constant). The wall-clock epoch is the once-per-remount
      // memo above — a captured NUMBER, not a fresh wall-clock read — so the
      // frame body never touches the wall clock (W59 follow-up, see
      // `fallbackEpochMs`).
      sunDirectionFromMissionTime(
        s.longitudeDeg, s.missionTimeSeconds, fallbackEpochMs, tmpDir);
    }
    // Body → arrow-local: the exact inverse of the model's +Euler attitude
    // (X=pitch / Y=yaw / Z=roll). The parent attitude group re-applies that
    // rotation, so the arrow finishes pointing at the live sun in world
    // space without the old negated-Euler drift.
    //
    // W63: the degrees go through `safeAttitudeRad` — the SAME conversion
    // both model paths use — instead of an inline `* DEG2RAD`. The inline
    // fold was an asymmetry: a poisoned angle (NaN rates walk all three
    // attitudes through the physics engine's `wrap180`) degraded the
    // SATELLITE to a level attitude but left this arrow's quaternion
    // all-NaN — three never recomputes an all-NaN matrixWorld from finite
    // numbers again, so the sun arrow vanishes for the rest of the session
    // while the satellite it is supposed to invert still renders level.
    // `safeAttitudeRad` folds a non-finite degree to 0 (a level attitude),
    // so the arrow now degrades with the model, not instead of it.
    const [pitchRad, yawRad, rollRad] = safeAttitudeRad(
      s.attitude.rollDeg,
      s.attitude.pitchDeg,
      s.attitude.yawDeg,
    );
    sunArrowWorldToLocal(
      tmpDir,
      tmpEulerRef.current.set(pitchRad, yawRad, rollRad, 'XYZ'),
      tmpQuatRef.current,
      tmpDir
    );
    arrowHelpers.sunArrow.setDirection(tmpDir);

    // Nadir is always -Z in body frame (Earth-pointing).
    arrowHelpers.nadirArrow.setDirection(tmpDir.set(0, 0, -1));

    // Velocity arrow: prograde (+Y in LVLH), scaled by velocity (7.5 km/s nominal).
    //
    // W59: the scale folds a non-finite `velocityKmS` to VELOCITY_ARROW_MIN_SCALE
    // instead of passing NaN to ArrowHelper.setLength. `src/sim/orbitPropagator.ts`
    // publishes that field straight from satellite.js with no finiteness check,
    // and three's own MathUtils.clamp PROPAGATES NaN — so the old inline clamp
    // wrote an all-NaN scale on the arrow's line and cone, which never recovers.
    applyVelocityArrowPose(
      arrowHelpers.velArrow,
      tmpDir,
      s.velocityKmS,
      VELOCITY_REF_KMS,
      VELOCITY_ARROW_MIN_SCALE,
      VELOCITY_ARROW_MAX_SCALE,
    );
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
      {/* 9. BODY-FRAME AXES INDICATOR (X red, Y green, Z blue) — gated by the
          SAME `showVectors` toggle as the guidance trio (audit): these used
          to render unconditionally, so the Vectors toggle never actually
          cleared the axes. `!!` coercion mirrors the trio above (a strict
          `visible === false` check in three's renderer). */}
      <group name="BodyAxes" visible={!!showVectors}>
        <primitive object={bodyAxes.x} />
        <primitive object={bodyAxes.y} />
        <primitive object={bodyAxes.z} />
      </group>
    </>
  );
};

export default GuidanceVectors;
