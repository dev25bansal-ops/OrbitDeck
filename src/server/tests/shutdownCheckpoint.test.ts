/**
 * SRV-SHUTDOWN-1 — the shutdown path must DURABLY write the session
 * checkpoint before the process exits.
 *
 * ── The defect this pins ──────────────────────────────────────────────────
 * `shutdown()` (server.ts) closes io + the http server and then runs
 * `closePersistenceResources()` as a plain call — fire-and-forget — before
 * `process.exit(0)`. `closePersistenceResources` starts the last-known-good
 * session checkpoint as `void saveSessionCheckpoint('shutdown', …)`: a chain
 * of mkdir → writeFile → rename on the persistence write queue.
 *
 * `process.exit(0)` runs on the very next statement, before any of that IO
 * (a libuv threadpool job that has not even started) has settled. So the
 * checkpoint file is never created, and the W59/ISS-04 boot-time restore
 * (restoreSessionCheckpoint) finds nothing. The whole save-on-shutdown /
 * restore-on-boot round trip — the one mechanism meant to keep live rooms
 * across a restart — writes nothing in the normal graceful path.
 *
 * The 8-second watchdog ("still guarantees exit") does not save this: it only
 * fires when the clean close STALLS; the clean path exits in milliseconds,
 * long before any of the checkpoint's IO ticks run.
 *
 * The test below asserts the observable contract: the checkpoint file is on
 * disk at the exact instant `process.exit` is called. It records the file
 * state INSIDE a spy on `process.exit` (the moment of death), so it holds
 * regardless of whether `shutdown` returns void or a promise — it is the file
 * presence at exit, not the return type, that is load-bearing.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Isolated data dir: set BEFORE importing the server module (getDataDir()
// reads it at call time). A stray checkpoint from another suite must not
// satisfy the assertions for the wrong reason.
const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'odt-shutdown-cp-'));
process.env.ORBITDECK_DATA_DIR = tmpDataDir;

function checkpointPath(): string {
  return path.join(tmpDataDir, 'session-checkpoint.json');
}

let shutdown: (signal: string) => Promise<void> | void;
let activeSessions: {
  set(id: string, s: unknown): void;
  get(id: string): unknown;
  delete(id: string): void;
};

beforeAll(async () => {
  const mod = await import('../src/server.js');
  shutdown = mod.__test__.shutdownForTest as never;
  activeSessions = mod.__test__.activeSessions as never;
  fs.rmSync(checkpointPath(), { force: true });
});

afterAll(() => {
  fs.rmSync(tmpDataDir, { recursive: true, force: true });
  delete process.env.ORBITDECK_DATA_DIR;
});

function makeSessionObj(roomId: string) {
  const now = Date.now();
  return {
    roomId,
    scenarioId: 'SCN-ADCS-01',
    spacecraftId: 'pixxel-firefly-01',
    createdBy: 'SRV-SHUTDOWN-OP',
    sessionStartTime: now - 1000,
    createdAt: now - 1000,
    traineeSocketIds: [],
    activeFaults: [],
    journalSeq: 1,
    journalReaders: new Set<string>(['SRV-SHUTDOWN-OP']),
    journal: {
      roomId,
      scenarioId: 'SCN-ADCS-01',
      spacecraftId: 'pixxel-firefly-01',
      startedAt: now - 1000,
      lastActivityAt: now - 1000,
      events: [],
      mirrors: [],
      chainHead: 'GENESIS',
    },
  };
}

describe('SRV-SHUTDOWN-1 — shutdown persists the checkpoint before exiting', () => {
  it('the checkpoint file is durable BEFORE process.exit fires', async () => {
    // Arrange: one live room in the in-memory store, no checkpoint on disk.
    const roomId = 'shutdown-checkpoint-room';
    activeSessions.set(roomId, makeSessionObj(roomId));
    fs.rmSync(checkpointPath(), { force: true });
    expect(fs.existsSync(checkpointPath())).toBe(false);

    // Spy on process.exit: record the on-disk checkpoint state at the exact
    // instant the server decides to die, then no-op (do not actually exit —
    // the test asserts, and the vitest fork tears the process down on its own).
    let exitResolve: (s: { fileExists: boolean; contents: string }) => void;
    const exitCalled = new Promise<{ fileExists: boolean; contents: string }>((r) => {
      exitResolve = r;
    });
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((_code?: number) => {
      const fileExists = fs.existsSync(checkpointPath());
      const contents = fileExists ? fs.readFileSync(checkpointPath(), 'utf8') : '';
      exitResolve({ fileExists, contents });
    }) as never);

    try {
      // Drive shutdown. It may return void (the defect) or a promise; either
      // way the exit happens inside the close callbacks, so we wait on the
      // exit spy, not on shutdown's return value.
      void shutdown('SIGTERM');
      const stateAtExit = await exitCalled;

      // THE regression assertion: at the moment the process exits, the
      // last-known-good checkpoint must ALREADY be on disk — otherwise the
      // boot-time restore finds nothing and every room is lost on restart.
      expect(stateAtExit.fileExists, 'checkpoint file must exist before process.exit fires')
        .toBe(true);
      const parsed = JSON.parse(stateAtExit.contents) as {
        reason?: string;
        sessions?: Record<string, string>;
      };
      expect(parsed.reason).toBe('shutdown');
      expect(Object.keys(parsed.sessions ?? {})).toContain(roomId);
    } finally {
      exitSpy.mockRestore();
      activeSessions.delete(roomId);
      fs.rmSync(checkpointPath(), { force: true });
    }
  });
});
