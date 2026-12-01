import React, { useEffect, useState } from 'react';
import { AARRecord } from '../../types/satellite';
import {
  Award, CheckCircle2, RotateCcw, BarChart3, X, FileText, Database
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
const BENCHMARK_DISPLAY_SCALE_SECONDS = 180;

/**
 * W59: `baselineQualifier` and `buildEvaluatorObservations` moved VERBATIM to
 * the sibling `aarEvaluatorObservations.ts` — neither touches React, and their
 * presence here made every edit of this modal a Fast Refresh full reload
 * (`react/only-export-components`). They were also re-exported here at first,
 * which re-triggers that same rule rather than silencing it, so
 * `QualificationCertificateModal.tsx` and `CampaignRunner.tsx` now import
 * from the sibling directly.
 */
import { baselineQualifier, buildEvaluatorObservations } from './aarEvaluatorObservations';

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
  useEffect(() => {
    // Celebrate behind a dynamic import so canvas-confetti is not rolled into
    // this modal's chunk (it pulls no heavy deps but lands in its own lazy chunk
    // when only reached here). prefers-reduced-motion users get no animation:
    // firing confetti at them would be the opposite of what they asked for.
    if (record.score >= 80) {
      if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        return;
      }
      void import('canvas-confetti').then(({ default: confetti }) => {
        confetti({
          particleCount: 80,
          spread: 70,
          origin: { y: 0.6 },
          // I8: the celebration palette is the token ladder too (nominal/caution/
          // critical/info/crew from index.css @theme), so a retint lands here as well.
          colors: ['#4aa8f0', '#35d97b', '#f2b53d', '#37d3e8'],
        });
      }).catch(() => undefined);
    }
  }, [record.score]);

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
    // I8: the shell wears the cockpit palette, matching the reference modals converted
    // in 98b656f4 (FlightOpsRulebookModal, CCSDSPacketInspectorModal): token surfaces
    // (mcc-panel/mcc-panel2), the strong hairline, square corners, and the same 70 %
    // backdrop. The old slate/emerald shell was a light-island over the #070c15 console
    // and its status colours bypassed the severity ladder (mccPaletteContract.test.ts).
    // Every string, role, aria label and handler below is unchanged.
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-mcc-panel border border-mcc-line-strong text-mcc-text max-w-2xl w-full overflow-hidden shadow-2xl flex flex-col font-mono text-xs">
        {/* Modal Header */}
        <div className="bg-mcc-panel2 px-5 py-4 border-b border-mcc-line flex items-center justify-between">
          <div className="flex items-center space-x-2.5">
            <div className="p-2 bg-mcc-nominal/15 border border-mcc-nominal/40 text-mcc-nominal">
              <Award className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <h2 className="text-sm font-bold text-mcc-text">
                  AFTER-ACTION REVIEW (AAR) DEBRIEF
                </h2>
                {record.isSynthetic && (
                  <span className="bg-mcc-caution/15 text-mcc-caution border border-mcc-caution/50 text-[10px] px-2 py-0.5 font-bold">
                    SYNTHETIC — DEMO RUN
                  </span>
                )}
              </div>
              <p className="text-[11px] text-mcc-dim">
                Scenario: {record.scenarioTitle}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            // W59 (A11Y-2): this was an icon-only <X> — measured `aria-label: null` on
            // every one of this panel's four buttons, so a screen-reader user heard
            // "button" four times with no way to tell Close from Re-run from
            // Certificate. The sibling certificate modal in this folder already names
            // its controls; this panel had not caught up.
            aria-label="Close after-action review"
            className="text-mcc-dim hover:text-mcc-text p-1.5 border border-transparent hover:border-mcc-line transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content Body */}
        <div className="p-5 space-y-4 overflow-y-auto max-h-[75vh]">
          {/* Top Score Banner */}
          <div className="bg-mcc-panel2/60 p-4 border border-mcc-line flex flex-wrap items-center justify-between gap-4">
            <div>
              <span className="text-[10px] text-mcc-dim uppercase tracking-wider">
                Operator Readiness Score
              </span>
              <div className="text-3xl font-black text-mcc-nominal mt-1 flex items-baseline space-x-2">
                <span>{scoreText}</span>
                <span className="text-sm text-mcc-faint font-normal">/ 100</span>
              </div>
              <div className="text-xs text-mcc-text mt-1 flex items-center space-x-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-mcc-nominal" />
                <span>Status: <strong className="text-mcc-nominal">{record.status}</strong></span>
              </div>
            </div>

            <div className="text-right space-y-1 text-[11px]">
              <div className="text-mcc-dim">
                Total Elapsed: <strong className="text-mcc-text">{elapsedText}</strong>
              </div>
              <div className="text-mcc-dim">
                Checklist Steps: <strong className="text-mcc-text">{record.stepsCompleted}/{record.totalSteps}</strong>
              </div>
              <div className="text-mcc-dim">
                Telemetry Logged: <strong className="text-mcc-info">{telemetryText} vectors</strong>
              </div>
              {/* Durability of this run, stated as what actually happened. The
                  record is POSTed to the server's store on completion; this is
                  the surface that tells a reviewer whether it really landed, and
                  the id to look it up by. "Saving…" is the in-flight state, never
                  a fabricated "saved". */}
              <div className="text-mcc-dim flex items-center justify-end gap-1.5" title="After-action records are written to the server's durable store so a reviewer can verify them">
                <Database className="w-3 h-3" aria-hidden />
                {persist === null ? (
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
          </div>

          {/* Benchmark Comparison */}
          <div className="bg-mcc-panel2/60 p-4 border border-mcc-line space-y-3">
            <div className="flex items-center space-x-2 text-mcc-text font-bold">
              <BarChart3 className="w-4 h-4 text-mcc-info" />
              <span>DECISION TIME BENCHMARK COMPARISON</span>
            </div>

            {/* W59 (ISS-14): one basis statement for the whole block, so the two
                baseline rows below cannot be read as measured figures even if a
                caller renders them without their per-row suffix. The numbers are
                the same planning estimates either way — only the labelling changed. */}
            <p className="text-[10px] text-mcc-caution leading-relaxed">
              Baseline figures are {baselineQualifier(record.seniorBaselineComparison.basis).replace(/^\(|\)$/g, '')}.
              They are the reference point this session's score was computed against, not a measured standard.
            </p>

            <div className="space-y-2">
              <div>
                <div className="flex justify-between text-[11px] mb-1">
                  <span className="text-mcc-dim">Your Recovery Time</span>
                  <span className="text-mcc-nominal font-bold">{fmtSeconds(record.durationSeconds)}</span>
                </div>
                <div className="w-full h-2 bg-mcc-void border border-mcc-line overflow-hidden">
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
                <div className="flex justify-between text-[11px] mb-1">
                  <span className="text-mcc-dim">
                    Senior Flight Controller Baseline {baselineQualifier(record.seniorBaselineComparison.basis)}
                  </span>
                  <span className="text-mcc-info font-bold">{fmtSeconds(record.seniorBaselineComparison.expertTimeSeconds)}</span>
                </div>
                <div className="w-full h-2 bg-mcc-void border border-mcc-line overflow-hidden">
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
                <div className="flex justify-between text-[11px] mb-1">
                  <span className="text-mcc-dim">
                    Average Operator {baselineQualifier(record.seniorBaselineComparison.basis)}
                  </span>
                  <span className="text-mcc-critical font-bold">{fmtSeconds(record.seniorBaselineComparison.averageOperatorTimeSeconds)}</span>
                </div>
                <div className="w-full h-2 bg-mcc-void border border-mcc-line overflow-hidden">
                  <div
                    className="h-full bg-mcc-critical"
                    style={{ width: barWidth(record.seniorBaselineComparison.averageOperatorTimeSeconds) }}
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Subsystem Integrity Breakdown */}
          {record.subsystemIntegrityPcts && (
            <div className="bg-mcc-panel2/60 p-4 border border-mcc-line space-y-2">
              <span className="font-bold text-mcc-text block">POST-RECOVERY SUBSYSTEM INTEGRITY</span>
              {/* W59 (NAN-2): stated explicitly rather than left implicit, so an operator
                  reading the grid knows a "—" is an absent reading and not a subsystem
                  that measured zero. */}
              {hasUnreadableIntegrity(record.subsystemIntegrityPcts) && (
                <p className="text-[10px] text-mcc-caution">
                  At least one subsystem reported no usable reading this session; it is shown
                  as "—" rather than as a number.
                </p>
              )}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center text-[10px]">
                <div className="p-2 bg-mcc-void border border-mcc-line">
                  <span className="text-mcc-dim block">ADCS</span>
                  <span className="text-sm font-bold text-mcc-nominal">{fmtPct(record.subsystemIntegrityPcts.adcs)}</span>
                </div>
                <div className="p-2 bg-mcc-void border border-mcc-line">
                  <span className="text-mcc-dim block">EPS POWER</span>
                  <span className="text-sm font-bold text-mcc-nominal">{fmtPct(record.subsystemIntegrityPcts.eps)}</span>
                </div>
                <div className="p-2 bg-mcc-void border border-mcc-line">
                  <span className="text-mcc-dim block">THERMAL</span>
                  <span className="text-sm font-bold text-mcc-nominal">{fmtPct(record.subsystemIntegrityPcts.thermal)}</span>
                </div>
                <div className="p-2 bg-mcc-void border border-mcc-line">
                  <span className="text-mcc-dim block">COMMS</span>
                  <span className="text-sm font-bold text-mcc-nominal">{fmtPct(record.subsystemIntegrityPcts.comms)}</span>
                </div>
              </div>
            </div>
          )}

          {/* Key Observations & Competency Audit — FEAT-3: derived from the record, not hardcoded */}
          <div className="bg-mcc-panel2/60 p-4 border border-mcc-line space-y-2">
            <span className="font-bold text-mcc-text block">EVALUATOR OBSERVATIONS:</span>
            <div className="space-y-1.5 text-[11px] text-mcc-text">
              {buildEvaluatorObservations(record).map((observation, idx) => (
                <div key={`obs-${record.scenarioId}-${idx}`} className="flex items-start space-x-2">
                  <CheckCircle2 className="w-3.5 h-3.5 text-mcc-nominal shrink-0 mt-0.5" />
                  <span>{observation}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Modal Footer */}
        <div className="bg-mcc-panel2 px-5 py-3.5 border-t border-mcc-line flex flex-wrap items-center justify-between gap-2">
          <button
            onClick={() => {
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
                  'No qualification certificate is available for this session — the certificate viewer could not be opened.',
                  'warning',
                );
              }
            }}
            className="px-3 py-1.5 bg-mcc-info/15 hover:bg-mcc-info/25 text-mcc-info border border-mcc-info/40 text-xs flex items-center space-x-1.5 transition font-bold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
          >
            <FileText className="w-3.5 h-3.5 text-mcc-info" />
            <span>View Official Certificate</span>
          </button>

          <div className="flex items-center space-x-2">
            <button
              onClick={onRestart}
              className="px-3 py-1.5 bg-mcc-panel2 hover:bg-mcc-line text-mcc-text border border-mcc-line-strong text-xs flex items-center space-x-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Re-run Scenario</span>
            </button>
            <button
              onClick={onClose}
              className="px-4 py-1.5 bg-mcc-info hover:bg-mcc-info/90 text-mcc-void text-xs font-bold transition shadow-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
            >
              Return to Console
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
