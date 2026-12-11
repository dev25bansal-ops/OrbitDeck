/**
 * xAPI statement emitter contract (src/shared/xapiStatements.ts).
 *
 * Pins the scout spec's decisions:
 *  - MP room journal: actor/role/ts verbatim; facilitator-intervened ONLY
 *    from instructor rows; session rows emit nothing.
 *  - AAR: scenario-started + scenario-completed; success mapping
 *    (Recovered → true; Mission Impaired / Loss of Vehicle → false); scaled
 *    score = clamp(score/100); ISO-8601 duration COMPUTED from
 *    durationSeconds; revision context from the step-2 AAR identity fields;
 *    successAssessment joined into extensions when present.
 *  - Alarms: raised/ack/clear from AlarmItem stamps directly; ack latency in
 *    result.duration (ISO) only when both stamps exist.
 *  - Purity: inputs deep-frozen, never mutated; same input → same ids/bytes.
 *  - Solo rows: account-IFI placeholder actor ALWAYS paired with
 *    soloActorAbsent: true (Option B — strictly LRS-shaped actors, the flag
 *    discloses no real identity stands behind them).
 *    context.platform is omitted (no build/version constant exists — never
 *    invented).
 */
import { describe, expect, it } from 'vitest';
import {
  aarRecordToStatements,
  alarmItemsToStatements,
  deterministicStatementId,
  isoDurationFromSeconds,
  missionEventsToStatements,
  roomJournalToStatements,
  XAPI_ACCOUNT_HOME,
  XAPI_EXT_NS,
  XAPI_VERB_NS,
  type AarRecordLike,
  type AlarmItemLike,
  type MissionEventLike,
} from '@shared/xapiStatements';
import type { RoomJournal } from '@shared/missionJournal';

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

const EXT_SOLO = `${XAPI_EXT_NS}soloActorAbsent`;
const EXT_ROLE = `${XAPI_EXT_NS}role`;
/** Reserved placeholder account name — never mintable by skillsAgent. */
const SOLO_ACCOUNT_NAME = 'solo-operator-anonymous';

function makeJournal(): RoomJournal {
  return {
    roomId: 'room-1',
    scenarioId: 'SCN-ADCS-01',
    spacecraftId: 'model-1',
    startedAt: 1_700_000_000_000,
    lastActivityAt: 1_700_000_240_000,
    chainHead: 'abc',
    events: [
      { seq: 1, ts: 1_700_000_010_000, kind: 'session', actor: 'op-1', role: 'trainee', label: 'session opened' },
      { seq: 2, ts: 1_700_000_020_000, kind: 'inject', actor: 'instructor-1', role: 'instructor', faultType: 'RW2_BEARING_DEGRADATION', intensity: 0.7 },
      { seq: 3, ts: 1_700_000_030_000, kind: 'command', actor: 'trainee-1', role: 'trainee', commandName: 'ADCS_SWITCH_WHEEL_SPARE' },
      { seq: 4, ts: 1_700_000_040_000, kind: 'clear', actor: 'instructor-1', role: 'instructor', faultType: 'RW2_BEARING_DEGRADATION' },
    ],
    mirrors: [],
  };
}

function makeAar(overrides: Partial<AarRecordLike> = {}): AarRecordLike {
  return {
    scenarioId: 'SCN-ADCS-01',
    scenarioTitle: 'RW2 Bearing Degradation',
    startTime: 1_700_000_000_000,
    endTime: 1_700_000_125_500,
    durationSeconds: 125.5,
    status: 'Recovered',
    score: 87,
    stepsCompleted: 4,
    totalSteps: 4,
    certNumber: 'OD-CERT-123456-TN26',
    successAssessment: 'met-all-criteria',
    profileId: 'profile-cubesat-1',
    profileSchemaVersion: 1,
    spacecraftModelId: 'model-1',
    scenarioPackId: 'pack-9',
    scenarioSourceHash: 'deadbeefcafe',
    ...overrides,
  };
}

function makeAlarm(overrides: Partial<AlarmItemLike> = {}): AlarmItemLike {
  return {
    id: 'alarm-42',
    timestamp: 1_700_000_100_000,
    subsystem: 'adcs',
    component: 'RW2',
    severity: 'critical',
    title: 'RW2 bearing degradation',
    message: 'bearing current rising',
    acknowledged: false,
    cleared: false,
    ...overrides,
  };
}

describe('isoDurationFromSeconds (computed, never approximated)', () => {
  it('formats the PT forms the spec pins', () => {
    expect(isoDurationFromSeconds(0)).toBe('PT0S');
    expect(isoDurationFromSeconds(12.5)).toBe('PT12.5S');
    expect(isoDurationFromSeconds(90)).toBe('PT1M30S');
    expect(isoDurationFromSeconds(3661.25)).toBe('PT1H1M1.25S');
  });

  it('omits (undefined) for non-finite or negative input', () => {
    expect(isoDurationFromSeconds(Number.NaN)).toBeUndefined();
    expect(isoDurationFromSeconds(-5)).toBeUndefined();
  });
});

describe('roomJournalToStatements', () => {
  it('maps inject to fault-injected with actor/role/ts verbatim', () => {
    const statements = roomJournalToStatements(makeJournal());
    const fault = statements.find((s) => s.verb.id === `${XAPI_VERB_NS}fault-injected`);
    expect(fault).toBeDefined();
    expect(fault?.actor.name).toBe('instructor-1-room');
    expect(fault?.actor.account?.name).toBe('instructor-1-room');
    expect(fault?.timestamp).toBe(new Date(1_700_000_020_000).toISOString());
    expect(fault?.object.id).toBe('https://orbitdeck.dev/xapi/activities/fault/RW2_BEARING_DEGRADATION');
    expect(fault?.context?.extensions?.[EXT_ROLE]).toBe('instructor');
    expect(fault?.context?.extensions?.[`${XAPI_EXT_NS}roomId`]).toBe('room-1');
    expect(fault?.context?.extensions?.[`${XAPI_EXT_NS}journalSeq`]).toBe(2);
  });

  it('emits facilitator-intervened ONLY from instructor rows, and nothing for session rows', () => {
    const statements = roomJournalToStatements(makeJournal());
    const facilitator = statements.filter((s) => s.verb.id === `${XAPI_VERB_NS}facilitator-intervened`);
    // inject (seq 2) + clear (seq 4) are instructor rows; seq 1 is session (skipped), seq 3 is trainee.
    expect(facilitator).toHaveLength(2);
    expect(statements).toHaveLength(5); // inject + facilitator, command, clear + facilitator
    expect(statements.map((s) => s.timestamp)).not.toContain(new Date(1_700_000_010_000).toISOString());
  });

  it('marks command-executed success:true (room journals record applied commands)', () => {
    const statements = roomJournalToStatements(makeJournal());
    const command = statements.find((s) => s.verb.id === `${XAPI_VERB_NS}command-executed`);
    expect(command?.result?.success).toBe(true);
    expect(command?.object.id).toBe('https://orbitdeck.dev/xapi/activities/command/ADCS_SWITCH_WHEEL_SPARE');
    expect(command?.actor.name).toBe('trainee-1-room');
  });
});

describe('missionEventsToStatements (solo)', () => {
  const events: MissionEventLike[] = [
    { seq: 7, wallClockMs: 1_700_000_050_000, kind: 'inject', faultType: 'BATTERY_CELL2_THERMAL_RUNAWAY', intensity: 0.5, label: 'Instructor panel' },
    { seq: 8, wallClockMs: 1_700_000_060_000, kind: 'command', commandName: 'EPS_LOAD_SHED_NONESSENTIAL', label: 'EPS_LOAD_SHED_NONESSENTIAL' },
  ];
  const ctx = { scenarioId: 'SCN-EPS-02', revision: 'pack-rev-3' };

  it('pairs the solo placeholder actor (account IFI) with the soloActorAbsent flag on every statement', () => {
    const statements = missionEventsToStatements(events, ctx);
    expect(statements).toHaveLength(2);
    for (const s of statements) {
      expect(s.actor.name).toBe('solo-operator');
      expect(s.actor.account).toEqual({ homePage: XAPI_ACCOUNT_HOME, name: SOLO_ACCOUNT_NAME });
      expect(s.context?.extensions?.[EXT_SOLO]).toBe(true);
      expect(s.context?.revision).toBe('pack-rev-3');
      expect(s.context?.platform).toBeUndefined();
    }
  });

  it('never mints facilitator-intervened from solo rows and never emits success:false', () => {
    const statements = missionEventsToStatements(events, ctx);
    expect(statements.some((s) => s.verb.id === `${XAPI_VERB_NS}facilitator-intervened`)).toBe(false);
    const command = statements.find((s) => s.verb.id === `${XAPI_VERB_NS}command-executed`);
    expect(command?.result?.success).toBe(true);
  });

  it('keeps the placeholder IFI in a reserved sub-namespace no room actor can mint', () => {
    const solo = missionEventsToStatements(events, ctx)[0];
    expect(solo.actor.account?.name).toBe(SOLO_ACCOUNT_NAME);
    const journal: RoomJournal = {
      ...makeJournal(),
      events: [
        { seq: 1, ts: 1_700_000_020_000, kind: 'inject', actor: 'solo-operator', role: 'trainee', faultType: 'RW2_BEARING_DEGRADATION' },
        { seq: 2, ts: 1_700_000_030_000, kind: 'command', actor: SOLO_ACCOUNT_NAME, role: 'trainee', commandName: 'ADCS_SWITCH_WHEEL_SPARE' },
      ],
    };
    const room = roomJournalToStatements(journal);
    expect(room).toHaveLength(2);
    // A room actor literally named 'solo-operator' is NOT the placeholder IFI
    // (finding 1: every gateway actor is suffixed '-room', injectively).
    expect(room[0].actor.account).toEqual({ homePage: XAPI_ACCOUNT_HOME, name: 'solo-operator-room' });
    expect(room[0].actor.account).not.toEqual(solo.actor.account);
    // Even the reserved name itself is suffixed by skillsAgent — never minted verbatim.
    expect(room[1].actor.account?.name).toBe('solo-operator-anonymous-room');
    expect(room[1].actor.account).not.toEqual(solo.actor.account);
    // Room statements never carry the solo disclosure flag.
    for (const s of room) expect(s.context?.extensions?.[EXT_SOLO]).toBeUndefined();
  });
});

describe('aarRecordToStatements', () => {
  it('synthesizes started + completed with decided success/score/duration/revision mapping', () => {
    const [started, completed] = aarRecordToStatements(makeAar());
    expect(started.verb.id).toBe(`${XAPI_VERB_NS}scenario-started`);
    expect(started.timestamp).toBe(new Date(1_700_000_000_000).toISOString());
    expect(completed.verb.id).toBe(`${XAPI_VERB_NS}scenario-completed`);
    expect(completed.timestamp).toBe(new Date(1_700_000_125_500).toISOString());
    expect(completed.object.id).toBe('https://orbitdeck.dev/xapi/activities/scenario/SCN-ADCS-01');
    // success mapping: Recovered → true
    expect(completed.result?.success).toBe(true);
    // score: 87/100 → scaled 0.87
    expect(completed.result?.score?.scaled).toBe(0.87);
    // duration: 125.5s computed → PT2M5.5S
    expect(completed.result?.duration).toBe('PT2M5.5S');
    // revision: scenarioSourceHash wins (else scenarioPackId)
    expect(completed.context?.revision).toBe('deadbeefcafe');
    expect(completed.context?.platform).toBeUndefined();
    // successAssessment joined into extensions
    expect(completed.result?.extensions?.[`${XAPI_EXT_NS}successAssessment`]).toBe('met-all-criteria');
    expect(completed.result?.extensions?.[`${XAPI_EXT_NS}status`]).toBe('Recovered');
    // solo honesty: no operator identity on an AAR → flagged account-IFI placeholder
    expect(completed.actor.name).toBe('solo-operator');
    expect(completed.actor.account).toEqual({ homePage: XAPI_ACCOUNT_HOME, name: SOLO_ACCOUNT_NAME });
    expect(started.actor.account).toEqual({ homePage: XAPI_ACCOUNT_HOME, name: SOLO_ACCOUNT_NAME });
    expect(completed.context?.extensions?.[EXT_SOLO]).toBe(true);
    expect(started.context?.extensions?.[EXT_SOLO]).toBe(true);
  });

  it('maps Mission Impaired / Loss of Vehicle to success:false and clamps the scaled score', () => {
    const impaired = aarRecordToStatements(makeAar({ status: 'Mission Impaired', score: 99 }))[1];
    expect(impaired.result?.success).toBe(false);
    expect(impaired.result?.score?.scaled).toBe(0.99);
    const lost = aarRecordToStatements(makeAar({ status: 'Loss of Vehicle', score: 150 }))[1];
    expect(lost.result?.success).toBe(false);
    expect(lost.result?.score?.scaled).toBe(1); // clamped 0..1
    const negative = aarRecordToStatements(makeAar({ status: 'Loss of Vehicle', score: -10 }))[1];
    expect(negative.result?.score?.scaled).toBe(0);
  });

  it('omits result.score for a non-finite score instead of emitting NaN', () => {
    const completed = aarRecordToStatements(makeAar({ score: Number.NaN }))[1];
    expect(completed.result?.score).toBeUndefined();
    expect(JSON.stringify(completed)).not.toContain('null');
  });

  it('falls back revision to scenarioPackId, then omits it', () => {
    const byPack = aarRecordToStatements(makeAar({ scenarioSourceHash: undefined }))[1];
    expect(byPack.context?.revision).toBe('pack-9');
    const bare = aarRecordToStatements(makeAar({ scenarioSourceHash: undefined, scenarioPackId: undefined, profileId: undefined, profileSchemaVersion: undefined, spacecraftModelId: undefined }))[1];
    expect(bare.context?.revision).toBeUndefined();
  });
});

describe('alarmItemsToStatements', () => {
  const ctx = { scenarioId: 'SCN-ADCS-01' };

  it('emits raised/acknowledged/cleared with ack latency in result.duration (ISO)', () => {
    const item = makeAlarm({
      acknowledgedAt: 1_700_000_112_500, // +12.5s after raise
      clearedAt: 1_700_000_200_000,
      acknowledged: true,
      cleared: true,
    });
    const statements = alarmItemsToStatements([item], ctx);
    expect(statements.map((s) => s.verb.id)).toEqual([
      `${XAPI_VERB_NS}alarm-raised`,
      `${XAPI_VERB_NS}alarm-acknowledged`,
      `${XAPI_VERB_NS}alarm-cleared`,
    ]);
    const ack = statements[1];
    expect(ack.result?.duration).toBe('PT12.5S');
    expect(ack.timestamp).toBe(new Date(1_700_000_112_500).toISOString());
    expect(statements[0].timestamp).toBe(new Date(1_700_000_100_000).toISOString());
    expect(statements[2].timestamp).toBe(new Date(1_700_000_200_000).toISOString());
    for (const s of statements) {
      expect(s.actor.name).toBe('solo-operator');
      expect(s.actor.account).toEqual({ homePage: XAPI_ACCOUNT_HOME, name: SOLO_ACCOUNT_NAME });
      expect(s.context?.extensions?.[EXT_SOLO]).toBe(true);
      expect(s.object.id).toBe('https://orbitdeck.dev/xapi/activities/alarm/alarm-42');
    }
  });

  it('omits the ack statement (and its duration) when the ack stamp is absent', () => {
    const statements = alarmItemsToStatements([makeAlarm()], ctx);
    expect(statements.map((s) => s.verb.id)).toEqual([`${XAPI_VERB_NS}alarm-raised`]);
    expect(statements[0].result).toBeUndefined();
  });
});

describe('skillsAgent injective mapping (finding 1: non-injective suffix)', () => {
  it('maps distinct gateway actors to distinct IFIs and never mints the placeholder', () => {
    const gatewayActors = [
      'solo-operator-anonymous',
      'solo-operator-anonymous-room',
      'solo-operator-anonymous-room-room',
      'Solo-Operator-Anonymous',
      ' solo-operator-anonymous ',
      'solo-operator',
      'instructor-1',
    ];
    const journal: RoomJournal = {
      ...makeJournal(),
      events: gatewayActors.map((actor, i) => ({
        seq: i + 1,
        ts: 1_700_000_020_000 + i * 1000,
        kind: 'command' as const,
        actor,
        role: 'trainee' as const,
        commandName: 'ADCS_SWITCH_WHEEL_SPARE',
      })),
    };
    const room = roomJournalToStatements(journal);
    expect(room).toHaveLength(gatewayActors.length);
    const accountNames = room.map((s) => s.actor.account?.name);
    // Injective: no two distinct gateway actors share an IFI name.
    expect(new Set(accountNames).size).toBe(gatewayActors.length);
    expect(accountNames[0]).toBe('solo-operator-anonymous-room');
    expect(accountNames[1]).toBe('solo-operator-anonymous-room-room');
    // The reserved placeholder IFI is unmintable from any gateway string.
    for (const name of accountNames) expect(name).not.toBe(SOLO_ACCOUNT_NAME);
  });
});

describe('determinism, idempotence, purity', () => {
  it('same input → same ids and byte-identical output across all four emitters', () => {
    const journal = makeJournal();
    const aar = makeAar();
    const alarms = [makeAlarm({ acknowledgedAt: 1_700_000_112_500, acknowledged: true })];
    const events: MissionEventLike[] = [
      { seq: 1, wallClockMs: 1_700_000_050_000, kind: 'inject', faultType: 'X_FAULT', label: 'panel' },
    ];
    const ctx = { scenarioId: 'SCN-ADCS-01', revision: 'rev-1' };
    const run = () => JSON.stringify([
      roomJournalToStatements(journal),
      missionEventsToStatements(events, ctx),
      alarmItemsToStatements(alarms, ctx),
      aarRecordToStatements(aar),
    ]);
    expect(run()).toBe(run());
    expect(deterministicStatementId('k')).toBe(deterministicStatementId('k'));
    expect(deterministicStatementId('k')).not.toBe(deterministicStatementId('k2'));
    expect(deterministicStatementId('shape')).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it('never mutates inputs (deep-frozen evidence still emits cleanly)', () => {
    const journal = deepFreeze(makeJournal());
    const aar = deepFreeze(makeAar());
    const alarms = deepFreeze([makeAlarm({ acknowledgedAt: 1_700_000_112_500 })]);
    const events = deepFreeze<MissionEventLike[]>([
      { seq: 3, wallClockMs: 1_700_000_050_000, kind: 'command', commandName: 'CMD_X', label: 'CMD_X' },
    ]);
    const ctx = deepFreeze({ scenarioId: 'SCN-1', revision: 'rev-9' });
    expect(() => {
      roomJournalToStatements(journal);
      missionEventsToStatements(events, ctx);
      alarmItemsToStatements(alarms, ctx);
      aarRecordToStatements(aar);
    }).not.toThrow();
    // Frozen inputs unchanged: timestamps/fields verbatim after emission.
    expect(journal.events[1].faultType).toBe('RW2_BEARING_DEGRADATION');
    expect(aar.score).toBe(87);
    expect(alarms[0].id).toBe('alarm-42');
  });
});
