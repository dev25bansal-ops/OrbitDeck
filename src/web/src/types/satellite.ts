export type SubsystemType = 'adcs' | 'eps' | 'thermal' | 'comms' | 'payload' | 'obc' | 'propulsion';

export type InjectParams = Record<string, number | boolean>;

export type ComponentStatus = 'nominal' | 'warning' | 'critical' | 'emergency' | 'offline' | 'recovering';

export interface SpaceWeatherState {
  solarXrayFlux: 'A' | 'B' | 'C' | 'M' | 'X';
  solarXrayMagnitude: number; // e.g., 2.4e-6 W/m^2
  kpIndex: number; // 0 to 9 geomagnetic index
  solarWindSpeedKmS: number; // e.g. 412 km/s
  protonFluxPfu: number; // particles/cm2-s-sr
  isInSaaRegion: boolean; // South Atlantic Anomaly boundary
  seuRiskLevel: 'NOMINAL' | 'ELEVATED' | 'HIGH' | 'CRITICAL';
  atmosphericDensityKgM3: number;

  /**
   * LANE-4 (web-spaceweather) defect 1: how old the LIVE feed behind
   * `kpIndex` / `solarXrayFlux` is.
   *
   * `physicsEngine` caches the last successful live poll and repaints it into
   * this state every tick. It used to do so with no age attached, so once the
   * upstream died the frozen number kept painting forever and was
   * indistinguishable from a quiet Sun — the exact failure a training console
   * cannot afford (an instructor running a storm scenario would be reasoning
   * about a value that stopped updating).
   *
   * Optional by design: ABSENT means "this value is nominal/synthetic", which is
   * the correct reading for every fixture, every scripted replay and every
   * determinism-locked twin (`enableLiveFeeds: false`). Only a twin that has
   * actually polled a live feed sets them. See `LIVE_FEED_TTL_MS` in physicsEngine.
   */
  kpFeedAgeMs?: number;
  kpFeedStale?: boolean;
  xrayFeedAgeMs?: number;
  xrayFeedStale?: boolean;
}

export interface SpacecraftModel {
  id: string;
  name: string;
  /**
   * W59: `'500kg SmallSat'` and `'GEO ComSat'` are DEAD variants — no producer
   * anywhere in the repo emits them (`src/sim/spacecraftModels.ts`, the only
   * producer of a real `SpacecraftModel`, uses exactly `'16U CubeSat'` ×4 and
   * `'100kg MicroSat'` ×3) and no consumer branches on them; the five places
   * that read `.category` (Satellite3DViewerR3F, ConstellationFleetView,
   * MissionHeader, twinStoreHooks) only DISPLAY it.
   *
   * They are left in the union deliberately rather than narrowed: every read of
   * `.category` treats it as an open string, so removing a member is a
   * compile-surface change in other teams' in-flight work, and a category that
   * is planned-but-unbuilt is a reasonable thing for the type to admit. The
   * cost of keeping them is that `category` cannot be used as a closed
   * discriminator — a `switch` over it is not exhaustive-checked, and a typo
   * ('500kg microsat') still compiles.
   *
   * Narrowing to `'16U CubeSat' | '100kg MicroSat'` was MEASURED as safe
   * (zero errors under both `tsc -b` and `tsconfig.tests.json`; the two tests
   * using `category: 'bus'` build a local `FakeState`, not a
   * `SpacecraftModel`). It is left to the owner of this area to land, as a
   * tracked NEEDS OUTSIDE CHANGES item.
   */
  category: '16U CubeSat' | '100kg MicroSat' | '500kg SmallSat' | 'GEO ComSat';
  busType: 'Pixxel Firefly Class' | 'GalaxEye OptoSAR Class' | 'Dhruva P-30 Platform' | 'ISRO IMS-1 Class';
  massKg: number;
  orbitAltitudeKm: number;
  inclinationDeg: number;
  primaryMission: string;
  payloadType: string;
  // I2/I16: per-bus orbital period and TLE (for SGP4 propagator); optional for backward compat
  orbitalPeriodMin?: number;
  tleLine1?: string;
  tleLine2?: string;
}

export interface ReactionWheelState {
  id: number;
  serialNumber: string;
  speedRpm: number;
  targetSpeedRpm: number;
  currentDrawAmps: number;
  temperatureC: number;
  frictionCoeff: number;
  health: number; // 0 - 100%
  status: ComponentStatus;
  isActive: boolean;
}

export interface MagnetorquerState {
  axis: 'X' | 'Y' | 'Z';
  dipoleMomentAm2: number;
  currentAmps: number;
  isActive: boolean;
}

export interface BatteryCellState {
  id: number;
  voltageV: number;
  temperatureC: number;
  stateOfChargePct: number;
  currentDrawAmps: number;
  status: ComponentStatus;
}

export interface SolarArrayState {
  panel: 'Port' | 'Starboard';
  sunAngleDeg: number;
  voltageV: number;
  currentAmps: number;
  powerWatts: number;
  isDeployed: boolean;
  temperatureC: number;
}

/**
 * Canonical thermal-node ids (architecture pass). This used to be a plain
 * `string`, which is exactly how the 3D FLIR wiring drifted to the
 * never-matching ids 'BATTERY'/'PROPULSION' — the battery tint silently
 * never fired and the suite stayed green. A closed union makes that class
 * of typo a compile error; adding a node means adding it here AND seeding
 * it in physicsEngine.getInitialNominalState.
 */
export type ThermalNodeId =
  | 'OBC'
  | 'BAT'
  | 'PAYLOAD'
  | 'RW_BOX'
  | 'TX_S_BAND'
  | 'PROPULSION';

export interface ThermalNodeState {
  id: ThermalNodeId;
  name: string;
  temperatureC: number;
  minTempLimitC: number;
  maxTempLimitC: number;
  heaterActive: boolean;
  status: ComponentStatus;
}

export interface StarTrackerState {
  id: number;
  serialNumber: string;
  locked: boolean;
  trackedStars: number;
  quaternion: [number, number, number, number];
  validRate: boolean;
  status: ComponentStatus;
}

export interface PropulsionState {
  propellantMassKg: number;
  tankPressureBar: number;
  chamberTempC: number;
  valveState: 'Closed' | 'Open' | 'Armed';
  thrustN: number;
  specificImpulseS: number;
  status: ComponentStatus;
}

export interface GroundStation {
  id: string;
  name: string;
  /**
   * GT-06: distinct console label from the static registry
   * (data/groundStations.ts GroundStation.shortCode, <= 6 chars — e.g. BLR1,
   * PBL, HQBL, BIAK). Optional because four registry names begin "ISTRAC", so
   * `name.split(' ')[0]` rendered four identical labels; consumers must prefer
   * this field and keep the name-split only as the fallback for frames that
   * predate it (kept additive for compat: fixtures need not supply it).
   */
  shortCode?: string;
  country: string;
  latitude: number;
  longitude: number;
  elevationM: number;
  frequencyBand: 'S-Band' | 'X-Band' | 'Ka-Band';
  minElevationDeg: number;
  isInPass: boolean;
  azimuthDeg: number;
  elevationDeg: number;
  slantRangeKm: number;
  nextPassInSeconds: number;
  passDurationSeconds: number;
  maxElevationDeg: number;
}

/**
 * Display-pass predicate (A2 Ticket-2): true only when the rehearsal
 * countdown says the station is in pass AND the recomputed geometry clears
 * the station minimum THIS tick — the same conjunction the engine uses for
 * RF linkUp (physicsEngine.ts:1328). Display surfaces must use this instead
 * of `isInPass` alone: the countdown can claim a pass over the far side of
 * Earth (negative elevation) while the RF carrier is correctly down.
 * This does NOT replace `isInPass` semantics: active-station selection, the
 * COMMS fault arm, and the AAR verdict still read the raw rehearsal clock.
 */
export function isStationInPassByGeometry(gs: GroundStation): boolean {
  return (
    gs.isInPass === true &&
    Number.isFinite(gs.elevationDeg) &&
    Number.isFinite(gs.minElevationDeg) &&
    gs.elevationDeg >= gs.minElevationDeg
  );
}

/**
 * Finite countdown seconds or null (A2 Ticket-2). Returns the raw finite
 * value; each renderer keeps its own Math.ceil/Math.floor. Non-finite
 * input (e.g. a NaN countdown from an overrideState-only frame) yields null
 * so surfaces can omit the suffix instead of printing "NaNs".
 */
export function finiteCountdownSeconds(value: number | undefined | null): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export interface SatelliteState {
  timestamp: number;
  missionTimeSeconds: number;
  spacecraftModel: SpacecraftModel;

  // Space Weather Environment
  spaceWeather: SpaceWeatherState;

  // Orbit & Ground Track
  altitudeKm: number;
  velocityKmS: number;
  latitudeDeg: number;
  longitudeDeg: number;
  inclinationDeg: number;
  inEclipse: boolean;
  orbitalPeriodMin: number;
  apogeeKm: number;
  perigeeKm: number;

  // Ground Stations
  groundStations: GroundStation[];
  activeGroundStation: GroundStation;

  // Attitude & Dynamics (ADCS)
  attitude: {
    rollDeg: number;
    pitchDeg: number;
    yawDeg: number;
    ratesDegS: [number, number, number];
    mode: 'SunPointing' | 'NadirPointing' | 'TargetTracking' | 'Detumbling' | 'SafeHold' | 'Manual';
    targetQuat: [number, number, number, number];
    estimatedQuat: [number, number, number, number];
  };

  // Subsystems
  reactionWheels: ReactionWheelState[];
  magnetorquers: MagnetorquerState[];
  starTrackers: StarTrackerState[];
  propulsion: PropulsionState;

  // Power (EPS)
  battery: {
    cells: BatteryCellState[];
    totalVoltageV: number;
    busVoltageV: number;
    totalCurrentAmps: number;
    stateOfChargePct: number;
    netPowerWatts: number;
    capacityAh: number;
    status: ComponentStatus;
  };
  solarArrays: SolarArrayState[];

  // Thermal Subsystem
  thermalNodes: ThermalNodeState[];

  // Comms / RF Link
  rf: {
    txPowerDbm: number;
    rxSignalDbm: number;
    snrDb: number;
    bitErrorRate: number;
    downlinkDataRateKbps: number;
    uplinkDataRateKbps: number;
    carrierLock: boolean;
    frequencyMhz: number;
    polarization: 'RHCP' | 'LHCP';
    dopplerShiftHz: number;
  };

  // Health Metrics
  globalHealth: number; // 0 - 100
  activeAlarmsCount: number;
}

export interface AlarmItem {
  id: string;
  timestamp: number;
  subsystem: SubsystemType;
  component: string;
  severity: 'warning' | 'critical' | 'emergency';
  title: string;
  message: string;
  acknowledged: boolean;
  cleared: boolean;
  suggestedAction?: string;
}

export interface FDIRStep {
  id: string;
  phase: 'detect' | 'isolate' | 'recover' | 'verify';
  label: string;
  description: string;
  commandSnippet?: string;
  actionRequired: string;
  completed: boolean;
  completedAt?: number;
  timeLimitSeconds?: number;
  consequencesIfSkipped: string;
}

/** K2-03: one compiled entry from a scenario pack`s telemetry_signatures block.
 *  Declared here rather than in scenarios/loader.ts because loader.ts imports
 *  FDIRScenario from this module — declaring it there and importing it back would
 *  form a cycle. scenarios/loader.ts re-exports this name for its existing callers.
 *  Schema-named keys are typed; any further per-pack key is preserved verbatim so
 *  compiling the field loses nothing a pack declares. */
export interface ScenarioTelemetrySignature {
  parameter: string;
  nominal_envelope?: number[];
  warning_threshold?: number;
  critical_threshold?: number;
  emergency_threshold?: number;
  apid?: number;
  [extraKey: string]: unknown;
}

export interface FDIRScenario {
  id: string;
  code: string;
  title: string;
  subsystem: SubsystemType;
  difficulty: 'Standard' | 'Elevated' | 'Critical';
  summary: string;
  historicalAnalog: string;
  triggerTimeSeconds: number;
  steps: FDIRStep[];
  successCriteria: string[];
  recommendedTelemetryLookups: string[];
  customYamlSource?: string;
  /** ENH-04: set when the scenario was compiled from a server-persisted
   *  instructor pack (scenarioPackService) rather than the bundled library. */
  packId?: string;
  // C2/FEAT-2: authored scenarios carry the compiled YAML `inject` block so the sim injects
  // the authored fault instead of the hardcoded RW2_BEARING_DEGRADATION fallback. faultType
  // is a twin fault string (supported set + alias normalization live in scenarios/faultRouting.ts);
  // library scenarios leave both fields unset and keep the id-based mapping.
  faultType?: string;
  injectParams?: InjectParams;
  /** K2-03: the telemetry_signatures block, compiled by
   *  compileTelemetrySignatures() in scenarios/loader.ts. Absent when the pack
   *  declares none; populated so consumers get validated signatures rather than
   *  re-parsing raw YAML. The test tsconfig compiles src/ and tests/ separately from
   *  the app build, so this field must exist here or telemetrySignaturesContract
   *  fails CI with TS2339 even though `tsc -b` is clean. */
  telemetrySignatures?: ScenarioTelemetrySignature[];
}

export interface AARRecord {
  scenarioId: string;
  scenarioTitle: string;
  startTime: number;
  endTime: number;
  durationSeconds: number;
  status: 'Recovered' | 'Mission Impaired' | 'Loss of Vehicle';
  score: number;
  reactionTimeSeconds: number;
  stepsCompleted: number;
  totalSteps: number;
  hesitationCount: number;
  mistakes: string[];
  seniorBaselineComparison: {
    averageOperatorTimeSeconds: number;
    expertTimeSeconds: number;
    userTimeSeconds: number;
    /**
     * W59 (ISS-14): what KIND of number these are — the qualifier the campaign
     * YAML already carries (`aar_baseline.basis`) and that this field previously
     * dropped, so every render path presented a planning estimate as a standard.
     *
     * OPTIONAL, and that is load-bearing in two directions:
     *
     *  1. BACKWARD COMPATIBILITY. A record that predates W59 (or one built by an
     *     older client) carries no `basis`, so `undefined` drops the key entirely
     *     rather than serialising `null` — the canonical JSON stays byte-identical
     *     and every certificate hash already issued still verifies.
     *
     *  2. NO FABRICATED PROVENANCE. Absent means "this record does not say what
     *     its baseline is", NOT "measured". A renderer that sees no `basis` must
     *     fall back to `baselineQualifier()`'s UNKNOWN wording — it must never
     *     silently upgrade an unlabelled number into a measurement claim.
     *
     * The only value the repo currently produces is `'planning_estimate'`. See
     * `baselineQualifier()` in components/aar/AfterActionReviewModal.tsx for the
     * user-facing wording and the fallbacks a future `basis` value must supply.
     */
    basis?: 'planning_estimate';
  };
  telemetryLogCount: number;
  subsystemIntegrityPcts: {
    adcs: number;
    eps: number;
    thermal: number;
    comms: number;
  };
  /**
   * The certificate number, minted ONCE at scenario completion by
   * `twinStore.handleScenarioComplete` (`OD-CERT-<6 digits>-TN26`, the same format
   * the certificate modal renders). It is part of the canonical certificate hash,
   * so carrying it on the record — rather than minting a second number in the modal
   * — is what lets the stored record, the signed export and the printed PDF hash the
   * same bytes. Optional: a record built by an older client, or before completion,
   * carries none, and the canonicalization omits the key (historical bytes intact).
   */
  certNumber?: string;
  /**
   * S1 (W56): the canonical mission-success assessment string produced by
   * `canonicalAssessment()`, and one of the fields the certificate hash covers.
   * OPTIONAL and absent when a pack stated no evaluable criteria; the canonical
   * form omits it then, so a criteria-free record hashes exactly as it did before
   * this field existed.
   */
  successAssessment?: string;
  /** ARCH-03: True when the AAR was synthesized without live operator checklist interactions. */
  isSynthetic?: boolean;
}

/**
 * Canonical AAR performance baselines for flight-controller readiness assessment.
 *
 * W59 (ISS-14) — PROVENANCE CORRECTION. The previous doc comment on this constant
 * claimed the figures were "Sourced from NASA SFRM protocol (NTRS 20100035175)". That
 * attribution is NOT supportable: no measured AAR artifact for this codebase exists in
 * the repo, and nothing here is traceable to NTRS 20100035175 (which is itself a
 * Spaceflight Human-System Standard Volume 1 review document, not a source of operator
 * decision-time figures). Inventing a citation is worse than having none — it lends
 * borrowed authority to a number that has none — so the claim is removed rather than
 * softened. What is true, and is all that is claimed now:
 *
 *   - The figures are SELF-REPORTED PLANNING ESTIMATES, carried as
 *     `basis: 'planning_estimate'` here and on the campaign's `aar_baseline` block
 *     (src/campaigns/pslv-c59.yaml:14-21), which is the single source of truth.
 *   - No measured AAR artifact exists in this repo to support them.
 *   - They exist only to give the scoring model a fixed reference point, and every
 *     surface that renders them must say which kind of number they are.
 *
 * They match the campaign's `aar_baseline` block exactly; the campaign file is the
 * source of truth and the live-console path (state/twinStore.ts) reads THIS constant
 * only because a free-play console run is not executing a campaign, and the constant
 * carries the same `basis` marker so the qualifier survives that path too.
 */
export const DEFAULT_AAR_BASELINE = {
  expert_time_seconds: 95,
  average_operator_time_seconds: 165,
  // Doc-accuracy wave (2026-09-21): these figures are SELF-REPORTED planning
  // estimates with no measured artifact — the campaigns carry the same basis
  // marker so every render path can qualify them.
  basis: 'planning_estimate',
} as const;
