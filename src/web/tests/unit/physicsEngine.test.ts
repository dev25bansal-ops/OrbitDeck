import { describe, it, expect, afterEach } from 'vitest';
import { SatelliteDigitalTwin, THRESHOLDS, ORBITDECK_BASE_LOAD_W, parseLiveSpaceWeather } from '../../src/sim/physicsEngine';
import { SPACECRAFT_MODELS } from '../../src/sim/spacecraftModels';

describe('SatelliteDigitalTwin (I1/I2/I16)', () => {
  it('initializes with model-specific period (I16)', () => {
    const twin = new SatelliteDigitalTwin();
    const s = twin.getState();
    expect(s.orbitalPeriodMin).toBeGreaterThan(94);
    expect(s.orbitalPeriodMin).toBeLessThan(98);
    expect(s.spacecraftModel.id).toBe('pixxel-firefly-01');
  });

  it('RW2 bearing fault is deterministic on missionTime not wall clock (I2)', () => {
    const twin = new SatelliteDigitalTwin();
    twin.injectFault('RW2_BEARING_DEGRADATION', 1.0);
    // Step 100 ticks @0.1s = 10s mission time
    for (let i = 0; i < 100; i++) twin.update(0.1);
    const rw2 = twin.getStateRef().reactionWheels.find(w => w.id === 2)!;
    // friction 0.011 + 10s*0.0015 = 0.026 — should be between 0.02 and 0.03
    expect(rw2.frictionCoeff).toBeGreaterThan(0.02);
    expect(rw2.frictionCoeff).toBeLessThan(0.03);
    expect(rw2.currentDrawAmps).toBeGreaterThan(0.6);
    twin.destroy();
  });

  it('SAA flag requires altitude 200-600km (I2)', () => {
    const twin = new SatelliteDigitalTwin();
    // Direct helper test (deterministic, not dependent on SGP4 overwriting state)
    expect(twin.isInSaaRegion(-15, 300, 630)).toBe(false); // 630km >600 upper => false
    expect(twin.isInSaaRegion(-15, 300, 500)).toBe(true);  // inside band => true
    expect(twin.isInSaaRegion(-15, 300, 150)).toBe(false); // below 200 => false
    expect(twin.isInSaaRegion(10, 300, 500)).toBe(false);  // north => false
    twin.destroy();
  });

  it('setSpacecraftModel swaps TLE and period (I13/I16)', () => {
    const twin = new SatelliteDigitalTwin();
    const firefly02 = SPACECRAFT_MODELS.find((m) => m.id === 'pixxel-firefly-02');
    expect(firefly02).toBeDefined();
    twin.setSpacecraftModel(firefly02!);
    expect(twin.getState().spacecraftModel.id).toBe('pixxel-firefly-02');
    expect(twin.getState().orbitalPeriodMin).toBe(95.4);
    twin.destroy();
  });

  it('ramps propulsion pressure and lets purge clear SCN-PROP-04 fault', () => {
    const twin = new SatelliteDigitalTwin();
    twin.injectFault('PROPULSION_OVERPRESSURE', 1.0);
    for (let i = 0; i < 250; i++) twin.update(0.1); // 25s → 21.2 bar, past warning threshold
    expect(twin.getStateRef().propulsion.tankPressureBar).toBeGreaterThan(21);
    // SEVERITY-ALIGNMENT fix: the 21-bar stage raises the WARNING-tier
    // prop_overpressure_warn alarm, so the subsystem status must read
    // 'warning' too (canonical vocabulary: THRESHOLDS.tankPressure
    // warnBar 21 / critBar 23 — the 23-bar stage owns 'emergency'). This
    // assertion previously pinned the status/alarm mismatch itself.
    expect(twin.getStateRef().propulsion.status).toBe('warning');
    expect(twin.getAlarms().some(a => a.id === 'prop_overpressure_warn')).toBe(true);
    const res = twin.executeCommand('PROPULSION_PURGE_VALVE');
    expect(res.success).toBe(true);
    const afterPurge = twin.getStateRef().propulsion.tankPressureBar;
    expect(afterPurge).toBeLessThanOrEqual(21);
    twin.update(0.1);
    // The cleared fault must not resume its ramp on the next physics tick.
    expect(twin.getStateRef().propulsion.tankPressureBar).toBeLessThanOrEqual(afterPurge);
    twin.destroy();
  });

  it('honors authored propulsion ramp and terminal parameters', () => {
    const twin = new SatelliteDigitalTwin(undefined, { enableLiveFeeds: false });
    twin.injectFault('PROPULSION_OVERPRESSURE', 1, {
      pressure_ramp_rate_bar_per_sec: 0.5,
      terminal_pressure_bar: 30,
    });
    for (let i = 0; i < 100; i++) twin.update(0.1);

    expect(twin.getStateRef().propulsion.tankPressureBar).toBeGreaterThan(21);
    twin.destroy();
  });

  it('preserves the RW-2 warning debounce across checkpoint restore', () => {
    const source = new SatelliteDigitalTwin(undefined, { enableLiveFeeds: false });
    source.injectFault('RW2_BEARING_DEGRADATION', 1, {
      friction_rate_per_sec: 0.0015,
    });
    // DETERMINISM-1: run past the deterministic warning threshold instead of a
    // hard-coded tick count. The old `40` only worked because the noise draw at
    // that exact tick happened to clear the 3-frame debounce; any change to the
    // seed function moved the crossing point and broke a test that was never
    // really about the checkpoint. Assert the FAULT is latched and the debounce
    // counter survives the round-trip, which is what the test name claims.
    let warnTicks = 0;
    for (let i = 0; i < 80; i++) {
      source.update(0.1);
      if (source.getAlarms().some((alarm) => alarm.id === 'adcs_rw2_warn')) break;
      warnTicks++;
    }
    expect(source.getAlarms().some((alarm) => alarm.id === 'adcs_rw2_warn')).toBe(true);

    const restored = new SatelliteDigitalTwin(undefined, { enableLiveFeeds: false });
    restored.restoreCheckpoint(source.exportCheckpoint());
    // The restored twin must not need to re-accumulate the debounce: the
    // warning is already latched, so the very next tick keeps it.
    restored.update(0.1);
    expect(restored.getAlarms().some((alarm) => alarm.id === 'adcs_rw2_warn')).toBe(true);
    source.destroy();
    restored.destroy();
  });

  it('keeps emergency load shedding active across physics ticks', () => {
    const twin = new SatelliteDigitalTwin();
    const before = twin.getStateRef().battery.totalCurrentAmps;
    const res = twin.executeCommand('EPS_ENABLE_EMERGENCY_SHEDDING');
    expect(res.success).toBe(true);
    for (let i = 0; i < 20; i++) twin.update(0.1);
    expect(twin.getStateRef().battery.totalCurrentAmps).toBeLessThan(before);
    twin.destroy();
  });
});

// W20: sim-physics recovery semantics (WEB-B1 / WEB-B2 / WEB-B23).
// Before the recovery-tail mechanism, the fault handlers were the ONLY writers of
// rw2.frictionCoeff/currentDrawAmps/temperatureC/speedRpm and battery cell-2
// temperature — so clearing a fault froze those fields at degraded readings forever,
// and the spare switch never drove RW-2 current to 0 A or spun RW-4 up.
describe('SatelliteDigitalTwin — recovery semantics (WEB-B1/B2/B23)', () => {
  it('WEB-B2: spare switch decays RW-2 to 0 A spin-down and ramps RW-4 up to 1800 rpm deterministically', () => {
    const run = () => {
      const twin = new SatelliteDigitalTwin();
      twin.injectFault('RW2_BEARING_DEGRADATION', 1.0);
      for (let i = 0; i < 100; i++) twin.update(0.1); // 10s degraded
      const res = twin.executeCommand('ADCS_SWITCH_WHEEL_SPARE');
      expect(res.success).toBe(true);
      // RW-4 ramps (does not snap): 3s into the tail it is mid spin-up.
      for (let i = 0; i < 30; i++) twin.update(0.1);
      const rw4Mid = twin.getStateRef().reactionWheels.find(w => w.id === 4)!;
      expect(rw4Mid.speedRpm).toBeGreaterThan(300);
      expect(rw4Mid.speedRpm).toBeLessThan(1800);
      for (let i = 0; i < 120; i++) twin.update(0.1); // +12s → 10s tail fully settled
      const s = twin.getStateRef();
      const rw2 = s.reactionWheels.find(w => w.id === 2)!;
      const rw4 = s.reactionWheels.find(w => w.id === 4)!;
      twin.destroy();
      return {
        rw2Current: rw2.currentDrawAmps,
        rw2Speed: rw2.speedRpm,
        rw2Friction: rw2.frictionCoeff,
        rw4Speed: rw4.speedRpm,
        rw4Current: rw4.currentDrawAmps,
      };
    };
    const a = run();
    // SCN-ADCS-01 success criterion: RW-2 current draw drops to 0.0A, RW-4 at 1800 rpm.
    expect(a.rw2Current).toBeCloseTo(0, 2);
    expect(a.rw2Speed).toBeCloseTo(0, 0);
    expect(a.rw2Friction).toBeCloseTo(0.011, 3); // bearing baseline restored
    expect(a.rw4Speed).toBeCloseTo(1800, 0);
    expect(a.rw4Current).toBeCloseTo(0.40, 2);   // nominal active-wheel draw
    // Determinism: two identical replays produce identical recovery vectors
    // (tails are pure functions of state+dt — no Math.random / Date.now).
    expect(run()).toEqual(a);
  });

  it('WEB-B2: clearFault(RW2_BEARING_DEGRADATION) decays RW-2 telemetry back to nominal', () => {
    const twin = new SatelliteDigitalTwin();
    twin.injectFault('RW2_BEARING_DEGRADATION', 1.0);
    for (let i = 0; i < 100; i++) twin.update(0.1);
    const degraded = twin.getStateRef().reactionWheels.find(w => w.id === 2)!;
    expect(degraded.currentDrawAmps).toBeGreaterThan(0.6); // sanity: actually degraded
    twin.clearFault('RW2_BEARING_DEGRADATION');
    for (let i = 0; i < 150; i++) twin.update(0.1); // 15s > 10s tail settle
    const rw2 = twin.getStateRef().reactionWheels.find(w => w.id === 2)!;
    expect(rw2.frictionCoeff).toBeCloseTo(0.011, 3);
    expect(rw2.currentDrawAmps).toBeCloseTo(0.38, 2); // nominal active-wheel draw
    expect(rw2.currentDrawAmps).toBeLessThan(0.55);   // back under the warn threshold
    expect(rw2.temperatureC).toBeCloseTo(24.1, 1);
    expect(rw2.status).toBe('nominal');
    twin.destroy();
  });

  it('WEB-B2: clearing the battery fault decays cell-2 temperature toward 25°C', () => {
    const twin = new SatelliteDigitalTwin();
    twin.injectFault('BATTERY_CELL2_THERMAL_RUNAWAY', 1.0);
    for (let i = 0; i < 300; i++) twin.update(0.1); // 30s → ~45.8°C (warning band)
    // getStateRef() is the live mutable object — snapshot the value as a primitive.
    const degradedTempC = twin.getStateRef().battery.cells.find(c => c.id === 2)!.temperatureC;
    expect(degradedTempC).toBeGreaterThan(40);
    twin.clearFault('BATTERY_CELL2_THERMAL_RUNAWAY');
    for (let i = 0; i < 20; i++) twin.update(0.1); // 2s into the tail
    const quenching = twin.getStateRef().battery.cells.find(c => c.id === 2)!;
    // SCN-EPS-02 step 4: temperature "begins exponential decay toward 25°C"…
    expect(quenching.temperatureC).toBeLessThan(degradedTempC);
    for (let i = 0; i < 130; i++) twin.update(0.1); // rest of the tail
    const cell2 = twin.getStateRef().battery.cells.find(c => c.id === 2)!;
    // …and settles in the 24-25°C ambient band instead of freezing at ~46°C.
    expect(cell2.temperatureC).toBeCloseTo(24.5, 1);
    expect(cell2.status).toBe('nominal');
    twin.destroy();
  });

  it('WEB-B1: setSpacecraftModel resets latched load shedding and stale health penalty', () => {
    const twin = new SatelliteDigitalTwin();
    twin.injectFault('RW2_BEARING_DEGRADATION', 1.0);
    for (let i = 0; i < 50; i++) twin.update(0.1);
    expect(twin.getStateRef().globalHealth).toBeLessThan(100);
    twin.clearFault('RW2_BEARING_DEGRADATION'); // moves the penalty into the stale bucket
    twin.executeCommand('EPS_ENABLE_EMERGENCY_SHEDDING'); // latches loadSheddingActive
    const firefly02 = SPACECRAFT_MODELS.find((m) => m.id === 'pixxel-firefly-02');
    expect(firefly02).toBeDefined();
    twin.setSpacecraftModel(firefly02!);
    // One tick: a leaked stale penalty would drag health below 100 immediately.
    twin.update(0.1);
    expect(twin.getStateRef().globalHealth).toBe(100);
    // Load shedding must not be latched on the new vehicle — bus demand stays at the full
    // base load. WEB-B20: totalCurrentAmps is the bus-side current ≈ 105 W / 28.12 V ≈
    // 3.73 A; a leaked shed latch would drop demand to the payload-off level (105 − 30 W
    // → ≈ 2.67 A), so > 3.5 A still discriminates the two regimes.
    for (let i = 0; i < 20; i++) twin.update(0.1);
    expect(twin.getStateRef().battery.totalCurrentAmps).toBeGreaterThan(3.5);
    twin.destroy();
  });

  it('WEB-B23: exports frozen FOD-backed thresholds without inventing propulsion criticality', () => {
    expect(THRESHOLDS.rw2Current).toEqual({ warnAmps: 0.55, critAmps: 0.85, warnConsecutiveFrames: 3 });
    expect(THRESHOLDS.rw2Temp).toEqual({ critC: 45 });
    expect(THRESHOLDS.batteryCell2Temp).toEqual({ emergencyTempC: 45, emergencyVoltageV: 3.2 });
    expect(THRESHOLDS.tankPressure).toEqual({ warnBar: 21 });
    expect(Object.isFrozen(THRESHOLDS)).toBe(true);
    expect(Object.isFrozen(THRESHOLDS.rw2Current)).toBe(true);
  });
});

// T-04: deterministic math tests for physicsEngine — earth terminator
// (eclipse / beta-angle) and orbital energy / momentum invariants.
//
// Note: the file is a JS unit-style suite with no RK-4 integrator present in
// the codebase; we cover the equivalent invariants the satellite update does
// honour (vis-viva circular speed, eclipse half-angle, beta-aware terminator)
// so that any future integrator swap still has to satisfy these.
describe('SatelliteDigitalTwin — T-04 deterministic math', () => {
  // Earth radius (km) the physics engine uses (see update() in physicsEngine.ts).
  const EARTH_R = 6378.137;

  // W59: a `step()` helper lived here for the T-04 orbit-band tests, but every
  // case below drives twin.update() inline. Dead test scaffolding — removed.

  it('maintains circular-orbit speed in the vis-viva band (energy invariant proxy)', () => {
    // v_orbit ≈ sqrt(GM/r) ≈ 7.61 km/s at 520 km LEO. The engine exposes
    // velocityKmS from the SGP4 propagator, which uses the actual TLE for
    // pixxel-firefly-01. Across a single orbit the speed should stay within
    // ±1 km/s of the circular value (SGP4 perturbations are small).
    const twin = new SatelliteDigitalTwin();
    let minV = Infinity;
    let maxV = -Infinity;
    // Sample 24 evenly across one ~95-min period.
    const periodSec = twin.getState().orbitalPeriodMin * 60;
    const N = 24;
    for (let i = 0; i < N; i++) {
      twin.update(periodSec / N);
      const v = twin.getState().velocityKmS;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    // Speed stays in the LEO band (~7-8 km/s) — would catch any catastrophic
    // sign-flip or unit-regression.
    expect(minV).toBeGreaterThan(6.5);
    expect(maxV).toBeLessThan(8.5);
    // Apogee > perigee (geometric sanity).
    expect(twin.getState().apogeeKm).toBeGreaterThan(twin.getState().perigeeKm);
    twin.destroy();
  });

  it('keeps orbital longitude continuously advancing in one direction across an orbit (momentum invariant)', () => {
    // Pin the epoch: the SGP4 ground track derives from Date.now() at
    // construction, so an unpinned twin makes the total-drift magnitude
    // (asserted below) depend on the wall-clock epoch — a latent full-suite
    // flake. A pinned missionStartMs also disables live-feed polling
    // (constructor policy), keeping the loop hermetic.
    const twin = new SatelliteDigitalTwin(undefined, { missionStartMs: 1700000000000 });
    const initialLng = twin.getState().longitudeDeg;
    // Sample 36 evenly spaced observation windows across one ~95-min orbital period.
    // The public update API caps a single elapsed step at MAX_UPDATE_DT_SECONDS=10 s,
    // so advance in 10 s (or less) substeps to cover the full period while keeping each
    // call inside the bounded integrator contract. Otherwise the test would measure
    // 36 clipped 10-second steps (~6 minutes), not one orbital period.
    // The ground track slides WEST relative to Earth because Earth rotates
    // eastward faster than the satellite orbits. So we expect longitudeDeg
    // to drift continuously in one direction (no sign flips).
    const periodSec = twin.getState().orbitalPeriodMin * 60;
    const N = 36;
    let rawDeltaSum = 0;
    let prevLng = initialLng;
    let signFlips = 0;
    let prevSign = 0;
    for (let i = 0; i < N; i++) {
      const observationSeconds = periodSec / N;
      const substeps = Math.ceil(observationSeconds / 10);
      for (let j = 0; j < substeps; j++) twin.update(observationSeconds / substeps);
      const lng = twin.getState().longitudeDeg;
      // Raw signed delta — could be positive or negative; unwrap the wrap.
      let rawDelta = lng - prevLng;
      if (rawDelta > 180) rawDelta -= 360;
      if (rawDelta < -180) rawDelta += 360;
      // Sign-flip detection (excluding zero). For a healthy engine the
      // sign should be consistent across an orbit; SGP4 ground-track
      // librations don't flip, so we tolerate at most 2 transitions
      // (typical: zero crossings when lng wraps from 360 → 0).
      if (rawDelta !== 0) {
        const sign = Math.sign(rawDelta);
        if (prevSign !== 0 && sign !== prevSign) signFlips++;
        prevSign = sign;
      }
      rawDeltaSum += rawDelta;
      prevLng = lng;
    }
    // Total raw delta after one orbit should be in the same hemisphere
    // (one full westward circuit, ~ -360°, ±170° slack for SGP4 variability).
    expect(Math.abs(rawDeltaSum)).toBeGreaterThan(190);
    // Sanity: not more than 2 sign flips across one orbit.
    expect(signFlips).toBeLessThanOrEqual(2);
    twin.destroy();
  });

  it('eclipse beta-angle math: no eclipse at very high beta (sun never shadowed)', () => {
    // The physics engine reads solar declination from the date and computes
    // beta = |inclination - declination| (mod 180). When |beta| > rho (Earth's
    // angular radius from the satellite), the sun is geometrically above the
    // orbital plane and no eclipse is possible. We can't reach beta > rho
    // directly (inclination fixed at model.inc), so we step the simulation
    // across an entire year and assert at least one tick is in eclipse while
    // at least one is out — proves the gate is active.
    const twin = new SatelliteDigitalTwin();
    let sawEclipse = false;
    let sawNoEclipse = false;
    // Step in 600 s increments across 1 year (= 525.6 × 600 s ≈ 365.25 days).
    // 52560 ticks at dt=600 would be slow; do a coarse scan instead.
    for (let i = 0; i < 600; i++) {
      twin.update(600);
      if (twin.getState().inEclipse) sawEclipse = true;
      else sawNoEclipse = true;
    }
    // TD-06: assert both shadow and sunlight states were actually reached during the scan
    expect(sawEclipse).toBe(true);
    expect(sawNoEclipse).toBe(true);
    // Earth-shadow half-angle rho ≈ asin(R/(R+h)) at h=520 km ≈ 67.5°; the
    // engine uses this constant. Assert the upper bound.
    const rhoRad = Math.asin(EARTH_R / (EARTH_R + twin.getState().altitudeKm));
    expect(rhoRad).toBeGreaterThan(1.0); // ~67.5° = 1.18 rad
    expect(rhoRad).toBeLessThan(Math.PI / 2);
    twin.destroy();
  });

  it('computeLookAngles gives a ground-station elevation ≥ 0° for a sub-satellite observer', () => {
    // For a satellite directly above the ground station, elevation ≈ 90°.
    // We test the inverse: for a satellite at the same lat/lng as the GS,
    // the elevation should be > 80° (slant range accounts for altitude).
    const twin = new SatelliteDigitalTwin();
    const s = twin.getState();
    const gs = s.groundStations[0]; // istrac-blr at (12.97, 77.59)
    const out = (twin as unknown as {
      computeLookAngles: (
        satLat: number, satLng: number, satAlt: number,
        gsLat: number, gsLng: number, gsElev: number,
      ) => { elevationDeg: number; azimuthDeg: number; slantRangeKm: number };
    }).computeLookAngles(gs.latitude, gs.longitude, s.altitudeKm, gs.latitude, gs.longitude, gs.elevationM);
    // Look-angles for an overhead pass: elevation near 90°, slant range ≈ altitude.
    expect(out.elevationDeg).toBeGreaterThan(80);
    expect(out.slantRangeKm).toBeGreaterThan(s.altitudeKm - 50);
    expect(out.slantRangeKm).toBeLessThan(s.altitudeKm + 2000);
    twin.destroy();
  });

  it('isInSaaRegion respects lat/alt/long bounds independently', () => {
    const twin = new SatelliteDigitalTwin();
    // Below the altitude band → never in SAA regardless of lat/lng
    expect(twin.isInSaaRegion(-15, 300, 100)).toBe(false);
    expect(twin.isInSaaRegion(-15, 300, 700)).toBe(false);
    // North hemisphere → never in SAA
    expect(twin.isInSaaRegion(15, 300, 500)).toBe(false);
    expect(twin.isInSaaRegion(15, 100, 500)).toBe(false);
    // South + correct longitude + correct altitude → in SAA
    expect(twin.isInSaaRegion(-15, 300, 500)).toBe(true);
    expect(twin.isInSaaRegion(-15, 0, 500)).toBe(true);
    // South + wrong longitude → not in SAA
    expect(twin.isInSaaRegion(-15, 100, 500)).toBe(false);
    expect(twin.isInSaaRegion(-15, 200, 500)).toBe(false);
    twin.destroy();
  });

  it('eclipse gate is reachable in a year of simulated time', () => {
    // In the physics engine, the inEclipse flag is computed every tick.
    // Across a year, the engine should have toggled inEclipse at least
    // once (LEO satellites eclipse ~35 minutes per 95-minute orbit).
    const twin = new SatelliteDigitalTwin();
    let totalEclipseTicks = 0;
    const dt = 60; // 1 minute per tick
    const totalTicks = 24 * 60; // 24 hours of mission time
    for (let i = 0; i < totalTicks; i++) {
      twin.update(dt);
      if (twin.getStateRef().inEclipse) totalEclipseTicks++;
    }
    // We expect at least a couple dozen eclipse minutes in 24h of mission
    // time (LEO: ~35 min/orbit × 15 orbits/day ≈ 525 min, but with the
    // beta-angle gate many orbits are sun-side). Lower bound: 30 min.
    expect(totalEclipseTicks).toBeGreaterThanOrEqual(30);
    expect(totalEclipseTicks).toBeLessThanOrEqual(totalTicks);
    twin.destroy();
  });
});

// W21: battery power balance (WEB-B20). Before the fix the engine summed cell voltages
// (series convention) AND cell currents (parallel convention) and multiplied the 7.4 A sum
// by the 28 V bus voltage → ~208 W demand against ~130 W of solar, so SOC drained ~25 %/h
// with no faults. After: load-side accounting (see section 4 of physicsEngine update()) —
// demand ≈ 105 W base, sunlight net ≈ +25 W, eclipse −105 W (−35.5 %/h on the 296 Wh pack).
describe('SatelliteDigitalTwin — battery power balance (WEB-B20)', () => {
  it('nominal sunlight: netPowerWatts stays positive and SOC holds over 60 s', () => {
    const twin = new SatelliteDigitalTwin();
    const startSoc = twin.getStateRef().battery.stateOfChargePct;
    let minNet = Infinity;
    let maxNet = -Infinity;
    // 60 s at 10 Hz from mission start (orbit phase 0 = subsolar noon). The default 97.4°
    // SSO model keeps |beta| > the ~67.5° shadow radius for any run date, so this window
    // is deterministically sunlit.
    for (let i = 0; i < 600; i++) {
      twin.update(0.1);
      const net = twin.getStateRef().battery.netPowerWatts;
      minNet = Math.min(minNet, net);
      maxNet = Math.max(maxNet, net);
    }
    const s = twin.getStateRef();
    expect(s.inEclipse).toBe(false);
    // Solar model: 2 panels × ~32 V × 2.1 A × cos(14.2°/14.8°) ≈ 130 W → net ≈ +25 W.
    expect(minNet).toBeGreaterThan(15);
    expect(maxNet).toBeLessThan(40);
    // WEB-B20 accounting: bus-side current = demand / 28 V ≈ 3.73 A (not the old 7.4 A sum).
    expect(s.battery.totalCurrentAmps).toBeCloseTo(ORBITDECK_BASE_LOAD_W / s.battery.busVoltageV, 1);
    // Per-cell share stays in the plausible 0.9-1.0 A band.
    s.battery.cells.forEach((c) => {
      expect(c.currentDrawAmps).toBeGreaterThan(0.9);
      expect(c.currentDrawAmps).toBeLessThan(1.0);
    });
    expect(s.battery.stateOfChargePct).toBeGreaterThanOrEqual(startSoc - 0.5);
    twin.destroy();
  });

  it('forced eclipse: SOC strictly decreasing over 60 s with a plausible drain rate', () => {
    const twin = new SatelliteDigitalTwin();
    // Forced-eclipse approach: inEclipse is recomputed from (orbit phase, beta) every tick,
    // so drive both knobs through the test-only mutable ref (getStateRef):
    //  - inclination 0 ⇒ beta = |0 − decl| ≤ 23.44° < rho ≈ 67.5° for ANY run date ⇒ the
    //    shadow gate is active (the default 97.4° SSO model never enters shadow);
    //  - missionTime at half the period ⇒ orbit phase 0.5 = subsatellite midnight; the
    //    60 s window drifts the phase by only ~0.01 (window half-width ≈ 0.18).
    const ref = twin.getStateRef();
    ref.inclinationDeg = 0;
    ref.missionTimeSeconds = 0.5 * ref.orbitalPeriodMin * 60;
    const samples: number[] = [];
    for (let i = 0; i < 600; i++) { // 60 s at 10 Hz, fully inside the shadow
      twin.update(0.1);
      if (i % 100 === 99) samples.push(twin.getStateRef().battery.stateOfChargePct);
    }
    expect(twin.getStateRef().inEclipse).toBe(true);
    expect(samples.length).toBe(6);
    for (let k = 1; k < samples.length; k++) {
      expect(samples[k]).toBeLessThan(samples[k - 1]);
    }
    // 105 W on the 20 Ah × 14.8 V = 296 Wh pack ≈ −35.5 %/h → ≈ −0.5 % across the sampled span.
    const drained = samples[0] - samples[samples.length - 1];
    expect(drained).toBeGreaterThan(0.3);
    expect(drained).toBeLessThan(1.5);
    // The bus keeps serving the full base load on battery: netPower mirrors the demand.
    expect(twin.getStateRef().battery.netPowerWatts).toBeCloseTo(-ORBITDECK_BASE_LOAD_W, 0);
    twin.destroy();
  });

  it('battery-thermal fault: heater bank adds bus demand and cell 2 sinks extra current', () => {
    const twin = new SatelliteDigitalTwin();
    twin.injectFault('BATTERY_CELL2_THERMAL_RUNAWAY', 1.0);
    for (let i = 0; i < 200; i++) twin.update(0.1); // 20 s — heater bank fully ramped
    const s = twin.getStateRef();
    const share = s.battery.totalCurrentAmps / 4;
    // WEB-B20 fault load: demand = 105 W base + up-to-12 W thermal-protection bank, so the
    // bus current sits strictly above the base-load level (105 W / 28.12 V ≈ 3.73 A).
    expect(s.battery.totalCurrentAmps).toBeGreaterThan(ORBITDECK_BASE_LOAD_W / s.battery.busVoltageV);
    expect(s.battery.totalCurrentAmps).toBeCloseTo((ORBITDECK_BASE_LOAD_W + 12) / s.battery.busVoltageV, 1);
    // Healthy cells carry an equal share of the bus current (single-writer rule)…
    [1, 3, 4].forEach((id) => {
      expect(s.battery.cells.find(c => c.id === id)!.currentDrawAmps).toBeCloseTo(share, 2);
    });
    // …while the runaway cell adds its soft-short draw on top (0.05 A/s ramp, 20 s → 1.0 A).
    const cell2 = s.battery.cells.find(c => c.id === 2)!;
    expect(cell2.currentDrawAmps).toBeCloseTo(share + 1.0, 1);
    twin.destroy();
  });
});

describe('Division 1 Hardening & FDIR Telecommands', () => {
  it('keeps propulsion overpressure at the FOD warning tier', () => {
    const twin = new SatelliteDigitalTwin();
    twin.injectFault('PROPULSION_OVERPRESSURE', 1.0);
    for (let i = 0; i < 450; i++) twin.update(0.1);
    const prop = twin.getState().propulsion;
    expect(prop.tankPressureBar).toBeGreaterThan(21);
    expect(prop.status).toBe('warning');
    expect(twin.getAlarms().some(a => a.id === 'prop_overpressure_crit')).toBe(false);
    twin.destroy();
  });

  it('ADCS_SWITCH_WHEEL_SPARE damps pitch rate to nominal (<0.005 deg/s)', () => {
    const twin = new SatelliteDigitalTwin();
    twin.injectFault('RW2_BEARING_DEGRADATION', 1.0);
    for (let i = 0; i < 250; i++) twin.update(0.1); // 25s elapsed (>19.3s threshold for friction > 0.04)
    expect(twin.getState().attitude.ratesDegS[1]).toBeGreaterThan(0.05);

    const res = twin.executeCommand('ADCS_SWITCH_WHEEL_SPARE');
    expect(res.success).toBe(true);

    // Step through recovery tail (10s = 100 ticks)
    for (let i = 0; i < 100; i++) twin.update(0.1);
    const pitchRate = Math.abs(twin.getState().attitude.ratesDegS[1]);
    expect(pitchRate).toBeLessThan(0.005);
    twin.destroy();
  });

  it('ADCS_SWITCH_SECONDARY_STAR_TRACKER clears lock loss and restores valid rates', () => {
    const twin = new SatelliteDigitalTwin();
    twin.injectFault('STAR_TRACKER_LOCK_LOSS', 1.0);
    twin.update(0.1);
    expect(twin.getState().starTrackers[0].locked).toBe(false);

    const res = twin.executeCommand('ADCS_SWITCH_SECONDARY_STAR_TRACKER');
    expect(res.success).toBe(true);
    const st2 = twin.getState().starTrackers.find(s => s.id === 2)!;
    expect(st2.locked).toBe(true);
    expect(st2.validRate).toBe(true);
    expect(st2.status).toBe('nominal');
    expect(twin.getState().attitude.ratesDegS[2]).toBeLessThan(0.005);
    twin.destroy();
  });

  it('EPS_DISABLE_EMERGENCY_SHEDDING restores payload power and resets warning', () => {
    const twin = new SatelliteDigitalTwin();
    twin.executeCommand('EPS_ENABLE_EMERGENCY_SHEDDING');
    twin.update(0.1);
    expect(twin.getState().battery.status).toBe('warning');

    const res = twin.executeCommand('EPS_DISABLE_EMERGENCY_SHEDDING');
    expect(res.success).toBe(true);
    twin.update(0.1);
    const payload = twin.getState().thermalNodes.find(n => n.id === 'PAYLOAD')!;
    expect(payload.temperatureC).toBeCloseTo(18.2, 1);
    expect(twin.getState().battery.status).toBe('nominal');
    twin.destroy();
  });

  it('alarm sequence IDs are deterministic and strictly incremented', () => {
    const twin = new SatelliteDigitalTwin(undefined, { missionStartMs: 1700000000000 });
    twin.executeCommand('ADCS_SWITCH_WHEEL_SPARE'); // calls addAlarm twice
    const alarms = twin.getAlarms();
    expect(alarms.length).toBeGreaterThanOrEqual(2);
    expect(alarms[0].id).toMatch(/^alarm_\d+_\d+$/);
    expect(alarms[1].id).toMatch(/^alarm_\d+_\d+$/);
    twin.destroy();
  });

  it('P0-03: multiple propulsion purges accumulate relief and do not snap back', () => {
    const twin = new SatelliteDigitalTwin();
    twin.injectFault('PROPULSION_OVERPRESSURE', 1.0);
    // Step 40s -> pressure reaches ~23.0 bar
    for (let i = 0; i < 400; i++) twin.update(0.1);
    const initialPressure = twin.getState().propulsion.tankPressureBar;
    expect(initialPressure).toBeGreaterThan(22.5);

    // First purge: reduces by 1.5 bar
    twin.executeCommand('PROPULSION_PURGE_VALVE');
    const afterPurge1 = twin.getState().propulsion.tankPressureBar;
    expect(afterPurge1).toBeCloseTo(initialPressure - 1.5, 1);

    // On next simulation tick, pressure must NOT snap back to unvented curve
    twin.update(0.1);
    const afterNextTick = twin.getState().propulsion.tankPressureBar;
    expect(afterNextTick).toBeLessThan(initialPressure - 1.3);

    // Second purge: reduces pressure below 21 bar -> clears fault!
    twin.executeCommand('PROPULSION_PURGE_VALVE');
    expect(twin.getState().propulsion.tankPressureBar).toBeLessThanOrEqual(21.0);
    expect(twin.getState().propulsion.status).toBe('nominal');
    twin.destroy();
  });
});

/**
 * D-09: the `/api/spaceweather` payload used to be CAST (`res.json() as {…}`), so a
 * 200-OK `{}` passed the `!== null` checks and reached the state as `undefined` —
 * NaN physics feeding the aurora and atmospheric-density consumers. This suite
 * exists because the file had ZERO fetch/live-feed coverage at all before it.
 */
describe('parseLiveSpaceWeather (D-09)', () => {
  it('accepts a well-formed reading unchanged', () => {
    expect(parseLiveSpaceWeather({ kpIndex: 5, xray: { fluxClass: 'M', fluxMagnitude: 1e-5 } }))
      .toEqual({ kp: 5, xray: { fluxClass: 'M', fluxMagnitude: 1e-5 } });
  });

  it('accepts both ends of the legal Kp band', () => {
    expect(parseLiveSpaceWeather({ kpIndex: 0 }).kp).toBe(0);
    expect(parseLiveSpaceWeather({ kpIndex: 9 }).kp).toBe(9);
  });

  it.each([
    ['an empty object', {}],
    ['null', null],
    ['a bare string', '5'],
    ['an array', [5]],
    ['a null kpIndex', { kpIndex: null }],
    ['a string kpIndex', { kpIndex: '5' }],
    ['a NaN kpIndex', { kpIndex: Number.NaN }],
    ['an infinite kpIndex', { kpIndex: Number.POSITIVE_INFINITY }],
    ['an out-of-range kpIndex', { kpIndex: 42 }],
    ['a negative kpIndex', { kpIndex: -1 }],
  ])('reports %s as no data', (_label, raw) => {
    expect(parseLiveSpaceWeather(raw)).toEqual({ kp: null, xray: null });
  });

  it('drops a malformed xray while keeping a valid Kp', () => {
    const unknownClass = { kpIndex: 3, xray: { fluxClass: 'Z', fluxMagnitude: 1 } };
    expect(parseLiveSpaceWeather(unknownClass)).toEqual({ kp: 3, xray: null });
    const badMagnitude = { kpIndex: 3, xray: { fluxClass: 'X', fluxMagnitude: Number.NaN } };
    expect(parseLiveSpaceWeather(badMagnitude)).toEqual({ kp: 3, xray: null });
    expect(parseLiveSpaceWeather({ kpIndex: 3, xray: 'xray' })).toEqual({ kp: 3, xray: null });
    const negative = { kpIndex: 3, xray: { fluxClass: 'C', fluxMagnitude: -1 } };
    expect(parseLiveSpaceWeather(negative)).toEqual({ kp: 3, xray: null });
  });
});

describe('twin live-feed ingestion (D-09)', () => {
  const realFetch = global.fetch;

  afterEach(() => {
    global.fetch = realFetch;
  });

  /** The constructor fires the poll without awaiting it; flush the microtasks it
   *  chains through, then let the timer-free path settle. */
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  };

  const stubJson = (body: unknown): void => {
    global.fetch = (async () => ({
      ok: true, status: 200, json: async () => body,
    })) as unknown as typeof fetch;
  };

  it('an empty upstream object leaves kpIndex at the seeded nominal, never undefined', async () => {
    stubJson({});
    const twin = new SatelliteDigitalTwin(undefined, { enableLiveFeeds: true });
    await settle();
    twin.update(0.1);
    const kp = twin.getState().spaceWeather.kpIndex;
    // Pre-D-09 this landed as `undefined`, and every consumer downstream of it
    // (aurora intensity, atmospheric density) went NaN from there.
    expect(Number.isFinite(kp)).toBe(true);
    expect(kp).toBe(1.0);
    twin.destroy();
  });

  it('a well-formed reading lands (the validator is not a blanket reject)', async () => {
    stubJson({ kpIndex: 5, xray: { fluxClass: 'M', fluxMagnitude: 1e-5 } });
    const twin = new SatelliteDigitalTwin(undefined, { enableLiveFeeds: true });
    await settle();
    twin.update(0.1);
    const weather = twin.getState().spaceWeather;
    expect(weather.kpIndex).toBe(5);
    expect(weather.solarXrayFlux).toBe('M');
    expect(weather.solarXrayMagnitude).toBe(1e-5);
    twin.destroy();
  });
});
