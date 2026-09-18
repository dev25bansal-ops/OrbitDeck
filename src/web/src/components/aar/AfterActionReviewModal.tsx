import React, { useEffect } from 'react';
import { AARRecord } from '../../types/satellite';
import {
  Award, CheckCircle2, RotateCcw, BarChart3, X, FileText
} from 'lucide-react';
import confetti from 'canvas-confetti';

interface AfterActionReviewModalProps {
  record: AARRecord;
  onClose: () => void;
  onRestart: () => void;
  onOpenCertificate?: () => void;
}

// FEAT-3: evaluator observations were hardcoded RW-2 prose shown for EVERY scenario
// (battery/propulsion/star-tracker debriefs all claimed "cold spare RW-4" success).
// Observations are now templated from the actual AARRecord fields only — no invented
// numbers. The RW-2-specific lines are kept verbatim but only for the RW-2 scenario.
export function buildEvaluatorObservations(record: AARRecord): string[] {
  // (a) Identify line — scenario subsystem comes from the SCN-<SUBSYS>-NN id token;
  //     title + final status are real record fields.
  const subsystem = /^SCN-([A-Z]+)/.exec(record.scenarioId)?.[1];
  const observations: string[] = [
    subsystem
      ? `Anomaly contained to the ${subsystem} subsystem — scenario "${record.scenarioTitle}" ended in status ${record.status}.`
      : `Scenario "${record.scenarioTitle}" ended in status ${record.status}.`,
    // (b) Data line — actual checklist progress and reaction time from the record.
    `Checklist execution: ${record.stepsCompleted}/${record.totalSteps} steps completed with a ${record.reactionTimeSeconds}s reaction time.`,
    // (c) Command discipline — mistakes[] is populated by the sim from real rejected
    //     telecommand counts; show it verbatim, or state zero rejections honestly.
    record.mistakes.length > 0
      ? `Command validation: ${record.mistakes.join(' · ')}.`
      : 'Command validation: no telecommands were rejected during the procedure.',
  ];

  // (d) RW-2-specific evaluator notes — only when the record is actually the RW-2 run.
  const isRw2Scenario = record.scenarioId === 'SCN-ADCS-01' || /reaction wheel/i.test(record.scenarioTitle);
  if (isRw2Scenario) {
    observations.push(
      'Isolated degrading reaction wheel prior to motor coil thermal trip (friction < 0.08).',
      'Successfully commanded cold spare RW-4 without losing nadir earth lock.',
      'Telemetry verification recorded across CCSDS S-Band downlink.'
    );
  }

  return observations;
}

export const AfterActionReviewModal: React.FC<AfterActionReviewModalProps> = ({
  record,
  onClose,
  onRestart,
  onOpenCertificate,
}) => {
  useEffect(() => {
    if (record.score >= 80) {
      confetti({
        particleCount: 80,
        spread: 70,
        origin: { y: 0.6 },
        colors: ['#38bdf8', '#10b981', '#f59e0b', '#6366f1']
      });
    }
  }, [record.score]);

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4">
      <div className="bg-slate-900 border border-slate-700 rounded-xl max-w-2xl w-full overflow-hidden shadow-2xl flex flex-col font-mono text-xs">
        {/* Modal Header */}
        <div className="bg-slate-950 px-5 py-4 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center space-x-2.5">
            <div className="p-2 bg-emerald-950 border border-emerald-500/40 rounded-lg text-emerald-400">
              <Award className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <h2 className="text-sm font-bold text-slate-100">
                  AFTER-ACTION REVIEW (AAR) DEBRIEF
                </h2>
                {record.isSynthetic && (
                  <span className="bg-amber-500/20 text-amber-300 border border-amber-500/40 text-[10px] px-2 py-0.5 rounded-full font-bold">
                    SYNTHETIC — DEMO RUN
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-400">
                Scenario: {record.scenarioTitle}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-slate-400 hover:text-slate-200 p-1.5 rounded transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content Body */}
        <div className="p-5 space-y-4 overflow-y-auto max-h-[75vh]">
          {/* Top Score Banner */}
          <div className="bg-slate-950 p-4 rounded-lg border border-slate-800 flex items-center justify-between">
            <div>
              <span className="text-[10px] text-slate-400 uppercase tracking-wider">
                Operator Readiness Score
              </span>
              <div className="text-3xl font-black text-emerald-400 mt-1 flex items-baseline space-x-2">
                <span>{record.score}</span>
                <span className="text-sm text-slate-500 font-normal">/ 100</span>
              </div>
              <div className="text-xs text-slate-300 mt-1 flex items-center space-x-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                <span>Status: <strong className="text-emerald-400">{record.status}</strong></span>
              </div>
            </div>

            <div className="text-right space-y-1 text-[11px]">
              <div className="text-slate-400">
                Total Elapsed: <strong className="text-slate-100">{record.durationSeconds}s</strong>
              </div>
              <div className="text-slate-400">
                Checklist Steps: <strong className="text-slate-100">{record.stepsCompleted}/{record.totalSteps}</strong>
              </div>
              <div className="text-slate-400">
                Telemetry Logged: <strong className="text-sky-400">{record.telemetryLogCount} vectors</strong>
              </div>
            </div>
          </div>

          {/* Benchmark Comparison */}
          <div className="bg-slate-950 p-4 rounded-lg border border-slate-800 space-y-3">
            <div className="flex items-center space-x-2 text-slate-300 font-bold">
              <BarChart3 className="w-4 h-4 text-sky-400" />
              <span>DECISION TIME BENCHMARK COMPARISON</span>
            </div>

            <div className="space-y-2">
              <div>
                <div className="flex justify-between text-[11px] mb-1">
                  <span className="text-slate-400">Your Recovery Time</span>
                  <span className="text-emerald-400 font-bold">{record.durationSeconds}s</span>
                </div>
                <div className="w-full h-2 bg-slate-800 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-emerald-500 rounded-full"
                    style={{ width: `${Math.min(100, (record.durationSeconds / 180) * 100)}%` }}
                  />
                </div>
              </div>

              <div>
                <div className="flex justify-between text-[11px] mb-1">
                  <span className="text-slate-400">Senior Flight Controller Baseline (ISTRAC standard)</span>
                  <span className="text-sky-400 font-bold">{record.seniorBaselineComparison.expertTimeSeconds}s</span>
                </div>
                <div className="w-full h-2 bg-slate-800 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-sky-500 rounded-full"
                    style={{ width: `${(record.seniorBaselineComparison.expertTimeSeconds / 180) * 100}%` }}
                  />
                </div>
              </div>

              <div>
                <div className="flex justify-between text-[11px] mb-1">
                  <span className="text-slate-400">Junior Operator Average (Un-rehearsed PDF training)</span>
                  <span className="text-rose-400 font-bold">{record.seniorBaselineComparison.averageOperatorTimeSeconds}s</span>
                </div>
                <div className="w-full h-2 bg-slate-800 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-rose-500 rounded-full"
                    style={{ width: `${(record.seniorBaselineComparison.averageOperatorTimeSeconds / 180) * 100}%` }}
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Subsystem Integrity Breakdown */}
          {record.subsystemIntegrityPcts && (
            <div className="bg-slate-950 p-4 rounded-lg border border-slate-800 space-y-2">
              <span className="font-bold text-slate-300 block">POST-RECOVERY SUBSYSTEM INTEGRITY</span>
              <div className="grid grid-cols-4 gap-2 text-center text-[10px]">
                <div className="p-2 bg-slate-900 rounded border border-slate-800">
                  <span className="text-slate-400 block">ADCS</span>
                  <span className="text-sm font-bold text-emerald-400">{record.subsystemIntegrityPcts.adcs}%</span>
                </div>
                <div className="p-2 bg-slate-900 rounded border border-slate-800">
                  <span className="text-slate-400 block">EPS POWER</span>
                  <span className="text-sm font-bold text-emerald-400">{record.subsystemIntegrityPcts.eps}%</span>
                </div>
                <div className="p-2 bg-slate-900 rounded border border-slate-800">
                  <span className="text-slate-400 block">THERMAL</span>
                  <span className="text-sm font-bold text-emerald-400">{record.subsystemIntegrityPcts.thermal}%</span>
                </div>
                <div className="p-2 bg-slate-900 rounded border border-slate-800">
                  <span className="text-slate-400 block">COMMS</span>
                  <span className="text-sm font-bold text-emerald-400">{record.subsystemIntegrityPcts.comms}%</span>
                </div>
              </div>
            </div>
          )}

          {/* Key Observations & Competency Audit — FEAT-3: derived from the record, not hardcoded */}
          <div className="bg-slate-950 p-4 rounded-lg border border-slate-800 space-y-2">
            <span className="font-bold text-slate-300 block">EVALUATOR OBSERVATIONS:</span>
            <div className="space-y-1.5 text-[11px] text-slate-300">
              {buildEvaluatorObservations(record).map((observation, idx) => (
                <div key={idx} className="flex items-start space-x-2">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                  <span>{observation}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Modal Footer */}
        <div className="bg-slate-950 px-5 py-3.5 border-t border-slate-800 flex items-center justify-between">
          <button
            onClick={() => {
              if (onOpenCertificate) {
                onOpenCertificate();
              } else {
                alert('Session performance record encrypted and ready for certification.');
              }
            }}
            className="px-3 py-1.5 bg-emerald-950/80 hover:bg-emerald-900 text-emerald-300 rounded text-xs flex items-center space-x-1.5 border border-emerald-600/80 transition font-bold"
          >
            <FileText className="w-3.5 h-3.5 text-emerald-400" />
            <span>View Official Certificate</span>
          </button>

          <div className="flex items-center space-x-2">
            <button
              onClick={onRestart}
              className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded text-xs flex items-center space-x-1.5 border border-slate-700 transition"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Re-run Scenario</span>
            </button>
            <button
              onClick={onClose}
              className="px-4 py-1.5 bg-sky-600 hover:bg-sky-500 text-white rounded text-xs font-bold transition shadow-lg"
            >
              Return to Console
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
