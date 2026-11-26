import { describe, it, expect } from 'vitest';
import {
  SUPPORTED_FAULT_TYPES,
  DEFAULT_FALLBACK_FAULT,
  LIBRARY_SCENARIO_FAULTS,
  normalizeFaultType,
  compileInjectBlock,
  resolveScenarioFault,
  resolveInjectIntensity,
  normalizeInjectParams,
} from '../../src/scenarios/faultRouting';

// C2/FEAT-2: authored scenarios must inject the fault declared in their YAML inject block
// instead of the hardcoded RW2_BEARING_DEGRADATION the hook used to fall back to.

describe('SUPPORTED_FAULT_TYPES matches the twin (C2/FEAT-2)', () => {
  it('lists exactly the fault strings physicsEngine has effects for', () => {
    expect([...SUPPORTED_FAULT_TYPES]).toEqual([
      'RW2_BEARING_DEGRADATION',
      'BATTERY_CELL2_THERMAL_RUNAWAY',
      'STAR_TRACKER_LOCK_LOSS',
      'PROPULSION_OVERPRESSURE',
      'COMMS_LINK_LOSS',
      'POWER_RAIL_FAILURE',
      'SENSOR_RAIL_DROPOUT',
    ]);
  });
});

describe('normalizeFaultType (modal fault_type validation)', () => {
  it('accepts the exact twin fault strings', () => {
    for (const fault of SUPPORTED_FAULT_TYPES) {
      expect(normalizeFaultType(fault)).toBe(fault);
    }
  });

  it('accepts the design-spec alias names, case-insensitively', () => {
    expect(normalizeFaultType('BAT_CELL2_THERMAL_RUNAWAY')).toBe('BATTERY_CELL2_THERMAL_RUNAWAY');
    expect(normalizeFaultType('prop_tank_leak')).toBe('PROPULSION_OVERPRESSURE');
    expect(normalizeFaultType('  Star_Tracker_Blind  ')).toBe('STAR_TRACKER_LOCK_LOSS');
  });

  it('rejects unsupported declarations', () => {
    expect(normalizeFaultType('sensor_noise_injection')).toBeNull();
    expect(normalizeFaultType('step')).toBeNull();
    expect(normalizeFaultType('')).toBeNull();
    expect(normalizeFaultType(42)).toBeNull();
    expect(normalizeFaultType(undefined)).toBeNull();
  });
});

describe('resolveScenarioFault (hook fault decision)', () => {
  it('injects the authored fault on a custom SCN-<timestamp> scenario', () => {
    const r = resolveScenarioFault({ id: 'SCN-1735689600000', faultType: 'BATTERY_CELL2_THERMAL_RUNAWAY' });
    expect(r.fault).toBe('BATTERY_CELL2_THERMAL_RUNAWAY');
    expect(r.usedAuthoredFault).toBe(true);
    expect(r.declaredFaultType).toBeUndefined();
  });

  it('maps design-spec aliases onto the twin fault strings', () => {
    expect(resolveScenarioFault({ id: 'SCN-1', faultType: 'BAT_CELL2_THERMAL_RUNAWAY' }).fault)
      .toBe('BATTERY_CELL2_THERMAL_RUNAWAY');
    expect(resolveScenarioFault({ id: 'SCN-2', faultType: 'PROP_TANK_LEAK' }).fault)
      .toBe('PROPULSION_OVERPRESSURE');
    expect(resolveScenarioFault({ id: 'SCN-3', faultType: 'star_tracker_blind' }).fault)
      .toBe('STAR_TRACKER_LOCK_LOSS');
  });

  it('falls back safely for an unknown library id without faultType', () => {
    const r = resolveScenarioFault({ id: 'SCN-9999-unknown' });
    expect(r.fault).toBe(DEFAULT_FALLBACK_FAULT);
    expect(r.fault).toBe('RW2_BEARING_DEGRADATION');
    expect(r.usedAuthoredFault).toBe(false);
    expect(r.declaredFaultType).toBeUndefined();
  });

  it('keeps the hardcoded mapping for the four known library ids', () => {
    for (const [id, fault] of Object.entries(LIBRARY_SCENARIO_FAULTS)) {
      const r = resolveScenarioFault({ id });
      expect(r.fault).toBe(fault);
      expect(r.usedAuthoredFault).toBe(false);
    }
    expect(LIBRARY_SCENARIO_FAULTS['SCN-ADCS-01']).toBe('RW2_BEARING_DEGRADATION');
    expect(LIBRARY_SCENARIO_FAULTS['SCN-EPS-02']).toBe('BATTERY_CELL2_THERMAL_RUNAWAY');
    expect(LIBRARY_SCENARIO_FAULTS['SCN-ADCS-03']).toBe('STAR_TRACKER_LOCK_LOSS');
    expect(LIBRARY_SCENARIO_FAULTS['SCN-PROP-04']).toBe('PROPULSION_OVERPRESSURE');
  });

  it('honors an authored faultType even when it collides with a library id', () => {
    const r = resolveScenarioFault({ id: 'SCN-ADCS-01', faultType: 'PROP_TANK_LEAK' });
    expect(r.fault).toBe('PROPULSION_OVERPRESSURE');
    expect(r.usedAuthoredFault).toBe(true);
  });

  it('toasts-worthy: surfaces unsupported declarations instead of honoring them', () => {
    const r = resolveScenarioFault({ id: 'SCN-123', faultType: 'sensor_noise_injection' });
    expect(r.usedAuthoredFault).toBe(false);
    expect(r.declaredFaultType).toBe('sensor_noise_injection');
    expect(r.fault).toBe(DEFAULT_FALLBACK_FAULT);
  });

  it('treats blank faultType declarations as absent', () => {
    const r = resolveScenarioFault({ id: 'SCN-123', faultType: '   ' });
    expect(r.usedAuthoredFault).toBe(false);
    expect(r.declaredFaultType).toBeUndefined();
  });

  it('uses the authored intensity from injectParams and sanitizes it', () => {
    expect(resolveScenarioFault({ id: 'SCN-1', faultType: 'PROP_TANK_LEAK', injectParams: { intensity: 0.5 } }).intensity).toBe(0.5);
    expect(resolveScenarioFault({ id: 'SCN-1', faultType: 'PROP_TANK_LEAK', injectParams: { intensity: 5 } }).intensity).toBe(2);
    expect(resolveScenarioFault({ id: 'SCN-1', faultType: 'PROP_TANK_LEAK', injectParams: { intensity: -1 } }).intensity).toBe(1.0);
    expect(resolveScenarioFault({ id: 'SCN-1', faultType: 'PROP_TANK_LEAK', injectParams: {} }).intensity).toBe(1.0);
    expect(resolveScenarioFault({ id: 'SCN-1', faultType: 'PROP_TANK_LEAK' }).intensity).toBe(1.0);
  });

  it('preserves finite authored inject parameters in the resolution', () => {
    const injectParams = {
      pressure_ramp_rate_bar_per_sec: 0.42,
      terminal_pressure_bar: 23.1,
      burst_threshold_bar: 26,
    };
    const r = resolveScenarioFault({
      id: 'SCN-1',
      faultType: 'PROP_TANK_LEAK',
      injectParams,
    });

    expect(r.injectParams).toEqual(injectParams);
    expect(r.injectParams).not.toBe(injectParams);
  });
});

describe('compileInjectBlock (ScenarioAuthoringModal compile path)', () => {
  it('carries a supported fault_type, onset, intensity and numeric parameters', () => {
    const compiled = compileInjectBlock({
      target_component: 'reaction_wheel[3]',
      fault_type: 'RW2_BEARING_DEGRADATION',
      intensity: 1.5,
      onset_time_s: 12,
      parameters: { noise_variance_rpm: 85.0, current_ripple_amps: 0.22 },
    });
    expect(compiled.faultType).toBe('RW2_BEARING_DEGRADATION');
    expect(compiled.declaredFaultType).toBeUndefined();
    expect(compiled.onsetTimeS).toBe(12);
    expect(compiled.intensity).toBe(1.5);
    expect(compiled.numericParams).toEqual({ noise_variance_rpm: 85, current_ripple_amps: 0.22 });
  });

  it('rejects an unsupported fault_type but surfaces the raw declaration for the warning toast', () => {
    const compiled = compileInjectBlock({ fault_type: 'sensor_noise_injection', onset_time_s: 5 });
    expect(compiled.faultType).toBeUndefined();
    expect(compiled.declaredFaultType).toBe('sensor_noise_injection');
  });

  it('defaults everything sensible when the inject block is missing or malformed', () => {
    expect(compileInjectBlock(undefined)).toEqual({
      onsetTimeS: 5,
      intensity: 1.0,
      numericParams: {},
    });
    expect(compileInjectBlock('not-a-mapping')).toEqual({
      onsetTimeS: 5,
      intensity: 1.0,
      numericParams: {},
    });
    // A11 MINOR-5: onset 0 is a legitimate "inject at mission start" — the old
    // `Number(x) || 5` coercion silently moved it to T+5 s. Only non-finite or
    // negative values fall back to the 5 s default now.
    expect(compileInjectBlock({ onset_time_s: 0 }).onsetTimeS).toBe(0);
    expect(compileInjectBlock({ onset_time_s: -2 }).onsetTimeS).toBe(5);
    expect(compileInjectBlock({ onset_time_s: 'soon' }).onsetTimeS).toBe(5);
  });

  it('reads intensity from inject.intensity, falling back to inject.parameters.intensity', () => {
    expect(compileInjectBlock({ intensity: 0.4 }).intensity).toBe(0.4);
    expect(compileInjectBlock({ parameters: { intensity: 1.25 } }).intensity).toBe(1.25);
    expect(compileInjectBlock({ intensity: '2.0' }).intensity).toBe(2);
    expect(compileInjectBlock({ intensity: 9 }).intensity).toBe(2); // clamped to MAX
    // A11 MINOR-6: positive intensities are clamped to the [0.1, 2] band — a 0.01
    // declaration can never drive a fault ramp across an alarm threshold.
    expect(compileInjectBlock({ intensity: 0.01 }).intensity).toBe(0.1); // clamped to MIN
    expect(compileInjectBlock({ intensity: -3 }).intensity).toBe(1.0); // non-positive → default
    expect(compileInjectBlock({}).intensity).toBe(1.0);
  });

  it('preserves finite numeric and boolean parameters and drops unsupported values', () => {
    const compiled = compileInjectBlock({
      parameters: {
        noise_variance_rpm: 85,
        label: 'jitter',
        nested: { a: 1 },
        ratio: '0.5',
        corrupted_pattern_matching: true,
      },
    });
    expect(compiled.numericParams).toEqual({
      noise_variance_rpm: 85,
      ratio: 0.5,
      corrupted_pattern_matching: true,
    });
  });
});

describe('normalizeInjectParams (scenario-to-physics boundary)', () => {
  it('copies finite numeric and boolean values and returns a fresh object', () => {
    const source = { pressure_ramp_rate_bar_per_sec: 0.42, ratio: '0.5', corrupted_pattern_matching: true };
    const normalized = normalizeInjectParams(source);

    expect(normalized).toEqual({ pressure_ramp_rate_bar_per_sec: 0.42, ratio: 0.5, corrupted_pattern_matching: true });
    expect(normalized).not.toBe(source);
  });

  it('drops absent, nonnumeric, and nested unsupported values', () => {
    expect(normalizeInjectParams()).toEqual({});
    expect(normalizeInjectParams(null)).toEqual({});
    expect(normalizeInjectParams({ value: Number.NaN, nested: { value: 1 }, label: 'jitter' })).toEqual({});
  });
});

describe('resolveInjectIntensity', () => {
  it('defaults to 1.0 and clamps the upper bound', () => {
    expect(resolveInjectIntensity(undefined)).toBe(1.0);
    expect(resolveInjectIntensity({})).toBe(1.0);
    expect(resolveInjectIntensity({ intensity: 2 })).toBe(2);
    expect(resolveInjectIntensity({ intensity: Number.NaN })).toBe(1.0);
  });
});
