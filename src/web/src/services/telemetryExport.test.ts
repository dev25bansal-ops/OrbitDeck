/**
 * W59: telemetryExport — the assembler and the download trigger.
 *
 * tests/unit/telemetryCsv.test.ts pins the five PURE row/timestamp helpers. None
 * of them reaches `buildTelemetryCsv` (the source-selection + iteration logic, and
 * the only place a row offset can go wrong) or `downloadTelemetryCsv` (the only
 * DOM work). Both were uncovered, which is why this file exists.
 *
 * The two contracts pinned here that the pure helpers cannot express:
 *
 *  1. SOURCE SELECTION + ROW OFFSETS. `buildTelemetryCsv` decides between the 10 Hz
 *     ring and the 1 Hz history by comparing SPANS, then iterates one of them. An
 *     off-by-one in the ring walk (`getFrame(i)` returns null above `count`, and
 *     the ring is circular once full — `head` wraps) silently drops or duplicates
 *     rows, and an export that drops rows is indistinguishable from one that never
 *     had them. Every assertion below counts ROWS, not bytes.
 *
 *  2. CSV INTEGRITY OF THE EMITTED DOCUMENT. The escaping helpers are unit-tested
 *     in isolation; what is not tested is that the assembled document actually
 *     quotes a cell that needs quoting. A value containing the delimiter must not
 *     be able to shift every following column by one.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  TELEMETRY_CSV_HEADER,
  buildTelemetryCsv,
  downloadTelemetryCsv,
  sanitizeCsvCell,
  buildHistoryCsvRow,
} from './telemetryExport';
import type { TelemetrySnapshot } from '../types/replay';

/**
 * A stand-in with the two methods `buildTelemetryCsv` uses. Deliberately NOT the
 * real ring buffer: this test is about the exporter's own iteration, and a hand
 * ring lets the `null` gap be expressed directly instead of by racing the
 * buffer's `head`.
 *
 * Cast through `unknown` because `buildTelemetryCsv` takes the concrete
 * `TelemetryRingBuffer`; this implements only what it actually calls.
 */
type RingStub = Parameters<typeof buildTelemetryCsv>[0];

function fakeRing(
  frames: Array<{ timeSec: number; values: number[] }>,
  opts: { nullAt?: number[] } = {},
): RingStub {
  const nullAt = new Set(opts.nullAt ?? []);
  return {
    getCount: () => frames.length,
    getFrame: (i: number) => {
      if (i < 0 || i >= frames.length) return null;
      if (nullAt.has(i)) return null;
      return { timeSec: frames[i].timeSec, values: Float64Array.from(frames[i].values) };
    },
  } as unknown as RingStub;
}

/** 14 columns: 12 ring channels + the 2 scalar columns the row builder prepends. */
const NOMINAL_FRAME = [
  400, 1, 2, 0.001, 0.002, 0.003, 0.1, 0.2, 30, 25, 20, 28, 80, 12,
];

const ringOf = (times: number[], opts: { nullAt?: number[] } = {}) =>
  fakeRing(times.map((t) => ({ timeSec: t, values: NOMINAL_FRAME })), opts);

const historySnapshot = (timeSec: number, timestamp = '2026-09-22T00:00:00Z'): TelemetrySnapshot =>
  ({
    timeSec,
    timestamp,
    state: {
      missionTimeSeconds: timeSec,
      altitudeKm: 400,
      latitudeDeg: 1,
      longitudeDeg: 2,
      attitude: { ratesDegS: [0.001, 0.002, 0.003] },
      reactionWheels: [{ id: 1, currentDrawAmps: 0.1 }, { id: 2, currentDrawAmps: 0.2, temperatureC: 30 }],
      battery: { busVoltageV: 28, stateOfChargePct: 80 },
      propulsion: { tankPressureBar: 12 },
    },
  }) as unknown as TelemetrySnapshot;

/** Every data row, with the header removed. */
const dataRows = (csv: string): string[] =>
  csv.split('\n').slice(1).filter((r) => r.length > 0);

/**
 * A minimal RFC-4180 reader, so the CSV assertions below are about what a real
 * spreadsheet sees rather than about how `String.split` happens to behave.
 *
 * Written out rather than pulled from a dependency because the whole point is
 * that there is exactly one field here and this is the smallest honest way to
 * demonstrate it. It asserts its own parse (a doubled quote, a comma inside a
 * quoted field) in the first test that uses it, so a broken parser cannot make
 * these tests pass vacuously.
 */
function parseCsvRow(row: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < row.length; i++) {
    const ch = row[i];
    if (inQuotes) {
      if (ch !== '"') {
        cur += ch;
        continue;
      }
      if (row[i + 1] === '"') {
        cur += '"';
        i++;
        continue;
      }
      inQuotes = false;
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      continue;
    }
    if (ch === ',') {
      out.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out;
}

describe('buildTelemetryCsv — source selection and row offsets', () => {
  it('always emits the header, even with both buffers empty', () => {
    expect(buildTelemetryCsv(fakeRing([]), [])).toBe(TELEMETRY_CSV_HEADER);
  });

  it('emits exactly one row per ring frame — no off-by-one at either end', () => {
    // RED WITHOUT THE FIX — exact input: 4 frames at t=0,1,2,3.
    // The exporter walks `for (let i = 0; i < ringCount; i++)` and calls
    // `ring.getFrame(i)`; the real buffer returns null for `index >= count`, so
    // a walk that started at 1 or ended at `count - 1` would emit 3 or 5 rows
    // while every individual `buildRingCsvRow` assertion still passed.
    //
    // G3 ROUND-TRIP CONTRACT CHANGE (deliberate): column 0 is now the NUMERIC
    // mission time the parser requires, not `T+MM:SS`.
    const csv = buildTelemetryCsv(ringOf([0, 1, 2, 3]), []);
    const rows = dataRows(csv);
    expect(rows).toHaveLength(4);
    expect(rows.map((r) => r.split(',')[0])).toEqual(['0', '1', '2', '3']);
  });

  it('skips a null frame WITHOUT shifting the rest of the rows', () => {
    // RED WITHOUT THE FIX — exact input: 3 frames with index 1 unreadable.
    // `getFrame` returning null mid-walk is the defensive `if (!frame) continue`
    // branch. If that branch instead did something like `i--` or reused the last
    // row, the emitted document would silently contain a duplicated or missing
    // sample with no error.
    //
    // G3 ROUND-TRIP CONTRACT CHANGE (deliberate): numeric time in column 0.
    const csv = buildTelemetryCsv(ringOf([0, 1, 2], { nullAt: [1] }), []);
    const rows = dataRows(csv);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.split(',')[0])).toEqual(['0', '2']);
  });

  it('prefers the history only when it spans STRICTLY longer, and emits no ring rows then', () => {
    // Ring spans 60 s (t=0..60); history spans 120 s. `pickTelemetryCsvSource`
    // is already pinned for the decision itself — this pins that the decision
    // is actually WIRED to the loop, which a standalone helper test cannot see.
    //
    // G3 ROUND-TRIP CONTRACT CHANGE (deliberate): numeric time in column 0.
    const csv = buildTelemetryCsv(ringOf([0, 60]), [historySnapshot(0), historySnapshot(120)]);
    const rows = dataRows(csv);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.split(',')[0])).toEqual(['0', '120']);
  });

  it('falls back to the history when the ring is empty but history survives a restart', () => {
    // The third branch: neither buffer spans, so the ring is unusable but the
    // 1 Hz history still holds frames from before a scenario reset. Emitting
    // header-only here would look to the operator like an empty mission.
    const csv = buildTelemetryCsv(fakeRing([]), [historySnapshot(5), historySnapshot(6)]);
    expect(dataRows(csv)).toHaveLength(2);
  });

  it('a single-entry buffer has zero span and must not out-rank the other source', () => {
    // A history of ONE entry has span 0, so it can only ever win against an empty
    // ring. Two entries (span > 0) can win. This pins that `history.length > 1`
    // is the gate, i.e. that a one-entry history is not treated as "present".
    expect(dataRows(buildTelemetryCsv(ringOf([0, 600]), [historySnapshot(0)]))).toHaveLength(2);
    expect(dataRows(buildTelemetryCsv(ringOf([0, 600]), [historySnapshot(0), historySnapshot(300)]))).toHaveLength(2);
  });

  it('every emitted row has the header’s full column count', () => {
    // The strongest integrity statement available: if a row ever lost or gained a
    // cell, this fails. It is the check that would catch an unescaped delimiter
    // shifting the rest of the row too (see the escaping test below).
    //
    // G3 ROUND-TRIP CONTRACT CHANGE (deliberate): the document is now
    // `time` + 13 catalog channels = 14 columns (the pre-fix header was also 14
    // columns, but a different 14 — the count assertion is re-derived from the
    // header below, so it tracks whatever the published roster is).
    const csv = buildTelemetryCsv(ringOf([0, 1]), [historySnapshot(0), historySnapshot(90)]);
    const headerCols = TELEMETRY_CSV_HEADER.trim().split(',').length;
    expect(headerCols).toBe(14);
    expect(TELEMETRY_CSV_HEADER.startsWith('time,')).toBe(true);
    for (const row of dataRows(csv)) {
      expect(row.split(','), row).toHaveLength(headerCols);
    }
  });

  it('safely handles partial or corrupted history snapshots with missing subsystems (no unhandled nulls)', () => {
    // G3 ROUND-TRIP CONTRACT CHANGE (deliberate): the row is the canonical
    // `time,<catalog ids…>` shape. Column 0 is numeric mission time; cells for
    // subsystems the partial frame lacks are EMPTY (absence), and the channels
    // the frame DOES carry (altitude) are present in their catalog position.
    const partialSnapshot = {
      timeSec: 10,
      timestamp: '2026-09-22T00:00:10Z',
      state: {
        missionTimeSeconds: 10,
        altitudeKm: 400,
        latitudeDeg: 1,
        longitudeDeg: 2,
        // attitude, reactionWheels, battery, propulsion all omitted!
      },
    } as unknown as TelemetrySnapshot;

    expect(() => buildHistoryCsvRow(partialSnapshot)).not.toThrow();
    const row = buildHistoryCsvRow(partialSnapshot);
    const cells = row.trim().split(',');
    expect(cells).toHaveLength(14);
    // time, then flt-alt is the only column the partial frame supplies.
    expect(cells[0]).toBe('10');
    expect(cells[1]).toBe('400.0'); // flt-alt
    // Every other catalog channel is honestly EMPTY (flt-vel, flt-health,
    // flt-kp, gnc-*, eps-*), never a fabricated 0.
    for (let i = 2; i < cells.length; i += 1) {
      expect(cells[i], `column ${i}`).toBe('');
    }
  });
});

describe('sanitizeCsvCell — delimiter integrity of the assembled document', () => {
  it('the reader this suite uses actually parses quoted fields (anti-vacuity guard)', () => {
    // House rule: a test must FAIL when its own machinery is broken, not pass by
    // accident. A stub parser that returned a single joined string would make
    // every `parseCsvRow` assertion below pass for the wrong reason.
    expect(parseCsvRow('a,b,c')).toEqual(['a', 'b', 'c']);
    expect(parseCsvRow('"a,b",c')).toEqual(['a,b', 'c']);
    expect(parseCsvRow('"say ""go""",c')).toEqual(['say "go"', 'c']);
  });

  it('quotes a value containing the delimiter so it cannot shift later columns', () => {
    // RED WITHOUT THE FIX — exact input: an alarm text carrying commas inside a
    // single exported field. The row builders only ever emit NUMBERS today, so
    // this pins the helper that any future string column must go through. A cell
    // left unquoted splits into extra columns and every value after it is read
    // against the wrong header.
    //
    // Asserted on the QUOTED FORM rather than on a naive `.split(',')`: a correct
    // RFC-4180 quoted field still contains the delimiter as a literal character,
    // it is just not a column separator. So the meaningful assertions are (a) the
    // cell is wrapped, and (b) a real CSV parser still reads ONE field out of it.
    // Testing `split(',').length === 1` here would have been a test asserting a
    // property the fix deliberately does not provide.
    const quoted = sanitizeCsvCell('RW-2, wheel 3, binding');
    expect(quoted).toBe('"RW-2, wheel 3, binding"');
    expect(parseCsvRow(quoted)).toEqual(['RW-2, wheel 3, binding']);
  });

  it('escapes an embedded quote by doubling it', () => {
    const quoted = sanitizeCsvCell('say "go"');
    expect(quoted).toBe('"say ""go"""');
    expect(parseCsvRow(quoted)).toEqual(['say "go"']);
  });

  it('neutralises a formula cell before quoting it', () => {
    // Order matters: the apostrophe prefix must survive INTO the quoted cell, or
    // a spreadsheet evaluates the formula once the quotes are parsed off.
    expect(sanitizeCsvCell('=1+1')).toBe("'=1+1");
    expect(sanitizeCsvCell('=cmd,|/c')).toBe('"\'=cmd,|/c"');
    expect(parseCsvRow(sanitizeCsvCell('=cmd,|/c'))).toEqual(["'=cmd,|/c"]);
  });

  it('the formula prefix survives every leading byte Excel/LibreOffice trims', () => {
    // RED WITHOUT THE FIX — exact input: a leading NUL byte before the '='.
    //
    // The security claim in this helper's docstring is that Excel and LibreOffice
    // STRIP leading whitespace and control characters before deciding whether a
    // cell is a formula. That claim holds only if this check sees PAST those
    // bytes. Dropping the explicit C0 range from the character class (the W59
    // rewrite, on the theory that `\s` already covers it) is FALSE for the whole
    // range: `\s` is exactly `[ \t\n\r\f\v]` plus the Unicode space separators,
    // so a cell reading "<NUL>=cmd|'/c'" is left completely unprefixed and the
    // spreadsheet evaluates it once it has stripped the NUL. An attacker who can
    // get a NUL into an alarm label or a telemetry string gets formula execution
    // out of a CSV export.
    //
    // Named escapes, not literal bytes: the original class spelled these as real
    // control characters typed into the source, which is invisible in review and
    // trips eslint(no-control-regex). The escapes describe the same range and read
    // as what they are.
    const nul = String.fromCharCode(0);
    expect(
      sanitizeCsvCell(`${nul}=cmd|'/c`),
      'a leading NUL must not hide the formula',
    ).toBe(`'${nul}=cmd|'/c`);
    // The bytes `\s` DOES cover keep working (they are the ones the old literal
    // spelling happened to include), and the negative case keeps the assertion
    // above from passing for the wrong reason.
    //
    // W68: the expected value is built by RUNNING both rules, not by pasting one.
    // `\n` and `\r` are also CSV quoting triggers, so such a cell comes back
    // wrapped in double quotes as well as formula-prefixed. The previous
    // expectation hardcoded only the prefix, which asserted that a newline-
    // bearing cell was NOT quoted — the opposite of what sanitizeCsvCell does.
    for (const ws of ['\t', '\n', '\r', '\f', '\v', ' ']) {
      const cell = `${ws}=1+1`;
      const prefixed = `'${cell}`;
      const expected = /[",\r\n]/.test(prefixed) ? `"${prefixed}"` : prefixed;
      expect(sanitizeCsvCell(cell)).toBe(expected);
    }
    expect(sanitizeCsvCell('nominal')).toBe('nominal');
  });
});

describe('downloadTelemetryCsv — DOM trigger', () => {
  const realCreateObjectURL = window.URL.createObjectURL;
  const realRevokeObjectURL = window.URL.revokeObjectURL;
  afterEach(() => {
    vi.useRealTimers();
    window.URL.createObjectURL = realCreateObjectURL;
    window.URL.revokeObjectURL = realRevokeObjectURL;
    vi.restoreAllMocks();
  });

  it('creates a CSV blob, clicks a download anchor, and revokes the URL afterwards', () => {
    // RED WITHOUT THE FIX — nothing in the suite executed this function, so the
    // three-step contract (createObjectURL → click → revokeObjectURL) was
    // entirely unverified. A missing revokeObjectURL leaks the Blob for the page
    // lifetime; a missing click silently exports nothing while still reporting
    // success to the operator.
    vi.useFakeTimers();
    const createObjectURL = vi.fn().mockReturnValue('blob:orbitdeck-test');
    const revokeObjectURL = vi.fn();
    window.URL.createObjectURL = createObjectURL as unknown as typeof window.URL.createObjectURL;
    window.URL.revokeObjectURL = revokeObjectURL as unknown as typeof window.URL.revokeObjectURL;
    const clicked: HTMLAnchorElement[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push(this);
    });

    downloadTelemetryCsv(ringOf([0, 1]), []);

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    const blob = createObjectURL.mock.calls[0][0] as unknown as Blob;
    expect(blob.type).toBe('text/csv');
    expect(clicked).toHaveLength(1);
    expect(clicked[0].getAttribute('href')).toBe('blob:orbitdeck-test');
    expect(clicked[0].getAttribute('download')).toMatch(/^orbitdeck_telemetry_export_\d+\.csv$/);

    // The revoke is deferred (2 s) so the download has actually started.
    expect(revokeObjectURL).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2000);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:orbitdeck-test');
  });

  it('exports header-only without throwing when both buffers are empty', () => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:empty');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () {
      clicks++;
    });
    let clicks = 0;
    expect(() => downloadTelemetryCsv(fakeRing([]), [])).not.toThrow();
    expect(clicks).toBe(1);
  });
});