/**
 * G3 — recording CSV parsing and nearest-sample lookup.
 *
 * THE GAP THIS SERVES. `ccsds-integration.md` says plainly there is "no parser,
 * no ingest of your own downlink". This is the ingest half for the format a
 * team can actually produce: a two-column CSV, the same shape Export emits.
 *
 * WHAT THESE TESTS PIN, and why each one matters:
 *
 *   - a valid file loads and every channel is addressable;
 *   - an EMPTY CELL is absence, never 0 — the whole point of the
 *     undefined-vs-zero distinction, because a replay that writes 0 where a
 *     sample is missing draws a confident line through data that is not there;
 *   - a malformed row FAILS the whole file rather than loading partially;
 *   - errors are reported for EVERY bad line, not just the first;
 *   - non-monotonic time is rejected (a backwards jump would make strips draw
 *     into the past);
 *   - nearest-sample lookup picks the closer neighbour, and returns undefined
 *     for an empty sample rather than a neighbour's value.
 */
import { describe, expect, it } from 'vitest';
import { parseTelemetryCsv, sampleAt } from '../../src/data/telemetryRecording';

const VALID = `time,eps-batt-t,eps-bus-v
0,21.4,28.1
1,21.5,28.0
2,21.6,27.9
`;

describe('parseTelemetryCsv — the happy path', () => {
  it('reads channels and samples from a well-formed file', () => {
    const r = parseTelemetryCsv(VALID);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.recording.channels).toEqual(['eps-batt-t', 'eps-bus-v']);
    expect(r.recording.timesSec).toEqual([0, 1, 2]);
    expect(r.recording.samples.get('eps-batt-t')).toEqual([21.4, 21.5, 21.6]);
    expect(r.recording.emptyCells).toBe(0);
  });

  it('accepts finite scientific notation and preserves zero and blank samples', () => {
    const r = parseTelemetryCsv('time,ch-a\n0,0\n1e-2,\n2E+0,-1.5e2\n');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.recording.timesSec).toEqual([0, 0.01, 2]);
    expect(r.recording.samples.get('ch-a')).toEqual([0, undefined, -150]);
    expect(r.recording.emptyCells).toBe(1);
  });

  it('tolerates a BOM, CRLF line endings and blank lines (a real Excel export)', () => {
    const messy = '﻿time,ch-a\r\n0,1\r\n\r\n1,2\r\n';
    const r = parseTelemetryCsv(messy);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.recording.channels).toEqual(['ch-a']);
    expect(r.recording.timesSec).toEqual([0, 1]);
  });
});

describe('parseTelemetryCsv — an empty cell is ABSENCE, not zero', () => {
  it('records a missing sample as undefined and never as 0', () => {
    const r = parseTelemetryCsv('time,ch-a\n0,1.5\n1,\n2,2.5\n');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const series = r.recording.samples.get('ch-a')!;
    expect(series[0]).toBe(1.5);
    // The load-bearing assertion: undefined, NOT 0.
    expect(series[1]).toBeUndefined();
    expect(series[2]).toBe(2.5);
    expect(r.recording.emptyCells).toBe(1);
  });
});

describe('parseTelemetryCsv — malformed input fails the whole file', () => {
  it('rejects a file whose first column is not "time"', () => {
    const r = parseTelemetryCsv('t,ch-a\n0,1\n');
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors[0].message).toMatch(/first column must be "time"/);
  });

  it('rejects a non-numeric time', () => {
    const r = parseTelemetryCsv('time,ch-a\nabc,1\n');
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors[0]).toMatchObject({ line: 2 });
    expect(r.errors[0].message).toMatch(/is not a number/);
  });

  it('rejects a non-numeric sample value', () => {
    const r = parseTelemetryCsv('time,ch-a\n0,not-a-number\n');
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors[0].message).toMatch(/ch-a: "not-a-number"/);
  });

  it('rejects overflow in time and channel cells without returning a partial recording', () => {
    const r = parseTelemetryCsv('time,ch-a,ch-b\n0,0,\n2,-1e999,1e999\n3,4,5\n1e999,2,3\n');
    expect(r.ok).toBe(false);
    expect(r).not.toHaveProperty('recording');
    if (r.ok) return;
    expect(r.errors).toEqual([
      { line: 3, message: expect.stringMatching(/ch-a: "-1e999".*finite/) },
      { line: 3, message: expect.stringMatching(/ch-b: "1e999".*finite/) },
      { line: 5, message: expect.stringMatching(/time "1e999".*finite/) },
    ]);
  });

  it('reports EVERY bad line, not just the first', () => {
    const r = parseTelemetryCsv('time,ch-a\n0,1\nx,2\n3,y\n');
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.map((e) => e.line)).toEqual([3, 4]);
  });

  it('rejects a row with the wrong column count', () => {
    const r = parseTelemetryCsv('time,ch-a,ch-b\n0,1\n');
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors[0].message).toMatch(/expected 3 columns, got 2/);
  });

  it('rejects time that goes backwards', () => {
    const r = parseTelemetryCsv('time,ch-a\n0,1\n5,2\n3,3\n');
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors[0].message).toMatch(/before the previous sample/);
  });

  it('rejects a duplicate channel column', () => {
    const r = parseTelemetryCsv('time,ch-a,ch-a\n0,1,2\n');
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors[0].message).toMatch(/duplicate channel/);
  });

  it('rejects a header-only file with no data rows', () => {
    const r = parseTelemetryCsv('time,ch-a\n');
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors[0].message).toMatch(/no data rows/);
  });

  it('rejects an empty file', () => {
    const r = parseTelemetryCsv('');
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors[0].message).toMatch(/empty/);
  });
});

describe('sampleAt — nearest sample, absence stays absent', () => {
  const parsed = parseTelemetryCsv('time,ch-a\n0,10\n10,20\n');
  const rec = parsed.ok ? parsed.recording : null;

  it('returns the nearer neighbour on either side', () => {
    if (!rec) throw new Error('fixture failed');
    expect(sampleAt(rec, 'ch-a', 0)).toBe(10);
    expect(sampleAt(rec, 'ch-a', 3)).toBe(10); // closer to 0
    expect(sampleAt(rec, 'ch-a', 7)).toBe(20); // closer to 10
    expect(sampleAt(rec, 'ch-a', 10)).toBe(20);
  });

  it('clamps outside the recording span to the end samples', () => {
    if (!rec) throw new Error('fixture failed');
    expect(sampleAt(rec, 'ch-a', -100)).toBe(10);
    expect(sampleAt(rec, 'ch-a', 9999)).toBe(20);
  });

  it('returns undefined for a channel the recording does not carry', () => {
    if (!rec) throw new Error('fixture failed');
    expect(sampleAt(rec, 'not-a-channel', 0)).toBeUndefined();
  });

  it('returns undefined when the nearest sample is itself empty', () => {
    const gappy = parseTelemetryCsv('time,ch-a\n0,1\n10,\n');
    if (!gappy.ok) throw new Error('fixture failed');
    // Both neighbours are the empty sample at t=10 for t>=5.
    expect(sampleAt(gappy.recording, 'ch-a', 9)).toBeUndefined();
  });
});
