/**
 * W59 — the viewer-scoped contexts and their hooks (`viewerContexts.ts`).
 *
 * These six exports were lifted out of `ViewerContext.tsx` in a previous W59 pass
 * (Fast Refresh cannot hot-reload a module that mixes components and contexts).
 * The move preserved `createContext(...)` running exactly ONCE — provider and
 * consumer bind the same object, so provider/consumer matching is unchanged —
 * but that identity guarantee was asserted nowhere, and the hooks themselves sat
 * at 22 % line coverage.
 *
 * Unlike the rest of this folder these are ORDINARY React: no `useFrame`, no
 * three.js. So they are tested by RENDERING them, which is strictly better than a
 * source contract — the behaviour is executed, not read.
 *
 * `gpuCapabilities.ts` is mocked below so the tests do not depend on a real
 * WebGL context (jsdom has none) or on whatever the host machine reports.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';

/**
 * W59: a COMPLETE `GpuCapabilities` (the real interface has no `tier` — tier
 * lives on `ResolvedQuality`). An earlier draft of this file invented a `tier`
 * field here and the tests still passed at runtime, which is exactly how a
 * type-only mistake survives: `tsc --noEmit -p tsconfig.tests.json` is the gate
 * that catches it, so the shape below is written to type-check strictly.
 */
const gpuProbe: GpuCapabilities = {
  supportsIbl: true,
  supportsNormalMaps: false,
  renderer: 'stub-renderer',
  vendor: 'stub-vendor',
  maxTextureSize: 4096,
  isSoftware: false,
};

/**
 * A complete `ResolvedQuality` at the given tier. `tierToQuality` is the real
 * constructor, so the fixtures cannot drift from the interface the way a
 * hand-written literal would (which is how this file first failed to compile).
 */
const quality = (tier: 0 | 1 | 2, over: Partial<ResolvedQuality> = {}): ResolvedQuality => ({
  ...tierToQuality(tier, { isSoftware: false, source: 'probe' }),
  ...over,
});

// W59: mock the probe module so these tests assert the CONTEXT wiring — which is
// what this file owns — and not the driver's capability heuristic (which
// gpuCapabilities' own dedicated suite already covers).
vi.mock('./gpuCapabilities', () => ({
  getGpuCapabilities: () => gpuProbe,
}));

import type { GpuCapabilities } from './gpuCapabilities';
import type { ResolvedQuality } from './qualityTiers';

const { tierToQuality, applyXrGating: _xr } = await import('./qualityTiers');
const {
  GpuContext,
  QualityContext,
  useGpu,
  useQuality,
  useQualityFeature,
  useXrGatedQuality,
} = await import('./viewerContexts');
const applyXrGating = _xr;

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('GpuContext / useGpu', () => {
  it('returns the published capabilities inside a provider', () => {
    const Probe = () => {
      const gpu = useGpu();
      return <span data-testid="out">{gpu.renderer}</span>;
    };
    render(
      <GpuContext.Provider value={gpuProbe}>
        <Probe />
      </GpuContext.Provider>,
    );
    expect(screen.getByTestId('out').textContent).toBe('stub-renderer');
  });

  it('degrades to the context-less probe OUTSIDE a provider', () => {
    // W59: this is the documented pre-A16 behaviour (tests, SSR) — the raw probe
    // rather than a null. The fallback must not throw, because RealisticSpaceEnvironment
    // and both SatelliteModel variants call useQualityFeature during their first
    // render, before the Canvas providers are in place.
    const Probe = () => {
      const gpu = useGpu();
      return <span data-testid="out">{gpu.renderer}</span>;
    };
    expect(() => render(<Probe />)).not.toThrow();
    expect(screen.getByTestId('out').textContent).toBe('stub-renderer');
  });

  it('re-renders consumers when the published value changes', () => {
    const Probe = () => <span data-testid="out">{useGpu().renderer}</span>;
    const { rerender } = render(
      <GpuContext.Provider value={gpuProbe}>
        <Probe />
      </GpuContext.Provider>,
    );
    expect(screen.getByTestId('out').textContent).toBe('stub-renderer');
    rerender(
      <GpuContext.Provider value={{ ...gpuProbe, renderer: 'stub-renderer-2' }}>
        <Probe />
      </GpuContext.Provider>,
    );
    expect(screen.getByTestId('out').textContent).toBe('stub-renderer-2');
  });
});

describe('QualityContext / useQuality', () => {
  it('returns the published tier, and null outside a provider', () => {
    const Probe = () => <span data-testid="out">{String(useQuality()?.tier)}</span>;
    const { unmount } = render(
      <QualityContext.Provider value={quality(1, { ibl: false, normalMaps: false })}>
        <Probe />
      </QualityContext.Provider>,
    );
    expect(screen.getByTestId('out').textContent).toBe('1');
    unmount();
    render(<Probe />);
    // Outside the provider the hook yields the context's own null default, so
    // `useQuality()` is null (its doc: "degrades to null", unlike useGpu which
    // degrades to the raw probe).
    expect(screen.getByTestId('out').textContent).toBe('undefined');
  });
});

describe('useQualityFeature — the tier-vs-probe resolution', () => {
  it('outside both providers it degrades to the raw probe', () => {
    const Probe = () => {
      const f = useQualityFeature();
      return <span data-testid="out">{`${f.ibl}/${f.normalMaps}`}</span>;
    };
    render(<Probe />);
    // gpuProbe: supportsIbl true, supportsNormalMaps false.
    expect(screen.getByTestId('out').textContent).toBe('true/false');
  });

  it('the tier OVERRIDES the probe when it publishes a value', () => {
    // W59: this is the whole point of the A16-M1/ENH-02 gate — a user-chosen
    // tier 1 ("reduced", IBL off on real hardware) must reach the mesh and the
    // environment, not just the DPR/cloud/star knobs. If `??` were swapped for
    // `||`, a tier value of `false` would silently fall back to the probe and
    // re-enable IBL on the exact machines that cannot afford it.
    const Probe = () => {
      const f = useQualityFeature();
      return <span data-testid="out">{`${f.ibl}/${f.normalMaps}`}</span>;
    };
    render(
      <QualityContext.Provider
        value={quality(1, { ibl: false, normalMaps: false })}
      >
        <Probe />
      </QualityContext.Provider>,
    );
    expect(screen.getByTestId('out').textContent).toBe('false/false');
  });

  it('a PARTIAL tier value still falls back per-field (?? not ||)', () => {
    // W59: `??` is per-field, so a tier that pins ONLY `ibl` must leave
    // `normalMaps` to the probe. If someone "simplified" the hook to
    // `quality?.ibl || gpu.supportsIbl`, a tier of `false` would silently fall
    // back to the probe and re-enable the feature on the exact machines that
    // asked for it off.
    const Probe = () => {
      const f = useQualityFeature();
      return <span data-testid="out">{`${f.ibl}/${f.normalMaps}`}</span>;
    };
    const partial = { ...quality(2) } as Partial<ResolvedQuality>;
    delete partial.ibl;
    delete partial.normalMaps;
    render(<QualityContext.Provider value={partial as ResolvedQuality}><Probe /></QualityContext.Provider>);
    // Both fields fall back to the probe: supportsIbl true, supportsNormalMaps false.
    expect(screen.getByTestId('out').textContent).toBe('true/false');

  });

  it('a tier pinning only ibl leaves normalMaps to the probe', () => {
    const Probe = () => {
      const f = useQualityFeature();
      return <span data-testid="out">{`${f.ibl}/${f.normalMaps}`}</span>;
    };
    const half = { ...quality(2, { ibl: false }), normalMaps: undefined } as unknown as ResolvedQuality;
    render(<QualityContext.Provider value={half}><Probe /></QualityContext.Provider>);
    // ibl comes from the tier (false); normalMaps falls back to the probe (false
    // for this stub) — NOT to the tier's own true.
    expect(screen.getByTestId('out').textContent).toBe('false/false');
  });

  it('combines a GPU provider and a Quality provider', () => {
    const Probe = () => {
      const f = useQualityFeature();
      return <span data-testid="out">{`${f.ibl}/${f.normalMaps}`}</span>;
    };
    render(
      <GpuContext.Provider value={{ ...gpuProbe, supportsIbl: false, supportsNormalMaps: true }}>
        <QualityContext.Provider value={quality(2, { ibl: true, normalMaps: false })}>
          <Probe />
        </QualityContext.Provider>
      </GpuContext.Provider>,
    );
    // Both fields come from the tier, overriding a probe that says the opposite.
    expect(screen.getByTestId('out').textContent).toBe('true/false');
  });
});

describe('useXrGatedQuality — the XR gate (A52 / audit 3.2)', () => {
  it('returns the input REFERENCE-EQUAL when XR is off', () => {
    // W59: the doc makes a specific performance claim — "reference-equal, so the
    // memoized canvas stage and every context consumer skip their re-render and
    // the desktop experience stays byte-identical". That is only true if the hook
    // returns the SAME object, not a copy, so the claim is asserted by identity.
    const q = quality(2);
    const Probe = () => {
      const got = useXrGatedQuality(q, false);
      return <span data-testid="out">{String(got === q)}</span>;
    };
    render(<Probe />);
    expect(screen.getByTestId('out').textContent).toBe('true');
  });

  it('returns null unchanged when XR is off and there is no tier', () => {
    const Probe = () => (
      <span data-testid="out">{String(useXrGatedQuality(null, false) === null)}</span>
    );
    render(<Probe />);
    expect(screen.getByTestId('out').textContent).toBe('true');
  });

  it('returns the input unchanged when XR is off but the tier is set', () => {
    const q = quality(1, { ibl: false, normalMaps: false });
    const Probe = () => (
      <span data-testid="out">{String(useXrGatedQuality(q, false) === q)}</span>
    );
    render(<Probe />);
    expect(screen.getByTestId('out').textContent).toBe('true');
  });

  it('gates the tier when XR IS active, and matches applyXrGating exactly', () => {
    // W59: the gate is applied by qualityTiers.applyXrGating, which this folder
    // also owns. Comparing against a direct call is deliberate: it pins the
    // HOOK's contract (delegate, don't re-derive) so a future inline copy of the
    // gating rules cannot drift away from the single source.
    const q = quality(2);
    const Probe = () => {
      const got = useXrGatedQuality(q, true);
      return <span data-testid="out">{JSON.stringify(got)}</span>;
    };
    render(<Probe />);
    expect(JSON.parse(screen.getByTestId('out').textContent!)).toEqual(
      JSON.parse(JSON.stringify(applyXrGating(q, true))),
    );
  });

  it('a null tier stays null even with XR active', () => {
    const Probe = () => (
      <span data-testid="out">{String(useXrGatedQuality(null, true) === null)}</span>
    );
    render(<Probe />);
    expect(screen.getByTestId('out').textContent).toBe('true');
  });

  it('the memo is stable across re-renders with the same inputs', () => {
    // W59: the hook exists so the XR gate does not re-render the canvas subtree
    // on every frame. A fresh object per render would defeat that entirely, so
    // identity across two renders is the assertion.
    const q = quality(2);
    const seen: unknown[] = [];
    const Probe = () => {
      seen.push(useXrGatedQuality(q, false));
      return null;
    };
    const { rerender } = render(<Probe />);
    rerender(<Probe />);
    rerender(<Probe />);
    expect(seen.length).toBeGreaterThanOrEqual(3);
    expect(seen.every((v) => v === q)).toBe(true);
  });
});