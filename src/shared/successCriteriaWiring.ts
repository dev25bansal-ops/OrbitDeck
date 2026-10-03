/**
 * S1 (W56): the MISSING LINK between `success_criteria` and the certificate.
 *
 * THE GAP THIS CLOSES, stated precisely. Wave 55 found that
 * `src/shared/successCriteria.ts` had ZERO production consumers — only its own
 * test imported it — while WAVE234's report claimed "success criteria are now
 * machine-enforced". That claim was FALSE as shipped. The evaluator existed, was
 * correct, was exhaustively unit-tested, and was never called by anything that
 * runs a mission. A "Qualification Certificate of FDIR Operational Competency"
 * was issued with no machine evaluation of any stated pass condition, and
 * `aarCanonicalization.ts` carried no criteria field, so nothing about the
 * criteria was even covered by the signed hash.
 *
 * WHY A SEPARATE MODULE. `successCriteria.ts` is a PURE evaluator: it needs a
 * telemetry snapshot to say anything, and no snapshot exists at the moment an AAR
 * is filed. This module owns the part that was actually missing — deciding what a
 * mission's success MEANS when the evidence is a mix of pass / fail / unevaluable,
 * and reducing that to a single hashable fact. It imports the evaluator; the
 * evaluator does not import it. No store, no clock, no singletons: the caller
 * injects both the criteria text and the telemetry context, which is what makes
 * this unit-testable without a running server.
 *
 * THE HONESTY RULE, which is the whole point.
 *   - `unevaluable` is NOT a pass. A criterion whose telemetry field does not
 *     exist cannot be satisfied by ignoring it.
 *   - An AAR with NO criteria is `not-assessed`, NEVER `pass`. This is the case a
 *     naive implementation gets wrong: `criteria.length === 0` trivially
 *     satisfies "every criterion passed", so an empty array would have minted a
 *     machine-verified success certificate for a mission that verified nothing.
 *   - Any unevaluable criterion downgrades an otherwise-perfect run to
 *     `indeterminate`. We cannot honestly sign "met every stated condition" when
 *     we could not read one of them.
 *
 * Everything here is deterministic and side-effect free, so the caller may compute
 * the assessment BEFORE the certificate is rendered and the hash will be stable.
 */
import { evaluateScenario, type CriterionContext, type ScenarioCriteriaResult } from './successCriteria.js';

/**
 * Minimal structural view of the fields this module reads. Deliberately NOT an
 * import of `AARRecord` from src/web: that type lives outside src/shared, and
 * coupling the shared evaluator to the client record shape would make the
 * assessment depend on a file this folder does not own. Structural typing means
 * a real `AARRecord` satisfies it structurally with no cast, while a test can
 * build one in three lines.
 */
export interface CriteriaAssessableRecord {
  /** The pack's stated pass conditions, verbatim (`success_criteria`). */
  successCriteria?: readonly string[];
  /** Scenario identity — recorded in the assessment so a hash binds the run. */
  scenarioId?: string;
}

export type MissionSuccessOutcome =
  /** Every stated criterion was evaluated AND met. The only fully-verified state. */
  | 'verified'
  /** At least one criterion was definitively NOT met. */
  | 'not-met'
  /**
   * No criteria were recorded at all. NOT a pass: an empty list verifies nothing,
   * and reporting `verified` here would let a criteria-free mission carry a
   * machine-verified success certificate.
   */
  | 'not-assessed'
  /**
   * Nothing failed, but at least one criterion could not be evaluated (no
   * telemetry field, no history, or a predicate that threw). The run is neither a
   * proven success nor a proven failure.
   */
  | 'indeterminate';

export interface MissionSuccessAssessment {
  scenarioId: string;
  outcome: MissionSuccessOutcome;
  /** True only for `verified` — the single boolean a certificate may claim. */
  verified: boolean;
  passedCount: number;
  failedCount: number;
  unevaluableCount: number;
  /** Criterion text → machine verdict. Carried so the hash covers WHICH claims. */
  results: ReadonlyArray<{ criterion: string; status: string }>;
  /** Why the outcome is not `verified`. Empty when it is. Operator-facing. */
  reasons: readonly string[];
}

/**
 * Reduce one scenario's criteria evaluation to a single honest outcome.
 *
 * `ctx` is the telemetry context for the mission; it is required even when the
 * criteria list is empty so callers cannot accidentally skip building evidence.
 */
export function assessMissionSuccess(
  record: CriteriaAssessableRecord,
  ctx: CriterionContext,
): MissionSuccessAssessment {
  const scenarioId = record.scenarioId ?? '';
  const criteria = record.successCriteria ?? [];

  // Fail closed on a malformed record rather than hashing `undefined` into a
  // success claim: a non-array `successCriteria` is not "no criteria", it is a
  // broken record, and silently treating it as empty would report `not-assessed`
  // for something we simply failed to read.
  if (record.successCriteria !== undefined && !Array.isArray(record.successCriteria)) {
    return {
      scenarioId,
      outcome: 'indeterminate',
      verified: false,
      passedCount: 0,
      failedCount: 0,
      unevaluableCount: 0,
      results: [],
      reasons: ['record.successCriteria is present but not an array — criteria could not be read'],
    };
  }

  if (criteria.length === 0) {
    return {
      scenarioId,
      outcome: 'not-assessed',
      verified: false,
      passedCount: 0,
      failedCount: 0,
      unevaluableCount: 0,
      results: [],
      reasons: ['no success_criteria recorded — nothing was machine-verified'],
    };
  }

  const evaluation: ScenarioCriteriaResult = evaluateScenario(criteria, ctx);
  const results = evaluation.results.map((r) => ({
    criterion: r.criterion,
    status: r.verdict.status,
  }));

  // An `unevaluable` verdict carries a `reason` instead of `observed`/`detail`;
  // it is captured into `reasons` so the certificate can never show a green
  // result without the reader being able to see which claim was unread.
  const reasons: string[] = [];
  for (const r of evaluation.results) {
    if (r.verdict.status === 'unevaluable') {
      reasons.push(`unevaluable: ${r.criterion} (${r.verdict.reason})`);
    } else if (r.verdict.status === 'fail') {
      reasons.push(`failed: ${r.criterion} (${r.verdict.detail})`);
    }
  }

  let outcome: MissionSuccessOutcome;
  if (evaluation.failedCount > 0) {
    outcome = 'not-met';
  } else if (evaluation.unevaluableCount > 0) {
    outcome = 'indeterminate';
  } else {
    // `evaluateScenario.allPassed` additionally requires results.length > 0,
    // which holds here, so this is a genuine every-criterion-passed result.
    outcome = evaluation.allPassed ? 'verified' : 'indeterminate';
  }

  return {
    scenarioId,
    outcome,
    verified: outcome === 'verified',
    passedCount: evaluation.passedCount,
    failedCount: evaluation.failedCount,
    unevaluableCount: evaluation.unevaluableCount,
    results,
    reasons,
  };
}

/**
 * Canonical, deterministic string for the certificate hash.
 *
 * Why a canonical form rather than the raw object: `JSON.stringify` key order is
 * what `aarCanonicalization.ts` is built to control, and this string becomes ONE
 * field of that canonical input. Fixed key order here means the assessment
 * contributes a stable, comparable substring.
 *
 * `reasons` is DELIBERATELY EXCLUDED. Reasons are human-facing prose that changes
 * wording whenever the evaluator is improved, and a certificate hash must not be
 * invalidated by an editor rewording an error message. The machine-relevant facts
 * — the outcome, the counts, and each criterion's status — are all included, and
 * two different outcomes can never collide.
 */
export function canonicalAssessment(assessment: MissionSuccessAssessment): string {
  return JSON.stringify({
    outcome: assessment.outcome,
    verified: assessment.verified,
    passed: assessment.passedCount,
    failed: assessment.failedCount,
    unevaluable: assessment.unevaluableCount,
    // Sorted so re-ordering the authored criteria list cannot change the hash
    // while the same set of claims was evaluated.
    results: [...assessment.results]
      .map((r) => `${r.criterion}=${r.status}`)
      .sort(),
  });
}