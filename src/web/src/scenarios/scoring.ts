/**
 * A11 MINOR-8: ONE pure home for the two FDIR AAR scoring models that previously
 * lived inline in two call sites (CampaignOrchestrator.completeCurrentScenario and
 * twinStore.handleScenarioComplete), where a formula change in one place silently
 * diverged from the other.
 *
 * Model 'campaign' — CampaignOrchestrator (time + hesitations only):
 *   score = clamp₀₁₀₀( 100 − 0.5×(elapsed − expert) − 5×hesitations )
 *   Notes: NOT rounded (the campaign UI renders with toFixed(0)); finishing faster
 *   than the expert baseline pushes the raw value above 100, which saturates at 100
 *   (the time term is NOT floored at 0 here — that asymmetry with 'console' is the
 *   models' documented difference, preserved verbatim).
 *
 * Model 'console' — twinStore / live MCC AAR (steps + rejections + health):
 *   score = round( clamp₀₁₀₀( 100 − max(0, 0.5×(elapsed − expert))
 *                 − 5×missedSteps − 10×rejectedCommands + 15×globalHealth/100 ) )
 *
 * RESIDUAL DIVERGENCE (reported for the store wave): twinStore.ts is frozen in this
 * wave, so handleScenarioComplete still INLINES the 'console' formula instead of
 * calling computeFdirScore('console', …). This module is now the canonical home of
 * BOTH formulas and scoring.test.ts pins them against the legacy expressions; when
 * the store wave unfreezes twinStore, replace the inline copy with the call and the
 * divergence disappears. Do not "fix" twinStore from a scenario-domain wave.
 */

export type FdirScoringModel = 'campaign' | 'console';

export interface FdirScoreInput {
  /** Real (or demo-wall-clock) procedure duration in seconds. */
  elapsedSeconds: number;
  /** Senior/expert baseline for this scenario, seconds. */
  expertSeconds: number;
  /** 'campaign' model: hesitation count, −5 pts each. Ignored by 'console'. */
  hesitationCount?: number;
  /** 'console' model: steps not completed, −5 pts each. Ignored by 'campaign'. */
  missedSteps?: number;
  /** 'console' model: rejected uplinks, −10 pts each. Ignored by 'campaign'. */
  rejectedCommands?: number;
  /** 'console' model: twin globalHealth 0–100 → bonus 0–15. Ignored by 'campaign'. */
  globalHealth?: number;
}

/**
 * Clamp to [0, 100]; a non-finite input clamps to 0.
 *
 * AUDIT P2: `Math.max(0, Math.min(100, NaN))` is NaN — the old expression
 * silently propagated a non-finite score into the AAR record, where it
 * compares false against every threshold (so a failed run could read
 * "Recovered") and makes the record un-signable (buildCertificateHashInput
 * throws on non-finite fields by design). NaN scores are a real caller hazard:
 * `expertSeconds` arrives from campaign-authored data and every arithmetic
 * term is caller-supplied. The honest direction is "worst score", not "a
 * number that is simultaneously all and no score" — so non-finite maps to the
 * clamp floor and the value still renders as a number.
 */
const clampScore = (v: number): number => {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(100, v));
};

/** Pure AAR score for the selected model. Deterministic, no side effects. */
export function computeFdirScore(model: FdirScoringModel, input: FdirScoreInput): number {
  if (model === 'campaign') {
    return clampScore(
      100 -
        (input.elapsedSeconds - input.expertSeconds) * 0.5 -
        (input.hesitationCount ?? 0) * 5,
    );
  }
  const timePenalty = Math.max(0, 0.5 * (input.elapsedSeconds - input.expertSeconds));
  const incompletePenalty = 5 * Math.max(0, input.missedSteps ?? 0);
  const rejectionPenalty = 10 * (input.rejectedCommands ?? 0);
  const healthBonus = ((input.globalHealth ?? 0) / 100) * 15;
  return Math.round(
    clampScore(100 - timePenalty - incompletePenalty - rejectionPenalty + healthBonus),
  );
}
