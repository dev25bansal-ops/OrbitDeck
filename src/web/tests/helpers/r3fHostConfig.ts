/**
 * Host-config seam for the R3F component suites in this folder.
 *
 * ── the problem this solves ───────────────────────────────────────────────
 * `tests/helpers/r3fHarness.ts` captures `useFrame` callbacks so a frame loop can
 * be invoked by hand — but jsdom has no WebGL and no R3F renderer, so a rendered
 * `<group ref={rigRef}>` receives NO Object3D. The component's frame body then
 * exits on `if (!g) return`, and every assertion about what the rig publishes
 * would pass VACUOUSLY — exactly the failure shape this folder keeps producing
 * (four shipped false-green scans). So the harness alone is not enough here.
 *
 * ── the seam ──────────────────────────────────────────────────────────────
 * `@react-three/fiber` does not depend on an external `react-reconciler` package;
 * it BUNDLES one (its dist chunk inlines the factory). That chunk builds the
 * factory in a module-scope closure and never re-exports it — verified, not
 * assumed: all 34 named exports probed, no default export, and `reconciler` /
 * `createReconciler` are both absent. So the reconciler comes from the standalone
 * `react-reconciler` package instead, which R3F 9.7.0 itself pins at `^0.33.0`
 * and which declares `react: ^19.2.0` — this project's React. See
 * `getSceneHostFactory` for the full account and for the non-vacuity check that
 * keeps the import honest.
 *
 * Building a reconciler from our own host config yields a REAL React renderer:
 * React commits for real, refs attach for real, and the component body runs
 * against the objects it was written for. Only object CONSTRUCTION is ours —
 * R3F populates its catalogue from the renderer (`extend(...)`), which never runs
 * without a WebGL context — and `createInstance` here maps each host element to
 * the three class it stands for.
 *
 * Props are applied by a local `applyProps`, which implements the same public
 * contract R3F's own `applyProps` does: Vector/Euler/Color/Quaternion PROPS are
 * COPIED into the object's own instances (R3F never keeps the caller's
 * reference), scalars are assigned.
 *
 * Determinism: no `Math.random`, no clock. Mount, unmount and the frame loop are
 * driven explicitly by each test.
 */
import * as THREE from 'three';
import React from 'react';

/** The subset of the React reconciler these suites use. */
export interface SceneReconciler {
  createContainer: (
    containerInfo: THREE.Object3D,
    tag: unknown,
    hydrationCallbacks: unknown,
    isStrictMode: unknown,
    concurrentUpdatesByDefaultOverride: unknown,
    identifierPrefix: string,
    onUncaughtError: unknown,
    onCaughtError: unknown,
    onRecoverableError: unknown,
    transitionCallbacks: unknown,
  ) => { current: unknown };
  updateContainerSync: (element: unknown, root: { current: unknown }) => void;
  updateContainer: (
    element: unknown,
    root: { current: unknown },
    parentComponent?: unknown,
    callback?: unknown,
  ) => void;
  flushSyncWork: () => void;
  flushPassiveEffects: () => boolean;
  [k: string]: unknown;
}

type AnyProps = Record<string, unknown> & { children?: unknown };

const isObjectLike = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null;

/**
 * R3F's `applyProps`, as far as this folder's components exercise it.
 * `rotation` is an Euler, which has no `copy` — R3F special-cases it; here the
 * component passes the euler as a prop and only READS `.rotation.x`, so
 * assigning is correct and is what makes those reads meaningful.
 */
export function applySceneProps(obj: THREE.Object3D, props: AnyProps): void {
  const target = obj as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(props)) {
    if (key === 'children' || key === 'ref' || key === 'key') continue;
    if (value === undefined) continue;
    const cur = target[key] as { copy?: unknown; set?: unknown; fromArray?: unknown } | null | undefined;
    const val = value as { copy?: unknown } | null | undefined;
    if (
      cur !== null && cur !== undefined && typeof cur === 'object' && typeof cur.copy === 'function' &&
      val !== null && val !== undefined && typeof val === 'object' && typeof val.copy === 'function'
    ) {
      (cur.copy as (v: unknown) => void).call(cur, value);
      continue;
    }
    // R3F accepts `position={[0, 1, 0]}` as well as `position={new Vector3()}`, and
    // the array form is by far the common one in JSX. Copy the ELEMENTS into the
    // object's own vector rather than assigning the array: `position` is a
    // read-only accessor on Object3D, so assigning it throws
    // "Cannot assign to read only property 'position'". Three's `Vector3.fromArray`
    // is the same path R3F takes for this case.
    if (
      Array.isArray(value) &&
      cur !== null && cur !== undefined && typeof cur === 'object' &&
      typeof cur.fromArray === 'function'
    ) {
      (cur.fromArray as (v: unknown) => void).call(cur, value);
      continue;
    }
    // Likewise `color={0xff0000}` is a NUMBER where the target is a `Color`.
    // Plain assignment replaces the Color with the integer, and the next reader
    // calling `.getHex()` on it throws. Three's `Color.set` takes the same hex
    // number, string or Color, so route numbers through it.
    if (
      typeof value === 'number' &&
      cur !== null && cur !== undefined && typeof cur === 'object' &&
      typeof cur.set === 'function'
    ) {
      (cur.set as (v: unknown) => void).call(cur, value);
      continue;
    }
    target[key] = value;
  }
}

/**
 * Widen a three.js class to the host-config constructor shape.
 *
 * `new (...a: unknown[]) => T` asks the callee to accept any argument list, and
 * `BufferGeometry` constructors declare optional number/boolean parameters — under
 * `strictFunctionTypes` a class constructor is NOT assignable to it, because
 * `unknown` is not assignable to `number`. The catalogue genuinely takes whatever
 * `<boxGeometry args={[…]}/>` supplies, so the widening is the honest signature
 * rather than a cast that hides a real mismatch.
 */
const ctorOf = <T>(C: new (...args: never[]) => T): new (...a: unknown[]) => T =>
  C as unknown as new (...a: unknown[]) => T;

/** Host element → the three Object3D it stands for. */
const HOST_TYPES: Record<string, new (...a: unknown[]) => THREE.Object3D> = {
  group: ctorOf(THREE.Group),
  mesh: ctorOf(THREE.Mesh),
  points: ctorOf(THREE.Points),
  line: ctorOf(THREE.Line),
  sprite: ctorOf(THREE.Sprite),
  ambientLight: ctorOf(THREE.AmbientLight),
  directionalLight: ctorOf(THREE.DirectionalLight),
  hemisphereLight: ctorOf(THREE.HemisphereLight),
  pointLight: ctorOf(THREE.PointLight),
  spotLight: ctorOf(THREE.SpotLight),
  perspectiveCamera: ctorOf(THREE.PerspectiveCamera),
  orthographicCamera: ctorOf(THREE.OrthographicCamera),
  instancedMesh: ctorOf(THREE.InstancedMesh),
};

const GEOMETRY_TYPES: Record<string, new (...a: unknown[]) => THREE.BufferGeometry> = {
  sphereGeometry: ctorOf(THREE.SphereGeometry),
  boxGeometry: ctorOf(THREE.BoxGeometry),
  planeGeometry: ctorOf(THREE.PlaneGeometry),
  ringGeometry: ctorOf(THREE.RingGeometry),
  tetrahedronGeometry: ctorOf(THREE.TetrahedronGeometry),
  cylinderGeometry: ctorOf(THREE.CylinderGeometry),
  torusGeometry: ctorOf(THREE.TorusGeometry),
  // ConeGeometry / CircleGeometry are used by SatelliteModel (baffle stages,
  // RCS thruster cones, star-tracker lenses, optical baffle cone) and by the
  // procedural LOD1 proxy. Their absence here meant the REAL reconciler threw
  // "no geometry registered for <coneGeometry>" on the first SatelliteModel
  // commit, while the R3F-mock suites never saw it (unknown tags fall through
  // to jsdom and mount vacuously).
  coneGeometry: ctorOf(THREE.ConeGeometry),
  circleGeometry: ctorOf(THREE.CircleGeometry),
};

const MATERIAL_TYPES: Record<string, new (...a: unknown[]) => THREE.Material> = {
  meshBasicMaterial: ctorOf(THREE.MeshBasicMaterial),
  meshStandardMaterial: ctorOf(THREE.MeshStandardMaterial),
  meshPhysicalMaterial: ctorOf(THREE.MeshPhysicalMaterial),
  meshNormalMaterial: ctorOf(THREE.MeshNormalMaterial),
  spriteMaterial: ctorOf(THREE.SpriteMaterial),
  shaderMaterial: ctorOf(THREE.ShaderMaterial),
  pointsMaterial: ctorOf(THREE.PointsMaterial),
  lineBasicMaterial: ctorOf(THREE.LineBasicMaterial),
};

/** `<xGeometry args={[…]} />` / `<xMaterial … />` attach to their parent Mesh. */
const attachChild = (parent: THREE.Object3D, type: string, props: AnyProps): void => {
  const args = Array.isArray(props.args) ? (props.args as unknown[]) : [];
  // Look the WHOLE element name up. An earlier version captured the name with the
  // suffix stripped (`/^(.*)Geometry$/` → "sphere") and then indexed a map keyed by
  // the full name ("sphereGeometry"), so EVERY lookup missed and every geometry
  // silently degraded to a bare BufferGeometry — a mesh that mounted, committed,
  // and held the wrong shape. The catalogue is keyed by element name; match it.
  if (/Geometry$/.test(type)) {
    const C = GEOMETRY_TYPES[type];
    if (!C) throw new Error(`r3fHostConfig: no geometry registered for <${type}>`);
    const geometry = new C(...args);
    applySceneProps(geometry as unknown as THREE.Object3D, props);
    if (parent instanceof THREE.Mesh || parent instanceof THREE.Points || parent instanceof THREE.Line) {
      (parent as THREE.Mesh).geometry = geometry;
    }
    return;
  }
  if (/Material$/.test(type)) {
    const C = MATERIAL_TYPES[type];
    if (!C) throw new Error(`r3fHostConfig: no material registered for <${type}>`);
    const material = new C(...args);
    applySceneProps(material as unknown as THREE.Object3D, props);
    if (parent instanceof THREE.Mesh) (parent as THREE.Mesh).material = material;
    // `Sprite.material` is `SpriteMaterial`, a strict subtype of `Material`. A
    // sprite may only ever be given one, so fall back to a sprite material rather
    // than handing three.js an object its own renderer will not accept.
    else if (parent instanceof THREE.Sprite) {
      (parent as THREE.Sprite).material =
        material instanceof THREE.SpriteMaterial ? material : new THREE.SpriteMaterial();
    } else if (parent instanceof THREE.Points) (parent as THREE.Points).material = material;
    else if (parent instanceof THREE.Line) (parent as THREE.Line).material = material;
  }
};

/**
 * Attach a freshly placed child to its parent — the same resolution mount-time
 * `appendInitialChild` performs, so the build-time and commit-time placement
 * hooks share one code path and cannot drift apart. A geometry/material
 * placeholder is resolved onto its real parent and never added to the scene
 * graph; anything else is `add`ed (which sets `.parent` and appends to
 * `.children`).
 */
const attachPlacedChild = (parent: unknown, child: unknown): void => {
  if (!isObjectLike(parent) || !isObjectLike(child)) return;
  const stashed = (child as Record<string, unknown>).__sceneChild as
    | { type: string; props: AnyProps }
    | undefined;
  if (stashed) {
    attachChild(parent as unknown as THREE.Object3D, stashed.type, stashed.props);
    return;
  }
  if (typeof (parent as { add?: unknown }).add === 'function') {
    (parent as unknown as THREE.Group).add(child as unknown as THREE.Object3D);
  }
};

/**
 * Reorder a just-`add`ed child so it sits immediately BEFORE `beforeChild` in
 * the parent's scene-graph child list. `Object3D.add` always appends (and, for
 * a reparent, removes-then-appends), so after `attachPlacedChild` the child is
 * at the end; this moves it ahead of `beforeChild`. A no-op when either node is
 * not a listed child — the reconciler's `before` can point at a node that was
 * not placed into THIS parent's list, and a defensive no-op beats splicing
 * against `-1`.
 */
const reorderBefore = (
  parent: unknown,
  child: unknown,
  beforeChild: unknown,
): void => {
  const children = (parent as unknown as { children?: THREE.Object3D[] } | null)?.children;
  if (!children || !child || !beforeChild) return;
  const c = child as THREE.Object3D;
  const b = beforeChild as THREE.Object3D;
  const childIndex = children.indexOf(c);
  const beforeIndex = children.indexOf(b);
  if (childIndex === -1 || beforeIndex === -1 || childIndex === beforeIndex) return;
  children.splice(childIndex, 1);
  // Recompute after the removal: if `c` sat before `b`, `b`'s index shifted
  // down by one; `indexOf` is the honest lookup in either case.
  children.splice(children.indexOf(b), 0, c);
};

/**
 * Objects built by this module, so a suite can assert on disposal. R3F disposes
 * what it created; these are created here instead, so ownership is explicit.
 *
 * Scoped PER `SceneRoot` (handed out as `SceneRoot.builtObjects`), NOT module
 * global: a module-level log grew without bound across every mount in a worker
 * (each suite mount appended hundreds of three objects that nothing ever
 * released, and the only clear path was a manual `clearBuiltObjects()` no suite
 * called), contributing to worker OOM. Per-root scoping means the log dies with
 * the root. The former module-global `builtObjects()`/`clearBuiltObjects()`
 * exports had no callers anywhere in the repo (verified by grep) and were
 * removed with the global.
 */
export interface BuiltObject {
  /**
   * Optional because `THREE.Object3D.dispose` is optional — geometries, materials
   * and lights declare it, but a bare `Group` does not. Requiring it here would
   * reject the very instances `createInstance` builds, so the log takes the shape
   * it is actually given and a suite that wants disposal asserts it explicitly.
   */
  dispose?: () => void;
}

/**
 * Log an object built by this module into its owning root's `built` array and
 * hand it straight back.
 *
 * Typed on `THREE.Object3D` — the actual content type — rather than on
 * `BuiltObject`. `Object3D` declares `dispose?()` as optional and shares no
 * *required* member with a type whose only member is optional, so a
 * `T extends BuiltObject` constraint rejects every instance `createInstance`
 * builds. The cast is the one place the lossy widening happens, and it is
 * lossless in practice: `Object3D.dispose` already has the signature asserted here.
 */
const track = <T extends THREE.Object3D>(obj: T, sink: BuiltObject[]): T => {
  sink.push(obj as unknown as BuiltObject);
  return obj;
};

// ── discovery of the bundled reconciler factory ─────────────────────────────
export type SceneHostFactory = (cfg: unknown) => SceneReconciler;

let factoryPromise: Promise<SceneHostFactory> | null = null;

/**
 * React 19's `DefaultEventPriority`. The reconciler treats any non-zero lane as
 * "real work"; the exact value only has to be stable, and 32 is what React and
 * R3F both use for a discrete event.
 */
const DEFAULT_EVENT_PRIORITY = 32;

/** The renderer's current update lane, read and written by the host config. */
let currentUpdatePriority = DEFAULT_EVENT_PRIORITY;

/**
 * React 19 requires the host config to carry the transition context object.
 * The reconciler only ever passes it to components that call
 * `useTransition`/view-transition APIs, which this seam never mounts; the real
 * shape is reproduced so a future suite that does is not surprised.
 */
const HOST_TRANSITION_CONTEXT = {
  $$typeof: Symbol.for('react.context'),
  Provider: null,
  Consumer: null,
  _currentValue: null,
  _currentValue2: null,
  _threadCount: 0,
} as unknown;

/** A built object is a reconciler only if it can create a container and sync-commit. */
const isReconciler = (v: unknown): boolean => {
  const r = v as SceneReconciler | null;
  return !!r && typeof r.createContainer === 'function' &&
    typeof r.updateContainerSync === 'function' && typeof r.flushSyncWork === 'function';
};

/**
 * The reconciler FACTORY: `createReconciler` from the standalone package.
 *
 * WHY A DIRECT IMPORT, AND WHY THIS USED TO BE A PROBE. An earlier version mined
 * `@react-three/fiber/dist/events-*.esm.js` for an export that builds a
 * reconciler. That cannot work, and the failure was verified rather than
 * assumed: R3F's chunk creates the factory in a MODULE-SCOPE CLOSURE
 * (`const r0 = Xb(t0)`) and never re-exports it. All 34 named exports were
 * probed — none returns an object with `createContainer`; there is no default
 * export; and both `reconciler` and `createReconciler` are `undefined` exports.
 * The `createRoot`-shaped export is R3F's canvas API, not a factory.
 *
 * R3F 9.7.0 devDepends on `react-reconciler@^0.33.0`, which declares
 * `react: ^19.2.0` — exactly this project's React. It is now a devDependency and
 * imported directly, so the reconciler is a real, typed, versioned dependency
 * rather than a content-hashed internal that a bundler rename can move.
 *
 * The probe's non-vacuity assertion is retained below: the factory is CALLED and
 * its product is CHECKED, so a version bump that changes the shape fails here
 * loudly instead of passing silently.
 */
export async function getSceneHostFactory(): Promise<SceneHostFactory> {
  factoryPromise ??= (async () => {
    const mod = (await import('react-reconciler')) as unknown as {
      default?: SceneHostFactory;
    };
    const factory = mod.default;
    if (typeof factory !== 'function') {
      throw new Error(
        'r3fHostConfig: react-reconciler did not default-export a factory. Its shape has ' +
          `changed; got ${typeof factory}. Keys present: ${Object.keys(mod).join(',') || '(none)'}.`,
      );
    }
    // Non-vacuity: build one and confirm it really is a reconciler, so a future
    // incompatible bump fails here rather than at the first mount.
    if (!isReconciler(factory(buildSceneHostConfig()))) {
      throw new Error(
        'r3fHostConfig: react-reconciler returned something without createContainer / ' +
          'updateContainerSync / flushSyncWork. The installed version is incompatible with ' +
          "this host config — check that it matches R3F's own pin (react-reconciler@^0.33.0 " +
          'for @react-three/fiber 9.x, which requires react@^19.2.0).',
      );
    }
    return factory;
  })();
  return factoryPromise;
}

// ── the scene host config ───────────────────────────────────────────────────
/**
 * Optional creation sink. `createSceneRoot` passes its `SceneRoot.created`
 * array here so `createInstance` can record every host instance it builds, in
 * React's creation order (bottom-up: children complete before their parent).
 * Without a sink (the non-vacuity probe in `getSceneHostFactory`) nothing is
 * recorded.
 */
export interface SceneHostConfigOptions {
  created?: THREE.Object3D[];
  /** Per-root built-objects log (see `BuiltObject`): `createSceneRoot` passes
   *  its `SceneRoot.builtObjects` array so the log is scoped to that root. */
  built?: BuiltObject[];
}
export function buildSceneHostConfig(options: SceneHostConfigOptions = {}): Record<string, unknown> {
  const created = options.created;
  const built = options.built;
  return {
    supportsMutation: true,
    isPrimaryRenderer: true,
    noTimeout: -1,
    scheduleTimeout: setTimeout,
    cancelTimeout: clearTimeout,

    createContainer: () => ({}),
    getRootHostContext: () => ({}),
    getChildHostContext: (parent: unknown) => parent,
    getPublicInstance: (instance: unknown) => instance,
    prepareForCommit: () => null,
    resetAfterCommit: () => {},
    /**
     * NOT required by react-reconciler 0.33 — the string `prepareUpdate` does not
     * appear anywhere in the package, so this hook is never read.
     *
     * An earlier version of this comment claimed its ABSENCE was what made
     * re-renders no-ops. That was wrong: the real cause was `commitUpdate`
     * declaring six parameters against React 19's five, which bound `newProps` to
     * a Fiber so every update applied Fiber fields instead of the props. The hook
     * is kept because R3F's own host config defines it and a future reconciler
     * version may consult it — but it is documented as inert rather than
     * load-bearing, because a comment that overstates a hook's importance sends
     * the next reader hunting for the wrong bug.
     */
    prepareUpdate: () => true,
    shouldSetTextContent: () => false,
    createTextInstance: (text: string) => ({ text, isText: true }),
    clearContainer: (container: unknown) => {
      // R3F clears a container before first commit; drop the previous children so a
      // re-mount does not accumulate them.
      const c = container as THREE.Object3D | undefined;
      if (c) c.clear();
    },

    /**
     * The reconciler calls this to attach a TOP-LEVEL host instance to the
     * container the tree was created against — so whatever the root holds after a
     * commit is the mounted scene, and `SceneRoot.rootObject` describes it.
     *
     * This was a no-op, and that was a real gap rather than a shortcut: with it,
     * `rootObject.children` stayed empty no matter what was mounted, so a suite
     * could not observe its own tree's top level, and `unmount()` was unobservable
     * for the same reason. R3F reaches the same place via its `container` object.
     */
    appendChildToContainer: (container: unknown, child: unknown) => {
      // A newly PLACED top-level node on a second commit (e.g. a conditional
      // child of the root that appears after first paint). `add` appends, which
      // is exactly the "after every current child" position the reconciler
      // intends when it calls this with no `before` node.
      attachPlacedChild(container, child);
    },
    /**
     * Mount-time attach. Called by the reconciler while it BUILDS a subtree,
     * before that subtree is attached to its parent — so this adds the child but
     * must not run any disposal bookkeeping. Shared with the commit-time
     * placement hooks via `attachPlacedChild` so mount and update resolve
     * geometry/material placeholders identically.
     */
    appendInitialChild: (parent: unknown, child: unknown) => {
      attachPlacedChild(parent, child);
    },
    /**
     * Commit-time attach of a host instance to its parent. The standalone
     * react-reconciler 0.33 this seam targets reads `$$config.appendChild`
     * (verified: cjs/react-reconciler.development.js destructures
     * `appendChild = $$$config.appendChild` at :17030, and the COMMIT placement
     * path `insertOrAppendPlacementNode` at :11287 calls it when a node has no
     * `before` sibling). It NEVER reads a key named
     * `appendChildToParentInstance` — that name appears zero times in the
     * package — so the correctly-named hook is `appendChild`, and leaving it
     * off the config threw `appendChild is not a function` on the very first
     * update that placed a new node (measured, not assumed).
     */
    appendChild: (parent: unknown, child: unknown) => {
      attachPlacedChild(parent, child);
    },
    /**
     * Same story as `appendChild` above but for the container: the reconciler
     * reads `$$config.insertInContainerBefore` (:17036) and calls it from the
     * commit path when a placed top-level node has a `before` sibling. Left as
     * a no-op, a conditionally-appearing root child before an existing one was
     * silently dropped (measured: the node never reached rootObject.children).
     */
    insertInContainerBefore: (container: unknown, child: unknown, beforeChild: unknown) => {
      attachPlacedChild(container, child);
      reorderBefore(container, child, beforeChild);
    },
    /**
     * Commit-time insert before a sibling. Reads `$$config.insertBefore`
     * (:17035) and is called from `insertOrAppendPlacementNode` (:11287) when a
     * placed node has a `before` sibling. `Object3D.add` appends, so we attach
     * first, then splice the child ahead of `beforeChild` in the parent's
     * `.children` — `getHostSibling` is the reconciler's own "nearest following
     * host sibling" walk, and three.js has no native insert-before, so the
     * reorder is ours. No-op-safe: if `beforeChild` is not in this parent's
     * list the child stays appended (still parented, still rendered).
     */
    insertBefore: (parent: unknown, child: unknown, beforeChild: unknown) => {
      attachPlacedChild(parent, child);
      reorderBefore(parent, child, beforeChild);
    },
    removeChild: (parent: unknown, child: unknown) => {
      if (isObjectLike(parent) && typeof (parent as { remove?: unknown }).remove === 'function') {
        (parent as unknown as THREE.Group).remove(child as unknown as THREE.Object3D);
      }
    },
    removeChildFromContainer: (container: unknown, child: unknown) => {
      // The counterpart to `appendChildToContainer` above. Without it the root
      // container accumulated every mount: `unmount()` committed, refs detached
      // and effects cleaned up, but the Object3D stayed parented to `rootObject`,
      // so a suite asserting on the scene after teardown read a stale tree.
      // (Measured, not assumed: with the hook as a no-op `rootObject.children`
      // read 3 both before and after `unmount()`.)
      if (isObjectLike(container) && typeof (container as { remove?: unknown }).remove === 'function') {
        (container as unknown as THREE.Group).remove(child as unknown as THREE.Object3D);
      }
    },

    commitTextUpdate: () => {},
    commitMount: () => {},

    /**
     * Signature is `(instance, type, oldProps, newProps, fiber)` — FIVE
     * arguments, read from the reconciler's own `commitHostUpdate`
     * (react-reconciler 0.33, `cjs/react-reconciler.development.js`:
     * `commitUpdate, finishedWork.stateNode, finishedWork.type, oldProps,
     * newProps, finishedWork`). An earlier version declared a SIXTH
     * `updatePayload` parameter, which does not exist in this version, so `newProps`
     * bound to a Fiber and every re-render applied a Fiber's fields to the object
     * instead of the props. It failed SILENTLY: the update "succeeded", the tree
     * stayed consistent, and only an assertion on the updated value could see it.
     */
    commitUpdate: (
      instance: unknown,
      type: unknown,
      _oldProps: AnyProps | null,
      newProps: AnyProps | null,
      internalHandle: unknown,
    ) => {
      if (!isObjectLike(instance) || !newProps) return;
      const obj = instance as unknown as THREE.Object3D;
      const name = String(type ?? '');
      if (/Geometry$|Material$/.test(name)) {
        attachChild(obj, name, newProps);
        return;
      }
      applySceneProps(obj, newProps);
      void internalHandle;
    },

    finalizeInitialChildren: () => {},
    commitPlacement: () => {},
    detachDeletedInstance: (instance: unknown) => {
      // R3F disposes an instance it created itself when it is removed from the
      // tree. These objects are created HERE, so ownership is explicit and a suite
      // can assert that a component disposed (or failed to dispose) them.
      if (instance instanceof THREE.Mesh) {
        instance.geometry.dispose();
        const mats = Array.isArray(instance.material) ? instance.material : [instance.material];
        for (const m of mats) m.dispose();
      } else if (instance instanceof THREE.Points || instance instanceof THREE.Line) {
        instance.geometry.dispose();
        const mats = Array.isArray(instance.material) ? instance.material : [instance.material];
        for (const m of mats) m.dispose();
      }
    },

    createInstance: (type: unknown, props: AnyProps): THREE.Object3D => {
      const name = String(type);
      if (name === 'primitive') {
        const obj = props.object;
        if (!(obj instanceof THREE.Object3D)) {
          throw new Error(`R3F: primitive without an Object3D (got ${String(obj)})`);
        }
        return obj;
      }
      if (/Geometry$|Material$/.test(name)) {
        // A geometry/material is not an Object3D: it is CONSTRUCTED from `args`
        // and attached to its parent Mesh/Points/Line. `attachChild` cannot run
        // here — the parent is not known until `appendInitialChild` fires, which
        // on MOUNT is the only hook that runs (the reconciler never calls
        // `commitUpdate` for a freshly created child). So this hands back a
        // placeholder carrying its type and props, and `appendInitialChild`
        // below does the attaching.
        const placeholder = new THREE.Object3D();
        placeholder.name = name;
        // Stash what `attachChild` needs. Kept on the object rather than in a
        // side map so the placeholder stays the single source of its own state,
        // and it dies with the instance.
        (placeholder as unknown as Record<string, unknown>).__sceneChild = {
          type: name,
          props,
        };
        return placeholder;
      }
      if (name === 'instancedMesh') {
        const args = (Array.isArray(props.args) ? (props.args as unknown[]) : []);
        const count = typeof args[1] === 'number' ? args[1] : 1;
        const mesh = new THREE.InstancedMesh(
          new THREE.BoxGeometry(),
          new THREE.MeshBasicMaterial(),
          count,
        );
        applySceneProps(mesh, props);
        if (built) track(mesh, built);
        created?.push(mesh);
        return mesh;
      }
      const C = HOST_TYPES[name];
      if (!C) throw new Error(`r3fHostConfig: unknown host element <${name}>`);
      const instance = new C();
      applySceneProps(instance, props);
      if (built) track(instance, built);
      created?.push(instance);
      return instance;
    },

    supportsPersistence: false,
    supportsHydration: false,
    createEventHandle: () => () => {},
    preparePortalMount: () => {},

    // ── event-time lane plumbing (react-reconciler 0.33) ────────────────────
    // These four are read at the TOP of every schedule, before any commit, so
    // omitting them threw `resolveEventTimeStamp is not a function` on the first
    // mount rather than degrading. The values match R3F's own host config, which
    // is the reference this seam is imitating.
    //
    // `-1.1` is R3F's "no event" sentinel for the timestamp lane: the reconciler
    // only ever masks/bits this value, and a real event timestamp is never
    // negative, so a negative constant means "nothing is driving this update".
    // Returning the event NAME (not a numeric type) matches what r3f passes.
    resolveEventType: () => null,
    resolveEventTimeStamp: () => -1.1,
    trackSchedulerEvent: () => {},
    shouldAttemptEagerTransition: () => false,

    // ── update priority (react-reconciler 0.33) ─────────────────────────────
    // Mandatory: the reconciler reads these before EVERY commit to decide the
    // lane an update lands in, so omitting them throws
    // `getCurrentUpdatePriority is not a function` on the first render.
    //
    // `DefaultEventPriority` is 32 in React 19 — the lane for a discrete event,
    // and what R3F's own host config reports. The getter/setter pair is a
    // module-level slot rather than a constant so the reconciler can set it and
    // read back what it set; a getter returning a hard-coded 32 with a no-op
    // setter happens to work here but would silently mis-lane a render that
    // changed priority mid-flight.
    getCurrentUpdatePriority: () => currentUpdatePriority,
    setCurrentUpdatePriority: (priority: number) => { currentUpdatePriority = priority; },
    resolveUpdatePriority: () => currentUpdatePriority || DEFAULT_EVENT_PRIORITY,

    // ── the remaining always-read hooks ─────────────────────────────────────
    // Read on paths this seam exercises even with hydration and persistence off.
    scheduleMicrotask: (cb: () => void) => queueMicrotask(cb),
    requestPostPaintCallback: () => {},
    resetTextContent: () => {},
    hideInstance: () => {},
    unhideInstance: () => {},
    hideTextInstance: () => {},
    unhideTextInstance: () => {},
    beforeActiveInstanceBlur: () => {},
    afterActiveInstanceBlur: () => {},
    prepareScopeUpdate: () => {},
    getInstanceFromScope: () => null,
    getInstanceFromNode: () => null,
    resetFormInstance: () => {},
    bindToConsole: (_method: string, args: unknown[]) => args,
    rendererPackageName: 'orbitdeck-r3f-test-seam',
    rendererVersion: '1.0.0',
    extraDevToolsConfig: null,
    // No Suspense, no resources, no singletons, no View Transitions: this seam
    // mounts synchronous scenes only. Stated explicitly rather than omitted, so
    // a future suite that DOES suspend fails here instead of at a commit.
    supportsMicrotasks: true,
    supportsResources: false,
    supportsSingletons: false,
    supportsTestSelectors: false,
    maySuspendCommit: () => false,
    maySuspendCommitInSyncRender: () => false,
    maySuspendCommitOnUpdate: () => false,
    preloadInstance: () => true,
    startSuspendingCommit: () => {},
    suspendInstance: () => {},
    waitForCommitToBeReady: () => null,
    NotPendingTransition: null,
    HostTransitionContext: HOST_TRANSITION_CONTEXT,
  };
}

/**
 * A real, React-driven scene root. `mount`/`update`/`unmount` are the only three
 * operations the suites need, and each is wrapped in `act` so React's commit (and
 * therefore every ref callback) has flushed when it returns.
 */
export interface SceneRoot {
  mount: (element: React.ReactNode) => void;
  update: (element: React.ReactNode) => void;
  unmount: () => void;
  readonly rootObject: THREE.Object3D;
  /** Every host instance created for the current tree, in React's creation
   *  order (bottom-up: children complete before their parent). Cleared on each
   *  `mount`. */
  readonly created: THREE.Object3D[];
  /** Every object this root's host config built, for disposal assertions.
   *  Scoped to this root (not a module-global log): it is cleared with
   *  `created` on each `mount` and dies with the root. */
  readonly builtObjects: readonly BuiltObject[];
}

export async function createSceneRoot(): Promise<SceneRoot> {
  const factory = await getSceneHostFactory();
  // Build the `created` sink BEFORE the host config so `createInstance` can
  // record into it. The array is the same object handed out on `SceneRoot`, so
  // a suite reading `root.created` sees live creation-order data, not a copy.
  const created: THREE.Object3D[] = [];
  const builtObjects: BuiltObject[] = [];
  const rec = factory(buildSceneHostConfig({ created, built: builtObjects }));
  if (!isReconciler(rec)) {
    throw new Error(
      'r3fHostConfig: the bundled react-reconciler factory refused a second call — it ' +
        'memoises on first use, so a shared helper must BUILD it. Move createSceneRoot() ' +
        'into this module, or stop calling getSceneHostFactory() from another file.',
    );
  }
  const rootObject = new THREE.Group();
  const { act } = await import('@testing-library/react');
  const container = rec.createContainer(
    rootObject, null, null, false, null, '', null, null, null, null,
  );
  const commit = (element: React.ReactNode) => {
    act(() => {
      rec.updateContainerSync(element, container);
      rec.flushSyncWork();
    });
  };
  return {
    rootObject,
    created,
    builtObjects,
    mount: (element) => {
      created.length = 0;
      builtObjects.length = 0;
      commit(element);
    },
    update: (element) => commit(element),
    unmount: () => commit(null),
  };
}
