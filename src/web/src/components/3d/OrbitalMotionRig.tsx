import React, { useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import {
  EARTH_RADIUS_KM,
  SCENE_EARTH_RADIUS,
  ORBITAL_PERIOD_FLOOR_S,
  EARTH_GROUP_POSITION,
} from './tuning';

export type FrameMode = 'lvlh' | 'eci';

/**
 * Orbital motion rig.
 * In LVLH the satellite stays at the origin (correct — frame is spacecraft-locked).
 * In ECI it is placed on a real circular orbit at the spacecraft's altitude and
 * swept around Earth, while the inner group still applies LVLH attitude so
 * roll/pitch/yaw remain visible. Earth radius is compressed so a 520 km orbit
 * is visually distinguishable without being a hairline.
 */
export function OrbitalMotionRig({
  frameMode,
  orbitalPeriodMin,
  altitudeKm,
  inclinationDeg,
  timeCompression = 1,
  worldPosRef,
  children,
}: {
  frameMode: FrameMode;
  orbitalPeriodMin: number;
  altitudeKm: number;
  inclinationDeg: number;
  /** W101: multiplies elapsed clock time fed to the orbital phase (1 = real-time). */
  timeCompression?: number;
  /** W101 follow-cam: receives the rig's world position each ECI frame. */
  worldPosRef?: React.MutableRefObject<THREE.Vector3 | null>;
  children: React.ReactNode;
}) {
  const rigRef = useRef<THREE.Group>(null);
  const thetaRef = useRef(0);

  useFrame(({ clock }, delta) => {
    const g = rigRef.current;
    if (!g) return;

    if (frameMode === 'lvlh') {
      g.position.set(0, 0, 0);
      g.rotation.set(0, 0, 0);
      return;
    }

    // ECI: Earth radius scaled to the scene's globe; altitude in real
    // scene units so a 520 km orbit reads as ~39 units and GEO (~36000 km) as ~239.
    const KM_PER_UNIT = EARTH_RADIUS_KM / SCENE_EARTH_RADIUS;
    const orbitRadius = SCENE_EARTH_RADIUS + altitudeKm / KM_PER_UNIT;

    const periodSec = Math.max(ORBITAL_PERIOD_FLOOR_S, orbitalPeriodMin * 60);
    // W101: accumulated phase (theta += dTheta) scaled by timeCompression — a 95-min
    // LEO orbit plays in 95 s at 60x instead of crawling at wall-clock rate.
    thetaRef.current += (delta * timeCompression / periodSec) * Math.PI * 2;
    // Architecture pass: keep the accumulator bounded. cos/sin and the
    // rotateY below are all 2π-periodic, so wrapping is visually identical
    // — but at 900× compression over a multi-hour session an unbounded
    // float eventually loses angular precision (Math.cos of huge args).
    if (thetaRef.current > Math.PI * 2) thetaRef.current %= Math.PI * 2;
    const theta = thetaRef.current;

    // T3D-2 fix: circular orbit, inclined about the X axis, with the inclination
    // applied to the POSITION (x = r·cosθ, y = r·sinθ·sin(inc), z = r·sinθ·cos(inc)).
    // Previously the y term was dead code (`* 0`) and `rotation.set(inc,0,0)`
    // tilted only the rig body, so the satellite never left the world XZ plane.
    const inc = THREE.MathUtils.degToRad(inclinationDeg);
    const x = Math.cos(theta) * orbitRadius;
    const y = Math.sin(theta) * orbitRadius * Math.sin(inc);
    const z = Math.sin(theta) * orbitRadius * Math.cos(inc);

    // T3D-2 fix: offset by the Earth group's world position (the same shared
    // constant RealisticSpaceEnvironment uses to place Earth + the ECI ring) so
    // the satellite's path is concentric with the drawn orbit ring instead of
    // circling the world origin.
    g.position.set(
      EARTH_GROUP_POSITION[0] + x,
      EARTH_GROUP_POSITION[1] + y,
      EARTH_GROUP_POSITION[2] + z,
    );
    // Orbit-plane frame tilt for the body; the path inclination itself now
    // lives in the position above.
    g.rotation.set(inc, 0, 0);

    // Keep the body nadir-pointing as it goes around (pitch follows theta)
    g.rotateY(-theta + Math.PI / 2);

    // W101 follow-cam: publish the rig's world position for the viewer's target lerp.
    if (worldPosRef) {
      g.getWorldPosition(worldPosRef.current ?? (worldPosRef.current = new THREE.Vector3()));
    }
  });

  return <group ref={rigRef}>{children}</group>;
}