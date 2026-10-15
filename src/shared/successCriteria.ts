/**
 * WAVE-4: `success_criteria` evaluator.
 *
 * Every `success_criteria` entry across the scenario packs was DISPLAY-ONLY:
 * `scenarioSchema.ts` validated only "a non-empty array of strings",
 * `scoring.ts` had no criteria field, and the certificate hash
 * (`aarCanonicalization.ts`) contained none either. A "Qualification
 * Certificate of FDIR Operational Competency" was therefore issued with zero
 * verification that any stated pass condition was met.
 *
 * Constraints honoured here:
 *  - PURE: no store imports, no singletons, no clock. Everything is injected.
 *  - Plain-language YAML: the text compiles to a predicate, no DSL required.
 *  - HONEST degradation: an unmatchable criterion, or one whose telemetry
 *    field does not exist, is `unevaluable` — which is NOT a pass.
 */
// The FOD threshold table is the single source of truth for reaction-wheel health.
// Imported (not re-declared) so a criterion cannot drift from the engine's rules.
import { FOD_THRESHOLDS, isFodAdcsEmergency } from './fodThresholds.js';

/**
 * Minimal structural view of the SatelliteState fields this evaluator reads.
 * Deliberately NOT an import of `SatelliteState` from src/web: that type lives
 * outside src/shared, and coupling the shared evaluator to a consumer's internal
 * type would break the Docker build (which compiles server + shared without
 * src/web). A real `SatelliteState` satisfies this structurally with no cast.
 * Mirrors the pattern in successCriteriaWiring.ts (CriteriaAssessableRecord).
 */
export interface CriteriaState {
  timestamp: number;
  attitude?: {
    ratesDegS?: number[];
  };
  reactionWheels: ReadonlyArray<{
    id: number;
    status: string;
    speedRpm: number;
    targetSpeedRpm: number;
    currentDrawAmps: number;
    temperatureC: number;
    frictionCoeff: number;
    isActive: boolean;
  }>;
  starTrackers: ReadonlyArray<{
    id: number;
    locked: boolean;
    status: string;
    trackedStars: number;
  }>;
  battery: {
    cells: ReadonlyArray<{ id: number; temperatureC: number; voltageV: number; currentDrawAmps: number }>;
    busVoltageV: number;
  };
  propulsion: {
    propellantMassKg: number;
    tankPressureBar: number;
    valveState: string;
  };
  rf?: {
    carrierLock: boolean;
  };
}

export type CriterionVerdict =
  | { status: 'pass'; observed: string }
  | { status: 'fail'; observed: string; detail: string }
  | { status: 'unevaluable'; reason: string };

export interface CriterionContext {
  state: CriteriaState;
  /** Prior states, oldest first — required by the "maintained throughout" rules. */
  history?: ReadonlyArray<CriteriaState>;
  elapsedSeconds?: number;
  initialPropellantKg?: number;
  /** How long a value must hold to satisfy a "stabilised" criterion. */
  sustainedSeconds?: number;
}

const num = (v: unknown): string =>
  typeof v === 'number' && Number.isFinite(v) ? v.toFixed(3) : String(v);

const maxAbs = (xs: ReadonlyArray<number> | undefined): number => {
  if (!Array.isArray(xs) || xs.length === 0) return Number.NaN;
  let max = -Infinity;
  for (const x of xs) {
    if (typeof x !== 'number' || !Number.isFinite(x)) return Number.NaN;
    max = Math.max(max, Math.abs(x));
  }
  return max;
};

/**
 * Parse a criterion's own numeric capture group (`m[1]`) into a finite number.
 *
 * The numeric rules capture their threshold with `([\d.]+)`, which admits more
 * than a number — `0.0.5`, `1.2.3`, a bare `.`. `Number("0.0.5")` is `NaN`, and
 * EVERY comparison against `NaN` (`<`, `<=`, `>`, `>=`) is `false`, so an
 * unguarded `Number(m[1])` drives the predicate straight into its `fail` branch:
 * a criterion with a malformed number reported "definitively NOT met" on a
 * healthy spacecraft, and that `fail` then flows into `failedCount` →
 * `assessMissionSuccess` → the SIGNED certificate hash.
 *
 * That is the opposite of this module's honesty contract (see the header): an
 * unmatchable criterion is `unevaluable`, never a pass AND never a fabricated
 * fail. Non-finite TELEMETRY already degrades to `unevaluable` here (via
 * maxAbs's `!Number.isFinite`); a non-finite THRESHOLD must be treated the same.
 *
 * Returns the parsed value when finite, otherwise a ready-to-return `unevaluable`
 * verdict. The integer rules (`(\d+)` — Total recovery, Recovery completed, the
 * two ST-1 thresholds) cannot produce `NaN`, so they are left unguarded; only
 * the float-capture rules call this.
 */
function threshold(m: RegExpMatchArray, label: string): number | CriterionVerdict {
  const v = Number(m[1]);
  if (Number.isFinite(v)) return v;
  return {
    status: 'unevaluable',
    reason: `criterion's own ${label} "${m[1]}" is not a number — cannot be evaluated`,
  };
}

type Rule = (m: RegExpMatchArray, c: CriterionContext) => CriterionVerdict;

/**
 * The rules. The regex IS the compiler: an author's plain-language criterion
 * matches here and the capture groups supply the numbers. First match wins.
 */
/**
 * Attitude body-rate gates for the only two criteria whose plain-language text
 * carries NO number to capture ("...without attitude divergence", "No delta-V
 * attitude perturbation"), so the predicate cannot read its own threshold out of
 * the authored string the way every other rule does. Named here instead of left
 * as bare literals inside the predicate bodies.
 *
 * K6R-16: these are NOT in `FOD_THRESHOLDS.adcs`, which holds only `rwCurrent`.
 * Promoting them into that table means editing `src/shared/fodThresholds.ts`,
 * outside this writer's ownership, and the constants suite explicitly pins the
 * rule against inventing a threshold the rulebook does not state
 * (fodThresholds.test.ts:31-37). Same numbers, no magic literals: if/when that
 * table grows an attitude entry, these two become references to it.
 */
const ATTITUDE_DIVERGENCE_RATE_DEG_S = 0.05;
const ATTITUDE_PERTURBATION_RATE_DEG_S = 0.005;

export const CRITERION_RULES: ReadonlyArray<readonly [RegExp, Rule]> = [
  [/^RW-2 current draw drops to ([\d.]+)\s*A(?:\s+after\s+the\s+spare\s+switch)?$/i, (m, c) => {
    const w = c.state.reactionWheels.find((r) => r.id === 2);
    if (!w) return { status: 'unevaluable', reason: 'RW-2 not present in state' };
    const t = threshold(m, 'current target');
    if (typeof t !== 'number') return t;
    const v = t;
    const rw = FOD_THRESHOLDS.adcs.rwCurrent;
    // K6R-15: a DEAD wheel also draws ~0 A, so `currentDrawAmps <= v` on its own
    // let a stopped wheel satisfy "current draw drops to X" — an operator saw a
    // green recovery criterion on a wheel producing no thrust. The reading has to
    // come from a demonstrably alive wheel:
    //  - a non-nominal status means the subsystem already declared it lost;
    //  - an FOD emergency reading (current or temperature) is not a healthy wheel;
    //  - a wheel still COMMANDED to run (active, spinning, or non-zero target) must
    //    draw at least the FOD nominal minimum, else it is stalled, not recovered.
    // Deselecting a wheel — the real recovery for this criterion — leaves it
    // nominally healthy, stopped, and reporting 0 A, which still passes.
    const commandedToRun = w.isActive || w.speedRpm !== 0 || w.targetSpeedRpm !== 0;
    if (w.status !== 'nominal') {
      return {
        status: 'fail',
        observed: `RW-2 ${num(w.currentDrawAmps)} A (${w.status})`,
        detail: `RW-2 is ${w.status}, so a low current draw is a fault, not a recovery`,
      };
    }
    if (isFodAdcsEmergency(w.currentDrawAmps, w.temperatureC)) {
      return {
        status: 'fail',
        observed: `RW-2 ${num(w.currentDrawAmps)} A @ ${num(w.temperatureC)} C`,
        detail: `at or past the FOD emergency threshold (${rw.criticalAmps} A / ${rw.criticalTempC} C), so the wheel is not healthy`,
      };
    }
    if (commandedToRun && w.currentDrawAmps < rw.nominalMinAmps) {
      return {
        status: 'fail',
        observed: `RW-2 ${num(w.currentDrawAmps)} A`,
        detail: `RW-2 is still commanded to run but draws below the ${rw.nominalMinAmps} A nominal band — a stalled wheel, not a recovery`,
      };
    }
    // "drops to X" is an equality-style claim, not a strict inequality: a
    // deselected wheel reads exactly 0.000 A, which must PASS a "0.0A" target.
    return w.currentDrawAmps <= v
      ? { status: 'pass', observed: `RW-2 ${num(w.currentDrawAmps)} A` }
      : { status: 'fail', observed: `RW-2 ${num(w.currentDrawAmps)} A`, detail: `above ${v} A` };
  }],
  [/^RW-4 (?:successfully )?commanded to ([\d.]+)\s*RPM$/i, (m, c) => {
    const w = c.state.reactionWheels.find((r) => r.id === 4);
    if (!w) return { status: 'unevaluable', reason: 'RW-4 not present in state' };
    const t = threshold(m, 'RPM target');
    if (typeof t !== 'number') return t;
    const v = t;
    return w.speedRpm >= v
      ? { status: 'pass', observed: `RW-4 ${num(w.speedRpm)} rpm` }
      : { status: 'fail', observed: `RW-4 ${num(w.speedRpm)} rpm`, detail: `below ${v} rpm` };
  }],
  [/^Spacecraft body rates < ([\d.]+)(?:°|\s*deg)\/s$/i, (m, c) => {
    const t = threshold(m, 'rate limit');
    if (typeof t !== 'number') return t;
    const v = maxAbs(c.state.attitude?.ratesDegS);
    if (!Number.isFinite(v)) {
      return { status: 'unevaluable', reason: 'spacecraft attitude rates missing or non-finite' };
    }
    return v < t
      ? { status: 'pass', observed: `max |rate| ${num(v)} deg/s` }
      : { status: 'fail', observed: `max |rate| ${num(v)} deg/s`, detail: `not below ${m[1]}` };
  }],
  [/^Total recovery executed under (\d+)\s*seconds(?:\s*\([^)]*\))?$/i, (m, c) => {
    if (c.elapsedSeconds === undefined) return { status: 'unevaluable', reason: 'no elapsed time recorded' };
    return c.elapsedSeconds < Number(m[1])
      ? { status: 'pass', observed: `${c.elapsedSeconds.toFixed(1)} s` }
      : { status: 'fail', observed: `${c.elapsedSeconds.toFixed(1)} s`, detail: `not under ${m[1]} s` };
  }],
  [/^Battery Cell #2 isolated and current drops to ([\d.]+)\s*A$/i, (m, c) => {
    const cell = c.state.battery.cells.find((x) => x.id === 2);
    if (!cell) return { status: 'unevaluable', reason: 'battery cell 2 not present in state' };
    // There is no 'isolated' ComponentStatus — isolation is observable as the
    // cell's current collapsing, which is what the criterion's own number says.
    const t = threshold(m, 'current target');
    if (typeof t !== 'number') return t;
    const v = t;
    return cell.currentDrawAmps <= v
      ? { status: 'pass', observed: `cell 2 @ ${num(cell.currentDrawAmps)} A` }
      : { status: 'fail', observed: `cell 2 @ ${num(cell.currentDrawAmps)} A`, detail: `not at or below ${v} A` };
  }],
  [/^Bus voltage maintained > ([\d.]+)\s*V$/i, (m, c) => {
    const t = threshold(m, 'voltage limit');
    if (typeof t !== 'number') return t;
    const samples = [c.state, ...(c.history ?? [])];
    if (samples.length < 2) return { status: 'unevaluable', reason: 'no history to prove "maintained"' };
    const min = Math.min(...samples.map((s) => s.battery.busVoltageV));
    return min > t
      ? { status: 'pass', observed: `min bus ${num(min)} V` }
      : { status: 'fail', observed: `min bus ${num(min)} V`, detail: `sagged to or below ${m[1]} V` };
  }],
  [/^Payload safely de-powered without bus surge$/i, () => ({
    status: 'unevaluable',
    reason: 'SatelliteState has no payload-power field, so this cannot be evaluated',
  })],
  [/^Recovery completed within (\d+)\s*seconds(?:\s*\([^)]*\))?$/i, (m, c) => {
    if (c.elapsedSeconds === undefined) return { status: 'unevaluable', reason: 'no elapsed time recorded' };
    return c.elapsedSeconds <= Number(m[1])
      ? { status: 'pass', observed: `${c.elapsedSeconds.toFixed(1)} s` }
      : { status: 'fail', observed: `${c.elapsedSeconds.toFixed(1)} s`, detail: `over ${m[1]} s` };
  }],
  [/^Navigation switched to ST-2 without attitude divergence$/i, (_m, c) => {
    const st2 = c.state.starTrackers.find((s) => s.id === 2);
    if (!st2) return { status: 'unevaluable', reason: 'star tracker 2 not present in state' };
    if (!st2.locked) return { status: 'fail', observed: 'ST-2 not locked', detail: 'navigation not switched' };
    const r = maxAbs(c.state.attitude?.ratesDegS);
    if (!Number.isFinite(r)) {
      return { status: 'unevaluable', reason: 'spacecraft attitude rates missing or non-finite' };
    }
    return r <= ATTITUDE_DIVERGENCE_RATE_DEG_S
      ? { status: 'pass', observed: `ST-2 locked, max |rate| ${num(r)} deg/s` }
      : { status: 'fail', observed: `ST-2 locked, max |rate| ${num(r)} deg/s`, detail: 'attitude diverged' };
  }],
  [/^ST-1 rebooted and restored above the (\d+)-star critical threshold(?:\s*\(nominal envelope [^)]*\))?$/i, (m, c) => {
    const st1 = c.state.starTrackers.find((s) => s.id === 1);
    if (!st1) return { status: 'unevaluable', reason: 'star tracker 1 not present in state' };
    // The threshold is read out of the criterion text, never hardcoded here: the
    // number the author must clear is the one the predicate enforces, so the
    // pack's `telemetry_signatures[].critical_threshold` and the compiled rule
    // cannot drift apart. The trailing "(nominal envelope ...)" gloss is
    // optional — it states context, it is not the pass condition.
    const threshold = Number(m[1]);
    return st1.trackedStars > threshold
      ? { status: 'pass', observed: `ST-1 tracking ${st1.trackedStars} stars` }
      : { status: 'fail', observed: `ST-1 tracking ${st1.trackedStars} stars`, detail: `not above ${threshold}` };
  }],
  [/^ST-1 rebooted and restored to >\s*(\d+)\s*tracked stars(?:\s*\([^)]*\))?$/i, (m, c) => {
    const st1 = c.state.starTrackers.find((s) => s.id === 1);
    if (!st1) return { status: 'unevaluable', reason: 'star tracker 1 not present in state' };
    return st1.trackedStars > Number(m[1])
      ? { status: 'pass', observed: `ST-1 tracking ${st1.trackedStars} stars` }
      : { status: 'fail', observed: `ST-1 tracking ${st1.trackedStars} stars`, detail: `not above ${m[1]}` };
  }],
  [/^Attitude errors bounded < ([\d.]+)(?:°|\s*deg)$/i, () => ({
    status: 'unevaluable',
    reason: 'no attitude-error field in SatelliteState; the SPEC defines no proxy',
  })],
  [/^Downlink RF link maintained throughout sequence$/i, (_m, c) => {
    const samples = [c.state, ...(c.history ?? [])];
    if (samples.length < 2) return { status: 'unevaluable', reason: 'no history to prove "throughout"' };
    const dropped = samples.filter((s) => !s.rf?.carrierLock).length;
    return dropped === 0
      ? { status: 'pass', observed: `carrier lock held across ${samples.length} samples` }
      : { status: 'fail', observed: `${dropped}/${samples.length} samples unlocked`, detail: 'link dropped' };
  }],
  [/^Tank pressure stabilized under ([\d.]+)\s*Bar$/i, (m, c) => {
    const t = threshold(m, 'pressure limit');
    if (typeof t !== 'number') return t;
    const limit = t;
    const holdSeconds = c.sustainedSeconds ?? 10;
    const samples = [...(c.history ?? []), c.state];
    if (samples.length < 2) return { status: 'unevaluable', reason: 'no history to prove "stabilized"' };
    // K6R-14: `sustainedSeconds` is a DURATION in seconds. It was passed to
    // `samples.slice(-hold)`, which counts SAMPLES — so a 0.1 Hz history was judged
    // over 100 s of data while a 10 Hz history was judged over 1 s, and the same
    // criterion silently meant two different things per sample rate. The window is
    // now selected by WALL CLOCK against the newest sample's timestamp.
    const now = c.state.timestamp;
    if (!Number.isFinite(now)) {
      return { status: 'unevaluable', reason: 'current sample has no wall-clock timestamp' };
    }
    if (samples.some((s) => !Number.isFinite(s.timestamp))) {
      return { status: 'unevaluable', reason: 'history samples carry no wall-clock timestamps' };
    }
    const cutoff = now - holdSeconds * 1000;
    const window = samples.filter((s) => s.timestamp >= cutoff);
    if (window.length === 0) {
      return { status: 'unevaluable', reason: `no sample in the last ${holdSeconds} s` };
    }
    const oldest = Math.min(...window.map((s) => s.timestamp));
    const spanSeconds = (now - oldest) / 1000;
    if (spanSeconds < holdSeconds) {
      // The history cannot support the claim the criterion makes. That is not a pass.
      return {
        status: 'unevaluable',
        reason: `history spans ${spanSeconds.toFixed(1)} s of the ${holdSeconds} s the criterion requires`,
      };
    }
    const peak = Math.max(...window.map((s) => s.propulsion.tankPressureBar));
    return peak < limit
      ? { status: 'pass', observed: `peak ${num(peak)} bar sustained over ${spanSeconds.toFixed(1)} s (${window.length} samples)` }
      : { status: 'fail', observed: `peak ${num(peak)} bar over ${spanSeconds.toFixed(1)} s (${window.length} samples)`, detail: `not sustained under ${limit} bar for ${holdSeconds} s` };
  }],
  [/^Tank pressure back inside the nominal envelope \[([\d.]+),\s*([\d.]+)\]\s*Bar$/i, (m, c) => {
    // Two float captures: a malformed bound in EITHER slot makes the criterion
    // unevaluable (a `p >= NaN` bound would otherwise report `fail`).
    const min = Number(m[1]);
    const max = Number(m[2]);
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
      return { status: 'unevaluable', reason: `envelope bounds "${m[1]}", "${m[2]}" are not both numbers — cannot be evaluated` };
    }
    const p = c.state.propulsion.tankPressureBar;
    return p >= min && p <= max
      ? { status: 'pass', observed: `pressure ${num(p)} bar` }
      : { status: 'fail', observed: `pressure ${num(p)} bar`, detail: `outside [${min}, ${max}] bar` };
  }],
  [/^PROP_VALVE_STATE reports the purge valve (Open|Closed)(?:\s*\([^)]*\))?$/i, (m, c) => {
    const expected = m[1].toLowerCase();
    const actual = String(c.state.propulsion.valveState).toLowerCase();
    return actual === expected
      ? { status: 'pass', observed: `valveState is ${c.state.propulsion.valveState}` }
      : { status: 'fail', observed: `valveState is ${c.state.propulsion.valveState}`, detail: `expected ${m[1]}` };
  }],
  [/^Pressure remains below the ([\d.]+)\s*Bar warning level(?:\s*with no re-excursion)?$/i, (m, c) => {
    const t = threshold(m, 'warning level');
    if (typeof t !== 'number') return t;
    const limit = t;
    const samples = [c.state, ...(c.history ?? [])];
    const peak = Math.max(...samples.map((s) => s.propulsion.tankPressureBar));
    return peak < limit
      ? { status: 'pass', observed: `peak ${num(peak)} bar` }
      : { status: 'fail', observed: `peak ${num(peak)} bar`, detail: `reached or exceeded ${limit} bar` };
  }],
  [/^No delta-V attitude perturbation$/i, (_m, c) => {
    const r = maxAbs(c.state.attitude?.ratesDegS);
    if (!Number.isFinite(r)) {
      return { status: 'unevaluable', reason: 'spacecraft attitude rates missing or non-finite' };
    }
    return r < ATTITUDE_PERTURBATION_RATE_DEG_S
      ? { status: 'pass', observed: `max |rate| ${num(r)} deg/s` }
      : { status: 'fail', observed: `max |rate| ${num(r)} deg/s`, detail: 'attitude was perturbed' };
  }],
  [/^Propellant loss < ([\d.]+)\s*kg$/i, (m, c) => {
    if (c.initialPropellantKg === undefined) {
      return { status: 'unevaluable', reason: 'no initial propellant mass recorded' };
    }
    const t = threshold(m, 'loss limit');
    if (typeof t !== 'number') return t;
    const loss = c.initialPropellantKg - c.state.propulsion.propellantMassKg;
    return loss < t
      ? { status: 'pass', observed: `loss ${num(loss)} kg` }
      : { status: 'fail', observed: `loss ${num(loss)} kg`, detail: `not under ${m[1]} kg` };
  }],
];

/** Evaluate one plain-language criterion. Never throws. */
export function evaluateCriterion(text: string, ctx: CriterionContext): CriterionVerdict {
  const normalized = text.trim();
  for (const [pattern, rule] of CRITERION_RULES) {
    const m = pattern.exec(normalized);
    if (m) {
      try {
        return rule(m, ctx);
      } catch (err) {
        return {
          status: 'unevaluable',
          reason: `predicate threw: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }
  }
  return {
    status: 'unevaluable',
    reason: `no predicate for this wording: "${normalized}"`,
  };
}

export interface CriterionResult {
  criterion: string;
  verdict: CriterionVerdict;
}

export interface ScenarioCriteriaResult {
  results: CriterionResult[];
  /** True only when EVERY criterion passed. `unevaluable` is NOT a pass. */
  allPassed: boolean;
  passedCount: number;
  failedCount: number;
  /** Criteria that could not be evaluated at all — surfaced, never hidden. */
  unevaluableCount: number;
}

export function evaluateScenario(
  criteria: ReadonlyArray<string>,
  ctx: CriterionContext,
): ScenarioCriteriaResult {
  const results = criteria.map((criterion) => ({
    criterion,
    verdict: evaluateCriterion(criterion, ctx),
  }));
  const passedCount = results.filter((r) => r.verdict.status === 'pass').length;
  const failedCount = results.filter((r) => r.verdict.status === 'fail').length;
  const unevaluableCount = results.filter((r) => r.verdict.status === 'unevaluable').length;
  return {
    results,
    allPassed: results.length > 0 && passedCount === results.length,
    passedCount,
    failedCount,
    unevaluableCount,
  };
}

/** True when `text` matches a rule (i.e. it is machine-checkable today). */
export function isCriterionEvaluable(text: string): boolean {
  const normalized = text.trim();
  return CRITERION_RULES.some(([pattern]) => pattern.test(normalized));
}
