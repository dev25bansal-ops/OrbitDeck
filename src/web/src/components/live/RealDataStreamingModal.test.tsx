/**
 * K4-16 + K4-47 (2026-10-02, S2) — RealDataStreamingModal must describe the OPS-SAT feed with the
 * state the feed contract actually exposes, and must never lose a request fault.
 *
 * The load-bearing fact is `liveTelemetryService.getNextEsaTelemetryFrame()` (service lines
 * 412-451): it NEVER rejects. A dead backend or an empty row cache resolves a frame whose
 * `channel` is the in-band sentinel 'NODATA' (:428/:440) or 'ERROR' (:449), stamped with a
 * locally generated `new Date().toISOString()`. Only a real corpus row (:442-447) carries the
 * OPS-SAT acquisition time. So after one 500 ms tick `esaFeed` is non-null even with the backend
 * down — which is why the pre-fix `Frame Verified · Backend Stream Active` was unconditional AND
 * why the row's proposed "gate on `esaFeed`" would have kept printing it one tick later.
 *
 * Every test below names the input that makes it RED against the pre-fix bytes
 * (backup/S2/RealDataStreamingModal.tsx.bak):
 *  - NODATA / ERROR sentinel ticks -> pre-fix printed the unconditional verified/active status,
 *    the sentinel's local wall clock as "Sync Timestamp", `Frames received: 1`, and a fabricated
 *    `Engineering Value: 0.000000` / `Anomaly Label: Nominal (0)`.
 *  - real frame -> control. The gate must go GREEN here, otherwise the fix is a false negative
 *    (a new operator-facing bug), so this test proves the status is not constant-false.
 *  - rejected probe / rejected 30 s poll / null ESA-ADB catalog -> pre-fix had no `.catch`, so
 *    nothing was rendered and the rejection escaped.
 *  - settled metadata with no frame yet -> pre-fix said `Connecting...` forever.
 *
 * Determinism: the feed service is mocked at the module boundary (no fetch, no socket, no
 * network) and all polling runs on fake timers with the clock pinned, so a slow machine cannot
 * reorder a tick and no assertion depends on wall-clock timing. The component itself is NOT
 * mocked, so its real landmarks (`role="alert"`) stay assertable.
 *
 * Gate policy (house rule, see CCSDSPacketInspectorModal.test.tsx): ZERO jest-dom matchers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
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
    opssatCacheIsFresh: vi.fn().mockReturnValue(true), // FIFTH INPUT: default = fresh
  },
  probeDatasetPresence: feed.probeDatasetPresence,
}));

/** A real corpus frame: mission acquisition time, usable value, real anomaly label. */
const REAL_FRAME = {
  channel: 'ADCS_WHEEL_SPEED',
  timestamp: '2024-05-01T08:13:27.000Z',
  value: 4212.5,
  isAnomaly: false,
};

/** The two shapes the service produces when there is no telemetry — note the local clock. */
const noRowsFrame = () => ({ channel: 'NODATA', timestamp: new Date().toISOString(), value: 0, isAnomaly: false });
const failedFrame = () => ({ channel: 'ERROR', timestamp: new Date().toISOString(), value: 0, isAnomaly: false });

const HEALTHY_PRESENCE = {
  opssat: true, telemanom: true, esaadb: true, probed: true,
  reasons: { opssat: undefined, telemanom: undefined, esaadb: undefined },
};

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

function mount() {
  const view = render(<RealDataStreamingModal onClose={() => undefined} />);
  return view;
}

async function mountAndSettle() {
  const view = mount();
  await settle();
  return { view, text: () => view.container.textContent ?? '' };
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
  // Every other feed is primed here; the labels feed must be too, or the modal's
  // `.then()` runs on `undefined` and every test in the file fails on a fixture
  // omission rather than on the behaviour it is checking.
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

describe('K4-16 — the OPS-SAT status line only claims what the feed can prove', () => {
  it('prints "no usable row", not a verified stream, when the reader returns the NODATA sentinel', async () => {
    feed.getNextEsaTelemetryFrame.mockResolvedValue(noRowsFrame());
    const { text } = await mountAndSettle();
    await tick(500);

    const body = text();
    expect(body).not.toContain('Frame Verified');
    expect(body).not.toContain('Backend Stream Active');
    expect(body).toContain('last request returned NODATA');
    // RED pre-fix: the sentinel's locally generated clock was printed as the sync time,
    // and the sentinel tick was counted as a received frame.
    expect(body).toMatch(/Sync Timestamp: —/);
    expect(body).toContain('Frames received: 0');
  });

  it('labels a failed request as failed and withholds the fabricated reading and anomaly label', async () => {
    feed.getNextEsaTelemetryFrame.mockResolvedValue(failedFrame());
    const { text } = await mountAndSettle();
    await tick(500);

    const body = text();
    expect(body).toContain('last backend frame request failed');
    expect(body).not.toContain('Frame Verified');
    // RED pre-fix: `Engineering Value: 0.000000` and `Anomaly Label: Nominal (0)` — the
    // sentinel's placeholder zero presented as a calibrated reading.
    expect(body).toContain('Engineering Value: —');
    expect(body).toContain('Anomaly Label: —');
    expect(body).not.toContain('Nominal (0)');
  });

  it('keeps claiming an accepted frame and the corpus acquisition time for a real frame (control)', async () => {
    const { text } = await mountAndSettle();
    await tick(500);

    const body = text();
    // The gate must go green here — a status line that only ever says "failed" would be a new
    // operator-facing bug, so this is the anti-false-negative control.
    expect(body).toContain(`Sync Timestamp: ${REAL_FRAME.timestamp}`);
    expect(body).toContain('last request accepted');
    expect(body).toContain('Frames received: 1');
    expect(body).toContain(`Engineering Value: ${REAL_FRAME.value.toFixed(6)}`);
    expect(body).not.toContain('last request returned NODATA');
  });

  it('says nothing is confirmed during the pre-request window instead of asserting an active stream', async () => {
    const { text } = await mountAndSettle();

    const body = text();
    expect(body).not.toContain('Frame Verified');
    expect(body).toContain('backend ingest unconfirmed');
    expect(body).toMatch(/Sync Timestamp: —/);
  });

  it('reports the last request only — a real frame followed by a failed one flips to failed', async () => {
    const { text } = await mountAndSettle();
    await tick(500);
    expect(text()).toContain('last request accepted');

    feed.getNextEsaTelemetryFrame.mockResolvedValue(failedFrame());
    await tick(500);
    expect(text()).toContain('last backend frame request failed');
    // The count of real frames survives the bad tick; it does not reset or keep climbing.
    expect(text()).toContain('Frames received: 1');
  });
});

describe('K4-47 — no request fault is lost, and "no frames" is a state the operator can see', () => {
  it('renders a rejected presence probe as a persistent alert instead of an uncaught rejection', async () => {
    feed.probeDatasetPresence.mockRejectedValue(new Error('probe socket hung up'));
    const { view, text } = await mountAndSettle();

    // RED pre-fix: `probeDatasetPresence().then(setPresence)` had no handler — nothing rendered.
    expect(text()).toContain('Dataset presence probe failed: probe socket hung up');
    const alerts = view.getAllByRole('alert');
    expect(alerts.some(node => (node.textContent ?? '').includes('Dataset presence probe'))).toBe(true);

    // Persistent: the 30 s poll succeeding used to clear `streamError`; it must not erase this.
    await tick(30000);
    expect(text()).toContain('Dataset presence probe failed: probe socket hung up');
  });

  /**
   * THE MISSING LAST STEP THIS PINS. `labels.csv`, the `/esaadb-labels` route
   * and `fetchEsaAdbLabels()` all existed; nothing called the client method, so
   * the modal printed "Anomalous intervals: labels.csv" and never showed one.
   *
   * Non-vacuity: with the fetch removed the label block reads "unavailable",
   * which is exactly the state the product shipped in.
   */
  it('renders ESA-ADB ground-truth labels, and calls them history not a rehearsal score', async () => {
    feed.fetchEsaAdbLabels.mockResolvedValue({
      totalLabels: 3589,
      rows: [{ ID: 'id_1', Channel: 'channel_1', StartTime: '2004-12-01T20:42:15.429Z', EndTime: '2004-12-08T22:55:45.429Z' }],
    });
    const { text } = await mountAndSettle();

    expect(text()).toContain('Ground-truth anomaly labels');
    expect(text()).toContain('3,589');
    // The distinction that keeps this honest: annotations of what happened on
    // ESA's spacecraft are not evidence that a trainee performed well.
    expect(text()).toContain('history, not a rehearsal score');
  });

  /**
   * THE GAP, SHOWN RATHER THAN ASSERTED IN PROSE.
   *
   * The adoption guide claimed "78% of ESA's anomalies are multivariate
   * subsequences" while nothing in the product displayed it. Non-vacuity: with
   * the coverage panel removed the block reads "unavailable", which is what
   * shipped, so the first assertion goes RED.
   *
   * The percentages are derived from the counts, not echoed: 153/196 -> 78 and
   * 31/196 -> 16. Passing the same numbers back would let a broken ratio ship.
   */
  it('shows the measured modelling gap from the taxonomy, not a hardcoded percentage', async () => {
    feed.fetchEsaAdbTaxonomy.mockResolvedValue({
      source: 'ESA ADB Mission 1 Anomaly Taxonomy',
      license: 'CC-BY-3.0 IGO',
      doi: '10.5281/zenodo.12528696',
      totalTypes: 200,
      fullyTagged: 196,
      byCategory: { Anomaly: 118, 'Rare Event': 78, 'Communication Gap': 4 },
      byDimensionality: { Multivariate: 164, Univariate: 32 },
      byLocality: { Global: 113, Local: 83 },
      byLength: { Subsequence: 184, Point: 12 },
      shape: { multivariateSubsequence: 153, univariateSubsequence: 31, point: 12 },
    });
    const { text } = await mountAndSettle();

    const body = text();
    expect(body).toContain('Published anomalies and rehearsal coverage');
    expect(body).toContain('200 published anomaly types');
    // The ratio is computed in the component from 153/196 and 31/196.
    expect(body).toContain('78%');
    expect(body).toContain('(153 of 196)');
    expect(body).toContain('16%');
    expect(body).toContain('(31 of 196)');
    // The honest framing, not a bare stat.
    expect(body).toContain('Multivariate events are a coverage gap.');
  });

  it('says the taxonomy is unavailable rather than fabricating a ratio (control)', async () => {
    // The default fixture. The panel is present as a container but withholds
    // both the heading and any percentage, because a missing taxonomy means
    // "we do not know the gap", not "the gap is zero" and not "there is none".
    const { text } = await mountAndSettle();
    expect(text()).toContain('Anomaly taxonomy unavailable from the backend.');
    // No fabricated ratio when there is nothing to divide.
    expect(text()).not.toContain('78%');
    expect(text()).not.toContain('published anomaly types');
  });

  it('surfaces an ESA-ADB catalog answer of null, and says the DATASET is missing rather than hiding the section', async () => {
    feed.fetchEsaAdbCatalog.mockResolvedValue(null);
    const { text } = await mountAndSettle();

    // The original defect was the section vanishing silently. The first fix added a
    // diagnostic line but STILL hid the panel — which the second assertion below used
    // to pin. That is wrong: "this product cannot replay real flight telemetry" and
    // "this deployment has not loaded the dataset" are very different messages to a
    // builder, and only one of them is true.
    expect(text()).toContain('ESA-ADB catalog request returned no catalog');
    expect(text()).toContain('ESA Anomaly Dataset');
    expect(text()).toContain('Dataset not installed on this deployment');
  });

  it('catches a rejected live-stream poll on both the mount call and the interval', async () => {
    feed.fetchLiveStreams.mockRejectedValue(new Error('stream poll threw'));
    const { text } = await mountAndSettle();
    await tick(30000);

    // RED pre-fix: `loadStreams()` was fire-and-forget from the interval, so the rejection was
    // dropped on the floor and the header kept its last known state.
    expect(text()).toContain('Live stream poll failed: stream poll threw');
  });

  it('replaces the permanent "Connecting..." with a no-frames-received state once metadata settled', async () => {
    const { text } = await mountAndSettle();

    // Metadata has resolved (isLoading false) and no frame has been received yet.
    // RED pre-fix: the card read `Connecting...` for the rest of the session.
    expect(text()).not.toContain('Connecting...');
    expect(text()).toContain('No frame received yet');
  });

  it('shows the reader own sentinel as the channel instead of a spinner when no row exists', async () => {
    feed.getNextEsaTelemetryFrame.mockResolvedValue(noRowsFrame());
    const { text } = await mountAndSettle();
    await tick(500);

    expect(text()).toContain('Channel: NODATA');
    expect(text()).not.toContain('Connecting...');
  });

  it('renders no fault panel at all when every request answered (control)', async () => {
    const { text } = await mountAndSettle();
    await tick(500);

    expect(text()).not.toContain('Feed request faults this session');
  });
});
