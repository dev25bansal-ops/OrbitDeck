/**
 * WAVE-1 shared-contract guards (10-agent team, src/shared folder).
 *
 * These pin the invariants the Wave 1 audit found were load-bearing but
 * previously only enforced by convention or not at all:
 *   - FED-1: aggregateRound must reject a ragged weightDelta instead of
 *     producing NaN means that flow into a SIGNED round receipt.
  *   - FOD-1: the battery-cell warning gate is a frozen constant AND the
  *     engine reads it through the shared predicate rather than its own
  *     literal. Both halves are asserted below; the engine half is a
  *     source-text guard because physicsEngine.ts cannot be imported from
  *     the server's node test environment.
 *   - The vocabulary algebra, which the audit confirmed is enforced by the type
 *     system but was never asserted at runtime.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import { describe, expect, it } from 'vitest';
import {
  aggregateRound,
  l2ClipUnit,
  type RoundContribution,
} from '../../shared/federatedRounds.js';
import {
  FLIGHT_COMMANDS,
  ENGINE_ONLY_COMMANDS,
  ACCEPTED_SCENARIO_COMMANDS,
  TRAINEE_ALLOWED_COMMANDS,
  VOICE_COMMAND_PHRASES,
} from '../../shared/commandVocabulary.js';
import {
  SUPPORTED_FAULT_TYPES,
  DEFAULT_FALLBACK_FAULT,
  normalizeFaultType,
} from '../../shared/faultNames.js';
import { FOD_THRESHOLDS, isFodBatteryWarning } from '../../shared/fodThresholds.js';

/**
 * FOD-1, engine half: read `physicsEngine.ts` as TEXT, not as a module.
 *
 * Importing the engine from this file is not possible - src/server/vitest.config.ts
 * declares no `@shared` alias, and physicsEngine.ts pulls in `audioManager`
 * (window / AudioContext) and `liveTelemetryService` (browser singletons), so it
 * cannot be evaluated under `environment: 'node'`. Reading the gate out of the
 * source pins exactly the regression the audit found: a bare `> 35` literal that
 * no shared constant could ever change.
 */
const ENGINE_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../web/src/sim/physicsEngine.ts',
);

/**
 * The `if` / `else if` block that raises `alarmId`, with braces balanced, so the
 * guard below inspects the battery-warning gate rather than the whole file
 * (physicsEngine.ts legitimately contains 35 elsewhere: the payload
 * maxTempLimitC, the RW-2 friction model, the health penalty).
 *
 * The anchor is the nearest `triggerAlarmIfNotExists('<alarmId>'` CALL, not the
 * first line merely mentioning the id (fault-arm declaration lists such as
 * BATTERY_CELL2_THERMAL_RUNAWAY: ['bat_cell2_warn', ...] also mention it). The
 * backward walk stops at the first line that OPENS a conditional — an `else if`
 * whose continuation line ends in `{`, or an `if` line ending in `{`. A bare
 * `else` line opening onto its own nested `if` must not stop the walk for
 * that nested `if`'s call (the walk steps over non-conditional lines and
 * anchors on the nested `if`), so both shapes are handled by construction.
 */
const gateBlock = (source: string, alarmId: string): string => {
  const lines = source.split(/\r?\n/);
  const anchor = lines.findIndex(
    (l) => l.includes(`triggerAlarmIfNotExists('${alarmId}'`) || l.includes(`triggerAlarmIfNotExists("${alarmId}"`),
  );
  if (anchor < 0) throw new Error(`physicsEngine.ts: no line raises ${alarmId}`);
  let start = anchor;
  while (start > 0 && !/^\s*\}?\s*(else\s+)?if\s*\(/.test(lines[start]!)) start--;
  // Brace-balance from the line AFTER the condition: the condition line opens
  // with the `}` of the preceding branch, so counting from it cancels to zero
  // on line one and captures a single line instead of the whole gate.
  if (!/\{\s*$/.test(lines[start]!)) return lines[start]!;
  let depth = 1;
  let end = start;
  for (let i = start + 1; i < lines.length; i++) {
    for (const ch of lines[i]!) {
      if (ch === '{') depth++;
      else if (ch === '}') depth--;
    }
    end = i;
    if (depth === 0) break;
  }
  return lines.slice(start, end + 1).join('\n');
};

const ENGINE_SOURCE = fs.readFileSync(ENGINE_PATH, 'utf8');
const BATTERY_WARNING_GATE = gateBlock(ENGINE_SOURCE, 'bat_cell2_warn');


/**
 * Fixtures clip through the SAME helper the production client uses.
 *
 * `aggregateRound` enforces the unit-norm bound its own docstring documents
 * ("L2-clipped to unit norm"), so an unclipped fixture is not a hostile
 * contribution — it is an invalid one. Clipping at the fixture layer keeps the
 * "well-formed round" case genuinely well-formed, and the ragged-width cases
 * below still exercise the width guard because that check runs first and is
 * independent of magnitude.
 */
const contribution = (operatorId: string, samples: number, w: number[]): RoundContribution => ({
  operatorId,
  samples,
  subsystem: 'adcs',
  weightDelta: l2ClipUnit(w),
  receivedAt: 0,
});

describe('FED-1: aggregateRound rejects a ragged weightDelta', () => {
  it('throws instead of emitting NaN means for a short contribution', () => {
    // Before the guard, `width` came from list[0] and the shorter array made
    // `sums[i] += undefined` → NaN, which propagated into roundResultCanonical
    // and the signed receipt digest.
    expect(() =>
      aggregateRound([
        contribution('A', 10, [0.1, 0.2, 0.3, 0.4, 0.5, 0.6]),
        contribution('B', 10, [0.1, 0.2]),
      ]),
    ).toThrow(/width mismatch/i);
  });

  it('throws for a LONG contribution too', () => {
    expect(() =>
      aggregateRound([
        contribution('A', 10, [0.1, 0.2]),
        contribution('B', 10, [0.1, 0.2, 0.3, 0.4]),
      ]),
    ).toThrow(/width mismatch/i);
  });

  it('emits finite means for a well-formed round', () => {
    const result = aggregateRound([
      contribution('A', 10, [0.1, 0.2, 0.3, 0.4, 0.5, 0.6]),
      contribution('B', 20, [0.2, 0.3, 0.4, 0.5, 0.6, 0.7]),
    ]);
    const means = result.federatedMeans.adcs!;
    expect(means).toHaveLength(6);
    expect(means.every(Number.isFinite)).toBe(true);
  });

  it('the median influence cap uses the mean of both middle elements (even count)', () => {
    // The audit REFUTED the "order-biased upper median" claim — medianSorted
    // already averaged the two middle values. Pin it so it cannot regress.
    const result = aggregateRound([
      contribution('A', 10, [1, 0, 0, 0, 0, 0]),
      contribution('B', 20, [0, 1, 0, 0, 0, 0]),
      contribution('C', 100, [0, 0, 1, 0, 0, 0]),
      contribution('D', 20, [0, 0, 0, 1, 0, 0]),
    ]);
    // samples sorted [10,20,20,100] → median (20+20)/2 = 20 → cap 80.
    // Total capped weight = 10+20+20+80 = 130; the C axis carries 80.
    expect(result.federatedMeans.adcs![2]).toBeCloseTo(80 / 130, 9);
  });
});

describe('FOD-1: the battery warning gate is a frozen shared constant', () => {
  it('is exactly the 35 °C the engine used to hardcode', () => {
    expect(FOD_THRESHOLDS.eps.batteryCell.warningTempC).toBe(35);
  });

  it('uses a strict > comparison, matching the sibling predicates', () => {
    expect(isFodBatteryWarning(35)).toBe(false);
    expect(isFodBatteryWarning(35.01)).toBe(true);
  });

  it('is ordered below the emergency gate', () => {
    expect(FOD_THRESHOLDS.eps.batteryCell.warningTempC)
      .toBeLessThan(FOD_THRESHOLDS.eps.batteryCell.emergencyTempC);
  });

  // -- the 'not a literal in the engine' half ------------------------------
  // Every assertion above reads FOD_THRESHOLDS, so all three stay GREEN if the
  // engine drifts back to its own hardcoded 35. These three pin that half.

  it('the engine raises bat_cell2_warn through the shared predicate', () => {
    expect(BATTERY_WARNING_GATE).toMatch(/isFodBatteryWarning\s*\(/);
  });

  it('the engine compares no literal temperature in that gate', () => {
    // A reverted gate - `cell2.temperatureC > 35` - trips both of these; the
    // constant-driven gate trips neither.
    expect(BATTERY_WARNING_GATE).not.toMatch(/temperatureC\s*(?:>|>=|<|<=)\s*[\d.]/);
    expect(BATTERY_WARNING_GATE).not.toMatch(/\b35\b/);
  });

  it('the engine imports the predicate from the shared FOD module', () => {
    expect(ENGINE_SOURCE).toMatch(
      /import\s*\{[^}]*\bisFodBatteryWarning\b[^}]*\}\s*from\s*['"]@shared\/fodThresholds['"]/,
    );
  });
});

describe('shared vocabulary algebra (was type-enforced but never asserted)', () => {
  it('ACCEPTED_SCENARIO_COMMANDS is exactly FLIGHT_COMMANDS ∪ ENGINE_ONLY_COMMANDS', () => {
    const union = [...new Set([...FLIGHT_COMMANDS, ...ENGINE_ONLY_COMMANDS])].sort();
    expect([...ACCEPTED_SCENARIO_COMMANDS].sort()).toEqual(union);
    // G2: 12 -> 13 as COMMS_REACQUIRE_SIGNAL joined FLIGHT_COMMANDS (the
    // COMMS_LINK_LOSS recovery command). The union assertion above is the real
    // contract; this count is the accidental-change tripwire.
    // G2: 13 -> 14 as EPS_RESTORE_BUS_SEGMENT joined FLIGHT_COMMANDS.
    // G2: 14 -> 15 as EPS_CYCLE_SENSOR_RAIL joined FLIGHT_COMMANDS.
    expect(ACCEPTED_SCENARIO_COMMANDS).toHaveLength(15);
  });

  it('FLIGHT_COMMANDS and ENGINE_ONLY_COMMANDS are disjoint', () => {
    const engine = new Set<string>(ENGINE_ONLY_COMMANDS);
    expect(FLIGHT_COMMANDS.filter((c) => engine.has(c))).toEqual([]);
  });

  it('TRAINEE_ALLOWED_COMMANDS is a subset of FLIGHT_COMMANDS', () => {
    for (const c of TRAINEE_ALLOWED_COMMANDS) expect(FLIGHT_COMMANDS).toContain(c);
  });

  it('every FLIGHT_COMMAND has a spoken phrase', () => {
    for (const c of FLIGHT_COMMANDS) {
      expect(VOICE_COMMAND_PHRASES[c]?.length ?? 0).toBeGreaterThan(0);
    }
  });

  it('DEFAULT_FALLBACK_FAULT is a member of SUPPORTED_FAULT_TYPES', () => {
    expect(SUPPORTED_FAULT_TYPES).toContain(DEFAULT_FALLBACK_FAULT);
  });
});

describe('fault alias resolution (audit confirmed robust; pinned against regression)', () => {
  it('maps the physical names the shipped library YAMLs use to their twin fault', () => {
    // The four library scenarios declare these lowercase physical names. The
    // alias table resolves each to the SupportedFaultType the twin injects.
    expect(normalizeFaultType('friction_ramp')).toBe('RW2_BEARING_DEGRADATION');
    expect(normalizeFaultType('exothermic_thermal_runaway')).toBe('BATTERY_CELL2_THERMAL_RUNAWAY');
    expect(normalizeFaultType('seu_radiation_bit_flip')).toBe('STAR_TRACKER_LOCK_LOSS');
    expect(normalizeFaultType('thermal_overpressure_ramp')).toBe('PROPULSION_OVERPRESSURE');
  });

  it('a mixed-case hand-edit still resolves (toUpperCase, not an exact table hit)', () => {
    expect(normalizeFaultType('Friction_Ramp')).toBe('RW2_BEARING_DEGRADATION');
  });

  it('the canonical twin strings pass through unchanged', () => {
    for (const f of SUPPORTED_FAULT_TYPES) {
      expect(normalizeFaultType(f)).toBe(f);
    }
  });

  it('an unknown alias returns null rather than guessing a default', () => {
    expect(normalizeFaultType('not_a_real_fault')).toBeNull();
    // Agent 10 found these advertised in a reference YAML comment but absent
    // from the alias table — they must NOT resolve.
    expect(normalizeFaultType('stochastic_weibull')).toBeNull();
    expect(normalizeFaultType('sensor_noise')).toBeNull();
  });
});
