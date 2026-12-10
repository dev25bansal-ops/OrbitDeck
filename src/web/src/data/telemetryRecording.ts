/**
 * G3 — importing a recorded telemetry log.
 *
 * THE GAP. Everything the console renders comes from the simulator's own
 * `SatelliteState`. A builder who already has flight telemetry — a captured
 * pass, a flatsat run, an exported log — cannot replay it: `ccsds-integration`
 * says so plainly ("no parser, no ingest of your own downlink"), and the replay
 * bar can only scrub a session the twin itself recorded.
 *
 * WHAT THIS DOES, AND THE SHAPE IT EXPECTS. Parses a simple two-column CSV that
 * a team can actually produce without our help:
 *
 *     time,<channel_id>[,<channel_id>…]
 *     0,24.1,0.38
 *     1,24.2,0.39
 *
 * `time` is seconds from the start of the recording. Every other column is a
 * channel id from the active profile. That is deliberately the least
 * surprising format possible: it is what `Export CSV` already produces from the
 * replay bar, so a team can round-trip their own data.
 *
 * WHAT IT DOES NOT DO. It does not parse CCSDS transfer frames, does not
 * de-commutate, and does not infer units. Those are the hard parts the honest
 * limits name. A team that has raw downlink still needs a decoder; a team that
 * can produce a CSV can use this today.
 *
 * The parser is strict on purpose: a malformed row is an ERROR the caller
 * surfaces, never silently skipped or zero-filled. A replay that quietly
 * invents 0.0 for a missing sample is worse than one that refuses, because the
 * console would draw a confident line through data that does not exist.
 */

export interface TelemetryRecording {
  /** Channel ids in column order, excluding the time column. */
  channels: string[];
  /** Sample times in seconds from the start. Strictly the first column. */
  timesSec: number[];
  /** samples[channelId][sampleIndex] — undefined where the cell was empty. */
  samples: Map<string, (number | undefined)[]>;
  /** Number of blank channel cells. */
  emptyCells: number;
}

export interface RecordingParseError {
  /** 1-based line number in the source text. */
  line: number;
  message: string;
}

export type RecordingParseResult =
  | { ok: true; recording: TelemetryRecording }
  | { ok: false; errors: RecordingParseError[] };

/** A channel id we are willing to accept: no whitespace, no commas. */
const CHANNEL_ID = /^[A-Za-z0-9_.:-]+$/;
/** Decimal syntax, optionally signed and in exponent form. */
const NUMBER = /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/;

function parseFiniteDecimal(token: string): number | undefined {
  if (!NUMBER.test(token)) return undefined;
  // A syntactically valid decimal can still overflow to Infinity (1e999).
  const value = Number(token);
  return Number.isFinite(value) ? value : undefined;
}

/**
 * Parse a recording CSV.
 *
 * Returns `ok: false` with EVERY error found, not just the first — a team
 * fixing a 500-row export should see all the bad lines at once rather than
 * rediscovering them one at a time.
 */
export function parseTelemetryCsv(text: string): RecordingParseResult {
  const errors: RecordingParseError[] = [];
  // Strip a UTF-8 BOM and normalise line endings so an Excel export works.
  const clean = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const lines = clean.split('\n');

  // Find the header: the first non-blank line.
  let headerIdx = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].trim() !== '') { headerIdx = i; break; }
  }
  if (headerIdx < 0) {
    return { ok: false, errors: [{ line: 1, message: 'the file is empty' }] };
  }

  const header = lines[headerIdx].split(',').map((h) => h.trim());
  if (header.length < 2) {
    return {
      ok: false,
      errors: [{ line: headerIdx + 1, message: 'expected a time column and at least one channel column' }],
    };
  }
  if (header[0].toLowerCase() !== 'time') {
    return {
      ok: false,
      errors: [{ line: headerIdx + 1, message: `first column must be "time", got "${header[0]}"` }],
    };
  }

  const channels = header.slice(1);
  const seen = new Set<string>();
  for (let c = 0; c < channels.length; c += 1) {
    const id = channels[c];
    if (!CHANNEL_ID.test(id)) {
      errors.push({ line: headerIdx + 1, message: `column ${c + 2}: "${id}" is not a valid channel id` });
    } else if (seen.has(id)) {
      errors.push({ line: headerIdx + 1, message: `column ${c + 2}: duplicate channel "${id}"` });
    }
    seen.add(id);
  }

  const timesSec: number[] = [];
  const samples = new Map<string, (number | undefined)[]>();
  for (const ch of channels) samples.set(ch, []);
  let emptyCells = 0;

  for (let i = headerIdx + 1; i < lines.length; i += 1) {
    const raw = lines[i];
    if (raw.trim() === '') continue; // blank line: not an error, just skip
    const cells = raw.split(',');
    const lineNo = i + 1;
    if (cells.length !== header.length) {
      errors.push({
        line: lineNo,
        message: `expected ${header.length} columns, got ${cells.length}`,
      });
      continue;
    }
    const t = cells[0].trim();
    const tSec = parseFiniteDecimal(t);
    if (tSec === undefined) {
      errors.push({ line: lineNo, message: `time "${t}" is not a number in the supported finite decimal format` });
      continue;
    }
    // Monotonic time is a contract, not a suggestion: a replay that jumps
    // backwards would make the strip charts draw a line to the past.
    if (timesSec.length > 0 && tSec < timesSec[timesSec.length - 1]) {
      errors.push({ line: lineNo, message: `time ${tSec}s is before the previous sample (${timesSec[timesSec.length - 1]}s)` });
      continue;
    }
    timesSec.push(tSec);
    for (let c = 1; c < cells.length; c += 1) {
      const cell = cells[c].trim();
      const ch = channels[c - 1];
      if (cell === '') {
        // An empty cell is ABSENCE, recorded as such — never coerced to 0.
        emptyCells += 1;
        samples.get(ch)!.push(undefined);
        continue;
      }
      const value = parseFiniteDecimal(cell);
      if (value === undefined) {
        errors.push({ line: lineNo, message: `${ch}: "${cell}" is not a number in the supported finite decimal format` });
      }
      samples.get(ch)!.push(value);
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  if (timesSec.length === 0) {
    return { ok: false, errors: [{ line: headerIdx + 2, message: 'no data rows' }] };
  }

  return { ok: true, recording: { channels, timesSec, samples, emptyCells } };
}

/**
 * Nearest-sample lookup: the value of `channel` at time `tSec`.
 *
 * Nearest rather than floor, because a recording sampled at irregular
 * intervals should still answer for a console polling at 1 Hz, and holding the
 * last value would silently stretch a 10-second gap into a flat line. Returns
 * undefined when the channel is absent or the nearest sample is empty — the
 * console renders that as NO DATA, which is the truth.
 */
export function sampleAt(recording: TelemetryRecording, channel: string, tSec: number): number | undefined {
  const series = recording.samples.get(channel);
  const times = recording.timesSec;
  if (!series || times.length === 0) return undefined;
  // Binary search for the insertion point.
  let lo = 0;
  let hi = times.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] < tSec) lo = mid + 1;
    else hi = mid;
  }
  // lo is the first index with time >= tSec; compare with lo-1.
  const after = lo;
  const before = Math.max(0, lo - 1);
  const pick = Math.abs(times[after] - tSec) <= Math.abs(times[before] - tSec) ? after : before;
  return series[pick];
}
