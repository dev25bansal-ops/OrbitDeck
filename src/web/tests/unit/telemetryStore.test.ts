/**
 * D24: telemetryStore test depth.
 * Covers initial state, _setSnapshot, _reset, selectors,
 * refreshTelemetrySnapshot (success/failure/null), in-flight guard,
 * and version incrementing.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  useTelemetryStore,
  selectKp,
  selectXray,
  selectSolarWind,
  selectF107,
  selectTles,
  selectTelemetryVersion,
  refreshTelemetrySnapshot,
  isTelemetryRefreshInFlight,
  TELEMETRY_POLL_MS,
} from '../../src/state/telemetryStore';

// Mock the live telemetry service
vi.mock('../../src/services/liveTelemetryService', () => ({
  liveTelemetryService: {
    fetchLiveStreams: vi.fn(),
  },
}));

import { liveTelemetryService } from '../../src/services/liveTelemetryService';

describe('D24: initial state', () => {
  beforeEach(() => {
    useTelemetryStore.getState()._reset();
  });

  it('starts with version 0 and null fields', () => {
    const s = useTelemetryStore.getState().snapshot;
    expect(s.version).toBe(0);
    expect(s.kp).toBeNull();
    expect(s.xray).toBeNull();
    expect(s.solarWind).toBeNull();
    expect(s.f107).toBeNull();
    expect(s.tles).toBeNull();
    expect(s.fetchedAt).toBeNull();
  });

  it('TELEMETRY_POLL_MS is 5000', () => {
    expect(TELEMETRY_POLL_MS).toBe(5000);
  });
});

describe('D24: _setSnapshot', () => {
  beforeEach(() => {
    useTelemetryStore.getState()._reset();
  });

  it('updates the store with new data', () => {
    const next = {
      version: 1, kp: { value: 5.3 }, xray: null, solarWind: null,
      f107: null, tles: null, fetchedAt: '2026-01-01T00:00:00Z',
    };
    useTelemetryStore.getState()._setSnapshot(next as never);
    expect(useTelemetryStore.getState().snapshot.version).toBe(1);
    expect(useTelemetryStore.getState().snapshot.kp).toEqual({ value: 5.3 });
  });

  it('replaces the entire snapshot (not merge)', () => {
    useTelemetryStore.getState()._setSnapshot({
      version: 1, kp: { v: 1 }, xray: { v: 2 }, solarWind: null,
      f107: null, tles: null, fetchedAt: 'x',
    } as never);
    useTelemetryStore.getState()._setSnapshot({
      version: 2, kp: null, xray: null, solarWind: null,
      f107: null, tles: null, fetchedAt: 'y',
    } as never);
    expect(useTelemetryStore.getState().snapshot.kp).toBeNull();
  });
});

describe('D24: _reset', () => {
  it('returns to initial empty state', () => {
    useTelemetryStore.getState()._setSnapshot({
      version: 99, kp: { v: 1 }, xray: null, solarWind: null,
      f107: null, tles: null, fetchedAt: 'x',
    } as never);
    useTelemetryStore.getState()._reset();
    expect(useTelemetryStore.getState().snapshot.version).toBe(0);
    expect(useTelemetryStore.getState().snapshot.kp).toBeNull();
  });
});

describe('D24: selectors', () => {
  beforeEach(() => {
    useTelemetryStore.getState()._reset();
  });

  it('selectKp returns the kp slice', () => {
    useTelemetryStore.getState()._setSnapshot({
      version: 1, kp: { value: 7 }, xray: null, solarWind: null,
      f107: null, tles: null, fetchedAt: null,
    } as never);
    expect(selectKp(useTelemetryStore.getState())).toEqual({ value: 7 });
  });

  it('selectTelemetryVersion returns the version number', () => {
    useTelemetryStore.getState()._setSnapshot({
      version: 42, kp: null, xray: null, solarWind: null,
      f107: null, tles: null, fetchedAt: null,
    } as never);
    expect(selectTelemetryVersion(useTelemetryStore.getState())).toBe(42);
  });

  it('selectXray/selectSolarWind/selectF107/selectTles return their slices', () => {
    useTelemetryStore.getState()._setSnapshot({
      version: 1, kp: null, xray: 'X', solarWind: 'W',
      f107: 'F', tles: 'T', fetchedAt: null,
    } as never);
    const s = useTelemetryStore.getState();
    expect(selectXray(s)).toBe('X');
    expect(selectSolarWind(s)).toBe('W');
    expect(selectF107(s)).toBe('F');
    expect(selectTles(s)).toBe('T');
  });
});

describe('D24: refreshTelemetrySnapshot', () => {
  beforeEach(() => {
    useTelemetryStore.getState()._reset();
    vi.mocked(liveTelemetryService.fetchLiveStreams).mockReset();
  });

  it('updates store on successful fetch', async () => {
    vi.mocked(liveTelemetryService.fetchLiveStreams).mockResolvedValue({
      kp: { value: 3 }, xray: { cls: 'C1' }, solarWind: { speed: 400 },
      f107: { flux: 150 }, tles: [{ id: 'ISS' }],
    } as never);

    await refreshTelemetrySnapshot();
    const s = useTelemetryStore.getState().snapshot;
    expect(s.version).toBe(1);
    expect(s.kp).toEqual({ value: 3 });
    expect(s.fetchedAt).toBeTruthy();
  });

  it('increments version on each successful refresh', async () => {
    vi.mocked(liveTelemetryService.fetchLiveStreams).mockResolvedValue({
      kp: null, xray: null, solarWind: null, f107: null, tles: null,
    } as never);

    await refreshTelemetrySnapshot();
    await refreshTelemetrySnapshot();
    expect(useTelemetryStore.getState().snapshot.version).toBe(2);
  });

  it('does not update store when fetch returns null', async () => {
    vi.mocked(liveTelemetryService.fetchLiveStreams).mockResolvedValue(null as never);
    await refreshTelemetrySnapshot();
    expect(useTelemetryStore.getState().snapshot.version).toBe(0);
  });

  it('WEB-B21: in-flight guard prevents overlapping refreshes', async () => {
    let callCount = 0;
    vi.mocked(liveTelemetryService.fetchLiveStreams).mockImplementation(async () => {
      callCount++;
      await new Promise((r) => setTimeout(r, 50));
      return { kp: null, xray: null, solarWind: null, f107: null, tles: null } as never;
    });

    // Fire two refreshes concurrently
    const p1 = refreshTelemetrySnapshot();
    const p2 = refreshTelemetrySnapshot(); // should be skipped (in-flight)
    await Promise.all([p1, p2]);

    expect(callCount).toBe(1); // only one actual fetch
  });

  it('isTelemetryRefreshInFlight reflects the guard state AND the guard engaged', async () => {
    // K5-15: the old version asserted the flag was false BEFORE and AFTER, which is
    // exactly what a build whose guard never engages also reports. callCount is the
    // observable that distinguishes the two.
    let callCount = 0;
    vi.mocked(liveTelemetryService.fetchLiveStreams).mockImplementation(async () => {
      callCount += 1;
      expect(isTelemetryRefreshInFlight()).toBe(true);
      return { kp: null, xray: null, solarWind: null, f107: null, tles: null } as never;
    });

    expect(isTelemetryRefreshInFlight()).toBe(false);
    const first = refreshTelemetrySnapshot();
    const second = refreshTelemetrySnapshot(); // must be skipped by the guard
    await Promise.all([first, second]);

    expect(isTelemetryRefreshInFlight()).toBe(false);
    expect(callCount, 'the overlapping refresh must never reach the network').toBe(1);
  });
});
