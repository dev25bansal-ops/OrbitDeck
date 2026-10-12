/**
 * W59 + A-05b: a dead OPS-SAT backend must be VISIBLE, cached rows kept serving, and an expiry
 * verdict surfaced after CACHED_VALUE_TTL_MS (10 min).
 *
 * THE DEFECT — W59 / OUTAGE VISIBILITY
 * ──────────
 * `refreshOpssatCache` caught every failure with a bare catch whose only content was a
 * "keep stale cache" comment. Keeping the stale cache is the right degrade (see FIFTH INPUT) and
 * was not what changed — what changed is that the catch said NOTHING, so an outage was
 * indistinguishable from healthy streaming:
 *
 *   - the cache stays warm, so `getNextEsaTelemetryFrame()` keeps serving the SAME frozen 200
 *     rows indefinitely;
 *   - those rows are real rows, not the `NODATA`/`ERROR` sentinels, so the streaming modal's
 *     "Frames received" counter keeps incrementing;
 *   - `LiveStreamData.dataSourceNames` still lists the ESA feed as live.
 *
 * An hour-long gateway outage therefore rendered as a healthy "live" stream of stale data with no
 * log line anywhere. That visibility fix stands unchanged: the first failed refresh emits a once-
 * deduped console.warn with context.
 *
 * WHY THE WARN IS LATCHED (and why the latch is NOT reset in a `finally`)
 * ──────────────────────────────────────────────────────────────────────
 * `refreshOpssatCache` is driven by a 500 ms interval, so an un-deduped warn emits ~2 lines/second
 * and trains the console to ignore the one that matters. The latch clears on the next SUCCESSFUL
 * refresh instead, which re-arms the warning for a recovered-then-broken cycle. An earlier draft
 * reset it in a `finally`, which runs immediately after the catch — clearing the latch inside the
 * same tick and making the dedupe a no-op. That version is exactly the noise this change exists to
 * remove, and the "reports an outage ONCE" test below is what proves it.
 *
 * THE FIX — FIFTH INPUT / A-05b TTL VERDICT
 * ─────────────────────────────────────────
 * FIFTH INPUT: stale OPSSAT cache shown "live" during an outage. The outage harness itself keeps
 * serving the frozen 200 rows when refresh fails — "Keeping the stale cache is the right degrade" —
 * but now the service stamps the last good page landing (`opssatCacheSetAtMs`, same shape as Kp/X-
 * ray), exposes `opssatCacheIsFresh()` as its public freshness gate, and returns false once
 * `Date.now() - opssatCacheSetAtMs >= CACHED_VALUE_TTL_MS`. This verdict arrives in the modal via
 * the LIVE HEADER BADGE and reuses the existing 'Ingest Stale' vocabulary rather than inventing a
 * new state. The frozen rows continue being served (that is unchanged); only the badge stops
 * calling them live once their stamp ages past the TTL.
 *
 * HARNESS: `liveTelemetryService` is a module singleton; each test resets the reader state it
 * depends on (the same shape tests/unit/liveTelemetryService.test.ts uses, including both reset
 * sites per TRAP 1) and stubs `globalThis.fetch`. All TTL measures use the house fake-timer
 * pattern (`vi.setSystemTime`) so time drift cannot falsify the verdicts.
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

  it('FIFTH INPUT — after a good refresh, isOpssatCacheIsFresh returns true until TTL expires', async () => {
    // GREEN without the fix: on a successful page landing, opssatCacheSetAtMs gets stamped.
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
    expect(liveTelemetryService.opssatCacheIsFresh()).toBe(true);
  });

  it('FIFTH INPUT — after a failed refresh, the last-good stamp survives and isFresh stays true until TTL', async () => {
    // RED if the accessor were `(()) => true` for all time: we fake time past the TTL.
    // Must be vi.setSystemTime (not setTimeout), per TRAP 2: Date.now()-based TTL measures against real time.
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-25T00:00:00Z'));

    // Good refresh → stamp lands at t0.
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
    expect(liveTelemetryService.opssatCacheIsFresh()).toBe(true);

    // Outage begins: next refresh fails but the cache STAYS. Stale verdict is false immediately.
    failingOpssatFetch();
    state.opssatRefreshInFlight = null;
    await liveTelemetryService.getNextEsaTelemetryFrame();
    expect(liveTelemetryService.opssatCacheIsFresh()).toBe(true); // not yet expired

    // Advance to +11min: past CACHED_VALUE_TTL_MS → stale.
    vi.setSystemTime(new Date('2026-09-25T00:11:00Z'));
    expect(liveTelemetryService.opssatCacheIsFresh()).toBe(false);

    vi.useRealTimers();
  });

  it('FIFTH INPUT — recovery resets the stamp so a subsequent outage starts fresh', async () => {
    // After bad → good → bad, the stamp should move on the good page.
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-25T00:00:00Z'));

    failingOpssatFetch();
    state.opssatRefreshInFlight = null;
    await liveTelemetryService.getNextEsaTelemetryFrame();
    expect(liveTelemetryService.opssatCacheIsFresh()).toBe(true); // stamp from BEFORE the failure (t0)

    // Recovery: successful refresh moves the stamp forward.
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

    vi.setSystemTime(new Date('2026-09-25T00:05:00Z'));
    state.opssatRefreshInFlight = null;
    await liveTelemetryService.getNextEsaTelemetryFrame();
    expect(liveTelemetryService.opssatCacheIsFresh()).toBe(true); // stamp moved to t+5min

    // Second outage: now expires ~5 min later than the first.
    failingOpssatFetch();
    vi.setSystemTime(new Date('2026-09-25T00:11:00Z'));
    expect(liveTelemetryService.opssatCacheIsFresh()).toBe(true); // still within 10 min of t+5

    vi.setSystemTime(new Date('2026-09-25T00:16:00Z'));
    expect(liveTelemetryService.opssatCacheIsFresh()).toBe(false);

    vi.useRealTimers();
  });
});