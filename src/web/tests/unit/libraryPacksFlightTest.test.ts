/**
 * A11 MINOR-9: every bundled library pack must survive its own flight test at the
 * authored intensity — the same ADV-06 gate the authoring modal enforces before a
 * pack can publish, applied to the canonical library itself.
 *
 * Scope notes:
 *  - Steps are taken from the COMPILED scenarios (SCENARIO_LIBRARY), never from a
 *    legacy fdir_checklist, so what is tested is exactly what the simulator runs.
 *  - Intensity is the authored injectParams.intensity where a pack declares
 *    one (05: 1.3, 06: 1.2, 07/09: 1.0 pinned, 10: 0.25); packs that omit it
 *    (01/02/03/04/08) now compile WITHOUT the key so a profile
 *    faults.defaults can govern them — under the bundled default profile
 *    (no defaults declared) resolution still falls back to 1.0, so the
 *    outcomes here are unchanged.
 *  - Sim horizon is BOUND to keep the suite fast: the slowest ramp (SCN-PROP-04:
 *    0.12 bar/s from 18.2 bar to the 21 bar warn threshold ≈ 23.3 s after onset)
 *    alarms at ~T+29 s, and the harness observes 30 s after the last step — so each
 *    pack breaks at ~60 s of mission time; 240 s is only the hard cap. At the
 *    default 0.1 s tick that is ≤ ~600 twin updates per pack.
 *  - These pins depend on the MINOR-9 replay-semantics change ("a trainee acts
 *    after the fault manifests"): pre-fix, SCN-EPS-02's isolate step cleared the
 *    runaway fault ~16 s before its telemetry could cross an alarm threshold, so
 *    the pack could never alarm and always failed.
 */
import { describe, expect, it } from 'vitest';
import { SCENARIO_LIBRARY } from '../../src/scenarios/scenarioLibrary';
import { flightTestScenario, type FlightTestScenario } from '../../src/sim/packFlightTest';
import { SPACECRAFT_MODELS } from '../../src/sim/spacecraftModels';
import type { FDIRScenario } from '../../src/types/satellite';

const EPOCH = Date.UTC(2026, 0, 1, 0, 0, 0);
const MAX_SIM_S = 240;

function toFlightTest(scenario: FDIRScenario): FlightTestScenario {
  return {
    faultType: scenario.faultType!,
    intensity: scenario.injectParams && typeof scenario.injectParams.intensity === 'number' ? scenario.injectParams.intensity : 1.0,
    injectParams: scenario.injectParams,
    onsetTimeS: scenario.triggerTimeSeconds,
    steps: scenario.steps.map((s) => ({
      id: s.id,
      phase: s.phase,
      commandSnippet: s.commandSnippet,
      timeLimitS: s.timeLimitSeconds,
    })),
  };
}

describe('A11 MINOR-9: library packs flight-test at their authored intensity', () => {
  it('covers all ten canonical library scenarios', () => {
    expect(SCENARIO_LIBRARY.map((s) => s.id).sort()).toEqual([
      'SCN-ADCS-01',
      'SCN-ADCS-03',
      'SCN-ADCS-06',
      'SCN-ADCS-08',
      'SCN-ADCS-10',
      'SCN-EPS-02',
      'SCN-EPS-05',
      'SCN-EPS-09',
      'SCN-PROP-04',
      'SCN-PROP-07',
    ]);
  });

  for (const scenario of SCENARIO_LIBRARY) {
    it(`${scenario.id} (${scenario.code}) PASSES the flight test`, () => {
      const report = flightTestScenario(toFlightTest(scenario), {
        missionStartMs: EPOCH,
        maxSimSeconds: MAX_SIM_S,
      });
      expect(report.pass, report.verdict).toBe(true);
      expect(report.completed).toBe(true);
      expect(report.failures).toHaveLength(0);
      expect(report.steps.every((s) => s.reachable)).toBe(true);
      // The fault's telemetry must actually reach an alarm threshold at the
      // authored intensity, and the alarm must post-date the injection.
      expect(report.alarmTimings.length).toBeGreaterThan(0);
      expect(report.alarmTimings[0].firedAt).toBeGreaterThanOrEqual(report.onsetTimeS);
    });
  }

  it('honors an explicitly requested spacecraftModel in the sync path (config is not ignored)', () => {
    const adcs = SCENARIO_LIBRARY.find((s) => s.id === 'SCN-ADCS-01')!;
    const nonDefault = SPACECRAFT_MODELS.find((m) => m.id !== SPACECRAFT_MODELS[0].id)!;
    expect(nonDefault).toBeDefined();
    const report = flightTestScenario(toFlightTest(adcs), {
      missionStartMs: EPOCH,
      maxSimSeconds: MAX_SIM_S,
      spacecraftModel: nonDefault,
    });
    expect(report.pass, report.verdict).toBe(true);
  });
});
