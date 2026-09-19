/**
 * W4C (2026-09-19): commandConsoleLogic unit suite — the terminal grammar
 * guardrails. Parsing, suggestions, ring-buffer bookkeeping, history recall
 * and echo formatting are pure, so the whole contract is testable without
 * React, the twin, or a clock.
 */
import { describe, it, expect } from 'vitest';
import { FLIGHT_COMMANDS } from '@shared/commandVocabulary';
import {
  appendLog,
  consoleAccess,
  formatEcho,
  formatTplus,
  historyNav,
  parseCommand,
  suggestCommands,
  LOG_CAP,
  type CommandLogEntry,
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
// room role).
describe('consoleAccess — seat → uplink permission', () => {
  it('instructor seat may uplink as FLIGHT OPS', () => {
    expect(consoleAccess('instructor')).toEqual({ canUplink: true, label: 'FLIGHT OPS' });
  });

  it('trainee seat may uplink as FLIGHT OPS', () => {
    expect(consoleAccess('trainee')).toEqual({ canUplink: true, label: 'FLIGHT OPS' });
  });

  it('observer seat is READ-ONLY with uplink locked', () => {
    expect(consoleAccess('observer')).toEqual({ canUplink: false, label: 'READ-ONLY' });
  });

  it('null role (no room) is SOLO and keeps W4C uplink behavior', () => {
    expect(consoleAccess(null)).toEqual({ canUplink: true, label: 'SOLO' });
  });

  it('unknown role string FAILS CLOSED to READ-ONLY (no uplink)', () => {
    expect(consoleAccess('fleet-captain')).toEqual({ canUplink: false, label: 'READ-ONLY' });
    expect(consoleAccess('')).toEqual({ canUplink: false, label: 'READ-ONLY' });
    // Case-sensitive gateway ids: a mis-cased 'Observer' is unrecognized
    // and also fails closed — same locked outcome, no accidental uplink.
    expect(consoleAccess('Observer')).toEqual({ canUplink: false, label: 'READ-ONLY' });
  });

  it('never grants uplink to anything but instructor/trainee/null', () => {
    for (const role of ['observer', 'guest', 'ADMIN', 'instructor ', ' tra inee']) {
      expect(consoleAccess(role).canUplink).toBe(false);
    }
  });
});
