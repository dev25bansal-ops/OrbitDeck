/**
 * M02 (2026-09-18): useMissionClock — React slice over the missionClock
 * module singleton (same useSyncExternalStore pattern as twinStoreHooks, but
 * against the INDEPENDENT 1 Hz mission clock, not the 10 Hz physics tick).
 *
 * The store's snapshot object is only replaced when a published change
 * occurs (actions or a driver tick whose derived values actually moved), so
 * `getSnapshot` is referentially stable between commits — the requirement
 * useSyncExternalStore imposes. The view (snapshot + pre-formatted strings)
 * is memoised on the snapshot identity, keeping consumer re-renders at 1 Hz
 * at most.
 */
import { useMemo, useSyncExternalStore } from 'react';
import {
  missionClock,
  formatMet,
  formatTminus,
  formatClockHMS,
  type MissionClockSnapshot,
} from '../state/missionClock';

export interface MissionClockView extends MissionClockSnapshot {
  /** MET as "T+HHH:MM:SS". */
  metDisplay: string;
  /** Countdown as "T-MM:SS"; null once liftoff has been reached. */
  tMinusDisplay: string | null;
  /** TET as "HHH:MM:SS". */
  tetDisplay: string;
  /** Raw formatters for ad-hoc values (e.g. timeline event stamps). */
  formatters: {
    met: typeof formatMet;
    tminus: typeof formatTminus;
    clockHms: typeof formatClockHMS;
  };
}

export function useMissionClock(): MissionClockView {
  const snap = useSyncExternalStore(
    missionClock.subscribe,
    missionClock.getSnapshot,
    missionClock.getSnapshot,
  );
  return useMemo<MissionClockView>(
    () => ({
      ...snap,
      metDisplay: formatMet(snap.metSeconds),
      tMinusDisplay: snap.tMinusSeconds === null ? null : formatTminus(snap.tMinusSeconds),
      tetDisplay: formatClockHMS(snap.tetSeconds),
      formatters: { met: formatMet, tminus: formatTminus, clockHms: formatClockHMS },
    }),
    [snap],
  );
}
