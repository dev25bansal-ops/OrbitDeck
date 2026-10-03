import { describe, expect, it } from 'vitest';
import {
  FOD_THRESHOLDS,
  isFodAdcsEmergency,
  isFodAdcsWarning,
  isFodBatteryEmergency,
  isFodPropulsionWarning,
} from '@shared/fodThresholds';

describe('FOD_THRESHOLDS', () => {
  it('mirrors the ADCS warning and emergency rulebook thresholds', () => {
    expect(FOD_THRESHOLDS.adcs.rwCurrent.nominalMinAmps).toBe(0.35);
    expect(FOD_THRESHOLDS.adcs.rwCurrent.nominalMaxAmps).toBe(0.45);
    expect(FOD_THRESHOLDS.adcs.rwCurrent.warningAmps).toBe(0.55);
    expect(FOD_THRESHOLDS.adcs.rwCurrent.warningConsecutiveFrames).toBe(3);
    expect(FOD_THRESHOLDS.adcs.rwCurrent.criticalAmps).toBe(0.85);
    expect(FOD_THRESHOLDS.adcs.rwCurrent.criticalTempC).toBe(45);
  });

  it('mirrors the EPS battery and regulated-bus emergency thresholds', () => {
    expect(FOD_THRESHOLDS.eps.batteryCell.nominalMinC).toBe(15);
    expect(FOD_THRESHOLDS.eps.batteryCell.nominalMaxC).toBe(25);
    expect(FOD_THRESHOLDS.eps.batteryCell.emergencyTempC).toBe(45);
    expect(FOD_THRESHOLDS.eps.batteryCell.emergencyVoltageV).toBe(3.2);
    expect(FOD_THRESHOLDS.eps.bus.nominalMinV).toBe(27.5);
    expect(FOD_THRESHOLDS.eps.bus.nominalMaxV).toBe(28.5);
    expect(FOD_THRESHOLDS.eps.bus.criticalV).toBe(24.5);
    expect(FOD_THRESHOLDS.eps.bus.persistenceSec).toBe(1.5);
  });

  it('does not invent a propulsion critical or burst threshold absent from the rulebook', () => {
    expect(FOD_THRESHOLDS.propulsion.tankPressure.nominalMinBar).toBe(14);
    expect(FOD_THRESHOLDS.propulsion.tankPressure.nominalMaxBar).toBe(18);
    expect(FOD_THRESHOLDS.propulsion.tankPressure.warningBar).toBe(21);
    expect('criticalBar' in FOD_THRESHOLDS.propulsion.tankPressure).toBe(false);
    expect('burstBar' in FOD_THRESHOLDS.propulsion.tankPressure).toBe(false);
  });

  it('applies the ADCS warning only after the FOD persistence window', () => {
    // `warningConsecutiveFrames` is 3, and it must mean "3 consecutive frames".
    // The comparison was `>`, so the constant silently required FOUR frames and
    // the running behaviour disagreed with the rulebook an operator is trained
    // on. This assertion is CORRECTED, not weakened: the boundary is now
    // pinned in the direction the constant documents.
    expect(isFodAdcsWarning(0.56, 3)).toBe(true);
    expect(isFodAdcsWarning(0.56, 4)).toBe(true);
    expect(isFodAdcsWarning(0.56, 2)).toBe(false);
    expect(isFodAdcsWarning(0.56, 0)).toBe(false);
    // Below the current threshold the persistence window is irrelevant.
    expect(isFodAdcsWarning(0.50, 99)).toBe(false);
    expect(isFodAdcsEmergency(0.86, 22)).toBe(true);
    expect(isFodAdcsEmergency(0.40, 45.1)).toBe(true);
  });

  it('requires both EPS temperature and voltage conjuncts for an emergency', () => {
    expect(isFodBatteryEmergency(45.1, 3.19)).toBe(true);
    expect(isFodBatteryEmergency(45.1, 3.21)).toBe(false);
    expect(isFodBatteryEmergency(44.9, 3.19)).toBe(false);
  });

  it('keeps propulsion at a warning-only threshold', () => {
    expect(isFodPropulsionWarning(21.1)).toBe(true);
    expect(isFodPropulsionWarning(20.9)).toBe(false);
  });
});
