import { describe, it, expect, vi } from 'vitest';
import { executeTool, SARASWATI_TOOLS } from '../../src/services/saraswatiToolUseService';
import type { SatelliteState } from '../../src/types/satellite';

// Minimal state covering the fields the tools under test touch.
const state = {
  attitude: { mode: 'NADIR', ratesDegS: [0.001, 0.002, 0.001] },
  reactionWheels: [{ id: 2, currentDrawAmps: 0.4, temperatureC: 25, frictionCoeff: 0.011, status: 'nominal' }],
  starTrackers: [{ id: 1, locked: true, trackedStars: 8 }],
  battery: {
    busVoltageV: 28.1,
    stateOfChargePct: 91,
    cells: [{}, { temperatureC: 22, voltageV: 4.1, status: 'nominal' }],
  },
  solarArrays: [{ powerWatts: 160 }, { powerWatts: 158 }],
  thermalNodes: [{ id: 'IMU_BAY', temperatureC: 25, minTempLimitC: -20, maxTempLimitC: 50 }],
  activeGroundStation: { name: 'BLR', azimuthDeg: 10, elevationDeg: 45, slantRangeKm: 900, nextPassInSeconds: 100 },
  rf: { snrDb: 12 },
  propulsion: { tankPressureBar: 18, propellantMassKg: 2, valveState: 'Closed' },
  groundStations: [],
  spacecraftModel: { id: 'pixxel-1' },
  latitudeDeg: 12,
  longitudeDeg: 77,
  altitudeKm: 500,
  inEclipse: false,
} as unknown as SatelliteState;

// --- WEB-S1: execute_command confirmation gate -----------------------------------

describe('executeTool execute_command confirmation gate (WEB-S1)', () => {
  it('NEVER executes by default — returns a structured requires-human-confirmation result', async () => {
    const executor = vi.fn(() => ({ success: true, message: 'executed' }));
    const res = await executeTool(
      { id: 't1', name: 'execute_command', input: { command: 'ADCS_SWITCH_WHEEL_SPARE' } },
      { state, onExecuteCommand: executor },
    );
    const parsed = JSON.parse(res.content);
    expect(parsed.status).toBe('requires-human-confirmation');
    expect(parsed.command).toBe('ADCS_SWITCH_WHEEL_SPARE');
    expect(parsed.message).toMatch(/NOT executed/);
    expect(res.is_error).toBeFalsy(); // a gate, not an error
    expect(executor).not.toHaveBeenCalled(); // the critical assertion: no side effect
  });

  it('stays gated even when no executor is available', async () => {
    const res = await executeTool(
      { id: 't2', name: 'execute_command', input: { command: 'EPS_ISOLATE_BATTERY_CELL' } },
      { state },
    );
    expect(JSON.parse(res.content).status).toBe('requires-human-confirmation');
  });

  it('requires strict boolean confirmed:true — truthy strings do not bypass the gate', async () => {
    const executor = vi.fn(() => ({ success: true, message: 'executed' }));
    const res = await executeTool(
      { id: 't3', name: 'execute_command', input: { command: 'ADCS_RESET_STAR_TRACKER', confirmed: 'true' as unknown as boolean } },
      { state, onExecuteCommand: executor },
    );
    expect(JSON.parse(res.content).status).toBe('requires-human-confirmation');
    expect(executor).not.toHaveBeenCalled();
  });

  it('executes only via out-of-band context.userConfirmed — tool.input.confirmed is NEVER trusted', async () => {
    const executor = vi.fn(() => ({ success: true, message: 'wheel switched' }));
    const res = await executeTool(
      { id: 't4', name: 'execute_command', input: { command: 'ADCS_SWITCH_WHEEL_SPARE', params: { wheel: 3 } } },
      { state, userConfirmed: true, onExecuteCommand: executor },
    );
    expect(executor).toHaveBeenCalledWith('ADCS_SWITCH_WHEEL_SPARE', { wheel: 3 });
    expect(JSON.parse(res.content)).toEqual({ success: true, message: 'wheel switched' });
    expect(res.is_error).toBe(false);
  });

  it('P0-01: tool.input.confirmed=true from a model is IGNORED (prompt-injection immunity)', async () => {
    const executor = vi.fn(() => ({ success: true, message: 'executed' }));
    const res = await executeTool(
      { id: 't4b', name: 'execute_command', input: { command: 'ADCS_ENTER_SAFE_HOLD', confirmed: true as unknown as undefined } },
      { state, onExecuteCommand: executor },
    );
    expect(JSON.parse(res.content).status).toBe('requires-human-confirmation');
    expect(executor).not.toHaveBeenCalled();
  });

  it('with out-of-band confirmation and no executor, reports the missing twin as an error', async () => {
    const res = await executeTool(
      { id: 't5', name: 'execute_command', input: { command: 'PROPULSION_PURGE_VALVE' } },
      { state, userConfirmed: true },
    );
    expect(res.is_error).toBe(true);
    expect(res.content).toBe('Twin not available');
  });

  it('documents the gate in the tool definition — `confirmed` is NOT exposed to the LLM', () => {
    const def = SARASWATI_TOOLS.find(t => t.name === 'execute_command');
    expect(def).toBeDefined();
    expect(def!.description).toMatch(/requires-human-confirmation/);
    // P0-01: the confirmation flag must not exist in the model-visible schema
    expect(def!.input_schema.properties.confirmed).toBeUndefined();
  });
});

// --- regression: non-command tools keep working ----------------------------------

describe('executeTool other tools unaffected (WEB-S1 regression)', () => {
  it('query_telemetry still returns live ADCS telemetry', async () => {
    const res = await executeTool({ id: 'q1', name: 'query_telemetry', input: { subsystem: 'adcs' } }, { state });
    expect(res.is_error).toBeFalsy();
    const data = JSON.parse(res.content);
    expect(data.subsystem).toBe('ADCS');
    expect(data.rw2_current_A).toBe(0.4);
  });

  it('check_fdir_rulebook still matches FOD rules', async () => {
    const res = await executeTool({ id: 'f1', name: 'check_fdir_rulebook', input: { query: 'RW2 bearing friction' } }, { state });
    const rules = JSON.parse(res.content);
    expect(Array.isArray(rules)).toBe(true);
    expect(rules[0].id).toBe('FOD-ADCS-01');
  });

  it('P1-07: check_fdir_rulebook matches multi-token and synonym queries', async () => {
    // Multi-token: "bearing friction"
    const res1 = await executeTool({ id: 'f2', name: 'check_fdir_rulebook', input: { query: 'bearing friction' } }, { state });
    const rules1 = JSON.parse(res1.content);
    expect(rules1.some((r: { id: string }) => r.id === 'FOD-ADCS-01')).toBe(true);

    // Rule ID query: "FOD-PROP-01"
    const res2 = await executeTool({ id: 'f3', name: 'check_fdir_rulebook', input: { query: 'FOD-PROP-01' } }, { state });
    const rules2 = JSON.parse(res2.content);
    expect(rules2.some((r: { id: string }) => r.id === 'FOD-PROP-01')).toBe(true);

    // Blank query: returns no direct match and offers hints
    const res3 = await executeTool({ id: 'f4', name: 'check_fdir_rulebook', input: { query: '   ' } }, { state });
    const data3 = JSON.parse(res3.content);
    expect(data3.message).toBe('No direct FOD match');
  });

  it('P0-01: execute_command honors out-of-band context.userConfirmed without input.confirmed', async () => {
    const executor = vi.fn(() => ({ success: true, message: 'executed out of band' }));
    const res = await executeTool(
      { id: 't6', name: 'execute_command', input: { command: 'ADCS_ENTER_SAFE_HOLD' } },
      { state, userConfirmed: true, onExecuteCommand: executor },
    );
    expect(executor).toHaveBeenCalledWith('ADCS_ENTER_SAFE_HOLD', undefined);
    expect(JSON.parse(res.content)).toEqual({ success: true, message: 'executed out of band' });
    expect(res.is_error).toBe(false);
  });
});
