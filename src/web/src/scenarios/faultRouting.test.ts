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
import { SUPPORTED_FAULT_PARAMETERS } from './faultRouting';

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
    expect(allKeys).toHaveLength(23);
  });

  it('is exactly ten live keys, pinned by name', () => {
    expect(readKeys().sort()).toEqual([
      'bus_voltage_floor_v',
      'drop_rate_db_per_sec',
      'friction_rate_per_sec',
      'link_down_to_db',
      'pressure_ramp_rate_bar_per_sec',
      'rail_drop_rate_v_per_sec',
      'sensor_temp_drop_c_per_sec',
      'sensor_temp_floor_c',
      'terminal_pressure_bar',
      'tracked_stars_drop_to',
    ]);
  });

  it('reads no whitelisted key at all for BATTERY_CELL2_THERMAL_RUNAWAY', () => {
    for (const key of SUPPORTED_FAULT_PARAMETERS.BATTERY_CELL2_THERMAL_RUNAWAY) {
      expect(engineReadLines(key), `${key} must not be read by the twin`).toEqual([]);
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
