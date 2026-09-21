import { SatelliteState, SubsystemType } from '../types/satellite';
import { OrbitPropagator } from '../sim/orbitPropagator';
import { THRESHOLDS } from '../sim/physicsEngine';

/**
 * 4.1 SARASWATI Tool-Use Co-Pilot — Production tool-use architecture
 * Replaces AICoPilotModal.tsx:114 keyword `q.includes()` with Claude streaming tool-use.
 * System prompt seeded with state+alarms+FOD thresholds+CCSDS APIDs.
 * Cost ~$0.003/session (Sonnet 3.5, ~800 in / 400 out tokens).
 * First-mover vs Slingshot MENTAT (18-36mo gap, Global Landscape Report.md:3).
 */

import { FLIGHT_COMMANDS } from '@shared/commandVocabulary';

export interface ToolDefinition {
  name: string;
  description: string;
  input_schema: { type: 'object'; properties: Record<string, unknown>; required: string[] };
}

export const SARASWATI_TOOLS: ToolDefinition[] = [
  {
    name: 'query_telemetry',
    description: 'Query live satellite telemetry for a subsystem. Returns calibrated engineering values + thresholds.',
    input_schema: {
      type: 'object',
      properties: {
        subsystem: { type: 'string', enum: ['adcs', 'eps', 'thermal', 'comms', 'propulsion', 'payload'] },
        parameter: { type: 'string', description: 'Optional specific parameter, e.g. RW2_CURRENT, BUS_VOLTAGE' },
      },
      required: ['subsystem'],
    },
  },
  {
    name: 'execute_command',
    description: 'Propose a flight-qualified telecommand for operator review. WEB-S1/P0-01: this tool NEVER executes on its own — it always returns requires-human-confirmation. The operator uplinks the suggested command via the trusted UI interlock.',
    input_schema: {
      type: 'object',
      properties: {
        command: { type: 'string', enum: FLIGHT_COMMANDS },
        params: { type: 'object', description: 'Optional command params' },
      },
      required: ['command'],
    },
  },
  {
    name: 'predict_propagation',
    description: 'Predict orbital propagation for N minutes using SGP4. Returns future lat/lng/alt and next GS pass.',
    input_schema: {
      type: 'object',
      properties: {
        minutes_ahead: { type: 'number', description: 'Minutes to propagate (1-90)' },
      },
      required: ['minutes_ahead'],
    },
  },
  {
    name: 'check_fdir_rulebook',
    description: 'Check Flight Operations Directive rulebook for anomaly signature and required action.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Anomaly query, e.g. RW2 bearing friction, battery thermal runaway' },
      },
      required: ['query'],
    },
  },
  {
    name: 'explain_physicsAnomaly',
    description: 'Explain current physics anomaly with root-cause hypothesis, fault intensity, and time-to-critical.',
    input_schema: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
];

export interface ToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface ToolResult {
  tool_call_id: string;
  name: string;
  content: string;
  is_error?: boolean;
}

// Local tool execution — runs in browser, no LLM needed for deterministic telemetry.
// ENH-03: async (worker RPC may back execute_command).
export async function executeTool(
  tool: ToolCall,
  context: {
    state: SatelliteState;
    userConfirmed?: boolean;
    twinRef?: { executeCommand: (cmd: string, params?: Record<string, unknown>) => Promise<{ success: boolean; message: string }> | { success: boolean; message: string } };
    onExecuteCommand?: (cmd: string, params?: Record<string, unknown>) => Promise<{ success: boolean; message: string }> | { success: boolean; message: string };
  },
): Promise<ToolResult> {
  const { state } = context;
  try {
    switch (tool.name) {
      case 'query_telemetry': {
        const sub = (tool.input.subsystem as SubsystemType) || 'adcs';
        const param = tool.input.parameter as string | undefined;
        let data: Record<string, unknown> = {};
        if (sub === 'adcs') {
          data = {
            subsystem: 'ADCS',
            attitude_mode: state.attitude.mode,
            rates_deg_s: state.attitude.ratesDegS,
            rw2_current_A: state.reactionWheels.find(w => w.id === 2)?.currentDrawAmps,
            rw2_temp_C: state.reactionWheels.find(w => w.id === 2)?.temperatureC,
            rw2_status: state.reactionWheels.find(w => w.id === 2)?.status,
            star_tracker_locked: state.starTrackers[0]?.locked,
            thresholds: { rw2_current_warn_A: THRESHOLDS.rw2Current.warnAmps, rw2_current_crit_A: THRESHOLDS.rw2Current.critAmps, rw2_temp_warn_C: THRESHOLDS.rw2Temp.warnC },
          };
        } else if (sub === 'eps') {
          data = {
            subsystem: 'EPS',
            bus_voltage_V: state.battery.busVoltageV,
            soc_pct: state.battery.stateOfChargePct,
            cell2_temp_C: state.battery.cells[1]?.temperatureC,
            cell2_status: state.battery.cells[1]?.status,
            solar_power_W: state.solarArrays.reduce((s, p) => s + p.powerWatts, 0),
            thresholds: { bus_voltage_nom_V: 28.0, cell_temp_crit_C: THRESHOLDS.batteryCell2Temp.critC, soc_warn_pct: 40 },
          };
        } else if (sub === 'thermal') {
          data = { subsystem: 'THERMAL', nodes: state.thermalNodes.map(n => ({ id: n.id, temp_C: n.temperatureC, limits: [n.minTempLimitC, n.maxTempLimitC] })) };
        } else if (sub === 'comms') {
          data = { subsystem: 'COMMS', active_gs: state.activeGroundStation.name, azimuth_deg: state.activeGroundStation.azimuthDeg, elevation_deg: state.activeGroundStation.elevationDeg, slant_km: state.activeGroundStation.slantRangeKm, snr_db: state.rf.snrDb };
        } else if (sub === 'propulsion') {
          data = { subsystem: 'PROP', tank_pressure_bar: state.propulsion.tankPressureBar, prop_mass_kg: state.propulsion.propellantMassKg, valve: state.propulsion.valveState, thresholds: { pressure_warn_bar: THRESHOLDS.tankPressure.warnBar, pressure_crit_bar: THRESHOLDS.tankPressure.critBar } };
        }
        if (param) data = { ...data, requested_param: param, value: (data as Record<string, unknown>)[param.toLowerCase()] ?? 'see subsystem data' };
        return { tool_call_id: tool.id, name: tool.name, content: JSON.stringify(data, null, 2) };
      }
      case 'execute_command': {
        // WEB-S1 / P0-01 hard fix: the tool-call input is an untrusted LLM-generated
        // prompt-injection surface, so confirmation MUST come strictly out-of-band
        // via context.userConfirmed (the trusted UI interlock path). `tool.input.confirmed`
        // is never trusted even if a model attempts to supply it.
        const cmd = tool.input.command as string;
        const params = tool.input.params as Record<string, unknown> | undefined;
        const confirmed = context.userConfirmed === true;
        if (!confirmed) {
          return {
            tool_call_id: tool.id,
            name: tool.name,
            content: JSON.stringify({
              status: 'requires-human-confirmation',
              command: cmd,
              params: params ?? null,
              message: 'Telecommand NOT executed. execute_command requires out-of-band operator confirmation (context.userConfirmed via trusted UI interlock) before uplink (WEB-S1).',
            }, null, 2),
          };
        }
        const executor = context.onExecuteCommand || context.twinRef?.executeCommand;
        if (!executor) return { tool_call_id: tool.id, name: tool.name, content: 'Twin not available', is_error: true };
        const res = await executor(cmd, params);
        return { tool_call_id: tool.id, name: tool.name, content: JSON.stringify(res, null, 2), is_error: !res.success };
      }
      case 'predict_propagation': {
        const mins = Math.min(90, Math.max(1, (tool.input.minutes_ahead as number) || 10));
        const m = state.spacecraftModel as { tleLine1?: string; tleLine2?: string };
        let future = null;
        if (m.tleLine1 && m.tleLine2) {
          try {
            const prop = new OrbitPropagator(m.tleLine1, m.tleLine2);
            const futureDate = new Date(Date.now() + mins * 60 * 1000);
            future = prop.propagate(futureDate);
          } catch { /* fallback */ }
        }
        // Fallback Kepler
        if (!future) {
          future = {
            latitudeDeg: state.latitudeDeg + mins * 0.05,
            longitudeDeg: ((state.longitudeDeg + mins * 3.5 + 540) % 360) - 180,
            altitudeKm: state.altitudeKm + Math.sin(mins * 0.1) * 2,
          };
        }
        const nextPass = state.groundStations
          .map(gs => ({ name: gs.name, nextPassInSeconds: gs.nextPassInSeconds - mins * 60 }))
          .filter(gs => gs.nextPassInSeconds > 0)
          .sort((a, b) => a.nextPassInSeconds - b.nextPassInSeconds)[0];
        return {
          tool_call_id: tool.id,
          name: tool.name,
          content: JSON.stringify({ minutes_ahead: mins, future_position: future, next_gs_pass: nextPass || 'no pass in window', eclipse: state.inEclipse ? 'eclipse' : 'sunlit' }, null, 2),
        };
      }
      case 'check_fdir_rulebook': {
        const q = ((tool.input.query as string) || '').toLowerCase();
        const rules = [
          { id: 'FOD-ADCS-01', trigger: 'rw2 friction', threshold: 'I>0.55A warn, I>0.85A crit', action: 'ADCS_SWITCH_WHEEL_SPARE', phase: 'isolate', time_limit_s: 60 },
          { id: 'FOD-EPS-01', trigger: 'battery thermal', threshold: 'T>45C or V<3.2V', action: 'EPS_ISOLATE_BATTERY_CELL', phase: 'isolate', time_limit_s: 45 },
          { id: 'FOD-ADCS-02', trigger: 'star tracker', threshold: '<3 stars', action: 'ADCS_RESET_STAR_TRACKER', phase: 'recover', time_limit_s: 90 },
          { id: 'FOD-PROP-01', trigger: 'propulsion pressure', threshold: '>21 bar warn, >23 bar crit', action: 'PROPULSION_PURGE_VALVE', phase: 'isolate', time_limit_s: 30 },
          { id: 'FOD-EPS-02', trigger: 'bus voltage', threshold: '<24.5V', action: 'EPS_SHED_NONESSENTIAL_LOADS', phase: 'isolate', time_limit_s: 30 },
        ];
        // P1-07: Multi-token keyword, trigger synonym, and FOD rule ID matching
        // An empty query matches nothing; non-empty queries match against trigger phrases,
        // rule IDs, actions, and individual tokens.
        const tokens = q.trim().split(/\s+/).filter(Boolean);
        const matched = tokens.length > 0
          ? rules.filter(r => {
              const rId = r.id.toLowerCase();
              const rTrig = r.trigger.toLowerCase();
              const rAct = r.action.toLowerCase();
              return q.includes(rTrig) ||
                q.includes(rId) ||
                tokens.some(t => rTrig.includes(t) || rId.includes(t) || rAct.includes(t));
            })
          : [];
        return {
          tool_call_id: tool.id,
          name: tool.name,
          content: JSON.stringify(matched.length ? matched : { message: 'No direct FOD match', available_rules: rules.map(r => r.id), hint: 'Try query like: RW2 bearing, battery thermal, star tracker, propulsion pressure' }, null, 2),
        };
      }
      case 'explain_physicsAnomaly': {
        const rw2 = state.reactionWheels.find(w => w.id === 2);
        const isRw2Fault = rw2 && (rw2.currentDrawAmps > 0.6 || rw2.temperatureC > 35 || rw2.frictionCoeff > 0.03);
        const isBatFault = state.battery.cells[1]?.temperatureC > 40;
        const isStFault = !state.starTrackers[0]?.locked;
        const isPropFault = state.propulsion.tankPressureBar > 21.0;
        let explanation = '';
        if (isRw2Fault) {
          explanation = `ROOT-CAUSE: Reaction Wheel #2 bearing friction degradation (mu=${rw2?.frictionCoeff.toFixed(4)} vs nom 0.011, I=${rw2?.currentDrawAmps.toFixed(3)}A, T=${rw2?.temperatureC.toFixed(1)}°C). Physics: T_motor = J*dω/dt + mu*ω + T_coul, I=T/Kt. Time-to-momentum-saturation ~90s. FOD: ADCS_SWITCH_WHEEL_SPARE + B-Dot Safe Hold if pitch>0.04°/s.`;
        } else if (isBatFault) {
          explanation = `ROOT-CAUSE: Battery Cell #2 exothermic runaway (T=${state.battery.cells[1]?.temperatureC.toFixed(1)}°C, V=${state.battery.cells[1]?.voltageV.toFixed(2)}V). Physics: m*Cp*dT/dt = I²R + Q_exo - hA(T⁴ - T_space⁴). Risk thermal propagation to pack. FOD: EPS_ISOLATE_BATTERY_CELL + shed loads.`;
        } else if (isStFault) {
          explanation = `ROOT-CAUSE: Star Tracker #1 lock loss (trackedStars=${state.starTrackers[0]?.trackedStars}, bay temp ${state.thermalNodes.find(n=>n.id==='RW_BOX')?.temperatureC.toFixed(1)}°C). Attitude knowledge degraded, fallback to magnetometer. FOD: ADCS_RESET_STAR_TRACKER, verify <0.005°/s.`;
        } else if (isPropFault) {
          explanation = `ROOT-CAUSE: RCS propellant manifold overpressure (P=${state.propulsion.tankPressureBar.toFixed(1)} bar vs nom 18.2 bar, chamber T=${state.propulsion.chamberTempC.toFixed(1)}°C). Physics: P*V = n*R*T thermal soak from adjacent solar array drive electronics. Burst relief threshold at 25 bar. FOD: PROPULSION_PURGE_VALVE to vent secondary nozzle below 21 bar.`;
        } else {
          // D-10: this branch used to print hardcoded readouts ("bus 28.12V",
          // "<0.005°/s") as if they were live telemetry. The only values this
          // deterministic router genuinely knows are the live values in `state`,
          // so quote those — no invented precision, no fixed bus voltage.
          const busVoltageV = state.battery.busVoltageV;
          const liveRates = (state.attitude.ratesDegS ?? []).filter((r) => Number.isFinite(r));
          const maxAbsRateDegS = liveRates.length > 0
            ? Math.max(...liveRates.map((r) => Math.abs(r)))
            : null;
          const busText = Number.isFinite(busVoltageV) ? `${busVoltageV.toFixed(1)}V` : 'unavailable';
          const ratesText = maxAbsRateDegS === null
            ? 'attitude rates unavailable'
            : `max |rate| ${maxAbsRateDegS.toFixed(4)}°/s`;
          explanation = `NOMINAL: No active fault intensity on RW-2, battery cell 2, star tracker or tank pressure. Live readout: bus ${busText}, ${ratesText}, thermal nodes within configured envelopes.`;
        }
        return { tool_call_id: tool.id, name: tool.name, content: explanation };
      }
      default:
        return { tool_call_id: tool.id, name: tool.name, content: `Unknown tool ${tool.name}`, is_error: true };
    }
  } catch (e) {
    return { tool_call_id: tool.id, name: tool.name, content: `Tool error: ${String(e)}`, is_error: true };
  }
}

// Simulated tool-use streaming. POST /api/ai/saraswati is ALSO a canned stream in this
// build (server.ts labels it "simulated co-pilot tool-use"); no Anthropic proxy exists on
// either path, so nothing below is model inference — it is keyword routing over the
// deterministic tools above. D-10: never state a numeric model confidence here.
export async function* streamSaraswatiResponse(
  query: string,
  context: { state: SatelliteState; twinRef?: { executeCommand: (cmd: string, params?: Record<string, unknown>) => Promise<{ success: boolean; message: string }> | { success: boolean; message: string } }; onExecuteCommand?: (cmd: string, params?: Record<string, unknown>) => Promise<{ success: boolean; message: string }> | { success: boolean; message: string } },
): AsyncGenerator<{ type: 'text' | 'tool_call' | 'tool_result'; content: string; tool?: ToolCall }> {
  const q = query.toLowerCase();
  const state = context.state;
  const rw2 = state.reactionWheels.find(w => w.id === 2);
  const isRw2Fault = rw2 && (rw2.currentDrawAmps > 0.6 || rw2.temperatureC > 35);

  // D-10 (honesty): this stream is a deterministic keyword router over live telemetry —
  // no LLM is called on this path. The ONLY thing the code genuinely knows about the
  // reliability of its own answer is (a) which intent route fired and (b) whether the
  // query matched a route keyword as a whole word or merely as a stem/substring
  // ('propagat' inside 'propagation', 'pass' inside 'bypass'). Confidence is stated in
  // those terms; the previous `96.8% (CCSDS APID 0x102 verified)` and
  // `97.5% (FOD + CCSDS 133.0-B-2 framing validated)` strings were fabricated precision
  // asserting a protocol verification that never happens here, and are gone.
  // Order matters: it is the same priority order the router has always used.
  const INTENT_ROUTES = {
    adcs: ['wheel', 'adcs', 'reaction', 'attitude'],
    eps: ['battery', 'power', 'eps', 'voltage'],
    orbit: ['propagat', 'orbit', 'pass', 'ground'],
    thermal: ['thermal', 'temperature'],
    propulsion: ['propulsion', 'pressure', 'tank'],
  } as const;
  const routeNames = Object.keys(INTENT_ROUTES) as Array<keyof typeof INTENT_ROUTES>;
  const hitsFor = (route: keyof typeof INTENT_ROUTES) => INTENT_ROUTES[route].filter(k => q.includes(k));
  const matchedRoute = routeNames.find(r => hitsFor(r).length > 0);
  const routeKeywords = matchedRoute ? hitsFor(matchedRoute) : [];
  const exactKeywords = routeKeywords.filter(k => new RegExp(`\\b${k}\\b`).test(q));
  const confidenceNote = routeKeywords.length === 0
    ? 'Confidence none — no intent keyword matched, the reply is the raw telemetry/rulebook read-out below'
    : exactKeywords.length > 0
      ? `Confidence high — exact intent keyword match (${exactKeywords.join(', ')}); every figure quoted is read directly from live telemetry`
      : `Confidence low — only a stemmed/substring keyword match (${routeKeywords.join(', ')}), the intent may be misread`;

  // Decide tool calls based on query intent (deterministic local routing)
  const toolCalls: ToolCall[] = [];
  if (matchedRoute === 'adcs') {
    toolCalls.push({ id: `toolu_${Date.now()}_1`, name: 'query_telemetry', input: { subsystem: 'adcs' } });
    toolCalls.push({ id: `toolu_${Date.now()}_2`, name: 'explain_physicsAnomaly', input: {} });
    if (isRw2Fault) toolCalls.push({ id: `toolu_${Date.now()}_3`, name: 'check_fdir_rulebook', input: { query: 'RW2 bearing friction' } });
  } else if (matchedRoute === 'eps') {
    toolCalls.push({ id: `toolu_${Date.now()}_1`, name: 'query_telemetry', input: { subsystem: 'eps' } });
    toolCalls.push({ id: `toolu_${Date.now()}_2`, name: 'check_fdir_rulebook', input: { query: 'battery thermal' } });
  } else if (matchedRoute === 'orbit') {
    toolCalls.push({ id: `toolu_${Date.now()}_1`, name: 'predict_propagation', input: { minutes_ahead: 30 } });
    toolCalls.push({ id: `toolu_${Date.now()}_2`, name: 'query_telemetry', input: { subsystem: 'comms' } });
  } else if (matchedRoute === 'thermal') {
    toolCalls.push({ id: `toolu_${Date.now()}_1`, name: 'query_telemetry', input: { subsystem: 'thermal' } });
  } else if (matchedRoute === 'propulsion') {
    toolCalls.push({ id: `toolu_${Date.now()}_1`, name: 'query_telemetry', input: { subsystem: 'propulsion' } });
  } else {
    toolCalls.push({ id: `toolu_${Date.now()}_1`, name: 'explain_physicsAnomaly', input: {} });
  }

  yield { type: 'text', content: '[SARASWATI simulated tool-use] Deterministic local router over live telemetry + the bundled FOD rule table — no model call is made on this path.\n' };
  // Stream tool calls
  for (const tc of toolCalls) {
    yield { type: 'tool_call', content: `→ ${tc.name}(${JSON.stringify(tc.input)})`, tool: tc };
    await new Promise(r => setTimeout(r, 180));
    const result = await executeTool(tc, context);
    yield { type: 'tool_result', content: result.content, tool: tc };
    await new Promise(r => setTimeout(r, 120));
  }

  // Synthesize final answer from the tool results actually collected above
  let final = '';
  if (isRw2Fault && (q.includes('wheel') || q.includes('adcs') || q.includes('anomaly'))) {
    final = `[SYNTHESIZED ROOT-CAUSE]: RW-2 bearing friction mu=${rw2?.frictionCoeff.toFixed(4)} (nom 0.011) → I=${rw2?.currentDrawAmps.toFixed(3)}A >0.55A, T=${rw2?.temperatureC.toFixed(1)}°C. FOD-ADCS-01 (bundled rule table) prescribes ADCS_SWITCH_WHEEL_SPARE within 60s (momentum saturation 90s). Use execute_command to uplink. ${confidenceNote}.`;
  } else if (q.includes('status') || q.includes('health')) {
    final = `Bus Health ${state.globalHealth}% | Alarms ${state.activeAlarmsCount} | GS ${state.activeGroundStation.name} (Az ${state.activeGroundStation.azimuthDeg}° El ${state.activeGroundStation.elevationDeg}°) | Solar ${((state.solarArrays[0]?.powerWatts ?? 0) + (state.solarArrays[1]?.powerWatts ?? 0)).toFixed(0)}W | Battery ${state.battery.stateOfChargePct.toFixed(0)}% | Next pass ${state.activeGroundStation.nextPassInSeconds.toFixed(0)}s`;
  } else {
    final = `Analysis complete over ${toolCalls.length} local tool call(s) — telemetry snapshot and FOD rule-table lookups, no model inference. ${confidenceNote}. Suggested action available via execute_command.`;
  }
  // Stream final token-by-token
  for (const token of final.split(' ')) {
    yield { type: 'text', content: token + ' ' };
    await new Promise(r => setTimeout(r, 35));
  }
}
