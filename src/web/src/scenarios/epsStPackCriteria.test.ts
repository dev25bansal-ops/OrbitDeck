/**
 * NEW-SCENCRIT-2: the EPS-02 and ST-03 runtime packs shipped success criteria
 * the shipped evaluator HARD-CODES to `unevaluable`, so a flawless run of
 * those scenarios could never be machine-verified — the exact defect class
 * NEW-SCENCRIT-1 (src/web/src/scenarios/propPackCriteria.test.ts) removed from
 * the PROP pack, which the earlier fix never checked in the two siblings.
 *
 * THE PACKS SHIPPED (verbatim, pre-fix, in src/web/src/scenarios/library/):
 *
 *   02_EPS-BAT-002.yaml: "Payload safely de-powered without bus surge"
 *     → the Payload rule (src/shared/successCriteria.ts:200-203) is a
 *       `() => ({...})` arrow that UNCONDITIONALLY returns `unevaluable`:
 *       "SatelliteState has no payload-power field, so this cannot be
 *       evaluated". No telemetry state makes it pass.
 *
 *   03_ADCS-ST-003.yaml: "Attitude errors bounded < 0.05°"
 *     → the Attitude rule (src/shared/successCriteria.ts:242-245), same shape:
 *       "no attitude-error field in SatelliteState; the SPEC defines no proxy".
 *
 * THE CONSEQUENCE CHAIN (why this is a defect, not a display quirk):
 *   successCriteriaWiring.ts:150-155 — any `unevaluableCount > 0` downgrades an
 *   otherwise-perfect run to `indeterminate` with `verified: false`. The
 *   production caller (src/web/src/state/twinStore.ts:1054-1065) assesses the
 *   ACTIVE SCENARIO'S `successCriteria` — and that is the LIBRARY FDIRScenario
 *   (campaignOrchestrator.resolveLibraryScenario resolves campaign entries to
 *   the compiled library pack). So every flawless flight of SCN-EPS-02 or
 *   SCN-ADCS-03 wrote an `indeterminate` assessment into the AAR and the
 *   SIGNED certificate hash, and no trainee could ever earn a verified
 *   certificate on those two packs.
 *
 * THE FIX (mirrors NEW-SCENCRIT-1's PROP-pack decision):
 *   - EPS-02 REMOVED the payload criterion. There is no existing evaluable
 *     rule that reads a payload-power field, so no satisfiable replacement
 *     wording exists — and inventing one would require adding a rule, which
 *     this fix must not do. The "no bus surge" half of the intent is already
 *     covered by the pack's "Bus voltage maintained > 26.5V" criterion.
 *   - ST-03 REPLACED the attitude-error criterion with
 *     "Spacecraft body rates < 0.005°/s" — the EXISTING evaluable rule at
 *     successCriteria.ts:161 (max |ratesDegS| gate, reads a real state field),
 *     the same rule the sibling ADCS-RW-001 pack ships. It preserves the
 *     removed criterion's intent (attitude stayed stable across the lock
 *     transfer + reset) and is satisfiable by the recovery (measured 0.001°/s
 *     post-tail) and falsifiable on a diverging run.
 *
 * METHOD (same discipline as propPackCriteria.test.ts): the states are produced
 * by the REAL twin — seeded, advanced, the pack's own fault injected, the
 * pack's own recovery commands issued at the moments its steps instruct.
 * Nothing here is a hand-written fixture about the engine, so the suite cannot
 * pass by agreeing with an assumption.
 *
 * THE RF LINK, handled honestly. "Downlink RF link maintained throughout
 * sequence" is EVALUABLE (it reads rf.carrierLock across the history) — it is
 * NOT the hard-unevaluable class — so it was KEPT in the pack. Its verdict is
 * environment-gated, not operator-gated: carrierLock is recomputed every tick
 * from the active ground station's elevation (physicsEngine.ts:986-995,
 * `linkUp = isInPass && elevationDeg >= minElevationDeg`), and at a T+0
 * mission start the seeded spacecraft is 64° below the horizon (measured:
 * lock held in 0 of 600 s of flight). The campaign schedules SCN-ADCS-03
 * during a ground pass (aos T+02:33), so a real session sees the link up. To
 * grade the pack's criterion on the operator's work — not on when the orbit
 * happens to be over a dish — this suite pins `carrierLock` to the state the
 * pass model produces DURING a pass (true) for the flown window. Flipping that
 * pin to false is the negative control.
 *
 * RED-ON-REVERT:
 *   - restoring "Payload safely de-powered without bus surge" to the EPS pack
 *     → "every surviving criterion grades PASS on the flawless run" fails
 *     (that text evaluates `unevaluable`), and "the removed criteria are gone"
 *     fails;
 *   - restoring "Attitude errors bounded < 0.05°" to the ST pack → same two
 *     tests fail;
 *   - deleting the ST-03 replacement → "keeps a satisfiable attitude-stability
 *     bar" fails.
 *
 * OUT OF SCOPE (reported, not fixed): the campaign copies
 * (src/campaigns/pslv-c59.yaml:44,97,147 "Payload…", :56,109 "Attitude errors
 * bounded < 0.05 deg") and the archival twins (src/scenarios/eps/
 * EPS-BAT-002.yaml, src/scenarios/adcs/ADCS-ST-003.yaml) still carry the old
 * strings. Those files are validated reference templates (campaignYamlParity /
 * validate_archival_packs), not the pack the simulator assesses, and both
 * folders are owned by other writers.
 */
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { evaluateCriterion, type CriterionContext } from '@shared/successCriteria';
import { SatelliteDigitalTwin } from '../../src/sim/physicsEngine';
import type { InjectParams } from '../../src/types/satellite';

/**
 * Pack sources through Vite's `?raw` glob — the same idiom propPackCriteria
 * uses (import.meta.glob is bundler-native and typechecks under BOTH tsconfigs;
 * `node:fs` does not).
 */
const rawPacks = import.meta.glob(
  ['./library/02_EPS-BAT-002.yaml', './library/03_ADCS-ST-003.yaml'],
  { query: '?raw', import: 'default', eager: true },
) as Record<string, string>;

function readPackText(key: string): string {
  const hit = Object.entries(rawPacks).find(([k]) => k.endsWith(key));
  if (!hit) throw new Error(`pack not found in glob: ${key} — keys are ${Object.keys(rawPacks).join(', ')}`);
  return hit[1];
}

interface PackDoc {
  scenario_id: string;
  success_criteria?: string[];
  inject: { fault_type: string; parameters?: InjectParams };
}

const epsPack = parse(readPackText('02_EPS-BAT-002.yaml')) as PackDoc;
const stPack = parse(readPackText('03_ADCS-ST-003.yaml')) as PackDoc;

/** The two criteria removed/replaced by this change. Named so drift is impossible. */
const REMOVED_EPS = 'Payload safely de-powered without bus surge';
const REMOVED_ST = 'Attitude errors bounded < 0.05°';
/** The ST-03 replacement — an existing evaluable rule, not a new one. */
const REPLACED_ST = 'Spacecraft body rates < 0.005°/s';

type S = ReturnType<(typeof SatelliteDigitalTwin.prototype)['getState']>;

/**
 * Re-stamp history (+final state) onto a coherent 1 Hz wall clock, the cadence
 * twinStore's presentation history actually feeds. Without it the duration-
 * gated rules ("maintained", "throughout") see a ~0 s span and report
 * `unevaluable` for a fixture reason, not a product one.
 */
function stampClock<T extends { timestamp: number }>(history: T[], state: T): void {
  const base = 1_700_000_000_000;
  history.forEach((h, i) => { h.timestamp = base + (i + 1) * 1000; });
  state.timestamp = base + (history.length + 1) * 1000;
}

/** The context twinStore.ts:1054-1065 actually builds — three fields only. */
function productionContext(r: { state: S; history: S[] }): CriterionContext {
  return { state: r.state, history: r.history, elapsedSeconds: r.history.length };
}

/**
 * Fly the EPS pack on the real twin. Isolation fires at `isolateAt` seconds
 * (step 2 of the pack) and emergency shedding at `shedAt` (step 3) — the
 * pack's own procedure, in order.
 */
function flyEpsPack(steps: number, isolateAt: number, shedAt: number): { state: S; history: S[] } {
  const twin = new SatelliteDigitalTwin();
  twin.injectFault('BATTERY_CELL2_THERMAL_RUNAWAY', 1.0, { ...(epsPack.inject.parameters ?? {}) });
  const history: S[] = [];
  for (let i = 1; i <= steps; i++) {
    twin.update(1);
    if (i >= isolateAt) twin.executeCommand('EPS_ISOLATE_BATTERY_CELL', { cellId: 2 });
    if (i >= shedAt) twin.executeCommand('EPS_ENABLE_EMERGENCY_SHEDDING', {});
    history.push(JSON.parse(JSON.stringify(twin.getState())) as S);
  }
  const state = JSON.parse(JSON.stringify(twin.getState())) as S;
  stampClock(history, state);
  return { state, history };
}

/**
 * Fly the ST-03 pack on the real twin. The pack's procedure: step 2 switches
 * navigation to ST-2, step 3 resets ST-1. `linkUp` pins rf.carrierLock to the
 * value the pass model produces during a ground pass (see the file header for
 * why this is environment, not operator, state).
 */
function flyStPack(
  steps: number,
  switchAt: number,
  resetAt: number,
  linkUp: boolean,
): { state: S; history: S[] } {
  const twin = new SatelliteDigitalTwin();
  twin.injectFault('STAR_TRACKER_LOCK_LOSS', 1.0, { ...(stPack.inject.parameters ?? {}) });
  const history: S[] = [];
  for (let i = 1; i <= steps; i++) {
    twin.update(1);
    if (i >= switchAt) twin.executeCommand('ADCS_SWITCH_SECONDARY_STAR_TRACKER', {});
    if (i >= resetAt) twin.executeCommand('ADCS_RESET_STAR_TRACKER', { trackerId: 1 });
    const snap = JSON.parse(JSON.stringify(twin.getState())) as S;
    snap.rf.carrierLock = linkUp;
    history.push(snap);
  }
  const state = JSON.parse(JSON.stringify(twin.getState())) as S;
  state.rf.carrierLock = linkUp;
  stampClock(history, state);
  return { state, history };
}

function verdicts(criteria: string[], ctx: CriterionContext) {
  return criteria.map((criterion) => ({
    criterion,
    verdict: evaluateCriterion(criterion, ctx),
  }));
}

describe('NEW-SCENCRIT-2: the EPS-02 and ST-03 packs must be gradeable by the shipped evaluator', () => {
  it('both packs loaded (guards a silently empty fixture)', () => {
    expect(epsPack.scenario_id).toBe('SCN-EPS-02');
    expect(stPack.scenario_id).toBe('SCN-ADCS-03');
    expect(epsPack.success_criteria?.length).toBeGreaterThanOrEqual(3);
    expect(stPack.success_criteria?.length).toBeGreaterThanOrEqual(3);
  });

  it('the hard-unevaluable criteria are gone from the shipped packs', () => {
    expect(epsPack.success_criteria).not.toContain(REMOVED_EPS);
    expect(stPack.success_criteria).not.toContain(REMOVED_ST);
  });

  it('ST-03 keeps a satisfiable attitude-stability bar (not an empty swap)', () => {
    // A criterion replaced by nothing is the same defect wearing a different
    // hat: the pack would then claim no attitude discipline at all.
    expect(stPack.success_criteria).toContain(REPLACED_ST);
  });

  it('EPS-02: the twin really runs this scenario (guards a vacuous evidence state)', () => {
    // Without isolation the runaway cell climbs past the FOD emergency
    // temperature (45 °C, FOD_THRESHOLDS.eps.batteryCell.emergencyTempC) and
    // the cell voltage through the emergency conjunction (3.2 V) by 40 s.
    const r = flyEpsPack(40, 999, 999);
    const cell2 = r.state.battery.cells.find((c) => c.id === 2)!;
    expect(cell2.temperatureC).toBeGreaterThan(45);
    expect(cell2.status).toBe('critical');
    // And isolation genuinely collapses the cell's draw to 0 A.
    const recovered = flyEpsPack(40, 12, 20);
    const recCell = recovered.state.battery.cells.find((c) => c.id === 2)!;
    expect(recCell.currentDrawAmps).toBe(0);
    expect(recCell.status).toBe('offline');
  });

  it('EPS-02: every surviving criterion grades PASS on a flawless run (production context)', () => {
    // 40 s, isolation at 12 s, shedding at 20 s: well inside the pack's
    // 240 s recovery budget and its 195 s of step budgets.
    const r = flyEpsPack(40, 12, 20);
    const results = verdicts(epsPack.success_criteria ?? [], productionContext(r));
    const bad = results
      .filter(({ verdict }) => verdict.status !== 'pass')
      .map(({ criterion, verdict }) =>
        `${criterion} :: ${verdict.status === 'unevaluable' ? `unevaluable — ${verdict.reason}` : `${verdict.status} — ${verdict.status === 'fail' ? verdict.detail : verdict.observed}`}`,
      );
    expect(bad).toEqual([]);
  });

  it('EPS-02: the criteria discriminate — a never-isolated run fails the cell criterion', () => {
    // A criterion that cannot fail grades nothing. If the operator never
    // isolates cell 2, the runaway cell keeps its (fault-inflated) draw, so
    // "current drops to 0A" must FAIL — while the bus criterion keeps passing,
    // because the regulated 28 V bus absorbs the fault load (measured: min
    // bus 28.12 V with no isolation for 40 s). The two criteria grade
    // different things.
    const r = flyEpsPack(40, 999, 999);
    const cell2 = r.state.battery.cells.find((c) => c.id === 2)!;
    expect(cell2.currentDrawAmps).toBeGreaterThan(0);
    const cell = evaluateCriterion('Battery Cell #2 isolated and current drops to 0A', productionContext(r));
    expect(cell.status).toBe('fail');
    const bus = evaluateCriterion('Bus voltage maintained > 26.5V', productionContext(r));
    expect(bus.status).toBe('pass');
  });

  it('ST-03: the twin really runs this scenario (guards a vacuous evidence state)', () => {
    // No recovery command at all: the fault arm pins ST-1 at the authored
    // floor (1 star) every tick, so the 3-star criterion must fail. (A run
    // that switches to ST-2 recovers ST-1 as well — the switch clears the
    // fault and the st_recovery tail runs to nominal — which is exactly the
    // recovery path this scenario trains.)
    const noRecovery = flyStPack(40, 999, 999, true);
    const st1 = noRecovery.state.starTrackers.find((s) => s.id === 1)!;
    expect(st1.trackedStars).toBeLessThanOrEqual(3);
    expect(evaluateCriterion(
      'ST-1 rebooted and restored above the 3-star critical threshold (nominal envelope 12-20)',
      productionContext(noRecovery),
    ).status).toBe('fail');
  });

  it('ST-03: every criterion grades PASS on a flawless run during a link window (production context)', () => {
    // 40 s: switch to ST-2 at 12 s, reset ST-1 at 20 s (the pack's own step
    // order), and the link held throughout (a real session of this scenario
    // runs during a ground pass — see file header).
    const r = flyStPack(40, 12, 20, true);
    const results = verdicts(stPack.success_criteria ?? [], productionContext(r));
    const bad = results
      .filter(({ verdict }) => verdict.status !== 'pass')
      .map(({ criterion, verdict }) =>
        `${criterion} :: ${verdict.status === 'unevaluable' ? `unevaluable — ${verdict.reason}` : `${verdict.status} — ${verdict.status === 'fail' ? verdict.detail : verdict.observed}`}`,
      );
    expect(bad).toEqual([]);
  });

  it('ST-03: the body-rates bar discriminates — the removed wording could not be read at all', () => {
    // The replacement reads a real state field. A diverging attitude must fail
    // it: force the max rate above 0.005 °/s on a flown (otherwise-passing) run.
    const r = flyStPack(40, 12, 20, true);
    const diverging = { state: r.state, history: r.history, elapsedSeconds: r.history.length };
    const badState: S = JSON.parse(JSON.stringify(r.state)) as S;
    badState.attitude.ratesDegS = [0.02, 0.001, 0.001];
    expect(evaluateCriterion(REPLACED_ST, productionContext(diverging)).status).toBe('pass');
    expect(evaluateCriterion(REPLACED_ST, { ...productionContext(diverging), state: badState }).status).toBe('fail');
    // And the pre-fix wording is unevaluable for EVERY state — including a
    // healthy one: that is the defect this file pins.
    const v = evaluateCriterion(REMOVED_ST, productionContext(diverging));
    expect(v.status).toBe('unevaluable');
  });

  it('ST-03: the RF-link criterion still grades when the link is genuinely dropped (negative control)', () => {
    // The criterion stays in the pack because it is evaluable; it must be able
    // to FAIL. Link held up to second 10, dropped for the rest.
    const twin = new SatelliteDigitalTwin();
    twin.injectFault('STAR_TRACKER_LOCK_LOSS', 1.0, { ...(stPack.inject.parameters ?? {}) });
    const history: S[] = [];
    for (let i = 1; i <= 40; i++) {
      twin.update(1);
      if (i >= 12) twin.executeCommand('ADCS_SWITCH_SECONDARY_STAR_TRACKER', {});
      if (i >= 20) twin.executeCommand('ADCS_RESET_STAR_TRACKER', { trackerId: 1 });
      const snap = JSON.parse(JSON.stringify(twin.getState())) as S;
      snap.rf.carrierLock = i <= 10; // drop after second 10
      history.push(snap);
    }
    const state = JSON.parse(JSON.stringify(twin.getState())) as S;
    state.rf.carrierLock = false;
    stampClock(history, state);
    const v = evaluateCriterion('Downlink RF link maintained throughout sequence', productionContext({ state, history }));
    expect(v.status).toBe('fail');
  });
});
