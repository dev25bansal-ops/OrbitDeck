/**
 * W59-followup — the ECI orbit-ring tilt must stay finite for a NON-FINITE
 * inclination.
 *
 * The defect: `orbitRingTiltX` was derived as
 *
 *     Math.PI / 2 - THREE.MathUtils.degToRad(inclinationDeg ?? 0)
 *
 * and `??` only folds null/undefined — it does NOT catch NaN. A NaN
 * inclination therefore leaked `degToRad(NaN)` = NaN straight into the ring
 * mesh's `rotation.x` (applied at mount via `rotation={[orbitRingTiltX, 0, 0]}`),
 * an all-NaN local rotation three.js never recovers from (the drawn orbit ring
 * silently vanishes and nothing is logged). The altitude sibling was already
 * guarded in W59 (`orbitRadiusUnits`), and `OrbitalMotionRig.tsx`
 * (`Number.isFinite(inclinationDeg) ? degToRad(...) : 0`) finite-gates this
 * exact field for the satellite path — the ring was the one unguarded consumer.
 *
 * This is BEHAVIOURAL, not a source scan: it mounts the REAL
 * `RealisticSpaceEnvironment` in `frameMode: 'eci'` through the real React
 * reconciler (`createSceneRoot`), so `<mesh rotation={...}>` receives a real
 * THREE.Mesh whose rotation this suite can read. The tilt is a mount-time
 * prop (a useMemo feeding the `rotation` array), so no frame drive is needed —
 * the mount commit has already written it.
 *
 * RED-ON-REVERT: with the `Number.isFinite` guard removed (back to `?? 0`),
 * `rotation.x` is NaN and the finiteness assertion below fails.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import * as THREE from 'three';
import type { R3FHarness } from '../../../tests/helpers/r3fHarness';
import { EARTH_GROUP_POSITION } from './tuning';

const h = vi.hoisted(() => ({ r: null as null | R3FHarness }));

// Real commit (so refs reach real three objects) + captured useFrame/useThree.
vi.mock('@react-three/fiber', () => import('../../../tests/helpers/r3fHarness')
  .then((m) => m.makeR3FMock((h.r = m.createR3FHarness()))));

// The starfield is irrelevant to the ring tilt; drop it (the scene-root host
// config does not register drei's <bufferGeometry>/<bufferAttribute> children).
vi.mock('@react-three/drei', () => ({ Stars: () => null }));

// The synchronous texture generators touch a 2d canvas context that jsdom
// returns as null and would throw at mount; the ring tilt does not depend on
// the texture pixels, so stand each one in for a real (untextured)
// CanvasTexture.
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
import type { SatelliteState, SpacecraftModel } from '../../types/satellite';

const seedModel: SpacecraftModel = {
  id: 'ring-tilt-model',
  name: 'Ring Tilt Model',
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

/** The real THREE.Mesh for the ECI orbit ring: the child of the group at
 *  EARTH_GROUP_POSITION whose geometry is a RingGeometry. The Earth, cloud
 *  and atmosphere meshes are all spheres, and the debris shell is an
 *  InstancedMesh (tier-2 only, off by default) — so the ring is the unique
 *  RingGeometry-bearing mesh under the Earth group. Throws on any unexpected
 *  shape so a mount that did not reach the ring fails loudly instead of the
 *  assertion passing against nothing. */
function orbitRingMesh(root: SceneRoot): THREE.Mesh {
  const rootGroup = root.rootObject.children[0];
  if (!rootGroup) throw new Error('the component did not mount a root group');
  const egp = rootGroup.children.find(
    (c) =>
      c instanceof THREE.Group &&
      c.position.distanceTo(new THREE.Vector3(...EARTH_GROUP_POSITION)) < 1e-9,
  );
  if (!egp) throw new Error('no group at EARTH_GROUP_POSITION — Earth layer did not mount');
  const ring = (egp as THREE.Group).children.find(
    (c) => c instanceof THREE.Mesh && c.geometry instanceof THREE.RingGeometry,
  );
  if (!ring) throw new Error('no RingGeometry mesh under the Earth group — the ECI orbit ring did not mount');
  return ring as THREE.Mesh;
}

let root: SceneRoot;

beforeEach(async () => {
  root = await createSceneRoot();
  h.r!.reset();
  // The environment's clear-colour effect and IBL hook read gl methods the
  // harness's fake gl does not declare; the ring tilt does not depend on them,
  // so provide no-op stand-ins so the mount does not throw.
  const gl = h.r!.state.gl as unknown as Record<string, unknown>;
  gl.getClearColor ??= (target: THREE.Color) => target.set(0, 0, 0);
  gl.setClearColor ??= () => {};
});

afterEach(() => {
  root.unmount();
  h.r!.reset();
});

/** Mount a fresh ECI environment with the given inclination and return its
 *  real orbit-ring mesh. `root.unmount() + h.r!.reset()` before every mount is
 *  load-bearing: a leftover mount leaves the harness's captured frame
 *  callbacks and the previous tree attached, so the ring lookup would read a
 *  detached mesh. */
function mountEci(inclinationDeg: number): THREE.Mesh {
  root.unmount();
  h.r!.reset();
  const stateRef = { current: makeState() };
  root.mount(
    React.createElement(RealisticSpaceEnvironment, {
      orbitalPeriodMin: 95,
      frameMode: 'eci',
      stateRef,
      inclinationDeg,
    }),
  );
  return orbitRingMesh(root);
}

describe('RealisticSpaceEnvironment — ECI orbit-ring tilt stays finite (W59 follow-up)', () => {
  it('a NaN inclinationDeg yields a FINITE ring rotation (equatorial tilt), not NaN', () => {
    // RED before the guard: `degToRad(NaN)` leaked into rotation.x and this
    // assertion saw NaN. The fold-to-0 convention is the one OrbitalMotionRig
    // already applies to this exact field (an equatorial XZ-plane orbit).
    const ring = mountEci(Number.NaN);
    expect(ring).toBeInstanceOf(THREE.Mesh); // sentinel: the ring really mounted
    expect(Number.isFinite(ring.rotation.x), `rotation.x=${ring.rotation.x}`).toBe(true);
    expect(Number.isFinite(ring.rotation.y)).toBe(true);
    expect(Number.isFinite(ring.rotation.z)).toBe(true);
    // The fold target is documented: 0 → a pure π/2 planar (equatorial) tilt.
    expect(ring.rotation.x).toBeCloseTo(Math.PI / 2, 9);
  });

  it('a +Infinity inclinationDeg is folded the same way (finite, equatorial)', () => {
    const ring = mountEci(Number.POSITIVE_INFINITY);
    expect(Number.isFinite(ring.rotation.x), `rotation.x=${ring.rotation.x}`).toBe(true);
    expect(ring.rotation.x).toBeCloseTo(Math.PI / 2, 9);
  });

  it('a FINITE inclination still applies the real tilt (the guard is not a no-op)', () => {
    // Control: the finite path is unchanged, so the guard cannot be "fixed" by
    // collapsing every input to the equatorial default. 53° → π/2 − 53°.
    const ring = mountEci(53);
    const expected = Math.PI / 2 - THREE.MathUtils.degToRad(53);
    expect(Number.isFinite(ring.rotation.x)).toBe(true);
    expect(ring.rotation.x).toBeCloseTo(expected, 9);
    expect(ring.rotation.x).not.toBeCloseTo(Math.PI / 2, 6); // not the equatorial default
  });

  it('an undefined inclinationDeg keeps the legacy equatorial tilt (regression guard)', () => {
    const stateRef = { current: makeState() };
    root.mount(
      React.createElement(RealisticSpaceEnvironment, {
        orbitalPeriodMin: 95,
        frameMode: 'eci',
        stateRef,
        // inclinationDeg intentionally omitted
      }),
    );
    const ring = orbitRingMesh(root);
    expect(Number.isFinite(ring.rotation.x)).toBe(true);
    expect(ring.rotation.x).toBeCloseTo(Math.PI / 2, 9);
  });
});
