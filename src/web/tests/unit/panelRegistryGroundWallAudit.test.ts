/**
 * D-mcc audit 2026-09-30 -- K3-26, K3-27, K3-28 (src/web/src/components/mcc/panelRegistry.ts).
 *
 * K3-26  activeConsolePosition: the module global every shell writes had no way
 *        back to its shipped default, so a suite that forgot to restore it
 *        silently inherited the previous test's console roster.
 * K3-27  the wall's `passes` memo depended on `state.altitudeKm`, a value the 1 Hz
 *        useTwinSlice signature hands over fresh every tick, so computePasses
 *        re-ran at 1 Hz and defeated the 10 s bucket the track above it keeps.
 * K3-28  `state.spacecraftModel.id` sat unguarded in a dependency array, i.e. it
 *        was evaluated during render BEFORE the memo body -- a cold twin frame
 *        with no spacecraft model took the whole window down instead of letting
 *        the sampler's honest no-data path render.
 *
 * Seams: the STORE is the mock (lead-owned, drags the twin transport in), so the
 * real `useTwinSlice` selector/signature layer executes over a hand-driven
 * pub/sub double. `panelSampling` is wrapped, not replaced: only `sampleWallPasses`
 * is counted, every other export stays the real implementation. GroundTrackWall /
 * PassLutTable / StackedStripPanel are stubbed to plain elements that record the
 * props they were handed, so these cases measure what the REGISTRY wires, not the
 * panels' internals.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElement } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import {
  PANEL_REGISTRY,
  getActiveConsolePosition,
  setActiveConsolePosition,
  resetActiveConsolePosition,
} from '../../src/components/mcc/panelRegistry';

const h = vi.hoisted(() => ({
  state: null as unknown,
  listeners: [] as Array<() => void>,
  passesCalls: [] as Array<{ altitudeKm: unknown }>,
}));

vi.mock('../../src/state/twinStore', () => ({
  twinStore: {
    getSnapshot: () => ({ state: h.state, history: [] }),
    subscribe: (listener: () => void) => {
      h.listeners.push(listener);
      return () => {
        h.listeners = h.listeners.filter((l) => l !== listener);
      };
    },
  },
}));

vi.mock('../../src/components/mcc/panelSampling', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  const real = actual.sampleWallPasses as (track: unknown, altitudeKm: unknown) => unknown;
  return {
    ...actual,
    sampleWallPasses: (track: unknown, altitudeKm: unknown) => {
      h.passesCalls.push({ altitudeKm });
      return real(track, altitudeKm);
    },
  };
});

vi.mock('../../src/components/mcc/GroundTrackWall', async () => {
  const React = await import('react');
  return {
    GroundTrackWall: (props: Record<string, unknown>) =>
      React.createElement('div', {
        'data-testid': 'gw',
        'data-samples': (props.trackSamples as unknown[]).length,
        'data-alt': String(props.altitudeKm),
        'data-lat': String(props.scLat),
      }),
  };
});

vi.mock('../../src/components/mcc/PassLutTable', async () => {
  const React = await import('react');
  return {
    PassLutTable: (props: Record<string, unknown>) =>
      React.createElement('div', {
        'data-testid': 'lut',
        'data-rows': (props.passes as unknown[]).length,
      }),
  };
});

vi.mock('../../src/components/mcc/StackedStripPanel', async () => {
  const React = await import('react');
  return {
    StackedStripPanel: (props: Record<string, unknown>) =>
      React.createElement('div', {
        'data-testid': 'strips',
        'data-subsystem': String(props.subsystem),
        'data-channels': (props.channels as Array<{ id: string }>)
          .map((c) => c.id)
          .join(','),
      }),
  };
});

/** A twin frame carrying only what the wall's derivation actually reads. */
interface FakeState {
  [key: string]: unknown;
}

/** Epoch-ms anchor; each commit must land in a NEW second or the real slice
 *  hook's `t${Math.floor(st.timestamp / 1000)}` signature pins and no re-render
 *  happens -- which would make the K3-27 case pass vacuously. */
const T0 = 1_700_000_000_000;

const baseState = (over: FakeState = {}): FakeState => ({
  timestamp: T0,
  missionTimeSeconds: 100,
  altitudeKm: 550,
  latitudeDeg: 12,
  longitudeDeg: 34,
  inclinationDeg: 51.6,
  orbitalPeriodMin: 95.2,
  inEclipse: false,
  spacecraftModel: { id: 'MODEL_A', name: 'A', category: 'bus', busType: 'avl' },
  ...over,
});

async function renderGroundWall(): Promise<void> {
  const { default: Body } = await PANEL_REGISTRY['ground-wall'].load();
  render(createElement(Body));
}

/** Commit, THEN notify (the real store's ingest contract), inside act(). */
async function commit(next: FakeState): Promise<void> {
  await act(async () => {
    h.state = next;
    for (const listener of [...h.listeners]) listener();
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });
}

beforeEach(() => {
  h.state = baseState();
  h.listeners = [];
  h.passesCalls = [];
  setActiveConsolePosition('FLIGHT');
  // jsdom's rAF is timer-driven; fire it on a microtask so one commit lands
  // exactly one coalesced flush (same trick MasterAlarmPanel.test.tsx uses).
  vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb) => {
    queueMicrotask(() => cb(0));
    return 1;
  });
  vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  h.listeners = [];
  h.passesCalls = [];
  // Restore via the setter, not resetActiveConsolePosition: afterEach must
  // not depend on the export under test, or its own throw would mask the
  // K3-28 render failure we are trying to observe.
  setActiveConsolePosition('FLIGHT');
  vi.restoreAllMocks();
});

describe('K3-26: the active-console store has a way back to its default', () => {
  it('restores the shipped default after another shell moved it', () => {
    setActiveConsolePosition('EPS');
    expect(getActiveConsolePosition()).toBe('EPS');
    resetActiveConsolePosition();
    expect(getActiveConsolePosition()).toBe('FLIGHT');
  });

  it('is a no-op when the store is already at the default', () => {
    resetActiveConsolePosition();
    expect(getActiveConsolePosition()).toBe('FLIGHT');
    resetActiveConsolePosition();
    expect(getActiveConsolePosition()).toBe('FLIGHT');
  });

  it('wakes a MOUNTED telemetry-strips panel, so its roster really returns', async () => {
    const { default: Body } = await PANEL_REGISTRY['telemetry-strips'].load();
    render(createElement(Body));
    const el = (): HTMLElement => screen.getByTestId('strips');
    const flightRoster = el().getAttribute('data-channels');

    act(() => {
      setActiveConsolePosition('EPS');
    });
    expect(el().getAttribute('data-subsystem')).toBe('EPS');
    expect(el().getAttribute('data-channels')).not.toBe(flightRoster);

    act(() => {
      resetActiveConsolePosition();
    });
    // A reset that did not notify would leave the mounted panel on the EPS
    // roster - the exact hides-what-the-operator-needs failure mode.
    expect(el().getAttribute('data-subsystem')).toBe('FLIGHT');
    expect(el().getAttribute('data-channels')).toBe(flightRoster);
  });
});

describe('K3-27: the wall derivation is keyed on the 10 s bucket, not the 1 Hz frame', () => {
  it('derives the pass LUT once for four frames inside ONE 10 s bucket', async () => {
    h.state = baseState({ timestamp: T0, missionTimeSeconds: 100, altitudeKm: 550 });
    await renderGroundWall();
    expect(h.passesCalls.length).toBe(1);

    for (let i = 1; i <= 4; i++) {
      await commit(
        baseState({ timestamp: T0 + i * 1000, missionTimeSeconds: 100 + i, altitudeKm: 550 + i }),
      );
    }
    // PRE-FIX on these bytes: 5 - one per frame, because the passes memo
    // listed state.altitudeKm, a fresh number on every 1 Hz frame.
    expect(h.passesCalls.length).toBe(1);
    // Only the expensive derivation is bucketed: the wall itself must still
    // read the live frame, so the live altitude prop keeps advancing.
    expect(screen.getByTestId('gw').getAttribute('data-alt')).toBe('554');
  });

  it('re-derives the moment the 10 s bucket rolls, on the then-current altitude', async () => {
    h.state = baseState({ timestamp: T0, missionTimeSeconds: 100, altitudeKm: 550 });
    await renderGroundWall();
    expect(h.passesCalls.length).toBe(1);

    await commit(baseState({ timestamp: T0 + 10_000, missionTimeSeconds: 110, altitudeKm: 561 }));
    expect(h.passesCalls.length).toBe(2);
    expect(h.passesCalls[1].altitudeKm).toBe(561);
  });
});

describe('K3-28: a cold twin frame with no spacecraftModel still renders', () => {
  it('does not throw on the model-less dep-array read, and still paints the wall', async () => {
    const cold = baseState();
    delete cold.spacecraftModel;
    h.state = cold;
    // PRE-FIX on these bytes: TypeError: Cannot read properties of undefined
    // (reading 'id'), thrown from the dependency array during render -
    // before the memo body could return its honest no-data track.
    await renderGroundWall();
    expect(screen.getByTestId('gw')).toBeTruthy();
    expect(screen.getByTestId('lut')).toBeTruthy();
  });

  it('re-derives when the spacecraft model arrives after the first cold frame', async () => {
    const cold = baseState({ timestamp: T0, missionTimeSeconds: 100 });
    delete cold.spacecraftModel;
    h.state = cold;
    await renderGroundWall();
    expect(h.passesCalls.length).toBe(1);

    await commit(
      baseState({
        timestamp: T0 + 1000,
        missionTimeSeconds: 100,
        spacecraftModel: { id: 'MODEL_B', name: 'B', category: 'bus', busType: 'avl' },
      }),
    );
    // modelId moved undefined -> MODEL_B, so the key changed even though the
    // mission time stayed inside the same 10 s bucket.
    expect(h.passesCalls.length).toBe(2);
  });
});