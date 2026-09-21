/**
 * D-28: every shipped src/scenarios/** flight-data template must pass the
 * shared validator AND compile (the breakage used to be invisible because
 * nothing loaded them). Walks the repo scenarios dir with node:fs — this file
 * deliberately lives under tests/unit (outside the app tsconfig project), the
 * house location for fs-touching suites.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { parse } from 'yaml';
import { validateScenarioAgainstSchema, compileScenario } from '../../src/scenarios/loader';

describe('D-28: shipped src/scenarios/** flight-data templates pass the validator', () => {
  // Suites always run from the package root (src/web); anchor repo paths on
  // the process CWD rather than import.meta.url (non-file URL under vitest).
  const scenariosRoot = resolve(process.cwd(), '../../src/scenarios');

  function collectYamlFiles(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) out.push(...collectYamlFiles(full));
      else if (entry.endsWith('.yaml')) out.push(full);
    }
    return out.sort();
  }

  const yamlFiles = collectYamlFiles(scenariosRoot);

  it('includes the four shipped templates', () => {
    const rel = yamlFiles.map((f) => relative(scenariosRoot, f).replaceAll('\\', '/'));
    for (const expected of [
      'adcs/ADCS-RW-001.yaml',
      'adcs/ADCS-ST-003.yaml',
      'eps/EPS-BAT-002.yaml',
      'propulsion/PROP-VALVE-004.yaml',
    ]) {
      expect(rel).toContain(expected);
    }
  });

  for (const file of yamlFiles) {
    const rel = relative(scenariosRoot, file).replaceAll('\\', '/');
    it(`${rel}: validates cleanly and compiles`, () => {
      const rawYaml = readFileSync(file, 'utf8');
      const doc = parse(rawYaml);
      expect(validateScenarioAgainstSchema(doc), 'schema errors').toEqual([]);
      const scenario = compileScenario(rawYaml, rel);
      expect(scenario, 'compile returned null').not.toBeNull();
      expect(scenario!.steps.length).toBeGreaterThan(0);
      expect(scenario!.successCriteria.length).toBeGreaterThan(0);
    });
  }
});