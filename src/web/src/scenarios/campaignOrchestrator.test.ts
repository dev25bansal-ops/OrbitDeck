/**
 * N3 audit spec — K2-08 and K2-10 in scenarios/campaignOrchestrator.ts.
 *
 * The pre-existing suite tests/unit/campaignOrchestrator.test.ts pins the FEAT-8
 * fallback contract (library[0] runs when the library is non-empty) and the
 * id-present AAR path. This file pins ONLY the two behaviours fixed by N3:
 *  - K2-08: a missing scenario_id against an EMPTY library must skip observably
 *    (console.warn + progress.skipped entry) and keep the campaign timer chain
 *    alive, instead of handing `undefined` to onScenarioStart inside a
 *    setTimeout callback (an invisible throw that kills the run mid-campaign).
 *  - K2-10: the AAR of a validated no-id (or empty-id) run must carry the
 *    collision-safe `UNRESOLVED:<at>` string sentinel, never undefined/''.
 *
 * Timings assume the default compression factor (VITE_CAMPAIGN_REALTIME unset):
 * first scenario fires after max(3000, 0) = 3000 ms; a T+01:00 gap = 9720 ms.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  CampaignOrchestrator,
  validateCampaignAgainstSchema,
  type Campaign,
  type TwinFaultInjector,
} from './campaignOrchestrator';
import type { AARRecord, FDIRScenario, FDIRStep } from '../types/satellite';

const FIRST_SCENARIO_MS = 3000;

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

function makeTwin(): TwinFaultInjector {
  return { injectFault: vi.fn(), clearAllFaults: vi.fn() };
}

/** Entry shape deliberately union-typed so a MISSING scenario_id key is expressible. */
type EntryInput = { at: string; title: string; scenario_id?: string };

function makeCampaign(entries: EntryInput[]): Campaign {
  return {
    campaign_id: 'n3-test-campaign',
    title: 'N3 Test Campaign',
    description: 'K2-08 / K2-10',
    spacecraft: 'isro-ims1-01',
    ground_stations: [],
    aar_baseline: { expert_time_seconds: 95, average_operator_time_seconds: 165 },
    scenarios: entries.map((e) => ({
      ...e,
      inject: { fault: 'RW2_BEARING_DEGRADATION', intensity: 1, onset_s: 5 },
      fdir_phase: 'detect',
      time_limit_s: 600,
    })),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('K2-08: missing scenario_id against an empty library', () => {
  it('does not deliver undefined to onScenarioStart inside the timer callback', () => {
    // Pre-fix RED input: library [], entry without scenario_id, and a subscriber that
    // dereferences the checklist (as FDIRChecklistPanel does). Pre-fix, runScenario called
    // beginScenario(sc, scenarioLibrary[0] === undefined) from the setTimeout armed by
    // scheduleNext(); the subscriber's TypeError was thrown INSIDE the fake timer advance
    // (invisible to callers) and rethrown here → this test fails pre-fix.
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const onStart = vi.fn((sc: unknown, fdir: FDIRScenario) => {
      // Real subscribers read steps/labels off the checklist.
      void fdir.steps.length;
      void sc;
    });
    const onComplete = vi.fn();
    const orch = new CampaignOrchestrator(makeTwin(), []);
    orch.loadCampaign(makeCampaign([{ at: 'T+00:00', title: 'No id, no library' }]));
    orch.on('scenarioStart', onStart);
    orch.on('campaignComplete', onComplete);

    orch.start();
    expect(() => vi.advanceTimersByTime(FIRST_SCENARIO_MS)).not.toThrow();

    expect(onStart).not.toHaveBeenCalled(); // the phantom scenario is never started
    expect(onComplete).toHaveBeenCalledTimes(1); // ...and the campaign chain survived
    const progress = orch.getProgress()!;
    expect(progress.currentScenario).toBeNull();
    expect(progress.scenarioStartAt).toBeNull();
    expect(progress.skipped).toHaveLength(1);
    expect(progress.skipped[0].scenarioId).toBeNull();
    expect(progress.skipped[0].reason).toContain('library is empty');
    expect(vi.mocked(console.warn)).toHaveBeenCalledWith(expect.stringContaining('No id, no library'));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps running: a skipped empty-library entry hands over to the next index', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const onComplete = vi.fn();
    const orch = new CampaignOrchestrator(makeTwin(), []);
    orch.loadCampaign(
      makeCampaign([
        { at: 'T+00:00', title: 'Entry one' }, // no id, empty library → K2-08 skip
        { at: 'T+01:00', scenario_id: 'SCN-NOPE', title: 'Entry two' }, // unknown id → FEAT-8 skip
      ]),
    );
    orch.on('campaignComplete', onComplete);

    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS); // entry one skipped, entry two armed
    expect(onComplete).not.toHaveBeenCalled();
    vi.advanceTimersByTime(9720); // entry two skipped → campaign completes
    expect(onComplete).toHaveBeenCalledTimes(1);

    const progress = orch.getProgress()!;
    expect(progress.skipped).toHaveLength(2);
    expect(progress.skipped[0].reason).toContain('K2-08');
    expect(progress.skipped[1].scenarioId).toBe('SCN-NOPE');
  });

  it('preserves the pinned FEAT-8 contract: non-empty library still runs library[0]', () => {
    // Regression pin (mirrors the pre-existing spec): the guard must not change the
    // documented fallback behaviour when a library exists.
    const onStart = vi.fn();
    const orch = new CampaignOrchestrator(makeTwin(), [makeScenario('SCN-A'), makeScenario('SCN-B')]);
    orch.loadCampaign(
      makeCampaign([
        { at: 'T+00:00', scenario_id: '', title: 'Empty id' },
        { at: 'T+01:00', scenario_id: 'SCN-B', title: 'Entry two' },
      ]),
    );
    orch.on('scenarioStart', onStart);

    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onStart.mock.calls[0][1].id).toBe('SCN-A');
    expect(orch.getProgress()!.skipped[0].reason).toContain('FEAT-8');
  });
});

describe('K2-10: AARRecord.scenarioId on the validated no-id path', () => {
  it('writes the collision-safe UNRESOLVED sentinel, never undefined, for a missing id', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const orch = new CampaignOrchestrator(makeTwin(), [makeScenario('SCN-A')]);
    const campaign = makeCampaign([{ at: 'T+00:00', title: 'No id' }]); // scenario_id key absent
    expect(validateCampaignAgainstSchema(campaign)).toEqual([]); // D-25: id is NOT required
    orch.loadCampaign(campaign);
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS); // FEAT-8 fallback run

    const aar = orch.completeCurrentScenario() as AARRecord;
    // Pre-fix RED: this was `undefined` typed as `string`.
    expect(typeof aar.scenarioId).toBe('string');
    expect(aar.scenarioId).toBe('UNRESOLVED:T+00:00');
    // Collision-safe against every consumer match: real ids are SCN-* only.
    expect(aar.scenarioId).not.toMatch(/^SCN-/);
    expect(aar.scenarioId).not.toBe('SCN-ADCS-01');
    // The skipped entry still documents the fallback run.
    expect(orch.getProgress()!.skipped[0].scenarioId).toBeNull();
    expect(warn).not.toHaveBeenCalled(); // fallback path itself stays as pinned before
  });

  it('writes the sentinel for an empty-string id too (matches the !scenario_id guard)', () => {
    const orch = new CampaignOrchestrator(makeTwin(), [makeScenario('SCN-A')]);
    orch.loadCampaign(makeCampaign([{ at: 'T+00:00', scenario_id: '', title: 'Blank id' }]));
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);
    const aar = orch.completeCurrentScenario() as AARRecord;
    // Pre-fix wrote '' — rejected by the server z.string().min(1) AAR contract.
    expect(aar.scenarioId).toBe('UNRESOLVED:T+00:00');
  });

  it('leaves id-present AARs untouched', () => {
    const orch = new CampaignOrchestrator(makeTwin(), [makeScenario('SCN-A')]);
    orch.loadCampaign(makeCampaign([{ at: 'T+00:00', scenario_id: 'SCN-A', title: 'Has id' }]));
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);
    const aar = orch.completeCurrentScenario() as AARRecord;
    expect(aar.scenarioId).toBe('SCN-A');
  });
});
