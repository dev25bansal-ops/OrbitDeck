import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { CampaignOrchestrator, Campaign, CampaignProgress, takeCampaignFDIRTiming } from '../../scenarios/campaignOrchestrator';
import { predictPasses } from '../../utils/groundPassPlanner';
import { SPACECRAFT_MODELS } from '../../sim/spacecraftModels';
import { AARRecord, InjectParams } from '../../types/satellite';
// W59 (ISS-14): the shared baseline qualifier, so this runner and the AAR debrief
// panel cannot drift into describing the same planning estimate differently. It
// lives with the panel that renders it in full detail.
import { baselineQualifier } from '../aar/aarEvaluatorObservations';
// W59: twinStore is imported but never read — this panel drives the campaign
// exclusively through the twinRef proxy handed in by the parent (ENH-03 worker
// mode), so a direct store import would bypass that indirection.
// W59: 'SkipForward' is imported but no control in this panel steps the campaign
// forward — forward progress is scenario-at-a-time via the orchestrator. Removed
// rather than wired, since adding a transport step is a feature, not a lint fix.
import { Clock, Play, Pause, Award, X, Satellite } from 'lucide-react';
import campaignJson from '../../data/pslv-c59.json';

const CAMPAIGN = campaignJson as unknown as Campaign;
const _CampaignCheck = (null as unknown as typeof CAMPAIGN) satisfies Campaign;
void _CampaignCheck;

/** Runtime shape guard: CampaignRunner must never run a malformed campaign document. */
function isValidCampaign(c: unknown): c is Campaign {
  if (typeof c !== 'object' || c === null) return false;
  const rec = c as Record<string, unknown>;
  return (
    typeof rec.campaign_id === 'string' &&
    typeof rec.title === 'string' &&
    typeof rec.spacecraft === 'string' &&
    Array.isArray(rec.ground_stations) &&
    typeof rec.aar_baseline === 'object' &&
    rec.aar_baseline !== null &&
    Array.isArray(rec.scenarios)
  );
}

function requireCampaign(): Campaign {
  if (!isValidCampaign(CAMPAIGN)) {
    throw new Error('Bundled campaign document (pslv-c59.json) failed Campaign shape validation');
  }
  return CAMPAIGN;
}

/** ENH-03: the runner only injects faults + reads the last alarm count; the
 *  transport-backed proxy (twinStore.twin) satisfies both in worker mode. */
interface CampaignRunnerProps {
  twinRef: React.MutableRefObject<{
    injectFault: (f: string, i: number, params?: InjectParams) => void;
    clearAllFaults: () => void;
    getAlarms: () => readonly unknown[];
  }>;
  onAAR: (aar: AARRecord) => void;
  onClose: () => void;
}

/**
 * 4.6 Campaign Runner — 12-hour PSLV-C59 Proba-3 campaign (10 scenarios T+00:00 → T+12:00)
 * Chains scenarios/adcs/*.yaml via CampaignOrchestrator, auto-injects faults, produces AAR
 * with seniorBaselineComparison (expert 95s vs avg 165s) and GroundPassPlanner SGP4 passes.
 */
export const CampaignRunner: React.FC<CampaignRunnerProps> = ({ twinRef, onAAR, onClose }) => {
  const headingId = useId();
  const orchestratorRef = useRef<CampaignOrchestrator | null>(null);
  const mountedRef = useRef(true);
  const [progress, setProgress] = useState<CampaignProgress | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const [hasStartedState, setHasStartedState] = useState(false);
  const [log, setLog] = useState<string[]>([]);
  // C-0 fix: keep onAAR in a ref so the init effect (and thus the orchestrator + SGP4 pass
  // prediction) runs exactly once per mount. Parent re-renders 10Hz; with onAAR in deps the
  // orchestrator was destroyed/recreated every ~100ms and campaigns could never progress.
  // BUG-01: the ref is written in useLayoutEffect (never during render) so a concurrent
  // re-render cannot commit a torn callback into the orchestrator's 'aar' listener.
  const onAARRef = useRef(onAAR);
  useLayoutEffect(() => {
    onAARRef.current = onAAR;
  });

  // Initialize orchestrator with twin
  useEffect(() => {
    mountedRef.current = true;
    const campaign = requireCampaign();
    const orch = new CampaignOrchestrator(twinRef.current);
    orch.loadCampaign(campaign);
    // W59: `fdir` is the second half of CampaignOrchestrator's 'scenarioStart'
    // callback contract (on('scenarioStart', (sc, fdir) => void)) — the runner's log
    // line reports the scenario header only, so the parameter stays, underscored.
    //
    // W67 (CENSUS-1): `sc.at` is the campaign's "T+HH:MM" offset VERBATIM (the DSL
    // validates it as `T+HH:MM` — `CAMPAIGN_AT_PATTERN = /^T\+(\d{1,4}):(\d{2})$/` — and
    // `loadCampaign` hands the raw `sc` to this handler without stripping the prefix, so
    // `sc.at` is always "T+00:00", never "00:00"). The old template prepended `T+` again,
    // so every inject log line read "T+T+00:00" while the scenario ROW one panel over
    // (below) rendered `{sc.at}` bare. The two surfaces of the same offset disagreed by a
    // duplicated prefix, and a log line an operator greps for "T+" matched twice. The
    // offset carries its own prefix, so it is printed once — exactly as the row prints it.
    // (This is census item #1 in missionClockFormat.ts:37 — it is NOT in the "renders
    // SECONDS" set that item's comment names; it renders the campaign's HH:MM offset, and
    // the only contract it owns is "one T+ prefix, the same stamp the row shows".)
    orch.on('scenarioStart', (sc, _fdir) => {
      if (!mountedRef.current) return;
      setLog((prev) => [...prev.slice(-20), `[${new Date().toLocaleTimeString()}] ${sc.at} — ${sc.title} (${sc.scenario_id ?? 'SCN'}) inject ${sc.inject.fault} @ ${sc.inject.onset_s}s`]);
      setProgress(orch.getProgress() ? { ...orch.getProgress()! } : null);
    });
    orch.on('aar', (aar) => {
      if (!mountedRef.current) return;
      onAARRef.current(aar);
      setLog((prev) => [...prev.slice(-20), `[AAR] ${aar.scenarioTitle}: ${aar.status} ${aar.durationSeconds.toFixed(1)}s vs expert ${aar.seniorBaselineComparison.expertTimeSeconds}s ${baselineQualifier(aar.seniorBaselineComparison.basis)}`]);
    });
    orch.on('campaignComplete', (p) => {
      if (!mountedRef.current) return;
      setIsRunning(false);
      const avgScore = p.completed.length > 0
        ? (p.completed.reduce((s, c) => s + (c.aar?.score ?? 0), 0) / p.completed.length).toFixed(1)
        : '0.0';
      setLog((prev) => [...prev, `[Campaign] Complete — ${p.completed.length}/${campaign.scenarios.length} scenarios, avg score ${avgScore}`]);
      setProgress({ ...p });
    });
    orchestratorRef.current = orch;
    setProgress(orch.getProgress() ? { ...orch.getProgress()! } : null);

    // Also demo GroundPassPlanner for first scenario's station
    try {
      const model = SPACECRAFT_MODELS.find((m) => m.id === campaign.spacecraft) ?? SPACECRAFT_MODELS[0];
      if (model.tleLine1 && model.tleLine2) {
        const station = { id: 'istrac-blr', name: 'ISTRAC Bengaluru', latitude: 13.07, longitude: 77.56, elevationM: 900, minElevationDeg: 5 };
        const passes = predictPasses(model.tleLine1, model.tleLine2, station, new Date(), new Date(Date.now() + 12 * 3600 * 1000));
        if (passes.length) setLog((prev) => [...prev, `[GroundPassPlanner] ISTRAC next AOS ${passes[0].aos.toLocaleTimeString()} maxEl ${passes[0].maxElevationDeg}° dur ${(passes[0].durationSeconds / 60).toFixed(1)}min`]);
      }
    } catch { /* ignore */ }

    return () => {
      mountedRef.current = false;
      orch.destroy();
      orchestratorRef.current = null;
    };
  }, [twinRef]);

  const campaign = requireCampaign();
  const current = progress?.currentScenario;
  const isCampaignComplete = (progress?.completed.length ?? 0) >= campaign.scenarios.length;
  const hasStarted = hasStartedState || isRunning || (progress?.completed.length ?? 0) > 0;
  const isCurrentCompleted = current != null ? (progress?.completed.some((c) => c.scenario.at === current.at) ?? false) : false;
  const canCompleteCurrent = !isCampaignComplete && current != null && !isCurrentCompleted;
  const isStartDisabled = isRunning || (progress?.completed.length ?? 0) > 0 || hasStartedState;
  const isResumeDisabled = isRunning || !hasStarted || isCampaignComplete;

  const handleStart = () => {
    if (isStartDisabled) return;
    orchestratorRef.current?.start();
    setIsRunning(true);
    setHasStartedState(true);
    setLog((prev) => [...prev, '[Campaign] Started (compressed 12h → ~120s, VITE_CAMPAIGN_REALTIME=true for real-time)']);
  };

  const handlePause = () => {
    if (!isRunning) return;
    orchestratorRef.current?.pause();
    setIsRunning(false);
  };

  const handleResume = () => {
    if (isResumeDisabled) return;
    orchestratorRef.current?.resume();
    setIsRunning(true);
  };

  const handleCompleteCurrent = () => {
    if (!canCompleteCurrent) return;
    // W24 FEAT-6: thread the REAL FDIR run metrics (elapsed time, per-step timings, rejected
    // uplinks — reported by FDIRChecklistPanel via the campaign bridge) plus the live
    // unacknowledged-alarm count into the orchestrator, so the campaign AAR reflects the
    // actual run instead of the demo-only synthetic fallback. When no checklist data was
    // reported we pass nothing, keeping the documented fallback path intact.
    const timing = takeCampaignFDIRTiming();
    const aar = orchestratorRef.current?.completeCurrentScenario(
      timing
        ? {
            elapsedSeconds: timing.elapsedSeconds,
            stepCompletions: timing.stepCompletions,
            rejectedCommands: timing.rejectedCommands,
            // ENH-03: alarm count comes from the store's snapshot stream (the
            // worker twin's state is not reachable synchronously).
            alarmsRaised: twinRef.current?.getAlarms?.()?.length ?? 0,
          }
        : {},
    );
    if (aar && orchestratorRef.current) {
      const p = orchestratorRef.current.getProgress();
      if (p) setProgress({ ...p });
    }
  };

  return (
    <div role="dialog" aria-modal="true" aria-labelledby={headingId} className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-mcc-panel border border-mcc-line-strong max-w-5xl w-full h-[86vh] flex flex-col overflow-hidden shadow-2xl font-mono text-xs">
        <div className="bg-mcc-panel2 px-4 sm:px-6 py-4 border-b border-mcc-line flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2.5 bg-mcc-info/15 border border-mcc-info/40 text-mcc-info shrink-0">
              <Satellite className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 id={headingId} className="text-sm font-bold text-mcc-text">{campaign.title}</h2>
              <p className="text-[11px] text-mcc-dim">{campaign.campaign_id} • {campaign.scenarios.length} scenarios • {campaign.spacecraft} • AAR expert {campaign.aar_baseline.expert_time_seconds}s vs avg {campaign.aar_baseline.average_operator_time_seconds}s{campaign.aar_baseline.basis ? ' (planning estimate)' : ''}</p>
            </div>
          </div>
          <button onClick={onClose} aria-label="Close campaign runner" className="text-mcc-dim hover:text-mcc-text p-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 flex flex-col md:flex-row overflow-y-auto md:overflow-hidden">
          <div className="w-full md:w-7/12 border-b md:border-b-0 md:border-r border-mcc-line p-4 md:overflow-y-auto space-y-2 bg-mcc-void/60">
            <div className="flex flex-wrap items-center gap-2 mb-2">
              <button
                onClick={handleStart}
                disabled={isStartDisabled}
                className={`px-3 py-1.5 text-[11px] font-bold border flex items-center space-x-1 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent ${isStartDisabled ? 'bg-mcc-panel2 text-mcc-faint border-mcc-line cursor-not-allowed' : 'bg-mcc-info hover:bg-mcc-info/90 text-mcc-void border-mcc-info'}`}
              >
                <Play className="w-3.5 h-3.5" />
                <span>Start Campaign</span>
              </button>
              <button onClick={handlePause} disabled={!isRunning} className={`px-3 py-1.5 text-[11px] font-bold border flex items-center space-x-1 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent ${!isRunning ? 'bg-mcc-panel2 text-mcc-faint border-mcc-line cursor-not-allowed' : 'bg-mcc-caution hover:bg-mcc-caution/90 text-mcc-void border-mcc-caution'}`}>
                <Pause className="w-3.5 h-3.5" />
                <span>Pause</span>
              </button>
              <button onClick={handleResume} disabled={isResumeDisabled} className={`px-3 py-1.5 border text-[11px] font-bold flex items-center space-x-1 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent ${isResumeDisabled ? 'bg-mcc-panel2 text-mcc-faint border-mcc-line cursor-not-allowed' : 'bg-mcc-panel2 hover:bg-mcc-line text-mcc-text border-mcc-line-strong'}`}>
                <Play className="w-3.5 h-3.5" />
                <span>Resume</span>
              </button>
              <button onClick={handleCompleteCurrent} disabled={!canCompleteCurrent} className={`px-3 py-1.5 text-[11px] font-bold border flex items-center space-x-1 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mcc-accent ${!canCompleteCurrent ? 'bg-mcc-panel2 text-mcc-faint border-mcc-line cursor-not-allowed' : 'bg-mcc-nominal hover:bg-mcc-nominal/90 text-mcc-void border-mcc-nominal'}`}>
                <Award className="w-3.5 h-3.5" />
                <span>Complete Current (AAR)</span>
              </button>
            </div>

            <div className="space-y-1.5">
              {/* W59: `idx` is Array.map's positional contract; rows are keyed/ordered by
                  sc.at + sc.scenario_id, not by index. This is a JSX comment container —
                  a bare `//` line in children position is NOT a comment, it compiles to a
                  literal text node and rendered in the operator's panel. */}
              {campaign.scenarios.map((sc, _idx) => {
                const isCompleted = progress?.completed.some((c) => c.scenario.at === sc.at) ?? false;
                const isCurrent = !isCompleted && !isCampaignComplete && current?.at === sc.at;
                const aar = progress?.completed.find((c) => c.scenario.at === sc.at)?.aar;
                return (
                  <div key={sc.at + sc.scenario_id} className={`p-2.5 border text-[11px] flex flex-wrap items-center justify-between gap-2 ${isCompleted ? 'bg-mcc-nominal/10 border-mcc-nominal/40 text-mcc-text' : isCurrent ? 'bg-mcc-info/15 border-mcc-info/50 ring-1 ring-mcc-info/40 text-mcc-text' : 'bg-mcc-panel border-mcc-line text-mcc-dim'}`}>
                    <div>
                      <span className="font-bold text-mcc-info">{sc.at}</span> — {sc.title}
                      <div className="text-[10px] text-mcc-dim">
                        {sc.scenario_id ? `${sc.scenario_id} • ` : ''}{sc.inject.fault} • {sc.fdir_phase} • {sc.time_limit_s}s{sc.pass ? ` • GS ${sc.pass.station} ${sc.pass.aos}→${sc.pass.los} maxEl ${sc.pass.max_elevation_deg}°` : ''}{sc.aar_briefing ? ' • AAR Briefing' : ''}
                      </div>
                    </div>
                    <div className="text-right">
                      <span className={`text-[10px] px-1.5 py-0.5 rounded font-bold ${isCompleted ? (aar?.status === 'Recovered' ? 'bg-mcc-nominal/15 text-mcc-nominal border border-mcc-nominal/40' : 'bg-mcc-critical/15 text-mcc-critical border border-mcc-critical/40') : isCurrent ? 'bg-mcc-info/15 text-mcc-info border border-mcc-info/40' : 'bg-mcc-panel2 text-mcc-dim border border-mcc-line'}`}>{isCompleted ? (aar?.status ?? 'Completed') : isCurrent ? 'RUNNING' : 'PENDING'}</span>
                      {/* W59 (ISS-14): both campaign baseline surfaces carry the
                          record's own basis qualifier. This row and the AAR log line
                          below print the SAME planning-estimate figure the debrief
                          panel benchmarks against, so they must not be quieter about
                          what it is than the panel is. */}
                      {aar && <div className="text-[10px] text-mcc-dim">Score {aar.score?.toFixed(0) ?? '—'} • {aar.durationSeconds?.toFixed(1) ?? '—'}s vs expert {aar.seniorBaselineComparison?.expertTimeSeconds ?? '—'}s {baselineQualifier(aar.seniorBaselineComparison?.basis)}</div>}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="w-full md:w-5/12 p-4 bg-mcc-panel md:overflow-y-auto space-y-3">
            <div className="p-3 mcc-inset font-mono text-[11px] text-mcc-nominal h-48 overflow-y-auto">
              {log.length === 0 ? <span className="text-mcc-faint">Campaign log — scenario injects and AARs will appear here</span> : log.map((l, i) => <div key={i}>{l}</div>)}
            </div>
            <div className="p-3 bg-mcc-caution/10 border border-mcc-caution/40 text-[11px] text-mcc-text">
              <span className="font-bold text-mcc-caution block mb-1">GroundPassPlanner — SGP4 predicted passes (advanced §5)</span>
              <span>Next passes computed via <code className="mcc-inset px-1 text-mcc-text">predictPasses(tle, station, window)</code> — see `utils/groundPassPlanner.ts`. Campaign YAML pass fields are pre-computed examples; live planner recomputes for actual TLE epoch.</span>
            </div>
            <div className="p-3 bg-mcc-panel2 border border-mcc-line text-[11px] text-mcc-dim">
              <span className="font-bold text-mcc-text block mb-1">AAR Senior Baseline</span>
              {/* W59 (ISS-14): three fixes to one stale line.

                  (1) "ISRO flight controller" attributed the planning ESTIMATE to an
                  institution. src/campaigns/pslv-c59.yaml:14-21 states the opposite —
                  "ESTIMATE-ONLY: self-reported planning figures — no measured AAR
                  artifact exists in the repo" — and DEFAULT_AAR_BASELINE says the same.
                  No measured performance supports the attribution, so it is gone.

                  (2) The two figures were HARDCODED 95/165 while this panel reads
                  `campaign.aar_baseline` for exactly the same numbers one block above
                  (the header line). A future edit of the campaign document would have
                  left this panel quoting stale constants. They now come from the
                  document, so this text cannot disagree with the run it describes.

                  (3) "See `satellite.ts:248-252`" was a stale line number — AARRecord now
                  begins at satellite.ts:285, and the scoring formula lives in
                  scenarios/scoring.ts, not in the type file. Both are cited by symbol.

                  The basis qualifier is the same shared one the AAR debrief and the
                  certificate use, so this panel cannot describe the estimate more
                  confidently than the surfaces an operator actually signs off against. */}
              Expert {campaign.aar_baseline.expert_time_seconds}s vs Avg {campaign.aar_baseline.average_operator_time_seconds}s per FDIR step {baselineQualifier(campaign.aar_baseline.basis === 'planning_estimate' ? 'planning_estimate' : undefined)} — campaign score = 100 − 0.5*(user−expert) − 5*hesitations, clamped to 0–100 (`computeFdirScore('campaign')`, scenarios/scoring.ts) — AARRecord.seniorBaselineComparison (types/satellite.ts).
            </div>
          </div>
        </div>

        <div className="bg-mcc-panel2 px-4 sm:px-6 py-3 border-t border-mcc-line flex flex-wrap items-center justify-between gap-2 text-[10px] text-mcc-dim">
          {/* A11 MINOR-3: honest provenance — this runner never reads the YAML at runtime;
              it executes the bundled JSON whose parity with the YAML is pinned by
              tests/unit/campaignYamlParity.test.ts. */}
          <span>Campaign source of truth: <code className="mcc-inset px-1.5 py-0.5 text-mcc-text">campaigns/pslv-c59.yaml</code> • this runner executes the bundled JSON, compiled from campaigns/pslv-c59.yaml (parity pinned in CI) • Compressed 12h→120s</span>
          <span className="flex items-center space-x-1">
            <Clock className="w-3 h-3" />
            <span>{progress?.completed.length ?? 0}/{campaign.scenarios.length} completed</span>
          </span>
        </div>
      </div>
    </div>
  );
};
