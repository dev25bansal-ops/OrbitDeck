/**
 * W59: a dead OPS-SAT backend must be VISIBLE, and reported once per outage.
 *
 * THE DEFECT
 * ──────────
 * `refreshOpssatCache` caught every failure with a bare catch whose only content
 * was a "keep stale cache" comment. Keeping the stale cache is the right degrade
 * and was not what changed — what changed is that the catch said NOTHING, so an
 * outage was indistinguishable from healthy streaming:
 *
 *   - the cache stays warm, so `getNextEsaTelemetryFrame()` keeps serving the
 *     SAME frozen 200 rows indefinitely;
 *   - those rows are real rows, not the `NODATA`/`ERROR` sentinels, so the
 *     streaming modal's "Frames received" counter keeps incrementing;
 *   - `LiveStreamData.dataSourceNames` still lists the ESA feed as live.
 *
 * An hour-long gateway outage therefore rendered as a healthy "live" stream of
 * stale data with no log line anywhere.
 *
 * WHY THE WARN IS LATCHED (and why the latch is NOT reset in a `finally`)
 * ──────────────────────────────────────────────────────────────────────
 * `refreshOpssatCache` is driven by a 500 ms interval, so an un-deduped warn
 * emits ~2 lines/second and trains the console to ignore the one that matters.
 * The latch clears on the next SUCCESSFUL refresh instead, which re-arms the
 * warning for a recovered-then-broken cycle. An earlier draft reset it in a
 * `finally`, which runs immediately after the catch — clearing the latch inside
 * the same tick and making the dedupe a no-op. That version is exactly the noise
 * this change exists to remove, and the "reports an outage ONCE" test below is
 * what proves it.
 *
 * HARNESS: `liveTelemetryService` is a module singleton; each test resets the
 * reader state it depends on (the same shape tests/unit/liveTelemetryService.
 * test.ts uses) and stubs `globalThis.fetch`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { liveTelemetryService } from './liveTelemetryService';

type ReaderState = {
  opssatRowsCache: unknown[];
  opssatFrameIndex: number;
  opssatCacheOffset: number;
  opssatRefreshInFlight: Promise<void> | null;
  opssatRefreshWarned: boolean;
};

const state = liveTelemetryService as unknown as ReaderState;

const jsonResponse = (body: unknown) =>
  ({ ok: true, status: 200, json: async () => body }) as unknown as Response;

const realFetch = globalThis.fetch;

beforeEach(() => {
  state.opssatRowsCache = [];
  state.opssatFrameIndex = 0;
  state.opssatCacheOffset = 0;
  state.opssatRefreshInFlight = null;
  state.opssatRefreshWarned = false;
  vi.restoreAllMocks();
});

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
});

/** A fetch that fails only the `/opssat?` page request (the one with a catch). */
function failingOpssatFetch(): void {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/opssat/channels')) return jsonResponse({ channels: ['battery_temp'] });
    if (url.includes('/opssat?')) throw new Error('gateway refused the connection');
    throw new Error(`unexpected fetch: ${url}`);
  }) as typeof fetch;
}

describe('W59: an OPS-SAT outage is reported once, not silently and not per tick', () => {
  it('warns with context when the OPS-SAT page fetch fails', async () => {
    // RED WITHOUT THE FIX — exact input: `/opssat?` rejects. The old bare catch
    // swallowed it, so the console showed nothing at all while the module served
    // a frozen cache that the modal counts as live frames.
    failingOpssatFetch();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await liveTelemetryService.getNextEsaTelemetryFrame();

    const messages = warn.mock.calls.map((c) => String(c[0]));
    expect(
      messages.some((m) => m.includes('OPS-SAT refresh failed')),
      `expected an outage warning, got: ${JSON.stringify(messages)}`,
    ).toBe(true);
    // With context — the cause, not just the fact. A bare "refresh failed" cannot
    // distinguish an outage from a malformed response.
    expect(
      messages.some((m) => m.includes('gateway refused the connection')),
      'the warning must carry the cause',
    ).toBe(true);
  });

  it('reports a SUSTAINED outage ONCE, not once per 500 ms poll tick', async () => {
    // The property that makes the warn usable at all. Without the latch this
    // emits ~2 lines/second forever, which is worse than silence because an
    // operator learns to ignore the channel.
    failingOpssatFetch();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    for (let i = 0; i < 5; i++) {
      state.opssatRefreshInFlight = null; // let the next tick issue its own fetch
      await liveTelemetryService.getNextEsaTelemetryFrame();
    }

    const opssatWarns = warn.mock.calls.filter((c) => String(c[0]).includes('OPS-SAT refresh failed'));
    expect(opssatWarns.length, 'five failing ticks must not become five warnings').toBe(1);
  });

  it('re-arms the warning for a LATER outage after the backend recovers', async () => {
    // The other direction: a latch that never re-arms silences every outage
    // after the first, which is the classic over-dedupe that hides a real,
    // recurring problem. Recovery must re-arm it.
    failingOpssatFetch();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await liveTelemetryService.getNextEsaTelemetryFrame();

    // Backend recovers.
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/opssat/channels')) return jsonResponse({ channels: ['battery_temp'] });
      if (url.includes('/opssat?')) {
        return jsonResponse({
          rows: [{ channel: 'battery_temp', timestamp: '2026-09-22T00:00:00Z', value: 41.2, anomaly: 0 }],
          pagination: { returned: 1, totalRows: 1, offset: 0 },
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    }) as typeof fetch;
    state.opssatRefreshInFlight = null;
    await liveTelemetryService.getNextEsaTelemetryFrame();
    expect(warn.mock.calls.filter((c) => String(c[0]).includes('OPS-SAT refresh failed')).length).toBe(1);

    // …and breaks again: this outage must be reported, proving the latch re-armed.
    failingOpssatFetch();
    state.opssatRefreshInFlight = null;
    await liveTelemetryService.getNextEsaTelemetryFrame();

    expect(
      warn.mock.calls.filter((c) => String(c[0]).includes('OPS-SAT refresh failed')).length,
      'a second outage must be reported again',
    ).toBe(2);
  });

  it('stays SILENT on a healthy refresh — the warn is not unconditional', async () => {
    // Anti-vacuity from the other end: a fix that simply added an unconditional
    // console.warn to the catch-adjacent path would satisfy the tests above while
    // spamming the console on every successful poll.
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/opssat/channels')) return jsonResponse({ channels: ['battery_temp'] });
      if (url.includes('/opssat?')) {
        return jsonResponse({
          rows: [{ channel: 'battery_temp', timestamp: '2026-09-22T00:00:00Z', value: 41.2, anomaly: 0 }],
          pagination: { returned: 1, totalRows: 1, offset: 0 },
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    }) as typeof fetch;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    state.opssatRefreshInFlight = null;
    await liveTelemetryService.getNextEsaTelemetryFrame();
    state.opssatRefreshInFlight = null;
    await liveTelemetryService.getNextEsaTelemetryFrame();

    expect(warn.mock.calls.filter((c) => String(c[0]).includes('OPS-SAT refresh failed'))).toHaveLength(0);
  });
});