import type { SupportedFaultType } from '@shared/faultNames';

/**
 * G2 D1 — the fault-model registry: METADATA about engine arms, never physics.
 *
 * A fault model is a name in the shared vocabulary (`SUPPORTED_FAULT_TYPES`)
 * plus an arm in `sim/physicsEngine.ts` that reads at least one declared
 * parameter and raises at least one rulebook-gated alarm that a flight command
 * can clear (`docs/g2-fault-contribution-spec.md` §2). This module records that
 * relationship so it is machine-checkable — `tests/unit/g2FaultContribution.test.ts`
 * scrapes `physicsEngine.ts` as text for every `consumedParameters` key, and
 * `src/scenarios/faultModelsEffect.test.ts` drives the real twin for the effect
 * and recovery half. Behaviour stays in the engine (D3); nothing here executes.
 *
 * File ownership (spec §3.1): this file is a scenario-layer artefact and is
 * edited by the registry owner. The engine arm itself is lead-owned.
 *
 * ## What each field means, and what it deliberately does not
 *
 * - `type` — the `SupportedFaultType` member. `FAULT_MODELS` is typed as a
 *   `Record<SupportedFaultType, FaultModel>`, so widening `SUPPORTED_FAULT_TYPES`
 *   without registering the new fault is a COMPILE error, not a review miss.
 * - `consumedParameters` — the keys the ENGINE ARM reads, not the allow-list in
 *   `faultRouting.ts` (`SUPPORTED_FAULT_PARAMETERS`, 16 keys of which 16 are
 *   live as of G2 Slice C). `defaultValue` is the literal fallback
 *   baked into the arm, so the
 *   registry states the same number the engine falls back to; `unit` labels the
 *   physical quantity for the contributor docs.
 * - `alarms` — the alarm ids the arm raises through `triggerAlarmIfNotExists`,
 *   i.e. the operator-visible evidence the fault exists.
 * - `recoveryCommands` — the `FLIGHT_COMMANDS` entries whose engine case reaches
 *   `clearFault` for this fault. A fault with none trains an unrecoverable
 *   emergency, which is not what an FDIR rehearsal is.
 * - `observableChannelId` — ONE channel id that moves when the fault is active,
 *   restricted to ids that exist in `CHANNEL_CATALOG` AND have an extractor in
 *   `CHANNEL_EXTRACTORS` (the honesty rule: a NO DATA strip is not rehearsable).
 *
 * ## The battery zero-parameter exemption — RETIRED (G2 Slice B, 2026-12-10)
 *
 * Spec §3.2.1 exempted `BATTERY_CELL2_THERMAL_RUNAWAY` from non-vacuity because
 * its arm read no `fault.params.<key>` at all. Slice B wired the arm's three
 * hardcoded quantities (0.8 °C/s heating, 88 °C cap, 0.03 V/s decay — the exact
 * literals the packs declared), so the exemption set is now EMPTY and every
 * registered fault declares at least one consumed parameter. The exemption
 * mechanism stays in the contract test as an empty set: re-adding an entry is
 * a visible diff a reviewer must approve.
 */

export interface FaultModelParameter {
  /** The `fault.params.<key>` member the engine arm reads. */
  readonly key: string;
  /** Physical unit as the arm uses it (shown to contributors). */
  readonly unit: string;
  /** The arm's literal fallback when the pack does not author the key. */
  readonly defaultValue: number;
}

export interface FaultModel {
  readonly type: SupportedFaultType;
  /** Keys the ENGINE ARM reads — not the allow-list. May be empty only for an
   *  explicitly exempted fault (see the battery note above). */
  readonly consumedParameters: readonly FaultModelParameter[];
  /** Alarm ids this fault raises, via `triggerAlarmIfNotExists`. */
  readonly alarms: readonly string[];
  /** Flight commands that clear it (`clearFault` reachable from the command). */
  readonly recoveryCommands: readonly string[];
  /** A channel id that moves when the fault is active — the operator can SEE it. */
  readonly observableChannelId: string;
}

/**
 * The seven shipped fault models. Every consumed key below is a real
 * `fault.params.<key>` access in `physicsEngine.ts`, and the same sixteen
 * citations are measured there and pinned by
 * `src/scenarios/faultRouting.test.ts` ("is exactly sixteen live keys, pinned by
 * name" + "cites the current physicsEngine read line for every active key").
 * If an arm moves, that suite goes red first; this registry is then re-measured
 * in the same pass rather than trusted.
 */
export const FAULT_MODELS: Readonly<Record<SupportedFaultType, FaultModel>> = {
  RW2_BEARING_DEGRADATION: {
    type: 'RW2_BEARING_DEGRADATION',
    consumedParameters: [
      // physicsEngine.ts FAULT 1 — frictionInitial = fault.params.friction_coeff_initial ?? 0.011
      { key: 'friction_coeff_initial', unit: 'dimensionless', defaultValue: 0.011 },
      // physicsEngine.ts:1387 — frictionRate = fault.params.friction_rate_per_sec ?? 0.0015
      { key: 'friction_rate_per_sec', unit: '1/s', defaultValue: 0.0015 },
      // physicsEngine.ts FAULT 1 — frictionTerminal = fault.params.friction_coeff_terminal ?? 0.085
      { key: 'friction_coeff_terminal', unit: 'dimensionless', defaultValue: 0.085 },
    ],
    alarms: ['adcs_rw2_critical', 'adcs_rw2_warn'],
    recoveryCommands: ['ADCS_SWITCH_WHEEL_SPARE'],
    // RW-2 motor current is the arm's primary written value; the wheel-speed
    // strip saturates as frictionCoeff grows, so current is the honest witness.
    observableChannelId: 'gnc-rw2-current',
  },

  BATTERY_CELL2_THERMAL_RUNAWAY: {
    type: 'BATTERY_CELL2_THERMAL_RUNAWAY',
    consumedParameters: [
      // physicsEngine.ts:1459 — heatingRate = fault.params.exothermic_heating_rate_c_per_sec ?? 0.8
      { key: 'exothermic_heating_rate_c_per_sec', unit: '°C/s', defaultValue: 0.8 },
      // physicsEngine.ts:1460 — terminalTempC = fault.params.terminal_temperature_c ?? 88.0
      { key: 'terminal_temperature_c', unit: '°C', defaultValue: 88.0 },
      // physicsEngine.ts:1461 — voltageDecay = fault.params.voltage_decay_rate_v_per_sec ?? 0.03
      { key: 'voltage_decay_rate_v_per_sec', unit: 'V/s', defaultValue: 0.03 },
    ],
    alarms: ['bat_cell2_critical', 'bat_cell2_warn'],
    recoveryCommands: ['EPS_ISOLATE_BATTERY_CELL'],
    // The fault BY ID heats cell #2; the catalog ships a channel that reads
    // exactly that cell (NEW-BATTC2) so this is observable, not a NO DATA strip.
    observableChannelId: 'eps-batt-t2',
  },

  STAR_TRACKER_LOCK_LOSS: {
    type: 'STAR_TRACKER_LOCK_LOSS',
    consumedParameters: [
      // physicsEngine.ts:1498 — trackedStars = fault.params.tracked_stars_drop_to ?? 1
      { key: 'tracked_stars_drop_to', unit: 'count', defaultValue: 1 },
    ],
    alarms: ['st1_loss'],
    // Both engine cases reach clearFault for this fault (:896 reset, :909 switch).
    recoveryCommands: ['ADCS_RESET_STAR_TRACKER', 'ADCS_SWITCH_SECONDARY_STAR_TRACKER'],
    // The lock flag is the state the arm flips and the channel the operator
    // watches; tracked-star count has no catalog channel of its own.
    observableChannelId: 'gnc-st1-lock',
  },

  PROPULSION_OVERPRESSURE: {
    type: 'PROPULSION_OVERPRESSURE',
    consumedParameters: [
      // physicsEngine.ts:1519 — rampRate = fault.params.pressure_ramp_rate_bar_per_sec ?? 0.12
      { key: 'pressure_ramp_rate_bar_per_sec', unit: 'bar/s', defaultValue: 0.12 },
      // physicsEngine.ts:1520 — terminalPressure = fault.params.terminal_pressure_bar ?? 24.5
      { key: 'terminal_pressure_bar', unit: 'bar', defaultValue: 24.5 },
      // physicsEngine.ts:1528 — burstThreshold = fault.params.burst_threshold_bar ?? 30.0
      { key: 'burst_threshold_bar', unit: 'bar', defaultValue: 30.0 },
    ],
    alarms: ['prop_overpressure_warn'],
    recoveryCommands: ['PROPULSION_PURGE_VALVE'],
    // There is no tank-pressure channel in CHANNEL_CATALOG. The arm's other
    // written value is the health penalty (`+20` in the warning tier, paid
    // through the same `globalHealth` the gauge and AAR read), so the health
    // channel is the operator-visible effect of this fault. This is the arm's
    // real effect, not a claim that pressure is plotted somewhere it is not.
    observableChannelId: 'flt-health',
  },

  COMMS_LINK_LOSS: {
    type: 'COMMS_LINK_LOSS',
    consumedParameters: [
      // physicsEngine.ts FAULT 5 — dropRate = fault.params.drop_rate_db_per_sec ?? 1.5
      { key: 'drop_rate_db_per_sec', unit: 'dB/s', defaultValue: 1.5 },
      // physicsEngine.ts FAULT 5 — floorDb = fault.params.link_down_to_db ?? 0
      { key: 'link_down_to_db', unit: 'dB', defaultValue: 0 },
    ],
    alarms: ['comms_link_critical'],
    recoveryCommands: ['COMMS_REACQUIRE_SIGNAL'],
    // The arm's pass-independent witness is the transponder's OWN transmitter
    // telemetry: TX power (comms-tx) ramps 30 dBm -> floor as the PA fails, and
    // it is generated on the spacecraft so it reads the same inside or outside
    // a pass. SNR (ttc-snr) collapses too, but only during a pass — outside one
    // it is 0 healthy AND faulted, so it cannot distinguish a dead transponder
    // there. The registry names the channel that always moves.
    observableChannelId: 'comms-tx',
  },

  POWER_RAIL_FAILURE: {
    type: 'POWER_RAIL_FAILURE',
    consumedParameters: [
      // physicsEngine.ts FAULT 6 — dropRate = fault.params.rail_drop_rate_v_per_sec ?? 2.0
      { key: 'rail_drop_rate_v_per_sec', unit: 'V/s', defaultValue: 2.0 },
      // physicsEngine.ts FAULT 6 — floorV = fault.params.bus_voltage_floor_v ?? 22.0
      { key: 'bus_voltage_floor_v', unit: 'V', defaultValue: 22.0 },
    ],
    alarms: ['eps_bus_undervoltage'],
    recoveryCommands: ['EPS_RESTORE_BUS_SEGMENT'],
    // The arm writes the regulated bus voltage; eps-bus-v is that value and is
    // on-board telemetry, so the fault is visible in or out of a pass (the
    // wave-11 pass-independence lesson). The alarm fires at the channel's own
    // published redline (24 V), not an invented tier.
    observableChannelId: 'eps-bus-v',
  },

  SENSOR_RAIL_DROPOUT: {
    type: 'SENSOR_RAIL_DROPOUT',
    consumedParameters: [
      // physicsEngine.ts FAULT 7 — dropRate = fault.params.sensor_temp_drop_c_per_sec ?? 1.2
      { key: 'sensor_temp_drop_c_per_sec', unit: '°C/s', defaultValue: 1.2 },
      // physicsEngine.ts FAULT 7 — floorC = fault.params.sensor_temp_floor_c ?? -18.0
      { key: 'sensor_temp_floor_c', unit: '°C', defaultValue: -18.0 },
    ],
    alarms: ['eps_sensor_rail_dropout'],
    recoveryCommands: ['EPS_CYCLE_SENSOR_RAIL'],
    // The faulted sensor is the BATTERY CELL-1 THERMOMETER, which sits on its own
    // sensor supply rail; the main 28 V bus, the arrays and the pack all stay
    // healthy, so this is a SENSOR failure, not a POWER_RAIL_FAILURE — only one
    // channel moves, not eps-bus-v.
    //
    // PASS-INDEPENDENCE, structurally: eps-batt-t extracts
    // `battery.cells[id=1].temperatureC` (channelCatalog.ts:153) — on-board state
    // computed every tick in update() with no RF/pass term anywhere in its path.
    // A ground pass changes the link model (ttc-*, comms-tx), never a battery
    // thermistor, so the delta is identical inside and outside a pass. That is
    // the property wave 11's SNR first attempt lacked: SNR is 0 both healthy and
    // faulted outside a pass, so it could not distinguish a dead box there.
    observableChannelId: 'eps-batt-t',
  },
};
