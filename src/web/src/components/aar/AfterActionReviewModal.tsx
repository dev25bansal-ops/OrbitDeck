import React, { useEffect, useState } from 'react';
import './evidence-report.css';
import { AARRecord } from '../../types/satellite';
import {
  Award, RotateCcw, BarChart3, X, FileText, Database
} from 'lucide-react';
// W59 (A11Y-2): the certificate button's fallback used the synchronous `alert()`, which
// M-4 (`utils/toast.ts`) already replaced repo-wide for exactly this reason — it freezes the
// main thread and is inaccessible. The sibling modal in this folder imports this same
// helper, so the two read identically.
import { showToast } from '../../utils/toast';
import { twinStore } from '../../state/twinStore';
import type { PersistAarResult } from '../../services/aarPersist';

interface AfterActionReviewModalProps {
  record: AARRecord;
  onClose: () => void;
  onRestart: () => void;
  onOpenCertificate?: () => void;
}

/**
 * W59: `baselineQualifier` and `buildEvaluatorObservations` moved VERBATIM to
 * the sibling `aarEvaluatorObservations.ts` — neither touches React, and their
 * presence here made every edit of this modal a Fast Refresh full reload
 * (`react/only-export-components`). They were also re-exported here at first,
 * which re-triggers that same rule rather than silencing it, so
 * `QualificationCertificateModal.tsx` and `CampaignRunner.tsx` now import
 * from the sibling directly.
 */
import { baselineQualifier, buildEvaluatorObservations, BENCHMARK_DISPLAY_SCALE_SECONDS } from './aarEvaluatorObservations';
import { DialogHeader, DialogFooter, DialogShell } from '../layout/ModalChrome';

/**
 * W59 (NAN-2): the sibling `QualificationCertificateModal` fixed this class of defect for
 * the certificate (W59/NAN-1) but this panel was missed, and it renders the same
 * untrusted record fields side by side.
 *
 * Measured, not assumed: a record carrying `adcs: NaN` renders the literal string
 * "NaN%" in the SUBSYSTEM INTEGRITY grid, and a `seniorBaselineComparison` with a
 * non-finite `expertTimeSeconds` produced `width: NaN%` on the baseline bar — an invalid
 * CSS length, so that bar silently rendered at ZERO width while its label read "NaNs".
 * The latter is the worse of the two: an absent measurement was drawn as a complete,
 * correctly-sized comparison, which is precisely the false precision this panel's
 * W59 (ISS-14) work exists to remove.
 *
 * Non-finite readings are DROPPED and reported as "—" with an explicit "no reading"
 * note, never clamped to a real-looking number and never averaged into one. A clamped
 * integrity figure would be a measurement invented from an absent reading, printed on
 * the artifact an operator debriefs on.
 */
const fmtSeconds = (value: number): string => (Number.isFinite(value) ? `${value}s` : '—');
/**
 * Percentage for display.
 *
 * ROUNDED, because the underlying values are not all integers: `adcs` is
 * `meanActiveWheelHealth()` — a mean of per-wheel health, so a real run produces
 * `98.33333333333333`. Rendering that verbatim puts seventeen decimals on the
 * artifact an operator debriefs on and hands to a review board. Measured live
 * 2026-11-30 on a free-play run.
 *
 * Rounded at the DISPLAY layer, not the source: the unrounded value is what the
 * record carries, and `score`/`status` are part of the canonical certificate
 * input — silently changing stored precision would change hashes for records
 * whose bytes were meant to be stable.
 *
 * Non-finite is still dropped to an em dash rather than coerced (W59 NAN-2):
 * an absent measurement must never print as a number.
 */
const fmtPct = (value: number): string => (Number.isFinite(value) ? `${Math.round(value)}%` : '—');

/** Bar fill as a finite 0–100 percentage; a non-finite input renders an EMPTY track. */
const barWidth = (value: number): string =>
  Number.isFinite(value) ? `${Math.min(100, (value / BENCHMARK_DISPLAY_SCALE_SECONDS) * 100)}%` : '0%';

/** True when any of the four integrity readings is unusable, so the panel can say so. */
const hasUnreadableIntegrity = (p: AARRecord['subsystemIntegrityPcts'] | undefined): boolean =>
  !p || Object.values(p).some((v) => !Number.isFinite(v));

export const AfterActionReviewModal: React.FC<AfterActionReviewModalProps> = ({
  record,
  onClose,
  onRestart,
  onOpenCertificate,
}) => {
  /**
   * W59 (NAN-5): the score / elapsed / telemetry readouts on the top banner, as
   * operator-readable strings.
   *
   * These three cells rendered `record.score` / `record.durationSeconds` /
   * `record.telemetryLogCount` RAW, in the JSX. The sibling `QualificationCertificateModal`
   * already guards the SAME fields (`scoreText` / `recoveryText`, NAN-4) and its own suite
   * documents a `score: NaN` record as a reachable shape ("a real risk here" —
   * QualificationCertificateModal.test.tsx, the un-signable-record case). So a NaN-score
   * record printed "NaN / 100" and "NaNs" on the debrief banner while the certificate
   * printed "— / 100" — the two `aar/` surfaces disagreed on the exact NaN contract this
   * folder's W59 work exists to enforce, on the two panels an operator reads back to back.
   * A non-finite value is an ABSENT reading, so it is rendered `—`, matching the
   * certificate field-for-field. `telemetryLogCount` is raw in the certificate too (same
   * class, not a cross-surface disagreement) but is guarded here as well for consistency.
   */
  const scoreText = Number.isFinite(record.score) ? String(record.score) : '—';
  const elapsedText = Number.isFinite(record.durationSeconds) ? `${record.durationSeconds}s` : '—';
  const telemetryText = Number.isFinite(record.telemetryLogCount) ? String(record.telemetryLogCount) : '—';

  /**
   * Durability of THIS run. The AAR used to live only in the store and vanish on
   * reload; `handleScenarioComplete` now POSTs it to the server's durable store,
   * and this line states what actually happened rather than assuming success.
   * `null` means the POST is still in flight (or no record has completed), which
   * is rendered as "saving…" — not as "saved". A reviewer who wants to cite the
   * record needs the stored id, so it is shown when present.
   */
  const [persist, setPersist] = useState<PersistAarResult | null>(() => twinStore.getLastAarPersist());
  useEffect(() => {
    // Re-read on every AAR notification: the POST resolving notifies the same
    // listener set the record does, so this updates in place without a poll.
    return twinStore.subscribeAar(() => setPersist(twinStore.getLastAarPersist()));
  }, []);

  return (
    <DialogShell size="md" className="flex max-h-[92dvh] flex-col overflow-hidden">
        <DialogHeader
          paddingX="7"
          title={(
            <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
              <div className="evidence-kicker flex items-center gap-2"><Award className="size-4 shrink-0" aria-hidden="true" /> Training evidence</div>
              <h2 className="evidence-heading">After-action review</h2>
              <p className="text-sm text-mcc-dim">Scenario: {record.scenarioTitle}</p>
            </div>
          )}
          actions={(
            <button type="button" onClick={onClose} aria-label="Close after-action review" className="od-icon-button shrink-0">
              <X className="size-5" aria-hidden="true" />
            </button>
          )}
        />

        <div className="evidence-body space-y-6">
          <section className="space-y-4" aria-label="Run outcome">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className={`font-semibold ${record.status === 'Recovered' ? 'text-mcc-nominal' : record.status === 'Mission Impaired' ? 'text-mcc-caution' : 'text-mcc-critical'}`}>
                  Status: {record.status}
                </span>
                {record.isSynthetic && (
                  <span className="rounded-md border border-mcc-caution/40 bg-mcc-caution/10 px-2 py-0.5 text-[13px] font-semibold text-mcc-caution">
                    SYNTHETIC — DEMO RUN
                  </span>
                )}
              </div>
              {/* The worked example never uses the current run's write outcome. */}
              <div
                className="text-mcc-dim flex min-w-0 items-center gap-2 text-[13px]"
                aria-live="polite"
                title={record.isSynthetic ? undefined : 'After-action records are written to the server\'s durable store so a reviewer can verify them'}
              >
                {!record.isSynthetic && <Database className="size-4 shrink-0" aria-hidden />}
                {record.isSynthetic ? (
                  <span className="text-mcc-faint">Display only — not stored</span>
                ) : persist === null ? (
                  <span className="text-mcc-faint">Saving record…</span>
                ) : persist.ok ? (
                  <span>
                    Stored run: <strong className="text-mcc-nominal font-mono">{persist.id.slice(0, 8)}</strong>
                  </span>
                ) : (
                  <span className="text-mcc-caution" title={
                    persist.reason === 'no-token'
                      ? 'No gateway session on this deployment, so the record was not written to a server store.'
                      : 'The record could not be written to the server store on this run.'
                  }>
                    {persist.reason === 'no-token' ? 'Not stored (offline)' : 'Not stored (write failed)'}
                  </span>
                )}
              </div>
            </div>
            <dl className="evidence-metrics">
              <div><dt>Operator Readiness Score</dt><dd className="evidence-value text-xl"><span>{scoreText}</span> <span className="text-sm font-normal text-mcc-dim">/ 100</span></dd></div>
              <div><dt>Total elapsed</dt><dd className="evidence-value text-xl">{elapsedText}</dd></div>
              <div><dt>Checklist steps</dt><dd className="evidence-value text-xl">{record.stepsCompleted}/{record.totalSteps}</dd></div>
              <div><dt>Telemetry logged</dt><dd className="evidence-value text-xl">{telemetryText} <span className="text-sm font-normal text-mcc-dim">vectors</span></dd></div>
            </dl>
          </section>

          {/* Benchmark Comparison */}
          <div className="evidence-section space-y-4">
            <h3 className="evidence-section-title flex items-center gap-2">
              <BarChart3 className="size-4" aria-hidden="true" /> Decision time benchmark comparison
            </h3>

            {/* W59 (ISS-14): one basis statement for the whole block, so the two
                baseline rows below cannot be read as measured figures even if a
                caller renders them without their per-row suffix. The numbers are
                the same planning estimates either way — only the labelling changed. */}
            <p className="evidence-note text-[13px] text-mcc-caution">
              Baseline figures are {baselineQualifier(record.seniorBaselineComparison.basis).replace(/^\(|\)$/g, '')}.
              They are the reference point this session's score was computed against, not a measured standard.
            </p>

            <div className="space-y-2">
              <div>
                <div className="mb-1.5 flex items-start justify-between gap-3 text-[13px]">
                  <span className="text-mcc-dim">Your Recovery Time</span>
                  <span className="evidence-value shrink-0 text-mcc-nominal">{fmtSeconds(record.durationSeconds)}</span>
                </div>
                <div className="h-2.5 w-full overflow-hidden rounded-md bg-mcc-void">
                  <div
                    className="h-full bg-mcc-nominal"
                    style={{ width: barWidth(record.durationSeconds) }}
                  />
                </div>
              </div>

              {/* W59 (ISS-14): the label no longer invents an ISTRAC "standard"
                  attribution, and carries the record's own basis qualifier. The
                  baseline is a comparison point the score was computed against, not a
                  published standard this project can cite. */}
              <div>
                <div className="mb-1.5 flex items-start justify-between gap-3 text-[13px]">
                  <span className="text-mcc-dim">
                    Senior Flight Controller Baseline {baselineQualifier(record.seniorBaselineComparison.basis)}
                  </span>
                  <span className="evidence-value shrink-0 text-mcc-info">{fmtSeconds(record.seniorBaselineComparison.expertTimeSeconds)}</span>
                </div>
                <div className="h-2.5 w-full overflow-hidden rounded-md bg-mcc-void">
                  <div
                    className="h-full bg-mcc-info"
                    style={{ width: barWidth(record.seniorBaselineComparison.expertTimeSeconds) }}
                  />
                </div>
              </div>

              {/* W59 (ISS-14): same qualifier — this is the SAME planning estimate as
                  the row above, so it is labelled the same way. The old
                  "(Un-rehearsed PDF training)" parenthetical attributed the average to
                  a training-medium study no artifact in the repo supports; the basis
                  marker that does have support is shown instead. */}
              <div>
                <div className="mb-1.5 flex items-start justify-between gap-3 text-[13px]">
                  <span className="text-mcc-dim">
                    Average Operator {baselineQualifier(record.seniorBaselineComparison.basis)}
                  </span>
                  <span className="evidence-value shrink-0 text-mcc-faint">{fmtSeconds(record.seniorBaselineComparison.averageOperatorTimeSeconds)}</span>
                </div>
                <div className="h-2.5 w-full overflow-hidden rounded-md bg-mcc-void">
                  <div
                    className="h-full bg-mcc-faint"
                    style={{ width: barWidth(record.seniorBaselineComparison.averageOperatorTimeSeconds) }}
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Subsystem Integrity Breakdown */}
          {record.subsystemIntegrityPcts && (
            <div className="evidence-section space-y-3">
              <h3 className="evidence-section-title">Post-recovery subsystem integrity</h3>
              {/* W59 (NAN-2): stated explicitly rather than left implicit, so an operator
                  reading the grid knows a "—" is an absent reading and not a subsystem
                  that measured zero. */}
              {hasUnreadableIntegrity(record.subsystemIntegrityPcts) && (
                <p className="evidence-note text-[13px] text-mcc-caution">
                  At least one subsystem reported no usable reading this session; it is shown
                  as "—" rather than as a number.
                </p>
              )}
              <dl className="evidence-metrics">
                <div><dt>ADCS</dt><dd className="evidence-value">{fmtPct(record.subsystemIntegrityPcts.adcs)}</dd></div>
                <div><dt>EPS power</dt><dd className="evidence-value">{fmtPct(record.subsystemIntegrityPcts.eps)}</dd></div>
                <div><dt>Thermal</dt><dd className="evidence-value">{fmtPct(record.subsystemIntegrityPcts.thermal)}</dd></div>
                <div><dt>Communications</dt><dd className="evidence-value">{fmtPct(record.subsystemIntegrityPcts.comms)}</dd></div>
              </dl>
            </div>
          )}

          {/* Key Observations & Competency Audit — FEAT-3: derived from the record, not hardcoded */}
          <div className="evidence-section space-y-3">
            <h3 className="evidence-section-title">Evaluator observations</h3>
            <ul className="list-disc space-y-2 ps-5 text-mcc-dim marker:text-mcc-faint">
              {buildEvaluatorObservations(record).map((observation, idx) => (
                <li key={`obs-${record.scenarioId}-${idx}`}>{observation}</li>
              ))}
            </ul>
          </div>
        </div>

        {/* Modal Footer */}
        <DialogFooter paddingX="7" gap="gap-2">
          <button
            type="button"
            onClick={(event) => {
              // Focus explicitly BEFORE opening: WebKit/Safari does not focus a
              // button on mouse click (Chromium/Firefox do), and the cert Modal
              // captures `document.activeElement` at mount — after its lazy chunk
              // loads — as its return-focus element. Without this, the capture
              // lands on the AAR dialog container and Escape-close restores
              // focus there instead of back to this button.
              event.currentTarget.focus();
              if (onOpenCertificate) {
                onOpenCertificate();
              } else {
                // W59 (A11Y-2): this fallback called the SYNCHRONOUS `alert()`. That
                // blocks the main thread on an action taken right after a training run,
                // and it is unreachable by keyboard and screen-reader users — while the
                // sibling modal in this very folder (QualificationCertificateModal) had already
                // moved to the non-blocking `showToast` for exactly this reason (M-4:
                // "froze UI, inaccessible").
                //
                // HONESTY NOTE ON THE MESSAGE (the branch was read before it was edited): this
                // branch does NOTHING but notify. No record is written, nothing is
                // encrypted, no workflow is armed — `onOpenCertificate` is absent, so there is
                // no certificate to open and no work that could be reported as done. The old
                // string claimed "encrypted and ready for certification", describing a
                // pipeline this fallback never ran. The replacement states what actually
                // happened, so this is a false-success claim removed, not a failure reworded
                // into a success.
                showToast(
                  'No qualification certificate is available for this session — the certificate viewer could not be opened. Return to Console or re-run the scenario.',
                  'warning',
                );
              }
            }}
            className="od-control od-control-primary"
          >
            <FileText className="size-4" aria-hidden="true" />
            <span>View Official Certificate</span>
          </button>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onRestart}
              className="od-control"
            >
              <RotateCcw className="size-4" aria-hidden="true" />
              <span>Re-run scenario</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="od-control"
            >
              Return to console
            </button>
          </div>
        </DialogFooter>
      </DialogShell>
  );
};
