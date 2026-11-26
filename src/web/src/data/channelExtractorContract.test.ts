/**
 * W59 — the extractor CONTRACT for every channel in `data/channelCatalog.ts`.
 *
 * `channelCatalog.test.ts` pins the three identity-based accessors in depth
 * (that is where the W66/W69 positional bugs lived). This suite covers the
 * other half of the module: the 25 extractors that were otherwise only
 * partially exercised, plus the two lookup helpers.
 *
 * WHY THIS IS THE HIGHEST-VALUE DATA TEST IN THE FOLDER. The catalog's stated
 * contract in `types/channels.ts` is:
 *
 *   "Returns null when the field is not present in this frame (unknown wheel
 *    id, empty cell array, …) — callers must treat null as 'no sample',
 *    never as 0."
 *
 * That is a load-bearing sentence, because every consumer
 * (`ConsoleLayout.tsx:85`, `panelSampling.ts:85` — both via the single
 * resolution point `data/channelResolver.ts` since G1) filters on exactly it:
 *
 *   const v = extract(frame.state);
 *   if (v !== null && Number.isFinite(v)) out.push({ tMs, value: v });
 *
 * So the two ways an extractor can lie are (a) returning `undefined` where the
 * consumer tests `!== null` — `undefined !== null` is TRUE, so an undefined
 * slips into the strip as a real sample and the chart plots NaN; and (b)
 * returning a fabricated `0` where the member is genuinely absent, which draws
 * a confident flat line at zero for a signal that was never telemetered. On a
 * mission-control strip both read as DATA, not as an absence — that is the
 * "honest NO DATA" rule the module header makes a point of, and this suite is
 * where it is actually enforced.
 *
 * The other half is the ID↔VALUE mapping. Every extractor below is asserted
 * against the twin's own seeded nominal values, so renaming a field or
 * re-pointing an extractor at the wrong member is caught here rather than on a
 * console. Note this is deliberately an EXECUTED assertion over the exported
 * map, not a scan of the source text — no plausibility guard is needed,
 * because there is nothing to match: the assertions are on real values.
 *
 * House style: plain assertions, no jest-dom matchers, no DOM, no mocks —
 * this catalog is a pure leaf.
 */
import { describe, expect, it } from 'vitest';
import type { SatelliteState } from '../types/satellite';
import { CHANNEL_CATALOG, CHANNEL_EXTRACTORS, getChannel, isTelemetered } from './channelCatalog';

/** SCAN SELF-TEST: the map under test actually loaded channels. A suite that
 *  imported an empty map would otherwise pass every "all channels" loop by
 *  iterating zero times — the exact vacuous-pass shape three source-scanning
 *  tests in this repo shipped. Asserted BEFORE any loop over it. */
const CATALOG_IDS = CHANNEL_CATALOG.map((c) => c.id);
const EXTRACTOR_IDS = Object.keys(CHANNEL_EXTRACTORS);

/**
 * A frame carrying EVERY member the catalog reads, with values chosen so each
 * one is DISTINCT from every other. Distinctness is the point: a fixture whose
 * members all read 0 (or all read the same number) would let an extractor
 * pointing at the wrong member pass, which is precisely the defect class this
 * catalogue was rewritten to eliminate.
 */
const frame = (): SatelliteState => ({
  timestamp: 1_700_000_000_000,
  missionTimeSeconds: 4242,
  spacecraftModel: {
    id: 'w59-bus',
    name: 'W59 Test Bus',
    category: '16U CubeSat',
    busType: 'Pixxel Firefly Class',
    massKg: 16,
    orbitAltitudeKm: 550,
    inclinationDeg: 28.5,
    primaryMission: 'extractor contract',
    payloadType: 'camera',
    orbitalPeriodMin: 95.2,
  },
  spaceWeather: {
    solarXrayFlux: 'B',
    solarXrayMagnitude: 2.8e-7,
    kpIndex: 4.4,
    solarWindSpeedKmS: 418,
    protonFluxPfu: 0.18,
    isInSaaRegion: false,
    seuRiskLevel: 'NOMINAL',
    atmosphericDensityKgM3: 4.8e-13,
  },
  altitudeKm: 551,
  velocityKmS: 7.66,
  latitudeDeg: 12.9716,
  longitudeDeg: 77.5946,
  inclinationDeg: 28.5,
  inEclipse: false,
  orbitalPeriodMin: 95.2,
  apogeeKm: 554.5,
  perigeeKm: 546.2,
  groundStations: [],
  activeGroundStation: {
    id: 'istrac-blr',
    name: 'ISTRAC Bangalore',
    country: 'IN',
    latitude: 12.9716,
    longitude: 77.5946,
    elevationM: 850,
    frequencyBand: 'S-Band',
    minElevationDeg: 5,
    isInPass: false,
    azimuthDeg: 0,
    elevationDeg: 0,
    slantRangeKm: 600,
    nextPassInSeconds: 0,
    passDurationSeconds: 0,
    maxElevationDeg: 0,
  },
  attitude: {
    rollDeg: 1.1,
    pitchDeg: 2.2,
    yawDeg: 3.3,
    // Distinct per axis: gnc-rate-x must read X, not whichever is first.
    ratesDegS: [4.4, 5.5, 6.6],
    mode: 'NadirPointing',
    targetQuat: [0, 0, 0, 1],
    estimatedQuat: [0.001, -0.001, 0.002, 0.999],
  },
  // Wheels carry their id AND a distinct speed/current, so an extractor that
  // reads the wrong wheel cannot pass.
  reactionWheels: [
    { id: 1, serialNumber: 'RW-1', speedRpm: 111, targetSpeedRpm: 110, currentDrawAmps: 0.11, temperatureC: 21, frictionCoeff: 0.012, health: 98, status: 'nominal', isActive: true },
    { id: 2, serialNumber: 'RW-2', speedRpm: 222, targetSpeedRpm: 220, currentDrawAmps: 0.22, temperatureC: 22, frictionCoeff: 0.011, health: 99, status: 'nominal', isActive: true },
    { id: 3, serialNumber: 'RW-3', speedRpm: 333, targetSpeedRpm: 330, currentDrawAmps: 0.33, temperatureC: 23, frictionCoeff: 0.013, health: 97, status: 'nominal', isActive: true },
    { id: 4, serialNumber: 'RW-4', speedRpm: 444, targetSpeedRpm: 440, currentDrawAmps: 0.44, temperatureC: 24, frictionCoeff: 0.01, health: 100, status: 'nominal', isActive: false },
  ],
  magnetorquers: [
    { axis: 'X', dipoleMomentAm2: 0.15, currentAmps: 0.08, isActive: true },
    { axis: 'Y', dipoleMomentAm2: -0.12, currentAmps: 0.07, isActive: true },
    { axis: 'Z', dipoleMomentAm2: 0.05, currentAmps: 0.03, isActive: true },
  ],
  starTrackers: [
    { id: 1, serialNumber: 'ST-1', locked: true, trackedStars: 18, quaternion: [0, 0, 0, 1], validRate: true, status: 'nominal' },
    { id: 2, serialNumber: 'ST-2', locked: false, trackedStars: 0, quaternion: [0, 0, 0, 1], validRate: false, status: 'nominal' },
  ],
  propulsion: {
    propellantMassKg: 3.45,
    tankPressureBar: 18.2,
    chamberTempC: 21,
    valveState: 'Closed',
    thrustN: 0,
    specificImpulseS: 220,
    status: 'nominal',
  },
  battery: {
    cells: [
      { id: 1, voltageV: 4.12, temperatureC: 11.1, stateOfChargePct: 91.2, currentDrawAmps: 0.93, status: 'nominal' },
      { id: 2, voltageV: 4.11, temperatureC: 22.2, stateOfChargePct: 91, currentDrawAmps: 0.92, status: 'nominal' },
      { id: 3, voltageV: 4.13, temperatureC: 33.3, stateOfChargePct: 91.5, currentDrawAmps: 0.94, status: 'nominal' },
    ],
    totalVoltageV: 16.48,
    busVoltageV: 28.12,
    totalCurrentAmps: 3.72,
    stateOfChargePct: 91.25,
    netPowerWatts: 25.1,
    capacityAh: 20,
    status: 'nominal',
  },
  solarArrays: [
    { panel: 'Port', sunAngleDeg: 14.2, voltageV: 32.4, currentAmps: 7.7, powerWatts: 68, isDeployed: true, temperatureC: 45.2 },
    { panel: 'Starboard', sunAngleDeg: 14.8, voltageV: 32.2, currentAmps: 8.8, powerWatts: 66, isDeployed: true, temperatureC: 44.8 },
  ],
  thermalNodes: [
    { id: 'OBC', name: 'On-Board Computer Core', temperatureC: 101.1, minTempLimitC: -10, maxTempLimitC: 55, heaterActive: false, status: 'nominal' },
    { id: 'BAT', name: 'Battery Module Assembly', temperatureC: 102.2, minTempLimitC: 0, maxTempLimitC: 40, heaterActive: false, status: 'nominal' },
    { id: 'PAYLOAD', name: 'Optical/SAR Payload Assembly', temperatureC: 20.3, minTempLimitC: -20, maxTempLimitC: 35, heaterActive: false, status: 'nominal' },
    { id: 'RW_BOX', name: 'ADCS Reaction Wheel Bay', temperatureC: 104.4, minTempLimitC: -15, maxTempLimitC: 50, heaterActive: false, status: 'nominal' },
  ],
  rf: {
    txPowerDbm: 33,
    rxSignalDbm: -85,
    snrDb: 14,
    bitErrorRate: 0,
    downlinkDataRateKbps: 256,
    uplinkDataRateKbps: 32,
    carrierLock: true,
    frequencyMhz: 2250,
    polarization: 'RHCP',
    dopplerShiftHz: 1000,
  },
  globalHealth: 95,
  activeAlarmsCount: 0,
});

/** id → expected value on `frame()`. Every value is distinct on purpose. */
const EXPECTED: Record<string, number> = {
  'gnc-roll': 1.1,
  'gnc-pitch': 2.2,
  'gnc-yaw': 3.3,
  'gnc-rate-x': 4.4,
  'gnc-rw1-speed': 111,
  'gnc-rw2-speed': 222,
  'gnc-rw3-speed': 333,
  'gnc-rw4-speed': 444,
  'gnc-rw2-current': 0.22,
  'gnc-st1-lock': 1,
  'eps-bus-v': 28.12,
  'eps-soc': 91.25,
  'eps-load-i': 3.72,
  'eps-net-p': 25.1,
  'eps-sa-cur-p': 7.7,
  'eps-sa-cur-s': 8.8,
  'eps-batt-t': 11.1,
  'eps-batt-t2': 22.2,
  'ttc-rx': -85,
  'ttc-snr': 14,
  'ttc-dl-rate': 256,
  'ttc-lock': 1,
  'ttc-doppler': 1000,
  'comms-tx': 33,
  'comms-ul-rate': 32,
  'comms-ber': 0,
  'comms-freq': 2250,
  'flt-alt': 551,
  'flt-vel': 7.66,
  'flt-health': 95,
  'flt-kp': 4.4,
  'sci-bay-temp': 20.3,
};

describe('channelCatalog — SCAN SELF-TESTS (fail if the import shape drifts)', () => {
  it('the catalog and the extractor map are both non-empty', () => {
    // Without this, every `for (const id of EXTRACTOR_IDS)` loop below would
    // iterate zero times and the whole suite would pass vacuously.
    expect(CATALOG_IDS.length, 'scan broken: catalog parsed 0 channels').toBeGreaterThan(0);
    expect(EXTRACTOR_IDS.length, 'scan broken: extractor map parsed 0 entries').toBeGreaterThan(0);
    expect(EXTRACTOR_IDS.length).toBe(Object.keys(EXPECTED).length);
  });
});

describe('channelCatalog — every extractor reads the member its title names', () => {
  for (const [id, expected] of Object.entries(EXPECTED)) {
    it(`${id} → ${expected}`, () => {
      const extract = CHANNEL_EXTRACTORS[id];
      expect(extract, `channel "${id}" has no extractor — add one or drop the expectation`).toBeTypeOf('function');
      const got = extract(frame());
      expect(got, `channel "${id}" read the wrong member`).toBe(expected);
    });
  }

  it('no catalog channel was left out of this table (a new channel must be asserted)', () => {
    const telemetered = CATALOG_IDS.filter((id) => isTelemetered(id));
    expect(telemetered.sort(), 'a telemetered channel has no id→value expectation above').toEqual(
      Object.keys(EXPECTED).sort(),
    );
  });
});

describe('channelCatalog — the absent-member contract is null, never undefined or 0', () => {
  /** A frame stripped of every array member the catalog reads by identity. */
  const bare = (): SatelliteState => {
    const s = frame();
    return {
      ...s,
      reactionWheels: [],
      starTrackers: [],
      solarArrays: [],
      battery: { ...s.battery, cells: [] },
      thermalNodes: [],
    };
  };

  it('every identity-based extractor returns null on a bare frame', () => {
    const identityChannels = [
      'gnc-rw1-speed', 'gnc-rw2-speed', 'gnc-rw3-speed', 'gnc-rw4-speed',
      'gnc-rw2-current', 'gnc-st1-lock', 'eps-sa-cur-p', 'eps-sa-cur-s',
      'eps-batt-t', 'eps-batt-t2', 'sci-bay-temp',
    ];
    for (const id of identityChannels) {
      const got = CHANNEL_EXTRACTORS[id]!(bare());
      // `undefined !== null` is TRUE, so an undefined would pass the consumer's
      // own `v !== null` guard and be plotted as a real sample. Assert the
      // strict contract, not just "falsy".
      expect(got, `${id} must return null on a bare frame, got ${String(got)}`).toBeNull();
    }
  });

  it('no extractor anywhere returns undefined or NaN on the nominal frame', () => {
    for (const id of EXTRACTOR_IDS) {
      const got = CHANNEL_EXTRACTORS[id]!(frame());
      expect(got, `${id} returned undefined — consumers test \`!== null\`, not falsy`).not.toBeUndefined();
      expect(Number.isNaN(got as number), `${id} returned NaN on a well-formed frame`).toBe(false);
    }
  });

  it('scalar extractors survive a bare frame (they do not read arrays)', () => {
    // The mirror: a fix that made EVERY extractor null-on-empty would be just
    // as wrong, blanking eleven healthy signals.
    const s = bare();
    expect(CHANNEL_EXTRACTORS['eps-bus-v']!(s)).toBe(28.12);
    expect(CHANNEL_EXTRACTORS['gnc-roll']!(s)).toBe(1.1);
    expect(CHANNEL_EXTRACTORS['flt-alt']!(s)).toBe(551);
    expect(CHANNEL_EXTRACTORS['ttc-snr']!(s)).toBe(14);
  });

  it('an empty frame yields null, which the consumer filter DROPS (honest NO DATA)', () => {
    // Reproduces the consumer contract exactly, so a change to either side
    // that broke the pairing fails here rather than as an empty chart nobody
    // investigates.
    const samplesFor = (id: string): unknown[] => {
      const extract = CHANNEL_EXTRACTORS[id]!;
      const out: unknown[] = [];
      for (const frameState of [bare(), frame()]) {
        const v = extract(frameState);
        if (v !== null && Number.isFinite(v)) out.push(v);
      }
      return out;
    };
    // A bare frame contributes nothing; the nominal one contributes one point.
    expect(samplesFor('sci-bay-temp')).toEqual([20.3]);
    expect(samplesFor('eps-batt-t')).toEqual([11.1]);
  });
});

describe('channelCatalog — boolean channels are 1/0, never true/false', () => {
  it('gnc-st1-lock reads 1 locked and 0 unlocked', () => {
    const s = frame();
    expect(CHANNEL_EXTRACTORS['gnc-st1-lock']!(s)).toBe(1);
    const unlocked = { ...s, starTrackers: [{ ...s.starTrackers[0]!, locked: false }] };
    expect(CHANNEL_EXTRACTORS['gnc-st1-lock']!(unlocked)).toBe(0);
  });

  it('ttc-lock reads 1 on carrier lock and 0 on loss', () => {
    const s = frame();
    expect(CHANNEL_EXTRACTORS['ttc-lock']!(s)).toBe(1);
    const lost = { ...s, rf: { ...s.rf, carrierLock: false } };
    expect(CHANNEL_EXTRACTORS['ttc-lock']!(lost)).toBe(0);
  });

  it('a missing star tracker is null, NOT 0 (a lost tracker is not an unlocked one)', () => {
    // The distinction an operator reads: 0 means "tracker present and
    // unlocked"; null means "no ST-1 in this frame". Collapsing them would
    // make a missing sensor indistinguishable from a healthy unlocked one.
    const s = frame();
    expect(CHANNEL_EXTRACTORS['gnc-st1-lock']!({ ...s, starTrackers: [] })).toBeNull();
  });
});

describe('channelCatalog — gnc-rate-x reads axis X of the fixed 3-tuple', () => {
  /** Swap the rate tuple while keeping it a 3-tuple (`ratesDegS` is typed as
   *  a fixed `[number, number, number]`, so a plain array literal widens to
   *  `number[]` and stops being assignable to SatelliteState). */
  const withRates = (s: SatelliteState, rates: [number, number, number]): SatelliteState => ({
    ...s,
    attitude: { ...s.attitude, ratesDegS: rates },
  });

  it('position IS this extractor\'s identity (ratesDegS has no per-axis ids)', () => {
    // Unlike every other accessor in the catalog, this one is positional BY
    // DESIGN — `ratesDegS` is a fixed [X, Y, Z] tuple, not an id-keyed array.
    // The frame seeds distinct values per axis so a read of Y or Z is caught.
    const s = frame();
    expect(CHANNEL_EXTRACTORS['gnc-rate-x']!(s)).toBe(4.4);
    expect(CHANNEL_EXTRACTORS['gnc-rate-x']!(withRates(s, [9.9, 8.8, 7.7]))).toBe(9.9);
  });

  it('a NaN axis does NOT fabricate a sample (the consumer drops it as non-finite)', () => {
    // Honest-data note: unlike the `?? null` accessors, this one cannot
    // return null for a missing axis — a JS array read of a missing index is
    // `undefined`. The value is therefore passed through and the CONSUMER's
    // Number.isFinite check is what drops it. Pinned so the two halves of that
    // contract are known to agree rather than assumed to.
    const got = CHANNEL_EXTRACTORS['gnc-rate-x']!(withRates(frame(), [Number.NaN, 0, 0]));
    expect(Number.isFinite(got as number), 'a NaN rate must not survive the finite check').toBe(false);
  });
});

describe('channelCatalog — the two lookup helpers', () => {
  it('getChannel is a strict id lookup and is prototype-safe', () => {
    // `find` is prototype-safe; a plain-object index would answer
    // `getChannel('constructor')` with Object's constructor and plot one
    // channel's numbers under another's label.
    for (const id of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) {
      expect(getChannel(id), `getChannel("${id}") must be undefined`).toBeUndefined();
    }
    expect(getChannel('')).toBeUndefined();
    expect(getChannel('not-a-channel')).toBeUndefined();
  });

  it('getChannel resolves every catalog id to that exact object', () => {
    for (const def of CHANNEL_CATALOG) {
      expect(getChannel(def.id), `getChannel("${def.id}") missed`).toBe(def);
    }
  });

  it('isTelemetered agrees with the extractor map for EVERY catalog id', () => {
    // The two halves of the contract, cross-checked in both directions: a
    // channel claiming to be telemetered with no extractor renders NO DATA
    // forever, and an extractor with no catalog entry is dead code.
    for (const id of CATALOG_IDS) {
      expect(isTelemetered(id), `isTelemetered("${id}") disagrees with the extractor map`).toBe(
        Object.prototype.hasOwnProperty.call(CHANNEL_EXTRACTORS, id),
      );
    }
    // And no extractor is orphaned.
    for (const id of EXTRACTOR_IDS) {
      expect(
        CATALOG_IDS.includes(id),
        `extractor "${id}" has no catalog entry — dead code`,
      ).toBe(true);
    }
  });

  it('the three deliberately-dark science channels are still dark', () => {
    // Documented in the module header: the payload harness is not on the
    // telemetry map yet, which keeps the honest NO DATA path exercised on a
    // real console. If these gain extractors, this goes red on purpose.
    for (const id of ['sci-cam-current', 'sci-data-rate', 'sci-nadir-error']) {
      expect(isTelemetered(id), `${id} is documented as deliberately untelemetered`).toBe(false);
      // ...and the definition still exists, so the strip renders a NO DATA
      // stub rather than being absent from the console entirely.
      expect(getChannel(id), `${id} lost its catalog definition`).toBeDefined();
    }
  });
});