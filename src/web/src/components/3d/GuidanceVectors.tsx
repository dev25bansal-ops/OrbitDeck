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
 * NOTE: the arrows are cylinder+cone MESHES (`GuidanceArrow` below), not
 * THREE.ArrowHelper 1px lines — so their thickness is world-space constant
 * (not a screen-space 1px stroke that vanishes/thickens with zoom) and they
 * shade like the scene's other overlay meshes (CommandEchoLayer rings,
 * GroundStationCones) instead of through ArrowHelper's private line/cone
 * materials. Lengths, head proportions and colours are preserved from the
 * ArrowHelper parameters they replace (see `GuidanceArrow.setLength`).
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

/**
 * One guidance arrow as two MESHES — a unit cylinder shaft and a unit cone
 * head, both centred-halfway-up (+Y) so the group is the unit arrow along +Y
 * and `setLength` scales it exactly like the ArrowHelper it replaces:
 *
 *   shaft.scale.y = length − headLength   (the old line's 1px stroke span)
 *   cone.scale    = (2·headWidth, headLength, 2·headWidth)
 *                   (unit cone radius 0.5, so world head radius = headWidth —
 *                   the value the old params named, matching ArrowHelper's
 *                   own cone.scale.set(headWidth, …) on its radius-0.5 cone)
 *   cone.position.y = length              (cone geometry is tip-anchored at
 *                                          the group origin, base at −headLength
 *                                          after scaling — same as ArrowHelper's
 *                                          translated shared cone)
 *
 * `setDirection` is the same +Y→dir quaternion ArrowHelper wrote (identity
 * at +Y, 180°-about-X at −Y, else axis (z,0,−x) by acos(dir.y)), so the
 * arrow's quaternion IS its direction and the frame loop's pose code is
 * unchanged in shape. Both children share ONE MeshBasicMaterial (unlit,
 * toneMapped:false — the flat overlay look ArrowHelper's cone had, and the
 * echo-ring material family) so a length change never touches a material
 * and disposal is two geometries + one material.
 *
 * The geometries are module-level ONE-TIME allocations (unit cylinder /
 * unit cone), deliberately NOT disposed with an arrow instance: three's own
 * ArrowHelper shares its line/cone geometries the same way, and disposing a
 * shared geometry would free it under the five surviving arrows. The
 * per-instance material is disposed by `dispose()`.
 */
const SHAFT_RADIUS = 0.06;
const HEAD_RADIAL_SEGMENTS = 12;

/** Unit shaft: radius 1 (scaled), height 1 centred at y=+0.5 — spans [0,1]
 *  along +Y before `setLength` scales it, so the shaft base sits at the
 *  arrow origin exactly like the old line did. */
let unitShaftGeometry: THREE.CylinderGeometry | undefined;
/** Unit head: radius 0.5, height 1, geometry translated so the TIP is at the
 *  origin and the base at y=−1 — after `setLength` scaling the tip lands at
 *  y=length and the base at y=length−headLength, flush with the shaft end.
 *  Identical anchoring to ArrowHelper's shared cone geometry. */
let unitConeGeometry: THREE.ConeGeometry | undefined;

function sharedShaftGeometry(): THREE.CylinderGeometry {
  if (!unitShaftGeometry) {
    unitShaftGeometry = new THREE.CylinderGeometry(1, 1, 1, HEAD_RADIAL_SEGMENTS, 1);
    unitShaftGeometry.translate(0, 0.5, 0);
  }
  return unitShaftGeometry;
}

function sharedConeGeometry(): THREE.ConeGeometry {
  if (!unitConeGeometry) {
    unitConeGeometry = new THREE.ConeGeometry(0.5, 1, HEAD_RADIAL_SEGMENTS, 1);
    unitConeGeometry.translate(0, -0.5, 0);
  }
  return unitConeGeometry;
}

class GuidanceArrow extends THREE.Object3D {
  readonly shaft: THREE.Mesh;
  readonly cone: THREE.Mesh;
  private readonly material: THREE.MeshBasicMaterial;

  constructor(
    dir: THREE.Vector3,
    origin: THREE.Vector3,
    length: number,
    color: number,
    headLength: number,
    headWidth: number,
  ) {
    super();
    // `type` is readonly in three's types (Object3D sets it as a plain field
    // per subclass); defineProperty mirrors three's own runtime assignment.
    Object.defineProperty(this, 'type', { value: 'GuidanceArrow' });
    this.position.copy(origin);
    this.material = new THREE.MeshBasicMaterial({ color, toneMapped: false });
    this.shaft = new THREE.Mesh(sharedShaftGeometry(), this.material);
    this.cone = new THREE.Mesh(sharedConeGeometry(), this.material);
    this.add(this.shaft, this.cone);
    this.setDirection(dir);
    this.setLength(length, headLength, headWidth);
  }

  setDirection(dir: THREE.Vector3): void {
    // Same +Y→dir rotation ArrowHelper.setDirection wrote. `dir` is assumed
    // normalized (the frame loop's transforms all normalize); a zero vector
    // acos→π/2 about a NaN-free axis still yields a finite quaternion.
    if (dir.y > 0.99999) {
      this.quaternion.set(0, 0, 0, 1);
    } else if (dir.y < -0.99999) {
      this.quaternion.set(1, 0, 0, 0);
    } else {
      const axisLen = Math.hypot(dir.z, dir.x);
      if (axisLen > 0) {
        _tmpAxis.set(dir.z / axisLen, 0, -dir.x / axisLen);
      } else {
        _tmpAxis.set(1, 0, 0);
      }
      this.quaternion.setFromAxisAngle(_tmpAxis, Math.acos(
        Math.max(-1, Math.min(1, dir.y)),
      ));
    }
  }

  setLength(length: number, headLength: number, headWidth: number): void {
    // ArrowHelper semantics, preserved: the 0.0001 floor keeps a degenerate
    // (headLength ≥ length) arrow from inverting the shaft; headWidth is the
    // cone's diameter scale (unit cone radius 0.5 × 2×headWidth = headWidth
    // world radius — the value the old params named).
    const shaftLen = Math.max(0.0001, length - headLength);
    this.shaft.scale.set(SHAFT_RADIUS, shaftLen, SHAFT_RADIUS);
    this.cone.scale.set(headWidth * 2, headLength, headWidth * 2);
    this.cone.position.y = length;
  }

  /** Releases this arrow's material. The shared unit geometries are
   *  module-level and intentionally outlive every arrow (see class docs). */
  dispose(): void {
    this.material.dispose();
  }
}

const _tmpAxis = new THREE.Vector3(1, 0, 0);

export const GuidanceVectors: React.FC<GuidanceVectorsProps> = ({ stateRef, showVectors }) => {
  const arrows = useMemo(() => {
    // Seed from the single-source live sun state (D-32): the first frame
    // re-orients it anyway, and there is no hard-coded literal to drift.
    // Length/head params are the ArrowHelper values these meshes replace:
    // guidance 0.35 head / 0.18 width, body axes 0.12 / 0.08.
    const sunArrow = new GuidanceArrow(sceneSunState.dir.clone(), new THREE.Vector3(0, 0, 0), 2.5, COLOR_SUN_VEC_AMBER, 0.35, 0.18);
    const nadirArrow = new GuidanceArrow(new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 0, 0), 2.2, COLOR_NADIR_VEC_SKY, 0.35, 0.18);
    const velArrow = new GuidanceArrow(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 0), 2.0, COLOR_VEL_VEC_GREEN, 0.35, 0.18);
    return { sunArrow, nadirArrow, velArrow };
  }, []);

  const bodyAxes = useMemo(() => {
    const x = new GuidanceArrow(new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 0), 0.5, COLOR_X_AXIS_RED, 0.12, 0.08);
    const y = new GuidanceArrow(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 0), 0.5, COLOR_Y_AXIS_GREEN, 0.12, 0.08);
    const z = new GuidanceArrow(new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, 0), 0.5, COLOR_Z_AXIS_BLUE, 0.12, 0.08);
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

  // A16-M4 fix: arrows are handed to <primitive>, which R3F never
  // auto-disposes — every mount/unmount leaked their materials (and, under
  // ArrowHelper, their private geometries). GuidanceArrow.dispose()
  // releases the per-arrow material; the two shared unit geometries are
  // module-level by design (see the class docs) and never disposed.
  useEffect(() => {
    return () => {
      for (const arrow of [
        arrows.sunArrow,
        arrows.nadirArrow,
        arrows.velArrow,
        bodyAxes.x,
        bodyAxes.y,
        bodyAxes.z,
      ]) {
        try {
          arrow.dispose();
        } catch {
          /* already disposed / older three */
        }
      }
    };
  }, [arrows, bodyAxes]);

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
    arrows.sunArrow.setDirection(tmpDir);

    // Nadir is always -Z in body frame (Earth-pointing).
    arrows.nadirArrow.setDirection(tmpDir.set(0, 0, -1));

    // Velocity arrow: prograde (+Y in LVLH), scaled by velocity (7.5 km/s nominal).
    //
    // W59: the scale folds a non-finite `velocityKmS` to VELOCITY_ARROW_MIN_SCALE
    // instead of passing NaN to the arrow's setLength. `src/sim/orbitPropagator.ts`
    // publishes that field straight from satellite.js with no finiteness check,
    // and three's own MathUtils.clamp PROPAGATES NaN — so the old inline clamp
    // wrote an all-NaN scale on the arrow's shaft and head, which never recovers.
    applyVelocityArrowPose(
      arrows.velArrow,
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
        <primitive object={arrows.sunArrow} />
        <primitive object={arrows.nadirArrow} />
        <primitive object={arrows.velArrow} />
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
