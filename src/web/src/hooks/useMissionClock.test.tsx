/**
 * W59 — `useMissionClock`, the React slice over the 1 Hz mission-clock
 * singleton. This hook was at 0% coverage: every display string an operator
 * reads off the launch clock (MissionHeader hero, ConsoleLayout, VideoWall,
 * LaunchSequencer, MissionTimeline, VoiceLoop — all render
 * `clock.tMinusDisplay ?? clock.metDisplay`) went through here unexercised.
 *
 * WHAT IS REAL: the hook under test is the genuine `useMissionClock` and the
 * clock is the genuine `state/missionClock` singleton. Nothing is mocked —
 * unlike useTrendRecorder.test.tsx, this hook has no dynamic import to seam.
 * That makes these the real integration tests for the hook's ONE non-trivial
 * decision, which is the memoisation key:
 *
 *   `useMemo(() => ({...snap, metDisplay, tMinusDisplay, tetDisplay,
 *   formatters}), [snap])`
 *
 * The view is recomputed only when the SNAPSHOT IDENTITY changes, so the two
 * properties that make this hook correct are both properties of `snap`, and
 * this suite pins each direction:
 *
 *   - A real publish REPLACES the snapshot object, so a changed second reaches
 *     the screen. Had the store mutated one snapshot in place, the memo would
 *     never recompute and the clock would FREEZE — a stale gauge an operator
 *     acts on. Pinned below.
 *   - A driver tick that changes NOTHING derived keeps the same snapshot (the
 *     store's `sameTick` gate short-circuits the publish), so consumers do not
 *     re-render once a second for a clock that has not moved. Pinned below.
 *
 * TIMERS (W59): `setInterval`/`clearInterval`/`Date` are faked together and the
 * system clock is PINNED to a fixed instant, because the store derives every
 * value from `Date.now()`. Two traps this suite had to be written around, both
 * worth recording because either one produces a confident wrong answer:
 *
 *   1. This repo does NOT configure `fakeTimers` globally, and a bare
 *      `vi.useFakeTimers()` does not fake `Date`. The first draft armed a
 *      countdown from a hard-coded epoch-ms constant while the REAL clock ran,
 *      and the store correctly reported `tMinusSeconds: null` — the "planned"
 *      liftoff was decades in the past, so MET read post-liftoff and the
 *      countdown legitimately suppressed itself. The suite went red on
 *      behaviour that was right.
 *   2. Pinning `Date` requires `Date` to be named in `toFake`. Listing only
 *      the interval APIs leaves the clock real, which re-creates trap 1 in a
 *      subtler form: a second later the same assertions fail or pass for
 *      reasons that have nothing to do with the hook.
 *
 * With the clock pinned, every second below is exact — no regex tolerances,
 * no races — which is what lets these assertions be about the HOOK (does a
 * publish reach the screen, does a no-op stay silent) rather than about how
 * fast the machine happens to be.
 *
 * House style: plain assertions, no jest-dom matchers.
 */
import { StrictMode } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useMissionClock, type MissionClockView } from './useMissionClock';
import { missionClock } from '../state/missionClock';

/** Everything the probe saw, so we can assert on render counts and values. */
const sink = vi.hoisted(() => ({
  renders: 0,
  views: [] as MissionClockView[],
}));

function Probe() {
  const view = useMissionClock();
  // W59: render-phase push into a module-local measurement buffer. The
  // subject of this suite is precisely "what did React commit on render N",
  // so moving these into an effect would discard the very renders being
  // counted. Nothing renders from `sink`; it is a test-local instrument, and
  // the refs below are READ, never written.
  // oxlint-disable-next-line react/immutability
  sink.renders += 1;
  // oxlint-disable-next-line react/immutability
  sink.views.push(view);
  return null;
}

const last = (): MissionClockView => sink.views[sink.views.length - 1]!;

/** Pinned "now" — a fixed instant so every armed deadline is exact. */
const T0 = Date.parse('2026-01-01T00:00:00.000Z');

/** Arm a countdown `seconds` before liftoff, with the epoch `ageS` seconds ago. */
function armCountdown(seconds: number, ageS = 0): void {
  const now = Date.now();
  missionClock.startMission(now - ageS * 1000);
  missionClock.startCountdown(seconds, now + seconds * 1000);
}

beforeEach(() => {
  sink.renders = 0;
  sink.views = [];
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(T0);
  missionClock.reset();
});

afterEach(() => {
  cleanup();
  // The store's driver interval and listeners outlive the fake clock otherwise,
  // and a leaked 1 Hz timer fails a LATER suite with "timer was never cleared".
  vi.useRealTimers();
  missionClock.reset();
});

describe('useMissionClock — the derived display strings', () => {
  it('renders a cold clock as a zeroed readout, not a blank one', () => {
    render(<Probe />);
    // COLD = nothing armed. TET reads 000:00:00, MET is zeroed, and the
    // countdown is null so every consumer falls back to the MET display.
    expect(last().tetDisplay).toBe('000:00:00');
    expect(last().metDisplay).toBe('T+000:00:00');
    expect(last().tMinusDisplay).toBeNull();
    // A cold clock has a PUBLISHED phase (the driver derives one on its first
    // tick), but no liftoff reference — which is what makes tMinusDisplay null.
    expect(last().liftoffReached).toBe(false);
    expect(last().tMinusSeconds).toBeNull();
  });

  it('formats an armed countdown as T-MM:SS', () => {
    armCountdown(600, 30); // T-10:00 with 30 s of epoch history
    render(<Probe />);
    // The clock is pinned, so these are exact rather than racy.
    expect(last().tMinusDisplay).toBe('T-10:00');
    expect(last().liftoffReached).toBe(false);
    expect(last().tMinusSeconds).toBe(600);
    // MET is zeroed before liftoff, not negative — the display clamps.
    expect(last().metDisplay).toBe('T+000:00:00');
    expect(last().metSeconds).toBe(0);
    // TET counts from the epoch, which is 30 s ago.
    expect(last().tetSeconds).toBe(30);
    expect(last().tetDisplay).toBe('000:00:30');
  });

  it('pads the T- minutes to two digits but lets a long hold widen them', () => {
    // formatTminus documents "TOTAL minutes (may exceed 59 on long holds)".
    // A `% 60` implementation would read T-90:00 as "T-30:00" — the countdown
    // would jump BACKWARDS for any hold longer than an hour.
    armCountdown(90 * 60); // 90 minutes
    render(<Probe />);
    expect(last().tMinusDisplay).toBe('T-90:00');
    expect(last().tMinusSeconds).toBe(5400);
  });

  it('runs the countdown DOWN on driver ticks (a frozen T- is a dead clock)', () => {
    armCountdown(600);
    render(<Probe />);
    expect(last().tMinusDisplay).toBe('T-10:00');
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(last().tMinusDisplay).toBe('T-09:30');
  });

  it('swaps tMinusDisplay to null once liftoff is reached (MET takes over)', () => {
    armCountdown(600);
    missionClock.markLiftoff();
    render(<Probe />);
    expect(last().liftoffReached).toBe(true);
    // The whole point of the nullable field: consumers render
    // `tMinusDisplay ?? metDisplay`, so a post-liftoff clock must NOT show a
    // stale T- string beside a running MET.
    expect(last().tMinusDisplay).toBeNull();
    expect(last().metSeconds).toBeGreaterThanOrEqual(0);
    expect(last().metDisplay).toMatch(/^T\+\d{3}:\d{2}:\d{2}$/);
  });

  it('exposes the raw formatters, and they agree with the display fields', () => {
    render(<Probe />);
    const { formatters } = last();
    expect(formatters.met).toBeTypeOf('function');
    expect(formatters.tminus).toBeTypeOf('function');
    expect(formatters.clockHms).toBeTypeOf('function');
    // The formatters are handed out for AD-HOC values (timeline event stamps).
    // They must be the SAME functions the display fields used, or one surface
    // can format a stamp differently from the hero readout beside it.
    expect(formatters.met(3661)).toBe('T+001:01:01');
    expect(formatters.tminus(90)).toBe('T-01:30');
    expect(formatters.clockHms(3661)).toBe('001:01:01');
  });

  it('clamps hostile seconds in the formatters (never "T+NaN:NaN")', () => {
    // The store rejects non-finite references at its action boundary, but the
    // formatters are exported for ad-hoc callers (timeline stamps), and a NaN
    // string on the hero readout is exactly the stale-gauge failure.
    render(<Probe />);
    const { formatters } = last();
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -5]) {
      expect(formatters.met(bad), `met(${bad})`).toMatch(/^T\+\d{3}:\d{2}:\d{2}$/);
      expect(formatters.tminus(bad), `tminus(${bad})`).toMatch(/^T-\d{2}:\d{2}$/);
      expect(formatters.clockHms(bad), `clockHms(${bad})`).toMatch(/^\d{3}:\d{2}:\d{2}$/);
    }
    // Specifically: a negative MET clamps to zero, it does not read "T--1:...".
    expect(formatters.met(-5)).toBe('T+000:00:00');
  });
});

describe('useMissionClock — the memoisation key is the snapshot identity', () => {
  it('the view object is referentially STABLE across a re-render with no publish', () => {
    const { rerender } = render(<Probe />);
    const before = last();
    // A parent re-render that produces no store change must not mint a new
    // view object, or every React.memo downstream of the clock is defeated.
    rerender(<Probe />);
    expect(sink.renders, 'the probe did not re-render — test is not measuring anything').toBe(2);
    expect(last(), 'a no-publish re-render minted a fresh view object').toBe(before);
  });

  it('a real publish REPLACES the view object (otherwise the clock freezes)', () => {
    const { rerender } = render(<Probe />);
    const before = last();
    act(() => {
      missionClock.startMission(T0 - 42_000); // epoch 42 s ago → TET 42
    });
    rerender(<Probe />);
    expect(last(), 'a publish did not recompute the memoised view').not.toBe(before);
    // And the recomputed view carries the PUBLISHED value, not the stale one.
    expect(last().tetSeconds).toBe(42);
    expect(last().tetDisplay).toBe('000:00:42');
  });

  it('does not re-render on a driver tick that changed nothing derived', () => {
    // COLD clock: `epochMs` is null so tetSeconds is 0 and stays 0, and no
    // other field moves. The store's sameTick gate therefore short-circuits
    // every publish, and the hook must not wake its subscribers once a second
    // for a clock that has not moved. A hook that ignored this would re-render
    // every mission-clock consumer forever on an idle console.
    render(<Probe />);
    const rendersAfterMount = sink.renders;
    act(() => {
      vi.advanceTimersByTime(5_100); // five driver ticks, all no-ops
    });
    expect(
      sink.renders,
      'a cold clock must not re-render its subscribers every second',
    ).toBe(rendersAfterMount);
    expect(last().tetDisplay).toBe('000:00:00');
  });

  it('DOES re-render on a tick that moved the clock (the guard is not a deadlock)', () => {
    // The mirror of the test above — if the no-op gate were too aggressive the
    // operator would watch a frozen launch clock and never see liftoff.
    armCountdown(600);
    render(<Probe />);
    const rendersAfterMount = sink.renders;
    act(() => {
      vi.advanceTimersByTime(1_100);
    });
    expect(sink.renders, 'a moving clock must reach the screen').toBeGreaterThan(rendersAfterMount);
  });

  it('a HELD clock keeps MET and T- frozen while TET stays live', () => {
    // W59 — measured, not assumed. A hold parks the MET/T- reference, but TET
    // is plain wall time since the epoch and the store's `sameTick` gate
    // INCLUDES it, so a held clock still publishes once a second and the hook
    // still re-renders. That is correct, not a leak: the TET readout is on
    // screen and is genuinely moving. The bug this guards is the OTHER one —
    // a hook that let the moving TET drag the FROZEN half of the readout with
    // it, so the countdown an operator is holding on would drift.
    armCountdown(600);
    missionClock.hold();
    render(<Probe />);
    const heldMet = last().metSeconds;
    const heldTMinus = last().tMinusSeconds;
    const heldTet = last().tetSeconds;
    expect(heldTMinus).toBe(600);
    act(() => {
      vi.advanceTimersByTime(5_100); // five driver ticks
    });
    expect(last().metSeconds, 'MET advanced during a hold').toBe(heldMet);
    expect(last().tMinusSeconds, 'T- advanced during a hold').toBe(heldTMinus);
    expect(last().tMinusDisplay, 'the countdown string drifted during a hold').toBe('T-10:00');
    expect(last().phase).toBe('HELD');
    // TET really did move, and the hook really did re-render for it.
    expect(last().tetSeconds).toBeGreaterThan(heldTet);
    expect(sink.renders).toBeGreaterThan(1);
  });

  it('a HELD clock freezes MET and T- (TET keeps running — that is the contract)', () => {
    // This clock starts COLD, where tetSeconds is 0 and stays 0, so a held
    // cold clock genuinely has nothing to publish: the store's sameTick gate
    // short-circuits and the hook's subscribers stay asleep. The sharp form of
    // the gate. (An ARMED held clock still publishes — on TET, which is real
    // wall time; that case is pinned in the test above.)
    missionClock.hold();
    render(<Probe />);
    expect(last().phase).toBe('HELD');
    const rendersAfterMount = sink.renders;
    act(() => {
      vi.advanceTimersByTime(5_100); // five driver ticks, all no-ops
    });
    expect(
      sink.renders,
      'a held cold clock must not re-render its subscribers every second',
    ).toBe(rendersAfterMount);
    expect(last().metSeconds).toBe(0);
    expect(last().tetSeconds).toBe(0);
  });
});

describe('useMissionClock — subscription lifecycle', () => {
  it('starts the driver on mount and stops it on unmount (no leaked 1 Hz timer)', () => {
    const setSpy = vi.spyOn(globalThis, 'setInterval');
    const clearSpy = vi.spyOn(globalThis, 'clearInterval');
    const { unmount } = render(<Probe />);
    expect(setSpy, 'the store driver interval was never started').toHaveBeenCalled();
    const startedWhileMounted = setSpy.mock.calls.length;
    unmount();
    expect(clearSpy, 'the store driver interval was never cleared on unmount').toHaveBeenCalled();
    expect(clearSpy.mock.calls.length).toBe(startedWhileMounted);
    setSpy.mockRestore();
    clearSpy.mockRestore();
  });

  it('survives StrictMode double-mount with no interval outliving the tree', () => {
    // StrictMode mounts, unmounts and remounts. The store ref-counts its
    // driver against the listener set, so the last unmount must clear exactly
    // as many intervals as the mounts started — a leaked one shows up as a
    // later suite's "timer was never cleared".
    const setSpy = vi.spyOn(globalThis, 'setInterval');
    const clearSpy = vi.spyOn(globalThis, 'clearInterval');
    const { unmount } = render(
      <StrictMode>
        <Probe />
      </StrictMode>,
    );
    unmount();
    expect(setSpy.mock.calls.length, 'StrictMode mounted but started no driver').toBeGreaterThan(0);
    expect(clearSpy.mock.calls.length).toBe(setSpy.mock.calls.length);
    setSpy.mockRestore();
    clearSpy.mockRestore();
  });

  it('two mounted consumers share ONE driver interval (ref-counted, not per-hook)', () => {
    // Both hooks subscribed would be the naive per-component `setInterval`
    // implementation, which multiplies the 1 Hz wakeups by the number of
    // mounted clock consumers (eight of them in the real console).
    const setSpy = vi.spyOn(globalThis, 'setInterval');
    render(
      <>
        <Probe />
        <Probe />
      </>,
    );
    expect(setSpy, 'each hook built its own interval instead of sharing the store').toHaveBeenCalledTimes(1);
    setSpy.mockRestore();
  });
});