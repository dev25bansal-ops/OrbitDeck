export const FOD_THRESHOLDS = Object.freeze({
  adcs: Object.freeze({
    rw2Friction: Object.freeze({
      /**
       * ICP-FRICTION (drift fix): the instructor deck advertised "Ramps bearing friction
       * to 0.08", which is no reading the engine can produce. `physicsEngine.ts` computes
       *
       *     rw2.frictionCoeff = min(0.085, 0.011 + elapsedSec * rate * intensity)
       *
       * so the reachable ceiling is 0.085, not 0.08 — and at the default authored rate
       * (0.0015/s, intensity 1.0) the ramp only reaches 0.08 after ~46 s, reaching the
       * cap at ~49.3 s. The deck therefore named a number that was simultaneously too
       * high and unreachable at any time an instructor would look. These three constants
       * are the ones the engine actually uses; the caption is rendered from them.
       */
      baseline: 0.011,
      /** `Math.min` ceiling in physicsEngine — the highest frictionCoeff that can exist. */
      max: 0.085,
      /** Default `friction_rate_per_sec` when no authored param is supplied. */
      ratePerSec: 0.0015,
    }),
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
 * S6 (W56): the ADCS "fault present" trip tier (0.6 A).
 *
 * HONEST SCOPE: this is NOT a FOD rulebook threshold, and naming it like one
 * would be a lie. `FOD_THRESHOLDS.adcs.rwCurrent` publishes the rulebook's bands
 * (nominalMin/nominalMax/warning/critical). The value below is a STRICTLY LOOSER
 * "something is clearly wrong" trip level. At 0.6 A it sits above the rulebook's
 * 0.55 A warning and below its 0.85 A critical — deliberately, because an
 * assistant or indicator should offer guidance early rather than only once
 * the wheel is already in emergency.
 *
 * It is kept OUT of `FOD_THRESHOLDS.adcs.rwCurrent` on purpose: that table is
 * asserted field-for-field by `src/web/tests/unit/fodThresholds.test.ts` and is
 * the engine's FOD contract, so injecting a non-rulebook number into it would
 * misrepresent the rulebook. This constant names the tier for what it is.
 *
 * CONSUMERS:
 *  - `isRw2Fault()` in src/web/src/services/saraswatiToolUseService.ts:127
 *    (decides whether SARASWATI should look up the FOD-ADCS-01 rule for RW-2).
 *  - RW-2 Current Draw highlight in src/web/src/components/ccsds/CCSDSPacketInspectorModal.tsx:480
 *    (highlights telemetry when current exceeds this trip point).
 */
export const ADCS_FAULT_TRIP_CURRENT_AMPS = 0.6;
