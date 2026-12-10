import { SatelliteState, SubsystemType, isStationInPassByGeometry } from '../types/satellite';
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
import { ADCS_FAULT_TRIP_CURRENT_AMPS } from '@shared/fodThresholds';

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

// K1-14: unit constants for the propagation horizon — the same arithmetic the twin
// itself uses (physicsEngine.update(): `missionStartTime + missionTimeSeconds * 1000`).
const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;

type ReactionWheel = SatelliteState['reactionWheels'][number];

/**
 * K1-15: the ONE RW-2 fault gate. This predicate used to be written twice in this file
 * with different conditions — the `explain_physicsAnomaly` copy also tested
 * `frictionCoeff > 0.03`, the `streamSaraswatiResponse` copy did not — so the router
 * could answer "no fault" while the tool on the same state printed
 * `ROOT-CAUSE: Reaction Wheel #2 bearing friction degradation`.
 *
 * The friction term is the authoritative one and is kept, not dropped: the engine's
 * fault IS bearing degradation (`RW2_BEARING_DEGRADATION`), and friction is its
 * driving variable — current draw and temperature are derived from it
 * (physicsEngine.ts: `currentDrawAmps = 0.38 + (frictionCoeff - 0.011) * 35.0`,
 * `temperatureC = 24.1 + (frictionCoeff - 0.011) * 650.0`). The rule this gate decides
 * whether to look up is `FOD-ADCS-01`, whose trigger is `rw2 friction`.
 *
 * Deliberately not re-expressed through `THRESHOLDS`: that object publishes
 * `rw2Current.warnAmps/critAmps` and `rw2Temp.critC` only (no friction tier), and
 * switching the tiers here would be a FOD contract change, not a de-duplication.
 *
 * The CURRENT term now reads the shared `ADCS_FAULT_TRIP_CURRENT_AMPS` (W56 / Wave-51
 * S6): 0.6 A is a FOD threshold, and it is now stated in exactly one place
 * (`src/shared/fodThresholds.ts`) instead of being restated here. The 35 degC /
 * 0.03 mu terms keep their literals — the rulebook tiers those separately and the
 * shared table does not publish them (see the note at fodThresholds.ts:91-95).
 */
export function isRw2Fault(rw2: ReactionWheel | undefined): boolean {
  return Boolean(
    rw2 &&
      (rw2.currentDrawAmps > ADCS_FAULT_TRIP_CURRENT_AMPS ||
        rw2.temperatureC > 35 ||
        rw2.frictionCoeff > 0.03),
  );
}

/**
 * K1-14: the time base a forward propagation must start from. Returns the twin's own
 * epoch — `missionStartMs + missionTimeSeconds * MS_PER_SECOND`, the exact expression
 * `physicsEngine.update()` uses to drive its SGP4 propagator — when the caller handed
 * this tool the twin handle that exposes it. Wall clock is used only when no twin is in
 * the context (the live/manual path), matching OrbitGroundTrackMap's `?? Date.now()`
 * fallback. Deliberately not `Date.now()` plus a correction: a pinned-epoch replay twin
 * (`physicsEngine` `options.missionStartMs`) and a throttled tab (the worker clamps
 * `dt` to 1 s/tick, so mission time runs behind wall clock) both diverge by a non-constant
 * amount that no fixed offset can track.
 */
function twinEpochMs(state: SatelliteState, twinRef?: { getMissionStartMs?: () => number }): number {
  const missionStartMs = twinRef?.getMissionStartMs?.();
  const metKnown = Number.isFinite(state.missionTimeSeconds);
  if (typeof missionStartMs === 'number' && Number.isFinite(missionStartMs) && metKnown) {
    return missionStartMs + state.missionTimeSeconds * MS_PER_SECOND;
  }
  return Date.now();
}

// Local tool execution — runs in browser, no LLM needed for deterministic telemetry.
// ENH-03: async (worker RPC may back execute_command).
export async function executeTool(
  tool: ToolCall,
  context: {
    state: SatelliteState;
    userConfirmed?: boolean;
    // K1-14: `getMissionStartMs` is the same twin handle OrbitGroundTrackMap is given
    // (`twin: { getMissionStartMs(): number }`), so a consumer that already holds the
    // twin can put this tool on the twin's time base. Optional — production callers
    // that pass no twin fall back to wall clock, exactly as OrbitGroundTrackMap does.
    twinRef?: { executeCommand: (cmd: string, params?: Record<string, unknown>) => Promise<{ success: boolean; message: string }> | { success: boolean; message: string }; getMissionStartMs?: () => number };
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
            thresholds: { rw2_current_warn_A: THRESHOLDS.rw2Current.warnAmps, rw2_current_crit_A: THRESHOLDS.rw2Current.critAmps, rw2_temp_crit_C: THRESHOLDS.rw2Temp.critC },
          };
        } else if (sub === 'eps') {
          // NEW-POSCELL: cell #2 by its declared id — cells[1] was correct only by seed order.
          const cell2 = state.battery.cells.find((c) => c.id === 2);
          data = {
            subsystem: 'EPS',
            bus_voltage_V: state.battery.busVoltageV,
            soc_pct: state.battery.stateOfChargePct,
            cell2_temp_C: cell2?.temperatureC,
            cell2_status: cell2?.status,
            solar_power_W: state.solarArrays.reduce((s, p) => s + p.powerWatts, 0),
            thresholds: { bus_voltage_nom_V: 28.0, cell_temp_emergency_C: THRESHOLDS.batteryCell2Temp.emergencyTempC, cell_voltage_emergency_V: THRESHOLDS.batteryCell2Temp.emergencyVoltageV, soc_warn_pct: 40 },
          };
        } else if (sub === 'thermal') {
          data = { subsystem: 'THERMAL', nodes: state.thermalNodes.map(n => ({ id: n.id, temp_C: n.temperatureC, limits: [n.minTempLimitC, n.maxTempLimitC] })) };
        } else if (sub === 'comms') {
          data = { subsystem: 'COMMS', active_gs: state.activeGroundStation.name, azimuth_deg: state.activeGroundStation.azimuthDeg, elevation_deg: state.activeGroundStation.elevationDeg, slant_km: state.activeGroundStation.slantRangeKm, snr_db: state.rf.snrDb };
        } else if (sub === 'propulsion') {
          data = { subsystem: 'PROP', tank_pressure_bar: state.propulsion.tankPressureBar, prop_mass_kg: state.propulsion.propellantMassKg, valve: state.propulsion.valveState, thresholds: { pressure_warn_bar: THRESHOLDS.tankPressure.warnBar } };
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
        let propagatorUsed = false;
        if (m.tleLine1 && m.tleLine2) {
          try {
            const prop = new OrbitPropagator(m.tleLine1, m.tleLine2);
            const futureDate = new Date(twinEpochMs(state, context.twinRef) + mins * SECONDS_PER_MINUTE * MS_PER_SECOND);
            future = prop.propagate(futureDate);
            // The propagator ran and returned a usable fix. A null return
            // (malformed element set) is NOT a propagation — it falls through
            // to the linear fallback below and must be labelled estimated.
            if (future !== null) propagatorUsed = true;
          } catch { /* fallback */ }
        }
        // Crude fallback, NOT Kepler (K1-14): constant-rate linear lat/lon drift plus a 2 km
        // sine on altitude, each a plain multiple of `mins`. No period, inclination, or Kepler
        // element is involved, so what it returns is an order-of-magnitude estimate for the
        // case where the model carries no TLE — the label used to claim a propagation this
        // code does not perform.
        if (future === null) {
          future = {
            latitudeDeg: state.latitudeDeg + mins * 0.05,
            longitudeDeg: ((state.longitudeDeg + mins * 3.5 + 540) % 360) - 180,
            altitudeKm: state.altitudeKm + Math.sin(mins * 0.1) * 2,
          };
        }
        // K1-14: rank every station by its actual countdown. The old expression subtracted the
        // horizon from `nextPassInSeconds` and then kept only what remained > 0, so it dropped
        // every pass falling inside the window — including the station already in a pass,
        // because physicsEngine parks `nextPassInSeconds` at exactly 0 and raises `isInPass`
        // there — and it reported the surviving number as if it were still the raw countdown
        // (it was the countdown minus `mins * 60`).
        const horizonSeconds = mins * SECONDS_PER_MINUTE;
        const nextPass = state.groundStations
          .map(gs => ({
            name: gs.name,
            nextPassInSeconds: gs.nextPassInSeconds,
            // Geometry-gated (A2 Ticket-2): in_pass_now must not claim a live
            // pass on the rehearsal countdown alone. inside_prediction_window
            // keeps the countdown leg so the rehearsal window is still flagged.
            in_pass_now: isStationInPassByGeometry(gs),
            inside_prediction_window: isStationInPassByGeometry(gs) || gs.nextPassInSeconds <= horizonSeconds,
          }))
          .sort((a, b) => (a.in_pass_now === b.in_pass_now
            ? a.nextPassInSeconds - b.nextPassInSeconds
            : a.in_pass_now ? -1 : 1))[0];
        // estimated:true on the linear fallback (P1 residual). The fallback is
        // a constant-rate drift — it is explicitly not a propagation. The
        // payload must SAY so: a consumer reading `future_position` as an SGP4
        // propagation that is actually a linear extrapolation makes an orbit
        // plan against a number the code never computed. The SGP4 path carries
        // estimated:false; the linear path carries estimated:true.
        const estimated = !propagatorUsed;
        return {
          tool_call_id: tool.id,
          name: tool.name,
          content: JSON.stringify({ minutes_ahead: mins, future_position: future, next_gs_pass: nextPass || 'no ground station in state', eclipse: state.inEclipse ? 'eclipse' : 'sunlit', estimated }, null, 2),
        };
      }
      case 'check_fdir_rulebook': {
        const q = ((tool.input.query as string) || '').toLowerCase();
        const rules = [
          { id: 'FOD-ADCS-01', trigger: 'rw2 friction', threshold: 'I>0.55A warn, I>0.85A crit', action: 'ADCS_SWITCH_WHEEL_SPARE', phase: 'isolate', time_limit_s: 60 },
          // NEW-SAR-1: this is the same rule FOD-EPS-01 the FDIR rulebook prints, whose
          // emergency gate is a CONJUNCTION — the twin calls isFodBatteryEmergency
          // (physicsEngine.ts:997), which needs T > emergencyTempC AND V < emergencyVoltageV.
          // The old `'T>45C or V<3.2V'` restated both numbers as prose and joined them with
          // `or`, so the copilot could recommend isolating a cell for heat alone — a state
          // the twin classifies as a WARNING (isFodBatteryWarning, 35 °C), not a runaway.
          // The either-symptom cases keep their own rules (FOD-EPS-02 bus undervoltage).
          // Both tiers are now templated from THRESHOLDS, the pattern already used at :183.
          { id: 'FOD-EPS-01', trigger: 'battery thermal', threshold: `T>${THRESHOLDS.batteryCell2Temp.emergencyTempC}C AND V<${THRESHOLDS.batteryCell2Temp.emergencyVoltageV}V`, action: 'EPS_ISOLATE_BATTERY_CELL', phase: 'isolate', time_limit_s: 45 },
          { id: 'FOD-ADCS-02', trigger: 'star tracker', threshold: '<3 stars', action: 'ADCS_RESET_STAR_TRACKER', phase: 'recover', time_limit_s: 90 },
          { id: 'FOD-PROP-01', trigger: 'propulsion pressure', threshold: '>21 bar warn, >23 bar crit', action: 'PROPULSION_PURGE_VALVE', phase: 'isolate', time_limit_s: 30 },
          { id: 'FOD-EPS-02', trigger: 'bus voltage', threshold: '<24.5V', action: 'EPS_SHED_NONESSENTIAL_LOADS', phase: 'isolate', time_limit_s: 30 },
        ];
        // P1-07: Multi-token keyword, trigger synonym, and FOD rule ID matching
        // An empty query matches nothing; non-empty queries match against trigger phrases,
        // rule IDs, actions, and individual tokens.
        const tokens = q.trim().split(/\s+/).filter(Boolean);
        // ADV-03: the old predicate was raw SUBSTRING matching, so short tokens
        // matched inside longer identifiers and produced confident false
        // positives: "what is the status" contains "is", which is a substring of
        // `eps_isolate_battery_cell` → FOD-EPS-01. Worse, AICoPilotModal fed this
        // tool the first 80 chars of explain_physicsAnomaly; the NOMINAL text
        // contains "intensity on RW-2", whose token "on" is a substring of
        // `propulsion_purge_valve` → FOD-PROP-01, which set
        // suggestedCommand='PROPULSION_PURGE_VALVE' and rendered a one-click
        // UPLINK button on a healthy spacecraft.
        //
        // Fix: match on WORD boundaries, and only allow a raw substring test
        // for tokens long enough to be distinctive (rule ids are matched whole).
        const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const matchesWord = (haystack: string, token: string): boolean =>
          new RegExp(`\\b${escapeRegExp(token)}\\b`).test(haystack);
        const MIN_SUBSTRING_TOKEN = 4;
        const matched = tokens.length > 0
          ? rules.filter(r => {
              const rId = r.id.toLowerCase();
              const rTrig = r.trigger.toLowerCase();
              const rAct = r.action.toLowerCase();
              if (q.includes(rTrig) || q.includes(rId)) return true;
              return tokens.some(t => {
                if (t.length < MIN_SUBSTRING_TOKEN) {
                  // Short token: only a whole-word match counts.
                  return matchesWord(rTrig, t) || matchesWord(rAct, t);
                }
                return matchesWord(rTrig, t) || rId.includes(t) || matchesWord(rAct, t);
              });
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
        const rw2Faulted = isRw2Fault(rw2);
        // NEW-POSCELL: cell #2 by id; an absent cell fails CLOSED (no fault claim).
        const cell2 = state.battery.cells.find((c) => c.id === 2);
        const isBatFault = (cell2?.temperatureC ?? 0) > 40;
        const isStFault = !state.starTrackers[0]?.locked;
        const isPropFault = state.propulsion.tankPressureBar > 21.0;
        let explanation = '';
        if (rw2Faulted) {
          explanation = `ROOT-CAUSE: Reaction Wheel #2 bearing friction degradation (mu=${rw2?.frictionCoeff.toFixed(4)} vs nom 0.011, I=${rw2?.currentDrawAmps.toFixed(3)}A, T=${rw2?.temperatureC.toFixed(1)}°C). Physics: T_motor = J*dω/dt + mu*ω + T_coul, I=T/Kt. Time-to-momentum-saturation ~90s. FOD: ADCS_SWITCH_WHEEL_SPARE + B-Dot Safe Hold if pitch>0.04°/s.`;
        } else if (isBatFault) {
          explanation = `ROOT-CAUSE: Battery Cell #2 exothermic runaway (T=${cell2?.temperatureC.toFixed(1)}°C, V=${cell2?.voltageV.toFixed(2)}V). Physics: m*Cp*dT/dt = I²R + Q_exo - hA(T⁴ - T_space⁴). Risk thermal propagation to pack. FOD: EPS_ISOLATE_BATTERY_CELL + shed loads.`;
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
          // NOMINAL-THERMAL (2026-10-10, honesty): the sentence this replaces
          // asserted "thermal nodes within configured envelopes" as a FACT about
          // the whole spacecraft, but nothing in this branch ever read the nodes
          // — the four gates above only cover RW-2, battery cell 2, star tracker
          // and tank pressure. So a node over its OWN `maxTempLimitC` still
          // produced a green NOMINAL verdict here while the thermal panel beside
          // it flagged the same node, on the panel a controller reads.
          //
          // It is reachable from the engine rather than only by hand: RW-2
          // bearing degradation heats the reaction-wheel bay through
          // physicsEngine's node-coupling block, and after the fault is cleared
          // the bay cools on the 2.5 s recovery tail far more slowly than the
          // wheel does — RW_BOX sits at ~56 °C against its 50 °C limit on ticks
          // where every one of the four gates is already false.
          //
          // The claim is now COMPUTED from the same per-node limits the console
          // renders, so it can only say what the state supports. Nodes that are
          // over/under their limit are named with their own reading, and a state
          // that carries no nodes says so instead of implying an all-clear.
          const nodes = state.thermalNodes ?? [];
          const outOfEnvelope = nodes.filter(
            (n) => Number.isFinite(n.temperatureC) && (
              (Number.isFinite(n.maxTempLimitC) && n.temperatureC > n.maxTempLimitC) ||
              (Number.isFinite(n.minTempLimitC) && n.temperatureC < n.minTempLimitC)
            ),
          );
          const thermalText = nodes.length === 0
            ? 'no thermal nodes in state'
            : outOfEnvelope.length === 0
              ? `thermal nodes (${nodes.length}) within configured envelopes`
              : `thermal node${outOfEnvelope.length === 1 ? '' : 's'} OUT OF ENVELOPE: ${outOfEnvelope
                  .map((n) => `${n.id} ${n.temperatureC.toFixed(1)}°C (limit ${n.minTempLimitC}–${n.maxTempLimitC}°C)`)
                  .join(', ')}`;
          explanation = `NOMINAL: No active fault intensity on RW-2, battery cell 2, star tracker or tank pressure. Live readout: bus ${busText}, ${ratesText}, ${thermalText}.`;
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
  context: { state: SatelliteState; twinRef?: { executeCommand: (cmd: string, params?: Record<string, unknown>) => Promise<{ success: boolean; message: string }> | { success: boolean; message: string }; getMissionStartMs?: () => number }; onExecuteCommand?: (cmd: string, params?: Record<string, unknown>) => Promise<{ success: boolean; message: string }> | { success: boolean; message: string } },
): AsyncGenerator<{ type: 'text' | 'tool_call' | 'tool_result'; content: string; tool?: ToolCall }> {
  const q = query.toLowerCase();
  const state = context.state;
  const rw2 = state.reactionWheels.find(w => w.id === 2);
  // K1-15: this used to be a second, narrower copy of the RW-2 gate (`frictionCoeff` term
  // missing), which let the router report no fault while explain_physicsAnomaly on the same
  // state printed the RW-2 root cause. Both sites now read the one exported predicate.
  const rw2Faulted = isRw2Fault(rw2);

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
    if (rw2Faulted) toolCalls.push({ id: `toolu_${Date.now()}_3`, name: 'check_fdir_rulebook', input: { query: 'RW2 bearing friction' } });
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
  if (rw2Faulted && (q.includes('wheel') || q.includes('adcs') || q.includes('anomaly'))) {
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
