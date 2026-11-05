/**
 * W104 satellite node-name contract — CROSS-LANGUAGE parity checker.
 *
 * The 12 required W104 node names exist in FIVE independent copies, each with
 * its own self-check and no cross-check:
 *
 *   1. `gltfPipeline.test.ts` (this folder) — `requiredContractNodes`, checked
 *      against the actual satellite.glb bytes.
 *   2. `unity-srd-viewer/Assets/Import/w104-manifest.json` — `requiredContractNodes`,
 *      written by `dump-manifest.mjs`.
 *   3. `unity-srd-viewer/Assets/Editor/GlbImport/SatelliteGlbImporter.cs` —
 *      `REQUIRED_NODES`, checked at GLB import time.
 *   4. `unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdSatelliteRenderer.cs` —
 *      the `BindNodes` switch, checked at RUNTIME by nobody (a miss was
 *      silent until 2026-10-17, REVIEW.md finding #3: ST_1/ST_2 never
 *      matched and the lock-loss tint never fired, with nothing to say so).
 *   5. `unity-srd-viewer/Assets/Editor/SceneBuilder/SrdSceneBuilder.cs` —
 *      `SATELLITE_REQUIRED_NODE_NAMES` (added 2026-10-17 with SRD-10 for the
 *      scene-build self-check).
 *
 * This is the exact drift shape this repo has shipped three times before
 * (TLE registry, F1 falsy-vs-absent, FOD thresholds — "two copies, two
 * self-checks, silent divergence"). Each copy passing its own check is NOT
 * evidence the copies agree.
 *
 * This test reads all four (five counting the SceneBuilder's copy, added
 * 2026-10-17 with SRD-10) and fails naming the copy and the node that
 * drifts. Same anti-vacuity discipline as unityTuningParity.test.ts:
 * an explicit expected set, a per-copy presence assertion, and a fixed
 * count — a parser that matches nothing fails loudly.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const UNITY_ROOT = resolve(process.cwd(), '../../unity-srd-viewer');

const MANIFEST_PATH = resolve(UNITY_ROOT, 'Assets/Import/w104-manifest.json');
const IMPORTER_PATH = resolve(UNITY_ROOT, 'Assets/Editor/GlbImport/SatelliteGlbImporter.cs');
const RENDERER_PATH = resolve(UNITY_ROOT, 'Assets/Scripts/OrbitDeck/SrdSatelliteRenderer.cs');
const SCENE_BUILDER_PATH = resolve(UNITY_ROOT, 'Assets/Editor/SceneBuilder/SrdSceneBuilder.cs');

// The contract, stated once here. Every copy must equal this set EXACTLY.
const EXPECTED_W104_NODES = [
  'BUS',
  'RADIATOR',
  'RW_1',
  'RW_2',
  'RW_3',
  'RW_4',
  'SOLAR_ARRAY_PORT',
  'SOLAR_ARRAY_STARBOARD',
  'ST_1_LENS',
  'ST_2_LENS',
  'DISH',
  'LED_BEACON',
] as const;

/** Extract `private static readonly string[] NAME = { "A", "B", ... };` */
function parseCsharpStringArray(src: string, arrayName: string): string[] {
  const re = new RegExp(
    `string\\[\\]\\s+${arrayName}\\s*=\\s*\\{([\\s\\S]*?)\\}\\s*;`,
  );
  const m = re.exec(src);
  if (!m) return [];
  return [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
}

/** Extract `const NAME = [ 'A', 'B', ... ];` from a TS source file. */
function parseTsStringArray(src: string, arrayName: string): string[] {
  const re = new RegExp(`${arrayName}\\s*=\\s*\\[([\\s\\S]*?)\\]\\s*;`);
  const m = re.exec(src);
  if (!m) return [];
  return [...m[1].matchAll(/['"]([^'"]+)['"]/g)].map((x) => x[1]);
}

/**
 * Extract the node names the renderer's BindNodes switch actually matches.
 * Exact-match `case "NAME":` labels plus `StartsWith("ROOT")` prefix roots
 * (the solar-array roots are prefix-matched by design — their GLB nodes are
 * named SOLAR_ARRAY_PORT_PANEL_* etc., and the ROOT names themselves are the
 * contract entries). Scoped to the BindNodes method body so a `case` in some
 * other method (e.g. a palette switch) cannot inflate the set.
 */
function parseRendererBoundNames(src: string): string[] {
  const start = src.indexOf('private void BindNodes()');
  expect(start, 'BindNodes() method not found in SrdSatelliteRenderer.cs').toBeGreaterThanOrEqual(0);
  const endMatch = /(?:private|public)\s+void\s+ApplyState\(/.exec(src.slice(start));
  expect(endMatch, 'ApplyState() method not found after BindNodes()').toBeTruthy();
  const end = start + (endMatch ? endMatch.index : 0);
  expect(end, 'ApplyState() method not found after BindNodes()').toBeGreaterThan(start);
  const body = src.slice(start, end);
  const exact = [...body.matchAll(/^\s*case\s+"([^"]+)":/gm)].map((x) => x[1]);
  const prefix = [...body.matchAll(/StartsWith\("([^"]+)"\)/g)].map((x) => x[1]);
  return [...exact, ...prefix];
}

function sortedCopy(arr: readonly string[]): string[] {
  return [...arr].sort();
}

describe('W104 node-name contract — cross-language parity', () => {
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
  const importerSrc = readFileSync(IMPORTER_PATH, 'utf8');
  const rendererSrc = readFileSync(RENDERER_PATH, 'utf8');
  const sceneBuilderSrc = readFileSync(SCENE_BUILDER_PATH, 'utf8');
  const webTestSrc = readFileSync(resolve(__dirname, 'gltfPipeline.test.ts'), 'utf8');

  const copies: Record<string, string[]> = {
    'gltfPipeline.test.ts (requiredContractNodes)': parseTsStringArray(webTestSrc, 'requiredContractNodes'),
    'w104-manifest.json (requiredContractNodes)': manifest.requiredContractNodes ?? [],
    'SatelliteGlbImporter.cs (REQUIRED_NODES)': parseCsharpStringArray(importerSrc, 'REQUIRED_NODES'),
    'SrdSatelliteRenderer.cs (BindNodes switch)': parseRendererBoundNames(rendererSrc),
    'SrdSceneBuilder.cs (SATELLITE_REQUIRED_NODE_NAMES)': parseCsharpStringArray(
      sceneBuilderSrc,
      'SATELLITE_REQUIRED_NODE_NAMES',
    ),
  };

  it('every copy is non-empty and has exactly 12 entries (anti-vacuity)', () => {
    for (const [label, nodes] of Object.entries(copies)) {
      expect(
        nodes.length,
        `parser extracted ${nodes.length} nodes from ${label} — the contract has ${EXPECTED_W104_NODES.length}; a 0-count would make every comparison below vacuously pass`,
      ).toBe(EXPECTED_W104_NODES.length);
      expect(new Set(nodes).size, `${label}: duplicate node names`).toBe(nodes.length);
    }
  });

  it('all five copies agree with the canonical contract, node-for-node', () => {
    const expected = sortedCopy(EXPECTED_W104_NODES);
    for (const [label, nodes] of Object.entries(copies)) {
      const sorted = sortedCopy(nodes);
      const missing = expected.filter((n) => !sorted.includes(n));
      const extra = sorted.filter((n) => !expected.includes(n));
      expect(
        { missing, extra },
        `${label} drifted from the W104 contract — missing: [${missing}], extra: [${extra}]`,
      ).toEqual({ missing: [], extra: [] });
    }
  });

  it('the renderer binds every contract node at runtime (the silent-miss guard)', () => {
    // The renderer's list is the one copy that used to drift SILENTLY — no
    // self-check, no warning (REVIEW.md finding #3). If a node is missing
    // from BindNodes, the corresponding fault/lock tint never renders and
    // nothing says so. This assertion names it.
    const bound = new Set(copies['SrdSatelliteRenderer.cs (BindNodes switch)']);
    const unbound = EXPECTED_W104_NODES.filter((n) => !bound.has(n));
    expect(unbound, `renderer does not bind: ${unbound.join(', ')}`).toEqual([]);
  });
});
