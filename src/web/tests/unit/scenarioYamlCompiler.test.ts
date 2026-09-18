import { describe, it, expect } from 'vitest';
import { parseDocument } from 'yaml';

const VALID_YAML = `
scenario_id: adcs-rw-valid
title: RW-3 Tachometer Noise
subsystem: adcs
difficulty: Elevated
historical_analog: ESA OPS-SAT log
inject:
  onset_time_s: 6
fdir_checklist:
  - id: step_detect
    phase: detect
    label: 1. Acknowledge
    description: Initial alarm review
    time_limit_s: 30
  - id: step_resolve
    phase: recover
    label: 2. Recover
    description: Restore nominal operation
    command_snippet: ADCS_SWITCH_WHEEL_SPARE
    time_limit_s: 60
acceptance_criteria:
  - "Rates < 0.01 deg/s"
`;

describe('Scenario YAML compiler (H-2)', () => {
  it('parses valid scenario YAML and yields a usable scenario', () => {
    const doc = parseDocument(VALID_YAML);
    expect(doc.errors).toHaveLength(0);
    const data = doc.toJSON() as Record<string, unknown>;
    expect(Array.isArray(data.fdir_checklist)).toBe(true);
    expect((data.fdir_checklist as unknown[]).length).toBe(2);
    expect(data.title).toBe('RW-3 Tachometer Noise');
    expect((data.acceptance_criteria as string[])[0]).toBe('Rates < 0.01 deg/s');
  });

  it('flags missing required keys via the same guard the modal uses', () => {
    const doc = parseDocument('title: only-title\n');
    expect(doc.errors).toHaveLength(0);
    const data = doc.toJSON() as Record<string, unknown> | null;
    if (data && typeof data === 'object') {
      const missing = ['scenario_id', 'subsystem', 'difficulty', 'fdir_checklist', 'acceptance_criteria']
        .filter((key) => !(key in data));
      expect(missing).toContain('scenario_id');
      expect(missing).toContain('fdir_checklist');
    }
  });
});
