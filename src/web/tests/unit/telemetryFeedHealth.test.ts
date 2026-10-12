/**
 * W59/ISS-04 (Priority #4) — a stale live feed must be VISIBLE.
 *
 * ── The bug this pins ────────────────────────────────────────────────────
 * `liveTelemetryService.fetchLiveStreams` resolves to `null` for EVERY failure
 * mode — public datasets not installed, cache still warming on boot, 5xx,
 * timeout, or the gateway simply not running. `refreshTelemetrySnapshot` handled
 * that with `if (!data) return`.
 *
 * Keeping the last good sample is the correct DATA behaviour, but it was also
 * the only behaviour: the operator saw a frozen Kp index and a space-weather
 * HUD whose header badge read "NOAA GOES-18 Live Sync" — an unconditional
 * assertion of live data that the code could not support. For a training
 * console that is the worst failure mode available: a stale space-weather
 * reading is indistinguishable from a quiet Sun, and an instructor running a
 * storm scenario would reason about numbers that stopped updating minutes ago.
 *
 * These tests pin the three distinctions that matter:
 *   1. a failed poll keeps the last good SNAPSHOT (no data regression), and
 *   2. escalates to `stale` after the threshold, and
 *   3. `datasetsMissing` is only set when the gateway actually CONFIRMED it —
 *      an unreachable gateway must not be reported as a setup problem.
 */
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';

type Presence = {
  opssat: boolean;
  telemanom: boolean;
  esaadb: boolean;
  probed: boolean;
  reasons: { opssat?: string; telemanom?: string; esaadb?: string };
};

const presence = {
  all: {
    opssat: true,
    telemanom: true,
    esaadb: true,
    probed: true,
    reasons: {},
  } as Presence,
  noneInstalled: {
    opssat: false,
    telemanom: false,
    esaadb: false,
    probed: true,
    reasons: {
      opssat: 'Dataset not installed — see docs/installation.md §5',
      telemanom: 'Dataset not installed — see docs/installation.md §5',
    },
  } as Presence,
  /** The gateway never answered — probed stays false and the booleans are meaningless. */
  gatewayDown: {
    opssat: false,
    telemanom: false,
    esaadb: false,
    probed: false,
    reasons: {},
  } as Presence,
};

/** A payload shaped like a good /api/streams/live response. */
const GOOD = {
  kp: { latest: 3, source: 'noaa', fetchedAt: 1_700_000_000_000 },
  xray: { fluxClass: 'B', fluxMagnitude: 2.8e-7, source: 'noaa', fetchedAt: 1_700_000_000_000 },
  solarWind: { speedKmS: 418, source: 'noaa', fetchedAt: 1_700_000_000_000 },
  f107: { latest: { flux: 142.5 }, source: 'noaa', fetchedAt: 1_700_000_000_000 },
  tles: null,
};

describe('W59/ISS-04 — the live-feed health signal', () => {
  let store: typeof import('../../src/state/telemetryStore');
  let service: { fetchLiveStreams: ReturnType<typeof vi.fn> };

  beforeEach(async () => {
    vi.resetModules();
    service = { fetchLiveStreams: vi.fn() };
    vi.doMock('../../src/services/liveTelemetryService', async () => {
      const actual = await vi.importActual<typeof import('../../src/services/liveTelemetryService')>(
        '../../src/services/liveTelemetryService',
      );
      return {
        ...actual,
        liveTelemetryService: { fetchLiveStreams: service.fetchLiveStreams },
        probeDatasetPresence: async () => presence.all,
      };
    });
    store = await import('../../src/state/telemetryStore');
  });

  afterEach(() => {
    vi.doUnmock('../../src/services/liveTelemetryService');
  });

  it('a successful poll marks the feed live and records the timestamp', async () => {
    service.fetchLiveStreams.mockResolvedValue(GOOD);
    await store.refreshTelemetrySnapshot();

    const { feed, snapshot } = store.useTelemetryStore.getState();
    expect(feed.live).toBe(true);
    expect(feed.stale).toBe(false);
    expect(feed.consecutiveFailures).toBe(0);
    expect(feed.lastSuccessAt).not.toBeNull();
    expect(snapshot.kp).not.toBeNull();
  });

  it('a failed poll KEEPS the last good snapshot (no data regression)', async () => {
    service.fetchLiveStreams.mockResolvedValue(GOOD);
    await store.refreshTelemetrySnapshot();
    const goodKp = store.useTelemetryStore.getState().snapshot.kp;

    service.fetchLiveStreams.mockResolvedValue(null);
    await store.refreshTelemetrySnapshot();

    // The data on screen must not blank out — that would be worse than stale.
    expect(store.useTelemetryStore.getState().snapshot.kp).toEqual(goodKp);
  });

  it('escalates to stale after the named failure threshold, not before', async () => {
    service.fetchLiveStreams.mockResolvedValue(null);

    await store.refreshTelemetrySnapshot();
    // One failure is not yet stale — it rides out a single slow request.
    expect(store.useTelemetryStore.getState().feed.stale).toBe(false);
    expect(store.useTelemetryStore.getState().feed.consecutiveFailures).toBe(1);

    for (let i = 1; i < store.TELEMETRY_STALE_AFTER_FAILURES; i++) {
      await store.refreshTelemetrySnapshot();
    }
    expect(store.useTelemetryStore.getState().feed.stale).toBe(true);
    expect(store.useTelemetryStore.getState().feed.live).toBe(false);
  });

  it('recovers to live when polling resumes, clearing the failure count', async () => {
    service.fetchLiveStreams.mockResolvedValue(null);
    await store.refreshTelemetrySnapshot();
    await store.refreshTelemetrySnapshot();
    expect(store.useTelemetryStore.getState().feed.stale).toBe(true);

    service.fetchLiveStreams.mockResolvedValue(GOOD);
    await store.refreshTelemetrySnapshot();

    const { feed } = store.useTelemetryStore.getState();
    expect(feed.live).toBe(true);
    expect(feed.stale).toBe(false);
    expect(feed.consecutiveFailures).toBe(0);
  });

  it('does NOT report datasetsMissing when the gateway never answered', async () => {
    // probed:false means the probe itself failed. Blaming the user's dataset
    // setup for a backend outage is precisely the misdiagnosis ISS-04 removes.
    vi.doMock('../../src/services/liveTelemetryService', async () => {
      const actual = await vi.importActual<typeof import('../../src/services/liveTelemetryService')>(
        '../../src/services/liveTelemetryService',
      );
      return {
        ...actual,
        liveTelemetryService: { fetchLiveStreams: service.fetchLiveStreams },
        probeDatasetPresence: async () => presence.gatewayDown,
      };
    });
    vi.resetModules();
    const fresh = await import('../../src/state/telemetryStore');

    await fresh.refreshDatasetPresence();
    expect(fresh.useTelemetryStore.getState().feed.datasetsMissing).toBe(false);
  });

  it('reports datasetsMissing when the gateway CONFIRMS none are installed', async () => {
    vi.doMock('../../src/services/liveTelemetryService', async () => {
      const actual = await vi.importActual<typeof import('../../src/services/liveTelemetryService')>(
        '../../src/services/liveTelemetryService',
      );
      return {
        ...actual,
        liveTelemetryService: { fetchLiveStreams: service.fetchLiveStreams },
        probeDatasetPresence: async () => presence.noneInstalled,
      };
    });
    vi.resetModules();
    const fresh = await import('../../src/state/telemetryStore');

    await fresh.refreshDatasetPresence();
    expect(fresh.useTelemetryStore.getState().feed.datasetsMissing).toBe(true);
  });

  it('a later successful poll clears datasetsMissing (mid-session dataset install)', async () => {
    vi.doMock('../../src/services/liveTelemetryService', async () => {
      const actual = await vi.importActual<typeof import('../../src/services/liveTelemetryService')>(
        '../../src/services/liveTelemetryService',
      );
      return {
        ...actual,
        liveTelemetryService: { fetchLiveStreams: service.fetchLiveStreams },
        probeDatasetPresence: async () => presence.noneInstalled,
      };
    });
    vi.resetModules();
    const fresh = await import('../../src/state/telemetryStore');

    await fresh.refreshDatasetPresence();
    expect(fresh.useTelemetryStore.getState().feed.datasetsMissing).toBe(true);

    // Someone runs the installer while the console is open.
    service.fetchLiveStreams.mockResolvedValue(GOOD);
    await fresh.refreshTelemetrySnapshot();

    expect(fresh.useTelemetryStore.getState().feed.datasetsMissing).toBe(false);
    expect(fresh.useTelemetryStore.getState().feed.live).toBe(true);
  });
});
