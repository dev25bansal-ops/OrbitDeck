import React, { useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import {
  EARTH_RADIUS_KM,
  SCENE_EARTH_RADIUS,
  ORBITAL_PERIOD_FLOOR_S,
  EARTH_GROUP_POSITION,
} from './tuning';
// 2.1(e): minimal non-rendering twin read — the rig's consumers already use
// this exact hook (Satellite3DViewerR3F passes stateRef into the canvas
// subtree); useTwinStateRef keeps a live ref without re-rendering the rig.
import { useTwinStateRef } from '../../state/twinStoreHooks';
// Single lat/lon → unit-vector conversion site (GroundStationCones contract).
import { texUnitVector } from '../../utils/sunGeometry';

export type FrameMode = 'lvlh' | 'eci';

/**
 * Pure (audit 2.1(e)): map the twin's LIVE sub-satellite point to the rig's
 * argument-of-latitude theta. The rig parametrises its circular orbit as
 *
 *     û(θ) = (cos θ, sin θ·sin inc, sin θ·cos inc)      [orbit plane]
 *
 * and the sub-satellite direction in the globe's skin frame is
 * p̂ = texUnitVector(lat, lon) (same convention as
 * GroundStationCones.latLonToSceneVec3). Projecting p̂ onto the plane spanned
 * by êx and ên = (0, sin inc, cos inc) gives the best-fit phase:
 *
 *     θ = atan2(p̂·ên, p̂·êx) = atan2(sin(inc)·p̂y + cos(inc)·p̂z, p̂x)
 *
 * Exact whenever the live point lies on the rig's Ω = 0 ground track (the
 * identity texLat = asin(sinθ·sin inc) recovers θ); everywhere else it is the
 * least-squares compromise — the real orbit's RAAN is absorbed by the
 * environment's per-frame Earth orientation, so the seed only needs to put
 * the satellite at a phase consistent with where the twin actually is.
 */
export function subSatellitePointToOrbitPhaseRad(
  latitudeDeg: number,
  longitudeDeg: number,
  inclinationDeg: number,
): number {
  const incRad = THREE.MathUtils.degToRad(inclinationDeg);
  const [gx, gy, gz] = texUnitVector(latitudeDeg, longitudeDeg);
  return Math.atan2(Math.sin(incRad) * gy + Math.cos(incRad) * gz, gx);
}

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
  /** W101 follow-cam: receives the rig's world position each frame (LVLH
   *  publishes the pinned origin too, so readers such as GroundStationBeams
   *  — audit 4.2 — always hold a valid satellite position). */
  worldPosRef?: React.MutableRefObject<THREE.Vector3 | null>;
  children: React.ReactNode;
}) {
  const rigRef = useRef<THREE.Group>(null);
  const thetaRef = useRef(0);
  // 2.1(e): live twin snapshot (non-rendering) + previous-frame mode for the
  // LVLH→ECI edge detection below.
  const stateRef = useTwinStateRef();
  const prevModeRef = useRef<FrameMode>(frameMode);

  useFrame(({ clock }, delta) => {
    const g = rigRef.current;
    if (!g) return;

    const enteringEci = prevModeRef.current === 'lvlh' && frameMode === 'eci';
    prevModeRef.current = frameMode;

    if (frameMode === 'lvlh') {
      g.position.set(0, 0, 0);
      g.rotation.set(0, 0, 0);
      // W101 + 4.2: publish in LVLH too — the rig pins the origin here, and
      // readers that track the satellite want a valid position in both modes.
      if (worldPosRef) {
        g.getWorldPosition(worldPosRef.current ?? (worldPosRef.current = new THREE.Vector3()));
      }
      return;
    }

    // AUDIT 2.1(e) fix: the LVLH branch above freezes the accumulator but
    // leaves thetaRef untouched, so re-entering ECI used to resume at a stale
    // phase (whatever theta was when the user last left ECI) instead of the
    // twin's live position. On the LVLH→ECI edge, re-seed theta from the
    // live sub-satellite point. Non-finite telemetry (early mount, seek to an
    // empty history slot) skips the seed and keeps the accumulated phase.
    if (enteringEci) {
      const s = stateRef.current;
      if (
        Number.isFinite(s.latitudeDeg) &&
        Number.isFinite(s.longitudeDeg) &&
        Number.isFinite(inclinationDeg)
      ) {
        const phase = subSatellitePointToOrbitPhaseRad(
          s.latitudeDeg,
          s.longitudeDeg,
          inclinationDeg,
        );
        if (Number.isFinite(phase)) thetaRef.current = phase;
      }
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