/**
 * S1 (W56): success criteria are actually machine-evaluated and actually covered
 * by the certificate hash.
 *
 * Wave 55's finding was that `successCriteria.ts` had ZERO production consumers
 * and WAVE234's "machine-enforced" claim was false. These tests pin the honest
 * outcome rule (the part that was genuinely absent) and, critically, pin the
 * BACKWARD-COMPATIBILITY property of the hash change: a record with no
 * assessment must serialise byte-identically to the pre-W56 canonicalization, so
 * every certificate hash already issued stays verifiable.
 */
import { describe, expect, it } from 'vitest';
import {
  assessMissionSuccess,
  canonicalAssessment,
  type CriteriaAssessableRecord,
} from '../../shared/successCriteriaWiring.js';
import { buildCertificateHashInput } from '../../shared/aarCanonicalization.js';
import type { CriterionContext, CriteriaState } from '../../shared/successCriteria.js';

// A minimal but structurally real SatelliteState — only the fields the compiled
// predicates actually read. Built here rather than cast from the client type so
// this test does not depend on a file outside src/shared.
function fixture(overrides: Partial<CriteriaState> = {}): CriteriaState {
  return {
    timestamp: 1_000,
    reactionWheels: [
      { id: 2, status: 'nominal', currentDrawAmps: 0.0, temperatureC: 24, speedRpm: 0, targetSpeedRpm: 0 },
    ],
    attitude: { ratesDegS: [0, 0, 0] },
    battery: { busVoltageV: 28, cells: [{ id: 2, currentDrawAmps: 0 }] },
    starTrackers: [{ id: 1, locked: true, trackedStars: 8 }],
    rf: { carrierLock: true },
    propulsion: { tankPressureBar: 15, propellantMassKg: 50 },
    ...overrides,
  } as unknown as CriteriaState;
}

const ctx = (overrides: Partial<CriterionContext> = {}): CriterionContext => ({
  state: fixture(),
  ...overrides,
});

describe('S1: assessMissionSuccess — the honesty rule', () => {
  it('every criterion passing yields the ONLY fully-verified outcome', () => {
    const record: CriteriaAssessableRecord = {
      scenarioId: 'SCN-1',
      successCriteria: ['RW-2 current draw drops to 0.0A'],
    };
    const a = assessMissionSuccess(record, ctx());
    expect(a.outcome).toBe('verified');
    expect(a.verified).toBe(true);
    expect(a.failedCount).toBe(0);
    expect(a.unevaluableCount).toBe(0);
    expect(a.reasons).toEqual([]);
  });

  it('a failed criterion yields not-met, NOT verified', () => {
    const record: CriteriaAssessableRecord = {
      scenarioId: 'SCN-2',
      successCriteria: ['RW-2 current draw drops to 0.0A'],
    };
    const a = assessMissionSuccess(record, ctx({
      state: fixture({
        reactionWheels: [
          { id: 2, status: 'nominal', currentDrawAmps: 0.9, temperatureC: 24, speedRpm: 0, targetSpeedRpm: 0 },
        ],
      } as unknown as Partial<CriteriaState>),
    }));
    expect(a.outcome).toBe('not-met');
    expect(a.verified).toBe(false);
    expect(a.failedCount).toBe(1);
    expect(a.reasons.join(' ')).toContain('failed');
  });

  // The case a naive implementation gets wrong: an empty array trivially satisfies
  // "all criteria passed", which would mint a machine-verified success certificate
  // for a mission that verified nothing at all.
  it('NO criteria yields not-assessed and is NEVER reported as verified', () => {
    const a = assessMissionSuccess({ scenarioId: 'SCN-3', successCriteria: [] }, ctx());
    expect(a.outcome).toBe('not-assessed');
    expect(a.verified).toBe(false);
  });

  it('an ABSENT successCriteria field is likewise not-assessed, not a pass', () => {
    const a = assessMissionSuccess({ scenarioId: 'SCN-4' }, ctx());
    expect(a.outcome).toBe('not-assessed');
    expect(a.verified).toBe(false);
  });

  it('an unevaluable criterion downgrades an otherwise-perfect run to indeterminate', () => {
    const record: CriteriaAssessableRecord = {
      scenarioId: 'SCN-5',
      // Passes, plus one with no telemetry field at all.
      successCriteria: ['RW-2 current draw drops to 0.0A', 'Attitude errors bounded < 0.05°'],
    };
    const a = assessMissionSuccess(record, ctx());
    expect(a.passedCount).toBe(1);
    expect(a.unevaluableCount).toBe(1);
    expect(a.outcome).toBe('indeterminate');
    expect(a.verified).toBe(false);
    expect(a.reasons.join(' ')).toContain('unevaluable');
  });

  it('fails closed when successCriteria is present but not an array', () => {
    const a = assessMissionSuccess(
      { scenarioId: 'SCN-6', successCriteria: 'not an array' as unknown as readonly string[] },
      ctx(),
    );
    expect(a.verified).toBe(false);
    expect(a.outcome).toBe('indeterminate');
    expect(a.reasons.join(' ')).toContain('could not be read');
  });
});

describe('S1: canonicalAssessment is deterministic and collision-resistant', () => {
  it('is stable for identical assessments', () => {
    const record: CriteriaAssessableRecord = {
      scenarioId: 'SCN-7',
      successCriteria: ['RW-2 current draw drops to 0.0A'],
    };
    expect(canonicalAssessment(assessMissionSuccess(record, ctx())))
      .toBe(canonicalAssessment(assessMissionSuccess(record, ctx())));
  });

  it('differs when the outcome differs', () => {
    const pass = canonicalAssessment(assessMissionSuccess(
      { scenarioId: 'X', successCriteria: ['RW-2 current draw drops to 0.0A'] },
      ctx(),
    ));
    const fail = canonicalAssessment(assessMissionSuccess(
      { scenarioId: 'X', successCriteria: ['RW-2 current draw drops to 0.0A'] },
      ctx({
        state: fixture({
          reactionWheels: [
            { id: 2, status: 'nominal', currentDrawAmps: 0.9, temperatureC: 24, speedRpm: 0, targetSpeedRpm: 0 },
          ],
        } as unknown as Partial<CriteriaState>),
      }),
    ));
    expect(pass).not.toBe(fail);
  });

  // Prose reasons are deliberately excluded: rewording an error message must not
  // invalidate a signed certificate. The machine facts must still be covered.
  it('excludes human-facing reasons but keeps the machine facts', () => {
    const a = assessMissionSuccess(
      { scenarioId: 'X', successCriteria: ['RW-2 current draw drops to 0.0A'] },
      ctx(),
    );
    const canonical = canonicalAssessment(a);
    expect(canonical).not.toContain('reasons');
    expect(canonical).toContain('"outcome":"verified"');
    expect(canonical).toContain('RW-2 current draw drops to 0.0A=pass');
  });
});

describe('S1: the assessment is covered by the certificate hash', () => {
  const base: Record<string, unknown> = {
    scenarioId: 'SCN-8',
    scenarioTitle: 'RW bearing degradation',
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

  // BACKWARD COMPATIBILITY, verified rather than assumed: no `successAssessment`
  // key means the canonical JSON must be byte-identical to the pre-W56 form, so
  // every certificate hash already issued stays verifiable. This is the assertion
  // that would break if the field were emitted as `null` or placed mid-object.
  it('leaves a record with NO assessment byte-identical to the legacy form', () => {
    const input = buildCertificateHashInput(base, 'OD-CERT-1');
    expect(input).toBe(
      '{"certNumber":"OD-CERT-1","scenarioId":"SCN-8","scenarioTitle":"RW bearing degradation",' +
      '"startTime":1000,"endTime":91000,"durationSeconds":90,"status":"Recovered","score":91,' +
      '"reactionTimeSeconds":8,"stepsCompleted":4,"totalSteps":4,"telemetryLogCount":512}',
    );
    expect(input).not.toContain('successAssessment');
  });

  // aarCanonicalization.ts:92-98 claims "Normalising per field (rather than
  // stringifying the whole object) is what makes the encoding injective" and
  // describes EXACTLY this collision: two records whose `score` is NaN vs null
  // would otherwise hash byte-identically, and "a signed qualification
  // certificate is re-issuable over that hash". But normalizeHashField was only
  // applied to 7 of the 9 numeric fields — startTime and endTime (both `number`
  // in AARRecord, satellite.ts:310-311) were passed raw to JSON.stringify, which
  // maps NaN -> null. So the injectivity the comment promises was only half
  // applied: the very collision it warns about was still live for the two fields
  // it was never extended to. Two DISTINCT records must not sign to the same
  // bytes. The file's documented remedy is fail-closed: a non-finite field
  // THROWS ("a throw is fail-closed and cannot be signed over"), so the NaN
  // record is rejected outright rather than coerced to the null record's bytes.
  it('a non-finite startTime/endTime is rejected, not coerced to null (no byte-identical hash collision)', () => {
    // The collision as it shipped: NaN and null produced the SAME string.
    const nullStart = buildCertificateHashInput({ ...base, startTime: null }, 'OD-CERT-1');
    const nullEnd = buildCertificateHashInput({ ...base, endTime: null }, 'OD-CERT-1');
    expect(nullStart).toBeTypeOf('string');
    expect(nullEnd).toBeTypeOf('string');

    // The fail-closed behaviour the file documents: a NaN field cannot be signed.
    expect(() => buildCertificateHashInput({ ...base, startTime: Number.NaN }, 'OD-CERT-1'))
      .toThrow(/non-finite value in field 'startTime'/);
    expect(() => buildCertificateHashInput({ ...base, endTime: Number.NaN }, 'OD-CERT-1'))
      .toThrow(/non-finite value in field 'endTime'/);
  });

  it('changes the hash when an assessment IS present', () => {
    const record: CriteriaAssessableRecord = {
      scenarioId: 'SCN-8',
      successCriteria: ['RW-2 current draw drops to 0.0A'],
    };
    const withAssessment = buildCertificateHashInput(
      { ...base, successAssessment: canonicalAssessment(assessMissionSuccess(record, ctx())) },
      'OD-CERT-1',
    );
    expect(withAssessment).not.toBe(buildCertificateHashInput(base, 'OD-CERT-1'));
    expect(withAssessment).toContain('successAssessment');
  });

  it('different verdicts produce different hashes (criteria are really covered)', () => {
    const good = canonicalAssessment(assessMissionSuccess(
      { scenarioId: 'SCN-8', successCriteria: ['RW-2 current draw drops to 0.0A'] },
      ctx(),
    ));
    const bad = canonicalAssessment(assessMissionSuccess(
      { scenarioId: 'SCN-8', successCriteria: [] },
      ctx(),
    ));
    expect(good).not.toBe(bad);
  });
});