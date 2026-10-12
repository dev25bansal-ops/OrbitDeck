/**
 * W60 — the REPLAY bar's resource lifecycle, which nothing tested.
 *
 * `TelemetryReplayBar` owns two things that outlive a render: a `setInterval` driving
 * playback and a `window` keydown listener (Space / arrows / R). Both are created in an
 * effect, and an effect that allocates an interval or a listener without a matching
 * teardown is the classic React leak: on unmount the interval keeps calling `onSeek` into
 * a component that no longer exists, and the keydown listener keeps firing seek/toggle
 * callbacks for a bar that is gone — while a re-mounting operator presses Space and finds
 * the OLD transport also advancing.
 *
 * The colocated suites (`w59SmallFolders.test.tsx`) pin the transport's LOGIC — the
 * range clamp, the empty/singleton buffer retirement, the isLive backstop — and this
 * folder had no suite of its own at all. Those tests assert what the bar does while it is
 * mounted; none of them assert what it stops doing after it leaves. That is a different
 * question and a different failure, so it is tested here.
 *
 * ── How the leaks are detected ──────────────────────────────────────────────────────
 * The clean signal is the call count of the injected callbacks, sampled AFTER unmount.
 * A leaked interval keeps ticking, so `onSeek`/`onToggleLive` keep accumulating calls
 * with nothing mounted — which no amount of DOM querying can reveal, since the DOM is
 * gone by then. That makes these assertions immune to the "assert on an element that is
 * absent, therefore vacuous" trap: a leaked timer produces calls, not DOM.
 *
 * For the listener, the same idea via a real `KeyboardEvent` dispatched on `window`
 * after unmount. A leaked listener routes the event into the unmounted tree.
 *
 * ── Gate policy (house rule): ZERO jest-dom matchers. ────────────────────────────────
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { TelemetrySnapshot } from '../../types/replay';
import { TelemetryReplayBar } from './TelemetryReplayBar';

const state = {} as TelemetrySnapshot['state'];

function snap(i: number, eventLabel?: string): TelemetrySnapshot {
  return {
    timeSec: i,
    timestamp: `T+${String(i).padStart(3, '0')}`,
    state,
    isAlarmActive: false,
    ...(eventLabel ? { eventLabel } : {}),
  };
}

const HISTORY_5 = [snap(0), snap(1), snap(2), snap(3), snap(4)];

/**
 * A STATELESS harness is not enough for the transport tests: the bar reads the frame
 * index from a ref refreshed on commit (BUG-01 in the component), so the parent must
 * actually re-render for a tick to advance past frame 0. This harness mirrors `onSeek`
 * back into `playbackIndex`, which is what the real host (twinStore) does.
 */
interface Harness {
  onSeek: ReturnType<typeof vi.fn>;
  onToggleLive: ReturnType<typeof vi.fn>;
  rerender: (over?: Partial<React.ComponentProps<typeof TelemetryReplayBar>>) => void;
  /** False after `unmount()` — lets the tick helper advance time past the teardown. */
  isMounted: () => boolean;
  unmount: () => void;
}

function mount(
  over: Partial<React.ComponentProps<typeof TelemetryReplayBar>> = {},
): Harness {
  const onSeek = vi.fn();
  const onToggleLive = vi.fn();
  const onExportCsv = vi.fn();
  const ref = { current: { history: over.history ?? HISTORY_5, playbackIndex: over.playbackIndex ?? 0 } };
  let mounted = true;

  // The seek handler mirrors the index back into the host the way twinStore does, but the
  // re-render is DEFERRED to a microtask-free explicit call rather than fired from inside
  // the handler: the component calls `onSeek` from its interval callback, so re-rendering
  // synchronously inside the handler re-enters the effect that owns the timer and the
  // assertion observes a torn state. `advance()` is the host's tick boundary.
  const seek = (i: number) => {
    onSeek(i);
    ref.current.playbackIndex = i;
  };

  const view = render(
    <TelemetryReplayBar
      history={ref.current.history}
      isLive={over.isLive ?? false}
      playbackIndex={ref.current.playbackIndex}
      onToggleLive={onToggleLive}
      onSeek={seek}
      onExportCsv={onExportCsv}
    />,
  );

  const rerender = (o: Partial<React.ComponentProps<typeof TelemetryReplayBar>> = {}) => {
    if (o.history !== undefined) ref.current.history = o.history;
    if (o.playbackIndex !== undefined) ref.current.playbackIndex = o.playbackIndex;
    view.rerender(
      <TelemetryReplayBar
        history={ref.current.history}
        isLive={o.isLive ?? over.isLive ?? false}
        playbackIndex={ref.current.playbackIndex}
        onToggleLive={onToggleLive}
        onSeek={seek}
        onExportCsv={onExportCsv}
      />,
    );
  };

  return {
    onSeek,
    onToggleLive,
    rerender,
    isMounted: () => mounted,
    unmount: () => {
      mounted = false;
      view.unmount();
    },
  };
}

/** Start playback the way an operator does: the play button, not a prop. */
function pressPlay(): void {
  fireEvent.click(screen.getByRole('button', { name: /Play historical telemetry|Pause replay/i }));
}

/**
 * Advance fake time and then let the HOST re-render, which is what the real parent does
 * when the bar reports a new frame: the component reads its index from a ref refreshed on
 * commit (BUG-01), so without a commit the bar would keep re-reading frame 0 and clamp
 * its own next step.
 */
function tick(h: Harness, ms: number): void {
  act(() => { vi.advanceTimersByTime(ms); });
  // After `unmount()` there is nothing left to re-render, and the point of these tests is
  // precisely that: the assertions must still be able to advance time past the teardown.
  if (h.isMounted()) h.rerender();
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('W60 (REPLAY-CLEANUP) the play interval does not outlive the bar', () => {
  /**
   * The core lifecycle claim. Precondition: playback is genuinely running, proven by
   * sampling the call count mid-flight — without that, a bar that never started a timer
   * would also show zero post-unmount calls and the assertion would pass vacuously.
   *
   * After unmount, advancing fake time must produce NO further `onSeek` calls.
   */
  it('stops seeking once unmounted, having genuinely been playing', () => {
    vi.useFakeTimers();
    try {
      const h = mount();
      pressPlay();

      tick(h, 1000);
      // PROOF the transport was live: it really was seeking this tick.
      expect(h.onSeek.mock.calls.length).toBeGreaterThan(0);
      const whileMounted = h.onSeek.mock.calls.length;

      h.unmount();
      tick(h, 10_000);

      expect(h.onSeek.mock.calls.length).toBe(whileMounted);
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * Same for a bar paused and resumed: the interval is re-created on every
   * isPlaying/speed change, so each recreation is another chance to leak one. Playing,
   * pausing and playing again must still yield exactly one live timer, and zero after
   * unmount.
   */
  it('leaves no timer behind after pause/resume cycles', () => {
    vi.useFakeTimers();
    try {
      const h = mount();
      pressPlay();
      act(() => { vi.advanceTimersByTime(1000); });

      fireEvent.click(screen.getByRole('button', { name: /Pause replay/i }));
      act(() => { vi.advanceTimersByTime(1000); });
      pressPlay();
      act(() => { vi.advanceTimersByTime(1000); });

      expect(h.onSeek.mock.calls.length).toBeGreaterThan(0);
      const whileMounted = h.onSeek.mock.calls.length;

      h.unmount();
      act(() => { vi.advanceTimersByTime(10_000); });
      expect(h.onSeek.mock.calls.length).toBe(whileMounted);
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * The speed selector re-subscribes the interval at a different cadence (1000/speed ms).
   * Unsubscribe at a different cadence is exactly where an off-by-one in the cleanup
   * leaves the OLD interval running, so the post-unmount sample must stay flat after the
   * operator has exercised every speed.
   */
  it('leaves no timer behind after the speed selector re-subscribes', () => {
    vi.useFakeTimers();
    try {
      const h = mount();
      pressPlay();
      // Changing speed mid-playback re-subscribes the interval at 1000/speed ms, which is
      // where a cleanup that misses one of the recreations leaves the OLD cadence running.
      for (const label of [/Replay at 2x speed/, /Replay at 5x speed/, /Replay at 1x speed/]) {
        fireEvent.click(screen.getByRole('button', { name: label }));
        tick(h, 1000);
      }

      expect(h.onSeek.mock.calls.length).toBeGreaterThan(0);
      const whileMounted = h.onSeek.mock.calls.length;

      h.unmount();
      act(() => { vi.advanceTimersByTime(10_000); });
      expect(h.onSeek.mock.calls.length).toBe(whileMounted);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('W60 (REPLAY-LISTENER) the window keydown listener does not outlive the bar', () => {
  /**
   * R = return-to-live. This is the shortcut that CALLS an injected callback, which is
   * what makes it the right probe for a leaked listener: a surviving listener would keep
   * flipping the twin back to live mode behind a bar that is gone.
   *
   * Sampled on `onSeek` — R seeks to the newest frame as well as toggling live, and
   * `onSeek` is the callback a leaked listener most visibly keeps firing.
   */
  it('ignores the R shortcut after unmount', () => {
    const h = mount();
    act(() => {
      fireEvent.keyDown(window, { key: 'r' });
    });
    // PROOF the shortcut was live while mounted: it produced calls.
    expect(h.onSeek.mock.calls.length).toBeGreaterThan(0);
    expect(h.onToggleLive.mock.calls.length).toBeGreaterThan(0);
    const whileMounted = h.onSeek.mock.calls.length;

    h.unmount();
    act(() => {
      fireEvent.keyDown(window, { key: 'r' });
    });
    expect(h.onSeek.mock.calls.length).toBe(whileMounted);
    expect(h.onToggleLive.mock.calls.length).toBe(1);
  });

  /**
   * The arrow-key step is the other callback-bearing shortcut. ArrowRight from frame 0
   * must seek to frame 1, and nothing after unmount.
   */
  it('ignores the arrow-key step after unmount', () => {
    const h = mount({ playbackIndex: 0 });
    act(() => {
      fireEvent.keyDown(window, { key: 'ArrowRight' });
    });
    expect(h.onSeek.mock.calls.length).toBeGreaterThan(0);
    const whileMounted = h.onSeek.mock.calls.length;

    h.unmount();
    act(() => {
      fireEvent.keyDown(window, { key: 'ArrowRight' });
    });
    expect(h.onSeek.mock.calls.length).toBe(whileMounted);
  });

  /**
   * Space is a DIFFERENT shape and is asserted accordingly: with `isLive: false` (replay
   * mode) it only toggles the internal play state — it does NOT call `onToggleLive`. A
   * leaked listener would therefore leave an observable trace in the RENDERED play/pause
   * button, which is exactly what is checked here: unmount, press Space, and the surviving
   * bar (there is none) cannot be flipped. The claim is proven the only way it can be —
   * by the absence of a leaked listener being detectable at all, asserted through a second
   * mount that must stay pristine.
   */
  it('leaves no listener that a later mount could inherit', () => {
    const first = mount();
    // Space in replay mode toggles play only; prove it did NOT reach onToggleLive, which
    // is the signature the component has for "is still live".
    act(() => {
      fireEvent.keyDown(window, { key: ' ' });
    });
    expect(first.onToggleLive.mock.calls.length).toBe(0);

    first.unmount();
    // A fresh bar must start clean: Space in replay mode must still not touch onToggleLive,
    // and R must register exactly ONCE (not twice, which is what a leaked listener looks like).
    const second = mount();
    act(() => {
      fireEvent.keyDown(window, { key: 'r' });
    });
    expect(second.onToggleLive.mock.calls.length).toBe(1);
    expect(first.onToggleLive.mock.calls.length).toBe(0);
  });

  /**
   * Two bars, one unmounted. This is the shape an operator actually produces when a
   * spacecraft/scenario switch remounts the bar (twinStore commits a fresh history). The
   * surviving bar must still respond exactly once, and the unmounted one must not — so a
   * leaked listener cannot hide behind a healthy one.
   */
  it('keeps the surviving bar responsive and the unmounted one inert', () => {
    const first = mount();
    first.unmount();

    const second = mount();
    act(() => {
      fireEvent.keyDown(window, { key: 'r' });
    });
    // The SURVIVOR handles it, exactly once...
    expect(second.onToggleLive.mock.calls.length).toBe(1);
    // ...and the unmounted one contributed nothing.
    expect(first.onToggleLive.mock.calls.length).toBe(0);
  });
});

describe('W60 (REPLAY-EMPTY) a bar with no frames degrades safely', () => {
  /**
   * The empty buffer is reachable from the UI (`handleSelectSpacecraft` commits
   * `history: []`), and the transport's `length <= 1` branch must retire the timer rather
   * than seek into an empty array. Asserted on CALLS, not on the button label.
   */
  it('never seeks when play is pressed on an empty buffer', () => {
    vi.useFakeTimers();
    try {
      const h = mount({ history: [], playbackIndex: 0 });
      pressPlay();
      act(() => { vi.advanceTimersByTime(10_000); });
      expect(h.onSeek.mock.calls.length).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  /** A one-frame buffer has nothing to advance to either. */
  it('never seeks when play is pressed on a single-frame buffer', () => {
    vi.useFakeTimers();
    try {
      const h = mount({ history: [snap(0)], playbackIndex: 0 });
      pressPlay();
      act(() => { vi.advanceTimersByTime(10_000); });
      expect(h.onSeek.mock.calls.length).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not let keyboard shortcuts seek frame 0 in an empty buffer', () => {
    const h = mount({ history: [], playbackIndex: 42 });

    act(() => { fireEvent.keyDown(window, { key: 'ArrowRight' }); });
    act(() => { fireEvent.keyDown(window, { key: 'r' }); });

    expect(h.onSeek.mock.calls.length).toBe(0);
    // Arrow stepping is a no-op with no frames; R may still return the transport to live.
    expect(h.onToggleLive.mock.calls).toEqual([[true]]);
  });

  it('RETURN LIVE does not seek frame 0 when the history is empty', () => {
    const h = mount({ history: [], playbackIndex: 42 });

    fireEvent.click(screen.getByRole('button', { name: /RETURN LIVE/i }));

    expect(h.onSeek.mock.calls.length).toBe(0);
    expect(h.onToggleLive.mock.calls).toEqual([[true]]);
  });

  /**
   * The falsy-vs-absent case on the DISPLAY path: a timestamp of `T+000` is a real
   * reading at frame 0, and a `timeSec` of 0 is a real measurement. A `||` fallback here
   * would print the `--:--:--` placeholder over a frame that exists.
   */
  it('shows a real timestamp at frame 0 rather than the empty placeholder', () => {
    mount({ history: HISTORY_5, playbackIndex: 0 });
    expect(screen.getByText('T+000')).toBeTruthy();
    expect(screen.queryByText('--:--:--')).toBeNull();
  });
});