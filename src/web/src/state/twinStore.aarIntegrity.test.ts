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
import { describe, it, expect, vi, beforeEach } from 'vitest';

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
});
