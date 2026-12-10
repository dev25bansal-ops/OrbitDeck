/**
 * AUDIT 3.3 / LANE 2 — validate `satellite-lod1.glb`, the distant-view LOD.
 *
 * ── What this script used to be, and why it changed ─────────────────────────
 * This file ORIGINALLY produced the LOD1 by post-processing the shipped LOD0:
 * weld -> MeshoptSimplifier -> dedup -> prune -> quantize. That provably
 * cannot work on this asset, and the failure was measured, not assumed:
 * 8266 -> 7254 triangles, a 12% reduction against a 50% gate, and the script
 * refused to write.
 *
 * Two independent causes, both fixed Blender-side (see below):
 *
 *   1. ISOLATED ISLANDS. The glTF exporter splits every face to bake
 *      flat-shaded normals, so the asset arrives as isolated 1-3 triangle
 *      islands. MeshoptSimplifier cannot collapse an isolated triangle
 *      (controlled experiment recorded in the original header: 40 isolated tris
 *      -> 40, while a connected 50-tris grid -> 11).
 *   2. A WELD THAT CANNOT CROSS SEAMS. glTF-Transform's `weld()` hashes the
 *      whole vertex stream, so two vertices at the same position with different
 *      UV or normal data never match — measured 300 -> 300 vertices on the
 *      Sphere. Nothing on the node side can reconnect the islands.
 *
 * ── How the LOD1 is produced now ────────────────────────────────────────────
 * At LOWER SUBDIVISION in Blender, before those faces are ever created:
 *
 *   ORBITDECK_LOD_SCALE=0.5 ORBITDECK_GLTF_OUT=.../satellite-lod1.glb \
 *     blender --background --python tools/blender/build_satellite.py
 *   node scripts/optimize-satellite-glb.mjs .../satellite-lod1.glb
 *
 * Fewer segments means fewer faces, so there is nothing to collapse and no seam
 * to fail to weld across. `optimize-satellite-glb.mjs` then does the size work
 * (dedup/prune/quantize, no simplify) — a raw Blender export is ~806 KiB, the
 * optimized LOD1 is ~178 KiB.
 *
 * ── Why this file still exists ──────────────────────────────────────────────
 * As a PRODUCER it is dead: it could only ever exit 1, so leaving it in place
 * would be a trap for the next person who runs it and concludes the LOD1 is
 * broken. As a VALIDATOR it is the thing CI and a reviewer actually want: the
 * two properties a LOD1 must have, checked against the real binaries, which no
 * amount of source reading can establish.
 *
 *   1. It is actually a LOD — materially fewer triangles than the LOD0.
 *   2. It keeps the W104 node-name contract the fault shaders and kinematics
 *      match against (see tests/unit/gltfPipeline.test.ts).
 *
 * Usage: node scripts/export-satellite-lod1-glb.mjs [lod1] [lod0]
 *   lod1 default: public/models/satellite/satellite-lod1.glb
 *   lod0 default: public/models/satellite/satellite.glb
 * Exit 0 = both gates pass. Exit 1 = the LOD1 is missing or invalid.
 */
import { NodeIO, Primitive } from '@gltf-transform/core';

const lod1 = process.argv[2] ?? 'public/models/satellite/satellite-lod1.glb';
const lod0 = process.argv[3] ?? 'public/models/satellite/satellite.glb';

/** How much of the LOD0 triangle budget a LOD1 may keep. */
const MAX_TRI_RATIO = 0.5;

/** Inspect the scene that GLTFLoader exposes as `gltf.scene`. */
function inspectDefaultScene(root) {
  const scene = root.getDefaultScene() ?? root.listScenes()[0];
  const meshes = new Set();
  const nodeNames = new Set();
  let nodeCount = 0;
  scene?.traverse((node) => {
    nodeCount++;
    nodeNames.add(node.getName());
    const mesh = node.getMesh();
    if (mesh) meshes.add(mesh);
  });

  // Count unique geometry, not instances, as in the asset's triangle budget.
  let tris = 0;
  for (const mesh of meshes) {
    for (const prim of mesh.listPrimitives()) {
      const position = prim.getAttribute('POSITION');
      if (!position) continue;
      const count = (prim.getIndices() ?? position).getCount();
      switch (prim.getMode()) {
        case Primitive.Mode.TRIANGLES:
          tris += Math.floor(count / 3);
          break;
        case Primitive.Mode.TRIANGLE_STRIP:
        case Primitive.Mode.TRIANGLE_FAN:
          tris += Math.max(0, count - 2);
          break;
      }
    }
  }
  return { tris, nodeNames, nodeCount };
}

/** Contract node names the fault shader/kinematics require (see gltfPipeline.test.ts). */
const CONTRACT_NODES = [
  'BUS', 'RADIATOR', 'RW_1', 'RW_2', 'RW_3', 'RW_4',
  'SOLAR_ARRAY_PORT', 'SOLAR_ARRAY_STARBOARD',
  'ST_1_LENS', 'ST_2_LENS', 'DISH', 'LED_BEACON',
];

const fs = await import('node:fs');

if (!fs.existsSync(lod1)) {
  console.error(
    `lod1 MISSING: ${lod1}\n` +
      'The viewer falls back to ProceduralLod1Layer, so this is not fatal — but ' +
      'the Blender-side LOD build is not producing the asset. Regenerate with:\n' +
      '  ORBITDECK_LOD_SCALE=0.5 ORBITDECK_GLTF_OUT=<abs path>/satellite-lod1.glb \\\n' +
      '    blender --background --python tools/blender/build_satellite.py\n' +
      '  node scripts/optimize-satellite-glb.mjs <abs path>/satellite-lod1.glb',
  );
  process.exit(1);
}

const io = new NodeIO();
const { tris: trisLod1, nodeNames, nodeCount } = inspectDefaultScene((await io.read(lod1)).getRoot());
const { tris: trisLod0 } = inspectDefaultScene((await io.read(lod0)).getRoot());

for (const [label, tris] of [['lod0', trisLod0], ['lod1', trisLod1]]) {
  if (tris === 0) {
    console.error(`${label} INVALID: no triangles in the default scene.`);
    process.exit(1);
  }
}

let failed = false;

// GATE 1 — it must actually be a LOD. A re-quantized LOD0 is not a LOD, which
// is precisely what the old producer would have shipped had its guard not
// caught it.
const ratio = trisLod1 / trisLod0;
if (ratio > MAX_TRI_RATIO) {
  console.error(
    `lod1 INVALID: triangle count barely moved (${trisLod0} -> ${trisLod1}, ` +
      `ratio ${ratio.toFixed(3)} > ${MAX_TRI_RATIO}). A re-quantized LOD0 is not a ` +
      'LOD. Re-export at a lower ORBITDECK_LOD_SCALE.',
  );
  failed = true;
}

// GATE 2 — the node-name contract must survive. These names are a product
// requirement, not an optimisation: SatelliteModelGLTF.tsx and the fault
// shaders resolve parts by name.
const missing = CONTRACT_NODES.filter((name) => !nodeNames.has(name));
if (missing.length > 0) {
  console.error(`lod1 INVALID: contract nodes lost: ${missing.join(', ')}.`);
  failed = true;
}

if (failed) process.exit(1);

console.log(
  `lod1 VALID: ${lod1} (${trisLod0} -> ${trisLod1} triangles, ratio ${ratio.toFixed(3)}; ` +
    `${nodeCount} nodes, all ${CONTRACT_NODES.length} contract names present in default scene)`,
);
