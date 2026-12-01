/**
 * I10: the 5 s telemetry poll must PAUSE while the tab is hidden and resume —
 * with an immediate fetch — when it becomes visible again. Before this suite,
 * the interval (App.tsx's boot effect) fired all night in a background tab,
 * burning the gateway's budget for a HUD nobody was looking at.
 *
 * The interval lifecycle now lives in `startTelemetryPolling` (telemetryStore),
 * moved out of App's effect precisely so this suite can drive it under fake
 * timers without mounting the whole app shell.
 *
 * jsdom always reports visibilityState 'visible' and never fires
 * visibilitychange on its own, so each case defines the property on the
 * document instance and dispatches the event itself — the same shape the
 * browser produces.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveStreamData } from '../services/liveTelemetryService';

const fetchLiveStreams = vi.fn<() => Promise<LiveStreamData | null>>();

vi.mock('../services/liveTelemetryService', () => ({
  liveTelemetryService: {
    fetchLiveStreams: () => fetchLiveStreams(),
  },
  probeDatasetPresence: () => Promise.resolve({ opssat: false, telemanom: false, probed: false }),
}));

const { startTelemetryPolling, useTelemetryStore, TELEMETRY_POLL_MS } =
  await import('./telemetryStore');

function data(kpValue: number): LiveStreamData {
  return {
    kp: { latest: kpValue, history: [] },
    xray: null,
    solarWind: null,
    f107: null,
    tles: [],
  } as unknown as LiveStreamData;
}

let visibility: DocumentVisibilityState = 'visible';

/** Drive the document into a visibility state and fire the change event, as a
 *  real tab switch does. */
function setVisibility(next: DocumentVisibilityState): void {
  visibility = next;
  document.dispatchEvent(new Event('visibilitychange'));
}

describe('I10 telemetryStore.polling: visibility-aware 5 s poll', () => {
  let stop: (() => void) | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    useTelemetryStore.getState()._reset();
    fetchLiveStreams.mockReset();
    fetchLiveStreams.mockResolvedValue(data(4));
    visibility = 'visible';
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visibility,
    });
  });

  afterEach(() => {
    stop?.();
    stop = null;
    delete (document as { visibilityState?: unknown }).visibilityState;
    vi.useRealTimers();
    useTelemetryStore.getState()._reset();
  });

  it('pauses while hidden and refetches immediately on visible', async () => {
    // Boot into a background tab: the one-shot boot fetch still runs (the
    // initial snapshot is what the HUD paints on first show), but no POLL may.
    visibility = 'hidden';
    stop = startTelemetryPolling();
    await vi.advanceTimersByTimeAsync(1);
    const bootCalls = fetchLiveStreams.mock.calls.length;
    expect(bootCalls).toBe(1);

    await vi.advanceTimersByTimeAsync(TELEMETRY_POLL_MS * 3);
    expect(fetchLiveStreams.mock.calls.length, 'polled while the tab was hidden').toBe(bootCalls);

    // Becoming visible refetches IMMEDIATELY — not up to 5 s later.
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(1);
    expect(
      fetchLiveStreams.mock.calls.length,
      'no immediate refetch when the tab became visible',
    ).toBe(bootCalls + 1);

    // …and the normal cadence continues.
    await vi.advanceTimersByTimeAsync(TELEMETRY_POLL_MS);
    expect(fetchLiveStreams.mock.calls.length).toBe(bootCalls + 2);
  });

  it('a mid-session hide pauses the cadence; the hide itself is not a fetch trigger', async () => {
    stop = startTelemetryPolling();
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchLiveStreams).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(TELEMETRY_POLL_MS);
    expect(fetchLiveStreams).toHaveBeenCalledTimes(2); // visible cadence proven

    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchLiveStreams, 'hiding the tab triggered a fetch').toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(TELEMETRY_POLL_MS * 3);
    expect(fetchLiveStreams.mock.calls.length, 'polled while the tab was hidden').toBe(2);
  });

  it('teardown stops the interval and the visibility listener', async () => {
    stop = startTelemetryPolling();
    await vi.advanceTimersByTimeAsync(1);
    const n = fetchLiveStreams.mock.calls.length;

    stop();
    stop = null;
    setVisibility('hidden');
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(TELEMETRY_POLL_MS * 2);
    expect(fetchLiveStreams.mock.calls.length, 'a stopped poller still fetched').toBe(n);
  });
});
