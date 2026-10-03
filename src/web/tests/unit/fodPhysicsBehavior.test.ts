import { describe, expect, it } from 'vitest';
import { SatelliteDigitalTwin } from '../../src/sim/physicsEngine';

describe('FOD-backed physics behavior', () => {
  it('does not declare an EPS emergency from temperature without low voltage', () => {
    const twin = new SatelliteDigitalTwin(undefined, { enableLiveFeeds: false });
    twin.injectFault('BATTERY_CELL2_THERMAL_RUNAWAY', 1);
    for (let i = 0; i < 300; i++) twin.update(0.1);
    let cell = twin.getStateRef().battery.cells.find((candidate) => candidate.id === 2)!;
    expect(cell.temperatureC).toBeGreaterThan(45);
    expect(cell.voltageV).toBeGreaterThan(3.2);
    expect(twin.getAlarms().some((alarm) => alarm.id === 'bat_cell2_critical')).toBe(false);

    for (let i = 0; i < 20; i++) twin.update(0.1);
    cell = twin.getStateRef().battery.cells.find((candidate) => candidate.id === 2)!;
    expect(cell.voltageV).toBeLessThan(3.2);
    expect(twin.getAlarms().some((alarm) => alarm.id === 'bat_cell2_critical')).toBe(true);
    twin.destroy();
  });

  it('consumes authored star-tracker flags and star-count parameters', () => {
    const twin = new SatelliteDigitalTwin(undefined, { enableLiveFeeds: false });
    twin.injectFault('STAR_TRACKER_LOCK_LOSS', 1, {
      corrupted_pattern_matching: true,
      tracked_stars_drop_to: 3,
    });
    twin.update(0.1);
    expect(twin.getStateRef().starTrackers[0].trackedStars).toBe(3);
    twin.destroy();
  });

  it('keeps propulsion above the FOD warning without inventing an emergency tier', () => {
    const twin = new SatelliteDigitalTwin(undefined, { enableLiveFeeds: false });
    twin.injectFault('PROPULSION_OVERPRESSURE', 1);
    for (let i = 0; i < 500; i++) twin.update(0.1);
    const pressure = twin.getStateRef().propulsion.tankPressureBar;
    expect(pressure).toBeGreaterThan(21);
    expect(twin.getStateRef().propulsion.status).toBe('warning');
    expect(twin.getAlarms().some((alarm) => alarm.id === 'prop_overpressure_crit')).toBe(false);
    twin.destroy();
  });
});
