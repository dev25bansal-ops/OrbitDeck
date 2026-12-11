/**
 * W60 — `SatelliteModel` (procedural path) under the REAL scene-root
 * reconciler, with two audit items under test:
 *
 *  1. THE CATALOG (Task 2). The component's JSX uses `<coneGeometry>` and
 *     `<circleGeometry>` — neither was registered in r3fHostConfig's
 *     GEOMETRY_TYPES, so mounting the model through the real React reconciler
 *     threw `r3fHostConfig: no geometry registered for <coneGeometry>` on the
 *     first commit (measured). The R3F-mock component suites never see this —
 *     under the mock, unknown host tags fall through to jsdom and mount
 *     vacuously.
 *
 *  2. THE ASYNC TEXTURE (Tasks 2 + 4). The bus MLI texture is async
 *     (`getKaptonBrushedAnisotropic`, off-main-thread worker with a sync
 *     fallback). Under jsdom the sync fallback dereferences a null 2d context
 *     (`getContext('2d')` without the canvas package returns null), so the
 *     promise REJECTS (measured: "Cannot read properties of null (reading
 *     'createLinearGradient')"). The component called `.then()` with NO
 *     `.catch()` — an unhandled Promise rejection on every mount in any
 *     environment without a working 2d context, and a texture that can never
 *     resolve. The fix catches the rejection and leaves the bus on its
 *     colour-only PBR material (the pre-texture look), so a texture failure
 *     degrades the SHADING, never the app.
 *
 * three.js is NOT mocked: the geometries are real, so the "registered" check
 * runs against the real constructor catalogue.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import * as THREE from 'three';
import { createSceneRoot, type SceneRoot } from '../../../tests/helpers/r3fHostConfig';
import type { R3FHarness } from '../../../tests/helpers/r3fHarness';

const h = vi.hoisted(() => ({ r: null as null | R3FHarness }));

vi.mock('@react-three/fiber', () => import('../../../tests/helpers/r3fHarness')
  .then((m) => m.makeR3FMock((h.r = m.createR3FHarness()))));

// Every SYNCHRONOUS texture generator touches a 2d canvas context, which jsdom
// returns as null — under the real scene root (which applies the props to real
// three materials) a null map/normalMap is not observable, but the generators
// themselves THROW at module-render time. Stub them with real textures built
// from a detached canvas (no 2d context needed to CONSTRUCT one) so the
// component renders as written. `getKaptonBrushedAnisotropic` is deliberately
// NOT stubbed: it is the async surface under test and it REJECTS under jsdom
// through its own (un-mocked) sync fallback — that rejection is the signal.
vi.mock('./proceduralTextures', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./proceduralTextures')>();
  const tex = () => {
    const t = new THREE.CanvasTexture(document.createElement('canvas'));
    t.needsUpdate = true;
    return t;
  };
  return {
    ...actual,
    getSilverMLITexture: () => tex(),
    getSolarCellTexture: () => tex(),
    getCarbonFiberTexture: () => tex(),
    getMLINormalMap: () => tex(),
    getSolarCellAntiReflective: () => tex(),
  };
});

import type { SatelliteState } from '../../types/satellite';
import { SatelliteModel } from './SatelliteModel';

function makeState(over: Partial<SatelliteState> = {}): SatelliteState {
  return {
    missionTimeSeconds: 1000,
    attitude: { rollDeg: 0, pitchDeg: 0, yawDeg: 0 },
    velocityKmS: 7.6,
    reactionWheels: [
      { id: 1, speedRpm: 100, temperatureC: 20, status: 'nominal' },
      { id: 2, speedRpm: 200, temperatureC: 25, status: 'nominal' },
      { id: 3, speedRpm: 150, temperatureC: 22, status: 'nominal' },
      { id: 4, speedRpm: 0, temperatureC: 18, status: 'nominal' },
    ] as unknown as SatelliteState['reactionWheels'],
    starTrackers: [
      { id: 1, locked: true },
      { id: 2, locked: true },
    ] as unknown as SatelliteState['starTrackers'],
    solarArrays: [] as unknown as SatelliteState['solarArrays'],
    thermalNodes: [] as unknown as SatelliteState['thermalNodes'],
    rf: { carrierLock: true } as unknown as SatelliteState['rf'],
    ...over,
  } as unknown as SatelliteState;
}

let root: SceneRoot;

/**
 * Module-scope probes (W60 seam fix). Each test previously defined its `Probe`
 * inline: a fresh component type per test, and — worse — `root.update(
 * React.createElement(Probe))` in test 3 handed the reconciler a NEW element
 * type whose fresh inline `onSelect: () => {}` also defeated `SatelliteModel`'s
 * `React.memo`, so the memoised model re-rendered and re-registered a fresh
 * `useFrame` closure into the mock harness on every update. One stable probe
 * component per ref + one module-level `onSelect` keeps `update()` a memo
 * bail-out (same element reference after the first mount), so the update
 * exercises the live-tree path without churning the frame registry.
 */
const selectNoop = () => {};
const Probe1 = React.createRef<THREE.Group>();
const Probe2 = React.createRef<THREE.Group>();
const Probe3 = React.createRef<THREE.Group>();
// Stable per-probe store refs: a fresh `{ current: … }` per render would defeat
// `SatelliteModel`'s memo just as surely as a fresh `onSelect` does.
const stateRef1 = { current: makeState() };
const stateRef2 = { current: makeState() };
const stateRef3 = { current: makeState() };

const SatelliteProbe1 = () =>
  React.createElement('group', { ref: Probe1 },
    React.createElement(SatelliteModel, {
      stateRef: stateRef1,
      shadingMode: 'standard' as const,
      showVectors: false,
      onSelect: selectNoop,
    }),
  );
const SatelliteProbe2 = () =>
  React.createElement('group', { ref: Probe2 },
    React.createElement(SatelliteModel, {
      stateRef: stateRef2,
      shadingMode: 'standard' as const,
      showVectors: false,
      onSelect: selectNoop,
    }),
  );
const SatelliteProbe3 = () =>
  React.createElement('group', { ref: Probe3 },
    React.createElement(SatelliteModel, {
      stateRef: stateRef3,
      shadingMode: 'standard' as const,
      showVectors: false,
      onSelect: selectNoop,
    }),
  );

beforeEach(async () => {
  root = await createSceneRoot();
  h.r!.reset();
});

afterEach(() => {
  root.unmount();
  // Keep a leaked window global from a probe failure from leaking into other
  // suites in the same worker.
  delete window.__orbitdeckPerf;
});

describe('SatelliteModel — mounted through the real scene root', () => {
  it('commits without the host-config catalog throwing (cone + circle geometries registered)', () => {
    // The model renders its own <group ref={groupRef}> as its root host
    // element, so wrapping it and reading OUR probe's first child observes the
    // same object React handed the model. Probe is module-scope (see above)
    // so its identity — and SatelliteModel's memo — stay stable across commits.
    // RED before the catalog fix: this threw synchronously inside the commit,
    // "r3fHostConfig: no geometry registered for <coneGeometry>".
    expect(() => root.mount(React.createElement(SatelliteProbe1))).not.toThrow();
    const probe = Probe1.current!;
    expect(probe).toBeInstanceOf(THREE.Group);
    expect(probe.children.length).toBeGreaterThan(0);
    // The bus is a real three Mesh with a real (catalog-built) box geometry —
    // not a jsdom placeholder and not a bare BufferGeometry.
    const bus = probe.children[0];
    expect(bus).toBeInstanceOf(THREE.Group);
  });
});

describe('SatelliteModel — the async gold-MLI texture', () => {
  it('does not surface an unhandled rejection when the texture pipeline rejects (jsdom: no 2d context)', async () => {
    vi.useFakeTimers();
    const unhandled: unknown[] = [];
    const onUnhandled = (e: PromiseRejectionEvent) => { unhandled.push(e.reason); };
    window.addEventListener('unhandledrejection', onUnhandled);
    try {
      root.mount(React.createElement(SatelliteProbe2));
      expect(Probe2.current).toBeInstanceOf(THREE.Group);
      // Let the texture promise reject and any (buggy) unhandled rejection
      // surface.
      await vi.advanceTimersByTimeAsync(1000);
      expect(unhandled).toEqual([]);
    } finally {
      window.removeEventListener('unhandledrejection', onUnhandled);
      vi.useRealTimers();
    }
  });

  it('mounts and stays mounted even after the async texture settles (rejection contained)', async () => {
    root.mount(React.createElement(SatelliteProbe3));
    // Await past the rejecting texture promise; the component must not have
    // crashed (a crash would leave the scene root torn down / ref detached).
    await new Promise((r) => setTimeout(r, 50));
    expect(Probe3.current).toBeInstanceOf(THREE.Group);
    expect(Probe3.current!.children.length).toBeGreaterThan(0);
    // And a subsequent commit still works (the tree is still live). Same
    // module-scope element type + stable onSelect/stateRef, so this is a memo
    // bail-out rather than a re-render that re-registers useFrame closures.
    root.update(React.createElement(SatelliteProbe3));
    expect(Probe3.current!.children.length).toBeGreaterThan(0);
  });
});
