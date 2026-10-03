import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CampaignOrchestrator, Campaign, CampaignProgress, takeCampaignFDIRTiming } from '../../scenarios/campaignOrchestrator';
import { predictPasses } from '../../utils/groundPassPlanner';
import { SPACECRAFT_MODELS } from '../../sim/spacecraftModels';
import { AARRecord, InjectParams } from '../../types/satellite';
import { twinStore } from '../../state/twinStore';
import { Clock, Play, Pause, SkipForward, Award, X, Satellite } from 'lucide-react';
import campaignJson from '../../data/pslv-c59.json';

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
  const orchestratorRef = useRef<CampaignOrchestrator | null>(null);
  const [progress, setProgress] = useState<CampaignProgress | null>(null);
  const [isRunning, setIsRunning] = useState(false);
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
    const campaign = campaignJson as unknown as Campaign;
    const orch = new CampaignOrchestrator(twinRef.current);
    orch.loadCampaign(campaign);
    orch.on('scenarioStart', (sc, fdir) => {
      setLog((prev) => [...prev.slice(-20), `[${new Date().toLocaleTimeString()}] T+${sc.at} — ${sc.title} (${sc.scenario_id}) inject ${sc.inject.fault} @ ${sc.inject.onset_s}s`]);
      setProgress({ ...orch.getProgress()! });
    });
    orch.on('aar', (aar) => {
      onAARRef.current(aar);
      setLog((prev) => [...prev.slice(-20), `[AAR] ${aar.scenarioTitle}: ${aar.status} ${aar.durationSeconds.toFixed(1)}s vs expert ${aar.seniorBaselineComparison.expertTimeSeconds}s`]);
    });
    orch.on('campaignComplete', (p) => {
      setIsRunning(false);
      setLog((prev) => [...prev, `[Campaign] Complete — ${p.completed.length}/${campaign.scenarios.length} scenarios, avg score ${(p.completed.reduce((s, c) => s + c.aar.score, 0) / p.completed.length).toFixed(1)}`]);
      setProgress({ ...p });
    });
    orchestratorRef.current = orch;
    setProgress({ ...orch.getProgress()! });

    // Also demo GroundPassPlanner for first scenario's station
    try {
      const model = SPACECRAFT_MODELS.find((m) => m.id === campaign.spacecraft) || SPACECRAFT_MODELS[0];
      if (model.tleLine1 && model.tleLine2) {
        const station = { id: 'istrac-blr', name: 'ISTRAC Bengaluru', latitude: 13.07, longitude: 77.56, elevationM: 900, minElevationDeg: 5 };
        const passes = predictPasses(model.tleLine1, model.tleLine2, station, new Date(), new Date(Date.now() + 12 * 3600 * 1000));
        if (passes.length) setLog((prev) => [...prev, `[GroundPassPlanner] ISTRAC next AOS ${passes[0].aos.toLocaleTimeString()} maxEl ${passes[0].maxElevationDeg}° dur ${(passes[0].durationSeconds / 60).toFixed(1)}min`]);
      }
    } catch { /* ignore */ }

    return () => orch.destroy();
  }, [twinRef]);

  const handleStart = () => {
    orchestratorRef.current?.start();
    setIsRunning(true);
    setLog((prev) => [...prev, '[Campaign] Started (compressed 12h → ~120s, VITE_CAMPAIGN_REALTIME=true for real-time)']);
  };

  const handlePause = () => {
    orchestratorRef.current?.pause();
    setIsRunning(false);
  };

  const handleResume = () => {
    orchestratorRef.current?.resume();
    setIsRunning(true);
  };

  const handleCompleteCurrent = () => {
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
            alarmsRaised: twinRef.current.getAlarms().length,
          }
        : {},
    );
    if (aar) setProgress({ ...orchestratorRef.current!.getProgress()! });
  };

  const campaign = campaignJson as unknown as Campaign;
  const current = progress?.currentScenario;

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-md flex items-center justify-center p-4">
      <div className="bg-white border border-slate-300 rounded-2xl max-w-5xl w-full h-[86vh] flex flex-col overflow-hidden shadow-2xl font-mono text-xs">
        <div className="bg-slate-50 px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 bg-sky-100 border border-sky-300 rounded-xl text-sky-700">
              <Satellite className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-slate-900">{campaign.title}</h2>
              <p className="text-[11px] text-slate-500">{campaign.campaign_id} • {campaign.scenarios.length} scenarios • {campaign.spacecraft} • AAR expert {campaign.aar_baseline.expert_time_seconds}s vs avg {campaign.aar_baseline.average_operator_time_seconds}s{campaign.aar_baseline.basis ? ' (planning estimate)' : ''}</p>
            </div>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-700 p-1.5">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 flex overflow-hidden">
          <div className="w-7/12 border-r border-slate-200 p-4 overflow-y-auto space-y-2 bg-slate-50/50">
            <div className="flex items-center space-x-2 mb-2">
              <button
                onClick={handleStart}
                disabled={isRunning || (progress?.completed.length ?? 0) > 0}
                className={`px-3 py-1.5 rounded-lg text-[11px] font-bold border shadow-sm flex items-center space-x-1 ${isRunning ? 'bg-slate-200 text-slate-500 border-slate-300' : 'bg-sky-600 hover:bg-sky-700 text-white border-sky-600'}`}
              >
                <Play className="w-3.5 h-3.5" />
                <span>Start Campaign</span>
              </button>
              <button onClick={handlePause} disabled={!isRunning} className={`px-3 py-1.5 rounded-lg text-[11px] font-bold border shadow-sm flex items-center space-x-1 ${!isRunning ? 'bg-slate-100 text-slate-400 border-slate-200' : 'bg-amber-600 hover:bg-amber-700 text-white border-amber-600'}`}>
                <Pause className="w-3.5 h-3.5" />
                <span>Pause</span>
              </button>
              <button onClick={handleResume} disabled={isRunning} className="px-3 py-1.5 bg-white hover:bg-slate-100 text-slate-700 rounded-lg border border-slate-300 text-[11px] font-bold shadow-sm flex items-center space-x-1">
                <Play className="w-3.5 h-3.5" />
                <span>Resume</span>
              </button>
              <button onClick={handleCompleteCurrent} className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[11px] font-bold border border-emerald-600 shadow-sm flex items-center space-x-1">
                <Award className="w-3.5 h-3.5" />
                <span>Complete Current (AAR)</span>
              </button>
            </div>

            <div className="space-y-1.5">
              {campaign.scenarios.map((sc, idx) => {
                const isCurrent = current?.at === sc.at;
                const isCompleted = progress?.completed.some((c) => c.scenario.at === sc.at);
                const aar = progress?.completed.find((c) => c.scenario.at === sc.at)?.aar;
                return (
                  <div key={sc.at + sc.scenario_id} className={`p-2.5 rounded-lg border text-[11px] flex items-center justify-between ${isCurrent ? 'bg-sky-50 border-sky-400 ring-1 ring-sky-300' : isCompleted ? 'bg-emerald-50 border-emerald-300' : 'bg-white border-slate-200 text-slate-600'}`}>
                    <div>
                      <span className="font-bold text-sky-700">{sc.at}</span> — {sc.title}
                      <div className="text-[10px] text-slate-500">{sc.scenario_id} • {sc.inject.fault} • {sc.fdir_phase} • {sc.time_limit_s}s • GS {sc.pass?.station} {sc.pass?.aos}→{sc.pass?.los} maxEl {sc.pass?.max_elevation_deg}°</div>
                    </div>
                    <div className="text-right">
                      <span className={`text-[10px] px-1.5 py-0.5 rounded font-bold ${isCompleted ? (aar?.status === 'Recovered' ? 'bg-emerald-100 text-emerald-800 border border-emerald-300' : 'bg-rose-100 text-rose-800 border border-rose-300') : 'bg-slate-100 text-slate-500 border border-slate-200'}`}>{isCompleted ? aar?.status : isCurrent ? 'RUNNING' : 'PENDING'}</span>
                      {aar && <div className="text-[10px] text-slate-500">Score {aar.score.toFixed(0)} • {aar.durationSeconds.toFixed(1)}s vs expert {aar.seniorBaselineComparison.expertTimeSeconds}s</div>}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="w-5/12 p-4 bg-white overflow-y-auto space-y-3">
            <div className="p-3 bg-slate-900 rounded-lg border border-slate-800 font-mono text-[11px] text-emerald-300 h-48 overflow-y-auto">
              {log.length === 0 ? <span className="text-slate-500">Campaign log — scenario injects and AARs will appear here</span> : log.map((l, i) => <div key={i}>{l}</div>)}
            </div>
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-[11px] text-slate-700">
              <span className="font-bold text-amber-900 block mb-1">GroundPassPlanner — SGP4 predicted passes (advanced §5)</span>
              <span>Next passes computed via <code className="bg-white px-1 rounded border">predictPasses(tle, station, window)</code> — see `utils/groundPassPlanner.ts`. Campaign YAML pass fields are pre-computed examples; live planner recomputes for actual TLE epoch.</span>
            </div>
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-[11px] text-slate-600">
              <span className="font-bold text-slate-900 block mb-1">AAR Senior Baseline</span>
              Expert 95s (ISRO flight controller) vs Avg 165s (trainee) per FDIR step — score = 100 − 0.5*(user−expert) −5*hesitations. See `satellite.ts:248-252` AARRecord.
            </div>
          </div>
        </div>

        <div className="bg-slate-50 px-6 py-3 border-t border-slate-200 flex items-center justify-between text-[10px] text-slate-500">
          {/* A11 MINOR-3: honest provenance — this runner never reads the YAML at runtime;
              it executes the bundled JSON whose parity with the YAML is pinned by
              tests/unit/campaignYamlParity.test.ts. */}
          <span>Campaign source of truth: <code className="bg-white px-1.5 py-0.5 rounded border">campaigns/pslv-c59.yaml</code> • this runner executes the bundled JSON, compiled from campaigns/pslv-c59.yaml (parity pinned in CI) • Compressed 12h→120s</span>
          <span className="flex items-center space-x-1">
            <Clock className="w-3 h-3" />
            <span>{progress?.completed.length ?? 0}/{campaign.scenarios.length} completed</span>
          </span>
        </div>
      </div>
    </div>
  );
};
