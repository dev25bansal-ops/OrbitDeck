/**
 * S7 (W56): the uplink-surface audit.
 *
 * Wave 55 recorded "S7: build the missing scenario command-reference validator".
 * THAT RECORD IS WRONG and this file is half the correction. The validator exists
 * at `src/shared/scenarioSchema.ts:126` and is wired at line 258 — see
 * `scenarioSchemaDepth.test.ts:165,171`, which already asserts a failing message
 * naming the offending command.
 *
 * What was genuinely missing is the audit below: a command can be perfectly VALID
 * as a `command_snippet` (so the schema validator is right to pass it) and still
 * be impossible to send, because no uplink surface enumerates it. That dead end
 * is invisible to a schema check by construction.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import {
  FLIGHT_COMMANDS,
  ENGINE_ONLY_COMMANDS,
  TRAINEE_ALLOWED_COMMANDS,
} from '../../shared/commandVocabulary.js';
import {
  UPLINK_SURFACE_GAPS,
  auditCommandUplinkSurface,
  hasUplinkSurface,
  parseCommandReference,
} from '../../shared/commandVocabularyValidation.js';
import {
  validateScenarioDocument,
  parseScenarioCommandReference,
} from '../../shared/scenarioSchema.js';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/** Every shipped pack directory: the canonical src/scenarios set and the library. */
const PACK_DIRS = [
  join(REPO_ROOT, 'src', 'scenarios'),
  join(REPO_ROOT, 'src', 'web', 'src', 'scenarios', 'library'),
];

interface PackShape {
  scenario_id?: string;
  code?: string;
  steps?: Array<{ command_snippet?: string }>;
  fdir_checklist?: Array<{ command_snippet?: string }>;
}

function loadPacks(): Array<{ file: string; doc: PackShape }> {
  const out: Array<{ file: string; doc: PackShape }> = [];
  for (const dir of PACK_DIRS) {
    let entries: string[] = [];
    try {
      entries = readdirSync(dir).filter((f) => f.endsWith('.yaml'));
    } catch {
      continue; // a pack set that does not exist in this checkout is not a failure
    }
    for (const f of entries) {
      const file = join(dir, f);
      let doc: PackShape;
      try {
        doc = parseYaml(readFileSync(file, 'utf8')) as PackShape;
      } catch {
        continue;
      }
      out.push({ file, doc });
    }
  }
  return out;
}

const packs = loadPacks();

function snippetsOf(doc: PackShape): string[] {
  return [...(doc.steps ?? []), ...(doc.fdir_checklist ?? [])]
    .map((s) => s?.command_snippet)
    .filter((s): s is string => typeof s === 'string' && s.trim() !== '');
}

const allSnippets = packs.flatMap((p) =>
  snippetsOf(p.doc).map((snippet) => ({ file: p.file, snippet })),
);

describe('S7: the audit parsed real scenario packs (guards an empty fixture)', () => {
  it('found packs', () => {
    expect(packs.length).toBeGreaterThan(0);
  });

  it('found command_snippets', () => {
    expect(allSnippets.length).toBeGreaterThan(0);
  });
});

describe('S7: every shipped command_snippet is in the vocabulary (fail closed)', () => {
  it('names the offending command when one is unknown', () => {
    const bad = allSnippets
      .map((s) => parseCommandReference(s.snippet))
      .filter((r) => r.commandName === null);
    expect(bad.map((b) => b.snippet)).toEqual([]);
  });

  it('every parsed snippet names a command the vocabulary accepts', () => {
    const known = new Set<string>([...FLIGHT_COMMANDS, ...ENGINE_ONLY_COMMANDS]);
    const unknown = allSnippets
      .map((s) => parseCommandReference(s.snippet).commandName)
      .filter((n): n is string => n !== null)
      .filter((n) => !known.has(n));
    expect(unknown).toEqual([]);
  });

  it('the schema validator rejects an invented command and NAMES it', () => {
    // Proves the pre-existing validator is live and fail-closed, not vestigial.
    const doc = parseYaml(readFileSync(join(PACK_DIRS[1], '01_ADCS-RW-001.yaml'), 'utf8'));
    const mutated = JSON.parse(JSON.stringify(doc)) as Record<string, unknown>;
    (mutated['steps'] as Array<Record<string, unknown>>)[0]['command_snippet'] = 'EPS_MAKE_COFFEE';
    const errors = validateScenarioDocument(mutated);
    expect(errors.some((e) => e.includes('unknown command "EPS_MAKE_COFFEE"'))).toBe(true);
  });

  it('parses argument-carrying references (the shared grammar is single-sourced)', () => {
    expect(parseScenarioCommandReference('EPS_ISOLATE_BATTERY_CELL(cellId=2)'))
      .toBe('EPS_ISOLATE_BATTERY_CELL');
    expect(parseCommandReference('EPS_ISOLATE_BATTERY_CELL(cellId=2)').commandName)
      .toBe('EPS_ISOLATE_BATTERY_CELL');
    expect(parseScenarioCommandReference('not a command')).toBeNull();
  });
});

describe('S7: the EPS_ENABLE_EMERGENCY_SHEDDING dead end is closed', () => {
  it('is now a flight command with an uplink surface', () => {
    expect(FLIGHT_COMMANDS).toContain('EPS_ENABLE_EMERGENCY_SHEDDING');
    expect(hasUplinkSurface('EPS_ENABLE_EMERGENCY_SHEDDING')).toBe(true);
    expect(ENGINE_ONLY_COMMANDS).not.toContain('EPS_ENABLE_EMERGENCY_SHEDDING');
  });

  it('is NOT granted to trainees (uplink surface != trainee authority)', () => {
    expect(TRAINEE_ALLOWED_COMMANDS).not.toContain('EPS_ENABLE_EMERGENCY_SHEDDING');
  });

  it('NO shipped pack cites a command with no uplink surface', () => {
    // The actual regression guard. EPS-BAT-002 cited this command before the
    // promotion; if a future pack cites another engine-only command, this fails.
    const audit = auditCommandUplinkSurface(
      packs.map((p) => ({
        scenarioId: String(p.doc.scenario_id ?? p.file),
        commandSnippets: snippetsOf(p.doc),
      })),
    );
    expect(audit.entries).toEqual([]);
    expect(audit.ok).toBe(true);
  });

  it('the audit WOULD have caught the pre-fix state (proves it is not vacuous)', () => {
    // A synthetic pack citing an engine-only command must be reported. Without this
    // the test above could pass simply because the audit never inspects anything.
    const audit = auditCommandUplinkSurface([
      { scenarioId: 'eps-bat-002', commandSnippets: ['EPS_ENABLE_EMERGENCY_SHEDDING'] },
      { scenarioId: 'synthetic', commandSnippets: ['EPS_RESTORE_PAYLOAD_POWER'] },
    ]);
    expect(audit.ok).toBe(false);
    expect(audit.entries.map((e) => e.command)).toEqual(['EPS_RESTORE_PAYLOAD_POWER']);
    expect(audit.entries[0].citedByScenarios).toEqual(['synthetic']);
  });

  it('UPLINK_SURFACE_GAPS covers every engine-only command, with no overlap', () => {
    // If a command is promoted, this fails until the gap list is narrowed too —
    // so the two lists cannot drift apart silently.
    expect([...UPLINK_SURFACE_GAPS].sort()).toEqual([...ENGINE_ONLY_COMMANDS].sort());
    for (const cmd of FLIGHT_COMMANDS) {
      expect(UPLINK_SURFACE_GAPS, `${cmd} is both a flight command and a gap`).not.toContain(cmd);
    }
  });
});