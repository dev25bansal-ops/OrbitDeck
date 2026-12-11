/**
 * xAPI validator contract (src/shared/xapiValidation.ts).
 *
 * Positive: every statement the real emitter produces from representative
 * room-journal / solo mission / AAR / alarm fixtures validates clean — this
 * is the emitter-parity pin, now also a conformance proof: solo actors carry
 * an account IFI (Option B), so a strict LRS would accept every fixture.
 *
 * Negative: one pin per MUST rule, asserting the exact greppable problem
 * strings ("<path>: <expectation>") the validator emits.
 *
 * Timestamps use an injected `nowMs` (1700000300000) so the future-check is
 * deterministic; emitter fixtures sit at/just-before that instant.
 */
import { describe, expect, it } from 'vitest';
import {
  aarRecordToStatements,
  alarmItemsToStatements,
  missionEventsToStatements,
  roomJournalToStatements,
  type AarRecordLike,
  type AlarmItemLike,
  type MissionEventLike,
} from '@shared/xapiStatements';
import type { RoomJournal } from '@shared/missionJournal';
import { validateStatement, validateStatementBatch } from '@shared/xapiValidation';

const NOW_MS = 1_700_000_300_000;
const VALID_ID = '3f8a1c2e-4b6d-4e5f-a7c8-9d0e1f2a3b4c'; // RFC4122 variant-2, version 4
const VALID_ID_2 = '7c9e6679-7425-40de-944b-e07fc1f90ae7'; // version 4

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

function emitterFixtures(): unknown[] {
  const room = roomJournalToStatements(makeJournal());
  const solo = missionEventsToStatements(
    [
      { seq: 7, wallClockMs: 1_700_000_050_000, kind: 'inject', faultType: 'BATTERY_CELL2_THERMAL_RUNAWAY', intensity: 0.5, label: 'Instructor panel' },
      { seq: 8, wallClockMs: 1_700_000_060_000, kind: 'command', commandName: 'EPS_LOAD_SHED_NONESSENTIAL', label: 'EPS_LOAD_SHED_NONESSENTIAL' },
      { seq: 9, wallClockMs: 1_700_000_070_000, kind: 'clear', faultType: 'BATTERY_CELL2_THERMAL_RUNAWAY', label: 'Instructor panel' },
    ],
    { scenarioId: 'SCN-EPS-02', revision: 'pack-rev-3' },
  );
  const aar = [
    ...aarRecordToStatements(makeAar()),
    ...aarRecordToStatements(makeAar({ scenarioId: 'SCN-EPS-02', status: 'Mission Impaired', score: 99 })),
    ...aarRecordToStatements(makeAar({ scenarioId: 'SCN-THERM-03', status: 'Loss of Vehicle', score: Number.NaN, scenarioSourceHash: undefined, scenarioPackId: undefined })),
  ];
  const alarms = alarmItemsToStatements(
    [makeAlarm({ acknowledgedAt: 1_700_000_112_500, clearedAt: 1_700_000_200_000, acknowledged: true, cleared: true }), makeAlarm({ id: 'alarm-43' })],
    { scenarioId: 'SCN-ADCS-01' },
  );
  return [...room, ...solo, ...aar, ...alarms];
}

interface MutableStmt {
  id?: unknown;
  actor?: unknown;
  verb?: unknown;
  object?: unknown;
  result?: unknown;
  context?: unknown;
  timestamp?: unknown;
  stored?: unknown;
  [key: string]: unknown;
}

function validBase(): { actor: Record<string, unknown>; verb: Record<string, unknown>; object: Record<string, unknown>; [key: string]: unknown } {
  return {
    id: VALID_ID,
    actor: { objectType: 'Agent', name: 'op-1', account: { homePage: 'https://orbitdeck.dev', name: 'op-1' } },
    verb: { id: 'https://orbitdeck.dev/xapi/verbs/command-executed', display: { 'en-US': 'executed command' } },
    object: { objectType: 'Activity', id: 'https://orbitdeck.dev/xapi/activities/command/ADCS_SWITCH_WHEEL_SPARE' },
    timestamp: '2023-11-14T22:13:20.000Z',
  };
}

function tampered(mutate: (stmt: MutableStmt) => void): unknown {
  const stmt = validBase() as MutableStmt;
  mutate(stmt);
  return stmt;
}

describe('emitter parity (positive)', () => {
  it('every statement the real emitter produces validates clean', () => {
    const fixtures = emitterFixtures();
    expect(fixtures.length).toBeGreaterThan(0);
    for (const stmt of fixtures) {
      expect(validateStatement(stmt, { nowMs: NOW_MS })).toEqual({ ok: true, problems: [] });
    }
  });

  it('emitter fixtures validate clean as a batch', () => {
    expect(validateStatementBatch(emitterFixtures(), { nowMs: NOW_MS })).toEqual({ ok: true, problems: [] });
  });

  it('round-trip: JSON-parsed emitter output still validates clean', () => {
    const parsed = JSON.parse(JSON.stringify(emitterFixtures())) as unknown[];
    expect(validateStatementBatch(parsed, { nowMs: NOW_MS }).ok).toBe(true);
  });

  it('validates the hand-built base statement clean', () => {
    expect(validateStatement(validBase(), { nowMs: NOW_MS })).toEqual({ ok: true, problems: [] });
  });

  it('accepts objectType absent (Activity default) and the optional fields', () => {
    const stmt = tampered((s) => {
      s.object = { id: 'https://example.com/activity/x' };
      s.stored = '2023-11-14T22:14:00.000Z';
      s.context = { revision: 'rev-1', platform: 'OrbitDeck' };
      s.result = { success: true, completion: false, score: { scaled: 0.5, raw: 50, min: 0, max: 100 }, duration: 'PT1H2M3S' };
    });
    expect(validateStatement(stmt, { nowMs: NOW_MS })).toEqual({ ok: true, problems: [] });
  });

  it('accepts a well-formed voiding statement (StatementRef object)', () => {
    const stmt = tampered((s) => {
      s.verb = { id: 'https://adlnet.gov/expapi/verbs/voided' };
      s.object = { objectType: 'StatementRef', id: VALID_ID_2 };
    });
    expect(validateStatement(stmt, { nowMs: NOW_MS })).toEqual({ ok: true, problems: [] });
  });

  it('accepts a SubStatement object (recursive statement)', () => {
    const inner = validBase();
    inner.id = VALID_ID_2;
    const stmt = tampered((s) => {
      s.object = { objectType: 'SubStatement', ...inner };
    });
    expect(validateStatement(stmt, { nowMs: NOW_MS })).toEqual({ ok: true, problems: [] });
  });

  it('accepts Group actors with a member list and Agent objects', () => {
    const groupActor = tampered((s) => {
      s.actor = {
        objectType: 'Group',
        name: 'crew-1',
        mbox: 'mailto:crew-1@orbitdeck.dev',
        member: [{ objectType: 'Agent', mbox: 'mailto:op-1@orbitdeck.dev' }],
      };
    });
    expect(validateStatement(groupActor, { nowMs: NOW_MS })).toEqual({ ok: true, problems: [] });

    const agentObject = tampered((s) => {
      s.object = { objectType: 'Agent', mbox: 'mailto:op-2@orbitdeck.dev' };
    });
    expect(validateStatement(agentObject, { nowMs: NOW_MS })).toEqual({ ok: true, problems: [] });
  });

  it('tolerates nulls inside extensions (explicitly allowed)', () => {
    const stmt = tampered((s) => {
      s.context = { extensions: { 'https://example.com/ext/note': null, 'https://example.com/ext/nested': { deep: null } } };
    });
    expect(validateStatement(stmt, { nowMs: NOW_MS })).toEqual({ ok: true, problems: [] });
  });
});

describe('structural MUSTs (negative)', () => {
  it('rejects missing actor / verb / object', () => {
    expect(validateStatement(tampered((s) => { delete s.actor; }))).toMatchObject({ ok: false });
    expect(validateStatement(tampered((s) => { delete s.actor; })).problems).toContain('actor: required');
    expect(validateStatement(tampered((s) => { delete s.verb; })).problems).toContain('verb: required');
    expect(validateStatement(tampered((s) => { delete s.object; })).problems).toContain('object: required');
  });

  it('rejects a verb.id that is missing, empty, non-string, or schemeless', () => {
    expect(validateStatement(tampered((s) => { s.verb = { display: { 'en-US': 'x' } }; })).problems).toContain('verb.id: required');
    expect(validateStatement(tampered((s) => { s.verb = { id: '' }; })).problems).toContain('verb.id: expected non-empty IRI with scheme');
    expect(validateStatement(tampered((s) => { s.verb = { id: 42 }; })).problems).toContain('verb.id: expected non-empty IRI with scheme');
    expect(validateStatement(tampered((s) => { s.verb = { id: 'voided' }; })).problems).toContain('verb.id: expected IRI with scheme');
  });

  it('rejects unknown objectType values', () => {
    const stmt = tampered((s) => { s.object = { objectType: 'Banana', id: 'https://example.com/x' }; });
    expect(validateStatement(stmt).problems).toContain('object.objectType: expected one of Activity, Agent, Group, SubStatement, StatementRef');
  });

  it('rejects a StatementRef whose id is not a UUID', () => {
    const stmt = tampered((s) => { s.object = { objectType: 'StatementRef', id: 'https://example.com/not-a-uuid' }; });
    expect(validateStatement(stmt).problems).toContain('object.id: expected UUID');
  });

  it('rejects a voiding verb whose object is not a StatementRef', () => {
    const stmt = tampered((s) => {
      s.verb = { id: 'https://adlnet.gov/expapi/verbs/voided' };
      s.object = { objectType: 'Activity', id: 'https://example.com/activity/x' };
    });
    expect(validateStatement(stmt).problems).toContain('object.objectType: voiding verb requires objectType StatementRef');
  });

  it('rejects a non-object statement root', () => {
    expect(validateStatement(null)).toEqual({ ok: false, problems: ['statement: expected object'] });
    expect(validateStatement('nope').ok).toBe(false);
    expect(validateStatement([validBase()]).ok).toBe(false);
  });
});

describe('agent IFI MUSTs (negative)', () => {
  const IFI_MSG = 'actor: expected exactly one IFI (mbox, mbox_sha1sum, openid, account), found ';

  it('rejects an actor with NO IFI (and no solo flag)', () => {
    const stmt = tampered((s) => { s.actor = { objectType: 'Agent', name: 'ghost' }; });
    expect(validateStatement(stmt).problems).toContain(`${IFI_MSG}0`);
  });

  it('rejects an actor with TWO IFIs', () => {
    const stmt = tampered((s) => {
      s.actor = { objectType: 'Agent', mbox: 'mailto:a@example.com', account: { homePage: 'https://example.com', name: 'a' } };
    });
    expect(validateStatement(stmt).problems).toContain(`${IFI_MSG}2`);
  });

  it('rejects a non-mailto mbox', () => {
    const stmt = tampered((s) => { s.actor = { objectType: 'Agent', mbox: 'a@example.com' }; });
    expect(validateStatement(stmt).problems).toContain('actor.mbox: expected mailto: IRI');
  });

  it('rejects account without homePage / name, or a schemeless homePage', () => {
    const noHome = tampered((s) => { s.actor = { objectType: 'Agent', account: { name: 'a' } }; });
    expect(validateStatement(noHome).problems).toContain('actor.account.homePage: required');
    const noName = tampered((s) => { s.actor = { objectType: 'Agent', account: { homePage: 'https://example.com' } }; });
    expect(validateStatement(noName).problems).toContain('actor.account.name: required');
    const badHome = tampered((s) => { s.actor = { objectType: 'Agent', account: { homePage: 'example.com', name: 'a' } }; });
    expect(validateStatement(badHome).problems).toContain('actor.account.homePage: expected IRI with scheme');
  });

  it('rejects Group members that carry no IFI', () => {
    const stmt = tampered((s) => {
      s.actor = { objectType: 'Group', mbox: 'mailto:crew@example.com', member: [{ objectType: 'Agent', name: 'ghost' }] };
    });
    expect(validateStatement(stmt).problems).toContain('actor.member[0]: expected exactly one IFI (mbox, mbox_sha1sum, openid, account), found 0');
  });

  it('rejects an actor whose objectType is neither Agent nor Group', () => {
    const stmt = tampered((s) => { s.actor = { objectType: 'Activity', id: 'https://example.com/x' }; });
    expect(validateStatement(stmt).problems).toContain('actor.objectType: expected Agent or Group');
  });

  it('rejects a zero-IFI solo-operator actor even with the soloActorAbsent flag (exemption removed)', () => {
    const flagged = tampered((s) => {
      s.actor = { objectType: 'Agent', name: 'solo-operator' };
      s.context = { extensions: { 'https://orbitdeck.dev/xapi/extensions/soloActorAbsent': true } };
    });
    expect(validateStatement(flagged, { nowMs: NOW_MS }).problems).toContain(`${IFI_MSG}0`);

    const nameOnly = tampered((s) => { s.actor = { objectType: 'Agent', name: 'solo-operator' }; });
    expect(validateStatement(nameOnly).problems).toContain(`${IFI_MSG}0`);

    const flagOnly = tampered((s) => {
      s.actor = { objectType: 'Agent', name: 'someone-else' };
      s.context = { extensions: { 'https://orbitdeck.dev/xapi/extensions/soloActorAbsent': true } };
    });
    expect(validateStatement(flagOnly).problems).toContain(`${IFI_MSG}0`);
  });

  it('accepts the account-shaped solo actor WITH the flag (the emitter Option B shape)', () => {
    const stmt = tampered((s) => {
      s.actor = {
        objectType: 'Agent',
        name: 'solo-operator',
        // Reserved placeholder sub-namespace (skillsAgent can never mint it).
        account: { homePage: 'https://orbitdeck.dev', name: 'solo-operator-anonymous' },
      };
      s.context = { extensions: { 'https://orbitdeck.dev/xapi/extensions/soloActorAbsent': true } };
    });
    expect(validateStatement(stmt, { nowMs: NOW_MS })).toEqual({ ok: true, problems: [] });
  });

  it('rejects a zero-IFI Group{solo-operator} actor with the flag, and a zero-IFI authority / context.instructor / context.team', () => {
    const flagged = { extensions: { 'https://orbitdeck.dev/xapi/extensions/soloActorAbsent': true } };
    const GROUP_IFI_MSG = 'actor: expected exactly one IFI (mbox, mbox_sha1sum, openid, account), found 0';

    const group = tampered((s) => {
      s.actor = { objectType: 'Group', name: 'solo-operator' };
      s.context = flagged;
    });
    expect(validateStatement(group, { nowMs: NOW_MS }).problems).toContain(GROUP_IFI_MSG);

    const authority = tampered((s) => {
      s.authority = { objectType: 'Agent', name: 'solo-operator' };
      s.context = flagged;
    });
    expect(validateStatement(authority, { nowMs: NOW_MS }).problems).toContain(
      'authority: expected exactly one IFI (mbox, mbox_sha1sum, openid, account), found 0',
    );

    const instructor = tampered((s) => {
      s.context = { instructor: { objectType: 'Agent', name: 'solo-operator' }, ...flagged };
    });
    expect(validateStatement(instructor, { nowMs: NOW_MS }).problems).toContain(
      'context.instructor: expected exactly one IFI (mbox, mbox_sha1sum, openid, account), found 0',
    );

    const team = tampered((s) => {
      s.context = { team: { objectType: 'Group', name: 'solo-operator' }, ...flagged };
    });
    expect(validateStatement(team, { nowMs: NOW_MS }).problems).toContain(
      'context.team: expected exactly one IFI (mbox, mbox_sha1sum, openid, account), found 0',
    );
  });

  it('accepts well-formed authority / context.instructor / context.team actors', () => {
    const stmt = tampered((s) => {
      s.authority = { objectType: 'Agent', name: 'auth-1', account: { homePage: 'https://orbitdeck.dev', name: 'auth-1' } };
      s.context = {
        instructor: { objectType: 'Agent', mbox: 'mailto:instructor-1@orbitdeck.dev' },
        team: {
          objectType: 'Group',
          name: 'crew-1',
          mbox: 'mailto:crew-1@orbitdeck.dev',
          member: [{ objectType: 'Agent', mbox: 'mailto:op-1@orbitdeck.dev' }],
        },
      };
    });
    expect(validateStatement(stmt, { nowMs: NOW_MS })).toEqual({ ok: true, problems: [] });
  });
});

describe('null prohibition (negative)', () => {
  it('rejects null outside extensions', () => {
    const inResult = tampered((s) => { s.result = { success: true, duration: null }; });
    expect(validateStatement(inResult).problems).toContain('result.duration: null not allowed');

    const inVerb = tampered((s) => { s.verb = { id: 'https://example.com/verbs/x', display: null }; });
    expect(validateStatement(inVerb).problems).toContain('verb.display: null not allowed');

    const inArray = tampered((s) => { s.context = { extensions: {}, 'https://example.com/x': [1, null] } as unknown; });
    expect(validateStatement(inArray).problems).toContain('context.https://example.com/x[1]: null not allowed');
  });

  it('rejects extensions: null itself', () => {
    const stmt = tampered((s) => { s.context = { extensions: null }; });
    expect(validateStatement(stmt).problems).toContain('context.extensions: null not allowed');
  });
});

describe('result / timestamp / id / context MUSTs (negative)', () => {
  it('rejects string score fields', () => {
    const stmt = tampered((s) => { s.result = { score: { scaled: '0.87' } }; });
    expect(validateStatement(stmt).problems).toContain('result.score.scaled: expected number');
  });

  it('rejects an empty score object', () => {
    const stmt = tampered((s) => { s.result = { score: {} }; });
    expect(validateStatement(stmt).problems).toContain('result.score: expected at least one of scaled, raw, min, max');
  });

  it('rejects non-boolean success / completion', () => {
    const badSuccess = tampered((s) => { s.result = { success: 'yes' }; });
    expect(validateStatement(badSuccess).problems).toContain('result.success: expected boolean');
    const badCompletion = tampered((s) => { s.result = { completion: 1 }; });
    expect(validateStatement(badCompletion).problems).toContain('result.completion: expected boolean');
  });

  it('rejects a non-ISO-8601 duration', () => {
    const words = tampered((s) => { s.result = { duration: '12 seconds' }; });
    expect(validateStatement(words).problems).toContain('result.duration: expected ISO-8601 duration');
    const bareP = tampered((s) => { s.result = { duration: 'P' }; });
    expect(validateStatement(bareP).problems).toContain('result.duration: expected ISO-8601 duration');
    const numeric = tampered((s) => { s.result = { duration: 125 }; });
    expect(validateStatement(numeric).problems).toContain('result.duration: expected ISO-8601 duration');
  });

  it('rejects an unparseable timestamp', () => {
    const stmt = tampered((s) => { s.timestamp = 'not-a-date'; });
    expect(validateStatement(stmt).problems).toContain('timestamp: expected ISO-8601 timestamp');
  });

  it('rejects a future timestamp relative to the injected nowMs (and skips the check without it)', () => {
    const future = tampered((s) => { s.timestamp = new Date(NOW_MS + 60_000).toISOString(); });
    expect(validateStatement(future, { nowMs: NOW_MS }).problems).toContain('timestamp: in the future');
    expect(validateStatement(future)).toEqual({ ok: true, problems: [] });
  });

  it('rejects a malformed statement id and a non-RFC4122 variant', () => {
    const bad = tampered((s) => { s.id = 'deadbeefcafe'; });
    expect(validateStatement(bad).problems).toContain('id: expected RFC4122 variant-2 UUID');
    // variant digit '1' instead of 8/9/a/b
    const wrongVariant = tampered((s) => { s.id = '3f8a1c2e-4b6d-4e5f-17c8-9d0e1f2a3b4c'; });
    expect(validateStatement(wrongVariant).problems).toContain('id: expected RFC4122 variant-2 UUID');
  });

  it('rejects a non-string context.revision', () => {
    const stmt = tampered((s) => { s.context = { revision: 42 }; });
    expect(validateStatement(stmt).problems).toContain('context.revision: expected string');
  });

  it('rejects an unparseable stored timestamp', () => {
    const stmt = tampered((s) => { s.stored = 'sometime later'; });
    expect(validateStatement(stmt).problems).toContain('stored: expected ISO-8601 timestamp');
  });
});

describe('top-level key casing (negative)', () => {
  it('rejects unknown top-level keys (case-exact policy)', () => {
    const stmt = tampered((s) => { s.Actor = s.actor; });
    expect(validateStatement(stmt).problems).toContain('Actor: unknown top-level key');
  });
});

describe('nested Group member dispatch (regression: reviewer 326bbc HIGH)', () => {
  const ghost = {
    objectType: 'Group',
    account: { homePage: 'https://orbitdeck.dev', name: 'crew' },
    member: [
      {
        objectType: 'Group',
        account: { homePage: 'https://orbitdeck.dev', name: 'sub' },
        member: [{ objectType: 'Agent', name: 'ghost' }],
      },
    ],
  };
  const GHOST_MSG =
    'expected exactly one IFI (mbox, mbox_sha1sum, openid, account), found 0';

  it('rejects a zero-IFI agent nested two Group levels deep in actor', () => {
    const stmt = tampered((s) => { s.actor = ghost; });
    expect(validateStatement(stmt).problems).toContain(`actor.member[0].member[0]: ${GHOST_MSG}`);
  });

  it('rejects the same nested ghost as the object', () => {
    const stmt = tampered((s) => { s.object = ghost; });
    expect(validateStatement(stmt).problems).toContain(`object.member[0].member[0]: ${GHOST_MSG}`);
  });

  it('rejects the same nested ghost as context.team (and authority)', () => {
    const team = tampered((s) => { s.context = { team: ghost }; });
    expect(validateStatement(team).problems).toContain(`context.team.member[0].member[0]: ${GHOST_MSG}`);
    const authority = tampered((s) => { s.authority = ghost; });
    expect(validateStatement(authority).problems).toContain(`authority.member[0].member[0]: ${GHOST_MSG}`);
  });

  it('accepts a fully IFI-bearing nested Group member', () => {
    const wellFormed = tampered((s) => {
      s.actor = {
        objectType: 'Group',
        account: { homePage: 'https://orbitdeck.dev', name: 'crew' },
        member: [
          {
            objectType: 'Group',
            account: { homePage: 'https://orbitdeck.dev', name: 'sub' },
            member: [{ objectType: 'Agent', mbox: 'mailto:op-1@orbitdeck.dev' }],
          },
        ],
      };
    });
    expect(validateStatement(wellFormed, { nowMs: NOW_MS })).toEqual({ ok: true, problems: [] });
  });

  it('cyclic Group terminates with problems (never hangs, never throws)', () => {
    const cyclic: Record<string, unknown> = {
      objectType: 'Group',
      account: { homePage: 'https://orbitdeck.dev', name: 'cyc' },
      member: [],
    };
    (cyclic.member as unknown[]).push(cyclic);
    const stmt = tampered((s) => { s.actor = cyclic; });
    let result: ReturnType<typeof validateStatement> | undefined;
    expect(() => { result = validateStatement(stmt); }).not.toThrow();
    expect(result?.ok).toBe(false);
    expect(result?.problems).toContain('actor.member[0]: cyclic agent/group reference');
  });
});

describe('validator never-throws contract (regression: reviewer 326bbc MEDIUM)', () => {
  it('returns a nesting-too-deep problem (not a RangeError) for a ~30,000-deep definition', () => {
    let deep: Record<string, unknown> = {};
    let cursor = deep;
    for (let i = 0; i < 30000; i++) {
      const next: Record<string, unknown> = {};
      cursor.next = next;
      cursor = next;
    }
    const stmt = tampered((s) => {
      s.object = {
        objectType: 'Activity',
        id: 'https://example.com/activity/x',
        definition: { deep },
      };
    });
    let result: ReturnType<typeof validateStatement> | undefined;
    expect(() => { result = validateStatement(stmt); }).not.toThrow();
    expect(result?.ok).toBe(false);
    expect(result?.problems.some((p) => p.endsWith(': nesting too deep'))).toBe(true);
  });

  it('terminates on a cyclic statement structure with problems, never throws', () => {
    const cyclic = validBase() as MutableStmt;
    const inner: Record<string, unknown> = {};
    inner.self = inner;
    cyclic.object = {
      objectType: 'Activity',
      id: 'https://example.com/activity/x',
      definition: inner,
    };
    let result: ReturnType<typeof validateStatement> | undefined;
    expect(() => { result = validateStatement(cyclic); }).not.toThrow();
    expect(result?.ok).toBe(false);
    expect(result?.problems).toContain('object.definition.self: cyclic reference');
  });

  it('terminates on a self-referencing SubStatement chain with problems, never throws', () => {
    const sub = validBase() as MutableStmt;
    sub.object = { objectType: 'SubStatement', ...validBase(), object: sub };
    let result: ReturnType<typeof validateStatement> | undefined;
    expect(() => { result = validateStatement(sub); }).not.toThrow();
    expect(result?.ok).toBe(false);
    // The scanNulls seen-set catches the repeat immediately (the
    // SubStatement's `object` points back at the root statement); the
    // MAX_DEPTH SubStatement cap is the backstop for non-cyclic chains.
    expect(result?.problems).toContain('object.object: cyclic reference');
  });
});

describe('hostile input + depth alignment (findings 2-3)', () => {
  function nestedGroupActor(levels: number, innermost: unknown): unknown {
    let current: unknown = innermost;
    for (let i = 0; i < levels; i++) {
      current = {
        objectType: 'Group',
        account: { homePage: 'https://orbitdeck.dev', name: `crew-${i}` },
        member: [current],
      };
    }
    return current;
  }
  const leafAgent = { objectType: 'Agent', mbox: 'mailto:op-1@orbitdeck.dev' };

  it('finding 2: throwing-getter statement returns ok:false, never throws', () => {
    const stmt = validBase() as MutableStmt;
    Object.defineProperty(stmt, 'actor', {
      enumerable: true,
      get(): never {
        throw new Error('hostile getter');
      },
    });
    let result: ReturnType<typeof validateStatement> | undefined;
    expect(() => {
      result = validateStatement(stmt);
    }).not.toThrow();
    expect(result).toEqual({ ok: false, problems: ['statement: uninspectable input'] });
  });

  it('finding 2: Proxy with throwing ownKeys returns ok:false, never throws', () => {
    const hostile = new Proxy(validBase(), {
      ownKeys(): string[] {
        throw new Error('hostile ownKeys');
      },
    });
    let result: ReturnType<typeof validateStatement> | undefined;
    expect(() => {
      result = validateStatement(hostile);
    }).not.toThrow();
    expect(result).toEqual({ ok: false, problems: ['statement: uninspectable input'] });
  });

  it('finding 3: validates a well-formed Group nested 60 levels deep', () => {
    const stmt = tampered((s) => {
      s.actor = nestedGroupActor(60, leafAgent);
    });
    expect(validateStatement(stmt, { nowMs: NOW_MS })).toEqual({ ok: true, problems: [] });
  });

  it('finding 3: rejects a 120-deep Group as nesting too deep', () => {
    const stmt = tampered((s) => {
      s.actor = nestedGroupActor(120, leafAgent);
    });
    const result = validateStatement(stmt);
    expect(result.ok).toBe(false);
    expect(result.problems.some((p) => p.endsWith(': nesting too deep'))).toBe(true);
  });

  it('finding 3: zero-IFI ghost at 99 levels still reports found 0', () => {
    const stmt = tampered((s) => {
      s.actor = nestedGroupActor(99, { objectType: 'Agent', name: 'ghost' });
    });
    const result = validateStatement(stmt);
    expect(result.ok).toBe(false);
    expect(result.problems).toContain(
      `actor${'.member[0]'.repeat(99)}: expected exactly one IFI (mbox, mbox_sha1sum, openid, account), found 0`,
    );
  });

  function nestedArray(depth: number, innermost: unknown): unknown {
    let current: unknown = innermost;
    for (let i = 0; i < depth; i++) current = [current];
    return current;
  }

  function stmtWithDeepDefinition(deep: unknown): unknown {
    return tampered((s) => {
      s.object = {
        objectType: 'Activity',
        id: 'https://example.com/activity/x',
        definition: { deep },
      };
    });
  }

  it('finding 2: 200-deep array nesting is rejected as nesting too deep', () => {
    const result = validateStatement(stmtWithDeepDefinition(nestedArray(200, 'leaf')));
    expect(result).toEqual({
      ok: false,
      problems: [`object.definition.deep${'[0]'.repeat(99)}: nesting too deep`],
    });
  });

  it('finding 2: 30,000-deep arrays stop at the depth cap, not the stack (RangeError)', () => {
    let result: ReturnType<typeof validateStatement> | undefined;
    expect(() => {
      result = validateStatement(stmtWithDeepDefinition(nestedArray(30000, 'leaf')));
    }).not.toThrow();
    expect(result).toEqual({
      ok: false,
      problems: [`object.definition.deep${'[0]'.repeat(99)}: nesting too deep`],
    });
  });

  it('finding 2: null inside a 150-deep array nest is still reported', () => {
    const deep: unknown = [nestedArray(150, 'leaf'), null];
    const result = validateStatement(stmtWithDeepDefinition(deep));
    expect(result.ok).toBe(false);
    expect(result.problems).toContain('object.definition.deep[1]: null not allowed');
    expect(result.problems).toContain(`object.definition.deep${'[0]'.repeat(99)}: nesting too deep`);
  });

  // Guard pin only (non-discriminating vs the pre-fix validator): 98-deep is
  // inside MAX_SCAN_DEPTH (100) under both old and new depth accounting, so
  // this passes either way. It guards that in-cap behavior stays stable — it
  // does not pin the finding-2 fix. The discriminating pins are the
  // 200-deep / 30,000-deep cap tests above.
  it('guard: null inside 98-deep arrays (within cap) is still reported', () => {
    const result = validateStatement(stmtWithDeepDefinition(nestedArray(98, null)));
    expect(result).toEqual({
      ok: false,
      problems: [`object.definition.deep${'[0]'.repeat(98)}: null not allowed`],
    });
  });
});

describe('batch validation', () => {
  it('validates a clean batch', () => {
    const second = validBase();
    second.id = VALID_ID_2;
    expect(validateStatementBatch([validBase(), second], { nowMs: NOW_MS })).toEqual({ ok: true, problems: [] });
  });

  it('rejects duplicate ids within a batch (and only there)', () => {
    const dup = [validBase(), validBase()];
    expect(validateStatementBatch(dup)).toMatchObject({ ok: false });
    expect(validateStatementBatch(dup).problems).toContain(`statement[1].id: duplicate id "${VALID_ID}"`);
    expect(validateStatement(dup[0]).ok).toBe(true);
  });

  it('prefixes per-statement problems with the statement index', () => {
    const bad = tampered((s) => { delete s.actor; });
    const result = validateStatementBatch([validBase(), bad]);
    expect(result.ok).toBe(false);
    expect(result.problems).toContain('statement[1]: actor: required');
  });

  it('rejects a non-array batch input', () => {
    expect(validateStatementBatch('nope' as unknown as readonly unknown[])).toEqual({
      ok: false,
      problems: ['batch: expected array'],
    });
  });

  function revokedProxyOf<T extends object>(target: T): T {
    const revocable = Proxy.revocable(target, {});
    revocable.revoke();
    return revocable.proxy;
  }

  it('finding 1: batch([revoked proxy]) returns ok:false instead of throwing', () => {
    const revoked = revokedProxyOf({});
    // The single-statement path already honours never-throws; batch must too.
    expect(validateStatement(revoked)).toEqual({ ok: false, problems: ['statement: uninspectable input'] });
    let result: ReturnType<typeof validateStatementBatch> | undefined;
    expect(() => {
      result = validateStatementBatch([revoked]);
    }).not.toThrow();
    expect(result).toEqual({ ok: false, problems: ['statement[0]: statement: uninspectable input'] });
  });

  it('finding 1: batch surfaces a throwing id getter as uninspectable and skips dedup', () => {
    const stmt = validBase() as MutableStmt;
    Object.defineProperty(stmt, 'id', {
      enumerable: true,
      get(): never {
        throw new Error('hostile id getter');
      },
    });
    expect(validateStatement(stmt)).toEqual({ ok: false, problems: ['statement: uninspectable input'] });
    let result: ReturnType<typeof validateStatementBatch> | undefined;
    expect(() => {
      result = validateStatementBatch([stmt, stmt]);
    }).not.toThrow();
    // Exact equality also proves dedup was skipped: no duplicate-id problem.
    expect(result).toEqual({
      ok: false,
      problems: [
        'statement[0]: statement: uninspectable input',
        'statement[1]: statement: uninspectable input',
      ],
    });
  });

  it('finding 1: a revoked proxy as the batch array returns batch: uninspectable input', () => {
    const revokedBatch = revokedProxyOf([] as unknown[]);
    let result: ReturnType<typeof validateStatementBatch> | undefined;
    expect(() => {
      result = validateStatementBatch(revokedBatch as unknown as readonly unknown[]);
    }).not.toThrow();
    expect(result).toEqual({ ok: false, problems: ['batch: uninspectable input'] });
  });

  it('finding 1: a batch whose forEach access throws returns batch: uninspectable input', () => {
    const hostileBatch = new Proxy<unknown[]>([validBase()], {
      get(target, prop, receiver) {
        if (prop === 'forEach') throw new Error('hostile forEach');
        return Reflect.get(target, prop, receiver);
      },
    });
    let result: ReturnType<typeof validateStatementBatch> | undefined;
    expect(() => {
      result = validateStatementBatch(hostileBatch as unknown as readonly unknown[]);
    }).not.toThrow();
    expect(result).toEqual({ ok: false, problems: ['batch: uninspectable input'] });
  });
});
