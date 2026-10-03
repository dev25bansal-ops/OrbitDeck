import { describe, expect, it } from 'vitest';
import { FOD_THRESHOLDS } from '@shared/fodThresholds';
import { THRESHOLDS } from '../../src/sim/physicsEngine';

describe('physics threshold contract', () => {
  it('uses the FOD ADCS and EPS warning values', () => {
    expect(THRESHOLDS.rw2Current.warnAmps).toBe(FOD_THRESHOLDS.adcs.rwCurrent.warningAmps);
    expect(THRESHOLDS.rw2Current.critAmps).toBe(FOD_THRESHOLDS.adcs.rwCurrent.criticalAmps);
    expect(THRESHOLDS.rw2Temp.critC).toBe(FOD_THRESHOLDS.adcs.rwCurrent.criticalTempC);
    expect(THRESHOLDS.batteryCell2Temp.emergencyTempC).toBe(FOD_THRESHOLDS.eps.batteryCell.emergencyTempC);
    expect(THRESHOLDS.batteryCell2Temp.emergencyVoltageV).toBe(FOD_THRESHOLDS.eps.batteryCell.emergencyVoltageV);
  });

  it('does not expose a propulsion critical threshold absent from the FOD rulebook', () => {
    expect('critBar' in THRESHOLDS.tankPressure).toBe(false);
  });
});
