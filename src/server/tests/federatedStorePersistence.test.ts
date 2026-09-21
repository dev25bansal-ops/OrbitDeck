/**
 * D-22: the federated global store must survive a restart. Round-trips the
 * payload through the persistence layer into a temp data dir (env
 * ORBITDECK_DATA_DIR set BEFORE the dynamic import — same convention the
 * persistence tests use for the pack/AAR stores).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dataDir = mkdtempSync(join(tmpdir(), 'orbitdeck-fed-'));
process.env.ORBITDECK_DATA_DIR = dataDir;

let persistence: typeof import('../src/persistence.js');

beforeAll(async () => {
  persistence = await import('../src/persistence.js');
});

afterAll(() => {
  rmSync(dataDir, { recursive: true, force: true });
});

describe('federated global store persistence (D-22)', () => {
  it('round-trips the payload through the data dir', async () => {
    const payload = {
      version: 7,
      subsystems: {
        adcs: { featureMeans: [1, 2, 3, 4, 5, 6], featureScales: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6], samples: 1234 },
      },
    };
    persistence.saveFederatedStore(payload);
    await new Promise((r) => setTimeout(r, 50));
    const loaded = await persistence.loadFederatedStore();
    expect(loaded).toEqual(payload);
    expect(readFileSync(join(dataDir, 'federated-global.json'), 'utf8')).toContain('"version":7');
  });

  it('returns null when no store file exists (fresh boot)', async () => {
    rmSync(join(dataDir, 'federated-global.json'), { force: true });
    expect(await persistence.loadFederatedStore()).toBeNull();
  });
});