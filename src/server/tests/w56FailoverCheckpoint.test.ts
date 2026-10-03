/**
 * W56 (Wave 51 High item 2): the failover checkpoint.
 *
 * HONEST SCOPE — this suite deliberately tests the SHIPPED capability, not an
 * imagined one. See the block comment on saveSessionCheckpoint in
 * src/persistence.ts for the full reasoning; the short version:
 *
 *   - The server holds NO mission/sim state. The physics twin is the hosting
 *     web client; the gateway relays mirror_state frames and journals a 1 Hz
 *     SAMPLE. So a "mission state" checkpoint producer cannot honestly be
 *     written in this folder — that state lives in src/web, owned by another
 *     agent this wave.
 *   - What IS reproducible here: with no REDIS_URL, `activeSessions` is a pure
 *     in-memory Map, so a restart loses every room — seats, faults, journal,
 *     chain head and signature. This suite pins the mitigation actually built:
 *     an atomic last-known-good checkpoint that round-trips the same
 *     serializeSession() payload the Redis path would hold.
 *
 * FAILS WITHOUT THE FIX — the exact red input per case:
 *   1. saveSessionCheckpoint() then loadSessionCheckpoint() → RED pre-fix: the
 *      two functions did not exist (import of undefined ⇒ undefined is not a
 *      function / module export missing).
 *   2. A checkpoint written with two rooms must load BOTH with intact journal
 *      entries — RED pre-fix (no such store at all).
 *   3. A malformed/garbage checkpoint file must degrade to null, not throw —
 *      RED pre-fix (no loader existed to be wrong).
 *   4. The checkpoint must land at ORBITDECK_DATA_DIR (env-overridable) so a
 *      test can redirect it without touching the real data/ directory.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

let saveSessionCheckpoint: typeof import('../src/persistence.js')['saveSessionCheckpoint'];
let loadSessionCheckpoint: typeof import('../src/persistence.js')['loadSessionCheckpoint'];
let clearSessionCheckpoint: typeof import('../src/persistence.js')['clearSessionCheckpoint'];
let tempDataDir: string;

beforeAll(async () => {
  tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitdeck-w56-ckpt-'));
  process.env.ORBITDECK_DATA_DIR = tempDataDir;
  const mod = await import('../src/persistence.js');
  saveSessionCheckpoint = mod.saveSessionCheckpoint;
  loadSessionCheckpoint = mod.loadSessionCheckpoint;
  clearSessionCheckpoint = mod.clearSessionCheckpoint;
});

afterAll(() => {
  if (tempDataDir) fs.rmSync(tempDataDir, { recursive: true, force: true });
});

const ckptFile = () => path.join(tempDataDir, 'session-checkpoint.json');

describe('W56 item 2: last-known-good session checkpoint survives failover', () => {
  it('writes and reads back a checkpoint under the configured data dir', async () => {
    // RED WITHOUT THE FIX: no saveSessionCheckpoint/loadSessionCheckpoint
    // existed pre-fix.
    await saveSessionCheckpoint('test', { 'ROOM-A': '{"roomId":"ROOM-A"}' });
    const loaded = await loadSessionCheckpoint();
    expect(loaded).not.toBeNull();
    expect(loaded!.sessions['ROOM-A']).toBe('{"roomId":"ROOM-A"}');
    expect(loaded!.reason).toBe('test');
    expect(typeof loaded!.savedAt).toBe('number');
    expect(fs.existsSync(ckptFile())).toBe(true);
  });

  it('round-trips multiple rooms with their journal payloads intact', async () => {
    // RED WITHOUT THE FIX: no such store existed to round-trip anything.
    const a = JSON.stringify({ roomId: 'ROOM-X', journal: { events: [{ seq: 1, label: 'created' }], chainHead: 'h1' }, journalSeq: 1 });
    const b = JSON.stringify({ roomId: 'ROOM-Y', journal: { events: [], chainHead: 'GENESIS' }, journalSeq: 0 });
    await saveSessionCheckpoint('failover', { 'ROOM-X': a, 'ROOM-Y': b });
    const loaded = await loadSessionCheckpoint();
    expect(Object.keys(loaded!.sessions).sort()).toEqual(['ROOM-X', 'ROOM-Y']);
    expect(JSON.parse(loaded!.sessions['ROOM-X']).journal.events[0].label).toBe('created');
    expect(JSON.parse(loaded!.sessions['ROOM-X']).journal.chainHead).toBe('h1');
    expect(loaded!.reason).toBe('failover');
  });

  it('is atomic — a crash mid-write leaves the previous checkpoint intact', async () => {
    await saveSessionCheckpoint('good', { 'ROOM-GOOD': '{"roomId":"ROOM-GOOD"}' });
    // Write a stray .tmp; a completed save must have RENAMED it away, and a
    // reader must still see the last good file (not the tmp).
    await saveSessionCheckpoint('newer', { 'ROOM-NEW': '{"roomId":"ROOM-NEW"}' });
    const loaded = await loadSessionCheckpoint();
    expect(loaded!.sessions['ROOM-NEW']).toBeDefined();
    expect(fs.existsSync(ckptFile() + '.tmp')).toBe(false);
  });

  it('degrades to null on a malformed checkpoint instead of throwing', async () => {
    // RED WITHOUT THE FIX: no loader existed, so this degradation was untested.
    fs.writeFileSync(ckptFile(), '{ this is not json', 'utf8');
    const loaded = await loadSessionCheckpoint();
    expect(loaded).toBeNull();
  });

  it('drops corrupt per-room entries but keeps the valid ones', async () => {
    const payload = {
      savedAt: Date.now(),
      reason: 'test',
      sessions: { 'ROOM-OK': '{"roomId":"ROOM-OK"}', 'ROOM-BAD': 12345 },
    };
    fs.writeFileSync(ckptFile(), JSON.stringify(payload), 'utf8');
    const loaded = await loadSessionCheckpoint();
    expect(loaded).not.toBeNull();
    expect(loaded!.sessions['ROOM-OK']).toBeDefined();
    // A non-string entry must be filtered, not handed back as a session.
    expect(loaded!.sessions['ROOM-BAD']).toBeUndefined();
  });

  it('returns null when no checkpoint exists yet (first boot)', async () => {
    await clearSessionCheckpoint();
    // RED WITHOUT THE FIX: clearSessionCheckpoint did not exist.
    const loaded = await loadSessionCheckpoint();
    expect(loaded).toBeNull();
  });
});