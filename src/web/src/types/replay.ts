/**
 * Replay-frame type (leaf module).
 *
 * `TelemetrySnapshot` is the 1 Hz presentation-history frame the twin store
 * accumulates. It used to be declared inside components/replay/
 * TelemetryReplayBar.tsx — which forced state/ and hooks/ to import a TYPE
 * from a COMPONENT file (a layering inversion flagged in the architecture
 * audit). The type now lives here; TelemetryReplayBar re-exports it for
 * compatibility while all internal consumers point at this canonical path.
 *
 * NOTE: this is a different shape from the identically-named space-weather
 * cache entry in state/telemetryStore.ts. That one should be renamed
 * (e.g. LiveTelemetrySnapshot) the next time telemetryStore is touched —
 * renaming both sides at once is out of scope here.
 */
import type { SatelliteState } from './satellite';

export interface TelemetrySnapshot {
  timeSec: number;
  timestamp: string;
  state: SatelliteState;
  /** ADV-01: the twin's pinned epoch (ms). The branch twin re-derives SGP4
   *  eclipse geometry from it; the display-only `timestamp` string above must
   *  never be parsed back into an epoch (Date.parse of "HH:MM:SS" is NaN). */
  missionStartMs?: number;
  eventLabel?: string;
  isAlarmActive: boolean;
}
