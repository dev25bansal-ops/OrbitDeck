import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  CampaignOrchestrator,
  Campaign,
  CampaignProgress,
  campaignDiagnostics,
  reportCampaignFDIRTiming,
  takeCampaignFDIRTiming,
  clearCampaignFDIRTiming,
  validateCampaignAgainstSchema,
} from '../../src/scenarios/campaignOrchestrator';
import type { SatelliteDigitalTwin } from '../../src/sim/physicsEngine';
import type { AARRecord, FDIRScenario, FDIRStep } from '../../src/types/satellite';

// W24 work package: campaign AARs must tell the truth (FEAT-6), pause/resume must handle
// pending timers correctly (FEAT-7 / WEB-B12), unknown scenario ids must be skipped, not
// silently remapped (FEAT-8), and parseYaml must actually parse YAML (WEB-B13).

// Timings under the default compression factor (VITE_CAMPAIGN_REALTIME unset → 0.0027):
//  - first scenario at T+00:00 → max(3000, 0) = 3000 ms
//  - gap T+00:00 → T+01:00 = 3600 s → 3_600_000 * 0.0027 = 9720 ms
//  - onset_s = 10000 → 10_000_000 * 0.0027 = 27000 ms
const FIRST_SCENARIO_MS = 3000;
const ONE_HOUR_GAP_MS = 9720;
const LONG_ONSET_MS = 27000;

function makeStep(i: number): FDIRStep {
  return {
    id: `s${i + 1}`,
    phase: 'detect',
    label: `Step ${i + 1}`,
    description: 'test step',
    actionRequired: 'none',
    completed: false,
    consequencesIfSkipped: 'none',
  };
}

function makeScenario(id: string, stepCount = 3): FDIRScenario {
  return {
    id,
    code: id,
    title: `FDIR ${id}`,
    subsystem: 'adcs',
    difficulty: 'Standard',
    summary: 'test scenario',
    historicalAnalog: 'test analog',
    triggerTimeSeconds: 0,
    steps: Array.from({ length: stepCount }, (_, i) => makeStep(i)),
    successCriteria: ['recovered'],
    recommendedTelemetryLookups: [],
  };
}

function makeCampaign(
  ids: string[],
  opts: { ats?: string[]; onsetS?: number[]; baselineBasis?: string } = {},
): Campaign {
  return {
    campaign_id: 'test-campaign',
    title: 'Test Campaign',
    description: 'test',
    spacecraft: 'isro-ims1-01',
    ground_stations: [],
    // W59 (ISS-14): the baseline's `basis` is settable per-fixture so the
    // propagation into the AAR record can be tested both ways. The default fixture
    // omits it — a campaign is authored data and `basis` is optional on the document.
    aar_baseline: {
      expert_time_seconds: 95,
      average_operator_time_seconds: 165,
      ...(opts.baselineBasis === undefined ? {} : { basis: opts.baselineBasis }),
    },
    scenarios: ids.map((id, i) => ({
      at: opts.ats?.[i] ?? 'T+00:00',
      scenario_id: id,
      title: `Scenario ${i + 1}`,
      inject: { fault: 'RW2_BEARING_DEGRADATION', intensity: 1, onset_s: opts.onsetS?.[i] ?? 5 },
      fdir_phase: 'detect',
      time_limit_s: 600,
    })),
  };
}

function makeTwin() {
  return { clearAllFaults: vi.fn(), injectFault: vi.fn() } as unknown as SatelliteDigitalTwin;
}

describe('CampaignOrchestrator.parseYaml (WEB-B13)', () => {
  it('parses a minimal campaign YAML document via the yaml package', () => {
    const yamlText = `
campaign_id: yaml-campaign
title: YAML Campaign
description: parsed by the yaml package, not globalThis.jsyaml
spacecraft: isro-ims1-01
ground_stations:
  - istrac-blr
aar_baseline:
  expert_time_seconds: 95
  average_operator_time_seconds: 165
scenarios:
  - at: T+00:00
    scenario_id: SCN-ADCS-01
    title: First
    inject:
      fault: RW2_BEARING_DEGRADATION
      intensity: 1
      onset_s: 5
    fdir_phase: detect
    time_limit_s: 60
`;
    const campaign = CampaignOrchestrator.parseYaml(yamlText);
    expect(campaign.campaign_id).toBe('yaml-campaign');
    expect(campaign.title).toBe('YAML Campaign');
    expect(campaign.aar_baseline.expert_time_seconds).toBe(95);
    expect(campaign.ground_stations).toEqual(['istrac-blr']);
    expect(campaign.scenarios).toHaveLength(1);
    expect(campaign.scenarios[0].scenario_id).toBe('SCN-ADCS-01');
    expect(campaign.scenarios[0].inject.fault).toBe('RW2_BEARING_DEGRADATION');
    expect(campaign.scenarios[0].time_limit_s).toBe(60);
  });

  it('still parses JSON campaign payloads (existing behavior kept)', () => {
    const campaign = CampaignOrchestrator.parseYaml(JSON.stringify(makeCampaign(['SCN-A'])));
    expect(campaign.campaign_id).toBe('test-campaign');
    expect(campaign.scenarios[0].scenario_id).toBe('SCN-A');
  });
});

describe('Campaign offset validation', () => {
  it('keeps chronology anchored to the last valid entry when an earlier entry is rejected', () => {
    const campaign = makeCampaign(['SCN-A', 'SCN-B', 'SCN-C'], {
      ats: ['T+00:00', 'T+02:00', 'T+01:00'],
    });
    campaign.scenarios[1].inject.fault = 'NOT_A_FAULT';
    const orchestrator = new CampaignOrchestrator(makeTwin(), [makeScenario('SCN-A'), makeScenario('SCN-B'), makeScenario('SCN-C')]);

    expect(validateCampaignAgainstSchema(campaign)).toContain(
      '/scenarios/1/inject/fault: "NOT_A_FAULT" is not a supported fault',
    );
    expect(validateCampaignAgainstSchema(campaign)).not.toContain(
      '/scenarios/2/at: must be chronologically after the previous scenario',
    );

    const result = orchestrator.loadCampaign(campaign);
    expect(result.campaign?.scenarios.map((scenario) => scenario.scenario_id)).toEqual(['SCN-A', 'SCN-C']);
  });
});

describe('Campaign fault references (Scenarios I-9)', () => {
  it('normalizes a supported alias before the campaign is installed', () => {
    const campaign = makeCampaign(['SCN-A']);
    campaign.scenarios[0].inject.fault = 'FRICTION_RAMP';
    const orch = new CampaignOrchestrator(makeTwin(), [makeScenario('SCN-A')]);
    const result = orch.loadCampaign(campaign);
    expect(result.ok).toBe(true);
    expect(result.rejected).toHaveLength(0);
    expect(result.campaign?.scenarios[0].inject.fault).toBe('RW2_BEARING_DEGRADATION');
  });

  it('rejects an unknown fault before scheduling', () => {
    const campaign = makeCampaign(['SCN-A']);
    campaign.scenarios[0].inject.fault = 'NOT_A_FAULT';
    expect(validateCampaignAgainstSchema(campaign)).toContain(
      '/scenarios/0/inject/fault: "NOT_A_FAULT" is not a supported fault',
    );
    const orch = new CampaignOrchestrator(makeTwin(), [makeScenario('SCN-A')]);
    const result = orch.loadCampaign(campaign);
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0].errors).toContain(
      '/scenarios/0/inject/fault: "NOT_A_FAULT" is not a supported fault',
    );
  });

  it('forwards authored inject parameters to the twin', async () => {
    vi.useFakeTimers();
    const twin = makeTwin();
    const campaign = makeCampaign(['SCN-A']);
    campaign.scenarios[0].inject.onset_s = 0;
    campaign.scenarios[0].inject.parameters = {
      friction_rate_per_sec: 0.01,
      corrupted_pattern_matching: true,
    };
    const orch = new CampaignOrchestrator(twin, [makeScenario('SCN-A')]);
    orch.loadCampaign(campaign);
    orch.start();

    await vi.advanceTimersByTimeAsync(FIRST_SCENARIO_MS + 1);

    expect(twin.injectFault).toHaveBeenCalledWith('RW2_BEARING_DEGRADATION', 1, {
      friction_rate_per_sec: 0.01,
      corrupted_pattern_matching: true,
    });
    orch.destroy();
    vi.useRealTimers();
  });
});

describe('reportCampaignFDIRTiming / takeCampaignFDIRTiming bridge (W24 FEAT-6)', () => {
  it('hands off the latest run metrics once, then clears', () => {
    expect(takeCampaignFDIRTiming()).toBeNull();
    const timing = {
      elapsedSeconds: 12,
      stepCompletions: [{ id: 's1', ok: true, seconds: 3 }],
      rejectedCommands: 1,
    };
    reportCampaignFDIRTiming(timing);
    expect(takeCampaignFDIRTiming()).toEqual(timing);
    expect(takeCampaignFDIRTiming()).toBeNull();
  });
});

describe('clearCampaignFDIRTiming cross-campaign leak guard (REVIEW-3)', () => {
  afterEach(() => {
    // Keep the module-level bridge clean for later suites.
    clearCampaignFDIRTiming();
  });

  it('take-after-clear returns null', () => {
    reportCampaignFDIRTiming({
      elapsedSeconds: 5,
      stepCompletions: [{ id: 's1', ok: true, seconds: 1 }],
      rejectedCommands: 0,
    });
    clearCampaignFDIRTiming();
    expect(takeCampaignFDIRTiming()).toBeNull();
  });

  it('a timing reported under campaign A is not consumed after loadCampaign(B)', () => {
    const orch = new CampaignOrchestrator(makeTwin(), [makeScenario('SCN-A'), makeScenario('SCN-B')]);
    orch.loadCampaign(makeCampaign(['SCN-A']));
    reportCampaignFDIRTiming({
      elapsedSeconds: 9,
      stepCompletions: [{ id: 's1', ok: true, seconds: 2 }],
      rejectedCommands: 0,
    });
    orch.loadCampaign(makeCampaign(['SCN-B'])); // new campaign must drop the stale handoff
    expect(takeCampaignFDIRTiming()).toBeNull();
  });

  it('start() also clears any stale bridge entry', () => {
    const orch = new CampaignOrchestrator(makeTwin(), [makeScenario('SCN-A')]);
    reportCampaignFDIRTiming({ elapsedSeconds: 9, stepCompletions: [], rejectedCommands: 0 });
    orch.loadCampaign(makeCampaign(['SCN-A']));
    orch.start();
    expect(takeCampaignFDIRTiming()).toBeNull();
    orch.pause(); // cancel the scheduled scenario timer (real timers in this describe)
  });
});

describe('CampaignOrchestrator.loadCampaign timer cleanup (REVIEW-4)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('loadCampaign clears the previous campaign’s pending scenario and inject timers', () => {
    const onStart = vi.fn();
    const twin = makeTwin();
    const orch = new CampaignOrchestrator(twin, [makeScenario('SCN-A')]);
    orch.loadCampaign(makeCampaign(['SCN-A'], { onsetS: [10000] }));
    orch.on('scenarioStart', onStart);
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS); // scenario 1 running; inject timer pending (+27000 ms)
    expect(vi.getTimerCount()).toBe(1); // the pending fault-inject timer

    orch.loadCampaign(makeCampaign(['SCN-A'], { onsetS: [10000] })); // reload mid-run
    expect(vi.getTimerCount()).toBe(0); // REVIEW-4: both timers cleared
    vi.advanceTimersByTime(LONG_ONSET_MS + FIRST_SCENARIO_MS + ONE_HOUR_GAP_MS);
    expect(twin.injectFault).not.toHaveBeenCalled(); // stale inject must not fire
    // The one legitimate scenarioStart happened BEFORE the reload; nothing may fire after it.
    expect(onStart).toHaveBeenCalledTimes(1);
  });
});

describe('CampaignOrchestrator AAR metrics (W24 FEAT-6)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('derives stepsCompleted/totalSteps, reaction time and integrity from real run data', () => {
    const library = [makeScenario('SCN-A', 5)];
    const orch = new CampaignOrchestrator(makeTwin(), library);
    orch.loadCampaign(makeCampaign(['SCN-A']));
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS); // scenario starts

    const aar = orch.completeCurrentScenario({
      elapsedSeconds: 40,
      stepCompletions: [
        { id: 's1', ok: true, seconds: 7 },
        { id: 's2', ok: true, seconds: 19 },
        { id: 's3', ok: true, seconds: 40 },
      ],
      rejectedCommands: 2,
    });
    expect(aar).not.toBeNull();
    expect(aar!.stepsCompleted).toBe(3); // from stepCompletions length
    expect(aar!.totalSteps).toBe(5); // from the real library scenario's step count
    expect(aar!.reactionTimeSeconds).toBe(7); // real first (detect) step completion time
    // penalty = 2 rejected × 4 + 2 missed × 6 + 0 alarms × 2 = 20 → integrity 80 everywhere
    expect(aar!.subsystemIntegrityPcts).toEqual({ adcs: 80, eps: 80, thermal: 80, comms: 80 });
  });

  it('keeps the documented demo-only synthetic fallback when no real data is provided', () => {
    const orch = new CampaignOrchestrator(makeTwin(), [makeScenario('SCN-A', 4)]);
    orch.loadCampaign(makeCampaign(['SCN-A']));
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);

    const aar = orch.completeCurrentScenario();
    expect(aar).not.toBeNull();
    expect(aar!.stepsCompleted).toBe(3);
    expect(aar!.totalSteps).toBe(3);
    expect(aar!.reactionTimeSeconds).toBe(aar!.durationSeconds * 0.3);
    expect(aar!.subsystemIntegrityPcts).toEqual({ adcs: 96, eps: 94, thermal: 98, comms: 100 });
  });
});

describe('CampaignOrchestrator pause/resume timers (W24 FEAT-7 / WEB-B12)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('pause cancels the pending fault-injection timer; resume re-arms only the remainder', () => {
    const twin = makeTwin();
    const orch = new CampaignOrchestrator(twin, [makeScenario('SCN-A')]);
    orch.loadCampaign(makeCampaign(['SCN-A'], { onsetS: [10000] }));
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS); // scenario starts; inject due at +27000 ms
    vi.advanceTimersByTime(5000); // t = 8000, inject still 22000 ms away
    orch.pause();
    vi.advanceTimersByTime(60000);
    expect(twin.injectFault).not.toHaveBeenCalled(); // paused → no injection fired

    orch.resume();
    vi.advanceTimersByTime(21999);
    expect(twin.injectFault).not.toHaveBeenCalled(); // remainder not yet elapsed
    vi.advanceTimersByTime(1);
    expect(twin.injectFault).toHaveBeenCalledTimes(1);
  });

  it('resume re-arms only the remaining inter-scenario delay, not the full gap', () => {
    const onStart = vi.fn();
    const orch = new CampaignOrchestrator(makeTwin(), [makeScenario('SCN-A'), makeScenario('SCN-B')]);
    orch.loadCampaign(makeCampaign(['SCN-A', 'SCN-B'], { ats: ['T+00:00', 'T+01:00'] }));
    orch.on('scenarioStart', onStart);
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS); // scenario 1 starts at t = 3000
    expect(onStart).toHaveBeenCalledTimes(1);
    orch.completeCurrentScenario(); // schedules scenario 2 at t = 3000 + 9720 = 12720

    vi.advanceTimersByTime(2000); // 2000 ms into the 9720 ms gap → t = 5000
    orch.pause();
    orch.resume(); // remaining = 9720 − 2000 = 7720 → scenario 2 still fires at t = 12720
    vi.advanceTimersByTime(7719);
    expect(onStart).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(onStart).toHaveBeenCalledTimes(2);
  });

  it('resume after completion and double start() are no-ops', () => {
    const onStart = vi.fn();
    const onComplete = vi.fn();
    const orch = new CampaignOrchestrator(makeTwin(), [makeScenario('SCN-A'), makeScenario('SCN-B')]);
    orch.loadCampaign(makeCampaign(['SCN-A', 'SCN-B'], { ats: ['T+00:00', 'T+01:00'] }));
    orch.on('scenarioStart', onStart);
    orch.on('campaignComplete', onComplete);

    orch.start();
    orch.start(); // double invoke — must not stack a second timer
    expect(vi.getTimerCount()).toBe(1);
    expect(onStart).not.toHaveBeenCalled();

    vi.advanceTimersByTime(FIRST_SCENARIO_MS);
    expect(onStart).toHaveBeenCalledTimes(1);
    orch.completeCurrentScenario();
    vi.advanceTimersByTime(ONE_HOUR_GAP_MS + 100); // scenario 2 starts and its inject fires
    expect(onStart).toHaveBeenCalledTimes(2);
    orch.completeCurrentScenario();
    expect(onComplete).toHaveBeenCalledTimes(1);

    orch.resume(); // post-completion resume must not re-fire onCampaignComplete
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('resume() before start() is a no-op', () => {
    const onStart = vi.fn();
    const orch = new CampaignOrchestrator(makeTwin(), [makeScenario('SCN-A')]);
    orch.loadCampaign(makeCampaign(['SCN-A']));
    orch.on('scenarioStart', onStart);
    orch.resume();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS * 10);
    expect(onStart).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  // ── BUG-06: pause/resume must not drop, duplicate or reorder sub-second injects ──

  it('pause→resume neither drops, duplicates nor reorders the pending inject (BUG-06)', () => {
    const twin = makeTwin();
    const orch = new CampaignOrchestrator(twin, [makeScenario('SCN-A')]);
    orch.loadCampaign(makeCampaign(['SCN-A'], { onsetS: [5] })); // inject due 5000*0.0027 = 13.5ms after start
    orch.start();
    // First scenario fires at FIRST_SCENARIO_MS; its inject is then 13.5ms away.
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);
    expect(twin.injectFault).not.toHaveBeenCalled();
    expect(twin.clearAllFaults).toHaveBeenCalledTimes(1); // beginScenario ran

    // Pause in the SAME sub-second window as the inject, advance well past its due
    // time, then resume — exactly once, in order, and at the preserved remainder.
    orch.pause();
    vi.advanceTimersByTime(60_000);
    expect(twin.injectFault).not.toHaveBeenCalled(); // not dropped-fired while paused

    orch.resume();
    vi.advanceTimersByTime(12); // inject remainder is 13.5ms — not yet elapsed
    expect(twin.injectFault).not.toHaveBeenCalled();
    vi.advanceTimersByTime(3);
    expect(twin.injectFault).toHaveBeenCalledTimes(1); // neither dropped nor duplicated
    expect(twin.injectFault).toHaveBeenCalledWith('RW2_BEARING_DEGRADATION', 1);
    expect(twin.clearAllFaults).toHaveBeenCalledTimes(1); // no reorder → no re-beginScenario
  });

  it('completeCurrentScenario() while paused does not let the next scenario run mid-pause (BUG-06)', () => {
    const onStart = vi.fn();
    const twin = makeTwin();
    const orch = new CampaignOrchestrator(twin, [makeScenario('SCN-A'), makeScenario('SCN-B')]);
    orch.loadCampaign(makeCampaign(['SCN-A', 'SCN-B'], { ats: ['T+00:00', 'T+01:00'] }));
    orch.on('scenarioStart', onStart);
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS); // scenario 1 running
    expect(onStart).toHaveBeenCalledTimes(1);

    orch.pause();
    const aar = orch.completeCurrentScenario(); // allowed while paused (UI button stays enabled)
    expect(aar).not.toBeNull();
    vi.advanceTimersByTime(ONE_HOUR_GAP_MS * 2); // nothing may run while paused
    expect(onStart).toHaveBeenCalledTimes(1); // scenario 2 must NOT start mid-pause
    expect(twin.injectFault).not.toHaveBeenCalled(); // no mid-pause inject either

    orch.resume(); // scenario 2 must now advance — exactly once, with a live timer
    vi.advanceTimersByTime(ONE_HOUR_GAP_MS - 1);
    expect(onStart).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(onStart).toHaveBeenCalledTimes(2); // exactly once — the old orphaned-timer double-fire is gone
    expect((onStart.mock.calls[1][0] as { scenario_id: string }).scenario_id).toBe('SCN-B');
    // the completed scenario's pending inject was retired at completion — scenario 2's
    // own inject (not scenario 1's) must be the only future fault
    expect(twin.injectFault).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100); // scenario 2's inject (onset 5s → 13.5ms) fires now
    expect(twin.injectFault).toHaveBeenCalledTimes(1);
  });

  it('resume() after a complete-while-paused fires runScenario once (no orphaned timer) (BUG-06)', () => {
    // Regression pin for the resume() orphan: pre-fix, resume() assigned this.timer
    // without clearing the mid-pause-armed timer, so both fired.
    const onStart = vi.fn();
    const orch = new CampaignOrchestrator(makeTwin(), [makeScenario('SCN-A'), makeScenario('SCN-B')]);
    orch.loadCampaign(makeCampaign(['SCN-A', 'SCN-B'], { ats: ['T+00:00', 'T+01:00'] }));
    orch.on('scenarioStart', onStart);
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);
    orch.pause();
    orch.completeCurrentScenario();
    expect(vi.getTimerCount()).toBe(0); // paused: scheduleNext must NOT arm a live timer

    orch.resume();
    expect(vi.getTimerCount()).toBe(1); // exactly one timer re-armed
    vi.advanceTimersByTime(ONE_HOUR_GAP_MS + 100);
    expect(onStart).toHaveBeenCalledTimes(2); // 1 initial + 1 post-resume, never 3
  });

  it('a completed scenario’s orphaned inject timer cannot fire the next scenario’s fault early (BUG-06)', () => {
    // Pre-fix, completeCurrentScenario left scenario 1’s inject timer armed; scenario 2’s
    // beginScenario then OVERWROTE pendingInjectScenario. The orphan fired firePendingInject
    // with the CURRENT pending — scenario 2’s fault — at scenario 1’s original wake time,
    // 17280 ms before scenario 2’s scheduled onset: a genuine inject reordering.
    const twin = makeTwin();
    const orch = new CampaignOrchestrator(twin, [makeScenario('SCN-A'), makeScenario('SCN-B')]);
    orch.loadCampaign(makeCampaign(['SCN-A', 'SCN-B'], { ats: ['T+00:00', 'T+01:00'], onsetS: [10000, 10000] }));
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS); // scenario 1 running; its inject due at t+27000
    orch.completeCurrentScenario(); // completes long before its inject fires
    vi.advanceTimersByTime(ONE_HOUR_GAP_MS); // scenario 2 begins at t=12720; its inject due at t=39720
    // Pre-fix orphan (scenario 1’s timer, due t=30000) would fire scenario 2’s fault
    // (pendingInjectScenario had been overwritten) at t=30000 — 9720 ms early. Advance
    // past the orphan wake time but NOT to scenario 2’s own onset.
    vi.advanceTimersByTime(18_000); // t = 30720 — past the orphan (30000), before onset (39720)
    expect(twin.injectFault).not.toHaveBeenCalled();
    vi.advanceTimersByTime(10_000); // t = 40720 — past scenario 2’s true onset (39720)
    expect(twin.injectFault).toHaveBeenCalledTimes(1); // fired once, at its own onset
  });

  it('pause() before start() no longer freezes a stale pausedAt stamp (BUG-06)', () => {
    // Pre-fix, pause-before-start set pausedAt; start() did not reset it, so a later
    // pause→resume measured remaining delay against the stale stamp and replayed delay
    // that elapsed before the campaign began.
    const onStart = vi.fn();
    const orch = new CampaignOrchestrator(makeTwin(), [makeScenario('SCN-A'), makeScenario('SCN-B')]);
    orch.loadCampaign(makeCampaign(['SCN-A', 'SCN-B'], { ats: ['T+00:00', 'T+01:00'] }));
    orch.on('scenarioStart', onStart);
    orch.pause(); // before start — must be inert
    orch.start(); // must clear the stale pausedAt
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);
    expect(onStart).toHaveBeenCalledTimes(1);
    orch.completeCurrentScenario(); // scenario 2 due 9720ms from now
    vi.advanceTimersByTime(2000);
    orch.pause();
    vi.advanceTimersByTime(5000); // paused — nothing advances
    orch.resume(); // remaining = 9720 − 2000 = 7720
    vi.advanceTimersByTime(7720);
    expect(onStart).toHaveBeenCalledTimes(2); // fires on the true remainder, not inflated
  });

  it('a second pause/resume cycle during a resume-started scenario does not duplicate-restart it (BUG-06)', () => {
    // Pre-fix, resume()'s re-armed timer callback did NOT null scenarioDueAt /
    // scheduledScenarioIndex (unlike scheduleNext's own callback). After a scenario began
    // via the RESUME path, the pair was left stale with a dueAt already in the past; a
    // second pause/resume during that scenario then computed remaining = max(0, past − now)
    // = 0 and duplicate-restarted the running scenario: a second onScenarioStart for the
    // SAME scenario, a clearAllFaults() wiping live injects, a reset scenarioStartAt
    // (distorting AAR durationSeconds) and an orphaned inject timer firing early.
    const onStart = vi.fn();
    const twin = makeTwin();
    const orch = new CampaignOrchestrator(twin, [makeScenario('SCN-A'), makeScenario('SCN-B')]);
    orch.loadCampaign(makeCampaign(['SCN-A', 'SCN-B'], { ats: ['T+00:00', 'T+01:00'], onsetS: [10000, 10000] }));
    orch.on('scenarioStart', onStart);
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS); // t = 3000: scenario 1 running
    expect(onStart).toHaveBeenCalledTimes(1);
    orch.completeCurrentScenario(); // scenario 2 due at t = 12720

    // Cycle 1: pause DURING the inter-scenario gap, then resume.
    vi.advanceTimersByTime(2000); // t = 5000, 7720 ms of gap left
    orch.pause();
    vi.advanceTimersByTime(4000); // paused — nothing may fire
    orch.resume(); // arms the timer for the 7720 ms remainder
    vi.advanceTimersByTime(7720); // t = 16720: scenario 2 starts VIA THE RESUME PATH
    expect(onStart).toHaveBeenCalledTimes(2);
    expect((onStart.mock.calls[1][0] as { scenario_id: string }).scenario_id).toBe('SCN-B');
    expect(twin.clearAllFaults).toHaveBeenCalledTimes(2); // one per legitimate beginScenario
    const scenario2StartAt = orch.getProgress()!.scenarioStartAt; // basis for the AAR duration

    // Cycle 2: pause DURING scenario 2, then resume. The resume-callback must have
    // consumed the wake pair, so this resume re-arms ONLY the inject remainder —
    // pre-fix it fired runScenario(SCN-B) again after 0 ms.
    vi.advanceTimersByTime(5000); // t = 21720, scenario 2's inject still 22000 ms away
    orch.pause();
    vi.advanceTimersByTime(3000); // paused — inject timer cancelled, nothing may fire
    orch.resume();
    vi.advanceTimersByTime(1); // t = 24721 — a 0 ms re-arm would have fired here already
    expect(onStart).toHaveBeenCalledTimes(2); // NOT restarted a third time
    expect(twin.clearAllFaults).toHaveBeenCalledTimes(2);
    expect(twin.injectFault).not.toHaveBeenCalled();

    // Scenario 2's inject fires exactly once, on the pause-adjusted remainder
    // (original due t = 43720, shifted by the 3000 ms pause → t = 46720), and never
    // from an orphaned earlier timer.
    vi.advanceTimersByTime(21998); // t = 46719 — not yet due
    expect(twin.injectFault).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1); // t = 46720 — due
    expect(twin.injectFault).toHaveBeenCalledTimes(1);
    expect(twin.injectFault).toHaveBeenCalledWith('RW2_BEARING_DEGRADATION', 1);

    vi.advanceTimersByTime(10_000); // well past any duplicate-restart inject timer
    expect(twin.injectFault).toHaveBeenCalledTimes(1); // no orphan fired, no double inject
    expect(onStart).toHaveBeenCalledTimes(2);
    expect(twin.clearAllFaults).toHaveBeenCalledTimes(2);
    expect(orch.getProgress()!.scenarioStartAt).toBe(scenario2StartAt); // AAR basis not reset
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('CampaignOrchestrator effective time limit + canonical score (A11 MINOR-7 / MINOR-8)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function makeBudgetedScenario(id: string, stepLimits: number[]): FDIRScenario {
    return {
      ...makeScenario(id, stepLimits.length),
      steps: stepLimits.map((limit, i) => ({ ...makeStep(i), timeLimitSeconds: limit })),
    };
  }

  it('MINOR-7: Recovered verdict uses max(campaign limit, step budget + 30 s slack)', () => {
    // Campaign line says 30 s, but the resolved checklist budgets 45+60+40 = 145 s
    // → effective limit 175 s. A ~100 s run is inside the step budget → Recovered.
    const orch = new CampaignOrchestrator(makeTwin(), [makeBudgetedScenario('SCN-A', [45, 60, 40])]);
    const campaign = makeCampaign(['SCN-A']);
    campaign.scenarios[0].time_limit_s = 30;
    orch.loadCampaign(campaign);
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS); // scenario begins
    vi.advanceTimersByTime(100_000); // durationSeconds ≈ 100 s > the 30 s campaign line
    const aar = orch.completeCurrentScenario();
    expect(aar).not.toBeNull();
    expect(aar!.durationSeconds).toBeCloseTo(100, 0);
    expect(aar!.status).toBe('Recovered');
  });

  it('MINOR-7: a run beyond the widened effective limit is still Mission Impaired', () => {
    const orch = new CampaignOrchestrator(makeTwin(), [makeBudgetedScenario('SCN-A', [45, 60, 40])]);
    const campaign = makeCampaign(['SCN-A']);
    campaign.scenarios[0].time_limit_s = 30;
    orch.loadCampaign(campaign);
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);
    vi.advanceTimersByTime(176_000); // ≈179 s > 175 s effective limit
    const aar = orch.completeCurrentScenario();
    expect(aar!.status).toBe('Mission Impaired');
  });

  it('MINOR-7: an unresolved scenario_id (library[0] fallback) keeps the campaign limit alone', () => {
    // Missing scenario_id → beginScenario uses library[0] but there is no id to
    // resolve a step budget against → the campaign's 10 s limit governs.
    const orch = new CampaignOrchestrator(makeTwin(), [makeBudgetedScenario('SCN-A', [45, 60, 40])]);
    const campaign = makeCampaign(['', 'SCN-B'], { ats: ['T+00:00', 'T+01:00'] });
    campaign.scenarios[0].time_limit_s = 10;
    orch.loadCampaign(campaign);
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);
    vi.advanceTimersByTime(20_000); // ≈23 s > 10 s campaign limit, < the unused step budget
    const aar = orch.completeCurrentScenario();
    expect(aar!.status).toBe('Mission Impaired');
  });

  it('MINOR-8: the AAR score matches the canonical campaign scoring model', () => {
    const orch = new CampaignOrchestrator(makeTwin(), [makeScenario('SCN-A')]);
    orch.loadCampaign(makeCampaign(['SCN-A']));
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);
    vi.advanceTimersByTime(100_000); // durationSeconds ≈ 100 s, expert baseline 95 s
    const aar = orch.completeCurrentScenario({ hesitationCount: 2 });
    // 100 − 0.5×(100−95) − 5×2 = 87.5 — identical to computeFdirScore('campaign', …)
    expect(aar!.score).toBeCloseTo(87.5, 5);
  });
});

describe('CampaignOrchestrator unknown scenario ids (W24 FEAT-8)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('skips an unknown scenario id with a warning instead of mapping it to library[0]', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const onStart = vi.fn();
    const twin = makeTwin();
    const orch = new CampaignOrchestrator(twin, [makeScenario('SCN-A'), makeScenario('SCN-B')]);
    orch.loadCampaign(makeCampaign(['SCN-NOPE', 'SCN-B'], { ats: ['T+00:00', 'T+01:00'] }));
    orch.on('scenarioStart', onStart);

    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);
    expect(onStart).not.toHaveBeenCalled(); // unknown id: NOT remapped to ADCS-RW-001
    expect(twin.clearAllFaults).not.toHaveBeenCalled();

    vi.advanceTimersByTime(ONE_HOUR_GAP_MS); // next scenario still runs on schedule
    expect(onStart).toHaveBeenCalledTimes(1);
    expect((onStart.mock.calls[0][1] as FDIRScenario).id).toBe('SCN-B');

    const progress: CampaignProgress = orch.getProgress()!;
    expect(progress.skipped).toHaveLength(1);
    expect(progress.skipped[0]).toEqual({
      scenarioId: 'SCN-NOPE',
      title: 'Scenario 1',
      reason: expect.stringContaining('FEAT-8'),
    });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('SCN-NOPE'));
  });

  it('falls back to library[0] only when scenario_id is missing entirely, and records it', () => {
    const onStart = vi.fn();
    const orch = new CampaignOrchestrator(makeTwin(), [makeScenario('SCN-A'), makeScenario('SCN-B')]);
    orch.loadCampaign(makeCampaign(['', 'SCN-B'], { ats: ['T+00:00', 'T+01:00'] }));
    orch.on('scenarioStart', onStart);

    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);
    expect(onStart).toHaveBeenCalledTimes(1);
    expect((onStart.mock.calls[0][1] as FDIRScenario).id).toBe('SCN-A'); // library[0] fallback

    const skipped = orch.getProgress()!.skipped;
    expect(skipped).toHaveLength(1);
    expect(skipped[0].scenarioId).toBeNull();
    expect(skipped[0].reason).toContain('missing');
  });
});

// ── D05 test depth: full campaign lifecycle, progress tracking, AAR generation
//    and the scenarioStart / aar / campaignComplete callback contracts. These
//    exercise the happy path end-to-end (the W24/A11 suites above pin the
//    pause-resume and edge-case regressions); they deliberately avoid re-testing
//    those paths and instead assert the sequencing/shape contracts the brief calls out.
describe('CampaignOrchestrator D05 — load validation', () => {
  it('getProgress() is null before any campaign is loaded', () => {
    const orch = new CampaignOrchestrator(makeTwin(), [makeScenario('SCN-A')]);
    expect(orch.getProgress()).toBeNull();
  });

  it('start() without a loaded campaign throws "No campaign loaded"', () => {
    const orch = new CampaignOrchestrator(makeTwin(), [makeScenario('SCN-A')]);
    expect(() => orch.start()).toThrow('No campaign loaded');
  });

  it('loadCampaign seeds a fresh, idle progress snapshot (count, title, ids, index)', () => {
    const campaign = makeCampaign(['SCN-A', 'SCN-B', 'SCN-C'], { ats: ['T+00:00', 'T+01:00', 'T+02:00'] });
    const orch = new CampaignOrchestrator(makeTwin(), [makeScenario('SCN-A'), makeScenario('SCN-B'), makeScenario('SCN-C')]);
    orch.loadCampaign(campaign);

    const progress = orch.getProgress()!;
    // The loaded campaign is exposed verbatim on the progress object.
    expect(progress.campaign).toBe(campaign);
    expect(progress.campaign.title).toBe('Test Campaign');
    expect(progress.campaign.campaign_id).toBe('test-campaign');
    // Scenario count + ids match the source campaign.
    expect(progress.campaign.scenarios).toHaveLength(3);
    expect(progress.campaign.scenarios.map((s) => s.scenario_id)).toEqual(['SCN-A', 'SCN-B', 'SCN-C']);
    // Idle pre-start state.
    expect(progress.currentIndex).toBe(-1);
    expect(progress.currentScenario).toBeNull();
    expect(progress.scenarioStartAt).toBeNull();
    expect(progress.completed).toEqual([]);
    expect(progress.skipped).toEqual([]);
    expect(progress.isRunning).toBe(false);
  });
});

describe('CampaignOrchestrator D05 — sequencing, progress & callbacks (fake timers)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('fires scenarios in campaign order and injects each fault at its (compressed) mission time', () => {
    const twin = makeTwin();
    const onStart = vi.fn();
    const orch = new CampaignOrchestrator(twin, [makeScenario('SCN-A'), makeScenario('SCN-B')]);
    // onset_s 10000 → 10_000_000 * 0.0027 = 27000 ms after each scenario begins.
    orch.loadCampaign(makeCampaign(['SCN-A', 'SCN-B'], { ats: ['T+00:00', 'T+01:00'], onsetS: [10000, 10000] }));
    orch.on('scenarioStart', onStart);
    orch.start();

    // Scenario 1 wakes at t = 3000 (max(3000, 0)).
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);
    expect(onStart).toHaveBeenCalledTimes(1);
    expect((onStart.mock.calls[0][0] as { scenario_id: string }).scenario_id).toBe('SCN-A');
    expect(twin.clearAllFaults).toHaveBeenCalledTimes(1); // beginScenario clears before arming
    expect(twin.injectFault).not.toHaveBeenCalled(); // onset still pending

    // SCN-A's fault fires exactly at its onset wake time (3000 + 27000 = 30000).
    vi.advanceTimersByTime(LONG_ONSET_MS - 1);
    expect(twin.injectFault).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(twin.injectFault).toHaveBeenCalledTimes(1);
    expect(twin.injectFault).toHaveBeenCalledWith('RW2_BEARING_DEGRADATION', 1);

    // Completing scenario 1 arms scenario 2 one compressed hour later (t = 30000 + 9720).
    orch.completeCurrentScenario();
    vi.advanceTimersByTime(ONE_HOUR_GAP_MS - 1);
    expect(onStart).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(onStart).toHaveBeenCalledTimes(2);
    // Ordering preserved: scenario 2 is SCN-B, and its beginScenario cleared faults again.
    expect((onStart.mock.calls[1][0] as { scenario_id: string }).scenario_id).toBe('SCN-B');
    expect(twin.clearAllFaults).toHaveBeenCalledTimes(2);
  });

  it('tracks progress: currentIndex, currentScenario, completed list and start stamps', () => {
    const orch = new CampaignOrchestrator(makeTwin(), [makeScenario('SCN-A'), makeScenario('SCN-B')]);
    orch.loadCampaign(makeCampaign(['SCN-A', 'SCN-B'], { ats: ['T+00:00', 'T+01:00'] }));
    orch.start();

    let progress = orch.getProgress()!;
    expect(progress.isRunning).toBe(true);
    expect(progress.startedAt).toBeTypeOf('number');
    expect(progress.currentIndex).toBe(-1); // not yet woken

    vi.advanceTimersByTime(FIRST_SCENARIO_MS); // scenario 1 begins
    progress = orch.getProgress()!;
    expect(progress.currentIndex).toBe(0);
    expect(progress.currentScenario?.scenario_id).toBe('SCN-A');
    expect(progress.scenarioStartAt).toBeTypeOf('number');
    expect(progress.completed).toHaveLength(0);

    orch.completeCurrentScenario(); // records SCN-A, arms SCN-B
    progress = orch.getProgress()!;
    expect(progress.completed).toHaveLength(1);
    expect(progress.completed[0].scenario.scenario_id).toBe('SCN-A');
    expect(progress.completed[0].aar.scenarioId).toBe('SCN-A');

    vi.advanceTimersByTime(ONE_HOUR_GAP_MS); // scenario 2 begins
    progress = orch.getProgress()!;
    expect(progress.currentIndex).toBe(1);
    expect(progress.currentScenario?.scenario_id).toBe('SCN-B');
  });

  it('produces an AAR with mistakes, hesitation, duration and a canonical campaign score', () => {
    const orch = new CampaignOrchestrator(makeTwin(), [makeScenario('SCN-A')]);
    orch.loadCampaign(makeCampaign(['SCN-A']));
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS); // scenario begins
    vi.advanceTimersByTime(50_000); // operator takes ~50 s

    const aar = orch.completeCurrentScenario({ mistakes: ['skipped isolation', 'late uplink'], hesitationCount: 2 });
    expect(aar).not.toBeNull();
    expect(aar!.scenarioId).toBe('SCN-A');
    expect(aar!.scenarioTitle).toBe('Scenario 1');
    expect(aar!.mistakes).toEqual(['skipped isolation', 'late uplink']);
    expect(aar!.hesitationCount).toBe(2);
    expect(aar!.durationSeconds).toBeCloseTo(50, 0);
    // 50 s is inside the 600 s campaign limit → Recovered verdict.
    expect(aar!.status).toBe('Recovered');
    // campaign model: 100 − 0.5×(50 − 95) − 5×2 = 112.5 → clamps to 100.
    expect(aar!.score).toBe(100);
    expect(aar!.seniorBaselineComparison).toEqual({
      expertTimeSeconds: 95,
      averageOperatorTimeSeconds: 165,
      userTimeSeconds: expect.closeTo(50, 0),
    });
  });

  /**
   * W59 (ISS-14): the campaign's `aar_baseline.basis` must reach the AAR record.
   *
   * RED WITHOUT THE WIRING: the orchestrator parsed `basis`, typed it, and then
   * dropped it when building the record — which is precisely why the debrief panel
   * had to invent a label. The real campaign carries `basis: planning_estimate`, so
   * the qualifier now travels end-to-end from YAML to record to renderer.
   */
  it('propagates aar_baseline.basis from the campaign into the AAR record', () => {
    const orch = new CampaignOrchestrator(makeTwin(), [makeScenario('SCN-A')]);
    orch.loadCampaign(makeCampaign(['SCN-A'], { baselineBasis: 'planning_estimate' }));
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);

    const aar = orch.completeCurrentScenario({});
    expect(aar!.seniorBaselineComparison.basis).toBe('planning_estimate');
    // The figures travel unchanged alongside the new marker.
    expect(aar!.seniorBaselineComparison.expertTimeSeconds).toBe(95);
    expect(aar!.seniorBaselineComparison.averageOperatorTimeSeconds).toBe(165);
  });

  // W59 (ISS-14): the narrow in `campaignBaselineBasis()` must fail toward
  // "unstated", never toward a measurement claim — an unrecognised basis drops the
  // qualifier rather than being passed through to a renderer that would have to
  // guess at its meaning.
  it('drops an unrecognised basis rather than passing it through as a claim', () => {
    const orch = new CampaignOrchestrator(makeTwin(), [makeScenario('SCN-A')]);
    orch.loadCampaign(makeCampaign(['SCN-A'], { baselineBasis: 'measured' }));
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);

    const aar = orch.completeCurrentScenario({});
    expect(aar!.seniorBaselineComparison.basis).toBeUndefined();
  });

  it('invokes the aar callback with the full AARRecord shape for each completed scenario', () => {
    const onAAR = vi.fn();
    const orch = new CampaignOrchestrator(makeTwin(), [makeScenario('SCN-A')]);
    orch.loadCampaign(makeCampaign(['SCN-A']));
    orch.on('aar', onAAR);
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);

    const returned = orch.completeCurrentScenario({ mistakes: ['m1'] });
    expect(onAAR).toHaveBeenCalledTimes(1);
    const emitted = onAAR.mock.calls[0][0] as AARRecord;
    // The callback receives the exact record returned by completeCurrentScenario.
    expect(emitted).toBe(returned);
    expect(emitted).toMatchObject({
      scenarioId: 'SCN-A',
      scenarioTitle: 'Scenario 1',
      mistakes: ['m1'],
      subsystemIntegrityPcts: { adcs: 96, eps: 94, thermal: 98, comms: 100 }, // demo fallback
    });
    expect(typeof emitted.telemetryLogCount).toBe('number');
    expect(typeof emitted.startTime).toBe('number');
    expect(typeof emitted.endTime).toBe('number');
    expect(emitted.endTime).toBeGreaterThanOrEqual(emitted.startTime);
    expect(emitted.isSynthetic).toBe(true); // no real FDIR run data supplied
  });

  it('emits campaignComplete with the final progress snapshot once the last scenario is done', () => {
    const onComplete = vi.fn();
    const orch = new CampaignOrchestrator(makeTwin(), [makeScenario('SCN-A'), makeScenario('SCN-B')]);
    orch.loadCampaign(makeCampaign(['SCN-A', 'SCN-B'], { ats: ['T+00:00', 'T+01:00'] }));
    orch.on('campaignComplete', onComplete);
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);
    orch.completeCurrentScenario(); // SCN-A done, SCN-B armed
    expect(onComplete).not.toHaveBeenCalled(); // still one scenario to run

    vi.advanceTimersByTime(ONE_HOUR_GAP_MS); // SCN-B begins
    orch.completeCurrentScenario(); // last scenario done → campaign complete
    expect(onComplete).toHaveBeenCalledTimes(1);

    const finalProgress = onComplete.mock.calls[0][0] as CampaignProgress;
    expect(finalProgress.isRunning).toBe(false);
    expect(finalProgress.completed).toHaveLength(2);
    expect(finalProgress.completed.map((c) => c.scenario.scenario_id)).toEqual(['SCN-A', 'SCN-B']);
    // campaignComplete receives the SAME live progress object getProgress() returns.
    expect(finalProgress).toBe(orch.getProgress());
  });

  it('an empty campaign completes immediately with no scenarios run', () => {
    const onStart = vi.fn();
    const onComplete = vi.fn();
    const orch = new CampaignOrchestrator(makeTwin(), [makeScenario('SCN-A')]);
    orch.loadCampaign(makeCampaign([])); // zero scenarios
    orch.on('scenarioStart', onStart);
    orch.on('campaignComplete', onComplete);

    orch.start();
    // scheduleNext(0) sees index >= length and completes synchronously during start().
    expect(onStart).not.toHaveBeenCalled();
    expect(onComplete).toHaveBeenCalledTimes(1);
    const progress = orch.getProgress()!;
    expect(progress.isRunning).toBe(false);
    expect(progress.completed).toHaveLength(0);
    expect(progress.skipped).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0); // nothing left armed
  });

  it('clears the active scenario when the last entry is skipped at runtime', () => {
    const onComplete = vi.fn();
    const orch = new CampaignOrchestrator(makeTwin(), [makeScenario('SCN-A')]);
    orch.loadCampaign(makeCampaign(['SCN-NOPE']));
    orch.on('campaignComplete', onComplete);

    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);

    const progress = onComplete.mock.calls[0][0] as CampaignProgress;
    expect(progress.isRunning).toBe(false);
    expect(progress.currentScenario).toBeNull();
    expect(progress.scenarioStartAt).toBeNull();
    expect(progress.skipped).toHaveLength(1);
    expect(progress.skipped[0].scenarioId).toBe('SCN-NOPE');
    expect(vi.getTimerCount()).toBe(0);
  });
});

// ── Evidence pack step 3: per-scenario journal slices ───────────────────────
// The optional `getMissionEventJournal` provider (TwinFaultInjector) lets each
// scenario's AAR carry its own slice of the console journal: `seq > baseline`,
// baseline advanced inside buildAAR. No provider ⇒ field absent (existing
// doubles stay green); a seq reset (journal cleared mid-campaign) recovers by
// slicing the whole new journal.
describe('CampaignOrchestrator journal snapshot slices (evidence pack step 3)', () => {
  type JournalEvent = {
    seq: number;
    kind: 'inject' | 'clear' | 'command';
    atMissionTimeSeconds: number;
    wallClockMs: number;
    label: string;
    faultType?: string;
    intensity?: number;
    commandName?: string;
  };
  const ev = (seq: number, over: Partial<JournalEvent> = {}): JournalEvent => ({
    seq,
    kind: 'command',
    atMissionTimeSeconds: seq * 10,
    wallClockMs: 1_700_000_000_000 + seq * 1000,
    label: 'ADCS_SWITCH_WHEEL_SPARE',
    commandName: 'ADCS_SWITCH_WHEEL_SPARE',
    ...over,
  });

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('provider absent ⇒ journalSnapshot key absent', () => {
    const orch = new CampaignOrchestrator(makeTwin(), [makeScenario('SCN-A')]);
    orch.loadCampaign(makeCampaign(['SCN-A']));
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);

    const aar = orch.completeCurrentScenario();
    expect(aar).not.toBeNull();
    // Key present-but-undefined: JSON.stringify drops it, so the persisted /
    // hashed bytes are identical to a pre-step-3 record (the store-only
    // omission doctrine — see twinStoreSuccessAssessment.test.ts).
    expect(aar!.journalSnapshot).toBeUndefined();
    expect(JSON.stringify(aar)).not.toContain('journalSnapshot');
  });

  it('two scenarios ⇒ second slice excludes the first scenario’s events', () => {
    const journal: JournalEvent[] = [ev(1), ev(2)];
    const twin = {
      clearAllFaults: vi.fn(),
      injectFault: vi.fn(),
      getMissionEventJournal: () => [...journal],
    } as unknown as SatelliteDigitalTwin;
    const orch = new CampaignOrchestrator(twin, [makeScenario('SCN-A'), makeScenario('SCN-B')]);
    orch.loadCampaign(makeCampaign(['SCN-A', 'SCN-B'], { ats: ['T+00:00', 'T+01:00'] }));
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);

    const first = orch.completeCurrentScenario();
    expect(first!.journalSnapshot?.events.map((e) => e.seq)).toEqual([1, 2]);

    journal.push(ev(3, { kind: 'inject', label: 'RW2_BEARING_DEGRADATION', faultType: 'RW2_BEARING_DEGRADATION', intensity: 1 }));
    vi.advanceTimersByTime(ONE_HOUR_GAP_MS);
    const second = orch.completeCurrentScenario();
    expect(second!.journalSnapshot?.events.map((e) => e.seq)).toEqual([3]);
    expect(second!.journalSnapshot?.truncated).toBe(false);
  });

  it('seq-reset recovery: tail seq below baseline ⇒ slice = whole new journal', () => {
    const journal: JournalEvent[] = [ev(10), ev(11), ev(12)];
    const twin = {
      clearAllFaults: vi.fn(),
      injectFault: vi.fn(),
      getMissionEventJournal: () => [...journal],
    } as unknown as SatelliteDigitalTwin;
    const orch = new CampaignOrchestrator(twin, [makeScenario('SCN-A'), makeScenario('SCN-B')]);
    orch.loadCampaign(makeCampaign(['SCN-A', 'SCN-B'], { ats: ['T+00:00', 'T+01:00'] }));
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);

    const first = orch.completeCurrentScenario();
    expect(first!.journalSnapshot?.events.map((e) => e.seq)).toEqual([10, 11, 12]);

    // Journal cleared + counter restarted (operator switch mid-campaign).
    journal.length = 0;
    journal.push(ev(1), ev(2));
    vi.advanceTimersByTime(ONE_HOUR_GAP_MS);
    const second = orch.completeCurrentScenario();
    expect(second!.journalSnapshot?.events.map((e) => e.seq)).toEqual([1, 2]);
  });

  it('a1925c02 #1: hosting ⇒ no journal slice stamped (room labels never reach a standalone AAR)', () => {
    const journal: JournalEvent[] = [ev(1)];
    const twin = {
      clearAllFaults: vi.fn(),
      injectFault: vi.fn(),
      getMissionEventJournal: () => [...journal],
      isHosting: () => true,
      isFollowing: () => false,
    } as unknown as SatelliteDigitalTwin;
    const orch = new CampaignOrchestrator(twin, [makeScenario('SCN-A')]);
    orch.loadCampaign(makeCampaign(['SCN-A']));
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);

    const aar = orch.completeCurrentScenario();
    expect(aar).not.toBeNull();
    expect(aar!.journalSnapshot).toBeUndefined();
    expect(JSON.stringify(aar)).not.toContain('journalSnapshot');
  });

  it('a1925c02 #1: following ⇒ no journal slice stamped', () => {
    const journal: JournalEvent[] = [ev(1)];
    const twin = {
      clearAllFaults: vi.fn(),
      injectFault: vi.fn(),
      getMissionEventJournal: () => [...journal],
      isHosting: () => false,
      isFollowing: () => true,
    } as unknown as SatelliteDigitalTwin;
    const orch = new CampaignOrchestrator(twin, [makeScenario('SCN-A')]);
    orch.loadCampaign(makeCampaign(['SCN-A']));
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);

    const aar = orch.completeCurrentScenario();
    expect(aar!.journalSnapshot).toBeUndefined();
    expect(JSON.stringify(aar)).not.toContain('journalSnapshot');
  });

  it('a1925c02 #3: generation mismatch (reset + regrow past baseline) slices the whole journal', () => {
    const journal: JournalEvent[] = [ev(10), ev(11), ev(12)];
    let generation = 0;
    const twin = {
      clearAllFaults: vi.fn(),
      injectFault: vi.fn(),
      getMissionEventJournal: () => [...journal],
      getMissionEventJournalGeneration: () => generation,
    } as unknown as SatelliteDigitalTwin;
    const orch = new CampaignOrchestrator(twin, [makeScenario('SCN-A'), makeScenario('SCN-B')]);
    orch.loadCampaign(makeCampaign(['SCN-A', 'SCN-B'], { ats: ['T+00:00', 'T+01:00'] }));
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);

    const first = orch.completeCurrentScenario();
    expect(first!.journalSnapshot?.events.map((e) => e.seq)).toEqual([10, 11, 12]);

    // Journal reset (generation bumps, seq restarts) AND regrows past the old
    // baseline (12) — the legacy tail-seq guard would NOT fire (20 > 12) and
    // would silently truncate to events with seq > 12.
    generation = 1;
    journal.length = 0;
    journal.push(ev(1), ev(2), ev(20));
    vi.advanceTimersByTime(ONE_HOUR_GAP_MS);
    const second = orch.completeCurrentScenario();
    expect(second!.journalSnapshot?.events.map((e) => e.seq)).toEqual([1, 2, 20]);
  });

  it('a1925c02 #4: loadCampaign resets the journal baseline (new campaign first slice = whole journal)', () => {
    const journal: JournalEvent[] = [ev(1), ev(2)];
    const twin = {
      clearAllFaults: vi.fn(),
      injectFault: vi.fn(),
      getMissionEventJournal: () => [...journal],
    } as unknown as SatelliteDigitalTwin;
    const orch = new CampaignOrchestrator(twin, [makeScenario('SCN-A'), makeScenario('SCN-B')]);
    orch.loadCampaign(makeCampaign(['SCN-A'], { ats: ['T+00:00'] }));
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);
    const first = orch.completeCurrentScenario();
    expect(first!.journalSnapshot?.events.map((e) => e.seq)).toEqual([1, 2]);

    journal.push(ev(3));
    orch.loadCampaign(makeCampaign(['SCN-B'], { ats: ['T+00:00'] }));
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);
    const second = orch.completeCurrentScenario();
    // Baseline nulled by loadCampaign ⇒ whole journal, not just seq > 2.
    expect(second!.journalSnapshot?.events.map((e) => e.seq)).toEqual([1, 2, 3]);
  });

  it('a1925c02 #6 UPDATED (journal-snapshot residuals F3): loadCampaign seeds the baseline from the current-epoch tail — pre-campaign events are excluded from the first slice', () => {
    // Supersedes the old #6 pin ("baseline null stamps the whole journal
    // incl. pre-campaign events"). Its justification was unwired: the store
    // clears the journal on scenario selection, but CampaignRunner never
    // selects a scenario before loadCampaign, so a prior solo run's events
    // (same mode epoch, still journaled) stamped into campaign scenario 1.
    // New intended behavior: when the injector exposes the epoch-filtered
    // journal (the production twinStore proxy does), loadCampaign seeds
    // `journalBaselineSeq` from that journal's tail, so the first slice is
    // `seq > seededBaseline` over the CURRENT epoch only. A bare injector
    // without the epoch provider keeps the legacy null-baseline contract
    // (whole full journal) — pinned by the tests above.
    const journal: JournalEvent[] = [ev(7, { kind: 'inject', label: 'RW2_BEARING_DEGRADATION', faultType: 'RW2_BEARING_DEGRADATION', intensity: 1 })];
    const twin = {
      clearAllFaults: vi.fn(),
      injectFault: vi.fn(),
      getMissionEventJournal: () => [...journal],
      getMissionEventsForCurrentEpoch: () => [...journal],
    } as unknown as SatelliteDigitalTwin;
    const orch = new CampaignOrchestrator(twin, [makeScenario('SCN-A')]);
    orch.loadCampaign(makeCampaign(['SCN-A']));
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);

    const aar = orch.completeCurrentScenario();
    // seq 7 predates loadCampaign ⇒ seeded out; nothing journaled during
    // the scenario ⇒ no snapshot stamped at all.
    expect(aar!.journalSnapshot).toBeUndefined();
    expect(JSON.stringify(aar)).not.toContain('journalSnapshot');
  });

  it('journal-snapshot residuals F1 PIN: room-epoch event never slices into a post-exit solo campaign AAR (baseline pinned)', () => {
    // Failing-first vs the pre-fix full-journal slice: scenario 1 completes
    // solo (baseline pinned at seq 1), a room inject journals seq 2 under
    // the room epoch (full journal keeps it; the current-epoch view after
    // exit does not), then a solo seq 3 journals in the new epoch. The
    // scenario-2 slice must be [3] — pre-fix it was [2, 3] (seq > baseline
    // over the FULL journal), stamping the room event into a signed solo
    // AAR. The hosting/following gate cannot save this: it only returns []
    // WHILE in the room and does not advance the baseline.
    const full: JournalEvent[] = [];
    let epoch: JournalEvent[] = [];
    let following = false;
    const twin = {
      clearAllFaults: vi.fn(),
      injectFault: vi.fn(),
      getMissionEventJournal: () => [...full],
      getMissionEventsForCurrentEpoch: () => [...epoch],
      isHosting: () => false,
      isFollowing: () => following,
    } as unknown as SatelliteDigitalTwin;
    const orch = new CampaignOrchestrator(twin, [makeScenario('SCN-A'), makeScenario('SCN-B')]);
    orch.loadCampaign(makeCampaign(['SCN-A', 'SCN-B'], { ats: ['T+00:00', 'T+01:00'] }));
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);

    const e1 = ev(1);
    full.push(e1);
    epoch = [e1];
    const first = orch.completeCurrentScenario();
    expect(first!.journalSnapshot?.events.map((e) => e.seq)).toEqual([1]);

    // Follow a room: a remote inject journals seq 2 under the room epoch.
    following = true;
    full.push(ev(2, { kind: 'inject', label: '[Room] RW2_BEARING_DEGRADATION', faultType: 'RW2_BEARING_DEGRADATION', intensity: 1 }));

    // Stop following: the current epoch is the new solo epoch — its view
    // holds only events journaled after exit.
    following = false;
    const e3 = ev(3, { kind: 'inject', label: 'BATTERY_CELL2_THERMAL_RUNAWAY', faultType: 'BATTERY_CELL2_THERMAL_RUNAWAY', intensity: 1 });
    full.push(e3);
    epoch = [e3];

    vi.advanceTimersByTime(ONE_HOUR_GAP_MS);
    const second = orch.completeCurrentScenario();
    expect(second!.journalSnapshot?.events.map((e) => e.seq)).toEqual([3]);
  });

  it('journal-snapshot residuals F1 PIN (baseline-null variant): epoch-filtered first slice excludes prior-epoch events', () => {
    // Baseline still null at the first completion (journal empty at load),
    // so the slice source decides everything: pre-fix the whole FULL
    // journal [7, 8] stamped; post-fix the current-epoch view [8] only.
    const full: JournalEvent[] = [];
    let epoch: JournalEvent[] = [];
    let following = false;
    const twin = {
      clearAllFaults: vi.fn(),
      injectFault: vi.fn(),
      getMissionEventJournal: () => [...full],
      getMissionEventsForCurrentEpoch: () => [...epoch],
      isHosting: () => false,
      isFollowing: () => following,
    } as unknown as SatelliteDigitalTwin;
    const orch = new CampaignOrchestrator(twin, [makeScenario('SCN-A')]);
    orch.loadCampaign(makeCampaign(['SCN-A']));
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);

    following = true;
    full.push(ev(7, { kind: 'inject', label: '[Room] RW2_BEARING_DEGRADATION', faultType: 'RW2_BEARING_DEGRADATION', intensity: 1 }));
    following = false;
    const e8 = ev(8, { kind: 'inject', label: 'BATTERY_CELL2_THERMAL_RUNAWAY', faultType: 'BATTERY_CELL2_THERMAL_RUNAWAY', intensity: 1 });
    full.push(e8);
    epoch = [e8];

    const aar = orch.completeCurrentScenario();
    expect(aar!.journalSnapshot?.events.map((e) => e.seq)).toEqual([8]);
  });

  it('residuals F3 PIN: a throwing epoch provider at load ⇒ loadCampaign does not throw, legacy null baseline (epoch provider inert at completion too)', () => {
    // The F3 contract ("a throwing epoch provider must not block campaign
    // load") covered only the provider CALL. This pin covers the call path
    // itself — no throwing-provider pin existed for it before. The provider
    // throws at load AND at completion (a disposed store stays disposed):
    // load must not throw, and completion must still produce an AAR via the
    // F1-guarded slice path (empty slice ⇒ no stamp). Red pre-fix: the
    // load-throw (getter pin below) and the unguarded completion slice.
    const journal: JournalEvent[] = [ev(7)];
    const twin = {
      clearAllFaults: vi.fn(),
      injectFault: vi.fn(),
      getMissionEventJournal: () => [...journal],
      getMissionEventsForCurrentEpoch: () => {
        throw new Error('store disposed mid-load');
      },
    } as unknown as SatelliteDigitalTwin;
    const orch = new CampaignOrchestrator(twin, [makeScenario('SCN-A')]);

    expect(() => orch.loadCampaign(makeCampaign(['SCN-A']))).not.toThrow();

    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);
    const aar = orch.completeCurrentScenario();
    expect(aar).not.toBeNull();
    expect(aar!.journalSnapshot).toBeUndefined();
    expect(JSON.stringify(aar)).not.toContain('journalSnapshot');
    expect(orch.getProgress()!.completed).toHaveLength(1);
  });

  it('residuals F3 PIN: a throwing epoch-getter at load ⇒ loadCampaign does not throw (property reads inside the try), legacy null baseline', () => {
    // F3 read `twin.getMissionEventsForCurrentEpoch` / `getMissionEventJournal`
    // BEFORE its try block, so an injector whose property GETTER throws
    // (e.g. a disposed-store proxy) crashed loadCampaign despite the
    // :853-855 contract comment. The pin must be red pre-fix (loadCampaign
    // throws) and green post-fix (both reads live inside the try). The
    // getter throws only on the FIRST read (the load-time one) and serves a
    // healthy provider afterwards, so the null baseline is OBSERVABLE: the
    // first slice is the whole current-epoch journal [7] — a seeded
    // baseline would have filtered seq 7 out.
    const journal: JournalEvent[] = [ev(7)];
    let epochReads = 0;
    const twin = {
      clearAllFaults: vi.fn(),
      injectFault: vi.fn(),
      getMissionEventJournal: () => [...journal],
    } as unknown as SatelliteDigitalTwin;
    Object.defineProperty(twin, 'getMissionEventsForCurrentEpoch', {
      configurable: true,
      get() {
        epochReads += 1;
        if (epochReads === 1) throw new Error('store disposed');
        return () => [...journal];
      },
    });
    const orch = new CampaignOrchestrator(twin, [makeScenario('SCN-A')]);

    expect(() => orch.loadCampaign(makeCampaign(['SCN-A']))).not.toThrow();

    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);
    const aar = orch.completeCurrentScenario();
    expect(aar).not.toBeNull();
    expect(aar!.journalSnapshot?.events.map((e) => e.seq)).toEqual([7]);
    expect(orch.getProgress()!.completed).toHaveLength(1);
  });

  it('residuals F1 PIN: a provider throwing at completion (store disposed mid-campaign) ⇒ no throw, empty slice, scenario still completes', () => {
    // F1's slice IIFE called isHosting/isFollowing/the epoch + generation
    // providers UNGUARDED, unlike F3's guarded load path. A provider that
    // throws AFTER loadCampaign (store disposed mid-campaign) made buildAAR
    // throw via completeCurrentScenario BEFORE progress.completed.push —
    // the scenario never completed, no AAR was produced, the campaign was
    // wedged. Post-fix the slice degrades to [] (legacy/no-stamp semantics)
    // and completion proceeds. Red pre-fix: completeCurrentScenario throws.
    const journal: JournalEvent[] = [ev(1), ev(2)];
    let disposed = false;
    const twin = {
      clearAllFaults: vi.fn(),
      injectFault: vi.fn(),
      getMissionEventJournal: () => {
        if (disposed) throw new Error('store disposed');
        return [...journal];
      },
      getMissionEventsForCurrentEpoch: () => {
        if (disposed) throw new Error('store disposed');
        return [...journal];
      },
      isHosting: () => {
        if (disposed) throw new Error('store disposed');
        return false;
      },
      isFollowing: () => {
        if (disposed) throw new Error('store disposed');
        return false;
      },
      getMissionEventJournalGeneration: () => {
        if (disposed) throw new Error('store disposed');
        return 0;
      },
    } as unknown as SatelliteDigitalTwin;
    const orch = new CampaignOrchestrator(twin, [makeScenario('SCN-A')]);
    orch.loadCampaign(makeCampaign(['SCN-A']));
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);

    // The store is disposed AFTER load, BEFORE completion.
    disposed = true;

    let aar: AARRecord | null = null;
    expect(() => {
      aar = orch.completeCurrentScenario();
    }).not.toThrow();
    expect(aar).not.toBeNull();
    // Empty slice ⇒ no snapshot key (legacy/no-stamp semantics).
    expect(aar!.journalSnapshot).toBeUndefined();
    expect(JSON.stringify(aar)).not.toContain('journalSnapshot');
    // Completion proceeded past buildAAR: the push at :1218 ran.
    const progress = orch.getProgress()!;
    expect(progress.completed).toHaveLength(1);
    expect(progress.completed[0].scenario.scenario_id).toBe('SCN-A');
    expect(progress.completed[0].aar).toBe(aar);
  });

  it('slice/baseline residual (defect 1): generation provider healthy inside the slice IIFE but throwing on the baseline-advance read ⇒ scenario still completes, AAR pushed, baseline NOT advanced', () => {
    // The baseline-advance block used to re-read getMissionEventJournalGeneration
    // OUTSIDE the slice IIFE's try/catch. A provider that is healthy there but
    // throws on the advance call (the production proxy twinStore.ts:370 cannot
    // throw selectively — this pins the selective-throw contract instead)
    // propagated out of buildAAR, so completeCurrentScenario never reached
    // completed.push — the F1 wedge via a narrower trigger. Post-fix the
    // wrap re-reads the generation FIRST inside its own try (before either
    // baseline field moves); a throw there ⇒ neither field moves, the slice
    // is dropped, and a diagnostic is recorded. Red pre-fix:
    // completeCurrentScenario throws, no completed entry, no AAR.
    // Baseline-NOT-advanced oracle: had the advance run, the baseline would sit
    // at seq 2 and the second slice would be [3]; with the advance skipped the
    // baseline stays null, so the second slice is the WHOLE journal [1, 2, 3].
    let throwOnAdvanceRead = false;
    const journal: JournalEvent[] = [ev(1), ev(2)];
    const twin = {
      clearAllFaults: vi.fn(),
      injectFault: vi.fn(),
      getMissionEventJournal: () => [...journal],
      getMissionEventJournalGeneration: () => {
        if (throwOnAdvanceRead) throw new Error('store disposed on the advance read');
        return 0;
      },
    } as unknown as SatelliteDigitalTwin;
    const orch = new CampaignOrchestrator(twin, [makeScenario('SCN-A'), makeScenario('SCN-B')]);
    orch.loadCampaign(makeCampaign(['SCN-A', 'SCN-B'], { ats: ['T+00:00', 'T+01:00'] }));
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);

    // Healthy inside the IIFE read; throws only on the advance read.
    throwOnAdvanceRead = true;

    let first: AARRecord | null = null;
    expect(() => {
      first = orch.completeCurrentScenario();
    }).not.toThrow();
    expect(first).not.toBeNull();
    // The advance-read throw dropped the slice (baseline moves atomically or
    // not at all), so scenario A stamps nothing — its events remain for B.
    expect(first!.journalSnapshot).toBeUndefined();
    expect(orch.getProgress()!.completed).toHaveLength(1);
    // The advance-read throw surfaces as a diagnostic, not silent loss.
    expect(
      campaignDiagnostics.some((d) => d.errors.some((e) => e.includes('journal generation read failed'))),
    ).toBe(true);

    // Provider healthy again; seq 3 journals during scenario B.
    throwOnAdvanceRead = false;
    journal.push(ev(3));
    vi.advanceTimersByTime(ONE_HOUR_GAP_MS);
    const second = orch.completeCurrentScenario();
    // Baseline never advanced past scenario A ⇒ whole journal stamps. [3]
    // would mean the advance somehow ran (baseline pinned at seq 2).
    expect(second!.journalSnapshot?.events.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(orch.getProgress()!.completed).toHaveLength(2);
  });

  it('slice/baseline residual (defect 2): throwing epoch/journal provider at completion ⇒ completion proceeds AND a dropped-slice diagnostic is recorded', () => {
    // The slice IIFE's catch degraded a transient provider throw to [] with NO
    // signal: baseline unadvanced, so scenario N's events silently stamped
    // into scenario N+1's AAR (cross-scenario misattribution). Post-fix the
    // catch records a campaign diagnostic naming the dropped slice while
    // KEEPING the [] degradation (scenario N stamps nothing; its events still
    // fall through to N+1, now with a recorded reason). Red pre-fix: no such
    // diagnostic entry exists to assert.
    const journal: JournalEvent[] = [ev(1), ev(2)];
    let disposed = false;
    const twin = {
      clearAllFaults: vi.fn(),
      injectFault: vi.fn(),
      getMissionEventJournal: () => {
        if (disposed) throw new Error('store disposed');
        return [...journal];
      },
      getMissionEventsForCurrentEpoch: () => {
        if (disposed) throw new Error('store disposed');
        return [...journal];
      },
    } as unknown as SatelliteDigitalTwin;
    const orch = new CampaignOrchestrator(twin, [makeScenario('SCN-A'), makeScenario('SCN-B')]);
    orch.loadCampaign(makeCampaign(['SCN-A', 'SCN-B'], { ats: ['T+00:00', 'T+01:00'] }));
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);

    // Healthy provider at load (baseline seeded at seq 2); disposed before
    // completion so ONLY the completion slice read throws.
    disposed = true;

    let first: AARRecord | null = null;
    expect(() => {
      first = orch.completeCurrentScenario();
    }).not.toThrow();
    expect(first).not.toBeNull();
    // [] degradation kept: nothing stamps from scenario A.
    expect(first!.journalSnapshot).toBeUndefined();
    expect(orch.getProgress()!.completed).toHaveLength(1);
    // ...but the drop is NOT silent anymore: a diagnostic names the slice.
    expect(
      campaignDiagnostics.some((d) => d.errors.some((e) => e.includes('journal slice read failed'))),
    ).toBe(true);

    // Provider healthy again; seq 3 journals during scenario B. The baseline
    // stayed at the load seed (seq 2), so seq 3 still slices into B — the
    // dropped slice's events fall through, now diagnosably.
    disposed = false;
    journal.push(ev(3));
    vi.advanceTimersByTime(ONE_HOUR_GAP_MS);
    const second = orch.completeCurrentScenario();
    expect(second!.journalSnapshot?.events.map((e) => e.seq)).toEqual([3]);
  });
});
