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

export interface GuidanceVectorsProps {
  /** LIVE twin state ref (read inside useFrame — never a render prop). */
  stateRef: React.MutableRefObject<SatelliteState>;
  showVectors: boolean;
}

export const GuidanceVectors: React.FC<GuidanceVectorsProps> = ({ stateRef, showVectors }) => {
  const arrowHelpers = useMemo(() => {
    const sunArrow = new THREE.ArrowHelper(new THREE.Vector3(1, 0.8, 1).normalize(), new THREE.Vector3(0, 0, 0), 2.5, COLOR_SUN_VEC_AMBER, 0.35, 0.18);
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
  useFrame(() => {
    const s = stateRef.current;
    const tmpDir = tmpDirRef.current;
    // Sun vector in body frame: fixed ECI direction transformed by inverse attitude.
    // Approximation: rotate the canonical sun direction by the negated Euler angles.
    tmpDir.set(1, 0.8, 1).normalize();
    tmpDir.applyEuler(tmpEulerRef.current.set(
      -(s.attitude.pitchDeg * Math.PI) / 180,
      -(s.attitude.yawDeg * Math.PI) / 180,
      -(s.attitude.rollDeg * Math.PI) / 180,
    ));
    arrowHelpers.sunArrow.setDirection(tmpDir.normalize());

    // Nadir is always -Z in body frame (Earth-pointing).
    arrowHelpers.nadirArrow.setDirection(tmpDir.set(0, 0, -1));

    // Velocity arrow: prograde (+Y in LVLH), scaled by velocity (7.5 km/s nominal).
    const vScale = THREE.MathUtils.clamp(s.velocityKmS / VELOCITY_REF_KMS, VELOCITY_ARROW_MIN_SCALE, VELOCITY_ARROW_MAX_SCALE);
    arrowHelpers.velArrow.setDirection(tmpDir.set(0, 1, 0));
    arrowHelpers.velArrow.setLength(2.0 * vScale, 0.35 * vScale, 0.18 * vScale);
  });

  return (
    <>
      {showVectors && (
        <group name="OrbitalVectors">
          <primitive object={arrowHelpers.sunArrow} />
          <primitive object={arrowHelpers.nadirArrow} />
          <primitive object={arrowHelpers.velArrow} />
        </group>
      )}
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
