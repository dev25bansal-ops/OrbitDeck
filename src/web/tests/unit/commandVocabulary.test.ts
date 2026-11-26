/**
 * B06 (A07 MAJOR-1, 2026-09-19): shared command-vocabulary invariants.
 *
 * The trainee telecommand whitelist is single-sourced from
 * src/shared/commandVocabulary: the server RBAC gate (server.ts imports
 * TRAINEE_ALLOWED_COMMANDS) and every client seat surface (consoleAccess →
 * CommandConsole / TelemetryDashboard) read the SAME list. These tests pin
 * the contract so a future edit cannot silently widen trainee authority or
 * strand a whitelisted command outside the flight vocabulary.
 */
import { describe, expect, it } from 'vitest';
import {
  FLIGHT_COMMANDS,
  TRAINEE_ALLOWED_COMMANDS,
  VOICE_COMMAND_PHRASES,
} from '@shared/commandVocabulary';

describe('FLIGHT_COMMANDS — the 7+1 flight vocabulary', () => {
  it('is unique and non-empty', () => {
    expect(FLIGHT_COMMANDS.length).toBeGreaterThan(0);
    expect(new Set(FLIGHT_COMMANDS).size).toBe(FLIGHT_COMMANDS.length);
  });

  it('includes ADCS_SWITCH_SECONDARY_STAR_TRACKER (B06 +1 promotion)', () => {
    // The server's trainee whitelist permits this command; it must be
    // representable in the shared vocabulary (physics engine + FOD-ADCS-02
    // + scenario ADCS-ST-003 all treat it as flight-qualified).
    expect(FLIGHT_COMMANDS).toContain('ADCS_SWITCH_SECONDARY_STAR_TRACKER');
  });

  it('every command has at least one spoken voice phrase (no voice-surface drift)', () => {
    for (const cmd of FLIGHT_COMMANDS) {
      const phrases = VOICE_COMMAND_PHRASES[cmd];
      expect(phrases, `${cmd} needs a spoken form`).toBeDefined();
      expect(phrases.length).toBeGreaterThan(0);
    }
  });
});

describe('TRAINEE_ALLOWED_COMMANDS — the single-sourced RBAC whitelist', () => {
  it('is a strict subset of FLIGHT_COMMANDS', () => {
    for (const cmd of TRAINEE_ALLOWED_COMMANDS) {
      expect(FLIGHT_COMMANDS, `${cmd} must be flight-qualified`).toContain(cmd);
    }
  });

  it('is exactly the three commands the server gate permits', () => {
    // Pinned against the server semantics (server.ts telecommand_uplink):
    // a query command + two recovery commands. Any change here changes the
    // SERVER's RBAC surface — server.ts imports this list, so it follows
    // automatically; re-run the server socket tests in the same commit.
    // G2 added COMMS_REACQUIRE_SIGNAL: the trainee's own recovery action for
    // COMMS_LINK_LOSS (the procedure IS the operator bringing the link back).
    expect([...TRAINEE_ALLOWED_COMMANDS].sort()).toEqual([
      'ADCS_SWITCH_SECONDARY_STAR_TRACKER',
      'COMMS_REACQUIRE_SIGNAL',
      'TELEMETRY_QUERY_ADCS_SUBSYSTEM',
    ]);
  });

  it('excludes every critical instructor-only command', () => {
    expect(TRAINEE_ALLOWED_COMMANDS).not.toContain('ADCS_SWITCH_WHEEL_SPARE');
    expect(TRAINEE_ALLOWED_COMMANDS).not.toContain('ADCS_ENTER_SAFE_HOLD');
    expect(TRAINEE_ALLOWED_COMMANDS).not.toContain('EPS_ISOLATE_BATTERY_CELL');
    expect(TRAINEE_ALLOWED_COMMANDS).not.toContain('EPS_SHED_NONESSENTIAL_LOADS');
    expect(TRAINEE_ALLOWED_COMMANDS).not.toContain('PROPULSION_PURGE_VALVE');
    expect(TRAINEE_ALLOWED_COMMANDS).not.toContain('ADCS_RESET_STAR_TRACKER');
  });

  it('is unique', () => {
    expect(new Set(TRAINEE_ALLOWED_COMMANDS).size).toBe(TRAINEE_ALLOWED_COMMANDS.length);
  });
});
