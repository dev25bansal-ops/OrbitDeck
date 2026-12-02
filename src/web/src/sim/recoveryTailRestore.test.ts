/**
 * T2-2 (Medium, P2, VERIFIED): a checkpoint captured MID-RECOVERY-TAIL restores
 * degraded telemetry with NO tail and NO active fault to re-write it.
 *
 * `scheduleRecoveryTailForFault` (the clear path) defines seven telemetry
 * recovery tails — rw2, cell2, prop, star-tracker, comms, bus, sensor — plus
 * the RW-4 spare-switch spin-up transient. `restoreCheckpoint` used to
 * synthesize only the first four from its own hand-copied conditions. A branch
 * fork / failover seed taken within ~10 s of a clear therefore captured the
 * still-degraded readings, dropped the (non-serializable) tail closures, and
 * nothing ever wrote those fields again:
 *
 *   - comms  (COMMS_LINK_LOSS)     tx power frozen part-way, e.g. ~23 dBm
 *   - bus    (POWER_RAIL_FAILURE)  bus V frozen below regulation (~25 V),
 *                                  divided by in the section-4 power math
 *   - sensor (SENSOR_RAIL_DROPOUT) cell-1 temperature frozen mid-quench
 *   - rw4    (spare switch)        RW-4 speed frozen part-way to 1800 rpm
 *
 * This is the WEB-B2 freeze class reintroduced through the restore path: the
 * uninterrupted twin decays toward nominal; the restored twin holds the
 * captured value forever.
 *
 * Each test below runs the exact sequence the finding prescribes:
 *   (a) run a twin with the fault active past its ramp,
 *   (b) clear it and step ~2 s into the 10 s tail,
 *   (c) export a checkpoint,
 *   (d) restore into a fresh twin,
 *   (e) assert the restored twin DECAYS the degraded reading toward nominal
 *       over the tail. Pre-fix (RED, captured on this engine) every value
 *       below stays FROZEN at the captured reading forever.
 *
 * Determinism: pinned `missionStartMs`, live feeds off — no assertion depends
 * on wall clock or Math.random.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { SatelliteDigitalTwin } from './physicsEngine';

const MISSION_START_MS = Date.UTC(2026, 0, 1, 0, 0, 0);
/** The recovery tail is 10 s (RECOVERY_TAIL_DURATION_SEC); 11 × 1 s is safely past it. */
const TAIL_SETTLE_TICKS = 11;

let twin: SatelliteDigitalTwin;

function makeTwin(): SatelliteDigitalTwin {
  const t = new SatelliteDigitalTwin(undefined, { missionStartMs: MISSION_START_MS, enableLiveFeeds: false });
  t.silent = true;
  return t;
}

/** (d): a fresh twin seeded from the source's checkpoint (the branch/failover fork). */
function forkFrom(source: SatelliteDigitalTwin): SatelliteDigitalTwin {
  const f = makeTwin();
  f.restoreCheckpoint(source.exportCheckpoint());
  return f;
}

afterEach(() => {
  twin?.destroy();
});

describe('T2-2: comms tail (COMMS_LINK_LOSS) survives a checkpoint restore', () => {
  it('a mid-tail checkpoint restores a DECAYING tx power, not a frozen one', () => {
    // (a) 10 s of PA failure: tx ramps 30 → 15 dBm at the default 1.5 dB/s.
    twin = makeTwin();
    twin.injectFault('COMMS_LINK_LOSS', 1.0);
    for (let i = 0; i < 10; i++) twin.update(1);
    const faulted = twin.getStateRef().rf.txPowerDbm;
    expect(faulted, 'precondition: the fault ramped tx power down to 15 dBm').toBeCloseTo(15, 6);

    // (b) clear, then step 2 s INTO the 10 s tail.
    twin.clearFault('COMMS_LINK_LOSS');
    for (let i = 0; i < 2; i++) twin.update(1);
    const captured = twin.getStateRef().rf.txPowerDbm;
    expect(captured, 'precondition: the fork captures a mid-tail reading').toBeGreaterThan(faulted);
    expect(captured).toBeLessThan(30);

    // (c)+(d) fork from the mid-tail checkpoint.
    const forked = forkFrom(twin);
    try {
      expect(forked.getStateRef().rf.txPowerDbm).toBeCloseTo(captured, 12);

      // (e) the restored twin must keep decaying toward 30 dBm.
      for (let i = 0; i < 5; i++) forked.update(1);
      const midway = forked.getStateRef().rf.txPowerDbm;
      expect(
        midway,
        `restored tx power after 5 s of tail is ${midway} dBm; pre-fix it stays ` +
          `FROZEN at the captured ${captured} dBm (no tail, no active fault writes it)`,
      ).toBeGreaterThan(captured + 3);

      // The tail is finite and snaps to the nominal 30 dBm at settlement.
      for (let i = 0; i < TAIL_SETTLE_TICKS - 5; i++) forked.update(1);
      expect(forked.getStateRef().rf.txPowerDbm).toBe(30);
    } finally {
      forked.destroy();
    }
  });
});

describe('T2-2: bus tail (POWER_RAIL_FAILURE) survives a checkpoint restore', () => {
  it('a mid-tail checkpoint restores bus voltage that decays back to regulation', () => {
    // (a) 10 s of rail failure: bus ramps 28.12 → the 22.0 V floor.
    twin = makeTwin();
    twin.injectFault('POWER_RAIL_FAILURE', 1.0);
    for (let i = 0; i < 10; i++) twin.update(1);
    expect(twin.getStateRef().battery.busVoltageV, 'precondition: the bus hit its floor').toBeCloseTo(22.0, 6);

    // (b) clear, then step 2 s into the tail.
    twin.clearFault('POWER_RAIL_FAILURE');
    for (let i = 0; i < 2; i++) twin.update(1);
    const captured = twin.getStateRef().battery.busVoltageV;
    expect(captured, 'precondition: the fork captures a mid-tail bus voltage').toBeGreaterThan(22.0);
    expect(captured).toBeLessThan(28.12);

    // (c)+(d)
    const forked = forkFrom(twin);
    try {
      expect(forked.getStateRef().battery.busVoltageV).toBeCloseTo(captured, 12);

      // (e) decay toward regulated 28.12 V.
      for (let i = 0; i < 5; i++) forked.update(1);
      const midway = forked.getStateRef().battery.busVoltageV;
      expect(
        midway,
        `restored bus voltage after 5 s of tail is ${midway} V; pre-fix it stays ` +
          `FROZEN at the captured ${captured} V and keeps skewing the section-4 current/SoC math`,
      ).toBeGreaterThan(captured + 1);

      for (let i = 0; i < TAIL_SETTLE_TICKS - 5; i++) forked.update(1);
      expect(forked.getStateRef().battery.busVoltageV).toBe(28.12);
    } finally {
      forked.destroy();
    }
  });
});

describe('T2-2: sensor tail (SENSOR_RAIL_DROPOUT) survives a checkpoint restore', () => {
  it('a mid-tail checkpoint restores a cell-1 thermistor that decays back to nominal', () => {
    // (a) 10 s of dead sensor rail: cell-1 falls 21.4 → 9.4 °C at 1.2 °C/s.
    twin = makeTwin();
    twin.injectFault('SENSOR_RAIL_DROPOUT', 1.0);
    for (let i = 0; i < 10; i++) twin.update(1);
    expect(twin.getStateRef().battery.cells.find((c) => c.id === 1)!.temperatureC).toBeCloseTo(9.4, 6);

    // (b) clear, then step 2 s into the tail.
    twin.clearFault('SENSOR_RAIL_DROPOUT');
    for (let i = 0; i < 2; i++) twin.update(1);
    const cell1 = () => twin.getStateRef().battery.cells.find((c) => c.id === 1)!;
    const captured = cell1().temperatureC;
    expect(captured, 'precondition: the fork captures a mid-quench reading').toBeGreaterThan(9.4);
    expect(captured).toBeLessThan(21.4);

    // (c)+(d)
    const forked = forkFrom(twin);
    try {
      const forkedCell1 = () => forked.getStateRef().battery.cells.find((c) => c.id === 1)!;
      expect(forkedCell1().temperatureC).toBeCloseTo(captured, 12);

      // (e) decay toward the 21.4 °C nominal.
      for (let i = 0; i < 5; i++) forked.update(1);
      const midway = forkedCell1().temperatureC;
      expect(
        midway,
        `restored cell-1 temperature after 5 s of tail is ${midway} °C; pre-fix it stays ` +
          `FROZEN sub-redline at the captured ${captured} °C`,
      ).toBeGreaterThan(captured + 3);

      for (let i = 0; i < TAIL_SETTLE_TICKS - 5; i++) forked.update(1);
      expect(forkedCell1().temperatureC).toBe(21.4);
    } finally {
      forked.destroy();
    }
  });
});

describe('T2-2: RW-4 spin-up transient survives a checkpoint restore', () => {
  it('a mid-switch checkpoint restores an RW-4 that finishes spinning up to its target', () => {
    // (a) degrade RW-2, then execute the spare switch — the engine schedules
    // the rw4_spinup transient (0 → 1800 rpm, τ = 3 s) alongside the clear.
    twin = makeTwin();
    twin.injectFault('RW2_BEARING_DEGRADATION', 1.0);
    for (let i = 0; i < 10; i++) twin.update(1);
    expect(twin.executeCommand('ADCS_SWITCH_WHEEL_SPARE').success).toBe(true);

    // (b) step 2 s INTO the switch transient.
    for (let i = 0; i < 2; i++) twin.update(1);
    const rw4 = () => twin.getStateRef().reactionWheels.find((w) => w.id === 4)!;
    const capturedSpeed = rw4().speedRpm;
    const capturedAmps = rw4().currentDrawAmps;
    expect(capturedSpeed, 'precondition: RW-4 is part-way to its 1800 rpm target').toBeGreaterThan(0);
    expect(capturedSpeed).toBeLessThan(1800);
    expect(capturedAmps).toBeLessThan(0.40);

    // (c)+(d)
    const forked = forkFrom(twin);
    try {
      const forkedRw4 = () => forked.getStateRef().reactionWheels.find((w) => w.id === 4)!;
      expect(forkedRw4().speedRpm).toBeCloseTo(capturedSpeed, 12);

      // (e) the transient must continue: speed climbs toward target, draw toward nominal.
      for (let i = 0; i < 5; i++) forked.update(1);
      expect(
        forkedRw4().speedRpm,
        `restored RW-4 after 5 s of transient is ${forkedRw4().speedRpm} rpm; pre-fix it stays ` +
          `FROZEN at the captured ${capturedSpeed} rpm forever`,
      ).toBeGreaterThan(capturedSpeed + 500);

      for (let i = 0; i < TAIL_SETTLE_TICKS - 5; i++) forked.update(1);
      expect(forkedRw4().speedRpm).toBe(1800);
      expect(forkedRw4().currentDrawAmps).toBe(0.40);
      expect(forkedRw4().status).toBe('nominal');
    } finally {
      forked.destroy();
    }
  });
});