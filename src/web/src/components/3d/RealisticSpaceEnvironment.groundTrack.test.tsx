/**
 * Ground-track TRAIL (the fading line next to the single sub-satellite dot).
 *
 * The dot alone says where the satellite is over the globe NOW; the trail
 * says where it HAS BEEN. `RealisticSpaceEnvironment` samples the live
 * sub-satellite point (lat, extrapolated lon) into a ring buffer every
 * GROUND_TRACK_SAMPLE_INTERVAL_S of mission time and renders it as a
 * THREE.Line in the earth mesh's LOCAL (skin) frame — the same inheritance
 * the dot uses — so the globe quaternion carries the line onto live
 * geography exactly like the texture under it.
 *
 * This suite is BEHAVIOURAL (same idiom as the sibling
 * RealisticSpaceEnvironment.lvlhRoll / .ringTilt suites): it mounts the real
 * component through the real reconciler (`createSceneRoot`), drives real
 * frames, and reads the REAL THREE.Line geometry back. Assertions are on
 * vertex POSITIONS and draw ranges, not on source text — a trail sampled in
 * the wrong frame, at the wrong radius, or never cleared on an anchor
 * re-arm all fail here while every source scan stays green.
 *
 * RED-ON-REVERT shapes this pins:
 *  - trail sampled in WORLD frame (vertices would not have unit length ×
 *    skin radius in the mesh-local frame, and would not rotate with the
 *    globe under the dot);
 *  - trail never cleared on anchor change (stale vertices from the old
 *    spacecraft model survive the re-arm and draw a chord across the globe);
 *  - NaN telemetry written into the buffer (one poisoned vertex makes
 *    three compute a NaN bounding sphere and the whole line vanishes).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import * as THREE from 'three';
import type { R3FHarness } from '../../../tests/helpers/r3fHarness';
import { texUnitVector, sceneLongitude, solarDeclinationDeg } from '../../utils/sunGeometry';
import { EARTH_GROUP_POSITION, SCENE_EARTH_RADIUS } from './tuning';

const h = vi.hoisted(() => ({ r: null as null | R3FHarness }));

// Real commit (so refs reach real three objects) + captured useFrame/useThree.
vi.mock('@react-three/fiber', () => import('../../../tests/helpers/r3fHarness')
  .then((m) => m.makeR3FMock((h.r = m.createR3FHarness()))));

// drei's <Stars> renders <bufferGeometry>/<bufferAttribute>, which the scene-root
// host config does not register; the trail does not depend on the starfield.
vi.mock('@react-three/drei', () => ({ Stars: () => null }));

// The synchronous texture generators touch a 2d canvas context that jsdom returns
// as null and would throw at mount; the trail geometry does not depend on the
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

const SKIN_R = SCENE_EARTH_RADIUS * 1.002;

function makeModel(id: string): SpacecraftModel {
  return {
    id,
    name: `Trail Model ${id}`,
    category: '16U CubeSat',
    busType: 'Pixxel Firefly Class',
    massKg: 1,
    orbitAltitudeKm: 520,
    inclinationDeg: 53,
    primaryMission: 'test',
    payloadType: 'test',
  };
}

function makeState(over: Partial<SatelliteState> = {}): SatelliteState {
  return {
    missionTimeSeconds: 0,
    orbitalPeriodMin: 95,
    latitudeDeg: 45.1,
    longitudeDeg: -93.7,
    spacecraftModel: makeModel('trail-model'),
    ...over,
  } as unknown as SatelliteState;
}

/** The real THREE.Line for the trail: the only Line child of the Earth mesh
 *  (skin frame). Throws on any unexpected shape so a mount that did not reach
 *  the trail fails loudly instead of asserting against nothing. */
function trailLine(root: SceneRoot): THREE.Line {
  const rootGroup = root.rootObject.children[0];
  if (!rootGroup) throw new Error('the component did not mount a root group');
  const egp = rootGroup.children.find(
    (c) =>
      c instanceof THREE.Group &&
      c.position.distanceTo(new THREE.Vector3(...EARTH_GROUP_POSITION)) < 1e-9,
  );
  if (!egp) throw new Error('no group at EARTH_GROUP_POSITION — Earth layer did not mount');
  const earth = (egp as THREE.Group).children.find((c) => c instanceof THREE.Mesh);
  if (!earth) throw new Error('no mesh under the Earth group — Earth mesh did not mount');
  const line = (earth as THREE.Mesh).children.find((c) => c instanceof THREE.Line);
  if (!line) throw new Error('no THREE.Line under the Earth mesh — trail did not mount');
  return line as THREE.Line;
}

/** The sub-satellite dot: the earth mesh's only OTHER child besides the trail
 *  line (a Mesh with a CircleGeometry). Throws on any unexpected shape. */
function subSatDot(root: SceneRoot): THREE.Mesh {
  const rootGroup = root.rootObject.children[0];
  if (!rootGroup) throw new Error('the component did not mount a root group');
  const egp = rootGroup.children.find(
    (c) =>
      c instanceof THREE.Group &&
      c.position.distanceTo(new THREE.Vector3(...EARTH_GROUP_POSITION)) < 1e-9,
  );
  if (!egp) throw new Error('no group at EARTH_GROUP_POSITION — Earth layer did not mount');
  const earth = (egp as THREE.Group).children.find((c) => c instanceof THREE.Mesh);
  if (!earth) throw new Error('no mesh under the Earth group — Earth mesh did not mount');
  const dot = (earth as THREE.Mesh).children.find((c) => c instanceof THREE.Mesh);
  if (!dot) throw new Error('no sub-satellite dot mesh under the Earth mesh');
  return dot as THREE.Mesh;
}

function expectVec3Finite(p: THREE.Vector3, label: string): void {
  expect(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z), label).toBe(true);
}

function trailPositions(line: THREE.Line): Float32Array {
  const attr = line.geometry.getAttribute('position') as THREE.BufferAttribute;
  return attr.array as Float32Array;
}

function trailDrawCount(line: THREE.Line): number {
  return line.geometry.drawRange.count;
}

/**
 * INDEPENDENT longitude oracles for the two wedge pins below. Deliberately
 * NOT the imported `sceneLongitude` / `texUnitVector`: those helpers share
 * the production anchor input, so asserting through them is vacuous for
 * ABSOLUTE longitude (a wedged 0° anchor and the oracle would drift
 * together and stay green). These recompute the expected values from the
 * documented convention instead: instantaneous sub-satellite rate =
 * 360°/orbit flown east minus the 23.8°/orbit nodal Earth-turn drift, and
 * the texture-frame unit vector (cos·lat·cos·lon, sin·lat, −cos·lat·sin·lon)
 * at skin radius — against the LIVE longitude carried by the fixture frame.
 */
const ORACLE_LON_RATE_DEG_PER_ORBIT = 360 - 23.8;

function oracleSceneLongitudeDeg(
  anchorLonDeg: number,
  missionTimeS: number,
  orbitalPeriodMin: number,
  timeCompression: number,
): number {
  const periodS = Math.max(1, orbitalPeriodMin * 60);
  return anchorLonDeg + ORACLE_LON_RATE_DEG_PER_ORBIT * ((missionTimeS * timeCompression) / periodS);
}

function oracleSkinPoint(latDeg: number, lonDeg: number): [number, number, number] {
  const lat = (latDeg * Math.PI) / 180;
  const lon = (lonDeg * Math.PI) / 180;
  const c = Math.cos(lat);
  return [c * Math.cos(lon) * SKIN_R, Math.sin(lat) * SKIN_R, -c * Math.sin(lon) * SKIN_R];
}

function expectTrailVertex(
  arr: Float32Array,
  vertexIndex: number,
  latDeg: number,
  lonDeg: number,
  label: string,
): void {
  const expected = oracleSkinPoint(latDeg, lonDeg);
  expect(arr[vertexIndex * 3], `${label} (x)`).toBeCloseTo(expected[0], 4);
  expect(arr[vertexIndex * 3 + 1], `${label} (y)`).toBeCloseTo(expected[1], 4);
  expect(arr[vertexIndex * 3 + 2], `${label} (z)`).toBeCloseTo(expected[2], 4);
}

/**
 * INDEPENDENT sun-direction oracle for the sun-seed/continuity pins below.
 *
 * `sceneSunState.dir` is a WORLD-space unit vector: the sub-solar texture
 * point pushed through the globe quaternion, which carries the LIVE
 * sub-satellite point (lat, extrapolated lon) onto +Y (LVLH). Rather than
 * re-deriving that composition (and sharing its algebra with production),
 * the pins recover the SUB-SOLAR longitude the environment actually used
 * from the published direction by inverting the known orientations:
 *
 *   subsolarTex = qGlobe⁻¹ · dir           (un-rotate by the earth mesh's
 *                                            REAL quaternion, read back)
 *   sunLon = atan2(-z, x)  of subsolarTex   (texture convention:
 *                                            p(lat,lon) = (cos·lat·cos·lon,
 *                                            sin·lat, -cos·lat·sin·lon))
 *
 * The expected values are then computed from the documented model —
 * mission start is local noon at the anchor longitude (engine phase-0),
 * the sun walks west at 15°/hour of scene time, and on an anchor re-arm
 * with a previous anchor the sun keeps continuity (drifted from the OLD
 * anchor) so the terminator never jumps — never from production helpers
 * for the longitude itself. `qGlobe` comes from the mounted earth mesh:
 * the same quaternion the environment multiplied by, so a seeded-from-0°
 * sun (93.7° away from the -93.7° expectation) cannot hide.
 */
function earthMeshOf(rootScene: SceneRoot): THREE.Mesh {
  const rootGroup = rootScene.rootObject.children[0];
  if (!rootGroup) throw new Error('the component did not mount a root group');
  const egp = rootGroup.children.find(
    (c) =>
      c instanceof THREE.Group &&
      c.position.distanceTo(new THREE.Vector3(...EARTH_GROUP_POSITION)) < 1e-9,
  );
  if (!egp) throw new Error('no group at EARTH_GROUP_POSITION — Earth layer did not mount');
  const earth = (egp as THREE.Group).children.find((c) => c instanceof THREE.Mesh);
  if (!earth) throw new Error('no mesh under the Earth group — Earth mesh did not mount');
  return earth as THREE.Mesh;
}

/** The sub-solar longitude (deg, (-180,180]) the environment used, recovered
 *  by un-rotating the published world sun direction through the globe's
 *  live quaternion. Throws on a degenerate (sun at the texture pole)
 *  direction, where longitude is undefined. */
function observedSunLonDeg(rootScene: SceneRoot): number {
  const inv = earthMeshOf(rootScene).quaternion.clone().invert();
  const tex = sceneSunState.dir.clone().applyQuaternion(inv);
  if (Math.hypot(tex.x, tex.z) < 1e-9) {
    throw new Error('sub-solar point at a texture pole — longitude undefined');
  }
  return (Math.atan2(-tex.z, tex.x) * 180) / Math.PI;
}

/** Wrap-aware longitude difference in degrees, in (-180, 180]. */
function lonDeltaDeg(a: number, b: number): number {
  let d = (a - b) % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
}

/** Expected sub-solar longitude from the documented model: noon at
 *  `anchorLonDeg` at scene time `anchorTSceneS`, drifting west 15°/h. */
function oracleSunLonDeg(anchorLonDeg: number, anchorTSceneS: number, tSceneS: number): number {
  return anchorLonDeg - 15 * ((tSceneS - anchorTSceneS) / 3600);
}

/** Sentinel seeded into sceneSunState before a mount so a frame that never
 *  writes (or writes a wrong-but-plausible direction) cannot pass as the
 *  stale leftover of a previous test — the lvlhRoll lifecycle discipline. */
function poisonSunState(): void {
  sceneSunState.live = false;
  sceneSunState.dir.set(1, 0, 0);
}

let root: SceneRoot;

beforeEach(async () => {
  root = await createSceneRoot();
  h.r!.reset();
  // The environment's clear-colour effect and IBL hook read gl methods the
  // harness's fake gl does not declare; the trail under test does not depend
  // on them, so provide no-op stand-ins so the mount does not throw.
  const gl = h.r!.state.gl as unknown as Record<string, unknown>;
  gl.getClearColor ??= (target: THREE.Color) => target.set(0, 0, 0);
  gl.setClearColor ??= () => {};
});

afterEach(() => {
  root.unmount();
  h.r!.reset();
});

/**
 * Mount a fresh environment. `root.unmount() + h.r!.reset()` before every
 * mount is load-bearing: the R3F mock's `useFrame` APPENDS each registration,
 * and `frame(delta)` drives `frames[0]` — a leftover callback closes over
 * that mount's detached refs (same discipline as the sibling suites).
 * Returns the mutable state ref so a test can walk mission time forward and
 * swap the spacecraft model (the anchor re-arm trigger) between frames.
 */
function mountEnv(frameMode: 'lvlh' | 'eci' = 'lvlh', timeCompression = 1): { current: SatelliteState } {
  root.unmount();
  h.r!.reset();
  const stateRef = { current: makeState() };
  root.mount(
    React.createElement(RealisticSpaceEnvironment, {
      orbitalPeriodMin: 95,
      frameMode,
      stateRef,
      timeCompression,
    }),
  );
  return stateRef;
}

function drive(stateRef: { current: SatelliteState }, missionTimeSeconds: number): void {
  stateRef.current = { ...stateRef.current, missionTimeSeconds };
  h.r!.frame(0.016);
}

describe('RealisticSpaceEnvironment — ground-track trail', () => {
  it('samples the live sub-satellite point into skin-frame vertices every 10 s of mission time', () => {
    const stateRef = mountEnv('lvlh', 1);
    const line = trailLine(root);
    expect(line).toBeInstanceOf(THREE.Line); // sentinel: the trail really mounted

    // Frame 0 (t=0): the anchor re-arms and the first point is seeded.
    drive(stateRef, 0);
    expect(trailDrawCount(line), 'one point after the first frame').toBe(1);

    // The vertex is the skin-frame sub-satellite point at skin radius:
    // texUnitVector(lat, sceneLongitude(anchorLon, 0)) × 1.002R.
    const expectedLon0 = sceneLongitude(-93.7, 0, 95, 1);
    const expected0 = texUnitVector(45.1, expectedLon0);
    const arr = trailPositions(line);
    expect(arr[0]).toBeCloseTo(expected0[0] * SKIN_R, 4);
    expect(arr[1]).toBeCloseTo(expected0[1] * SKIN_R, 4);
    expect(arr[2]).toBeCloseTo(expected0[2] * SKIN_R, 4);

    // t=5 s: inside the sample interval — no new point.
    drive(stateRef, 5);
    expect(trailDrawCount(line), 'no sample before the interval elapses').toBe(1);

    // t=10 s: the interval elapses — second point, at the extrapolated lon.
    drive(stateRef, 10);
    expect(trailDrawCount(line), 'second sample at the interval').toBe(2);
    const lon10 = sceneLongitude(-93.7, 10, 95, 1);
    const expected10 = texUnitVector(45.1, lon10);
    expect(arr[3]).toBeCloseTo(expected10[0] * SKIN_R, 4);
    expect(arr[4]).toBeCloseTo(expected10[1] * SKIN_R, 4);
    expect(arr[5]).toBeCloseTo(expected10[2] * SKIN_R, 4);

    // Every vertex sits ON the surface (unit vector × skin radius), never
    // inside the globe or floating above the clouds.
    for (let i = 0; i < 2; i++) {
      const len = Math.hypot(arr[i * 3], arr[i * 3 + 1], arr[i * 3 + 2]);
      expect(len, `vertex ${i} length`).toBeCloseTo(SKIN_R, 3);
    }
  });

  it('holds the ring at capacity and rewrites chronologically after the wrap', () => {
    const stateRef = mountEnv('lvlh', 1);
    const line = trailLine(root);

    // 605 samples at 10 s spacing: the 600-slot ring wraps once; the draw
    // range must stay at capacity and the FIRST vertex must be the oldest
    // surviving point (sample #5), not a stale pre-wrap vertex.
    drive(stateRef, 0);
    for (let k = 1; k <= 604; k++) {
      drive(stateRef, k * 10);
    }
    expect(trailDrawCount(line), 'draw range capped at the ring capacity').toBe(600);

    const arr = trailPositions(line);
    // Oldest surviving point = sample index 5 (t=50 s) after 605 samples.
    const oldestLon = sceneLongitude(-93.7, 50, 95, 1);
    const oldest = texUnitVector(45.1, oldestLon);
    expect(arr[0]).toBeCloseTo(oldest[0] * SKIN_R, 3);
    expect(arr[1]).toBeCloseTo(oldest[1] * SKIN_R, 3);
    expect(arr[2]).toBeCloseTo(oldest[2] * SKIN_R, 3);

    // No NaN vertex survived the wrap (a single NaN poisons three's
    // bounding sphere and the line vanishes silently).
    let allFinite = true;
    for (let i = 0; i < arr.length; i++) {
      if (!Number.isFinite(arr[i])) { allFinite = false; break; }
    }
    expect(allFinite, 'every trail vertex finite after the wrap').toBe(true);
  });

  it('clears the trail when the anchor re-arms (spacecraft model swap)', () => {
    const stateRef = mountEnv('lvlh', 1);
    const line = trailLine(root);

    drive(stateRef, 0);
    drive(stateRef, 10);
    drive(stateRef, 20);
    expect(trailDrawCount(line), 'three points before the swap').toBe(3);

    // Spacecraft swap → anchor key changes → the trail must reset: the new
    // anchor's sub-point is the only vertex (1 point), and later samples
    // build on the NEW anchor, never the old model's track.
    stateRef.current = {
      ...stateRef.current,
      missionTimeSeconds: 30,
      spacecraftModel: makeModel('trail-model-B'),
      longitudeDeg: 40.0,
    };
    h.r!.frame(0.016);
    expect(trailDrawCount(line), 'reset to a single seed point on re-arm').toBe(1);

    // The seed vertex is the NEW anchor's sub-point (lon 40, t=30).
    const arr = trailPositions(line);
    const seedLon = sceneLongitude(40.0, 30, 95, 1);
    const seed = texUnitVector(45.1, seedLon);
    expect(arr[0]).toBeCloseTo(seed[0] * SKIN_R, 4);
    expect(arr[1]).toBeCloseTo(seed[1] * SKIN_R, 4);
    expect(arr[2]).toBeCloseTo(seed[2] * SKIN_R, 4);

    drive(stateRef, 40);
    expect(trailDrawCount(line), 'trail regrows from the new anchor').toBe(2);
  });

  it('never writes a NaN vertex from non-finite telemetry', () => {
    const stateRef = mountEnv('lvlh', 1);
    const line = trailLine(root);

    drive(stateRef, 0);
    drive(stateRef, 10);
    expect(trailDrawCount(line), 'two good points').toBe(2);

    // A seek into an empty history slot leaves lat/lon NaN for a frame or
    // two. The globe-orientation latch skips the frame; the trail must
    // skip it too — the count must not grow and no vertex may be poisoned.
    stateRef.current = {
      ...stateRef.current,
      missionTimeSeconds: 20,
      latitudeDeg: Number.NaN,
      longitudeDeg: Number.NaN,
    };
    h.r!.frame(0.016);
    expect(trailDrawCount(line), 'NaN frame adds no point').toBe(2);

    const arr = trailPositions(line);
    let allFinite = true;
    for (let i = 0; i < 2 * 3; i++) {
      if (!Number.isFinite(arr[i])) { allFinite = false; break; }
    }
    expect(allFinite, 'existing vertices stay finite through a NaN frame').toBe(true);

    // Recovery: finite telemetry resumes sampling on the next due frame.
    stateRef.current = {
      ...stateRef.current,
      missionTimeSeconds: 30,
      latitudeDeg: 45.1,
      longitudeDeg: -93.7,
    };
    h.r!.frame(0.016);
    expect(trailDrawCount(line), 'sampling resumes after recovery').toBe(3);
  });

  it('a NaN longitude on the model-key-change frame cannot poison the anchor, dot or track', () => {
    // The exact regression the brace-matched contract pin exists for, driven
    // behaviourally: a spacecraft SWAP (new anchor key) whose telemetry is
    // NaN. The re-arm must still reset the trail/draw range, but must NOT
    // write the NaN into lonAnchorRef/latAnchorRef — otherwise the dot is
    // placed from NaN texels, sceneLongitude keeps producing NaN every frame,
    // the globe-quaternion latch engages forever, and continuity can never
    // resume from the last finite anchor.
    const stateRef = mountEnv('lvlh', 1);
    const line = trailLine(root);
    const dot = subSatDot(root);
    expect(dot).toBeInstanceOf(THREE.Mesh); // sentinel: the dot really mounted

    // Anchor on model A at lon -93.7: dot sits on A's anchor texel, two
    // trail points sampled. Dot placement lands inside the latch-guarded
    // orientation block, so capture the placement AFTER a finite frame —
    // the anchor-change frame itself runs before globeQuatValid flips.
    drive(stateRef, 0);
    drive(stateRef, 10);
    expect(trailDrawCount(line), 'two good points under model A').toBe(2);
    expectVec3Finite(dot.position, 'dot position finite under model A');
    const dotLenA = dot.position.length();
    expect(dotLenA, 'dot rides the skin radius (placement consumed sentinels)').toBeGreaterThan(SKIN_R * 0.5);
    expect(dotLenA, 'dot rides the skin radius (placement consumed sentinels)').toBeLessThan(SKIN_R * 1.5);

    // Model swap with a poisoned seek frame: the re-arm clears the ring, but
    // no NaN may land in the anchors — the trail stays cleared (no sample is
    // due: the clear reset lastSampleT to NaN, but the sampling gate requires
    // finite lat AND lon, so nothing writes) and the dot stays on A's texel.
    stateRef.current = {
      ...stateRef.current,
      missionTimeSeconds: 20,
      spacecraftModel: makeModel('trail-model-C'),
      latitudeDeg: Number.NaN,
      longitudeDeg: Number.NaN,
    };
    h.r!.frame(0.016);
    expect(trailDrawCount(line), 're-arm clears the track even on a NaN seek frame').toBe(0);
    expectVec3Finite(dot.position, 'dot position unpoisoned by the NaN re-arm');
    const arrAfterNaN = trailPositions(line);
    let trailFinite = true;
    for (let i = 0; i < arrAfterNaN.length; i++) {
      if (!Number.isFinite(arrAfterNaN[i])) { trailFinite = false; break; }
    }
    expect(trailFinite, 'no NaN vertex in the trail buffer after the re-arm').toBe(true);

    // Finite telemetry returns under the SAME model: no new key change, so no
    // re-arm — the extrapolated longitude must resume from the LAST FINITE
    // anchor (-93.7), NOT from NaN. A poisoned anchor makes sceneLongitude
    // NaN for every later frame: texUnitVector(NaN) fails the finite gate,
    // no sample ever lands, and the count stays 0.
    stateRef.current = {
      ...stateRef.current,
      missionTimeSeconds: 30,
      latitudeDeg: 45.1,
      longitudeDeg: -93.7,
    };
    h.r!.frame(0.016);
    expect(trailDrawCount(line), 'sampling resumes from the last finite anchor').toBe(1);
    const expectedLon30 = sceneLongitude(-93.7, 30, 95, 1);
    const expected30 = texUnitVector(45.1, expectedLon30);
    const arr = trailPositions(line);
    expect(arr[0]).toBeCloseTo(expected30[0] * SKIN_R, 4);
    expect(arr[1]).toBeCloseTo(expected30[1] * SKIN_R, 4);
    expect(arr[2]).toBeCloseTo(expected30[2] * SKIN_R, 4);

    // And the dot still sits on a finite skin point (never NaN-placed).
    expectVec3Finite(dot.position, 'dot position finite after recovery');
  });

  it('arms the anchor from the first FINITE longitude after a NaN first frame', () => {
    // Falsification pin (a) — FIRST-FRAME NaN WEDGE. The anchor key must only
    // be consumed once a finite longitude actually arms the anchor: if the
    // first frames carry NaN longitude (a paused-seek slot — see the NaN
    // seek frame at :304-306 of the suite above), consuming the key there
    // wedges lonAnchorRef at its init 0 and every later finite frame skips
    // the re-arm, so globe/trail/marker/sun extrapolate from the prime
    // meridian for the whole session. Discriminating version: the fixture's
    // live longitude is -93.7°, far from 0°, and the expected vertices are
    // computed from the INDEPENDENT oracle above against that live
    // longitude — a 0°-anchored wedge lands ~93.7° away and fails loudly.
    const stateRef = mountEnv('lvlh', 1);
    const line = trailLine(root);
    expect(line).toBeInstanceOf(THREE.Line); // sentinel: the trail really mounted

    // First frames: telemetry not yet finite (paused-seek slot). No sample
    // may land (the sampling gate needs finite lat/lon) and — the wedge —
    // these frames must NOT consume the anchor key.
    stateRef.current = {
      ...stateRef.current,
      missionTimeSeconds: 0,
      latitudeDeg: Number.NaN,
      longitudeDeg: Number.NaN,
    };
    h.r!.frame(0.016);
    expect(trailDrawCount(line), 'no sample on the NaN first frame').toBe(0);
    stateRef.current = { ...stateRef.current, missionTimeSeconds: 10 };
    h.r!.frame(0.016);
    expect(trailDrawCount(line), 'no sample while longitude is still NaN').toBe(0);

    // First FINITE frame at t=20, live longitude -93.7°: the anchor must arm
    // HERE, so the seed vertex is the sub-point of the live longitude
    // extrapolated from the -93.7° anchor — NOT from the init 0°.
    stateRef.current = {
      ...stateRef.current,
      missionTimeSeconds: 20,
      latitudeDeg: 45.1,
      longitudeDeg: -93.7,
    };
    h.r!.frame(0.016);
    expect(trailDrawCount(line), 'first finite frame seeds the trail').toBe(1);
    const arr = trailPositions(line);
    expectTrailVertex(
      arr,
      0,
      45.1,
      oracleSceneLongitudeDeg(-93.7, 20, 95, 1),
      'seed vertex tracks the LIVE longitude (-93.7 anchor), not the 0° init',
    );

    // And it keeps tracking on the next due sample: trail longitude follows
    // the live-fixture anchor for the session, not the prime meridian.
    drive(stateRef, 30);
    expect(trailDrawCount(line), 'second sample lands on the cadence').toBe(2);
    expectTrailVertex(
      arr,
      1,
      45.1,
      oracleSceneLongitudeDeg(-93.7, 30, 95, 1),
      'second vertex still tracks the live longitude, not 0° extrapolation',
    );
  });

  it('seeds the LIVE sun from the -93.7° anchor on the first finite frame, not the 0° init', () => {
    // Pin-gap (a) — SUN SEED. The first-finite-frame pin above reads only the
    // TRAIL. The sun has its own seed path: on the first re-arm frame
    // (`prev === false`, because the key was never consumed during the NaN
    // frames) `else if (lonFinite)` seeds sunAnchor from the live longitude.
    // Two regressions pass the trail pin while breaking the sun:
    //  - the key is consumed on a NaN frame (prev flips to true), so the
    //    first finite frame takes the continuity branch from the {0°, 0}
    //    init instead of seeding — sun off by the full 93.7°;
    //  - the seed writes anything other than the live longitude.
    // sceneSunState IS reachable in this harness (RealisticSpaceEnvironment
    // .lvlhRoll.test.tsx reads/writes it through the same mount), so the pin
    // asserts the REAL published direction: un-rotated through the globe's
    // live quaternion it must recover the sub-solar longitude for a
    // -93.7° anchor at tScene=20 (timeCompression 1): -93.7 - 15·(20/3600).
    const stateRef = mountEnv('lvlh', 1);
    const line = trailLine(root);
    expect(line).toBeInstanceOf(THREE.Line); // sentinel: the trail really mounted

    poisonSunState();

    // Two NaN frames (paused-seek slot). Neither may consume the key, and —
    // the pre-fix defect measured while pinning this — the sun block must
    // NOT publish from the {0°, 0} init anchor through the never-written
    // (identity) qGlobe scratch while the globe latch has never flipped:
    // measured pre-fix as live=true, dir=texUnitVector(decl, 0°) — a live
    // sun at the prime meridian. The poison must survive untouched.
    stateRef.current = {
      ...stateRef.current,
      missionTimeSeconds: 0,
      latitudeDeg: Number.NaN,
      longitudeDeg: Number.NaN,
    };
    h.r!.frame(0.016);
    expect(sceneSunState.live, 'sun not live on a NaN first frame').toBe(false);
    expect(sceneSunState.dir.x, 'poison dir untouched on NaN frames').toBe(1);
    stateRef.current = { ...stateRef.current, missionTimeSeconds: 10 };
    h.r!.frame(0.016);
    expect(sceneSunState.live, 'sun still not live while longitude is NaN').toBe(false);

    // First FINITE frame at t=20, live longitude -93.7°.
    stateRef.current = {
      ...stateRef.current,
      missionTimeSeconds: 20,
      latitudeDeg: 45.1,
      longitudeDeg: -93.7,
    };
    h.r!.frame(0.016);
    expect(sceneSunState.live, 'sun live after the first finite frame').toBe(true);
    expect(sceneSunState.dir.length(), 'published sun direction is unit').toBeCloseTo(1, 4);

    const expectedSunLon = oracleSunLonDeg(-93.7, 20, 20);
    const observed = observedSunLonDeg(root);
    expect(
      Math.abs(lonDeltaDeg(observed, expectedSunLon)),
      `sub-solar longitude seeded from the -93.7° anchor (observed ${observed.toFixed(3)}°, ` +
        `expected ${expectedSunLon.toFixed(3)}°; a 0°-init seed would read ≈${(0 - 15 * (20 / 3600)).toFixed(3)}°)`,
    ).toBeLessThan(0.5);

    // The recovered sub-solar LATITUDE is the day's declination — the same
    // fixed-per-tab value the environment memoises from the wall clock.
    // (Tolerance is generous: the oracle is the same calendar-day sinusoid,
    // and only a frame running near UTC midnight could disagree by <0.4°.)
    const inv = earthMeshOf(root).quaternion.clone().invert();
    const tex = sceneSunState.dir.clone().applyQuaternion(inv);
    const observedDecl = (Math.asin(Math.max(-1, Math.min(1, tex.y))) * 180) / Math.PI;
    expect(
      Math.abs(observedDecl - solarDeclinationDeg(Date.now())),
      'sub-solar latitude is today’s declination',
    ).toBeLessThan(0.6);
  });

  it('keeps sun CONTINUITY across a model swap (does not re-seed from the new anchor)', () => {
    // Pin (c) — SWAP SEMANTICS, as-traced. On an anchor re-arm WITH a
    // previous anchor (`prev === true`), the sun branch advances the OLD
    // sun anchor by the scene-time delta instead of seeding from the new
    // spacecraft's live longitude. That is the documented intent, stated
    // twice in the production comments: "Re-armed with the CURRENT sun
    // longitude on anchor change so the terminator never jumps when the
    // user switches preview speed" (sunAnchorRef declaration) and
    // "keep continuity: current sun lon = old anchor drifted to now"
    // (the branch itself). Re-seeding from the new lon on swap would snap
    // the terminator by the anchor difference — the defect this branch
    // exists to prevent. This pin documents and locks that semantics: if a
    // future edit decides swap SHOULD re-seed, this test — not silence —
    // is where the decision changes.
    //
    // The reviewer-traced hazard is the mirror image: a NaN→finite SWAP
    // (key change while telemetry is NaN, first finite frame after) takes
    // the CONTINUITY branch, not the first-frame seed. That is correct for
    // a swap (prev anchor exists) — the genuine wedge would be the
    // first-frame NaN case taking continuity from the {0,0} init, pinned
    // by the sun-seed test above.
    const stateRef = mountEnv('lvlh', 1);
    const line = trailLine(root);
    expect(line).toBeInstanceOf(THREE.Line); // sentinel: the trail really mounted

    // Model A anchors at lon -93.7, t=0: sun seeded at noon, -93.7°.
    drive(stateRef, 0);
    drive(stateRef, 10);
    expect(sceneSunState.live, 'sun live under model A').toBe(true);

    // Swap to model B (live lon 40°) at t=30. Continuity: the sun anchor is
    // the OLD one drifted by (30 - 0)s of scene time:
    //   -93.7 - 15·(30/3600) ≈ -93.825°
    // Re-seeding from B would read ≈40° — 134° away, unmissable.
    stateRef.current = {
      ...stateRef.current,
      missionTimeSeconds: 30,
      spacecraftModel: makeModel('trail-model-B'),
      longitudeDeg: 40.0,
    };
    h.r!.frame(0.016);

    const expectedContinuityLon = oracleSunLonDeg(-93.7, 0, 30);
    const observed = observedSunLonDeg(root);
    expect(
      Math.abs(lonDeltaDeg(observed, expectedContinuityLon)),
      `sub-solar longitude keeps continuity from the OLD anchor on swap ` +
        `(observed ${observed.toFixed(3)}°, expected ${expectedContinuityLon.toFixed(3)}°; ` +
        `a live-lon re-seed would read ≈40°)`,
    ).toBeLessThan(0.5);
  });

  it('clears a pre-seeded trail on the NaN swap frame itself, before any finite telemetry returns', () => {
    // Pin-gap (b) — TRAIL-CLEAR DISCRIMINATION. The existing NaN-swap pin
    // flips the model AND goes NaN in the same frame: its count goes 2 → 0
    // while ALREADY holding the same model B — wait, no: it swaps A→C and
    // the count DOES drop 2 → 0 on the NaN frame, which discriminates the
    // clear (an uncleared ring would still read 2 until a sample lands).
    // What it does NOT discriminate is WHEN the clear runs relative to the
    // finite guard: moving the clear inside `if (lonFinite)` (the
    // regression shape the contract pin's brace slice exists to catch at
    // source level) leaves count==2 on the NaN frame, and the first finite
    // frame then re-enters the re-arm block (key still unconsumed), clears,
    // and seeds 1 point — indistinguishable from correct behaviour at the
    // recovery frame alone.
    //
    // The discriminating assert is therefore ON THE NaN FRAME: with ≥1
    // pre-seeded point under the SAME (old) key, a NaN swap frame must
    // already read count==0. Correct: clear runs unconditionally in the
    // re-arm block, which is re-entered on every unconsumed-key frame.
    // Regressed (clear inside lonFinite): count stays at the pre-seeded
    // value until the first finite frame.
    const stateRef = mountEnv('lvlh', 1);
    const line = trailLine(root);
    expect(line).toBeInstanceOf(THREE.Line); // sentinel: the trail really mounted

    // Pre-seed ≥1 point under model A (same key as the frames below).
    drive(stateRef, 0);
    drive(stateRef, 10);
    expect(trailDrawCount(line), 'two pre-seeded points under model A').toBe(2);

    // NaN swap frame (new model, NaN telemetry): the clear must run HERE.
    stateRef.current = {
      ...stateRef.current,
      missionTimeSeconds: 20,
      spacecraftModel: makeModel('trail-model-C'),
      latitudeDeg: Number.NaN,
      longitudeDeg: Number.NaN,
    };
    h.r!.frame(0.016);
    expect(
      trailDrawCount(line),
      'pre-seeded points cleared ON the NaN swap frame (not deferred to the first finite frame)',
    ).toBe(0);

    // First finite frame under model C (live lon -93.7 — deliberately the
    // SAME longitude as model A's anchor, so the only thing that can
    // distinguish "cleared then seeded" from "retained then appended" is
    // the COUNT; the recovery frame is t=30, inside the 10 s cadence from
    // the pre-seed's lastSampleT=10 only if the ring was retained).
    stateRef.current = {
      ...stateRef.current,
      missionTimeSeconds: 30,
      latitudeDeg: 45.1,
      longitudeDeg: -93.7,
    };
    h.r!.frame(0.016);
    expect(trailDrawCount(line), 'recovery seeds exactly one point (clear ran, nothing retained)').toBe(1);
    const arr = trailPositions(line);
    expectTrailVertex(
      arr,
      0,
      45.1,
      oracleSceneLongitudeDeg(-93.7, 30, 95, 1),
      'the single recovery vertex is the t=30 oracle point',
    );
  });

  it('places the sub-satellite dot on the anchor texel once latitude turns finite (finite-lon/NaN-lat first frame)', () => {
    // LOW defect — DOT PLACEMENT GATED SOLELY ON THE KEY CHANGE. On a
    // finite-lon/NaN-lat first frame the key is consumed and lonAnchor
    // arms, but latAnchorRef keeps its init 0 (the finite-lat capture is
    // skipped), and the dot is placed THAT frame at (0°, lon) — the
    // equator texel. The next finite-lat frame does not re-arm (the key is
    // consumed), so nothing ever re-places the dot: it sits ~45° off the
    // true sub-point for the session while the trail (which samples LIVE
    // lat every point) recovers immediately.
    //
    // The fix captures the first finite latitude under the consumed key and
    // re-places the dot from it. Discriminating version: live lat 45.1°,
    // anchor lon -93.7° — an equator-parked dot (init lat 0) or an unplaced
    // dot (origin) are both ~45°/a full radius away from the oracle texel.
    const stateRef = mountEnv('lvlh', 1);
    const line = trailLine(root);
    const dot = subSatDot(root);
    expect(dot).toBeInstanceOf(THREE.Mesh); // sentinel: the dot really mounted
    expect(line).toBeInstanceOf(THREE.Line); // sentinel: the trail really mounted

    // First frame: finite longitude, NaN latitude (a seek slot that lost
    // latitude only). The key IS consumed (lonFinite) and the globe latch
    // never flips (computeGlobeQuaternion rejects the NaN texel), so the
    // dot placement block — inside the latch — cannot run yet either.
    stateRef.current = {
      ...stateRef.current,
      missionTimeSeconds: 0,
      latitudeDeg: Number.NaN,
      longitudeDeg: -93.7,
    };
    h.r!.frame(0.016);

    // The dot must NOT sit on the equator texel (0°, -93.7°) — the
    // init-lat park. Absent (still at the mesh origin, fail-safe) is the
    // correct state until a finite latitude exists to place it from.
    const equatorTexel = oracleSkinPoint(0, -93.7);
    const distToEquator = Math.hypot(
      dot.position.x - equatorTexel[0],
      dot.position.y - equatorTexel[1],
      dot.position.z - equatorTexel[2],
    );
    expect(
      distToEquator,
      'dot NOT parked on the equator texel while latitude is NaN',
    ).toBeGreaterThan(1.0);

    // First finite-latitude frame (same key — no re-arm): the dot must now
    // sit EXACTLY on the anchor texel (45.1°, -93.7°), the oracle point.
    // Pre-fix this stays at the origin (placement frame missed) or on the
    // equator (init-lat park) for the whole session.
    stateRef.current = {
      ...stateRef.current,
      missionTimeSeconds: 10,
      latitudeDeg: 45.1,
      longitudeDeg: -93.7,
    };
    h.r!.frame(0.016);
    const anchorTexel = oracleSkinPoint(45.1, -93.7);
    expect(dot.position.x, 'dot x on the anchor texel').toBeCloseTo(anchorTexel[0], 4);
    expect(dot.position.y, 'dot y on the anchor texel').toBeCloseTo(anchorTexel[1], 4);
    expect(dot.position.z, 'dot z on the anchor texel').toBeCloseTo(anchorTexel[2], 4);
    expectVec3Finite(dot.position, 'dot position finite after latitude recovery');

    // And it STAYS on the anchor texel (static in the skin frame between
    // re-arms): a later frame must not move it.
    drive(stateRef, 20);
    expect(dot.position.x, 'dot x static after placement').toBeCloseTo(anchorTexel[0], 4);
    expect(dot.position.y, 'dot y static after placement').toBeCloseTo(anchorTexel[1], 4);
    expect(dot.position.z, 'dot z static after placement').toBeCloseTo(anchorTexel[2], 4);
  });

  it('re-places the dot from the new anchor’s latitude after a finite-lon/NaN-lat SWAP frame', () => {
    // The swap variant of the same defect: model A places the dot at
    // (45.1°, -93.7°). A swap to model B whose first frame has finite lon
    // (40°) but NaN lat consumes B's key, arms lon B, keeps latAnchor at
    // A's 45.1° (the finite-lat capture is skipped), and — pre-fix — places
    // the dot at (staleLatA, lonB), a texel belonging to NEITHER model.
    // When B's latitude (say -20°) arrives under the consumed key, the dot
    // must re-place at B's anchor texel ( affected: (-20°, 40°) ).
    const stateRef = mountEnv('lvlh', 1);
    const line = trailLine(root);
    const dot = subSatDot(root);
    expect(dot).toBeInstanceOf(THREE.Mesh); // sentinel: the dot really mounted
    expect(line).toBeInstanceOf(THREE.Line); // sentinel: the trail really mounted

    // Model A: dot placed on A's anchor texel (capture after a finite frame
    // inside the latch — the placement frame itself runs before
    // globeQuatValid flips; see the NaN-swap pin above).
    drive(stateRef, 0);
    drive(stateRef, 10);
    const texelA = oracleSkinPoint(45.1, -93.7);
    expect(dot.position.y, 'dot on model A texel (y)').toBeCloseTo(texelA[1], 4);

    // Swap frame: finite lon 40°, NaN lat. Key consumed, lon arms at 40°,
    // latAnchor stays A's 45.1°. The dot must NOT move to the mixed texel
    // (45.1°, 40°) on this frame.
    stateRef.current = {
      ...stateRef.current,
      missionTimeSeconds: 20,
      spacecraftModel: makeModel('trail-model-B'),
      latitudeDeg: Number.NaN,
      longitudeDeg: 40.0,
    };
    h.r!.frame(0.016);
    const mixedTexel = oracleSkinPoint(45.1, 40.0);
    const distToMixed = Math.hypot(
      dot.position.x - mixedTexel[0],
      dot.position.y - mixedTexel[1],
      dot.position.z - mixedTexel[2],
    );
    expect(
      distToMixed,
      'dot NOT moved to the mixed (staleLatA, lonB) texel on the NaN-lat swap frame',
    ).toBeGreaterThan(1.0);

    // B's latitude arrives (-20°) under the consumed key: the dot must
    // re-place at B's anchor texel (-20°, 40°).
    stateRef.current = {
      ...stateRef.current,
      missionTimeSeconds: 30,
      latitudeDeg: -20.0,
      longitudeDeg: 40.0,
    };
    h.r!.frame(0.016);
    const texelB = oracleSkinPoint(-20.0, 40.0);
    expect(dot.position.x, 'dot x on model B texel').toBeCloseTo(texelB[0], 4);
    expect(dot.position.y, 'dot y on model B texel').toBeCloseTo(texelB[1], 4);
    expect(dot.position.z, 'dot z on model B texel').toBeCloseTo(texelB[2], 4);
  });

  it('clears the trail when mission time goes backwards under the same anchor key', () => {
    // Falsification pin (b) — BACKWARDS-TIME STALE TRAIL. The ring otherwise
    // clears only on an anchor-key change; on a seek/restore to an earlier
    // MET under the same model+compression the sample gate
    // `MET - lastSampleT >= 10` stays false until MET re-passes the old
    // lastSampleT, but the pre-seek FUTURE vertices stay drawn (and the
    // extrapolated longitude jumps). The restored point must start a fresh
    // line: future-branch vertices gone, trail re-forms from the restore.
    const stateRef = mountEnv('lvlh', 1);
    const line = trailLine(root);
    expect(line).toBeInstanceOf(THREE.Line); // sentinel: the trail really mounted

    drive(stateRef, 0);
    drive(stateRef, 10);
    drive(stateRef, 20);
    drive(stateRef, 30);
    expect(trailDrawCount(line), 'four future-branch points before the seek back').toBe(4);
    const arr = trailPositions(line);
    // Pre-seek sanity (independent oracle): the newest vertex is the t=30
    // extrapolated point of the -93.7° anchor.
    expectTrailVertex(
      arr,
      3,
      45.1,
      oracleSceneLongitudeDeg(-93.7, 30, 95, 1),
      'pre-seek newest vertex is the t=30 point',
    );

    // Seek/restore BACK to t=10 under the SAME model+compression (same
    // anchor key — no re-arm): the ring must clear and re-seed at the
    // restored point. Pre-fix this frame draws nothing new (gate false)
    // and the 4 future vertices survive.
    drive(stateRef, 10);
    expect(trailDrawCount(line), 'backwards MET clears the future-branch vertices').toBe(1);
    expectTrailVertex(
      arr,
      0,
      45.1,
      oracleSceneLongitudeDeg(-93.7, 10, 95, 1),
      're-seed vertex is the restored t=10 point, not a pre-seek future point',
    );

    // Forward behaviour after the restore is byte-identical to a fresh
    // trail: t=15 is inside the interval (no sample), t=20 re-forms the
    // line (second vertex at the t=20 extrapolated point).
    drive(stateRef, 15);
    expect(trailDrawCount(line), 'inside the interval after restore — no sample').toBe(1);
    drive(stateRef, 20);
    expect(trailDrawCount(line), 'trail re-forms forward from the restored point').toBe(2);
    expectTrailVertex(
      arr,
      1,
      45.1,
      oracleSceneLongitudeDeg(-93.7, 20, 95, 1),
      're-formed second vertex is the t=20 point',
    );
  });
});
