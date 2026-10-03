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

const KNOWN_UNEVALUABLE: Record<string, string> = {
  'Payload safely de-powered without bus surge':
    'SatelliteState has no payload-power field',
  'Attitude errors bounded < 0.05°':
    'SatelliteState has no attitude-error field; the SPEC defines no proxy',
};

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

  it('a known-unevaluable criterion reports unevaluable, NOT pass', () => {
    for (const text of Object.keys(KNOWN_UNEVALUABLE)) {
      expect(evaluateCriterion(text, { state: fixture() }).status).toBe('unevaluable');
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
      { id: 4, speedRpm: 1800, currentDrawAmps: 0.2, temperatureC: 24, isActive: true, targetSpeedRpm: 1800, status: 'nominal', frictionCoeff: 0.011 },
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
    attitude: { pitchDeg: 0, yawDeg: 0, rollDeg: 0, ratesDegS: [0.001, 0.001, 0.001], targetQuat: [0, 0, 0, 1], estimatedQuat: [0, 0, 0, 1] },
    starTrackers: [
      { id: 1, locked: true, trackedStars: 18 },
      { id: 2, locked: true, trackedStars: 15 },
    ],
    propulsion: { tankPressureBar: o.bar ?? 16, chamberTempC: 20, propellantMassKg: 42, isPurging: false },
    rf: { carrierLock: true, downlinkMbps: 12 },
  } as unknown as CriteriaState;
}
