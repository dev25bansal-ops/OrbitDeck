/**
 * WAVE-4: the `success_criteria` contract test.
 *
 * This test makes the display-only gap impossible to reintroduce: it
 * enumerates EVERY criterion in every shipped scenario pack and asserts each
 * resolves to a machine predicate. A newly authored criterion nobody can
 * evaluate fails here instead of silently reaching a certificate.
 *
 * Criteria that CANNOT be evaluated (no payload-power field, no attitude-error
 * field) are listed in KNOWN_UNEVALUABLE with a reason. Adding to that list is
 * a deliberate act.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import {
  evaluateCriterion,
  evaluateScenario,
  isCriterionEvaluable,
  type CriterionContext,
  type CriteriaState,
} from '../../shared/successCriteria.js';

// `process.cwd()` is src/server under this suite, so anchor the library path to
// the REPO root rather than the package root.
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const LIBRARY_DIR = join(REPO_ROOT, 'src', 'web', 'src', 'scenarios', 'library');

/**
 * NEW-SCENCRIT-2 (2026-10-13): this allowlist used to hold the two criteria
 * the RUNTIME packs shipped that hit rules hard-wired to `unevaluable`:
 *
 *   'Payload safely de-powered without bus surge'  (SCN-EPS-02)
 *   'Attitude errors bounded < 0.05°'              (SCN-ADCS-03)
 *
 * Allowing them "known" masked the real defect: by the honesty rule in
 * successCriteriaWiring.ts:150-155 an unevaluable criterion downgrades every
 * run of those scenarios to `indeterminate` (verified:false), so a flawless
 * flight could never earn a machine-verified certificate — the exact class
 * NEW-SCENCRIT-1 removed from the PROP pack. The runtime packs
 * (src/web/src/scenarios/library/02_EPS-BAT-002.yaml, 03_ADCS-ST-003.yaml) no
 * longer ship those strings, so the allowlist is empty. It is kept (empty)
 * because "adding to that list is a deliberate act" — and the
 * `runtime-pack criteria are EVALUABLE` test below now makes that deliberateness
 * fail-loud: any runtime-pack criterion that grades `unevaluable` is a defect,
 * allowlist or no allowlist. The campaign (src/campaigns/) and archival
 * (src/scenarios/) copies still carry the old strings; those are validated
 * reference templates, not the pack the simulator assesses, and are owned by
 * other folders.
 */
const KNOWN_UNEVALUABLE: Record<string, string> = {};

// `scenario_id` is the canonical pack identity: scenario.schema.json requires
// it and `code` alongside it, and no library pack carries a bare `id`. Reading
// a non-existent `id` here reported every orphan as "undefined: <criterion>",
// which hid WHICH pack shipped the display-only text.
interface Pack { scenario_id: string; success_criteria?: string[] }

const packs: Pack[] = readdirSync(LIBRARY_DIR)
  .filter((f) => f.endsWith('.yaml'))
  .map((f) => parseYaml(readFileSync(join(LIBRARY_DIR, f), 'utf8')) as Pack);

const allCriteria = packs.flatMap((p) =>
  (p.success_criteria ?? []).map((c) => ({ pack: p.scenario_id, criterion: c })),
);

describe('WAVE-4: every shipped success_criteria entry is machine-evaluable', () => {
  it('the packs were actually loaded (guards an empty fixture)', () => {
    expect(packs.length).toBeGreaterThanOrEqual(4);
    expect(allCriteria.length).toBeGreaterThanOrEqual(10);
  });

  it('no criterion is display-only', () => {
    const orphans = allCriteria
      .filter(({ criterion }) => !isCriterionEvaluable(criterion))
      .filter(({ criterion }) => !(criterion in KNOWN_UNEVALUABLE));
    expect(orphans.map((o) => `${o.pack}: ${o.criterion}`)).toEqual([]);
  });

  it('every KNOWN_UNEVALUABLE entry exists in a pack (no stale allowlist)', () => {
    for (const text of Object.keys(KNOWN_UNEVALUABLE)) {
      expect(
        allCriteria.some((c) => c.criterion === text),
        `allowlist entry not found in any pack: ${text}`,
      ).toBe(true);
    }
  });

  // NEW-SCENCRIT-2 (2026-10-13): the detection gap the reviewer confirmed.
  // "no criterion is display-only" above asserts only `isCriterionEvaluable`
  // (a REGEX matched) — a criterion that matches a rule but is HARD-WIRED to
  // `unevaluable` ("Payload safely de-powered…", "Attitude errors bounded…")
  // satisfies that check while still capping every run of its pack at
  // `indeterminate` via the honesty rule in successCriteriaWiring.ts:150-155.
  // The assertion below is the actual contract the test name promises: a
  // criterion the RUNTIME packs (the ones the simulator assesses) ship must be
  // EVALUABLE — given complete telemetry it must yield pass or fail, never
  // unevaluable.
  it('runtime-pack criteria are EVALUABLE: with complete telemetry they grade pass or fail, never unevaluable', () => {
    // A production-shaped context: the 10 s window the "stabilized under"
    // rule requires, 1 Hz wall-clock stamps (K6R-14), elapsed time for the
    // duration rules, and initialPropellantKg for the loss rule. No shipped
    // criterion may hit a hard-unevaluable rule when handed this.
    const ctx: CriterionContext = {
      state: fixture({ bar: 16, t: T0_MS + 11_000 }),
      history: Array.from({ length: 11 }, (_v, i) => fixture({ bar: 16, t: T0_MS + i * 1_000 })),
      elapsedSeconds: 60,
      initialPropellantKg: 42,
    };
    const bad = allCriteria
      .map(({ pack, criterion }) => ({ pack, criterion, verdict: evaluateCriterion(criterion, ctx) }))
      .filter(({ verdict }) => verdict.status === 'unevaluable')
      .map(({ pack, criterion, verdict }) => `${pack}: "${criterion}" :: ${(verdict as { reason: string }).reason}`);
    expect(bad).toEqual([]);
  });

  it('the two documented honesty rules still report unevaluable, NOT pass (direct pin)', () => {
    // NEW-SCENCRIT-2: these two criteria are NO LONGER shipped in the runtime
    // packs (which is the whole point of the fix), so they are not in
    // `allCriteria` and the allowlist-driven loop below would have gone vacuous.
    // The rules themselves are a DELIBERATE honesty decision (successCriteria.ts
    // has no payload-power field, no attitude-error field) and must stay
    // pinned: a rule that starts returning `pass` on a missing field is the
    // opposite of the module's contract. Pin the two wordings directly.
    const documentedUnevaluable: ReadonlyArray<readonly [string, string]> = [
      ['Payload safely de-powered without bus surge', 'no payload-power field'],
      ['Attitude errors bounded < 0.05°', 'no attitude-error field'],
    ];
    for (const [text, reasonFragment] of documentedUnevaluable) {
      const res = evaluateCriterion(text, { state: fixture() });
      expect(res.status, `${text} must be unevaluable`).toBe('unevaluable');
      expect((res as { reason: string }).reason).toContain(reasonFragment);
    }
  });

  it('matches degree symbol (°) and spelled-out "deg" variants for attitude errors', () => {
    for (const variant of [
      'Attitude errors bounded < 0.05°',
      'Attitude errors bounded < 0.05 deg',
      'Attitude errors bounded < 0.02 deg',
    ]) {
      const res = evaluateCriterion(variant, { state: fixture() });
      expect(res.status).toBe('unevaluable');
      expect(res.reason).toBe('no attitude-error field in SatelliteState; the SPEC defines no proxy');
    }
  });

  it('evaluates campaign (pslv-c59) wording variants for reaction wheel and body rate criteria', () => {
    // 1. RW-2 drops to 0.0A after the spare switch
    expect(
      evaluateCriterion('RW-2 current draw drops to 0.0A after the spare switch', {
        state: fixture({ rw2: 0 }),
      }).status,
    ).toBe('pass');
    expect(
      evaluateCriterion('RW-2 current draw drops to 0.0A after the spare switch', {
        state: fixture({ rw2: 0.9 }),
      }).status,
    ).toBe('fail');

    // 2. RW-4 commanded to 1800 RPM (with and without "successfully")
    expect(
      evaluateCriterion('RW-4 commanded to 1800 RPM', {
        state: fixture({ rw4Rpm: 1800 }),
      }).status,
    ).toBe('pass');
    expect(
      evaluateCriterion('RW-4 successfully commanded to 1800 RPM', {
        state: fixture({ rw4Rpm: 1800 }),
      }).status,
    ).toBe('pass');
    expect(
      evaluateCriterion('RW-4 commanded to 1800 RPM', {
        state: fixture({ rw4Rpm: 1200 }),
      }).status,
    ).toBe('fail');

    // 3. Spacecraft body rates < 0.005 deg/s (with °/s and deg/s)
    expect(
      evaluateCriterion('Spacecraft body rates < 0.005 deg/s', {
        state: fixture({ ratesDegS: [0.001, 0.001, 0.001] }),
      }).status,
    ).toBe('pass');
    expect(
      evaluateCriterion('Spacecraft body rates < 0.005°/s', {
        state: fixture({ ratesDegS: [0.001, 0.001, 0.001] }),
      }).status,
    ).toBe('pass');
    expect(
      evaluateCriterion('Spacecraft body rates < 0.005 deg/s', {
        state: fixture({ ratesDegS: [0.01, 0.001, 0.001] }),
      }).status,
    ).toBe('fail');

    // 4. Time limits with parenthetical step budget annotations
    expect(
      evaluateCriterion(
        'Total recovery executed under 300 seconds (step budgets sum to 255 s + 45 s margin)',
        { state: fixture(), elapsedSeconds: 200 },
      ).status,
    ).toBe('pass');
    expect(
      evaluateCriterion(
        'Total recovery executed under 300 seconds (step budgets sum to 255 s + 45 s margin)',
        { state: fixture(), elapsedSeconds: 350 },
      ).status,
    ).toBe('fail');
    expect(
      evaluateCriterion(
        'Recovery completed within 240 seconds (step budgets sum to 195 s + 45 s margin)',
        { state: fixture(), elapsedSeconds: 220 },
      ).status,
    ).toBe('pass');
    expect(
      evaluateCriterion(
        'Recovery completed within 240 seconds (step budgets sum to 195 s + 45 s margin)',
        { state: fixture(), elapsedSeconds: 250 },
      ).status,
    ).toBe('fail');

    // 5. Star tracker restore with tracker-2 status annotation
    expect(
      evaluateCriterion(
        'ST-1 rebooted and restored to >14 tracked stars (ST-2 holding >12)',
        { state: fixture() },
      ).status,
    ).toBe('pass');

    // 6. Propulsion criteria
    const propPassState = fixture({ bar: 16 });
    (propPassState.propulsion as Record<string, unknown>).valveState = 'Open';
    expect(
      evaluateCriterion(
        'Tank pressure back inside the nominal envelope [14.0, 18.0] Bar',
        { state: propPassState },
      ).status,
    ).toBe('pass');
    expect(
      evaluateCriterion(
        'Tank pressure back inside the nominal envelope [14.0, 18.0] Bar',
        { state: fixture({ bar: 20 }) },
      ).status,
    ).toBe('fail');

    expect(
      evaluateCriterion(
        'PROP_VALVE_STATE reports the purge valve Open (nominal Closed)',
        { state: propPassState },
      ).status,
    ).toBe('pass');
    expect(
      evaluateCriterion(
        'PROP_VALVE_STATE reports the purge valve Open (nominal Closed)',
        { state: fixture({ bar: 16 }) },
      ).status,
    ).toBe('fail');

    expect(
      evaluateCriterion(
        'Pressure remains below the 21.0 Bar warning level with no re-excursion',
        { state: propPassState, history: [fixture({ bar: 15 }), fixture({ bar: 17 })] },
      ).status,
    ).toBe('pass');
    expect(
      evaluateCriterion(
        'Pressure remains below the 21.0 Bar warning level with no re-excursion',
        { state: propPassState, history: [fixture({ bar: 15 }), fixture({ bar: 22 })] },
      ).status,
    ).toBe('fail');
  });

  it('every criterion in the flagship campaign (pslv-c59.yaml) matches a valid predicate', () => {
    const campaignJsonPath = join(REPO_ROOT, 'src', 'campaigns', 'pslv-c59.json');
    const campaignDoc = JSON.parse(readFileSync(campaignJsonPath, 'utf8'));
    const campaignCriteria = new Set<string>();
    for (const sc of campaignDoc.scenarios) {
      for (const c of sc.success_criteria ?? []) campaignCriteria.add(c);
    }

    expect(campaignCriteria.size).toBe(11);
    for (const text of campaignCriteria) {
      const res = evaluateCriterion(text, {
        state: fixture({ rw2: 0, rw4Rpm: 1800, ratesDegS: [0.001, 0.001, 0.001] }),
        history: [fixture(), fixture()],
      });
      // None of the 11 campaign criteria should fail with "no predicate for this wording"
      expect(
        res.reason?.startsWith('no predicate for this wording'),
        `campaign criterion has no matching predicate: "${text}"`,
      ).toBeFalsy();
    }
  });

  it('every criterion across ALL scenario templates (archival, library, campaign) matches a valid predicate', () => {
    const scenarioFiles = [
      join(REPO_ROOT, 'src', 'scenarios', 'adcs', 'ADCS-RW-001.yaml'),
      join(REPO_ROOT, 'src', 'scenarios', 'adcs', 'ADCS-ST-003.yaml'),
      join(REPO_ROOT, 'src', 'scenarios', 'eps', 'EPS-BAT-002.yaml'),
      join(REPO_ROOT, 'src', 'scenarios', 'propulsion', 'PROP-VALVE-004.yaml'),
      join(REPO_ROOT, 'src', 'web', 'src', 'scenarios', 'library', '01_ADCS-RW-001.yaml'),
      join(REPO_ROOT, 'src', 'web', 'src', 'scenarios', 'library', '02_EPS-BAT-002.yaml'),
      join(REPO_ROOT, 'src', 'web', 'src', 'scenarios', 'library', '03_ADCS-ST-003.yaml'),
      join(REPO_ROOT, 'src', 'web', 'src', 'scenarios', 'library', '04_PROP-VALVE-004.yaml'),
      join(REPO_ROOT, 'src', 'campaigns', 'pslv-c59.yaml'),
    ];

    const allCriteria = new Set<string>();
    for (const f of scenarioFiles) {
      const doc = parseYaml(readFileSync(f, 'utf8')) as Record<string, unknown>;
      const list = (doc['acceptance_criteria'] as string[])
        || (doc['success_criteria'] as string[])
        || ((doc['scenarios'] as Array<Record<string, unknown>>)?.flatMap((s) => (s['success_criteria'] as string[]) || []))
        || [];
      for (const c of list) allCriteria.add(c);
    }

    // 23 unique criteria across all 9 packs (library and archival packs are
    // now synchronized on recovery time budgets).
    //
    // 28 → 26 on 2026-10-10 (NEW-SCENCRIT-1): the RUNTIME PROP pack
    // (src/web/src/scenarios/library/04_PROP-VALVE-004.yaml) dropped
    // "No delta-V attitude perturbation" and "Propellant loss < 0.15 kg", which
    // existed in none of the other eight packs. Both were unsound and the two
    // sibling copies of this scenario — the archival twin and the campaign — had
    // already removed them under K7-19; only the shipped runtime pack kept them.
    // See src/web/src/scenarios/propPackCriteria.test.ts for the measured proof:
    // the propellant criterion is unevaluable under the production context (which
    // is exactly why the `initialPropellantKg: 42` below is misleading) and the
    // attitude criterion is unfalsifiable by any action this scenario offers.
    //
    // 26 → 23 on 2026-10-13 (NEW-SCENCRIT-2 + concurrent sync). This wave's
    // shared-scenarios writer removed "Attitude errors bounded < 0.05°" from the
    // RUNTIME ST pack (src/web/src/scenarios/library/03_ADCS-ST-003.yaml, the
    // degree-symbol variant — the campaign's "< 0.05 deg" spelling is a DIFFERENT
    // string and stays), which is −1 to this union; the other −2 come from
    // concurrent archival-template/campaign synchronization by their owning
    // writers. NOTE the count is asserted, not derived, so a future pack edit
    // must update it deliberately — which is the point of pinning it. Because it
    // spans the library, archival and campaign folders, the campaign/archival
    // writers must keep it reconciled when they edit those sources.
    expect(allCriteria.size).toBe(23);

    const testState = fixture({ rw2: 0, rw4Rpm: 1800, ratesDegS: [0.001, 0.001, 0.001], bar: 16 });
    (testState.propulsion as Record<string, unknown>).valveState = 'Open';

    for (const text of allCriteria) {
      const res = evaluateCriterion(text, {
        state: testState,
        history: [fixture({ bar: 16 }), fixture({ bar: 16 })],
        elapsedSeconds: 60,
        initialPropellantKg: 42,
      });
      expect(
        res.reason?.startsWith('no predicate for this wording'),
        `criterion has no matching predicate: "${text}"`,
      ).toBeFalsy();
    }
  });
});

describe('WAVE-4: predicate behaviour', () => {
  it('an unknown wording is unevaluable rather than a silent pass', () => {
    expect(evaluateCriterion('the spacecraft feels a bit odd', { state: fixture() }).status)
      .toBe('unevaluable');
  });

  it('a numeric criterion passes on a good reading and fails on a bad one', () => {
    expect(evaluateCriterion('RW-2 current draw drops to 0.0A', { state: fixture({ rw2: 0 }) }).status)
      .toBe('pass');
    expect(evaluateCriterion('RW-2 current draw drops to 0.0A', { state: fixture({ rw2: 0.9 }) }).status)
      .toBe('fail');
  });

  it('"maintained throughout" reads the WHOLE history, not just the last sample', () => {
    const ctx: CriterionContext = {
      state: fixture({ busV: 28 }),
      history: [fixture({ busV: 24 })],
    };
    expect(evaluateCriterion('Bus voltage maintained > 26.5V', ctx).status).toBe('fail');
  });

  it('"throughout" needs history — one sample is unevaluable, not a pass', () => {
    expect(evaluateCriterion('Downlink RF link maintained throughout sequence', { state: fixture() }).status)
      .toBe('unevaluable');
  });

  it('"stabilized under" needs a SUSTAINED reading, not a single dip', () => {
    // K6R-14: the samples now carry real 1 Hz wall-clock stamps (the rule filters
    // history by TIME, not by count), so this history spans exactly the 10 s hold
    // the criterion asks for. Both assertions below are unchanged.
    const spiking = {
      state: fixture({ bar: 17, t: T0_MS + 10_000 }),
      history: Array.from({ length: 10 }, (_v, i) => fixture({ bar: 22, t: T0_MS + i * 1_000 })),
      sustainedSeconds: 10,
    };
    expect(evaluateCriterion('Tank pressure stabilized under 18 Bar', spiking).status).toBe('fail');

    const steady = {
      state: fixture({ bar: 16.5, t: T0_MS + 10_000 }),
      history: Array.from({ length: 10 }, (_v, i) => fixture({ bar: 16, t: T0_MS + i * 1_000 })),
      sustainedSeconds: 10,
    };
    expect(evaluateCriterion('Tank pressure stabilized under 18 Bar', steady).status).toBe('pass');
  });

  it('an unevaluable criterion blocks allPassed — silence is not success', () => {
    const r = evaluateScenario(
      ['RW-2 current draw drops to 0.0A', 'Payload safely de-powered without bus surge'],
      { state: fixture({ rw2: 0 }) },
    );
    expect(r.passedCount).toBe(1);
    expect(r.unevaluableCount).toBe(1);
    expect(r.allPassed).toBe(false);
  });

  it('an empty criteria list is NOT allPassed', () => {
    expect(evaluateScenario([], { state: fixture() }).allPassed).toBe(false);
  });

  it('K6R-14: sustainedSeconds is SECONDS of wall clock, not a sample count', () => {
    // A 0.1 Hz history (one sample per 10 s). The 22 bar excursion happened 40 s
    // ago, so it is OUTSIDE the 10 s hold the criterion demands.
    const slowHistory = {
      state: fixture({ bar: 16, t: T0_MS + 120_000 }),
      history: Array.from({ length: 13 }, (_v, i) => fixture({ bar: i >= 9 ? 16 : 22, t: T0_MS + i * 10_000 })),
      sustainedSeconds: 10,
    };
    // Pre-fix `samples.slice(-10)` took the last 10 SAMPLES = 100 s of history,
    // swallowed nothing it should have caught and reported fail for a window that
    // the criterion never asked about.
    expect(evaluateCriterion('Tank pressure stabilized under 18 Bar', slowHistory).status)
      .toBe('pass');

    // ...and an excursion INSIDE the last 10 s still fails, so the window is not
    // simply being ignored.
    // Index 11 is the oldest sample INSIDE the 10 s window (t = T0+110 s).
    const lateExcursion = {
      ...slowHistory,
      history: slowHistory.history.map((sample, i) =>
        i === 11 ? fixture({ bar: 22, t: T0_MS + 110_000 }) : sample,
      ),
    };
    expect(evaluateCriterion('Tank pressure stabilized under 18 Bar', lateExcursion).status)
      .toBe('fail');
  });

  it('K6R-14: a history shorter than the hold is unevaluable, never a silent pass', () => {
    // Four samples spanning 3 s, asked to prove 10 s of stability. Pre-fix
    // `slice(-10)` took all four and returned pass — a stability claim nothing in
    // the data can support.
    const tooShort = {
      state: fixture({ bar: 16, t: T0_MS + 3_000 }),
      history: Array.from({ length: 3 }, (_v, i) => fixture({ bar: 16, t: T0_MS + i * 1_000 })),
      sustainedSeconds: 10,
    };
    expect(evaluateCriterion('Tank pressure stabilized under 18 Bar', tooShort).status)
      .toBe('unevaluable');
  });

  it('K6R-15: a DEAD wheel does not satisfy "RW-2 current draw drops to 0.0A"', () => {
    // 0 A is the target and `0 <= 0` is true — but this wheel is still commanded
    // to spin, so the zero reading IS the fault. Pre-fix this returned pass: an
    // operator sees a green "RW-2 draw dropped to 0.0 A" on a wheel that has
    // stopped producing thrust.
    const deadButCommanded = {
      state: fixture({ rw2: 0, rw2Rpm: 1_800, rw2Active: true, rw2TargetRpm: 1_800 }),
    };
    expect(evaluateCriterion('RW-2 current draw drops to 0.0A', deadButCommanded).status)
      .toBe('fail');

    // A wheel spinning but BELOW the FOD nominal band is stalled, not recovered.
    const stalled = {
      state: fixture({ rw2: 0.05, rw2Rpm: 1_800, rw2Active: true, rw2TargetRpm: 1_800 }),
    };
    expect(evaluateCriterion('RW-2 current draw drops to 0.45A', stalled).status).toBe('fail');

    // A deselected wheel at 0 A is the REAL recovery and must still pass.
    expect(evaluateCriterion('RW-2 current draw drops to 0.0A', { state: fixture({ rw2: 0 }) }).status)
      .toBe('pass');

    // A live wheel at its nominal draw satisfies a 0.45 A target.
    expect(
      evaluateCriterion('RW-2 current draw drops to 0.45A', {
        state: fixture({ rw2: 0.4, rw2Rpm: 1_800, rw2Active: true, rw2TargetRpm: 1_800 }),
      }).status,
    ).toBe('pass');

    // A wheel the subsystem has declared lost is not a recovery either.
    expect(
      evaluateCriterion('RW-2 current draw drops to 0.0A', {
        state: fixture({ rw2: 0, rw2Status: 'offline' }),
      }).status,
    ).toBe('fail');
  });

  it('degenerate or non-finite attitude rates degrade to unevaluable, NEVER a silent 0.000 deg/s pass', () => {
    // 1. Empty rates array
    const emptyRates = { state: fixture({ ratesDegS: [] }) };
    const resEmpty = evaluateCriterion('Spacecraft body rates < 0.005 deg/s', emptyRates);
    expect(resEmpty.status).toBe('unevaluable');
    expect(resEmpty.reason).toBe('spacecraft attitude rates missing or non-finite');

    const resEmptySt2 = evaluateCriterion('Navigation switched to ST-2 without attitude divergence', emptyRates);
    expect(resEmptySt2.status).toBe('unevaluable');
    expect(resEmptySt2.reason).toBe('spacecraft attitude rates missing or non-finite');

    const resEmptyNoDv = evaluateCriterion('No delta-V attitude perturbation', emptyRates);
    expect(resEmptyNoDv.status).toBe('unevaluable');
    expect(resEmptyNoDv.reason).toBe('spacecraft attitude rates missing or non-finite');

    // 2. All-NaN rates array
    const allNanRates = { state: fixture({ ratesDegS: [NaN, NaN, NaN] }) };
    const resNan = evaluateCriterion('Spacecraft body rates < 0.005 deg/s', allNanRates);
    expect(resNan.status).toBe('unevaluable');
    expect(resNan.reason).toBe('spacecraft attitude rates missing or non-finite');

    // 3. Partially non-finite rates array (must NOT silently ignore Infinity or NaN)
    const infRates = { state: fixture({ ratesDegS: [Infinity, 0.001, 0.001] }) };
    const resInf = evaluateCriterion('Spacecraft body rates < 0.005 deg/s', infRates);
    expect(resInf.status).toBe('unevaluable');
    expect(resInf.reason).toBe('spacecraft attitude rates missing or non-finite');

    // 4. Undefined ratesDegS (clean unevaluable, not an uncaught TypeError in reduce)
    const noRatesState = fixture();
    (noRatesState.attitude as Record<string, unknown>).ratesDegS = undefined;
    const resUndef = evaluateCriterion('Spacecraft body rates < 0.005 deg/s', { state: noRatesState });
    expect(resUndef.status).toBe('unevaluable');
    expect(resUndef.reason).toBe('spacecraft attitude rates missing or non-finite');
  });
});

interface FixtureOptions {
  rw2?: number;
  busV?: number;
  bar?: number;
  /** Wall-clock stamp in ms — SatelliteState.timestamp. Defaults to one fixed stamp. */
  t?: number;
  /** Wheel-2 spin/active state. A DESELECTED wheel reads 0 A legitimately. */
  rw2Rpm?: number;
  rw2Active?: boolean;
  rw2TargetRpm?: number;
  rw2Status?: string;
  rw4Rpm?: number;
  ratesDegS?: number[];
}

const T0_MS = 1_000_000;

function fixture(o: FixtureOptions = {}): CriteriaState {
  const busV = o.busV ?? 28;
  const rw2Rpm = o.rw2Rpm ?? 0;
  const rw2Active = o.rw2Active ?? false;
  const rw2TargetRpm = o.rw2TargetRpm ?? rw2Rpm;
  return {
    timestamp: o.t ?? T0_MS,
    missionTimeSeconds: 120,
    reactionWheels: [
      { id: 1, speedRpm: 1800, currentDrawAmps: 0.2, temperatureC: 24, isActive: true, targetSpeedRpm: 1800, status: 'nominal', frictionCoeff: 0.011 },
      { id: 2, speedRpm: rw2Rpm, currentDrawAmps: o.rw2 ?? 0, temperatureC: 24.1, isActive: rw2Active, targetSpeedRpm: rw2TargetRpm, status: (o.rw2Status ?? 'nominal') as never, frictionCoeff: 0.011 },
      { id: 4, speedRpm: o.rw4Rpm ?? 1800, currentDrawAmps: 0.2, temperatureC: 24, isActive: true, targetSpeedRpm: 1800, status: 'nominal', frictionCoeff: 0.011 },
    ],
    battery: {
      busVoltageV: busV,
      stateOfChargePct: 78,
      totalCurrentAmps: 4,
      netPowerWatts: 120,
      cells: [
        { id: 1, status: 'nominal', currentDrawAmps: 2, temperatureC: 22, voltageV: 4.0 },
        { id: 2, status: 'nominal', currentDrawAmps: 2, temperatureC: 23, voltageV: 4.0 },
      ],
    },
    attitude: { pitchDeg: 0, yawDeg: 0, rollDeg: 0, ratesDegS: o.ratesDegS ?? [0.001, 0.001, 0.001], targetQuat: [0, 0, 0, 1], estimatedQuat: [0, 0, 0, 1] },
    starTrackers: [
      { id: 1, locked: true, trackedStars: 18 },
      { id: 2, locked: true, trackedStars: 15 },
    ],
    propulsion: { tankPressureBar: o.bar ?? 16, chamberTempC: 20, propellantMassKg: 42, isPurging: false },
    rf: { carrierLock: true, downlinkMbps: 12 },
  } as unknown as CriteriaState;
}
