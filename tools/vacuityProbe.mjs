/**
 * Vacuity probe: for every `vi.spyOn(...)` in the audited files, is the mock
 * ever asserted to have been CALLED? A spy that records zero calls proves
 * nothing — the test passes whether or not the production code invoked it.
 */
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(__dirname, '..', 'src', 'web', 'tests', 'unit');
const FILES = [
  '3dScene.test.ts', 'apiAuth.test.ts', 'branchSimulator.test.ts', 'ccsds.test.ts',
  'commandEchoLayer.test.ts', 'f2RenderBacklog.test.ts', 'federatedLearningService.test.ts',
  'fodThresholdPhysicsContract.test.ts', 'gltfPipeline.test.ts', 'groundStationCones.test.ts',
  'groundWallCommandMediumAudit.test.ts', 'mccCoastlines.test.ts', 'mlWorkerHandler.test.ts',
  'orbitPropagator.test.ts', 'panelRegistry.test.ts', 'physicsGolden.test.ts',
  'proceduralTexturesEarthGrade.test.ts', 'qualityTiers.test.ts',
  'satelliteViewerFrameContract.test.ts', 'scenarioPackService.test.ts',
  'scenarioThresholdConsistency.test.ts', 'seatOccupancyIdentity.test.ts',
  'spacecraftModels.test.ts', 'telemetryCsv.test.ts', 'telemetrySignaturesContract.test.ts',
  'toast.test.ts', 'ttyExportFidelity.test.ts', 'twinStoreHooks.test.ts',
  'twinStoreTicker.test.tsx', 'voiceLoopSafety.test.ts',
];

// 1) every spyOn call, with the assigned variable name (if any)
console.log('=== vi.spyOn targets and whether they are ever call-asserted ===');
let problems = 0;
for (const f of FILES) {
  const src = fs.readFileSync(path.join(DIR, f), 'utf8');
  const lines = src.split(/\r?\n/);
  const spyNames = [];
  lines.forEach((l, i) => {
    const m = l.match(/(\w+)\s*=\s*vi\.spyOn\(/);
    if (m) spyNames.push({ name: m[1], line: i + 1, target: l.trim() });
    else if (/vi\.spyOn\(/.test(l)) spyNames.push({ name: '(inline)', line: i + 1, target: l.trim() });
  });
  if (!spyNames.length) continue;
  // collect all assertion-ish tokens used anywhere in the file
  const asserted = new Set();
  for (const m of src.matchAll(/expect\((\w+)\)\.(?:not\.)?toHaveBeenCalled/g)) asserted.add(m[1]);
  for (const m of src.matchAll(/expect\((\w+)(?:\.\w+)*\)\.(?:not\.)?toHaveBeenCalled/g)) asserted.add(m[1]);

  console.log(`\n--- ${f} ---`);
  for (const s of spyNames) {
    // local scan: does this name appear in a toHaveBeenCalled* assertion anywhere?
    const usedInAssertion = [...src.matchAll(new RegExp(`expect\\([^)]*${s.name}[^)]*\\)\\.(?:not\\.)?toHaveBeenCalled\\w*`, 'g'))].length;
    const flag = s.name === '(inline)' ? 'CHECK' : (usedInAssertion > 0 ? 'ok' : 'NO-ASSERT');
    if (flag === 'NO-ASSERT') problems++;
    console.log(`  [${flag.padEnd(9)}] ${s.name}  (line ${s.line})  :: ${s.target.slice(0, 90)}`);
  }
}
console.log('\nspies with NO call assertion anywhere in file:', problems);

// 2) are there `it()` blocks with NO expect() at all?
console.log('\n=== it/test blocks containing no expect() (vacuous bodies) ===');
for (const f of FILES) {
  const src = fs.readFileSync(path.join(DIR, f), 'utf8');
  // split on top-level `it(` / `test(` at 2-space indent
  const parts = src.split(/\n(?=\s*(?:it|test)(?:\.\w+)?\()/);
  for (const p of parts) {
    const m = p.match(/^\s*((?:it|test)(?:\.\w+)?)\(\s*['"`]([^'"`]*)/);
    if (!m) continue;
    if (!/\bexpect\s*\(/.test(p)) {
      console.log(`  ${f}: ${m[2]}`);
    }
  }
}
