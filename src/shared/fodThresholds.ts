export const FOD_THRESHOLDS = Object.freeze({
  adcs: Object.freeze({
    rwCurrent: Object.freeze({
      nominalMinAmps: 0.35,
      nominalMaxAmps: 0.45,
      warningAmps: 0.55,
      warningConsecutiveFrames: 3,
      criticalAmps: 0.85,
      criticalTempC: 45,
    }),
  }),
  eps: Object.freeze({
    batteryCell: Object.freeze({
      nominalMinC: 15,
      nominalMaxC: 25,
      // FOD-1: the engine fires a `bat_cell2_warn` alarm on a raw literal 35
      // (physicsEngine.ts) with no constant behind it, so nothing asserted it
      // and nothing could change it safely. Frozen here instead.
      warningTempC: 35,
      emergencyTempC: 45,
      emergencyVoltageV: 3.2,
    }),
    bus: Object.freeze({
      nominalMinV: 27.5,
      nominalMaxV: 28.5,
      criticalV: 24.5,
      persistenceSec: 1.5,
    }),
  }),
  propulsion: Object.freeze({
    tankPressure: Object.freeze({
      nominalMinBar: 14,
      nominalMaxBar: 18,
      warningBar: 21,
    }),
  }),
});

export const isFodAdcsWarning = (currentAmps: number, consecutiveFrames: number): boolean =>
  currentAmps > FOD_THRESHOLDS.adcs.rwCurrent.warningAmps &&
  // `>=` is required for `warningConsecutiveFrames` to mean what the rulebook
  // says it means ("N consecutive frames"). With `>` the constant 3 required
  // FOUR frames, so the declared FOD rule and the running behaviour disagreed
  // — and nothing asserted the boundary, so the drift was invisible.
  consecutiveFrames >= FOD_THRESHOLDS.adcs.rwCurrent.warningConsecutiveFrames;

export const isFodAdcsEmergency = (currentAmps: number, temperatureC: number): boolean =>
  currentAmps > FOD_THRESHOLDS.adcs.rwCurrent.criticalAmps ||
  temperatureC > FOD_THRESHOLDS.adcs.rwCurrent.criticalTempC;

export const isFodBatteryEmergency = (temperatureC: number, voltageV: number): boolean =>
  temperatureC > FOD_THRESHOLDS.eps.batteryCell.emergencyTempC &&
  voltageV < FOD_THRESHOLDS.eps.batteryCell.emergencyVoltageV;

/** FOD-1: the battery-cell WARNING gate, previously a bare literal in the engine. */
export const isFodBatteryWarning = (temperatureC: number): boolean =>
  temperatureC > FOD_THRESHOLDS.eps.batteryCell.warningTempC;

export const isFodPropulsionWarning = (pressureBar: number): boolean =>
  pressureBar > FOD_THRESHOLDS.propulsion.tankPressure.warningBar;

/**
 * S6 (W56): the ADCS "fault present" trip tier — the LAST hardcoded threshold
 * literal in the codebase with no constant behind it.
 *
 * HONEST SCOPE: this is NOT a FOD rulebook threshold, and naming it like one
 * would be a lie. `FOD_THRESHOLDS.adcs.rwCurrent` publishes the rulebook's bands
 * (nominalMin/nominalMax/warning/critical). The value below is a STRICTLY LOOSER
 * "something is clearly wrong" trip level used by exactly one caller:
 * `isRw2Fault()` in src/web/src/services/saraswatiToolUseService.ts:119, which
 * decides whether SARASWATI should look up the FOD-ADCS-01 rule for RW-2. At 0.6 A
 * it sits above the rulebook's 0.55 A warning and below its 0.85 A critical —
 * deliberately, because a chat assistant should offer guidance early rather than
 * only once the wheel is already in emergency.
 *
 * It is kept OUT of `FOD_THRESHOLDS.adcs.rwCurrent` on purpose: that table is
 * asserted field-for-field by `src/web/tests/unit/fodThresholds.test.ts` and is
 * the engine's FOD contract, so injecting a non-rulebook number into it would
 * misrepresent the rulebook. This constant names the tier for what it is.
 *
 * ─── HANDOFF (owner of saraswatiToolUseService.ts, not this folder) ──────────
 * The literal `0.6` at line 119 should become this constant. That file is owned
 * by another agent this wave, so it is NOT edited here. The exact one-line change:
 *
 *   -  return Boolean(rw2 && (rw2.currentDrawAmps > 0.6 || ...));
 *   +  return Boolean(rw2 && (rw2.currentDrawAmps > ADCS_FAULT_TRIP_CURRENT_AMPS || ...));
 *
 * and add to that file's imports from '@shared/fodThresholds':
 *   ADCS_FAULT_TRIP_CURRENT_AMPS
 *
 * The other two literals in the same expression (35 degC, 0.03 mu) are NOT
 * addressed here: 35 degC is already `FOD_THRESHOLDS.eps.batteryCell.warningTempC`
 * but for a REACTION WHEEL, so reusing the battery constant would be a
 * category error, and the friction tier has no rulebook entry at all. Left as-is
 * deliberately rather than half-constanted.
 */
export const ADCS_FAULT_TRIP_CURRENT_AMPS = 0.6;
