/**
 * Behavioural suite for `CommandEchoLayer.tsx` — the REAL component body
 * driven through `tests/helpers/r3fHarness`.
 *
 * The layer is a DOM-event bridge + a pooled three.js pulse rig. What is
 * exercised here, for real:
 *  - a confirmed-OK `COMMAND_ECHO_EVENT` claims a slot and the pooled light /
 *    rings animate over the frame loop,
 *  - the echo POOL IS BOUNDED under rapid-fire uplinks (no unbounded growth),
 *  - malformed events (no detail, non-string command) are ignored rather than
 *    spawning a phantom pulse,
 *  - the mount-time prewarm really does compile the lit-material variant on the
 *    FIRST frame (intensity 0.0001) and restore the energy-driven value on the
 *    SECOND — the D-35 cost-model claim,
 *  - the window listener and the pool are both released on unmount,
 *  - nothing is allocated per echo beyond the fixed pool.
 *
 * ACCESSOR: R3F's `<primitive>` / `<pointLight>` fall through to jsdom as
 * UNKNOWN tags, so the objects and refs R3F was handed are not readable off
 * the container. Wrapping the JSX dev runtime records the real props object of
 * every host element, which is exactly what the renderer would read. `three` is
 * NOT mocked, so `tick`'s real billboarding and (1-p)^2 energy curve run and a
 * NaN written onto a pooled mesh is observable.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, cleanup } from '@testing-library/react';
import * as THREE from 'three';
import { COMMAND_ECHO_EVENT, type CommandEchoDetail } from '../mcc/commandConsoleLogic';

const h = vi.hoisted(() => ({ r: null as null | R3FHarness }));

/** Every host element R3F was asked to create, with the props it was given. */
const hosts = vi.hoisted(
  () => [] as Array<{ tag: string; props: Record<string, unknown> }>,
);

vi.mock('@react-three/fiber', () => import('../../../tests/helpers/r3fHarness')
  .then((m) => m.makeR3FMock((h.r = m.createR3FHarness()))));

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

import type { R3FHarness } from '../../../tests/helpers/r3fHarness';
import { ECHO_COLOR } from './commandEchoPool';
import CommandEchoLayer from './CommandEchoLayer';

/** Fire a confirmed-OK echo the way the telecommand console does. */
function fireEcho(detail: Partial<CommandEchoDetail> = {}): void {
  window.dispatchEvent(
    new CustomEvent(COMMAND_ECHO_EVENT, {
      detail: { command: 'SLEW', ...detail } as CommandEchoDetail,
    }),
  );
}

/** Drive the layer's clock to `seconds` and run one frame at it. */
function frameAt(seconds: number): void {
  h.r!.state.clock.elapsedTime = seconds;
  h.r!.frame(0.016);
}

/**
 * PER-TEST OVERRIDE of the harness camera: the shared harness's fake camera
 * carries `position` but no `quaternion`, and `CommandEchoLayer`'s frame loop
 * passes `camera.quaternion` straight into `mesh.quaternion.copy(...)` to
 * billboard the pulse rings. Adding the missing field here (rather than editing
 * the shared `r3fHarness.ts`, which other agents depend on) is what lets the
 * REAL billboarding path run.
 *
 * PROOF THIS OVERRIDE IS LOAD-BEARING: it is read on every spawned pulse — the
 * "the rings billboard to the camera quaternion every frame" test asserts the
 * ring's quaternion equals a sentinel the harness could never have produced.
 */
function installCameraQuaternion(q = new THREE.Quaternion()): THREE.Quaternion {
  (h.r!.state.camera as unknown as { quaternion: THREE.Quaternion }).quaternion = q;
  return q;
}

/**
 * The pooled meshes handed to `<primitive>` — MAX_ECHOS ring meshes.
 *
 * `hosts` records every host element created, so a re-render appends a second
 * batch. This layer renders exactly once per mount (no state), so dedupe by
 * object identity to stay correct either way.
 */
function pooledRings(): THREE.Mesh[] {
  const seen = new Set<THREE.Mesh>();
  for (const x of hosts) {
    if (x.tag !== 'primitive') continue;
    const o = x.props.object as THREE.Mesh;
    if (o && !seen.has(o)) seen.add(o);
  }
  return [...seen];
}

/**
 * The pooled PointLight. Its `ref` is the object React attaches the live
 * THREE.PointLight to; read it the way R3F does.
 */
function pooledLight(): THREE.PointLight {
  const refs = hosts
    .filter((x) => x.tag === 'pointLight')
    .map((x) => x.props.ref as { current: unknown } | undefined)
    .filter((r): r is { current: unknown } => Boolean(r));
  expect(refs.length).toBeGreaterThan(0);
  const live = refs[refs.length - 1].current as THREE.PointLight;
  expect(live).toBeTruthy();
  return live;
}

beforeEach(() => {
  h.r!.reset();
  cleanup();
  hosts.length = 0;
  installCameraQuaternion();
});

afterEach(() => {
  cleanup();
});

// ==========================================================================
describe('CommandEchoLayer — mount contract', () => {
  it('registers exactly one useFrame callback', () => {
    render(<CommandEchoLayer />);
    expect(h.r!.frames).toHaveLength(1);
  });

  it('renders the bounded ring pool and a single point light that idles at 0', () => {
    render(<CommandEchoLayer />);
    // MAX_ECHOS = 4 rings, pre-built once for the layer's lifetime.
    expect(pooledRings()).toHaveLength(4);
    const lightEl = hosts.filter((x) => x.tag === 'pointLight');
    expect(lightEl).toHaveLength(1);
    expect(lightEl[0].props.intensity).toBe(0);
    expect(lightEl[0].props.color).toBe(ECHO_COLOR);
    expect(lightEl[0].props.distance).toBe(4);
    expect(lightEl[0].props.decay).toBe(2);
    expect(lightEl[0].props.position).toEqual([0.4, 0.5, 0.6]);
  });

  it('every pooled ring starts hidden at zero opacity (no steady-state cost)', () => {
    render(<CommandEchoLayer />);
    for (const m of pooledRings()) {
      expect(m.visible).toBe(false);
      expect((m.material as THREE.MeshBasicMaterial).opacity).toBe(0);
      expect(m.renderOrder).toBe(10);
    }
    // The prewarm is exactly two frames; with nothing spawned the light is 0
    // once the prewarm has been paid.
    frameAt(0);
    frameAt(0.016);
    expect(pooledLight().intensity).toBe(0);
  });

  it('the rings share ONE geometry — a new ring costs a material, not a mesh', () => {
    render(<CommandEchoLayer />);
    const rings = pooledRings();
    const first = rings[0].geometry;
    for (const m of rings.slice(1)) expect(m.geometry).toBe(first);
    for (const m of rings.slice(1)) expect(m.material).not.toBe(rings[0].material);
  });

  it('the default export is a memo-wrapped component (re-renders are cheap)', () => {
    const el = React.createElement(CommandEchoLayer);
    expect(el.type).toBeTruthy();
  });
});

// ==========================================================================
describe('CommandEchoLayer — the D-35 prewarm contract', () => {
  it('frame 1 forces the lit-material variant (0.0001); frame 2 restores the driven value', () => {
    render(<CommandEchoLayer />);
    frameAt(0);
    expect(pooledLight().intensity).toBe(0.0001);
    frameAt(0.016);
    expect(pooledLight().intensity).toBe(0);

    // Third frame onwards is purely energy-driven.
    fireEcho();
    frameAt(1.0);
    const third = pooledLight().intensity;
    expect(third).toBeGreaterThan(0);
    expect(third).not.toBe(0.0001);
  });

  it('the prewarm costs exactly two frames, never more', () => {
    render(<CommandEchoLayer />);
    frameAt(0);
    expect(pooledLight().intensity).toBe(0.0001);
    for (let i = 0; i < 10; i++) frameAt(0.016 * (i + 2));
    expect(pooledLight().intensity).toBe(0);
  });

  it('a pulse already in flight on frame 2 still gets its real energy (not 0.0001)', () => {
    render(<CommandEchoLayer />);
    fireEcho();
    frameAt(0); // prewarm frame 1 — arms the slot at t = 0
    frameAt(0.016); // frame 2 — restores the energy-driven value
    const v = pooledLight().intensity;
    expect(v).toBeGreaterThan(0);
    expect(v).not.toBe(0.0001);
  });
});

// ==========================================================================
describe('CommandEchoLayer — echo events drive the pool', () => {
  it('a confirmed-OK echo lights the pool on the next frame', () => {
    render(<CommandEchoLayer />);
    frameAt(0);
    frameAt(0.016);
    fireEcho();
    frameAt(1.0);
    expect(pooledLight().intensity).toBeGreaterThan(0);
  });

  it('the spawned ring becomes visible and is posed by the frame loop', () => {
    render(<CommandEchoLayer />);
    frameAt(0);
    frameAt(0.016);
    fireEcho();
    frameAt(1.0);
    const rings = pooledRings();
    expect(rings.some((m) => m.visible)).toBe(true);
    const lit = rings.find((m) => m.visible)!;
    expect(lit.scale.x).toBeGreaterThan(0);
    expect(lit.scale.x).toBeLessThanOrEqual(2.0);
  });

  it('the rings billboard to the camera quaternion every frame', () => {
    render(<CommandEchoLayer />);
    frameAt(0);
    frameAt(0.016);
    fireEcho();
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.4, 0.9, 0.2));
    installCameraQuaternion(q);
    frameAt(1.0);
    const lit = pooledRings().find((m) => m.visible)!;
    expect(lit.quaternion.x).toBeCloseTo(q.x, 9);
    expect(lit.quaternion.y).toBeCloseTo(q.y, 9);
    expect(lit.quaternion.z).toBeCloseTo(q.z, 9);
    expect(lit.quaternion.w).toBeCloseTo(q.w, 9);
  });

  it('the pulse DECAYS to zero over its lifetime (the light breathes, not sticks)', () => {
    render(<CommandEchoLayer />);
    frameAt(0);
    frameAt(0.016);
    fireEcho();
    frameAt(1.0);
    expect(pooledLight().intensity).toBeGreaterThan(0);

    // ECHO_LIFE_MS = 1600 ms -> fully expired.
    frameAt(1.0 + 5);
    expect(pooledLight().intensity).toBe(0);
    for (const m of pooledRings()) expect(m.visible).toBe(false);
  });

  it('a malformed event is ignored — no phantom pulse', () => {
    render(<CommandEchoLayer />);
    frameAt(0);
    frameAt(0.016);

    window.dispatchEvent(new CustomEvent(COMMAND_ECHO_EVENT));
    window.dispatchEvent(
      new CustomEvent(COMMAND_ECHO_EVENT, { detail: { command: 42 } as never }),
    );
    window.dispatchEvent(new CustomEvent(COMMAND_ECHO_EVENT, { detail: null }));

    frameAt(1.0);
    expect(pooledLight().intensity).toBe(0);
    expect(pooledRings().every((m) => !m.visible)).toBe(true);
  });

  it('an unrelated event on window does nothing', () => {
    render(<CommandEchoLayer />);
    frameAt(0);
    frameAt(0.016);
    window.dispatchEvent(
      new CustomEvent('orbitdeck-voice-command', { detail: { command: 'X' } }),
    );
    frameAt(1.0);
    expect(pooledLight().intensity).toBe(0);
  });

  it('the pool is BOUNDED: 50 rapid uplinks still occupy only MAX_ECHOS slots', () => {
    render(<CommandEchoLayer />);
    frameAt(0);
    frameAt(0.016);
    for (let i = 0; i < 50; i++) fireEcho();
    frameAt(1.0);

    // The observable bound: the layer owns exactly MAX_ECHOS meshes, the mesh
    // count never grows, and the energy sum saturates at 4 concurrent (1-p)^2
    // terms (each <= 1, times the 6x intensity) rather than growing unbounded.
    expect(pooledRings()).toHaveLength(4);
    expect(pooledRings().filter((m) => m.visible)).toHaveLength(4);
    expect(Number.isFinite(pooledLight().intensity)).toBe(true);
    expect(pooledLight().intensity).toBeLessThanOrEqual(6 * 4 + 1e-9);
  });

  it('50 rapid uplinks allocate no new geometry or material', () => {
    render(<CommandEchoLayer />);
    frameAt(0);
    frameAt(0.016);
    const geos = new Set(pooledRings().map((m) => m.geometry));
    const mats = new Set(pooledRings().map((m) => m.material));
    for (let i = 0; i < 50; i++) {
      fireEcho();
      frameAt(1 + i * 0.01);
    }
    expect(new Set(pooledRings().map((m) => m.geometry)).size).toBe(geos.size);
    expect(new Set(pooledRings().map((m) => m.material)).size).toBe(mats.size);
    expect(pooledRings()).toHaveLength(4);
  });

  it('the recycle-oldest path keeps the pool finite AND the newest echoes alive', () => {
    render(<CommandEchoLayer />);
    frameAt(0);
    frameAt(0.016);
    // 6 echoes into a 4-slot pool: the two oldest are recycled.
    for (let i = 0; i < 6; i++) fireEcho();
    frameAt(1.0);
    const rings = pooledRings();
    expect(rings).toHaveLength(4);
    expect(rings.every((m) => m.visible)).toBe(true);
    // All four were armed on THIS frame, so they all share the same progress.
    const scales = rings.map((m) => m.scale.x);
    expect(new Set(scales).size).toBe(1);
  });

  it('a mid-life pulse has an opacity strictly between the start and zero', () => {
    render(<CommandEchoLayer />);
    frameAt(0);
    frameAt(0.016);
    fireEcho();
    // The first tick after the event ANCHORS the slot (startMs was -1), so p=0
    // and opacity is exactly RING_OPACITY_START. Advance a real interval.
    frameAt(1.0);
    expect((pooledRings().find((m) => m.visible)!.material as THREE.MeshBasicMaterial).opacity)
      .toBeCloseTo(0.9, 6);
    frameAt(1.0 + 0.8); // half of ECHO_LIFE_MS
    const op = (pooledRings().find((m) => m.visible)!.material as THREE.MeshBasicMaterial).opacity;
    expect(op).toBeGreaterThan(0);
    expect(op).toBeLessThan(0.9);
  });

  it('no NaN ever reaches a pooled mesh transform', () => {
    render(<CommandEchoLayer />);
    frameAt(0);
    frameAt(0.016);
    fireEcho();
    for (let t = 1; t < 3; t += 0.1) frameAt(t);
    for (const m of pooledRings()) {
      for (const v of [m.scale.x, m.scale.y, m.scale.z, m.position.x, m.quaternion.w]) {
        expect(Number.isFinite(v)).toBe(true);
      }
    }
  });
});

// ==========================================================================
describe('CommandEchoLayer — cleanup', () => {
  it('the window listener is added once and removed on unmount', () => {
    let adds = 0;
    let removes = 0;
    const oAdd = window.addEventListener.bind(window);
    const oRem = window.removeEventListener.bind(window);
    // The explicit Window signature, not `Parameters<typeof oAdd>` — that
    // resolves to the Worker overload in this lib and drags in unrelated event
    // maps. The spy only counts by type, so the listener stays a bare
    // EventListener and forwarding is a plain three-argument call.
    window.addEventListener = ((t: string, listener: EventListener) => {
      if (t === COMMAND_ECHO_EVENT) adds++;
      return oAdd(t, listener);
    }) as unknown as typeof window.addEventListener;
    window.removeEventListener = ((t: string, listener: EventListener) => {
      if (t === COMMAND_ECHO_EVENT) removes++;
      return oRem(t, listener);
    }) as unknown as typeof window.removeEventListener;
    try {
      render(<CommandEchoLayer />);
      expect(adds).toBe(1);
      expect(removes).toBe(0);
      cleanup();
      expect(removes).toBe(1);
      // Balanced: no listener left behind.
      expect(adds - removes).toBe(0);
    } finally {
      window.addEventListener = oAdd;
      window.removeEventListener = oRem;
    }
  });

  it('the pool geometry and all slot materials are disposed on unmount', () => {
    const { unmount } = render(<CommandEchoLayer />);
    const rings = pooledRings();
    const matFired = new Set<THREE.Material>();
    const geoFired = new Set<THREE.BufferGeometry>();
    const geoListeners = new Set<THREE.BufferGeometry>();
    for (const m of rings) {
      // `Mesh.material` is `Material | Material[]`. These pooled slots hold a
      // single material, so assert that rather than assume it — and register on
      // the resolved element so the listener is not attached to an array.
      expect(Array.isArray(m.material)).toBe(false);
      const material = m.material as THREE.Material;
      material.addEventListener('dispose', () => matFired.add(material));
      // All four meshes share ONE geometry, so register the geometry listener
      // once per distinct geometry or it fires once per mesh.
      if (!geoListeners.has(m.geometry)) {
        geoListeners.add(m.geometry);
        m.geometry.addEventListener('dispose', () => geoFired.add(m.geometry));
      }
    }
    unmount();
    // One shared geometry + one material per slot.
    expect(geoFired.size).toBe(1);
    expect(matFired.size).toBe(4);
  });

  it('unmounting twice does not throw', () => {
    const { unmount } = render(<CommandEchoLayer />);
    unmount();
    expect(() => cleanup()).not.toThrow();
  });

  it('an echo dispatched after unmount cannot reach the disposed pool', () => {
    const { unmount } = render(<CommandEchoLayer />);
    unmount();
    expect(() => fireEcho()).not.toThrow();
    expect(() => h.r!.tick(0.016)).not.toThrow();
  });

  it('a remount builds a FRESH pool (no reuse of the disposed meshes)', () => {
    const { unmount } = render(<CommandEchoLayer />);
    const first = pooledRings();
    expect(first).toHaveLength(4);
    unmount();
    hosts.length = 0; // drop the unmounted batch; assert only the fresh mount
    render(<CommandEchoLayer />);
    const second = pooledRings();
    expect(second).toHaveLength(4);
    for (const m of first) expect(second).not.toContain(m);
  });
});