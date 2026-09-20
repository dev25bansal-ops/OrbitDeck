/**
 * D23: commandVocabulary shared module test depth.
 * Covers FLIGHT_COMMANDS completeness, TRAINEE_ALLOWED_COMMANDS subset
 * invariant, VOICE_COMMAND_PHRASES coverage, and naming conventions.
 */
import { describe, it, expect } from 'vitest';
import {
  FLIGHT_COMMANDS,
  TRAINEE_ALLOWED_COMMANDS,
  VOICE_COMMAND_PHRASES,
} from '../../shared/commandVocabulary.js';

describe('D23: FLIGHT_COMMANDS', () => {
  it('contains exactly 8 flight-qualified commands', () => {
    expect(FLIGHT_COMMANDS.length).toBe(8);
  });

  it('all entries are SCREAMING_SNAKE_CASE', () => {
    for (const cmd of FLIGHT_COMMANDS) {
      expect(cmd).toMatch(/^[A-Z][A-Z0-9_]*$/);
    }
  });

  it('has no duplicates', () => {
    expect(new Set(FLIGHT_COMMANDS).size).toBe(FLIGHT_COMMANDS.length);
  });

  it('includes the B06-promoted secondary star tracker command', () => {
    expect(FLIGHT_COMMANDS).toContain('ADCS_SWITCH_SECONDARY_STAR_TRACKER');
  });

  it('includes critical instructor-only wheel spare command', () => {
    expect(FLIGHT_COMMANDS).toContain('ADCS_SWITCH_WHEEL_SPARE');
  });

  it('commands are grouped by subsystem prefix', () => {
    const prefixes = new Set(FLIGHT_COMMANDS.map((c) => c.split('_')[0]));
    expect(prefixes.has('ADCS')).toBe(true);
    expect(prefixes.has('EPS')).toBe(true);
    expect(prefixes.has('PROPULSION')).toBe(true);
    expect(prefixes.has('TELEMETRY')).toBe(true);
  });
});

describe('D23: TRAINEE_ALLOWED_COMMANDS', () => {
  it('is a subset of FLIGHT_COMMANDS (invariant)', () => {
    for (const cmd of TRAINEE_ALLOWED_COMMANDS) {
      expect(FLIGHT_COMMANDS, `${cmd} must be in FLIGHT_COMMANDS`).toContain(cmd);
    }
  });

  it('excludes ADCS_SWITCH_WHEEL_SPARE (instructor-only)', () => {
    expect(TRAINEE_ALLOWED_COMMANDS).not.toContain('ADCS_SWITCH_WHEEL_SPARE');
  });

  it('includes the safe trainee commands', () => {
    expect(TRAINEE_ALLOWED_COMMANDS).toContain('TELEMETRY_QUERY_ADCS_SUBSYSTEM');
    expect(TRAINEE_ALLOWED_COMMANDS).toContain('ADCS_SWITCH_SECONDARY_STAR_TRACKER');
  });

  it('has no duplicates', () => {
    expect(new Set(TRAINEE_ALLOWED_COMMANDS).size).toBe(TRAINEE_ALLOWED_COMMANDS.length);
  });
});

describe('D23: VOICE_COMMAND_PHRASES', () => {
  it('has an entry for every FLIGHT_COMMAND', () => {
    for (const cmd of FLIGHT_COMMANDS) {
      expect(VOICE_COMMAND_PHRASES, `missing voice phrases for ${cmd}`).toHaveProperty(cmd);
    }
  });

  it('every command has at least 2 spoken phrases', () => {
    for (const cmd of FLIGHT_COMMANDS) {
      const phrases = VOICE_COMMAND_PHRASES[cmd];
      expect(phrases.length, `${cmd} too few phrases`).toBeGreaterThanOrEqual(2);
    }
  });

  it('all phrases are non-empty strings', () => {
    for (const cmd of FLIGHT_COMMANDS) {
      for (const phrase of VOICE_COMMAND_PHRASES[cmd]) {
        expect(phrase.length).toBeGreaterThan(0);
        // Phrases must not be the raw SCREAMING_SNAKE enum name
        expect(phrase).not.toMatch(/^[A-Z][A-Z0-9_]+$/);
      }
    }
  });

  it('no phrase is identical to the raw enum name', () => {
    for (const cmd of FLIGHT_COMMANDS) {
      for (const phrase of VOICE_COMMAND_PHRASES[cmd]) {
        expect(phrase, `raw enum "${cmd}" should not be a voice phrase`).not.toBe(cmd);
      }
    }
  });

  it('includes acoustic letter-spelling for subsystem prefixes', () => {
    const adcsPhrases = VOICE_COMMAND_PHRASES.ADCS_ENTER_SAFE_HOLD;
    const hasAcoustic = adcsPhrases.some((p) => p.includes('A D C S'));
    expect(hasAcoustic).toBe(true);
  });
});
