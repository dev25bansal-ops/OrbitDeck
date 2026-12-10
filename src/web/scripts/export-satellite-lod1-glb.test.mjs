import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Document, NodeIO } from '@gltf-transform/core';

const script = fileURLToPath(new URL('./export-satellite-lod1-glb.mjs', import.meta.url));
const lod0 = fileURLToPath(new URL('../public/models/satellite/satellite.glb', import.meta.url));
const lod1 = fileURLToPath(new URL('../public/models/satellite/satellite-lod1.glb', import.meta.url));

function validate(path) {
  const result = spawnSync(process.execPath, [script, path, lod0], { encoding: 'utf8' });
  if (result.error) throw result.error;
  return result;
}

function createTriangle(doc) {
  const buffer = doc.createBuffer();
  const position = doc.createAccessor().setType('VEC3').setBuffer(buffer)
    .setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]));
  return doc.createMesh().addPrimitive(doc.createPrimitive().setAttribute('POSITION', position));
}

function createLodFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'orbitdeck-lod1-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const doc = new Document();
  const scene = doc.createScene('Default');
  const other = doc.createScene('Not loaded by the viewer');
  doc.getRoot().setDefaultScene(scene);
  const parts = [
    'BUS', 'RADIATOR', 'RW_1', 'RW_2', 'RW_3', 'RW_4',
    'SOLAR_ARRAY_PORT', 'SOLAR_ARRAY_STARBOARD',
    'ST_1_LENS', 'ST_2_LENS', 'DISH', 'LED_BEACON',
  ].map(name => doc.createNode(name));
  return { doc, scene, other, parts, path: join(dir, 'lod1.glb') };
}

test('shipped LOD1 passes the triangle budget and contract', () => {
  const result = validate(lod1);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /lod1 VALID/);
});

test('rejects a named but blank default scene with geometry only in a different scene', async (t) => {
  const { doc, scene, other, parts, path } = createLodFixture(t);
  for (const part of parts) scene.addChild(part);
  other.addChild(doc.createNode().setMesh(createTriangle(doc)));
  await new NodeIO().write(path, doc);

  const result = validate(path);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /no triangles in the default scene/);
});

test('rejects required node names that are absent from the default scene', async (t) => {
  const { doc, scene, other, parts, path } = createLodFixture(t);
  scene.addChild(doc.createNode().setMesh(createTriangle(doc)));
  for (const part of parts) other.addChild(part);
  await new NodeIO().write(path, doc);

  const result = validate(path);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /contract nodes lost: BUS/);
});
