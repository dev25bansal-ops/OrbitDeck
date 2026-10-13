/**
 * W-camparch (2026-10-13): the archival PROP pack's acceptance criteria must be
 * satisfiable on the compiled twin — the W63 class of defect is a pack whose
 * criteria a correct recovery can NEVER meet.
 *
 * WHAT THIS PROVES (measured on the real twin, not fixtures — the same method
 * as src/web/src/scenarios/propPackCriteria.test.ts, applied to the ARCHIVAL
 * pack rather than the runtime one):
 *
 *   1. The two former replacement criteria are GONE from the pack:
 *        - "PROP_VALVE_STATE reports the purge valve Open (nominal Closed)"
 *        - "Pressure remains below the 21.0 Bar warning level with no re-excursion"
 *      Both were measured unsatisfiable: the engine never sets valveState 'Open'
 *      (seeded 'Closed' physicsEngine.ts:356, re-written 'Closed' every
 *      active-fault tick :1166, and the PROPULSION_PURGE_VALVE handler :787-808
 *      never touches it), and the scripted run necessarily exceeds the 21.0 Bar
 *      warning level before the corrective purge (the alarm that triggers it only
 *      fires above 21.0, and the pack's own step 1 waits for 21.8 Bar).
 *
 *   2. The REMAINING criteria (the pack's exact alignment with its runtime twin,
 *      library/04_PROP-VALVE-004.yaml: "Tank pressure stabilized under 18 Bar"
 *      and "Tank pressure back inside the nominal envelope [14.0, 18.0] Bar")
 *      all evaluate to 'pass' on a state produced by a CORRECT recovery — inject
 *      the pack's own fault, purge on the overpressure alarm, let the recovery
 *      tail settle the tank to 16.5 Bar.
 *
 *   3. RED-ON-REVERT (the load-bearing assertion): if either removed criterion
 *      were re-added to the pack, assertion (2) would evaluate it against the
 *      recovered state and it would come back 'fail' (valveState is 'Closed',
 *      and the history carries a >= 21.0 sample) — so the suite goes red. The
 *      two strings are also evaluated directly below as a positive proof that
 *      they are unsatisfiable, not merely absent.
 *
 * METHOD: the state is produced by the REAL twin (seeded, advanced, the pack's
 * own fault injected, the pack's own recovery command issued on the alarm). The
 * "stabilized" rule selects its window by WALL CLOCK (K6R-14), so `stampClock`
 * re-stamps the history onto a coherent 1 Hz clock matching production's
 * snapshot cadence, exactly as propPackCriteria.test.ts does.
 */
import { describe, expect, it } from 'vitest';
import path from 'node:path';
import fs from 'node:fs';
import { parse } from 'yaml';
import { evaluateCriterion, type CriterionContext } from '@shared/successCriteria';
import { SatelliteDigitalTwin } from '../../src/sim/physicsEngine';

const REPO_ROOT = path.resolve(__dirname, '../../../..'); // src/web/tests/unit -> repo root
const ARCHIVAL_PROP_PACK = path.join(
  REPO_ROOT,
  'src',
  'scenarios',
  'propulsion',
  'PROP-VALVE-004.yaml',
);

interface Pack {
  scenario_id: string;
  acceptance_criteria?: string[];
  inject: { parameters?: { pressure_ramp_rate_bar_per_sec?: number; terminal_pressure_bar?: number } };
}
const pack = parse(fs.readFileSync(ARCHIVAL_PROP_PACK, 'utf8')) as Pack;

/** The two criteria this audit removed from the archival pack. Named so the guard cannot drift. */
const REMOVED_UNSATISFIABLE = [
  'PROP_VALVE_STATE reports the purge valve Open (nominal Closed)',
  'Pressure remains below the 21.0 Bar warning level with no re-excursion',
];

/**
 * Re-stamp a history onto a coherent 1 Hz wall clock ending "now" (copied from
 * propPackCriteria.test.ts). Without it the tight loop spans ~0 s of Date.now()
 * and the wall-clock "stabilized" window reports a FALSE unevaluable.
 */
function stampClock<T extends { timestamp: number }>(history: T[]): { base: number } {
  const base = 1_700_000_000_000;
  history.forEach((h, i) => {
    h.timestamp = base + (i + 1) * 1000;
  });
  return { base };
}

/**
 * Fly the pack on the real twin. `purgeAtBar` = purge the moment the tank exceeds
 * it (the overpressure alarm fires above the 21.0 Bar warning threshold, so the
 * operator's corrective action is triggered there).
 */
function flyPack(steps: number, purgeAtBar: number): {
  state: ReturnType<typeof SatelliteDigitalTwin.prototype.getState>;
  history: ReturnType<typeof SatelliteDigitalTwin.prototype.getState>[];
  peak: number;
  finalValve: string;
} {
  const twin = new SatelliteDigitalTwin();
  twin.injectFault('PROPULSION_OVERPRESSURE', 1.0, { ...(pack.inject.parameters ?? {}) });
  const history: ReturnType<typeof twin.getState>[] = [];
  let peak = -Infinity;
  for (let i = 0; i < steps; i++) {
    twin.update(1);
    const s = twin.getState();
    peak = Math.max(peak, s.propulsion.tankPressureBar);
    if (s.propulsion.tankPressureBar > purgeAtBar) {
      twin.executeCommand('PROPULSION_PURGE_VALVE', {});
    }
    history.push(JSON.parse(JSON.stringify(s)) as ReturnType<typeof twin.getState>);
  }
  const { base } = stampClock(history);
  const state = JSON.parse(JSON.stringify(twin.getState())) as ReturnType<typeof twin.getState>;
  state.timestamp = base + history.length * 1000;
  return { state, history, peak, finalValve: state.propulsion.valveState };
}

/** The context twinStore.ts:1032 actually builds — these three fields only. */
function productionContext(r: {
  state: CriterionContext['state'];
  history: CriterionContext['state'][];
}): CriterionContext {
  return { state: r.state, history: r.history, elapsedSeconds: r.history.length };
}

describe('W-camparch: the archival PROP pack is gradeable and satisfiable on the real twin', () => {
  it('the pack was actually loaded (guards a silently empty fixture)', () => {
    expect(pack.scenario_id).toBe('prop-manifold-overpressure-004');
    expect(pack.acceptance_criteria?.length).toBeGreaterThanOrEqual(2);
  });

  it('the two proven-unsatisfiable criteria are absent from the pack', () => {
    const criteria = pack.acceptance_criteria ?? [];
    for (const removed of REMOVED_UNSATISFIABLE) {
      expect(criteria, `pack must not carry the unsatisfiable criterion: ${removed}`).not.toContain(removed);
    }
    // Positive control: the pack still ships the two criteria its runtime twin grades.
    expect(criteria).toContain('Tank pressure stabilized under 18 Bar');
    expect(criteria).toContain('Tank pressure back inside the nominal envelope [14.0, 18.0] Bar');
  });

  it('the twin really does run this scenario (guards a vacuous nominal flyby)', () => {
    const r = flyPack(30, 21.0);
    // The overpressure ramp must have pushed the tank above the 18 Bar nominal
    // ceiling before the purge brought it back, else the "recovery" is a no-op.
    expect(r.peak).toBeGreaterThan(18.2);
  });

  it('a correct recovery satisfies every remaining criterion', () => {
    // Purge on the alarm (first sample above 21.0). 45 s: the ramp exceeds 21.0
    // at ~24 s, the purge clears the fault, and the 10 s recovery tail settles
    // the tank to 16.5 Bar by ~34 s, so the last-10-s "stabilized" window is
    // sustained under 18 Bar.
    const r = flyPack(45, 21.0);
    const ctx = productionContext(r);
    const recovered = (pack.acceptance_criteria ?? []).map((criterion) => ({
      criterion,
      verdict: evaluateCriterion(criterion, ctx),
    }));
    const bad = recovered.filter(({ verdict }) => verdict.status !== 'pass');
    expect(
      bad.map(({ criterion, verdict }) => `${criterion} :: ${JSON.stringify(verdict)}`),
    ).toEqual([]);
  });

  it('the removed valve-Open criterion is unsatisfiable (red-on-revert proof)', () => {
    // A correct recovery settles at 16.5 Bar but leaves valveState 'Closed' — the
    // engine has no code path that sets 'Open'. The criterion must therefore FAIL
    // on a perfect run, which is precisely why it cannot be in the pack.
    const r = flyPack(45, 21.0);
    expect(r.finalValve).toBe('Closed');
    const ctx = productionContext(r);
    const verdict = evaluateCriterion(
      'PROP_VALVE_STATE reports the purge valve Open (nominal Closed)',
      ctx,
    );
    expect(verdict.status).toBe('fail');
  });

  it('the removed no-re-excursion criterion is unsatisfiable (red-on-revert proof)', () => {
    // The predicate takes the PEAK over the whole history window. The scripted run
    // must exceed the 21.0 Bar warning level (that alarm is what triggers the
    // purge), so the peak can never be < 21.0 — the criterion FAILS on a perfect
    // run and cannot be in the pack.
    const r = flyPack(45, 21.0);
    expect(r.peak).toBeGreaterThanOrEqual(21.0);
    const ctx = productionContext(r);
    const verdict = evaluateCriterion(
      'Pressure remains below the 21.0 Bar warning level with no re-excursion',
      ctx,
    );
    expect(verdict.status).toBe('fail');
  });
});
