/**
 * Neighbourhood backdrop — CelesTrak GP CSV → plain OMM adapter.
 *
 * WHY a separate module (stated choice: own file, not inside the loader):
 * the mapping is pure string→object work with its own failure modes
 * (header drift, missing fields, the object cap), and it is unit-tested
 * without any fetch/IDB machinery. The loader imports it; nothing else does.
 *
 * The column set is mapped BY HEADER NAME — never by position — because
 * CelesTrak's GP CSV column ORDER is not a contract this code may lean on.
 *
 * REQUIRED fields are exactly the ones satellite.js's `json2satrec` reads
 * (verified against node_modules/satellite.js/dist/io.js:165-185):
 *   NORAD_CAT_ID, EPOCH, MEAN_MOTION_DOT, MEAN_MOTION_DDOT, BSTAR,
 *   INCLINATION, RA_OF_ASC_NODE, ECCENTRICITY, ARG_OF_PERICENTER,
 *   MEAN_ANOMALY, MEAN_MOTION.
 * A row missing any of them (absent column, empty cell, or a non-numeric
 * value where a number is required) is SKIPPED and counted — never
 * defaulted, because a fabricated element set would propagate to fabricated
 * positions and the backdrop's whole honesty contract is "estimated, and
 * only from real elements".
 *
 * CelesTrak GP CSV specifics handled defensively:
 *   - OBJECT_NAME may contain commas → quoted-field CSV parsing.
 *   - ECCENTRICITY arrives as a bare decimal string ("0.0012345") → number.
 *   - EPOCH arrives as an ISO timestamp → kept verbatim (json2satrec
 *     appends 'Z' itself when missing).
 *   - MEAN_MOTION_DOT / MEAN_MOTION_DDOT / BSTAR may be empty for some
 *     objects → those rows are skipped (json2satrec would read NaN).
 *
 * Cap: BACKDROP_MAX_OBJECTS first-N, deterministic (file order). The debris
 * precedent caps its shell at 3500 (RealisticSpaceEnvironment.tsx:98);
 * the backdrop adopts the same ceiling so a full-group fetch can never
 * allocate beyond what the scene already tolerates.
 */

import type { PlainOmmObject } from './neighbourhoodBackdrop.worker';

/** Debris-precedent ceiling (RealisticSpaceEnvironment.tsx:98). */
export const BACKDROP_MAX_OBJECTS = 3500;

/** Fields json2satrec actually consumes — the skip gate. */
export const BACKDROP_REQUIRED_FIELDS = [
  'NORAD_CAT_ID',
  'EPOCH',
  'MEAN_MOTION',
  'ECCENTRICITY',
  'INCLINATION',
  'RA_OF_ASC_NODE',
  'ARG_OF_PERICENTER',
  'MEAN_ANOMALY',
  'MEAN_MOTION_DOT',
  'MEAN_MOTION_DDOT',
  'BSTAR',
] as const;

export interface CsvToOmmResult {
  elements: PlainOmmObject[];
  /** Rows skipped for a missing/non-numeric required field. */
  skippedMissing: number;
  /** Rows dropped by the cap (valid, but beyond first-N). */
  skippedCap: number;
  /** Data rows seen (excluding the header). */
  totalRows: number;
}

/**
 * Minimal RFC-4180-ish CSV parser over the WHOLE payload: handles quoted
 * fields with embedded commas, embedded newlines and doubled-quote escapes
 * — enough for GP CSV, where the only quoted-risk column is OBJECT_NAME.
 * Parsing char-by-char over the payload (not line-split-then-parse) is what
 * keeps a quoted field containing a newline intact: the pre-split parser
 * broke on `"TEST\nSAT"` and read the fragments as separate rows.
 * Row terminators are LF or CRLF outside quotes; a trailing terminator does
 * not yield a phantom row, and fully-blank rows are dropped.
 */
function parseCsvRows(csv: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let inQuotes = false;
  let fieldStarted = false;
  for (let i = 0; i < csv.length; i++) {
    const ch = csv[i];
    if (inQuotes) {
      if (ch === '"') {
        if (csv[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"' && !fieldStarted) {
      inQuotes = true;
      fieldStarted = true;
    } else if (ch === ',') {
      row.push(cur);
      cur = '';
      fieldStarted = false;
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && csv[i + 1] === '\n') i += 1;
      row.push(cur);
      cur = '';
      fieldStarted = false;
      if (!(row.length === 1 && row[0].trim() === '')) rows.push(row);
      row = [];
    } else {
      cur += ch;
      fieldStarted = true;
    }
  }
  // Trailing record without a terminator (a file-final newline lands here
  // with empty row/cur and is discarded by the same blank-row rule).
  if (fieldStarted || row.length > 0 || cur !== '') {
    row.push(cur);
    if (!(row.length === 1 && row[0].trim() === '')) rows.push(row);
  }
  return rows;
}

function parseNumber(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

/**
 * Parse a CelesTrak FORMAT=csv GP payload into plain OMM objects.
 * Returns empty elements (with counts) for an empty/unrecognisable payload
 * rather than throwing — the loader treats "no usable rows" as a fetch
 * failure state, not a crash.
 */
export function csvToOmm(csv: string, maxObjects = BACKDROP_MAX_OBJECTS): CsvToOmmResult {
  const result: CsvToOmmResult = {
    elements: [],
    skippedMissing: 0,
    skippedCap: 0,
    totalRows: 0,
  };
  if (typeof csv !== 'string' || csv.trim() === '') return result;

  const parsed = parseCsvRows(csv);
  if (parsed.length < 2) return result;

  const header = parsed[0].map((h) => h.trim().toUpperCase());
  const col = new Map<string, number>();
  header.forEach((name, idx) => {
    if (!col.has(name)) col.set(name, idx);
  });
  const at = (row: string[], name: string): string | undefined => {
    const idx = col.get(name);
    return idx === undefined ? undefined : row[idx];
  };

  for (let li = 1; li < parsed.length; li++) {
    result.totalRows += 1;
    const row = parsed[li];

    const epoch = at(row, 'EPOCH')?.trim();
    const norad = parseNumber(at(row, 'NORAD_CAT_ID'));
    const meanMotion = parseNumber(at(row, 'MEAN_MOTION'));
    const eccentricity = parseNumber(at(row, 'ECCENTRICITY'));
    const inclination = parseNumber(at(row, 'INCLINATION'));
    const raan = parseNumber(at(row, 'RA_OF_ASC_NODE'));
    const argPeri = parseNumber(at(row, 'ARG_OF_PERICENTER'));
    const meanAnom = parseNumber(at(row, 'MEAN_ANOMALY'));
    const mmDot = parseNumber(at(row, 'MEAN_MOTION_DOT'));
    const mmDdot = parseNumber(at(row, 'MEAN_MOTION_DDOT'));
    const bstar = parseNumber(at(row, 'BSTAR'));

    // Range gate (in addition to presence/type): json2satrec does not throw
    // on out-of-range elements — ECCENTRICITY ≥1 or <0, MEAN_MOTION ≤0 or an
    // unparseable EPOCH would otherwise propagate to NaN/garbage positions
    // yet be counted and badged as live. Such rows are skipped here (and the
    // worker re-gates via rec.error/rec.no as defence in depth).
    if (
      !epoch ||
      !Number.isFinite(Date.parse(epoch)) ||
      norad === null ||
      meanMotion === null ||
      meanMotion <= 0 ||
      eccentricity === null ||
      eccentricity < 0 ||
      eccentricity >= 1 ||
      inclination === null ||
      raan === null ||
      argPeri === null ||
      meanAnom === null ||
      mmDot === null ||
      mmDdot === null ||
      bstar === null
    ) {
      result.skippedMissing += 1;
      continue;
    }

    if (result.elements.length >= maxObjects) {
      result.skippedCap += 1;
      continue;
    }

    const name = at(row, 'OBJECT_NAME')?.trim();
    const elementSetNo = parseNumber(at(row, 'ELEMENT_SET_NO'));
    result.elements.push({
      ...(name ? { OBJECT_NAME: name } : {}),
      NORAD_CAT_ID: norad,
      EPOCH: epoch,
      MEAN_MOTION: meanMotion,
      ECCENTRICITY: eccentricity,
      INCLINATION: inclination,
      RA_OF_ASC_NODE: raan,
      ARG_OF_PERICENTER: argPeri,
      MEAN_ANOMALY: meanAnom,
      MEAN_MOTION_DOT: mmDot,
      MEAN_MOTION_DDOT: mmDdot,
      BSTAR: bstar,
      ...(elementSetNo !== null ? { ELEMENT_SET_NO: elementSetNo } : {}),
    });
  }
  return result;
}
