/**
 * Spec for the ONE mission-clock implementation (K3-21 / NEW-MCF-1 / NEW-TCLK-1).
 *
 * Two jobs:
 *  1. pin the WIDTH contract — the invalid placeholder must occupy exactly the
 *     same character cells as a real stamp for its `hoursWidth`, because the
 *     consumers render the stamp into monospace columns
 *     (CommandConsole.tsx:569 `[<stamp>]` inside `font-mono … tabular-nums`).
 *     The assertions count CHARACTERS; they never compare against a constant
 *     built from the helper under test.
 *  2. pin WHY the telemetry CSV stamp (telemetryExport.ts) is not a wrapper
 *     around this module — the hours-free decision recorded in the module header.
 */
import { describe, expect, it } from 'vitest';
import {
  CLOCK_2H,
  CLOCK_3H,
  formatMissionClock,
  formatMissionClockMs,
} from './missionClockFormat';
import { formatTPlusTimestamp } from '../../services/telemetryExport';

/** Hours field of a `T±HH…:MM:SS` stamp, as the reader sees it. */
const hoursField = (stamp: string): string => stamp.replace(/^T[+-]/, '').split(':')[0];

describe('formatMissionClock invalid placeholder is width-correct (NEW-MCF-1)', () => {
  it('renders exactly 2 dashes in the hours field for the 2-hour contract', () => {
    const stamp = formatMissionClock(Number.NaN, CLOCK_2H);
    expect(stamp).toBe('T+--:--:--');
    expect(hoursField(stamp)).toBe('--');
    expect(hoursField(stamp).length).toBe(2);
    expect(stamp.length).toBe(10);
    expect(stamp.length).toBe(formatMissionClock(0, CLOCK_2H).length);
  });

  it('renders exactly 3 dashes in the hours field for the 3-hour contract', () => {
    const stamp = formatMissionClock(Number.NaN, CLOCK_3H);
    // RED pre-fix: both branches of the old ternary returned 'T+--:--:--' (10 chars),
    // so the hours field was 2 chars wide on a surface whose live stamps
    // (`T+000:01:02`, commandConsoleLogic.ts:347) are 11 chars — one cell of shift
    // in the console's monospace `tabular-nums` stamp column.
    expect(hoursField(stamp)).toBe('---');
    expect(hoursField(stamp).length).toBe(CLOCK_3H.hoursWidth);
    expect(stamp.length).toBe(formatMissionClock(0, CLOCK_3H).length);
    expect(stamp).toBe('T+---:--:--');
  });

  it('keeps every field width identical between a cold and a live stamp', () => {
    for (const fmt of [CLOCK_2H, CLOCK_3H]) {
      const cold = formatMissionClock(Number.POSITIVE_INFINITY, fmt).split(':');
      const live = formatMissionClock(3_723, fmt).split(':');
      expect(cold.map((f) => f.length)).toEqual(live.map((f) => f.length));
    }
  });

  it('routes ±Infinity and NaN through the same placeholder, never the literal NaN', () => {
    for (const fmt of [CLOCK_2H, CLOCK_3H]) {
      for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
        const stamp = formatMissionClock(value, fmt);
        expect(stamp).not.toContain('NaN');
        expect(stamp.length).toBe(formatMissionClock(0, fmt).length);
      }
    }
  });
});

describe('formatMissionClock finite contract is unchanged by the placeholder fix', () => {
  it('pads hours to hoursWidth and grows past the width for long missions', () => {
    expect(formatMissionClock(3_723, CLOCK_2H)).toBe('T+01:02:03');
    expect(formatMissionClock(3_723, CLOCK_3H)).toBe('T+001:02:03');
    expect(formatMissionClock(365_400, CLOCK_3H)).toBe('T+101:30:00');
    expect(formatMissionClock(365_400, CLOCK_2H)).toBe('T+101:30:00');
  });

  it('clamps unsigned clocks and floors sub-second input', () => {
    expect(formatMissionClock(-5, CLOCK_3H)).toBe('T+000:00:00');
    expect(formatMissionClock(754.9, CLOCK_3H)).toBe('T+000:12:34');
    expect(formatMissionClockMs(3_661_000, CLOCK_3H)).toBe('T+001:01:01');
  });
});

describe('the CSV export stamp deliberately owns a shorter shape (NEW-TCLK-1)', () => {
  it('rolls MINUTES past 59 — a shape this module cannot emit', () => {
    // missionClockFormat computes minutes as `Math.floor((s % 3600) / 60)`, so its
    // minutes field is always 0-59 and hours are always present. The exporter's
    // column is total minutes instead, which is why it is NOT a wrapper here.
    expect(formatTPlusTimestamp(3_725)).toBe('T+62:05');
    expect(formatMissionClock(3_725, CLOCK_2H).split(':')[1]).toBe('02');
  });

  it('clamps a non-finite time to the zero stamp, not to the invalid placeholder', () => {
    expect(formatTPlusTimestamp(Number.NaN)).toBe('T+00:00');
    expect(formatTPlusTimestamp(-4)).toBe('T+00:00');
  });
});
