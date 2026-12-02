/**
 * S1-7 (server sweep, Medium): GET /api/scenarios/packs is PUBLIC and each
 * unreadable pack's listing entry carried
 *   `unreadable: ${err.message}`
 * — the raw fs error message, which embeds the ABSOLUTE PATH of the pack
 * (e.g. "EACCES: permission denied, open 'D:\OrbitDeck\data\scenario-packs\
 * secret-lab.yaml'"). An anonymous caller could therefore harvest the
 * server's data-directory layout from one unreadable file.
 *
 * The fix maps the error to its CODE only (`unreadable: EACCES`), never the
 * message or path. The real error is logged server-side at warn level so an
 * operator still sees the full detail.
 *
 * RED-FIRST: before the fix the entry contained the full path verbatim.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitdeck-s17-'));
process.env.ORBITDECK_DATA_DIR = DATA_DIR;

let listScenarioPacks: () => Promise<Array<{ id: string; errors: string[] }>>;

beforeAll(async () => {
  const mod = await import('../src/persistence.js');
  listScenarioPacks = mod.listScenarioPacks;
  // One readable pack and one pack whose body is stat-able but read fails.
  const dir = path.join(DATA_DIR, 'scenario-packs');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'good.yaml'), 'scenario_id: SCN-ADCS-01\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'secret-lab.yaml'), 'scenario_id: SCN-ADCS-02\n', 'utf8');
});

afterAll(() => {
  vi.restoreAllMocks();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

describe('S1-7: scenario pack listing never echoes fs paths or messages', () => {
  it('RED-FIRST: an unreadable pack reports the error CODE, not the message/path', async () => {
    const realReadFile = fs.promises.readFile.bind(fs.promises);
    const errno = Object.assign(new Error(
      `EACCES: permission denied, open '${path.join(DATA_DIR, 'scenario-packs', 'secret-lab.yaml')}'`,
    ), { code: 'EACCES', errno: -13, syscall: 'open', path: path.join(DATA_DIR, 'scenario-packs', 'secret-lab.yaml') });
    const spy = vi.spyOn(fs.promises, 'readFile').mockImplementation(((target: unknown, ...rest: unknown[]) => {
      if (String(target).includes('secret-lab.yaml')) return Promise.reject(errno);
      return (realReadFile as (...a: unknown[]) => Promise<unknown>)(target, ...rest);
    }) as typeof fs.promises.readFile);

    try {
      const packs = await listScenarioPacks();
      const bad = packs.find((p) => p.id === 'secret-lab');
      expect(bad).toBeDefined();
      expect(bad!.errors.length).toBeGreaterThan(0);
      const joined = bad!.errors.join('\n');
      // Pre-fix: `unreadable: EACCES: permission denied, open '<abs path>'` —
      // the absolute path was visible to an anonymous caller.
      expect(joined, 'the fs error message (which embeds the absolute path) must not leak').not.toContain(DATA_DIR);
      expect(joined, 'no absolute path fragment').not.toMatch(/scenario-packs[\\/]/);
      expect(joined, 'the error CODE is the honest, path-free signal').toContain('EACCES');
      // The readable pack is unaffected.
      const good = packs.find((p) => p.id === 'good');
      expect(good!.errors).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it('an fs error without a code degrades to a fixed marker, never the raw message', async () => {
    const realReadFile = fs.promises.readFile.bind(fs.promises);
    const spy = vi.spyOn(fs.promises, 'readFile').mockImplementation(((target: unknown, ...rest: unknown[]) => {
      if (String(target).includes('good.yaml') && String(target).endsWith('.yaml')) {
        return Promise.reject(new Error(`weird failure referencing ${path.join(DATA_DIR, 'scenario-packs', 'good.yaml')}`));
      }
      return (realReadFile as (...a: unknown[]) => Promise<unknown>)(target, ...rest);
    }) as typeof fs.promises.readFile);
    try {
      const packs = await listScenarioPacks();
      const bad = packs.find((p) => p.id === 'good');
      expect(bad!.errors.join('\n')).not.toContain(DATA_DIR);
      expect(bad!.errors.join('\n')).toMatch(/unreadable/);
    } finally {
      spy.mockRestore();
    }
  });
});