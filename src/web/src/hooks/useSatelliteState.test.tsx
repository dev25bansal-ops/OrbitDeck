/**
 * K2-09 + K2-11 (audit 2026-09-30) — regression suite for the App-level
 * compatibility hook `useSatelliteState`.
 *
 * WHAT IS REAL HERE: `twinStore` is the genuine module singleton — the commit
 * cadence (10 Hz), the `version` bump per commit, the `subscribeThrottled`
 * leading-edge + trailing window and the fresh-clone `state` identity all come
 * from the shipping store, so the render counts measured below are the numbers
 * the App actually pays. Only `twinStoreHooks` is stubbed, and stubbed with
 * CONSTANT identities on purpose: the four composed slice hooks
 * (scenario / replay / AAR / alarms) are not under test and every one of them
 * would otherwise re-render the probe on its own schedule, drowning the signal
 * this file exists to isolate. With them frozen, the ONLY thing that can render
 * the probe is the App-level live-state slice.
 *
 * K2-09 asks: is the deleted signature cache what bounded App re-renders to 2 Hz,
 * or was it the throttle? Tests 1-4 answer that with numbers.
 * K2-11 asks: can the captured store singletons ever be swapped out from under
 * the CSV exporter? Test 5 pins the invariant that makes capture-once safe.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { act, cleanup, render } from '@testing-library/react';

import { twinStore, type TwinSnapshot } from '../state/twinStore';
import { SCENARIO_LIBRARY } from '../scenarios/scenarioLibrary';
import { SatelliteState } from '../types/satellite';

// Frozen slice surface (see header). vi.mock factories are hoisted, so the
// shared constants come from vi.hoisted rather than module scope.
const slices = vi.hoisted(() => ({
  scenarioSlice: { scenarioList: [] as unknown[], activeScenario: null, scenarioRunId: 0 },
  replaySlice: { history: [] as unknown[], isLive: true, playbackIndex: 0 },
  alarms: [] as unknown[],
}));

vi.mock('../state/twinStoreHooks', () => ({
  useTwinScenario: () => slices.scenarioSlice,
  useTwinReplay: () => slices.replaySlice,
  useTwinAarRecord: () => null,
  useTwinAlarms: () => slices.alarms,
}));

// W-layhooks identity probe sink (see the W-layhooks describe at the end): the
// hook's whole return object, captured once per committed render.
const identitySink = vi.hoisted(() => ({
  out: [] as Array<Record<string, unknown>>,
}));

import useSatelliteState from './useSatelliteState';

/** The hook's App-level budget: one re-render per 500 ms window (2 Hz). */
const LIVE_WINDOW = 500;
/** Measurement window for the render-rate tests. */
const TOTAL_MS = 2000;
/** Twin tick period (twinTransport.ts:523) — the commit rate being folded down. */
const TICK_MS = 100;

/** Per-test measurement sink, written by the probe. */
const sink = {
  /** One entry per committed render: the exact `satelliteState` value rendered. */
  rendered: [] as SatelliteState[],
  /** Commits (≈ renders) of the probe — incremented in an effect, one per commit. */
  commits: 0,
  /** The hook's exported refs, captured once per commit. */
  ringBuffer: null as unknown,
  twin: null as unknown,
};

function LiveStateProbe() {
  const { satelliteState, ringBufferRef, twinRef } = useSatelliteState();
  // Render-phase record: what value React actually committed for this slice.
  //
  // W59: the four writes below are DELIBERATE render-phase measurements —
  // this suite's whole subject IS "what value did React commit on render N",
  // so moving them into an effect would destroy the measurement (the effect
  // runs once per commit and would both miss the discarded renders the suite
  // counts and blur render-vs-commit). oxlint's `react(refs)` /
  // `react(immutability)` rules are aimed at production components: reading a
  // ref to RENDER something, or mutating shared state so the next render
  // disagrees with this one. Neither happens here — `sink` is a test-local
  // measurement buffer, nothing renders from it, and the refs are READ (not
  // written) purely to assert identity, which is the K2-11 invariant below.
  // SUPPRESSED WITH REASON rather than contorted into effects.
  // oxlint-disable-next-line react/immutability
  sink.rendered.push(satelliteState);
  // oxlint-disable-next-line react/refs, react/immutability
  sink.ringBuffer = ringBufferRef.current;
  // oxlint-disable-next-line react/refs, react/immutability
  sink.twin = twinRef.current;
  React.useEffect(() => {
    sink.commits += 1;
  });
  return null;
}

/** Snapshot of the probe's counters — measurements are deltas against a baseline. */
function baseline() {
  return {
    commits: sink.commits,
    rendered: sink.rendered.length,
    last: sink.rendered[sink.rendered.length - 1],
  };
}

/** Mount, then quiesce: the hook owns the ticker, this suite owns the clock. */
async function mountQuiesced() {
  const view = render(<LiveStateProbe />);
  await act(async () => {
    // The hook arms the 1500 ms startup fault on mount; it would inject and
    // commit mid-measurement. The ticker runs at 10 Hz the moment it mounts —
    // stop it so "unchanged store" means literally that.
    twinStore.disarmStartupFault();
    twinStore.stopTicker();
  });
  return { view, base: baseline() };
}

beforeEach(() => {
  vi.useFakeTimers();
  sink.rendered = [];
  sink.commits = 0;
  sink.ringBuffer = null;
  sink.twin = null;
});

afterEach(() => {
  cleanup();
  twinStore.disarmStartupFault();
  twinStore.stopTicker();
  twinStore.setIsLive(true);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('K2-09 — getSnapshot purity: what actually bounds App to 2 Hz', () => {
  it('premise: twinStore hands out one snapshot object per commit, never a fresh one per call', () => {
    // The classic useSyncExternalStore infinite-render bug needs getSnapshot to
    // return a NEW identity on every call. This is the falsifiable statement that
    // it does not: two reads inside one commit window are `Object.is` equal.
    const first = twinStore.getSnapshot();
    expect(twinStore.getSnapshot()).toBe(first);
    expect(twinStore.getSnapshot().state).toBe(first.state);

    // A commit replaces the snapshot (so a pure read does see progress)...
    const next = { ...first.state, altitudeKm: first.state.altitudeKm + 1 };
    twinStore.overrideState(next);
    const after = twinStore.getSnapshot();
    expect(after).not.toBe(first);
    expect(after.state).toBe(next);
    // ...and is then stable again for the whole window.
    expect(twinStore.getSnapshot()).toBe(after);
    expect(twinStore.getSnapshot().state).toBe(after.state);
  });

  it('an unchanged store produces zero extra renders, and every render sees one identity', async () => {
    const { base } = await mountQuiesced();
    expect(base.commits).toBeGreaterThan(0);
    expect(new Set(sink.rendered).size).toBe(1);
    const versionAtMount = twinStore.getSnapshot().version;

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });

    // No commit ⇒ no notification ⇒ no render, and nothing was re-derived.
    expect(twinStore.getSnapshot().version).toBe(versionAtMount);
    expect(sink.commits).toBe(base.commits);
    expect(sink.rendered.length).toBe(base.rendered);
    expect(new Set(sink.rendered).size).toBe(1);
  });

  it('10 Hz commits still settle at a 2 Hz App: the throttle alone carries the bound', async () => {
    // Record every notification the store pushes at this subscriber, so the
    // 2 Hz claim is measured at the subscription seam, not inferred.
    const realThrottled = twinStore.subscribeThrottled;
    let windows: number[] = [];
    let notifications = 0;
    twinStore.subscribeThrottled = (
      listener: (snap: TwinSnapshot) => void,
      minIntervalMs: number,
    ) => {
      windows = [...windows, minIntervalMs];
      // Found by the tsc gate, not by vitest: the store hands every subscriber a
      // TwinSnapshot (`type Listener = (snap: TwinSnapshot) => void`), so this
      // spy has to accept and forward it. The suite passed without type-checking.
      return realThrottled((snap) => {
        notifications += 1;
        listener(snap);
      }, minIntervalMs);
    };

    const view = render(<LiveStateProbe />);
    await act(async () => {
      twinStore.disarmStartupFault();
    });
    const startVersion = twinStore.getSnapshot().version;
    const baseCommits = sink.commits;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    const commits = twinStore.getSnapshot().version - startVersion;
    const appRenders = sink.commits - baseCommits;
    view.unmount();

    // The store really did commit at 10 Hz for two seconds (2 s / 100 ms = 20).
    expect(commits).toBeGreaterThanOrEqual(TOTAL_MS / TICK_MS - 5);
    // The hook subscribes with the 500 ms window and nothing else throttles it.
    expect(windows).toEqual([LIVE_WINDOW]);
    // Measured, not assumed: the post-throttle callbacks are a large fold-down
    // of the commit stream, and the App-level component re-renders no more than
    // once per window. With the signature cache deleted this is still exactly
    // the 2 Hz budget — the throttle carries it.
    expect(notifications).toBeLessThan(commits / 2);
    expect(appRenders).toBeGreaterThan(0);
    expect(appRenders).toBeLessThanOrEqual(Math.ceil(TOTAL_MS / LIVE_WINDOW));
  });

  it('regression: a paused overrideState reaches the App slice (the old cache swallowed it)', async () => {
    await mountQuiesced();

    await act(async () => {
      twinStore.setIsLive(false);
      await vi.advanceTimersByTimeAsync(600);
    });
    const frozen = twinStore.getSnapshot().state;
    expect(sink.rendered[sink.rendered.length - 1]).toBe(frozen);

    // setSatelliteState() while paused routes to twinStore.overrideState(), which
    // commits a new `state` WITHOUT moving playbackIndex — exactly the pair the
    // old `replay:${playbackIndex}:${timeSec}` signature could not distinguish.
    const overridden: SatelliteState = { ...frozen, altitudeKm: 999.5 };
    await act(async () => {
      twinStore.overrideState(overridden);
      await vi.advanceTimersByTimeAsync(600);
    });

    expect(twinStore.getSnapshot().state).toBe(overridden);
    const last = sink.rendered[sink.rendered.length - 1];
    expect(last).toBe(overridden);
    expect(last.altitudeKm).toBe(999.5);
  });
});

describe('K2-11 — the captured store singletons never change identity', () => {
  it('scenario load, spacecraft reset, pause/seek and ticker restart keep one ringBuffer and one twin handle, and the hook refs track them', async () => {
    const ringBufferAtInit = twinStore.ringBuffer;
    const twinAtInit = twinStore.twin;

    await mountQuiesced();
    expect(sink.ringBuffer).toBe(ringBufferAtInit);
    expect(sink.twin).toBe(twinAtInit);

    // Every path that looks like "the twin got rebuilt": each mutates in place.
    await act(async () => {
      const model = twinStore.getSnapshot().state.spacecraftModel;
      twinStore.handleSelectScenario(SCENARIO_LIBRARY[0]);
      twinStore.handleSelectSpacecraft(model);
      twinStore.setIsLive(false);
      twinStore.handleSeek(0);
      twinStore.setIsLive(true);
      twinStore.startTicker();
      await vi.advanceTimersByTimeAsync(600);
      twinStore.stopTicker();
      await vi.advanceTimersByTimeAsync(50);
    });

    expect(twinStore.ringBuffer).toBe(ringBufferAtInit);
    expect(twinStore.twin).toBe(twinAtInit);
    // The exporter reads the same instance the store is still writing to.
    expect(sink.ringBuffer).toBe(twinStore.ringBuffer);
    expect(sink.twin).toBe(twinStore.twin);
    expect(typeof ringBufferAtInit.push).toBe('function');
    expect(typeof twinAtInit.injectFault).toBe('function');

    // A store that re-inits its ring buffer would show up as a stale count here:
    // clear() empties the SAME object rather than replacing it.
    const beforeClear = ringBufferAtInit.getCount();
    ringBufferAtInit.clear();
    expect(twinStore.ringBuffer).toBe(ringBufferAtInit);
    expect(twinStore.ringBuffer.getCount()).toBe(0);
    expect(beforeClear).toBeGreaterThanOrEqual(0);
  });
});

/**
 * W-layhooks (layout+hooks audit, ITEM 2a — identity stability).
 *
 * The four compatibility setters (setSatelliteState / setAlarms / setScenarioList
 * / setTelemetryHistory) were fresh inline arrow closures on every render. App —
 * the hook's sole consumer — destructures them but never feeds them into a dep
 * array, so the churn was latent; it did not cause a re-render loop. What it DID
 * cost is exactly what the audit flags: a setter whose identity moves every
 * render defeats React.memo for any consumer that captures it, and is the shape
 * that invites a `useEffect(..., [setX])` loop the moment a future consumer
 * depends on it. The fix pins all four in a `useCallback` (empty deps — each
 * closes over the `twinStore` singleton only), and this suite is the deterministic
 * repro: with the pre-fix inline closures the identity assertion below goes RED.
 */
describe('W-layhooks — the compatibility setters keep one identity across re-renders', () => {
  function IdentityProbe(_props: { tick: number }) {
    const out = useSatelliteState();
    // Render-phase capture: the subject of this suite IS "what identity did React
    // hand out on render N", so these reads are the measurement, not a side
    // effect. Nothing renders from identitySink.
    // oxlint-disable-next-line react/immutability
    identitySink.out.push(out as unknown as Record<string, unknown>);
    return null;
  }

  const SETTERS = ['setSatelliteState', 'setAlarms', 'setScenarioList', 'setTelemetryHistory'] as const;

  beforeEach(() => {
    identitySink.out = [];
  });

  it('a no-change re-render keeps the SAME identity for every compatibility setter', async () => {
    // A prop that CHANGES is what forces React to commit another render of the
    // probe: a bare `rerender(<IdentityProbe />)` with an identical element
    // bails out before the hook ever runs, which would make an identity
    // assertion vacuous (it would compare a component against itself).
    const { rerender } = render(<IdentityProbe tick={0} />);
    await act(async () => {
      twinStore.disarmStartupFault();
      twinStore.stopTicker();
    });
    const first = identitySink.out[0]!;

    rerender(<IdentityProbe tick={1} />);
    expect(identitySink.out.length, 'the probe did not commit a second render').toBe(2);
    // No store change between the two renders: the slice hooks are frozen and
    // the live store is quiesced, so the ONLY thing that moved is the probe.

    const last = identitySink.out[1]!;
    for (const key of SETTERS) {
      expect(
        last[key],
        `${key} minted a fresh closure on a no-change re-render — defeats memoised consumers`,
      ).toBe(first[key]);
    }
  });

  it('the stable setters still WRITE THROUGH to the store (pinning identity did not freeze the path)', async () => {
    // The inverse failure: a "fix" that returns a cached no-op, or that captures a
    // stale store handle, would pass the identity test above while silently
    // breaking the replay escape hatch. Set the state through the hook's own
    // setter and prove the override reaches the live slice.
    const { unmount } = render(<IdentityProbe tick={0} />);
    await act(async () => {
      twinStore.disarmStartupFault();
      twinStore.stopTicker();
    });

    const out = identitySink.out[identitySink.out.length - 1]!;
    const setSatelliteState = out.setSatelliteState as (updater: unknown) => void;
    const setAlarms = out.setAlarms as (next: unknown) => void;

    await act(async () => {
      setSatelliteState({ ...twinStore.getSnapshot().state, altitudeKm: 4242.5 });
      setAlarms([]);
      await vi.advanceTimersByTimeAsync(600);
    });

    expect(twinStore.getSnapshot().state.altitudeKm, 'setSatelliteState did not write through').toBe(4242.5);
    expect(twinStore.getSnapshot().alarms, 'setAlarms did not write through').toEqual([]);
    // The published state reached the hook's output — the stable identity is the
    // hook's current view, not a frozen first-render snapshot.
    const rendered = identitySink.out[identitySink.out.length - 1]!;
    expect((rendered.satelliteState as { altitudeKm: number }).altitudeKm).toBe(4242.5);
    unmount();
  });
});
