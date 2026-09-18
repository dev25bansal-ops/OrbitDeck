/**
 * ADV-06 — physics-grounded scenario pack validation.
 *
 * The compiler properties:
 *   1. Determinism: identical scenario + config → identical reports (the
 *      flag-ship "rounds reproducible" analog for packs).
 *   2. Reachability: a step whose command the twin rejects is flagged with
 *      the exact engine message; a well-formed scenario passes.
 *   3. Alarm bounds: the report carries first-alarm timings; an intensity
 *      low enough to never alarm fails honestly.
 *   4. Time-bounded: the sim cap aborts (never hangs the modal).
 *   5. Non-progress: a frozen simulation aborts.
 */
import { describe, expect, it } from 'vitest';
import {
  flightTestScenario,
  flightTestScenarioAsync,
  parseCommandSnippet,
  type FlightTestScenario,
} from '../../src/sim/packFlightTest';

const EPOCH = Date.UTC(2026, 0, 1, 0, 0, 0);

/** The canonical ADCS pack: RW-2 fault, then the spare-wheel recovery. */
const GOOD_ADCS_PACK: FlightTestScenario = {
  faultType: 'RW2_BEARING_DEGRADATION',
  intensity: 1.0,
  onsetTimeS: 5,
  steps: [
    { id: 'detect-rw2', phase: 'detect', commandSnippet: 'TELEMETRY_QUERY_ADCS_SUBSYSTEM(subsystem=ADCS)', timeLimitS: 60 },
    { id: 'isolate-switch', phase: 'isolate', commandSnippet: 'ADCS_SWITCH_WHEEL_SPARE()', timeLimitS: 60 },
    { id: 'recover-verify', phase: 'verify', commandSnippet: 'TELEMETRY_QUERY_ADCS_SUBSYSTEM(subsystem=ADCS)', timeLimitS: 60 },
  ],
};

describe('ADV-06 flight-test compiler', () => {
  it('a correctly-authored ADCS pack passes with steps reachable and alarm timings', () => {
    const report = flightTestScenario(GOOD_ADCS_PACK, { missionStartMs: EPOCH, maxSimSeconds: 180 });
    expect(report.pass).toBe(true);
    expect(report.failures).toHaveLength(0);
    expect(report.steps.every((s) => s.reachable)).toBe(true);
  });

  it('determinism: identical scenarios produce bit-identical reports', () => {
    const a = flightTestScenario(GOOD_ADCS_PACK, { missionStartMs: EPOCH });
    const b = flightTestScenario(GOOD_ADCS_PACK, { missionStartMs: EPOCH });
    expect(a.verdict).toBe(b.verdict);
    expect(a.alarmTimings).toEqual(b.alarmTimings);
    expect(a.steps.map((s) => s.executedAt)).toEqual(b.steps.map((s) => s.executedAt));
    expect(a.simulatedSeconds).toBe(b.simulatedSeconds);
  });

  it('an UNREACHABLE step fails the pack with the engine message as the exact criterion', () => {
    const report = flightTestScenario({
      faultType: 'RW2_BEARING_DEGRADATION',
      intensity: 1.0,
      onsetTimeS: 5,
      steps: [
        { id: 'bad-step', phase: 'isolate', commandSnippet: 'NOT_A_REAL_COMMAND()', timeLimitS: 60 },
      ],
    }, { missionStartMs: EPOCH, maxSimSeconds: 120 });
    expect(report.pass).toBe(false);
    expect(report.failures).toHaveLength(1);
    expect(report.failures[0].id).toBe('bad-step');
    expect(report.failures[0].message).toContain('CMD REJ');
    expect(report.verdict).toContain('unreachable');
  });

  it('an intensity so low no alarm ever fires fails honestly (mistuned pack)', () => {
    const report = flightTestScenario({
      faultType: 'PROPULSION_OVERPRESSURE',
      intensity: 0.01, // ramp 0.0012 bar/s — never crosses 21 bar in 180 s
      onsetTimeS: 5,
      steps: [{ id: 'purge', phase: 'recover', commandSnippet: 'PROPULSION_PURGE_VALVE()', timeLimitS: 30 }],
    }, { missionStartMs: EPOCH, maxSimSeconds: 180 });
    // The purge succeeds, the procedure completes — but NO alarm ever fired,
    // so the pack cannot train the fault it declares.
    expect(report.pass).toBe(false);
    expect(report.verdict).toContain('no alarms');
  });

  it('the sim cap aborts instead of hanging (time-bounded guarantee)', () => {
    const t0 = Date.now();
    const report = flightTestScenario({
      faultType: 'STAR_TRACKER_LOCK_LOSS',
      intensity: 1.0,
      onsetTimeS: 40000, // onset far beyond the cap — never injected
      steps: [{ id: 'reset-st', phase: 'recover', commandSnippet: 'ADCS_RESET_STAR_TRACKER()', timeLimitS: 60 }],
    }, { missionStartMs: EPOCH, maxSimSeconds: 60 });
    expect(report.pass).toBe(false);
    expect(report.completed).toBe(false);
    expect(report.verdict).toContain('never injected');
    expect(Date.now() - t0).toBeLessThan(5000); // bounded execution, not a hang
  });

  it('alarm timings bound the declared trigger time (first alarm observed)', () => {
    const report = flightTestScenario(GOOD_ADCS_PACK, { missionStartMs: EPOCH, maxSimSeconds: 120 });
    expect(report.alarmTimings.length).toBeGreaterThan(0);
    const first = report.alarmTimings[0];
    expect(first.firedAt).toBeGreaterThanOrEqual(GOOD_ADCS_PACK.onsetTimeS);
    expect(first.subsystem).toBe('adcs');
  });

  it('the async wrapper falls back to sync in jsdom (no Worker) with the same result', async () => {
    const sync = flightTestScenario(GOOD_ADCS_PACK, { missionStartMs: EPOCH, maxSimSeconds: 90 });
    const asyncReport = await flightTestScenarioAsync(GOOD_ADCS_PACK, { missionStartMs: EPOCH, maxSimSeconds: 90 });
    expect(asyncReport.verdict).toBe(sync.verdict);
    expect(asyncReport.pass).toBe(sync.pass);
  });

  it('parseCommandSnippet handles bare names, params, and query-only detection', () => {
    expect(parseCommandSnippet('ADCS_SWITCH_WHEEL_SPARE()')).toEqual({ name: 'ADCS_SWITCH_WHEEL_SPARE', params: {}, isQueryOnly: false });
    expect(parseCommandSnippet('EPS_ISOLATE_BATTERY_CELL(cellId=2, force=yes)')).toEqual({
      name: 'EPS_ISOLATE_BATTERY_CELL',
      params: { cellId: 2, force: 'yes' },
      isQueryOnly: false,
    });
    expect(parseCommandSnippet('TELEMETRY_QUERY_ADCS_SUBSYSTEM(subsystem=ADCS)').isQueryOnly).toBe(true);
  });
});