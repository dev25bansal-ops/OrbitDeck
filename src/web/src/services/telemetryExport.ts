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
 * The exporter keeps both sources and prefers whichever currently spans
 * longer (the history wins once the mission runs past ~60 s; the ring wins
 * during the first minute).
 *
 * ── G3 ROUND-TRIP CONTRACT (the header below is PUBLISHED) ──────────────────
 * The replay bar ships "Export CSV" and "Load recording" next to each other, so
 * the exported document MUST be the document `parseTelemetryCsv` accepts — with
 * no special-casing on either side. Before this fix it was not, three times
 * over: the first header cell was `Timestamp` (the parser requires `time`),
 * the time was `T+MM:SS`/ISO (the parser requires a NUMBER of seconds), and the
 * channel names (`AltKm`, `BusVoltageV`, …) matched no `channelCatalog.ts` id
 * (so even a hand-repaired file drove no console panel).
 *
 * The canonical format is therefore:
 *   - column 0 is literally `time`, holding NUMERIC seconds of mission time;
 *   - every other column is a real CHANNEL_CATALOG id, so a parsed export is
 *     resolved by `recordingStore` and drives the console's strips directly.
 *
 * WHY NO HUMAN-READABLE `T+` COLUMN. The parser's contract is that EVERY column
 * after `time` is a catalog id carrying a numeric cell — it rejects any other
 * header (`"T+" is not a valid channel id`) and any non-numeric cell. A
 * human-readable stamp column would therefore either fail the round trip or
 * force a parser special-case, and the fix must be accepted "without
 * special-casing". So the export carries no display column; `time` is the single
 * time source and `formatTPlusTimestamp` is retained as a pure helper (its own
 * tests still pin it). A reader who wants a mission clock derives it from `time`.
 *
 * MISSING DATA is an EMPTY cell (absence), which the parser records as
 * `undefined` and the console renders NO DATA — never 0, never "NaN". A
 * source that cannot supply a channel (the ring does not carry velocity,
 * health, roll/pitch/yaw, load current or cell temperature; the history does
 * not carry body rates beyond X or any wheel current but RW-2) leaves that
 * cell empty rather than fabricating a value.
 *
 * PRECISION is lossy by design — values are rounded to a per-channel number of
 * decimals (see the row builders). A round trip returns the ROUNDED value, not
 * the original float; callers comparing must allow for that rounding.
 *
 * CHANNEL MAPPING (13 exported quantities → catalog ids). Every pre-fix channel
 * that had a catalog id was renamed to it; the pre-fix channels with NO catalog
 * id were DROPPED. The 13 ids were chosen by reading channelCatalog.ts and
 * matching each exported quantity to the catalog quantity that extracts the same
 * twin field:
 *   AltKm                → flt-alt           (altitudeKm)
 *   (new)                → flt-vel           (velocityKmS — history only)
 *   (new)                → flt-health        (globalHealth — history only)
 *   (new)                → flt-kp            (spaceWeather.kpIndex — history only)
 *   (new)                → gnc-roll          (attitude.rollDeg — history only)
 *   (new)                → gnc-pitch         (attitude.pitchDeg — history only)
 *   (new)                → gnc-yaw           (attitude.yawDeg — history only)
 *   RollRate (rates[0])  → gnc-rate-x
 *   RW2CurrentA          → gnc-rw2-current
 *   BusVoltageV          → eps-bus-v
 *   BatterySocPct        → eps-soc
 *   (new)                → eps-load-i        (battery.totalCurrentAmps — history only)
 *   (new)                → eps-batt-t        (battery.cells[id=1].temperatureC — history only)
 *   DROPPED (no catalog id): Lat, Lng, PitchRate (rates[1]), YawRate (rates[2]),
 *     RW1CurrentA, RW2TempC, TankPressureBar, MissionTimeSec (redundant — the
 *     `time` column already carries mission time in seconds).
 */
import type { TelemetrySnapshot } from '../types/replay';
import type { TelemetryRingBuffer } from '../utils/telemetryRingBuffer';

/**
 * Published channel roster, in header order (after `time`). Each id is a real
 * `channelCatalog.ts` id. The exporter writes values for these, in this order.
 */
export const TELEMETRY_CSV_CHANNELS = [
  'flt-alt',
  'flt-vel',
  'flt-health',
  'flt-kp',
  'gnc-roll',
  'gnc-pitch',
  'gnc-yaw',
  'gnc-rate-x',
  'gnc-rw2-current',
  'eps-bus-v',
  'eps-soc',
  'eps-load-i',
  'eps-batt-t',
] as const;

/**
 * The exported document header: `time` followed by the published catalog ids.
 * Every column is either the numeric time or a catalog channel, so the parser
 * accepts it with no special-casing (see the module header).
 */
export const TELEMETRY_CSV_HEADER =
  `time,${TELEMETRY_CSV_CHANNELS.join(',')}\n`;

/**
 * Human-readable T+MM:SS stamp, RETAINED as a pure helper.
 *
 * It is NO LONGER the export's time column: the G3 round-trip contract requires
 * a numeric `time` (see the module header), and a `T+` column would be rejected
 * by the parser as a non-numeric channel. Its behavioural contract — hours-free
 * TOTAL minutes (`3725 s -> "T+62:05"`) and a non-finite clamp to `T+00:00` — is
 * still pinned by its own tests (tests/unit/telemetryCsv.test.ts,
 * missionClockFormat.test.ts), so any other surface that renders it keeps a
 * tested stamp.
 *
 * NEW-TCLK-1 (lead U3 2026-10-02) — this stamp is NOT a wrapper around
 * ./components/mcc/missionClockFormat, and it must not become one. The shared
 * module owns `T±HH:MM:SS`; this one is hours-free total minutes, which its
 * `Math.floor((s % 3600) / 60)` arithmetic can never emit.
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
 * stamp (escaped when it cannot be parsed and may be attacker/legacy-sourced).
 *
 * RETAINED as a pure helper (and pinned by its own unit tests) but NO LONGER the
 * export's time source: the round-trip contract requires a NUMBER in column 0,
 * so an ISO string there would be rejected by `parseTelemetryCsv`. A row whose
 * time is genuinely unrepresentable as seconds is SKIPPED by the row builders
 * instead of emitting a non-numeric time cell. */
export function formatIsoTimestamp(wallClock: string): string {
  const parsed = new Date(wallClock).getTime();
  return sanitizeCsvCell(Number.isNaN(parsed) ? wallClock : new Date(parsed).toISOString());
}

/** WEB-B22: prefer the source with the longer span; ties go to the ring
 *  (10 Hz fidelity beats 1 Hz for the same window). */
export function pickTelemetryCsvSource(ringSpanSec: number, historySpanSec: number): 'ring' | 'history' {
  return historySpanSec > ringSpanSec ? 'history' : 'ring';
}

/** Per-channel output precision. Lossy by design (documented in the header). */
const CHANNEL_DECIMALS: Readonly<Record<(typeof TELEMETRY_CSV_CHANNELS)[number], number>> = {
  'flt-alt': 1,
  'flt-vel': 3,
  'flt-health': 1,
  'flt-kp': 1,
  'gnc-roll': 4,
  'gnc-pitch': 4,
  'gnc-yaw': 4,
  'gnc-rate-x': 4,
  'gnc-rw2-current': 3,
  'eps-bus-v': 2,
  'eps-soc': 1,
  'eps-load-i': 3,
  'eps-batt-t': 1,
};

/** One numeric cell, or an EMPTY cell for absence / non-finite input.
 *
 * A-05e: the old `.toFixed()` chain emitted the literal string "NaN" for a
 * non-finite or missing value, producing rows unparseable by strict CSV
 * readers. An empty cell is what the parser records as ABSENCE (`undefined`),
 * which the console renders NO DATA — never a fabricated 0. */
function numericCell(value: number | undefined | null, digits: number): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : '';
}

/**
 * Numeric mission-time cell, in SECONDS (the parser's required NUMBER).
 *
 * Rounded to millisecond resolution — both a 10 Hz ring (0.1 s steps) and a
 * 1 Hz history survive it. Passed through `Number(...).toString()` so `5.000`
 * reads `5` and `0.100` reads `0.1`: the parser accepts any finite decimal, so
 * a fixed-width time string would only add bytes. Returns '' for a non-finite
 * time; the row builders then SKIP the row rather than emit a non-numeric time.
 */
function timeCell(timeSec: number): string {
  return Number.isFinite(timeSec) ? String(Number(timeSec.toFixed(3))) : '';
}

/** Assemble one canonical row: `time,<catalog ids…>` (no display column — the
 * parser accepts only catalog-id columns after `time`). */
function assembleCsvRow(
  timeSec: number,
  values: Readonly<Record<(typeof TELEMETRY_CSV_CHANNELS)[number], number | undefined | null>>,
): string {
  const t = timeCell(timeSec);
  if (t === '') return ''; // unrepresentable time — skip the row (contract: numeric time)
  const cells = TELEMETRY_CSV_CHANNELS.map((id) => numericCell(values[id], CHANNEL_DECIMALS[id]));
  return `${t},${cells.join(',')}\n`;
}

/**
 * One canonical CSV row from a 10 Hz ring frame.
 *
 * The ring's 12 slots (twinStore.ts push order) map to catalog channels; the
 * slots with no catalog id (latitude, longitude, the Y/Z rates, RW-1 current,
 * RW-2 temperature, tank pressure) are dropped, so the cells the ring cannot
 * supply are EMPTY — honest absence, resolved as NO DATA on replay.
 */
export function buildRingCsvRow(frame: { timeSec: number; values: ArrayLike<number> }): string {
  const v = frame.values;
  return assembleCsvRow(frame.timeSec, {
    'flt-alt': v[0],
    'flt-vel': undefined, // ring does not carry velocity
    'flt-health': undefined, // ring does not carry health
    'flt-kp': undefined, // ring does not carry Kp
    'gnc-roll': undefined, // ring does not carry roll angle
    'gnc-pitch': undefined, // ring does not carry pitch angle
    'gnc-yaw': undefined, // ring does not carry yaw angle
    'gnc-rate-x': v[3],
    'gnc-rw2-current': v[7],
    'eps-bus-v': v[9],
    'eps-soc': v[10],
    'eps-load-i': undefined, // ring does not carry total load current
    'eps-batt-t': undefined, // ring does not carry cell temperature
  });
}

/**
 * One canonical CSV row from a 1 Hz history snapshot.
 *
 * The history carries the FULL `SatelliteState`, so every published channel
 * resolves (a field genuinely absent from a partial frame stays EMPTY). A
 * missing wheel or cell is absence, not zero (the old `|| 0` conflated
 * "reports 0.000 A" with "not in the snapshot"). Time is the snapshot's
 * `timeSec`, falling back to `state.missionTimeSeconds` when the former is
 * non-finite; if BOTH are non-finite the row is skipped (no numeric time).
 */
export function buildHistoryCsvRow(snapshot: TelemetrySnapshot): string {
  const s = snapshot?.state as Partial<TelemetrySnapshot['state']> | undefined;
  const timeSec = Number.isFinite(snapshot?.timeSec)
    ? snapshot.timeSec
    : (s?.missionTimeSeconds as number | undefined) ?? Number.NaN;
  const rw2 = s?.reactionWheels?.find((w) => w.id === 2)?.currentDrawAmps;
  // Cell #1 by its DECLARED id (channelCatalog.ts uses the same identity rule).
  const cell1 = s?.battery?.cells?.find((c) => c.id === 1)?.temperatureC;
  return assembleCsvRow(timeSec, {
    'flt-alt': s?.altitudeKm,
    'flt-vel': s?.velocityKmS,
    'flt-health': s?.globalHealth,
    'flt-kp': s?.spaceWeather?.kpIndex,
    'gnc-roll': s?.attitude?.rollDeg,
    'gnc-pitch': s?.attitude?.pitchDeg,
    'gnc-yaw': s?.attitude?.yawDeg,
    'gnc-rate-x': s?.attitude?.ratesDegS?.[0],
    'gnc-rw2-current': rw2,
    'eps-bus-v': s?.battery?.busVoltageV,
    'eps-soc': s?.battery?.stateOfChargePct,
    'eps-load-i': s?.battery?.totalCurrentAmps,
    'eps-batt-t': cell1,
  });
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
