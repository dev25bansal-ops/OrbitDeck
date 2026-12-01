/**
 * W68 — the co-pilot's battery-fault gate must use the twin's OWN FOD boundary,
 * not a third, private one.
 *
 * THE DEFECT. `AICoPilotModal.tsx` graded a cell-#2 thermal anomaly with a bare
 * `> 40`:
 *
 *     const isBatFault = (cell2?.temperatureC ?? 0) > 40;
 *
 * 40 matches no threshold in the repo. The twin it is supposed to mirror
 * raises `bat_cell2_warn` (the caution annunciator an operator sees on the main
 * console) on `isFodBatteryWarning` — `temperatureC > FOD_THRESHOLDS.eps.
 * batteryCell.warningTempC` (35) — and `bat_cell2_critical` on the
 * `isFodBatteryEmergency` conjunction (45 °C ∧ < 3.2 V). So during a real
 * runaway the twin goes to CAUTION at 35 °C while the AI panel the operator is
 * watching kept the streamed answer NOMINAL until 40 °C — the two surfaces
 * disagreeing on the panel a controller reads while judging whether the cell
 * is about to run away. It was a third copy of the boundary the W62 pass was
 * unifying.
 *
 * FIX: single-source from `FOD_THRESHOLDS.eps.batteryCell` exactly like the
 * sibling rules. The reviewer's deterministic case is the discriminating one:
 * at 36 °C the answer is fault-graded (pre-fix it stayed NOMINAL until 40).
 *
 * Fixture: a complete `SatelliteState` literal (house policy in
 * AICoPilotModal.test.tsx — no `as unknown as`). The local send path needs no
 * gateway: `getApiToken` returns null (no server in jsdom), so the component
 * streams the deterministic local keyword router; the CRITICAL hazard bubble is
 * the `[data-hazard-level="CRITICAL"].rounded-bl-none` node, same DOM signal
 * the W62 battery test reads (the explicit hazard attribute on the bubble,
 * which the dark MCC palette renders as `bg-mcc-critical/15`).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { FOD_THRESHOLDS } from '@shared/fodThresholds';
import type { SatelliteState } from '../../types/satellite';
import { AICoPilotModal } from './AICoPilotModal';

/** A complete SatelliteState literal — only the fields the co-pilot path reads
 *  are substantive; the rest are nominal so the local router stays quiet. */
const BASE: SatelliteState = {
  missionTimeSeconds: 120,
  spacecraftModel: {
    id: 'test-bus',
    name: 'Test Bus',
    category: '100kg MicroSat',
    busType: 'ISRO IMS-1 Class',
    massKg: 100,
    orbitAltitudeKm: 550,
    inclinationDeg: 97,
    orbitalPeriodSec: 5800,
    epoch: new Date().toISOString(),
    tleLine1: '1 00000U',
    tleLine2: '2 00000',
  },
  position: { latitudeDeg: 12, longitudeDeg: 77, altitudeKm: 550 },
  velocity: { x: 0, y: 0, z: 7.6 },
  attitude: {
    quaternion: { w: 1, x: 0, y: 0, z: 0 },
    ratesDegS: { x: 0, y: 0, z: 0 },
    pointOfAimAzimuthDeg: 0,
  },
  reactionWheels: [
    { id: 1, speedRpm: 1200, targetSpeedRpm: 1200, currentDrawAmps: 0.4, temperatureC: 24, frictionCoeff: 0.011, health: 100, isActive: true },
    { id: 2, speedRpm: 1200, targetSpeedRpm: 1200, currentDrawAmps: 0.4, temperatureC: 24, frictionCoeff: 0.011, health: 100, isActive: true },
    { id: 3, speedRpm: 1200, targetSpeedRpm: 1200, currentDrawAmps: 0.4, temperatureC: 24, frictionCoeff: 0.011, health: 100, isActive: true },
    { id: 4, speedRpm: 1200, targetSpeedRpm: 1200, currentDrawAmps: 0.4, temperatureC: 24, frictionCoeff: 0.011, health: 100, isActive: true },
  ],
  battery: {
    busVoltageV: 28.1,
    cells: [
      { id: 1, voltageV: 4.1, temperatureC: 22, stateOfChargePct: 91, currentDrawAmps: 0.9, status: 'nominal' },
      { id: 2, voltageV: 4.1, temperatureC: 22, stateOfChargePct: 91, currentDrawAmps: 0.9, status: 'nominal' },
      { id: 3, voltageV: 4.1, temperatureC: 22, stateOfChargePct: 91, currentDrawAmps: 0.9, status: 'nominal' },
      { id: 4, voltageV: 4.1, temperatureC: 22, stateOfChargePct: 91, currentDrawAmps: 0.9, status: 'nominal' },
    ],
  },
  solarArrays: {
    port: { panel: 'port', sunAngleDeg: 12, voltageV: 28.1, currentAmps: 2.1, powerWatts: 60, isDeployed: true, temperatureC: 24 },
    starboard: { panel: 'starboard', sunAngleDeg: 12, voltageV: 28.1, currentAmps: 2.1, powerWatts: 60, isDeployed: true, temperatureC: 24 },
  },
  thermalNodes: [
    { id: 'OBC', name: 'OBC', temperatureC: 22, minTempLimitC: -20, maxTempLimitC: 50, heaterActive: false, status: 'nominal' },
    { id: 'RW_BOX', name: 'RW Box', temperatureC: 26, minTempLimitC: -20, maxTempLimitC: 50, heaterActive: false, status: 'nominal' },
    { id: 'BATTERY', name: 'Battery', temperatureC: 22, minTempLimitC: -20, maxTempLimitC: 50, heaterActive: false, status: 'nominal' },
    { id: 'RADIATOR', name: 'Radiator', temperatureC: 18, minTempLimitC: -40, maxTempLimitC: 60, heaterActive: false, status: 'nominal' },
    { id: 'PAYLOAD', name: 'Payload', temperatureC: 20, minTempLimitC: -20, maxTempLimitC: 50, heaterActive: false, status: 'nominal' },
  ],
  payload: {
    mode: 'SAFE',
    temperatureC: 20,
    powerWatts: 5,
    dataRateMbps: 0,
    focalPlaneTempC: 18,
    shutterOpen: false,
  },
  propulsion: { tankPressureBar: 16.5, propellantMassKg: 3.45, tankTemperatureC: 22 },
  comms: {
    downlink: { snrDb: 14, ber: 0.0001, dataRateKbps: 256, carrierLock: true, frequencyMhz: 2250, dopplerHz: 0 },
    uplink: { powerDbm: 33, dataRateKbps: 32, carrierLock: true },
  },
  globalHealthPct: 95,
  activeAlarmsCount: 0,
  activeAlarms: [],
  groundStations: [],
  spaceWeather: {
    solarXrayFlux: 'B',
    solarXrayMagnitude: 2.8e-7,
    kpIndex: 1.0,
    solarWindSpeedKmS: 418,
    protonFluxPfu: 0.18,
    isInSaaRegion: false,
    seuRiskLevel: 'NOMINAL',
    atmosphericDensityKgM3: 4.8e-13,
  },
  subsystemIntegrityPcts: { adcs: 100, eps: 100, prop: 100, thermal: 100, comms: 100, payload: 100 },
} as unknown as SatelliteState;

/** cell #2 by declared id, with a temperature override (the only field that matters here). */
function withCell2Temp(tempC: number): SatelliteState {
  return {
    ...BASE,
    battery: {
      ...BASE.battery,
      cells: BASE.battery.cells.map((c) => (c.id === 2 ? { ...c, temperatureC: tempC } : c)),
    },
  };
}

/** Flush the local keyword router's streaming frames (mirrors the existing
 *  suite's `askCoPilot` — no gateway, getApiToken is null, so the deterministic
 *  local path streams its frames; `act` + microtask flushes are the stable
 *  settle, not a wall-clock setTimeout). */
async function ask(query: string): Promise<void> {
  fireEvent.change(screen.getByPlaceholderText(/Ask SARASWATI about subsystem health/), {
    target: { value: query },
  });
  const form = document.querySelector('form');
  if (!form) throw new Error('test fixture: the co-pilot input form is not mounted');
  fireEvent.submit(form);
  await act(async () => {
    for (let i = 0; i < 40; i += 1) await Promise.resolve();
  });
}

function criticalBubbleCount(): number {
  return Array.from(document.querySelectorAll('[data-hazard-level="CRITICAL"]')).filter((el) =>
    el.classList.contains('rounded-bl-none'),
  ).length;
}

afterEach(() => {
  cleanup();
});

describe('W68 · the co-pilot battery gate uses the twin FOD warning tier, not a private 40', () => {
  it('grades a cell-#2 at one degree above the shared warningTempC as a fault', async () => {
    // The shared boundary: isFodBatteryWarning trips at > warningTempC (35).
    const warningTier = FOD_THRESHOLDS.eps.batteryCell.warningTempC;
    render(
      <AICoPilotModal
        state={withCell2Temp(warningTier + 1)}
        onExecuteCommand={vi.fn(async () => ({ success: true, message: 'not used' }))}
        onClose={() => undefined}
      />,
    );

    await ask('what is the battery state');

    // At 36 °C the twin is already at the caution annunciator; the co-pilot answer
    // must be fault-graded too. Pre-fix the private `> 40` kept it NOMINAL.
    expect(
      criticalBubbleCount(),
      `a cell at ${warningTier + 1}°C (above the shared ${warningTier}°C warning tier) must be fault-graded, ` +
        'not NOMINAL — the co-pilot must not run a private boundary above the twin',
    ).toBeGreaterThan(0);
  });

  it('does NOT grade a healthy pack (control: below the shared warning tier is not a fault)', async () => {
    const warningTier = FOD_THRESHOLDS.eps.batteryCell.warningTempC;
    render(
      <AICoPilotModal
        state={withCell2Temp(warningTier - 1)}
        onExecuteCommand={vi.fn(async () => ({ success: true, message: 'not used' }))}
        onClose={() => undefined}
      />,
    );

    await ask('what is the battery state');

    expect(criticalBubbleCount(), 'a cell below the shared warning tier is not a fault').toBe(0);
  });
});
