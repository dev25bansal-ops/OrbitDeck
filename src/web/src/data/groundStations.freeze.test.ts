/**
 * W68 — `data/groundStations.ts`: the registry is `readonly GroundStation[]`,
 * which TypeScript enforces at compile time only. The array is NOT
 * `Object.freeze`d, so a JavaScript caller (or an `as any` escape) can rewrite
 * a station's `latDeg`/`antennas` and corrupt every other consumer's view for
 * the session.
 *
 * The blast radius is real: `sim/groundStationSeed.ts:88-112` reads
 * `GROUND_STATIONS` at BOOT to build the twin's initial ground-station list
 * (`buildInitialGroundStations`), and the MCC surfaces (GroundTrackWall,
 * ConsoleLayout, PassLutTable) all render from the same array. A single
 * mutation at boot therefore poisons both the physics seed and every later
 * render — the W64 shared-reference-mutation class. (COASTLINE_GROUPS in
 * mccCoastlines.ts has the same shape and is frozen by the same change; the
 * note in mccCoastlines.test.ts is reconciled there.)
 *
 * FIX: `Object.freeze` each station (and its nested `antennas`) and the array
 * itself, so the runtime matches the declared `readonly` type.
 *
 * A read-only write-scan across all in-bounds consumers (sim/state/services/
 * components) confirmed NO consumer writes to any registry member, so freezing
 * is safe; this test pins it so a future mutation path cannot be introduced
 * silently.
 */
import { describe, expect, it } from 'vitest';
import { GROUND_STATIONS } from './groundStations';

describe('groundStations.ts — the registry is frozen at the runtime, not just the type', () => {
  it('the array and every station (and its antennas) are frozen', () => {
    expect(GROUND_STATIONS.length).toBeGreaterThan(0);
    expect(Object.isFrozen(GROUND_STATIONS)).toBe(true);
    for (const s of GROUND_STATIONS) {
      expect(Object.isFrozen(s), `station ${s.id} is not frozen`).toBe(true);
      expect(Object.isFrozen(s.antennas), `station ${s.id} antennas are not frozen`).toBe(true);
    }
  });

  it('a property-write on a station is a no-op (cannot poison the boot seed / later renders)', () => {
    const before = GROUND_STATIONS[0].latDeg;
    // In strict mode (vitest ESM) a write to a frozen object throws; in sloppy
    // mode it silently no-ops. Either way the value must be unchanged.
    let threw = false;
    try {
      (GROUND_STATIONS[0] as { latDeg: number }).latDeg = 999;
    } catch {
      threw = true;
    }
    expect(GROUND_STATIONS[0].latDeg, 'a mutation must not change the station').toBe(before);
    // And the nested antennas cannot be pushed into either.
    const beforeAntennas = GROUND_STATIONS[0].antennas.length;
    try {
      (GROUND_STATIONS[0].antennas as string[]).push('rogue antenna');
    } catch {
      threw = true;
    }
    expect(GROUND_STATIONS[0].antennas.length).toBe(beforeAntennas);
    void threw;
  });
});
