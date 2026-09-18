import { create } from 'zustand';
import { liveTelemetryService, LiveStreamData } from '../services/liveTelemetryService';

/**
 * Telemetry store (A-01).
 *
 * Replaces the 5-second `useEffect` polling inside the 3D viewer with a single
 * Zustand store. The store is started once at app boot from a top-level effect
 * and pushes the latest Kp / X-ray / Solar Wind / F107 / TLE payload into the
 * store every POLL_MS ms. React components subscribe via selectors so only the
 * components that read a given slice re-render.
 *
 * Bump `version` on every successful update so even null->value transitions
 * trigger a re-render (selectors that only check `!= null` would otherwise
 * miss the first sample).
 */

export type TelemetrySnapshot = {
  version: number;
  kp: LiveStreamData['kp'];
  xray: LiveStreamData['xray'];
  solarWind: LiveStreamData['solarWind'];
  f107: LiveStreamData['f107'];
  tles: LiveStreamData['tles'];
  fetchedAt: string | null;
};

const EMPTY_SNAPSHOT: TelemetrySnapshot = {
  version: 0,
  kp: null,
  xray: null,
  solarWind: null,
  f107: null,
  tles: null,
  fetchedAt: null,
};

type TelemetryState = {
  snapshot: TelemetrySnapshot;
  /** Internal — exposed only for the lifecycle effect to call. */
  _setSnapshot: (next: TelemetrySnapshot) => void;
  _reset: () => void;
};

export const useTelemetryStore = create<TelemetryState>((set) => ({
  snapshot: EMPTY_SNAPSHOT,
  _setSnapshot: (next) => set({ snapshot: next }),
  _reset: () => set({ snapshot: EMPTY_SNAPSHOT }),
}));

/** Public selectors — preferred over reading `snapshot` directly so consumers
 *  get stable references when the slice they care about has not changed. */
export const selectKp = (s: TelemetryState) => s.snapshot.kp;
export const selectXray = (s: TelemetryState) => s.snapshot.xray;
export const selectSolarWind = (s: TelemetryState) => s.snapshot.solarWind;
export const selectF107 = (s: TelemetryState) => s.snapshot.f107;
export const selectTles = (s: TelemetryState) => s.snapshot.tles;
export const selectTelemetryVersion = (s: TelemetryState) => s.snapshot.version;

/** Polling cadence. Matches the previous 5 s `useEffect` interval so the
 *  aurora / X-ray shading cadence is unchanged. */
export const TELEMETRY_POLL_MS = 5000;

/**
 * Fetch the latest live-stream payload once and write it into the store.
 * Exposed as a plain function so it can be invoked from a top-level effect
 * (App.tsx) without baking lifecycle into the store itself.
 *
 * WEB-B21: the 5 s poll interval fires regardless of whether the previous
 * fetch has settled, so a slow/hung backend call used to pile up overlapping
 * requests. An in-flight guard now skips the tick while a refresh is pending;
 * the request itself is bounded by `AbortSignal.timeout(8000)` inside
 * `liveTelemetryService.fetchLiveStreams` so the guard can never wedge shut.
 */
let refreshInFlight = false;

/** WEB-B21: exposed for diagnostics/tests — true while a refresh is pending. */
export function isTelemetryRefreshInFlight(): boolean {
  return refreshInFlight;
}

export async function refreshTelemetrySnapshot(): Promise<void> {
  if (refreshInFlight) return;
  refreshInFlight = true;
  try {
    const data = await liveTelemetryService.fetchLiveStreams();
    if (!data) return;
    useTelemetryStore.getState()._setSnapshot({
      version: useTelemetryStore.getState().snapshot.version + 1,
      kp: data.kp,
      xray: data.xray,
      solarWind: data.solarWind,
      f107: data.f107,
      tles: data.tles,
      fetchedAt: new Date().toISOString(),
    });
  } finally {
    refreshInFlight = false;
  }
}