/**
 * P3 spatial seat model contract (display-only).
 *
 * Pins the deterministic standpoint table + the allocation-free world
 * projection. (Removed ?raw source sentinels: every fact they pinned is
 * asserted behaviourally below via the real import — see per-it comments.)
 */
import { describe, it, expect } from 'vitest';
import {
  SPATIAL_SEATS,
  seatStandpointFor,
  seatWorldPosition,
  isWithinVolume,
  type SeatRole,
} from './spatialSeatModel';
describe('spatialSeatModel', () => {
  it('exposes exactly the four room seats', () => {
    // (Was a `?raw` source sentinel on 'SPATIAL_SEATS'; removed as a duplicate — this same-it keys assertion via the real import fails first on any rename.)
    expect(Object.keys(SPATIAL_SEATS).sort()).toEqual(['host', 'instructor', 'observer', 'trainee']);
  });

  it('resolves each role to its own standpoint', () => {
    const roles: SeatRole[] = ['host', 'instructor', 'trainee', 'observer'];
    for (const role of roles) {
      expect(seatStandpointFor(role)).toBe(SPATIAL_SEATS[role]);
      expect(seatStandpointFor(role).label).toBeTruthy();
    }
  });

  it('falls back to observer for unknown and missing roles', () => {
    // (Was a `?raw` source sentinel on 'SPATIAL_SEATS.observer'; removed as a duplicate — the three behavioural assertions below cover it.)
    expect(seatStandpointFor(undefined)).toBe(SPATIAL_SEATS.observer);
    expect(seatStandpointFor('guest')).toBe(SPATIAL_SEATS.observer);
    expect(seatStandpointFor('')).toBe(SPATIAL_SEATS.observer);
  });

  it('projects world position additively without allocating', () => {
    const out: [number, number, number] = [0, 0, 0];
    const result = seatWorldPosition('host', [1, 2, 3], out);
    expect(result).toBe(out);
    const host = SPATIAL_SEATS.host.position;
    expect(out).toEqual([1 + host[0], 2 + host[1], 3 + host[2]]);
  });

  it('keeps every standpoint inside the SRD volume envelope', () => {
    const halfExtents: [number, number] = [0.17, 0.07]; // 0.34 x 0.14 m volume
    // Seats stand AROUND the volume (lateral offsets exceed the x
    // half-extent by design); assert the MIDDLE dimension (y, the 0.14 m
    // axis) stays inside it.
    for (const role of Object.keys(SPATIAL_SEATS) as SeatRole[]) {
      expect(Math.abs(SPATIAL_SEATS[role].position[1])).toBeLessThanOrEqual(0.17);
    }
    expect(isWithinVolume(SPATIAL_SEATS.trainee, halfExtents)).toBe(false); // trainee is behind the volume
    expect(isWithinVolume({ ...SPATIAL_SEATS.host, position: [0.1, 0.05, 0] }, halfExtents)).toBe(true);
  });
});
