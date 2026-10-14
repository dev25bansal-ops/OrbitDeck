/**
 * OrbitDeck SRD Viewer — W104 node/material manifest dumper (authoring-time tool).
 *
 * What this is: the GLB is a binary glTF container; the Web twin's node contract
 * (src/web/tests/unit/gltfPipeline.test.ts — "W104 glTF binary asset node-contract
 * verification") pins the REQUIRED node names by parsing the GLB's JSON chunk.
 * This script is the Unity-side mirror of that check: it opens the SAME file with
 * the SAME toolchain the Web optimize pipeline uses (@gltf-transform, via
 * src/web/node_modules — see scripts/optimize-satellite-glb.mjs) and dumps the
 * ground-truth node + material lists to
 *
 *   unity-srd-viewer/Assets/Import/w104-manifest.json
 *
 * that file is (a) cross-checked by Assets/Editor/GlbImport/SatelliteGlbImporter.cs
 * at import time and (b) the reference the SceneBuilder/renderer lanes use.
 *
 * Usage (run from anywhere — all paths resolve against the repo root):
 *
 *   node unity-srd-viewer/Assets/Editor/GlbImport/dump-manifest.mjs
 *
 * Exit code 0 = all W104 REQUIRED contract nodes present;
 * exit code 1 = one or more REQUIRED nodes missing (contract drift — report it).
 */

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

// --- path resolution (repo root = four levels up from this script) -----------
const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(here, '..', '..', '..', '..');
const SRC_GLB = path.join(REPO_ROOT, 'src', 'web', 'public', 'models', 'satellite', 'satellite.glb');
const DEST_DIR = path.join(REPO_ROOT, 'unity-srd-viewer', 'Assets', 'Import');
const DEST_GLB = path.join(DEST_DIR, 'satellite.glb');
const MANIFEST_PATH = path.join(DEST_DIR, 'w104-manifest.json');

// @gltf-transform lives in the web workspace's node_modules (not installed at
// repo root). createRequire anchored at src/web/package.json resolves the exact
// version the web pins (4.5.0) — the same resolution the optimize script relies
// on, so the dump can never use a different glTF implementation than CI.
const webRequire = createRequire(path.join(REPO_ROOT, 'src', 'web', 'package.json'));
const { NodeIO } = webRequire('@gltf-transform/core');
const IO = new NodeIO();

// W104 REQUIRED contract nodes — MUST stay in lockstep with
// src/web/tests/unit/gltfPipeline.test.ts:169-182 (requiredContractNodes).
// If you change one list, change the other in the same commit.
const REQUIRED_NODES = [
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
];

// W104 material-name contract (web re-skins by material NAME — see
// prepareGltfScene in src/web/src/components/3d/satelliteGltfPipeline.ts).
// The web hard-depends only on the MLI/SOLAR_CELL/DARK_CARBON/DISH_MESH
// prefixes (it re-skins by startsWith); LENS_GLASS is the star-tracker glass
// name the node contract implies. Warn-only on the Unity side.
const MATERIAL_CONTRACT = ['MLI_GOLD', 'MLI_SILVER', 'SOLAR_CELL', 'DARK_CARBON', 'LENS_GLASS', 'DISH_MESH'];

function sha256(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

async function main() {
  if (!fs.existsSync(SRC_GLB)) {
    console.error(`FATAL: source GLB missing at ${SRC_GLB}`);
    process.exit(1);
  }
  fs.mkdirSync(DEST_DIR, { recursive: true });

  // 1. Exact-byte copy (the Unity project ships its own copy in git — the user
  //    never fumbles file paths, and the copy is diffable/versionable).
  fs.copyFileSync(SRC_GLB, DEST_GLB);
  const srcHash = sha256(SRC_GLB);
  const dstHash = sha256(DEST_GLB);
  if (srcHash !== dstHash) {
    console.error(`FATAL: copy corrupt — sha256 mismatch src=${srcHash} dst=${dstHash}`);
    process.exit(1);
  }

  // 2. Dump node + material names from the SOURCE file (authoritative).
  const buffer = fs.readFileSync(SRC_GLB);
  const doc = await IO.readBinary(new Uint8Array(buffer)); // binary GLB, in-memory (no extensions needed — the shipped GLB uses none)
  const root = doc.getRoot();
  const nodeNames = root.listNodes().map((n) => n.getName()).filter((n) => n !== '');
  const materialNames = root.listMaterials().map((m) => m.getName()).filter((n) => n !== '');
  const missingRequired = REQUIRED_NODES.filter((n) => !nodeNames.includes(n));

  const manifest = {
    format: 'orbitdeck.w104-manifest/1',
    generatedAt: new Date().toISOString(),
    // forward-slash repo-relative paths: the manifest is read by the Unity
    // editor on Windows and by the web/CI tooling on POSIX — keep it portable.
    sourcePath: path.relative(REPO_ROOT, SRC_GLB).split(path.sep).join('/'),
    sourceSha256: srcHash,
    importedCopyPath: path.relative(REPO_ROOT, DEST_GLB).split(path.sep).join('/'),
    importedCopySha256: dstHash,
    requiredContractNodes: REQUIRED_NODES,
    materialContract: MATERIAL_CONTRACT,
    // The Unity importer cross-checks this file against the imported
    // hierarchy. Keep entries sorted so diffs stay stable across dumps.
    nodes: [...nodeNames].sort(),
    materials: [...materialNames].sort(),
  };
  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  // 3. Report.
  console.log(`GLB: ${SRC_GLB}`);
  console.log(`sha256 (source == imported copy): ${srcHash}`);
  console.log(`nodes (${nodeNames.length}):`);
  for (const n of nodeNames) console.log(`  ${n}`);
  console.log(`materials (${materialNames.length}):`);
  for (const m of materialNames) console.log(`  ${m}`);
  console.log(`W104 required: ${REQUIRED_NODES.length - missingRequired.length}/${REQUIRED_NODES.length} present`);
  if (missingRequired.length > 0) {
    console.error(`CONTRACT DRIFT — required nodes missing from the actual asset: ${missingRequired.join(', ')}`);
    process.exit(1);
  }
  console.log('manifest written: ' + MANIFEST_PATH);
}

main().catch((e) => {
  console.error('FATAL:', e);
  process.exit(1);
});
