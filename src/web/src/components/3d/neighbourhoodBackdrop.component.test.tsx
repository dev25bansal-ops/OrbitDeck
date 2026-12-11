/**
 * NeighbourhoodBackdrop — tier gating pins (Findings 2 + 5 of the 602adb fix):
 *  - Fail-closed while the GPU probe is unresolved: `quality === null` must
 *    NOT start the loader (the old `?? 2` default assumed Full and spawned
 *    the fetch/worker on software rasterisers before the probe landed).
 *  - The loader effect depends on the BOOLEAN (tier > 0), not the raw tier:
 *    a 1↔2 toggle must not dispose + re-run the whole machine.
 *
 * The R3F surface is provided by tests/helpers/r3fHarness (the
 * GroundStationCones precedent); the loader module is mocked so
 * ensure/dispose calls are observable without a Worker/fetch.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, cleanup, act } from '@testing-library/react';

const ensureMock = vi.hoisted(() =>
  vi.fn(async (_deps: { tier: number }) => undefined),
);
const disposeMock = vi.hoisted(() => vi.fn());
const snapshotState = vi.hoisted(() => ({
  current: {
    status: 'off' as const,
    offReason: 'flag-off' as const,
    source: null,
    stale: false,
    fetchedAtMs: null,
    count: 0,
    badge: '',
    revision: 0,
  },
}));

vi.mock('./neighbourhoodBackdropLoader', () => ({
  ensureBackdrop: ensureMock,
  disposeBackdrop: disposeMock,
  getBackdropSnapshot: () => snapshotState.current,
  subscribeBackdrop: () => () => undefined,
  subscribeBackdropTicks: () => () => undefined,
}));

vi.mock('@react-three/fiber', () => import('../../../tests/helpers/r3fHarness')
  .then((m) => m.makeR3FMock(m.createR3FHarness())));

import { NeighbourhoodBackdrop } from './neighbourhoodBackdrop';
import { QualityContext } from './viewerContexts';
import type { ResolvedQuality } from './qualityTiers';

function quality(tier: ResolvedQuality['tier']): ResolvedQuality {
  return {
    tier,
    label: `tier-${tier}`,
    isSoftware: tier === 0,
    source: 'probe',
    dpr: tier === 0 ? 1 : 2,
    ibl: tier > 0,
    normalMaps: tier > 0,
    shadows: tier > 0,
    antialias: tier > 0,
    powerPreference: 'high-performance',
  } as unknown as ResolvedQuality;
}

function renderWithTier(q: ResolvedQuality | null) {
  return render(
    <QualityContext.Provider value={q}>
      <NeighbourhoodBackdrop />
    </QualityContext.Provider>,
  );
}

beforeEach(() => {
  ensureMock.mockClear();
  disposeMock.mockClear();
  cleanup();
});

describe('NeighbourhoodBackdrop tier gating', () => {
  it('quality unresolved (null) → loader NOT started (fail-closed, finding 2)', () => {
    renderWithTier(null);
    expect(ensureMock).not.toHaveBeenCalled();
    expect(disposeMock).not.toHaveBeenCalled();
  });

  it('tier 0 (Safe) → loader NOT started', () => {
    renderWithTier(quality(0));
    expect(ensureMock).not.toHaveBeenCalled();
    expect(disposeMock).not.toHaveBeenCalled();
  });

  it('tier 1 → loader started once', () => {
    renderWithTier(quality(1));
    expect(ensureMock).toHaveBeenCalledTimes(1);
    expect(ensureMock.mock.calls[0][0]).toMatchObject({ tier: 1 });
  });

  it('tier 1↔2 toggle does NOT dispose/re-run the loader (finding 5)', () => {
    const { rerender } = renderWithTier(quality(1));
    expect(ensureMock).toHaveBeenCalledTimes(1);
    expect(disposeMock).not.toHaveBeenCalled();

    act(() => {
      rerender(
        <QualityContext.Provider value={quality(2)}>
          <NeighbourhoodBackdrop />
        </QualityContext.Provider>,
      );
    });
    expect(ensureMock).toHaveBeenCalledTimes(1);
    expect(disposeMock).not.toHaveBeenCalled();

    act(() => {
      rerender(
        <QualityContext.Provider value={quality(1)}>
          <NeighbourhoodBackdrop />
        </QualityContext.Provider>,
      );
    });
    expect(ensureMock).toHaveBeenCalledTimes(1);
    expect(disposeMock).not.toHaveBeenCalled();
  });

  it('tier 0→2 crossing starts the loader; 2→0 unmount-crossing disposes it', () => {
    const { rerender } = renderWithTier(quality(0));
    expect(ensureMock).not.toHaveBeenCalled();

    act(() => {
      rerender(
        <QualityContext.Provider value={quality(2)}>
          <NeighbourhoodBackdrop />
        </QualityContext.Provider>,
      );
    });
    expect(ensureMock).toHaveBeenCalledTimes(1);

    act(() => {
      rerender(
        <QualityContext.Provider value={quality(0)}>
          <NeighbourhoodBackdrop />
        </QualityContext.Provider>,
      );
    });
    expect(disposeMock).toHaveBeenCalledTimes(1);
  });

  it('unmount while enabled disposes the loader exactly once', () => {
    const { unmount } = renderWithTier(quality(2));
    expect(ensureMock).toHaveBeenCalledTimes(1);
    unmount();
    expect(disposeMock).toHaveBeenCalledTimes(1);
  });
});
