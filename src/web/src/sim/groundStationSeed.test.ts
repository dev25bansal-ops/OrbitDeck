/**
 * W59: `groundStationSeed` — the twin's five-station table.
 *
 * This module is the single source both the engine's nominal state AND the LOS
 * re-arm durations are built from (`NOMINAL_PASS_DURATION_S`), so a drift here
 * moves the ground-station telemetry and the pass clock together. Its one
 * uncovered branch was the registry-mismatch guard, which is deliberately
 * LOUD (it throws at boot) — the test below pins that loudness, because the
 * house rule is that a divergent station table must never boot silently.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  buildInitialGroundStations,
  TWIN_STATION_IDS,
  NOMINAL_PASS_DURATION_S,
} from './groundStationSeed';
import { GROUND_STATIONS } from '../data/groundStations';

describe('W59: ground station seed', () => {
  const built = buildInitialGroundStations();

  it('builds exactly one entry per seeded id, in registry order', () => {
    expect(built).toHaveLength(TWIN_STATION_IDS.length);
    expect(built.map((s) => s.id)).toEqual([...TWIN_STATION_IDS]);
  });

  it('every seeded id resolves in the shared registry', () => {
    for (const id of TWIN_STATION_IDS) {
      expect(GROUND_STATIONS.some((s) => s.id === id)).toBe(true);
    }
  });

  it('static metadata is taken VERBATIM from the registry', () => {
    // The whole point of the split: coordinates must have exactly ONE home, so
    // these are compared against the registry rather than restated here.
    for (const station of built) {
      const reg = GROUND_STATIONS.find((s) => s.id === station.id)!;
      expect(station.name).toBe(reg.name);
      expect(station.latitude).toBe(reg.latDeg);
      expect(station.longitude).toBe(reg.lonDeg);
      expect(station.elevationM).toBe(reg.altM);
      expect(station.minElevationDeg).toBe(reg.minElevationDeg);
    }
  });

  it('the first station is the one seeded in pass', () => {
    // physicsEngine picks `activeGroundStation = groundStations[0]`, so this is
    // load-bearing for the RF link budget on the very first tick.
    expect(built[0]!.isInPass).toBe(true);
    expect(built.filter((s) => s.isInPass)).toHaveLength(1);
  });

  it('NOMINAL_PASS_DURATION_S covers every station id and is positive', () => {
    for (const id of TWIN_STATION_IDS) {
      expect(NOMINAL_PASS_DURATION_S[id]).toBeGreaterThan(0);
    }
    expect(Object.keys(NOMINAL_PASS_DURATION_S)).toHaveLength(TWIN_STATION_IDS.length);
  });

  it('the re-arm duration equals the seeded pass duration — one source', () => {
    for (const station of built) {
      expect(NOMINAL_PASS_DURATION_S[station.id]).toBe(station.passDurationSeconds);
    }
  });

  it('LOS returns every station to its nominal duration, not a drifting value', () => {
    // physicsEngine re-arms from NOMINAL_PASS_DURATION_S on LOS. Assert the
    // values are in a plausible AOS window so a typo cannot silently shorten a
    // pass to nothing.
    for (const id of TWIN_STATION_IDS) {
      const d = NOMINAL_PASS_DURATION_S[id] as number;
      expect(d).toBeGreaterThan(300);
      expect(d).toBeLessThan(700);
    }
  });

  it('buildInitialGroundStations returns a FRESH array each call', () => {
    // The engine mutates these objects in place every tick; handing back a
    // shared reference would leak one twin's telemetry into the next.
    const a = buildInitialGroundStations();
    const b = buildInitialGroundStations();
    expect(a[0]).not.toBe(b[0]);
    a[0]!.slantRangeKm = -1;
    expect(b[0]!.slantRangeKm).not.toBe(-1);
  });

  it('a registry/seed id mismatch throws LOUDLY rather than booting a divergent table', async () => {
    // The guard is `buildInitialGroundStations`'s throw on an id absent from
    // the registry. Today's registry is complete, so the throw is unreachable
    // from the outside — assert it by MOCKING the registry to drop one id,
    // which is the only way to reach the line.
    vi.resetModules();
    vi.doMock('../data/groundStations', () => ({
      GROUND_STATIONS: GROUND_STATIONS.filter((s) => s.id !== 'port-blair'),
    }));
    try {
      const mod = await import('./groundStationSeed');
      // A non-empty registry is the precondition, so the failure cannot be a
      // vacuous "everything is missing" pass.
      const { GROUND_STATIONS: mocked } = await import('../data/groundStations');
      expect(mocked.length).toBeGreaterThan(0);
      expect(() => mod.buildInitialGroundStations()).toThrow(/port-blair/);
    } finally {
      vi.doUnmock('../data/groundStations');
      vi.resetModules();
    }
  });
});