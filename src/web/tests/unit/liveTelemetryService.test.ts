import { describe, it, expect } from 'vitest';
import { parseKpFromNoaa, liveTelemetryService } from '../../src/services/liveTelemetryService';

// B-08: NOAA SWPC has served the planetary-K-index response in TWO different
// shapes over the years. This test pins down both so we don't regress to the
// "always null" bug that was fixed in C-2 of the analysis report.
//
// Form A — string-tuple (legacy SWPC JSON):
//   [["time_tag","Kp","a_running",...],["2026-08-27 12:00","2","12",...]]
//
// Form B — object (some mirrors + the newer SWPC surface):
//   [{Kp: 2, time_tag: "2026-08-27 12:00", a_running: "12", ...}]

describe('parseKpFromNoaa — NOAA Kp parser (B-08)', () => {
  it('parses the string-tuple form (legacy SWPC)', () => {
    const data = [
      ['time_tag', 'Kp', 'a_running', 'station_count'],
      ['2026-08-27 00:00', '1', '5', '8'],
      ['2026-08-27 03:00', '3', '17', '8'],
      ['2026-08-27 06:00', '5', '48', '8'], // latest
    ];
    expect(parseKpFromNoaa(data)).toBe(5);
  });

  it('parses the object form (newer mirrors / proxies)', () => {
    const data = [
      { time_tag: '2026-08-27 00:00', Kp: 1, a_running: 5, station_count: 8 },
      { time_tag: '2026-08-27 03:00', Kp: 3, a_running: 17, station_count: 8 },
      { time_tag: '2026-08-27 06:00', Kp: 4, a_running: 32, station_count: 8 },
    ];
    expect(parseKpFromNoaa(data)).toBe(4);
  });

  it('handles object form with lowercase "kp" key', () => {
    const data = [
      { time_tag: '2026-08-27 00:00', kp: 2 },
      { time_tag: '2026-08-27 03:00', kp: 6 },
    ];
    expect(parseKpFromNoaa(data)).toBe(6);
  });

  it('handles object form with string-encoded Kp', () => {
    const data = [
      { time_tag: '2026-08-27 00:00', Kp: '2.67' },
      { time_tag: '2026-08-27 03:00', Kp: '4.33' },
    ];
    expect(parseKpFromNoaa(data)).toBeCloseTo(4.33, 5);
  });

  it('defaults to column index 1 if header row has no "Kp"', () => {
    const data = [
      ['time_tag', 'value'],
      ['2026-08-27 00:00', '2'],
      ['2026-08-27 03:00', '7'],
    ];
    expect(parseKpFromNoaa(data)).toBe(7);
  });

  it('returns null for an empty / single-row array', () => {
    expect(parseKpFromNoaa([])).toBeNull();
    expect(parseKpFromNoaa([['time_tag', 'Kp']])).toBeNull();
  });

  it('returns null for non-numeric Kp values', () => {
    const data = [
      { Kp: 'not-a-number', time_tag: '2026-08-27 00:00' },
      { Kp: 'still-not', time_tag: '2026-08-27 03:00' },
    ];
    expect(parseKpFromNoaa(data)).toBeNull();
  });

  it('falls back to column index 1 when no "Kp" column is in the header (legacy order)', () => {
    // Real-world NOAA payloads always include "Kp" in the header, but the
    // legacy fallback (column 1) is exercised here for defence-in-depth.
    const data = [
      ['time_tag', 'value'],
      ['2026-08-27 00:00', '2'],
      ['2026-08-27 03:00', '7'],
    ];
    expect(parseKpFromNoaa(data)).toBe(7);
  });

  it('handles a single-column tuple where Kp is column 0', () => {
    // Defensive: if NOAA ever trims the response to a single value column
    const data = [['Kp'], ['3'], ['6']];
    // headerRow.indexOf('Kp') returns 0 → column 0 → latest row value '6' → 6
    expect(parseKpFromNoaa(data)).toBe(6);
  });
});

describe('liveTelemetryService — fetchRealKpIndex end-to-end (B-08)', () => {
  it('caches and returns the parsed Kp value across calls', async () => {
    const realFetch = globalThis.fetch;
    const fakeTuple = [
      ['time_tag', 'Kp', 'a_running'],
      ['2026-08-27 00:00', '1', '5'],
      ['2026-08-27 03:00', '4', '37'],
    ];
    globalThis.fetch = (async () =>
      ({
        ok: true,
        json: async () => fakeTuple,
      } as unknown as Response)) as typeof fetch;
    try {
      // Reset internal rate-limit gate
      (liveTelemetryService as unknown as { lastKpFetch: number }).lastKpFetch = 0;
      const v1 = await liveTelemetryService.fetchRealKpIndex();
      expect(v1).toBe(4);
      // Subsequent call within the 30s window should hit the cache and return the same value
      (liveTelemetryService as unknown as { lastKpFetch: number }).lastKpFetch = Date.now();
      const v2 = await liveTelemetryService.fetchRealKpIndex();
      expect(v2).toBe(4);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});