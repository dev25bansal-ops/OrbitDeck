import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  useTelemetryStore,
  selectKp,
  selectXray,
  selectSolarWind,
  selectF107,
  selectTles,
  selectTelemetryVersion,
  refreshTelemetrySnapshot,
  TELEMETRY_POLL_MS,
  type TelemetrySnapshot,
} from '../../src/state/telemetryStore';
import type { LiveStreamData } from '../../src/services/liveTelemetryService';

// W31: Zustand telemetry store — the app-boot polling pipeline (A-01).
// The store is a module singleton, so every test resets through _reset() to
// keep cases order-independent.

function sampleStream(overrides: Partial<LiveStreamData> = {}): LiveStreamData {
  return {
    status: 'ok',
    kp: {
      latest: { kp: 3.3, timestamp: '2026-09-01 12:00' },
      history: [{ kp: 2.1, timestamp: '2026-09-01 09:00' }],
      fetchedAt: '2026-09-01T12:00:05Z',
    },
    xray: {
      latest: { fluxClass: 'B', fluxMagnitude: 2.4e-7, timestamp: '2026-09-01T12:00:00Z' },
      history: [],
      fetchedAt: '2026-09-01T12:00:05Z',
    },
    solarWind: null,
    f107: null,
    tles: null,
    ...overrides,
  };
}

function stubFetchJson(payload: unknown, ok = true) {
  const fetchMock = vi.fn(async () => ({ ok, json: async () => payload }) as unknown as Response);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  useTelemetryStore.getState()._reset();
});

describe('telemetryStore initial shape (W31)', () => {
  it('starts with the EMPTY_SNAPSHOT: version 0, every slice null', () => {
    useTelemetryStore.getState()._reset();
    const s = useTelemetryStore.getState().snapshot;
    expect(s).toEqual({
      version: 0,
      kp: null,
      xray: null,
      solarWind: null,
      f107: null,
      tles: null,
      fetchedAt: null,
    } satisfies TelemetrySnapshot);
  });

  it('exposes per-slice selectors that read from the snapshot', () => {
    useTelemetryStore.getState()._reset();
    const state = useTelemetryStore.getState();
    expect(selectKp(state)).toBeNull();
    expect(selectXray(state)).toBeNull();
    expect(selectSolarWind(state)).toBeNull();
    expect(selectF107(state)).toBeNull();
    expect(selectTles(state)).toBeNull();
    expect(selectTelemetryVersion(state)).toBe(0);
  });

  it('keeps the documented 5 s polling cadence (A-01 parity with the old useEffect)', () => {
    expect(TELEMETRY_POLL_MS).toBe(5000);
  });
});

describe('telemetryStore refreshTelemetrySnapshot (W31, fetch stubbed via vi.stubGlobal)', () => {
  it('writes a fetched payload into the store and bumps version', async () => {
    useTelemetryStore.getState()._reset();
    stubFetchJson(sampleStream());

    await refreshTelemetrySnapshot();

    const s = useTelemetryStore.getState().snapshot;
    expect(s.version).toBe(1);
    expect(s.kp?.latest.kp).toBe(3.3);
    expect(s.xray?.latest.fluxClass).toBe('B');
    // fetchedAt is stamped at write time — only its ISO-ness is asserted (no Date.now pinning).
    expect(typeof s.fetchedAt).toBe('string');
    expect(Number.isNaN(Date.parse(s.fetchedAt as string))).toBe(false);
    expect((s.fetchedAt as string).endsWith('Z')).toBe(true);

    // Selectors see the new slices.
    const state = useTelemetryStore.getState();
    expect(selectKp(state)?.latest.kp).toBe(3.3);
    expect(selectXray(state)?.latest.fluxMagnitude).toBeCloseTo(2.4e-7, 15);
    expect(selectTelemetryVersion(state)).toBe(1);
  });

  it('increments version on every refresh so null->value transitions still re-render', async () => {
    useTelemetryStore.getState()._reset();
    // First fetch has no solar wind; second one adds it (a null->value slice change).
    let payload: LiveStreamData = sampleStream();
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => payload }) as unknown as Response));

    await refreshTelemetrySnapshot();
    const v1 = useTelemetryStore.getState().snapshot.version;
    expect(v1).toBe(1);
    expect(useTelemetryStore.getState().snapshot.solarWind).toBeNull();

    payload = sampleStream({
      solarWind: {
        latest: { density: 5.2, speed: 412, temperature: 91000, timestamp: '2026-09-01T12:05:00Z' },
        history: [],
        fetchedAt: '2026-09-01T12:05:05Z',
      },
    });
    await refreshTelemetrySnapshot();

    const s = useTelemetryStore.getState().snapshot;
    expect(s.version).toBe(2);
    expect(s.solarWind?.latest.speed).toBe(412);
    // The untouched slices survive the overwrite (the store replaces the whole snapshot,
    // so anything the service returns null for is null again — kp came back unchanged here).
    expect(s.kp?.latest.kp).toBe(3.3);
  });

  it('error path: failed fetch keeps the last-good snapshot (version untouched)', async () => {
    useTelemetryStore.getState()._reset();
    stubFetchJson(sampleStream());
    await refreshTelemetrySnapshot();
    const good = useTelemetryStore.getState().snapshot;
    expect(good.version).toBe(1);

    // Backend down: fetchLiveStreams catches and returns null -> refresh must be a no-op.
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('network down'); }));

    await refreshTelemetrySnapshot();

    const after = useTelemetryStore.getState().snapshot;
    expect(after).toEqual(good);
    expect(after.version).toBe(1);
    expect(after.kp?.latest.kp).toBe(3.3);
  });

  it('error path: non-ok HTTP response keeps the last-good snapshot', async () => {
    useTelemetryStore.getState()._reset();
    stubFetchJson(sampleStream());
    await refreshTelemetrySnapshot();

    stubFetchJson({ unexpected: 'shape' }, /* ok = */ false);
    await refreshTelemetrySnapshot();

    const s = useTelemetryStore.getState().snapshot;
    expect(s.version).toBe(1);
    expect(s.kp?.latest.kp).toBe(3.3);
  });

  it('never touches the store when the service yields nothing on a fresh store', async () => {
    useTelemetryStore.getState()._reset();
    stubFetchJson(sampleStream(), false);
    await refreshTelemetrySnapshot();
    expect(useTelemetryStore.getState().snapshot).toEqual({
      version: 0, kp: null, xray: null, solarWind: null, f107: null, tles: null, fetchedAt: null,
    });
  });
});

describe('telemetryStore _setSnapshot / _reset lifecycle (W31)', () => {
  it('_setSnapshot writes whatever the lifecycle effect hands it (no validation layer)', () => {
    useTelemetryStore.getState()._reset();
    const next: TelemetrySnapshot = {
      version: 7,
      kp: null,
      xray: null,
      solarWind: null,
      f107: null,
      tles: null,
      fetchedAt: '2026-09-05T00:00:00.000Z',
    };
    useTelemetryStore.getState()._setSnapshot(next);
    expect(useTelemetryStore.getState().snapshot).toBe(next); // same reference — plain set()
  });

  it('_reset restores the exact empty snapshot', async () => {
    useTelemetryStore.getState()._reset();
    stubFetchJson(sampleStream());
    await refreshTelemetrySnapshot();
    expect(useTelemetryStore.getState().snapshot.version).toBe(1);

    useTelemetryStore.getState()._reset();
    expect(useTelemetryStore.getState().snapshot.version).toBe(0);
    expect(selectKp(useTelemetryStore.getState())).toBeNull();
    expect(selectTles(useTelemetryStore.getState())).toBeNull();
  });
});
