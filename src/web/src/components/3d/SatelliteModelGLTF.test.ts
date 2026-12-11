/**
 * Subpath-portable GLB URLs (vite `base: './'`).
 *
 * `SatelliteModelGLTF.tsx` builds its hero + LOD1 asset URLs as
 * `${import.meta.env.BASE_URL}models/satellite/...` (the landingMedia idiom),
 * so the same build fetches `/models/...` at the root, `./models/...` when
 * served relatively, and `/demo/models/...` under a subpath mount. These
 * tests pin the EXPORTED constants under each BASE_URL via the
 * `vi.stubEnv` + `vi.resetModules()` idiom — the module reads BASE_URL once
 * at evaluation time, so each case re-imports a fresh copy. The default
 * (unstubbed) case pins root behaviour byte-identical to the old
 * root-absolute literals.
 *
 * The module HEAD-probes both URLs (via the exported `checkAssetAvailable`)
 * and passes them to drei's `useGLTF`; the probe case calls the exported
 * helper DIRECTLY with `GLB_URL`/`GLB_LOD1_URL` under a stubbed `fetch`, so
 * the constants are proven to be the actual fetch inputs, not dead exports,
 * and the fetched set is guaranteed non-empty for the assertion loop.
 *
 * The component-wiring suite below drives the REAL component through the
 * existing seams — `@react-three/fiber` via `tests/helpers/r3fHarness.ts`
 * (the `useFrame` capture) and `@react-three/drei` via a recording
 * `useGLTF` mock — rendered into a real three.js scene by
 * `tests/helpers/r3fHostConfig.ts`'s `createSceneRoot()`. That pins what the
 * direct-probe cases cannot: the URLs/method/`ok` handling of the FETCHES THE
 * COMPONENT ITSELF MAKES (both effects), the `useGLTF(GLB_URL)` /
 * `useGLTF(GLB_LOD1_URL)` call wiring, the LOD1 `preload` on probe success,
 * the procedural proxy as the LOD1 Suspense fallback while the LOD1 parse is
 * pending (the blank-satellite gap: at distance ≥25 LOD0 hides, so a null
 * fallback rendered nothing), and `console.warn` (not `info`) from the load
 * boundary on a LOD1 failure.
 *
 * What remains UNPINNED (stated, not hidden): the frame-loop visibility swap
 * itself (LOD0 hidden / LOD1 shown at ≥25) is `showLod0At`/`showLod1At` in
 * `satelliteGltfPipeline.ts`, pinned numerically by
 * `satelliteModelFrameContract.test.ts` — this suite pins that the pending
 * LOD1 layer's fallback is the proxy, not that the frame loop toggles it.
 * The real drei loader/cache semantics (a real `preload` warming, a real
 * parse rejection) are replaced by the recording mock; only the component's
 * CALLS into them are pinned.
 */
import { afterEach, beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import React from 'react';
import * as THREE from 'three';
import { render, cleanup, waitFor } from '@testing-library/react';

// ── component-wiring harness (hoisted mocks) ─────────────────────────────────
//
// `@react-three/fiber` is replaced by the maintained harness so `useFrame`
// registrations are captured instead of requiring a WebGL renderer; the
// component renders for real into a three.js scene via `createSceneRoot()`
// (imported lazily inside each case so `vi.resetModules()` re-imports of the
// module under test do not strand a stale reconciler).
const h = vi.hoisted(() => ({
  r: null as null | import('../../../tests/helpers/r3fHarness').R3FHarness,
}));
vi.mock('@react-three/fiber', async () => {
  const m = await import('../../../tests/helpers/r3fHarness');
  return m.makeR3FMock((h.r = m.createR3FHarness()));
});

/**
 * Recording drei mock. `mode` drives the LOD1 branch only (the hero path is
 * what must NOT be disturbed by the LOD1 cases):
 *  - 'ok'      — every `useGLTF` resolves immediately with an empty scene.
 *  - 'suspend' — the LOD1 `useGLTF` throws a never-settling promise, i.e. the
 *                parse is still pending and React Suspense holds the layer.
 *  - 'throw'   — the LOD1 `useGLTF` throws synchronously, i.e. the parse
 *                failed and the load boundary must degrade to the proxy.
 * `preload` is a real static on the mock so the component's guarded
 * `typeof useGLTF.preload === 'function'` check takes the preload branch.
 */
const dreiState = vi.hoisted(() => ({
  calls: [] as string[],
  preloads: [] as string[],
  mode: 'ok' as 'ok' | 'suspend' | 'throw',
}));
vi.mock('@react-three/drei', () => {
  const scene = new THREE.Group();
  const useGLTF = Object.assign(
    (path?: string) => {
      dreiState.calls.push(String(path));
      if (path?.includes('lod1') && dreiState.mode === 'suspend') {
        throw new Promise(() => {});
      }
      if (path?.includes('lod1') && dreiState.mode === 'throw') {
        throw new Error('lod1 parse failed');
      }
      return { scene, nodes: {}, materials: {}, animations: [] };
    },
    {
      preload: (path?: string) => {
        dreiState.preloads.push(String(path));
      },
    },
  );
  const passthrough = (name: string) => {
    const C = (props: Record<string, unknown>) =>
      React.createElement('div', { 'data-drei': name }, props.children as React.ReactNode);
    C.displayName = name;
    return C;
  };
  return { useGLTF, Html: passthrough('Html') };
});

import SatelliteModelGltfOrProcedural from './SatelliteModelGLTF';
import type { SatelliteState } from '../../types/satellite';

/**
 * The ok:false hero branch renders the REAL procedural `<SatelliteModel/>`,
 * whose synchronous texture generators dereference a 2d canvas context
 * (`canvas.getContext('2d')!`) — null under jsdom, which throws inside the
 * memo and would tear the branch down before it can be observed. Install the
 * same minimal 2d stub `Satellite3DViewerR3F.keymap.test.tsx` uses (and that
 * `SatelliteModel.seam.test.tsx` achieves by mocking the generators): every
 * method the generators call returns a harmless stand-in. Restored in
 * `afterAll` so no other suite inherits it.
 */
const originalGetContext = HTMLCanvasElement.prototype.getContext;
beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = function stub(this: HTMLCanvasElement, id: string) {
    if (id !== '2d') return originalGetContext.call(this, id);
    return {
      fillStyle: '#000',
      strokeStyle: '#000',
      lineWidth: 1,
      fillRect: () => {},
      strokeRect: () => {},
      beginPath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      arc: () => {},
      fill: () => {},
      stroke: () => {},
      closePath: () => {},
      createLinearGradient: () => ({ addColorStop: () => {} }),
      createRadialGradient: () => ({ addColorStop: () => {} }),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        data: new Uint8ClampedArray(w * h * 4),
        width: w,
        height: h,
      }),
      putImageData: () => {},
      createImageData: (w: number, h: number) => ({
        data: new Uint8ClampedArray(w * h * 4),
        width: w,
        height: h,
      }),
      drawImage: () => {},
      clearRect: () => {},
      save: () => {},
      restore: () => {},
      translate: () => {},
      rotate: () => {},
      scale: () => {},
      setTransform: () => {},
      createPattern: () => null,
      measureText: () => ({ width: 0 }),
      fillText: () => {},
      strokeText: () => {},
      bezierCurveTo: () => {},
      quadraticCurveTo: () => {},
      ellipse: () => {},
      rect: () => {},
      clip: () => {},
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      canvas: this,
    } as unknown as CanvasRenderingContext2D;
  } as typeof HTMLCanvasElement.prototype.getContext;
});
afterAll(() => {
  HTMLCanvasElement.prototype.getContext = originalGetContext;
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
  dreiState.calls = [];
  dreiState.preloads = [];
  dreiState.mode = 'ok';
});

async function importGltfModule() {
  return import('./SatelliteModelGLTF');
}

/**
 * Fresh module + fresh component for a wiring case. `vi.resetModules()` alone
 * does not clear the probe cache: the module-level `assetProbeCache` Map is
 * per-module-instance, but React's reconciler keeps the FIRST mounted
 * component instance's effects alive across cases (the static import above is
 * the same module the earlier cases mounted), so a later case can observe a
 * cached `true` from an earlier case's fetch stub. Re-importing after
 * `resetModules` yields a fresh cache + fresh component type per case.
 * (Verified empirically: without this, the two `ok:false` cases pass alone
 * and fail in-file with the previous case's `true` still cached.)
 */
async function freshWrapper() {
  vi.resetModules();
  const mod = await importGltfModule();
  return mod.default;
}

/** Minimal live state: only the fields the frame loop reads on mount. */
function makeState(): SatelliteState {
  return {
    missionTimeSeconds: 1000,
    attitude: { rollDeg: 0, pitchDeg: 0, yawDeg: 0 },
    velocityKmS: 7.6,
    reactionWheels: [],
    starTrackers: [],
    solarArrays: [],
    thermalNodes: [],
    rf: { carrierLock: true },
  } as unknown as SatelliteState;
}

function elementFor(
  stateRef: { current: SatelliteState },
  Comp: React.ComponentType<{ stateRef: { current: SatelliteState }; shadingMode: 'standard'; showVectors: boolean; onSelect: () => void }> = SatelliteModelGltfOrProcedural,
) {
  return React.createElement(Comp, {
    stateRef,
    shadingMode: 'standard' as const,
    showVectors: false,
    onSelect: () => {},
  });
}

/**
 * Is the procedural LOD1 proxy (named `lod1-procedural-proxy` by
 * `buildLod1ProxyGroup` in satelliteGltfPipeline.ts) present in the scene?
 */
function hasProxy(rootObject: THREE.Object3D): boolean {
  let found = false;
  rootObject.traverse((o) => {
    if (o.name === 'lod1-procedural-proxy') found = true;
  });
  return found;
}

/**
 * RequestInit-aware fetch stub: records the URL **and** the init object so a
 * case can assert the method, not just the URL. `okFor(url)` decides the
 * `ok` flag per URL so the hero and LOD1 probes can diverge.
 */
function stubFetch(okFor: (url: string) => boolean) {
  const fetches: Array<{ url: string; method: string | undefined }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: unknown, init?: RequestInit) => {
      fetches.push({ url: String(url), method: init?.method });
      return { ok: okFor(String(url)) } as Response;
    }),
  );
  return fetches;
}

async function flushProbeRound(): Promise<void> {
  await new Promise((r) => setTimeout(r, 30));
}

describe('GLB URLs are BASE_URL-relative (subpath deployment)', () => {
  it("default (BASE_URL='/') is byte-identical to the old root-absolute URLs", async () => {
    const mod = await importGltfModule();
    expect(mod.GLB_URL).toBe('/models/satellite/satellite.glb');
    expect(mod.GLB_LOD1_URL).toBe('/models/satellite/satellite-lod1.glb');
  });

  it.each([
    ['./', './models/satellite/satellite.glb', './models/satellite/satellite-lod1.glb'],
    ['/demo/', '/demo/models/satellite/satellite.glb', '/demo/models/satellite/satellite-lod1.glb'],
  ])("BASE_URL=%j → %j / %j (normalized exactly once, no doubled slash)", async (baseUrl, glb, lod1) => {
    vi.stubEnv('BASE_URL', baseUrl);
    const mod = await importGltfModule();
    expect(mod.GLB_URL).toBe(glb);
    expect(mod.GLB_LOD1_URL).toBe(lod1);
    expect(mod.GLB_URL).not.toContain('//models/');
    expect(mod.GLB_URL).not.toContain('././');
  });

  it('no probe refetches a root-absolute /models/ URL under a subpath base', async () => {
    vi.stubEnv('BASE_URL', '/demo/');
    const fetched: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        fetched.push(String(url));
        return { ok: true } as Response;
      }),
    );
    const mod = await importGltfModule();
    expect(mod.GLB_URL).toBe('/demo/models/satellite/satellite.glb');
    expect(mod.GLB_LOD1_URL).toBe('/demo/models/satellite/satellite-lod1.glb');
    // Drive the exported probe with both constants — the same calls the two
    // component effects make (GltfSatellite probes GLB_LOD1_URL,
    // SatelliteModelGltfOrProcedural probes GLB_URL). Previously this case
    // only imported the module, so nothing ever called the probe, `fetched`
    // stayed empty, and the loop below asserted vacuously over an empty set.
    await mod.checkAssetAvailable(mod.GLB_URL);
    await mod.checkAssetAvailable(mod.GLB_LOD1_URL);
    expect(fetched).toContain('/demo/models/satellite/satellite.glb');
    expect(fetched).toContain('/demo/models/satellite/satellite-lod1.glb');
    // Every models fetch the probe makes must carry the subpath — never the
    // old root-absolute form:
    for (const u of fetched.filter((f) => f.includes('models/satellite'))) {
      expect(u.startsWith('/demo/models/satellite/')).toBe(true);
    }
    expect(fetched.some((f) => f === '/models/satellite/satellite.glb')).toBe(false);
    expect(fetched.some((f) => f === '/models/satellite/satellite-lod1.glb')).toBe(false);
  });

  it('the probe sends HEAD and maps ok:false to unavailable (direct helper)', async () => {
    // Pins checkAssetAvailable itself: method HEAD (a GET would download the
    // whole GLB just to probe it) and ok:false → false (the procedural
    // selection). Mutation: dropping `{ method: 'HEAD' }` or the `.ok` read
    // leaves the fetch log's method undefined / the result true — both fail.
    const fetches = stubFetch(() => false);
    const mod = await importGltfModule();
    await expect(mod.checkAssetAvailable(mod.GLB_LOD1_URL)).resolves.toBe(false);
    // The module graph's background services fetch on import too (scenario
    // packs, space weather) — filter to the probe's own URL so the assertion
    // is about the probe call, not the import side effects.
    expect(fetches.filter((f) => f.url === mod.GLB_LOD1_URL)).toEqual([
      { url: mod.GLB_LOD1_URL, method: 'HEAD' },
    ]);
  });
});

describe('SatelliteModelGltfOrProcedural — component wiring (real scene root)', () => {
  it('probes both URLs with HEAD through the component effects, preloads both on success, and calls useGLTF with the same URLs', async () => {
    // The wiring the direct-probe cases cannot see: WHICH URLs the two
    // effects fetch (and with what method), that the hero preload fires in
    // parallel with its probe, that the LOD1 preload fires once its probe
    // succeeds, and that useGLTF receives GLB_URL / GLB_LOD1_URL — not the
    // probe's URLs duplicated or swapped. Mutations: swapping the two probe
    // args, dropping either preload, or pointing useGLTF at the wrong
    // constant each break a distinct assertion below.
    const fetches = stubFetch(() => true);
    const Comp = await freshWrapper();
    const { createSceneRoot } = await import('../../../tests/helpers/r3fHostConfig');
    const root = await createSceneRoot();
    const stateRef = { current: makeState() };
    root.mount(elementFor(stateRef, Comp));
    await flushProbeRound();
    // Both effects probed, both with HEAD, exactly the exported constants.
    expect(fetches).toContainEqual({ url: '/models/satellite/satellite.glb', method: 'HEAD' });
    expect(fetches).toContainEqual({ url: '/models/satellite/satellite-lod1.glb', method: 'HEAD' });
    // Hero preload is parallel with the probe; LOD1 preload follows its
    // probe success. Both observed exactly once in this mount.
    expect(dreiState.preloads).toContain('/models/satellite/satellite.glb');
    expect(dreiState.preloads).toContain('/models/satellite/satellite-lod1.glb');
    // useGLTF was driven with the hero URL (GltfSatellite) and, once the LOD1
    // probe flipped the layer on, the LOD1 URL (GltfLod1Layer).
    expect(dreiState.calls).toContain('/models/satellite/satellite.glb');
    expect(dreiState.calls).toContain('/models/satellite/satellite-lod1.glb');
    // Resolved LOD1: the GLB layers render, the proxy does not linger.
    expect(hasProxy(root.rootObject)).toBe(false);
    root.unmount();
  });

  // ── the two cases below render through react-dom, not the scene root.
  // The scene-root cases above settle on a microtask flush because their
  // probe resolves TRUE and the GLB branch mounts immediately (glbOk === null
  // renders the GLB tree). The ok:false branches are different: they only
  // appear when the probe promise resolves false and setState commits — and
  // a setState issued from a promise `.then` outside the scene root's `act`
  // does not flush into that root (verified empirically: the tree stays on
  // the pending branch). react-dom's `render` + `waitFor` flushes those
  // updates. Two further harness facts (also verified empirically, stated so
  // the assertions' meaning is honest):
  //   1. The wrapper mounts GltfSatellite while glbOk === null (the Suspense
  //      fallback IS the GLB tree's own render), so `useGLTF(GLB_URL)` IS
  //      called once before the hero probe resolves false. The observable
  //      branch signal is therefore the tree SWAP (verified empirically):
  //      the pending GLB tree has primitives and NO meshes; once the probe
  //      resolves false the procedural <SatelliteModel/> replaces it — meshes
  //      appear and the count changes. (The procedural tree also contains
  //      <primitive>s from its own guidance vectors, so "no primitives" is
  //      NOT a valid signal; meshes-present is.)
  //   2. When the LOD1 probe resolves false, GltfSatellite stays mounted on
  //      the GLB branch (hero probe true) with the proxy as its distant
  //      layer; the LOD1 layer never mounts, so no LOD1 preload/call is
  //      recorded. That absence IS the branch signal there.

  it('ok:false on the hero probe swaps to the procedural model tree', async () => {
    // The wrapper's other branch: glbOk === false renders <SatelliteModel/>.
    // Mutation: ignoring `res.ok` in the probe (always true) keeps the GLB
    // tree mounted — primitives, no meshes — and flipping the
    // `glbOk === false` check likewise. The hero preload still fires
    // (intentionally parallel with the probe), so nothing is asserted about
    // it here.
    stubFetch((url) => !url.endsWith('satellite.glb'));
    const Comp = await freshWrapper();
    const stateRef = { current: makeState() };
    const { container } = render(elementFor(stateRef, Comp));
    // GLB branch mounts during the pending window (glbOk === null):
    // primitives only, no meshes.
    expect(container.querySelectorAll('primitive').length).toBeGreaterThan(0);
    expect(container.querySelectorAll('mesh').length).toBe(0);
    // Once the hero probe resolves false, the procedural model replaces it:
    // its mesh tree appears.
    await waitFor(() =>
      expect(container.querySelectorAll('mesh').length).toBeGreaterThan(0),
    );
  });

  it('ok:false on the LOD1 probe never preloads or calls useGLTF for LOD1', async () => {
    // GltfSatellite's branch: lod1GlbAvailable stays false, so the distant
    // layer is the proxy outright and GltfLod1Layer never mounts. Mutations:
    // preloading LOD1 unconditionally (before/independent of the probe) or
    // ignoring `res.ok` records the LOD1 preload/call asserted absent here.
    // The proxy-presence half of this branch is pinned by the suspend
    // scene-root case below (same proxy, reached via the fallback); here the
    // observable is the absence of any LOD1 loader traffic once the hero
    // branch has settled.
    stubFetch((url) => !url.endsWith('satellite-lod1.glb'));
    const Comp = await freshWrapper();
    const stateRef = { current: makeState() };
    render(elementFor(stateRef, Comp));
    await waitFor(() =>
      expect(dreiState.preloads).toContain('/models/satellite/satellite.glb'),
    );
    await flushProbeRound();
    expect(dreiState.preloads).not.toContain('/models/satellite/satellite-lod1.glb');
    expect(dreiState.calls).not.toContain('/models/satellite/satellite-lod1.glb');
  });

  it('while the LOD1 parse is pending the proxy is the Suspense fallback — never a blank satellite', async () => {
    // The Medium gap: lod1GlbAvailable flips true on probe success, then
    // GltfLod1Layer suspends on the parse. At distance ≥25 the frame loop
    // hides LOD0 (showLod0At), so with `fallback={null}` NOTHING was visible
    // until the parse finished. The fix renders the proxy as the fallback.
    // Mutation: reverting the fallback to null removes `lod1-procedural-proxy`
    // from the scene while the LOD1 useGLTF is still suspended — this fails.
    dreiState.mode = 'suspend';
    stubFetch(() => true);
    const Comp = await freshWrapper();
    const { createSceneRoot } = await import('../../../tests/helpers/r3fHostConfig');
    const root = await createSceneRoot();
    const stateRef = { current: makeState() };
    root.mount(elementFor(stateRef, Comp));
    await flushProbeRound();
    expect(dreiState.calls).toContain('/models/satellite/satellite-lod1.glb');
    expect(hasProxy(root.rootObject)).toBe(true);
    root.unmount();
  });

  it('a failed LOD1 load logs at warn (not info) and degrades to the proxy', async () => {
    // GltfLoadBoundary.componentDidCatch. Mutation: logging at info (the old
    // level) leaves `warn` empty and `info` carrying the message — both
    // assertions fail. Rendering through react-dom, not the scene root: the
    // scene host config wires onCaughtError as null
    // (tests/helpers/r3fHostConfig.ts), and React 19 calls it while committing
    // the boundary's componentDidCatch — measured TypeError: onCaughtError is
    // not a function, which tears the scene root down. React-dom's own error
    // reporting routes this path correctly.
    dreiState.mode = 'throw';
    stubFetch(() => true);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const Comp = await freshWrapper();
    const stateRef = { current: makeState() };
    const { container } = render(elementFor(stateRef, Comp));
    await waitFor(() => expect(dreiState.calls).toContain('/models/satellite/satellite-lod1.glb'));
    await flushProbeRound();
    const warnMessages = warn.mock.calls.map((c) => String(c[0]));
    expect(warnMessages.some((m) => m.includes('GLB model failed to load'))).toBe(true);
    const infoMessages = info.mock.calls.map((c) => String(c[0]));
    expect(infoMessages.some((m) => m.includes('GLB model failed to load'))).toBe(false);
    // Discriminating proxy-presence signal. The old assertion here was
    // querySelectorAll('primitive').length >= 2, which is VACUOUS:
    // GuidanceVectors renders its 6 primitives unconditionally
    // (GuidanceVectors.tsx:351-363) and LOD0 adds 1 more, so the count reads 7
    // even when the boundary fallback renders nothing — mutating the fallback
    // at SatelliteModelGLTF.tsx:654 to null kept this test green while a corrupt
    // LOD1 at distance ≥25 rendered a blank satellite.
    //
    // The control below renders the SAME tree with mode 'ok' (LOD1 resolves):
    // LOD0's primitive + the resolved GLB layer's ONE primitive (:207) +
    // GuidanceVectors' 6 = 8. The throw branch must match it EXACTLY if the
    // boundary fell back to the proxy: LOD0 + proxy's ONE primitive (:248) + 6
    // = 8. If the boundary fallback becomes null the throw branch drops to 7 ≠
    // control 8 and this reds — GuidanceVectors' 6 primitives (+ LOD0 = 7) can
    // never satisfy it, by construction. (Both sides measured 8 pre-fix.)
    dreiState.mode = 'ok';
    dreiState.calls = [];
    const ControlComp = await freshWrapper();
    const control = render(elementFor(stateRef, ControlComp));
    await waitFor(() =>
      expect(dreiState.calls).toContain('/models/satellite/satellite-lod1.glb'),
    );
    await flushProbeRound();
    const controlPrim = control.container.querySelectorAll('primitive').length;
    expect(container.querySelectorAll('primitive').length).toBe(controlPrim);
  });
});
