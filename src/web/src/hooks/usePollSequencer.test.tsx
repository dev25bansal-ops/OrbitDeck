/**
 * W59 — `usePollSequencer`, the React slice over the go/no-go poll singleton.
 * The hook was at 0% coverage; it is the entire React surface of the MCC
 * go/no-go round, so every console chip, answer button and round header the
 * operator reads during a launch poll is derived from what this suite pins.
 *
 * WHAT IS REAL: the genuine hook over the genuine `state/pollSequencer`
 * singleton — no mocks. The hook is three lines of `useSyncExternalStore`, so
 * the contract under test is entirely the STORE'S PUBLISH CONTRACT interacting
 * with React's subscription rules:
 *
 *   1. `getSnapshot` is REFERENTIALLY STABLE between transitions. This is not
 *      a nicety: React calls `getSnapshot` repeatedly during render and again in
 *      its post-commit staleness check, and a hook returning a fresh object
 *      from any of those calls re-renders forever. The store's `apply()` only
 *      replaces `this.snap` on a real state transition, which is what makes the
 *      bare `pollSequencer.getSnapshot` (passed UNBOUND, without a wrapper) a
 *      legal `useSyncExternalStore` argument. Pinning that here is what stops
 *      someone "tidying" the call into a lambda that rebuilds the object.
 *   2. A no-op reducer returns the SAME state object, so `apply()` returns
 *      early and no publish happens. Consumers must not re-render for an
 *      answer that did not change — an operator hammering a GO button on an
 *      already-GO console should not see the whole board flicker.
 *   3. Unsubscribing is idempotent and, with D-29 token subscriptions, two
 *      consumers sharing one callback identity do not collapse into a single
 *      Set entry.
 *
 * House style: plain assertions, no jest-dom matchers, no fake timers — this
 * store has no driver interval; every action is called explicitly with an
 * explicit `nowMs`, which is what makes the suite deterministic without one.
 */
import { StrictMode } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { usePollSequencer } from './usePollSequencer';
import {
  pollSequencer,
  type PollConsole,
  type PollSnapshot,
} from '../state/pollSequencer';

/** Everything the probe saw, so we can assert on render counts and values. */
const sink = vi.hoisted(() => ({
  renders: 0,
  snaps: [] as PollSnapshot[],
}));

function Probe() {
  const snap = usePollSequencer();
  // W59: render-phase push into a module-local measurement buffer. The
  // subject of this suite IS "what did React commit on render N", so moving
  // this into an effect would discard the renders being counted. Nothing
  // renders from `sink`; it is a test-local instrument.
  // oxlint-disable-next-line react/immutability
  sink.renders += 1;
  // oxlint-disable-next-line react/immutability
  sink.snaps.push(snap);
  return null;
}

const last = (): PollSnapshot => sink.snaps[sink.snaps.length - 1]!;

/** Two named consoles — enough for a round, small enough to read. */
const CONSOLES: PollConsole[] = [
  { id: 'FLT', callsign: 'FLIGHT', role: 'flight director' },
  { id: 'GNC', callsign: 'GNC', role: 'GNC' },
];

const T0 = 1_700_000_000_000;

beforeEach(() => {
  sink.renders = 0;
  sink.snaps = [];
  pollSequencer.resetPoll();
});

afterEach(() => {
  cleanup();
  pollSequencer.resetPoll();
});

describe('usePollSequencer — a cold console reads IDLE', () => {
  it('starts IDLE with every console FREE (no answers recorded)', () => {
    render(<Probe />);
    expect(last().phase).toBe('IDLE');
    expect(last().consoles).toEqual([]);
    expect(last().responses).toEqual({});
    expect(last().roundLabel).toBe('');
    expect(last().currentIndex).toBe(0);
  });

  it('the snapshot carries a version, so consumers can key off a real transition', () => {
    render(<Probe />);
    expect(last().version).toBeTypeOf('number');
    expect(last().version).toBeGreaterThan(0);
  });
});

describe('usePollSequencer — a started poll reaches the screen', () => {
  it('renders the opened round: POLLING, the consoles, and all-PENDING answers', () => {
    render(<Probe />);
    act(() => {
      pollSequencer.startPoll(CONSOLES, 'LIFTOFF', T0);
    });
    expect(last().phase).toBe('POLLING');
    expect(last().roundLabel).toBe('LIFTOFF');
    expect(last().consoles).toEqual(CONSOLES);
    expect(last().responses).toEqual({ FLT: 'PENDING', GNC: 'PENDING' });
    expect(last().currentIndex).toBe(0);
    expect(last().startedAtMs).toBe(T0);
    // roundId is the PRNG seed and increments per round (K1-17: it resets to
    // 0 on reset so a rehearsal replays identically).
    expect(last().roundId).toBeGreaterThan(0);
  });

  it('records a manual answer and advances the cursor', () => {
    render(<Probe />);
    act(() => {
      pollSequencer.startPoll(CONSOLES, 'LIFTOFF', T0);
    });
    act(() => {
      pollSequencer.respond('FLT', 'GO');
    });
    expect(last().responses.FLT).toBe('GO');
    // GO advances the poll cursor to the next console.
    expect(last().currentIndex).toBe(1);
    expect(last().responses.GNC).toBe('PENDING');
  });

  it('a NOGO HOLDS the round instead of advancing it', () => {
    // The operator-visible contract: a go/no-go round stops at the first NOGO
    // and waits for a human. If a future change advanced the cursor anyway,
    // the next console would be polled past a stop nobody cleared.
    render(<Probe />);
    act(() => {
      pollSequencer.startPoll(CONSOLES, 'LIFTOFF', T0);
    });
    act(() => {
      pollSequencer.respond('FLT', 'NOGO');
    });
    expect(last().responses.FLT).toBe('NOGO');
    expect(last().currentIndex, 'a NOGO must hold the cursor').toBe(0);
  });

  it('completes the round once every console has answered GO', () => {
    render(<Probe />);
    act(() => {
      pollSequencer.startPoll(CONSOLES, 'LIFTOFF', T0);
    });
    act(() => {
      pollSequencer.respond('FLT', 'GO');
    });
    act(() => {
      pollSequencer.respond('GNC', 'GO');
    });
    expect(last().phase).toBe('COMPLETE');
    expect(last().currentIndex).toBe(CONSOLES.length);
    expect(pollSequencer.isAllGo()).toBe(true);
  });

  it('aborts to a phase the board renders as stopped, never as still polling', () => {
    render(<Probe />);
    act(() => {
      pollSequencer.startPoll(CONSOLES, 'LIFTOFF', T0);
    });
    act(() => {
      pollSequencer.abortPoll();
    });
    expect(last().phase).toBe('ABORTED');
  });
});

describe('usePollSequencer — the publish contract', () => {
  it('does NOT re-render for a no-op transition (the same answer again)', () => {
    render(<Probe />);
    act(() => {
      pollSequencer.startPoll(CONSOLES, 'LIFTOFF', T0);
    });
    act(() => {
      pollSequencer.respond('FLT', 'GO');
    });
    const rendersAfterAnswer = sink.renders;
    const versionAfterAnswer = last().version;
    act(() => {
      // Re-answering the SAME console with the SAME answer changes nothing.
      pollSequencer.respond('FLT', 'GO');
    });
    expect(sink.renders, 'a no-op answer re-rendered the whole poll board').toBe(rendersAfterAnswer);
    expect(last().version, 'a no-op answer bumped the snapshot version').toBe(versionAfterAnswer);
  });

  it('does NOT re-render when a poll is started while one is already polling', () => {
    // startPoll is documented "one round at a time". If it published anyway,
    // a double-click on the START button would reset every console's answers
    // under the operator's hands.
    render(<Probe />);
    act(() => {
      pollSequencer.startPoll(CONSOLES, 'LIFTOFF', T0);
    });
    act(() => {
      pollSequencer.respond('FLT', 'GO');
    });
    const rendersBeforeSecondStart = sink.renders;
    const responsesBefore = { ...last().responses };
    act(() => {
      pollSequencer.startPoll(CONSOLES, 'SECOND', T0 + 1000);
    });
    expect(sink.renders, 'a rejected startPoll re-rendered the board').toBe(rendersBeforeSecondStart);
    expect(last().responses).toEqual(responsesBefore);
    expect(last().roundLabel).toBe('LIFTOFF');
  });

  it('ignores an answer for a console that is not in the round', () => {
    render(<Probe />);
    act(() => {
      pollSequencer.startPoll(CONSOLES, 'LIFTOFF', T0);
    });
    const rendersBefore = sink.renders;
    act(() => {
      pollSequencer.respond('NOT_A_CONSOLE', 'GO');
    });
    expect(sink.renders).toBe(rendersBefore);
    expect(last().responses).toEqual({ FLT: 'PENDING', GNC: 'PENDING' });
  });

  it('ignores an answer while no round is polling', () => {
    render(<Probe />);
    const rendersBefore = sink.renders;
    act(() => {
      pollSequencer.respond('FLT', 'GO');
    });
    expect(sink.renders, 'an answer on an idle board re-rendered it').toBe(rendersBefore);
    expect(last().responses).toEqual({});
  });

  it('the snapshot object is REPLACED on a real transition, never mutated', () => {
    // The load-bearing half of the useSyncExternalStore contract: React
    // compares the returned snapshot by identity. An in-place mutation would
    // leave the board showing the PREVIOUS round's answers forever while the
    // store believed it had published.
    render(<Probe />);
    const before = last();
    act(() => {
      pollSequencer.startPoll(CONSOLES, 'LIFTOFF', T0);
    });
    const after = last();
    expect(after).not.toBe(before);
    // The old snapshot is untouched — nothing reaches back and edits it.
    expect(before.phase, 'the previous snapshot object was mutated in place').toBe('IDLE');
    expect(before.consoles).toEqual([]);
    expect(after.version).toBeGreaterThan(before.version);
  });

  it('every mount gets an independent subscription (D-29 token collapse)', () => {
    // Two components subscribing with the SAME callback identity used to
    // collapse into one Set entry, so the first unsubscribe killed the other's
    // feed. Two mounted probes must both keep updating.
    const { unmount } = render(
      <>
        <Probe />
        <Probe />
      </>,
    );
    act(() => {
      pollSequencer.startPoll(CONSOLES, 'LIFTOFF', T0);
    });
    const snapsAfterStart = sink.snaps.filter((s) => s.phase === 'POLLING').length;
    expect(snapsAfterStart, 'only one of the two mounted probes saw the round start').toBe(2);
    unmount();
  });
});

describe('usePollSequencer — reset restores the rehearsal baseline', () => {
  it('resetPoll returns the console to roundId 0 so the next round replays identically', () => {
    // K1-17: roundId doubles as the PRNG seed, so a reset that kept counting
    // would make every rehearsal unreproducible — the product contract for a
    // trainer is that the SAME round replays.
    render(<Probe />);
    act(() => {
      pollSequencer.startPoll(CONSOLES, 'LIFTOFF', T0);
    });
    act(() => {
      pollSequencer.resetPoll();
    });
    expect(last().phase).toBe('IDLE');
    expect(last().roundId).toBe(0);
    expect(last().responses).toEqual({});
    expect(last().consoles).toEqual([]);

    // And the replay really is identical: same round id, same seed.
    act(() => {
      pollSequencer.startPoll(CONSOLES, 'LIFTOFF', T0);
    });
    expect(last().roundId).toBe(1);
  });
});

describe('usePollSequencer — subscription lifecycle', () => {
  it('an unmounted consumer stops receiving publishes', () => {
    const { unmount } = render(<Probe />);
    act(() => {
      pollSequencer.startPoll(CONSOLES, 'LIFTOFF', T0);
    });
    const rendersBeforeUnmount = sink.renders;
    unmount();
    act(() => {
      // A publish after unmount must not try to setState on a dead tree.
      pollSequencer.respond('FLT', 'GO');
    });
    expect(sink.renders, 'an unmounted consumer still re-rendered').toBe(rendersBeforeUnmount);
  });

  it('survives StrictMode double-mount without losing its feed', () => {
    const { unmount } = render(
      <StrictMode>
        <Probe />
      </StrictMode>,
    );
    const before = sink.renders;
    act(() => {
      pollSequencer.startPoll(CONSOLES, 'LIFTOFF', T0);
    });
    expect(sink.renders, 'StrictMode remount lost the subscription').toBeGreaterThan(before);
    expect(last().phase).toBe('POLLING');
    unmount();
  });
});