/**
 * W59: the console AAR producer must not fabricate — or emit non-finite —
 * `subsystemIntegrityPcts.adcs`.
 *
 * THE DEFECT
 * ──────────
 * `twinStore.handleScenarioComplete` (twinStore.ts:1023) computes ADCS integrity as
 *
 *   s.reactionWheels.reduce((acc, w) => acc + (w.isActive ? w.health : 0), 0)
 *     / Math.max(1, s.reactionWheels.filter(w => w.isActive).length)
 *
 * which has two independent bad outcomes, and NEITHER is a loud one:
 *
 *  (a) ZERO ACTIVE WHEELS → a FABRICATED 0%. The numerator sums only active
 *      wheels, so with none active it is 0, and the `Math.max(1, 0)` denominator
 *      guard turns what should be "no reading" into a confident `0`. A subsystem
 *      with no reading is reported as a subsystem at 0% health. `0` is a real
 *      score; "unreadable" is not, and the two mean opposite things to an operator
 *      reading a training record.
 *
 *  (b) A NON-FINITE WHEEL HEALTH → NaN propagates straight through the sum.
 *
 * SCOPE — CORRECTED AGAINST THE SOURCE, NOT ASSUMED
 * ──────────────────────────────────────────────────
 * The first draft of this file claimed the NaN "makes the certificate
 * un-signable". That was WRONG and is recorded here rather than quietly dropped,
 * because it changes the severity. `subsystemIntegrityPcts` is NOT a field of
 * `CertificateHashRecord` (src/shared/aarCanonicalization.ts:21-33 lists
 * scenarioId, scenarioTitle, startTime, endTime, durationSeconds, status, score,
 * reactionTimeSeconds, stepsCompleted, totalSteps, telemetryLogCount, certNumber,
 * successAssessment), so `normalizeHashField` never sees it and the throw at
 * line 105 is not reached. The sibling producer's own comment
 * (campaignOrchestrator.ts:1078) makes the same distinction for its case.
 *
 * Both AAR renderers already degrade honestly on a NaN — `fmtPct` prints '—' and
 * `AfterActionReviewModal.hasUnreadableIntegrity` flags the row — so (b) is a
 * producer-contract inconsistency, not a visible wrong number.
 *
 * That leaves (a) as the real harm: the store MANUFACTURES a reading where none
 * was taken, in the one field an operator reads as measured subsystem health.
 * `AARRecord.subsystemIntegrityPcts.adcs` stays `number` — widening that contract
 * is outside this folder, and every consumer already handles a non-finite value —
 * so the fix is to stop emitting the fabricated 0.
 *
 * HARNESS: twinStore is a module singleton, so it is imported once and driven
 * through its real public API. `socketService` is mocked with EXACTLY the eight
 * bindings twinStore imports (dropping one makes boot's `bindRoomListeners()`
 * throw and disarms every assertion here — same discipline as twinStore.boot.test.ts)
 * and `scenarioPackService` is mocked to a settled promise so no wall-clock or
 * network dependency can flake this suite.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { parse } from 'yaml';
import { setActiveProfile } from '../data/channelResolver';
import { compileSpacecraftProfile } from '../data/spacecraftProfile';
import { sha256HexOfSource } from '../services/scenarioSourceHash';
import { buildCertificateHashInput } from '@shared/aarCanonicalization';
import { computeFdirScore } from '../scenarios/scoring';
import type { FDIRScenario } from '../types/satellite';

vi.mock('../services/scenarioPackService', () => ({
  loadScenarioPacks: () => Promise.resolve({ scenarios: [], invalid: [] }),
}));

// The AAR persist call is fire-and-forget and reaches for a network token; mock
// it so this suite stays hermetic and can drive the outcome deterministically.
// Each test replaces `persistImpl` with its own deferred/typed behaviour.
const persistImpl = vi.hoisted(() => ({
  fn: (async (_r: unknown) => ({ ok: false, reason: 'no-token' })) as (r: unknown) => Promise<
    { ok: true; id: string; storedAt: string } | { ok: false; reason: 'no-token' | 'http' | 'network'; status?: number }
  >,
}));
vi.mock('../services/aarPersist', () => ({
  persistAar: (r: unknown) => persistImpl.fn(r),
}));

vi.mock('../services/socketService', () => ({
  onMirrorState: vi.fn(() => () => {}),
  onHostCommand: vi.fn(() => () => {}),
  onRemoteEffect: vi.fn(() => () => {}),
  onRoomError: vi.fn(() => () => {}),
  onRoomConnectionChange: vi.fn(() => () => {}),
  sendHostState: vi.fn(),
  sendHostRelease: vi.fn(),
  getJoinedRoomId: vi.fn(() => null),
}));

const { twinStore } = await import('./twinStore');
type State = {
  globalHealth: number;
  reactionWheels: Array<{ id: number; health: number; isActive: boolean }>;
  battery: { status: string; cells: Array<{ status: string }> };
  thermalNodes: Array<{ temperatureC: number; maxTempLimitC: number }>;
  rf: { carrierLock: boolean };
};

/**
 * Drive `handleScenarioComplete` against a doctored reaction-wheel set.
 *
 * `handleScenarioComplete` reads `this.lastState` — the last state the physics
 * engine published — rather than a `getState()` accessor, so the wheel set is
 * seeded by writing the store's private field. That is a deliberate choice in
 * this harness rather than a shortcut: the record must be built from the SAME
 * object the production path reads, otherwise the test would be exercising a
 * copy and proving nothing about what the store actually emits.
 */
function completeWithWheels(wheels: State['reactionWheels']): Record<string, unknown> {
  const store = twinStore as unknown as {
    handleScenarioComplete: (timing: {
      elapsedSeconds: number;
      stepCompletions: number[];
      rejectedCommands: number;
    }) => void;
    lastState: State;
  };
  store.lastState = { ...store.lastState, reactionWheels: wheels };
  store.handleScenarioComplete({
    elapsedSeconds: 100,
    stepCompletions: [10, 20],
    rejectedCommands: 0,
  });
  return twinStore.getAarRecord() as unknown as Record<string, unknown>;
}

describe('W59: AAR subsystemIntegrityPcts.adcs is never fabricated or non-finite', () => {
  beforeEach(() => {
    twinStore.setAarRecord(null);
  });

  it('does NOT report a FABRICATED 0% when no reaction wheel is active', () => {
    // RED WITHOUT THE FIX — exact input: every wheel inactive.
    //
    // The reduce sums only active wheels → 0. `Math.max(1, 0)` makes the
    // denominator 1 rather than 0, so the division yields a confident
    // `adcs: 0`. The operator sees "ADCS 0%" on a training record for a
    // subsystem that was never read. Under the fix an unreadable reading is
    // NaN, which both AAR renderers already render as an explicit "—" and
    // flag via `hasUnreadableIntegrity`.
    const record = completeWithWheels([
      { id: 1, health: 98, isActive: false },
      { id: 2, health: 99, isActive: false },
      { id: 3, health: 97, isActive: false },
    ]);
    const adcs = (record.subsystemIntegrityPcts as { adcs: number }).adcs;
    expect(adcs, 'an unreadable subsystem must not be published as a 0% health score').not.toBe(0);
    expect(Number.isNaN(adcs), 'the unreadable case is the NaN sentinel renderers already handle').toBe(true);
  });

  it('reports NaN — never a fabricated number — when a wheel health is non-finite', () => {
    // NOT A RED-ON-REVERT TEST, and labelled as such deliberately. Measured: this
    // case passes against BOTH the old expression and the fix, because a NaN wheel
    // health propagated through the old sum too. It therefore proves nothing about
    // the change — it is kept only because it pins a property a FUTURE fix could
    // easily break: the obvious way to "solve" the fabricated 0% is to coerce the
    // result to a finite placeholder, and that laundering would turn an unreadable
    // subsystem into a plausible-looking score while leaving every assertion in the
    // fabricated-0% test green. This test goes red on that change.
    const record = completeWithWheels([
      { id: 1, health: Number.NaN, isActive: true },
      { id: 2, health: 99, isActive: true },
    ]);
    const adcs = (record.subsystemIntegrityPcts as { adcs: number }).adcs;
    expect(
      Number.isNaN(adcs),
      'a non-finite wheel must stay unreadable rather than becoming a real score',
    ).toBe(true);
  });

  it('still reports a REAL mean when the active wheels are readable', () => {
    // The anti-vacuity pair. Without it, a fix that simply returned `null`
    // unconditionally would satisfy both cases above while destroying the one
    // thing this number is for. Active wheels at 98 and 100 → a mean of 99.
    // (The inactive wheel at 0 must NOT drag it down — that is the original bug's
    // second half: summing "0" for an inactive wheel rather than excluding it.)
    const record = completeWithWheels([
      { id: 1, health: 98, isActive: true },
      { id: 2, health: 100, isActive: true },
      { id: 3, health: 0, isActive: false },
    ]);
    const adcs = (record.subsystemIntegrityPcts as { adcs: number | null }).adcs;
    expect(adcs).toBe(99);
  });

  it('reports a REAL mean from a single active wheel (no divide-by-zero, no 0)', () => {
    // One active wheel is the boundary between the "readable" and "unreadable"
    // cases: it must divide by 1 and report that wheel's own health, not 0 and
    // not NaN.
    const record = completeWithWheels([
      { id: 1, health: 73, isActive: true },
      { id: 2, health: 99, isActive: false },
    ]);
    expect((record.subsystemIntegrityPcts as { adcs: number | null }).adcs).toBe(73);
  });
});

// ─── the AAR persist is durable, run-scoped, and never fatal ─────────────────
//
// `handleScenarioComplete` persists the completed record so it survives a reload.
// These pin the two failure modes that would make the durability claim a lie:
//  (1) a slower POST from an earlier run must not be shown against a later one
//      (the generation guard), and
//  (2) a persist failure must never throw into the completion path.
describe('AAR persistence — durable, run-scoped, never fatal', () => {
  it('records the persisted id on success', async () => {
    persistImpl.fn = async () => ({ ok: true, id: 'stored-123', storedAt: '2026-11-30T00:00:00Z' });
    (twinStore as unknown as { handleScenarioComplete: (t: unknown) => void }).handleScenarioComplete({
      elapsedSeconds: 50, stepCompletions: [10, 20], rejectedCommands: 0,
    });
    // The persist is fire-and-forget; let the microtask queue drain.
    await Promise.resolve();
    await Promise.resolve();
    expect(twinStore.getLastAarPersist()).toEqual({ ok: true, id: 'stored-123', storedAt: '2026-11-30T00:00:00Z' });
  });

  it('drops a stale persist result when a newer record has since been set', async () => {
    // First run: its POST resolves LATE, after a second run has set its record.
    let releaseFirst: (v: { ok: true; id: string; storedAt: string }) => void = () => {};
    const firstPending = new Promise<{ ok: true; id: string; storedAt: string }>((resolve) => {
      releaseFirst = resolve;
    });
    let call = 0;
    persistImpl.fn = async () => {
      call += 1;
      if (call === 1) return firstPending; // run 1 hangs until we release it
      return { ok: true, id: 'second-run', storedAt: '2026-11-30T00:00:02Z' };
    };

    const store = twinStore as unknown as { handleScenarioComplete: (t: unknown) => void };
    // Run 1 (hangs).
    store.handleScenarioComplete({ elapsedSeconds: 50, stepCompletions: [10], rejectedCommands: 0 });
    // Run 2 completes and its POST resolves immediately.
    store.handleScenarioComplete({ elapsedSeconds: 60, stepCompletions: [12], rejectedCommands: 0 });
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    // Run 2's id stands.
    expect(twinStore.getLastAarPersist()).toEqual({ ok: true, id: 'second-run', storedAt: '2026-11-30T00:00:02Z' });

    // Now release run 1's stale POST. It must NOT overwrite run 2's outcome.
    releaseFirst({ ok: true, id: 'FIRST-STALE', storedAt: '2026-11-30T00:00:00Z' });
    await Promise.resolve(); await Promise.resolve();
    expect(twinStore.getLastAarPersist()).toEqual({ ok: true, id: 'second-run', storedAt: '2026-11-30T00:00:02Z' });
  });

  it('does not throw into the completion path when the persist fails', async () => {
    persistImpl.fn = async () => ({ ok: false, reason: 'network' });
    const store = twinStore as unknown as { handleScenarioComplete: (t: unknown) => void };
    // The completion must not throw even though the persist fails.
    expect(() =>
      store.handleScenarioComplete({ elapsedSeconds: 40, stepCompletions: [5], rejectedCommands: 0 }),
    ).not.toThrow();
    await Promise.resolve(); await Promise.resolve();
    expect(twinStore.getLastAarPersist()).toEqual({ ok: false, reason: 'network' });
  });

  // The campaign runner persists OUTSIDE `handleScenarioComplete` (its
  // record arrives via `setAarRecord`, which clears `lastAarPersist`). The
  // seam it feeds is `recordLastAarPersist(result, generation)`, guarded by
  // the generation it captured AFTER `setAarRecord` — same shape, same
  // staleness rule as the console path above.
  it('records an external (campaign) persist outcome in the same shape', () => {
    twinStore.setAarRecord(null); // clears the outcome, bumps the generation
    const generation = twinStore.getAarGeneration();
    const recorded = twinStore.recordLastAarPersist(
      { ok: true, id: 'campaign-stored-1', storedAt: '2026-12-10T00:00:00Z' },
      generation,
    );
    // The return value is the seam the runner logs on: true = recorded.
    expect(recorded).toBe(true);
    expect(twinStore.getLastAarPersist()).toEqual({
      ok: true, id: 'campaign-stored-1', storedAt: '2026-12-10T00:00:00Z',
    });
  });

  it('drops an external persist outcome captured before a newer record was set', () => {
    twinStore.setAarRecord(null);
    const staleGeneration = twinStore.getAarGeneration();
    // A newer record is set (this is what `setAarRecord` does on every record).
    twinStore.setAarRecord(null);
    // The campaign persist for the OLD record resolves late — dropped, and the
    // shown outcome stays cleared rather than attributing a stored id to the
    // new run.
    const recorded = twinStore.recordLastAarPersist(
      { ok: true, id: 'STALE-CAMPAIGN', storedAt: '2026-12-10T00:00:00Z' },
      staleGeneration,
    );
    // false = dropped as stale — the runner must log nothing for this result.
    expect(recorded).toBe(false);
    expect(twinStore.getLastAarPersist()).toBeNull();
  });

  it('records an external no-token outcome honestly (no false durability)', () => {
    twinStore.setAarRecord(null);
    const recorded = twinStore.recordLastAarPersist(
      { ok: false, reason: 'no-token' },
      twinStore.getAarGeneration(),
    );
    expect(recorded).toBe(true);
    expect(twinStore.getLastAarPersist()).toEqual({ ok: false, reason: 'no-token' });
  });
});

// ─── evidence pack step 2: profile + scenario-pack identity stamping ────────
//
// The console producer stamps which profile and which scenario pack produced
// the run. Every stamp is store-only (never hashed) and omitted — key absent,
// not null — when its source is absent, so a bundled-default run's record is
// byte-identical to a pre-step-2 one. These pins drive the REAL completion
// path (via `handleScenarioComplete` + `handleSelectScenario`), with the
// profile activated through the real `setActiveProfile` seam.
describe('evidence pack step 2 — identity stamping', () => {
  const PROFILE_YAML = `
schemaVersion: 1
id: aar-stamp-test-profile
name: AAR Stamp Test
channels:
  - id: aar-stamp-channel
    title: STAMP TEST
    unit: ""
    range: { min: 0, max: 1 }
`;

  const PACK_SOURCE = 'scenario_id: SCN-PACK-99\ntitle: Pack run\n';

  function completeRecord(): Record<string, unknown> {
    (twinStore as unknown as { handleScenarioComplete: (t: unknown) => void }).handleScenarioComplete({
      elapsedSeconds: 42, stepCompletions: [7, 14], rejectedCommands: 0,
    });
    return twinStore.getAarRecord() as unknown as Record<string, unknown>;
  }

  function selectScenario(over: Partial<FDIRScenario>): void {
    const base = structuredClone(twinStore.getActiveScenario()) as FDIRScenario;
    // Strip any stamps a previous test may have left on the shared object.
    delete base.packId;
    delete base.customYamlSource;
    twinStore.handleSelectScenario({ ...base, ...over });
  }

  afterEach(() => {
    // The resolver singleton is process-wide: never leak a profile (or the
    // doctored scenario) into a neighbouring suite.
    setActiveProfile(null);
    selectScenario({});
  });

  it('stamps profileId/profileSchemaVersion and the flown spacecraftModelId when a profile is active', () => {
    const compiled = compileSpacecraftProfile(parse(PROFILE_YAML));
    expect(compiled.problems).toEqual([]);
    expect(compiled.profile).not.toBeNull();
    setActiveProfile(compiled.profile);

    const record = completeRecord();
    expect(record.profileId).toBe('aar-stamp-test-profile');
    expect(record.profileSchemaVersion).toBe(1);
    expect(typeof record.spacecraftModelId).toBe('string');
    expect(record.spacecraftModelId).not.toBe('');
  });

  it('ABSENT under the bundled default: no profile keys, no pack keys (historical bytes intact)', () => {
    setActiveProfile(null);
    selectScenario({}); // a bundled-library-shaped scenario: no packId, no source

    const record = completeRecord();
    // `exactOptionalPropertyTypes` is off, so a stamped `undefined` may sit on
    // the object as a key — the byte contract is the SERIALISED form: absent
    // keys and no nulls (asserted below), which is what storage and the
    // canonical form observe. The `in` check is therefore on the JSON, not
    // the live object.
    const json = JSON.stringify(record);
    for (const key of ['profileId', 'profileSchemaVersion', 'scenarioPackId', 'scenarioSourceHash']) {
      expect(record[key as keyof typeof record], `${key} must be undefined under the bundled default`).toBeUndefined();
      expect(json, `${key} must be ABSENT from the serialised record`).not.toContain(`"${key}":`);
    }
    // spacecraftModelId is the one stamp that is always meaningful on this
    // path (the flown vehicle), present under the default too.
    expect(record.spacecraftModelId).toBe(
      (twinStore.getLastState() as unknown as { spacecraftModel: { id: string } }).spacecraftModel.id,
    );
  });

  it('stamps scenarioPackId and scenarioSourceHash (SHA-256 of the source text) for a pack scenario', () => {
    selectScenario({ packId: 'instructor-pack-7', customYamlSource: PACK_SOURCE });

    const record = completeRecord();
    expect(record.scenarioPackId).toBe('instructor-pack-7');
    expect(record.scenarioSourceHash).toBe(sha256HexOfSource(PACK_SOURCE));
    expect(record.scenarioSourceHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('never serialises an undefined stamp as null in the JSON form', () => {
    setActiveProfile(null);
    selectScenario({});
    const json = JSON.stringify(completeRecord());
    for (const key of ['profileId', 'profileSchemaVersion', 'scenarioPackId', 'scenarioSourceHash']) {
      expect(json).not.toContain(`"${key}":`);
    }
    expect(json).not.toContain(':null');
  });
});

// ─── evidence pack step 4: measured timings + honest hesitation ─────────────
//
// The console producer previously filed the rejected-command count under
// `hesitationCount`. Step 4 moves the real count to `rejectedCommands`,
// carries `hesitationCount: 0` (machine-unmeasured — hesitation is a
// human-panel measurement this path has no panel for), and stamps the
// measured per-step seconds with their scenario ids. All three fields are
// STORE-ONLY (outside `CertificateHashRecord`), so the score and the
// certificate hash for a given run must be exactly what they were before.
describe('evidence pack step 4 — step timings, rejected count, hash invariance', () => {
  function completeWith(opts: {
    elapsedSeconds?: number;
    stepCompletions?: number[];
    rejectedCommands?: number;
  }): Record<string, unknown> {
    (twinStore as unknown as { handleScenarioComplete: (t: unknown) => void }).handleScenarioComplete({
      elapsedSeconds: 42,
      stepCompletions: [7, 14],
      rejectedCommands: 0,
      ...opts,
    });
    return twinStore.getAarRecord() as unknown as Record<string, unknown>;
  }

  it('stamps stepCompletions from the timing array, ids from the active scenario steps', () => {
    setActiveProfile(null);
    const steps = twinStore.getActiveScenario().steps;
    expect(steps.length).toBeGreaterThanOrEqual(2);
    const record = completeWith({ stepCompletions: [7, 14] });
    expect(record.stepCompletions).toEqual([
      { id: steps[0]?.id ?? 'step-1', seconds: 7 },
      { id: steps[1]?.id ?? 'step-2', seconds: 14 },
    ]);
  });

  it('falls back to step-N ids when the scenario steps carry no ids', () => {
    const base = structuredClone(twinStore.getActiveScenario()) as FDIRScenario;
    for (const step of base.steps) delete (step as { id?: string }).id;
    twinStore.handleSelectScenario(base);
    try {
      const record = completeWith({ stepCompletions: [9, 18] });
      expect(record.stepCompletions).toEqual([
        { id: 'step-1', seconds: 9 },
        { id: 'step-2', seconds: 18 },
      ]);
    } finally {
      const restore = structuredClone(twinStore.getActiveScenario()) as FDIRScenario;
      restore.steps = base.steps.map((s, i) => ({ ...s, id: `s${i + 1}` }));
      twinStore.handleSelectScenario(restore);
    }
  });

  it('puts the real rejected count on rejectedCommands and 0 (machine-unmeasured) on hesitationCount', () => {
    const record = completeWith({ stepCompletions: [7], rejectedCommands: 3 });
    expect(record.rejectedCommands).toBe(3);
    expect(record.hesitationCount).toBe(0);
    // The rejection stays visible in the human-readable mistakes list.
    expect(record.mistakes).toEqual(['3 telecommands rejected during procedure']);
  });

  it('keeps the canonical certificate hash byte-identical at the step-4 boundary (step 7: signed under the marker)', () => {
    // STEP 7 (marker-gated signing): the console producer now mints
    // certificateHashV2:true, so on a NEW record stepCompletions and
    // rejectedCommands ARE inside the canonical hash — the pre-step-7
    // "store-only, hash-identical" assertion below is re-expressed at the
    // boundary that still holds it: the SAME record WITHOUT the marker
    // (a historical record) hashes byte-identically with the step-4 keys
    // projected away, and `hesitationCount` stays outside the hash under
    // every marker state. certificateHashAgreement.test.ts pins the
    // marker-aware behaviour field-by-field.
    const record = completeWith({ rejectedCommands: 3 });
    expect(record.certificateHashV2).toBe(true);
    const hashOf = (r: Record<string, unknown>) =>
      buildCertificateHashInput(r as never, r.certNumber as string);
    const legacy = { ...record };
    delete legacy.certificateHashV2;
    const { stepCompletions: _s, rejectedCommands: _r, hesitationCount: _h, ...preStep4 } = legacy;
    expect(hashOf(preStep4)).toBe(hashOf(legacy));
    const parsedLegacy = JSON.parse(hashOf(legacy)) as Record<string, unknown>;
    for (const key of ['stepCompletions', 'rejectedCommands', 'hesitationCount']) {
      expect(key in parsedLegacy, `${key} must stay outside a markerless record's hash`).toBe(false);
    }
    // Under the marker the step-4 fields ARE covered (and hesitationCount,
    // which is not in the step-7 signing set, still is not).
    const parsedMarked = JSON.parse(hashOf(record)) as Record<string, unknown>;
    expect(parsedMarked.certificateHashV2).toBe(true);
    expect('stepCompletions' in parsedMarked).toBe(true);
    expect('rejectedCommands' in parsedMarked).toBe(true);
    expect('hesitationCount' in parsedMarked).toBe(false);
    expect(hashOf(record)).not.toBe(hashOf(legacy));
  });

  it('leaves the score path untouched: rejected still penalises exactly as before', () => {
    const record = completeWith({ elapsedSeconds: 42, stepCompletions: [7, 14], rejectedCommands: 3 });
    const expected = computeFdirScore('console', {
      elapsedSeconds: 42,
      expertSeconds: 95,
      missedSteps: (record.totalSteps as number) - (record.stepsCompleted as number),
      rejectedCommands: 3,
      globalHealth: (twinStore.getLastState() as { globalHealth: number }).globalHealth,
    });
    expect(record.score).toBe(expected);
  });

  it('stamps endMissionTimeSec from the final state mission clock (not the wall-clock elapsed)', () => {
    // The evidence-bundle dwell bound keys off this stamp: the CSV `time`
    // column is missionTimeSeconds, while `elapsed`/`durationSeconds` is a
    // wall-clock count from scenario start. The stamp must be the final
    // state's mission reading — a scenario started after boot free-run (or
    // after a previous scenario) sits at a mission time far past its own
    // duration, and bounding by duration would amputate the run.
    const record = completeWith({ elapsedSeconds: 42 });
    const lastMission = (twinStore.getLastState() as { missionTimeSeconds: number }).missionTimeSeconds;
    expect(record.endMissionTimeSec).toBe(lastMission);
    expect(Number.isFinite(record.endMissionTimeSec as number)).toBe(true);
  });

  it('keeps the certificate hash byte-identical with endMissionTimeSec present (store-only field)', () => {
    // endMissionTimeSec is deliberately OUTSIDE CertificateHashRecord: the
    // certificateHashV2 marker gate signs a fixed extended set
    // (aarCanonicalization.ts:257-289), and this stamp is a presentation
    // bound for the unsigned CSV artefact, not a run claim. Adding it to
    // the signed set would change every new v2 record's digest; leaving it
    // out means a marker-bearing record hashes IDENTICALLY with the stamp
    // present or projected away — for legacy AND v2 records alike.
    const record = completeWith({ rejectedCommands: 3 });
    expect(record.certificateHashV2).toBe(true);
    expect('endMissionTimeSec' in record).toBe(true);
    const hashOf = (r: Record<string, unknown>) =>
      buildCertificateHashInput(r as never, r.certNumber as string);
    const withoutStamp = { ...record };
    delete withoutStamp.endMissionTimeSec;
    expect(hashOf(record)).toBe(hashOf(withoutStamp));
    const parsed = JSON.parse(hashOf(record)) as Record<string, unknown>;
    expect('endMissionTimeSec' in parsed).toBe(false);
  });
});

// ─── re-review MEDIUM: scenario selection must retire the ring, not just history ──
//
// `handleSelectScenario` cleared the mission journal and the 1 Hz history but
// NEVER the 10 Hz ring (the sole clear was `handleSelectSpacecraft`). The
// evidence bundle's CSV bound is upper-only (`time <= endMissionTimeSec`), and
// `buildTelemetryCsv` picks ONE source by span (`pickTelemetryCsvSource`) — so
// after a second scenario, the previous run's ring frames (all at
// `time <= bound`, the mission clock never resets) passed the bound and were
// presented as the current run's evidence with no manifest signal. These pins
// fail on the pre-fix tree: the ring keeps run A's frames, and the bundle CSV
// built from (ring, cleared-history) still contains them.
describe('scenario selection clears the ring buffer (no prior-run frames in the next bundle)', () => {
  function selectScenarioVariant(id: string): void {
    const base = structuredClone(twinStore.getActiveScenario()) as FDIRScenario;
    twinStore.handleSelectScenario({ ...base, id, title: `Ring pin ${id}` });
  }

  it('run A ring frames do not survive selecting scenario B', () => {
    twinStore.ringBuffer.clear();
    const values = new Array<number>(32).fill(0);
    twinStore.ringBuffer.push(1, values);
    twinStore.ringBuffer.push(2, values);
    expect(twinStore.ringBuffer.getCount()).toBe(2);

    selectScenarioVariant('SCN-RING-PIN-B');

    expect(
      twinStore.ringBuffer.getCount(),
      'selecting a scenario must retire the previous run\'s ring frames, mirroring the history clear',
    ).toBe(0);
    expect(twinStore.getHistory()).toEqual([]);
  });

  it('a bundle CSV after selection contains no prior-run frames (upper bound only would pass them)', async () => {
    const { buildTelemetryCsv } = await import('../services/telemetryExport');

    twinStore.ringBuffer.clear();
    const values = new Array<number>(32).fill(0);
    twinStore.ringBuffer.push(1, values);
    twinStore.ringBuffer.push(2, values);

    selectScenarioVariant('SCN-RING-PIN-C');

    // The certificate modal's exact inputs: ring + (cleared) history. With the
    // ring cleared the document is header-only — an honest empty capture, not
    // run A's frames relabelled as run C's evidence.
    const csv = buildTelemetryCsv(twinStore.ringBuffer, twinStore.getHistory());
    expect(csv).not.toContain('\n1,');
    expect(csv).not.toContain('\n2,');
    expect(twinStore.ringBuffer.getCount()).toBe(0);
  });
});
