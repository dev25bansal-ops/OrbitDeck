/**
 * Web ↔ Unity data-model field-name PARITY guard (cross-language).
 *
 * The Unity C# model (unity-srd-viewer/Assets/Scripts/OrbitDeck/OrbitDeckState.cs)
 * is a PARTIAL JsonUtility mirror of the web `SatelliteState`
 * (src/web/src/types/satellite.ts) + the `MirrorStatePayload` envelope
 * (src/shared/roomEvents.ts). JsonUtility matches C# field names to JSON keys
 * EXACTLY and, for any C# field whose name does not exist in the JSON, silently
 * leaves it at its default (0 / null / empty) with NO error.
 *
 * That is the exact silent-drift shape this repo has hit repeatedly (the W104
 * node list in 5 copies, the F1 falsy-vs-absent fix, the TLE registry). The
 * existing `OrbitDeckStateDataModelTests.cs` (Unity side) deserializes a
 * hand-written JSON literal, which catches a *type* mismatch but NOT a C# field
 * whose name drifted from the TS source of truth.
 *
 * THIS test closes that gap in the direction that matters:
 *
 *   **every C# field name must exist in the corresponding TS interface.**
 *
 * The reverse (TS has fields C# omits) is CORRECT and expected — the C# model
 * is deliberately lean (the file header documents this), so we do NOT assert
 * the reverse. A C# field name that is a typo (e.g. `speedRmp`) is not present
 * anywhere in the TS types and would fail here, naming the class and field.
 *
 * Anti-vacuity (same discipline as the W104 + tuning parity tests): a parser
 * that extracts ZERO fields from either side would make the subset check
 * vacuously pass. We assert a minimum field count per class/interface, so a
 * broken regex fails loudly instead of green.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const CS_MODEL = resolve(
  process.cwd(),
  '../../unity-srd-viewer/Assets/Scripts/OrbitDeck/OrbitDeckState.cs',
);
const TS_TYPES = resolve(process.cwd(), 'src/types/satellite.ts');
const TS_MIRROR = resolve(process.cwd(), '../../src/shared/roomEvents.ts');

const csSrc = readFileSync(CS_MODEL, 'utf8');
const tsTypesSrc = readFileSync(TS_TYPES, 'utf8');
const tsMirrorSrc = readFileSync(TS_MIRROR, 'utf8');

/* ==================================================================== */
/* TS interface / inline-object field extraction                          */
/* ==================================================================== */

/** Return the substring of `text` inside the first `{...}` at/after `startIdx`. */
function extractBalancedBlock(text: string, startIdx: number): string {
  expect(text[startIdx], 'expected an opening brace at the located index').toBe('{');
  let depth = 0;
  for (let i = startIdx; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') {
      depth--;
      if (depth === 0) return text.slice(startIdx + 1, i);
    }
  }
  throw new Error('unbalanced braces — interface block never closed');
}

/** All declared field names inside a TS interface block (any depth). */
function fieldNamesInBlock(block: string): Set<string> {
  const names = new Set<string>();
  // A field declaration line looks like `  name: Type;` or `  name?: Type;`
  // (the field name is the first identifier before the colon). Nested type
  // annotations in these flat interfaces do not introduce bare `name:` lines
  // at the start of a line, so this is safe.
  const re = /^\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*[?]?:/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(block)) !== null) names.add(m[1]);
  return names;
}

/** Field names declared directly in a named TS interface. */
function tsInterfaceFields(src: string, ifaceName: string): Set<string> {
  const marker = new RegExp(`(export\\s+)?interface\\s+${ifaceName}\\s*\\{`);
  const loc = marker.exec(src);
  expect(loc, `interface ${ifaceName} not found in the TS types`).toBeTruthy();
  const braceIdx = src.indexOf('{', loc!.index);
  return fieldNamesInBlock(extractBalancedBlock(src, braceIdx));
}

/**
 * Field names declared inside the inline object `container[fieldName] { ... }`
 * of a named interface (e.g. the `battery: { ... }` block on SatelliteState).
 */
function tsInlineObjectFields(src: string, containerIface: string, fieldName: string): Set<string> {
  const container = tsInterfaceFields(src, containerIface); // sanity: container exists
  void container;
  const marker = new RegExp(`${fieldName}\\s*:\\s*\\{`);
  const loc = marker.exec(src);
  expect(loc, `inline object "${fieldName}" not found in the TS types`).toBeTruthy();
  const braceIdx = src.indexOf('{', loc!.index);
  return fieldNamesInBlock(extractBalancedBlock(src, braceIdx));
}

/* ==================================================================== */
/* C# class field extraction                                              */
/* ==================================================================== */

/** Field names declared as `public <type> <name>;` in a C# class block. */
function csClassFields(block: string): Set<string> {
  const names = new Set<string>();
  // `public <type> <name>;` / `public <type> <name>[];` / `public <type>[] <name>;`
  // The field name is the identifier immediately before the (optional) array
  // brackets and the semicolon. Methods (which end in `(...)` / `{`) are
  // excluded because the line must terminate with `;`.
  const re = /^\s*public\s+(?:[\w<>\[\], ]+?)\s+([a-zA-Z_]\w*)\s*(?:\[[^\]]*\])?\s*;/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(block)) !== null) names.add(m[1]);
  return names;
}

/** Field names declared in a named C# `[Serializable] class`. */
function csClassFieldSet(src: string, className: string): Set<string> {
  const marker = new RegExp(`class\\s+${className}\\s*\\{`);
  const loc = marker.exec(src);
  expect(loc, `C# class ${className} not found in the data model`).toBeTruthy();
  const braceIdx = src.indexOf('{', loc!.index);
  return csClassFields(extractBalancedBlock(src, braceIdx));
}

/* ==================================================================== */
/* The mapping: each C# class -> its authoritative TS field set          */
/* ==================================================================== */

const MAPPINGS: ReadonlyArray<{
  cs: string;
  ts: Set<string>;
  csMinFields: number;
  tsMinFields: number;
}> = [
  { cs: 'RdwState',        ts: tsInterfaceFields(tsTypesSrc, 'SatelliteState'),       csMinFields: 10, tsMinFields: 15 },
  { cs: 'RdwWheel',        ts: tsInterfaceFields(tsTypesSrc, 'ReactionWheelState'),   csMinFields: 8,  tsMinFields: 8 },
  { cs: 'RdwStarTracker',  ts: tsInterfaceFields(tsTypesSrc, 'StarTrackerState'),     csMinFields: 5,  tsMinFields: 5 },
  { cs: 'RdwThermalNode',  ts: tsInterfaceFields(tsTypesSrc, 'ThermalNodeState'),     csMinFields: 5,  tsMinFields: 5 },
  { cs: 'RdwPropulsion',   ts: tsInterfaceFields(tsTypesSrc, 'PropulsionState'),      csMinFields: 5,  tsMinFields: 5 },
  { cs: 'RdwSolarArray',   ts: tsInterfaceFields(tsTypesSrc, 'SolarArrayState'),      csMinFields: 5,  tsMinFields: 5 },
  { cs: 'RdwMagnetorquer', ts: tsInterfaceFields(tsTypesSrc, 'MagnetorquerState'),    csMinFields: 3,  tsMinFields: 3 },
  { cs: 'RdwAlarm',        ts: tsInterfaceFields(tsTypesSrc, 'AlarmItem'),            csMinFields: 7,  tsMinFields: 7 },
  { cs: 'RdwSpaceWeather', ts: tsInterfaceFields(tsTypesSrc, 'SpaceWeatherState'),    csMinFields: 6,  tsMinFields: 6 },
  // Inline objects on SatelliteState (battery / rf / attitude)
  { cs: 'RdwBattery',      ts: tsInlineObjectFields(tsTypesSrc, 'SatelliteState', 'battery'),   csMinFields: 5, tsMinFields: 5 },
  { cs: 'RdwRf',           ts: tsInlineObjectFields(tsTypesSrc, 'SatelliteState', 'rf'),        csMinFields: 3, tsMinFields: 5 },
  { cs: 'RdwAttitude',     ts: tsInlineObjectFields(tsTypesSrc, 'SatelliteState', 'attitude'),  csMinFields: 4, tsMinFields: 5 },
  // The mirror_state envelope (lives in roomEvents.ts)
  { cs: 'RdwMirrorState',  ts: tsInterfaceFields(tsMirrorSrc, 'MirrorStatePayload'),            csMinFields: 4, tsMinFields: 4 },
];

describe('Web ↔ Unity data-model field-name parity', () => {
  it('the parsers are not vacuous (anti-vacuity: minimum fields extracted per side)', () => {
    for (const m of MAPPINGS) {
      const csFields = csClassFieldSet(csSrc, m.cs);
      expect(
        m.ts.size >= m.tsMinFields,
        `TS side for ${m.cs}: parsed only ${m.ts.size} fields (expected >= ${m.tsMinFields}) — ` +
          `the TS parser likely broke (green would be vacuous).`,
      ).toBe(true);
      expect(
        csFields.size >= m.csMinFields,
        `C# side for ${m.cs}: parsed only ${csFields.size} fields (expected >= ${m.csMinFields}) — ` +
          `the C# parser likely broke (green would be vacuous).`,
      ).toBe(true);
    }
  });

  it('every C# field name exists in the corresponding TS interface (silent-drift guard)', () => {
    // The ONLY direction that matters: a C# field whose name is absent from the
    // TS types deserializes to a silent default (0/null) via JsonUtility. Name
    // the class and the offending field on failure.
    for (const m of MAPPINGS) {
      const csFields = csClassFieldSet(csSrc, m.cs);
      const orphans: string[] = [];
      for (const field of csFields) {
        if (!m.ts.has(field)) orphans.push(field);
      }
      expect(
        orphans,
        `${m.cs}: C# field(s) ${orphans.join(', ')} do NOT exist in the TS types — ` +
          `JsonUtility will silently leave them at their default (0/null). Either fix the C# ` +
          `field name to match the wire key, or remove it.`,
      ).toEqual([]);
    }
  });

  it('the mirror_state envelope fields are byte-for-byte the wire contract', () => {
    // RdwMirrorState is the outer envelope the socket layer parses. Its five
    // fields are the exact wire shape ({ state, alarms, missionTimeSeconds,
    // from, ts }) — pin them explicitly so a rename on either side is caught
    // even if a whole interface were accidentally re-parsed.
    const envelope = csClassFieldSet(csSrc, 'RdwMirrorState');
    for (const key of ['state', 'alarms', 'missionTimeSeconds', 'from', 'ts']) {
      expect(envelope.has(key), `mirror envelope field "${key}" missing from RdwMirrorState`).toBe(true);
    }
    const wire = tsInterfaceFields(tsMirrorSrc, 'MirrorStatePayload');
    for (const key of ['state', 'alarms', 'missionTimeSeconds', 'from', 'ts']) {
      expect(wire.has(key), `mirror envelope field "${key}" missing from MirrorStatePayload (TS)`).toBe(true);
    }
  });
});
