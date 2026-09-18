import type { FDIRScenario } from '../types/satellite';
import { compileScenario, loaderDiagnostics, SCENARIO_LIBRARY_YAML_SOURCES } from './loader';

/**
 * W39: the YAML files in ./library/ are the CANONICAL scenario source — this module only
 * compiles and re-exports them. Editing a scenario means editing its YAML; the previous
 * hand-duplicated TS literals (which silently diverged from the dead src/scenarios YAMLs)
 * are deleted.
 */
const rawModules = import.meta.glob('./library/*.yaml', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const compiled: FDIRScenario[] = [];
for (const [path, raw] of Object.entries(rawModules).sort(([a], [b]) => a.localeCompare(b))) {
  SCENARIO_LIBRARY_YAML_SOURCES[path] = raw;
  const scenario = compileScenario(raw, path);
  if (scenario) compiled.push(scenario);
}
if (loaderDiagnostics.length) {
  // Surfaced, never silent: a broken scenario file must be visible in dev and CI logs.
  console.warn('[scenarioLoader] failed to compile scenario sources:', loaderDiagnostics);
}

export const SCENARIO_LIBRARY: FDIRScenario[] = compiled;
