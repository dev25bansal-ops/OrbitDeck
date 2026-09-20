/**
 * Telemetry CSV export service (WEB-B22 — extracted from App.tsx in the
 * architecture pass: export-domain logic has no business living in the app
 * shell; App now owns only the button wiring).
 *
 * Export window — the console holds TWO telemetry buffers:
 *   - the 10 Hz physics ring, capacity 600 frames → only the last ~60 s of
 *     mission data;
 *   - the 1 Hz presentation history, capped at 120 entries → ~120 s of
 *     mission data.
 * The old exporter silently emitted ONLY the ring (last 60 s) and fell back
 * to the history, mixing two timestamp formats (T+MM:SS rows vs wall-clock
 * HH:MM:SS rows) depending on which branch fired. The exporter now keeps
 * both sources and prefers whichever currently spans longer (the history
 * wins once the mission runs past ~60 s; the ring wins during the first
 * minute), and both paths emit ONE timestamp format: T+MM:SS derived from
 * mission time, with an ISO fallback only when a history entry has no
 * usable mission-time stamp.
 */
import type { TelemetrySnapshot } from '../types/replay';
import type { TelemetryRingBuffer } from '../utils/telemetryRingBuffer';

export const TELEMETRY_CSV_HEADER =
  'Timestamp,MissionTimeSec,AltKm,Lat,Lng,RollRate,PitchRate,YawRate,RW1CurrentA,RW2CurrentA,RW2TempC,BusVoltageV,BatterySocPct,TankPressureBar\n';

/** Unified export timestamp (WEB-B22): T+MM:SS derived from mission time. */
export function formatTPlusTimestamp(timeSec: number): string {
  const total = Number.isFinite(timeSec) ? Math.max(0, Math.floor(timeSec)) : 0;
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `T+${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/** WEB-B22 fallback: mission time unavailable → ISO from the stored wall-clock
 *  stamp (returned as-is when it cannot be parsed at all). */
export function formatIsoTimestamp(wallClock: string): string {
  const parsed = new Date(wallClock).getTime();
  return Number.isNaN(parsed) ? wallClock : new Date(parsed).toISOString();
}

/** WEB-B22: prefer the source with the longer span; ties go to the ring
 *  (10 Hz fidelity beats 1 Hz for the same window). */
export function pickTelemetryCsvSource(ringSpanSec: number, historySpanSec: number): 'ring' | 'history' {
  return historySpanSec > ringSpanSec ? 'history' : 'ring';
}

/** One CSV row from a 10 Hz ring frame (timestamps unified to T+MM:SS). */
export function buildRingCsvRow(frame: { timeSec: number; values: ArrayLike<number> }): string {
  const v = frame.values;
  return `${formatTPlusTimestamp(frame.timeSec)},${frame.timeSec.toFixed(1)},${v[0].toFixed(1)},${v[1].toFixed(3)},${v[2].toFixed(3)},${v[3].toFixed(4)},${v[4].toFixed(4)},${v[5].toFixed(4)},${v[6].toFixed(3)},${v[7].toFixed(3)},${v[8].toFixed(1)},${v[9].toFixed(2)},${v[10].toFixed(1)},${v[11].toFixed(1)}\n`;
}

/** One CSV row from a 1 Hz history snapshot (timestamps unified to T+MM:SS). */
export function buildHistoryCsvRow(snapshot: TelemetrySnapshot): string {
  const s = snapshot.state;
  const timestamp = Number.isFinite(snapshot.timeSec)
    ? formatTPlusTimestamp(snapshot.timeSec)
    : formatIsoTimestamp(snapshot.timestamp);
  const rw1 = s.reactionWheels.find((w) => w.id === 1)?.currentDrawAmps || 0;
  const rw2 = s.reactionWheels.find((w) => w.id === 2)?.currentDrawAmps || 0;
  const rw2Temp = s.reactionWheels.find((w) => w.id === 2)?.temperatureC || 0;
  return `${timestamp},${s.missionTimeSeconds.toFixed(1)},${s.altitudeKm.toFixed(1)},${s.latitudeDeg.toFixed(3)},${s.longitudeDeg.toFixed(3)},${s.attitude.ratesDegS[0].toFixed(4)},${s.attitude.ratesDegS[1].toFixed(4)},${s.attitude.ratesDegS[2].toFixed(4)},${rw1.toFixed(3)},${rw2.toFixed(3)},${rw2Temp.toFixed(1)},${s.battery.busVoltageV.toFixed(2)},${s.battery.stateOfChargePct.toFixed(1)},${s.propulsion.tankPressureBar.toFixed(1)}\n`;
}

/** Assemble the full CSV document from both buffers (pure — no DOM). */
export function buildTelemetryCsv(
  ring: TelemetryRingBuffer,
  history: readonly TelemetrySnapshot[],
): string {
  const ringCount = ring.getCount();
  const firstFrame = ringCount > 0 ? ring.getFrame(0) : null;
  const lastFrame = ringCount > 0 ? ring.getFrame(ringCount - 1) : null;
  const ringSpanSec = firstFrame && lastFrame ? Math.max(0, lastFrame.timeSec - firstFrame.timeSec) : 0;
  const historySpanSec =
    history.length > 1 ? Math.max(0, history[history.length - 1].timeSec - history[0].timeSec) : 0;

  let csv = TELEMETRY_CSV_HEADER;
  const source = pickTelemetryCsvSource(ringSpanSec, historySpanSec);
  if (source === 'history' && history.length > 0) {
    for (const h of history) csv += buildHistoryCsvRow(h);
  } else if (ringCount > 0) {
    for (let i = 0; i < ringCount; i++) {
      const frame = ring.getFrame(i);
      if (!frame) continue;
      csv += buildRingCsvRow(frame);
    }
  } else {
    // Neither buffer has data spanning — history may still hold frames while the
    // ring was reset (scenario restart); export whatever exists, else header only.
    for (const h of history) csv += buildHistoryCsvRow(h);
  }
  return csv;
}

/** Trigger the browser download for the assembled CSV. */
export function downloadTelemetryCsv(
  ring: TelemetryRingBuffer,
  history: readonly TelemetrySnapshot[],
): void {
  const blob = new Blob([buildTelemetryCsv(ring, history)], { type: 'text/csv' });
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.setAttribute('href', url);
  a.setAttribute('download', `orbitdeck_telemetry_export_${Date.now()}.csv`);
  a.click();
  setTimeout(() => window.URL.revokeObjectURL(url), 2000);
}
