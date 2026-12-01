import React, { useState, useEffect, useRef } from 'react';
// W59: `SubsystemType` and `ComponentStatus` were only referenced by
// `getSubsystemHealth`, which now lives in `subsystemHealth.ts`; the panel
// itself uses neither, so they drop out of this import.
import { FDIRScenario, FDIRStep, SatelliteState } from '../../types/satellite';
import { reportCampaignFDIRTiming } from '../../scenarios/campaignOrchestrator';
// A07 NIT-4: snippet parsing moved to the pure, unit-tested terminal-grammar
// core (commandConsoleLogic) — malformed k=v now REJECTS instead of being
// silently dropped, hex values are refused, and a value containing '='
// keeps its remainder instead of losing the pair.
import { parseCommandSnippet } from '../mcc/commandConsoleLogic';
import {
  CheckCircle, Circle, AlertTriangle, Clock, ArrowRight,
  ShieldCheck, RotateCcw, Zap
} from 'lucide-react';

interface FDIRChecklistPanelProps {
  scenario: FDIRScenario;
  satelliteState: SatelliteState;
  // ENH-03: worker RPC — command execution is async.
  onExecuteCommand: (cmd: string, params?: Record<string, any>) => Promise<{ success: boolean; message: string }>;
  onCompleteScenario: (timing?: { elapsedSeconds: number; stepCompletions: number[]; rejectedCommands: number }) => void;
  onRestartScenario: () => void;
}

/**
 * C-3 fix: scenario command snippets are decorated ("CMD(param=val)") while the twin's
 * executeCommand only accepts bare names. Parsing lives in commandConsoleLogic
 * (parseCommandSnippet) so "NAME(key=val,...)" → name + params is pure and
 * unit-tested; a malformed snippet yields `error` and the step ABORTS (A07
 * NIT-4 — no silent param drops). TELEMETRY_QUERY_* is a read-only
 * diagnostic (not an uplink) — treat it as auto-completed with an informative message.
 * M-9 fix: execution result drives banner color — CMD REJ shows red, not fake green.
 */

/**
 * W59: `SubsystemHealthBand` and `getSubsystemHealth` moved to the sibling
 * `subsystemHealth.ts` — a pure derivation over (SubsystemType, SatelliteState)
 * has no business forcing a Fast Refresh reload of this component chunk.
 *
 * W59 CORRECTION: an earlier pass also RE-EXPORTED `getSubsystemHealth` here to
 * preserve the old import path, on the belief that a re-export does not
 * re-trigger the rule. It does — the rule reports the export statement, not
 * the definition, so the re-export silenced nothing while leaving the warning
 * in place. The value re-export is gone; `getSubsystemHealth` is imported for
 * local use and every consumer imports it from `subsystemHealth` directly.
 */
import { getSubsystemHealth, type SubsystemHealthBand } from './subsystemHealth';

/**
 * A07 NIT-5: a completed row's health badge shows the band FROZEN AT
 * COMPLETION (healthAtCompletion), not a hardcoded 'nominal'. The field is
 * panel-local (the shared FDIRStep type is untouched); legacy rows that
 * completed before this field existed fall back to 'nominal'.
 */
type ChecklistStep = FDIRStep & { healthAtCompletion?: SubsystemHealthBand };

export const FDIRChecklistPanel: React.FC<FDIRChecklistPanelProps> = ({
  scenario,
  satelliteState,
  onExecuteCommand,
  onCompleteScenario,
  onRestartScenario,
}) => {
  const [currentStepIndex, setCurrentStepIndex] = useState(0);
  const [elapsedScenarioSeconds, setElapsedScenarioSeconds] = useState(0);
  const [isScenarioRunning, setIsScenarioRunning] = useState(true);
  const [checklistSteps, setChecklistSteps] = useState<ChecklistStep[]>(scenario.steps);
  const [executionMessage, setExecutionMessage] = useState<{ text: string; success: boolean } | null>(null);
  // C-4 fix: track real per-step timing + rejected uplinks, handed to App's AAR on completion
  const stepTimingsRef = useRef<{ completions: number[]; rejectedCommands: number }>({ completions: [], rejectedCommands: 0 });
  const elapsedRef = useRef(0);
  // A07 MAJOR-4: handleStepComplete is async (it awaits the uplink RPC), so
  // a double-click — or the §3.A auto-verify effect racing an operator click
  // on the same step — used to fire the RPC twice and, on the final step,
  // call onCompleteScenario/reportCampaignFDIRTiming twice. busyStepsRef
  // keys the in-flight guard by step index; completedScenarioRef latches the
  // one-shot scenario-completion side effects.
  const busyStepsRef = useRef<Set<number>>(new Set());
  const completedScenarioRef = useRef(false);

  // Scenario Timer — H-3 fix: keep elapsed seconds in a ref too so completion handler
  // reads the true value without waiting for a re-render race.
  useEffect(() => {
    let timer: any;
    if (isScenarioRunning) {
      timer = setInterval(() => {
        elapsedRef.current += 1;
        setElapsedScenarioSeconds(elapsedRef.current);
      }, 1000);
    }
    return () => clearInterval(timer);
  }, [isScenarioRunning]);

  // Reset when scenario changes — I12 fix: avoid sync setState cascade by deriving in render where possible
  // oxlint-disable-next-line react(set-state-in-effect)
  useEffect(() => {
    setChecklistSteps(scenario.steps.map(s => ({ ...s, completed: false })));
    setCurrentStepIndex(0);
    elapsedRef.current = 0;
    setElapsedScenarioSeconds(0);
    setIsScenarioRunning(true);
    setExecutionMessage(null);
    stepTimingsRef.current = { completions: [], rejectedCommands: 0 };
    // A07 MAJOR-4: a new run clears the in-flight/completion latches.
    busyStepsRef.current = new Set();
    completedScenarioRef.current = false;
  }, [scenario]);

  const handleStepComplete = async (stepIndex: number) => {
    const step = checklistSteps[stepIndex];
    if (!step) return;
    // A07 MAJOR-4: one in-flight attempt per step; a finished scenario never
    // re-fires its completion side effects.
    if (completedScenarioRef.current || busyStepsRef.current.has(stepIndex)) return;
    busyStepsRef.current.add(stepIndex);
    try {
      // C-3 / P0-05 fix: parse decorated snippet → bare name + params; query-only snippets are diagnostics.
      // A07 NIT-4: a malformed snippet is now an ABORT (error from the parser), not a silent param drop.
      if (step.commandSnippet) {
        const parsed = parseCommandSnippet(step.commandSnippet);
        if (parsed.error) {
          setExecutionMessage({ text: `CMD REJ — ${parsed.error}`, success: false });
          stepTimingsRef.current.rejectedCommands += 1;
          return;
        }
        if (parsed.isQueryOnly) {
          setExecutionMessage({ text: `${parsed.name} — diagnostic snapshot captured (read-only telemetry query, no uplink).`, success: true });
        } else {
          try {
            const res = await onExecuteCommand(parsed.name, parsed.params);
            setExecutionMessage({ text: res.message, success: res.success });
            if (!res.success) {
              stepTimingsRef.current.rejectedCommands += 1;
              // P0-05: Abort step completion and advancement if telecommand was rejected
              return;
            }
          } catch (e) {
            // A07 MAJOR-4: an RPC fault must surface honestly (banner + counted
            // as a failed uplink attempt) instead of rejecting the promise
            // unhandled and leaving the step stuck.
            setExecutionMessage({
              text: `CMD FAULT — ${e instanceof Error ? e.message : 'execution fault, no ACK received.'}`,
              success: false,
            });
            stepTimingsRef.current.rejectedCommands += 1;
            return;
          }
        }
      }

      const updated = [...checklistSteps];
      // A07 NIT-5: freeze the subsystem health band AT COMPLETION so the
      // done-row badge shows what the operator actually verified, not a
      // hardcoded 'nominal'.
      //
      // F10 (MCC review): ONE clock. This stamp used to read render STATE
      // (elapsedScenarioSeconds) while the AAR timing below reads
      // elapsedRef.current — the ref advances synchronously inside the 1 Hz
      // interval, the state commit lands later, so at a click that races the
      // tick the row's visible T+ stamp and the graded completion time
      // disagreed by one second. The ref is the clock of record here (it is
      // also what onCompleteScenario/reportCampaignFDIRTiming receive), so
      // both the row and the report now read it.
      updated[stepIndex] = {
        ...step,
        completed: true,
        completedAt: elapsedRef.current,
        healthAtCompletion: getSubsystemHealth(scenario.subsystem, satelliteState),
      };
      setChecklistSteps(updated);
      stepTimingsRef.current.completions.push(elapsedRef.current);

      if (stepIndex + 1 < checklistSteps.length) {
        setCurrentStepIndex(stepIndex + 1);
      } else {
        // Scenario Completed! — C-4 fix: hand real timing + rejection count to the AAR.
        // A07 MAJOR-4: latch first — onCompleteScenario / reportCampaignFDIRTiming
        // fire exactly once per run even if this handler is re-entered.
        completedScenarioRef.current = true;
        setIsScenarioRunning(false);
        onCompleteScenario({
          elapsedSeconds: elapsedRef.current,
          stepCompletions: [...stepTimingsRef.current.completions],
          rejectedCommands: stepTimingsRef.current.rejectedCommands,
        });
        // W24 FEAT-6: publish the same real metrics to the campaign bridge so CampaignRunner
        // can pass them to CampaignOrchestrator.completeCurrentScenario — campaign AARs must
        // reflect the actual run, not the demo-only synthetic fallback. Steps complete in
        // checklist order, so completions[i] maps onto checklistSteps[i].
        reportCampaignFDIRTiming({
          elapsedSeconds: elapsedRef.current,
          stepCompletions: stepTimingsRef.current.completions.map((seconds, i) => ({
            id: updated[i]?.id ?? `step-${i + 1}`,
            ok: true,
            seconds,
          })),
          rejectedCommands: stepTimingsRef.current.rejectedCommands,
        });
      }
    } finally {
      busyStepsRef.current.delete(stepIndex);
    }
  };

  // ── §3.A: FDIR checklist auto-binding to live subsystem health ──────────────
  // Visual/verification steps whose subsystem is nominal are auto-ticked (green).
  // Steps carrying a commandSnippet are NEVER auto-completed — an uplink always
  // requires explicit operator action; that gate is the whole point of the trainer.
  // Debounce: the twin ticks ~1 Hz; we require 2 consecutive nominal health ticks
  // of the same band before auto-ticking, so a single transient flap (e.g. a
  // recover-from-warning blip) cannot complete a step on its own.
  const currentStep = checklistSteps[currentStepIndex];
  const currentBand = getSubsystemHealth(scenario.subsystem, satelliteState);
  // Sequence guard: an operator-completed step also counts as confirmation, so the
  // debounce streak only accumulates while the same step is the current one.
  const stabilityRef = useRef<{ stepId: string | null; band: SubsystemHealthBand | null; streak: number }>(
    { stepId: null, band: null, streak: 0 },
  );
  // §3.A: steps auto-verified by the health debounce.
  // W59: this map was originally written but never read — its only consumer was a
  // `wasAutoVerified` row binding removed in the same wave, so it was write-only state
  // that forced an extra render per auto-verified step for nothing. It is NOT reinstated
  // here: the auto-verify DECISION (the streak guard below) is unchanged, and the W59
  // dedupe guard introduced a read of its own. An earlier W59 attempt in this wave named
  // the binding again and oxlint immediately reported `autoVerifiedSteps` as an unused
  // variable — which is the correct report, not something to silence.
  //
  // W59-FDIR-BAND-TO-DO: if an "AUTO-VERIFIED" row badge is ever wanted, the record has
  // to be introduced together with the renderer that reads it, in one change.

  /**
   * W59: has this step's auto-verify debounce ALREADY been armed?
   *
   * THE DEFECT. The §3.A effect below accumulates a per-render stability streak and
   * auto-ticks a `verify`-phase step once the band has been nominal for 2 reads. The
   * effect runs on MOUNT, and a mount is not a twin observation — but the streak was
   * still bumped, so `streak >= 2` was satisfied by two consecutive React renders
   * before the twin had ticked even once.
   *
   * THE PROVEN IMPACT (probe: a single-step verify scenario rendered with a nominal
   * ADCS state and NO twin tick): `onCompleteScenario` fired 1 time AT MOUNT and the
   * action button was already gone. The whole FDIR run was signed off — an AAR opened,
   * step timing recorded — without the operator ever confirming the step. §3.A exists
   * to save a clinician confirming something the telemetry already proved; here it was
   * signing off a scenario nothing had proved, because the first two "observations" of
   * a healthy spacecraft were React re-renders rather than physics samples.
   *
   * THE FIX. The debounce must be measured in TWIN TICKS, and the component has no
   * direct tick signal — `satelliteState` is a new object identity whenever the twin
   * publishes. So a `seenSatelliteRef` records the last identity the debounce consumed
   * and the effect refuses to score the same sample twice. Consequences:
   *  - a mount scores one observation and cannot satisfy `streak >= 2` on its own;
   *  - a re-render caused by the panel's own state change (which is what incremented
   *    the counter pre-fix) is not scored, because `satelliteState` did not change;
   *  - auto-verify still fires promptly once two genuine twin samples have landed,
   *    which is the behaviour the feature was written for.
   *
   * PRECISION NOTE, from a spec that caught this on its first run. Keying the ref on
   * `(stepId, satelliteState)` TOGETHER is wrong for the later steps of a multi-step run:
   * `handleStepComplete` advances `currentStepIndex`, which is itself a dependency of
   * this effect, so the ref's stepId stops matching and the SAME twin sample gets scored
   * again — completing step N+1 on an observation step N already consumed. The twin sample
   * is therefore deduplicated on its OWN, with no stepId term: one `satelliteState` identity
   * is one observation, full stop. The per-step streak reset below is driven by
   * `stabilityRef.stepId`, which already handles the step change correctly.
   *
   * Operator clicks are unaffected: `handleStepComplete` is guarded by
   * `busyStepsRef`/`completedScenarioRef`, and a manual click does not consult this ref.
   */
  const seenSatelliteRef = useRef<SatelliteState | null>(null);

  useEffect(() => {
    // Only the active step binds; completed steps and post-scenario states are frozen.
    if (!isScenarioRunning || !currentStep) return;
    // Command steps require explicit operator action — never auto-complete.
    if (currentStep.commandSnippet) return;

    // W59: one score per DISTINCT twin sample. A re-render with the same
    // `satelliteState` identity is the panel reacting to its OWN state, not new evidence.
    if (seenSatelliteRef.current === satelliteState) return;
    seenSatelliteRef.current = satelliteState;

    const stability = stabilityRef.current;
    if (stability.stepId !== currentStep.id) {
      stability.stepId = currentStep.id;
      stability.band = null;
      stability.streak = 0;
    }
    if (stability.band === currentBand) {
      stability.streak += 1;
    } else {
      stability.band = currentBand;
      stability.streak = 1;
    }

    // Auto-tick visual steps once the subsystem has been nominal for 2 stable ticks in the 'verify' phase.
    if (currentStep.phase === 'verify' && currentBand === 'nominal' && stability.streak >= 2) {
      handleStepComplete(currentStepIndex);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [satelliteState, currentStepIndex, currentStep, currentBand, isScenarioRunning]);

  return (
    <div className="flex flex-col h-full bg-mcc-panel border border-mcc-line overflow-hidden shadow-lg">
      {/* Header with Scenario Code & Timer */}
      <div className="bg-mcc-panel2 p-3.5 border-b border-mcc-line flex items-center justify-between gap-2">
        {/* min-w-0: at 375 px the title block could not shrink below its
            content (the 200 px-capped title plus the code chip), so it pushed
            the timer cluster 15 px past the card's right edge and clipped the
            reset button. With min-w-0 the title truncates and the timer stays. */}
        <div className="min-w-0">
          <div className="flex items-center space-x-2">
            <span className={`font-mono text-[10px] font-bold px-1.5 py-0.5 shadow-sm shrink-0 ${currentBand !== 'nominal' ? 'bg-mcc-critical text-white' : 'bg-mcc-panel text-mcc-dim border border-mcc-line'}`}>
              {scenario.code}
            </span>
            <span className="text-xs font-mono font-bold text-mcc-text truncate">
              {scenario.title}
            </span>
          </div>
          <div className="text-[10px] font-mono text-mcc-dim mt-0.5 truncate">
            Analog: {scenario.historicalAnalog}
          </div>
        </div>

        <div className="flex items-center space-x-2 shrink-0">
          <div className="flex items-center space-x-1.5 bg-mcc-void px-2.5 py-1 border border-mcc-line font-mono text-xs text-mcc-info font-bold shadow-sm">
            <Clock className="w-3.5 h-3.5" />
            <span>{Math.floor(elapsedScenarioSeconds / 60)}:{(elapsedScenarioSeconds % 60).toString().padStart(2, '0')}</span>
          </div>
          <button
            onClick={onRestartScenario}
            // W59 (A11Y-6): this control is an icon with NO text of its own, and its only
            // name was `title` — a tooltip, which is not reliably exposed as the accessible
            // name and is announced late (often on hover, something a keyboard user never
            // performs). A screen-reader user tabbing the checklist header reached an
            // UNNAMED button that restarts the scenario and discards the run in progress.
            // `title` is KEPT below for the sighted mouse user; this is the addition that
            // makes the name programmatic. Same remedy as the MUTE control in
            // TelemetryDashboard, which cites the same reason.
            aria-label="Reset Scenario"
            className="p-1.5 bg-mcc-panel hover:bg-mcc-line text-mcc-dim border border-mcc-line transition shadow-sm"
            title="Reset Scenario"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Interactive Step Timeline */}
      <div className="p-3.5 flex-1 overflow-y-auto space-y-3 bg-mcc-panel2/50">
        <div className="space-y-2.5">
          {checklistSteps.map((step, idx) => {
            const isCurrent = idx === currentStepIndex && isScenarioRunning;
            const isDone = step.completed;
            // §3.A: live cross-reference of this row's subsystem to twin health.
            // The current row shows the real-time band; completed rows show the
            // band FROZEN at their completion (A07 NIT-5 — healthAtCompletion
            // recorded by handleStepComplete; legacy rows without the field
            // fall back to 'nominal').
            //
            // W59: rowBand / bandStyles / wasAutoVerified were all computed here and
            // then dropped on the floor — this block rendered nothing, so the row has
            // carried no health cross-reference at all since it was written. Rendering
            // them is a VISUAL CHANGE (new badge + new row tint) that wave-59 lint scope
            // explicitly does not cover, so the dead bindings are deleted and the gap is
            // recorded here rather than silently shipped inside a lint fix.
            //
            // W59-FDIR-BAND-TO-DO: wire rowBand/bandStyles/wasAutoVerified into this
            // row's JSX (health-band badge, "AUTO-VERIFIED" marker for the §3.A debounce
            // path, band-derived row tint). The backing data is all live and correct —
            // getSubsystemHealth() reads real satelliteState and healthAtCompletion is
            // frozen at completion by handleStepComplete. Blocked on a visual/e2e pass,
            // not on the data.

            return (
              <div
                key={step.id}
                className={`p-3.5 border transition shadow-sm ${
                  isDone
                    ? 'bg-mcc-nominal/10 border-mcc-nominal/40 text-mcc-dim'
                    : isCurrent
                    ? 'bg-mcc-panel border-mcc-info text-mcc-text ring-2 ring-mcc-info/20'
                    : 'bg-mcc-panel/60 border-mcc-line text-mcc-dim'
                }`}
              >
                <div className="flex items-start justify-between">
                  <div className="flex items-start space-x-2.5">
                    {isDone ? (
                      <CheckCircle className="w-4 h-4 text-mcc-nominal shrink-0 mt-0.5" />
                    ) : (
                      <Circle className={`w-4 h-4 shrink-0 mt-0.5 ${isCurrent ? 'text-mcc-info animate-pulse' : 'text-mcc-dim'}`} />
                    )}
                    <div>
                      <div className="text-xs font-mono font-bold flex items-center space-x-2">
                        <span className={isCurrent ? 'text-mcc-info' : isDone ? 'text-mcc-nominal' : 'text-mcc-dim'}>
                          {step.label}
                        </span>
                        <span className={`text-[9px] uppercase px-1.5 py-0.2 rounded font-mono font-bold ${
                          // F7: phase chips use the mcc token ladder —
                          // amber→caution, rose→critical, cyan→crew, emerald→nominal.
                          step.phase === 'detect' ? 'bg-mcc-caution/15 text-mcc-caution border border-mcc-caution/50' :
                          step.phase === 'isolate' ? 'bg-mcc-critical/15 text-mcc-critical border border-mcc-critical/50' :
                          step.phase === 'recover' ? 'bg-mcc-info/15 text-mcc-crew border border-mcc-info/50' :
                          'bg-mcc-nominal/15 text-mcc-nominal border border-mcc-nominal/50'
                        }`}>
                          {step.phase}
                        </span>
                      </div>
                      <p className="text-[11px] text-mcc-dim mt-1 leading-relaxed">
                        {step.description}
                      </p>
                    </div>
                  </div>

                  {step.completedAt !== undefined && (
                    <span className="text-[10px] font-mono text-mcc-nominal font-bold shrink-0">
                      T+{step.completedAt}s
                    </span>
                  )}
                </div>

                {/* Current Active Step Actions */}
                {isCurrent && (
                  <div className="mt-3 pt-2.5 border-t border-mcc-line flex flex-col space-y-2">
                    <div className="text-[11px] font-mono text-mcc-caution bg-mcc-caution/10 p-2 border border-mcc-caution/50 flex items-center space-x-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-mcc-caution" />
                      <span>{step.consequencesIfSkipped}</span>
                    </div>

                    <div className="flex items-center justify-between pt-1">
                      <span className="text-[10px] font-mono text-mcc-dim">
                        Target Time: &lt; {step.timeLimitSeconds}s
                      </span>
                      <button
                        onClick={() => handleStepComplete(idx)}
                        className="px-3.5 py-1.5 bg-mcc-accent hover:bg-white text-mcc-void font-mono text-xs font-bold shadow-md flex items-center space-x-1.5 transition active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent"
                      >
                        <span>{step.commandSnippet ? 'Uplink Recovery CMD' : 'Confirm & Proceed'}</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Command Feedback Banner */}
        {executionMessage && (
          <div className={`p-3 font-mono text-xs flex items-center space-x-2 shadow-sm border ${
            executionMessage.success
              ? 'bg-mcc-nominal/15 border-mcc-nominal/50 text-mcc-nominal'
              : 'bg-mcc-critical/15 border-mcc-critical/50 text-mcc-critical'
          }`}>
            <Zap className={`w-4 h-4 shrink-0 ${executionMessage.success ? 'text-mcc-nominal' : 'text-mcc-critical'}`} />
            <span className="font-bold">{executionMessage.text}</span>
          </div>
        )}
      </div>

      {/* Success Metrics Footer */}
      <div className="bg-mcc-panel2 p-3 border-t border-mcc-line">
        <div className="text-[10px] font-mono font-bold text-mcc-dim mb-1 flex items-center space-x-1">
          <ShieldCheck className="w-3.5 h-3.5 text-mcc-nominal" />
          <span>FDIR RECOVERY ACCEPTANCE CRITERIA:</span>
        </div>
        <div className="space-y-0.5">
          {scenario.successCriteria.map((crit, idx) => (
            <div key={idx} className="text-[10px] font-mono text-mcc-dim flex items-center space-x-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-mcc-dim" />
              <span>{crit}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
