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
// W59: the pure sub-satellite-point → orbit-phase projection moved to a sibling `.ts`
// module so this component module exports only components — Fast Refresh
// (`react/only-export-components`) cannot hot-reload a file that mixes the two.
// W59 CORRECTION: it was also re-exported here to preserve the old import path;
// a re-export re-triggers the rule rather than silencing it, so consumers
// (`ConstellationFleetView`, `Satellite3DViewerR3F`) import it from
// `orbitalMotionPhase` directly.
import { subSatellitePointToOrbitPhaseRad } from './orbitalMotionPhase';
// W59: the NaN-safe period/radius clamps. `Math.max(FLOOR, periodMin * 60)` alone
// is NOT a guard — `Math.max` returns NaN when any argument is NaN, so a single
// non-finite telemetry field turns the phase accumulator into NaN and writes NaN
// into `worldPosRef`. RealisticSpaceEnvironment then copies that into an all-NaN
// quaternion on the Earth, the cloud shell and earthSpinSyncRef, and three.js
// never recovers — the globe, clouds and every ground-station cone vanish for the
// rest of the session. `src/sim/orbitPropagator.ts` publishes satellite.js's
// `positionGd.height` with no `Number.isFinite` check and satellite.js returns NaN
// for a malformed TLE, so this is a reachable input, not a theoretical one.
import {
  orbitRadiusUnits,
  safeOrbitalPeriodSec,
} from './earthFrameMath';

export type FrameMode = 'lvlh' | 'eci';

/**
 * Pure (audit 2.1(e)): map the twin's LIVE sub-satellite point to the rig's
 * argument-of-latitude theta.
 *
 * W59: the implementation and its full derivation comment moved verbatim to
 * ./orbitalMotionPhase. The rig below still seeds from it every time the live
 * sub-satellite point or the inclination changes.
 */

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
  /**
   * Optional, as it is in JSX: every sibling here is optional, and a caller that
   * mounts the rig with no children is well-formed — the frame loop and the
   * published world position do not depend on them. Declaring it required forced
   * every such caller to pass an explicit `children={undefined}`.
   */
  children?: React.ReactNode;
}) {
  const rigRef = useRef<THREE.Group>(null);
  const thetaRef = useRef(0);
  // 2.1(e): live twin snapshot (non-rendering) + previous-frame mode for the
  // LVLH→ECI edge detection below.
  const stateRef = useTwinStateRef();
  const prevModeRef = useRef<FrameMode>(frameMode);

  useFrame((_frameState, delta) => {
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
    // W59: both derived values now go through the NaN-safe helpers — a NaN here
    // is not a cosmetic glitch, it is the globe-killing NaN described at the
    // import above.
    const KM_PER_UNIT = EARTH_RADIUS_KM / SCENE_EARTH_RADIUS;
    const orbitRadius = orbitRadiusUnits(
      altitudeKm,
      KM_PER_UNIT,
      SCENE_EARTH_RADIUS,
    );

    const periodSec = safeOrbitalPeriodSec(orbitalPeriodMin, ORBITAL_PERIOD_FLOOR_S);
    // W101: accumulated phase (theta += dTheta) scaled by timeCompression — a 95-min
    // LEO orbit plays in 95 s at 60x instead of crawling at wall-clock rate.
    // W59: `delta` is R3F's frame delta and is finite in practice, but a
    // non-finite `timeCompression` prop would make dTheta NaN and, because
    // thetaRef is an accumulator, the corruption would persist for the whole
    // session even after the prop went back to normal. Skip the step instead.
    const dTheta =
      Number.isFinite(delta) && Number.isFinite(timeCompression)
        ? (delta * timeCompression / periodSec) * Math.PI * 2
        : 0;
    thetaRef.current += dTheta;
    // Architecture pass: keep the accumulator bounded. cos/sin and the
    // rotateY below are all 2π-periodic, so wrapping is visually identical
    // — but at 900× compression over a multi-hour session an unbounded
    // float eventually loses angular precision (Math.cos of huge args).
    // W59: also recovers a poisoned accumulator instead of latching it forever.
    if (!Number.isFinite(thetaRef.current)) {
      thetaRef.current = 0;
    } else if (thetaRef.current > Math.PI * 2) {
      thetaRef.current %= Math.PI * 2;
    } else if (thetaRef.current < -Math.PI * 2) {
      // W59: the old guard only wrapped upward. A negative `timeCompression`
      // (a user-settable prop in some configs) walks theta negative forever, and
      // at 900x the accumulator's magnitude grows without bound — exactly the
      // `Math.cos of huge args` precision loss the branch above was written for.
      thetaRef.current = -((-thetaRef.current) % (Math.PI * 2));
    }
    const theta = thetaRef.current;

    // T3D-2 fix: circular orbit, inclined about the X axis, with the inclination
    // applied to the POSITION (x = r·cosθ, y = r·sinθ·sin(inc), z = r·sinθ·cos(inc)).
    // Previously the y term was dead code (`* 0`) and `rotation.set(inc,0,0)`
    // tilted only the rig body, so the satellite never left the world XZ plane.
    // W59: `inclinationDeg` is finite-gated like its two siblings. `altitudeKm`
    // already goes through `orbitRadiusUnits` and `orbitalPeriodMin` through
    // `safeOrbitalPeriodSec` — both NaN-safe — but `degToRad(NaN)` was not, so a
    // non-finite inclination leaked NaN into the y/z position terms AND
    // `g.rotation.set(inc, 0, 0)`, publishing an all-NaN world position that
    // RealisticSpaceEnvironment turns into an all-NaN quaternion on the globe.
    // A non-finite inclination degrades to 0 (an equatorial XZ-plane orbit),
    // matching the inline `Number.isFinite` guard style used for `dTheta` above.
    const inc = Number.isFinite(inclinationDeg)
      ? THREE.MathUtils.degToRad(inclinationDeg)
      : 0;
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