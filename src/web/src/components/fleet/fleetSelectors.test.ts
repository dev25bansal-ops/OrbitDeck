/**
 * W59 — pure selector tests for the fleet module.
 *
 * WHY A SEPARATE SUITE: with the shipped demo snapshot, every filter matches
 * at least one row, so the EMPTY-filter branch and the empty-fleet
 * division-by-zero branch are UNREACHABLE through the rendered view. A test
 * that only drives the UI cannot reach them — the first version of the
 * empty-state test in w59SmallFolders.test.tsx was misnamed and asserted the
 * grid was *not* empty, so it proved nothing. These tests exercise the
 * predicates directly with synthetic fleets.
 *
 * These are EXECUTED assertions, not source scans.
 */
import { describe, expect, it } from 'vitest';
import { SPACECRAFT_MODELS } from '../../sim/spacecraftModels';
import {
  FLEET_FILTERS,
  activePasses,
  conjunctionAlerts,
  filterFleet,
  fleetIntegrityPct,
  isFaulted,
  matchesFilter,
  resolveTwinModel,
  type FleetSatellite,
} from './fleetSelectors';

const base = (over: Partial<FleetSatellite> = {}): FleetSatellite => ({
  id: 'x-1',
  name: 'Test Sat',
  noradId: 1,
  altitudeKm: 500,
  lat: 0,
  lng: 0,
  healthPct: 100,
  status: 'Nominal',
  activeAlarmCount: 0,
  batterySocPct: 100,
  solarWatts: 100,
  nextPassGs: 'GS-1',
  nextPassInMin: 10,
  conjunctionRisk: 'LOW',
  missDistanceKm: 900,
  ...over,
});

describe('fleet selectors — resolveTwinModel binds by ID, never by index', () => {
  it('returns the registry entry whose id matches exactly', () => {
    for (const model of SPACECRAFT_MODELS) {
      expect(resolveTwinModel(model.id)?.id).toBe(model.id);
    }
    // The registry loop must exercise real entries, not vacuously pass on [].
    expect(SPACECRAFT_MODELS.length).toBeGreaterThan(0);
    expect(resolveTwinModel('galaxeye-drishti-01')?.id).toBe('galaxeye-drishti-01');
  });

  it('does NOT fall back to index 0 for an unknown id', () => {
    // The original bug shape: an unknown satellite silently received
    // SPACECRAFT_MODELS[0]. This must be undefined so the UI can disable.
    expect(resolveTwinModel('pixxel-firefly-03')).toBeUndefined();
    expect(resolveTwinModel('does-not-exist')).toBeUndefined();
    expect(resolveTwinModel('')).toBeUndefined();
  });

  it('is not fooled by a prefix/substring id', () => {
    // A `.startsWith` or partial matcher would attach the wrong spacecraft.
    expect(resolveTwinModel('pixxel-firefly')).toBeUndefined();
    expect(resolveTwinModel('pixxel-firefly-0')).toBeUndefined();
  });

  it('is case sensitive, so a differently-cased id does not attach', () => {
    expect(resolveTwinModel('PIXEL-FIREFLY-01')).toBeUndefined();
  });

  it('returns undefined for the known twin-less satellite in the snapshot', () => {
    // pixxel-firefly-03 appears in FLEET_SNAPSHOT but not in the registry.
    expect(SPACECRAFT_MODELS.some((m) => m.id === 'pixxel-firefly-03')).toBe(false);
    expect(resolveTwinModel('pixxel-firefly-03')).toBeUndefined();
  });
});

describe('fleet selectors — fleetIntegrityPct guards division by zero', () => {
  it('returns null (not NaN) for an EMPTY fleet', () => {
    // THE regression: `sum / 0` is NaN, and NaN rendered into the operator's
    // integrity index reads as a broken console.
    const result = fleetIntegrityPct([]);
    expect(result).toBeNull();
    expect(Number.isNaN(result as unknown as number)).toBe(false);
  });

  it('returns 0 for a single satellite at zero health (0/1 is a real 0)', () => {
    expect(fleetIntegrityPct([base({ healthPct: 0 })])).toBe(0);
  });

  it('computes the arithmetic mean across the fleet', () => {
    const fleet = [base({ healthPct: 50 }), base({ healthPct: 100 }), base({ healthPct: 25 })];
    expect(fleetIntegrityPct(fleet)).toBeCloseTo(58.333, 2);
  });

  it('returns null (not NaN) when fleet health values are non-finite or undefined', () => {
    expect(fleetIntegrityPct([base({ healthPct: NaN })])).toBeNull();
    expect(fleetIntegrityPct([base({ healthPct: undefined as unknown as number })])).toBeNull();
  });
});

describe('fleet selectors — filterFleet reaches the empty-result branch', () => {
  it('returns every row for ALL', () => {
    const fleet = [base({ id: 'a' }), base({ id: 'b' })];
    expect(filterFleet(fleet, 'ALL')).toHaveLength(2);
  });

  it('returns an EMPTY array when a filter matches nothing (the unreachable UI branch)', () => {
    const allNominal = [base({ id: 'a', status: 'Nominal' }), base({ id: 'b', status: 'Nominal' })];
    const alerts = filterFleet(allNominal, 'ALERT');
    expect(alerts).toEqual([]);
    expect(alerts).toHaveLength(0);
  });

  it('returns an empty array for an empty fleet under every filter', () => {
    for (const f of FLEET_FILTERS) {
      expect(filterFleet([], f)).toEqual([]);
    }
  });

  it('treats Eclipse as NOMINAL (healthy, merely unilluminated)', () => {
    const eclipse = base({ status: 'Eclipse' });
    expect(matchesFilter(eclipse, 'NOMINAL')).toBe(true);
    expect(matchesFilter(eclipse, 'ALERT')).toBe(false);
  });

  it('matches ALERT on an active anomaly even with zero alarm count', () => {
    expect(matchesFilter(base({ status: 'Anomaly Active', activeAlarmCount: 0 }), 'ALERT')).toBe(true);
  });

  it('matches ALERT on a live alarm count even when status reads Nominal', () => {
    expect(matchesFilter(base({ status: 'Nominal', activeAlarmCount: 2 }), 'ALERT')).toBe(true);
  });

  it('matches ALERT on a live alarm with any non-anomaly status', () => {
    expect(matchesFilter(base({ status: 'Safe Mode', activeAlarmCount: 1 }), 'ALERT')).toBe(true);
  });

  it('does not match NOMINAL for Safe Mode (an anomaly, not a nominal state)', () => {
    expect(matchesFilter(base({ status: 'Safe Mode' }), 'NOMINAL')).toBe(false);
  });

  it('NOMINAL and ALERT are NOT a partition — a Nominal row with a live alarm is in both', () => {
    // Deliberate, and worth pinning so a future "fix" does not silently drop a
    // spacecraft from the operator's alert view. `status` is the bus's own
    // assessment while `activeAlarmCount` is the alarm ledger; a satellite can
    // read Nominal while an alarm is still open. An earlier version of this
    // test asserted a partition and failed — the assertion was wrong, not the
    // code. The two views are different questions, not complementary halves.
    const ambiguous = base({ status: 'Nominal', activeAlarmCount: 1 });
    expect(matchesFilter(ambiguous, 'NOMINAL')).toBe(true);
    expect(matchesFilter(ambiguous, 'ALERT')).toBe(true);
  });

  it('a purely nominal, alarm-free row is NOMINAL-only', () => {
    const clean = base({ status: 'Nominal', activeAlarmCount: 0 });
    expect(matchesFilter(clean, 'NOMINAL')).toBe(true);
    expect(matchesFilter(clean, 'ALERT')).toBe(false);
  });
});

describe('fleet selectors — isFaulted / activePasses / conjunctionAlerts', () => {
  it('isFaulted is true for an anomaly or any live alarm', () => {
    expect(isFaulted(base({ status: 'Anomaly Active' }))).toBe(true);
    expect(isFaulted(base({ activeAlarmCount: 1 }))).toBe(true);
    expect(isFaulted(base({ status: 'Nominal' }))).toBe(false);
    expect(isFaulted(base({ status: 'Eclipse' }))).toBe(false);
  });

  it('activePasses selects only AOS passes and tolerates an empty fleet', () => {
    const fleet = [
      base({ id: 'a', nextPassInMin: 0 }),
      base({ id: 'b', nextPassInMin: 5 }),
      base({ id: 'c', nextPassInMin: 0 }),
    ];
    expect(activePasses(fleet).map((s) => s.id)).toEqual(['a', 'c']);
    expect(activePasses([])).toEqual([]);
  });

  it('conjunctionAlerts selects MED and HIGH but not LOW', () => {
    const fleet = [
      base({ id: 'low', conjunctionRisk: 'LOW' }),
      base({ id: 'med', conjunctionRisk: 'MED' }),
      base({ id: 'high', conjunctionRisk: 'HIGH' }),
    ];
    expect(conjunctionAlerts(fleet).map((s) => s.id)).toEqual(['med', 'high']);
    expect(conjunctionAlerts([])).toEqual([]);
  });
});