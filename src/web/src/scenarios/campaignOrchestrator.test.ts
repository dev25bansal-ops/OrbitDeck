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
  campaignDiagnostics,
  CAMPAIGN_DIAGNOSTICS_CAP,
  type Campaign,
  type CampaignStepCompletion,
  type TwinFaultInjector,
} from './campaignOrchestrator';
import type { AARRecord, FDIRScenario, FDIRStep } from '../types/satellite';
import { parse as parseYaml } from 'yaml';
import { setActiveProfile } from '../data/channelResolver';
import { compileSpacecraftProfile } from '../data/spacecraftProfile';
import { sha256HexOfSource } from '../services/scenarioSourceHash';
import { computeFdirScore } from './scoring';
// W59: the module is read as TEXT via Vite's `?raw` (the src/** idiom —
// `readFileSync(new URL(..., import.meta.url))` does NOT work under Vitest, where
// `import.meta.url` is an http(s) URL) so the header citation can be pinned.
import orchestratorSrc from './campaignOrchestrator.ts?raw';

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

/**
 * `steps` is an optional third argument so a test can supply EXACT steps - the W59 block
 * needs to control timeLimitSeconds per step (including a deliberately non-finite one),
 * which a bare step count cannot express. Omitting it keeps the original behaviour.
 */
function makeScenario(id: string, stepCount = 3, steps?: FDIRStep[]): FDIRScenario {
  return {
    id,
    code: id,
    title: `FDIR ${id}`,
    subsystem: 'adcs',
    difficulty: 'Standard',
    summary: 'test scenario',
    historicalAnalog: 'test analog',
    triggerTimeSeconds: 0,
    steps: steps ?? Array.from({ length: stepCount }, (_, i) => makeStep(i)),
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

/**
 * Evidence pack step 2: the campaign producer stamps the same identity the
 * console producer does — profile id/schema when a profile is active, and the
 * RESOLVED scenario's pack id + source hash. Store-only (never hashed) and
 * omitted — key absent — when the source is absent, so a bundled-library
 * campaign record stays byte-identical to a pre-step-2 one. No
 * `spacecraftModelId`: this orchestrator never reads twin state.
 */
describe('evidence pack step 2: identity stamping', () => {
  const PACK_SOURCE = 'scenario_id: SCN-PACK-01\ntitle: Pack scenario\n';

  const PROFILE_YAML = `
schemaVersion: 1
id: campaign-stamp-test-profile
name: Campaign Stamp Test
channels:
  - id: campaign-stamp-channel
    title: STAMP TEST
    unit: ""
    range: { min: 0, max: 1 }
`;

  afterEach(() => {
    // The resolver singleton is process-wide — never leak the profile.
    setActiveProfile(null);
  });

  function runOne(library: FDIRScenario[], scenarioId?: string): AARRecord {
    const orch = new CampaignOrchestrator(makeTwin(), library);
    orch.loadCampaign(makeCampaign([{ at: 'T+00:00', ...(scenarioId ? { scenario_id: scenarioId } : {}), title: 'Stamp run' }]));
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);
    return orch.completeCurrentScenario() as AARRecord;
  }

  it('stamps profileId/profileSchemaVersion when a profile is active', () => {
    const compiled = compileSpacecraftProfile(parseYaml(PROFILE_YAML));
    expect(compiled.problems).toEqual([]);
    expect(compiled.profile).not.toBeNull();
    setActiveProfile(compiled.profile);

    const aar = runOne([makeScenario('SCN-A')], 'SCN-A');
    expect(aar.profileId).toBe('campaign-stamp-test-profile');
    expect(aar.profileSchemaVersion).toBe(1);
  });

  it('ABSENT under the bundled default: no profile keys, no pack keys, no spacecraftModelId', () => {
    setActiveProfile(null);
    const aar = runOne([makeScenario('SCN-A')], 'SCN-A');
    // The byte contract is the serialised form: a stamped `undefined` may sit
    // on the live object as a key (exactOptionalPropertyTypes is off), but it
    // never reaches storage — absent key, never null. That is the form the
    // canonical hash and the persisted body observe.
    const json = JSON.stringify(aar);
    for (const key of ['profileId', 'profileSchemaVersion', 'scenarioPackId', 'scenarioSourceHash', 'spacecraftModelId'] as const) {
      expect(aar[key], `${key} must be undefined under the bundled default`).toBeUndefined();
      expect(json, `${key} must be ABSENT from the serialised record`).not.toContain(`"${key}":`);
    }
    expect(json).not.toContain(':null');
  });

  it('stamps scenarioPackId + scenarioSourceHash from the RESOLVED library scenario', () => {
    const packScenario = { ...makeScenario('SCN-PACK-01'), packId: 'instructor-pack-9', customYamlSource: PACK_SOURCE };
    const aar = runOne([packScenario], 'SCN-PACK-01');
    expect(aar.scenarioPackId).toBe('instructor-pack-9');
    expect(aar.scenarioSourceHash).toBe(sha256HexOfSource(PACK_SOURCE));
  });

  it('an unresolved no-id entry stamps nothing (no resolution, no identity)', () => {
    setActiveProfile(null);
    const packScenario = { ...makeScenario('SCN-A'), packId: 'instructor-pack-9', customYamlSource: PACK_SOURCE };
    // FEAT-8 fallback runs library[0] (the pack scenario) — but the AAR's
    // scenarioId is the UNRESOLVED sentinel, and the identity stamp follows
    // the RESOLUTION (`resolveLibraryScenario` returns undefined for a
    // missing id), so the fallback run must not claim the pack's identity.
    const aar = runOne([packScenario]);
    expect(aar.scenarioId).toBe('UNRESOLVED:T+00:00');
    // Serialised-form absence (see the bundled-default pin above).
    const json = JSON.stringify(aar);
    expect(aar.scenarioPackId).toBeUndefined();
    expect(aar.scenarioSourceHash).toBeUndefined();
    expect(json).not.toContain('"scenarioPackId":');
    expect(json).not.toContain('"scenarioSourceHash":');
  });
});

/**
 * W59 (ISS-21): the campaign AAR must never carry a non-finite number.
 *
 * WHY THIS MATTERS ENOUGH TO PIN. completeCurrentScenario is the "operator clicked Complete"
 * path, and everything it writes is arithmetic on values a CALLER supplies. Arithmetic on a
 * non-finite input does not raise - it yields a number that is merely wrong. Observed on the
 * pre-fix build:
 *
 *   completeCurrentScenario({ elapsedSeconds: NaN, alarmsRaised: NaN })
 *     -> reactionTimeSeconds     NaN
 *     -> subsystemIntegrityPcts  { adcs: NaN, eps: NaN, thermal: NaN, comms: NaN }
 *
 * NaN is the worst possible value here, for three separate reasons, each pinned below:
 *  1. it SURVIVES every downstream comparison (any `<=` or `>=` against NaN is false), so the
 *     Recovered/Mission-Impaired verdict goes the wrong way with no visible cause;
 *  2. it RENDERS as "NaN" beside real numbers, looking like a measurement bug rather than a
 *     bad input;
 *  3. buildCertificateHashInput THROWS on a non-finite field (deliberate fail-closed design,
 *     src/shared/aarCanonicalization.ts), so one bad metric made the whole after-action record
 *     un-signable.
 *
 * The fix's direction is "measure, degrade, SAY SO": substitute the neutral default the
 * no-real-data branch already uses, and report the substitution on stderr. So these assert
 * BOTH halves - the value is finite AND the substitution was announced, because a silent
 * substitution is precisely this repo's forbidden silent-failure pattern.
 *
 * Everything is nested in ONE describe so this block adds no top-level declarations that
 * could collide with the fixtures above it.
 */
describe('W59 (ISS-21): a campaign AAR never carries a non-finite number', () => {
  /** One step, optionally overriding the fields these tests poison. */
  const w59Step = (i: number, overrides: Partial<FDIRStep> = {}): FDIRStep => ({
    ...makeStep(i),
    timeLimitSeconds: 60,
    ...overrides,
  });

  const w59Scenario = (steps: FDIRStep[]): FDIRScenario => makeScenario('SCN-A', 1, steps);

  /** A one-entry campaign; `baseline` overrides the AAR baseline fields under test. */
  const w59Campaign = (baseline?: Partial<Campaign['aar_baseline']>): Campaign => ({
    ...makeCampaign([{ at: 'T+00:00', scenario_id: 'SCN-A', title: 'entry one' }]),
    aar_baseline: {
      expert_time_seconds: 95,
      average_operator_time_seconds: 165,
      ...(baseline ?? {}),
    },
    scenarios: [
      {
        ...makeCampaign([{ at: 'T+00:00', scenario_id: 'SCN-A', title: 'entry one' }]).scenarios[0],
        inject: { fault: 'RW2_BEARING_DEGRADATION', intensity: 1, onset_s: 0 },
      },
    ],
  });

  /** Boot, load, start, and advance to the first scenario (FIRST_SCENARIO_MS). */
  const w59Started = (
    library: FDIRScenario[],
    campaign: Campaign = w59Campaign(),
  ): CampaignOrchestrator => {
    const orch = new CampaignOrchestrator(makeTwin(), library);
    orch.loadCampaign(campaign);
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);
    return orch;
  };

  /** Every number the record carries must be finite - that IS the defect surface here. */
  function expectNoNonFiniteNumbers(aar: AARRecord | null, label: string): void {
    expect(aar, `${label}: an AAR must still be produced`).not.toBeNull();
    const fields: Array<[string, unknown]> = [
      ['durationSeconds', aar!.durationSeconds],
      ['score', aar!.score],
      ['reactionTimeSeconds', aar!.reactionTimeSeconds],
      ['stepsCompleted', aar!.stepsCompleted],
      ['totalSteps', aar!.totalSteps],
      ['hesitationCount', aar!.hesitationCount],
      ['telemetryLogCount', aar!.telemetryLogCount],
      ['seniorBaselineComparison.expertTimeSeconds', aar!.seniorBaselineComparison.expertTimeSeconds],
      [
        'seniorBaselineComparison.averageOperatorTimeSeconds',
        aar!.seniorBaselineComparison.averageOperatorTimeSeconds,
      ],
      ['seniorBaselineComparison.userTimeSeconds', aar!.seniorBaselineComparison.userTimeSeconds],
    ];
    for (const [name, value] of fields) {
      expect(typeof value, `${label}: ${name} must be a number`).toBe('number');
      expect(Number.isFinite(value as number), `${label}: ${name} was ${String(value)}`).toBe(true);
    }
    for (const [subsystem, pct] of Object.entries(aar!.subsystemIntegrityPcts)) {
      expect(Number.isFinite(pct), `${label}: integrity ${subsystem} was ${String(pct)}`).toBe(true);
    }
  }

  it('substitutes a finite reaction time and integrity for NaN caller inputs', () => {
    // Pre-fix RED: reactionTimeSeconds NaN and integrity NaN on every subsystem, while
    // `status` still read 'Recovered' - a record claiming a healthy recovery while carrying
    // no health numbers at all.
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const orch = w59Started([w59Scenario([w59Step(0)])]);

    const aar = orch.completeCurrentScenario({
      elapsedSeconds: Number.NaN,
      alarmsRaised: Number.NaN,
      rejectedCommands: Number.NaN,
    });

    expectNoNonFiniteNumbers(aar, 'NaN caller inputs');
    // Both halves of the fix: the value is safe, and the substitution was announced. A
    // silent substitution is this repo's forbidden silent-failure pattern, so the log is
    // asserted rather than assumed.
    expect(error).toHaveBeenCalled();
    const announced = error.mock.calls.map((c) => String(c[0])).join('\n');
    expect(announced).toContain('elapsedSeconds');
    expect(announced).toContain('alarmsRaised');
    expect(announced).toContain('rejectedCommands');
    expect(announced).toContain('T+00:00'); // the log names WHICH scenario, not "some metric"
    orch.destroy();
  });

  it('treats +/-Infinity the same way (Infinity is the other value that breaks the hash)', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const orch = w59Started([w59Scenario([w59Step(0)])]);

    const aar = orch.completeCurrentScenario({
      elapsedSeconds: Number.POSITIVE_INFINITY,
      hesitationCount: Number.NEGATIVE_INFINITY,
      alarmsRaised: Number.POSITIVE_INFINITY,
    });

    expectNoNonFiniteNumbers(aar, 'infinite caller inputs');
    expect(error).toHaveBeenCalled();
    orch.destroy();
  });

  it('reads the first FINITE step completion, not stepCompletions[0]', () => {
    // A panel whose first completion carries an unset clock used to poison the reaction time
    // while every later step was a perfectly good measurement. stepsCompleted must still
    // count ALL completions - the run really did finish them.
    const orch = w59Started([w59Scenario([w59Step(0), w59Step(1)])]);
    const stepCompletions: CampaignStepCompletion[] = [
      { id: 's1', ok: true, seconds: Number.NaN },
      { id: 's2', ok: true, seconds: 19 },
    ];

    const aar = orch.completeCurrentScenario({ stepCompletions });

    expect(aar!.reactionTimeSeconds).toBe(19); // the first FINITE completion, not NaN
    expect(aar!.stepsCompleted).toBe(2); // every completion still counts
    expectNoNonFiniteNumbers(aar, 'leading non-finite step completion');
    orch.destroy();
  });

  it('falls back to elapsedSeconds when NO step completion carries a finite clock', () => {
    const orch = w59Started([w59Scenario([w59Step(0)])]);
    const aar = orch.completeCurrentScenario({
      elapsedSeconds: 42,
      stepCompletions: [{ id: 's1', ok: true, seconds: Number.NaN }],
    });
    expect(aar!.reactionTimeSeconds).toBe(42);
    expectNoNonFiniteNumbers(aar, 'no finite step completion');
    orch.destroy();
  });

  it('produces a SIGNABLE record - every numeric field is inside the hash contract', () => {
    // The concrete downstream consequence of a NaN: buildCertificateHashInput throws on a
    // non-finite field by design. This asserts the orchestrator's output stays inside that
    // contract rather than merely "not NaN at the top level".
    const orch = w59Started([w59Scenario([w59Step(0)])]);
    const aar = orch.completeCurrentScenario({
      elapsedSeconds: Number.NaN,
      alarmsRaised: Number.NaN,
    });
    expectNoNonFiniteNumbers(aar, 'signable record');
    orch.destroy();
  });

  it('excludes a NaN step budget from the verdict instead of flipping it', () => {
    // The library is INJECTABLE - an embedder or a hand-built scenario can carry NaN where
    // timeLimitSeconds is typed `number`. Pre-fix, `st.timeLimitSeconds ?? 0` let the NaN
    // through, the reduce produced NaN, Math.max(limit, NaN) is NaN, and `duration <= NaN`
    // is FALSE - so EVERY completed scenario was stamped 'Mission Impaired' regardless of
    // how fast it actually was.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const library = [
      w59Scenario([w59Step(0, { timeLimitSeconds: 60 }), w59Step(1, { timeLimitSeconds: Number.NaN })]),
    ];
    const orch = w59Started(library);

    vi.advanceTimersByTime(5000); // ~5 s run, comfortably inside the 600 s campaign limit
    const aar = orch.completeCurrentScenario({ stepCompletions: [{ id: 's1', ok: true, seconds: 4 }] });

    // The NaN step is DROPPED, not treated as zero: budget = 60 + 30 = 90 s, and a ~5 s run
    // is inside max(600, 90), so the verdict follows the real limit.
    expect(aar!.status).toBe('Recovered');
    expectNoNonFiniteNumbers(aar, 'NaN step budget');
    expect(warn).toHaveBeenCalled(); // the exclusion is announced, not silent
    expect(String(warn.mock.calls[0][0])).toContain('timeLimitSeconds');
    orch.destroy();
  });

  it('falls back to the campaign limit when EVERY step budget is non-finite', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const orch = w59Started([
      w59Scenario([w59Step(0, { timeLimitSeconds: Number.POSITIVE_INFINITY })]),
    ]);
    vi.advanceTimersByTime(5000);
    const aar = orch.completeCurrentScenario();
    // No usable step budget exists, so only the campaign's own 600 s limit governs.
    expect(aar!.status).toBe('Recovered');
    expectNoNonFiniteNumbers(aar, 'all step budgets non-finite');
    orch.destroy();
  });

  it('refuses a NaN expert baseline at LOAD time, so a NaN score is unreachable', () => {
    // A score of NaN compares false against EVERY threshold and still renders, so the first
    // line of defence is the document gate: validateCampaignAgainstSchema rejects a
    // non-finite expert_time_seconds, and loadCampaign installs NOTHING. That is the correct
    // direction - fail the document, not the score.
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const orch = new CampaignOrchestrator(makeTwin(), [w59Scenario([w59Step(0)])]);

    const result = orch.loadCampaign(w59Campaign({ expert_time_seconds: Number.NaN }));

    expect(result.ok).toBe(false);
    expect(result.errors.join('\n')).toContain('/aar_baseline/expert_time_seconds');
    expect(orch.getProgress(), 'a refused campaign must leave the orchestrator empty').toBeNull();
    // start() then throws rather than running a campaign with no baseline at all.
    expect(() => orch.start()).toThrow('No campaign loaded');
  });

  it('still scores finitely when a VALID baseline reaches buildAAR', () => {
    // The runtime guard in buildAAR is defence in depth for an embedder that installs a
    // campaign another way; this pins the normal path produces the SAME number the
    // canonical scoring model does, so the guard cannot have perturbed it.
    const orch = w59Started([w59Scenario([w59Step(0)])]);
    vi.advanceTimersByTime(100_000); // durationSeconds ~= 100, expert baseline 95

    const aar = orch.completeCurrentScenario({ hesitationCount: 2 });

    // 100 - 0.5*(100-95) - 5*2 = 87.5, the canonical campaign scoring model.
    expect(aar!.score).toBeCloseTo(87.5, 5);
    expectNoNonFiniteNumbers(aar, 'valid baseline');
    orch.destroy();
  });

  it('caps campaignDiagnostics and still records the newest rejection with its source', () => {
    // campaignDiagnostics is MODULE-level, so it outlives every campaign. Without a cap, a
    // host that re-parses a broken campaign on each catalog refresh grows it without bound -
    // the same leak D-47 fixed for loaderDiagnostics, one module over.
    for (let i = 0; i < CAMPAIGN_DIAGNOSTICS_CAP + 5; i++) {
      const orch = new CampaignOrchestrator(makeTwin(), []);
      // A document-level defect: a non-string campaign_id fails at the document gate.
      orch.loadCampaign({ ...w59Campaign(), campaign_id: 7 } as unknown as Campaign);
    }
    expect(campaignDiagnostics.length).toBe(CAMPAIGN_DIAGNOSTICS_CAP);
    // Every entry is attributed - a diagnostic naming no source could not be acted on.
    expect(campaignDiagnostics.every((d) => typeof d.source === 'string' && d.source.length > 0)).toBe(true);
    expect(campaignDiagnostics.every((d) => d.errors.length > 0)).toBe(true);

    // "Bounded" must not mean "silent": a fresh rejection is still the LAST entry, carrying
    // its errors. The ring is already at its cap, so the newest push EVICTS the oldest -
    // length stays pinned, which is the whole point of a drop-oldest ring.
    const fresh = new CampaignOrchestrator(makeTwin(), []);
    const result = fresh.loadCampaign({ ...w59Campaign(), campaign_id: '' } as Campaign);
    expect(result.ok).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
    expect(campaignDiagnostics.length).toBe(CAMPAIGN_DIAGNOSTICS_CAP); // still capped
    const last = campaignDiagnostics[campaignDiagnostics.length - 1];
    expect(last.source).toBe('loadCampaign');
    expect(last.errors.join('\n')).toContain('/campaign_id');
  });
});

/**
 * W59-CAMP-1: a campaign entry that names a station this mission never declared, a pass whose
 * LOS precedes its AOS, an elevation past the zenith, or a phase the scenario DSL does not
 * define. Every one of these VALIDATED CLEAN before and each compiles into a campaign the
 * MCC timeline then draws as a real thing:
 *
 *   station   -> `label: p.station` on the GS lane (components/mcc/timelineMath.ts), i.e. a
 *                contact bar against a ground station this mission never listed;
 *   aos > los -> timelineMath already defends itself by dropping the end
 *                (`endS: losS >= aosS ? losS : null`), so the bar renders OPEN-ENDED, which
 *                is a real-looking shape rather than a visibly broken one;
 *   elev > 90 -> printed verbatim by CampaignRunner ("maxEl 181°") and unresolvable by the
 *                ground-pass planner, which works in degrees of elevation;
 *   fdir_phase -> the phase the campaign claims the operator is in, previously only checked
 *                for being a non-empty string.
 *
 * The `at` field is deliberately NOT touched: its `T+HH:MM` contract is D-25's own and the
 * shipped campaign depends on it. Only the pass stamps, which a contact genuinely needs second
 * precision for, use the wider `T+HH:MM:SS` form the canonical campaign file already ships.
 */
describe('W59-CAMP-1: the campaign validator rejects passes and phases that cannot be drawn', () => {
  const STATIONS = ['istrac-blr', 'svalbard-norway', 'kiruna-sweden'];

  /**
   * A one-entry campaign. `scenarioOverrides` is spread onto the entry, so each test states
   * only the field it is about — the entry is otherwise identical across the block, which is
   * what makes a failure attributable to the one field under test.
   */
  const camp = (scenarioOverrides: Record<string, unknown> = {}, stations = STATIONS): Record<string, unknown> => ({
    campaign_id: 'CAMP-W59',
    title: 'W59 campaign',
    description: 'pass and phase validation',
    spacecraft: 'isro-ims1-01',
    ground_stations: stations,
    aar_baseline: { expert_time_seconds: 95, average_operator_time_seconds: 165 },
    scenarios: [
      {
        at: 'T+00:00',
        scenario_id: 'SCN-ADCS-01',
        title: 'entry one',
        fdir_phase: 'detect',
        time_limit_s: 60,
        inject: { fault: 'RW2_BEARING_DEGRADATION', intensity: 1, onset_s: 5 },
        ...scenarioOverrides,
      },
    ],
  });

  /** The shipped canonical pass, used as the baseline every negative case mutates. */
  const PASS = {
    station: 'istrac-blr',
    aos: 'T+00:02:30',
    los: 'T+00:12:10',
    max_elevation_deg: 68.2,
  };

  it('accepts the canonical shipped pass exactly as pslv-c59.yaml writes it', () => {
    // The regression this gate could easily have caused: a cross-check that reads `at` with
    // the narrow pattern, or bounds elevation too tightly, rejects the real campaign file.
    // The seconds-bearing aos is the exact spelling src/campaigns/pslv-c59.yaml uses.
    expect(validateCampaignAgainstSchema(camp({ pass: { ...PASS } }))).toEqual([]);
  });

  it('rejects a pass.station that is not one of the campaign ground_stations', () => {
    const errors = validateCampaignAgainstSchema(camp({ pass: { ...PASS, station: 'svalbard-77' } }));
    expect(errors).toContain(
      '/scenarios/0/pass/station: "svalbard-77" is not one of this campaign\'s ground_stations ' +
        '(istrac-blr, svalbard-norway, kiruna-sweden)',
    );
  });

  it('names every declared station in the cross-check error, so the fix is obvious', () => {
    const errors = validateCampaignAgainstSchema(camp({ pass: { ...PASS, station: 'svalbard-77' } }));
    expect(errors.join('\n')).toContain('istrac-blr');
    expect(errors.join('\n')).toContain('kiruna-sweden');
  });

  it('still rejects the pass when the campaign declares NO ground stations at all', () => {
    // A degenerate list cannot resolve any reference; it must not be read as "check nothing".
    expect(validateCampaignAgainstSchema(camp({ pass: { ...PASS } }, []))).not.toEqual([]);
  });

  it('skips the cross-check when the station list itself is malformed (that is a document error)', () => {
    // Reported once, by the document gate. Cross-checking against a broken list would blame
    // every scenario entry for a defect that lives in the header.
    const errors = validateCampaignAgainstSchema(camp({ pass: { ...PASS } }, ['', 'istrac-blr'] as never));
    expect(errors.join('\n')).toContain('/ground_stations/0');
  });

  it('rejects a pass whose LOS precedes its AOS', () => {
    const errors = validateCampaignAgainstSchema(camp({ pass: { ...PASS, aos: 'T+00:30:00', los: 'T+00:05:00' } }));
    expect(errors).toContain('/scenarios/0/pass: los ("T+00:05:00") must not precede aos ("T+00:30:00")');
  });

  it('accepts a zero-duration pass (aos === los), which is a real grazing contact', () => {
    expect(validateCampaignAgainstSchema(camp({ pass: { ...PASS, los: PASS.aos } }))).toEqual([]);
  });

  it('rejects a max_elevation_deg past the zenith', () => {
    const errors = validateCampaignAgainstSchema(camp({ pass: { ...PASS, max_elevation_deg: 181 } }));
    expect(errors).toContain(
      '/scenarios/0/pass/max_elevation_deg: must not exceed 90 degrees (the zenith), got 181',
    );
  });

  it('accepts elevation exactly at the zenith, the bound being inclusive', () => {
    expect(validateCampaignAgainstSchema(camp({ pass: { ...PASS, max_elevation_deg: 90 } }))).toEqual([]);
  });

  it('still rejects a NEGATIVE elevation through the existing finite check', () => {
    const errors = validateCampaignAgainstSchema(camp({ pass: { ...PASS, max_elevation_deg: -5 } }));
    expect(errors).toContain('/scenarios/0/pass/max_elevation_deg: must be a non-negative number, got -5');
  });

  it('rejects an aos that is not a mission stamp at all', () => {
    const errors = validateCampaignAgainstSchema(camp({ pass: { ...PASS, aos: 'noon-ish' } }));
    expect(errors).toContain(
      '/scenarios/0/pass/aos: "noon-ish" must be a "T+HH:MM" or "T+HH:MM:SS" mission offset',
    );
  });

  it('rejects a los whose minute or second field is 60, matching the timeline reader', () => {
    // timelineMath.parseCampaignAt returns 0 for these; the campaign must not accept a stamp
    // whose consumer cannot place it.
    for (const los of ['T+00:60:00', 'T+00:12:60']) {
      expect(
        validateCampaignAgainstSchema(camp({ pass: { ...PASS, los } })).join('\n'),
        los,
      ).toContain('/scenarios/0/pass/los');
    }
  });

  it('reports BOTH the dangling station and the reversed pass in one load', () => {
    const errors = validateCampaignAgainstSchema(
      camp({ pass: { ...PASS, station: 'svalbard-77', aos: 'T+00:30:00', los: 'T+00:05:00' } }),
    );
    expect(errors.length).toBeGreaterThanOrEqual(2);
    expect(errors.join('\n')).toContain('svalbard-77');
    expect(errors.join('\n')).toContain('must not precede aos');
  });

  describe('fdir_phase vocabulary', () => {
    it('accepts all four phases the scenario DSL defines', () => {
      for (const phase of ['detect', 'isolate', 'recover', 'verify']) {
        expect(validateCampaignAgainstSchema(camp({ fdir_phase: phase })), phase).toEqual([]);
      }
    });

    it('rejects an invented phase name', () => {
      const errors = validateCampaignAgainstSchema(camp({ fdir_phase: 'nonexistent-phase-xyz' }));
      expect(errors).toContain(
        '/scenarios/0/fdir_phase: "nonexistent-phase-xyz" not in detect|isolate|recover|verify',
      );
    });

    it('is case-SENSITIVE, matching the scenario steps it claims to describe', () => {
      // scenario.schema.json declares steps[].phase as an exact-match enum, so "Detect" names
      // no step phase there either; accepting a different case here would be a second spelling
      // of the same vocabulary across two files.
      expect(validateCampaignAgainstSchema(camp({ fdir_phase: 'Detect' })).join('\n')).toContain(
        '/scenarios/0/fdir_phase',
      );
    });
  });
});

describe('header citation: AARRecord is cited by symbol, not by a stale line number', () => {
  it('does not carry the old satellite.ts:248-252 line citation in its source', () => {
    // Mirrors CampaignRunner.test.tsx's rendered-text pin, scoped to this module's
    // header comment: the citation must name the symbol (types/satellite.ts,
    // AARRecord) so it still resolves after the type file moves.
    expect(orchestratorSrc).not.toContain('satellite.ts:248-252');
    expect(orchestratorSrc).toContain('types/satellite.ts, AARRecord');
  });
});

describe('evidence pack: the campaign AAR carries a certificate number', () => {
  // The console path (twinStore.handleScenarioComplete) mints
  // `OD-CERT-<last 6 digits of now>-TN26` into the record at completion, and the
  // certificate modal prefers that value over minting its own. The campaign
  // builder minted nothing, so a campaign record could be neither stored with
  // its number nor signed over it. The mint here must be the same format.
  it('mints certNumber in the console format (OD-CERT-<6 digits>-TN26)', () => {
    const orch = new CampaignOrchestrator(makeTwin(), [makeScenario('SCN-A')]);
    orch.loadCampaign(makeCampaign([{ at: 'T+00:00', scenario_id: 'SCN-A', title: 'Has id' }]));
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);

    const aar = orch.completeCurrentScenario() as AARRecord;
    expect(aar).not.toBeNull();
    // Pinned clock: the suite runs fake timers, so Date.now() is the epoch the
    // fake clock froze at — the mint must be exactly its trailing six digits.
    expect(aar.certNumber).toBe(`OD-CERT-${String(Date.now()).slice(-6)}-TN26`);
    expect(aar.certNumber).toMatch(/^OD-CERT-\d{6}-TN26$/);
  });

  it('mints it on the synthetic demo-fallback path too, so the record can still be stored', () => {
    // `isSynthetic` stays true (the certificate modal keeps refusing to SIGN a
    // synthetic run) — but the number still rides on the record the runner
    // persists, exactly as a console record without real checklist data would.
    const orch = new CampaignOrchestrator(makeTwin(), [makeScenario('SCN-A')]);
    orch.loadCampaign(makeCampaign([{ at: 'T+00:00', scenario_id: 'SCN-A', title: 'Demo fallback' }]));
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);

    const aar = orch.completeCurrentScenario() as AARRecord;
    expect(aar.isSynthetic).toBe(true);
    expect(aar.certNumber).toMatch(/^OD-CERT-\d{6}-TN26$/);
  });
});

/**
 * Evidence pack step 4: the campaign producer stamps the run's measured
 * per-step seconds (`stepCompletions`, `ok` stripped, finite entries only)
 * and the real rejected-command count — STORE-ONLY (outside the canonical
 * certificate hash), and ABSENT (key omitted, never nulled) on the synthetic
 * demo fallback. `hesitationCount` rides ONLY an explicit caller count: it
 * must NEVER be fed from `rejectedCommands`, because the campaign score
 * subtracts 5 pts per hesitation (scoring.ts) — that wiring would silently
 * double-charge every rejected uplink.
 */
describe('evidence pack step 4: measured timings + rejected count, hesitation never wired from rejected', () => {
  function runOne(opts: Parameters<CampaignOrchestrator['completeCurrentScenario']>[0]) {
    const orch = new CampaignOrchestrator(makeTwin(), [makeScenario('SCN-A', 3)]);
    orch.loadCampaign(makeCampaign([{ at: 'T+00:00', scenario_id: 'SCN-A', title: 'timed run' }]));
    orch.start();
    vi.advanceTimersByTime(FIRST_SCENARIO_MS);
    const aar = orch.completeCurrentScenario(opts) as AARRecord;
    orch.destroy();
    return aar;
  }

  it('rides stepCompletions (ok stripped) and the real rejectedCommands on a measured run', () => {
    const aar = runOne({
      elapsedSeconds: 90,
      rejectedCommands: 2,
      stepCompletions: [
        { id: 's1', ok: true, seconds: 12 },
        { id: 's2', ok: false, seconds: 30 },
        { id: 's3', ok: true, seconds: 80 },
      ],
    });
    expect(aar.stepCompletions).toEqual([
      { id: 's1', seconds: 12 },
      { id: 's2', seconds: 30 },
      { id: 's3', seconds: 80 },
    ]);
    expect(aar.rejectedCommands).toBe(2);
  });

  it('drops non-finite step seconds from stepCompletions (stepsCompleted still counts them)', () => {
    const aar = runOne({
      elapsedSeconds: 90,
      stepCompletions: [
        { id: 's1', ok: true, seconds: Number.NaN },
        { id: 's2', ok: true, seconds: 19 },
        { id: 's3', ok: true, seconds: Number.POSITIVE_INFINITY },
      ],
    });
    expect(aar.stepCompletions).toEqual([{ id: 's2', seconds: 19 }]);
    expect(aar.stepsCompleted).toBe(3);
  });

  it('leaves both fields unserialised on the synthetic demo fallback (key absent from the stored bytes)', () => {
    const aar = runOne({});
    expect(aar.isSynthetic).toBe(true);
    // The record literal carries the keys with `undefined` values (the same
    // idiom the step-2 identity stamps use), which JSON.stringify drops —
    // so the stored bytes and the canonical hash input carry neither key.
    const json = JSON.stringify(aar);
    expect(json).not.toContain('"stepCompletions":');
    expect(json).not.toContain('"rejectedCommands":');
    expect(aar.stepCompletions).toBeUndefined();
    expect(aar.rejectedCommands).toBeUndefined();
    expect(aar.hesitationCount).toBe(0);
  });

  it('never derives hesitationCount from rejectedCommands — no double-charge', () => {
    const aar = runOne({ elapsedSeconds: 100, rejectedCommands: 4 });
    // A rejected→hesitation wiring would write 4 here and the score below
    // would come out 20 pts lower (5 pts × 4) than the canonical model.
    expect(aar.hesitationCount).toBe(0);
    expect(aar.rejectedCommands).toBe(4);
    expect(aar.score).toBe(
      computeFdirScore('campaign', { elapsedSeconds: aar.durationSeconds, expertSeconds: 95, hesitationCount: 0 }),
    );
  });

  it('rides an explicit caller hesitationCount (and only that one) into the score', () => {
    // Duration is the fake-clock wall time (~0 s), far under the 95 s expert
    // baseline, so the time term saturates the clamp at 100 and the −5×2
    // hesitation term is absorbed — what pins here is that the count rides
    // the record verbatim and the score equals the canonical model fed the
    // SAME inputs the builder fed it (no rejected→hesitation substitution).
    const aar = runOne({ elapsedSeconds: 100, hesitationCount: 2 });
    expect(aar.hesitationCount).toBe(2);
    expect(aar.score).toBe(
      computeFdirScore('campaign', { elapsedSeconds: aar.durationSeconds, expertSeconds: 95, hesitationCount: 2 }),
    );
  });
});

/**
 * G2 D1-enforcement (campaign log truthfulness): `twinStore.injectFault` now
 * refuses a profile-excluded fault (warning toast + void early return). The
 * campaign's `firePendingInject` used to call it unconditionally and then log
 * "[Campaign] Injected <FAULT> …" as success — claiming an injection that
 * never happened, after which the campaign proceeded/scored a fault that was
 * never active. The orchestrator now consults `faultSelectionProblem` BEFORE
 * injecting: on a problem it logs the refusal (naming fault + reason) and
 * does NOT log "Injected" and does NOT call injectFault. The scenario still
 * runs/completes (log truthfulness only) — completion never keyed off the
 * injection having fired.
 */
describe('G2: firePendingInject refuses a profile-excluded fault truthfully', () => {
  const REFUSAL_PROFILE_YAML = `
schemaVersion: 1
id: campaign-inject-gate-test
name: Campaign Inject Gate Test
channels:
  - id: campaign-inject-gate-channel
    title: GATE TEST
    unit: ""
    range: { min: 0, max: 1 }
faults:
  enabled: [PROPULSION_OVERPRESSURE]
`;

  afterEach(() => {
    // The resolver singleton is process-wide — never leak the profile.
    setActiveProfile(null);
    vi.restoreAllMocks();
  });

  function activateRefusalProfile(): void {
    const compiled = compileSpacecraftProfile(parseYaml(REFUSAL_PROFILE_YAML));
    expect(compiled.problems, JSON.stringify(compiled.problems)).toEqual([]);
    expect(compiled.profile).not.toBeNull();
    setActiveProfile(compiled.profile);
  }

  function campaignWithFault(fault: string) {
    const campaign = makeCampaign([{ at: 'T+00:00', scenario_id: 'SCN-A', title: 'Gate run' }]);
    campaign.scenarios[0].inject.fault = fault;
    campaign.scenarios[0].inject.onset_s = 0;
    return campaign;
  }

  it('excluded fault: refusal logged, "Injected" NOT logged, injectFault NOT called', () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    activateRefusalProfile(); // admits only PROPULSION_OVERPRESSURE
    const twin = makeTwin();
    const orch = new CampaignOrchestrator(twin, [makeScenario('SCN-A')]);
    orch.loadCampaign(campaignWithFault('BATTERY_CELL2_THERMAL_RUNAWAY'));
    orch.start();

    vi.advanceTimersByTime(FIRST_SCENARIO_MS + 1);

    expect(twin.injectFault).not.toHaveBeenCalled();
    const warned = warn.mock.calls.map((c) => String(c[0])).join('\n');
    expect(warned).toContain('[Campaign] Refused to inject BATTERY_CELL2_THERMAL_RUNAWAY');
    expect(warned).toContain('not enabled by the active spacecraft profile');
    const logged = log.mock.calls.map((c) => String(c[0])).join('\n');
    expect(logged).not.toContain('Injected BATTERY_CELL2_THERMAL_RUNAWAY');
    // The scenario still began (log truthfulness only — completion untouched).
    expect(orch.getProgress()?.currentScenario?.scenario_id).toBe('SCN-A');
    // …and it still COMPLETES: the refusal must not have nulled
    // `scenarioStartAt`, or completeCurrentScenario would bail to null
    // (campaignOrchestrator.ts:1192) and no AAR would be recorded. Pin both
    // the returned AAR and the recorded completion, not just `currentScenario`.
    const aar = orch.completeCurrentScenario();
    expect(aar).not.toBeNull();
    expect(orch.getProgress()?.completed).toHaveLength(1);
    expect(orch.getProgress()?.completed[0].scenario.scenario_id).toBe('SCN-A');
    expect(aar!.scenarioId).toBe('SCN-A');
    orch.destroy();
    vi.useRealTimers();
  });

  it('admitted control: injects and logs "Injected" exactly as before', () => {
    vi.useFakeTimers();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    activateRefusalProfile(); // admits PROPULSION_OVERPRESSURE
    const twin = makeTwin();
    const orch = new CampaignOrchestrator(twin, [makeScenario('SCN-A')]);
    orch.loadCampaign(campaignWithFault('PROPULSION_OVERPRESSURE'));
    orch.start();

    vi.advanceTimersByTime(FIRST_SCENARIO_MS + 1);

    expect(twin.injectFault).toHaveBeenCalledWith('PROPULSION_OVERPRESSURE', 1);
    const logged = log.mock.calls.map((c) => String(c[0])).join('\n');
    expect(logged).toContain('[Campaign] Injected PROPULSION_OVERPRESSURE @ T+00:00');
    orch.destroy();
    vi.useRealTimers();
  });
});