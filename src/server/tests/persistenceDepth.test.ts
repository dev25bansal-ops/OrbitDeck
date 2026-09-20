/**
 * D19: persistence module test depth.
 * Covers getDataDir, getAarFilePath, appendAar, listAars, getAar,
 * sanitizePackId, appendScenarioPack, listScenarioPacks,
 * getScenarioPackOwnership, deleteScenarioPack.
 */
import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

// Point the data dir at a per-run temp directory BEFORE importing persistence.
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitdeck-persist-test-'));
process.env.ORBITDECK_DATA_DIR = DATA_DIR;

import {
  getDataDir,
  getAarFilePath,
  appendAar,
  listAars,
  getAar,
  sanitizePackId,
  appendScenarioPack,
  listScenarioPacks,
  getScenarioPackOwnership,
  deleteScenarioPack,
} from '../src/persistence.js';

afterAll(() => {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

describe('D19: getDataDir / getAarFilePath', () => {
  it('getDataDir returns the ORBITDECK_DATA_DIR env value', () => {
    expect(getDataDir()).toBe(DATA_DIR);
  });

  it('getAarFilePath returns <dataDir>/aar.jsonl', () => {
    expect(getAarFilePath()).toBe(path.join(DATA_DIR, 'aar.jsonl'));
  });
});

describe('D19: appendAar + listAars + getAar', () => {
  const AAR_FILE = path.join(DATA_DIR, 'aar.jsonl');

  beforeEach(() => {
    fs.rmSync(AAR_FILE, { force: true });
  });

  it('appendAar creates the file and returns an envelope with storedAt', async () => {
    const entry = await appendAar({ id: 'test-1', scenarioId: 'SCN-01' });
    expect(entry.storedAt).toBeTruthy();
    expect(entry.record.id).toBe('test-1');
    expect(fs.existsSync(AAR_FILE)).toBe(true);
  });

  it('listAars returns records newest-first with correct total', async () => {
    await appendAar({ id: 'a', v: 1 });
    await appendAar({ id: 'b', v: 2 });
    await appendAar({ id: 'c', v: 3 });
    const page = await listAars();
    expect(page.total).toBe(3);
    expect(page.aars[0].record.id).toBe('c'); // newest first
    expect(page.aars[2].record.id).toBe('a');
  });

  it('listAars respects limit and offset', async () => {
    for (let i = 0; i < 5; i++) await appendAar({ id: `x${i}` });
    const page = await listAars(2, 1);
    expect(page.aars.length).toBe(2);
    expect(page.total).toBe(5);
    expect(page.aars[0].record.id).toBe('x3'); // newest-first, offset 1
  });

  it('getAar returns the matching record', async () => {
    await appendAar({ id: 'find-me', data: 42 });
    const entry = await getAar('find-me');
    expect(entry).toBeDefined();
    expect(entry!.record.id).toBe('find-me');
  });

  it('getAar returns undefined for unknown id', async () => {
    await appendAar({ id: 'known' });
    const entry = await getAar('unknown');
    expect(entry).toBeUndefined();
  });

  it('listAars returns empty for a missing file', async () => {
    fs.rmSync(AAR_FILE, { force: true });
    const page = await listAars();
    expect(page.aars).toEqual([]);
    expect(page.total).toBe(0);
  });
});

describe('D19: sanitizePackId', () => {
  it('accepts a valid lowercase id', () => {
    expect(sanitizePackId('my-pack-01')).toBe('my-pack-01');
  });

  it('rejects path traversal', () => {
    expect(sanitizePackId('../evil')).toBeNull();
    expect(sanitizePackId('a/b')).toBeNull();
    expect(sanitizePackId('a\\b')).toBeNull();
  });

  it('rejects empty and non-string', () => {
    expect(sanitizePackId('')).toBeNull();
    expect(sanitizePackId(null)).toBeNull();
    expect(sanitizePackId(123)).toBeNull();
  });

  it('rejects ids with special characters (spaces, punctuation)', () => {
    expect(sanitizePackId('bad id!')).toBeNull();
    expect(sanitizePackId('bad@id')).toBeNull();
  });

  it('accepts ids with dots and hyphens (valid filename chars)', () => {
    expect(sanitizePackId('my.pack-01')).toBe('my.pack-01');
  });
});

describe('D19: scenario pack CRUD', () => {
  beforeEach(() => {
    // Clear packs dir
    const packsDir = path.join(DATA_DIR, 'scenario-packs');
    fs.rmSync(packsDir, { recursive: true, force: true });
  });

  it('appendScenarioPack writes a YAML file', async () => {
    const file = await appendScenarioPack('test-pack', 'scenario_id: TEST\n', 'FC-A');
    expect(file.id).toBe('test-pack');
    expect(fs.existsSync(path.join(DATA_DIR, 'scenario-packs', 'test-pack.yaml'))).toBe(true);
  });

  it('listScenarioPacks returns the written pack', async () => {
    await appendScenarioPack('pack-a', 'a: 1\n', 'FC-A');
    await appendScenarioPack('pack-b', 'b: 2\n', 'FC-B');
    const packs = await listScenarioPacks();
    expect(packs.length).toBe(2);
    const ids = packs.map((p) => p.id).sort();
    expect(ids).toEqual(['pack-a', 'pack-b']);
  });

  it('getScenarioPackOwnership returns createdBy', async () => {
    await appendScenarioPack('owned', 'x: 1\n', 'FC-OWNER');
    const { exists, createdBy } = await getScenarioPackOwnership('owned');
    expect(exists).toBe(true);
    expect(createdBy).toBe('FC-OWNER');
  });

  it('getScenarioPackOwnership returns exists=false for missing pack', async () => {
    const { exists, createdBy } = await getScenarioPackOwnership('nope');
    expect(exists).toBe(false);
    expect(createdBy).toBeNull();
  });

  it('deleteScenarioPack removes the file and returns true', async () => {
    await appendScenarioPack('doomed', 'x: 1\n', 'FC-A');
    const deleted = await deleteScenarioPack('doomed');
    expect(deleted).toBe(true);
    const packs = await listScenarioPacks();
    expect(packs.find((p) => p.id === 'doomed')).toBeUndefined();
  });

  it('deleteScenarioPack returns false for missing pack', async () => {
    const deleted = await deleteScenarioPack('ghost');
    expect(deleted).toBe(false);
  });
});
