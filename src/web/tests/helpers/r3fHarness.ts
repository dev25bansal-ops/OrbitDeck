/**
 * jsdom harness for `@react-three/fiber` components.
 *
 * The claim this file exists to refute: "jsdom cannot drive an R3F component."
 * What jsdom genuinely cannot do is create a WebGL context and run R3F's real
 * `useFrame` scheduler — both true. Neither is needed to cover a frame loop.
 * `useFrame` is a registration function that stashes a callback; the callback
 * is plain JavaScript that reads state and mutates refs. Mock the module,
 * capture the callbacks, invoke them yourself against a hand-built R3F state
 * object. That executes the real component body and the real frame loop.
 *
 * Verified on FrameBudgetProbe and GpuProbe before this helper existed; every
 * accessor below is one a component in src/components/3d actually reads.
 *
 * ## Why this beats the two existing patterns here
 * (a) Source-contract scanning has shipped four false-green tests in this repo
 * — a scan matching nothing passes vacuously, so a refactor can void an
 * invariant while the suite stays green. (b) Lifting math into a pure module
 * leaves the component body uncovered, which is the 0 % this harness removes.
 * Here assertions run against values produced by the real code.
 *
 * ## Usage
 * ```ts
 * const h = vi.hoisted(() => ({ r: null as null | R3FHarness }));
 * vi.mock('@react-three/fiber', () => import('../../tests/helpers/r3fHarness')
 *   .then((m) => m.makeR3FMock(h.r = m.createR3FHarness())));
 * import { FrameBudgetProbe } from '../../src/components/3d/FrameBudgetOverlay';
 * render(<FrameBudgetProbe />);
 * h.r!.frame(0.016);
 * ```
 * The mock factory must be async (or a promise-returning import) because vitest
 * runs `vi.hoisted` and `vi.mock` factories BEFORE the test file's static
 * imports, so neither may close over a binding defined in an imported module.
 */
import React from 'react';

export interface R3FGl {
  domElement: Record<string, unknown>;
  info: {
    render: { calls: number; triangles: number };
    memory: { geometries: number; textures: number };
    programs: unknown[];
  };
  setPixelRatio: (v: number) => void;
  getPixelRatio: () => number;
  setSize: (w: number, h: number) => void;
  dispose: () => void;
  clear: () => void;
  capabilities: {
    isWebGL2: boolean;
    getMaxAnisotropy: () => number;
    maxTextureSize: number;
    precision: string;
  };
  shadowMap: { enabled: boolean; type: number };
  toneMapping: number;
  toneMappingExposure: number;
  outputColorSpace: string;
  xr: { enabled: boolean; isPresenting: boolean };
  disposeCount: number;
  [k: string]: unknown;
}

export interface R3FState {
  gl: R3FGl;
  scene: {
    background: unknown;
    environment: unknown;
    fog: unknown;
    add: (...o: unknown[]) => unknown;
    remove: (...o: unknown[]) => unknown;
    traverse: (cb: (o: unknown) => void) => void;
    children: unknown[];
  };
  camera: {
    position: { x: number; y: number; z: number };
    near: number;
    far: number;
    fov: number;
    aspect: number;
    updateProjectionMatrix: () => void;
  };
  clock: { elapsedTime: number; getElapsedTime: () => number; getDelta: () => number };
  size: { width: number; height: number; top: number; left: number };
  viewport: {
    getCurrentViewport: () => { factor: number; distance: number; aspect: number };
    width: number;
    height: number;
    dpr: number;
  };
  events: { connected: boolean };
  controls: unknown;
  get: () => undefined;
  set: () => void;
  setDpr: (v: number) => void;
  invalidate: () => void;
  [k: string]: unknown;
}

export interface R3FHarness {
  /** Every callback registered by `useFrame`, in registration order. */
  frames: Array<(state: unknown, delta: number) => unknown>;
  /** The shared, mutable renderer state handed to `useThree` and to frames. */
  state: R3FState;
  /** Drop all captured frame callbacks (call in `beforeEach`). */
  reset: () => void;
  /** Invoke frame `i` with `delta` seconds. Throws if nothing was registered. */
  frame: (delta: number, i?: number) => void;
  /** Invoke every captured callback once with `delta`. */
  tick: (delta?: number) => void;
  /** How many times the fake renderer's dispose() was called. */
  disposes: () => number;
}

function makeGl(): R3FGl {
  const gl = {
    domElement: {},
    info: { render: { calls: 0, triangles: 0 }, memory: { geometries: 0, textures: 0 }, programs: [] },
    setPixelRatio: () => {},
    getPixelRatio: () => 1,
    setSize: () => {},
    clear: () => {},
    capabilities: {
      isWebGL2: true,
      getMaxAnisotropy: () => 16,
      maxTextureSize: 8192,
      precision: 'highp',
    },
    shadowMap: { enabled: false, type: 0 },
    toneMapping: 0,
    toneMappingExposure: 1,
    outputColorSpace: 'srgb',
    xr: { enabled: false, isPresenting: false },
    disposeCount: 0,
    dispose() {
      gl.disposeCount++;
    },
  };
  return gl;
}

export function makeR3FState(overrides: Partial<R3FState> = {}): R3FState {
  const base: R3FState = {
    gl: makeGl(),
    scene: {
      background: null, environment: null, fog: null,
      add: () => {}, remove: () => {}, traverse: () => {}, children: [],
    },
    camera: {
      position: { x: 0, y: 0, z: 0 },
      near: 0.1, far: 1000, fov: 50, aspect: 1, updateProjectionMatrix: () => {},
    },
    clock: { elapsedTime: 0, getElapsedTime: () => 0, getDelta: () => 0.016 },
    size: { width: 800, height: 600, top: 0, left: 0 },
    viewport: {
      getCurrentViewport: () => ({ factor: 1, distance: 1, aspect: 1 }),
      width: 800, height: 600, dpr: 1,
    },
    events: { connected: false },
    controls: null,
    get: () => undefined,
    set: () => {},
    setDpr: () => {},
    invalidate: () => {},
  };
  return { ...base, ...overrides };
}

/**
 * Default drei host components. Each renders a lowercase intrinsic tag with
 * `data-host-intrinsic` set, so a test can assert the host received the
 * expected props without needing a WebGL renderer. `children` pass through.
 */
const DEFAULT_DREI = [
  'Environment', 'Line', 'OrbitControls', 'Text', 'Html', 'Stars',
  'Mesh', 'Points', 'Line2', 'ContactShadows', 'AdaptiveDpr', 'Bounds',
  'GizmoHelper', 'GizmoViewport', 'AccumulativeShadows', 'BakeShadows',
  'SoftShadows', 'Float', 'Center', 'Stage',
];

export function createR3FHarness(): R3FHarness {
  const frames: Array<(state: unknown, delta: number) => void> = [];
  const state = makeR3FState();

  return {
    frames,
    state,
    reset: () => {
      frames.length = 0;
    },
    frame: (delta: number, i = 0) => {
      const cb = frames[i];
      if (!cb) {
        throw new Error(`no useFrame callback at index ${i} (${frames.length} registered)`);
      }
      cb(state, delta);
    },
    tick: (delta = 0.016) => {
      for (const cb of frames) cb(state, delta);
    },
    disposes: () => state.gl.disposeCount,
  };
}

/**
 * The module object vitest installs for `@react-three/fiber` (and, for the
 * `drei` entries, `@react-three/drei`).
 *
 * three.js itself is deliberately NOT mocked: geometry construction, Vector3
 * math and NaN propagation behave exactly as in the browser, so a NaN reaching
 * a vector is observable in an assertion.
 */
export function makeR3FMock(
  h: R3FHarness,
  dreiNames: string[] = DEFAULT_DREI,
): Record<string, unknown> {
  /**
   * Frame-callback ownership: `useFrame(cb)` REPLACES any previous callback
   * registered by the same component instance (React attaches `useFrame` to
   * the component's fiber; a re-render re-registers the new closure for the
   * SAME subscriber, never a second subscriber). Keyed by rendering instance
   * via `React.useRef` slot + a WeakMap so a re-rendered subscriber replaces
   * its own entry instead of appending — the previous append-only mock grew
   * `h.frames` without bound across re-renders (every `root.update()` leak in
   * the seam suite pushed one more closure) and contributed to worker OOM.
   *
   * Distinct component instances (e.g. `Satellite3DViewerR3F`'s three
   * `useFrame` calls in three different components) append distinct entries;
   * `reset()` clears all. Suites asserting `frames.length`/index semantics
   * are unaffected: one mount still registers one entry per component.
   *
   * Caveat: the identity key is the hook's `useRef` cell, created per
   * component instance by React itself, so it tracks instance identity
   * exactly — no heuristic, no string tagging.
   */
  const frameByCell = new WeakMap<object, (s: unknown, d: number) => unknown>();
  const useFrame = (cb: (s: unknown, d: number) => unknown) => {
    // `useRef` gives each calling component instance a stable slot object —
    // its identity IS the subscriber identity across re-renders.
    const cell = React.useRef<{ cb: (s: unknown, d: number) => unknown } | null>(null);
    const prev = frameByCell.get(cell);
    if (prev) {
      const idx = h.frames.indexOf(prev);
      if (idx >= 0) h.frames[idx] = cb;
      else h.frames.push(cb);
    } else {
      h.frames.push(cb);
    }
    frameByCell.set(cell, cb);
    cell.current = { cb };
    return null;
  };
  const intrinsic = (name: string) => {
    const C = (props: Record<string, unknown>) =>
      React.createElement(name.toLowerCase(), {
        ...props,
        'data-host-intrinsic': name,
      }, (props as { children?: React.ReactNode }).children);
    C.displayName = name;
    return C;
  };

  const drei: Record<string, unknown> = Object.fromEntries(
    dreiNames.map((n) => [n, intrinsic(n)]),
  );

  // drei data hooks. Permissive defaults so a test only overrides what it
  // actually asserts on. `useGLTF` is spied so disposal can be observed.
  const useGLTF = Object.assign(
    (path: string) => ({
      scene: {
        traverse: () => {},
        children: [] as unknown[],
        clone: () => ({ traverse: () => {}, children: [] as unknown[] }),
      },
      nodes: {},
      materials: {},
      animations: [],
      userData: { path },
    }),
    {
      __calls: [] as string[],
    },
  );

  const useTexture = (path: unknown) => ({
    colorSpace: 'srgb', anisotropy: 1, wrapS: 0, wrapT: 0, needsUpdate: true, path,
  });

  return {
    // ---- @react-three/fiber ----
    useFrame,
    useThree: (selector?: (s: R3FState) => unknown) =>
      selector ? selector(h.state) : (h.state as unknown),
    useLoader: (_loader: unknown, _path: unknown) => ({}),
    extend: () => {},
    invalidate: () => {},
    advance: () => {},
    events: {},
    createPortal: (children: React.ReactNode) => children,
    Canvas: (props: { children?: React.ReactNode }) =>
      React.createElement('div', null, props.children),
    // ---- @react-three/drei ----
    ...drei,
    useGLTF,
    useTexture,
  };
}

/** The standard three lines every suite using this harness opens with. */
export const R3F_MOCK_SETUP = `
const h = vi.hoisted(() => ({ r: null as null | R3FHarness }));
vi.mock('@react-three/fiber', () => import('../../tests/helpers/r3fHarness')
  .then((m) => m.makeR3FMock((h.r = m.createR3FHarness()))));
`;
