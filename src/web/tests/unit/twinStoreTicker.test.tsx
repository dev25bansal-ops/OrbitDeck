/**
 * D-48 (2026-09-22): the windowed MCC view froze every live panel because
 * NOTHING started the twin ticker there — `useSatelliteState()` (docked
 * console only) was the sole `startTicker()` caller, so `twinStore.history`
 * never filled and the windowed strips rendered the honest-but-frozen '----'
 * face. `useTwinTicker()` gives any live-data surface the same ref-counted
 * lifecycle; WindowManagerShell is its first consumer.
 *
 * Sensitive-measurement note: these tests assert the lifecycle CONTRACT
 * (start on mount, stop on unmount, per-instance balance), which is exactly
 * the behavior D-48 lacked. The Wave 36 discriminator tests in
 * stripMath.test.ts cover the other half of the bug class (a moving clock
 * DOES move the write head), so contract + instrument together pin the fix.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render } from '@testing-library/react';

// twinStore is a singleton with a worker-backed transport; stub the ticker
// surface the hook uses. The rest of the module surface stays present so
// twinStoreHooks' import-time code (frameCoalescedSubscribe wrapper) is safe.
const mocks = vi.hoisted(() => ({
  startTicker: vi.fn(),
  stopTicker: vi.fn(),
  subscribe: vi.fn(() => () => {}),
  subscribeAar: vi.fn(() => () => {}),
  subscribeScenario: vi.fn(() => () => {}),
  getSnapshot: vi.fn(() => ({
    version: 0,
    state: { timestamp: 0 },
    alarms: [],
    history: [],
    isLive: true,
    playbackIndex: -1,
    missionStartMs: 0,
  })),
}));

vi.mock('../../src/state/twinStore', () => ({
  twinStore: {
    startTicker: mocks.startTicker,
    stopTicker: mocks.stopTicker,
    subscribe: mocks.subscribe,
    subscribeAar: mocks.subscribeAar,
    subscribeScenario: mocks.subscribeScenario,
    getSnapshot: mocks.getSnapshot,
  },
}));

import { useTwinTicker } from '../../src/state/twinStoreHooks';

function TickerProbe() {
  useTwinTicker();
  return null;
}

beforeEach(() => {
  mocks.startTicker.mockClear();
  mocks.stopTicker.mockClear();
});

describe('D-48 useTwinTicker — live surfaces own the ticker', () => {
  it('starts the twin ticker on mount and stops it on unmount', () => {
    const { unmount } = render(<TickerProbe />);
    expect(mocks.startTicker).toHaveBeenCalledTimes(1);
    expect(mocks.stopTicker).not.toHaveBeenCalled();
    unmount();
    expect(mocks.stopTicker).toHaveBeenCalledTimes(1);
  });

  it('balances one start/stop per mounted consumer (ref-count contract)', () => {
    const a = render(<TickerProbe />);
    const b = render(<TickerProbe />);
    // Two live surfaces → two starts (the store folds them to one interval).
    expect(mocks.startTicker).toHaveBeenCalledTimes(2);
    a.unmount();
    // Closing ONE surface must release exactly one ref — the other window
    // keeps the twin alive.
    expect(mocks.stopTicker).toHaveBeenCalledTimes(1);
    b.unmount();
    expect(mocks.stopTicker).toHaveBeenCalledTimes(2);
  });

  it('pairs every start with a stop across remounts (StrictMode-safe)', () => {
    for (let i = 0; i < 3; i++) {
      const { unmount } = render(<TickerProbe />);
      unmount();
    }
    expect(mocks.startTicker).toHaveBeenCalledTimes(3);
    expect(mocks.stopTicker).toHaveBeenCalledTimes(3);
  });
});
