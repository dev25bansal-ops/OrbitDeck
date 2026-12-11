/**
 * Evidence pack step 3 — the CONSOLE producer: `twinStore.handleScenarioComplete`
 * stamps `journalSnapshot` from the run's mission journal.
 *
 * Pins:
 *  - inject + command + clear land in the snapshot in order, with BOTH clocks
 *    (mission time + wall clock) matching the live journal;
 *  - events after completion are NOT in the snapshot (it is a snapshot);
 *  - a REFUSED inject (profile gate, faultRouting `faultSelectionProblem`)
 *    is absent — the gate refuses BEFORE the journal write (twinStore.ts
 *    injectFault chokepoint), so there is no mutation to evidence;
 *  - hosting/following (multiplayer room) ⇒ NO snapshot: the server's
 *    RoomJournal is authoritative there, and a follower's local labels leak
 *    other seats' actor names.
 *
 * Harness mirrors injectFaultProfileGate.test.tsx / twinStoreSuccessAssessment
 * .test.ts: singleton store, socketService + scenarioPackService mocked,
 * profile compiled-and-activated for the refusal case. The 1500 ms boot-fault
 * timer is disarmed so the journal starts clean.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { parse } from 'yaml';

vi.mock('../../src/services/socketService', () => ({
  onMirrorState: () => () => {},
  onHostCommand: () => () => {},
  onRemoteEffect: () => () => {},
  onRoomError: () => () => {},
  onRoomConnectionChange: () => () => {},
  sendHostState: () => {},
  sendHostRelease: () => {},
  getJoinedRoomId: () => null,
}));

vi.mock('../../src/services/scenarioPackService', () => ({
  loadScenarioPacks: () => Promise.resolve({ ok: false, scenarios: [], error: 'offline' }),
}));

const { twinStore } = await import('../../src/state/twinStore');
const { setActiveProfile } = await import('../../src/data/channelResolver');
const { compileSpacecraftProfile } = await import('../../src/data/spacecraftProfile');

/** Activate a profile admitting exactly `enabled`; assert it compiled clean. */
function activate(enabled: readonly string[]): void {
  const yamlText = `
schemaVersion: 1
id: journal-snapshot-test
name: Journal Snapshot Test Spacecraft
channels:
  - id: journal-snapshot-test-channel
    title: SNAPSHOT TEST
    unit: ""
    range: { min: 0, max: 1 }
faults:
  enabled: [${enabled.join(', ')}]
`;
  const result = compileSpacecraftProfile(parse(yamlText));
  expect(result.problems, JSON.stringify(result.problems)).toEqual([]);
  expect(result.profile).not.toBeNull();
  setActiveProfile(result.profile);
}

function clearToasts(): void {
  document.getElementById('orbitdeck-toast-root')?.remove();
}

beforeEach(() => {
  vi.useFakeTimers();
  twinStore.stopTicker();
  twinStore.disarmStartupFault();
  twinStore.disarmScenarioFault();
  // Clean journal baseline for THIS test only: the singleton's buffer is
  // shared across the file, so reset it via the production boundaries —
  // switch spacecraft (clears journal + seq), then re-select the active
  // scenario so the run context is the default scenario again. A `clear`
  // event from a PRIOR test would otherwise pollute the kind sequence below.
  twinStore.setAarRecord(null);
  const scenario = twinStore.getActiveScenario();
  twinStore.handleSelectScenario(scenario);
  clearToasts();
});

afterEach(() => {
  twinStore.stopHosting();
  twinStore.stopFollowing();
  twinStore.stopTicker();
  twinStore.disarmStartupFault();
  twinStore.disarmScenarioFault();
  twinStore.clearAllFaults();
  setActiveProfile(null);
  clearToasts();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('console producer — journalSnapshot on the AAR record', () => {
  it('inject + command + clear → snapshot kinds/order/clocks match the live journal', async () => {
    twinStore.injectFault('RW2_BEARING_DEGRADATION', 0.8);
    const cmdResult = await twinStore.executeCommand('ADCS_SWITCH_WHEEL_SPARE', { wheel: 4 });
    expect(cmdResult.success).toBe(true);
    twinStore.clearAllFaults();

    const journal = twinStore.getMissionEventJournal();
    expect(journal.map((e) => e.kind)).toEqual(['inject', 'command', 'clear']);

    twinStore.handleScenarioComplete({ elapsedSeconds: 90, stepCompletions: [8], rejectedCommands: 0 });
    const record = twinStore.getAarRecord()!;
    const snap = record.journalSnapshot;
    expect(snap).toBeDefined();
    expect(snap!.version).toBe(1);
    expect(snap!.truncated).toBe(false);
    expect(snap!.omittedCount).toBe(0);
    expect(snap!.events.map((e) => e.kind)).toEqual(['inject', 'command', 'clear']);
    // Both clocks + identity match the live journal event-for-event.
    for (let i = 0; i < journal.length; i++) {
      expect(snap!.events[i]!.seq).toBe(journal[i]!.seq);
      expect(snap!.events[i]!.atMissionTimeSeconds).toBe(journal[i]!.atMissionTimeSeconds);
      expect(snap!.events[i]!.wallClockMs).toBe(journal[i]!.wallClockMs);
    }
    expect(snap!.events[0]!.faultType).toBe('RW2_BEARING_DEGRADATION');
    expect(snap!.events[1]!.commandName).toBe('ADCS_SWITCH_WHEEL_SPARE');
    expect(snap!.events[1]!.parameters).toEqual({ wheel: 4 });
  });

  it('post-completion events are absent (the snapshot is taken at completion)', () => {
    twinStore.injectFault('RW2_BEARING_DEGRADATION', 0.8);
    twinStore.handleScenarioComplete({ elapsedSeconds: 60, stepCompletions: [8], rejectedCommands: 0 });
    const seqsAtCompletion = twinStore.getAarRecord()!.journalSnapshot!.events.map((e) => e.seq);

    twinStore.clearAllFaults();
    twinStore.injectFault('BATTERY_CELL2_THERMAL_RUNAWAY', 1.0);

    const record = twinStore.getAarRecord()!;
    expect(record.journalSnapshot!.events.map((e) => e.seq)).toEqual(seqsAtCompletion);
    expect(record.journalSnapshot!.events.some((e) => e.faultType === 'BATTERY_CELL2_THERMAL_RUNAWAY')).toBe(false);
  });

  it('REFUSED injects are absent — the profile gate refuses before the journal write', () => {
    activate(['RW2_BEARING_DEGRADATION']);
    twinStore.injectFault('BATTERY_CELL2_THERMAL_RUNAWAY', 1.0); // refused by the gate
    twinStore.injectFault('RW2_BEARING_DEGRADATION', 0.5); // admitted

    twinStore.handleScenarioComplete({ elapsedSeconds: 60, stepCompletions: [8], rejectedCommands: 0 });
    const snap = twinStore.getAarRecord()!.journalSnapshot;
    expect(snap).toBeDefined();
    expect(snap!.events.some((e) => e.faultType === 'BATTERY_CELL2_THERMAL_RUNAWAY')).toBe(false);
    expect(snap!.events.some((e) => e.faultType === 'RW2_BEARING_DEGRADATION')).toBe(true);
  });

  it('hosting ⇒ no journalSnapshot (the server RoomJournal is authoritative in a room)', () => {
    twinStore.injectFault('RW2_BEARING_DEGRADATION', 0.8);
    twinStore.startHosting();
    try {
      expect(twinStore.isHosting()).toBe(true);
      twinStore.handleScenarioComplete({ elapsedSeconds: 60, stepCompletions: [8], rejectedCommands: 0 });
      const record = twinStore.getAarRecord()!;
      // Present-but-undefined: JSON.stringify drops the key, so the persisted /
      // hashed bytes are identical to a pre-step-3 record (omission doctrine).
      expect(record.journalSnapshot).toBeUndefined();
      expect(JSON.stringify(record)).not.toContain('journalSnapshot');
    } finally {
      twinStore.stopHosting();
    }
  });

  it('following ⇒ no journalSnapshot (follower labels leak actor names; room journal rules)', () => {
    twinStore.injectFault('RW2_BEARING_DEGRADATION', 0.8);
    twinStore.startFollowing();
    try {
      expect(twinStore.isFollowing()).toBe(true);
      twinStore.handleScenarioComplete({ elapsedSeconds: 60, stepCompletions: [8], rejectedCommands: 0 });
      const record = twinStore.getAarRecord()!;
      // Present-but-undefined: JSON.stringify drops the key, so the persisted /
      // hashed bytes are identical to a pre-step-3 record (omission doctrine).
      expect(record.journalSnapshot).toBeUndefined();
      expect(JSON.stringify(record)).not.toContain('journalSnapshot');
    } finally {
      twinStore.stopFollowing();
    }
  });

  it('snapshotting does not mutate the live journal (projection copies)', () => {
    twinStore.injectFault('RW2_BEARING_DEGRADATION', 0.8, { rampSeconds: 30 });
    const before = JSON.stringify(twinStore.getMissionEventJournal());
    twinStore.handleScenarioComplete({ elapsedSeconds: 60, stepCompletions: [8], rejectedCommands: 0 });
    expect(JSON.stringify(twinStore.getMissionEventJournal())).toBe(before);
    // Direct store read used by the campaign slice path.
    expect(twinStore.twin.getMissionEventJournal().length).toBeGreaterThan(0);
  });

  it('a1925c02 #2: follow → leave → solo complete stamps ONLY current-epoch (solo) events — no [Room] labels', () => {
    // Solo event before entering the room (epoch N).
    twinStore.injectFault('RW2_BEARING_DEGRADATION', 0.8);
    const soloSeq = twinStore.getMissionEventJournal().at(-1)!.seq;
    // Follow epoch: a room-labelled event lands in the local journal.
    twinStore.startFollowing();
    twinStore.injectFault('BATTERY_CELL2_THERMAL_RUNAWAY', 1.0);
    const roomSeq = twinStore.getMissionEventJournal().at(-1)!.seq;
    // Leave the room (epoch bumps again), then a fresh solo event.
    twinStore.stopFollowing();
    twinStore.clearAllFaults();
    const soloAfterSeq = twinStore.getMissionEventJournal().at(-1)!.seq;

    twinStore.handleScenarioComplete({ elapsedSeconds: 60, stepCompletions: [8], rejectedCommands: 0 });
    const snap = twinStore.getAarRecord()!.journalSnapshot;
    expect(snap).toBeDefined();
    const seqs = snap!.events.map((e) => e.seq);
    // Only the post-leave solo event — neither the pre-room solo event nor the
    // room-epoch event crosses the mode boundary into the signed record.
    expect(seqs).toEqual([soloAfterSeq]);
    expect(seqs).not.toContain(roomSeq);
    expect(seqs).not.toContain(soloSeq);
    expect(JSON.stringify(snap)).not.toContain('[Room]');
  });

  it('a1925c02 #2: pure-solo run still stamps the whole journal (epoch never bumped)', () => {
    twinStore.injectFault('RW2_BEARING_DEGRADATION', 0.8);
    twinStore.clearAllFaults();
    twinStore.handleScenarioComplete({ elapsedSeconds: 60, stepCompletions: [8], rejectedCommands: 0 });
    const snap = twinStore.getAarRecord()!.journalSnapshot;
    expect(snap!.events.map((e) => e.kind)).toEqual(['inject', 'clear']);
  });
});
