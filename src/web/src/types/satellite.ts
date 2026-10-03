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
}

export interface SpacecraftModel {
  id: string;
  name: string;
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
  };
  telemetryLogCount: number;
  subsystemIntegrityPcts: {
    adcs: number;
    eps: number;
    thermal: number;
    comms: number;
  };
  /** ARCH-03: True when the AAR was synthesized without live operator checklist interactions. */
  isSynthetic?: boolean;
}

/**
 * Canonical AAR performance baselines for flight-controller readiness assessment.
 * Sourced from NASA SFRM protocol (NTRS 20100035175) and matched to pslv-c59.yaml.
 */
export const DEFAULT_AAR_BASELINE = {
  expert_time_seconds: 95,
  average_operator_time_seconds: 165,
  // Doc-accuracy wave (2026-09-21): these figures are SELF-REPORTED planning
  // estimates with no measured artifact — the campaigns carry the same basis
  // marker so every render path can qualify them.
  basis: 'planning_estimate',
} as const;
