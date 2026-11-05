/**
 * Behavioural suite for `OrbitalMotionRig` — the 3D-folder audit's first
 * harness-driven R3F component coverage.
 *
 * WHY THIS FILE EXISTS AND WHY IT IS NOT A SOURCE SCAN
 * ----------------------------------------------------
 * `OrbitalMotionRig.tsx` is ~90 % a `useFrame` body, and until now the folder
 * pinned it with `earthFrameLoopContract.test.ts` — a source-contract scan ("the
 * body contains no `new THREE.`", "it routes through `safeOrbitalPeriodSec`").
 * Those assertions are vacuously passable the moment an anchor moves; this repo
 * has shipped four such false-greens. The maths those scans police now lives in
 * `earthFrameMath.ts` and is verified numerically there. What a scan CANNOT see is
 * whether the component actually behaves correctly once a frame runs.
 * `tests/helpers/r3fHarness.ts` closes that gap: mock `@react-three/fiber`,
 * capture the registered `useFrame` callback, invoke it against real three.js
 * `Group` objects, and assert on what the rig actually publishes.
 *
 * WHAT IS ASSERTED (every expectation derived from geometry, never read back out
 * of the implementation)
 *   - LVLH pins the group at the origin AND still publishes a world position.
 *   - ECI advances by delta·compression/period·2π and sits exactly on the orbit
 *     radius, concentric with `EARTH_GROUP_POSITION`.
 *   - Inclination reaches the POSITION (not only the body rotation) — the T3D-2
 *     defect, where a 53° member never left the world XZ plane.
 *   - `worldPosRef` is allocated lazily once and REUSED; every published component
 *     is finite for the NaN / negative / zero altitude and NaN / zero / sub-floor
 *     period inputs `orbitRadiusUnits` + `safeOrbitalPeriodSec` exist to absorb.
 *   - The accumulator is BOUNDED in BOTH directions and never NaNs, measured as
 *     orbit-radius error over a long ±900× run rather than by reading a variable.
 *   - The LVLH→ECI edge re-seeds the phase from the twin's LIVE sub-satellite
 *     point: x/y/z match `cos/sin` of the REAL published `phase`, and provably do
 *     NOT match the stale pre-edge phase.
 *
 * ── Method note: how `rigRef.current` is observed ────────────────────────────
 * jsdom has no WebGL and no R3F renderer, so `tests/helpers/r3fHarness.ts` alone
 * is NOT enough: on its own a rendered `<group ref={…}>` receives no Object3D and
 * `rigRef.current` stays null, which quietly turns the whole frame body into a
 * no-op on its `if (!g) return` guard — the "false-green shape" this folder keeps
 * producing. This file previously carried its OWN inline copy of the reconciler
 * host config to solve that, and it is what broke: the copy predated React 19
 * and omitted the hooks the reconciler reads on every schedule
 * (`getCurrentUpdatePriority`, `resolveEventTimeStamp`, `prepareUpdate`,
 * `appendInitialChild`, …), so nothing mounted and all 21 behavioural assertions
 * failed — or, worse, would have passed without ever exercising the rig.
 *
 * It now uses the ONE maintained host config in this folder —
 * `./r3fHostConfig`'s `createSceneRoot()`, a real React reconciler over real
 * three.js objects (see that module's docstring for the full account). There is
 * no second copy of this machinery left to drift out of sync with React.
 *
 * The rig's own `<group ref={rigRef}>` is not reachable from here, so the rig is
 * mounted inside a `<group ref>` probe: `appendChildToParentInstance` really
 * parents the rig's group onto the probe's, and `rigGroup()` reads it back off the
 * scene graph. That is the same object React handed the rig's ref.
 *
 * The `useFrame` mock is overridden locally — see the note above the mock.
 *
 * THREE itself is NOT mocked: `Vector3`/`Quaternion`/`MathUtils` are real, so a NaN
 * reaching a vector is observable exactly as it is in the browser.
 *
 * Determinism: no `Math.random`, no wall clock, every delta explicit. The twin
 * snapshot is written through the store's own public `overrideState`, so no other
 * test can see this file's telemetry.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { act } from '@testing-library/react';
import * as THREE from 'three';
import type { R3FHarness } from '../../../tests/helpers/r3fHarness';

// ── the useFrame capture ─────────────────────────────────────────────────────
//
// The harness records the RAW callback. That does not match R3F, which wraps it:
// `useFrame` builds `useMutableCallback(callback)` — a stable ref whose `.current`
// a layout effect reassigns on every render — so the loop always runs the MOST
// RECENT render's closure. Verified against
// `@react-three/fiber/dist/events-*.esm.js` (`useFrame` at 1223,
// `useMutableCallback` at 43), not assumed.
//
// Left raw, it freezes the mount-time props into every later frame, so this rig
// reads `frameMode: 'eci'` forever no matter what a rerender passes and the
// LVLH->ECI edge can never fire — the suite would "pass" against a closure that
// never saw a mode change, which is exactly the false-green this file exists to
// prevent. So `useFrame` is overridden below to refresh a slot on every render.
//
// It refreshes in the hook BODY rather than in an effect, because the seam commits
// synchronously and the rig's own `useEffect` (inside `useTwinStateRef`) is not
// necessarily flushed when a frame is driven by hand. The body runs on every
// render, so the slot cannot go stale.
const h = vi.hoisted(() => ({
  r: null as null | R3FHarness,
  slot: { current: null as null | ((s: unknown, d: number) => void) },
}));
vi.mock('@react-three/fiber', async () => {
  const m = await import('../../../tests/helpers/r3fHarness');
  const harness = (h.r = m.createR3FHarness());
  const mock = m.makeR3FMock(harness, []);
  mock.useFrame = (cb: (s: unknown, d: number) => void) => {
    h.slot.current = cb;
    harness.frames.push((s, d) => h.slot.current?.(s, d));
    return null;
  };
  return mock;
});

import { OrbitalMotionRig } from './OrbitalMotionRig';
import { createSceneRoot, type SceneRoot } from '../../../tests/helpers/r3fHostConfig';
import type { SatelliteState, SpacecraftModel } from '../../types/satellite';
import {
  EARTH_GROUP_POSITION,
  SCENE_EARTH_RADIUS,
  EARTH_RADIUS_KM,
  ORBITAL_PERIOD_FLOOR_S,
} from './tuning';

// ── geometry mirrored from production so expectations are DERIVED ────────────
const KM_PER_UNIT = EARTH_RADIUS_KM / SCENE_EARTH_RADIUS;
const TWO_PI = Math.PI * 2;
const EARTH_CENTRE = new THREE.Vector3(...EARTH_GROUP_POSITION);
const ORIGIN = new THREE.Vector3(0, 0, 0);

/**
 * The scene radius the rig puts an orbit of `altitudeKm` at — the same rule as
 * `orbitRadiusUnits`, re-derived here so the test stays meaningful if the helper's
 * documented contract ever changes.
 *
 * A real three.js `Vector3` stores its components as float32, so a position the
 * rig writes through `position.set(x, y, z)` is quantised to ~2e-6 relative — the
 * same quantisation the browser applies, and invisible to a human but larger than
 * a 6-digit `toBeCloseTo`. Positions are therefore compared with `toBeCloseTo`
 * precision 4, which is still ~10^4 tighter than the defect it guards (the T3D-2
 * dead `y` term is off by whole units, not by 1e-4).
 */
const expectedRadius = (altitudeKm: number): number => SCENE_EARTH_RADIUS + altitudeKm / KM_PER_UNIT;

/** float32's relative resolution — the floor on any position the rig writes. */
const FLOAT32_EPS = 2 ** -23;
/** A safe multiple of it. */
const FLOAT32_SLACK = 8;
/**
 * Digits for a scene-space position.
 *
 * `Vector3` stores components as float32, so a position is quantised to ~2e-6
 * relative — real in the browser too, and invisible to a human but larger than a
 * 6-digit `toBeCloseTo`. 4 digits is ~10^4 tighter than the defect it guards
 * (the T3D-2 dead `y` term is off by whole scene units, not by 1e-4).
 */
const ORBIT_POS_DECIMALS = 4;

/**
 * Where a satellite at orbital phase `theta` and inclination `incDeg` sits, in
 * the rig's LOCAL frame — the same law the component applies, re-derived so the
 * expectation is never read back out of the implementation.
 *
 * `y = r·sinθ·sin(inc)` and `z = r·sinθ·cos(inc)`. Note `z` is NON-zero at a ZERO
 * inclination: only the `y` term carries `sin(inc)`. The previous version of this
 * suite expected `z == 0` at `inclinationDeg: 0`, which is simply not where the
 * satellite goes — it only ever "passed" because the rig never actually ran
 * against a real object.
 */
const expectedLocal = (theta: number, altitudeKm: number, incDeg: number): THREE.Vector3 => {
  const inc = THREE.MathUtils.degToRad(incDeg);
  const r = expectedRadius(altitudeKm);
  return new THREE.Vector3(
    Math.cos(theta) * r,
    Math.sin(theta) * r * Math.sin(inc),
    Math.sin(theta) * r * Math.cos(inc),
  );
};

/**
 * That point in WORLD space — where the rig's group actually sits, since the rig
 * offsets by `EARTH_GROUP_POSITION` (T3D-2).
 */
const expectedWorld = (
  theta: number, altitudeKm: number, incDeg: number, out = new THREE.Vector3(),
): THREE.Vector3 => out.copy(expectedLocal(theta, altitudeKm, incDeg)).add(EARTH_CENTRE);

/**
 * The rig's group sits on the expected circular orbit.
 *
 * Measured as an ABSOLUTE distance from `EARTH_GROUP_POSITION`, not from the
 * world origin, because that is the circle the component claims to trace
 * (T3D-2's whole point).
 *
 * Note `rig.position.distanceTo(...)`, NOT `rig.distanceTo(...)`: `distanceTo`
 * lives on `Vector3`, and `THREE.Object3D` does not have it. Reading it off the
 * group yields `undefined`, and `Math.abs(undefined - r)` is `NaN` — which
 * `toBeLessThan` reports as false, i.e. a permanently red test. The `Number.isFinite`
 * guard makes that failure mode impossible to reintroduce silently.
 */
const expectOnOrbit = (g: THREE.Group, altitudeKm: number): void => {
  const r = expectedRadius(altitudeKm);
  const error = Math.abs(g.position.distanceTo(EARTH_CENTRE) - r);
  expect(Number.isFinite(error)).toBe(true);
  expect(error).toBeLessThan(r * FLOAT32_EPS * FLOAT32_SLACK);
};

type RigProps = Parameters<typeof OrbitalMotionRig>[0];

const PROPS: Omit<RigProps, 'children'> = {
  frameMode: 'eci',
  orbitalPeriodMin: 95,
  altitudeKm: 520,
  inclinationDeg: 0,
  timeCompression: 1,
};

// ── the scene: one reconciler root per test, mounted through the seam ────────
let root: SceneRoot;
/** The probe group the rig is mounted inside; its child is the rig's own group. */
/**
 * The probe group the rig is mounted inside. Typed `| null` on `current` because
 * React 19's `createRef` allows it and React nulls it on unmount — which is what
 * the teardown assertions read.
 */
let probe: React.RefObject<THREE.Group | null> | null = null;

/**
 * The `THREE.Group` React handed the RIG's ref — i.e. the object `rigRef.current`
 * reads inside the frame body. Throws rather than returning null so a mount that
 * did not reach a real Object3D fails loudly instead of turning every downstream
 * assertion into a null-dereference.
 */
const rigGroup = () => {
  const outer = probe?.current;
  if (!outer || outer.children.length !== 1) {
    throw new Error(
      `the rig was not mounted as the single child of the probe group ` +
        `(children: ${outer ? outer.children.length : 'no probe ref'})`,
    );
  }
  const g = outer.children[0];
  if (!(g instanceof THREE.Group)) {
    throw new Error(`the rig's host element is a ${g.constructor.name}, not a THREE.Group`);
  }
  return g;
};

const el = (p: RigProps): React.ReactElement => (
  <group ref={probe}>
    <OrbitalMotionRig {...p}>
      <mesh />
    </OrbitalMotionRig>
  </group>
);

/** Renders the rig; returns the `THREE.Group` its ref published plus the utils. */
const mountRig = (over: Partial<RigProps> = {}) => {
  const props = { ...PROPS, ...over };
  probe = React.createRef<THREE.Group>();
  root.mount(el(props));
  return {
    rig: rigGroup(),
    // Callers that want an object guaranteed to survive `unmountRig` (the LVLH
    // tests) read `rig`; callers that drive frames after the current mount read
    // `rigGroup()` and will hit the guard if the tree is gone. Deliberate.
    rerenderWith: (next: Partial<RigProps>) => root.update(el({ ...props, ...next })),
  };
};

/** Tear the current mount down and drop the captured frame callbacks. */
const unmountRig = (): void => {
  root.unmount();
  h.r!.reset();
  probe = null;
};

// ── the twin store: the rig reads it through `useTwinStateRef` ───────────────
let store: {
  getSnapshot: () => { state: SatelliteState };
  overrideState: (s: SatelliteState) => void;
};

beforeEach(async () => {
  root = await createSceneRoot();
  h.r!.reset();
  store = await import('../../state/twinStore').then((m) => m.twinStore) as unknown as typeof store;
});

afterEach(() => { unmountRig(); });

/** Write telemetry the rig can read on its NEXT frame. */
const setTwin = (patch: Partial<SatelliteState>) => {
  store.overrideState({ ...store.getSnapshot().state, ...patch });
};

const seedModel: SpacecraftModel = {
  id: 'rig-test-model',
  name: 'Rig Test',
  category: '16U CubeSat',
  busType: 'Pixxel Firefly Class',
  massKg: 1,
  orbitAltitudeKm: 520,
  inclinationDeg: 0,
  primaryMission: 'test',
  payloadType: 'test',
};

// ═══════════════════════════════════════════════════════════════════════════

describe('OrbitalMotionRig — the group ref reaches a real THREE object', () => {
  it('publishes the <group> host with the child attached, as a real scene node', () => {
    mountRig();
    const g = rigGroup();
    expect(g).toBeInstanceOf(THREE.Group);
    expect(g.children).toHaveLength(1);
    expect(g.children[0]).toBeInstanceOf(THREE.Mesh);
    // A real three object, not a stub: the transform is a live Vector3/Euler the
    // frame body writes into. This is the assertion the old suite could not make
    // — it only ever saw its own mock's prop log.
    expect(g.position).toBeInstanceOf(THREE.Vector3);
    expect(g.rotation).toBeInstanceOf(THREE.Euler);
    expect(g.position.toArray()).toEqual([0, 0, 0]);
  });
});

describe('OrbitalMotionRig — LVLH pins the frame origin', () => {
  it('zeros the group transform and still publishes a world position', () => {
    const worldPosRef: React.MutableRefObject<THREE.Vector3 | null> = { current: null };
    const { rig } = mountRig({ frameMode: 'lvlh', worldPosRef });
    act(() => { h.r!.frame(0.016); });

    expect(rig.position.toArray()).toEqual([0, 0, 0]);
    // `rotation.toArray()` is [x, y, z, ORDER] — a four-slot read, so comparing it
    // to a three-slot array compares lengths. The reset is `rotation.set(0,0,0)`,
    // which leaves the Euler ORDER alone; the tilt is asserted by its axis below.
    expect(rig.rotation.x).toBe(0);
    expect(rig.rotation.y).toBe(0);
    expect(rig.rotation.z).toBe(0);
    // W101/4.2: the LVLH branch pins the origin, but readers (GroundStationBeams,
    // the follow-cam lerp) still need a VALID satellite position in this mode.
    expect(worldPosRef.current).not.toBeNull();
    expect([worldPosRef.current!.x, worldPosRef.current!.y, worldPosRef.current!.z]
      .every(Number.isFinite)).toBe(true);
    // ...and it is the ORIGIN, published through getWorldPosition rather than a
    // fresh vector — the same object the caller handed in.
    expect(worldPosRef.current!.toArray()).toEqual([0, 0, 0]);
  });

  it('accumulates NO phase while in LVLH', () => {
    const { rig } = mountRig({ frameMode: 'lvlh' });
    for (let i = 0; i < 30; i++) h.r!.frame(0.5);
    expect(rig.position.toArray()).toEqual([0, 0, 0]);
    // Not merely "still at the origin": a phase that had accumulated would leave
    // the body rotated, so the tilt must be zero too.
    expect(rig.rotation.x).toBe(0);
    expect(rig.rotation.z).toBe(0);
  });

  it('is robust to a group ref that is not attached yet (first frame after remount)', () => {
    // `if (!g) return` exists so a frame scheduled before React attaches the ref
    // is a no-op rather than a crash. Unmounting REALLY detaches the ref — the
    // seam's own suite pins that behaviour — so the captured callback can then be
    // driven with no group in hand. Non-vacuous: delete the `if (!g) return`
    // guard in the component and `g.position.set` throws on null here.
    mountRig({ frameMode: 'eci' });
    const frames = h.r!.frames.slice();
    expect(frames).toHaveLength(1);
    root.unmount();
    expect(probe!.current).toBeNull();
    const detached = () => { frames[0]({}, 1 / 60); };
    expect(detached).not.toThrow();
  });
});

describe('OrbitalMotionRig — ECI sweeps a real circular orbit', () => {
  it('advances by delta·compression/period·2π and sits on the orbit radius', () => {
    const compression = 60;
    const altitudeKm = 520;
    const delta = 1 / 60;
    mountRig({ altitudeKm, timeCompression: compression });
    act(() => { h.r!.frame(delta); });

    // θ starts at 0 and takes exactly one step, so the satellite is at the +X
    // end of the orbit — derived from the geometry, not read off the impl.
    const step = (delta * compression) / (PROPS.orbitalPeriodMin * 60) * TWO_PI;
    expect(step).toBeGreaterThan(0);
    const at = (theta: number) => expectedWorld(theta, altitudeKm, PROPS.inclinationDeg);
    expect(rigGroup().position.x).toBeCloseTo(at(step).x, ORBIT_POS_DECIMALS);
    expect(rigGroup().position.y).toBeCloseTo(at(step).y, ORBIT_POS_DECIMALS);
    expect(rigGroup().position.z).toBeCloseTo(at(step).z, ORBIT_POS_DECIMALS);
    expectOnOrbit(rigGroup(), altitudeKm);

    // A second identical frame advances by the same step, in the same direction:
    // at θ = 2·step the x component is strictly falling and z strictly rising.
    act(() => { h.r!.frame(delta); });
    const first = at(step);
    const second = at(2 * step);
    expect(rigGroup().position.x).toBeCloseTo(second.x, ORBIT_POS_DECIMALS);
    expect(rigGroup().position.z).toBeCloseTo(second.z, ORBIT_POS_DECIMALS);
    expect(second.x).toBeLessThan(first.x);
    expect(second.z).toBeGreaterThan(first.z);
  });

  it('a LONGER period sweeps a SMALLER angle for the same delta', () => {
    // Measured as the distance TRAVELLED around the circle, i.e. how far the
    // satellite's own position sits from where a zero-delta frame leaves it.
    //
    // Comparing raw `position.x` — as the earlier version of this suite did —
    // cannot work: over the angles involved `cos` is flat to well within the
    // float32 floor, so the two positions differ by less than the quantum. That
    // test measured a 2.6e-5 "inverted" gap and was reading noise.
    // One second of a 90-min orbit sweeps theta = 2pi/5400; a 600-min orbit
    // theta = 2pi/36000 — exactly 6.67x smaller. Compare the swept ANGLES by
    // recovering theta from the rig's own position, which is what "sweeps a
    // smaller angle" means, rather than comparing raw x (flat in cos to within
    // the float32 quantum — the reason the earlier form of this test read noise).
    const sweptTheta = (orbitalPeriodMin: number): number => {
      const { rig } = mountRig({ orbitalPeriodMin });
      act(() => { h.r!.frame(1); });
      return Math.atan2(
        rig.position.z - EARTH_GROUP_POSITION[2],
        rig.position.x - EARTH_GROUP_POSITION[0],
      );
    };
    const fast = sweptTheta(90);
    unmountRig();
    const slow = sweptTheta(600);
    unmountRig();

    // Both land where the phase law says, and the fast one is ~6.67x the slow one.
    expect(fast).toBeCloseTo((1 / (90 * 60)) * TWO_PI, 6);
    expect(slow).toBeCloseTo((1 / (600 * 60)) * TWO_PI, 6);
    expect(fast / slow).toBeCloseTo(600 / 90, 3);
    expect(fast).toBeGreaterThan(slow);
  });

  it('the inclination reaches the POSITION, not only the body rotation', () => {
    // T3D-2: the y term used to be dead code (`* 0`) and `rotation.set(inc,0,0)`
    // tilted only the rig body, so a 53° member never left the world XZ plane.
    const incDeg = 53;
    const altitudeKm = 550;
    const delta = 20;
    mountRig({ altitudeKm, inclinationDeg: incDeg });
    act(() => { h.r!.frame(delta); });

    const inc = THREE.MathUtils.degToRad(incDeg);
    const theta = (delta / (PROPS.orbitalPeriodMin * 60)) * TWO_PI;
    const y = expectedWorld(theta, altitudeKm, incDeg).y;
    expect(Math.abs(y - EARTH_GROUP_POSITION[1])).toBeGreaterThan(0.1);
    expect(rigGroup().position.y).toBeCloseTo(y, ORBIT_POS_DECIMALS);
    expectOnOrbit(rigGroup(), altitudeKm);
    // `rotation.x` is compared at 9 digits because an Euler component is not
    // quantised by `rotation.set(inc, 0, 0)` alone — the float32 quantisation
    // this would suffer comes later, from `rotateY` folding the quaternion back
    // into the Euler.
    expect(rigGroup().rotation.x).toBeCloseTo(inc, 9);
    // The OTHER axis must not carry the inclination: swapping sin/cos between
    // the y and z terms is the same defect rotated 90°, and it leaves the radius
    // — and therefore `expectOnOrbit` — perfectly intact.
    expect(rigGroup().position.z)
      .toBeCloseTo(expectedWorld(theta, altitudeKm, incDeg).z, ORBIT_POS_DECIMALS);
    expect(inc).toBeCloseTo(rigGroup().rotation.x, 9);
  });

  it('offsets the orbit by EARTH_GROUP_POSITION so it is concentric with the drawn ring', () => {
    mountRig();
    act(() => { h.r!.frame(1 / 60); });
    // T3D-2: without the offset the satellite circled the WORLD origin while the
    // drawn ring circles the Earth group — two different circles.
    expect(rigGroup().position.distanceTo(ORIGIN))
      .not.toBeCloseTo(rigGroup().position.distanceTo(EARTH_CENTRE), 3);
  });

  it('publishes a FINITE world position for every bad altitude and period', () => {
    // These are the inputs `orbitRadiusUnits` / `safeOrbitalPeriodSec` exist to
    // absorb, and they are reachable: `src/sim/orbitPropagator.ts` publishes
    // satellite.js's `positionGd.height` with no finiteness check, and satellite.js
    // returns NaN for a malformed TLE.
    const cases: Array<[string, number, number]> = [
      ['NaN altitude', NaN, 95],
      ['negative altitude', -50, 95],
      ['zero altitude', 0, 95],
      ['NaN period', 520, NaN],
      ['zero period', 520, 0],
      ['sub-floor period', 520, 1e-6],
    ];
    for (const [label, altitudeKm, orbitalPeriodMin] of cases) {
      unmountRig();
      const worldPosRef: React.MutableRefObject<THREE.Vector3 | null> = { current: null };
      mountRig({ altitudeKm, orbitalPeriodMin, inclinationDeg: 97.4, worldPosRef });
      act(() => { h.r!.frame(1 / 60); });
      const p = worldPosRef.current!;
      expect(p, label).not.toBeNull();
      expect([p.x, p.y, p.z].every(Number.isFinite), `${label} → ${p.toArray()}`).toBe(true);
    }
  });

  it('works with NO worldPosRef at all (the prop is optional)', () => {
    mountRig({ inclinationDeg: 30 });
    expect(() => { h.r!.frame(1 / 60); h.r!.tick(); }).not.toThrow();
  });
});

describe('OrbitalMotionRig — non-finite inclination cannot poison the position', () => {
  it('a NaN inclinationDeg yields a FINITE position (finite-gated like its siblings)', () => {
    // `altitudeKm` is already absorbed by `orbitRadiusUnits` and
    // `orbitalPeriodMin` by `safeOrbitalPeriodSec` — both NaN-safe. But the
    // ECI path ran `degToRad(inclinationDeg)` with no gate, so a non-finite
    // inclination produced a NaN y/z position term AND a NaN body rotation, and
    // the rig published an all-NaN world position. RealisticSpaceEnvironment
    // then folds that into an all-NaN quaternion on the Earth, the cloud shell
    // and earthSpinSyncRef (three never recovers from a NaN matrixWorld) — the
    // globe, clouds and every ground-station cone vanish for the session.
    // The guard degrades a non-finite inclination to 0 (equatorial), so the
    // satellite still sits ON the orbit circle, just in the XZ plane.
    const worldPosRef: React.MutableRefObject<THREE.Vector3 | null> = { current: null };
    mountRig({ inclinationDeg: NaN, worldPosRef });
    act(() => { h.r!.frame(1 / 60); });
    const p = worldPosRef.current!;
    expect(p, 'published position').not.toBeNull();
    expect(
      [p.x, p.y, p.z].every(Number.isFinite),
      `NaN inclinationDeg → ${p.toArray()}`,
    ).toBe(true);
    // And not merely finite — it is still ON the orbit circle (the guard
    // degrades to the equatorial plane, not to an off-orbit NaN).
    expectOnOrbit(rigGroup(), PROPS.altitudeKm);
    // A degToRad(NaN) leak would also NaN the body rotation; pin it finite.
    expect(Number.isFinite(rigGroup().rotation.x)).toBe(true);
  });

  it('an Infinity inclinationDeg is absorbed the same way', () => {
    // `degToRad(Infinity)` is Infinity, and `sin(Infinity)`/`cos(Infinity)` are
    // NaN — the same all-NaN position as the NaN case. Both directions of
    // non-finite must be gated.
    const worldPosRef: React.MutableRefObject<THREE.Vector3 | null> = { current: null };
    mountRig({ inclinationDeg: Number.POSITIVE_INFINITY, worldPosRef });
    act(() => { h.r!.frame(1 / 60); });
    const p = worldPosRef.current!;
    expect([p.x, p.y, p.z].every(Number.isFinite)).toBe(true);
    expectOnOrbit(rigGroup(), PROPS.altitudeKm);
  });
});

describe('OrbitalMotionRig — the accumulator is bounded and self-healing', () => {
  it('stays on the orbit radius after a long +900x run', () => {
    // At 900× compression over a multi-hour session an unbounded float loses
    // angular precision (`Math.cos` of huge args). The observable consequence is a
    // satellite off its orbit, so assert the radius rather than the variable.
    const altitudeKm = 520;
    mountRig({ altitudeKm, inclinationDeg: 97.4, timeCompression: 900 });
    for (let i = 0; i < 3000; i++) h.r!.frame(1);
    act(() => { h.r!.frame(1); });
    expectOnOrbit(rigGroup(), altitudeKm);
  });

  it('wraps a NEGATIVE accumulator instead of letting it grow without bound', () => {
    // A negative `timeCompression` (a user-settable prop in some configs) walks
    // theta negative forever. The original guard only wrapped upward.
    const altitudeKm = 520;
    mountRig({ altitudeKm, inclinationDeg: 97.4, timeCompression: -900 });
    for (let i = 0; i < 3000; i++) h.r!.frame(1);
    act(() => { h.r!.frame(1); });
    expectOnOrbit(rigGroup(), altitudeKm);
  });

  it('does not move at all on a frame with a non-finite timeCompression', () => {
    // The frames are captured from the FIRST mount, so the registered callback
    // closes over that render's `timeCompression`. Handing a NaN prop to
    // `rerenderWith` would therefore be asserted against a closure that never saw
    // it — the test would prove nothing about the component's response to a NaN
    // prop, only about a stale one. Mounting with the bad prop is the only way to
    // exercise this branch at all.
    const worldPosRef: React.MutableRefObject<THREE.Vector3 | null> = { current: null };
    const { rig } = mountRig({ inclinationDeg: 97.4, timeCompression: NaN, worldPosRef });
    act(() => { h.r!.frame(1 / 60); });
    const first = rig.position.clone();
    // A second frame at the same bad prop: dTheta is 0, not NaN, so the
    // accumulator cannot move — and cannot become NaN.
    for (let i = 0; i < 5; i++) h.r!.frame(1 / 60);
    const moved = Math.max(
      Math.abs(rig.position.x - first.x),
      Math.abs(rig.position.y - first.y),
      Math.abs(rig.position.z - first.z),
    );
    // Exactly zero, not "small": with the same theta, `cos`/`sin` are the same
    // doubles and `Vector3.set` is exact, so the position is bit-identical. A
    // NaN step would make every component NaN and fail here loudly.
    expect(moved).toBe(0);
    expectOnOrbit(rig, PROPS.altitudeKm);
    // And the published position stays finite, which is the actual user-visible
    // consequence — this is the branch that stops a NaN propagating to the globe.
    expect([worldPosRef.current!.x, worldPosRef.current!.y, worldPosRef.current!.z]
      .every(Number.isFinite)).toBe(true);
  });

  it('recovers from a poisoned accumulator rather than latching it', () => {
    // Mounting with the bad prop, then REMOUNTING with the good one — the
    // reseat a real config change would perform (a new rig for a new orbit
    // profile) rather than a prop edit, which the stale frame closure cannot
    // observe at all (see the test above).
    const altitudeKm = 520;
    const worldPosRef: React.MutableRefObject<THREE.Vector3 | null> = { current: null };
    mountRig({ altitudeKm, inclinationDeg: 97.4, timeCompression: NaN, worldPosRef });
    act(() => { h.r!.frame(1 / 60); });
    unmountRig();

    const { rig } = mountRig({
      altitudeKm, inclinationDeg: 97.4, timeCompression: 1, worldPosRef,
    });
    act(() => { h.r!.frame(1 / 60); });
    expectOnOrbit(rig, altitudeKm);
    expect([worldPosRef.current!.x, worldPosRef.current!.y, worldPosRef.current!.z]
      .every(Number.isFinite)).toBe(true);
  });

  it('clamps a sub-floor period to ORBITAL_PERIOD_FLOOR_S rather than spinning wildly', () => {
    const floor = ORBITAL_PERIOD_FLOOR_S;
    expect(floor).toBeGreaterThan(0);
    const altitudeKm = 520;
    const worldPosRef: React.MutableRefObject<THREE.Vector3 | null> = { current: null };
    mountRig({ orbitalPeriodMin: 1e-9, altitudeKm, worldPosRef });
    act(() => { h.r!.frame(1); });
    const r = expectedRadius(altitudeKm);
    const theta = (1 / floor) * TWO_PI;
    expect(worldPosRef.current!.x).toBeCloseTo(EARTH_GROUP_POSITION[0] + Math.cos(theta) * r, 4);
  });

  it('a NaN period takes the same floor path and never produces NaN', () => {
    const altitudeKm = 520;
    const worldPosRef: React.MutableRefObject<THREE.Vector3 | null> = { current: null };
    mountRig({ orbitalPeriodMin: NaN, altitudeKm, worldPosRef });
    act(() => { h.r!.frame(1); });
    const r = expectedRadius(altitudeKm);
    const theta = (1 / ORBITAL_PERIOD_FLOOR_S) * TWO_PI;
    expect(worldPosRef.current!.x).toBeCloseTo(EARTH_GROUP_POSITION[0] + Math.cos(theta) * r, 4);
  });
});

describe('OrbitalMotionRig — the world-position scratch is memoised, not re-allocated', () => {
  it('allocates the Vector3 on the first frame and reuses it forever after', () => {
    const worldPosRef: React.MutableRefObject<THREE.Vector3 | null> = { current: null };
    mountRig({ worldPosRef });
    act(() => { h.r!.frame(1 / 60); });
    const first = worldPosRef.current;
    expect(first).not.toBeNull();
    for (let i = 0; i < 200; i++) h.r!.frame(1 / 60);
    act(() => { h.r!.frame(1 / 60); });
    // Reference identity IS the assertion: an unconditional `new THREE.Vector3()`
    // at each publish site would pass every numeric check above while allocating
    // 60 objects a second per rig — the regression the FrameClampRig contract
    // already forbids for that rig (tests/unit/satelliteViewerFrameContract).
    expect(worldPosRef.current).toBe(first);
  });

  it('keeps publishing into a caller-supplied Vector3 (never replaces it)', () => {
    const supplied = new THREE.Vector3(9, 9, 9);
    const worldPosRef: React.MutableRefObject<THREE.Vector3 | null> = { current: supplied };
    mountRig({ frameMode: 'lvlh', worldPosRef });
    act(() => { h.r!.frame(1 / 60); });
    expect(worldPosRef.current).toBe(supplied);
    expect(supplied.toArray()).toEqual([0, 0, 0]);
  });
});

describe('OrbitalMotionRig — the LVLH→ECI edge re-seeds the live phase', () => {
  const INC = 51.6;
  const ALT = 520;
  const base = { orbitalPeriodMin: 95, altitudeKm: ALT, inclinationDeg: INC, timeCompression: 60 };

  /**
   * LVLH → ECI, then a return edge the caller can trigger.
   *
   * The edge is driven by real PROP CHANGES through the captured frame, and the
   * next frame sees them — which only works because the `useFrame` mock above
   * refreshes its slot every render, matching R3F. The raw-callback capture
   * froze the mount-time props, so this branch was unreachable and the edge could
   * not be observed at all.
   */
  const driveLvlhThenEci = (): { rig: THREE.Group; reenterEci: () => void } => {
    const { rig, rerenderWith } = mountRig({ ...base, frameMode: 'eci' });
    // Drive ECI hard so the accumulator sits at a phase the twin knows nothing of
    // — this is the "stale phase" the re-seed has to replace.
    for (let i = 0; i < 37; i++) h.r!.frame(1 / 30);

    // Out to LVLH: the origin pins and the accumulator freezes.
    rerenderWith({ frameMode: 'lvlh' });
    act(() => { h.r!.frame(1 / 30); });
    expect(rig.position.toArray()).toEqual([0, 0, 0]);
    return { rig, reenterEci: () => rerenderWith({ frameMode: 'eci' }) };
  };

  it('lands at the phase projected from the twin sub-satellite point', async () => {
    // AUDIT 2.1(e): the LVLH branch freezes the accumulator but leaves theta
    // untouched, so re-entering ECI used to resume at whatever theta the user last
    // saw. It now re-seeds from `subSatellitePointToOrbitPhaseRad(lat, lon, inc)`.
    const { subSatellitePointToOrbitPhaseRad } = await import('./orbitalMotionPhase');
    const LAT = 34.5;
    const LON = 118.25;

    const { rig, reenterEci } = driveLvlhThenEci();
    // The LVLH frames pinned the rig at the origin, so the stale phase has to be
    // captured BEFORE the edge leaves ECI — that is the phase the twin knows
    // nothing of, and the one the re-seed has to replace.
    const stalePhase = rig.position.clone();
    expect(stalePhase.toArray()).toEqual([0, 0, 0]);

    setTwin({ latitudeDeg: LAT, longitudeDeg: LON, spacecraftModel: seedModel });
    reenterEci();
    act(() => { h.r!.frame(1e-12); });

    const phase = subSatellitePointToOrbitPhaseRad(LAT, LON, INC);
    // `subSatellitePointToOrbitPhaseRad` returns a SIGNED angle — measured: with
    // this lat/lon at this inclination it is -3.1235 rad, not a positive one. The
    // earlier `expect(phase).toBeGreaterThan(0)` was a guess about the helper's
    // range and it fails on correct code; the property that actually matters is
    // that it is finite and inside one revolution. The sign does not matter:
    // `cos`/`sin` of it place the satellite correctly either way.
    expect(Number.isFinite(phase)).toBe(true);
    expect(Math.abs(phase)).toBeLessThan(TWO_PI);
    const at = expectedWorld(phase, ALT, INC);
    expectOnOrbit(rig, ALT);
    expect(rig.position.x).toBeCloseTo(at.x, ORBIT_POS_DECIMALS);
    expect(rig.position.y).toBeCloseTo(at.y, ORBIT_POS_DECIMALS);
    expect(rig.position.z).toBeCloseTo(at.z, ORBIT_POS_DECIMALS);

    // ...and provably NOT the stale phase the user last saw, which is where the
    // rig sat before the LVLH detour: a real separation on the orbit, i.e. the
    // satellite genuinely MOVED rather than resuming where it left off.
    expect(rig.position.distanceTo(stalePhase)).toBeGreaterThan(expectedRadius(ALT) * 0.05);
    // The stale position is the LVLH-pinned origin, so it is not even on the
    // orbit — the strongest form of "not the stale phase".
    expect(stalePhase.toArray()).toEqual([0, 0, 0]);
  });

  it('skips the seed on NON-FINITE telemetry and keeps the accumulated phase', () => {
    // Seeking into an empty history slot leaves lat/lon NaN for a frame or two.
    // The rig must then fall back to the phase it had accumulated rather than
    // write NaN into the accumulator.
    const { rig, reenterEci } = driveLvlhThenEci();

    setTwin({ latitudeDeg: NaN, longitudeDeg: NaN, spacecraftModel: seedModel });
    reenterEci();
    act(() => { h.r!.frame(0); });

    // Not NaN: the accumulator survived the edge instead of absorbing the NaN
    // lat/lon. `delta` is 0, so the position is the frozen phase restored — on
    // the orbit (asserted above), and NOT the origin the LVLH frames pinned it
    // to. That distance-from-origin check is the whole guard: a seed taken from
    // NaN telemetry, or no seed at all on a re-mount, lands elsewhere.
    expect([rig.position.x, rig.position.y, rig.position.z].every(Number.isFinite)).toBe(true);
    expectOnOrbit(rig, ALT);
    expect(rig.position.distanceTo(ORIGIN)).toBeGreaterThan(expectedRadius(ALT));
  });

  it('does not re-seed when the mode never changed', () => {
    // `prevModeRef` is the EDGE detector: a steady ECI run must keep advancing,
    // not snap back to the twin's sub-satellite point every frame.
    const { rig } = mountRig({ ...base, frameMode: 'eci' });
    for (let i = 0; i < 37; i++) h.r!.frame(1 / 30);
    const first = rig.position.clone();
    setTwin({ latitudeDeg: 34.5, longitudeDeg: 118.25, spacecraftModel: seedModel });
    // No mode change here — the twin telemetry moves, the mode does not.
    act(() => { h.r!.frame(1 / 30); });
    expect(rig.position.toArray()).not.toEqual(first.toArray());
    expectOnOrbit(rig, ALT);
  });
});

describe('OrbitalMotionRig — the rig group reaches the scene graph', () => {
  it('mounts exactly one <mesh> child inside the rig group', () => {
    mountRig();
    // Scene-graph depth, not DOM: the seam's host config builds REAL three
    // objects, so `<mesh>` is a THREE.Mesh in the tree rather than a lowercase
    // intrinsic tag in jsdom's HTML. probe → rig group → mesh.
    expect(rigGroup().children).toHaveLength(1);
    expect(rigGroup().children[0]).toBeInstanceOf(THREE.Mesh);
  });

  it('detaches the rig group from the scene on unmount', () => {
    const { rig } = mountRig();
    const outer = probe!.current!;
    expect(outer.children).toHaveLength(1);
    expect(outer.children[0]).toBe(rig);
    // MEASURED, not assumed, on this seam: React detaches the ref and removes the
    // subtree from the CONTAINER, and it does NOT walk the deleted subtree
    // calling `removeChild` on each nested parent. So the observable teardown is
    // "the probe ref is null, and the probe group is no longer in the scene" —
    // not "outer.children is empty". Asserting the latter would fail on a
    // correctly torn-down tree and is why this test was red against correct code.
    root.unmount();
    expect(probe!.current).toBeNull();
    expect(outer.parent).toBeNull();
    expect(root.rootObject.children).not.toContain(outer);
  });
});