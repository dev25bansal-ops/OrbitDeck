/**
 * W60 — the engineering-values panel and the battery-cell gate, both of which had their
 * OWN copy of a threshold `@shared/fodThresholds` already owns.
 *
 * The packet inspector is the console's only surface that shows a spacecraft's numbers
 * beside the frame they arrived in. The colocated suites pin the FRAME (header fields,
 * BCD time code, CRC) and the ADCS anomaly flag, but nothing pinned the "Calibrated
 * Engineering Telemetry Parameters" panel — the half of the modal an operator actually
 * reads a temperature off — and nothing pinned the EPS arm of the anomaly gate. So three
 * literals there drifted from the values the twin classifies with:
 *
 *   line 89   `(cell2?.temperatureC ?? 0) > 40`  →  the engine's EPS WARNING tier is 35 °C
 *   line 450  `Number(rw2CurrentA) > 0.6`        →  `ADCS_FAULT_TRIP_CURRENT_AMPS` (0.6)
 *   line 458  `Number(rw2TempC) > 35`            →  the WHEEL tier is 45 °C, not the
 *                                                   battery tier that 35 actually is
 *
 * Two of those three are real operator-visible disagreements with the twin on the same
 * screen; the third was already the right number, just hardcoded.
 *
 * ROOT CAUSE: the single-source pattern is documented and enforced for the FOD rulebook
 * (`FlightOpsRulebookModal.tsx:17` reads `FOD_THRESHOLDS`, and its suite feeds the
 * RENDERED prose back through `isFodBatteryEmergency`) but nothing linted this panel, so
 * it kept a private copy that nobody could update safely.
 *
 * ── Determinism ─────────────────────────────────────────────────────────────────────
 * `Math.random` is stubbed per test. Call 1 selects the APID — `apids[floor(r*7)]` — so
 * 0.4 picks index 2 (0x201 EPS) and 0 picks index 0 (0x101 ADCS). Every later call
 * returns 0.5, which keeps the 2 % CRC-corruption roll negative (so the CRC-FAIL branch,
 * which takes precedence over ANOMALY, stays cold) and makes payload bytes a constant.
 *
 * ── Gate policy (house rule): ZERO jest-dom matchers. ────────────────────────────────
 * ── Fixture policy: complete `SatelliteState` literals, no `as unknown as`. ───────────
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  ADCS_FAULT_TRIP_CURRENT_AMPS,
  FOD_THRESHOLDS,
  isFodBatteryWarning,
} from '@shared/fodThresholds';
import { THRESHOLDS } from '../../sim/physicsEngine';
import type { BatteryCellState, ReactionWheelState, SatelliteState } from '../../types/satellite';
import { CCSDSPacketInspectorModal } from './CCSDSPacketInspectorModal';

const EPS_APID = 0x201;

const wheel = (overrides: Partial<ReactionWheelState> = {}): ReactionWheelState => ({
  id: 2,
  serialNumber: 'RW-SIN-0143',
  speedRpm: 1800,
  targetSpeedRpm: 1800,
  currentDrawAmps: 0.38,
  temperatureC: 24.1,
  frictionCoeff: 0.011,
  health: 99,
  status: 'nominal',
  isActive: true,
  ...overrides,
});

const cell = (id: number, temperatureC: number): BatteryCellState => ({
  id,
  voltageV: 4.1,
  temperatureC,
  stateOfChargePct: 91,
  currentDrawAmps: 0.93,
  status: 'nominal',
});

/**
 * Annotated `SatelliteState['groundStations'][number]` with an explicit return type, so a
 * field added to `GroundStation` fails HERE at the fixture rather than at the two use sites
 * via a context-free literal (see the same note in CCSDSPacketInspectorModal.frame.test.tsx).
 * `frequencyBand` needs the `as const` narrow: a bare literal widens it to `string`.
 */
const station = (name: string): SatelliteState['groundStations'][number] => ({
  id: name,
  name,
  country: 'IN',
  latitude: 12,
  longitude: 77,
  elevationM: 10,
  frequencyBand: 'S-Band' as const,
  minElevationDeg: 10,
  isInPass: false,
  azimuthDeg: 10,
  elevationDeg: 45,
  slantRangeKm: 900,
  nextPassInSeconds: 100,
  passDurationSeconds: 580,
  maxElevationDeg: 78,
});

/** Complete `SatelliteState`, so a field rename in types/satellite.ts fails HERE. */
const makeState = (
  overrides: { reactionWheels?: ReactionWheelState[]; cells?: BatteryCellState[] } = {},
): SatelliteState => ({
  timestamp: 0,
  missionTimeSeconds: 0,
  spacecraftModel: {
    id: 'pixxel-1',
    name: 'Pixxel-1',
    category: '16U CubeSat',
    busType: 'Pixxel Firefly Class',
    massKg: 62,
    orbitAltitudeKm: 512,
    inclinationDeg: 97.4,
    primaryMission: 'EO',
    payloadType: 'CMS-01',
  },
  spaceWeather: {
    solarXrayFlux: 'B',
    solarXrayMagnitude: 1.4,
    kpIndex: 2,
    solarWindSpeedKmS: 412,
    protonFluxPfu: 0.18,
    isInSaaRegion: false,
    seuRiskLevel: 'NOMINAL',
    atmosphericDensityKgM3: 1e-12,
  },
  altitudeKm: 500,
  velocityKmS: 7.61,
  latitudeDeg: 12,
  longitudeDeg: 77,
  inclinationDeg: 97.4,
  inEclipse: false,
  orbitalPeriodMin: 94.6,
  apogeeKm: 515,
  perigeeKm: 508,
  groundStations: [station('BLR')],
  activeGroundStation: station('BLR'),
  attitude: {
    rollDeg: 0.08,
    pitchDeg: -0.04,
    yawDeg: 0.15,
    ratesDegS: [0.001, 0.002, 0.001],
    mode: 'NadirPointing',
    targetQuat: [0, 0, 0, 1],
    estimatedQuat: [0, 0, 0, 1],
  },
  reactionWheels: overrides.reactionWheels ?? [wheel()],
  magnetorquers: [],
  starTrackers: [
    { id: 1, serialNumber: 'ST-1401', locked: true, trackedStars: 8, quaternion: [0, 0, 0, 1], validRate: true, status: 'nominal' },
  ],
  propulsion: {
    propellantMassKg: 2,
    tankPressureBar: 18,
    chamberTempC: 20,
    valveState: 'Closed',
    thrustN: 0.22,
    specificImpulseS: 220,
    status: 'nominal',
  },
  battery: {
    cells: overrides.cells ?? [cell(1, 22), cell(2, 22), cell(3, 22), cell(4, 22)],
    totalVoltageV: 28.1,
    busVoltageV: 28.1,
    totalCurrentAmps: 3.7,
    stateOfChargePct: 91,
    netPowerWatts: 10,
    capacityAh: 12,
    status: 'nominal',
  },
  solarArrays: [],
  thermalNodes: [],
  rf: {
    txPowerDbm: 30,
    rxSignalDbm: -90,
    snrDb: 12,
    bitErrorRate: 1e-9,
    downlinkDataRateKbps: 500,
    uplinkDataRateKbps: 50,
    carrierLock: true,
    frequencyMhz: 2265,
    polarization: 'RHCP',
    dopplerShiftHz: -3000,
  },
  globalHealth: 96,
  activeAlarmsCount: 0,
});

/**
 * Renders on the given APID-selecting roll, fires one 400 ms ingest tick, and hands back
 * the two things these tests assert on.
 *
 * `rowText` is the generated packet row (the STATUS cell lives there);
 * `valueClass(label)` is the class of the value cell beside a panel label, which is what
 * actually encodes the red/green verdict.
 */
interface Probe {
  rowText: string;
  valueClass: (label: string) => string;
}

const probe = (state: SatelliteState, firstRoll: number): Probe => {
  const randomSpy = vi.spyOn(Math, 'random');
  let calls = 0;
  randomSpy.mockImplementation(() => {
    calls += 1;
    return calls === 1 ? firstRoll : 0.5;
  });

  vi.useFakeTimers();
  try {
    render(<CCSDSPacketInspectorModal state={state} onClose={() => undefined} />);
    act(() => {
      vi.advanceTimersByTime(400);
    });

    // thead row + exactly one generated packet row — a non-matching count means the
    // assertions below would be reading nothing.
    const rows = Array.from(document.querySelectorAll('tbody tr'));
    if (rows.length !== 1) throw new Error(`expected 1 packet row, got ${rows.length}`);

    return {
      rowText: rows[0].textContent ?? '',
      valueClass: (label: string): string => {
        // Rendered contract: each value is a <strong> in the same row <div> whose
        // text begins with the label. Do not search for span siblings: the labels
        // are text nodes here, so that helper returned nothing after the component
        // correctly removed a misleading wrapper span.
        const row = Array.from(document.querySelectorAll('div')).find((node) => {
          const text = (node.textContent ?? '').trim();
          return text.startsWith(label) && node.querySelector('strong') !== null;
        });
        const value = row?.querySelector('strong');
        if (!value) throw new Error(`no value cell rendered for "${label}"`);
        return value.className;
      },
    };
  } finally {
    vi.useRealTimers();
    randomSpy.mockRestore();
  }
};

/** Roll 0 → `apids[0]` = 0x101 ADCS, the arm the colocated suites already cover. */
const ADCS_ROLL = 0;
/** Roll 0.4 → `apids[2]` = 0x201 EPS, the arm nothing covered before. */
const EPS_ROLL = 0.4;

afterEach(cleanup);

describe('W60 (CCS-THRESH) RW-2 bearing temperature uses the REACTION-WHEEL tier', () => {
  /**
   * RED on revert. 36 °C is the discriminating value: above the old hardcoded 35 (so the
   * pre-fix build painted it red) and below `THRESHOLDS.rw2Temp.critC` = 45 (so the engine
   * does not call it critical). Pre-fix renders `text-rose-600`; post-fix emerald.
   *
   * The `expect(36).toBeLessThan(THRESHOLDS.rw2Temp.critC)` precondition is the load-
   * bearing line: it states WHY 36 is the test value, and it fails loudly if the wheel tier
   * is ever changed to a number at or below 36 — at which point this test would be
   * asserting the wrong thing and must be re-chosen, not silently pass.
   */
  it('does not fault a wheel at 36 °C, which is above the battery tier but inside the wheel band', () => {
    const HOT = 36;
    expect(HOT).toBeLessThan(THRESHOLDS.rw2Temp.critC);
    expect(HOT).toBeGreaterThan(FOD_THRESHOLDS.eps.batteryCell.warningTempC);

    const { valueClass } = probe(
      makeState({ reactionWheels: [wheel({ temperatureC: HOT })] }),
      ADCS_ROLL,
    );
    expect(valueClass('RW-2 Bearing Temp:')).toContain('text-mcc-nominal');
  });

  /**
   * The term is still enforced. A wheel above its own critical tier must still render critical —
   * without this, simply deleting the temperature term would satisfy the test above.
   */
  it('still faults a wheel above its own critical tier', () => {
    const { valueClass } = probe(
      makeState({ reactionWheels: [wheel({ temperatureC: THRESHOLDS.rw2Temp.critC + 1 })] }),
      ADCS_ROLL,
    );
    expect(valueClass('RW-2 Bearing Temp:')).toContain('text-mcc-critical');
  });
});

describe('W60 (CCS-THRESH) RW-2 current draw reads the shared trip constant', () => {
  /**
   * 0.6 A was already the number here, so this is the parity control for the de-dup: the
   * panel and the shared constant must agree at a value between them.
   */
  it('agrees with the shared trip constant just above it', () => {
    const justOverTrip = ADCS_FAULT_TRIP_CURRENT_AMPS + 0.01;
    // Inside the engine's CRITICAL band — an operator seeing green here is being told the
    // opposite of what the twin says.
    expect(justOverTrip).toBeLessThan(THRESHOLDS.rw2Current.critAmps);

    const { valueClass } = probe(
      makeState({ reactionWheels: [wheel({ currentDrawAmps: justOverTrip })] }),
      ADCS_ROLL,
    );
    expect(valueClass('RW-2 Current Draw:')).toContain('text-mcc-critical');
  });

  /** The healthy control — without it, "always critical" would satisfy the test above. */
  it('leaves a nominal wheel green', () => {
    const { valueClass } = probe(
      makeState({ reactionWheels: [wheel({ currentDrawAmps: 0.38 })] }),
      ADCS_ROLL,
    );
    expect(valueClass('RW-2 Current Draw:')).toContain('text-mcc-nominal');
  });
});

describe('W60 (CCS-CELL) the EPS arm of the anomaly gate uses the shared EPS tier', () => {
  /**
   * RED on revert. The pre-fix gate was `> 40` — a number that corresponds to nothing in
   * the shared table. 38 °C on cell #2 is the discriminating case: the engine classifies
   * it as a WARNING (its tier is 35 °C) and raises `bat_cell2_warn`, but `0 > 40` is
   * false, so the frame was stamped VALID — the inspector contradicting the twin on the
   * same spacecraft.
   *
   * Pre-fix renders 'VALID' in the STATUS cell; post-fix renders 'ANOMALY'.
   */
  it('flags a cell-2 at the engine warning tier instead of a threshold that exists nowhere', () => {
    const hot = 38;
    // Why 38 is the test value: above the engine's warning tier, below emergency, and
    // BELOW the old hardcoded 40 — so it is exactly the band the pre-fix gate missed.
    expect(hot).toBeGreaterThan(FOD_THRESHOLDS.eps.batteryCell.warningTempC);
    expect(hot).toBeLessThan(FOD_THRESHOLDS.eps.batteryCell.emergencyTempC);
    expect(hot).toBeLessThan(40);
    // The engine's own classifier, not a restatement of the fixture.
    expect(isFodBatteryWarning(hot)).toBe(true);

    const { rowText } = probe(makeState({ cells: [cell(1, 22), cell(2, hot), cell(3, 22), cell(4, 22)] }), EPS_ROLL);
    // Prove the EPS arm is the one deciding: an ADCS-only fault would also say ANOMALY.
    expect(rowText).toContain(`0x${EPS_APID.toString(16).toUpperCase()}`);
    expect(rowText).toContain('ANOMALY');
  });

  /** The healthy control: a cell inside the band is still VALID, so the gate is not constant-true. */
  it('leaves a cell-2 at nominal temperature VALID', () => {
    const { rowText } = probe(makeState({ cells: [cell(1, 22), cell(2, 22), cell(3, 22), cell(4, 22)] }), EPS_ROLL);
    expect(rowText).toContain(`0x${EPS_APID.toString(16).toUpperCase()}`);
    expect(rowText).toContain('VALID');
    expect(rowText).not.toContain('ANOMALY');
  });
});

describe('W60 (CCS-RATE) the toolbar reports its own synthetic frame rate honestly', () => {
  /**
   * G2 residual (Finding 1): no packet, no numeric rate. Pre-tick, paused, or
   * no-match-under-filter, the readout must say so — the pre-fix fallback
   * derived an apids[0] estimate labelled "Data rate (latest packet)", asserting
   * a packet that did not exist beside "Generated Packets: 0". The numeric 560
   * moves to a post-tick render in the next test; it is not deleted.
   */
  it('shows no numeric rate before the first tick, then the bundled 560 bps after one', () => {
    const randomSpy = vi.spyOn(Math, 'random');
    randomSpy.mockReturnValue(0.5);
    vi.useFakeTimers();
    try {
      const state = makeState();
      state.rf.downlinkDataRateKbps = 9600;
      render(<CCSDSPacketInspectorModal state={state} onClose={() => undefined} />);

      const toolbar = (): string =>
        Array.from(document.querySelectorAll('span')).find(
          (s) => (s.textContent ?? '').startsWith('Data rate (latest packet):'),
        )?.textContent ?? '';
      expect(toolbar()).toContain('— no packets yet');
      expect(toolbar()).not.toContain('560 bps');
      expect(document.body.textContent ?? '').toContain('Generated Packets: 0');

      act(() => {
        vi.advanceTimersByTime(400);
      });
      expect(toolbar()).toContain('Synthetic frame rate: 560 bps');
      expect(toolbar()).not.toContain('— no packets yet');
      expect(toolbar()).not.toContain('9.600 Mbps');
      expect(toolbar()).not.toContain('2.048 Mbps');
    } finally {
      vi.useRealTimers();
      randomSpy.mockRestore();
    }
  });

  /** Finding 1 filter arm: a filter matching no generated packet shows the dash, not an apids[0] value. */
  it('shows no numeric rate when the APID filter matches no generated packet', () => {
    const randomSpy = vi.spyOn(Math, 'random');
    randomSpy.mockReturnValue(0.5);
    vi.useFakeTimers();
    try {
      render(<CCSDSPacketInspectorModal state={makeState()} onClose={() => undefined} />);
      act(() => {
        vi.advanceTimersByTime(400);
      });
      const filter = screen.getByLabelText('APID Filter:') as HTMLSelectElement;
      act(() => {
        fireEvent.change(filter, { target: { value: String(0x501) } });
      });
      expect(document.querySelectorAll('tbody tr')).toHaveLength(0);

      const toolbar = Array.from(document.querySelectorAll('span')).find(
        (s) => (s.textContent ?? '').startsWith('Data rate (latest packet):'),
      )?.textContent ?? '';
      expect(toolbar).toContain('— no packets yet');
      expect(toolbar).not.toContain('bps');
    } finally {
      vi.useRealTimers();
      randomSpy.mockRestore();
    }
  });
});

describe('W60 (CCS-ABSENT) an absent cell #2 is absent, not a measured 0 °C', () => {
  it('does not raise an EPS verdict when cell #2 is missing and marks the packet unverified', () => {
    const absent = [cell(1, 22), cell(3, 22), cell(4, 22)];
    expect(absent.some((c) => c.id === 2)).toBe(false);
    const { rowText } = probe(makeState({ cells: absent }), EPS_ROLL);
    expect(rowText).toContain(`0x${EPS_APID.toString(16).toUpperCase()}`);
    expect(rowText).toContain('UNVERIFIED');
    expect(rowText).not.toContain('ANOMALY');

    const detail = document.body.textContent ?? '';
    expect(detail).toContain('Telemetry unavailable or invalid — no health verdict.');
  });
});
