/**
 * D13: 3D viewer tuning constants test depth.
 * Covers type correctness, physical plausibility, array alignment,
 * color hex validity, emissive ranges, and cross-constant invariants.
 */
import { describe, it, expect } from 'vitest';
import * as TUNING from '../../src/components/3d/tuning';

describe('D13: orbital / attitude domain', () => {
  it('ORBITAL_PERIOD_FLOOR_S is positive and >= 60', () => {
    expect(TUNING.ORBITAL_PERIOD_FLOOR_S).toBeGreaterThanOrEqual(60);
  });

  it('ORBIT_TIME_COMPRESSION_DEFAULT is in the options list', () => {
    expect(TUNING.ORBIT_TIME_COMPRESSION_OPTIONS).toContain(TUNING.ORBIT_TIME_COMPRESSION_DEFAULT);
  });

  it('ORBIT_TIME_COMPRESSION_OPTIONS and LABELS are index-aligned', () => {
    expect(TUNING.ORBIT_TIME_COMPRESSION_OPTIONS.length).toBe(TUNING.ORBIT_TIME_COMPRESSION_LABELS.length);
  });

  it('compression options are strictly increasing', () => {
    const opts = TUNING.ORBIT_TIME_COMPRESSION_OPTIONS;
    for (let i = 1; i < opts.length; i++) {
      expect(opts[i]).toBeGreaterThan(opts[i - 1]);
    }
  });

  it('FOLLOW_MIN_DISTANCE is positive', () => {
    expect(TUNING.FOLLOW_MIN_DISTANCE).toBeGreaterThan(0);
  });

  it('FOLLOW_TARGET_LERP_K is positive', () => {
    expect(TUNING.FOLLOW_TARGET_LERP_K).toBeGreaterThan(0);
  });

  it('SUBSATELLITE_DOT_RADIUS is smaller than the scene Earth radius', () => {
    expect(TUNING.SUBSATELLITE_DOT_RADIUS).toBeLessThan(TUNING.SCENE_EARTH_RADIUS);
  });

  it('EARTH_RADIUS_KM is physically correct (~6371)', () => {
    expect(TUNING.EARTH_RADIUS_KM).toBeGreaterThan(6300);
    expect(TUNING.EARTH_RADIUS_KM).toBeLessThan(6400);
  });

  it('SCENE_EARTH_RADIUS is positive', () => {
    expect(TUNING.SCENE_EARTH_RADIUS).toBeGreaterThan(0);
  });

  it('EARTH_GROUP_POSITION is a 3-tuple of numbers', () => {
    expect(TUNING.EARTH_GROUP_POSITION).toHaveLength(3);
    for (const v of TUNING.EARTH_GROUP_POSITION) {
      expect(typeof v).toBe('number');
    }
  });

  it('VELOCITY_REF_KMS is plausible LEO velocity (7-8 km/s)', () => {
    expect(TUNING.VELOCITY_REF_KMS).toBeGreaterThanOrEqual(7);
    expect(TUNING.VELOCITY_REF_KMS).toBeLessThanOrEqual(8);
  });

  it('VELOCITY_ARROW_MIN_SCALE < 1 < VELOCITY_ARROW_MAX_SCALE', () => {
    expect(TUNING.VELOCITY_ARROW_MIN_SCALE).toBeLessThan(1);
    expect(TUNING.VELOCITY_ARROW_MAX_SCALE).toBeGreaterThan(1);
  });
});

describe('D13: thermal fallbacks', () => {
  it('THERMAL_FALLBACK_OBC_C is a plausible electronics temperature', () => {
    expect(TUNING.THERMAL_FALLBACK_OBC_C).toBeGreaterThan(0);
    expect(TUNING.THERMAL_FALLBACK_OBC_C).toBeLessThan(60);
  });

  it('THERMAL_FALLBACK_PAYLOAD_C is a plausible radiator temperature', () => {
    expect(TUNING.THERMAL_FALLBACK_PAYLOAD_C).toBeGreaterThan(-50);
    expect(TUNING.THERMAL_FALLBACK_PAYLOAD_C).toBeLessThan(50);
  });
});

describe('D13: material / emissive domain', () => {
  it('EMISSIVE_HALF is exactly 0.5', () => {
    expect(TUNING.EMISSIVE_HALF).toBe(0.5);
  });

  it('EMISSIVE_NONE is exactly 0', () => {
    expect(TUNING.EMISSIVE_NONE).toBe(0);
  });

  it('RW ramp RPMs are strictly increasing', () => {
    expect(TUNING.RW_RAMP_LOW_RPM).toBeLessThan(TUNING.RW_RAMP_HIGH_RPM);
    expect(TUNING.RW_RAMP_HIGH_RPM).toBeLessThan(TUNING.RW_RAMP_PEAK_RPM);
  });

  it('RW_ROTATION_FACTOR is in (0, 1]', () => {
    expect(TUNING.RW_ROTATION_FACTOR).toBeGreaterThan(0);
    expect(TUNING.RW_ROTATION_FACTOR).toBeLessThanOrEqual(1);
  });

  it('pulse amplitudes are positive and base+amp <= 1.5', () => {
    expect(TUNING.RW2_PULSE_AMP).toBeGreaterThan(0);
    expect(TUNING.RW2_PULSE_BASE + TUNING.RW2_PULSE_AMP).toBeLessThanOrEqual(1.5);
    expect(TUNING.ST1_PULSE_BASE + TUNING.ST1_PULSE_AMP).toBeLessThanOrEqual(1.5);
  });

  it('LED blink frequency is positive', () => {
    expect(TUNING.LED_BLINK_FREQ_HZ).toBeGreaterThan(0);
  });

  it('LED intensity values are in [0, 1]', () => {
    expect(TUNING.LED_LOCKED_INTENSITY).toBeGreaterThanOrEqual(0);
    expect(TUNING.LED_LOCKED_INTENSITY).toBeLessThanOrEqual(1);
    expect(TUNING.LED_UNLOCKED_PEAK).toBeLessThanOrEqual(1);
    expect(TUNING.LED_UNLOCKED_BASE).toBeGreaterThanOrEqual(0);
  });
});

describe('D13: dish sway / solar panel', () => {
  it('DISH_SWAY_FREQ_HZ is positive and slow (< 1 Hz)', () => {
    expect(TUNING.DISH_SWAY_FREQ_HZ).toBeGreaterThan(0);
    expect(TUNING.DISH_SWAY_FREQ_HZ).toBeLessThan(1);
  });

  it('DISH_SWAY_DEG is a small angle (< 10 degrees)', () => {
    expect(TUNING.DISH_SWAY_DEG).toBeGreaterThan(0);
    expect(TUNING.DISH_SWAY_DEG).toBeLessThan(10);
  });

  it('DISH_SWAY_FREQ2_RATIO is irrational-like (golden ratio)', () => {
    expect(TUNING.DISH_SWAY_FREQ2_RATIO).toBeCloseTo(1.618, 2);
  });

  it('SOLAR_POWER_LOW_W < SOLAR_POWER_HIGH_W', () => {
    expect(TUNING.SOLAR_POWER_LOW_W).toBeLessThan(TUNING.SOLAR_POWER_HIGH_W);
  });

  it('SOLAR_POWER_BASE_INTENSITY is in [0, 1]', () => {
    expect(TUNING.SOLAR_POWER_BASE_INTENSITY).toBeGreaterThanOrEqual(0);
    expect(TUNING.SOLAR_POWER_BASE_INTENSITY).toBeLessThanOrEqual(1);
  });

  it('SOLAR_XRAY_BOOST is >= 1 (amplification)', () => {
    expect(TUNING.SOLAR_XRAY_BOOST).toBeGreaterThanOrEqual(1);
  });
});

describe('D13: color palette', () => {
  const colorEntries = Object.entries(TUNING).filter(([k]) => k.startsWith('COLOR_'));

  it('all COLOR_ constants are valid hex integers (0x000000..0xFFFFFF)', () => {
    for (const [key, value] of colorEntries) {
      expect(typeof value, key).toBe('number');
      expect(value, key).toBeGreaterThanOrEqual(0);
      expect(value, key).toBeLessThanOrEqual(0xffffff);
      expect(Number.isInteger(value), key).toBe(true);
    }
  });

  it('at least 15 color constants are exported', () => {
    expect(colorEntries.length).toBeGreaterThanOrEqual(15);
  });

  it('axis colors are distinct', () => {
    const axes = [TUNING.COLOR_X_AXIS_RED, TUNING.COLOR_Y_AXIS_GREEN, TUNING.COLOR_Z_AXIS_BLUE];
    expect(new Set(axes).size).toBe(3);
  });

  it('WHITE and BLACK are correct', () => {
    expect(TUNING.COLOR_HEX_WHITE).toBe(0xffffff);
    expect(TUNING.COLOR_HEX_BLACK).toBe(0x000000);
  });
});
