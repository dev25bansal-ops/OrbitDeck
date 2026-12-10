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
      parameters: { friction_coeff_initial: 0.011, friction_rate_per_sec: 0.0015, friction_coeff_terminal: 0.085 },
    });
    expect(compiled.faultType).toBe('RW2_BEARING_DEGRADATION');
    expect(compiled.declaredFaultType).toBeUndefined();
    expect(compiled.onsetTimeS).toBe(12);
    expect(compiled.intensity).toBe(1.5);
    expect(compiled.numericParams).toEqual({ friction_coeff_initial: 0.011, friction_rate_per_sec: 0.0015, friction_coeff_terminal: 0.085 });
  });

  it('G2 Slice A descope: descoped RW-2 keys are dropped by the per-fault contract', () => {
    const compiled = compileInjectBlock({
      fault_type: 'RW2_BEARING_DEGRADATION',
      parameters: { motor_torque_constant_kt: 0.035, thermal_coupling_c_per_amp: 18.5, noise_variance_rpm: 85, current_ripple_amps: 0.22 },
    });
    expect(compiled.numericParams).toEqual({});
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
        friction_rate_per_sec: 85,
        label: 'jitter',
        nested: { a: 1 },
        ratio: '0.5',
        corrupted_pattern_matching: true,
      },
    });
    expect(compiled.numericParams).toEqual({
      friction_rate_per_sec: 85,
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

// A4 hardening wave: surfacing the inert keys must not strip them. The 13 keys
// the twin does not read (INERT_FAULT_PARAMETERS in faultRouting.ts, pinned in
// src/scenarios/faultRouting.test.ts) still cross the scenario/physics boundary
// exactly as before — this suite pins the compiled and resolved shapes so the
// diagnostic can never silently become a filter.
describe('A4: inert keys still compile and resolve byte-identically', () => {
  it('compileInjectBlock carries inert keys verbatim in numericParams', () => {
    const compiled = compileInjectBlock({
      fault_type: 'RW2_BEARING_DEGRADATION',
      onset_time_s: 12,
      intensity: 1.5,
      parameters: {
        friction_coeff_initial: 0.011,
        friction_coeff_terminal: 0.085,
        friction_rate_per_sec: 0.01,
      },
    });
    expect(compiled).toEqual({
      faultType: 'RW2_BEARING_DEGRADATION',
      onsetTimeS: 12,
      intensity: 1.5,
      numericParams: {
        friction_coeff_initial: 0.011,
        friction_coeff_terminal: 0.085,
        friction_rate_per_sec: 0.01,
      },
    });
  });

  it('compileInjectBlock keeps a propulsion pack declaring only the inert key', () => {
    const compiled = compileInjectBlock({
      fault_type: 'PROPULSION_OVERPRESSURE',
      parameters: { burst_threshold_bar: 26 },
    });
    expect(compiled.faultType).toBe('PROPULSION_OVERPRESSURE');
    expect(compiled.numericParams).toEqual({ burst_threshold_bar: 26 });
  });

  it('resolveScenarioFault carries inert keys verbatim in injectParams', () => {
    // Fixture uses STAR_TRACKER keys: still inert after Slice B (Slice C decides).
    const r = resolveScenarioFault({
      id: 'SCN-ADCS-03',
      faultType: 'STAR_TRACKER_LOCK_LOSS',
      injectParams: {
        corrupted_pattern_matching: true,
        tracked_stars_drop_to: 2,
        quaternion_noise_sigma: 0.5,
      },
    });
    expect(r.fault).toBe('STAR_TRACKER_LOCK_LOSS');
    expect(r.usedAuthoredFault).toBe(true);
    expect(r.intensity).toBe(1.0);
    expect(r.injectParams).toEqual({
      corrupted_pattern_matching: true,
      tracked_stars_drop_to: 2,
      quaternion_noise_sigma: 0.5,
    });
  });

  it('G2 Slice B descope: internal_short_resistance_ohm no longer crosses for BATTERY', () => {
    const r = resolveScenarioFault({
      id: 'SCN-EPS-02',
      faultType: 'BATTERY_CELL2_THERMAL_RUNAWAY',
      injectParams: {
        internal_short_resistance_ohm: 0.08,
        exothermic_heating_rate_c_per_sec: 0.8,
        terminal_temperature_c: 88,
        voltage_decay_rate_v_per_sec: 0.03,
      },
    });
    expect(r.injectParams).toEqual({
      exothermic_heating_rate_c_per_sec: 0.8,
      terminal_temperature_c: 88,
      voltage_decay_rate_v_per_sec: 0.03,
    });
  });

  it('resolveScenarioFault on the library path still gates by the resolved fault', () => {
    const r = resolveScenarioFault({
      id: 'SCN-PROP-04',
      injectParams: {
        burst_threshold_bar: 26,
        pressure_ramp_rate_bar_per_sec: 0.42,
        tracked_stars_drop_to: 3,
      },
    });
    expect(r.fault).toBe('PROPULSION_OVERPRESSURE');
    expect(r.usedAuthoredFault).toBe(false);
    expect(r.intensity).toBe(1.0);
    expect(r.injectParams).toEqual({
      burst_threshold_bar: 26,
      pressure_ramp_rate_bar_per_sec: 0.42,
    });
  });
});
