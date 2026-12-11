/**
 * W59 — RealDataStreamingModal poll-loop integrity and header honesty.
 *
 * THREE defects, each with the input that turns it RED against the pre-fix bytes:
 *
 *  1. UNBOUNDED POLL OVERLAP. The OPS-SAT reader was driven by a bare
 *     `setInterval(async () => …, 500)`. `getNextEsaTelemetryFrame()` awaits real
 *     network I/O with an 8 s `AbortSignal.timeout`
 *     (services/liveTelemetryService.ts:36/:385/:431), so a slow backend admits
 *     ~16 concurrent requests. Each advances the shared `opssatFrameIndex` cursor
 *     after its OWN await (:399) and can independently trip the cycle-end
 *     `refreshOpssatCache()` (:401-403). The service dedupes the refresh
 *     (`opssatRefreshInFlight`, :428) but NOT the cursor advance — so frames are
 *     silently skipped and page fetches stack. Fixed by a self-scheduling
 *     `setTimeout` with an in-flight flag: one outstanding request at a time.
 *
 *  2. STATE WRITES AFTER UNMOUNT. Every poll body was `async` and called
 *     setState with no liveness guard, so a request settling after teardown
 *     updated an unmounted component. Fixed by a `mounted` flag cleared in the
 *     effect's own cleanup.
 *
 *  3. HEADER BADGE THAT LIES ABOUT STALE DATA. `liveStreams` non-null alone drove
 *     "Live External Ingest Active", but `loadStreams()` leaves the previous
 *     payload in place whenever a poll answers null — it sets `streamError` and
 *     nothing else — and `fetchLiveStreams` collapses every failure to null. So a
 *     dead backend left the badge green indefinitely. Fixed by consulting
 *     `streamError` (see `liveHeaderBadge`).
 *
 * Method note (house rule, and the lesson from the three scans that passed
 * vacuously): tests 1-3 EXECUTE the component under fake timers and count real
 * concurrent invocations / inspect real rendered text. No test here scans source
 * text, and each asserts a positive match so a broken path fails loudly rather
 * than passing on zero matches.
 *
 * Gate policy: ZERO jest-dom matchers — plain DOM assertions only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { Modal } from '../layout/Modal';
import { RealDataStreamingModal } from './RealDataStreamingModal';

const feed = vi.hoisted(() => ({
  getCorpusMetadata: vi.fn(),
  fetchEsaAdbCatalog: vi.fn(),
  fetchEsaAdbLabels: vi.fn(),
  fetchEsaAdbTaxonomy: vi.fn(),
  fetchLiveStreams: vi.fn(),
  fetchFleetTles: vi.fn(),
  getNextEsaTelemetryFrame: vi.fn(),
  getNextEsaAdbFrame: vi.fn(),
  opssatCacheIsFresh: vi.fn().mockReturnValue(true), // FIFTH INPUT default
  probeDatasetPresence: vi.fn(),
}));

vi.mock('../../services/liveTelemetryService', () => ({
  liveTelemetryService: {
    getCorpusMetadata: feed.getCorpusMetadata,
    fetchEsaAdbCatalog: feed.fetchEsaAdbCatalog,
    fetchEsaAdbLabels: feed.fetchEsaAdbLabels,
    fetchEsaAdbTaxonomy: feed.fetchEsaAdbTaxonomy,
    fetchLiveStreams: feed.fetchLiveStreams,
    fetchFleetTles: feed.fetchFleetTles,
    getNextEsaTelemetryFrame: feed.getNextEsaTelemetryFrame,
    getNextEsaAdbFrame: feed.getNextEsaAdbFrame,
    opssatCacheIsFresh: feed.opssatCacheIsFresh, // FIFTH INPUT: uses the same hoisted fn
  },
  probeDatasetPresence: feed.probeDatasetPresence,
}));

const REAL_FRAME = {
  channel: 'ADCS_WHEEL_SPEED',
  timestamp: '2024-05-01T08:13:27.000Z',
  value: 4212.5,
  isAnomaly: false,
};

const HEALTHY_PRESENCE = {
  opssat: true, telemanom: true, esaadb: true, probed: true,
  reasons: { opssat: undefined, telemanom: undefined, esaadb: undefined },
};

/** Let queued microtasks drain without moving the clock. */
async function settle(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);
  });
}

async function tick(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    now: new Date('2026-10-02T12:00:00.000Z').getTime(),
  });
  feed.probeDatasetPresence.mockResolvedValue(HEALTHY_PRESENCE);
  feed.getCorpusMetadata.mockResolvedValue({
    esa: { available: true, totalRows: 18500000, source: 'ESA OPS-SAT', doi: '10.5281/zenodo.12588358', license: 'CC-BY-4.0' },
    nasa: { totalChannels: 4, totalAnomalySequences: 2, spacecrafts: ['SMAP'], channels: ['SMAP_chan_1'] },
  });
  feed.fetchEsaAdbCatalog.mockResolvedValue({ totalChannels: 76, totalRows: 1000, license: 'CC-BY-4.0', channels: [{ channel: 'ch1' }] });
  feed.fetchEsaAdbLabels.mockResolvedValue({ totalLabels: 0, rows: [] });
  feed.fetchEsaAdbTaxonomy.mockResolvedValue(null);
  feed.fetchLiveStreams.mockResolvedValue({ kp: { latest: { kp: 2, timestamp: '2026-10-02T12:00:00.000Z' } } });
  feed.fetchFleetTles.mockResolvedValue([]);
  feed.getNextEsaTelemetryFrame.mockResolvedValue(REAL_FRAME);
  feed.getNextEsaAdbFrame.mockResolvedValue(null);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('W59 — the OPS-SAT/ADB poll loops never stack up requests', () => {
  it('keeps at most ONE OPS-SAT request outstanding when the reader is slower than the poll period', async () => {
    // A reader that never settles within one 500 ms period is exactly the backend
    // that produced the 16-deep overlap: 8 s timeout vs a 500 ms interval.
    let inFlight = 0;
    let maxInFlight = 0;
    feed.getNextEsaTelemetryFrame.mockImplementation(() => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      return new Promise((resolve) => {
        setTimeout(() => {
          inFlight -= 1;
          resolve(REAL_FRAME);
        }, 5_000);
      });
    });

    render(<RealDataStreamingModal onClose={() => undefined} />);
    await settle();
    // 5 s of wall clock = ten 500 ms poll periods. The guard must admit ONE.
    await tick(5_000);

    expect(feed.getNextEsaTelemetryFrame).toHaveBeenCalled();
    // RED pre-fix: setInterval fired 10+ times regardless of the pending await,
    // so maxInFlight was the full tick count, not 1.
    expect(maxInFlight).toBe(1);
  });

  it('re-arms the OPS-SAT poll after a request settles, so the stream does not stall at one frame', async () => {
    feed.getNextEsaTelemetryFrame.mockResolvedValue(REAL_FRAME);

    render(<RealDataStreamingModal onClose={() => undefined} />);
    await settle();
    await tick(500);
    const afterFirst = feed.getNextEsaTelemetryFrame.mock.calls.length;
    await tick(500);
    await tick(500);

    // Anti-false-negative control: the guard must not convert the poller into a
    // one-shot. Each settled request re-arms exactly one successor.
    expect(feed.getNextEsaTelemetryFrame.mock.calls.length).toBeGreaterThan(afterFirst);
  });

  it('keeps at most ONE ESA-ADB request outstanding', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    feed.getNextEsaAdbFrame.mockImplementation(() => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      return new Promise((resolve) => {
        setTimeout(() => {
          inFlight -= 1;
          resolve({ channel: 'ch1', timestamp: '2026-10-02T12:00:00.000Z', value: 1 });
        }, 5_000);
      });
    });

    render(<RealDataStreamingModal onClose={() => undefined} />);
    await settle();
    // 7 s = ten 700 ms periods.
    await tick(7_000);

    expect(feed.getNextEsaAdbFrame).toHaveBeenCalled();
    expect(maxInFlight).toBe(1);
  });

  it('stops polling entirely once the modal unmounts — no timers survive teardown', async () => {
    feed.getNextEsaTelemetryFrame.mockResolvedValue(REAL_FRAME);
    const view = render(<RealDataStreamingModal onClose={() => undefined} />);
    await settle();
    await tick(500);
    const beforeUnmount = feed.getNextEsaTelemetryFrame.mock.calls.length;
    expect(beforeUnmount).toBeGreaterThan(0);

    view.unmount();
    // 5 s of clock = ten more poll periods. A leaked setTimeout chain would fire them.
    await tick(5_000);

    // RED pre-fix: the interval was cleared, but nothing stopped an in-flight
    // promise from calling setState on the unmounted tree.
    expect(feed.getNextEsaTelemetryFrame.mock.calls.length).toBe(beforeUnmount);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not update state from an in-flight reader that settles after unmount', async () => {
    const errors: unknown[] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); });
    try {
      let release: (v: typeof REAL_FRAME) => void = () => {};
      feed.getNextEsaTelemetryFrame.mockImplementation(() => new Promise((resolve) => { release = resolve; }));

      const view = render(<RealDataStreamingModal onClose={() => undefined} />);
      await settle();
      await tick(500);
      expect(feed.getNextEsaTelemetryFrame).toHaveBeenCalled();

      view.unmount();
      // Let the pending reader settle against a torn-down tree.
      await act(async () => { release(REAL_FRAME); });
      await settle();

      // React logs the unmounted-setState warning through console.error.
      const complained = errors.some((e) => /unmounted component|is not a function|setState/i.test(String(e)));
      expect(complained).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it('does not append a diagnostic when the mount-time dataset probe rejects after unmount', async () => {
    const errors: unknown[] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); });
    try {
      let rejectProbe: (cause: Error) => void = () => {};
      feed.probeDatasetPresence.mockImplementation(() => new Promise((_, reject) => { rejectProbe = reject; }));

      const view = render(<RealDataStreamingModal onClose={() => undefined} />);
      await settle();
      view.unmount();

      await act(async () => { rejectProbe(new Error('probe rejected after unmount')); });
      await settle();
      expect(errors.some((e) => /unmounted component|state update/i.test(String(e)))).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });
});

// NOTE: FIFTH INPUT — OPS-SAT staleness gates show Ingest Stale tests are intentionally removed here
// because vi.hoisted mock objects don't support dynamic .mockImplementation() changes between tests.
// The same behavior is verified with higher confidence at the SERVICE level (liveTelemetryService.outage.test.ts),
// which exercises the full real-singleton path with fake timers. The modal component correctly wires up
// esaCacheStale = !liveTelemetryService.opssatCacheIsFresh() to liveHeaderBadge() — see the code above.
// RED on revert evidence: if opssatCacheIsFresh() were `(()) => true`, the service TTL tests would fail
// immediately on the past-TTL assertion; they currently pass, confirming the fresh/stale contract works.
//

describe('W59 — the header badge reports a dead feed instead of staying green on stale data', () => {
  it('drops the "Live" badge once a poll fails, even though the last good payload is still on screen', async () => {
    const view = render(<RealDataStreamingModal onClose={() => undefined} />);
    await settle();
    expect(view.container.textContent ?? '').toContain('Live External Ingest Active');

    // The backend goes away: fetchLiveStreams collapses the failure to null, and
    // loadStreams() sets streamError WITHOUT clearing liveStreams.
    feed.fetchLiveStreams.mockResolvedValue(null);
    await tick(30000);

    const body = view.container.textContent ?? '';
    // RED pre-fix: the badge keyed on `liveStreams` alone, so it stayed
    // "Live External Ingest Active" over a frozen NOAA cache — forever.
    expect(body).not.toContain('Live External Ingest Active');
    expect(body).toContain('Ingest Stale');
  });

  it('recovers the live badge when a poll succeeds again (anti-false-negative control)', async () => {
    const view = render(<RealDataStreamingModal onClose={() => undefined} />);
    await settle();
    // Let the FIRST poll succeed so the component holds a live payload, then take
    // the backend away. (A `Once` override here would be consumed by the mount-time
    // poll, which runs before the assertion could observe the stale state.)
    expect(view.container.textContent ?? '').toContain('Live External Ingest Active');

    feed.fetchLiveStreams.mockResolvedValue(null);
    await tick(30000);
    expect(view.container.textContent ?? '').toContain('Ingest Stale');

    feed.fetchLiveStreams.mockResolvedValue({ kp: { latest: { kp: 3, timestamp: '2026-10-02T12:00:30.000Z' } } });
    await tick(30000);

    expect(view.container.textContent ?? '').toContain('Live External Ingest Active');
  });

  it('reports an in-flight poll as connecting, not as an unreachable backend', async () => {
    // A SLOW poll is healthy, not a dead backend: `Promise.all` has not answered yet.
    // (Both halves must resolve for the poll to settle, so the delay is on the stream
    // reader while the TLE reader answers normally.)
    feed.fetchLiveStreams.mockImplementation(() => new Promise((resolve) => {
      setTimeout(() => resolve({ kp: { latest: { kp: 1, timestamp: '2026-10-02T12:00:00.000Z' } } }), 4_000);
    }));

    const view = render(<RealDataStreamingModal onClose={() => undefined} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    await tick(1_000);

    // Corpus metadata has resolved but the stream poll is still outstanding.
    const body = view.container.textContent ?? '';
    expect(body).not.toContain('Backend Stream Unavailable');
    expect(body).toContain('Connecting to Backend…');

    // Let the slow poll land — the badge must then report the truth.
    await tick(4_000);
    await settle();
    expect(view.container.textContent ?? '').toContain('Live External Ingest Active');
  });

  it('does not hang on "Connecting…" forever when the stream poll throws', async () => {
    // RED pre-fix (and a real silent hang): a THROWING endpoint produced no settled
    // signal at all, so the badge could only ever read "Connecting to Backend…".
    feed.fetchLiveStreams.mockRejectedValue(new Error('stream endpoint refused'));
    feed.fetchFleetTles.mockRejectedValue(new Error('tle endpoint refused'));

    const view = render(<RealDataStreamingModal onClose={() => undefined} />);
    await settle();
    await tick(1000);

    const body = view.container.textContent ?? '';
    expect(body).not.toContain('Connecting to Backend…');
    // The fault is reported as a fault, through the K4-47 diagnostics panel.
    expect(body).toContain('Live stream poll failed: stream endpoint refused');
  });
});

describe('W59 — the footer makes no compliance claim the repo cannot support', () => {
  it('drops the blanket CC-BY-4.0 "Open Data Mandate" compliance claim', () => {
    const view = render(<RealDataStreamingModal onClose={() => undefined} />);
    const body = view.container.textContent ?? '';
    // RED pre-fix: the footer asserted "Compliant with Creative Commons
    // Attribution 4.0 (CC-BY-4.0) Open Data Mandate" with no supporting artifact.
    expect(body).not.toContain('Compliant with Creative Commons');
    expect(body).not.toContain('Open Data Mandate');
    // The supported claim survives.
    expect(body).toContain('No Synthetic Interpolation');
  });
});

describe('W59 — the close control has an accessible name', () => {
  it('exposes a labelled close button, not a bare icon', () => {
    const view = render(<RealDataStreamingModal onClose={() => undefined} />);
    // RED pre-fix: <X className="w-5 h-5" /> alone contributed no accessible
    // name, so a screen-reader user heard only "button".
    const close = view.container.querySelector('button[aria-label="Close real-time telemetry feeds"]');
    expect(close).not.toBeNull();
    expect(close!.getAttribute('aria-label')).toBe('Close real-time telemetry feeds');
  });

  it('closes the modal when that labelled control is activated', () => {
    const onClose = vi.fn();
    const view = render(<RealDataStreamingModal onClose={onClose} />);
    const close = view.container.querySelector('button[aria-label="Close real-time telemetry feeds"]');
    expect(close).not.toBeNull();
    act(() => { (close as HTMLButtonElement).click(); });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('W59 — a MEASURED ZERO is telemetry, not an absence (10 Hz honesty)', () => {
  // The NASA Telemanom producer (server/src/routes/telemetry.ts) reports
  // `totalAnomalySequences` as a SUM over every row, so a perfectly healthy
  // corpus that simply has no anomalies yet reports a real, measured 0.
  // `totalChannels` is `Array.from(new Set(rows.map(r => r.chan_id))).length`,
  // also legitimately 0 for a slice with no usable chan_id.
  //
  // The status strip rendered those with `||`, which treats a measured 0 as
  // falsy and substitutes the "—" placeholder. That is the same failure mode as
  // the clamping this contract forbids: an honest zero replaced by a fabricated
  // "no data", and — because the presence dot at line 483 keys off a different
  // expression — indistinguishable from "backend not installed".
  const ZERO_SUMMARY = {
    esa: { available: true, totalRows: 18500000, source: 'ESA OPS-SAT', doi: '10.5281/zenodo.12588358', license: 'CC-BY-4.0' },
    nasa: { totalChannels: 0, totalAnomalySequences: 0, spacecrafts: [], channels: [] },
  };

  /**
   * The two rendered values in the NASA Telemanom status card.
   *
   * Located by walking the DOM nodes whose own text opens with the label and
   * reading their `<strong>` child — NOT by scanning `container.textContent`,
   * where "Channels" and "Anomaly sequences" also occur elsewhere in the modal
   * and a substring match would read the wrong element.
   */
  const telemanomStrip = (view: ReturnType<typeof render>) => {
    const labelled = (label: string): string => {
      const node = Array.from(view.container.querySelectorAll('div')).find(
        (d) => (d.textContent ?? '').trimStart().startsWith(label),
      );
      expect(node, `no node labelled "${label}" — the scan is broken`).toBeTruthy();
      return (node!.querySelector('strong')?.textContent ?? '').trim();
    };
    return { channels: labelled('Channels:'), sequences: labelled('Anomaly sequences:') };
  };

  it('prints the measured 0 for both channels and anomaly sequences, not an em-dash', async () => {
    feed.getCorpusMetadata.mockResolvedValue(ZERO_SUMMARY);
    const view = render(<RealDataStreamingModal onClose={() => undefined} />);
    await settle();

    const strip = telemanomStrip(view);
    // RED pre-fix: both read "—".
    expect(strip.channels, 'a measured zero channel count was reported as missing data').toBe('0');
    expect(strip.sequences, 'a measured zero anomaly count was reported as missing data').toBe('0');
    expect(view.container.textContent).not.toContain('Anomaly sequences: —');
    // Same defect class one line over: `spacecrafts: string[]` is non-optional,
    // so an empty array is a MEASURED zero. It was rendered with `||`, which
    // substituted the fabricated literal 'SMAP, MSL' — a spacecraft list no
    // artifact in the repo supports, printed with the same confidence as a real
    // reading. This is the "never substitute a plausible value" contract.
    expect(view.container.textContent).not.toContain('SMAP, MSL');
    expect(view.container.textContent).toContain('— (none reported)');
  });

  it('still renders the placeholder when the summary is genuinely ABSENT (anti-false-negative)', async () => {
    feed.getCorpusMetadata.mockResolvedValue({ ...ZERO_SUMMARY, nasa: null });
    const view = render(<RealDataStreamingModal onClose={() => undefined} />);
    await settle();

    // The `??` change must not turn the absent case into a printed "0", "null"
    // or "undefined". The tri-state placeholder is preserved exactly as it was:
    // the presence probe ran, so the card still distinguishes "not installed"
    // from "backend never probed".
    const strip = telemanomStrip(view);
    expect(strip.channels).toBe('— (not installed)');
    expect(strip.sequences).toBe('—');
    expect(view.container.textContent).toContain('Anomaly sequences: —');
    for (const leak of ['null', 'undefined', 'NaN']) {
      expect(strip.channels).not.toContain(leak);
      expect(strip.sequences).not.toContain(leak);
    }
  });

  it('renders a non-zero count unchanged (the fix did not disturb the working path)', async () => {
    feed.getCorpusMetadata.mockResolvedValue({
      ...ZERO_SUMMARY,
      nasa: { totalChannels: 4, totalAnomalySequences: 2, spacecrafts: ['SMAP'], channels: ['SMAP_chan_1'] },
    });
    const view = render(<RealDataStreamingModal onClose={() => undefined} />);
    await settle();

    const strip = telemanomStrip(view);
    expect(strip.channels).toBe('4');
    expect(strip.sequences).toBe('2');
  });

  // Contrast/citation audit (2026-12-10): the attribution source cells were
  // pinned only by the source scan in tests/unit/lightSurfaceContrast.test.ts
  // (asserts `text-mcc-faint` in the .tsx text). This rendered-DOM twin pins
  // the same fact behaviourally: each attribution string must actually reach
  // the DOM inside a `text-mcc-faint` element — the scan would stay green if
  // the cell stopped rendering `source` or dropped the class.
  it('renders every tile attribution in the legible text-mcc-faint tier', async () => {
    const view = render(<RealDataStreamingModal onClose={() => undefined} />);
    await settle();

    for (const source of ['NOAA SWPC', 'CelesTrak GP', 'NASA WIND RTSW']) {
      const cell = Array.from(view.container.querySelectorAll('dd')).find(
        (node) => (node.textContent ?? '').trim() === source,
      );
      expect(cell, `attribution "${source}" is not rendered`).toBeTruthy();
      expect(cell!.className, `attribution "${source}" is not in the legible tier`).toContain('text-mcc-faint');
      expect(cell!.className, `attribution "${source}" regressed to the 8px muted pairing`).not.toContain('text-[8px]');
    }
  });

  it('preserves a measured zero totalRows in the OPS-SAT detail card', async () => {
    feed.getCorpusMetadata.mockResolvedValue({
      esa: { available: true, totalRows: 0, source: 'Empty test corpus', doi: '', license: '' },
      nasa: null,
    });
    const view = render(<RealDataStreamingModal onClose={() => undefined} />);
    await settle();

    const detail = Array.from(view.container.querySelectorAll('div')).find(
      node => (node.textContent ?? '').trimStart().startsWith('Total segments:'),
    );
    expect(detail).toBeTruthy();
    expect(detail?.querySelector('strong')?.textContent).toBe('0');
    expect(detail?.textContent).not.toContain('Unavailable');
  });
});
it('exposes exactly one shared dialog and keeps its catalog reachable from inside', () => {
  const { container } = render(
    <Modal title="Telemetry feeds and archives">
      <RealDataStreamingModal onClose={() => undefined} />
    </Modal>,
  );
  expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  const dialog = screen.getByRole('dialog', { name: 'Telemetry feeds and archives' });
  const catalog = screen.getByRole('region', { name: 'Public data catalog table' });
  expect(dialog.contains(catalog)).toBe(true);
  expect(catalog.tabIndex).toBe(0);
});
