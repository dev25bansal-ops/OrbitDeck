/**
 * Behavioural suite for `GuidanceVectors.tsx` — the REAL component body driven
 * through `tests/helpers/r3fHarness`, not a source scan.
 *
 * What is actually exercised here (real Vector3 / mesh math runs, so a NaN
 * written into an arrow is observable in an assertion):
 *  - the frame loop re-orients the sun arrow from the LIVE attitude,
 *  - the mission-time fallback runs when `sceneSunState.live` is false,
 *  - the nadir arrow is always body -Z, the velocity arrow always body +Y,
 *  - the velocity arrow's length scale tracks `velocityKmS` and clamps,
 *  - a poisoned `velocityKmS` / `attitude` never reaches an arrow vector (the
 *    cannot-recover all-NaN `matrixWorld` class — a NaN makes the object
 *    silently VANISH rather than throw),
 *  - no direction-vector ALIASING between arrows, and the shared
 *    `sceneSunState.dir` is never written through,
 *  - the arrows are mount-stable and the `showVectors` toggle is a VISIBILITY
 *    write, not a remount,
 *  - all six mesh arrows' materials are disposed on unmount (the A16-M4 leak).
 *
 * ACCESSOR — `<primitive>` renders as an unknown DOM tag under the harness,
 * so the handed objects cannot be read off the container the way drei host
 * intrinsics can. The objects are reached through the recording jsxDEV
 * wrapper below (which captures the props R3F would read), and their pose
 * is read off the real three objects: the arrow group's quaternion IS its
 * direction (+Y canonical spun onto dir), the shaft mesh's scale.y is the
 * shaft span, the cone mesh's position.y is the tip. Meshes/geometries/
 * materials are REAL (three is unmocked) — a NaN written into a scale or
 * quaternion is observable, which is the whole point.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, cleanup } from '@testing-library/react';
import * as THREE from 'three';
import type { SatelliteState } from '../../types/satellite';

const h = vi.hoisted(() => ({ r: null as null | R3FHarness }));

/**
 * Host-element prop recorder.
 *
 * `<group>` / `<primitive>` are R3F host elements; under plain React they fall
 * through to jsdom as UNKNOWN tags, and React DROPS a non-boolean attribute on
 * an unknown tag ("Received `false` for a non-boolean attribute `visible`"), so
 * reading `getAttribute('visible')` off the container proves nothing. Wrapping
 * the JSX dev runtime records the real props object each host element was
 * created with — which is what the renderer would actually read.
 */
const hosts = vi.hoisted(() => [] as Array<{ tag: string; props: Record<string, unknown> }>);

vi.mock('react/jsx-dev-runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react/jsx-dev-runtime')>();
  const mod = actual as unknown as { jsxDEV: (...a: unknown[]) => unknown };
  return {
    ...actual,
    jsxDEV: (type: unknown, props: Record<string, unknown> | null, ...rest: unknown[]) => {
      if (typeof type === 'string') hosts.push({ tag: type, props: props ?? {} });
      return mod.jsxDEV(type, props, undefined, ...rest);
    },
  };
});

// The arrow type the component builds. Structural (not the component's
// private class): a Group whose children are the shaft + cone meshes and
// which carries setDirection/setLength/dispose.
interface GuidanceArrowStub {
  quaternion: THREE.Quaternion;
  dispose(): void;
  shaft: THREE.Mesh;
  cone: THREE.Mesh;
}

vi.mock('@react-three/fiber', () => import('../../../tests/helpers/r3fHarness')
  .then((m) => m.makeR3FMock((h.r = m.createR3FHarness()))));

import type { R3FHarness } from '../../../tests/helpers/r3fHarness';
import { GuidanceVectors } from './GuidanceVectors';
import { sceneSunState } from './sceneSunState';
import {
  VELOCITY_REF_KMS,
  VELOCITY_ARROW_MIN_SCALE,
  VELOCITY_ARROW_MAX_SCALE,
} from './tuning';

// --------------------------------------------------------------------------
// Minimal live-state factory — only the fields the frame loop reads.
// --------------------------------------------------------------------------
function makeState(over: Partial<SatelliteState> = {}): SatelliteState {
  return {
    missionTimeSeconds: 1000,
    attitude: { rollDeg: 0, pitchDeg: 0, yawDeg: 0 },
    velocityKmS: VELOCITY_REF_KMS,
    longitudeDeg: 10,
    ...over,
  } as unknown as SatelliteState;
}

/**
 * The six arrows the component handed to R3F, in render order:
 * [sun, nadir, vel, xAxis, yAxis, zAxis]. Read off the recorded
 * `<primitive object>` props — identity-stable across re-renders, which is
 * what the mount-stability assertions check. The recorder accumulates one
 * entry per render pass, so the CURRENT tree is the last six recorded.
 */
function helpers(): GuidanceArrowStub[] {
  const prims = renderedPrimitives();
  expect(prims.length).toBeGreaterThanOrEqual(6);
  return prims.slice(-6) as unknown as GuidanceArrowStub[];
}

/** The three guidance arrows only. */
function guidance(): [GuidanceArrowStub, GuidanceArrowStub, GuidanceArrowStub] {
  const [sun, nadir, vel] = helpers();
  return [sun, nadir, vel];
}

/**
 * The world direction each arrow is currently posed along.
 *
 * A guidance arrow keeps NO `direction` field: `setDirection(dir)` rotates
 * the arrow's OWN quaternion (a +Y-aligned canonical arrow spun onto `dir`),
 * and `setLength` writes only `shaft.scale` / `cone.scale` /
 * `cone.position.y`. So the orientation the renderer draws is the arrow's
 * quaternion applied to +Y. That also means an ARROW'S OWN quaternion is
 * exactly its direction (modulo the half-turn symmetry of the 180° case),
 * which is what these assertions read.
 */
function dir(a: GuidanceArrowStub): THREE.Vector3 {
  return new THREE.Vector3(0, 1, 0).applyQuaternion(a.quaternion).normalize();
}

/** Where the arrow's HEAD sits, in the arrow's own frame — proves setLength ran. */
function headOffset(a: GuidanceArrowStub): number {
  return a.cone.position.y;
}

function shaft(a: GuidanceArrowStub): THREE.Mesh {
  return a.shaft;
}

function cone(a: GuidanceArrowStub): THREE.Mesh {
  return a.cone;
}

/**
 * `Mesh.material` is `Material | Material[]`. Shaft and cone share ONE
 * material each, so resolve it here — once — rather than casting at every
 * listener site.
 */
function singleMaterial(m: THREE.Mesh): THREE.Material {
  if (Array.isArray(m.material)) {
    throw new Error(`expected a single material, got ${m.material.length}`);
  }
  return m.material;
}

/**
 * The `visible` prop R3F would read for the named group. `undefined` means the
 * element carries no `visible` prop at all — three treats that as "render".
 * Both groups now carry the `showVectors` gate (audit item 5: the body axes
 * used to render unconditionally and ignore the Vectors toggle).
 */
function groupVisibility(name: string): unknown {
  const hits = hosts.filter((x) => x.tag === 'group' && x.props.name === name);
  expect(hits.length).toBeGreaterThan(0);
  return hits[hits.length - 1].props.visible;
}

/** Every `<primitive object={...}>` R3F was handed, in render order. */
function renderedPrimitives(): THREE.Object3D[] {
  return hosts.filter((x) => x.tag === 'primitive').map((x) => x.props.object as THREE.Object3D);
}

beforeEach(() => {
  h.r!.reset();
  cleanup();
  hosts.length = 0;
  // `sceneSunState` is a module-level singleton the environment component writes
  // in production; restore its seeded state per test.
  sceneSunState.live = false;
  sceneSunState.dir.set(1, 0, 0);
});

afterEach(() => {
  cleanup();
  sceneSunState.live = false;
});

// ==========================================================================
describe('GuidanceVectors — mount contract', () => {
  it('hands six mesh arrows to the scene: 3 guidance + 3 body axes', () => {
    render(<GuidanceVectors stateRef={{ current: makeState() }} showVectors={false} />);
    const all = helpers();
    expect(all).toHaveLength(6);
    // Each arrow is a cylinder shaft + cone head MESH pair (no Line stroke).
    for (const a of all) {
      expect(a.shaft).toBeTruthy();
      expect(a.cone).toBeTruthy();
      expect(a.shaft.geometry.type).toBe('CylinderGeometry');
      expect(a.cone.geometry.type).toBe('ConeGeometry');
      // One shared material per arrow (the head shades with the shaft).
      expect(singleMaterial(a.shaft)).toBe(singleMaterial(a.cone));
    }
  });

  it('renders both the OrbitalVectors group and the BodyAxes group, both gated by showVectors', () => {
    render(<GuidanceVectors stateRef={{ current: makeState() }} showVectors={false} />);
    expect(groupVisibility('OrbitalVectors')).toBe(false);
    expect(groupVisibility('BodyAxes')).toBe(false);
  });

  it('showVectors=false hides BOTH the guidance group and the body axes (audit item 5)', () => {
    render(<GuidanceVectors stateRef={{ current: makeState() }} showVectors={false} />);
    expect(groupVisibility('OrbitalVectors')).toBe(false);
    // The axes used to carry no `visible` prop at all — three treats a missing
    // prop as "render", so the Vectors toggle left the RGB axes on screen.
    // They now ride the same `!!showVectors` gate as the guidance trio.
    expect(groupVisibility('BodyAxes')).toBe(false);
  });

  it('showVectors=true flips ONLY the visibility flag — same six objects, no remount', () => {
    const ref = { current: makeState() };
    const { rerender } = render(<GuidanceVectors stateRef={ref} showVectors={false} />);
    const before = helpers().slice();

    rerender(<GuidanceVectors stateRef={ref} showVectors />);

    // Identity-stable: a remount would have rebuilt all six arrows. The
    // handed objects are the same instances in the same order.
    const after = helpers();
    expect(after).toHaveLength(6);
    for (let i = 0; i < 6; i++) expect(after[i]).toBe(before[i]);
    expect(groupVisibility('OrbitalVectors')).toBe(true);
    expect(groupVisibility('BodyAxes')).toBe(true);

    // And the frame loop still drives the SAME objects the arrows are rendered
    // from — a remount would have left the new arrows unposed.
    sceneSunState.live = true;
    sceneSunState.dir.set(0, 0, 1);
    h.r!.tick(0.016);
    expect(dir(before[0]).z).toBeCloseTo(1, 6);

    // Toggling back is also pure visibility: still six, still the same six.
    rerender(<GuidanceVectors stateRef={ref} showVectors={false} />);
    const again = helpers();
    expect(again).toHaveLength(6);
    for (let i = 0; i < 6; i++) expect(again[i]).toBe(before[i]);
    expect(groupVisibility('OrbitalVectors')).toBe(false);
    expect(groupVisibility('BodyAxes')).toBe(false);
  });

  it('an undefined showVectors coerces to hidden, not visible', () => {
    render(
      <GuidanceVectors
        stateRef={{ current: makeState() }}
        showVectors={undefined as unknown as boolean}
      />,
    );
    expect(groupVisibility('OrbitalVectors')).toBe(false);
    expect(groupVisibility('BodyAxes')).toBe(false);
  });

  it('registers exactly one useFrame callback', () => {
    render(<GuidanceVectors stateRef={{ current: makeState() }} showVectors />);
    expect(h.r!.frames).toHaveLength(1);
  });

  it('the default export is the same component', async () => {
    const mod = await import('./GuidanceVectors');
    expect(mod.default).toBe(GuidanceVectors);
  });
});

// ==========================================================================
describe('GuidanceVectors — the frame loop', () => {
  it('orients the sun arrow to the inverse of the model attitude (re-apply == world sun)', () => {
    const ref = {
      current: makeState({
        attitude: { rollDeg: 25, pitchDeg: -40, yawDeg: 130 },
      } as Partial<SatelliteState>),
    };
    render(<GuidanceVectors stateRef={ref} showVectors />);
    const worldSun = new THREE.Vector3(0.31, 0.82, -0.48).normalize();
    sceneSunState.live = true;
    sceneSunState.dir.copy(worldSun);
    h.r!.frame(0.016);

    const [sun] = guidance();
    expect(dir(sun).length()).toBeGreaterThan(0.99);
    expect(dir(sun).length()).toBeLessThan(1.01);

    // Re-apply the exact attitude the model writes to its group; the arrow must
    // land back on the world sun direction.
    const euler = new THREE.Euler(
      ref.current.attitude.pitchDeg * Math.PI / 180,
      ref.current.attitude.yawDeg * Math.PI / 180,
      ref.current.attitude.rollDeg * Math.PI / 180,
      'XYZ',
    );
    const reApplied = dir(sun)
      .clone()
      .applyQuaternion(new THREE.Quaternion().setFromEuler(euler));
    expect(reApplied.distanceTo(worldSun)).toBeLessThan(1e-6);
  });

  it('falls back to the mission-time sun source when the environment has not published', () => {
    const ref = { current: makeState({ longitudeDeg: -77, missionTimeSeconds: 40_000 }) };
    render(<GuidanceVectors stateRef={ref} showVectors />);
    sceneSunState.live = false;
    h.r!.frame(0.016);

    const d = dir(guidance()[0]);
    expect(Number.isFinite(d.x + d.y + d.z)).toBe(true);
    expect(d.length()).toBeCloseTo(1, 6);
    // It is NOT simply the stale live vector this test seeded above.
    expect(d.distanceTo(new THREE.Vector3(1, 0, 0))).toBeGreaterThan(1e-6);
  });

  it('the fallback actually depends on mission time (different clocks -> different sun)', () => {
    const ref = { current: makeState({ longitudeDeg: 0, missionTimeSeconds: 0 }) };
    render(<GuidanceVectors stateRef={ref} showVectors />);
    h.r!.frame(0.016);
    const a = dir(guidance()[0]).clone();

    ref.current = makeState({ longitudeDeg: 0, missionTimeSeconds: 100_000 });
    h.r!.frame(0.016);
    expect(dir(guidance()[0]).distanceTo(a)).toBeGreaterThan(1e-4);
  });

  it('when the environment IS live, the arrow tracks sceneSunState.dir and nothing else', () => {
    const ref = { current: makeState() };
    render(<GuidanceVectors stateRef={ref} showVectors />);
    sceneSunState.live = true;
    sceneSunState.dir.set(0, 1, 0);
    h.r!.frame(0.016);
    const [sun] = guidance();
    expect(dir(sun).y).toBeCloseTo(1, 6);

    // Move the live sun; the very next frame must reflect it.
    sceneSunState.dir.set(-1, 0, 0);
    h.r!.frame(0.016);
    expect(dir(sun).x).toBeCloseTo(-1, 6);
  });

  it('nadir is always body -Z regardless of attitude', () => {
    const ref = {
      current: makeState({
        attitude: { rollDeg: 91, pitchDeg: 33, yawDeg: -12 },
      } as Partial<SatelliteState>),
    };
    render(<GuidanceVectors stateRef={ref} showVectors />);
    h.r!.frame(0.016);
    expect(dir(guidance()[1]).x).toBeCloseTo(0, 6);
    expect(dir(guidance()[1]).y).toBeCloseTo(0, 6);
    expect(dir(guidance()[1]).z).toBeCloseTo(-1, 6);
  });

  it('the velocity arrow points prograde (+Y body) at every attitude', () => {
    const ref = {
      current: makeState({
        attitude: { rollDeg: 17, pitchDeg: 88, yawDeg: 200 },
      } as Partial<SatelliteState>),
    };
    render(<GuidanceVectors stateRef={ref} showVectors />);
    h.r!.frame(0.016);
    const v = dir(guidance()[2]);
    expect(v.x).toBe(0);
    expect(v.y).toBeCloseTo(1, 6);
    expect(v.z).toBeCloseTo(0, 6);
  });

  it('velocity arrow length scales with velocityKmS and clamps at both ends', () => {
    const ref = { current: makeState() };
    render(<GuidanceVectors stateRef={ref} showVectors />);
    const [, , vel] = guidance();
    // setLength(l, headLength, headWidth) writes shaft.scale.y = l - headLength
    // and cone.scale.y = headLength, cone at y = l. With the component's base
    // 2.0 and 0.35 head, that is (2.0 - 0.35) * s = 1.65 * s.
    const shaftSpan = () => shaft(vel).scale.y;
    const head = () => cone(vel).scale.y;

    ref.current = makeState({ velocityKmS: VELOCITY_REF_KMS }); // t = 1
    h.r!.frame(0.016);
    expect(shaftSpan()).toBeCloseTo(1.65, 6);
    expect(head()).toBeCloseTo(0.35, 6);
    expect(headOffset(vel)).toBeCloseTo(2.0, 6); // cone sits at the arrow tip

    ref.current = makeState({ velocityKmS: VELOCITY_REF_KMS * 4 }); // t = 4 -> max clamp
    h.r!.frame(0.016);
    expect(shaftSpan()).toBeCloseTo(1.65 * VELOCITY_ARROW_MAX_SCALE, 6);

    ref.current = makeState({ velocityKmS: 0 }); // t = 0 -> min clamp
    h.r!.frame(0.016);
    expect(shaftSpan()).toBeCloseTo(1.65 * VELOCITY_ARROW_MIN_SCALE, 6);

    // An intermediate value really does track, rather than saturating at once.
    ref.current = makeState({ velocityKmS: VELOCITY_REF_KMS / 2 });
    h.r!.frame(0.016);
    expect(shaftSpan()).toBeCloseTo(1.65 * 0.5, 6);
  });

  it.each([
    ['NaN', Number.NaN],
    ['+Infinity', Number.POSITIVE_INFINITY],
    ['-Infinity', Number.NEGATIVE_INFINITY],
  ])(
    'a %s velocity never reaches the arrow scale (would make matrixWorld unrecoverable)',
    (_label, bad) => {
      const ref = { current: makeState({ velocityKmS: bad }) };
      render(<GuidanceVectors stateRef={ref} showVectors />);
      h.r!.frame(0.016);
      const [, , vel] = guidance();
      for (const s of [
        shaft(vel).scale.x, shaft(vel).scale.y, shaft(vel).scale.z,
        cone(vel).scale.x, cone(vel).scale.y, cone(vel).scale.z,
        headOffset(vel),
      ]) {
        expect(Number.isFinite(s)).toBe(true);
      }
      expect(shaft(vel).scale.y).toBeCloseTo(1.65 * VELOCITY_ARROW_MIN_SCALE, 6);
      // The arrow still re-poses normally — the direction write is unconditional.
      expect(dir(vel).y).toBeCloseTo(1, 6);
    },
  );

  /**
   * W63 (fixed, was pinned-buggy): `GuidanceVectors` used to convert attitude
   * degrees inline (`pitchDeg * DEG2RAD`) while BOTH model paths convert the
   * same field through `safeAttitudeRad`, which folds a non-finite degree to
   * 0. So a poisoned `attitude` degraded the SATELLITE to a level attitude but
   * left the sun arrow's quaternion all-NaN — the exact "object silently
   * vanishes" failure `safeAttitudeRad` exists to prevent, and an
   * INCONSISTENCY with the very convention the arrow is supposed to invert.
   * An all-NaN quaternion poisons the arrow's `matrixWorld` (three never
   * recomputes it from finite numbers again), so the sun arrow vanishes for
   * the rest of the session while the satellite still renders level.
   *
   * The frame loop now routes through `safeAttitudeRad`, so the arrow degrades
   * WITH the model: a non-finite degree folds to 0 (level attitude) and the
   * arrow's quaternion stays finite and unit. This test is the red-on-revert
   * pin: reverting the component to the inline `* DEG2RAD` fold makes the
   * finiteness assertion below fail with an all-NaN quaternion.
   */
  it('a NaN attitude degrades the sun arrow to a level attitude in step with the models (W63)', () => {
    const ref = {
      current: makeState({
        attitude: { rollDeg: Number.NaN, pitchDeg: Number.NaN, yawDeg: Number.NaN },
      } as Partial<SatelliteState>),
    };
    render(<GuidanceVectors stateRef={ref} showVectors />);
    sceneSunState.live = true;
    sceneSunState.dir.set(0, 0, 1);
    h.r!.frame(0.016);
    const [sun] = guidance();
    const q = sun.quaternion;
    // Every component finite (the old inline fold produced all-NaN here).
    expect(Number.isFinite(q.x + q.y + q.z + q.w)).toBe(true);
    // And it inverts the SAME folded-to-level attitude the models write:
    // re-applying the level (zero) Euler is a no-op, so the arrow must sit
    // exactly on the world sun it consumed this frame.
    expect(dir(sun).distanceTo(sceneSunState.dir)).toBeLessThan(1e-9);
  });

  it('a SINGLE non-finite attitude angle also folds to level (physics wrap180 poisons one rate at a time)', () => {
    const ref = {
      current: makeState({
        attitude: { rollDeg: Number.NaN, pitchDeg: -40, yawDeg: 130 },
      } as Partial<SatelliteState>),
    };
    render(<GuidanceVectors stateRef={ref} showVectors />);
    sceneSunState.live = true;
    sceneSunState.dir.set(0.31, 0.82, -0.48).normalize();
    h.r!.frame(0.016);
    const [sun] = guidance();
    const q = sun.quaternion;
    expect(Number.isFinite(q.x + q.y + q.z + q.w)).toBe(true);
    expect(Math.abs(q.length() - 1)).toBeLessThan(1e-9);
    // The two FINITE angles still invert correctly: re-applying the folded
    // Euler (roll folded to 0) lands the arrow back on the world sun.
    const euler = new THREE.Euler(
      (-40 * Math.PI) / 180,
      (130 * Math.PI) / 180,
      0,
      'XYZ',
    );
    const reApplied = dir(sun).clone().applyQuaternion(new THREE.Quaternion().setFromEuler(euler));
    expect(reApplied.distanceTo(sceneSunState.dir)).toBeLessThan(1e-6);
  });

  it('the SAME NaN attitude does NOT poison nadir or velocity (they ignore attitude)', () => {
    const ref = {
      current: makeState({
        attitude: { rollDeg: Number.NaN, pitchDeg: Number.NaN, yawDeg: Number.NaN },
      } as Partial<SatelliteState>),
    };
    render(<GuidanceVectors stateRef={ref} showVectors />);
    h.r!.frame(0.016);
    const [, nadir, vel] = guidance();
    expect(Number.isFinite(nadir.quaternion.x + nadir.quaternion.w)).toBe(true);
    expect(Number.isFinite(vel.quaternion.x + vel.quaternion.w)).toBe(true);
    expect(dir(nadir).z).toBeCloseTo(-1, 6);
    expect(dir(vel).y).toBeCloseTo(1, 6);
  });

  it('a finite-but-extreme attitude still produces a usable sun arrow', () => {
    const ref = {
      current: makeState({
        attitude: { rollDeg: 360, pitchDeg: 180, yawDeg: 720 },
      } as Partial<SatelliteState>),
    };
    render(<GuidanceVectors stateRef={ref} showVectors />);
    sceneSunState.live = true;
    sceneSunState.dir.set(0, 0, 1);
    h.r!.frame(0.016);
    const q = guidance()[0].quaternion;
    expect(Math.abs(q.length() - 1)).toBeLessThan(1e-6);
  });

  it('does NOT alias the shared scene sun vector into the arrow', () => {
    const ref = { current: makeState() };
    render(<GuidanceVectors stateRef={ref} showVectors />);
    sceneSunState.live = true;
    sceneSunState.dir.set(0.2, 0.7, -0.3).normalize();
    const before = sceneSunState.dir.clone();
    h.r!.frame(0.016);
    expect(sceneSunState.dir.distanceTo(before)).toBe(0);
  });

  it('does not alias orientation BETWEEN arrows — each keeps its own pose', () => {
    const ref = {
      current: makeState({
        attitude: { rollDeg: 30, pitchDeg: 30, yawDeg: 30 },
      } as Partial<SatelliteState>),
    };
    render(<GuidanceVectors stateRef={ref} showVectors />);
    sceneSunState.live = true;
    sceneSunState.dir.set(0.6, 0.6, 0.6).normalize();
    h.r!.frame(0.016);
    const [sun, nadir, vel] = guidance();
    // Each arrow owns its own quaternion object; sharing one would make
    // the LAST write (velocity, +Y) overwrite the nadir pose.
    expect(sun.quaternion).not.toBe(nadir.quaternion);
    expect(nadir.quaternion).not.toBe(vel.quaternion);
    expect(sun.quaternion).not.toBe(vel.quaternion);
    expect(dir(nadir).z).toBeCloseTo(-1, 6);
    expect(dir(nadir).y).toBeCloseTo(0, 6);
    expect(dir(vel).y).toBeCloseTo(1, 6);
    expect(dir(vel).x).toBeCloseTo(0, 6);
  });

  it('every arrow carries a unit quaternion (the renderer draws along it)', () => {
    const ref = {
      current: makeState({
        attitude: { rollDeg: -55, pitchDeg: 20, yawDeg: 300 },
      } as Partial<SatelliteState>),
    };
    render(<GuidanceVectors stateRef={ref} showVectors />);
    sceneSunState.live = true;
    sceneSunState.dir.set(-0.3, 0.6, 0.74).normalize();
    h.r!.frame(0.016);
    for (const a of helpers()) {
      expect(Math.abs(a.quaternion.length() - 1)).toBeLessThan(1e-6);
    }
  });

  it('the body axes are never re-posed (X red / Y green / Z blue stay axis-aligned)', () => {
    const ref = { current: makeState() };
    render(<GuidanceVectors stateRef={ref} showVectors />);
    sceneSunState.live = true;
    sceneSunState.dir.set(0, 1, 0);
    h.r!.frame(0.016);
    h.r!.frame(0.016);
    const [, , , ax, ay, az] = helpers();
    expect(dir(ax).x).toBeCloseTo(1, 6);
    expect(dir(ax).y).toBeCloseTo(0, 6);
    expect(dir(ay).y).toBeCloseTo(1, 6);
    expect(dir(ay).x).toBeCloseTo(0, 6);
    expect(dir(az).z).toBeCloseTo(1, 6);
    expect(dir(az).x).toBeCloseTo(0, 6);
  });

  it('constructs nothing new across 200 frames (no per-frame arrow churn)', () => {
    const ref = { current: makeState() };
    render(<GuidanceVectors stateRef={ref} showVectors />);
    const first = helpers();
    sceneSunState.live = true;
    for (let i = 0; i < 200; i++) {
      sceneSunState.dir.set(Math.sin(i), 0.5, Math.cos(i)).normalize();
      h.r!.frame(0.016);
    }
    // The pool is fixed at six for the lifetime of the mount.
    const last = helpers();
    expect(last).toHaveLength(6);
    for (let i = 0; i < 6; i++) expect(last[i]).toBe(first[i]);
    for (const a of last) expect(dir(a).length()).toBeCloseTo(1, 6);
  });

  it('a zero-length published sun direction cannot put NaN on the arrow', () => {
    const ref = { current: makeState() };
    render(<GuidanceVectors stateRef={ref} showVectors />);
    sceneSunState.live = true;
    sceneSunState.dir.set(0, 0, 0);
    h.r!.frame(0.016);
    const d = dir(guidance()[0]);
    expect(Number.isFinite(d.x + d.y + d.z)).toBe(true);
  });

  /**
   * The LIVE-sun branch is guarded (`sceneSunState.dir` is written by the
   * environment through `sunDirFromSubsolar`, which returns null for a bad
   * sub-solar point and so never publishes a NaN). The FALLBACK branch — taken
   * when the environment has not published yet (`sceneSunState.live === false`)
   * — derives the sun from the twin's LIVE `longitudeDeg` / `missionTimeSeconds`.
   *
   * Before the W59 fix, a non-finite field there (seeking into an empty history
   * slot — the exact state the environment's own `lonFinite` guard and the
   * OrbitalMotionRig seed guard both defend against) walked through
   * `sunDirectionFromMissionTime` and its `.normalize()` as an all-NaN
   * direction, which `setDirection` wrote as an all-NaN sun-arrow
   * quaternion. three.js never recomputes that matrixWorld from finite numbers
   * again, so the sun arrow vanishes for the rest of the session — while the
   * satellite and the two other arrows keep rendering, because the LIVE branch
   * is the one that recovers. This is the folder's core failure class on the one
   * fallback path the prior pass did not pin.
   */
  it.each([
    ['NaN longitude', { longitudeDeg: Number.NaN } as Partial<SatelliteState>],
    ['NaN mission time', { missionTimeSeconds: Number.NaN } as Partial<SatelliteState>],
    ['NaN longitude + mission time', { longitudeDeg: Number.NaN, missionTimeSeconds: Number.NaN } as Partial<SatelliteState>],
  ])(
    'a %s telemetry reading in the FALLBACK (not-yet-live) sun branch cannot poison the sun arrow',
    (_label, over) => {
      const ref = { current: makeState(over) };
      render(<GuidanceVectors stateRef={ref} showVectors />);
      // Force the fallback branch: the environment has not published a sun yet.
      sceneSunState.live = false;
      h.r!.frame(0.016);
      const [sun] = guidance();
      const q = sun.quaternion;
      // Every component finite (pre-fix this was all-NaN here).
      expect(Number.isFinite(q.x + q.y + q.z + q.w), `quaternion=${q.toArray()}`).toBe(true);
      expect(Math.abs(q.length() - 1)).toBeLessThan(1e-9);
      // The arrow still re-poses to a usable (finite, unit) direction, and the
      // other two arrows are unaffected.
      expect(dir(sun).length()).toBeCloseTo(1, 6);
      expect(Number.isFinite(dir(sun).x + dir(sun).y + dir(sun).z)).toBe(true);
      const [, nadir, vel] = guidance();
      expect(Number.isFinite(nadir.quaternion.x + nadir.quaternion.w)).toBe(true);
      expect(Number.isFinite(vel.quaternion.x + vel.quaternion.w)).toBe(true);
    },
  );
});

// ==========================================================================
describe('GuidanceVectors — disposal (A16-M4 leak)', () => {
  it('disposes all six arrow materials on unmount', () => {
    const { unmount } = render(
      <GuidanceVectors stateRef={{ current: makeState() }} showVectors />,
    );
    const fired: unknown[] = [];
    for (const a of helpers()) {
      singleMaterial(a.shaft).addEventListener('dispose', () => fired.push(a));
    }
    expect(fired).toHaveLength(0);
    unmount();
    // Shaft and cone share ONE material per arrow, so six fires cover all
    // twelve meshes; each arrow's material is distinct.
    expect(fired).toHaveLength(6);
    expect(new Set(fired).size).toBe(6);
  });

  it('real dispose runs: each arrow shaft + cone share one released material', () => {
    const { unmount } = render(
      <GuidanceVectors stateRef={{ current: makeState() }} showVectors />,
    );
    const [sun] = helpers();
    let shaftDisposed = false;
    let coneDisposed = false;
    singleMaterial(sun.shaft).addEventListener('dispose', () => { shaftDisposed = true; });
    singleMaterial(sun.cone).addEventListener('dispose', () => { coneDisposed = true; });
    // Shared, not duplicated: one material object behind both meshes.
    expect(singleMaterial(sun.shaft)).toBe(singleMaterial(sun.cone));
    unmount();
    expect(shaftDisposed).toBe(true);
    expect(coneDisposed).toBe(true);
  });

  it('the shared unit geometries are NOT disposed with an arrow (they are module-level)', () => {
    const { unmount } = render(
      <GuidanceVectors stateRef={{ current: makeState() }} showVectors />,
    );
    const [sun] = helpers();
    let shaftGeoDisposed = false;
    let coneGeoDisposed = false;
    sun.shaft.geometry.addEventListener('dispose', () => { shaftGeoDisposed = true; });
    sun.cone.geometry.addEventListener('dispose', () => { coneGeoDisposed = true; });
    unmount();
    // Only the per-arrow material is released; the shared unit cylinder/cone
    // must survive for the next mount (three's ArrowHelper shares likewise).
    expect(shaftGeoDisposed).toBe(false);
    expect(coneGeoDisposed).toBe(false);
  });

  it('a remount disposes the OLD six materials and allocates fresh arrows (no accumulation)', () => {
    const { unmount } = render(
      <GuidanceVectors stateRef={{ current: makeState() }} showVectors />,
    );
    const first = helpers();
    const firstMats = first.map((a) => singleMaterial(a.shaft));
    let disposedCount = 0;
    for (const m of firstMats) m.addEventListener('dispose', () => { disposedCount++; });
    unmount();
    expect(disposedCount).toBe(6);

    render(<GuidanceVectors stateRef={{ current: makeState() }} showVectors />);
    const second = helpers();
    expect(second).toHaveLength(6);
    for (const a of first) expect(second).not.toContain(a);
    for (const a of second) expect(firstMats).not.toContain(singleMaterial(a.shaft));
  });

  it('re-rendering with new props does NOT dispose (the effect is keyed on the memos)', () => {
    const ref = { current: makeState() };
    const { rerender } = render(<GuidanceVectors stateRef={ref} showVectors={false} />);
    const before = helpers();
    const mats = before.map((a) => singleMaterial(a.shaft));
    let disposedCount = 0;
    for (const m of mats) m.addEventListener('dispose', () => { disposedCount++; });
    ref.current = makeState({ velocityKmS: 3 });
    rerender(<GuidanceVectors stateRef={ref} showVectors />);
    rerender(<GuidanceVectors stateRef={ref} showVectors={false} />);
    expect(disposedCount).toBe(0);
    const after = helpers();
    expect(after).toHaveLength(6);
    for (let i = 0; i < 6; i++) expect(after[i]).toBe(before[i]);
  });

  it('a dispose() that throws does not prevent the remaining five from being attempted', () => {
    const { unmount } = render(
      <GuidanceVectors stateRef={{ current: makeState() }} showVectors />,
    );
    const all = helpers();
    // Sabotage the first arrow's dispose; the component's try/catch must
    // absorb it and still attempt the other five.
    const attempted: unknown[] = [];
    for (const a of all) {
      const orig = a.dispose.bind(a);
      a.dispose = () => {
        attempted.push(a);
        if (a === all[0]) throw new Error('sabotaged dispose');
        orig();
      };
    }
    expect(() => unmount()).not.toThrow();
    // All six were ATTEMPTED, in order, despite the first one throwing.
    expect(attempted).toEqual(all);
  });
});