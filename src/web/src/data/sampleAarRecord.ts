import type { AARRecord } from '../types/satellite';
import { DEFAULT_AAR_BASELINE } from '../types/satellite';

/**
 * A worked after-action record, used to show a buyer what the product produces
 * before they have run a rehearsal themselves.
 *
 * WHY THIS EXISTS. The AAR is the artifact that separates OrbitDeck from every
 * anomaly detector in the open-source ecosystem — detection stops at the alarm,
 * this scores the response — and it was invisible until a visitor completed a
 * 600-second terminal count and a full fault exercise. That is a terrible first
 * impression for the one thing the product is actually selling.
 *
 * WHAT KEEPS IT HONEST. This is NOT a real operator's run and it must never be
 * presented as one:
 *
 *  - `isSynthetic: true` is set, which every AAR and certificate surface
 *    already renders as "SYNTHETIC — DEMO RUN" / "NOT A QUALIFICATION"
 *    (AfterActionReviewModal.tsx:134, QualificationCertificateModal.tsx:236).
 *  - `scenarioId` is prefixed `DEMO-` so it can never collide with a library
 *    scenario id and can never be mistaken for a stored real run.
 *  - The baseline carries `basis: 'planning_estimate'`, the same provenance
 *    marker a real run carries, so the qualifier renders here identically.
 *  - The numbers are internally consistent: the operator's time sits inside the
 *    planning-estimate band, the step counts agree, and the mistakes list
 *    matches a `Mission Impaired` status rather than a perfect score.
 *
 * Deliberately NOT a flawless run. A demo showing 100% everywhere teaches a
 * buyer nothing about what the tool measures and reads as marketing; a
 * plausible, imperfect debrief is what an operator recognises as real.
 */
export const SAMPLE_AAR_RECORD: AARRecord = {
  scenarioId: 'DEMO-ADCS-RW2',
  scenarioTitle: 'Reaction Wheel Bearing Degradation (worked example)',
  // Fixed timestamps: this is a fixture, not a live run, and a stable record
  // keeps any snapshot or hash derived from it reproducible.
  startTime: Date.parse('2026-01-01T09:00:00.000Z'),
  endTime: Date.parse('2026-01-01T09:06:48.000Z'),
  durationSeconds: 408,
  status: 'Mission Impaired',
  score: 71,
  reactionTimeSeconds: 46,
  stepsCompleted: 4,
  totalSteps: 5,
  hesitationCount: 2,
  mistakes: [
    'Step 3 (switch to cold spare) attempted before acknowledging the RW-2 overcurrent alarm.',
    'Step 4 procedure opened twice — first attempt abandoned before completion.',
  ],
  seniorBaselineComparison: {
    averageOperatorTimeSeconds: DEFAULT_AAR_BASELINE.average_operator_time_seconds,
    expertTimeSeconds: DEFAULT_AAR_BASELINE.expert_time_seconds,
    userTimeSeconds: 408,
    // Same provenance as a real record — the UI qualifies these as planning
    // estimates, and a demo must not upgrade that to a measurement claim.
    basis: DEFAULT_AAR_BASELINE.basis,
  },
  telemetryLogCount: 5112,
  subsystemIntegrityPcts: {
    adcs: 78,
    eps: 94,
    thermal: 96,
    comms: 100,
  },
  isSynthetic: true,
};
