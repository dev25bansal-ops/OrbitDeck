/**
 * csvToOmm — header-by-name mapping, missing-field skip, object cap.
 *
 * Fixtures are SYNTHETIC rows in CelesTrak GP CSV shape. No catalogued
 * element set is committed anywhere in this feature: every row below is
 * invented with round numbers, which is all the mapping contract needs.
 */
import { describe, it, expect } from 'vitest';
import { csvToOmm, BACKDROP_MAX_OBJECTS } from './csvToOmm';
import { parseElements, validateBackdropRequest } from './neighbourhoodBackdrop.worker';

const HEADER =
  'OBJECT_NAME,OBJECT_ID,NORAD_CAT_ID,EPOCH,MEAN_MOTION,ECCENTRICITY,INCLINATION,RA_OF_ASC_NODE,ARG_OF_PERICENTER,MEAN_ANOMALY,MEAN_MOTION_DOT,MEAN_MOTION_DDOT,BSTAR,ELEMENT_SET_NO';

function row(overrides: Record<string, string> = {}): string {
  const cols: Record<string, string> = {
    OBJECT_NAME: 'TESTSAT',
    OBJECT_ID: '2026-001A',
    NORAD_CAT_ID: '99001',
    EPOCH: '2026-12-10T12:00:00',
    MEAN_MOTION: '15.50000000',
    ECCENTRICITY: '0.0012345',
    INCLINATION: '51.6400',
    RA_OF_ASC_NODE: '120.5000',
    ARG_OF_PERICENTER: '45.0000',
    MEAN_ANOMALY: '10.0000',
    MEAN_MOTION_DOT: '0.00016700',
    MEAN_MOTION_DDOT: '0.00000000',
    BSTAR: '0.00012340',
    ELEMENT_SET_NO: '100',
  };
  return HEADER.split(',').map((h) => overrides[h] ?? cols[h] ?? '').join(',');
}

describe('csvToOmm', () => {
  it('maps a full row by header name into a plain OMM object', () => {
    const out = csvToOmm([HEADER, row()].join('\n'));
    expect(out.totalRows).toBe(1);
    expect(out.skippedMissing).toBe(0);
    expect(out.elements).toHaveLength(1);
    const el = out.elements[0];
    expect(el.NORAD_CAT_ID).toBe(99001);
    expect(el.EPOCH).toBe('2026-12-10T12:00:00');
    expect(el.MEAN_MOTION).toBeCloseTo(15.5);
    expect(el.ECCENTRICITY).toBeCloseTo(0.0012345);
    expect(el.INCLINATION).toBeCloseTo(51.64);
    expect(el.MEAN_MOTION_DOT).toBeCloseTo(0.000167);
    expect(el.BSTAR).toBeCloseTo(0.0001234);
    expect(el.OBJECT_NAME).toBe('TESTSAT');
  });

  it('is order-independent: a permuted header maps identically', () => {
    const cols = HEADER.split(',');
    const reversed = [...cols].reverse().join(',');
    const values = row().split(',');
    const line = [...values].reverse().join(',');
    const a = csvToOmm([HEADER, row()].join('\n')).elements[0];
    const b = csvToOmm([reversed, line].join('\n')).elements[0];
    expect(b.NORAD_CAT_ID).toBe(a.NORAD_CAT_ID);
    expect(b.INCLINATION).toBe(a.INCLINATION);
    expect(b.EPOCH).toBe(a.EPOCH);
  });

  it('skips a row with an empty required numeric field (MEAN_MOTION_DOT)', () => {
    const out = csvToOmm([HEADER, row(), row({ MEAN_MOTION_DOT: '' })].join('\n'));
    expect(out.totalRows).toBe(2);
    expect(out.skippedMissing).toBe(1);
    expect(out.elements).toHaveLength(1);
  });

  it('skips a row with a non-numeric required field', () => {
    const out = csvToOmm([HEADER, row({ INCLINATION: 'n/a' })].join('\n'));
    expect(out.skippedMissing).toBe(1);
    expect(out.elements).toHaveLength(0);
  });

  it('skips every row when a required column is absent from the header', () => {
    const noBstar = HEADER.split(',').filter((h) => h !== 'BSTAR').join(',');
    const values = HEADER.split(',')
      .filter((h) => h !== 'BSTAR')
      .map((h) => {
        const base = row().split(',');
        const idx = HEADER.split(',').indexOf(h);
        return base[idx];
      })
      .join(',');
    const out = csvToOmm([noBstar, values].join('\n'));
    expect(out.skippedMissing).toBe(1);
    expect(out.elements).toHaveLength(0);
  });

  it('handles a quoted OBJECT_NAME containing a comma', () => {
    const csv = [HEADER, row({ OBJECT_NAME: '"TEST, ONE"' })].join('\n');
    const out = csvToOmm(csv);
    expect(out.elements).toHaveLength(1);
    expect(out.elements[0].OBJECT_NAME).toBe('TEST, ONE');
  });

  it('handles a quoted OBJECT_NAME with an embedded newline (char-by-char parse)', () => {
    // RFC-4180: a quoted field may span lines. The old line-split parser
    // broke this into two rows and lost the record entirely.
    const csv = [HEADER, row({ OBJECT_NAME: '"TEST\nSAT"' })].join('\n');
    const out = csvToOmm(csv);
    expect(out.totalRows).toBe(1);
    expect(out.elements).toHaveLength(1);
    expect(out.elements[0].OBJECT_NAME).toBe('TEST\nSAT');
    // Numeric fields after the multi-line name still map correctly.
    expect(out.elements[0].MEAN_MOTION).toBeCloseTo(15.5);
  });

  it('skips rows with out-of-range elements (ECCENTRICITY ≥1 / <0, MEAN_MOTION ≤0)', () => {
    const ecc1 = csvToOmm([HEADER, row({ ECCENTRICITY: '1.2' })].join('\n'));
    expect(ecc1.skippedMissing).toBe(1);
    expect(ecc1.elements).toHaveLength(0);

    const eccNeg = csvToOmm([HEADER, row({ ECCENTRICITY: '-0.1' })].join('\n'));
    expect(eccNeg.skippedMissing).toBe(1);
    expect(eccNeg.elements).toHaveLength(0);

    const mm0 = csvToOmm([HEADER, row({ MEAN_MOTION: '0' })].join('\n'));
    expect(mm0.skippedMissing).toBe(1);
    expect(mm0.elements).toHaveLength(0);

    const mmNeg = csvToOmm([HEADER, row({ MEAN_MOTION: '-1.5' })].join('\n'));
    expect(mmNeg.skippedMissing).toBe(1);
    expect(mmNeg.elements).toHaveLength(0);
  });

  it('skips a row with an unparseable EPOCH', () => {
    const out = csvToOmm([HEADER, row({ EPOCH: 'not-a-date' })].join('\n'));
    expect(out.skippedMissing).toBe(1);
    expect(out.elements).toHaveLength(0);
  });

  it('caps at BACKDROP_MAX_OBJECTS, first-N deterministic', () => {
    const lines = [HEADER];
    for (let i = 0; i < BACKDROP_MAX_OBJECTS + 5; i++) {
      lines.push(row({ NORAD_CAT_ID: String(99001 + i), OBJECT_NAME: `SAT${i}` }));
    }
    const out = csvToOmm(lines.join('\n'));
    expect(out.elements).toHaveLength(BACKDROP_MAX_OBJECTS);
    expect(out.skippedCap).toBe(5);
    expect(out.elements[0].OBJECT_NAME).toBe('SAT0');
    expect(out.elements[out.elements.length - 1].OBJECT_NAME).toBe(
      `SAT${BACKDROP_MAX_OBJECTS - 1}`,
    );
  });

  it('returns an empty result (not a throw) for empty/garbage input', () => {
    expect(csvToOmm('').elements).toHaveLength(0);
    expect(csvToOmm('not,a,header').elements).toHaveLength(0);
    expect(csvToOmm(HEADER).elements).toHaveLength(0);
  });
});

describe('worker core: parseElements', () => {
  it('accepts a well-formed synthetic element set', () => {
    const el = csvToOmm([HEADER, row()].join('\n')).elements[0];
    const { records, skipped } = parseElements([el]);
    expect(skipped).toBe(0);
    expect(records).toHaveLength(1);
    expect(Number.isFinite(records[0].inclo)).toBe(true);
  });

  it('skips a record whose fields propagate to NaN (never emits it)', () => {
    const el = csvToOmm([HEADER, row()].join('\n')).elements[0];
    const broken = { ...el, INCLINATION: Number.NaN };
    const { records, skipped } = parseElements([broken, el]);
    expect(skipped).toBe(1);
    expect(records).toHaveLength(1);
  });

  it('skips records with out-of-range elements (satrec error / non-finite no)', () => {
    const good = csvToOmm([HEADER, row()].join('\n')).elements[0];
    // ECCENTRICITY ≥1 → rec.error = 1 before any propagation; the inclo-only
    // gate used to wave this through to NaN-on-every-tick forever.
    const eccHigh = parseElements([{ ...good, ECCENTRICITY: 1.2 }]);
    expect(eccHigh.skipped).toBe(1);
    expect(eccHigh.records).toHaveLength(0);
    // ECCENTRICITY <0 → rec.error = 1 with finite no (only the error gate catches it).
    const eccNeg = parseElements([{ ...good, ECCENTRICITY: -0.1 }]);
    expect(eccNeg.skipped).toBe(1);
    expect(eccNeg.records).toHaveLength(0);
    // MEAN_MOTION ≤0 → rec.error = 2 (zero) or non-finite no (negative).
    const mmZero = parseElements([{ ...good, MEAN_MOTION: 0 }]);
    expect(mmZero.skipped).toBe(1);
    expect(mmZero.records).toHaveLength(0);
    const mmNeg = parseElements([{ ...good, MEAN_MOTION: -1 }]);
    expect(mmNeg.skipped).toBe(1);
    expect(mmNeg.records).toHaveLength(0);
    // Unparseable epoch → non-finite jdsatepoch.
    const badEpoch = parseElements([{ ...good, EPOCH: 'not-a-date' }]);
    expect(badEpoch.skipped).toBe(1);
    expect(badEpoch.records).toHaveLength(0);
    // The good record still parses alongside the bad ones.
    const mixed = parseElements([{ ...good, ECCENTRICITY: 1.2 }, good]);
    expect(mixed.skipped).toBe(1);
    expect(mixed.records).toHaveLength(1);
  });
});

describe('worker core: validateBackdropRequest (mlInference pattern)', () => {
  it('drops malformed payloads instead of answering an unallocated id', () => {
    expect(validateBackdropRequest(null)).toBeNull();
    expect(validateBackdropRequest('load')).toBeNull();
    expect(validateBackdropRequest({ type: 'load', id: 'x', elements: [] })).toBeNull();
    expect(validateBackdropRequest({ type: 'load', id: 1 })).toBeNull();
    expect(validateBackdropRequest({ type: 'start', id: 1 })).toBeNull();
    expect(validateBackdropRequest({ type: 'unknown', id: 1 })).toBeNull();
  });

  it('accepts well-formed load/start/stop messages', () => {
    expect(validateBackdropRequest({ type: 'load', id: 7, elements: [] })?.type).toBe('load');
    expect(validateBackdropRequest({ type: 'start', id: 8, epochMs: 123 })?.type).toBe('start');
    expect(validateBackdropRequest({ type: 'stop', id: 9 })?.type).toBe('stop');
  });
});
