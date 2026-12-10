/**
 * W59: `SatelliteDigitalTwin.executeCommand` — the command dispatch table.
 *
 * The engine's command surface is the operator's only lever on the physics, and
 * several branches had NO coverage at all (measured: every `TELEMETRY_QUERY_*`
 * subsystem, both attitude-mode edges, the `ADCS_*_STAR_TRACKER` miss paths, the
 * EPS isolate/restore pair, and the SafeHold magnetorquer write). A regression in
 * an unexercised branch would show up first as a "CMD REJ" in the console with
 * no test to catch it — which is precisely the bug the BUG-04/W42 comments in
 * this file describe having shipped once already.
 *
 * Nothing here advances physics determinism: every twin is constructed with a
 * pinned `missionStartMs` and `enableLiveFeeds: false`, and no test in this file
 * mutates the seeded RNG stream.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SatelliteDigitalTwin } from './physicsEngine';
import { SPACECRAFT_MODELS } from './spacecraftModels';

const MISSION_START_MS = Date.UTC(2026, 0, 1, 0, 0, 0);
let twin: SatelliteDigitalTwin;

function makeTwin(): SatelliteDigitalTwin {
  return new SatelliteDigitalTwin(undefined, { missionStartMs: MISSION_START_MS, enableLiveFeeds: false });
}

beforeEach(() => {
  twin = makeTwin();
  twin.silent = true;
});
afterEach(() => {
  twin.destroy();
  vi.restoreAllMocks();
});

describe('W59: attitude commands', () => {
  it('ADCS_ENTER_SAFE_HOLD sets the mode and drives every magnetorquer active', () => {
    const r = twin.executeCommand('ADCS_ENTER_SAFE_HOLD');
    expect(r.success).toBe(true);
    const s = twin.getStateRef();
    expect(s.attitude.mode).toBe('SafeHold');
    expect(s.attitude.ratesDegS).toEqual([0.01, 0.01, 0.01]);
    // Every MTQ must be commanded — a partial write would leave one axis
    // un-damped in B-Dot mode, which is the whole point of the command.
    expect(s.magnetorquers.every((m) => m.isActive && m.currentAmps === 0.15)).toBe(true);
  });

  it('SET_ATTITUDE_MODE accepts every advertised mode', () => {
    for (const mode of ['SunPointing', 'NadirPointing', 'TargetTracking', 'Detumbling', 'SafeHold', 'Manual'] as const) {
      const r = twin.executeCommand('SET_ATTITUDE_MODE', { mode });
      expect(r.success).toBe(true);
      expect(twin.getStateRef().attitude.mode).toBe(mode);
    }
  });

  it('SET_ATTITUDE_MODE refuses an unknown mode honestly (T2-B1)', () => {
    twin.executeCommand('SET_ATTITUDE_MODE', { mode: 'SafeHold' });
    const r = twin.executeCommand('SET_ATTITUDE_MODE', { mode: 'NOT_A_MODE' });
    // Pre-T2-B1 this silently mapped onto NadirPointing with a success ACK —
    // a substitution the operator never asked for. Pinned by attitudeModes.test.ts.
    expect(r.success).toBe(false);
    expect(r.message).toContain('NOT_A_MODE');
    expect(twin.getStateRef().attitude.mode).toBe('SafeHold');
  });

  it('SET_ATTITUDE_MODE defaults to NadirPointing with no params', () => {
    twin.executeCommand('SET_ATTITUDE_MODE', { mode: 'SafeHold' });
    expect(twin.executeCommand('SET_ATTITUDE_MODE').success).toBe(true);
    expect(twin.getStateRef().attitude.mode).toBe('NadirPointing');
  });

  it('a non-string mode param is refused rather than poisoning state (T2-B1)', () => {
    const r = twin.executeCommand('SET_ATTITUDE_MODE', { mode: 42 as unknown as string });
    expect(r.success).toBe(false);
    expect(twin.getStateRef().attitude.mode).toBe('NadirPointing');
  });
});

describe('W59: star tracker commands', () => {
  it('ADCS_RESET_STAR_TRACKER restores lock and the yaw rate', () => {
    twin.injectFault('STAR_TRACKER_LOCK_LOSS', 1);
    twin.update(0.1);
    expect(twin.getStateRef().starTrackers.find((s) => s.id === 1)!.locked).toBe(false);

    const r = twin.executeCommand('ADCS_RESET_STAR_TRACKER', { trackerId: 1 });
    expect(r.success).toBe(true);
    const st = twin.getStateRef().starTrackers.find((s) => s.id === 1)!;
    expect(st.locked).toBe(true);
    expect(st.validRate).toBe(true);
    expect(st.trackedStars).toBe(16);
  });

  it('ADCS_SWITCH_SECONDARY_STAR_TRACKER restores the navigation path', () => {
    twin.injectFault('STAR_TRACKER_LOCK_LOSS', 1);
    twin.update(0.1);
    // Precondition: the fault degraded the PRIMARY tracker (st1) — the channel
    // this command's clear must actually recover. Without it the assertions
    // below could pass for the wrong reason (asserting on st2, which the fault
    // never touched, is trivially true).
    const st1 = twin.getStateRef().starTrackers.find((s) => s.id === 1)!;
    expect(st1.locked, 'precondition: the fault unlocked the primary tracker').toBe(false);
    expect(st1.status, 'precondition: the fault drove the primary tracker to critical').toBe('critical');

    const r = twin.executeCommand('ADCS_SWITCH_SECONDARY_STAR_TRACKER');
    expect(r.success).toBe(true);
    // The command switches navigation to ST-2...
    expect(twin.getStateRef().starTrackers.find((s) => s.id === 2)!.locked).toBe(true);
    // ...but the DEGRADED channel is st1. The command clears the fault, which
    // schedules the st1 recovery tail; over the window st1 must come back to
    // nominal rather than freezing at locked:false / critical for the session.
    for (let i = 0; i < 11; i++) twin.update(1);
    const recovered = twin.getStateRef().starTrackers.find((s) => s.id === 1)!;
    expect(recovered.status).toBe('nominal');
    expect(recovered.locked).toBe(true);
    expect(recovered.validRate).toBe(true);
  });

  it('an unknown tracker id is rejected, not silently accepted', () => {
    const r = twin.executeCommand('ADCS_RESET_STAR_TRACKER', { trackerId: 99 });
    expect(r.success).toBe(false);
    expect(r.message).toBe('CMD EXEC ERR');
  });

  it('STAR_TRACKER_LOCK_LOSS drops the star count to the authored floor', () => {
    twin.injectFault('STAR_TRACKER_LOCK_LOSS', 1, { tracked_stars_drop_to: 3 });
    twin.update(0.1);
    expect(twin.getStateRef().starTrackers.find((s) => s.id === 1)!.trackedStars).toBe(3);
  });
});

describe('W59: EPS commands', () => {
  it('EPS_ISOLATE_BATTERY_CELL takes cell 2 offline and drops its draw', () => {
    const r = twin.executeCommand('EPS_ISOLATE_BATTERY_CELL');
    expect(r.success).toBe(true);
    const cell2 = twin.getStateRef().battery.cells.find((c) => c.id === 2)!;
    expect(cell2.status).toBe('offline');
    expect(cell2.currentDrawAmps).toBe(0);
  });

  it('EPS_ISOLATE_BATTERY_CELL honours an explicit cellId', () => {
    twin.executeCommand('EPS_ISOLATE_BATTERY_CELL', { cellId: 3 });
    expect(twin.getStateRef().battery.cells.find((c) => c.id === 3)!.status).toBe('offline');
  });

  it('isolating a cell the pack does not have is rejected', () => {
    expect(twin.executeCommand('EPS_ISOLATE_BATTERY_CELL', { cellId: 42 }).success).toBe(false);
  });

  it('an offline cell is excluded from the pack voltage sum', () => {
    // WEB-B20: totalVoltageV is the ACTIVE series-cell sum, so a bypassed cell
    // must drop out or the pack reports a voltage it cannot deliver.
    const before = twin.getStateRef().battery.totalVoltageV;
    twin.executeCommand('EPS_ISOLATE_BATTERY_CELL', { cellId: 2 });
    twin.update(0.1);
    const after = twin.getStateRef().battery.totalVoltageV;
    expect(after).toBeLessThan(before);
  });

  it('shed commands LATCH across ticks rather than decaying to a one-tick no-op', () => {
    // H-2: the display placeholder (2.7 A) is a one-frame value; what must
    // persist is the recomputed SHED bus demand, (105 - 30) / 28.12 ≈ 2.667 A.
    // Without the latch the next tick restores the full 105 W demand (≈3.73 A).
    twin.executeCommand('EPS_SHED_NONESSENTIAL_LOADS');
    twin.update(0.1);
    twin.update(0.1);
    expect(twin.getStateRef().battery.totalCurrentAmps).toBeCloseTo(75 / 28.12, 6);
    expect(twin.getStateRef().battery.status).toBe('warning');
  });

  it('restore commands release the latch and re-power the payload', () => {
    twin.executeCommand('EPS_SHED_NONESSENTIAL_LOADS');
    twin.update(0.1);
    const r = twin.executeCommand('EPS_RESTORE_PAYLOAD_POWER');
    expect(r.success).toBe(true);
    expect(twin.getStateRef().battery.status).toBe('nominal');
    // Released: the bus demand returns to full on the next tick.
    const restored = twin.getStateRef().battery.totalCurrentAmps;
    twin.update(0.1);
    expect(twin.getStateRef().battery.totalCurrentAmps).toBeGreaterThan(restored);
  });

  it('restore does not nominalise the battery while a cell is critical', () => {
    // The EPS restore only clears the WARNING status when no cell is critical;
    // blanking it here would hide a runaway from the bus summary.
    twin.executeCommand('EPS_SHED_NONESSENTIAL_LOADS');
    twin.update(0.1);
    twin.getStateRef().battery.cells[0]!.status = 'critical';
    twin.executeCommand('EPS_DISABLE_EMERGENCY_SHEDDING');
    expect(twin.getStateRef().battery.status).not.toBe('nominal');
  });
});

describe('W59: TELEMETRY_QUERY is read-only and total', () => {
  it.each([
    ['ADCS', /RW-1:.*RW-2:.*RW-3:.*RW-4:/s],
    ['EPS', /bus .*V, SoC .*%, cells /],
    ['PROPULSION', /tank .*bar, chamber .*C/],
    ['SOMETHING_ELSE', /global health .*%, mission T\+/],
  ])('%s returns a formatted snapshot', (subsystem, pattern) => {
    const r = twin.executeCommand('TELEMETRY_QUERY_ADCS_SUBSYSTEM', { subsystem });
    expect(r.success).toBe(true);
    expect(r.message).toMatch(pattern);
  });

  it('never mutates state — a query is not a command', () => {
    // NO update() between the two reads: the claim is that the COMMAND mutates
    // nothing, and a tick would legitimately advance every battery field.
    const before = twin.getState();
    twin.executeCommand('TELEMETRY_QUERY_ADCS_SUBSYSTEM', { subsystem: 'EPS' });
    twin.executeCommand('TELEMETRY_QUERY_ADCS_SUBSYSTEM', { subsystem: 'ADCS' });
    twin.executeCommand('TELEMETRY_QUERY_ADCS_SUBSYSTEM', { subsystem: 'PROPULSION' });
    const after = twin.getState();
    expect(after.battery).toEqual(before.battery);
    expect(after.reactionWheels).toEqual(before.reactionWheels);
    expect(after.propulsion).toEqual(before.propulsion);
    expect(after.attitude).toEqual(before.attitude);
    expect(after.missionTimeSeconds).toBe(before.missionTimeSeconds);
    expect(after.globalHealth).toBe(before.globalHealth);
  });

  it('a non-string subsystem falls back to ADCS rather than throwing', () => {
    const r = twin.executeCommand('TELEMETRY_QUERY_ADCS_SUBSYSTEM', { subsystem: 7 as unknown as string });
    expect(r.success).toBe(true);
    expect(r.message).toContain('RW-1');
  });

  it('the subsystem is case-normalised', () => {
    const lower = twin.executeCommand('TELEMETRY_QUERY_ADCS_SUBSYSTEM', { subsystem: 'eps' });
    expect(lower.message).toContain('EPS');
  });
});

describe('W59: propulsion commands', () => {
  it('a purge on a HEALTHY vehicle is an acknowledged no-op', () => {
    // K1V-02: the old unconditional -1.5 bar drove the tank monotonically to
    // the 12.0 floor with no recovery path, so a nominal vehicle reported a
    // pressure that never came back.
    const before = twin.getStateRef().propulsion.tankPressureBar;
    const r = twin.executeCommand('PROPULSION_PURGE_VALVE');
    expect(r.success).toBe(true);
    expect(r.message).toMatch(/no overpressure latched/i);
    twin.update(0.1);
    expect(twin.getStateRef().propulsion.tankPressureBar).toBe(before);
  });

  it('a purge under an ACTIVE overpressure vents and can clear the fault', () => {
    twin.injectFault('PROPULSION_OVERPRESSURE', 1);
    const r = twin.executeCommand('PROPULSION_PURGE_VALVE');
    expect(r.success).toBe(true);
    expect(twin.getStateRef().propulsion.status).toBe('nominal');
    // Chamber temp is pulled back toward its floor, never below it.
    expect(twin.getStateRef().propulsion.chamberTempC).toBeGreaterThanOrEqual(21.0);
  });
});

describe('W59: wheel spare switch', () => {
  it('deselects RW-2, activates RW-4, and reports both transitions', () => {
    const r = twin.executeCommand('ADCS_SWITCH_WHEEL_SPARE');
    expect(r.success).toBe(true);
    const wheels = twin.getStateRef().reactionWheels;
    expect(wheels.find((w) => w.id === 2)!.isActive).toBe(false);
    expect(wheels.find((w) => w.id === 4)!.isActive).toBe(true);
    expect(wheels.find((w) => w.id === 4)!.targetSpeedRpm).toBe(1800);
    // Both transitions are announced, so the operator log explains the swap.
    expect(twin.getAlarms().some((a) => a.title.includes('RW-2'))).toBe(true);
    expect(twin.getAlarms().some((a) => a.title.includes('RW-4'))).toBe(true);
  });

  it('RW-4 actually spins UP toward its target over the recovery tail', () => {
    // Pre-fix the spare wheel's speed never left 0, so the swap was cosmetic.
    twin.executeCommand('ADCS_SWITCH_WHEEL_SPARE');
    for (let i = 0; i < 150; i++) twin.update(0.1);
    const rw4 = twin.getStateRef().reactionWheels.find((w) => w.id === 4)!;
    expect(rw4.speedRpm).toBeGreaterThan(1000);
    expect(rw4.currentDrawAmps).toBeGreaterThan(0.1);
  });

  it('clearing a never-active fault charges NO health penalty (K1-01)', () => {
    const before = twin.getStateRef().globalHealth;
    twin.executeCommand('ADCS_SWITCH_WHEEL_SPARE');
    twin.update(0.1);
    // A phantom penalty here drove globalHealth 100 -> 55 on the FIRST purge
    // of a healthy spacecraft and flipped the AAR verdict to "Mission Impaired".
    expect(twin.getStateRef().globalHealth).toBe(before);
  });
});

describe('W61: public update timestep validation and clamp', () => {
  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0.1])(
    'invalid dt=%s is a no-op across the full state',
    (dt) => {
      const before = structuredClone(twin.getStateRef());
      const tickBefore = twin.getStateRef().missionTimeSeconds;
      const result = twin.update(dt);
      expect(result).toBe(twin.getStateRef());
      expect(twin.getStateRef()).toEqual(before);
      expect(twin.getStateRef().missionTimeSeconds).toBe(tickBefore);
    },
  );

  it('caps a long finite stall at 10 seconds for mission time and every timestep-driven subsystem', () => {
    const long = makeTwin();
    const capped = makeTwin();
    try {
      // Ensure continuous timestep paths are observable: manual attitude rates,
      // solar panels, battery accounting and an active wheel fault/recovery path.
      long.silent = true;
      capped.silent = true;
      const longState = long.getStateRef();
      const cappedState = capped.getStateRef();
      longState.attitude.mode = 'Manual';
      cappedState.attitude.mode = 'Manual';
      longState.attitude.ratesDegS = [0.2, -0.1, 0.05];
      cappedState.attitude.ratesDegS = [0.2, -0.1, 0.05];
      longState.attitude.rollDeg = cappedState.attitude.rollDeg = 10;
      longState.attitude.pitchDeg = cappedState.attitude.pitchDeg = 5;
      longState.attitude.yawDeg = cappedState.attitude.yawDeg = 20;
      long.injectFault('RW2_BEARING_DEGRADATION', 1);
      capped.injectFault('RW2_BEARING_DEGRADATION', 1);

      long.update(100);
      capped.update(10);

      // A capped 100 s stall must be observationally equivalent to a 10 s step;
      // compare the fields that consume dt, not just the clock.
      const a = long.getStateRef();
      const b = capped.getStateRef();
      expect(a.missionTimeSeconds).toBeCloseTo(b.missionTimeSeconds, 12);
      expect(a.attitude.rollDeg).toBeCloseTo(b.attitude.rollDeg, 8);
      expect(a.attitude.pitchDeg).toBeCloseTo(b.attitude.pitchDeg, 8);
      expect(a.attitude.yawDeg).toBeCloseTo(b.attitude.yawDeg, 8);
      expect(a.attitude.ratesDegS).toEqual(b.attitude.ratesDegS);
      expect(a.reactionWheels.map((w) => w.currentDrawAmps)).toEqual(b.reactionWheels.map((w) => w.currentDrawAmps));
      expect(a.reactionWheels.map((w) => w.temperatureC)).toEqual(b.reactionWheels.map((w) => w.temperatureC));
      expect(a.thermalNodes.map((n) => n.temperatureC)).toEqual(b.thermalNodes.map((n) => n.temperatureC));
      expect(a.battery.stateOfChargePct).toBeCloseTo(b.battery.stateOfChargePct, 12);
    } finally {
      long.destroy();
      capped.destroy();
    }
  });
});

describe('W59: spacecraft model swap', () => {
  it('rebuilds a fresh T+0 nominal and drops prior fault state', () => {
    twin.injectFault('RW2_BEARING_DEGRADATION', 1);
    twin.update(5);
    expect(twin.getStateRef().missionTimeSeconds).toBeGreaterThan(0);

    const other = SPACECRAFT_MODELS[2]!;
    twin.setSpacecraftModel(other);
    const s = twin.getStateRef();
    expect(s.spacecraftModel.id).toBe(other.id);
    expect(s.missionTimeSeconds).toBe(0);
    expect(s.activeAlarmsCount).toBe(0);
    expect(twin.getAlarms()).toHaveLength(0);
  });

  it('does not inherit a latched load-shed from the previous vehicle', () => {
    twin.executeCommand('EPS_SHED_NONESSENTIAL_LOADS');
    twin.setSpacecraftModel(SPACECRAFT_MODELS[1]!);
    twin.update(0.1);
    // Vehicle B must start on the full bus demand, not the shed one.
    expect(twin.getStateRef().battery.status).toBe('nominal');
  });
});

describe('A2-Ticket-2: countdown mechanics and RF gate are unchanged', () => {
  // The rehearsal countdown is an admitted device: it must keep flipping
  // isInPass on elapsed time, and the RF carrier must keep requiring
  // elevation >= minElevationDeg. These pins keep a Phase-2 display fix from
  // "fixing" the countdown itself or weakening the (correct) RF gate.
  it('keeps isInPass countdown-driven across a tick', () => {
    // istrac-blr seeds in-pass over Bengaluru (satellite starts co-located, so
    // geometry also agrees). Place the satellite on the far side of Earth so
    // elevation goes negative: the countdown must STILL say in-pass and the
    // RF carrier must STILL be down — the disagreement the renderer pins cover.
    const s = twin.getStateRef();
    const blr = s.groundStations.find((g) => g.id === 'istrac-blr')!;
    expect(blr.isInPass).toBe(true);
    s.latitudeDeg = -blr.latitude;
    s.longitudeDeg = blr.longitude + 180;
    twin.update(0.1);
    const after = twin.getStateRef();
    const blrAfter = after.groundStations.find((g) => g.id === 'istrac-blr')!;
    expect(blrAfter.isInPass).toBe(true); // countdown unchanged by geometry
    expect(blrAfter.elevationDeg).toBeLessThan(blrAfter.minElevationDeg);
    expect(after.activeGroundStation.id).toBe('istrac-blr');
    expect(after.rf.carrierLock).toBe(false); // RF gate requires elevation
  });
});