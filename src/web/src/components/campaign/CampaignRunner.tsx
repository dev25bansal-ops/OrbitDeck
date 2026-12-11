import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { CampaignOrchestrator, Campaign, CampaignProgress, takeCampaignFDIRTiming } from '../../scenarios/campaignOrchestrator';
import { predictPasses } from '../../utils/groundPassPlanner';
import { SPACECRAFT_MODELS } from '../../sim/spacecraftModels';
import { AARRecord, InjectParams } from '../../types/satellite';
import type { MissionEvent } from '../../sim/branchSimulator';
// W59 (ISS-14): the shared baseline qualifier, so this runner and the AAR debrief
// panel cannot drift into describing the same planning estimate differently. It
// lives with the panel that renders it in full detail.
import { baselineQualifier } from '../aar/aarEvaluatorObservations';
import { queryFocusable, tabWrapTarget } from '../layout/modalFocusTrap';
// W59: twinStore is imported but never read — this panel drives the campaign
// exclusively through the twinRef proxy handed in by the parent (ENH-03 worker
// mode), so a direct store import would bypass that indirection.
// W59: 'SkipForward' is imported but no control in this panel steps the campaign
// forward — forward progress is scenario-at-a-time via the orchestrator. Removed
// rather than wired, since adding a transport step is a feature, not a lint fix.
import { Clock, Play, Pause, Award, X, Satellite } from 'lucide-react';
import campaignJson from '../../data/pslv-c59.json';
import { DialogShell } from '../layout/ModalChrome';
// Evidence pack: campaign AARs persist through the same durable store as the
// console path (services/aarPersist.ts) — fire-and-forget, never fatal.
import { persistAar } from '../../services/aarPersist';
// Evidence-pack last mile: the campaign persist outcome must reach the same
// store field the console path writes (`lastAarPersist`), or the certificate's
// signed-export gate keeps refusing campaign records as "not stored". Imported
// ONLY for this seam — the runner still drives the twin through `twinRef`.
import { twinStore } from '../../state/twinStore';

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
  /** ModalLayer owns the role and focus when this tool is hosted there. */
  hostedByModal?: boolean;
  twinRef: React.MutableRefObject<{
    injectFault: (f: string, i: number, params?: InjectParams) => void;
    clearAllFaults: () => void;
    getAlarms: () => readonly unknown[];
    /** Evidence pack step 3: optional journal provider (see TwinFaultInjector). */
    getMissionEventJournal?: () => readonly MissionEvent[];
    /** Journal-snapshot residuals F1/F3: epoch-filtered journal + room gate +
     *  generation probes the orchestrator reads (see TwinFaultInjector). The
     *  gate previously worked only because `current` is the literal
     *  twinStore.twin; declared here so the props type is complete. */
    getMissionEventsForCurrentEpoch?: () => readonly MissionEvent[];
    getMissionEventJournalGeneration?: () => number;
    isHosting?: () => boolean;
    isFollowing?: () => boolean;
  }>;
  onAAR: (aar: AARRecord) => void;
  onClose: () => void;
}

/**
 * 4.6 Campaign Runner — 12-hour PSLV-C59 Proba-3 campaign (10 scenarios T+00:00 → T+12:00)
 * Chains scenarios/adcs/*.yaml via CampaignOrchestrator, auto-injects faults, produces AAR
 * with seniorBaselineComparison (expert 95s vs avg 165s) and GroundPassPlanner SGP4 passes.
 */
export const CampaignRunner: React.FC<CampaignRunnerProps> = ({ twinRef, onAAR, onClose, hostedByModal = false }) => {
  const headingId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  // Standalone trap: copied from mcc/AlarmHistoryModal.tsx (the standalone
  // pattern). Hosted renders are owned by the shared <Modal> shell and the
  // registry Escape chain, so this effect stands down then. Escape in
  // standalone defers to any other open registry modal via that chain;
  // here it simply closes this dialog and marks the keypress consumed.
  useEffect(() => {
    if (hostedByModal) return;
    const el = dialogRef.current;
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    el?.focus({ preventScroll: true });
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab' || !el) return;
      const focusables = queryFocusable(el);
      const target = tabWrapTarget(el, focusables, document.activeElement, e.shiftKey);
      if (target) {
        e.preventDefault();
        target.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      if (previouslyFocused?.isConnected) previouslyFocused.focus();
    };
  }, [hostedByModal]);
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
      // Durable evidence, same contract as the console path
      // (twinStore.handleScenarioComplete): fire-and-forget, result handled,
      // and a persistence failure must never throw into the campaign flow —
      // a no-token/no-gateway run degrades to today's in-memory record.
      // `onAARRef` above ran `twinStore.setAarRecord(aar)`, which bumped
      // `aarGeneration` and cleared `lastAarPersist`; capture the generation
      // AFTER that call so this result is recorded against the campaign record
      // (and dropped if a newer record supersedes it meanwhile).
      //
      // Synthetic demo-fallback records (`aar.isSynthetic`, stamped by the
      // orchestrator when a run has no real telemetry) are display-only — the
      // debrief says "Display only — not stored" and `toPersistedAarBody`
      // never copies the flag, so POSTing one would persist an unattributed
      // synthetic record as if it were evidence. Skip persist + record
      // entirely; the in-memory record + existing synthetic UX copy stays.
      if (!aar.isSynthetic) {
        const persistGeneration = twinStore.getAarGeneration();
        void persistAar(aar)
          .then((result) => {
            // Record the outcome BEFORE the mounted guard: unmounting mid-POST
            // must not drop a valid {ok:true} — the store outlives this panel,
            // and the certificate's signed-export gate reads the field from
            // there. Only the panel log line is mount-guarded (a setLog on an
            // unmounted panel is a React no-op/warning). And log only when
            // the generation guard actually recorded the result — a stale
            // drop must not print "[AAR] stored <id>" against run N+1.
            const recorded = twinStore.recordLastAarPersist(result, persistGeneration);
            if (!mountedRef.current) return;
            if (recorded && result.ok) {
              setLog((prev) => [...prev.slice(-20), `[AAR] stored ${result.id} (${aar.certNumber ?? 'no certificate number'})`]);
            }
          })
          .catch(() => {
            // persistAar is documented never to reject; if a future change makes
            // it reject, the campaign still completes — the record just is not
            // durable on this run.
          });
      }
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
    <DialogShell
      backdropRef={dialogRef}
      backdropProps={{
        tabIndex: hostedByModal ? undefined : -1,
        role: hostedByModal ? undefined : 'dialog',
        'aria-modal': hostedByModal ? undefined : true,
        'aria-labelledby': hostedByModal ? undefined : headingId,
      }}
      size="xl"
      className="bg-mcc-panel h-[min(86dvh,52rem)] flex flex-col overflow-hidden text-sm"
      backdropClassName="focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mcc-info"
    >
        <div className="od-dialog-header px-4 sm:px-6 py-4 flex items-start justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="mcc-inset p-2.5 text-mcc-info shrink-0 hidden sm:block">
              <Satellite className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 id={headingId} className="text-xl font-semibold leading-tight text-mcc-text">{campaign.title}</h2>
              <p className="mt-1 text-[13px] text-mcc-dim">{campaign.spacecraft} · {campaign.scenarios.length} scenarios · <span className="font-mono break-all">{campaign.campaign_id}</span></p>
              <p className="mt-1 text-[13px] text-mcc-dim">AAR expert {campaign.aar_baseline.expert_time_seconds}s vs avg {campaign.aar_baseline.average_operator_time_seconds}s{campaign.aar_baseline.basis ? ' (planning estimate)' : ''}</p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close campaign runner" className="od-icon-button shrink-0">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 min-h-0 grid md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] overflow-y-auto overscroll-contain">
          <div className="min-w-0 border-b md:border-b-0 md:border-r border-mcc-line p-4 sm:p-6 space-y-5">
            <div>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-base font-semibold">Rehearsal sequence</h3>
                <span className="flex items-center gap-1.5 text-[13px] text-mcc-dim">
                  <Clock className="size-4" aria-hidden="true" />
                  {progress?.completed.length ?? 0}/{campaign.scenarios.length} completed
                </span>
              </div>
              <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-mcc-line" aria-hidden="true">
                <div className="h-full bg-mcc-info" style={{ width: `${100 * (progress?.completed.length ?? 0) / Math.max(1, campaign.scenarios.length)}%` }} />
              </div>
            </div>
            <div role="group" aria-label="Campaign playback" className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleStart}
                disabled={isStartDisabled}
                className={`od-control ${!isStartDisabled ? 'od-control-primary' : ''}`}
              >
                <Play className="w-3.5 h-3.5" />
                <span>Start campaign</span>
              </button>
              <button type="button" onClick={handlePause} disabled={!isRunning} aria-label="Pause campaign" className="od-control">
                <Pause className="w-3.5 h-3.5" />
                <span>Pause</span>
              </button>
              <button type="button" onClick={handleResume} disabled={isResumeDisabled} aria-label="Resume campaign" className={`od-control ${!isResumeDisabled ? 'od-control-primary' : ''}`}>
                <Play className="w-3.5 h-3.5" />
                <span>Resume</span>
              </button>
              <button type="button" onClick={handleCompleteCurrent} disabled={!canCompleteCurrent} className={`od-control ${isRunning && canCompleteCurrent ? 'od-control-primary' : ''}`}>
                <Award className="w-3.5 h-3.5" />
                <span>Complete Current (AAR)</span>
              </button>
            </div>

            <div className="space-y-1.5 rounded-lg border border-mcc-line bg-mcc-void/50 p-1.5">
              {/* W59: `idx` is Array.map's positional contract; rows are keyed/ordered by
                  sc.at + sc.scenario_id, not by index. This is a JSX comment container —
                  a bare `//` line in children position is NOT a comment, it compiles to a
                  literal text node and rendered in the operator's panel. */}
              {campaign.scenarios.map((sc, _idx) => {
                const isCompleted = progress?.completed.some((c) => c.scenario.at === sc.at) ?? false;
                const isCurrent = !isCompleted && !isCampaignComplete && current?.at === sc.at;
                const aar = progress?.completed.find((c) => c.scenario.at === sc.at)?.aar;
                return (
                  <div key={sc.at + sc.scenario_id} className={`rounded-md p-3 border-l-2 text-[13px] grid gap-2 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-start ${isCompleted ? 'bg-mcc-nominal/10 border-mcc-nominal/40 text-mcc-text' : isCurrent ? 'bg-mcc-panel2 border-mcc-info text-mcc-text' : 'bg-mcc-panel border-mcc-line text-mcc-dim'}`}>
                    <div className="min-w-0 break-words">
                      <div className="flex flex-wrap items-baseline gap-x-2 font-semibold">
                        <span className="font-mono text-[12px] text-mcc-info">{sc.at}</span>
                        <span>{sc.title}</span>
                      </div>
                      <div className="mt-1 text-[13px] text-mcc-dim">
                        {sc.scenario_id ? `${sc.scenario_id} • ` : ''}{sc.inject.fault} • {sc.fdir_phase} • {sc.time_limit_s}s{sc.pass ? ` • GS ${sc.pass.station} ${sc.pass.aos}→${sc.pass.los} maxEl ${sc.pass.max_elevation_deg}°` : ''}{sc.aar_briefing ? ' • AAR Briefing' : ''}
                      </div>
                    </div>
                    <div className="lg:text-right max-w-44">
                      <span className={`text-[13px] px-2 py-0.5 rounded font-semibold ${isCompleted ? (aar?.status === 'Recovered' ? 'bg-mcc-nominal/15 text-mcc-nominal border border-mcc-nominal/40' : 'bg-mcc-critical/15 text-mcc-critical border border-mcc-critical/40') : isCurrent ? 'bg-mcc-info/15 text-mcc-info border border-mcc-info/40' : 'bg-mcc-panel2 text-mcc-dim border border-mcc-line'}`}>{isCompleted ? (aar?.status ?? 'Completed') : isCurrent ? 'Running' : 'Pending'}</span>
                      {/* W59 (ISS-14): both campaign baseline surfaces carry the
                          record's own basis qualifier. This row and the AAR log line
                          below print the SAME planning-estimate figure the debrief
                          panel benchmarks against, so they must not be quieter about
                          what it is than the panel is. */}
                      {aar && <div className="mt-1 text-[13px] text-mcc-dim">Score {aar.score?.toFixed(0) ?? '—'} • {aar.durationSeconds?.toFixed(1) ?? '—'}s vs expert {aar.seniorBaselineComparison?.expertTimeSeconds ?? '—'}s {baselineQualifier(aar.seniorBaselineComparison?.basis)}</div>}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="min-w-0 p-4 sm:p-6 space-y-5 bg-mcc-panel">
            <div>
              <h3 className="mb-3 text-base font-semibold">Run log</h3>
              <div role="region" aria-label="Campaign log" tabIndex={0} className="mcc-inset h-48 overflow-y-auto break-words p-3 font-mono text-[13px] text-mcc-text focus-visible:outline-mcc-accent">
                {log.length === 0 ? <span className="text-mcc-faint">Campaign log — scenario injects and AARs will appear here. Press Start campaign to begin.</span> : log.map((l, i) => <div key={i}>{l}</div>)}
              </div>
            </div>
            <div className="border-t border-mcc-line pt-4 text-[13px] text-mcc-dim break-words">
              <span className="font-semibold text-mcc-text block mb-1">GroundPassPlanner — SGP4 predicted passes (advanced §5)</span>
              <span>Next passes computed via <code className="mcc-inset px-1 text-mcc-text">predictPasses(tle, station, window)</code> — see `utils/groundPassPlanner.ts`. Campaign YAML pass fields are pre-computed examples; live planner recomputes for actual TLE epoch.</span>
            </div>
            <div className="border-t border-mcc-line pt-4 text-[13px] text-mcc-dim break-words">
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

                  (3) "See `satellite.ts:248-252`" was a stale line number — the type is
                  types/satellite.ts, AARRecord (cited by symbol), and the scoring formula
                  lives in scenarios/scoring.ts, not in the type file. Both are cited by symbol.

                  The basis qualifier is the same shared one the AAR debrief and the
                  certificate use, so this panel cannot describe the estimate more
                  confidently than the surfaces an operator actually signs off against. */}
              Expert {campaign.aar_baseline.expert_time_seconds}s vs Avg {campaign.aar_baseline.average_operator_time_seconds}s per FDIR step {baselineQualifier(campaign.aar_baseline.basis === 'planning_estimate' ? 'planning_estimate' : undefined)} — campaign score = 100 − 0.5*(user−expert) − 5*hesitations, clamped to 0–100 (`computeFdirScore('campaign')`, scenarios/scoring.ts) — AARRecord.seniorBaselineComparison (types/satellite.ts).
            </div>
          </div>
        </div>

        <div className="px-4 sm:px-6 py-3 border-t border-mcc-line text-[12px] text-mcc-dim break-words">
          {/* A11 MINOR-3: honest provenance — this runner never reads the YAML at runtime;
              it executes the bundled JSON whose parity with the YAML is pinned by
              tests/unit/campaignYamlParity.test.ts. */}
          <span>Campaign source of truth: <code className="mcc-inset px-1.5 py-0.5 text-mcc-text">campaigns/pslv-c59.yaml</code> • this runner executes the bundled JSON, compiled from campaigns/pslv-c59.yaml (parity pinned in CI) • Compressed 12h→120s</span>
        </div>
      </DialogShell>
  );
};
