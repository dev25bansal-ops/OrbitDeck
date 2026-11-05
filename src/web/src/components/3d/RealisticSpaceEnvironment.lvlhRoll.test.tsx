/**
 * W60 — the LVLH globe's sub-satellite-point facing, driven through the REAL
 * component frame loop (not a source scan).
 *
 * The W59 extraction moved the globe-orientation block out of `useFrame` into
 * the module-scope helper `computeGlobeQuaternion`. The LVLH branch of that
 * helper applies a "north-up" ROLL CORRECTION after the minimum-twist turn:
 * the minimum twist alone can leave the north pole sideways, so the whole
 * globe is re-rotated about the VIEW AXIS (world +Y) by `atan2(-pole.x,
 * pole.z)`.
 *
 * That re-rotation must be about +Y — the axis the sub-satellite point ALREADY
 * sits on after the minimum twist. Rotating about +Y is the ONLY thing that
 * keeps the sub-satellite point at +Y (a +Y-axis rotation has +Y as a fixed
 * point). The extraction wrote
 *
 *     const qRoll = [sinHalf, 0, 0, Math.cos(half)];   // axis = +X  (BUG)
 *
 * while its own comment and the source contract in earthFrameLoopContract.test.ts
 * both say "Axis is world +Y". The source contract still PASSES, because it
 * pins the variable NAMES that feed `multiplyQuaternions(qRoll[0], qRoll[1],
 * qRoll[2], qRoll[3], ...)` — never the VALUES — so a one-component axis typo
 * is invisible to it. That is exactly the "green tree hides a defect" shape:
 * every suite green, the globe still wrong.
 *
 * Consequence (measured against real three in the replica this suite encodes):
 * the sub-satellite texture point — the one the whole "make it real" pass
 * exists to hold under the spacecraft — drifts off the +Y satellite axis by up
 * to ~90°. The continents under the twin no longer match the 2D ground track,
 * in the DEFAULT LVLH view, with no error anywhere.
 *
 * This suite is BEHAVIOURAL and non-vacuous by construction: it mounts the
 * real `RealisticSpaceEnvironment` through the real React reconciler
 * (`createSceneRoot`), so `<mesh ref={earthRef}>` receives a REAL THREE.Mesh
 * (the r3fHarness mock alone leaves refs null and the frame body a no-op — the
 * false-green shape this folder keeps producing). It drives ONE real frame and
 * asserts the invariant the +Y axis guarantees and the +X axis breaks:
 * the globe's quaternion must carry the sub-satellite texture direction onto
 * the +Y spacecraft axis.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import * as THREE from 'three';
import type { R3FHarness } from '../../../tests/helpers/r3fHarness';
import { texUnitVector } from '../../utils/sunGeometry';
import { EARTH_GROUP_POSITION } from './tuning';

const h = vi.hoisted(() => ({ r: null as null | R3FHarness }));

// Real commit (so refs reach real three objects) + captured useFrame/useThree.
vi.mock('@react-three/fiber', () => import('../../../tests/helpers/r3fHarness')
  .then((m) => m.makeR3FMock((h.r = m.createR3FHarness()))));

// drei's <Stars> renders <bufferGeometry>/<bufferAttribute>, which the scene-root
// host config does not register; the starfield is irrelevant to the globe roll,
// so it is dropped to keep the mount focused on the Earth mesh.
vi.mock('@react-three/drei', () => ({ Stars: () => null }));

// The synchronous texture generators touch a 2d canvas context that jsdom returns
// as null and would throw at mount; the globe's ORIENTATION does not depend on the
// texture pixels, so stand each one in for a real (untextured) CanvasTexture.
vi.mock('./proceduralTextures', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./proceduralTextures')>();
  const tex = () => {
    const t = new THREE.CanvasTexture(document.createElement('canvas'));
    t.needsUpdate = true;
    return t;
  };
  return {
    ...actual,
    getEarthTexture: () => tex(),
    getEarthRoughnessMap: () => tex(),
    getEarthNightLights: () => tex(),
    getEarthClouds: () => tex(),
    getSunGlareTexture: () => tex(),
  };
});

import { createSceneRoot, type SceneRoot } from '../../../tests/helpers/r3fHostConfig';
import RealisticSpaceEnvironment from './RealisticSpaceEnvironment';
import { sceneSunState } from './sceneSunState';
import type { SatelliteState, SpacecraftModel } from '../../types/satellite';

const seedModel: SpacecraftModel = {
  id: 'globe-roll-model',
  name: 'Globe Roll Model',
  category: '16U CubeSat',
  busType: 'Pixxel Firefly Class',
  massKg: 1,
  orbitAltitudeKm: 520,
  inclinationDeg: 53,
  primaryMission: 'test',
  payloadType: 'test',
};

function makeState(over: Partial<SatelliteState> = {}): SatelliteState {
  return {
    missionTimeSeconds: 0,
    orbitalPeriodMin: 95,
    latitudeDeg: 45.1,
    longitudeDeg: -93.7,
    spacecraftModel: seedModel,
    ...over,
  } as unknown as SatelliteState;
}

/** The real THREE.Mesh React handed to `earthRef`, found by its parent group
 *  sitting at EARTH_GROUP_POSITION and being the first mesh under it (in LVLH
 *  the orbit ring is absent, so the Earth mesh leads the group's children).
 *  Throws on any unexpected shape so a mount that did not reach the Earth mesh
 *  fails loudly instead of the assertion passing against nothing. */
function earthMesh(root: SceneRoot): THREE.Mesh {
  const rootGroup = root.rootObject.children[0];
  if (!rootGroup) throw new Error('the component did not mount a root group');
  const egp = rootGroup.children.find(
    (c) =>
      c instanceof THREE.Group &&
      c.position.distanceTo(new THREE.Vector3(...EARTH_GROUP_POSITION)) < 1e-9,
  );
  if (!egp) throw new Error('no group at EARTH_GROUP_POSITION — Earth layer did not mount');
  const mesh = (egp as THREE.Group).children.find((c) => c instanceof THREE.Mesh);
  if (!mesh) throw new Error('no mesh under the Earth group — Earth mesh did not mount');
  return mesh as THREE.Mesh;
}

let root: SceneRoot;

beforeEach(async () => {
  root = await createSceneRoot();
  h.r!.reset();
  // The environment's clear-colour effect and IBL hook read gl methods the
  // harness's fake gl does not declare; the orientation under test does not
  // depend on them, so provide no-op stand-ins so the mount does not throw.
  const gl = h.r!.state.gl as unknown as Record<string, unknown>;
  gl.getClearColor ??= (target: THREE.Color) => target.set(0, 0, 0);
  gl.setClearColor ??= () => {};
});

afterEach(() => {
  root.unmount();
  h.r!.reset();
});

/**
 * Mount a fresh environment for the given sub-satellite point and return its
 * real Earth mesh.
 *
 * `root.unmount() + h.r!.reset()` before every mount is load-bearing, not
 * housekeeping: the R3F mock's `useFrame` APPENDS each registration, and
 * `frame(delta)` drives `frames[0]`. A leftover callback from a previous mount
 * closes over that mount's (now unmounted) refs, so driving it writes into a
 * detached mesh while the live mesh keeps its identity quaternion — the
 * assertion would then measure "the frame loop never ran" instead of the
 * orientation. Dropping the captured callbacks per mount is the same
 * discipline OrbitalMotionRig.frame.test.tsx applies.
 */
function mountEnv(latDeg: number, lonDeg: number): THREE.Mesh {
  root.unmount();
  h.r!.reset();
  const stateRef = { current: makeState({ latitudeDeg: latDeg, longitudeDeg: lonDeg }) };
  root.mount(
    React.createElement(RealisticSpaceEnvironment, {
      orbitalPeriodMin: 95,
      frameMode: 'lvlh',
      stateRef,
    }),
  );
  return earthMesh(root);
}

describe('RealisticSpaceEnvironment — LVLH globe keeps the sub-satellite point facing the spacecraft', () => {
  it('the globe quaternion carries the sub-satellite texture direction onto +Y', () => {
    const LAT = 45.1;
    const LON = -93.7;
    const earth = mountEnv(LAT, LON);
    // RED before the axis fix: with qRoll built about +X, this is ~2.0.
    expect(earth.quaternion).toBeInstanceOf(THREE.Quaternion);
    expect(earth.quaternion.length()).toBeCloseTo(1, 6);

    h.r!.frame(0.016);

    // The sub-satellite point the environment orients: LVLH frame 0 has
    // lonAnchor = longitudeDeg and tScene = 0, so scene longitude is exactly
    // longitudeDeg and the point is texUnitVector(latitudeDeg, longitudeDeg).
    const subsat = texUnitVector(LAT, LON);
    const oriented = new THREE.Vector3(...subsat).applyQuaternion(earth.quaternion);

    // The whole "make it real" pass promises the geography under the twin IS
    // where the twin is: the sub-satellite texture point faces the spacecraft
    // at scene +Y. A +Y roll about that axis is a fixed point, so it must land
    // on +Y to well within float tolerance.
    expect(oriented.distanceTo(new THREE.Vector3(0, 1, 0))).toBeLessThan(1e-3);
  });

  it('holds across several sub-satellite points (not just the one at lon 0)', () => {
    // The defect magnitude depends on the roll angle, which depends on the
    // sub-satellite point; a single case could pass by luck. Sweep three points
    // spanning the latitude range so any off-axis roll shows up.
    for (const [lat, lon] of [
      [45.1, -93.7],
      [-15.0, 130.0],
      [72.0, -5.2],
    ] as const) {
      const earth = mountEnv(lat, lon);
      h.r!.frame(0.016);
      const subsat = texUnitVector(lat, lon);
      const oriented = new THREE.Vector3(...subsat).applyQuaternion(earth.quaternion);
      expect(
        oriented.distanceTo(new THREE.Vector3(0, 1, 0)),
        `sub-satellite point at lat=${lat} lon=${lon}`,
      ).toBeLessThan(1e-3);
    }
  });
});

describe('RealisticSpaceEnvironment — sceneSunState.live lifecycle (D-32)', () => {
  // `sceneSunState` is a MODULE singleton that OUTLIVES any one environment
  // mount. The D-32 contract is that `live` is `true` ONLY while a live
  // environment is writing `dir` — GuidanceVectors and the cinematic flare rig
  // key their behaviour off it, so a stale `true` after unmount makes them
  // trust a direction the last environment wrote (possibly a different scene's)
  // until a new environment's first frame overwrites it. The module SEED
  // (`live: false` in sceneSunState.ts) only covers first load; the reset the
  // environment owns covers every subsequent unmount/remount.
  it('goes live when the environment writes a frame, and back to false on unmount', () => {
    sceneSunState.live = false;
    sceneSunState.dir.set(1, 0, 0); // a stale, un-written direction to be exposed

    const earth = mountEnv(45.1, -93.7);
    // The environment is the ONLY writer: one frame flips `live` to true.
    h.r!.frame(0.016);
    expect(earth).toBeInstanceOf(THREE.Mesh); // sentinel: the env really mounted
    expect(sceneSunState.live, 'live after a frame write').toBe(true);

    // Unmount: the singleton must NOT keep claiming a live writer it no longer has.
    root.unmount();
    h.r!.reset();
    expect(sceneSunState.live, 'live after unmount').toBe(false);
  });

  it('a remounted environment does NOT trust the stale dir until it writes again', () => {
    // The RED-ON-REVERT case the task pins: mount, write a frame (live=true,
    // dir=sunA), unmount, remount — before the new env's first write, `live`
    // must be false so readers derive their own fallback instead of using the
    // previous env's sun direction.
    sceneSunState.live = false;
    sceneSunState.dir.set(1, 0, 0); // stand-in "previous scene" direction

    mountEnv(45.1, -93.7);
    h.r!.frame(0.016);
    expect(sceneSunState.live, 'live after the first env writes').toBe(true);

    root.unmount();
    h.r!.reset();

    // Remount a SECOND environment (a fresh mount, like a scene switch or a
    // context-loss restore). Before it has written a single frame, `live` must
    // be false — otherwise a consumer reading the singleton between mounts (and
    // during the new env's first frame) would use the previous env's sun
    // direction, which the new scene has no reason to agree with.
    const stateRef = { current: makeState({ latitudeDeg: -10.5, longitudeDeg: 40.2 }) };
    root.mount(
      React.createElement(RealisticSpaceEnvironment, {
        orbitalPeriodMin: 95,
        frameMode: 'lvlh',
        stateRef,
      }),
    );
    expect(
      sceneSunState.live,
      'live must be false on a remounted env until its first frame write',
    ).toBe(false);

    // ...and once the new env writes, `live` is true again.
    h.r!.frame(0.016);
    expect(sceneSunState.live, 'live after the remounted env writes').toBe(true);
  });
});
