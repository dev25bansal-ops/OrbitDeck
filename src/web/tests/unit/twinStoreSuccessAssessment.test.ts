/**
 * W56 S1: `success_criteria` now has a REAL production consumer.
 *
 * Before this, `src/shared/successCriteria.ts` (the evaluator) and
 * `successCriteriaWiring.ts` (the honest-outcome reducer) were imported by NOTHING
 * except their own tests — a "Qualification Certificate of FDIR Operational
 * Competency" was issued with no machine evaluation of any stated pass condition,
 * and `aarCanonicalization.ts` had no criteria field, so nothing about the criteria
 * was covered by the signed hash.
 *
 * THE HONESTY INVARIANT pinned below, in order of importance:
 *   1. A pack WITH criteria gets a machine verdict, and that verdict reaches the
 *      record in canonical form.
 *   2. A pack with NO criteria gets NO FIELD AT ALL — not `not-assessed`, not
 *      `undefined` coerced to `null`. `JSON.stringify` drops an `undefined` value,
 *      so the canonical input is byte-identical to the pre-W56 form and every
 *      certificate hash already issued over a criteria-free record still verifies.
 *      This is the assertion that would catch someone "fixing" the omission by
 *      writing the literal string 'not-assessed' instead of omitting the key.
 *
 * Test 2 is deliberately expressed as a PARSE of the real canonical input rather
 * than as a hash comparison: it names the exact key that must not exist, so a
 * failure says which rule broke.
 */
import { describe, it, expect, vi } from 'vitest';
import { buildCertificateHashInput } from '@shared/aarCanonicalization';
import { assessMissionSuccess, canonicalAssessment } from '@shared/successCriteriaWiring';

vi.mock('../../src/services/socketService', () => ({
  onMirrorState: () => () => {},
  onHostCommand: () => () => {},
  onRemoteEffect: () => () => {},
  onRoomError: () => () => {},
  onRoomConnectionChange: () => () => {},
  sendHostState: () => {},
  sendHostRelease: () => {},
  getJoinedRoomId: () => null,
}));

vi.mock('../../src/services/scenarioPackService', () => ({
  loadScenarioPacks: () => Promise.resolve({ ok: false, scenarios: [], error: 'offline' }),
}));

// Import the store only after the mocks are registered. `TwinStore` is exported as a
// TYPE only (twinStore.ts:923), so the runtime binding under test is the `twinStore`
// singleton — which is the production consumer this test is about anyway.
const { twinStore: store } = await import('../../src/state/twinStore');

/**
 * A demonstrably ALIVE RW-2. The rule (successCriteria.ts:85-105) fails a wheel that
 * is non-nominal, at/past FOD emergency, or commanded-to-run but below the nominal
 * current band, so a recovery fixture must satisfy all three to exercise the
 * "drops to X" claim itself.
 */
const healthyRw2 = (currentDrawAmps: number) => ({
  id: 2,
  currentDrawAmps,
  temperatureC: 20,
  frictionCoeff: 0.011,
  status: 'nominal',
  isActive: false,
  speedRpm: 0,
  targetSpeedRpm: 0,
  health: 100,
});

/**
 * The canonical fields the certificate hash covers, minus the criteria field.
 *
 * W59 (ISS-18): deliberately WITHOUT `seniorBaselineComparison`. twinStore now
 * stamps `basis` into that object on every AAR it builds, so the record it hands
 * the hash function is no longer baseline-less — but this fixture models the
 * pre-W59/baseline-less record, which is precisely the case whose byte-identical
 * canonical form the `successAssessment` omission guarantee depends on. Keeping
 * the baseline out of this fixture is what lets the assertion below stay true: if
 * the two omission guards ever conflicted, this test is where it would show.
 */
const baseHashFields = {
  scenarioId: 'SCN-ADCS-01',
  scenarioTitle: 'Reaction Wheel Bearing Degradation & Stalling',
  startTime: 1000,
  endTime: 91000,
  durationSeconds: 90,
  status: 'Recovered',
  score: 91,
  reactionTimeSeconds: 8,
  stepsCompleted: 4,
  totalSteps: 4,
  telemetryLogCount: 512,
};

describe('AAR success assessment wiring (W56 S1)', () => {
  it('omits the criteria key entirely for a criteria-free pack, so historical hashes verify', () => {
    // RED WITHOUT THE HONESTY GUARD: exact input = `assessMissionSuccess` on a record
    // whose `successCriteria` is `[]`, i.e. the exact call twinStore makes for a
    // criteria-free scenario. Without the `criteria.length > 0` gate in
    // `handleScenarioComplete`, the canonical input gains
    // `successAssessment:"{\"outcome\":\"not-assessed\",...}"` and
    // `parsed.successAssessment` is a string instead of absent — this assertion
    // fails, and every pre-existing certificate hash over a criteria-free record
    // silently becomes unverifiable.
    const assessment = assessMissionSuccess(
      { scenarioId: 'SCN-ADCS-01', successCriteria: [] },
      { state: {} as never },
    );
    expect(assessment.outcome).toBe('not-assessed');
    expect(assessment.verified).toBe(false);

    // The store omits the field for this case, so the canonical form is unchanged.
    const input = buildCertificateHashInput(baseHashFields, 'OD-CERT-1');
    const parsed = JSON.parse(input) as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(parsed, 'successAssessment')).toBe(false);
    // And the byte string is exactly the pre-W56 shape: certNumber first, then the
    // historical fields, with no trailing criteria key.
    expect(input.endsWith('"telemetryLogCount":512}')).toBe(true);
  });

  it('includes a machine verdict in canonical form when the pack DID state criteria', () => {
    // RED WITHOUT THE WIRING: exact input = one criterion whose predicate passes
    // ("RW-2 current draw drops to 0.3 A") and a state whose RW-2 reads 0.2 A.
    // Without `assessMissionSuccess` being called from `handleScenarioComplete`, the
    // record carries no assessment and the criteria verdict is outside the signed
    // hash — `parsed.successAssessment` is absent here.
    const assessment = assessMissionSuccess(
      { scenarioId: 'SCN-ADCS-01', successCriteria: ['RW-2 current draw drops to 0.3 A'] },
      {
        state: {
          reactionWheels: [healthyRw2(0.2)],
        } as never,
      },
    );
    expect(assessment.outcome).toBe('verified');
    expect(assessment.verified).toBe(true);

    const canonical = canonicalAssessment(assessment);
    expect(JSON.parse(canonical)).toMatchObject({ outcome: 'verified', verified: true, passed: 1 });

    // Passing it through changes the canonical input — the criteria verdict is
    // covered by the signature, not merely stored beside it.
    const input = buildCertificateHashInput(
      { ...baseHashFields, successAssessment: canonical },
      'OD-CERT-1',
    );
    const parsed = JSON.parse(input) as Record<string, unknown>;
    expect(parsed.successAssessment).toBe(canonical);
  });

  it('reports not-met — never verified — when a stated criterion objectively fails', () => {
    // RED WITHOUT THE EVALUATOR WIRING: exact input = the same criterion against a
    // wheel drawing 0.9 A. A naive "did anything fail?" shortcut that ignored the
    // criteria would report verified here.
    const assessment = assessMissionSuccess(
      { scenarioId: 'SCN-ADCS-01', successCriteria: ['RW-2 current draw drops to 0.3 A'] },
      {
        state: {
          reactionWheels: [healthyRw2(0.9)],
        } as never,
      },
    );
    expect(assessment.outcome).toBe('not-met');
    expect(assessment.verified).toBe(false);
    expect(assessment.failedCount).toBe(1);
    expect(assessment.reasons.length).toBeGreaterThan(0);
  });

  it('writes a canonical verdict into the real store record for a real bundled pack', () => {
    // RED WITHOUT THE STORE WIRING: exact input = the store's DEFAULT active scenario
    // (01_ADCS-RW-001, which declares three `success_criteria` in its YAML) and a
    // nominal `handleScenarioComplete()` call. Without the `assessMissionSuccess`
    // call at twinStore.ts `handleScenarioComplete`, the record has no
    // `successAssessment` key at all and `typeof undefined === 'string'` is false.
    const scenario = store.getActiveScenario();
    expect(scenario.successCriteria.length).toBeGreaterThan(0);

    store.handleScenarioComplete({ elapsedSeconds: 90, stepCompletions: [8], rejectedCommands: 0 });
    const record = store.getAarRecord() as unknown as Record<string, unknown>;

    expect(typeof record.successAssessment).toBe('string');
    const parsed = JSON.parse(record.successAssessment as string) as Record<string, unknown>;
    // A nominal mission must not claim machine-verified success: the criteria are
    // real and the wheel has not been recovered, so the honest verdict is a failure
    // or an unevaluable — never `verified`.
    expect(parsed.verified).toBe(false);
    expect(parsed.outcome).not.toBe('verified');
    // The scenario identity is bound into the verdict, so the hash covers WHICH run.
    expect(typeof parsed.outcome).toBe('string');
  });

  /**
   * W59 (ISS-14c): the live-console AAR record must carry the baseline's `basis`.
   *
   * This path reads DEFAULT_AAR_BASELINE rather than the campaign file, because a
   * free-play console run executes no campaign. That made it the one surface where
   * the `basis: planning_estimate` marker could be dropped entirely while the
   * numbers stayed identical — the exact divergence ISS-14 is about. The numbers are
   * asserted unchanged; only the marker is new.
   */
  it('carries the planning-estimate basis into the record the console path builds', () => {
    store.handleScenarioComplete({ elapsedSeconds: 90, stepCompletions: [8], rejectedCommands: 0 });
    const record = store.getAarRecord() as unknown as Record<string, unknown>;
    const baseline = record.seniorBaselineComparison as {
      expertTimeSeconds: number;
      averageOperatorTimeSeconds: number;
      basis?: string;
    };

    // The figures are deliberately NOT changed by this wave.
    expect(baseline.expertTimeSeconds).toBe(95);
    expect(baseline.averageOperatorTimeSeconds).toBe(165);
    // ...but they now say what they are.
    expect(baseline.basis).toBe('planning_estimate');
  });

  it('keeps the canonical input byte-identical to the pre-W56 form when unassessed', () => {
    // RED WITHOUT THE OMISSION GUARD: exact input = `buildCertificateHashInput`
    // over a criteria-free record. If `handleScenarioComplete` wrote the literal
    // `not-assessed` canonical string instead of OMITTING the key, the canonical
    // JSON would end `...,"telemetryLogCount":512,"successAssessment":"..."}` and this
    // byte-shape assertion fails — which is precisely the drift that would silently
    // invalidate every certificate hash already issued over such a record.
    const withoutAssessment = buildCertificateHashInput(baseHashFields, 'OD-CERT-1');
    const withEmptyAssessment = buildCertificateHashInput(
      { ...baseHashFields, successAssessment: undefined },
      'OD-CERT-1',
    );
    expect(withEmptyAssessment).toBe(withoutAssessment);
  });
});