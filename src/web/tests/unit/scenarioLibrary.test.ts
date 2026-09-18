import { describe, it, expect } from 'vitest';
import { SCENARIO_LIBRARY } from '../../src/scenarios/scenarioLibrary';
import campaign from '../../src/data/pslv-c59.json';
import {
  SUPPORTED_FAULT_TYPES,
  LIBRARY_SCENARIO_FAULTS,
  normalizeFaultType,
} from '../../src/scenarios/faultRouting';

// W31: data-contract invariants for the built-in FDIR scenario library and the
// PSLV-C59/Proba-3 campaign JSON. FEAT-8 made the CampaignOrchestrator SKIP
// unknown scenario ids (with a warning) instead of silently remapping them to
// library[0] — so a typo'd scenario_id in campaign data now means a silently
// dropped training event. These tests pin the contract at the data layer.

const KNOWN_TELEMETRY_CHANNELS = new Set([
  // ADCS
  'RW_CURRENT_DRAW', 'RW_TEMPERATURE', 'ATTITUDE_RATES',
  'STAR_COUNT', 'QUATERNION_RESIDUAL', 'YAW_DRIFT_RATE',
  // EPS
  'BAT_CELL_VOLTAGE', 'BAT_TEMPERATURE', 'BUS_VOLTAGE',
  // Propulsion
  'PROP_PRESSURE', 'CHAMBER_TEMP', 'VALVE_STATE',
]);

// Ground station ids the physics twin instantiates (see getInitialNominalState
// / the nominalDurations map in physicsEngine.ts).
const KNOWN_STATION_IDS = new Set([
  'istrac-blr', 'svalbard-norway', 'kiruna-sweden', 'port-blair', 'santiago-chile',
]);

const VALID_PHASES = new Set(['detect', 'isolate', 'recover', 'verify']);
const VALID_SUBSYSTEMS = new Set(['adcs', 'eps', 'thermal', 'comms', 'payload', 'obc', 'propulsion']);
const VALID_DIFFICULTIES = new Set(['Standard', 'Elevated', 'Critical']);

describe('SCENARIO_LIBRARY invariants (W31)', () => {
  it('ships the four canonical library scenarios', () => {
    expect(SCENARIO_LIBRARY.map((s) => s.id)).toEqual([
      'SCN-ADCS-01', 'SCN-EPS-02', 'SCN-ADCS-03', 'SCN-PROP-04',
    ]);
  });

  it('has globally unique scenario ids and codes', () => {
    const ids = SCENARIO_LIBRARY.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    const codes = SCENARIO_LIBRARY.map((s) => s.code);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it('every scenario has non-empty steps with unique, non-empty ids', () => {
    for (const scenario of SCENARIO_LIBRARY) {
      expect(scenario.steps.length, `${scenario.id} steps`).toBeGreaterThan(0);
      const stepIds = scenario.steps.map((st) => st.id);
      for (const id of stepIds) {
        expect(typeof id, `${scenario.id} step id type`).toBe('string');
        expect(id.length, `${scenario.id} step id non-empty`).toBeGreaterThan(0);
      }
      expect(new Set(stepIds).size, `${scenario.id} step ids unique`).toBe(stepIds.length);
    }
  });

  it('every step carries the fields the FDIR console renders', () => {
    for (const scenario of SCENARIO_LIBRARY) {
      for (const step of scenario.steps) {
        expect(VALID_PHASES.has(step.phase), `${scenario.id}/${step.id} phase`).toBe(true);
        expect(step.label.length, `${scenario.id}/${step.id} label`).toBeGreaterThan(0);
        expect(step.actionRequired.length, `${scenario.id}/${step.id} actionRequired`).toBeGreaterThan(0);
        expect(step.consequencesIfSkipped.length, `${scenario.id}/${step.id} consequencesIfSkipped`).toBeGreaterThan(0);
        if (step.timeLimitSeconds !== undefined) {
          expect(step.timeLimitSeconds, `${scenario.id}/${step.id} timeLimit`).toBeGreaterThan(0);
        }
      }
    }
  });

  it('recommendedTelemetryLookups reference known channels, non-empty and duplicate-free', () => {
    for (const scenario of SCENARIO_LIBRARY) {
      expect(
        scenario.recommendedTelemetryLookups.length,
        `${scenario.id} lookups non-empty`,
      ).toBeGreaterThan(0);
      for (const ch of scenario.recommendedTelemetryLookups) {
        expect(
          KNOWN_TELEMETRY_CHANNELS.has(ch),
          `${scenario.id} lookup '${ch}' must be a known telemetry channel`,
        ).toBe(true);
      }
      expect(new Set(scenario.recommendedTelemetryLookups).size).toBe(
        scenario.recommendedTelemetryLookups.length,
      );
    }
  });

  it('enum-ish fields stay inside their unions', () => {
    for (const scenario of SCENARIO_LIBRARY) {
      expect(VALID_SUBSYSTEMS.has(scenario.subsystem), `${scenario.id} subsystem`).toBe(true);
      expect(VALID_DIFFICULTIES.has(scenario.difficulty), `${scenario.id} difficulty`).toBe(true);
      expect(scenario.triggerTimeSeconds).toBeGreaterThanOrEqual(0);
      expect(scenario.successCriteria.length, `${scenario.id} successCriteria`).toBeGreaterThan(0);
      expect(scenario.title.length).toBeGreaterThan(0);
      expect(scenario.summary.length).toBeGreaterThan(0);
    }
  });

  it('every library id maps onto the twin-supported fault set (faultRouting contract)', () => {
    // LIBRARY_SCENARIO_FAULTS and the library must stay in lockstep: a scenario added
    // to the library without a fault mapping falls back to RW2_BEARING_DEGRADATION.
    for (const scenario of SCENARIO_LIBRARY) {
      expect(LIBRARY_SCENARIO_FAULTS[scenario.id], `${scenario.id} fault mapping`).toBeDefined();
    }
    expect(Object.keys(LIBRARY_SCENARIO_FAULTS).sort()).toEqual(
      SCENARIO_LIBRARY.map((s) => s.id).sort(),
    );
    for (const fault of Object.values(LIBRARY_SCENARIO_FAULTS)) {
      expect(SUPPORTED_FAULT_TYPES).toContain(fault);
    }
  });
});

describe('pslv-c59.json campaign data contract (W31, FEAT-8)', () => {
  const entries = campaign.scenarios as {
    at: string;
    scenario_id: string;
    title: string;
    inject: { fault: string; intensity: number; onset_s: number };
    pass?: { station: string; aos: string; los: string; max_elevation_deg: number };
    fdir_phase: string;
    time_limit_s: number;
  }[];

  it('schedules exactly 10 scenario events over the 12-hour rehearsal', () => {
    expect(campaign.campaign_id).toBe('pslv-c59-proba3-2026');
    expect(campaign.spacecraft).toBe('isro-ims1-01');
    expect(entries).toHaveLength(10);
  });

  it('every scenario_id exists in SCENARIO_LIBRARY (FEAT-8: unknown ids are now SKIPPED)', () => {
    const known = new Set(SCENARIO_LIBRARY.map((s) => s.id));
    for (const entry of entries) {
      expect(
        known.has(entry.scenario_id),
        `campaign entry at ${entry.at} references unknown scenario_id '${entry.scenario_id}' — the orchestrator would drop it`,
      ).toBe(true);
    }
  });

  it('every inject.fault routes to a twin-supported fault string', () => {
    for (const entry of entries) {
      expect(SUPPORTED_FAULT_TYPES).toContain(entry.inject.fault);
      expect(normalizeFaultType(entry.inject.fault), `entry at ${entry.at}`).not.toBeNull();
      expect(entry.inject.intensity).toBeGreaterThan(0);
      expect(entry.inject.onset_s).toBeGreaterThanOrEqual(0);
    }
  });

  it('every pass station is a ground station the twin knows', () => {
    expect(campaign.ground_stations).toEqual(['istrac-blr', 'svalbard-norway', 'kiruna-sweden']);
    for (const entry of entries) {
      if (entry.pass) {
        expect(
          KNOWN_STATION_IDS.has(entry.pass.station),
          `entry at ${entry.at} pass station '${entry.pass.station}'`,
        ).toBe(true);
        expect(entry.pass.max_elevation_deg).toBeGreaterThan(0);
        expect(entry.pass.max_elevation_deg).toBeLessThanOrEqual(90);
      }
    }
  });

  it('timeline stamps are ordered and inside the 12 h window', () => {
    const toSeconds = (t: string): number => {
      const m = /^T\+(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(t);
      expect(m, `timestamp format ${t}`).not.toBeNull();
      return Number(m![1]) * 3600 + Number(m![2]) * 60 + Number(m![3] ?? 0);
    };
    let prev = -1;
    for (const entry of entries) {
      const sec = toSeconds(entry.at);
      expect(sec).toBeGreaterThan(prev); // strictly increasing schedule
      expect(sec).toBeLessThanOrEqual(12 * 3600);
      prev = sec;
    }
  });

  it('fdir_phase values stay inside the step-phase union', () => {
    for (const entry of entries) {
      expect(VALID_PHASES.has(entry.fdir_phase), `entry at ${entry.at}`).toBe(true);
      expect(entry.time_limit_s).toBeGreaterThan(0);
    }
  });
});
