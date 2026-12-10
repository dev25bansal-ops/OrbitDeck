/**
 * NEW-FROUTE-1: the ENGINE CONSUMPTION comment above SUPPORTED_FAULT_PARAMETERS makes a
 * claim about ANOTHER file's source text ("the twin does / does not read this key").
 * The only honest way to pin that is to scrape physicsEngine.ts as text, which this repo
 * already does elsewhere (StripAnnotationLayer.test.tsx pins a mount contract by reading
 * `./StripChart.tsx?raw`). So that is what this file does.
 *
 * WHAT THIS PROVES: the comment and physicsEngine.ts cannot silently disagree. Add a
 * `fault.params.<key>` read to the twin, delete one, move one to a different line, or add
 * a key to SUPPORTED_FAULT_PARAMETERS without classifying it in the comment — and a test
 * here goes red. That is exactly the drift that made the old "KNOWN GAP" text false.
 *
 * WHAT IT DOES NOT PROVE — read this before trusting a green run:
 *   - It does NOT prove runtime consumption. A `fault.params.<key>` token in the source is
 *     not evidence that a real scenario reaches that branch, that the enclosing arm is
 *     entered, or that the value changes a telemetry number. Only ticking the twin in a
 *     physics test shows that, and that belongs to the sim folder, not here.
 *   - It proves nothing about the 13 keys on their own merits: "not found in the engine
 *     text" is treated as "not read", which is correct only while the twin has no generic
 *     parameter iteration. 'reads no key for the BATTERY arm' below is the assertion that
 *     keeps that assumption visible.
 *   - A key mentioned ONLY inside an engine comment is counted as unread here — the
 *     conservative direction, and the one that keeps the doc honest.
 *
 * Nothing here replaces or weakens the two existing specs: behaviour of this module is
 * pinned by tests/unit/faultRouting.test.ts, and the pack/table/loader triangle by
 * tests/unit/faultParameterContract.test.ts.
 */
import { describe, expect, it } from 'vitest';
import engineSrc from '../sim/physicsEngine.ts?raw';
import routingSrc from './faultRouting.ts?raw';
import {
  SUPPORTED_FAULT_PARAMETERS,
  INERT_FAULT_PARAMETERS,
  inertFaultParameterKeys,
  inertFaultParameterProblem,
  type SupportedFaultType,
} from './faultRouting';

const engineLines = engineSrc.split(/\r?\n/);
const routingLines = routingSrc.split(/\r?\n/);

/** Every whitelisted key as a [fault, key] pair, in table order. */
const allKeys: ReadonlyArray<readonly [string, string]> = Object.entries(
  SUPPORTED_FAULT_PARAMETERS,
).flatMap(([fault, keys]) => keys.map((key) => [fault, key] as const));

interface Citation {
  key: string;
  line: number;
}

/**
 * Line numbers where the twin reads `params.<key>` off an active fault. The leading
 * character class keeps it a real member access, still matches `fault.params.<key>`, and
 * rejects a bare comment mention.
 */
function engineReadLines(key: string): number[] {
  const pattern = new RegExp(`(?:^|[^A-Za-z0-9_$])params\\.${key}\\b`);
  const hits: number[] = [];
  engineLines.forEach((line, index) => {
    if (pattern.test(line)) hits.push(index + 1);
  });
  return hits;
}

/** The `key -> physicsEngine.ts:NNN` citations the comment makes, parsed from its source. */
function citationsFromComment(): Citation[] {
  const pattern = /^\s+\*\s+([a-z0-9_]+)\s+->\s+physicsEngine\.ts:(\d+)/gm;
  const out: Citation[] = [];
  for (const match of routingSrc.matchAll(pattern)) {
    out.push({ key: match[1], line: Number(match[2]) });
  }
  return out;
}

/** The claiming comment block, isolated so prose checks cannot wander into other docs. */
function consumptionComment(): string {
  const start = routingLines.findIndex((line) => line.includes('ENGINE CONSUMPTION'));
  expect(start, 'the ENGINE CONSUMPTION comment block must exist').toBeGreaterThan(-1);
  const end = routingLines.findIndex((line, index) => index > start && line.trim() === '*/');
  expect(end, 'the ENGINE CONSUMPTION comment block must close').toBeGreaterThan(start);
  return routingLines.slice(start, end).join('\n');
}

const readKeys = (): string[] =>
  allKeys.map(([, key]) => key).filter((key) => engineReadLines(key).length > 0);

describe('NEW-FROUTE-1: the measured partition, stated in code', () => {
  it('walks every whitelisted key (guards a silently empty table)', () => {
    expect(allKeys).toHaveLength(16);
  });

  it('is exactly sixteen live keys, pinned by name (G2 Slice C: zero inert remain)', () => {
    expect(readKeys().sort()).toEqual([
      'burst_threshold_bar',
      'bus_voltage_floor_v',
      'drop_rate_db_per_sec',
      'exothermic_heating_rate_c_per_sec',
      'friction_coeff_initial',
      'friction_coeff_terminal',
      'friction_rate_per_sec',
      'link_down_to_db',
      'pressure_ramp_rate_bar_per_sec',
      'rail_drop_rate_v_per_sec',
      'sensor_temp_drop_c_per_sec',
      'sensor_temp_floor_c',
      'terminal_pressure_bar',
      'terminal_temperature_c',
      'tracked_stars_drop_to',
      'voltage_decay_rate_v_per_sec',
    ]);
  });

  it('reads every whitelisted battery key (Slice B retired the zero-parameter exemption)', () => {
    for (const key of SUPPORTED_FAULT_PARAMETERS.BATTERY_CELL2_THERMAL_RUNAWAY) {
      expect(engineReadLines(key).length, `${key} must be read by the twin`).toBeGreaterThan(0);
    }
  });
});

describe('NEW-FROUTE-1: the comment must match the engine, key by key', () => {
  it('cites only keys that are actually whitelisted', () => {
    const table = new Set<string>(allKeys.map(([, key]) => key));
    for (const { key } of citationsFromComment()) {
      expect(table.has(key), `${key} is cited but is not in the table`).toBe(true);
    }
  });

  it('cites the current physicsEngine read line for every active key', () => {
    // The comment is evidence-bearing documentation, so it must cite the ACTUAL
    // source line. A simulator edit can move the read; this test catches stale
    // citations by parsing the comment and checking each line against the engine.
    const cited = citationsFromComment();
    expect(cited.length).toBeGreaterThan(0);
    for (const { key, line } of cited) {
      expect(engineReadLines(key), `${key} must be read at cited line :${line}`).toContain(line);
    }
  });

  it('cites every key the engine reads and no key it does not', () => {
    const citedKeys = new Set<string>(citationsFromComment().map(({ key }) => key));
    expect([...citedKeys].sort()).toEqual(readKeys().sort());
  });

  it('names every inert key somewhere in the block', () => {
    const block = consumptionComment();
    const cited = new Set<string>(citationsFromComment().map(({ key }) => key));
    for (const [, key] of allKeys) {
      if (cited.has(key)) continue;
      expect(block.includes(key), `${key} is inert and the comment must name it`).toBe(true);
    }
  });

  it('keeps its own N-of-M count honest', () => {
    const claim = consumptionComment().match(/(\d+) of the (\d+) keys below/);
    expect(claim, 'the block must state how many of how many keys are read').not.toBeNull();
    // Guarded for the compiler, not for the reader: the assertion above already fails the
    // test when `claim` is null, so this branch can never be skipped on a green run.
    if (claim) {
      expect(Number(claim[1])).toBe(readKeys().length);
      expect(Number(claim[2])).toBe(allKeys.length);
    }
  });
});

describe('NEW-FROUTE-1: the false claim must not come back', () => {
  it('never asserts the twin has no params argument', () => {
    expect(routingSrc).not.toMatch(/no params argument/i);
  });

  it('never claims not one key is read', () => {
    expect(routingSrc).not.toMatch(/no key below is actually read/i);
  });

  it('cites the line where injectFault is declared, wherever it has moved to', () => {
    const sigLine = engineLines.findIndex((line) => line.includes('public injectFault(')) + 1;
    expect(sigLine, 'injectFault must still be declared on the twin').toBeGreaterThan(0);
    const cited = new RegExp(`:${sigLine}(?![0-9])`);
    expect(cited.test(consumptionComment()), `the block must cite injectFault at :${sigLine}`).toBe(true);
  });

  it('is right that the twin takes params AND keeps them', () => {
    expect(engineSrc).toMatch(
      /public injectFault\(faultType: string, intensity: number = 1\.0, params: InjectParams = \{\}\)/,
    );
    // Taking an argument is not consuming it; the copy onto the active fault is what makes
    // the four cited reads possible, so the doc claim rests on this line too.
    expect(engineSrc).toMatch(/params:\s*\{\s*\.\.\.params\s*\}/);
  });
});

// A4 hardening wave: the 13 inert keys are now stated in code, not only in the
// ENGINE CONSUMPTION comment. INERT_FAULT_PARAMETERS is the machine-readable
// half of the partition the scraper tests above measure from engine text:
// live keys are DERIVED in-test as SUPPORTED minus INERT, and must agree with
// what the engine actually reads. Surfacing is read-only — compile and resolve
// outputs keep carrying the inert keys exactly as before (pinned in
// tests/unit/faultRouting.test.ts), so nothing here may change behaviour.
describe('A4: INERT_FAULT_PARAMETERS partition invariant', () => {
  const allInertKeys: ReadonlyArray<readonly [string, string]> = Object.entries(
    INERT_FAULT_PARAMETERS,
  ).flatMap(([fault, keys]) => keys.map((key) => [fault, key] as const));

  it('states exactly the 0 inert keys, by fault (G2 Slice C: none remain)', () => {
    expect(allInertKeys).toHaveLength(0);
    const byFault = (fault: SupportedFaultType): string[] =>
      [...INERT_FAULT_PARAMETERS[fault]].sort();
    // G2 Slice A: friction_coeff_initial/terminal wired live; the four
    // narrative-only RW-2 keys descoped from the allow-list entirely.
    expect(byFault('RW2_BEARING_DEGRADATION')).toEqual([]);
    // G2 Slice B: the three thermal-curve keys wired live;
    // internal_short_resistance_ohm descoped from the allow-list entirely.
    expect(byFault('BATTERY_CELL2_THERMAL_RUNAWAY')).toEqual([]);
    // G2 Slice C: tracked_stars_drop_to was already live; the two inert
    // star-tracker keys descoped. burst_threshold_bar wired as the
    // authored burst guard. Every fault's inert list is now empty.
    expect(byFault('STAR_TRACKER_LOCK_LOSS')).toEqual([]);
    expect(byFault('PROPULSION_OVERPRESSURE')).toEqual([]);
    expect(INERT_FAULT_PARAMETERS.COMMS_LINK_LOSS).toEqual([]);
    expect(INERT_FAULT_PARAMETERS.POWER_RAIL_FAILURE).toEqual([]);
    expect(INERT_FAULT_PARAMETERS.SENSOR_RAIL_DROPOUT).toEqual([]);
  });

  it('partitions every fault disjointly: SUPPORTED == live + inert', () => {
    expect(Object.keys(INERT_FAULT_PARAMETERS).sort()).toEqual(
      Object.keys(SUPPORTED_FAULT_PARAMETERS).sort(),
    );
    for (const fault of Object.keys(SUPPORTED_FAULT_PARAMETERS) as SupportedFaultType[]) {
      const supported = new Set<string>(SUPPORTED_FAULT_PARAMETERS[fault]);
      const inert = new Set<string>(INERT_FAULT_PARAMETERS[fault]);
      const live = [...supported].filter((key) => !inert.has(key));
      for (const key of inert) {
        expect(supported.has(key), `${fault}: inert key ${key} must be allow-listed`).toBe(true);
      }
      expect(new Set([...live, ...inert]).size, `${fault}: live and inert must be disjoint`).toBe(
        supported.size,
      );
      expect(live.length + inert.size, `${fault}: live + inert must cover SUPPORTED`).toBe(
        supported.size,
      );
    }
  });

  it('agrees with the engine text: SUPPORTED minus INERT is exactly what the twin reads', () => {
    const supportedSet = new Set<string>(allKeys.map(([, key]) => key));
    const inertSet = new Set<string>(allInertKeys.map(([, key]) => key));
    const derivedLive = [...supportedSet].filter((key) => !inertSet.has(key)).sort();
    expect(derivedLive).toEqual(readKeys().sort());
    expect(derivedLive).toHaveLength(16);
    expect(inertSet.size).toBe(0);
    expect(supportedSet.size).toBe(16);
  });
});

describe('A4: inertFaultParameterKeys (declared-key diagnostic)', () => {
  it('returns the declared inert keys, sorted, and ignores live keys', () => {
    // G2 Slice C: zero inert keys remain for ANY fault — a pack declaring
    // only allow-listed keys can never trigger the diagnostic now. The
    // descoped keys are unknown-key rejections in the loader instead.
    expect(
      inertFaultParameterKeys('STAR_TRACKER_LOCK_LOSS', {
        corrupted_pattern_matching: true,
        tracked_stars_drop_to: 1,
        quaternion_noise_sigma: 0.25,
      }),
    ).toEqual([]);
    expect(
      inertFaultParameterKeys('PROPULSION_OVERPRESSURE', { burst_threshold_bar: 26 }),
    ).toEqual([]);
    // Slice B claim: the battery thermal curve is never inert now.
    expect(
      inertFaultParameterKeys('BATTERY_CELL2_THERMAL_RUNAWAY', {
        exothermic_heating_rate_c_per_sec: 0.8,
        terminal_temperature_c: 88,
        voltage_decay_rate_v_per_sec: 0.03,
      }),
    ).toEqual([]);
    // RW-2 has no inert keys left: every declared key is live or unknown.
    expect(
      inertFaultParameterKeys('RW2_BEARING_DEGRADATION', {
        friction_rate_per_sec: 0.01,
        friction_coeff_initial: 0.011,
        friction_coeff_terminal: 0.085,
      }),
    ).toEqual([]);
  });

  it('returns [] when only live keys are declared', () => {
    expect(
      inertFaultParameterKeys('PROPULSION_OVERPRESSURE', {
        pressure_ramp_rate_bar_per_sec: 0.42,
        terminal_pressure_bar: 23.1,
      }),
    ).toEqual([]);
    expect(inertFaultParameterKeys('COMMS_LINK_LOSS', { drop_rate_db_per_sec: 1 })).toEqual([]);
  });

  it('returns [] for an unresolved fault and for null/undefined params', () => {
    expect(inertFaultParameterKeys('sensor_noise_injection', { burst_threshold_bar: 26 })).toEqual([]);
    expect(inertFaultParameterKeys(undefined, { burst_threshold_bar: 26 })).toEqual([]);
    expect(inertFaultParameterKeys('RW2_BEARING_DEGRADATION', null)).toEqual([]);
    expect(inertFaultParameterKeys('RW2_BEARING_DEGRADATION', undefined)).toEqual([]);
    expect(inertFaultParameterKeys('RW2_BEARING_DEGRADATION')).toEqual([]);
  });

  it('resolves aliases before classifying, like unknownFaultParameterKeys', () => {
    // burst_threshold_bar is LIVE since Slice C: the alias resolves and the
    // key classifies as consumed, so the diagnostic stays empty.
    expect(inertFaultParameterKeys('prop_tank_leak', { burst_threshold_bar: 26 })).toEqual([]);
  });
});

describe('A4: inertFaultParameterProblem (structured diagnostic)', () => {
  it('returns null for every fault now that zero inert keys remain (G2 Slice C)', () => {
    // The diagnostic machinery is retained (it names drift if a future arm
    // change strands a key), but with an empty INERT table it must never
    // fire on allow-listed declarations — pinned for all seven faults.
    const liveOnly: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
      ['STAR_TRACKER_LOCK_LOSS', { tracked_stars_drop_to: 1 }],
      ['PROPULSION_OVERPRESSURE', { burst_threshold_bar: 26, pressure_ramp_rate_bar_per_sec: 0.42 }],
      ['COMMS_LINK_LOSS', { drop_rate_db_per_sec: 1.5 }],
      ['POWER_RAIL_FAILURE', { bus_voltage_floor_v: 22 }],
      ['SENSOR_RAIL_DROPOUT', { sensor_temp_floor_c: -18 }],
    ];
    for (const [fault, params] of liveOnly) {
      expect(inertFaultParameterProblem(fault, params), `${fault} must never be inert`).toBeNull();
    }
    // The Slice B and Slice A claims, kept as regression pins:
    expect(
      inertFaultParameterProblem('BATTERY_CELL2_THERMAL_RUNAWAY', {
        exothermic_heating_rate_c_per_sec: 0.8,
        terminal_temperature_c: 88,
        voltage_decay_rate_v_per_sec: 0.03,
      }),
    ).toBeNull();
    expect(
      inertFaultParameterProblem('RW2_BEARING_DEGRADATION', {
        friction_coeff_terminal: 0.085,
        friction_rate_per_sec: 0.01,
        friction_coeff_initial: 0.011,
      }),
    ).toBeNull();
  });

  it('returns null when no inert keys are declared', () => {
    expect(
      inertFaultParameterProblem('PROPULSION_OVERPRESSURE', { terminal_pressure_bar: 23.1 }),
    ).toBeNull();
    expect(inertFaultParameterProblem('COMMS_LINK_LOSS', { link_down_to_db: -90 })).toBeNull();
    expect(inertFaultParameterProblem('sensor_noise_injection', { burst_threshold_bar: 26 })).toBeNull();
    expect(inertFaultParameterProblem('RW2_BEARING_DEGRADATION', null)).toBeNull();
    expect(inertFaultParameterProblem('RW2_BEARING_DEGRADATION', undefined)).toBeNull();
  });
});
