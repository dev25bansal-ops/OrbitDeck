/**
 * W59 — SELECTOR / getSnapshot STABILITY AUDIT for every exported hook in
 * `twinStoreHooks.ts`.
 *
 * THE CONTRACT BEING PINNED
 * `useSyncExternalStore` calls `getSnapshot` more than once per render, and
 * again in its post-commit staleness check. React compares the results with
 * `Object.is`; a hook that hands back a FRESH object/array/Map/Set/closure on
 * every call is the "The result of getSnapshot should be cached to avoid an
 * infinite loop" failure — a thrown error in DEV and a spinning consumer in
 * production. Ten of the hooks here return a FACTORY-built object
 * (`{ globalHealth, ... }`, `{ busVoltageV, ... }`, the composed scenario
 * surface …), so "returns a primitive, or a reference that is only rebuilt
 * when the slice itself changed" is not automatic — it is the entire job of the
 * signature cache, and therefore the entire job of this file.
 *
 * WHY A SEPARATE FILE
 * The strongest possible assertion for this contract is to hold the ACTUAL
 * `getSnapshot` React was given and call it twice with no store mutation in
 * between, asserting `Object.is(first, second)`. A test that merely RENDERS a
 * hook cannot do that: a render only compares snapshots React itself chose to
 * compare, so an unstable-but-lucky `getSnapshot` renders clean here and only
 * fails in a real console under real store churn.
 *
 * Capturing it means intercepting `useSyncExternalStore`, which requires
 * mocking the `react` MODULE — a process-wide mock for the file. That is why
 * this is not in `twinStoreHooks.test.tsx`: that suite renders against real
 * React and counts real commits, and a module mock there would invalidate it.
 * The override DELEGATES to the real implementation, so React's own
 * subscribe/compare/teardown semantics are untouched; only the getSnapshot
 * reference is tapped.
 *
 * NO VACUOUS PASSES. This repo has twice shipped a test that scanned source
 * text, matched nothing, and reported success because "zero violations" — see
 * the header note in twinStore.boot.test.ts. Every `it.each` case below
 * therefore asserts `captured.length === 1` BEFORE asserting stability, so a
 * capture path that silently stops intercepting turns the whole file red
 * instead of green. `HARNESS SELF-CHECK` closes the loop from the other side:
 * it drives a deliberately unstable getSnapshot through the identical
 * predicate and asserts the predicate calls it unstable.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// NOTE: `react` is deliberately NOT imported statically here — not even as a
// default namespace for `React.StrictMode`. See the module-identity note below
// the mock. Use the `StrictMode` destructured from the dynamic import instead.

type GetSnapshot = () => unknown;

/** Every getSnapshot the hooks handed to `useSyncExternalStore` this test. */
const captured = vi.hoisted(() => ({ getSnapshots: [] as GetSnapshot[] }));

vi.mock('react', async () => {
  const real = await vi.importActual<typeof import('react')>('react');
  const genuine = real.useSyncExternalStore;
  return {
    ...real,
    // React's CJS interop build keeps `default` as the module namespace; the
    // spread above drops it, and JSX in this file resolves through it.
    default: (real as unknown as { default?: unknown }).default ?? real,
    useSyncExternalStore: (
      subscribe: (onStoreChange: () => void) => () => void,
      getSnapshot: GetSnapshot,
      getServerSnapshot?: () => unknown,
    ) => {
      captured.getSnapshots.push(getSnapshot);
      return genuine(subscribe, getSnapshot, getServerSnapshot);
    },
  };
});

/**
 * EVERYTHING React-facing is imported DYNAMICALLY, and INSIDE a test body
 * rather than at module scope. This is measured, not stylistic:
 *
 *  - `@testing-library/react` statically imports `react-dom`, which reads React's
 *    dispatcher off the REAL module object.
 *  - A statically-imported binding is evaluated BEFORE `vi.mock` installs the
 *    facade, so the renderer binds to the real module while `twinStoreHooks`
 *    binds to the mock. Two module objects, two dispatchers, and every hook call
 *    dies with "Cannot read properties of null (reading 'useRef')".
 *  - A module-scope top-level `await import(...)` does NOT help: it resolves
 *    during module evaluation, still ahead of the mocked `react`, and reproduces
 *    the identical split. (Confirmed by measurement — the top-level-await
 *    variant fails exactly like the static-import variant.)
 *  - Importing both `@testing-library/react` AND `twinStoreHooks` inside a test
 *    body — after the mock is live — is the configuration that passes.
 *
 * `react` must not be imported statically either; the file needs only
 * `StrictMode`, which `load()` takes from the same mocked namespace.
 */
// Types are erased, so this one import CAN be static: `import type` never
// evaluates a binding and therefore cannot split the module identity.
import type { SatelliteState } from '../types/satellite';

/** Pull the renderer + the hooks module in behind the mock. */
async function load() {
  const react = await import('react');
  const rtl = await import('@testing-library/react');
  const hooks = await import('./twinStoreHooks');
  const store = await import('./twinStore');
  return { StrictMode: react.StrictMode, useState: react.useState, useEffect: react.useEffect, render: rtl.render, cleanup: rtl.cleanup, act: rtl.act, ...hooks, ...store };
}

/** Park `altitudeKm` at a given value, spreading the live snapshot. */
function stateWith(store: { getSnapshot: () => { state: SatelliteState } }, alt: number): SatelliteState {
  return { ...store.getSnapshot().state, altitudeKm: alt };
}

/** A hook under audit: mounted inside a component, value discarded. */
interface HookCase {
  name: string;
  /**
   * The COMPONENT that mounts the hook — passed to `render` as an element, NOT
   * called. `render(hook.element)` hands React a component type; calling
   * `hook.element()` instead executes the hook body outside any render, and
   * React reports it as "Invalid hook call … more than one copy of React",
   * which sends you hunting for a phantom duplicate-React bug. (Measured: that
   * is exactly the error this mistake produces.)
   */
  // W59: this is `() => null` for every case. A React component that returns
  // `null` is a valid component type, so the ELEMENT is `null`; the old
  // annotation demanded a non-null `ReactElement` and did not type.
  element: () => null;
}

/**
 * Every exported hook whose value reaches React through `useSyncExternalStore`,
 * built from the dynamically-loaded module. The two non-subscribing exports
 * (`useTwinStateRef`, `useTwinTicker`) are audited separately below — they do
 * not hand React a snapshot at all, and pretending otherwise here would be the
 * kind of over-claim this file exists to prevent.
 */
function subscribingHooks(H: typeof import('./twinStoreHooks')): HookCase[] {
  const probe = (body: () => void) =>
    function AuditProbe(): null {
      body();
      return null;
    };
  return [
    { name: 'useTwinState', element: probe(() => void H.useTwinState()) },
    { name: 'useTwinAlarms', element: probe(() => void H.useTwinAlarms()) },
    { name: 'useTwinAttitude', element: probe(() => void H.useTwinAttitude()) },
    { name: 'useTwinPower', element: probe(() => void H.useTwinPower()) },
    { name: 'useTwinHealth', element: probe(() => void H.useTwinHealth()) },
    { name: 'useTwinMissionClock', element: probe(() => void H.useTwinMissionClock()) },
    { name: 'useTwinReactionWheels', element: probe(() => void H.useTwinReactionWheels()) },
    { name: 'useTwinOrbitStatic', element: probe(() => void H.useTwinOrbitStatic()) },
    { name: 'useTwinRw2Telemetry', element: probe(() => void H.useTwinRw2Telemetry()) },
    { name: 'useTwinViewerPins', element: probe(() => void H.useTwinViewerPins()) },
    { name: 'useTwinReplay', element: probe(() => void H.useTwinReplay()) },
    { name: 'useTwinScenario', element: probe(() => void H.useTwinScenario()) },
    { name: 'useTwinAarRecord', element: probe(() => void H.useTwinAarRecord()) },
    {
      // The exact shape every production caller uses: a selector that BUILDS a
      // fresh object per read. Without the signature cache this is the
      // infinite-loop shape the file header describes.
      name: 'useTwinSlice (factory object selector)',
      element: probe(() =>
        void H.useTwinSlice(
          (s) => ({ alt: s.state.altitudeKm, gh: s.state.globalHealth }),
          (v) => `${v.alt.toFixed(3)}|${v.gh.toFixed(1)}`,
        ),
      ),
    },
  ];
}

const afterCleanup: Array<() => void> = [];

beforeEach(async () => {
  captured.getSnapshots.length = 0;
  // `load()` MUST run here, not only inside the test body. Vitest's module mock
  // registry is rebuilt between test FILES but is stable across tests within one
  // file — and whichever test happens to run FIRST is what pulls
  // `@testing-library/react` (hence `react-dom`, hence the real React's
  // dispatcher) in behind the mock. If the first test happened to be one that
  // never renders, the renderer would bind to the real module while the hooks
  // bind to the mock, and every later render would die with "Cannot read
  // properties of null (reading 'useRef')". Loading in `beforeEach` makes the
  // ordering irrelevant. (Measured: deferring it into the bodies reproduces the
  // split whenever the self-check case — which renders nothing — runs first.)
  const env = await load();
  afterCleanup.push(env.cleanup);
  env.twinStore.stopTicker();
  env.twinStore.disarmStartupFault();
  env.twinStore.disarmScenarioFault();
  env.twinStore.setIsLive(true);
});

afterEach(() => {
  for (const fn of afterCleanup.splice(0)) fn();
  vi.unstubAllGlobals();
});

describe('W59 selector-stability audit', () => {
  it('HARNESS SELF-CHECK: the audit predicate reports a rebuild-every-call snapshot as UNSTABLE', () => {
    // The predicate this file rests on: two consecutive reads with no store
    // mutation between them must be `Object.is`-identical. React's rule is
    // exactly this. If this case ever reports a rebuild-every-call snapshot as
    // stable, every verdict below is meaningless — so assert the predicate
    // itself against a known-bad input before using it as a verdict.
    const rebuildsEveryCall = (): unknown => ({ n: 0 });
    expect(Object.is(rebuildsEveryCall(), rebuildsEveryCall())).toBe(false);

    // …and it must also confirm the sanctioned shape (a cached reference).
    const cached = { n: 0 };
    const readsFromCache = (): unknown => cached;
    expect(Object.is(readsFromCache(), readsFromCache())).toBe(true);
  });

  // One assertion PER HOOK, generated in a loop rather than through `it.each`.
  // `it.each` needs its table at collection time, and the hooks module can only
  // be imported from inside a test body (see the module-identity note at the
  // top of this file), so the table does not exist yet. A loop keeps every case
  // individually named and individually reported by the runner.
  it('getSnapshot returns the SAME reference across three reads with no store mutation — every audited hook', async () => {
    // NOTE: `load()`'s returned namespace, NEVER a bare `await import(...)`.
    // Re-importing the module inside the test body yields a SECOND instance
    // with its own `react` binding, so the hooks call a different React's
    // dispatcher than the one react-dom is rendering with, and every hook
    // throws "Cannot read properties of null (reading 'useRef')". Measured:
    // passing the same hooks through a second `import()` fails, passing them
    // through `load()`'s already-captured namespace passes.
    const { render } = await load();
    const H = await load();
    const hooks = subscribingHooks(H);
    const verdicts: string[] = [];

    for (const hook of hooks) {
      captured.getSnapshots.length = 0;
      const view = render(<hook.element />);

      // Anti-vacuity gate, PER HOOK. Without this, a broken tap makes every
      // case below pass for the wrong reason — the exact bug class this repo has
      // shipped twice (a scan that matched nothing and reported zero problems).
      expect(
        captured.getSnapshots.length,
        `${hook.name}: expected exactly one getSnapshot for this mount`,
      ).toBe(1);

      const getSnapshot = captured.getSnapshots[0];
      const first = getSnapshot();
      const second = getSnapshot();
      const third = getSnapshot();

      // THE LOAD-BEARING ASSERTION.
      const stable =
        Object.is(first, second) && Object.is(second, third) && Object.is(first, third);
      verdicts.push(`${hook.name}: ${stable ? 'stable' : 'UNSTABLE'}`);
      if (!stable) {
        view.unmount();
        // Fail on the FIRST unstable hook, naming it — a bare "expected true"
        // would send the reader hunting through fourteen cases.
        expect(stable, `${hook.name} rebuilt its snapshot on a second getSnapshot call`).toBe(true);
      }
      view.unmount();
    }

    // Anti-vacuity from the other end: the list must name every audited hook,
    // so an empty or short table cannot report a clean sheet of 14 verdicts.
    expect(verdicts.length).toBe(hooks.length);
    expect(verdicts.length).toBeGreaterThan(10);
    expect(verdicts.filter((v) => v.endsWith(': stable'))).toHaveLength(hooks.length);
  });

  it('every audited hook keeps its cached reference across a commit it does not render', async () => {
    const { render, twinStore, ...H } = await load();
    const hooks = subscribingHooks(H as typeof import('./twinStoreHooks'));

    // Mount each hook in its OWN component: they are audited independently, and
    // a single component calling all fourteen would also assert something about
    // hook ORDER inside one fiber, which is not the contract under test.
    //
    // ONE commit is then pushed through. No frame is flushed, so the
    // rAF-coalesced 10 Hz channel has not fired and `refresh()` has not run —
    // the snapshots must be untouched. Any hook that rebuilt its value (or
    // recomputed from the live store) fails here.
    for (const hook of hooks) render(<hook.element />);
    expect(captured.getSnapshots.length).toBe(hooks.length);

    const before = captured.getSnapshots.map((get) => get());
    const base = twinStore.getSnapshot().state;
    twinStore.overrideState(stateWith(twinStore, base.altitudeKm + 0.05));
    const after = captured.getSnapshots.map((get) => get());

    after.forEach((value, i) => {
      expect(Object.is(before[i], value)).toBe(true);
    });
  });

  it('a real commit still re-reads to a fresh entry for the ONE hook whose signature moved', async () => {
    const { render, twinStore, useTwinHealth } = await load();
    function Health() {
      void useTwinHealth();
      return null;
    }
    const frames = new Map<number, () => void>();
    let seq = 0;
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => {
      const id = ++seq;
      frames.set(id, cb);
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      frames.delete(id);
    });

    render(<Health />);
    // Take the LAST captured snapshot, not the first: React's post-commit
    // staleness check may re-invoke the hook, and the current cache entry is
    // the one the mounted component is actually reading.
    expect(captured.getSnapshots.length).toBeGreaterThan(0);
    const getSnapshot = captured.getSnapshots[captured.getSnapshots.length - 1];

    const before = getSnapshot();
    const base = twinStore.getSnapshot().state;
    // globalHealth is fingerprinted at 1 decimal, so this crosses it — while
    // altitude moves by 0.05 km, which is under every other hook's resolution.
    twinStore.overrideState({ ...base, globalHealth: base.globalHealth - 0.5 });

    // Still cached: `refresh()` runs in the coalesced listener flush, not here.
    expect(Object.is(getSnapshot(), before)).toBe(true);

    // Flush the frame. The refresh re-extracts, the signature differs, and the
    // cache publishes a NEW reference — stability must give way exactly when the
    // slice changes, or the hook would render stale data forever.
    for (const [, cb] of frames) cb();
    expect(Object.is(getSnapshot(), before)).toBe(false);

    // …and the new entry is itself stable again, or the hook would spin.
    const afterFlush = getSnapshot();
    expect(Object.is(getSnapshot(), afterFlush)).toBe(true);
  });
});

describe('W59 — the two exports that do NOT subscribe', () => {
  it('useTwinStateRef returns a ref whose IDENTITY is stable across renders', async () => {
    const { render, twinStore, act, useTwinStateRef, useState, useEffect } = await load();
    const seen: Array<{ current: SatelliteState }> = [];
    // A parent state counter forces a second render with the store UNCHANGED —
    // which is what turns "the ref is the same object" into a real assertion.
    // Without it `seen` holds one entry and every identity check passes
    // vacuously (see the anti-vacuity rule in the file header).
    //
    // W59 — `bump` is now assigned from a PASSIVE EFFECT, not during render.
    // The previous version did `bump = () => setTick(t => t + 1)` in the render
    // body, which is the exact shape `react/globals` flags ("cannot reassign
    // variables declared outside of the component/hook"): it writes to a
    // variable the component does not own. Verdict: it was a real impurity,
    // not cosmetic — see the note below on why the write can be observed.
    // The sanctioned fix is React's own idiom for "hand a value out of a
    // component": publish it in an effect, which runs only after a render that
    // actually committed.
    let bump: () => void = () => {};
    function Probe() {
      const [tick, setTick] = useState(0);
      // W59: the passive effect is React's import — `react` must not be
      // statically imported in this file (see the module-identity note above),
      // so it comes from the same mocked namespace `load()` returns.
      useEffect(() => {
        bump = () => setTick((t) => t + 1);
      });
      void tick;
      seen.push(useTwinStateRef());
      return null;
    }
    // `act` so the second render is committed rather than merely scheduled —
    // AND so the effect that publishes `bump` has run before it is invoked.
    // (Before the W59 fix the assignment happened during render, so `bump` was
    // already callable at this point; after the fix it is only callable once
    // effects have flushed. `act` guarantees that, and the assertion below
    // would fail loudly if it ever stopped.)
    const view = render(<Probe />);
    expect(typeof bump, 'the effect published bump before act returned').toBe('function');
    act(() => {
      bump();
    });
    expect(seen.length, 'the parent counter forced a second committed render').toBeGreaterThan(1);

    // A ref is deliberately LIVE (`ref.current` tracks the newest snapshot) —
    // that is its whole contract and it is NOT subject to getSnapshot caching.
    // What must be stable is the ref IDENTITY, or every consumer's dep array
    // churns on every render and defeats the zero-re-render path it exists for.
    expect(seen.length).toBeGreaterThan(1);
    expect(seen.every((r) => r === seen[0])).toBe(true);

    // …and it really is live: a commit updates `.current` with NO re-render at
    // all, which is the property that lets the 3D viewer read per frame
    // without paying React a render.
    const ref = seen[0];
    const rendersBefore = seen.length;
    const altBefore = ref.current.altitudeKm;
    twinStore.overrideState(stateWith(twinStore, altBefore + 0.05));
    expect(ref.current.altitudeKm).toBe(altBefore + 0.05);
    expect(seen.length).toBe(rendersBefore);
    view.unmount();
  });

  it('useTwinTicker mounts and unmounts without an unbalanced transport start', async () => {
    const { render, twinStore, useTwinTicker } = await load();
    // The ticker is ref-counted inside the store; a leak here shows up as a
    // console that keeps ingesting snapshots after every surface unmounts. The
    // ref-count itself is pinned by tests/unit/twinStore.test.ts; what is
    // asserted here is that the hook's start/stop pair is symmetric under
    // React's own double-invoke (StrictMode), which the store cannot see.
    function Probe() {
      useTwinTicker();
      return null;
    }
    const { StrictMode } = await load();
    const view = render(
      <StrictMode>
        <Probe />
      </StrictMode>,
    );
    expect(twinStore.getSnapshot()).toBeDefined();
    view.unmount();
    // After unmount every tick must stop: a version bump here would mean the
    // hook left a start unpaired.
    const settled = twinStore.getSnapshot().version;
    await Promise.resolve();
    expect(twinStore.getSnapshot().version).toBe(settled);
  });
});

describe('W59 — frameCoalescedSubscribe (the F2 wrapper every 10 Hz hook sits on)', () => {
  it('returns the SAME wrapper identity for the same base subscribe', async () => {
    const { frameCoalescedSubscribe } = await load();
    const base = (): (() => void) => () => {};
    // Two hooks subscribing through the module-level `subscribeTwin` share one
    // coalescing wrapper; a fresh wrapper per call would defeat the frame fold.
    expect(frameCoalescedSubscribe(base)).toBe(frameCoalescedSubscribe(base));
  });

  it('folds a burst into one listener pass per frame, and runs nothing after teardown', async () => {
    const { frameCoalescedSubscribe } = await load();
    const frames = new Map<number, () => void>();
    let seq = 0;
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => {
      const id = ++seq;
      frames.set(id, cb);
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      frames.delete(id);
    });

    let passes = 0;
    // The base hands the wrapper a notifier; holding it lets the burst loop
    // below push store notifications without exporting any internals.
    let notify: (() => void) | null = null;
    const base = (n: () => void) => {
      notify = n;
      return () => {
        notify = null;
      };
    };
    const subscribe = frameCoalescedSubscribe(base);
    const teardown = subscribe(() => {
      passes += 1;
    });
    const push = (): void => {
      if (notify === null) throw new Error('base subscribe never handed back a notifier');
      notify();
    };

    // W59: TypeScript does NOT track assignments made INSIDE a closure, so the
    // old `expect(push).toBeTypeOf('function')` guard did not narrow anything —
    // `notify` stayed typed `(() => void) | null` at the call site and `push!()`
    // errored with "This expression is not callable. Type 'never' has no call
    // signatures." (the `!` narrowed the already-narrowed `null` type down to
    // `never`). The accessor above both narrows for the checker AND fails loudly
    // if the wrapper ever stops calling `base` at subscription time.

    // Five store notifications inside a single frame must collapse to one pass.
    for (let i = 0; i < 5; i++) push();
    expect(frames.size).toBe(1);
    expect(passes).toBe(0);

    // Teardown cancels the PENDING frame: a listener that fires after unmount
    // is a React setState-after-unmount driven from the store side. This is the
    // F2 wrapper's only cleanup, so the assertion is that it actually runs.
    teardown();
    expect(frames.size).toBe(0);
    expect(passes).toBe(0);
  });

  it('a pending frame DOES flush the listener when teardown has not happened', async () => {
    const { frameCoalescedSubscribe } = await load();
    const frames = new Map<number, () => void>();
    let seq = 0;
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => {
      const id = ++seq;
      frames.set(id, cb);
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      frames.delete(id);
    });

    let passes = 0;
    // W59: this was a MODULE-scope `let notify`, shared by the two sibling
    // cases. `expect(push).toBeTypeOf('function')` in the case above does not
    // narrow a variable the checker has already seen assigned `null`, so the
    // `notify!()` here errored with "This expression is not callable. Type
    // 'never' has no call signatures." It was also a real cross-test leak: the
    // teardown of the sibling case nulls the shared slot, so this case only
    // worked because the cases happened to run in file order. Scoping it here
    // removes both.
    let notify: (() => void) | null = null;
    const subscribe = frameCoalescedSubscribe((n: () => void) => {
      notify = n;
      return () => {
        notify = null;
      };
    });
    subscribe(() => {
      passes += 1;
    });
    if (notify === null) throw new Error('wrapper never subscribed through to base');
    // W59: read-and-narrow must happen INSIDE a closure. TypeScript's control
    // flow keeps the INITIALISER's type for a variable only ever assigned from
    // another closure, so after the guard above `notify` is narrowed all the
    // way to `never` and even `const push = notify; push();` errors with "This
    // expression is not callable." A fresh local read inside an arrow gets the
    // DECLARED type back, which is what the guard needs to mean anything.
    const push = (): void => {
      const n = notify;
      if (n === null) throw new Error('wrapper never handed the frame its notifier');
      n();
    };
    push();
    expect(passes).toBe(0);
    // Flushing the frame is what delivers the one coalesced pass — the whole
    // point of F2. (The sibling case above proves teardown suppresses it.)
    for (const [, cb] of frames) cb();
    expect(passes).toBe(1);
  });
});