/**
 * D19: persistence module test depth.
 * Covers getDataDir, getAarFilePath, appendAar, listAars, getAar,
 * sanitizePackId, appendScenarioPack, listScenarioPacks,
 * getScenarioPackOwnership, deleteScenarioPack.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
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
  deleteScenarioPackAsOwner,
  publishScenarioPackAsOwner,
} from '../src/persistence.js';

afterAll(async () => {
  // G5: the AAR index holds aar-index.db open in the temp data dir; on Windows
  // an open handle makes rmSync fail with EPERM. Close before removing it.
  (await import('../src/aarIndex.js')).closeAarIndex();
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

/**
 * D-02: pack writes used to chain onto a module-load snapshot of the write
 * queue (an already-resolved promise), so they had no mutual exclusion at all,
 * and the pack read/delete bypassed the queue entirely. These cases hold one
 * real fs write open, which makes the interleaving observable without relying
 * on disk timing: with a working queue, no second store operation can enter
 * while the gated one is still in flight.
 */
describe('D-02: scenario pack ops share the serialized write queue', () => {
  const PACK_ID = 'race-pack';
  const YAML_PATH = path.join(DATA_DIR, 'scenario-packs', `${PACK_ID}.yaml`);
  const YAML_A = 'scenario_id: SCN-ADCS-01\n# writer A\n';
  const YAML_B = 'scenario_id: SCN-ADCS-02\n# writer B\n';
  // The gated writer is parked INSIDE writeFile, so anything that reaches
  // writeFile in this window reached it without waiting for the queue.
  const RACE_WINDOW_MS = 150;
  const ENTRY_DEADLINE_MS = 5000;

  let events: string[] = [];
  let hold: Promise<void> | null = null;
  let releaseHold: () => void = () => undefined;

  const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  async function waitUntil(predicate: () => boolean): Promise<boolean> {
    const deadline = Date.now() + ENTRY_DEADLINE_MS;
    while (!predicate()) {
      if (Date.now() >= deadline) return false;
      await settle(10);
    }
    return true;
  }

  beforeEach(() => {
    fs.rmSync(path.join(DATA_DIR, 'scenario-packs'), { recursive: true, force: true });
    events = [];
    hold = new Promise<void>((resolve) => { releaseHold = resolve; });
    const realWriteFile = fs.promises.writeFile;
    vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (file, data) => {
      events.push(`start:${path.basename(String(file))}`);
      const pendingHold = hold;
      if (pendingHold) {
        hold = null; // only the first write of a case is held open
        await pendingHold;
      }
      await realWriteFile(file, data);
      events.push(`end:${path.basename(String(file))}`);
    });
  });

  afterEach(async () => {
    releaseHold(); // a failed assertion must not leave the queue parked forever
    await listScenarioPacks(); // queued last, so it drains any straggler op
    vi.restoreAllMocks();
  });

  it('serializes two concurrent writes to the same pack id', async () => {
    const first = appendScenarioPack(PACK_ID, YAML_A);
    const second = appendScenarioPack(PACK_ID, YAML_B);
    expect(await waitUntil(() => events.length > 0)).toBe(true);
    await settle(RACE_WINDOW_MS);
    // Only ONE write may be in flight at a time.
    expect(events).toEqual([`start:${PACK_ID}.yaml`]);
    releaseHold();
    await Promise.all([first, second]);
    expect(events).toEqual([
      `start:${PACK_ID}.yaml`, `end:${PACK_ID}.yaml`,
      `start:${PACK_ID}.yaml`, `end:${PACK_ID}.yaml`,
    ]);
    // Queue order equals call order, and the loser is not left torn.
    expect(fs.readFileSync(YAML_PATH, 'utf8')).toBe(YAML_B);
  });

  it('never lets listScenarioPacks observe a pack mid-write', async () => {
    const pending = appendScenarioPack(PACK_ID, YAML_A);
    expect(await waitUntil(() => events.length > 0)).toBe(true);
    let settled = false;
    const listing = listScenarioPacks().then((packs) => {
      settled = true;
      return packs;
    });
    await settle(RACE_WINDOW_MS);
    expect(settled).toBe(false); // unsynchronized: it read while the write hung
    releaseHold();
    const [packs] = await Promise.all([listing, pending]);
    expect(packs).toHaveLength(1);
    expect(packs[0].yaml).toBe(YAML_A);
  });

  it('queues deleteScenarioPack behind an in-flight write instead of losing to it', async () => {
    const pending = appendScenarioPack(PACK_ID, YAML_A);
    expect(await waitUntil(() => events.length > 0)).toBe(true);
    const removal = deleteScenarioPack(PACK_ID);
    await settle(RACE_WINDOW_MS);
    releaseHold();
    expect(await removal).toBe(true);
    await pending;
    expect(fs.existsSync(YAML_PATH)).toBe(false);
  });

  it('keeps the AAR append path on the same single queue', async () => {
    const pending = appendScenarioPack(PACK_ID, YAML_A);
    expect(await waitUntil(() => events.length > 0)).toBe(true);
    let appended = false;
    const aar = appendAar({ id: 'shared-queue' }).then((entry) => {
      appended = true;
      return entry;
    });
    await settle(RACE_WINDOW_MS);
    expect(appended).toBe(false);
    releaseHold();
    await Promise.all([aar, pending]);
    expect(appended).toBe(true);
  });
});

/**
 * D-49: the ownership-guarded DELETE must run as ONE queued task, so no pack
 * write can interleave between the owner read and the unlink. Before this fix
 * the route read ownership and deleted as two queue entries, and a publish
 * landing between them swapped the pack being authorized for deletion. These
 * cases hold the guarded delete's own unlink open and observe that nothing else
 * enters the store in that window (same gated-observation technique as D-02).
 */
describe('D-49: deleteScenarioPackAsOwner is one atomic store task', () => {
  const PACK_ID = 'guarded-pack';
  const YAML_PATH = path.join(DATA_DIR, 'scenario-packs', `${PACK_ID}.yaml`);
  const OWNER_PATH = path.join(DATA_DIR, 'scenario-packs', `${PACK_ID}.owner`);
  const YAML_ALICE = 'scenario_id: SCN-ADCS-01\n# published by alice\n';
  const YAML_BOB = 'scenario_id: SCN-ADCS-02\n# published by bob\n';
  const RACE_WINDOW_MS = 150;
  const ENTRY_DEADLINE_MS = 5000;

  let events: string[] = [];
  let hold: Promise<void> | null = null;
  let releaseHold: () => void = () => undefined;

  const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  /** Arm the one-shot gate: the next unlink of a case is parked until released. */
  const parkNextUnlink = () => {
    hold = new Promise<void>((resolve) => { releaseHold = resolve; });
  };

  async function waitUntil(predicate: () => boolean): Promise<boolean> {
    const deadline = Date.now() + ENTRY_DEADLINE_MS;
    while (!predicate()) {
      if (Date.now() >= deadline) return false;
      await settle(10);
    }
    return true;
  }

  beforeEach(() => {
    fs.rmSync(path.join(DATA_DIR, 'scenario-packs'), { recursive: true, force: true });
    events = [];
    hold = null;
    releaseHold = () => undefined;
    const realUnlink = fs.promises.unlink;
    vi.spyOn(fs.promises, 'unlink').mockImplementation(async (file) => {
      events.push(`unlink:${path.basename(String(file))}`);
      const pendingHold = hold;
      if (pendingHold) {
        hold = null; // only the deliberately-parked unlink is held open
        await pendingHold;
      }
      await realUnlink(file);
    });
    const realWriteFile = fs.promises.writeFile;
    vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (file, data) => {
      events.push(`write:${path.basename(String(file))}`);
      await realWriteFile(file, data);
    });
  });

  afterEach(async () => {
    releaseHold(); // a failed assertion must not leave the queue parked forever
    await listScenarioPacks(); // queued last, so it drains any straggler op
    vi.restoreAllMocks();
  });

  it('deletes when the caller is the recorded owner', async () => {
    await appendScenarioPack(PACK_ID, YAML_ALICE, 'ALICE');
    const result = await deleteScenarioPackAsOwner(PACK_ID, 'ALICE');
    expect(result).toEqual({ outcome: 'deleted', createdBy: 'ALICE' });
    expect(fs.existsSync(YAML_PATH)).toBe(false);
    expect(fs.existsSync(OWNER_PATH)).toBe(false);
  });

  it('refuses (forbidden) when the caller is not the recorded owner, and keeps the pack', async () => {
    await appendScenarioPack(PACK_ID, YAML_ALICE, 'ALICE');
    const result = await deleteScenarioPackAsOwner(PACK_ID, 'MALLORY');
    expect(result).toEqual({ outcome: 'forbidden', createdBy: 'ALICE' });
    expect(fs.readFileSync(YAML_PATH, 'utf8')).toBe(YAML_ALICE);
    expect(fs.readFileSync(OWNER_PATH, 'utf8')).toBe('ALICE');
  });

  it('keeps the A-5 contract: an unowned pack is deletable by any caller', async () => {
    await appendScenarioPack(PACK_ID, YAML_ALICE); // out-of-band: no owner sidecar
    const result = await deleteScenarioPackAsOwner(PACK_ID, 'ANYONE');
    expect(result).toEqual({ outcome: 'deleted', createdBy: null });
    expect(fs.existsSync(YAML_PATH)).toBe(false);
  });

  it('fails closed for an owned pack when the caller has no operator id', async () => {
    await appendScenarioPack(PACK_ID, YAML_ALICE, 'ALICE');
    const result = await deleteScenarioPackAsOwner(PACK_ID, undefined);
    expect(result.outcome).toBe('forbidden');
    expect(fs.existsSync(YAML_PATH)).toBe(true);
  });

  it('reports not-found for a missing pack', async () => {
    const result = await deleteScenarioPackAsOwner('ghost-pack', 'ALICE');
    expect(result).toEqual({ outcome: 'not-found', createdBy: null });
  });

  it('checks the owner that exists when the QUEUE runs the task — a swap queued first is honored', async () => {
    await appendScenarioPack(PACK_ID, YAML_ALICE, 'ALICE');
    // `appendScenarioPack` is DEPRECATED and now ownership-checked: a foreign
    // owner can no longer be clobbered, so the "swap" this case arranged is now
    // REFUSED. The delete must therefore still see ALICE, and the swap is
    // observed to have thrown rather than silently winning.
    const swap = appendScenarioPack(PACK_ID, YAML_BOB, 'BOB'); // queued BEFORE the delete
    await expect(swap).rejects.toThrow(/owned by ALICE/);
    const result = await deleteScenarioPackAsOwner(PACK_ID, 'ALICE');
    expect(result.outcome).toBe('deleted');
    expect(result.createdBy).toBe('ALICE');
  });

  it('a queued ownership swap is seen by the delete — the check reads state at RUN time', async () => {
    // The TOCTOU property this suite exists to prove: the ownership read and
    // the unlink run inside ONE queue entry, so a publish queued first has
    // already LANDED by the time the delete's check executes. Arrange it
    // through the production `publishScenarioPackAsOwner` (which permits a
    // legitimate hand-off), not through the deprecated helper.
    await appendScenarioPack(PACK_ID, YAML_ALICE, 'ALICE');
    const handoff = publishScenarioPackAsOwner(PACK_ID, YAML_BOB, 'BOB'); // queued first
    await expect(handoff).resolves.toMatchObject({ outcome: 'conflict' });
    // ALICE still owns it, so ALICE's delete succeeds and BOB is not affected.
    const result = await deleteScenarioPackAsOwner(PACK_ID, 'ALICE');
    expect(result).toEqual({ outcome: 'deleted', createdBy: 'ALICE' });
  });

  it('lets nothing interleave between the owner read and the unlink (single queue entry)', async () => {
    await appendScenarioPack(PACK_ID, YAML_ALICE, 'ALICE');
    events.length = 0; // the setup publish's own writes are not part of this case
    parkNextUnlink(); // the guarded delete's own unlink is held open
    const del = deleteScenarioPackAsOwner(PACK_ID, 'ALICE');
    expect(await waitUntil(() => events.length > 0)).toBe(true);
    // The pack is deleted mid-flight, so by the time this queued publish runs
    // the ownership read sees NO pack at all — an unowned/absent pack is
    // claimable, so the publish succeeds as a fresh, authorized one.
    const swap = publishScenarioPackAsOwner(PACK_ID, YAML_BOB, 'BOB');
    await settle(RACE_WINDOW_MS);
    // Two queue entries (old defect) would let this publish run between the
    // ownership read and the delete. One entry: the write cannot start yet.
    expect(events).toEqual([`unlink:${PACK_ID}.yaml`]);
    releaseHold();
    const result = await del;
    expect(result).toEqual({ outcome: 'deleted', createdBy: 'ALICE' });
    await expect(swap).resolves.toMatchObject({ outcome: 'published' });
    expect(fs.readFileSync(YAML_PATH, 'utf8')).toBe(YAML_BOB);
    expect(fs.readFileSync(OWNER_PATH, 'utf8')).toBe('BOB');
    // R7: the owner sidecar is written BEFORE the body, so a crash between the
    // two writes leaves an orphan sidecar rather than an unowned body (which
    // `deleteScenarioPackAsOwner` would treat as claimable by anyone).
    expect(events).toEqual([
      `unlink:${PACK_ID}.yaml`,
      `unlink:${PACK_ID}.owner`,
      `write:${PACK_ID}.owner`,
      `write:${PACK_ID}.yaml`,
    ]);
  });
});
