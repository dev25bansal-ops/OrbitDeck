/**
 * D21: faultNames shared module test depth.
 * Covers SUPPORTED_FAULT_TYPES completeness, normalizeFaultType behavior,
 * DEFAULT_FALLBACK_FAULT validity, and LIBRARY_SCENARIO_FAULTS mapping.
 */
import { describe, it, expect } from 'vitest';
import {
  SUPPORTED_FAULT_TYPES,
  DEFAULT_FALLBACK_FAULT,
  LIBRARY_SCENARIO_FAULTS,
  normalizeFaultType,
} from '../../shared/faultNames.js';

describe('D21: SUPPORTED_FAULT_TYPES', () => {
  it('contains at least 4 fault types', () => {
    expect(SUPPORTED_FAULT_TYPES.length).toBeGreaterThanOrEqual(4);
  });

  it('all entries are non-empty strings', () => {
    for (const f of SUPPORTED_FAULT_TYPES) {
      expect(typeof f).toBe('string');
      expect(f.length).toBeGreaterThan(0);
    }
  });

  it('all entries are uppercase with underscores (SCREAMING_SNAKE_CASE)', () => {
    for (const f of SUPPORTED_FAULT_TYPES) {
      expect(f).toBe(f.toUpperCase());
      expect(f).toMatch(/^[A-Z][A-Z0-9_]*$/);
    }
  });

  it('includes RW2_BEARING_DEGRADATION (the canonical demo fault)', () => {
    expect(SUPPORTED_FAULT_TYPES).toContain('RW2_BEARING_DEGRADATION');
  });

  it('has no duplicates', () => {
    expect(new Set(SUPPORTED_FAULT_TYPES).size).toBe(SUPPORTED_FAULT_TYPES.length);
  });
});

describe('D21: DEFAULT_FALLBACK_FAULT', () => {
  it('is a member of SUPPORTED_FAULT_TYPES', () => {
    expect(SUPPORTED_FAULT_TYPES).toContain(DEFAULT_FALLBACK_FAULT);
  });

  it('is RW2_BEARING_DEGRADATION', () => {
    expect(DEFAULT_FALLBACK_FAULT).toBe('RW2_BEARING_DEGRADATION');
  });
});

describe('D21: normalizeFaultType', () => {
  it('returns the exact match for a valid fault type', () => {
    for (const f of SUPPORTED_FAULT_TYPES) {
      expect(normalizeFaultType(f)).toBe(f);
    }
  });

  it('is case-insensitive (normalizes lowercase input)', () => {
    const result = normalizeFaultType('rw2_bearing_degradation');
    expect(result).toBe('RW2_BEARING_DEGRADATION');
  });

  it('trims whitespace before matching', () => {
    const result = normalizeFaultType('  RW2_BEARING_DEGRADATION  ');
    expect(result).toBe('RW2_BEARING_DEGRADATION');
  });

  it('returns null for unknown fault types', () => {
    expect(normalizeFaultType('NOT_A_FAULT')).toBeNull();
    expect(normalizeFaultType('')).toBeNull();
  });

  it('returns null for non-string inputs', () => {
    expect(normalizeFaultType(null)).toBeNull();
    expect(normalizeFaultType(undefined)).toBeNull();
    expect(normalizeFaultType(123)).toBeNull();
    expect(normalizeFaultType({})).toBeNull();
  });

  it('returns null for numeric-like strings', () => {
    expect(normalizeFaultType('42')).toBeNull();
  });
});

describe('D21: LIBRARY_SCENARIO_FAULTS', () => {
  it('maps scenario IDs to valid fault types', () => {
    for (const [scenarioId, fault] of Object.entries(LIBRARY_SCENARIO_FAULTS)) {
      expect(SUPPORTED_FAULT_TYPES, `scenario ${scenarioId}`).toContain(fault);
    }
  });

  it('has at least 3 scenario mappings', () => {
    expect(Object.keys(LIBRARY_SCENARIO_FAULTS).length).toBeGreaterThanOrEqual(3);
  });

  it('all keys are non-empty strings', () => {
    for (const key of Object.keys(LIBRARY_SCENARIO_FAULTS)) {
      expect(key.length).toBeGreaterThan(0);
    }
  });
});
