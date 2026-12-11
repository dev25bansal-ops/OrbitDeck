/**
 * W67 — the CCSDS frame-rejection rule (the M-1 CRC check) needs its NEGATIVE test.
 *
 * `CCSDSPacketInspectorModal` GENERATES synthetic CCSDS SPP frames; it is not a parser,
 * so there is no sync-marker / version-bit / truncation rejection path to audit here
 * (those rules do not exist in `ccsdsFrameRules.ts` — it holds only `crc16Ccitt` and
 * `nextSequenceCount`). The ONE rule that decides whether a frame is rejected rather
 * than displayed as valid is the M-1 CRC check: the transmitted CRC (last two octets)
 * is compared against the CRC recomputed over the rest of the frame, and only when the
 * two disagree does the row read `CRC FAIL` and the detail panel read `FAILED`.
 *
 * The pre-M-1 bug (named in the component's own comment at the check site):
 * `crcPassed` was `computedCrc === crc` — the computed CRC compared against ITSELF,
 * always `true` — so "real corruption [was] undetected". Every existing suite in this
 * folder keeps the 2 % corruption roll COLD by seeding `Math.random` (the file headers
 * say so verbatim: "no frame is corrupted and the CRC-FAIL branch stays cold"), so the
 * rejection path had zero negative coverage: a regression back to `crcPassed = true`
 * passes the whole folder. This suite forces a corrupted frame DETERMINISTICALLY
 * (call 16 of the seeded generator returns 0.01 < 0.02 — the corruption roll fires on
 * exactly that frame) and asserts the rejection actually renders.
 *
 * Why the other rolls stay 0.5: call 1 is the APID draw — `floor(0.5 * 7) = 3` picks
 * 0x301 (THERMAL, whose `telemetryVerified` is `false`, so `hasAnomaly` is `null`),
 * which keeps the ANOMALY branch cold. The ANOMALY path and the CRC-FAIL path are
 * mutually exclusive on the status cell (CRC FAIL takes precedence, `CCSDSPacket-
 * InspectorModal.tsx` status render), so a 0x101/0x201 frame with a live anomaly could
 * not isolate the assertion "this row is rejected because its CRC failed, not because
 * it is an anomaly". The 14 rolls between are payload fill — any constant works.
 *
 * Determinism: `Math.random` seeded per the generator's exact call order; clock pinned
 * so the BCD time bytes (and therefore the CRC) are stable; one 400 ms ingest tick.
 *
 * Gate policy (house rule): ZERO jest-dom matchers.
 * Fixture policy: complete `SatelliteState` literal — copied from
 * CCSDSPacketInspectorModal.frame.test.tsx so the CRC over the frame is reproducible.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import type { SatelliteState } from '../../types/satellite';
import { CCSDSPacketInspectorModal } from './CCSDSPacketInspectorModal';
import { crc16Ccitt } from './ccsdsFrameRules';

const wheel = (overrides: Partial<SatelliteState['reactionWheels'][number]> = {}): SatelliteState['reactionWheels'][number] => ({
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

const cell = (id: number) => ({
  id,
  voltageV: 4.1,
  temperatureC: 22,
  stateOfChargePct: 91,
  currentDrawAmps: 0.93,
  status: 'nominal' as const,
});

const array = (panel: 'Port' | 'Starboard', powerWatts: number) => ({
  panel,
  sunAngleDeg: 12,
  voltageV: 28.1,
  currentAmps: powerWatts / 28.1,
  powerWatts,
  isDeployed: true,
  temperatureC: 24,
});

const node = (id: 'OBC' | 'BAT' | 'PAYLOAD' | 'RW_BOX' | 'TX_S_BAND', temperatureC: number) => ({
  id,
  name: id,
  temperatureC,
  minTempLimitC: -20,
  maxTempLimitC: 50,
  heaterActive: false,
  status: 'nominal' as const,
});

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

const BASE: SatelliteState = {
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
  reactionWheels: [wheel()],
  magnetorquers: [
    { axis: 'X', dipoleMomentAm2: 0.4, currentAmps: 0.1, isActive: true },
    { axis: 'Y', dipoleMomentAm2: 0.4, currentAmps: 0.1, isActive: true },
    { axis: 'Z', dipoleMomentAm2: 0.4, currentAmps: 0.1, isActive: true },
  ],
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
    cells: [cell(1), cell(2), cell(3), cell(4)],
    totalVoltageV: 28.1,
    busVoltageV: 28.1,
    totalCurrentAmps: 3.7,
    stateOfChargePct: 91,
    netPowerWatts: 10,
    capacityAh: 12,
    status: 'nominal',
  },
  solarArrays: [array('Port', 160), array('Starboard', 158)],
  thermalNodes: [node('RW_BOX', 25), node('BAT', 22), node('OBC', 24)],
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
};

const TICK_MS = 400;
const PINNED = new Date(2026, 9, 5, 14, 23, 58, 789);

/**
 * Seeds the generator so its ONE frame is deterministically corrupted:
 *   call 1  -> 0.6  APID draw: floor(0.6 * 7) = 4 -> 0x301 (THERMAL) — anomaly-free
 *   calls 2-15 -> 0.25 payload fill (constant bytes)
 *   call 16 -> 0.01 the 2 % corruption roll: 0.01 < 0.02 -> `crcBytes[1] ^= 0xFF`
 *
 * 0x301 is deliberate: a THERMAL frame has `telemetryVerified === false`, so `hasAnomaly`
 * is `null` and the row's status cell is the CRC verdict ALONE — not the anomaly branch
 * (which takes its own cell and would not isolate the M-1 check). The apids table order
 * is [0x101, 0x102, 0x201, 0x202, 0x301, 0x401, 0x501], so index 4 is THERMAL.
 */
const seedCorruptedFrame = (): ReturnType<typeof vi.spyOn> => {
  const randomSpy = vi.spyOn(Math, 'random');
  let calls = 0;
  randomSpy.mockImplementation(() => {
    calls += 1;
    if (calls === 1) return 0.6;
    if (calls === 16) return 0.01;
    return 0.25;
  });
  return randomSpy;
};

/** The hex-dump octets of the rendered frame, decoded back to numbers. */
const renderedOctets = (): number[] => {
  const leaf = Array.from(document.querySelectorAll('div')).find((d) => {
    if (d.children.length > 0) return false;
    const t = (d.textContent ?? '').trim();
    return t.length > 20 && /^[0-9A-F]{2}(\s+[0-9A-F]{2})+$/.test(t);
  });
  if (!leaf) throw new Error('no hex dump rendered on the inspector');
  const hexes = (leaf.textContent ?? '').trim().split(/\s+/);
  if (!hexes.every((h) => /^[0-9A-F]{2}$/.test(h))) {
    throw new Error(`hex dump is not one octet per token: ${JSON.stringify(hexes.slice(0, 6))}`);
  }
  return hexes.map((h) => parseInt(h, 16));
};

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('W67 (CCS-CRC-NEG) the CRC rejection rule fires on a corrupted frame', () => {
  // THE M-1 CONTRACT: a frame whose transmitted CRC does not verify over its own body is
  // REJECTED — the row reads "CRC FAIL" and the detail panel reads "FAILED" — never
  // presented as VALID. RED on a regression to the pre-M-1 bytes (`crcPassed` computed as
  // an always-true self-comparison): the corrupted frame renders VALID, this goes red, and
  // real corruption is "undetected" again, exactly the bug the M-1 comment names.
  it('renders a CRC-corrupted frame as CRC FAIL, never as VALID', () => {
    vi.useFakeTimers();
    const randomSpy = seedCorruptedFrame();
    vi.setSystemTime(PINNED);

    try {
      render(<CCSDSPacketInspectorModal state={BASE} onClose={() => undefined} />);
      act(() => {
        vi.advanceTimersByTime(TICK_MS);
      });

      // Non-vacuity guard, asserted first: the inspector rendered a REAL frame — one
      // table row, with a hex dump. Without this, every "CRC FAIL is on screen" /
      // "VALID is not on screen" claim below could pass over an inspector that rendered
      // nothing at all (the vacuous negative this file exists to prevent).
      const rows = Array.from(document.querySelectorAll('tbody tr'));
      expect(rows.length).toBeGreaterThan(0);
      const octets = renderedOctets();
      expect(octets.length).toBe(28); // 6 primary + 6 secondary + 14 user data + 2 CRC

      // The corruption is REAL, not claimed: recompute the CRC over the body exactly as
      // the component does (`M-1 fix` at the check site) and show it disagrees with the
      // transmitted octets. If this failed, the rest of the test would be asserting a
      // "corrupt" frame that is not corrupt.
      const transmitted = (octets[octets.length - 2] << 8) | octets[octets.length - 1];
      const computed = crc16Ccitt(octets.slice(0, -2));
      expect(computed).not.toBe(transmitted);

      // …and the component's verdict matches the recomputation: the row is rejected.
      const row = rows.find((tr) => (tr.textContent ?? '').includes('THERMAL_NODAL_STATUS'));
      expect(row, 'the generated frame is the 0x301 THERMAL packet').toBeTruthy();
      expect(row?.textContent ?? '').toContain('CRC FAIL');
      // The rejection cell is the ONLY status on this row: THERMAL frames have
      // `hasAnomaly === null`, so UNVERIFIED/ANOMALY/VALID are all unreachable on it —
      // if any appears, the row is not in the CRC-FAIL state this test is about.
      expect(row?.textContent ?? '').not.toContain('VALID');
      expect(row?.textContent ?? '').not.toContain('ANOMALY');
      expect(row?.textContent ?? '').not.toContain('UNVERIFIED');

      // The detail panel (the half of the surface an operator reads) says FAILED, not
      // PASSED — and the panel still shows the frame, i.e. a REJECTED frame is shown as
      // rejected, not dropped and not quietly promoted.
      const bodyText = (document.body.textContent ?? '').replace(/\s+/g, ' ');
      expect(bodyText).toContain('0x');
      expect(bodyText).toMatch(/Illustrative trailer CRC-16 \(x16\+x12\+x5\+1; no FECF in an SPP packet\):/);
      expect(bodyText).toContain('FAILED');
      expect(bodyText).not.toContain('PASSED');
    } finally {
      randomSpy.mockRestore();
    }
  });

  // Control case: the SAME frame with an intact CRC is VALID. This proves the test above
  // is discriminating on the CRC verdict — a modal that rendered "CRC FAIL" for every
  // frame (over-rejecting, the symmetric regression) would fail here.
  it('renders the same frame with an intact CRC as VALID (control)', () => {
    vi.useFakeTimers();
    const randomSpy = vi.spyOn(Math, 'random');
    let calls = 0;
    randomSpy.mockImplementation(() => {
      calls += 1;
      return calls === 1 ? 0.6 : 0.25; // same 0x301 THERMAL frame, corruption roll stays cold (0.25 >= 0.02)
    });
    vi.setSystemTime(PINNED);

    try {
      render(<CCSDSPacketInspectorModal state={BASE} onClose={() => undefined} />);
      act(() => {
        vi.advanceTimersByTime(TICK_MS);
      });

      const rows = Array.from(document.querySelectorAll('tbody tr'));
      expect(rows.length).toBeGreaterThan(0);
      const octets = renderedOctets();
      // Intact: the transmitted octets verify over the body (the M-1 check passes).
      const transmitted = (octets[octets.length - 2] << 8) | octets[octets.length - 1];
      expect(crc16Ccitt(octets.slice(0, -2))).toBe(transmitted);

      const row = rows.find((tr) => (tr.textContent ?? '').includes('THERMAL_NODAL_STATUS'));
      expect(row, 'the generated frame is the 0x301 THERMAL packet').toBeTruthy();
      // THERMAL => telemetryVerified false => hasAnomaly null => UNVERIFIED cell, and the
      // CRC verdict in the detail panel reads PASSED. A regression to the pre-M-1
      // `crcPassed = true` self-comparison still passes this line — which is exactly why
      // the corrupted-frame case above is the load-bearing one and this one is only the
      // over-rejection control.
      expect(row?.textContent ?? '').not.toContain('CRC FAIL');
      const bodyText = (document.body.textContent ?? '').replace(/\s+/g, ' ');
      expect(bodyText).toContain('PASSED');
      // G0: even on the intact control the trailer is labelled illustrative,
      // never a frame check.
      expect(bodyText).toContain('Illustrative trailer CRC-16');
      expect(bodyText).not.toContain('frame CRC');
    } finally {
      randomSpy.mockRestore();
    }
  });
});
