/**
 * FMECA MAPPING — the honesty constraint is the feature.
 *
 * THE CONTRACT THIS PINS (`startup-strategy.md` §6):
 *   1. A line whose text IS a shipped fault vocabulary word maps exactly, and
 *      is labelled `matchedBy: 'exact'` — a customer could write that string
 *      into a pack and it would load.
 *   2. A line whose prose merely resembles a family maps by keyword, and is
 *      labelled `matchedBy: 'keyword'` — a suggestion, not a guarantee.
 *   3. A line that matches nothing is `mapped: false` and STILL APPEARS in the
 *      report. `unmapped` is a first-class count, not a filtered-out one. This
 *      is the assertion that stops the tool becoming vacuous marketing.
 *
 * NON-VACUITY. Test 3 fails if `mapFmeca` ever filters unmapped lines out to
 * make the headline number look better.
 */
import { describe, expect, it } from 'vitest';
import { mapFmeca, matchLine, SHIPPED_FAULTS } from '../../src/data/fmecaMapping';

describe('matchLine — exact vocabulary', () => {
  it('maps a shipped fault string exactly', () => {
    const m = matchLine('RW2_BEARING_DEGRADATION');
    expect(m.mapped).toBe(true);
    expect(m.fault).toBe('RW2_BEARING_DEGRADATION');
    expect(m.matchedBy).toBe('exact');
  });

  it('maps a friendly alias from the real normalizer', () => {
    // These are keys in faultNames' FAULT_TYPE_ALIASES, not in
    // SUPPORTED_FAULT_TYPES — proving the exact route reuses the loader.
    expect(matchLine('FRICTION_RAMP').fault).toBe('RW2_BEARING_DEGRADATION');
    expect(matchLine('CARRIER_LOCK_LOSS').fault).toBe('COMMS_LINK_LOSS');
    expect(matchLine('BUS_UNDERVOLTAGE').fault).toBe('POWER_RAIL_FAILURE');
    expect(matchLine('THERMISTOR_RAIL_LOSS').fault).toBe('SENSOR_RAIL_DROPOUT');
  });

  it('tolerates spacing and case in an exact match', () => {
    const m = matchLine('  rw2 bearing degradation  ');
    expect(m.mapped).toBe(true);
    expect(m.matchedBy).toBe('exact');
  });
});

describe('matchLine — keyword inference is labelled as inference', () => {
  it('infers a family from FMECA prose and says so', () => {
    const m = matchLine('Reaction wheel 2 bearing friction increase leading to seizure');
    expect(m.mapped).toBe(true);
    expect(m.fault).toBe('RW2_BEARING_DEGRADATION');
    // The distinction that keeps this honest: prose is a suggestion.
    expect(m.matchedBy).toBe('keyword');
  });

  it('infers battery thermal runaway from a customer phrasing', () => {
    expect(matchLine('Battery cell 3 thermal runaway').fault).toBe('BATTERY_CELL2_THERMAL_RUNAWAY');
  });
});

describe('matchLine — unmapped is a real answer', () => {
  it('HONESTLY reports a line it cannot map', () => {
    const m = matchLine('Solar array deployment hinge stuck at 40 degrees');
    expect(m.mapped).toBe(false);
    expect(m.fault).toBeUndefined();
  });

  it('does not force a match on unrelated text', () => {
    expect(matchLine('Ground station scheduling conflict').mapped).toBe(false);
    expect(matchLine('Launch vehicle separation bolt failure').mapped).toBe(false);
  });

  it('treats blank input as unmapped rather than inventing a fault', () => {
    expect(matchLine('   ').mapped).toBe(false);
  });
});

describe('mapFmeca — the gap list keeps its gaps', () => {
  it('COUNTS AND KEEPS every unmapped line', () => {
    const report = mapFmeca([
      'Reaction wheel bearing degradation',
      'Solar array hinge stuck',
      'Propellant tank overpressure',
      'Antenna deployment failure',
    ]);
    expect(report.total).toBe(4);
    expect(report.mapped).toBe(2);
    // THE ASSERTION THAT MATTERS: two lines genuinely do not map, and they are
    // still in `matches` — a gap list that hid its gaps would be worthless.
    expect(report.unmapped).toBe(2);
    expect(report.matches.filter((m) => !m.mapped)).toHaveLength(2);
    expect(report.matches.map((m) => m.line)).toContain('Solar array hinge stuck');
  });

  it('drops only blank lines, never unmapped ones', () => {
    const report = mapFmeca(['', '   ', 'Solar array hinge stuck']);
    expect(report.total).toBe(1);
    expect(report.unmapped).toBe(1);
  });

  it('an all-unmapped extract reports zero mapped, not a fabricated success', () => {
    const report = mapFmeca(['Hinge stuck', 'Antenna deployment failure']);
    expect(report.mapped).toBe(0);
    expect(report.unmapped).toBe(2);
  });
});

describe('SHIPPED_FAULTS', () => {
  it('exposes exactly the engine fault vocabulary', () => {
    expect(SHIPPED_FAULTS).toHaveLength(7);
    expect(SHIPPED_FAULTS).toContain('COMMS_LINK_LOSS');
    expect(SHIPPED_FAULTS).toContain('SENSOR_RAIL_DROPOUT');
  });
});
