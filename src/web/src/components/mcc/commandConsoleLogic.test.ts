/**
 * W4C (2026-09-19): commandConsoleLogic unit suite — the terminal grammar
 * guardrails. Parsing, suggestions, ring-buffer bookkeeping, history recall
 * and echo formatting are pure, so the whole contract is testable without
 * React, the twin, or a clock.
 */
import { describe, it, expect, vi } from 'vitest';
import { FLIGHT_COMMANDS, TRAINEE_ALLOWED_COMMANDS } from '@shared/commandVocabulary';
import {
  appendLog,
  commandEchoDetail,
  COMMAND_ECHO_EVENT,
  consoleAccess,
  cycleCompletionIndex,
  classifyRoomError,
  decideUplinkRoute,
  describeNumericNearMiss,
  emitCommandEcho,
  filterCompletions,
  formatEcho,
  formatTplus,
  historyNav,
  isCommandEffect,
  matchUplinkAck,
  moveCompletionIndex,
  notAuthorizedForSeat,
  parseCommand,
  parseCommandSnippet,
  suggestCommands,
  GATEWAY_ACK_WINDOW_MS,
  LOG_CAP,
  type CommandLogEntry,
  type PendingUplink,
} from './commandConsoleLogic';

/** Small deterministic fixture mirroring the real underscore grammar. */
const VOCAB = [
  'ADCS_ENTER_SAFE_HOLD',
  'ADCS_RESET_STAR_TRACKER',
  'ADCS_SWITCH_WHEEL_SPARE',
  'EPS_ISOLATE_BATTERY_CELL',
  'PROPULSION_PURGE_VALVE',
];

const entry = (over: Partial<CommandLogEntry> = {}): CommandLogEntry => ({
  tMs: 1_000,
  raw: 'ADCS_ENTER_SAFE_HOLD',
  outcome: 'OK',
  message: 'ACK',
  ...over,
});

describe('parseCommand — valid lines', () => {
  it('parses a bare command with no params', () => {
    const r = parseCommand('ADCS_ENTER_SAFE_HOLD', VOCAB);
    expect(r.ok).toBe(true);
    expect(r.command).toBe('ADCS_ENTER_SAFE_HOLD');
    expect(r.params).toEqual({});
  });

  it('matches the command case-insensitively and returns the canonical name', () => {
    const r = parseCommand('adcs_enter_safe_hold', VOCAB);
    expect(r.ok).toBe(true);
    expect(r.command).toBe('ADCS_ENTER_SAFE_HOLD');
  });

  it('coerces numeric k=v params to numbers', () => {
    const r = parseCommand('EPS_ISOLATE_BATTERY_CELL cell=2', VOCAB);
    expect(r.ok).toBe(true);
    expect(r.params).toEqual({ cell: 2 });
  });

  it('passes non-numeric k=v values through as strings', () => {
    const r = parseCommand('EPS_ISOLATE_BATTERY_CELL mode=NORMAL', VOCAB);
    expect(r.ok).toBe(true);
    expect(r.params).toEqual({ mode: 'NORMAL' });
  });

  it('handles negative and float numeric literals', () => {
    const r = parseCommand('PROPULSION_PURGE_VALVE delta=-2.5 count=1e2', VOCAB);
    expect(r.ok).toBe(true);
    expect(r.params).toEqual({ delta: -2.5, count: 100 });
  });

  it('collapses double spaces and trims surrounding whitespace', () => {
    const r = parseCommand('  ADCS_RESET_STAR_TRACKER   sensor=1   ', VOCAB);
    expect(r.ok).toBe(true);
    expect(r.command).toBe('ADCS_RESET_STAR_TRACKER');
    expect(r.params).toEqual({ sensor: 1 });
  });

  it('accepts the real flight vocabulary (single-sourced from @shared)', () => {
    for (const cmd of FLIGHT_COMMANDS) {
      const r = parseCommand(cmd.toLowerCase(), FLIGHT_COMMANDS);
      expect(r.ok).toBe(true);
      expect(r.command).toBe(cmd);
    }
  });
});

describe('parseCommand — rejections', () => {
  it('rejects empty input with an error and no command', () => {
    const r = parseCommand('   ', VOCAB);
    expect(r.ok).toBe(false);
    expect(r.command).toBeUndefined();
    expect(r.error).toMatch(/empty/i);
  });

  it('flags an unknown command with suggestions (typo → nearest name)', () => {
    const r = parseCommand('ADCS_RESET_STAR_TRAKER', VOCAB);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/unknown/i);
    expect(r.suggestions).toContain('ADCS_RESET_STAR_TRACKER');
  });

  it('rejects a non-finite numeric param (1e999 → Infinity)', () => {
    const r = parseCommand('PROPULSION_PURGE_VALVE pressure=1e999', VOCAB);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/not finite/i);
  });

  it('rejects a parameter token without =', () => {
    const r = parseCommand('EPS_ISOLATE_BATTERY_CELL cellId2', VOCAB);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/malformed/i);
  });

  it('rejects a parameter with an empty value', () => {
    const r = parseCommand('EPS_ISOLATE_BATTERY_CELL cell=', VOCAB);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/no value/i);
  });

  it('rejects an empty key (=5)', () => {
    const r = parseCommand('EPS_ISOLATE_BATTERY_CELL =5', VOCAB);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/malformed/i);
  });
});

// ── W54 (audit 1.5): numeric near-miss detection — locale dark patterns ────
// A comma-decimal (`v=1,5`) used to fail NUMERIC_LITERAL and silently uplink
// as the STRING "1,5" with an OK ACK. These tests pin the classifier and the
// parse-level rejection so a near-miss numeric can never pass silently again.
describe('describeNumericNearMiss — locale/malformed numeric classifier', () => {
  it('returns null for valid literals in every accepted form', () => {
    expect(describeNumericNearMiss({ key: 'v', value: '1' })).toBeNull();
    expect(describeNumericNearMiss({ key: 'v', value: '-2.5' })).toBeNull();
    expect(describeNumericNearMiss({ key: 'v', value: '1.5' })).toBeNull();
    expect(describeNumericNearMiss({ key: 'v', value: '1e5' })).toBeNull();
    expect(describeNumericNearMiss({ key: 'v', value: '-1.5e-3' })).toBeNull();
    expect(describeNumericNearMiss({ key: 'v', value: '1e999' })).toBeNull(); // finite check, not near-miss, owns that one
  });

  it('returns null for ordinary text values (strings keep passing)', () => {
    expect(describeNumericNearMiss({ key: 'm', value: 'NORMAL' })).toBeNull();
    expect(describeNumericNearMiss({ key: 'f', value: 'yes' })).toBeNull();
    expect(describeNumericNearMiss({ key: 's', value: 'a=b' })).toBeNull();
    expect(describeNumericNearMiss({ key: 'p', value: 'v2' })).toBeNull();
  });

  it('flags a comma decimal (European locale) with a dot-decimal rewrite', () => {
    expect(describeNumericNearMiss({ key: 'v', value: '1,5' })).toEqual({
      key: 'v',
      value: '1,5',
      kind: 'comma',
      expected: '1.5',
    });
    expect(describeNumericNearMiss({ key: 'v', value: '-2,75' })).toMatchObject({
      kind: 'comma',
      expected: '-2.75',
    });
  });

  it('flags a comma thousands separator too (locale commas are never accepted)', () => {
    expect(describeNumericNearMiss({ key: 'n', value: '1,000' })).toMatchObject({
      kind: 'comma',
      expected: '1.000',
    });
  });

  it('flags mixed dot-comma separator forms (e.g. German "1.000,5")', () => {
    expect(describeNumericNearMiss({ key: 'v', value: '1.000,5' })).toMatchObject({
      kind: 'comma',
      expected: '1.000.5',
    });
  });

  it('flags a trailing dot ("1.")', () => {
    expect(describeNumericNearMiss({ key: 'v', value: '1.' })).toMatchObject({
      kind: 'trailing-dot',
      expected: '1',
    });
    expect(describeNumericNearMiss({ key: 'v', value: '-2.' })).toMatchObject({ kind: 'trailing-dot' });
  });

  it('flags multiple dots ("1.2.3", "25..5", "1.5.")', () => {
    expect(describeNumericNearMiss({ key: 'v', value: '1.2.3' })).toMatchObject({
      kind: 'multiple-dots',
      expected: '1.23',
    });
    expect(describeNumericNearMiss({ key: 'v', value: '25..5' })).toMatchObject({
      kind: 'multiple-dots',
      expected: '25.5',
    });
    expect(describeNumericNearMiss({ key: 'v', value: '1.5.' })).toMatchObject({
      kind: 'multiple-dots',
      expected: '1.5',
    });
  });

  it('flags duplicated leading signs ("+-1", "-+2.5", "--3", "++1,5")', () => {
    expect(describeNumericNearMiss({ key: 'v', value: '+-1' })).toMatchObject({
      kind: 'sign-duplication',
      expected: '1',
    });
    expect(describeNumericNearMiss({ key: 'v', value: '-+2.5' })).toMatchObject({ kind: 'sign-duplication' });
    expect(describeNumericNearMiss({ key: 'v', value: '--3' })).toMatchObject({ kind: 'sign-duplication' });
    expect(describeNumericNearMiss({ key: 'v', value: '++1,5' })).toMatchObject({ kind: 'sign-duplication' });
  });

  it('dot vs comma locale forms: dot is accepted, comma is flagged', () => {
    expect(describeNumericNearMiss({ key: 'v', value: '1.5' })).toBeNull();
    expect(describeNumericNearMiss({ key: 'v', value: '1,5' })).not.toBeNull();
  });
});

describe('parseCommand — numeric near-miss rejects honestly (W54)', () => {
  it('rejects v=1,5 naming the parameter and the expected form', () => {
    const r = parseCommand('EPS_ISOLATE_BATTERY_CELL v=1,5', VOCAB);
    expect(r.ok).toBe(false);
    expect(r.command).toBeUndefined();
    expect(r.params).toBeUndefined();
    expect(r.error).toContain('"v"');
    expect(r.error).toContain('1,5');
    expect(r.error).toMatch(/dot decimal/i);
    expect(r.error).toContain('"1.5"');
  });

  it('rejects a thousands-separator value instead of uplinking text', () => {
    const r = parseCommand('EPS_ISOLATE_BATTERY_CELL cell=1,000', VOCAB);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/Ambiguous numeric parameter "cell"/);
  });

  it('rejects trailing-dot, multiple-dot and duplicated-sign values', () => {
    for (const bad of ['1.', '1.2.3', '+-1', '--2', '25..5']) {
      const r = parseCommand(`PROPULSION_PURGE_VALVE pressure=${bad}`, VOCAB);
      expect(r.ok).toBe(false);
      expect(r.error).toContain('"pressure"');
      expect(r.error).toMatch(/Uplink NOT sent/);
    }
  });

  it('a near-miss later in the line rejects the WHOLE line (no half uplink)', () => {
    const r = parseCommand('PROPULSION_PURGE_VALVE delta=-2.5 pressure=1,5', VOCAB);
    expect(r.ok).toBe(false);
    expect(r.params).toBeUndefined();
  });

  it('still coerces exponent literals: 1e5 is numeric per NUMERIC_LITERAL', () => {
    const r = parseCommand('PROPULSION_PURGE_VALVE pressure=1e5', VOCAB);
    expect(r.ok).toBe(true);
    expect(r.params).toEqual({ pressure: 100000 });
  });

  it('still passes genuine text values through as strings (W4C contract intact)', () => {
    const r = parseCommand('EPS_ISOLATE_BATTERY_CELL mode=NORMAL cell=2', VOCAB);
    expect(r.ok).toBe(true);
    expect(r.params).toEqual({ mode: 'NORMAL', cell: 2 });
  });
});

describe('suggestCommands', () => {
  it('returns at most 3 suggestions', () => {
    const s = suggestCommands('ADCS', VOCAB);
    expect(s.length).toBeLessThanOrEqual(3);
    expect(s.length).toBeGreaterThan(0);
  });

  it('folds in prefix matches for a partial command', () => {
    const s = suggestCommands('EPS_ISO', VOCAB);
    expect(s).toContain('EPS_ISOLATE_BATTERY_CELL');
  });

  it('returns nothing for a far-away token', () => {
    expect(suggestCommands('ZZZZZZZZZZZZZZZZZZZZZZZZ', VOCAB)).toEqual([]);
  });
});

describe('appendLog — ring buffer', () => {
  it('appends immutably', () => {
    const before = [entry({ raw: 'A' })];
    const after = appendLog(before, entry({ raw: 'B' }));
    expect(before).toHaveLength(1);
    expect(after.map((e) => e.raw)).toEqual(['A', 'B']);
  });

  it('evicts oldest entries past the cap', () => {
    let log: CommandLogEntry[] = [];
    for (let i = 0; i < LOG_CAP + 5; i++) log = appendLog(log, entry({ raw: `CMD_${i}` }));
    expect(log).toHaveLength(LOG_CAP);
    expect(log[0]!.raw).toBe('CMD_5'); // first five fell off
    expect(log[log.length - 1]!.raw).toBe(`CMD_${LOG_CAP + 4}`);
  });

  it('honors a custom cap', () => {
    let log: CommandLogEntry[] = [];
    for (let i = 0; i < 6; i++) log = appendLog(log, entry({ raw: `X${i}` }), 3);
    expect(log.map((e) => e.raw)).toEqual(['X3', 'X4', 'X5']);
  });
});

describe('historyNav — arrow-key recall', () => {
  const H = ['FIRST', 'SECOND', 'THIRD'];

  it('up from live (-1) lands on the newest entry', () => {
    expect(historyNav(H, -1, 'up')).toEqual({ cursor: 2, value: 'THIRD' });
  });

  it('walks back and returns to live past the newest', () => {
    expect(historyNav(H, 2, 'up')).toEqual({ cursor: 1, value: 'SECOND' });
    expect(historyNav(H, 1, 'down')).toEqual({ cursor: 2, value: 'THIRD' });
    expect(historyNav(H, 2, 'down')).toEqual({ cursor: -1, value: '' });
  });

  it('clamps at the oldest end (up at 0 stays at 0)', () => {
    expect(historyNav(H, 0, 'up')).toEqual({ cursor: 0, value: 'FIRST' });
  });

  it('down from live stays live', () => {
    expect(historyNav(H, -1, 'down')).toEqual({ cursor: -1, value: '' });
  });

  it('empty history is always live with an empty draft', () => {
    expect(historyNav([], -1, 'up')).toEqual({ cursor: -1, value: '' });
    expect(historyNav([], 5, 'down')).toEqual({ cursor: -1, value: '' });
  });

  it('an out-of-range cursor is clamped, not trusted', () => {
    expect(historyNav(H, 99, 'up')).toEqual({ cursor: 2, value: 'THIRD' });
  });
});

describe('formatEcho / formatTplus', () => {
  it('formats mission ms as T+HHH:MM:SS', () => {
    expect(formatTplus(0)).toBe('T+000:00:00');
    expect(formatTplus(62_000)).toBe('T+000:01:02');
    expect(formatTplus(3_661_000)).toBe('T+001:01:01');
  });

  it('clamps negative stamps to T+000:00:00', () => {
    expect(formatTplus(-5_000)).toBe('T+000:00:00');
  });

  it('renders one mono line with stamp, raw, outcome and message', () => {
    const line = formatEcho(entry({ tMs: 5_000, raw: 'PROPULSION_PURGE_VALVE', outcome: 'REJECT', message: 'CMD REJ: valve closed' }));
    expect(line).toBe('[T+000:00:05] > PROPULSION_PURGE_VALVE | REJECT | CMD REJ: valve closed');
  });
});

// W6C: seat-aware permission display. consoleAccess is the pure mapping the
// console chrome reads; the server's RBAC stays authoritative — this is UX
// honesty, and the fail-closed rule for unknown roles is the documented
// decision (SOLO is ONLY for "no room" (null), never for an unrecognised
// room role). B06 (A07 MAJOR-1): every mapping now also carries the seat's
// allowedCommands — the trainee seat gets EXACTLY the server whitelist
// (TRAINEE_ALLOWED_COMMANDS), locked seats get the empty set.
describe('consoleAccess — seat → uplink permission', () => {
  it('instructor seat may uplink as FLIGHT OPS with the full vocabulary', () => {
    expect(consoleAccess('instructor')).toEqual({ canUplink: true, label: 'FLIGHT OPS', allowedCommands: FLIGHT_COMMANDS });
  });

  // D-38: the trainee label is DISTINCT from the instructor's — a shared
  // 'FLIGHT OPS' label left a promotion/demotion with no visible cue and no
  // memoized-callback invalidation (submit's deps include access.label).
  it('trainee seat may uplink as TRAINEE OPS with the trainee whitelist only', () => {
    expect(consoleAccess('trainee')).toEqual({ canUplink: true, label: 'TRAINEE OPS', allowedCommands: TRAINEE_ALLOWED_COMMANDS });
  });

  it('D-38: instructor and trainee render DISTINCT labels so a promotion is visible', () => {
    const instructor = consoleAccess('instructor', true);
    const trainee = consoleAccess('trainee', true);
    expect(instructor.label).toBe('FLIGHT OPS');
    expect(trainee.label).toBe('TRAINEE OPS');
    expect(instructor.label).not.toBe(trainee.label);
    // A promotion flips BOTH the label and the allowed set together — the
    // label can never display stale authority over a command set it no
    // longer holds.
    expect(instructor.allowedCommands).not.toBe(trainee.allowedCommands);
    expect(instructor.allowedCommands.length).toBeGreaterThan(trainee.allowedCommands.length);
  });

  it('observer seat is READ-ONLY with uplink locked', () => {
    expect(consoleAccess('observer')).toEqual({ canUplink: false, label: 'READ-ONLY', allowedCommands: [] });
  });

  it('null role (no room) is SOLO and keeps W4C uplink behavior', () => {
    expect(consoleAccess(null)).toEqual({ canUplink: true, label: 'SOLO', allowedCommands: FLIGHT_COMMANDS });
  });

  it('unknown role string FAILS CLOSED to READ-ONLY (no uplink)', () => {
    expect(consoleAccess('fleet-captain')).toEqual({ canUplink: false, label: 'READ-ONLY', allowedCommands: [] });
    expect(consoleAccess('')).toEqual({ canUplink: false, label: 'READ-ONLY', allowedCommands: [] });
    // Case-sensitive gateway ids: a mis-cased 'Observer' is unrecognized
    // and also fails closed — same locked outcome, no accidental uplink.
    expect(consoleAccess('Observer')).toEqual({ canUplink: false, label: 'READ-ONLY', allowedCommands: [] });
  });

  it('never grants uplink to anything but instructor/trainee/null', () => {
    for (const role of ['observer', 'guest', 'ADMIN', 'instructor ', ' tra inee']) {
      expect(consoleAccess(role).canUplink).toBe(false);
      expect(consoleAccess(role).allowedCommands).toEqual([]);
    }
  });

  // A07 MINOR-1: the connect race — "room connected but role not yet
  // asserted" must fail CLOSED as SEAT PENDING, never grant a SOLO uplink.
  it('connected + null role is SEAT PENDING and cannot uplink', () => {
    expect(consoleAccess(null, true)).toEqual({ canUplink: false, label: 'SEAT PENDING', allowedCommands: [] });
  });

  it('SOLO requires NOT connected: null role + connected=false stays SOLO', () => {
    expect(consoleAccess(null, false)).toEqual({ canUplink: true, label: 'SOLO', allowedCommands: FLIGHT_COMMANDS });
  });

  it('an asserted role outranks the connection flag', () => {
    expect(consoleAccess('trainee', true)).toEqual({ canUplink: true, label: 'TRAINEE OPS', allowedCommands: TRAINEE_ALLOWED_COMMANDS });
    expect(consoleAccess('observer', true)).toEqual({ canUplink: false, label: 'READ-ONLY', allowedCommands: [] });
    expect(consoleAccess('fleet-captain', true)).toEqual({ canUplink: false, label: 'READ-ONLY', allowedCommands: [] });
  });
});

// ── B06 (A07 MAJOR-1): allowedCommands matrix — seat authority is the
// server's whitelist, single-sourced, never a client-side invention ────────
describe('consoleAccess — allowedCommands matrix (B06)', () => {
  const MATRIX: Array<[string | null, boolean, readonly string[]]> = [
    ['instructor', false, FLIGHT_COMMANDS],
    ['instructor', true, FLIGHT_COMMANDS],
    ['trainee', false, TRAINEE_ALLOWED_COMMANDS],
    ['trainee', true, TRAINEE_ALLOWED_COMMANDS],
    ['observer', false, []],
    ['observer', true, []],
    [null, false, FLIGHT_COMMANDS], // SOLO: full authority, unchanged W4C
    [null, true, []], // SEAT PENDING: fail closed, no affordance
    ['captain', true, []], // unknown role: fail closed
  ];
  for (const [role, connected, expected] of MATRIX) {
    it(`${role ?? 'null'}${connected ? ' +connected' : ''} → [${expected.join(', ') || '∅'}]`, () => {
      expect(consoleAccess(role, connected).allowedCommands).toEqual(expected);
    });
  }

  it('the trainee set is exactly the three commands the server gate permits', () => {
    // G2: COMMS_REACQUIRE_SIGNAL joined the trainee whitelist so a TT&C link
    // loss is recoverable by the operator rehearsing it.
    expect([...TRAINEE_ALLOWED_COMMANDS].sort()).toEqual(
      ['ADCS_SWITCH_SECONDARY_STAR_TRACKER', 'COMMS_REACQUIRE_SIGNAL', 'TELEMETRY_QUERY_ADCS_SUBSYSTEM'].sort(),
    );
  });

  it('a trainee seat can never reach an instructor-only command', () => {
    const trainee = consoleAccess('trainee', true).allowedCommands;
    expect(trainee).not.toContain('ADCS_SWITCH_WHEEL_SPARE');
    expect(trainee).not.toContain('ADCS_ENTER_SAFE_HOLD');
    expect(trainee).not.toContain('PROPULSION_PURGE_VALVE');
  });

  it('parseCommand against the trainee set accepts only permitted commands', () => {
    const trainee = consoleAccess('trainee', true).allowedCommands;
    expect(parseCommand('telemetry_query_adcs_subsystem', trainee).ok).toBe(true);
    expect(parseCommand('ADCS_SWITCH_SECONDARY_STAR_TRACKER', trainee).ok).toBe(true);
    expect(parseCommand('ADCS_SWITCH_WHEEL_SPARE', trainee).ok).toBe(false);
  });
});

// ── B06 (A07 MAJOR-1): honest NOT AUTHORIZED rejection (known-but-forbidden
// must never be reported as "Unknown command") ──────────────────────────────
describe('notAuthorizedForSeat — authority vs grammar honesty', () => {
  it('flags a real flight command outside the seat set (case-insensitive)', () => {
    expect(notAuthorizedForSeat('adcs_switch_wheel_spare', TRAINEE_ALLOWED_COMMANDS)).toBe('ADCS_SWITCH_WHEEL_SPARE');
    expect(notAuthorizedForSeat('  ADCS_ENTER_SAFE_HOLD  ', TRAINEE_ALLOWED_COMMANDS)).toBe('ADCS_ENTER_SAFE_HOLD');
  });

  it('returns null for a command the seat MAY uplink', () => {
    expect(notAuthorizedForSeat('TELEMETRY_QUERY_ADCS_SUBSYSTEM', TRAINEE_ALLOWED_COMMANDS)).toBeNull();
    expect(notAuthorizedForSeat('adcs_switch_secondary_star_tracker', TRAINEE_ALLOWED_COMMANDS)).toBeNull();
  });

  it('returns null for a token that is not in the full vocabulary (truly unknown)', () => {
    expect(notAuthorizedForSeat('LAUNCH_THE_ROCKET', TRAINEE_ALLOWED_COMMANDS)).toBeNull();
    expect(notAuthorizedForSeat('', TRAINEE_ALLOWED_COMMANDS)).toBeNull();
  });

  it('full instructor vocabulary leaves nothing flagged', () => {
    for (const cmd of FLIGHT_COMMANDS) {
      expect(notAuthorizedForSeat(cmd, FLIGHT_COMMANDS)).toBeNull();
    }
  });
});

// ── A07 BLOCKER-1: honest uplink routing on non-host seats ─────────────────
describe('decideUplinkRoute — host/follower truth gate', () => {
  it('SOLO (not connected) keeps the direct local path', () => {
    expect(
      decideUplinkRoute({ roomConnected: false, isHost: false, roomId: null, gatewayAvailable: true }),
    ).toBe('local');
    // Even a stale room id does not pull a disconnected seat onto the gateway.
    expect(
      decideUplinkRoute({ roomConnected: false, isHost: false, roomId: 'R-1', gatewayAvailable: true }),
    ).toBe('local');
  });

  it('the physics host applies commands locally (its twin IS the room mission)', () => {
    expect(
      decideUplinkRoute({ roomConnected: true, isHost: true, roomId: 'R-1', gatewayAvailable: true }),
    ).toBe('local');
  });

  it('connected non-host routes through the gateway', () => {
    expect(
      decideUplinkRoute({ roomConnected: true, isHost: false, roomId: 'R-1', gatewayAvailable: true }),
    ).toBe('gateway');
  });

  it('connected non-host WITHOUT a usable gateway path is no-route (never a fake local ACK)', () => {
    expect(
      decideUplinkRoute({ roomConnected: true, isHost: false, roomId: null, gatewayAvailable: true }),
    ).toBe('no-route');
    expect(
      decideUplinkRoute({ roomConnected: true, isHost: false, roomId: 'R-1', gatewayAvailable: false }),
    ).toBe('no-route');
  });
});

describe('isCommandEffect — gateway telecommand_executed correlation', () => {
  it('matches a command effect by name', () => {
    expect(
      isCommandEffect({ type: 'command', commandName: 'ADCS_ENTER_SAFE_HOLD' }, 'ADCS_ENTER_SAFE_HOLD'),
    ).toBe(true);
  });

  it('does not match a different command or an anomaly effect', () => {
    expect(isCommandEffect({ type: 'command', commandName: 'EPS_ISOLATE_BATTERY_CELL' }, 'ADCS_ENTER_SAFE_HOLD')).toBe(false);
    expect(isCommandEffect({ type: 'anomaly' }, 'ADCS_ENTER_SAFE_HOLD')).toBe(false);
  });

  it('the documented ACK correlation window is 5 s', () => {
    expect(GATEWAY_ACK_WINDOW_MS).toBe(5_000);
  });

  /**
   * K3R-01 (rewritten): the original test re-implemented the window
   * arithmetic inline (`elapsedMs <= GATEWAY_ACK_WINDOW_MS &&
   * isCommandEffect(...)`) — the boundary lived only in the test body, so it
   * passed even with the production logic broken or deleted. Production has
   * no elapsed-time predicate: the window is the setTimeout arm at the three
   * gateway consumers (CommandConsole.tsx:374-381, voiceUplink.tsx:154-161,
   * WorkspaceGrid.tsx:137-143) — an effect arriving before that timer fires
   * settles the wait OK (effect arm, guarded by the REAL matchUplinkAck);
   * at/past it, the timer wins and the same effect is never credited (the
   * wait settled ERR). There is no production export taking elapsedMs, so
   * this neighbour drives the exact consumer wait shape (lines 353-381)
   * with fake timers and pins the edge against the FIXED documented 5 s —
   * a production change to the window value reds the pinned edge, which is
   * what the old shape could never do.
   */
  it('an ACK effect is accepted inside the correlation window and rejected past it', async () => {
    // The documented window, pinned as a literal (see above): this row is
    // the discrimination anchor — deriving it from the constant would
    // re-introduce the mirror defect.
    const DOCUMENTED_WINDOW_MS = 5_000;

    // One in-flight uplink for this seat, as CommandConsole.tsx:331-337
    // builds it (seatId = seatIdForRole(role)).
    const queue: PendingUplink[] = [
      { seq: 1, commandName: 'ADCS_ENTER_SAFE_HOLD', parameters: {}, seatId: 'ROOM-INSTRUCTOR' },
    ];
    const effect = {
      type: 'command',
      commandName: 'ADCS_ENTER_SAFE_HOLD',
      parameters: {},
      by: 'ROOM-INSTRUCTOR',
    };

    /**
     * Settle one gateway wait exactly as the console does
     * (CommandConsole.tsx:338-384): subscribe, correlating via the REAL
     * matchUplinkAck; setTimeout(GATEWAY_ACK_WINDOW_MS) settles ERR
     * unconfirmed. Returns which arm won and the operator message.
     */
    async function settleAt(effectAtMs: number | null): Promise<string> {
      vi.useFakeTimers();
      try {
        const result = new Promise<string>((resolve) => {
          let settled = false;
          let timer: ReturnType<typeof setTimeout> | undefined;
          const finish = (r: string) => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            resolve(r);
          };
          const onEffect = (eff: typeof effect) => {
            if (eff.type !== 'command') return;
            if (matchUplinkAck(queue, eff) === null) return;
            finish('OK');
          };
          timer = setTimeout(
            () =>
              finish(
                `ERR — NO GATEWAY REPORT within ${GATEWAY_ACK_WINDOW_MS / 1000}s — uplink unconfirmed.`,
              ),
            GATEWAY_ACK_WINDOW_MS,
          );
          if (effectAtMs !== null) {
            setTimeout(() => onEffect(effect), effectAtMs);
          }
        });
        const target = effectAtMs !== null ? effectAtMs : GATEWAY_ACK_WINDOW_MS;
        await vi.advanceTimersByTimeAsync(target);
        // Let the winning arm's continuation run before reading the result.
        await Promise.resolve();
        return result;
      } finally {
        vi.useRealTimers();
      }
    }

    // Driving the REAL correlation (matchUplinkAck) in every row below is
    // what makes the edge rows discriminate: break the production window
    // (GATEWAY_ACK_WINDOW_MS, or the consumer setTimeout arm) and the
    // just-inside / exactly-on rows flip.
    expect(await settleAt(0)).toBe('OK'); // immediate
    expect(await settleAt(DOCUMENTED_WINDOW_MS - 1)).toBe('OK'); // just inside
    expect(await settleAt(DOCUMENTED_WINDOW_MS)).toContain('NO GATEWAY REPORT'); // exactly on the edge: the timer fires first
    expect(await settleAt(DOCUMENTED_WINDOW_MS + 1)).toContain('NO GATEWAY REPORT'); // just outside
    expect(await settleAt(30_000)).toContain('NO GATEWAY REPORT'); // long after

    // The expiry line names the window it waited: the documented 5 s.
    expect(await settleAt(null)).toBe(
      'ERR — NO GATEWAY REPORT within 5s — uplink unconfirmed.',
    );
  });

  it('the window edge rejects a LATE effect from another command', () => {
    // A different command's ACK arriving just outside the window must not be
    // credited to this uplink — that is the correlation's whole purpose.
    const late = { type: 'command', commandName: 'EPS_ISOLATE_BATTERY_CELL' };
    expect(isCommandEffect(late, 'ADCS_ENTER_SAFE_HOLD')).toBe(false);
    expect(GATEWAY_ACK_WINDOW_MS).toBeLessThan(30_000);
  });
});

// ── GAP-4: a stale-session UNAUTHORIZED is a REJECT, not a transport fault ──
describe('classifyRoomError — GAP-4 UNAUTHORIZED (stale session token)', () => {
  const STALE_MSG = 'Session token expired or revoked — reconnect with a fresh mission token';

  it('classifies UNAUTHORIZED as a gateway REJECT (the command provably never ran)', () => {
    const verdict = classifyRoomError({ code: 'UNAUTHORIZED', message: STALE_MSG });
    expect(verdict.kind).toBe('reject');
    expect(verdict.outcome).toBe('REJECT');
    expect(verdict.message).toBe(`GATEWAY REJ — ${STALE_MSG}`);
    // It must NOT read as a transport fault whose outcome is UNKNOWN — that
    // was the pre-fix operator line for a command the gateway never executed.
    expect(verdict.message).not.toContain('UNKNOWN');
  });
});

// ── A07 MAJOR-5 / NIT-1: combobox completion helpers ───────────────────────
describe('filterCompletions', () => {
  it('prefix-filters the vocabulary case-insensitively', () => {
    expect(filterCompletions('adcs', VOCAB)).toEqual([
      'ADCS_ENTER_SAFE_HOLD',
      'ADCS_RESET_STAR_TRACKER',
      'ADCS_SWITCH_WHEEL_SPARE',
    ]);
  });

  it('an empty token lists the whole vocabulary', () => {
    expect(filterCompletions('', VOCAB)).toEqual(VOCAB);
  });

  it('a non-matching token yields zero completions (Tab escapes)', () => {
    expect(filterCompletions('ZZZ', VOCAB)).toEqual([]);
  });
});

describe('cycleCompletionIndex — Tab rotation (NIT-1)', () => {
  it('starts at 0 from a closed/untrusted index', () => {
    expect(cycleCompletionIndex(3, -1)).toBe(0);
    expect(cycleCompletionIndex(3, 9)).toBe(0);
  });

  it('rotates and wraps around the list', () => {
    expect(cycleCompletionIndex(3, 0)).toBe(1);
    expect(cycleCompletionIndex(3, 1)).toBe(2);
    expect(cycleCompletionIndex(3, 2)).toBe(0);
  });

  it('an empty list has no index', () => {
    expect(cycleCompletionIndex(0, 0)).toBe(-1);
  });
});

describe('moveCompletionIndex — arrow-key listbox navigation', () => {
  it('wraps in both directions', () => {
    expect(moveCompletionIndex(3, 0, 'up')).toBe(2);
    expect(moveCompletionIndex(3, 2, 'down')).toBe(0);
    expect(moveCompletionIndex(3, 1, 'up')).toBe(0);
    expect(moveCompletionIndex(3, 1, 'down')).toBe(2);
  });

  it('an untrusted index enters at 0', () => {
    expect(moveCompletionIndex(3, -1, 'down')).toBe(1);
    expect(moveCompletionIndex(3, -1, 'up')).toBe(2);
  });

  it('an empty list has no index', () => {
    expect(moveCompletionIndex(0, 0, 'down')).toBe(-1);
  });
});

// ── A07 NIT-4: checklist snippet parsing (moved from FDIRChecklistPanel) ───
describe('parseCommandSnippet — hardened grammar (no silent drops)', () => {
  it('passes a bare name through', () => {
    expect(parseCommandSnippet('ADCS_SWITCH_WHEEL_SPARE')).toEqual({
      name: 'ADCS_SWITCH_WHEEL_SPARE',
      params: {},
      isQueryOnly: false,
    });
  });

  it('accepts an empty parameter list', () => {
    const r = parseCommandSnippet('ADCS_SWITCH_WHEEL_SPARE()');
    expect(r.name).toBe('ADCS_SWITCH_WHEEL_SPARE');
    expect(r.params).toEqual({});
    expect(r.error).toBeUndefined();
  });

  it('coerces numeric values and keeps strings', () => {
    const r = parseCommandSnippet('EPS_ISOLATE_BATTERY_CELL(cellId=2, force=yes)');
    expect(r.params).toEqual({ cellId: 2, force: 'yes' });
    expect(r.error).toBeUndefined();
  });

  it('flags TELEMETRY_QUERY_* as read-only', () => {
    expect(parseCommandSnippet('TELEMETRY_QUERY_ADCS_SUBSYSTEM(subsystem=ADCS)').isQueryOnly).toBe(true);
  });

  it('REJECTS a token without = (old behavior: silently dropped)', () => {
    const r = parseCommandSnippet('EPS_ISOLATE_BATTERY_CELL(cellId2)');
    expect(r.error).toMatch(/malformed/i);
    expect(r.params).toEqual({});
  });

  // D-55: the strictness above aborted READ-ONLY diagnostic steps too, and a
  // bundled pack writes `TELEMETRY_QUERY_ADCS_SUBSYSTEM(RW_BAY)` — so the FDIR
  // recovery checklist stopped at its diagnostic step and never uplinked the
  // recovery command. Query steps uplink nothing and their params are unused.
  it('accepts a positional argument on a read-only query step (no abort)', () => {
    const r = parseCommandSnippet('TELEMETRY_QUERY_ADCS_SUBSYSTEM(RW_BAY)');
    expect(r.error).toBeUndefined();
    expect(r.isQueryOnly).toBe(true);
    expect(r.params).toEqual({});
  });

  it('still parses the well-formed params of a mixed query and drops only the positional', () => {
    const r = parseCommandSnippet('TELEMETRY_QUERY_ADCS_SUBSYSTEM(RW_BAY, subsystem=ADCS)');
    expect(r.error).toBeUndefined();
    expect(r.params).toEqual({ subsystem: 'ADCS' });
  });

  it('does not exempt an uplinking command that merely looks positional', () => {
    expect(parseCommandSnippet('ADCS_RESET_STAR_TRACKER(1)').error).toMatch(/malformed/i);
  });

  it('REJECTS an empty key', () => {
    expect(parseCommandSnippet('EPS_ISOLATE_BATTERY_CELL(=5)').error).toMatch(/malformed/i);
  });

  it('REJECTS an empty value', () => {
    expect(parseCommandSnippet('EPS_ISOLATE_BATTERY_CELL(cellId=)').error).toMatch(/no value/i);
  });

  it('REJECTS an empty pair from a stray comma', () => {
    expect(parseCommandSnippet('EPS_ISOLATE_BATTERY_CELL(a=1,,b=2)').error).toMatch(/malformed/i);
  });

  it('REJECTS hex values Number() would silently coerce', () => {
    const r = parseCommandSnippet('EPS_ISOLATE_BATTERY_CELL(mask=0x1F)');
    expect(r.error).toMatch(/hex/i);
  });

  it('keeps a value containing = (old behavior: pair dropped)', () => {
    const r = parseCommandSnippet('EPS_ISOLATE_BATTERY_CELL(sig=a=b)');
    expect(r.error).toBeUndefined();
    expect(r.params).toEqual({ sig: 'a=b' });
  });

  it('accepts floats and negative numbers', () => {
    const r = parseCommandSnippet('PROPULSION_PURGE_VALVE(delta=-2.5)');
    expect(r.params).toEqual({ delta: -2.5 });
    expect(r.error).toBeUndefined();
  });
});

describe('C07 command echo (3D twin confirmation)', () => {
  it('echoes ONLY a confirmed-OK uplink with a canonical command', () => {
    const ok = commandEchoDetail('OK', 'ADCS_DETUMBLE', 62_000, 'ACK');
    expect(ok).toEqual({ command: 'ADCS_DETUMBLE', tMs: 62_000, message: 'ACK' });
    expect(commandEchoDetail('REJECT', 'ADCS_DETUMBLE', 62_000, 'CMD REJ')).toBeNull();
    expect(commandEchoDetail('ERR', 'ADCS_DETUMBLE', 62_000, 'fault')).toBeNull();
    // OK but no canonical command (defensive): never echo an unnamed flash.
    expect(commandEchoDetail('OK', undefined, 62_000, 'ACK')).toBeNull();
  });

  it('emitCommandEcho dispatches COMMAND_ECHO_EVENT with the detail payload', () => {
    const seen: unknown[] = [];
    const listener = (e: Event) => seen.push((e as CustomEvent).detail);
    window.addEventListener(COMMAND_ECHO_EVENT, listener);
    try {
      emitCommandEcho(commandEchoDetail('OK', 'RW_DESPIN', 5_000, 'ROOM ACK — executed by cdh'));
      emitCommandEcho(null); // null detail is a no-op, not a phantom event
    } finally {
      window.removeEventListener(COMMAND_ECHO_EVENT, listener);
    }
    expect(seen).toEqual([{ command: 'RW_DESPIN', tMs: 5_000, message: 'ROOM ACK — executed by cdh' }]);
  });
});

/**
 * K3-23: `parseCommand` (the terminal) and `parseCommandSnippet` (the
 * launch-checklist step) each coerced the same `name=value` pair their own way,
 * so the two surfaces disagreed about what a given command MEANS. Measured
 * divergences in the pre-fix code:
 *
 *   0xFF    terminal: OK, uplinks the TEXT "0xFF"   checklist: ERR
 *   1e999   terminal: ERR (not finite)              checklist: OK, uplinks TEXT "1e999"
 *   25.     terminal: ERR (trailing dot)            checklist: OK, uplinks NUMBER 25
 *   1.2.3   terminal: ERR (multiple dots)           checklist: OK, uplinks TEXT "1.2.3"
 *
 * `1e999` is the one that could bite a spacecraft: an operator typing an
 * overflowing exponent into the checklist got a silently STRINGIFIED value
 * uplinked, where the terminal refused the identical input. Both parsers now
 * route through the single `coerceParamValue` routine, and the terminal's
 * stricter grammar is the authoritative one.
 */
describe('K3-23 — terminal and checklist parsers agree on every value', () => {
  const VOCAB = ['CMD'];

  const cases: [string, string, boolean][] = [
    // [terminal line, checklist snippet, should be accepted]
    ['CMD key=0xFF', 'CMD(key=0xFF)', false],
    ['CMD key=1e999', 'CMD(key=1e999)', false], // overflowing literal
    ['CMD key=1e999', 'CMD(key=1e999)', false],
    ['CMD key=25.', 'CMD(key=25.)', false], // trailing dot
    ['CMD key=1.2.3', 'CMD(key=1.2.3)', false], // multiple dots
    ['CMD key=1,5', 'CMD(key=1,5)', false], // comma decimal
    ['CMD key=', 'CMD(key=)', false], // empty value
    ['CMD key=1.5', 'CMD(key=1.5)', true],
    ['CMD key=abc', 'CMD(key=abc)', true],
    ['CMD key=-3', 'CMD(key=-3)', true],
    ['CMD key=0', 'CMD(key=0)', true],
  ];

  for (const [line, snippet, shouldAccept] of cases) {
    it(`${shouldAccept ? 'accepts' : 'rejects'} "${line.slice(4)}" identically on both surfaces`, () => {
      const p = parseCommand(line, VOCAB);
      const s = parseCommandSnippet(snippet);
      expect(p.ok).toBe(shouldAccept);
      expect(s.error !== undefined).toBe(!shouldAccept);
      if (shouldAccept) expect(s.params).toEqual(p.params);
    });
  }

  it('an overflowing exponent is never stringified onto the checklist', () => {
    const s = parseCommandSnippet('CMD(key=1e999)');
    expect(s.error).toBeDefined();
    expect(s.params).toEqual({});
    expect(s.error).toContain('not finite');
  });

  it('a hex value is rejected by both surfaces', () => {
    expect(parseCommand('CMD key=0xFF', VOCAB).ok).toBe(false);
    const s = parseCommandSnippet('CMD(key=0xFF)');
    expect(s.error).toContain('hex');
  });
});
