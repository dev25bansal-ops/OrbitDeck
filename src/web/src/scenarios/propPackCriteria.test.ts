/**
 * NEW-SCENCRIT-1: the runtime PROP pack shipped two success criteria the shipped
 * machine evaluator could never grade honestly — and the test that was supposed to
 * catch that handed the evaluator a context production never builds.
 *
 * STATUS: this file was begun by a lead agent that died on a host/gateway fault
 * before its source fix landed (it left the tree red). Completed 2026-10-10; the
 * fixture bug described under METHOD was diagnosed by that agent in its own last
 * message and is corrected here rather than papered over.
 *
 * WHAT THE PACK SHIPPED (all three, verbatim, in src/web/src/scenarios/library/
 * 04_PROP-VALVE-004.yaml — the pack the simulator actually loads):
 *
 *   "Propellant loss < 0.15 kg"   — UNEVALUABLE + UNFALSIFIABLE.
 *     The rule (src/shared/successCriteria.ts:266) needs `ctx.initialPropellantKg`.
 *     The production caller (src/web/src/state/twinStore.ts:1032) builds only
 *     {state, history, elapsedSeconds}, so the verdict was ALWAYS `unevaluable` —
 *     and by the honesty rule in successCriteriaWiring.ts:30 an unevaluable
 *     criterion downgrades the WHOLE mission to `indeterminate`. No pilot could
 *     earn a verified certificate on this pack. It was also unfalsifiable in the
 *     other direction: the twin seeds `propellantMassKg: 3.45`
 *     (physicsEngine.ts:347) and nothing ever writes that field again, so the
 *     "loss" is identically 0.000 kg whether or not the purge was flown.
 *
 *   "No delta-V attitude perturbation"  — UNFALSIFIABLE.
 *     Graded on `max |bodyRate| < 0.005 deg/s`. This pack's own recovery command,
 *     `PROPULSION_PURGE_VALVE` (physicsEngine.ts:731), never touches
 *     `attitude.ratesDegS`, so no action the scenario offers can trip it. It
 *     passed on a nominal, an overshot and an attitude-perfect run alike.
 *
 *   "Tank pressure stabilized under 18 Bar"  — KEPT. It genuinely discriminates
 *     (measured: 17.78 bar after a prompt purge → pass; 22.50 bar unpurged → fail).
 *
 * THE FIX
 * Both unsound criteria were REMOVED, matching what the two sibling copies of this
 * scenario had already done: the archival twin (src/scenarios/propulsion/
 * PROP-VALVE-004.yaml, K7-19) and the campaign (src/campaigns/pslv-c59.yaml:66).
 * Only the runtime pack — the one that ships — had kept them.
 *
 * The archival pack's replacement, "PROP_VALVE_STATE reports the purge valve Open
 * (nominal Closed)", was deliberately NOT copied in. Measured on the real twin, a
 * successful purge leaves `valveState` 'Closed' (physicsEngine.ts:1110 writes
 * 'Closed' inside the active-fault ramp and the purge handler never sets 'Open'),
 * so that criterion fails even on a correct recovery — copying it would have
 * re-created the defect this change removes. A criterion that cannot pass on a
 * perfect run is the same class of unsoundness as one that cannot fail.
 *
 * METHOD (and the fixture bug corrected from the original draft)
 * The state is produced by the REAL twin — seeded, advanced, the pack's own fault
 * injected, the pack's own recovery command issued. Nothing is a hand-written
 * fixture, so the suite cannot pass by agreeing with an assumption about the engine.
 *
 * The "stabilized"/"maintained" rules select their window by WALL CLOCK against the
 * newest sample's timestamp (K6R-14). A tight `for` loop spans ~0 s of
 * `Date.now()`, so the original draft's history could never satisfy the 10 s window
 * and reported a FALSE `unevaluable` — a fixture artifact, not a product defect.
 * `stampClock()` below re-stamps the history onto a coherent 1 Hz wall clock,
 * reproducing the cadence production actually feeds (`twinStore`'s 1 Hz snapshots)
 * without touching the physics.
 *
 * WHAT THIS DOES NOT PROVE
 * It does not prove the criteria should not exist; it proves the pack and the
 * shipped evaluator now agree. If someone re-adds a criterion this evaluator
 * cannot grade, or an engine change makes the kept criterion unfalsifiable, these
 * assertions catch it.
 *
 * WHY THE SERVER SUITE MISSED IT
 * src/server/tests/successCriteria.test.ts:246 enumerates these same packs, but it
 * asserts only that each criterion MATCHES a predicate, and it passes
 * `initialPropellantKg: 42` (:273) — a context the production caller never builds.
 * The criterion consequently looked evaluable in the test and was unevaluable on
 * the console. (That suite's union count moved 28 → 26 with this removal; updated
 * there with a note.)
 */
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { evaluateCriterion, type CriterionContext } from '@shared/successCriteria';
import { SatelliteDigitalTwin } from '../../src/sim/physicsEngine';

/**
 * Source text is read through Vite's `?raw` import, NOT `node:fs`.
 *
 * A test under `src/` is compiled by BOTH tsconfigs, and only
 * `tsconfig.tests.json` includes Node's types (`tsconfig.app.json` sets
 * `"types": ["vite/client"]`). `import 'node:fs'` therefore fails `tsc -b` with
 * TS2591 while the tests-only typecheck passes clean — an asymmetry invisible
 * unless both gates run. `import.meta.glob` is bundler-native and is the
 * established idiom in this repo (src/scenarios/scenarioLibrary.ts,
 * src/data/geoDataIntegrity.test.ts).
 */
const rawPacks = import.meta.glob(['./library/04_PROP-VALVE-004.yaml'], {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

function readPackText(key: string): string {
  const hit = Object.entries(rawPacks).find(([k]) => k.endsWith(key));
  if (!hit) throw new Error(`pack not found in glob: ${key} — glob keys are ${Object.keys(rawPacks).join(', ')}`);
  return hit[1];
}

interface Pack {
  scenario_id: string;
  success_criteria?: string[];
  inject: { onset_time_s: number; parameters?: { pressure_ramp_rate_bar_per_sec?: number; terminal_pressure_bar?: number } };
}
const pack = parse(readPackText('04_PROP-VALVE-004.yaml')) as Pack;

/** The two criteria this change removed. Named so the assertions cannot drift. */
const REMOVED_UNFALSIFIABLE = [
  'No delta-V attitude perturbation',
  'Propellant loss < 0.15 kg',
];

/**
 * Re-stamp a history onto a coherent 1 Hz wall clock ending "now".
 *
 * The engine stamps every state with `Date.now()`, which does not advance across a
 * tight test loop; criterion windows are wall-clock based, so an unstamped history
 * spans ~0 s and every duration-gated rule reports `unevaluable`. This applies the
 * cadence production actually delivers (1 Hz snapshots) without altering any
 * physics value, so the verdicts below are the production verdicts.
 */
function stampClock<T extends { timestamp: number }>(history: T[]): { base: number } {
  const base = 1_700_000_000_000;
  history.forEach((h, i) => { h.timestamp = base + (i + 1) * 1000; });
  return { base };
}

/**
 * Fly the pack on the real twin.
 * `purgeAtBar` null = the operator never purges; a number = purge the moment the
 * tank reaches it (the pack's own warning threshold is 21.0), exactly as the
 * scenario's step 2 instructs.
 */
function flyPack(steps: number, purgeAtBar: number | null, dtSeconds = 1) {
  const twin = new SatelliteDigitalTwin();
  twin.injectFault('PROPULSION_OVERPRESSURE', 1.0, { ...(pack.inject.parameters ?? {}) });
  const history: ReturnType<typeof twin.getState>[] = [];
  for (let i = 0; i < steps; i++) {
    twin.update(dtSeconds);
    if (purgeAtBar !== null && twin.getState().propulsion.tankPressureBar > purgeAtBar) {
      twin.executeCommand('PROPULSION_PURGE_VALVE', {});
    }
    // Deep-copy each sample so later mutations cannot rewrite recorded history.
    history.push(JSON.parse(JSON.stringify(twin.getState())) as ReturnType<typeof twin.getState>);
  }
  const { base } = stampClock(history);
  const state = JSON.parse(JSON.stringify(twin.getState())) as ReturnType<typeof twin.getState>;
  state.timestamp = base + history.length * 1000;
  return { state, history };
}

/** The context twinStore.ts:1032 actually builds — these three fields only. */
function productionContext(r: ReturnType<typeof flyPack>): CriterionContext {
  return { state: r.state, history: r.history, elapsedSeconds: r.history.length };
}

describe('NEW-SCENCRIT-1: the runtime PROP pack must be gradeable by the shipped evaluator', () => {
  it('the pack was actually loaded (guards a silently empty fixture)', () => {
    expect(pack.scenario_id).toBe('SCN-PROP-04');
    expect(pack.success_criteria?.length).toBeGreaterThanOrEqual(2);
  });

  it('the twin really does run this scenario (guards a vacuous evidence state)', () => {
    const { history } = flyPack(30, null);
    const peak = Math.max(...history.map((s) => s.propulsion.tankPressureBar));
    // The overpressure ramp must actually have raised the pressure above the
    // 18.2 bar seed, else the "evidence" below is a nominal flyby.
    expect(peak).toBeGreaterThan(18.2);
  });

  it('the two unsound criteria are gone from the shipped pack', () => {
    const criteria = pack.success_criteria ?? [];
    for (const removed of REMOVED_UNFALSIFIABLE) {
      expect(criteria).not.toContain(removed);
    }
    // Positive control: the pack still ships gradeable criteria — this is not a
    // test that passes because the criteria list was emptied.
    expect(criteria.length).toBeGreaterThanOrEqual(2);
    expect(criteria).toContain('Tank pressure stabilized under 18 Bar');
  });

  it('no criterion is permanently unevaluable under the production context', () => {
    // Reproduces the production context exactly: no `initialPropellantKg`. Before
    // the fix this listed "Propellant loss < 0.15 kg :: no initial propellant mass
    // recorded", which by successCriteriaWiring.ts:30 capped the mission at
    // `indeterminate`.
    const r = flyPack(30, 21.0);
    const unevaluable = (pack.success_criteria ?? [])
      .map((criterion) => ({ criterion, verdict: evaluateCriterion(criterion, productionContext(r)) }))
      .filter(({ verdict }) => verdict.status === 'unevaluable')
      .map(({ criterion, verdict }) => `${criterion} :: ${(verdict as { reason: string }).reason}`);
    expect(unevaluable).toEqual([]);
  });

  it('propellant mass really is never written — the removed criterion was unfalsifiable', () => {
    // Fly the pack twice: once with the recovery purge, once without. A falsifiable
    // "loss < 0.15 kg" claim must be able to tell them apart. It cannot: the mass is
    // seeded at 3.45 and no engine path writes it again.
    const withPurge = flyPack(30, 21.0);
    const withoutPurge = flyPack(30, null);
    const lossWith = 3.45 - withPurge.state.propulsion.propellantMassKg;
    const lossWithout = 3.45 - withoutPurge.state.propulsion.propellantMassKg;
    expect({ lossWith, lossWithout }).toEqual({ lossWith: 0, lossWithout: 0 });
  });

  it('the surviving criteria discriminate a purged run from an unpurged one', () => {
    // A criterion that cannot fail grades nothing; one that cannot pass is just as
    // useless. Both surviving criteria must be able to pass on a run that purged
    // promptly and fail on a run that never purged.
    // 45 steps = purge at ~24 s on overpressure, tail settles to 16.5 bar by ~34 s,
    // and the last 10 s window [35, 45] is sustained under 18 bar.
    const purged = flyPack(45, 21.0);
    const unpurged = flyPack(45, null);
    const stabilized = 'Tank pressure stabilized under 18 Bar';
    const envelope = 'Tank pressure back inside the nominal envelope [14.0, 18.0] Bar';

    const onPurged = evaluateCriterion(stabilized, productionContext(purged));
    const onUnpurged = evaluateCriterion(stabilized, productionContext(unpurged));
    expect(onPurged.status).toBe('pass');
    expect(onUnpurged.status).toBe('fail');

    const envPurged = evaluateCriterion(envelope, productionContext(purged));
    const envUnpurged = evaluateCriterion(envelope, productionContext(unpurged));
    expect(envPurged.status).toBe('pass');
    expect(envUnpurged.status).toBe('fail');

    expect(unpurged.state.propulsion.tankPressureBar).toBeGreaterThan(
      purged.state.propulsion.tankPressureBar,
    );
  });
});