import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { FOD_THRESHOLDS } from '@shared/fodThresholds';

const yamlCases = [
  ['../scenarios/adcs/ADCS-RW-001.yaml', 'adcs'],
  ['../scenarios/eps/EPS-BAT-002.yaml', 'eps'],
  ['../scenarios/adcs/ADCS-ST-003.yaml', 'st'],
  ['../scenarios/propulsion/PROP-VALVE-004.yaml', 'prop'],
  ['src/scenarios/library/01_ADCS-RW-001.yaml', 'adcs'],
  ['src/scenarios/library/02_EPS-BAT-002.yaml', 'eps'],
  ['src/scenarios/library/03_ADCS-ST-003.yaml', 'st'],
  ['src/scenarios/library/04_PROP-VALVE-004.yaml', 'prop'],
] as const;

type Signature = {
  parameter: string;
  nominal_envelope?: [number, number];
  warning_threshold?: number;
  critical_threshold?: number;
  emergency_threshold?: number;
};

type ScenarioYaml = {
  summary?: string;
  inject: { parameters: Record<string, number | boolean> };
  telemetry_signatures: Signature[];
};

function readScenario(path: string): ScenarioYaml {
  return parse(readFileSync(resolve(process.cwd(), path), 'utf8')) as ScenarioYaml;
}

function signature(scenario: ScenarioYaml, parameter: string): Signature {
  const found = scenario.telemetry_signatures.find((entry) => entry.parameter === parameter);
  if (!found) throw new Error(`missing telemetry signature ${parameter}`);
  return found;
}

describe('scenario threshold/FOD consistency', () => {
  for (const [path, kind] of yamlCases) {
    it(path, () => {
      const scenario = readScenario(path);
      if (kind === 'adcs') {
        const rwCurrent = signature(scenario, 'ADCS_RW2_CURRENT_AMPS');
        expect(rwCurrent.nominal_envelope).toEqual([
          FOD_THRESHOLDS.adcs.rwCurrent.nominalMinAmps,
          FOD_THRESHOLDS.adcs.rwCurrent.nominalMaxAmps,
        ]);
        expect(rwCurrent.warning_threshold).toBe(FOD_THRESHOLDS.adcs.rwCurrent.warningAmps);
        expect(rwCurrent.critical_threshold).toBe(FOD_THRESHOLDS.adcs.rwCurrent.criticalAmps);
        const rwTemp = signature(scenario, 'ADCS_RW2_TEMPERATURE_C');
        expect(rwTemp.critical_threshold).toBe(FOD_THRESHOLDS.adcs.rwCurrent.criticalTempC);
        expect(rwTemp.warning_threshold).toBeUndefined();
      } else if (kind === 'eps') {
        const cellTemp = signature(scenario, 'EPS_BAT_CELL2_TEMP_C');
        expect(cellTemp.nominal_envelope).toEqual([
          FOD_THRESHOLDS.eps.batteryCell.nominalMinC,
          FOD_THRESHOLDS.eps.batteryCell.nominalMaxC,
        ]);
        expect(cellTemp.critical_threshold).toBe(FOD_THRESHOLDS.eps.batteryCell.emergencyTempC);
        expect(cellTemp.emergency_threshold).toBeUndefined();
        const cellVoltage = signature(scenario, 'EPS_BAT_CELL2_VOLTAGE_V');
        expect(cellVoltage.critical_threshold).toBe(FOD_THRESHOLDS.eps.batteryCell.emergencyVoltageV);
        const bus = signature(scenario, 'EPS_BUS_VOLTAGE_V');
        expect(bus.nominal_envelope).toEqual([
          FOD_THRESHOLDS.eps.bus.nominalMinV,
          FOD_THRESHOLDS.eps.bus.nominalMaxV,
        ]);
        expect(bus.critical_threshold).toBe(FOD_THRESHOLDS.eps.bus.criticalV);
        // Narrative guard (NEW-FOD-YAML): the assertions above only read the
        // structured `telemetry_signatures`, so a retired literal can survive
        // in the pack's free-text `summary` unseen — exactly how `>55°C` slipped
        // past this contract while `critical_threshold` was already 45. The twin
        // is the single source; any parenthetical runaway temperature the runtime
        // pack states must equal `emergencyTempC`, never a stale literal.
        const statedRunawayC = /\(\s*>\s*(\d+(?:\.\d+)?)\s*°C\s*\)/.exec(scenario.summary ?? '');
        // The canonical library pack must actually carry the claim, so deleting
        // the prose cannot silently neutralise this check.
        if (path.includes('library')) expect(statedRunawayC).not.toBeNull();
        if (statedRunawayC) {
          expect(Number(statedRunawayC[1])).toBe(FOD_THRESHOLDS.eps.batteryCell.emergencyTempC);
        }
      } else if (kind === 'st') {
        const trackedStars = signature(scenario, 'ADCS_ST1_TRACKED_STARS');
        expect(trackedStars.nominal_envelope).toEqual([12, 20]);
        expect(trackedStars.critical_threshold).toBe(3);
      } else {
        const pressure = signature(scenario, 'PROP_TANK_PRESSURE_BAR');
        expect(pressure.nominal_envelope).toEqual([
          FOD_THRESHOLDS.propulsion.tankPressure.nominalMinBar,
          FOD_THRESHOLDS.propulsion.tankPressure.nominalMaxBar,
        ]);
        expect(pressure.warning_threshold).toBe(FOD_THRESHOLDS.propulsion.tankPressure.warningBar);
        expect(pressure.critical_threshold).toBeUndefined();
        expect('burst_threshold_bar' in scenario.inject.parameters).toBe(false);
      }
    });
  }
});
