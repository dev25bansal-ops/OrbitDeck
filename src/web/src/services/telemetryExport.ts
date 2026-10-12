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

/**
 * Unified export timestamp (WEB-B22): T+MM:SS derived from mission time.
 *
 * NEW-TCLK-1 (lead U3 2026-10-02) — this stamp is NOT a wrapper around
 * ./components/mcc/missionClockFormat, and it must not become one. The shared
 * module owns `T±HH:MM:SS`; this column is hours-free TOTAL MINUTES
 * (`3725 s -> "T+62:05"`), which its `Math.floor((s % 3600) / 60)` arithmetic can
 * never emit, and a non-finite time clamps to `T+00:00` here instead of rendering
 * the invalid placeholder. Both shapes are pinned by
 * tests/unit/telemetryCsv.test.ts:18-22 as an export ARTIFACT, so adopting the
 * shared width would silently rewrite every row past the first hour.
 * The decision and the full stamp census live in the missionClockFormat.ts
 * header (ANTI-DIVERGENCE CONVENTION); read it before writing a seventh clock.
 */
export function formatTPlusTimestamp(timeSec: number): string {
  const total = Number.isFinite(timeSec) ? Math.max(0, Math.floor(timeSec)) : 0;
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `T+${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/** Prefix formula-like cells and quote delimiters before CSV output. */
export function sanitizeCsvCell(value: string): string {
  let safe = value;
  // Leading whitespace and C0 control characters are stripped by Excel and
  // LibreOffice BEFORE they decide whether a cell is a formula, so a cell
  // reading " =1+1" (leading space) or "\t=cmd" (leading tab) would still
  // evaluate. Test the first significant character, not the literal first
  // character, and prefix the WHOLE cell so the leading space cannot hide the
  // quote we add.
  //
  // The class is written with NAMED escapes rather than literal control bytes.
  // Both spellings are the same regex — an earlier version typed a real tab and a
  // real newline into the source, which is invisible in review and trips
  // eslint(no-control-regex) on the line. Named escapes say what they mean.
  //
  // The `\u0000-\u001f` range is LOAD-BEARING and must not be dropped in favour of
  // `\s` alone: `\s` is exactly `[ \t\n\r\f\v]` plus the Unicode space
   // separators, so every other C0 byte - NUL, SOH, VT, FF - would sail past the
  // check unprefixed and a spreadsheet would evaluate the formula once it has
  // stripped them. `\s` is kept as well because it is what covers the Unicode
   // spaces (NBSP and the general-punctuation spaces) that Excel also trims.
  // eslint-disable-next-line eslint/no-control-regex
  if (/^[\s\u0000-\u001f]*[=+\-@]/.test(safe)) safe = `'${safe}`;
  if (/[",\r\n]/.test(safe)) safe = `"${safe.replace(/"/g, '""')}"`;
  return safe;
}

/** WEB-B22 fallback: mission time unavailable → ISO from the stored wall-clock
 * stamp (escaped when it cannot be parsed and may be attacker/legacy-sourced). */
export function formatIsoTimestamp(wallClock: string): string {
  const parsed = new Date(wallClock).getTime();
  return sanitizeCsvCell(Number.isNaN(parsed) ? wallClock : new Date(parsed).toISOString());
}

/** WEB-B22: prefer the source with the longer span; ties go to the ring
 *  (10 Hz fidelity beats 1 Hz for the same window). */
export function pickTelemetryCsvSource(ringSpanSec: number, historySpanSec: number): 'ring' | 'history' {
  return historySpanSec > ringSpanSec ? 'history' : 'ring';
}

/** One CSV row from a 10 Hz ring frame (timestamps unified to T+MM:SS). */
export function buildRingCsvRow(frame: { timeSec: number; values: ArrayLike<number> }): string {
  const v = frame.values;
  // A-05e: guard every numeric cell. The old `.toFixed()` chain emitted the
  // literal string "NaN" for a non-finite or missing value, producing rows that
  // were internally inconsistent (the sibling timestamp formatter clamps to
  // T+00:00, so a NaN row read "T+00:00,...,NaN,...") and were unparseable by
  // strict CSV readers. Emit an EMPTY cell instead.
  const n = (value: number, digits: number): string =>
    Number.isFinite(value) ? value.toFixed(digits) : '';
  return `${formatTPlusTimestamp(frame.timeSec)},${n(frame.timeSec, 1)},${n(v[0], 1)},${n(v[1], 3)},${n(v[2], 3)},${n(v[3], 4)},${n(v[4], 4)},${n(v[5], 4)},${n(v[6], 3)},${n(v[7], 3)},${n(v[8], 1)},${n(v[9], 2)},${n(v[10], 1)},${n(v[11], 1)}\n`;
}

/** One CSV row from a 1 Hz history snapshot (timestamps unified to T+MM:SS). */
export function buildHistoryCsvRow(snapshot: TelemetrySnapshot): string {
  const s = snapshot?.state as Partial<TelemetrySnapshot['state']> | undefined;
  const timestamp = Number.isFinite(snapshot?.timeSec)
    ? formatTPlusTimestamp(snapshot.timeSec)
    : formatIsoTimestamp(snapshot?.timestamp ?? '');
  // A-05e: a missing wheel is genuinely absent, not zero — the old `|| 0`
  // conflated "RW-1 reports 0.000 A" with "RW-1 is not in the snapshot".
  const rw1 = s?.reactionWheels?.find((w) => w.id === 1)?.currentDrawAmps;
  const rw2 = s?.reactionWheels?.find((w) => w.id === 2)?.currentDrawAmps;
  const rw2Temp = s?.reactionWheels?.find((w) => w.id === 2)?.temperatureC;
  const n = (value: number | undefined, digits: number): string =>
    value === undefined || !Number.isFinite(value) ? '' : value.toFixed(digits);
  return `${timestamp},${n(s?.missionTimeSeconds, 1)},${n(s?.altitudeKm, 1)},${n(s?.latitudeDeg, 3)},${n(s?.longitudeDeg, 3)},${n(s?.attitude?.ratesDegS?.[0], 4)},${n(s?.attitude?.ratesDegS?.[1], 4)},${n(s?.attitude?.ratesDegS?.[2], 4)},${n(rw1, 3)},${n(rw2, 3)},${n(rw2Temp, 1)},${n(s?.battery?.busVoltageV, 2)},${n(s?.battery?.stateOfChargePct, 1)},${n(s?.propulsion?.tankPressureBar, 1)}\n`;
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
