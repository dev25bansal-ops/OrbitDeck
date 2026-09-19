/**
 * 4.6 Campaign Orchestrator — chains YAML campaigns across orbital days with automated AAR
 * Loads campaigns/pslv-c59.yaml (10 scenarios T+00:00 → T+12:00) and drives twin via timed injects.
 * Produces AARRecord.seniorBaselineComparison (satellite.ts:248-252) per scenario.
 */

import { parse as parseYamlPackage } from 'yaml'; // WEB-B13: real dependency, was only reachable via undefined globalThis.jsyaml
import { FDIRScenario, AARRecord, SpacecraftModel } from '../types/satellite';
import { SCENARIO_LIBRARY } from './scenarioLibrary';
// A11 MINOR-8: the AAR score formula now lives in ONE pure scorer (scoring.ts).
import { computeFdirScore } from './scoring';

/**
 * ENH-03: the orchestrator only ever INJECTS faults into the twin — it never
 * reads state (state-derived metrics come in via completeCurrentScenario).
 * The constructor therefore accepts the structural fault-injection surface,
 * which both the real SatelliteDigitalTwin and the ENH-03 worker-transport
 * proxy (twinStore.twin) satisfy. Keeps working unchanged in unit tests.
 */
export interface TwinFaultInjector {
  injectFault(fault: string, intensity: number): void;
  clearAllFaults(): void;
}

export interface CampaignScenario {
  at: string; // "T+00:00"
  scenario_id: string; // SCN-ADCS-01
  title: string;
  inject: { fault: string; intensity: number; onset_s: number };
  pass?: { station: string; aos: string; los: string; max_elevation_deg: number };
  fdir_phase: string;
  time_limit_s: number;
  success_criteria?: string[];
  aar_briefing?: boolean;
}

export interface Campaign {
  campaign_id: string;
  title: string;
  description: string;
  spacecraft: string;
  ground_stations: string[];
  aar_baseline: { expert_time_seconds: number; average_operator_time_seconds: number };
  scenarios: CampaignScenario[];
}

// W24 FEAT-8: scenarios that could not be resolved are reported here instead of being
// silently remapped onto the first library scenario.
export interface CampaignSkippedScenario {
  scenarioId: string | null; // null when the id was missing entirely (library[0] fallback kept)
  title: string;
  reason: string;
}

export interface CampaignProgress {
  campaign: Campaign;
  currentIndex: number;
  currentScenario: CampaignScenario | null;
  startedAt: number;
  scenarioStartAt: number | null;
  completed: { scenario: CampaignScenario; aar: AARRecord }[];
  skipped: CampaignSkippedScenario[];
  isRunning: boolean;
}

// ── W24 FEAT-6: real FDIR run metrics ─────────────────────────────────────────
export interface CampaignStepCompletion {
  id: string;
  ok: boolean;
  seconds?: number; // seconds into the run when the step completed
}

export interface ScenarioCompletionData {
  elapsedSeconds?: number;
  stepCompletions?: CampaignStepCompletion[];
  rejectedCommands?: number;
  alarmsRaised?: number;
}

export interface CampaignFDIRTiming {
  elapsedSeconds: number;
  stepCompletions: CampaignStepCompletion[];
  rejectedCommands: number;
}

/**
 * W24 FEAT-6: module-level handoff carrying REAL FDIR run metrics from FDIRChecklistPanel
 * (which already measures elapsed time, per-step completion times and rejected uplinks) to
 * CampaignRunner, which passes them into CampaignOrchestrator.completeCurrentScenario.
 * Implemented as a bridge instead of new props because the panel and the campaign modal sit
 * on disjoint prop trees (App → WorkspaceGrid vs ModalLayer) and useSatelliteState is owned
 * by another agent. The buffer holds only the most recent completion and is consumed
 * (cleared) on read so one run's timings cannot be attributed to two scenarios.
 */
let latestCampaignFDIRTiming: CampaignFDIRTiming | null = null;

export function reportCampaignFDIRTiming(timing: CampaignFDIRTiming): void {
  latestCampaignFDIRTiming = timing;
}

export function takeCampaignFDIRTiming(): CampaignFDIRTiming | null {
  const timing = latestCampaignFDIRTiming;
  latestCampaignFDIRTiming = null;
  return timing;
}

/**
 * REVIEW-3 fix (campaign timing bridge leak): the buffer above persisted across campaigns,
 * so a timing completed under campaign A could be consumed by the first completion of
 * campaign B and attributed to the wrong scenario's AAR. loadCampaign()/start() now call
 * this to drop any stale handoff when a campaign is (re)loaded or begins.
 */
export function clearCampaignFDIRTiming(): void {
  latestCampaignFDIRTiming = null;
}

function parseAtToSeconds(at: string): number {
  // "T+00:00" or "T+12:00" → seconds
  const m = at.match(/T\+(\d+):(\d+)/);
  if (!m) return 0;
  return parseInt(m[1], 10) * 3600 + parseInt(m[2], 10) * 60;
}

export class CampaignOrchestrator {
  private twin: TwinFaultInjector;
  private scenarioLibrary: FDIRScenario[];
  private campaign: Campaign | null = null;
  private progress: CampaignProgress | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  // W24 FEAT-7: fault injections run on their own setTimeout — without a handle, pause()
  // could not cancel them and the fault fired while the campaign was paused.
  private injectTimer: ReturnType<typeof setTimeout> | null = null;
  // W24 WEB-B12: absolute wake times for the pending timers, kept so pause()/resume() can
  // re-arm only the REMAINING delay instead of replaying the full inter-scenario gap.
  private scenarioDueAt: number | null = null;
  private scheduledScenarioIndex: number | null = null;
  private injectDueAt: number | null = null;
  private pendingInjectScenario: CampaignScenario | null = null;
  private pausedAt: number | null = null;
  private started = false;
  private finished = false;
  private onScenarioStart?: (sc: CampaignScenario, fdir: FDIRScenario) => void;
  private onCampaignComplete?: (progress: CampaignProgress) => void;
  private onAAR?: (aar: AARRecord) => void;

  constructor(twin: TwinFaultInjector, scenarioLibrary: FDIRScenario[] = SCENARIO_LIBRARY) {
    this.twin = twin;
    // W24 FEAT-8: injectable library so tests (and embedders) can supply the exact scenario set.
    this.scenarioLibrary = scenarioLibrary;
  }

  loadCampaign(campaign: Campaign) {
    // REVIEW-4 fix: a previous campaign may still have a pending scenario-advance timer
    // and/or fault-inject timer. Clear both (plus the wake state reset below) so loading
    // a new campaign cannot fire the old campaign's timers against the new run.
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.injectTimer) clearTimeout(this.injectTimer);
    this.injectTimer = null;
    this.campaign = campaign;
    this.progress = {
      campaign,
      currentIndex: -1,
      currentScenario: null,
      startedAt: Date.now(),
      scenarioStartAt: null,
      completed: [],
      skipped: [], // W24 FEAT-8
      isRunning: false,
    };
    this.started = false;
    this.finished = false;
    // REVIEW-3 fix: drop any FDIR timing bridged by a previous campaign so the new run
    // cannot consume a stale handoff from the other bridge side (FDIRChecklistPanel).
    clearCampaignFDIRTiming();
    this.scenarioDueAt = null;
    this.scheduledScenarioIndex = null;
    this.injectDueAt = null;
    this.pendingInjectScenario = null;
    this.pausedAt = null;
    console.log(`[Campaign] Loaded ${campaign.campaign_id}: ${campaign.scenarios.length} scenarios, ${campaign.title}`);
  }

  /**
   * Load YAML text (from /campaigns/pslv-c59.yaml fetch) and parse.
   * WEB-B13 fix: this previously only worked through `globalThis.jsyaml`, which is never
   * defined, so every real YAML payload threw. JSON is still tried first (the build-time
   * campaigns/pslv-c59.json fallback keeps working), then the `yaml` package (a real
   * dependency, already used by ScenarioAuthoringModal) parses the document.
   */
  static parseYaml(yamlText: string): Campaign {
    const trimmed = yamlText.trim();
    if (trimmed.startsWith('{')) {
      try {
        return JSON.parse(trimmed) as Campaign;
      } catch { /* fall through to YAML — malformed JSON may still be valid YAML */ }
    }
    return parseYamlPackage(trimmed) as Campaign;
  }

  on(event: 'scenarioStart', cb: (sc: CampaignScenario, fdir: FDIRScenario) => void): void;
  on(event: 'campaignComplete', cb: (p: CampaignProgress) => void): void;
  on(event: 'aar', cb: (aar: AARRecord) => void): void;
  on(event: string, cb: unknown) {
    if (event === 'scenarioStart') this.onScenarioStart = cb as typeof this.onScenarioStart;
    else if (event === 'campaignComplete') this.onCampaignComplete = cb as typeof this.onCampaignComplete;
    else if (event === 'aar') this.onAAR = cb as typeof this.onAAR;
  }

  start() {
    if (!this.campaign || !this.progress) throw new Error('No campaign loaded');
    // W24 WEB-B12: idempotence guard — a double start() must not stack a second timer chain,
    // and a start after terminal completion must not resurrect a finished campaign.
    if (this.started || this.progress.isRunning) return;
    // REVIEW-3 fix (belt): also clear at run start in case a timing was bridged between
    // loadCampaign() and start().
    clearCampaignFDIRTiming();
    this.started = true;
    this.finished = false;
    // BUG-06: a pause() issued before start() froze pausedAt with no timer state to
    // protect; leaving it set makes a later resume() replay delay that elapsed before
    // the campaign even began (resume() measures remaining against that stale stamp).
    this.pausedAt = null;
    this.progress.isRunning = true;
    this.progress.startedAt = Date.now();
    this.scheduleNext(0);
    console.log('[Campaign] Started');
  }

  private scheduleNext(index: number) {
    if (!this.campaign || !this.progress) return;
    if (index >= this.campaign.scenarios.length) {
      this.progress.isRunning = false;
      this.finished = true; // W24 WEB-B12: marks resume() as a no-op after completion
      this.scenarioDueAt = null;
      this.scheduledScenarioIndex = null;
      this.onCampaignComplete?.(this.progress);
      console.log('[Campaign] Complete — AAR briefing ready');
      return;
    }
    const sc = this.campaign.scenarios[index];
    const delayMs = index === 0 ? parseAtToSeconds(sc.at) * 1000 : (parseAtToSeconds(sc.at) - parseAtToSeconds(this.campaign.scenarios[index - 1].at)) * 1000;
    // For demo, compress 12h campaign into 12*10s = 120s (1h → 10s) unless VITE_CAMPAIGN_REALTIME=true
    const compress = (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_CAMPAIGN_REALTIME === 'true' ? 1 : 0.0027; // 12h → 120s
    const compressedDelay = Math.max(3000, delayMs * compress);

    // BUG-06: scheduleNext is reachable while the campaign is PAUSED —
    // completeCurrentScenario() can be called during a pause (its UI button is not
    // disabled on pause), and it advances via scheduleNext. Arming a live timer here
    // would let the next scenario runScenario/beginScenario (and its fault inject)
    // fire mid-pause. When paused we instead record the due time — shifted so that NO
    // delay elapses during the pause — and let resume() arm the timer.
    if (this.pausedAt !== null) {
      this.scenarioDueAt = this.pausedAt + compressedDelay;
      this.scheduledScenarioIndex = index;
      this.timer = null;
      return;
    }
    // W24 WEB-B12: record the absolute wake time + index so pause()/resume() can re-arm
    // only the remaining delay.
    this.scenarioDueAt = Date.now() + compressedDelay;
    this.scheduledScenarioIndex = index;
    this.timer = setTimeout(() => {
      this.timer = null;
      // W24 WEB-B12: the wake time is consumed — pause() must not try to re-arm it.
      this.scenarioDueAt = null;
      this.scheduledScenarioIndex = null;
      this.runScenario(this.campaign!.scenarios[index], index);
    }, compressedDelay);
  }

  private runScenario(sc: CampaignScenario, index: number) {
    if (!this.campaign || !this.progress) return;
    this.progress.currentIndex = index;
    this.progress.currentScenario = sc;
    this.progress.scenarioStartAt = Date.now();

    // W24 FEAT-8: resolve the FDIR checklist by id. Unknown ids are SKIPPED (warned and
    // recorded in progress.skipped) instead of being silently remapped to SCENARIO_LIBRARY[0]
    // (ADCS-RW-001) — a campaign mid-run must not crash, and the AAR must not credit the
    // wrong scenario. The library[0] fallback is kept ONLY for a missing/empty scenario_id,
    // and that fallback is recorded in the result too.
    if (!sc.scenario_id) {
      this.progress.skipped.push({
        scenarioId: null,
        title: sc.title,
        reason: 'scenario_id missing — defaulted to first library scenario (FEAT-8)',
      });
      this.beginScenario(sc, this.scenarioLibrary[0]);
      return;
    }
    const fdir = this.scenarioLibrary.find((s) => s.id === sc.scenario_id);
    if (!fdir) {
      console.warn(`[Campaign] Scenario id '${sc.scenario_id}' not in library — skipping '${sc.title}' (FEAT-8)`);
      this.progress.skipped.push({
        scenarioId: sc.scenario_id,
        title: sc.title,
        reason: 'scenario_id not found in library — skipped (FEAT-8)',
      });
      this.scheduleNext(index + 1);
      return;
    }
    this.beginScenario(sc, fdir);
  }

  private beginScenario(sc: CampaignScenario, fdir: FDIRScenario) {
    this.twin.clearAllFaults();
    // Schedule fault injection after onset_s (also compressed).
    // W24 FEAT-7: keep the handle + wake time so pause() cancels the injection and
    // resume() re-arms only the remaining delay.
    const compress = (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_CAMPAIGN_REALTIME === 'true' ? 1 : 0.0027;
    // BUG-06 residual: a re-begin must never orphan a live inject handle. Pre-fix this
    // assignment overwrote injectTimer without clearing it, so any path reaching
    // beginScenario with an inject already pending (e.g. the resume-path duplicate
    // restart) left TWO live firePendingInject timers — the orphan fired at the earlier
    // of the two due times, landing the inject before its recomputed onset.
    if (this.injectTimer) clearTimeout(this.injectTimer);
    this.pendingInjectScenario = sc;
    this.injectDueAt = Date.now() + sc.inject.onset_s * 1000 * compress;
    this.injectTimer = setTimeout(() => this.firePendingInject(), this.injectDueAt - Date.now());
    this.onScenarioStart?.(sc, fdir);
  }

  private firePendingInject() {
    this.injectTimer = null;
    const sc = this.pendingInjectScenario;
    this.pendingInjectScenario = null;
    this.injectDueAt = null;
    if (!sc) return;
    this.twin.injectFault(sc.inject.fault, sc.inject.intensity);
    console.log(`[Campaign] Injected ${sc.inject.fault} @ ${sc.at} — ${sc.title}`);
  }

  /**
   * Call when operator completes current scenario (via FDIRChecklistPanel onComplete).
   * Computes AAR with seniorBaselineComparison and advances.
   *
   * W24 FEAT-6: when the caller supplies real FDIR run data (elapsed time, per-step
   * completions, rejected uplinks, alarms) the AAR is derived from it; the synthetic
   * constants are only used when NO real data was provided.
   */
  completeCurrentScenario(opts: ScenarioCompletionData & { hesitationCount?: number; mistakes?: string[] } = {}): AARRecord | null {
    if (!this.campaign || !this.progress || !this.progress.currentScenario || this.progress.scenarioStartAt === null) return null;
    const sc = this.progress.currentScenario;
    const durationSeconds = (Date.now() - this.progress.scenarioStartAt) / 1000;
    const baseline = this.campaign.aar_baseline;

    const stepCompletions = opts.stepCompletions;
    const hasRealData =
      Boolean(stepCompletions?.length) ||
      opts.elapsedSeconds !== undefined ||
      opts.rejectedCommands !== undefined ||
      opts.alarmsRaised !== undefined;

    let stepsCompleted: number;
    let totalSteps: number;
    let reactionTimeSeconds: number;
    let subsystemIntegrityPcts: AARRecord['subsystemIntegrityPcts'];

    if (hasRealData) {
      // W24 FEAT-6: derive every metric from the actual run.
      stepsCompleted = stepCompletions?.length ?? 0;
      totalSteps = this.resolveLibraryScenario(sc)?.steps.length ?? stepsCompleted;
      // Reaction time = real detect-phase duration, i.e. when the FIRST (detect) step completed.
      reactionTimeSeconds = stepCompletions?.[0]?.seconds ?? opts.elapsedSeconds ?? durationSeconds * 0.3;
      // Deterministic integrity model: start at 100 and subtract a documented penalty per
      // rejected uplink (4 pts), missed step (6 pts) and raised alarm (2 pts), clamped to
      // [0, 100]. The value is uniform across subsystems — per-subsystem telemetry stays in
      // the twin (useSatelliteState) and is out of scope for the campaign AAR.
      const missedSteps = Math.max(0, totalSteps - stepsCompleted);
      const penalty = (opts.rejectedCommands ?? 0) * 4 + missedSteps * 6 + (opts.alarmsRaised ?? 0) * 2;
      const integrity = Math.max(0, Math.min(100, 100 - penalty));
      subsystemIntegrityPcts = { adcs: integrity, eps: integrity, thermal: integrity, comms: integrity };
    } else {
      // DEMO-ONLY FALLBACK (W24 FEAT-6): synthetic placeholder metrics for runs with no
      // interactive FDIR checklist data. These are NOT measured values — never present
      // them as real operator performance; they only keep demo campaigns rendering.
      stepsCompleted = 3;
      totalSteps = 3;
      reactionTimeSeconds = durationSeconds * 0.3;
      subsystemIntegrityPcts = { adcs: 96, eps: 94, thermal: 98, comms: 100 };
    }

    // A11 MINOR-7: the "Recovered" verdict must not contradict the checklist's own
    // budget. The campaign's time_limit_s is a shorthand (e.g. 30 s for SCN-PROP-04)
    // while the resolved library scenario's steps can declare a much larger total
    // (45+60+40 = 145 s). An operator who stays inside EVERY step's declared limit
    // would still be marked "Mission Impaired" by the campaign line alone. The
    // effective limit is therefore max(campaign time_limit_s, sum of resolved step
    // time_limit_s + 30 s slack); when the scenario id does not resolve, only the
    // campaign limit applies (no step budget exists to widen it).
    const resolvedScenario = this.resolveLibraryScenario(sc);
    const stepBudgetS = resolvedScenario
      ? resolvedScenario.steps.reduce((sum, st) => sum + (st.timeLimitSeconds ?? 0), 0) + 30
      : 0;
    const effectiveTimeLimitS = Math.max(sc.time_limit_s, stepBudgetS);

    const aar: AARRecord = {
      scenarioId: sc.scenario_id,
      scenarioTitle: sc.title,
      startTime: this.progress.scenarioStartAt,
      endTime: Date.now(),
      durationSeconds,
      status: durationSeconds <= effectiveTimeLimitS ? 'Recovered' : 'Mission Impaired',
      // A11 MINOR-8: 'campaign' scoring model (time vs expert baseline + 5 pts per
      // hesitation) — formula canonical in scenarios/scoring.ts.
      score: computeFdirScore('campaign', {
        elapsedSeconds: durationSeconds,
        expertSeconds: baseline.expert_time_seconds,
        hesitationCount: opts.hesitationCount ?? 0,
      }),
      reactionTimeSeconds,
      stepsCompleted,
      totalSteps,
      hesitationCount: opts.hesitationCount || 0,
      mistakes: opts.mistakes || [],
      seniorBaselineComparison: {
        expertTimeSeconds: baseline.expert_time_seconds,
        averageOperatorTimeSeconds: baseline.average_operator_time_seconds,
        userTimeSeconds: durationSeconds,
      },
      // Still a proxy (10 logs/s) — real per-run log counts live in the ring buffer, which
      // the campaign orchestrator has no access to (see useSatelliteState AAR builder).
      telemetryLogCount: Math.floor(durationSeconds * 10),
      subsystemIntegrityPcts,
      // ARCH-03: explicitly flag when AAR metrics are from the demo fallback
      isSynthetic: !hasRealData,
    };
    this.progress.completed.push({ scenario: sc, aar });
    this.onAAR?.(aar);
    // BUG-06: the completed scenario's pending fault inject must not survive into the
    // next scenario's window. completeCurrentScenario is callable while the campaign is
    // PAUSED (the UI's "Complete Current" button stays enabled on pause); without this
    // reset, a later resume() would fire the completed scenario's inject into whichever
    // scenario is running by then — a reordering of the campaign timeline. Clearing both
    // the timer and the slot state here makes the inject's lifecycle end with its scenario.
    if (this.injectTimer) {
      clearTimeout(this.injectTimer);
      this.injectTimer = null;
    }
    this.pendingInjectScenario = null;
    this.injectDueAt = null;
    // Advance
    this.scheduleNext(this.progress.currentIndex + 1);
    return aar;
  }

  private resolveLibraryScenario(sc: CampaignScenario): FDIRScenario | undefined {
    return sc.scenario_id ? this.scenarioLibrary.find((s) => s.id === sc.scenario_id) : undefined;
  }

  pause() {
    // W24 FEAT-7: cancel BOTH pending timers — the scenario advance and the fault injection.
    // W24 WEB-B12: freeze pausedAt once so repeated pauses don't leak remaining delay.
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.injectTimer) clearTimeout(this.injectTimer);
    this.injectTimer = null;
    if (this.pausedAt === null) this.pausedAt = Date.now();
    if (this.progress) this.progress.isRunning = false;
  }

  resume() {
    // W24 WEB-B12: no-op unless we are resuming a paused, non-finished campaign —
    // previously resume() after completion re-fired onCampaignComplete.
    if (!this.started || this.finished || !this.progress || this.progress.isRunning) return;
    const now = Date.now();
    const pausedAt = this.pausedAt ?? now;
    this.pausedAt = null;
    this.progress.isRunning = true;
    // Re-arm the pending scenario advance with only the REMAINING delay (WEB-B12),
    // not the full inter-scenario gap.
    if (this.scenarioDueAt !== null && this.scheduledScenarioIndex !== null) {
      // BUG-06: completeCurrentScenario() while paused leaves a LIVE timer armed by its
      // scheduleNext() call. resume() must clear it before re-arming, or the handle is
      // orphaned and runScenario fires TWICE (duplicate onScenarioStart, and the second
      // beginScenario overwrites pendingInjectScenario without clearing the first inject
      // timer → a double injectFault / clear-then-reinject blip).
      if (this.timer) clearTimeout(this.timer);
      const remaining = Math.max(0, this.scenarioDueAt - pausedAt);
      this.scenarioDueAt = now + remaining;
      const index = this.scheduledScenarioIndex;
      this.timer = setTimeout(() => {
        this.timer = null;
        // BUG-06 residual: consume the wake pair HERE, exactly like scheduleNext's own
        // callback above. Pre-fix, this callback left scenarioDueAt/scheduledScenarioIndex
        // stale, so a SECOND pause/resume cycle issued while this resume-started scenario
        // was running found the pair set with a dueAt already in the past →
        // remaining = max(0, dueAt − pausedAt) = 0 → runScenario fired IMMEDIATELY and
        // duplicate-restarted the scenario: a second onScenarioStart, a clearAllFaults()
        // wiping live injects, a reset scenarioStartAt (distorting the AAR
        // durationSeconds basis) and an orphaned inject timer firing early.
        this.scenarioDueAt = null;
        this.scheduledScenarioIndex = null;
        this.runScenario(this.campaign!.scenarios[index], index);
      }, remaining);
    }
    // Re-arm the pending fault injection with its remaining delay (FEAT-7).
    if (this.pendingInjectScenario && this.injectDueAt !== null) {
      const remaining = Math.max(0, this.injectDueAt - pausedAt);
      this.injectDueAt = now + remaining;
      this.injectTimer = setTimeout(() => this.firePendingInject(), remaining);
    }
  }

  getProgress(): CampaignProgress | null {
    return this.progress;
  }

  destroy() {
    if (this.timer) clearTimeout(this.timer);
    if (this.injectTimer) clearTimeout(this.injectTimer); // W24 FEAT-7
    this.injectTimer = null;
  }
}
