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
