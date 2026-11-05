/**
 * W59 — the AAR evaluator-observation DERIVATION, extracted from
 * AfterActionReviewModal.tsx.
 *
 * WHY this split exists: `baselineQualifier` and `buildEvaluatorObservations` were
 * exported from a React component module, so oxlint's `react(only-export-components)`
 * rule (Vite Fast Refresh) reported both and blocked clean hot-reload of the modal.
 * Neither touches React — `baselineQualifier` maps a basis string to a suffix and
 * `buildEvaluatorObservations` templates prose from record fields alone — so they now
 * live in this `.ts` sibling.
 *
 * The honesty contracts are the whole point of this code, so they moved VERBATIM: the
 * W59 (ISS-14) qualifier comment (these figures are SELF-REPORTED PLANNING ESTIMATES,
 * never "ISTRAC standard", and an unknown basis must read as unstated rather than
 * measured) and the FEAT-3 note that the RW-2-specific evaluator prose is emitted ONLY
 * for the RW-2 scenario, never as invented prose for every debrief.
 */
import { AARRecord } from '../../types/satellite';

/**
 * W59 (ISS-14): the display scale shared by the three benchmark bars.
 *
 * This is a RENDERING SCALE, not a threshold and not a claim — every bar is drawn as
 * `value / BENCHMARK_DISPLAY_SCALE_SECONDS`, so the operator's own time and both
 * baselines are directly comparable. It was previously the bare literal `180` repeated
 * at three sites, where a one-character edit could silently make one bar use a
 * different scale than the other two — which would misrepresent the very comparison the
 * panel exists to draw.
 *
 * 180 s is chosen because it comfortably exceeds the planning-estimate average
 * operator time (165 s) so that bar never overflows its track, with headroom above.
 */
export const BENCHMARK_DISPLAY_SCALE_SECONDS = 180;

/**
 * W59 (ISS-14): the user-facing qualifier for whatever a record's
 * `seniorBaselineComparison` actually is.
 *
 * The 95 s / 165 s figures this panel compares against are SELF-REPORTED PLANNING
 * ESTIMATES, not measurements — `src/campaigns/pslv-c59.yaml:14-21` says so and stamps
 * `basis: planning_estimate`, and no measured AAR artifact exists in the repo to
 * support them. Before this function the panel printed "Senior Flight Controller
 * Baseline (ISTRAC standard)", which did two wrong things at once: it dropped the
 * basis qualifier entirely, and it attributed the numbers to ISTRAC on the strength of
 * no artifact whatsoever. Both are removed. The numbers themselves are unchanged.
 *
 * Returned as a short parenthesised suffix so it composes into a label without
 * duplicating the word "basis" at every call site.
 */
export function baselineQualifier(basis: AARRecord['seniorBaselineComparison']['basis']): string {
  switch (basis) {
    case 'planning_estimate':
      return '(planning estimate — not measured)';
    // W59: an absent or unrecognised basis is "unstated", NOT "measured". A future
    // basis value must be added here explicitly with its own wording; it must never
    // fall through to a default that reads as a stronger claim than it is.
    default:
      return '(basis not stated)';
  }
}

// FEAT-3: evaluator observations were hardcoded RW-2 prose shown for EVERY scenario
// (battery/propulsion/star-tracker debriefs all claimed "cold spare RW-4" success).
// Observations are now templated from the actual AARRecord fields only — no invented
// numbers.
//
// W62 (HONESTY-3): the RW-2-specific sentences were REMOVED, not merely scoped. The
// title test (`/reaction wheel/i`) narrowed WHICH run got them but never made them
// TRUE: `AARRecord` carries status, score, reaction time, step counts, `mistakes[]`,
// `telemetryLogCount` and the baseline comparison — and no friction reading, no
// wheel-selection state and no downlink record. So "friction < 0.08", "Successfully
// commanded cold spare RW-4" and "CCSDS S-Band downlink" were unsupported on every
// run that received them, including a "Loss of Vehicle" RW-2 run that asserted a
// successful cold-spare switch. Scoping invented evidence to the right scenario is
// still invented evidence; the honest form is the lines below, each of which quotes a
// record field.
export function buildEvaluatorObservations(record: AARRecord): string[] {
  const mistakes = Array.isArray(record.mistakes) ? record.mistakes : [];
  const reaction = Number.isFinite(record.reactionTimeSeconds)
    ? `${record.reactionTimeSeconds}s`
    : '—';
  // (a) Identify line — scenario subsystem comes from the SCN-<SUBSYS>-NN id token;
  //     title + final status are real record fields.
  const subsystem = /^SCN-([A-Z]+)/.exec(record.scenarioId)?.[1];
  const observations: string[] = [
    subsystem
      ? `Anomaly contained to the ${subsystem} subsystem — scenario "${record.scenarioTitle}" ended in status ${record.status}.`
      : `Scenario "${record.scenarioTitle}" ended in status ${record.status}.`,
    // (b) Data line — actual checklist progress and reaction time from the record.
    `Checklist execution: ${record.stepsCompleted}/${record.totalSteps} steps completed with a ${reaction} reaction time.`,
    // (c) Command discipline — mistakes[] is populated by the sim from real rejected
    //     telecommand counts; show it verbatim, or state zero rejections honestly.
    mistakes.length > 0
      ? `Command validation: ${mistakes.join(' · ')}.`
      : 'Command validation: no telecommands were rejected during the procedure.',
  ];

  return observations;
}