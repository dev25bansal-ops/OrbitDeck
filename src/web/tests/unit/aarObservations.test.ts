import { describe, it, expect } from 'vitest';
import { buildEvaluatorObservations, baselineQualifier } from '../../src/components/aar/aarEvaluatorObservations';
import { AARRecord } from '../../src/types/satellite';

// FEAT-3: evaluator observations must derive from the actual AARRecord (no hardcoded
// RW-2 prose for unrelated scenarios) and keep the RW-2-specific text only for RW-2.
function makeRecord(overrides: Partial<AARRecord> = {}): AARRecord {
  return {
    scenarioId: 'SCN-EPS-02',
    scenarioTitle: 'Li-Ion Battery Cell #2 Thermal Runaway Excursion',
    startTime: 0,
    endTime: 120000,
    durationSeconds: 120,
    status: 'Recovered',
    score: 84,
    reactionTimeSeconds: 12,
    stepsCompleted: 4,
    totalSteps: 4,
    hesitationCount: 0,
    mistakes: [],
    seniorBaselineComparison: {
      averageOperatorTimeSeconds: 150,
      expertTimeSeconds: 90,
      userTimeSeconds: 120,
    },
    telemetryLogCount: 640,
    subsystemIntegrityPcts: { adcs: 100, eps: 96, thermal: 98, comms: 100 },
    ...overrides,
  };
}

describe('AAR evaluator observations (FEAT-3)', () => {
  it('derives data lines from real record fields for a non-RW2 scenario', () => {
    const observations = buildEvaluatorObservations(makeRecord());
    expect(observations.some(o => o.includes('EPS'))).toBe(true);
    expect(observations.some(o => o.includes('4/4'))).toBe(true);
    expect(observations.some(o => o.includes('12s reaction time'))).toBe(true);
  });

  it('never shows RW-2 prose for battery/other scenarios', () => {
    const observations = buildEvaluatorObservations(makeRecord());
    expect(observations.some(o => o.includes('RW-4'))).toBe(false);
    expect(observations.some(o => o.includes('reaction wheel'))).toBe(false);
  });

  it('reports no rejected telecommands when mistakes is empty', () => {
    const observations = buildEvaluatorObservations(makeRecord());
    expect(observations.some(o => o.includes('no telecommands were rejected'))).toBe(true);
  });

  it('cites the real rejection entry when mistakes is populated', () => {
    const observations = buildEvaluatorObservations(
      makeRecord({ mistakes: ['2 telecommands rejected during procedure'] })
    );
    expect(observations.some(o => o.includes('2 telecommands rejected during procedure'))).toBe(true);
  });

  // W62 (HONESTY-3): this test previously asserted the INVENTED RW-2 prose was
  // emitted for the RW-2 run ("keeps the RW-2-specific evaluator text only for the
  // RW-2 scenario"). The W62 removal contract is narrower and stricter: that prose is
  // fabricated evidence — `AARRecord` carries no friction reading, no wheel-selection
  // state and no downlink record — so it must NOT appear for ANY record, including an
  // "Loss of Vehicle" RW-2 run that once asserted a successful cold-spare switch.
  // Scoping invented evidence to the right scenario is still invented evidence.
  it('never emits the old fabricated RW-2 prose even for the RW-2 scenario (W62)', () => {
    const observations = buildEvaluatorObservations(
      makeRecord({ scenarioId: 'SCN-ADCS-01', scenarioTitle: 'Reaction Wheel Bearing Degradation & Stalling' })
    );
    // Red-on-revert: the pre-W62 implementation pushed these lines onto ANY run whose
    // title matched /reaction wheel/i; if that hardcode is restored, this fails.
    expect(observations.some(o => o.includes('cold spare RW-4'))).toBe(false);
    expect(observations.some(o => o.includes('CCSDS S-Band downlink'))).toBe(false);
    // Not vacuous: the honest templated lines must still be there for the RW-2 record —
    // subsystem token (SCN-ADCS-01), real step count and real reaction time.
    expect(observations.some(o => o.includes('ADCS'))).toBe(true);
    expect(observations.some(o => o.includes('4/4'))).toBe(true);
    expect(observations.some(o => o.includes('12s reaction time'))).toBe(true);
  });
});

/**
 * W59 (ISS-14): the baseline qualifier every AAR surface shares.
 *
 * The failure this pins is a LABEL regression, not a numeric one: the 95 s / 165 s
 * figures were correct but rendered as "Senior Flight Controller Baseline (ISTRAC
 * standard)", inventing an accreditation no artifact supports and dropping the
 * `basis: planning_estimate` marker the campaign file carries. The numbers are
 * asserted elsewhere and must NOT be changed; what is asserted here is that the
 * wording can never again imply a measurement the repo does not have.
 */
describe('baselineQualifier (W59 ISS-14)', () => {
  it('labels the planning-estimate basis as an estimate, not a measurement', () => {
    const qualifier = baselineQualifier('planning_estimate');
    expect(qualifier).toMatch(/planning estimate/i);
    expect(qualifier).toMatch(/not measured/i);
  });

  it('never claims a standard, accreditation or measurement for an unlabelled baseline', () => {
    // A record from an older client, or one whose basis was dropped upstream.
    const qualifier = baselineQualifier(undefined);
    expect(qualifier).toMatch(/not stated/i);
    // The direction of failure matters: absent means UNSTATED, never MEASURED.
    expect(qualifier).not.toMatch(/measured standard|standard/i);
    expect(qualifier).not.toMatch(/istrac/i);
  });

  it('does not attribute the figures to ISTRAC on any basis', () => {
    // The invented "ISTRAC standard" attribution is the specific claim ISS-14
    // removed; nothing may reintroduce it via a basis value.
    expect(baselineQualifier('planning_estimate')).not.toMatch(/istrac/i);
  });
});

/**
 * W59 (ISS-14c): the live-console AAR path must carry the same `basis` the campaign
 * file does. It reads DEFAULT_AAR_BASELINE rather than the campaign (a free-play
 * console run executes no campaign), so the marker has to travel with the constant or
 * this path is the one surface that silently renders an estimate as a standard.
 */
describe('live-console AAR baseline provenance (W59 ISS-14)', () => {
  it('stamps the planning-estimate basis onto the record it builds', async () => {
    const { DEFAULT_AAR_BASELINE } = await import('../../src/types/satellite');
    expect(DEFAULT_AAR_BASELINE.basis).toBe('planning_estimate');
    // The exact figures are deliberately unchanged — this asserts provenance only.
    expect(DEFAULT_AAR_BASELINE.expert_time_seconds).toBe(95);
    expect(DEFAULT_AAR_BASELINE.average_operator_time_seconds).toBe(165);
  });
});
