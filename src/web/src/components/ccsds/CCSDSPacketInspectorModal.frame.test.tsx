/**
 * W59 — first component coverage for the CCSDS inspector's FRAME, beyond the single
 * anomaly-gate assertion the existing NEW-CCS-1 suite already pins.
 *
 * This modal's whole reason to exist is the hex dump: an operator (or a student reading
 * the console) is meant to be able to take the frame apart and see the CCSDS 133.0-B-2
 * header fields in it. That claim is only true if the bytes are actually well-formed, and
 * until now nothing checked.
 *
 * W59 (CCS-TIME) — the secondary-header time code was packed as raw `Date` components:
 *
 *     (now.getHours() & 0xFF), (now.getMinutes() & 0xFF), (now.getSeconds() & 0xFF)
 *
 * CCSDS 133.0-B-2 §4.2.2 packs those fields as BCD, one octet per field. Raw values are
 * not BCD: 23 minutes packed to `0x17`, not the `0x23` that encodes "2:3", so the field
 * cannot be decoded by any CCSDS decoder — and neither can a human reading the dump, which
 * is the entire point of the surface. The new `packBcd` is asserted here by DECODING the
 * frame back: the test reads the time octets out of the rendered hex dump and recovers the
 * clock, so the expected bytes are derived by the same rule a decoder uses rather than
 * copied from the implementation.
 *
 * W59 (CCS-HDR) — the primary header. Same approach: packet-ID word decoded per §4.1.2
 * (3-bit version, 1-bit type, 1-bit secondary-header flag, 11-bit APID), sequence word per
 * §4.2.2 (2-bit grouping flags, 14-bit count), and the packet-length field per §4.1.4. These
 * are the invariants the displayed APID column and the per-APID sequence counter both rely
 * on, and a transposition between the 16-bit halves of a word would be invisible to every
 * other test in this folder.
 *
 * Determinism: `Math.random` is stubbed exactly as in the existing suite — 0 on the FIRST
 * call (fixes the APID at 0x101) and 0.5 afterwards, so no frame is corrupted by the 2 %
 * CRC roll and the CRC-FAIL branch stays cold. The clock is pinned with `setSystemTime` so
 * the recovered time is a known value.
 *
 * Gate policy (house rule, see AlarmHistoryModal.test.tsx): ZERO jest-dom matchers.
 * Fixture policy: complete `SatelliteState` literals, no `as unknown as`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { SatelliteState } from '../../types/satellite';
import { CCSDSPacketInspectorModal } from './CCSDSPacketInspectorModal';
import { crc16Ccitt, PACKET_CONSTRAINT_LABEL, PAYLOAD_ILLUSTRATIVE_NOTE, UNSUPPORTED_SCOPE_NOTE } from './ccsdsFrameRules';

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

// W59 (CCS-TEST): annotated `SatelliteState['groundStations'][number]` (and not left as a
// bare literal) so the fixture is checked against `GroundStation` at every use. It was
// written before `frequencyBand` narrowed to `'S-Band' | 'X-Band' | 'Ka-Band'`; a
// context-free object literal widens `frequencyBand` to `string`, which is how
// TS2322 surfaced at the two use sites (groundStations / activeGroundStation) rather
// than at the helper. `as const` on the band is the narrow the type needs, and the
// explicit return type means a future added field fails HERE, at the fixture.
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

/** Decodes a packed-BCD octet the way CCSDS 133.0-B-2 §4.2.2 specifies. */
const unpackBcd = (byte: number): number => (byte >> 4) * 10 + (byte & 0x0F);

interface Captured {
  /** The hex dump as the operator sees it, split into octets. */
  octets: number[];
  /** The wall clock the frame was generated at. */
  now: Date;
}

/**
 * The ingest cadence: one frame per 400 ms tick.
 */
const TICK_MS = 400;

/**
 * Renders the inspector on a pinned clock, lets one 400 ms ingest tick fire, and returns
 * the generated frame's octets decoded out of the rendered hex dump.
 *
 * The clock the frame carries is the clock INSIDE the tick — the component calls
 * `new Date()` in the interval callback, not at mount. So the instant encoded is
 * `when + TICK_MS`, and `capturedAt` says so explicitly. Getting this wrong is a trap: the
 * tick can cross a second boundary, and at the end of the UTC day it can roll the
 * whole field to zero.
 */
const captureFrame = (state: SatelliteState = BASE, when = new Date('2026-10-05T14:23:58.789Z')): Captured => {
  const randomSpy = vi.spyOn(Math, 'random');
  let calls = 0;
  randomSpy.mockImplementation(() => {
    calls += 1;
    // Call 1 selects the APID; every later roll lands mid-range, so no frame is corrupted.
    return calls === 1 ? 0 : 0.5;
  });
  vi.useFakeTimers();
  vi.setSystemTime(when);
  try {
    render(<CCSDSPacketInspectorModal state={state} onClose={() => undefined} />);
    act(() => {
      vi.advanceTimersByTime(TICK_MS);
    });
    // The hex dump is the leaf div whose text is a run of hex octets. It is located by
    // SHAPE, not by a Tailwind class, so a styling change cannot silently turn every
    // decode below into an assertion about the wrong element (or about nothing).
    const leaf = Array.from(document.querySelectorAll('div')).find((d) => {
      if (d.children.length > 0) return false;
      const t = (d.textContent ?? '').trim();
      return t.length > 20 && /^[0-9A-F]{2}(\s+[0-9A-F]{2})+$/.test(t);
    });
    if (!leaf) throw new Error('no hex dump rendered on the inspector');
    const hexes = (leaf.textContent ?? '').trim().split(/\s+/);
    // One octet per token is an ASSUMPTION of every decode below, so assert it here: a
    // dump formatted 16-per-line would otherwise yield a "frame" that decodes to nonsense
    // while the assertions kept passing.
    if (!hexes.every((h) => /^[0-9A-F]{2}$/.test(h))) {
      throw new Error(`hex dump is not one octet per token: ${JSON.stringify(hexes.slice(0, 6))}`);
    }
    // The instant the frame actually encoded: mount + one tick.
    return { octets: hexes.map((h) => parseInt(h, 16)), now: new Date(when.getTime() + TICK_MS) };
  } finally {
    vi.useRealTimers();
    randomSpy.mockRestore();
  }
};

afterEach(cleanup);

describe('W59 (CCS-TIME) the secondary-header time code is decodable BCD', () => {
  // RED against the pre-fix bytes, which wrote raw Date components:
  //   14 -> 0x0E (correct BCD by luck), 23 -> 0x17 (raw, NOT 0x23), 58 -> 0x3A (raw).
  // Unpacking with the BCD rule recovers 14 / 7 / 28 instead of 14 / 23 / 58.
  it('recovers the UTC clock from the frame bytes with the CCSDS BCD rule', () => {
    const { octets, now } = captureFrame();

    // Layout: 6-octet primary header, then the 6-octet secondary header (time code first).
    expect(octets.length).toBe(28); // 6 primary + 6 secondary + 14 user data + 2 frame CRC
    expect(octets.slice(6, 9).map(unpackBcd))
      .toEqual([now.getUTCHours(), now.getUTCMinutes(), now.getUTCSeconds()]);
  });

  it('encodes the same UTC time shown in the packet row even when local time differs', () => {
    // Simulate a UTC+05:30 browser without depending on the runner's time zone.
    const localHours = vi.spyOn(Date.prototype, 'getHours').mockReturnValue(19);
    const localMinutes = vi.spyOn(Date.prototype, 'getMinutes').mockReturnValue(53);
    try {
      const { octets } = captureFrame(BASE, new Date('2026-10-05T14:23:58.789Z'));
      expect(screen.getByRole('cell', { name: '14:23:59.189' })).toBeInTheDocument();
      expect(octets.slice(6, 9).map(unpackBcd)).toEqual([14, 23, 59]);
    } finally {
      localHours.mockRestore();
      localMinutes.mockRestore();
    }
  });

  // Single-digit values coincide with raw bytes; include double-digit values to exercise BCD.
  const CASES: Array<[string, number, number, number, number]> = [
    ['single-digit time, where raw and BCD coincide', 9, 7, 5, 0],
    ['double-digit seconds', 9, 7, 58, 0],
    ['double-digit minutes and seconds', 9, 23, 58, 0],
    ['all fields double-digit', 14, 23, 58, 0],
    ['a tick that crosses UTC midnight', 23, 59, 59, 789],
  ];

  it.each(CASES)('decodes %s', (_label, h, m, s, ms) => {
    const { octets, now } = captureFrame(BASE, new Date(Date.UTC(2026, 9, 5, h, m, s, ms)));
    expect(octets.slice(6, 9).map(unpackBcd))
      .toEqual([now.getUTCHours(), now.getUTCMinutes(), now.getUTCSeconds()]);
    // Every packed octet must also be VALID BCD (each nibble ≤ 9).
    for (const b of octets.slice(6, 9)) {
      expect(b >> 4, `octet 0x${b.toString(16)} has a non-decimal high nibble`).toBeLessThanOrEqual(9);
      expect(b & 0x0f, `octet 0x${b.toString(16)} has a non-decimal low nibble`).toBeLessThanOrEqual(9);
    }
  });
});

describe('W59 (CCS-HDR) the primary header decodes per CCSDS 133.0-B-2 §4.1', () => {
  it('carries the APID the packet table claims, in the low 11 bits of the ID word', () => {
    const { octets } = captureFrame();
    const idWord = (octets[0] << 8) | octets[1];

    // §4.1.2: version(3) | type(1) | secondary-header-flag(1) | APID(11)
    expect(idWord >> 13, 'packet version').toBe(0);
    expect((idWord >> 12) & 0x1, 'type: telemetry').toBe(0);
    expect((idWord >> 11) & 0x1, 'secondary header present').toBe(1);
    const apid = idWord & 0x7FF;
    // The stub forces the first APID in the table, and the table column must agree.
    expect(apid).toBe(0x101);
    expect(screen.getByText('0x101')).toBeTruthy();
  });

  it('carries sequence flags 11 (unsegmented) and a zero-based per-APID count', () => {
    const { octets } = captureFrame();
    const seqWord = (octets[2] << 8) | octets[3];

    // §4.2.2: grouping-flags(2) | sequence-count(14). 3 = unsegmented.
    expect(seqWord >> 14, 'grouping flags').toBe(3);
    // The FIRST frame of a fresh modal is sequence 0 for its APID — the counter is
    // monotonic per APID, never a random draw.
    expect(seqWord & 0x3FFF).toBe(0);
    // "#0" appears in both the stream table and the detail panel; assert the TABLE cell,
    // scoped, rather than resolving an ambiguous global match.
    const seqCells = Array.from(document.querySelectorAll('tbody td')).filter(
      (td) => (td.textContent ?? '').trim() === '#0',
    );
    expect(seqCells.length).toBeGreaterThan(0);
  });

  // W59 (CCS-LEN): the field is (packet DATA octets) - 1, and for a TM frame the packet data
  // field is the SECONDARY header plus the user data — the primary header and the frame CRC
  // are both outside it. The old expression added those two back in, so every frame declared
  // 22 octets while carrying 28, and a decoder honouring the field would truncate six octets
  // of user data off the end, silently.
  //
  // RED against the pre-fix bytes: the field read 21 (implying 22) against a 28-octet frame.
  // The relation asserted here is the one a decoder applies, so decoder and test agree.
  it('declares a packet data length that a decoder resolves to the real frame', () => {
    const { octets } = captureFrame();
    const lengthField = (octets[4] << 8) | octets[5];

    const PRIMARY_HDR = 6;
    const SEC_HDR = 6;
    const USER_DATA = octets.length - PRIMARY_HDR - SEC_HDR - 2;
    expect(USER_DATA).toBe(14);

    // §4.1.4: data field = secondary header + user data, minus one for the field itself.
    expect(lengthField).toBe(SEC_HDR + USER_DATA - 1);
    // A decoder that trusts the field reconstructs exactly the frame on the wire.
    expect(lengthField + 1 + PRIMARY_HDR + 2).toBe(octets.length);
    // Pre-fix: lengthField was 21 and this read 24 !== 28.
    expect(lengthField).not.toBe(octets.length - 1);
  });

  it('carries a CRC that verifies over every octet but the last two', () => {
    const { octets } = captureFrame();
    const transmitted = (octets[octets.length - 2] << 8) | octets[octets.length - 1];
    const computed = crc16Ccitt(octets.slice(0, -2));

    expect(computed).toBe(transmitted);
    // …and the panel must not claim corruption for an intact frame. Query rather than
    // assume: a count of 0 from a selector matching nothing would pass vacuously.
    expect(document.querySelectorAll('tbody td').length).toBeGreaterThan(0);
    expect(screen.queryByText('CRC FAIL')).toBeNull();
    expect(screen.getByText('VALID')).toBeTruthy();
  });

  it('reports a frame total consistent with every rendered column', () => {
    const { octets } = captureFrame();
    const text = (document.body.textContent ?? '').replace(/\s+/g, ' ');

    // Every quantity the modal shows must come from the same octets, and the column must
    // SAY it is the frame length — §4.1.4's packet data length is a different, smaller
    // number, and an unqualified "Packet Length" made the two look like a contradiction
    // rather than two different quantities.
    expect(text).toContain(`Frame Length: ${octets.length} Bytes`);
    expect(text).toContain('incl. 6-octet primary header');
    expect(text).not.toContain('Packet Length:');
    // G0: the two trailing octets are labelled an illustrative trailer, never a
    // frame check — an SPP packet has no FECF (that is the 132.0 transfer frame).
    expect(text).toContain('Illustrative trailer CRC-16');
    expect(text).toContain('not a frame check');
    expect(text).not.toContain('frame CRC');
    expect(text).toContain('Telemetry packets only (type 0)');
    expect(text).toContain('unsegmented only (flags 11)');
    expect(text).toMatch(/\(PASSED\)/);
  });
});

describe('W59 · the inspector is operable from the keyboard and names its controls', () => {
  it('hands ZERO dialog roles to the shared Modal host (D-43 layering contract)', () => {
    const { container } = render(<CCSDSPacketInspectorModal state={BASE} onClose={() => undefined} />);
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(0);
    expect(container.querySelector('.fixed.inset-0.z-50')).not.toBeNull();
  });

  // W59 (A11Y-4): the close control was an icon <button> with no accessible name at all.
  it('names the close control', () => {
    const onClose = vi.fn();
    render(<CCSDSPacketInspectorModal state={BASE} onClose={onClose} />);
    screen.getByRole('button', { name: 'Close CCSDS packet visualiser' }).click();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('names the APID filter and switches the decoded set', () => {
    vi.useFakeTimers();
    try {
      // W59 (CCS-FLAKY): this test used to leave `Math.random` live, so the frame the
      // inspector generated was one of seven APIDs, and the assertion hard-coded
      // "0x201 is not it". That is a 1-in-7 failure per run, from the WRONG direction:
      // when the draw did land on 0x201 (EPS_BUS_VOLTAGE_CURRENT) the "different APID"
      // filter matched the very frame on screen, the table kept its one row, and the
      // test failed while the component behaved correctly. The generator's FIRST
      // Math.random call is the APID draw; the later calls are payload fill and the 2 %
      // CRC-FAIL roll. Pinning 0 on the first call and 0.5 afterwards (the same
      // determinism contract as `captureFrame` above) fixes the frame at 0x101 —
      // ADCS_ATTITUDE_ESTIMATION — and keeps the CRC-FAIL branch cold, which is what
      // the rest of this file's expectations assume.
      const random = vi.spyOn(Math, 'random');
      let calls = 0;
      random.mockImplementation(() => {
        calls += 1;
        return calls === 1 ? 0 : 0.5;
      });

      render(<CCSDSPacketInspectorModal state={BASE} onClose={() => undefined} />);
      act(() => {
        vi.advanceTimersByTime(400);
      });
      const filter = screen.getByRole('combobox') as HTMLSelectElement;
      // The filter is reachable and self-describing.
      expect(filter.options.length).toBeGreaterThan(1);

      expect(document.body.textContent ?? '').toContain('Generated Packets:');
      // One generated packet. The column headings live in <thead>, so they are NOT in this
      // count — asserting 2 here would be asserting a structure the DOM does not have.
      expect(document.querySelectorAll('tbody tr').length).toBe(1);
      // …and it is the pinned frame, read off the row rather than assumed, so a change
      // to the generator's APID ordering surfaces as a legible diff instead of a bare
      // count mismatch.
      expect(document.querySelector('tbody tr')?.textContent ?? '').toContain('ADCS_ATTITUDE_ESTIMATION');

      act(() => {
        // 0x201 (513) — genuinely a different APID from the pinned 0x101 frame.
        fireEvent.change(filter, { target: { value: '513' } });
      });
      expect(document.querySelectorAll('tbody tr').length).toBe(0);

      // …and the filter is not one-way: returning to "All APIDs" brings the frame back.
      // Without this, a filter that ignored its own reset would pass the previous line.
      act(() => {
        fireEvent.change(filter, { target: { value: 'ALL' } });
      });
      expect(document.querySelectorAll('tbody tr').length).toBe(1);

      // …and selecting the frame's OWN APID keeps it, which is the assertion that
      // actually distinguishes "filters by APID" from "always shows everything".
      act(() => {
        fireEvent.change(filter, { target: { value: String(0x101) } });
      });
      expect(document.querySelectorAll('tbody tr').length).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  // W59 (A11Y-5): the packet rows are the ONLY way to choose which frame the right-hand
  // panel decodes. They were bare `<tr onClick>` — measured `tabIndex: null`, and a query
  // for any keyboard-reachable row returned zero — so a keyboard operator could never
  // select a packet and the hex dump, CRC verdict and calibrated engineering values all
  // stayed pinned to whatever the generator emitted last. That is the inspector's entire
  // reason to exist, unreachable without a pointing device.
  //
  // Roving tabindex (2026-12 modal-chrome pass): every row at tabIndex 0 meant up to
  // 41 Tab stops for one table. Only the selected row is now a Tab stop; the rest are
  // -1 and reachable via ArrowUp/Down. aria-selected was dropped with the grid roles —
  // selection is carried by the label suffix and the roving stop instead.
  it('puts only the selected packet row in the tab order (roving tabindex) and names it', () => {
    vi.useFakeTimers();
    try {
      const random = vi.spyOn(Math, 'random');
      let calls = 0;
      random.mockImplementation(() => {
        calls += 1;
        return calls === 1 ? 0 : 0.5;
      });

      render(<CCSDSPacketInspectorModal state={BASE} onClose={() => undefined} />);
      act(() => { vi.advanceTimersByTime(400); });

      const rows = Array.from(document.querySelectorAll('tbody tr'));
      // Measured, not assumed: a `length === 0` assertion below would pass on a table
      // that rendered nothing at all, which is the vacuous-pass this file's header warns
      // about. The corpus is asserted non-empty first.
      expect(rows.length).toBeGreaterThan(0);

      const tabbable = rows.filter((r) => (r as HTMLElement).tabIndex === 0);
      expect(tabbable.length, 'exactly one packet row must be in the Tab order').toBe(1);

      for (const row of rows) {
        const el = row as HTMLElement;
        // Roving: selected row 0, others -1; no grid-context aria-selected.
        expect([0, -1]).toContain(el.tabIndex);
        expect(el.getAttribute('aria-selected')).toBeNull();
        // Named: a screen reader must not have to read five bare cells to learn this is
        // an ADCS frame. The label carries the packet name AND its APID.
        const label = el.getAttribute('aria-label') ?? '';
        expect(label).toContain('Inspect packet');
        expect(label).toMatch(/APID 0x[0-9A-F]{3}/);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['Enter', { key: 'Enter' }],
    [' ', { key: ' ' }],
  ])('selects a packet with %s', (_name, init) => {
    vi.useFakeTimers();
    try {
      const random = vi.spyOn(Math, 'random');
      let calls = 0;
      random.mockImplementation(() => {
        calls += 1;
        return calls === 1 ? 0 : 0.5;
      });

      render(<CCSDSPacketInspectorModal state={BASE} onClose={() => undefined} />);
      act(() => { vi.advanceTimersByTime(400); });

      const row = document.querySelector('tbody tr') as HTMLElement;
      expect(row).not.toBeNull();
      // Four packets in, so the generator's LAST packet differs from the first; selecting
      // one and reading the decoded panel back is the only way to prove the key handler
      // actually changed selection rather than merely not throwing.
      act(() => { vi.advanceTimersByTime(800); });
      const rows = Array.from(document.querySelectorAll('tbody tr')) as HTMLElement[];
      const target = rows[rows.length - 1];
      const before = document.querySelector('tbody tr[tabindex="0"]');

      act(() => {
        fireEvent.keyDown(target, init);
      });

      const after = document.querySelector('tbody tr[tabindex="0"]');
      expect(after).not.toBeNull();
      expect(after).not.toBe(before);
      expect(after?.getAttribute('aria-label')).toContain(target.getAttribute('aria-label')?.replace(/, selected$/, '') ?? '');
    } finally {
      vi.useRealTimers();
    }
  });

  // Roving arrows: ArrowDown from the selected (Tab-stop) row moves selection and
  // focus to the next row; the Tab stop follows.
  it('moves selection and focus with ArrowDown (roving tabindex)', async () => {
    vi.useFakeTimers();
    try {
      const random = vi.spyOn(Math, 'random');
      let calls = 0;
      random.mockImplementation(() => {
        calls += 1;
        return calls === 1 ? 0 : 0.5;
      });

      render(<CCSDSPacketInspectorModal state={BASE} onClose={() => undefined} />);
      act(() => { vi.advanceTimersByTime(800); });

      const rows = Array.from(document.querySelectorAll('tbody tr')) as HTMLElement[];
      expect(rows.length).toBeGreaterThan(1);
      const selected = document.querySelector('tbody tr[tabindex="0"]') as HTMLElement;
      const idx = rows.indexOf(selected);
      const next = rows[idx + 1];
      expect(next).toBeTruthy();

      act(() => { fireEvent.keyDown(selected, { key: 'ArrowDown' }); });
      // moveSelection focuses in requestAnimationFrame; fake timers do not drive rAF
      // in jsdom, so flush it explicitly.
      await act(async () => { vi.advanceTimersByTime(50); });

      const after = document.querySelector('tbody tr[tabindex="0"]') as HTMLElement;
      expect(after).toBe(next);
    } finally {
      vi.useRealTimers();
    }
  });

  // W59 (A11Y-4). The APID filter had NO accessible name. The visible "APID Filter:" text is
  // a bare `<span>` sibling, not a `<label for>`, so it was not programmatically associated —
  // measured before the fix: the select's resolved accessible name was empty, and a
  // screen-reader user heard "combo box" with nothing saying what changing it does.
  //
  // It matters more than a usual unnamed control: this select is the ONLY way to narrow the
  // stream, and selecting an APID silently DROPS every packet that does not match. An
  // operator who cannot hear what the control filters is filtering the evidence blind.
  //
  // Non-vacuous by construction: `getByLabelText` can only match if the association
  // resolves, and the span count + text assertions make sure it is THIS control being
  // named rather than some other element in the panel.
  it('names the APID filter from the visible label text', () => {
    vi.useFakeTimers();
    try {
      const random = vi.spyOn(Math, 'random');
      let calls = 0;
      random.mockImplementation(() => {
        calls += 1;
        return calls === 1 ? 0 : 0.5;
      });

      render(<CCSDSPacketInspectorModal state={BASE} onClose={() => undefined} />);
      act(() => { vi.advanceTimersByTime(400); });

      // By accessible name. This is the assertion that was impossible before the fix.
      const select = screen.getByLabelText('APID Filter:') as HTMLSelectElement;
      expect(select.tagName).toBe('SELECT');

      // The label element it resolves through must be the visible one, so the accessible
      // name and the rendered text can never drift apart.
      const labelId = select.getAttribute('aria-labelledby');
      expect(labelId).not.toBeNull();
      const labelEl = document.getElementById(labelId as string);
      expect(labelEl).not.toBeNull();
      expect((labelEl as HTMLElement).textContent).toBe('APID Filter:');

      // Bounded: exactly one combobox on the panel, so the name cannot be accidentally
      // satisfied by an unrelated control.
      expect(document.querySelectorAll('select')).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

// G0/G1 (standards honesty) — the surface must present as an SPP packet
// visualiser, label the payload illustrative and the CRC a trailer (not a
// frame check), state the fixed telemetry/unsegmented constraints as
// constraints, and list what is not represented. These pins read the shared
// constants from ccsdsFrameRules.ts so copy and tests cannot drift apart;
// the string below also spells the constraint out literally so a rewording of
// the constant cannot silently weaken the claim.
describe('G0/G1 the inspector presents honestly as an SPP packet visualiser', () => {
  it('names itself a packet visualiser and states the unsupported scope', () => {
    render(<CCSDSPacketInspectorModal state={BASE} onClose={() => undefined} />);
    const text = (document.body.textContent ?? '').replace(/\s+/g, ' ');

    expect(text).toContain('CCSDS Space Packet Protocol (SPP) packet visualiser');
    expect(text).toContain(UNSUPPORTED_SCOPE_NOTE);
    expect(text).toContain('transfer frames');
    expect(text).toContain('SDLS (355.0)');
    expect(text).toContain('USLP (732.1)');
    expect(text).toContain('segmented packets');
    expect(text).toContain('TC packets');
    // The old frame-inspector presentation is gone.
    expect(text).not.toContain('Telemetry Stream Inspector');
    // G2: the bundled table is telemetry-only, so the screen-wide scope claims
    // still hold here; with a TC-bearing profile table they are derived away
    // (pinned in the g2 suite). The bundled constraint label itself is
    // unchanged, so this screen-contents pin is deliberately spelled out.
    expect(text).toContain('Telemetry packets only (type 0)');
    expect(text).not.toContain('TM/SPP only');
    expect(text).not.toContain('binary framing');
    expect(text).not.toContain('Decoded Packets:');
  });

  it('states the fixed constraints and the illustrative payload next to the bytes', () => {
    const randomSpy = vi.spyOn(Math, 'random');
    let calls = 0;
    randomSpy.mockImplementation(() => {
      calls += 1;
      return calls === 1 ? 0 : 0.5;
    });
    vi.useFakeTimers();
    try {
      render(<CCSDSPacketInspectorModal state={BASE} onClose={() => undefined} />);
      act(() => { vi.advanceTimersByTime(400); });

      // Non-vacuity: a packet rendered, so the detail panel is populated.
      expect(document.querySelectorAll('tbody tr').length).toBeGreaterThan(0);
      const text = (document.body.textContent ?? '').replace(/\s+/g, ' ');

      expect(text).toContain(PACKET_CONSTRAINT_LABEL);
      expect(text).toContain('Telemetry packets only (type 0) · unsegmented only (flags 11)');
      expect(text).toContain('TC packets not represented');
      expect(text).toContain('segmented packets not represented');
      expect(text).toContain(PAYLOAD_ILLUSTRATIVE_NOTE);
      expect(text).toContain('random filler');
      expect(text).toContain('Packet bytes');
      expect(text).toContain('twin state — not decoded from payload bytes');
      expect(text).not.toContain('Frame bytes');
    } finally {
      vi.useRealTimers();
      randomSpy.mockRestore();
    }
  });
});