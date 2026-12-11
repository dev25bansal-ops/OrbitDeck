/**
 * G2 — the inspector's profile packet table.
 *
 * The bundled fallback (no profile `packets:` block) is pinned byte-identical
 * by the colocated suites (28-octet frames, type bit 0, secHdr flag 1) —
 * those run UNMODIFIED against this change. This suite pins the NEW half:
 * with a profile active, the inspector draws from the profile's APID map —
 * `none` secondary header (flag 0, 22-octet frame), ancillary arithmetic
 * (`both` = 6 timecode + ancillaryOctets), the TC type bit, and filter
 * options generated from the resolved table's names.
 *
 * The fixture profile is compiled through the REAL compiler
 * (`compileSpacecraftProfile`) and activated via `setActiveProfile`, so the
 * schema and the inspector cannot silently disagree. `Math.random` call 1
 * selects the APID (index 0 = 0x101 here, a single-entry table means every
 * roll lands on it anyway); later rolls are 0.5 so no frame is corrupted.
 *
 * Gate policy (house rule): ZERO jest-dom matchers. Fixture policy: complete
 * `SatelliteState` literals, no `as unknown as` — copied-minimal from the
 * colocated frame suite.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { parse } from 'yaml';
import type { SatelliteState } from '../../types/satellite';
import { CCSDSPacketInspectorModal } from './CCSDSPacketInspectorModal';
import { crc16Ccitt } from './ccsdsFrameRules';
import { compileSpacecraftProfile, GENERATED_USER_DATA_OCTETS } from '../../data/spacecraftProfile';
import { setActiveProfile } from '../../data/channelResolver';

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

/** Minimal valid profile carrying one `packets:` entry; blocks vary per test. */
const profileYaml = (entryBlock: string): string => `
schemaVersion: 1
id: g2-bus
name: G2 Test Bus
channels:
  - { id: dd-roll, title: ROLL, unit: deg, range: { min: -30, max: 30 } }
packets:
  apids:
${entryBlock}
`;

const activate = (entryBlock: string): void => {
  const result = compileSpacecraftProfile(parse(profileYaml(entryBlock)));
  expect(result.problems).toEqual([]);
  expect(result.profile).not.toBeNull();
  setActiveProfile(result.profile);
};

/** Renders on a pinned clock; one 400 ms tick; returns the frame octets. */
const captureOctets = (): number[] => {
  const randomSpy = vi.spyOn(Math, 'random');
  let calls = 0;
  randomSpy.mockImplementation(() => {
    calls += 1;
    return calls === 1 ? 0 : 0.5;
  });
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-05T14:23:58.789Z'));
  try {
    render(<CCSDSPacketInspectorModal state={BASE} onClose={() => undefined} />);
    act(() => {
      vi.advanceTimersByTime(400);
    });
    const leaf = Array.from(document.querySelectorAll('div')).find((d) => {
      if (d.children.length > 0) return false;
      const t = (d.textContent ?? '').trim();
      return t.length > 20 && /^[0-9A-F]{2}(\s+[0-9A-F]{2})+$/.test(t);
    });
    if (!leaf) throw new Error('no hex dump rendered on the inspector');
    return (leaf.textContent ?? '').trim().split(/\s+/).map((h) => parseInt(h, 16));
  } finally {
    vi.useRealTimers();
    randomSpy.mockRestore();
  }
};

afterEach(() => {
  cleanup();
  setActiveProfile(null);
});

describe('G2 inspector — profile packets: none (flag 0, 22-octet frame)', () => {
  it('emits secHdrFlag 0 and a frame that decodes to itself at 22 octets', () => {
    activate(`
    - name: G2_HK
      apid: "0x101"
      type: telemetry
      secondaryHeader: none`);
    const octets = captureOctets();

    // Non-vacuity: the profile's name is what's on screen.
    expect(screen.getByText('0x101')).toBeTruthy();
    expect(document.body.textContent ?? '').toContain('G2_HK');

    const idWord = (octets[0] << 8) | octets[1];
    expect((idWord >> 11) & 0x1, 'secondary header absent').toBe(0);
    expect((idWord >> 12) & 0x1, 'type: telemetry').toBe(0);
    expect(idWord & 0x7FF).toBe(0x101);

    // 6 primary + 14 user data + 2 trailer; length field = data field − 1 = 13.
    expect(octets.length).toBe(22);
    const lengthField = (octets[4] << 8) | octets[5];
    expect(lengthField).toBe(13);
    expect(lengthField + 1 + 6 + 2).toBe(octets.length);
    // CRC still verifies over the frame body.
    expect(crc16Ccitt(octets.slice(0, -2))).toBe((octets[octets.length - 2] << 8) | octets[octets.length - 1]);
  });
});

describe('G2 inspector — ancillary arithmetic (both = timecode 6 + ancillaryOctets)', () => {
  it('lengthens the secondary header and keeps the length field decodable', () => {
    activate(`
    - name: G2_BOTH
      apid: "0x201"
      type: telemetry
      secondaryHeader: both
      ancillaryOctets: 3`);
    const octets = captureOctets();

    expect(document.body.textContent ?? '').toContain('G2_BOTH');
    const idWord = (octets[0] << 8) | octets[1];
    expect((idWord >> 11) & 0x1, 'secondary header present').toBe(1);

    // Secondary header = 6 (timecode) + 3 (ancillary) = 9; frame = 6+9+14+2 = 31.
    expect(octets.length).toBe(31);
    const lengthField = (octets[4] << 8) | octets[5];
    expect(lengthField).toBe(9 + 14 - 1);
    expect(lengthField + 1 + 6 + 2).toBe(octets.length);
    expect(crc16Ccitt(octets.slice(0, -2))).toBe((octets[octets.length - 2] << 8) | octets[octets.length - 1]);
  });

  it('ancillary-only carries no timecode octets (secHdrLen = ancillaryOctets)', () => {
    activate(`
    - name: G2_ANC
      apid: "0x301"
      type: telemetry
      secondaryHeader: ancillary
      ancillaryOctets: 4`);
    const octets = captureOctets();

    expect(document.body.textContent ?? '').toContain('G2_ANC');
    const idWord = (octets[0] << 8) | octets[1];
    expect((idWord >> 11) & 0x1, 'secondary header present').toBe(1);
    // Frame = 6 + 4 + 14 + 2 = 26; length field = 4 + 14 − 1 = 17.
    expect(octets.length).toBe(26);
    expect(((octets[4] << 8) | octets[5])).toBe(17);
  });

  it('at-max ancillaryOctets frames at exactly 0xFFFF with no length-field mask', () => {
    // G2 residual (drift): the validator bound and the tick generator read ONE
    // shared GENERATED_USER_DATA_OCTETS, so a profile at the bound must emit
    // a frame whose length field is exactly total-1 — never silently masked.
    // Bound derived from the shared constant, not a restated literal:
    // secondaryHeader 'both' ⇒ ancillary ≤ 0xFFFF + 1 − 6 (timecode) − userData.
    const maxAncillary = 0xffff + 1 - 6 - GENERATED_USER_DATA_OCTETS;
    expect(maxAncillary).toBe(65516);
    activate(`
    - name: G2_MAX
      apid: "0x101"
      type: telemetry
      secondaryHeader: both
      ancillaryOctets: ${maxAncillary}`);
    const octets = captureOctets();

    expect(document.body.textContent ?? '').toContain('G2_MAX');
    const lengthField = (octets[4] << 8) | octets[5];
    expect(lengthField).toBe(0xffff);
    expect(lengthField).toBe(octets.length - 1 - 6 - 2);
    expect(lengthField + 1 + 6 + 2).toBe(octets.length);
    expect(crc16Ccitt(octets.slice(0, -2))).toBe((octets[octets.length - 2] << 8) | octets[octets.length - 1]);
  });

  it('at-max ancillary-only (65522) frames at exactly 0xFFFF with no length-field mask', () => {
    // ancillary-only ⇒ ancillary ≤ 0xFFFF + 1 − GENERATED_USER_DATA_OCTETS.
    const maxAncillary = 0xffff + 1 - GENERATED_USER_DATA_OCTETS;
    expect(maxAncillary).toBe(65522);
    activate(`
    - name: G2_MAX_ANC
      apid: "0x301"
      type: telemetry
      secondaryHeader: ancillary
      ancillaryOctets: ${maxAncillary}`);
    const octets = captureOctets();

    expect(document.body.textContent ?? '').toContain('G2_MAX_ANC');
    const lengthField = (octets[4] << 8) | octets[5];
    expect(lengthField).toBe(0xffff);
    expect(lengthField).toBe(octets.length - 1 - 6 - 2);
    expect(lengthField + 1 + 6 + 2).toBe(octets.length);
    expect(crc16Ccitt(octets.slice(0, -2))).toBe((octets[octets.length - 2] << 8) | octets[octets.length - 1]);
  });
});

describe('G2 inspector — telecommand type bit + honesty label', () => {
  it('sets the type bit from the entry and labels the SPP-only scope', () => {
    activate(`
    - name: G2_CMD
      apid: "0x401"
      type: telecommand
      secondaryHeader: timecode`);
    const octets = captureOctets();

    expect(document.body.textContent ?? '').toContain('G2_CMD');
    const idWord = (octets[0] << 8) | octets[1];
    expect((idWord >> 12) & 0x1, 'type: telecommand').toBe(1);
    expect(idWord & 0x7FF).toBe(0x401);
    // Timecode-only frame is still 28 octets.
    expect(octets.length).toBe(28);
    expect((octets[4] << 8) | octets[5]).toBe(19);

    const text = (document.body.textContent ?? '').replace(/\s+/g, ' ');
    expect(text).toContain('Packet Type: Telecommand (1)');
    expect(text).toContain('SPP packet only; no TC transfer frame (CLTU) modelled');
    // The bundled "TC not represented" claim must not survive on a TC entry.
    expect(text).not.toContain('TC packets not represented');
  });

  it('never claims telemetry-only anywhere on screen for a TC table', () => {
    activate(`
    - name: G2_CMD
      apid: "0x401"
      type: telecommand
      secondaryHeader: timecode`);
    const octets = captureOctets();

    expect(document.body.textContent ?? '').toContain('G2_CMD');
    expect(octets.length).toBe(28);
    const text = (document.body.textContent ?? '').replace(/\s+/g, ' ');
    // Screen-wide honesty: header Scope line, unsupported note, and the
    // detail suffix all describe the resolved (TC-bearing) table.
    expect(text).not.toContain('Telemetry packets only (type 0)');
    expect(text).not.toContain('TC packets');
    expect(text).toContain('Telemetry and telecommand packets (types 0/1) · unsegmented only (flags 11)');
    expect(text).toContain('Not represented: TM/TC transfer frames (CCSDS 132.0/232.0), SDLS (355.0), USLP (732.1), segmented packets.');
  });

  it('withholds the telemetry-only suffix when the table has TC but the shown packet is TM', () => {
    activate(`
    - name: G2_HK
      apid: "0x101"
      type: telemetry
      secondaryHeader: timecode
    - name: G2_CMD
      apid: "0x401"
      type: telecommand
      secondaryHeader: timecode`);

    const randomSpy = vi.spyOn(Math, 'random');
    let calls = 0;
    randomSpy.mockImplementation(() => {
      calls += 1;
      return calls === 1 ? 0 : 0.5;
    });
    vi.useFakeTimers();
    try {
      render(<CCSDSPacketInspectorModal state={BASE} onClose={() => undefined} />);
      act(() => {
        vi.advanceTimersByTime(400);
      });
      const text = (document.body.textContent ?? '').replace(/\s+/g, ' ');
      expect(document.body.textContent ?? '').toContain('G2_HK');
      expect(text).toContain('Packet Type: Telemetry (0)');
      expect(text).toContain('telecommand packets also in this table');
      expect(text).not.toContain('TC packets not represented');
      expect(text).not.toContain('Telemetry packets only (type 0)');
    } finally {
      vi.useRealTimers();
      randomSpy.mockRestore();
    }
  });
});

describe('G2 inspector — prototype-named and bundled-name packets render honestly', () => {
  it('renders a packet named "constructor" as PAYLOAD/UNVERIFIED without crashing', () => {
    activate(`
    - name: constructor
      apid: "0x301"
      type: telemetry
      secondaryHeader: timecode`);
    const octets = captureOctets();

    expect(octets.length).toBe(28);
    const text = (document.body.textContent ?? '').replace(/\s+/g, ' ');
    expect(text).toContain('constructor');
    expect(text).toContain('Subsystem: PAYLOAD');
    expect(text).toContain('UNVERIFIED');
  });

  it('renders a packet named "__proto__" as PAYLOAD/UNVERIFIED without crashing', () => {
    activate(`
    - name: "__proto__"
      apid: "0x301"
      type: telemetry
      secondaryHeader: timecode`);
    const octets = captureOctets();

    expect(octets.length).toBe(28);
    const text = (document.body.textContent ?? '').replace(/\s+/g, ' ');
    expect(text).toContain('Subsystem: PAYLOAD');
    expect(text).toContain('UNVERIFIED');
  });

  it('renders a packet named "toString" as PAYLOAD/UNVERIFIED without crashing', () => {
    activate(`
    - name: toString
      apid: "0x301"
      type: telemetry
      secondaryHeader: timecode`);
    const octets = captureOctets();

    expect(octets.length).toBe(28);
    const text = (document.body.textContent ?? '').replace(/\s+/g, ' ');
    expect(text).toContain('toString');
    expect(text).toContain('Subsystem: PAYLOAD');
    expect(text).toContain('UNVERIFIED');
  });

  it('a TC table never calls itself telemetry-only, even in the empty detail text', () => {
    activate(`
    - name: G2_CMD
      apid: "0x401"
      type: telecommand
      secondaryHeader: timecode`);
    render(<CCSDSPacketInspectorModal state={BASE} onClose={() => undefined} />);

    const text = (document.body.textContent ?? '').replace(/\s+/g, ' ');
    expect(text).toContain('Select a packet to inspect its packet bytes');
    expect(text).not.toContain('Select a telemetry packet');
    expect(text).not.toContain('Telemetry packets only (type 0)');
  });

  it('a profile packet reusing a bundled name gets no borrowed verdict arm', () => {
    // Identity, not name: a profile-declared ADCS_ATTITUDE_ESTIMATION is a
    // different object from the bundled entry, so it must NOT inherit the
    // ADCS twin gate even though the name matches.
    activate(`
    - name: ADCS_ATTITUDE_ESTIMATION
      apid: "0x101"
      type: telemetry
      secondaryHeader: timecode`);
    const octets = captureOctets();

    expect(octets.length).toBe(28);
    const text = (document.body.textContent ?? '').replace(/\s+/g, ' ');
    expect(text).toContain('ADCS_ATTITUDE_ESTIMATION');
    expect(text).toContain('Subsystem: PAYLOAD');
    expect(text).toContain('UNVERIFIED');
    expect(text).not.toContain('Subsystem: ADCS');
  });
});

describe('G2 inspector — profile swap reconciles selection', () => {
  it('resets a stranded filter APID, drops stale packets and clears the active packet', () => {
    activate(`
    - name: G2_ALPHA
      apid: "0x101"
      type: telemetry
      secondaryHeader: timecode`);

    const randomSpy = vi.spyOn(Math, 'random');
    let calls = 0;
    randomSpy.mockImplementation(() => {
      calls += 1;
      return calls === 1 ? 0 : 0.5;
    });
    vi.useFakeTimers();
    try {
      render(<CCSDSPacketInspectorModal state={BASE} onClose={() => undefined} />);
      act(() => {
        vi.advanceTimersByTime(400);
      });
      expect(document.querySelectorAll('tbody tr')).toHaveLength(1);
      expect(document.body.textContent ?? '').toContain('G2_ALPHA');

      const filter = screen.getByLabelText('APID Filter:') as HTMLSelectElement;
      act(() => {
        fireEvent.change(filter, { target: { value: String(0x101) } });
      });
      expect(filter.value).toBe(String(0x101));

      // Swap to a table that does not carry 0x101.
      const result = compileSpacecraftProfile(parse(profileYaml(`
    - name: G2_BETA
      apid: "0x202"
      type: telemetry
      secondaryHeader: none`)));
      expect(result.problems).toEqual([]);
      expect(result.profile).not.toBeNull();
      act(() => {
        setActiveProfile(result.profile);
      });

      const swappedFilter = screen.getByLabelText('APID Filter:') as HTMLSelectElement;
      expect(swappedFilter.value).toBe('ALL');
      expect(document.querySelectorAll('tbody tr')).toHaveLength(0);
      expect(document.body.textContent ?? '').not.toContain('G2_ALPHA');

      // The stream refills from the new table on the next tick.
      act(() => {
        vi.advanceTimersByTime(400);
      });
      expect(document.querySelectorAll('tbody tr')).toHaveLength(1);
      expect(document.body.textContent ?? '').toContain('G2_BETA');
    } finally {
      vi.useRealTimers();
      randomSpy.mockRestore();
    }
  });
});

describe('G2 inspector — synthetic frame rate derives from the generated packet', () => {
  it('reports 440 bps for a 22-octet none-secondary-header frame', () => {
    activate(`
    - name: G2_HK
      apid: "0x101"
      type: telemetry
      secondaryHeader: none`);
    const octets = captureOctets();

    expect(octets.length).toBe(22);
    const text = (document.body.textContent ?? '').replace(/\s+/g, ' ');
    expect(text).toContain('Synthetic frame rate: 440 bps');
    expect(text).not.toContain('Synthetic frame rate: 560 bps');
  });

  it('labels the rate as the latest packet, not a mixed-stream rate, on a heterogeneous table', () => {
    // G2 residual (readout semantics): entries of different lengths share one
    // tick, so a single unlabelled "Data Rate" would misreport the stream —
    // the value is the latest packet's length ×8÷tick, and the label says so.
    activate(`
    - name: G2_LONG
      apid: "0x101"
      type: telemetry
      secondaryHeader: both
      ancillaryOctets: 10
    - name: G2_SHORT
      apid: "0x202"
      type: telemetry
      secondaryHeader: none`);
    const octets = captureOctets(); // roll 1 = 0 → G2_LONG (16-octet secHdr → 38-octet frame)

    expect(octets.length).toBe(38);
    const toolbar = Array.from(document.querySelectorAll('span')).find(
      (s) => (s.textContent ?? '').startsWith('Data rate (latest packet):'),
    );
    if (!toolbar) throw new Error('latest-packet rate readout did not render');
    expect(toolbar.textContent).toContain('Synthetic frame rate: 760 bps');
    const text = (document.body.textContent ?? '').replace(/\s+/g, ' ');
    expect(text).not.toContain('Data Rate:');
    expect(text).not.toContain('Synthetic frame rate: 440 bps');
    expect(text).not.toContain('Synthetic frame rate: 600 bps');
  });
});

describe('G2 inspector — filter options generated from the resolved table', () => {
  it('offers the profile names, not the bundled seven', () => {
    activate(`
    - name: G2_ALPHA
      apid: "0x101"
      type: telemetry
      secondaryHeader: timecode
    - name: G2_BETA
      apid: "0x202"
      type: telemetry
      secondaryHeader: none`);
    void captureOctets();

    const filter = screen.getByLabelText('APID Filter:') as HTMLSelectElement;
    const labels = Array.from(filter.options).map((o) => o.textContent ?? '');
    expect(labels).toEqual([
      'All APIDs (Multi-Channel Ingest)',
      '0x101 - G2_ALPHA',
      '0x202 - G2_BETA',
    ]);
    // None of the bundled names leak through.
    expect(labels.join(' ')).not.toContain('ADCS_ATTITUDE_ESTIMATION');
    expect(labels.join(' ')).not.toContain('EPS_BUS_VOLTAGE_CURRENT');
  });

  it('falls back to the bundled seven when the profile declares no packets block', () => {
    // A profile compiled WITHOUT a packets block (packets === null).
    const compiled = compileSpacecraftProfile(parse(`
schemaVersion: 1
id: g2-bus
name: G2 Test Bus
channels:
  - { id: dd-roll, title: ROLL, unit: deg, range: { min: -30, max: 30 } }
`));
    expect(compiled.profile!.packets).toBeNull();
    setActiveProfile(compiled.profile);
    void captureOctets();

    const filter = screen.getByLabelText('APID Filter:') as HTMLSelectElement;
    const labels = Array.from(filter.options).map((o) => o.textContent ?? '');
    expect(labels).toHaveLength(8); // ALL + the bundled seven
    expect(labels[1]).toBe('0x101 - ADCS_ATTITUDE_ESTIMATION');
    expect(labels[7]).toBe('0x501 - PROPULSION_PRESSURE_RCS');
  });

  it('switching to a profile APID filters the stream to it', () => {
    activate(`
    - name: G2_ALPHA
      apid: "0x101"
      type: telemetry
      secondaryHeader: timecode
    - name: G2_BETA
      apid: "0x202"
      type: telemetry
      secondaryHeader: none`);

    const randomSpy = vi.spyOn(Math, 'random');
    let calls = 0;
    randomSpy.mockImplementation(() => {
      calls += 1;
      return calls === 1 ? 0 : 0.5;
    });
    vi.useFakeTimers();
    try {
      render(<CCSDSPacketInspectorModal state={BASE} onClose={() => undefined} />);
      act(() => {
        vi.advanceTimersByTime(400);
      });
      expect(document.querySelectorAll('tbody tr')).toHaveLength(1);
      expect(document.querySelector('tbody tr')?.textContent ?? '').toContain('G2_ALPHA');

      const filter = screen.getByLabelText('APID Filter:') as HTMLSelectElement;
      act(() => {
        fireEvent.change(filter, { target: { value: String(0x202) } });
      });
      expect(document.querySelectorAll('tbody tr')).toHaveLength(0);

      act(() => {
        fireEvent.change(filter, { target: { value: String(0x101) } });
      });
      expect(document.querySelectorAll('tbody tr')).toHaveLength(1);
    } finally {
      vi.useRealTimers();
      randomSpy.mockRestore();
    }
  });
});
