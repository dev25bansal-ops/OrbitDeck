/**
 * M3 (Wave 54 · 2026-09-24): panelSampling suite — makes the D-39 bug class
 * unit-testable.
 *
 * D-39 shipped windowed strips with a hardcoded empty `samples` array (NO
 * DATA forever). The fix lived inside panelRegistry's lazy `load()`
 * factories, where no import path could test it (audit finding 1.12) — a
 * regression there would silently re-open the bug. The derivation now lives
 * in panelSampling.ts; this suite pins:
 *
 *   1. every exported sampler returns non-NO-DATA values for a HEALTHY twin
 *      snapshot (live wall track + pass LUT, per-channel sweep samples, the
 *      position channel bank);
 *   2. the map-tile (wall) sampler consumes the SAME inputs the registry
 *      feeds it: rendering the real registry factories (heavy components +
 *      twin hooks mocked, panelSampling NOT mocked) shows the store slice
 *      flows unmodified into the pure samplers, and the windowed wall
 *      derives exactly what the docked tile's deriveTrackSamples produces;
 *   3. a frozen/absent source yields the documented no-data state ([] →
 *      StripChart '----' / AWAITING TRACK), and a non-finite source returns
 *      that state instead of hanging (a sampler that loops forever would
 *      time this suite out).
 *
 * House gate policy (mirrors ConsoleLayout.test.tsx): plain assertions, no
 * jest-dom matchers.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { SatelliteState } from '../../types/satellite';
import type { TelemetrySnapshot } from '../../types/replay';
import { deriveTrackSamples } from '../../utils/mccTrack';
import { computePasses } from '../../utils/passLut';
import { GROUND_STATIONS } from '../../data/groundStations';
import { groundTrackLatitudeDeg } from '../../utils/groundTrack';
import { CHANNEL_CATALOG, getChannel, isTelemetered } from '../../data/channelCatalog';
import {
  buildPanelChannels,
  deriveProfileOnlyChannelIds,
  sampleWallPasses,
  sampleWallTrackSamples,
  samplesForChannel,
} from './panelSampling';
import {
  PANEL_REGISTRY,
  getPanelComponent,
  setActiveConsolePosition,
} from './panelRegistry';
import { parseTelemetryCsv } from '../../data/telemetryRecording';
import { clearRecording, loadRecording } from '../../state/recordingStore';
import { compileSpacecraftProfile } from '../../data/spacecraftProfile';
import { setActiveProfile } from '../../data/channelResolver';
import { TREND_CHANNEL_IDS } from '../../state/trendRecorder';

/** Full twin frame — every subsystem the catalog extractors read, seeded with
 *  physicsEngine nominal values (only the fields the samplers read are
 *  load-bearing; the rest are honest shape). */
const makeHealthyState = (over: Partial<SatelliteState> = {}): SatelliteState => ({
  timestamp: 1_700_000_000_000,
  missionTimeSeconds: 1_234.5,
  spacecraftModel: {
    id: 'm3-test-bus',
    name: 'M3 Test Bus',
    category: '16U CubeSat',
    busType: 'Pixxel Firefly Class',
    massKg: 16,
    orbitAltitudeKm: 550,
    inclinationDeg: 28.5,
    primaryMission: 'panelSampling test',
    payloadType: 'camera',
    orbitalPeriodMin: 95.2,
  },
  spaceWeather: {
    solarXrayFlux: 'B',
    solarXrayMagnitude: 2.8e-7,
    kpIndex: 1.2,
    solarWindSpeedKmS: 418,
    protonFluxPfu: 0.18,
    isInSaaRegion: false,
    seuRiskLevel: 'NOMINAL',
    atmosphericDensityKgM3: 4.8e-13,
  },
  altitudeKm: 550,
  velocityKmS: 7.61,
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
    rollDeg: 0.08,
    pitchDeg: -0.04,
    yawDeg: 0.15,
    ratesDegS: [0.002, -0.001, 0.003],
    mode: 'NadirPointing',
    targetQuat: [0, 0, 0, 1],
    estimatedQuat: [0.001, -0.001, 0.002, 0.999],
  },
  reactionWheels: [
    { id: 1, serialNumber: 'RW-1', speedRpm: 2450, targetSpeedRpm: 2400, currentDrawAmps: 0.42, temperatureC: 23.5, frictionCoeff: 0.012, health: 98, status: 'nominal', isActive: true },
    { id: 2, serialNumber: 'RW-2', speedRpm: 1820, targetSpeedRpm: 1800, currentDrawAmps: 0.38, temperatureC: 24.1, frictionCoeff: 0.011, health: 99, status: 'nominal', isActive: true },
    { id: 3, serialNumber: 'RW-3', speedRpm: 2100, targetSpeedRpm: 2150, currentDrawAmps: 0.4, temperatureC: 22.8, frictionCoeff: 0.013, health: 97, status: 'nominal', isActive: true },
    { id: 4, serialNumber: 'RW-4', speedRpm: 0, targetSpeedRpm: 0, currentDrawAmps: 0.02, temperatureC: 19.5, frictionCoeff: 0.01, health: 100, status: 'nominal', isActive: false },
  ],
  magnetorquers: [
    { axis: 'X', dipoleMomentAm2: 0.15, currentAmps: 0.08, isActive: true },
    { axis: 'Y', dipoleMomentAm2: -0.12, currentAmps: 0.07, isActive: true },
    { axis: 'Z', dipoleMomentAm2: 0.05, currentAmps: 0.03, isActive: true },
  ],
  starTrackers: [
    { id: 1, serialNumber: 'ST-1', locked: true, trackedStars: 18, quaternion: [0, 0, 0, 1], validRate: true, status: 'nominal' },
    { id: 2, serialNumber: 'ST-2', locked: true, trackedStars: 14, quaternion: [0, 0, 0, 1], validRate: true, status: 'nominal' },
  ],
  propulsion: {
    propellantMassKg: 3.45,
    tankPressureBar: 18.2,
    chamberTempC: 21.0,
    valveState: 'Closed',
    thrustN: 0.0,
    specificImpulseS: 220,
    status: 'nominal',
  },
  battery: {
    cells: [
      { id: 1, voltageV: 4.12, temperatureC: 21.4, stateOfChargePct: 91.2, currentDrawAmps: 0.93, status: 'nominal' },
      { id: 2, voltageV: 4.11, temperatureC: 21.8, stateOfChargePct: 91.0, currentDrawAmps: 0.92, status: 'nominal' },
      { id: 3, voltageV: 4.13, temperatureC: 21.2, stateOfChargePct: 91.5, currentDrawAmps: 0.94, status: 'nominal' },
      { id: 4, voltageV: 4.12, temperatureC: 22.0, stateOfChargePct: 91.3, currentDrawAmps: 0.93, status: 'nominal' },
    ],
    totalVoltageV: 16.48,
    busVoltageV: 28.12,
    totalCurrentAmps: 3.72,
    stateOfChargePct: 91.25,
    netPowerWatts: 25.1,
    capacityAh: 20.0,
    status: 'nominal',
  },
  solarArrays: [
    { panel: 'Port', sunAngleDeg: 12, voltageV: 30.1, currentAmps: 2.1, powerWatts: 63, isDeployed: true, temperatureC: 28 },
    { panel: 'Starboard', sunAngleDeg: 12, voltageV: 30.1, currentAmps: 2.2, powerWatts: 66, isDeployed: true, temperatureC: 28 },
  ],
  thermalNodes: [
    { id: 'OBC', name: 'OBC', temperatureC: 21.0, minTempLimitC: -10, maxTempLimitC: 45, heaterActive: false, status: 'nominal' },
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
  ...over,
});

/** One 1 Hz presentation-history frame. */
const makeFrame = (i: number, state: SatelliteState = makeHealthyState()): TelemetrySnapshot => {
  const ts = state.timestamp + i * 1000;
  return {
    timeSec: i,
    timestamp: new Date(ts).toISOString(),
    state: { ...state, timestamp: ts },
    isAlarmActive: false,
  };
};

const makeHistory = (n: number, state: SatelliteState = makeHealthyState()): TelemetrySnapshot[] =>
  Array.from({ length: n }, (_, i) => makeFrame(i, state));

/** State whose subsatellite point at m = 0 sits exactly over ISTRAC-BLR
 *  (same proven trick as mccTrack.test's "now sample" case), so the pass LUT
 *  is guaranteed a visibility window in the health test. */
const overflightState = (over: Partial<SatelliteState> = {}): SatelliteState => {
  const inclinationDeg = 28.5;
  const orbitalPeriodMin = 95.2;
  const missionTimeSeconds = 1_234.5;
  return makeHealthyState({
    latitudeDeg: groundTrackLatitudeDeg(missionTimeSeconds, inclinationDeg, orbitalPeriodMin),
    longitudeDeg: 77.5946,
    missionTimeSeconds,
    inclinationDeg,
    orbitalPeriodMin,
    ...over,
  });
};

// ── registry mocks: heavy components + twin hooks only ──────────────────────
// panelSampling itself is NEVER mocked: the rendered-factory tests below must
// prove the real pure samplers receive exactly the inputs the registry wires.

type WallProps = {
  trackSamples?: unknown[];
  scLat?: number;
  scLon?: number;
  altitudeKm?: number;
  compact?: boolean;
};
type StripProps = { subsystem?: string; channels?: unknown[] };
interface SnapShape {
  state: SatelliteState;
  history: TelemetrySnapshot[];
}

const h = vi.hoisted(() => ({
  snap: { state: undefined as unknown as SatelliteState, history: [] as TelemetrySnapshot[] },
  wallProps: undefined as WallProps | undefined,
  passes: undefined as unknown[] | undefined,
  stripProps: undefined as StripProps | undefined,
}));

vi.mock('../../state/twinStoreHooks', () => ({
  // Mirrors ConsoleLayout.test.tsx's mock: apply the selector to our snapshot.
  useTwinSlice: (getSlice: (snap: SnapShape) => unknown): unknown => getSlice(h.snap),
  useTwinState: (): SatelliteState => h.snap.state,
  useTwinAlarms: (): [] => [],
}));

vi.mock('./GroundTrackWall', () => ({
  GroundTrackWall: (props: WallProps): null => {
    h.wallProps = props;
    return null;
  },
}));

vi.mock('./PassLutTable', () => ({
  PassLutTable: (props: { passes?: unknown[] }): null => {
    h.passes = props.passes;
    return null;
  },
}));

vi.mock('./StackedStripPanel', () => ({
  StackedStripPanel: (props: StripProps): null => {
    h.stripProps = props;
    return null;
  },
}));

afterEach(() => {
  cleanup();
  h.wallProps = undefined;
  h.passes = undefined;
  h.stripProps = undefined;
  setActiveConsolePosition('FLIGHT');
  // G3: a recording is a global source; a case that loads one must never leak
  // into the next (the shipped suites reset it in their own afterEach).
  clearRecording();
  // The provenance cases activate a compiled profile in the channelResolver
  // singleton; every other case pins bundled-catalog behaviour.
  setActiveProfile(null);
});

// ── 1. healthy snapshot → every sampler returns live (non-NO-DATA) data ─────

describe('panelSampling — healthy snapshot yields non-NO-DATA values', () => {
  it('sampleWallTrackSamples: 46-sample finite track for a healthy twin state', () => {
    const track = sampleWallTrackSamples(makeHealthyState());
    expect(track).toHaveLength(46);
    for (const x of track) {
      expect(Number.isFinite(x.tMs)).toBe(true);
      expect(Number.isFinite(x.latDeg)).toBe(true);
      expect(Number.isFinite(x.lonDeg)).toBe(true);
    }
  });

  it('sampleWallPasses: at least one real pass row over ISTRAC-BLR on an overflight', () => {
    const state = overflightState();
    const passes = sampleWallPasses(sampleWallTrackSamples(state), state.altitudeKm);
    expect(passes.length).toBeGreaterThanOrEqual(1);
    expect(passes.some((p) => p.stationId === 'istrac-blr')).toBe(true);
    for (const p of passes) {
      expect(p.losMs).toBeGreaterThanOrEqual(p.aosMs);
      expect(p.durationS).toBeGreaterThanOrEqual(0);
    }
  });

  it('samplesForChannel: every telemetered catalog channel draws a sample per frame', () => {
    const history = makeHistory(3);
    for (const def of CHANNEL_CATALOG) {
      if (!isTelemetered(def.id)) continue;
      const samples = samplesForChannel(def, history);
      expect(samples, `channel ${def.id}`).toHaveLength(history.length);
      for (let i = 0; i < samples.length; i += 1) {
        expect(samples[i]!.tMs).toBe(history[i]!.state.timestamp);
        expect(Number.isFinite(samples[i]!.value)).toBe(true);
      }
    }
  });

  it('buildPanelChannels: FLIGHT bank resolves in roster order, all live', () => {
    const history = makeHistory(3);
    const channels = buildPanelChannels('FLIGHT', history);
    expect(channels.map((c) => c.id)).toEqual(['flt-health', 'flt-alt', 'flt-vel', 'flt-kp']);
    for (const ch of channels) {
      expect(ch.samples.length).toBeGreaterThan(0);
      expect(ch.range).toBeTruthy();
    }
  });

  it('buildPanelChannels: SCIENCE keeps telemetered live + untelemetered present-but-empty', () => {
    const channels = buildPanelChannels('SCIENCE', makeHistory(2));
    expect(channels.map((c) => c.id)).toEqual([
      'sci-bay-temp',
      'sci-cam-current',
      'sci-data-rate',
      'sci-nadir-error',
    ]);
    const bay = channels.find((c) => c.id === 'sci-bay-temp');
    expect(bay!.samples).toHaveLength(2); // telemetered → live
    for (const id of ['sci-cam-current', 'sci-data-rate', 'sci-nadir-error']) {
      const ch = channels.find((c) => c.id === id);
      expect(ch).toBeDefined(); // present: StripChart renders the '----' face
      expect(ch!.samples).toEqual([]); // honest NO DATA, never fabricated
    }
  });

  it('buildPanelChannels: bundled catalog carries NO provenance key (no-key-when-absent)', () => {
    // types/channels invariant (g1SpacecraftProfile.test.ts:366): every
    // shipped bundled def omits provenance, and the conditional spread in
    // buildPanelChannels must not materialise the key — otherwise the
    // StripChannel gains a present-but-undefined key the equivalence pin
    // and the DOM badge rule both read as "declared".
    const channels = buildPanelChannels('FLIGHT', makeHistory(2));
    expect(channels).toHaveLength(4);
    for (const ch of channels) {
      expect(Object.prototype.hasOwnProperty.call(ch, 'provenance'), `bundled ${ch.id}`).toBe(false);
      expect(ch.provenance).toBeUndefined();
    }
  });

  it('buildPanelChannels: a profile-declared provenance threads onto the StripChannel', () => {
    // flt-alt is FLIGHT-curated; the profile re-declares it with
    // provenance 'estimated' (extractor unchanged — metadata never routes).
    // buildPanelChannels resolves through the active profile's catalog, so
    // the declared value must land on the built channel.
    const result = compileSpacecraftProfile({
      schemaVersion: 1,
      id: 'provenance-probe',
      name: 'Provenance probe',
      channels: [
        { id: 'flt-alt', title: 'ALT ESTIMATE', unit: 'km', range: { min: 0, max: 1000 }, extractor: 'flt-alt', provenance: 'estimated' },
      ],
    });
    expect(result.problems).toEqual([]);
    if (!result.profile) throw new Error('provenance-probe fixture rejected');
    setActiveProfile(result.profile);
    const channels = buildPanelChannels('FLIGHT', makeHistory(2));
    const alt = channels.find((c) => c.id === 'flt-alt');
    expect(alt).toBeDefined();
    expect(alt!.title).toBe('ALT ESTIMATE');
    expect(alt!.provenance).toBe('estimated');
    expect(Object.prototype.hasOwnProperty.call(alt, 'provenance')).toBe(true);
  });
});

// ── 2. the map-tile sampler consumes the same inputs the registry feeds it ──

describe('panelSampling — map-tile (wall) sampler input wiring', () => {
  it('derives exactly what the docked tile primitive derives for the same state', () => {
    // No TLE: the model path the docked ConsoleLayout MapTile also takes.
    const model = makeHealthyState();
    expect(sampleWallTrackSamples(model)).toEqual(deriveTrackSamples(model));
    // With a real public ISS TLE: the SGP4 path must agree too.
    const tle: SatelliteState = makeHealthyState({
      timestamp: 1_221_912_000_000, // 2008-09-20T12:00:00Z, near the TLE epoch
      spacecraftModel: {
        ...makeHealthyState().spacecraftModel,
        id: 'tle-test',
        tleLine1: '1 25544U 98067A   08264.51782528 -.00002182  00000-0 -11606-4 0  2927',
        tleLine2: '2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.4981554441302',
      },
    });
    const sgp4 = sampleWallTrackSamples(tle);
    expect(sgp4).toEqual(deriveTrackSamples(tle));
    expect(sgp4.length).toBeGreaterThanOrEqual(10);
  });

  it('renders the registry wall factory: the twin state slice feeds the sampler unmodified', async () => {
    const state = overflightState();
    h.snap = { state, history: [] };
    const { default: LiveGroundWall } = await PANEL_REGISTRY['ground-wall']!.load();
    render(React.createElement(LiveGroundWall));
    // Registry markup still present (its own container, not a mocked child).
    expect(screen.getByTestId('wm-ground-wall')).toBeTruthy();
    // The hook slice `(s) => s.state` is handed to the pure sampler as-is;
    // the docked tile's own derive output for the SAME state object.
    const expected = sampleWallTrackSamples(state);
    expect(h.wallProps?.trackSamples).toEqual(expected);
    expect(h.wallProps?.scLat).toBe(state.latitudeDeg);
    expect(h.wallProps?.scLon).toBe(state.longitudeDeg);
    expect(h.wallProps?.altitudeKm).toBe(state.altitudeKm);
    expect(h.wallProps?.compact).toBe(true);
    // Pass LUT built from the SAME track + the raw altitude. `sampleWallPasses`
    // owns the single fallback (`?? WALL_DEFAULT_ALTITUDE_KM`), so `undefined`
    // is the only thing that reaches it as a fallback request.
    expect(h.passes).toEqual(sampleWallPasses(expected, state.altitudeKm));
  });

  it('renders the registry wall factory: a NaN altitude reaches the wall RAW, not promoted to 550 km', async () => {
    // F1 DRIFT (this file's sibling site): `panelRegistry.ts:191` still evaluated
    // `state.altitudeKm || 550` when the F1 sweep corrected ConsoleLayout:349,
    // VideoWall:65 and MissionTimeline:349. NaN is falsy, so a frame whose
    // integration FAILED was published to GroundTrackWall as a confident 550 km
    // orbit — the wall then drew a footprint radius and an "ALT 550 KM" header
    // for a reading that does not exist. Same defect class, same surface class
    // (this is the FLOATING window version of the docked map tile).
    //
    // Sensitivity: this asserts the prop the SHIPPED registry factory passes.
    // Reinstating `|| 550` makes it RED immediately (the prop becomes 550, not
    // NaN) — no reliance on the mocked child, no re-derivation of the defect.
    const state = overflightState({ altitudeKm: Number.NaN });
    h.snap = { state, history: [] };
    const { default: LiveGroundWall } = await PANEL_REGISTRY['ground-wall']!.load();
    render(React.createElement(LiveGroundWall));
    expect(screen.getByTestId('wm-ground-wall')).toBeTruthy();
    expect(
      h.wallProps?.altitudeKm,
      'F1 drift: the registry ground-wall factory promoted a falsy altitude to the 550 km default. A NaN must reach GroundTrackWall raw so its own `Number.isFinite && > 0` guard states the nominal orbit.',
    ).toBe(Number.NaN);
    // And the pass LUT must not be computed from a substituted orbit either:
    // the twin whose altitude failed carries no usable track, so the honest
    // answer is an empty sky.
    expect(
      h.passes,
      'a NaN altitude must not fabricate passes at the default orbit',
    ).toEqual([]);
    // Counterfactual sentinel — the passes the `|| 550` form WOULD have invented
    // from the same track if the altitude had been substituted before the solve.
    // Computed from the 550 km twin because the NaN twin's track is empty by
    // construction; this is the number the defect produced, and it is > 0, so the
    // empty assertion above is discriminating rather than vacuous.
    expect(
      computePasses(
        sampleWallTrackSamples({ ...state, altitudeKm: 550 }),
        GROUND_STATIONS,
        { altitudeKm: 550 },
      ).length,
      'sentinel: if the default orbit yields no passes here, the empty-LUT assertion proves nothing',
    ).toBeGreaterThan(0);
  });

  it('sampleWallPasses: a NaN altitude is NOT promoted to the 550 km default', () => {
    // The pure-sampler half of the same defect. `NaN || 550` is 550; the
    // shipped `NaN ?? 550` is NaN, which `computePasses` maps through its own
    // `?? DEFAULT_LEO_ALTITUDE_KM`? No — `NaN ?? x` is `NaN` (?? tests
    // null/undefined only), so a NaN altitude yields NO passes: an empty sky
    // rather than a fabricated one. Both the `undefined` fallback (real) and the
    // `NaN` non-measurement (fabrication) are pinned so neither can regress into
    // the other.
    const track = sampleWallTrackSamples(overflightState());
    expect(track.length, 'scan broken: the track sampler produced no samples').toBeGreaterThan(0);
    expect(
      sampleWallPasses(track, 550).length,
      'scan broken: the 550 km orbit yields no passes, so NaN cannot discriminate',
    ).toBeGreaterThan(0);
    expect(
      sampleWallPasses(track, Number.NaN).length,
      'F1 drift: a NaN altitude must not be promoted to the 550 km default. `??` names the fallback for ABSENT only; NaN is a non-measurement and must pass through to yield no passes.',
    ).toBe(0);
  });

  it('renders the registry strips factory: position + 1 Hz history feed buildPanelChannels', async () => {
    setActiveConsolePosition('EPS');
    const history = makeHistory(3);
    h.snap = { state: history[history.length - 1]!.state, history };
    const { default: LiveStrips } = await PANEL_REGISTRY['telemetry-strips']!.load();
    render(React.createElement(LiveStrips));
    expect(h.stripProps?.subsystem).toBe('EPS');
    expect(h.stripProps?.channels).toEqual(buildPanelChannels('EPS', history));
  });
});

// ── 3. frozen / absent source → documented no-data state, never a hang ──────

describe('panelSampling — frozen or absent sources yield documented no-data', () => {
  it('samplesForChannel: empty history → [] (the D-39 NO DATA face), no hang', () => {
    const def = getChannel('eps-bus-v')!;
    expect(samplesForChannel(def, [])).toEqual([]);
  });

  it('samplesForChannel: untelemetered ids → [] even with healthy frames', () => {
    const def = getChannel('sci-cam-current')!; // in catalog, NO extractor
    expect(isTelemetered(def.id)).toBe(false);
    expect(samplesForChannel(def, makeHistory(3))).toEqual([]);
  });

  it('samplesForChannel: null / non-finite frames are skipped, never fabricated', () => {
    const history = makeHistory(2);
    // Frame 2 loses the Port array and poisons SNR: those channels must
    // draw ONE sample (frame 1), not a fake or zero.
    history[1] = makeFrame(1, {
      ...makeHealthyState(),
      solarArrays: [],
      rf: { ...makeHealthyState().rf, snrDb: Number.NaN },
    });
    const port = samplesForChannel(getChannel('eps-sa-cur-p')!, history);
    expect(port).toHaveLength(1);
    expect(port[0]!.tMs).toBe(history[0]!.state.timestamp);
    expect(port[0]!.value).toBe(2.1);
    const snr = samplesForChannel(getChannel('ttc-snr')!, history);
    expect(snr).toHaveLength(1);
    expect(snr[0]!.value).toBe(14);
    // A wheel the frame does not carry → [] (was D-39's crash-worthy spot).
    const noWheelHistory = [makeFrame(0, { ...makeHealthyState(), reactionWheels: [] })];
    expect(samplesForChannel(getChannel('gnc-rw2-current')!, noWheelHistory)).toEqual([]);
  });

  it('buildPanelChannels: empty history keeps every FLIGHT channel present with samples: []', () => {
    const channels = buildPanelChannels('FLIGHT', []);
    expect(channels.map((c) => c.id)).toEqual(['flt-health', 'flt-alt', 'flt-vel', 'flt-kp']);
    for (const ch of channels) expect(ch.samples).toEqual([]);
  });

  it('buildPanelChannels: unknown position falls back to FLIGHT (m9 contract)', () => {
    const history = makeHistory(2);
    expect(buildPanelChannels('NOT-A-CONSOLE', history)).toEqual(buildPanelChannels('FLIGHT', history));
  });

  it('sampleWallPasses: empty or non-finite track → [] without hanging', () => {
    expect(sampleWallPasses([], 550)).toEqual([]);
    expect(sampleWallPasses([{ tMs: Number.NaN, latDeg: Number.NaN, lonDeg: Number.NaN }], 550)).toEqual([]);
    // A non-finite twin state (a COLD twin whose model fields are not populated
    // yet) used to yield a FULL 46-sample track in which EVERY point was NaN:
    // the circular-orbit model divides by orbitalPeriodMin and takes
    // Math.asin of a product, so inclinationDeg: NaN propagated the whole way
    // through. passLut's isValidSample then silently dropped every sample, so
    // the pass planner reported "no passes" — an EMPTY SKY that read as a
    // healthy one, with nothing on screen to say the data was unusable.
    //
    // W59: the sampler's contract is now to hand the wall NO unusable samples
    // rather than a full-length NaN track, so the sampler's own output is the
    // signal. Both halves are asserted: the track is empty, and the LUT that
    // consumes it is empty.
    const poisoned = makeHealthyState({
      timestamp: Number.NaN,
      missionTimeSeconds: Number.NaN,
      longitudeDeg: Number.NaN,
      inclinationDeg: Number.NaN,
    });
    const track = sampleWallTrackSamples(poisoned);
    expect(track).toEqual([]);
    expect(sampleWallPasses(track, poisoned.altitudeKm)).toEqual([]);
  });

  it('sampleWallTrackSamples: a FINITE state keeps every stamped sample (the filter is a no-op there)', () => {
    // Guards the W59 honesty filter against over-reach: the 46-sample
    // ±45 min @ 2 min window is the contract every healthy consumer (the wall
    // polyline, the pass LUT, tests/e2e strip+wall specs) depends on.
    const track = sampleWallTrackSamples(makeHealthyState());
    expect(track).toHaveLength(46);
    for (const s of track) {
      expect(Number.isFinite(s.tMs)).toBe(true);
      expect(Number.isFinite(s.latDeg)).toBe(true);
      expect(Number.isFinite(s.lonDeg)).toBe(true);
    }
  });

  it('sampleWallPasses: an ABSENT altitude falls back to the 550 km default', () => {
    // `undefined` is the ONLY input that should request the default. Kept as a
    // separate case from the NaN one above so a future change cannot quietly
    // turn the absent-reading fallback into the non-measurement one (or vice
    // versa) without one of the two going red.
    const track = sampleWallTrackSamples(overflightState());
    expect(sampleWallPasses(track, undefined)).toEqual(sampleWallPasses(track, 550));
  });
});

// ── 5. G3: an imported recording is a SAMPLING SOURCE, not just a recompute key ─
//
// THE GAP THIS PINS. The docked console (ConsoleLayout.StripTile) resolves each
// strip by branching to the recording store FIRST: when a recording is loaded,
// a channel's samples come from THE RECORDING'S OWN TIME AXIS, not from the
// twin's `history`, because `history` is the twin's 1 Hz frame log and a
// stopped console has no frames at all. The floating-panel path
// (`panelSampling.samplesForChannel` → the 'telemetry-strips' registry factory)
// had NO such branch: it read only twin frames, so importing a recording
// recomputed the floating bank (the registry's revision dep) into the SAME
// deterministic [] the twin produced. The floating strips could therefore never
// RENDER an imported recording, while the docked tiles could — the exact
// "one surface redraws, the other does not" split G3 set out to close.
describe('panelSampling — an imported recording renders through the floating path (G3)', () => {
  /** A minimal, valid recording document — the SAME shape Export CSV produces. */
  const RECORDED_CSV = 'time,flt-alt,eps-bus-v\n0,400,28\n1,405,27.5\n2,410,27\n';

  const loadFixture = (): void => {
    const parsed = parseTelemetryCsv(RECORDED_CSV);
    if (!parsed.ok) throw new Error(`fixture rejected: ${JSON.stringify(parsed.errors)}`);
    loadRecording(parsed.recording);
  };

  it('samplesForChannel: a recorded channel draws on the recording time axis, with NO twin frames', () => {
    loadFixture();
    // Empty twin history — the whole point: a stopped console has no frames, so
    // a sampler that reads only `history` returns [] and the strip stays dark.
    const alt = samplesForChannel(getChannel('flt-alt')!, []);
    expect(alt).toEqual([
      { tMs: 0, value: 400 },
      { tMs: 1000, value: 405 },
      { tMs: 2000, value: 410 },
    ]);
    const bus = samplesForChannel(getChannel('eps-bus-v')!, []);
    expect(bus.map((s) => s.value)).toEqual([28, 27.5, 27]);
    expect(bus.map((s) => s.tMs)).toEqual([0, 1000, 2000]);
  });

  it('samplesForChannel: the recording WINS over live twin history (same resolution order as the docked tile)', () => {
    loadFixture();
    const def = getChannel('flt-alt')!;
    const fromTwinFrames = samplesForChannel(def, makeHistory(3));
    // Same recorded series whether history is absent or present: the twin's
    // ~550 km altitude frames must NOT leak through once a recording is loaded.
    expect(fromTwinFrames).toEqual(samplesForChannel(def, []));
    expect(fromTwinFrames.every((s) => s.value !== 550)).toBe(true);
  });

  it('samplesForChannel: a channel the recording omits stays NO DATA, never fabricated', () => {
    loadFixture();
    // eps-batt-t is in the catalog with an extractor, but the fixture omits it:
    // the honest answer is [] (StripChart '----'), not a twin-derived line.
    expect(samplesForChannel(getChannel('eps-batt-t')!, makeHistory(3))).toEqual([]);
  });

  it('renders the registry strips factory: the floating bank carries recorded samples after an import', async () => {
    loadFixture();
    // FLIGHT bank roster; the recorded flt-alt column must surface as samples.
    h.snap = { state: makeHealthyState(), history: [] };
    const { default: LiveStrips } = await PANEL_REGISTRY['telemetry-strips']!.load();
    render(React.createElement(LiveStrips));
    const channels = (h.stripProps?.channels ?? []) as StripProps['channels'];
    const alt = (channels as { id: string; samples: unknown[] }[]).find((c) => c.id === 'flt-alt');
    expect(alt).toBeDefined();
    expect(alt!.samples).toHaveLength(3);
    expect(alt!.samples).toEqual([{ tMs: 0, value: 400 }, { tMs: 1000, value: 405 }, { tMs: 2000, value: 410 }]);
  });
});

// ── 4. the registry keeps its lazy contract (and still guards prototype ids) ─

describe('panelRegistry — lazy contract unchanged after extraction', () => {
  it('returns ONE stable lazy component per panel id', () => {
    const a = getPanelComponent('ground-wall');
    const b = getPanelComponent('ground-wall');
    expect(a).not.toBeNull();
    expect(a).toBe(b);
  });

  it('returns null for unknown and Object.prototype-colliding ids', () => {
    expect(getPanelComponent('no-such-panel')).toBeNull();
    expect(getPanelComponent('constructor')).toBeNull();
    expect(getPanelComponent('toString')).toBeNull();
  });

  it('both live panels still expose async load factories', () => {
    expect(typeof PANEL_REGISTRY['ground-wall']!.load).toBe('function');
    expect(typeof PANEL_REGISTRY['telemetry-strips']!.load).toBe('function');
  });
});

// ── 6. T4: profile-only derivation — catalog minus the shipped floors ────────
//
// `deriveProfileOnlyChannelIds(catalog)` = catalog ids − (union of
// CONSOLE_POSITIONS channelIds ∪ SUBSYSTEMS.channels ∪ TREND_CHANNEL_IDS), in
// catalog order. The FLIGHT console docks the remainder as ONE synthetic
// PROFILE CHANNELS strip (ConsoleLayout.test.tsx pins the render); this suite
// pins the PURE derivation. `default.yaml` needs fs+yaml, so its case lives
// with the filesystem suites (tests/unit); the bundled-catalog invariant
// here is the same claim — default.yaml compiles to that catalog.

describe('panelSampling — deriveProfileOnlyChannelIds (T4)', () => {
  const defs = (...ids: string[]): { id: string }[] => ids.map((id) => ({ id }));

  it('bundled catalog → []: the 35-id catalog is exactly covered by the floors', () => {
    expect(CHANNEL_CATALOG).toHaveLength(35);
    expect(deriveProfileOnlyChannelIds(CHANNEL_CATALOG)).toEqual([]);
  });

  it('example-cubesat → exactly its three uncurated ids, in declaration order', () => {
    // The inline twin of public/profiles/example-cubesat.yaml (same six
    // declarations tests/unit/exampleCubesatProfile.test.ts pins against the
    // shipped file; fs reads belong there, not in this jsdom suite).
    const result = compileSpacecraftProfile({
      schemaVersion: 1,
      id: 'example-cubesat',
      name: 'Example 3U CubeSat (fictional)',
      channels: [
        { id: 'ttc-snr', title: 'DOWNLINK Eb/N0', unit: 'dB', range: { min: 0, max: 25 }, limits: { redlineLow: 5, warnLow: 8 }, nominalValue: 15, extractor: 'ttc-snr' },
        { id: 'eps-batt-t2', title: 'BATT-2 CELL TEMP', unit: '°C', range: { min: -20, max: 60 }, limits: { redlineLow: -10, warnLow: 0, warnHigh: 40, redlineHigh: 55 }, nominalValue: 18, extractor: 'eps-batt-t2' },
        { id: 'comms-tx', title: 'S-BAND TX POWER', unit: 'dBm', range: { min: 15, max: 40 }, limits: { redlineLow: 20, warnLow: 25, warnHigh: 35, redlineHigh: 38 }, nominalValue: 30, extractor: 'comms-tx' },
        { id: 'adcs-mag-x', title: 'MAG X BODY FIELD', unit: 'nT', range: { min: -60000, max: 60000 }, nominalValue: 0 },
        { id: 'adcs-gyro-bias', title: 'GYRO BIAS X', unit: 'deg/hr', range: { min: -5, max: 5 }, nominalValue: 0, limits: { warnLow: -1, warnHigh: 1 } },
        { id: 'sci-det-counts', title: 'PARTICLE DETECTOR COUNTS', unit: 'cps', range: { min: 0, max: 5000 }, nominalValue: 1200, limits: { warnLow: 200, warnHigh: 4000 } },
      ],
    });
    expect(result.problems).toEqual([]);
    if (!result.profile) throw new Error('example-cubesat fixture rejected');
    expect(deriveProfileOnlyChannelIds(result.profile.channels)).toEqual([
      'adcs-mag-x',
      'adcs-gyro-bias',
      'sci-det-counts',
    ]);
  });

  it('a telemetered ALIAS id (extractor names a shipped signal) is included', () => {
    // `plt-tx` is in NO floor roster, but its extractor is the shipped comms-tx
    // function — the derivation never filters on telemetered-ness, so the alias
    // survives and the strip plots it live.
    const result = compileSpacecraftProfile({
      schemaVersion: 1,
      id: 'alias-probe',
      name: 'Alias probe',
      channels: [
        { id: 'plt-tx', title: 'PAYLOAD TX PRIME', unit: 'dBm', range: { min: 15, max: 40 }, nominalValue: 30, extractor: 'comms-tx' },
      ],
    });
    expect(result.problems).toEqual([]);
    if (!result.profile) throw new Error('alias fixture rejected');
    expect(result.profile.isTelemetered('plt-tx')).toBe(true);
    expect(deriveProfileOnlyChannelIds(result.profile.channels)).toEqual(['plt-tx']);
  });

  it('curated ids are excluded — incl. the cross-panel duplicate ttc-snr and every floor', () => {
    // ttc-snr is curated TWICE (TTC TT&C LINK BUDGET + COMMS TRANSPONDER/RF)
    // and also owned by the comms subsystem; the union deduplicates it, so it
    // can never leak into the remainder. eps-batt-t2 is EPS-curated AND
    // eps-subsystem-owned; sci-bay-temp is SCIENCE-curated AND the thermal
    // subsystem's only channel; flt-alt is FLIGHT-curated AND propulsion-owned.
    // Every TREND_CHANNEL_IDS id is excluded by the trend floor even where no
    // position curates it in its own right.
    expect(deriveProfileOnlyChannelIds(defs('ttc-snr'))).toEqual([]);
    expect(deriveProfileOnlyChannelIds(defs('eps-batt-t2'))).toEqual([]);
    expect(deriveProfileOnlyChannelIds(defs('sci-bay-temp'))).toEqual([]);
    expect(deriveProfileOnlyChannelIds(defs('flt-alt'))).toEqual([]);
    for (const id of TREND_CHANNEL_IDS) {
      expect(deriveProfileOnlyChannelIds(defs(id)), `trend id ${id}`).toEqual([]);
    }
    // Untouched by every floor: survives.
    expect(deriveProfileOnlyChannelIds(defs('plt-custom'))).toEqual(['plt-custom']);
  });

  it('order is catalog order, inputs are not mutated, empty catalog → []', () => {
    const catalog = defs('zzz-last', 'ttc-snr', 'aaa-first', 'sci-det-counts');
    const before = catalog.map((d) => d.id);
    expect(deriveProfileOnlyChannelIds(catalog)).toEqual(['zzz-last', 'aaa-first', 'sci-det-counts']);
    expect(catalog.map((d) => d.id)).toEqual(before);
    expect(deriveProfileOnlyChannelIds([])).toEqual([]);
  });

  it('a duplicated catalog id is emitted once, in first-seen order (total function)', () => {
    // The profile compiler rejects duplicate ids before this ever runs in
    // production; the derivation stays total and deterministic regardless.
    expect(deriveProfileOnlyChannelIds(defs('x-1', 'x-1', 'ttc-snr', 'x-2', 'x-1'))).toEqual(['x-1', 'x-2']);
  });
});