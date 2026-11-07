/**
 * W59: the ESA-ADB reader walks a channel by its REAL row count.
 *
 * THE DEFECT
 * ──────────
 * `getNextEsaAdbFrame` advanced the channel cursor on a HARDCODED stride:
 *
 *   this.esaAdbRowOffset += 1;
 *   if (this.esaAdbRowOffset % 200 === 0) { this.esaAdbChannelIdx += 1; this.esaAdbRowOffset = 0; }
 *
 * `EsaAdbPage.pagination.totalRows` was already declared on the return type
 * (liveTelemetryService.ts:639) and the server computes it for real from the
 * channel's indexed line count (server/routes/telemetry.ts:923) — the reader
 * simply never looked at it.
 *
 * The stride of 200 is smaller than EVERY real channel (manifest.json: 76
 * channels, 487,448–19,286,353 rows each, none under 200), so the cursor never
 * ran past the end and never hit the empty-page branch. It simply never left the
 * FIRST channel: the "live" ESA-ADB stream showed one frozen channel for roughly
 * 90 hours at the modal's 700 ms poll cadence, and the other 75 channels were
 * never shown at all. Nothing errored — the data it did show was real rows.
 *
 * THE FIX: advance on `pagination.totalRows`, mirroring the sibling OPS-SAT
 * reader (`refreshOpssatCache`), which already advances by the server's count
 * and treats a zero-length advance as end-of-data.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { liveTelemetryService } from './liveTelemetryService';

type ReaderState = {
  esaAdbChannels: string[];
  esaAdbChannelIdx: number;
  esaAdbRowOffset: number;
};

const state = liveTelemetryService as unknown as ReaderState;

const realFetch = globalThis.fetch;

/** Build a `/api/telemetry/esaadb/:channel` page response. */
const page = (channel: string, offset: number, totalRows: number, rows = 1) =>
  // A real Response SHAPE, not a bare payload: `fetchEsaAdbChannel` checks
  // `res.ok` and then awaits `res.json()`, so a stub that returns the payload
  // object itself makes every read take the `!res.ok` branch and return null —
  // which is exactly how an earlier draft of this file reported a broken product
  // that was working. `ok: true` and `json()` are both load-bearing here.
  ({
    ok: true,
    status: 200,
    json: async () => ({
      source: 'ESA Anomaly Dataset',
      license: 'none declared — publicly available research benchmark',
      channel,
      pagination: { offset, limit: 1, returned: rows, totalRows },
      headers: ['time', 'value'],
      rows: Array.from({ length: rows }, (_, i) => ({ time: `t${offset + i}`, value: 40 + i })),
    }),
  }) as unknown as Response;

const catalogResponse = {
  ok: true,
  status: 200,
  json: async () => ({ channels: [{ channel: 'battery_temp' }, { channel: 'gyro_rate' }] }),
} as unknown as Response;

beforeEach(() => {
  // PUSH the channels rather than assigning them: the reader only calls
  // `fetchEsaAdbCatalog()` while the list is EMPTY, so assigning worked — but the
  // catalog mock in these tests returns the same two names, and a leftover third
  // channel from another suite would silently change which channel is read.
  // Resetting all three fields per test is what makes the walk assertions exact.
  state.esaAdbChannels = ['battery_temp', 'gyro_rate'];
  state.esaAdbChannelIdx = 0;
  state.esaAdbRowOffset = 0;
  vi.restoreAllMocks();
});

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
});

describe('W59: ESA-ADB channel walk uses the server row count', () => {
  it('switches channel after the channel’s REAL row count, not a hardcoded 200', async () => {
    // RED WITHOUT THE FIX — exact input: a channel with `totalRows: 5`.
    // The old cursor advanced the channel only at offset 200, so after reading
    // every row this channel had, it still asked for offset 5, got an empty
    // page, returned null, and never advanced — permanently stuck.
    const requested: Array<{ channel: string; offset: number }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/esaadb/catalog')) return catalogResponse;
      const m = /esaadb\/([^?]+)\?offset=(\d+)/.exec(url);
      if (m) {
        const channel = decodeURIComponent(m[1]);
        const offset = Number(m[2]);
        requested.push({ channel, offset });
        const total = channel === 'battery_temp' ? 5 : 500;
        return offset < total ? page(channel, offset, total) : page(channel, offset, total, 0);
      }
      throw new Error(`unexpected fetch: ${url}`);
    }) as typeof fetch;

    // Read through the whole first channel (5 rows), then one more.
    for (let i = 0; i < 6; i++) await liveTelemetryService.getNextEsaAdbFrame();

    expect(
      requested.some((r) => r.channel === 'gyro_rate'),
      'the walk must leave the first channel once its rows are exhausted',
    ).toBe(true);
  });

  it('does NOT switch channels while the first channel still has rows', async () => {
    // The anti-vacuity pair. A "fix" that switched on every call, or that
    // switched after a hardcoded handful of rows, would satisfy the test above
    // while showing a fraction of each channel. The walk must stay on
    // `battery_temp` (5 rows) for its first five reads.
    const requested: Array<{ channel: string; offset: number }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/esaadb/catalog')) return catalogResponse;
      const m = /esaadb\/([^?]+)\?offset=(\d+)/.exec(url);
      if (m) {
        const channel = decodeURIComponent(m[1]);
        const offset = Number(m[2]);
        requested.push({ channel, offset });
        const total = channel === 'battery_temp' ? 5 : 500;
        return offset < total ? page(channel, offset, total) : page(channel, offset, total, 0);
      }
      throw new Error(`unexpected fetch: ${url}`);
    }) as typeof fetch;

    for (let i = 0; i < 5; i++) await liveTelemetryService.getNextEsaAdbFrame();

    const dataReads = requested.filter((r) => r.channel === 'battery_temp');
    expect(dataReads).toHaveLength(5);
    expect(dataReads.map((r) => r.offset)).toEqual([0, 1, 2, 3, 4]);
  });

  it('keeps reading a channel whose page carries no totalRows (honest degrade, not a stuck cursor)', async () => {
    // A route that stops returning `pagination` must not make the walk advance
    // on every read (which would cycle channels at 1 row each — a different
    // wrong answer). With no usable count the reader stays on the channel, which
    // is the same behaviour the hardcoded stride degraded to, minus the lie about
    // how many rows a channel holds.
    const requested: Array<{ channel: string; offset: number }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/esaadb/catalog')) return catalogResponse;
      const m = /esaadb\/([^?]+)\?offset=(\d+)/.exec(url);
      if (m) {
        const channel = decodeURIComponent(m[1]);
        const offset = Number(m[2]);
        requested.push({ channel, offset });
        return {
          ok: true,
          status: 200,
          json: async () => ({ source: 'x', license: 'y', channel, headers: ['time', 'value'], rows: [{ time: 't', value: 41 }] }),
        } as unknown as Response;
      }
      throw new Error(`unexpected fetch: ${url}`);
    }) as typeof fetch;

    for (let i = 0; i < 4; i++) await liveTelemetryService.getNextEsaAdbFrame();

    expect(new Set(requested.map((r) => r.channel))).toEqual(new Set(['battery_temp']));
    expect(requested.map((r) => r.offset)).toEqual([0, 1, 2, 3]);
  });
});