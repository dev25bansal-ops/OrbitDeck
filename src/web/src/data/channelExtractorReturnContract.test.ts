/**
 * DEFECT-2 follow-on: `ChannelExtractor` is declared
 * `(s: SatelliteState) => number | null` and its own docblock says "Returns null
 * when the field is not present in this frame … callers must treat null as
 * 'no sample', never as 0."
 *
 * Measured against hostile states, that contract held for 31 of the 32
 * extractors. `gnc-rate-x` was the outlier: it read
 * `s.attitude.ratesDegS[0]` directly, so a state whose `ratesDegS` was a shorter
 * array (a checkpoint written by an older engine, or a structured-clone of a
 * partially-built frame) returned `undefined` — a value that is neither `number`
 * nor `null`, violating the declared return type.
 *
 * HONEST SCOPE — why this is a contract test and not a bug report: no producer
 * in this repo emits a short `ratesDegS` (the engine seeds and writes a 3-element
 * array), and both consumers gate on `Number.isFinite` before sampling
 * (components/mcc/panelSampling.ts:90, ConsoleLayout.ts:88), so no strip ever
 * plotted the stray value. The defect is a broken DECLARED contract on the one
 * extractor out of 32, not an operator-visible wrong number.
 */
import { describe, it, expect } from 'vitest';
import { CHANNEL_CATALOG, CHANNEL_EXTRACTORS, getChannel, isTelemetered } from './channelCatalog';
import type { SatelliteState } from '../types/satellite';

const CATALOG_IDS = CHANNEL_CATALOG.map((d) => d.id);

/** A state with every collection present but the arrays deliberately hostile. */
function stateWith(over: Partial<SatelliteState>): SatelliteState {
  const base = {
    attitude: { rollDeg: 0, pitchDeg: 0, yawDeg: 0, ratesDegS: [0, 0, 0] },
    battery: { busVoltageV: 0, stateOfChargePct: 0, totalCurrentAmps: 0, netPowerWatts: 0, cells: [] },
    solarArrays: [],
    reactionWheels: [],
    starTrackers: [],
    thermalNodes: [],
    rf: { rxSignalDbm: 0, snrDb: 0, downlinkDataRateKbps: 0, carrierLock: true, dopplerShiftHz: 0, txPowerDbm: 0, uplinkDataRateKbps: 0, bitErrorRate: 0, frequencyMhz: 0 },
    globalHealth: 0,
    altitudeKm: 0,
    velocityKmS: 0,
    spaceWeather: { kpIndex: 0 },
  } as unknown as SatelliteState;
  return { ...base, ...over } as SatelliteState;
}

describe('channel extractor return contract (DEFECT-2)', () => {
  it('the catalog is non-empty, so the loops below are not vacuous', () => {
    // Shape-9 guard: every `for (const id of ...)` in this file iterates a
    // provably non-empty set, or the assertions would hold for any input.
    expect(CATALOG_IDS.length).toBeGreaterThan(0);
    expect(Object.keys(CHANNEL_EXTRACTORS).length).toBeGreaterThan(0);
  });

  it('every extractor returns number or null when the arrays are empty', () => {
    // Each collection is emptied; every PARENT object is still present with the
    // shape its extractors read. (A fixture that also deleted `battery`/`rf`
    // would only prove the extractors throw on a malformed twin, which is not
    // the contract under test.)
    const s = stateWith({});
    const offenders: string[] = [];
    for (const id of Object.keys(CHANNEL_EXTRACTORS)) {
      const v = CHANNEL_EXTRACTORS[id]!(s);
      if (v !== null && typeof v !== 'number') offenders.push(`${id} returned ${String(v)} (${typeof v})`);
    }
    expect(offenders).toEqual([]);
  });

  it('gnc-rate-x returns null, not undefined, when ratesDegS is EMPTY', () => {
    // THE DISCRIMINATING CASE. Pre-fix this read `s.attitude.ratesDegS[0]`
    // unguarded and returned `undefined` for a 0-length array — a value that is
    // neither `number` nor `null`, violating the declared return type.
    //
    // Only the EMPTY array is asserted null. A 1-element array genuinely HAS
    // axis 0 present, so returning its value is correct — and asserting null
    // there would be the falsy-vs-absent error this repo has already paid for
    // twice (a `windowS=0` lap and an `altitudeKm=0`). The guard is a length
    // check for exactly that reason.
    const s = stateWith({ attitude: { rollDeg: 0, pitchDeg: 0, yawDeg: 0, ratesDegS: [] } as never });
    expect(CHANNEL_EXTRACTORS['gnc-rate-x']!(s)).toBeNull();

    // A sparse array or an array whose first slot is undefined also resolves to null.
    const sparse = stateWith({ attitude: { rollDeg: 0, pitchDeg: 0, yawDeg: 0, ratesDegS: new Array(3) } as never });
    expect(CHANNEL_EXTRACTORS['gnc-rate-x']!(sparse)).toBeNull();

    const und = stateWith({ attitude: { rollDeg: 0, pitchDeg: 0, yawDeg: 0, ratesDegS: [undefined] } as never });
    expect(CHANNEL_EXTRACTORS['gnc-rate-x']!(und)).toBeNull();

    // A 1-element array: present, and its real value is returned.
    const one = stateWith({ attitude: { rollDeg: 0, pitchDeg: 0, yawDeg: 0, ratesDegS: [0] } as never });
    expect(CHANNEL_EXTRACTORS['gnc-rate-x']!(one)).toBe(0);

    // …and a real zero on axis 0 of a full array is a VALUE, not an absence.
    const zero = stateWith({ attitude: { rollDeg: 0, pitchDeg: 0, yawDeg: 0, ratesDegS: [0, 0, 0] } as never });
    expect(CHANNEL_EXTRACTORS['gnc-rate-x']!(zero)).toBe(0);
  });

  it('every extractor returns null, never undefined, when scalar/subsystem fields are absent', () => {
    // Contract: when telemetry fields are missing or undefined, extractors
    // must return null (honest NO DATA), never undefined.
    const bareHostile = {
      attitude: {},
      battery: {},
      solarArrays: [],
      reactionWheels: [],
      starTrackers: [],
      thermalNodes: [],
      rf: {},
      spaceWeather: {},
    } as unknown as SatelliteState;

    for (const id of Object.keys(CHANNEL_EXTRACTORS)) {
      const v = CHANNEL_EXTRACTORS[id]!(bareHostile);
      expect(v, `${id} returned ${String(v)} on bare frame — contract is null`).toBeNull();
    }
  });

  it('falsy-vs-absent: every extractor preserves genuine 0 values and never coerces 0 to null', () => {
    // 0 is a valid physical value for coordinates, attitudes, frequencies, rates,
    // voltages, and temperatures. Extractors must not use `v || null` or conflate 0 with absent.
    const zeroState = {
      attitude: { rollDeg: 0, pitchDeg: 0, yawDeg: 0, ratesDegS: [0, 0, 0] },
      battery: {
        busVoltageV: 0,
        stateOfChargePct: 0,
        totalCurrentAmps: 0,
        netPowerWatts: 0,
        cells: [
          { id: 1, voltageV: 0, temperatureC: 0, stateOfChargePct: 0, currentDrawAmps: 0, status: 'nominal' },
          { id: 2, voltageV: 0, temperatureC: 0, stateOfChargePct: 0, currentDrawAmps: 0, status: 'nominal' },
        ],
      },
      solarArrays: [
        { panel: 'Port', sunAngleDeg: 0, voltageV: 0, currentAmps: 0, powerWatts: 0, isDeployed: true, temperatureC: 0 },
        { panel: 'Starboard', sunAngleDeg: 0, voltageV: 0, currentAmps: 0, powerWatts: 0, isDeployed: true, temperatureC: 0 },
      ],
      reactionWheels: [
        { id: 1, serialNumber: 'RW-1', speedRpm: 0, targetSpeedRpm: 0, currentDrawAmps: 0, temperatureC: 0, frictionCoeff: 0, health: 0, status: 'nominal', isActive: true },
        { id: 2, serialNumber: 'RW-2', speedRpm: 0, targetSpeedRpm: 0, currentDrawAmps: 0, temperatureC: 0, frictionCoeff: 0, health: 0, status: 'nominal', isActive: true },
        { id: 3, serialNumber: 'RW-3', speedRpm: 0, targetSpeedRpm: 0, currentDrawAmps: 0, temperatureC: 0, frictionCoeff: 0, health: 0, status: 'nominal', isActive: true },
        { id: 4, serialNumber: 'RW-4', speedRpm: 0, targetSpeedRpm: 0, currentDrawAmps: 0, temperatureC: 0, frictionCoeff: 0, health: 0, status: 'nominal', isActive: false },
      ],
      starTrackers: [
        { id: 1, serialNumber: 'ST-1', locked: false, trackedStars: 0, quaternion: [0, 0, 0, 1], validRate: false, status: 'nominal' },
      ],
      thermalNodes: [
        { id: 'PAYLOAD', name: 'Payload', temperatureC: 0, minTempLimitC: 0, maxTempLimitC: 0, heaterActive: false, status: 'nominal' },
      ],
      rf: {
        txPowerDbm: 0,
        rxSignalDbm: 0,
        snrDb: 0,
        bitErrorRate: 0,
        downlinkDataRateKbps: 0,
        uplinkDataRateKbps: 0,
        carrierLock: false,
        frequencyMhz: 0,
        dopplerShiftHz: 0,
      },
      globalHealth: 0,
      altitudeKm: 0,
      velocityKmS: 0,
      spaceWeather: { kpIndex: 0 },
    } as unknown as SatelliteState;

    for (const id of Object.keys(CHANNEL_EXTRACTORS)) {
      const v = CHANNEL_EXTRACTORS[id]!(zeroState);
      expect(v, `channel ${id} coerced valid 0 to ${String(v)}`).toBe(0);
    }
  });

  it('boolean telemetry: gnc-st1-lock and ttc-lock return null (never 0) when locked field is absent/undefined', () => {
    // When lock telemetry is missing, returning 0 falsely indicates "unlocked" (an active alarm state).
    // An absent lock state must resolve to null (honest NO DATA).
    const stUndef = stateWith({
      starTrackers: [{ id: 1, serialNumber: 'ST-1', locked: undefined as never } as never],
    });
    expect(CHANNEL_EXTRACTORS['gnc-st1-lock']!(stUndef)).toBeNull();

    const rfUndef = stateWith({
      rf: { rxSignalDbm: 0, snrDb: 0, downlinkDataRateKbps: 0, carrierLock: undefined as never, dopplerShiftHz: 0, txPowerDbm: 0, uplinkDataRateKbps: 0, bitErrorRate: 0, frequencyMhz: 0 } as never,
    });
    expect(CHANNEL_EXTRACTORS['ttc-lock']!(rfUndef)).toBeNull();
  });

  it('gnc-rate-x still reads the real value when the array is populated', () => {
    // Anti-vacuity: the case above must not be satisfiable by always returning
    // null. A populated array must yield the actual rate.
    const s = stateWith({ attitude: { rollDeg: 0, pitchDeg: 0, yawDeg: 0, ratesDegS: [0.25, -0.5, 1.5] } as never });
    expect(CHANNEL_EXTRACTORS['gnc-rate-x']!(s)).toBe(0.25);
  });

  it('a non-finite value is passed through, not silently coerced to null', () => {
    // HONEST: the contract is `number | null`, and NaN IS a number. The
    // consumers own the `Number.isFinite` filter (both do it); an extractor that
    // swallowed NaN would hide a genuine engine defect from that filter. This
    // test pins that the filter is NOT duplicated in the extractor, so the
    // defect stays visible where it can be diagnosed.
    const s = stateWith({ altitudeKm: NaN, velocityKmS: NaN, globalHealth: NaN });
    expect(Number.isNaN(CHANNEL_EXTRACTORS['flt-alt']!(s))).toBe(true);
    expect(Number.isNaN(CHANNEL_EXTRACTORS['flt-vel']!(s))).toBe(true);
    expect(Number.isNaN(CHANNEL_EXTRACTORS['flt-health']!(s))).toBe(true);
  });

  it('every catalog id is either telemetered or a declared NO-DATA channel', () => {
    // Pins the deliberate split the module docblock states: three SCIENCE
    // channels have no extractor on purpose (payload harness not on the
    // telemetry map), so the honest NO DATA path stays exercised in the UI.
    const untelemetered = CATALOG_IDS.filter((id) => !isTelemetered(id));
    expect(untelemetered.sort()).toEqual(['sci-cam-current', 'sci-data-rate', 'sci-nadir-error']);
    // And no extractor exists for a channel that is not in the catalog — an
    // orphan extractor would be dead code that a strip could never reach.
    const orphans = Object.keys(CHANNEL_EXTRACTORS).filter((id) => !CATALOG_IDS.includes(id));
    expect(orphans).toEqual([]);
  });

  it('isTelemetered rejects inherited Object keys', () => {
    // `hasOwnProperty` is used precisely so a prototype key cannot be mistaken
    // for a real channel. A plain `id in CHANNEL_EXTRACTORS` would say true.
    for (const key of ['toString', 'constructor', 'hasOwnProperty', '__proto__']) {
      expect(isTelemetered(key), `${key} must not read as a channel`).toBe(false);
      expect(getChannel(key)).toBeUndefined();
    }
  });
});