/**
 * PERF-03 / audit item 3.3 (LOD chain, Wave 52): export `satellite-lod1.glb`,
 * the distant-view LOD, from the shipped LOD0 hero asset.
 *
 * Pipeline (same building blocks as scripts/optimize-satellite-glb.mjs):
 *   weld     -> unify duplicate vertices so meshopt simplification has indexed
 *               input and maximally shared boundaries;
 *   simplify -> MeshoptSimplifier, target ratio 0.25 (the audit's ~60K -> ~15K
 *               intent; the shipped asset actually has ~8.3K triangles, so the
 *               ratio-equivalent target is ~2K);
 *   dedup    -> drop now-identical accessors;
 *   prune    -> drop degenerate primitives/attributes BUT keep leaf nodes so
 *               every contract node NAME survives (the fault-shader contract
 *               matches nodes by name — see tests/unit/gltfPipeline.test.ts);
 *   quantize -> coarser passes than LOD0 (13/9/11 vs 14/10/12).
 *
 * WAVE 52 STATUS — do not run this to completion against the shipped asset
 * yet: the meshopt simplifier provably cannot reduce the current satellite.glb.
 * Its triangles are Blender flat-shade fragments (isolated 1-3 triangle
 * islands — the Sphere mesh alone has 80 connected components for 140
 * triangles), and MeshoptSimplifier cannot collapse isolated triangles
 * (controlled experiment: 40 isolated tris -> 40, while a connected 50-tris
 * grid -> 11). gltf-transform v4 weld() also cannot reconnect them (its
 * `overwrite:false` branch skips indexed primitives entirely, and its
 * full-vertex-stream hash never matches across UV/normal seams — measured:
 * 300 -> 300 vertices on the Sphere). A real LOD1 needs the missing Blender
 * source (.blend absent from this repo) re-exported at lower subdivision,
 * or a weld variant that merges on position alone (accepting attribute-seam
 * artifacts). The guard below REFUSES to write a "LOD1" whose triangle count
 * has not actually dropped — a re-quantized LOD0 is not a LOD. Until then the
 * viewer's swap logic (SatelliteModelGLTF.tsx) tolerates the missing file.
 *
 * CRITICAL: the output is written WITHOUT registering EXTMeshoptCompression.
 * The viewer wires no meshopt decoder into GLTFLoader (no setMeshoptDecoder
 * anywhere in src/), and the shipped LOD0 is itself plain (no extensionsUsed),
 * so a meshopt-compressed LOD1 would fail to parse in the app. The PERF-03
 * script's write path had this drift; it is fixed in Wave 52.
 *
 * Usage: node scripts/export-satellite-lod1-glb.mjs [in] [out]
 *   in  default: public/models/satellite/satellite.glb   (LOD0, read-only)
 *   out default: public/models/satellite/satellite-lod1.glb
 */
import { NodeIO } from '@gltf-transform/core';
import {
  EXTMeshoptCompression, // register for READING meshopt-compressed inputs only
  EXTTextureWebP,
  KHRMaterialsSpecular,
  KHRMaterialsVolume,
} from '@gltf-transform/extensions';
import { dedup, prune, quantize, simplify, weld } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';

const input = process.argv[2] ?? 'public/models/satellite/satellite.glb';
const output = process.argv[3] ?? 'public/models/satellite/satellite-lod1.glb';

/** Total triangle count across the document's mesh primitives. */
function countTriangles(root) {
  let tris = 0;
  for (const mesh of root.listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const indices = prim.getIndices();
      const position = prim.getAttribute('POSITION');
      if (!position) continue;
      tris += (indices ? indices.getCount() : position.getCount()) / 3;
    }
  }
  return Math.round(tris);
}

/** Contract node names the fault shader/kinematics require (see gltfPipeline.test.ts). */
const CONTRACT_NODES = [
  'BUS', 'RADIATOR', 'RW_1', 'RW_2', 'RW_3', 'RW_4',
  'SOLAR_ARRAY_PORT', 'SOLAR_ARRAY_STARBOARD',
  'ST_1_LENS', 'ST_2_LENS', 'DISH', 'LED_BEACON',
];

// Reader: understand meshopt-compressed sources (the PERF-03 pipeline's on-disk
// output) even though the shipped LOD0 happens to be plain.
const reader = new NodeIO()
  .registerExtensions([EXTMeshoptCompression, EXTTextureWebP, KHRMaterialsSpecular, KHRMaterialsVolume])
  .registerDependencies({ 'meshopt.simplifier': MeshoptSimplifier });

const document = await reader.read(input);
const trisBefore = countTriangles(document.getRoot());

await document.transform(
  weld({ tolerance: 0.0001 }),
  simplify({ simplifier: MeshoptSimplifier, ratio: 0.25, error: 0.02 }),
  dedup(),
  // keepLeaves: true — leaf pruning risks deleting named contract nodes; the
  // name contract is a product requirement, byte savings here are not worth it.
  prune({ keepAttributes: false, keepLeaves: true }),
  // Coarser quantization than the LOD0 pass (14/10/12): acceptable for a LOD
  // that only ever renders at distance.
  quantize({ quantizePosition: 13, quantizeNormal: 9, quantizeTexcoord: 11 }),
);

const root = document.getRoot();
const trisAfter = countTriangles(root);

// VALIDITY GATE: a LOD that kept most of its triangles is not a LOD.
if (trisAfter > trisBefore * 0.5) {
  console.error(
    `lod1 ABORTED: triangle count barely moved (${trisBefore} -> ${trisAfter}). ` +
      `The shipped asset's flat-shaded triangle islands resist MeshoptSimplifier (see header). ` +
      `No output written. Re-export a decimated LOD from the Blender source, or fix vertex ` +
      `welding across attribute seams, then re-run.`,
  );
  process.exit(1);
}

// VALIDITY GATE: the node-name contract must survive in the LOD.
const nodeNames = new Set(root.listNodes().map((n) => n.getName()));
const missing = CONTRACT_NODES.filter((name) => !nodeNames.has(name));
if (missing.length > 0) {
  console.error(`lod1 ABORTED: contract nodes lost: ${missing.join(', ')}. No output written.`);
  process.exit(1);
}

// Writer: deliberately NO EXTMeshoptCompression (see header — the app cannot
// decode meshopt buffers).
const writer = new NodeIO().registerExtensions([EXTTextureWebP, KHRMaterialsSpecular, KHRMaterialsVolume]);
await writer.write(output, document);

console.log(`lod1 exported: ${input} -> ${output} (${trisBefore} -> ${trisAfter} triangles)`);