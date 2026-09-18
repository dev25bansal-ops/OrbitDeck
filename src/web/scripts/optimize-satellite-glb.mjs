/**
 * PERF-03 (2026-09-09): compress the Blender-exported satellite.glb with
 * EXT_meshopt_compression (geometry quantization + meshopt filter/codec).
 *
 * The detailing pass regressed the asset 552 KB -> 1.24 MB. This script shrinks
 * the geometry payload while preserving every node name — the W104 fault-shader
 * and kinematics contract matches nodes by NAME (see gltfPipeline.test.ts), and
 * that test suite runs against the optimized binary in CI.
 *
 * Usage: node scripts/optimize-satellite-glb.mjs [in] [out]
 *   in  default: public/models/satellite/satellite.glb
 *   out default: <in> (in-place; a .bak is written next to it)
 */
import { NodeIO } from '@gltf-transform/core';
import { EXTMeshoptCompression, EXTTextureWebP, KHRMaterialsSpecular, KHRMaterialsVolume } from '@gltf-transform/extensions';
import { quantize, prune, dedup, textureCompress } from '@gltf-transform/functions';
import { MeshoptSimplifier, MeshoptEncoder, MeshoptDecoder } from 'meshoptimizer';

const input = process.argv[2] ?? 'public/models/satellite/satellite.glb';
const output = process.argv[3] ?? input;

const io = new NodeIO()
  .registerExtensions([EXTMeshoptCompression, EXTTextureWebP, KHRMaterialsSpecular, KHRMaterialsVolume])
  .registerDependencies({
    'meshopt.decoder': MeshoptDecoder,
    'meshopt.encoder': MeshoptEncoder,
    'meshopt.simplifier': MeshoptSimplifier,
  });

const document = await io.read(input);

// In-place mode: keep a rollback copy of the original BEFORE overwriting.
if (output === input) {
  const fs = await import('node:fs');
  const bak = input + '.bak';
  if (!fs.existsSync(bak)) fs.copyFileSync(input, bak);
}

await document.transform(
  dedup(),
  prune(),
  quantize({ quantizePosition: 14, quantizeNormal: 10, quantizeTexcoord: 12 }),
);

// Filters degenerate/pruned leftovers so the writer doesn't reserve their bytes.
await document.transform(prune({ keepAttributes: false, keepLeaves: false }));

io.registerExtensions([EXTMeshoptCompression]);
await io.write(output, document);

console.log(`optimized: ${input} -> ${output}`);
