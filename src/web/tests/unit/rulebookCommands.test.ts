import { describe, expect, it } from 'vitest';
import { SatelliteDigitalTwin } from '../../src/sim/physicsEngine';
import { SCENARIO_LIBRARY } from '../../src/scenarios/scenarioLibrary';

/**
 * W42 command-validity lint (BUG-04 closure): every command the product *suggests* to an
 * operator — FOD rulebook immediate actions, SARASWATI tool enum, and scenario checklist
 * command_snippets — must actually execute on the twin. This test fails on any future
 * rulebook/copy edit that references an unimplemented command (the way EPS_SHED_NONESSENTIAL_LOADS
 * and TELEMETRY_QUERY_ADCS_SUBSYSTEM used to draw CMD REJ mid-drill).
 */

const RULEBOOK_COMMANDS: Array<{ id: string; command: string; params?: Record<string, unknown> }> = [
  { id: 'FOD-ADCS-01', command: 'ADCS_SWITCH_WHEEL_SPARE' },
  { id: 'FOD-ADCS-02', command: 'ADCS_SWITCH_SECONDARY_STAR_TRACKER' },
  { id: 'FOD-ADCS-02', command: 'ADCS_RESET_STAR_TRACKER', params: { trackerId: 1 } },
  { id: 'FOD-EPS-01', command: 'EPS_ISOLATE_BATTERY_CELL', params: { cellId: 2 } },
  { id: 'FOD-EPS-01/02', command: 'EPS_SHED_NONESSENTIAL_LOADS' },
  { id: 'FOD-EPS-02', command: 'EPS_ENABLE_EMERGENCY_SHEDDING' },
  { id: 'FOD-PROP-01', command: 'PROPULSION_PURGE_VALVE' },
  { id: 'FOD-THERMAL-01', command: 'SET_ATTITUDE_MODE', params: { mode: 'SunPointing' } },
  { id: 'FOD-THERMAL-02', command: 'TELEMETRY_QUERY_ADCS_SUBSYSTEM', params: { subsystem: 'EPS' } },
  { id: 'FOD-COMMS-01', command: 'ADCS_RESET_STAR_TRACKER', params: { trackerId: 1 } },
  { id: 'FOD-COMMS-02', command: 'SET_ATTITUDE_MODE', params: { mode: 'NadirPointing' } },
];

/** Command names suggested by the SARASWATI execute_command tool enum. */
const SARASWATI_TOOL_COMMANDS = [
  'ADCS_SWITCH_WHEEL_SPARE',
  'ADCS_ENTER_SAFE_HOLD',
  'EPS_ISOLATE_BATTERY_CELL',
  'EPS_SHED_NONESSENTIAL_LOADS',
  'PROPULSION_PURGE_VALVE',
  'ADCS_RESET_STAR_TRACKER',
  'TELEMETRY_QUERY_ADCS_SUBSYSTEM',
];

/** Command names referenced by canonical scenario checklists (execute-type steps). */
function scenarioCommandNames(): string[] {
  return SCENARIO_LIBRARY.flatMap((s) =>
    s.steps.map((st) => st.commandSnippet).filter((c): c is string => Boolean(c))
  ).map((snippet) => snippet.replace(/\(.*$/, '').trim());
}

describe('W42 rulebook command-validity lint', () => {
  it('every FOD rulebook immediate-action command executes on the twin (no CMD REJ: Unknown)', () => {
    for (const rule of RULEBOOK_COMMANDS) {
      const twin = new SatelliteDigitalTwin();
      const result = twin.executeCommand(rule.command, rule.params ?? {});
      expect(
        result.success,
        `${rule.id}: ${rule.command} was rejected — ${result.message}`
      ).toBe(true);
      expect(result.message, rule.id).not.toContain('Unknown command');
    }
  });

  it('every SARASWATI tool-enum command executes on the twin', () => {
    for (const command of SARASWATI_TOOL_COMMANDS) {
      const twin = new SatelliteDigitalTwin();
      const result = twin.executeCommand(command, command === 'TELEMETRY_QUERY_ADCS_SUBSYSTEM' ? { subsystem: 'ADCS' } : {});
      expect(result.success, `${command} → ${result.message}`).toBe(true);
    }
  });

  it('scenario checklist command snippets are implemented (query commands return real data)', () => {
    for (const name of new Set(scenarioCommandNames())) {
      const twin = new SatelliteDigitalTwin();
      const result = twin.executeCommand(name);
      expect(result.success, `${name} → ${result.message}`).toBe(true);
    }
    // The RW-001 diagnostic query must return a real snapshot, not an empty ACK.
    const twin = new SatelliteDigitalTwin();
    const query = twin.executeCommand('TELEMETRY_QUERY_ADCS_SUBSYSTEM', { subsystem: 'ADCS' });
    expect(query.message).toMatch(/RW-1:.*A\/\d+rpm/);
  });

  it('TELEMETRY_QUERY_ADCS_SUBSYSTEM is read-only (state unchanged after query)', () => {
    const twin = new SatelliteDigitalTwin();
    const before = JSON.stringify(twin.getState());
    twin.executeCommand('TELEMETRY_QUERY_ADCS_SUBSYSTEM', { subsystem: 'EPS' });
    twin.executeCommand('TELEMETRY_QUERY_ADCS_SUBSYSTEM', { subsystem: 'PROPULSION' });
    expect(JSON.stringify(twin.getState())).toBe(before);
  });
});
