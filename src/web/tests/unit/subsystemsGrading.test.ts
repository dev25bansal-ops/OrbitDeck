/**
 * SUBSYSTEM GRADING — the wall must not show a green tile over a dead radio.
 *
 * THE DEFECT THIS PINS. `comms-tx` publishes only UPPER bounds (warnHigh 40,
 * redlineHigh 43) because in nominal flight its failure mode is an over-drive.
 * But the G2 COMMS_LINK_LOSS fault drives TX power DOWN to a 0 dBm floor
 * (physicsEngine.ts:1414-1418), so a pure upper-bound test grades a dead
 * transmitter 'nominal'. The first version of gradeChannel did exactly that:
 * the subsystem strip would have shown a green COMMS tile while comms was gone
 * — the vacuity this whole surface exists to prevent, in a new place.
 *
 * The fix treats a published bound as a BAND EDGE: a reading outside the
 * channel's own declared range is critical even when only one side has a
 * published limit. It uses the catalog's range, not an invented threshold, so
 * the rule stays traceable.
 *
 * Non-vacuity: the first assertion below fails on the one-sided version.
 */
import { describe, expect, it } from 'vitest';
import { gradeChannel, worstGrade, SUBSYSTEMS } from '../../src/data/subsystems';

describe('gradeChannel — published limits', () => {
  it('grades a two-sided channel from its own limits', () => {
    // eps-bus-v: warnLow 26 / redlineLow 24.
    expect(gradeChannel('eps-bus-v', 28.1)).toBe('nominal');
    expect(gradeChannel('eps-bus-v', 25.5)).toBe('caution');
    expect(gradeChannel('eps-bus-v', 23.0)).toBe('critical');
  });

  it('GRADES A ONE-SIDED CHANNEL THAT COLLAPSES DOWNWARD AS CRITICAL', () => {
    // THE REGRESSION. comms-tx declares only upper bounds, but the comms fault
    // drives it to 0. The one-sided reading called this nominal — a green tile
    // over a dead transmitter.
    expect(gradeChannel('comms-tx', 0)).toBe('critical');
    expect(gradeChannel('comms-tx', 12)).toBe('critical');
    // And a genuine over-drive is still caught by the published redline.
    expect(gradeChannel('comms-tx', 44)).toBe('critical');
    // Nominal stays nominal.
    expect(gradeChannel('comms-tx', 30)).toBe('nominal');
  });

  it('treats absence as its own state, never as a pass', () => {
    expect(gradeChannel('comms-tx', null)).toBe('nodata');
    expect(gradeChannel('comms-tx', undefined)).toBe('nodata');
    expect(gradeChannel('comms-tx', Number.NaN)).toBe('nodata');
    // A channel the twin does not telemeter is nodata whatever the value.
    expect(gradeChannel('sci-cam-current', 3)).toBe('nodata');
  });
});

describe('worstGrade — an average would hide the failure', () => {
  it('reports critical when any channel is critical', () => {
    expect(worstGrade(['nominal', 'nominal', 'critical', 'nominal'])).toBe('critical');
  });
  it('reports caution when the worst is caution', () => {
    expect(worstGrade(['nominal', 'caution', 'nominal'])).toBe('caution');
  });
  it('reports nodata only when EVERY channel is dark', () => {
    expect(worstGrade(['nodata', 'nodata'])).toBe('nodata');
    // CONTRACT CHANGE (2026-12-01, W7): a partially-reporting subsystem is
    // PARTIAL, never NOMINAL — the wall must not paint a green tile over one
    // live channel and one dead one (the same vacuity class the gradeChannel
    // regression above pins). PARTIAL still means "alive", not "dark": only an
    // all-dark subsystem is nodata.
    expect(worstGrade(['nodata', 'nominal'])).toBe('partial');
    expect(worstGrade(['nodata', 'nominal', 'nominal'])).toBe('partial');
    expect(worstGrade(['nodata'])).toBe('nodata');
  });
});

describe('SUBSYSTEMS — the shared taxonomy', () => {
  it('every subsystem names a witness and at least one channel', () => {
    for (const s of SUBSYSTEMS) {
      expect(s.witnessChannel, `${s.id} has no witness`).toBeTruthy();
      expect(s.channels.length, `${s.id} lists no channels`).toBeGreaterThan(0);
      // The witness must be one of the subsystem's own channels, or a tile
      // would summarise a subsystem using a reading it does not own.
      expect(s.channels, `${s.id} witness is not one of its channels`).toContain(s.witnessChannel);
    }
  });

  it('subsystem ids are unique', () => {
    const ids = SUBSYSTEMS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
