import { describe, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { SatelliteDigitalTwin } from '../../../web/src/sim/physicsEngine';
import { SPACECRAFT_MODELS } from '../../../web/src/sim/spacecraftModels';

const PARITY_STEPS = 1000;
const PARITY_DT = 0.01;
const PARITY_EPOCH_MS = Date.UTC(2026, 0, 1, 0, 0, 0);
const FAULT_RATE = 0.0015;
const SPARE_SWITCH_STEP = 250;

function dump(twin: any, out: string) {
  const lines: string[] = [];
  for (let s = 0; s < PARITY_STEPS; s++) {
    if (s === 0) twin.injectFault('RW2_BEARING_DEGRADATION', 1.0, { friction_rate_per_sec: FAULT_RATE });
    if (s === SPARE_SWITCH_STEP) twin.executeCommand('ADCS_SWITCH_WHEEL_SPARE');
    twin.update(PARITY_DT);
    const st = twin.getState();
    const v = [
      st.latitudeDeg, st.longitudeDeg, st.velocityKmS,
      st.battery.busVoltageV, st.battery.stateOfChargePct,
      ...st.reactionWheels.map((w: any) => w.speedRpm),
      ...st.reactionWheels.map((w: any) => w.currentDrawAmps),
      ...st.reactionWheels.map((w: any) => w.temperatureC),
      ...st.reactionWheels.map((w: any) => w.frictionCoeff),
    ];
    lines.push(s + ',' + v.map((x) => x.toPrecision(17)).join(','));
  }
  writeFileSync(out, lines.join('\n') + '\n', 'utf8');
}

describe('ts parity fallback dump', () => {
  it('dumps with orbitPropagator disabled (forces the sine fallback)', () => {
    const twin = new SatelliteDigitalTwin(SPACECRAFT_MODELS[0], {
      missionStartMs: PARITY_EPOCH_MS,
      enableLiveFeeds: false,
    });
    // Force the fallback: no SGP4 element set.
    (twin as any).orbitPropagator = null;
    dump(twin, 'D:/OrbitDeck/.tmp-models-build/dump/parity_ts_fallback.csv');
    twin.destroy();
    console.log('[ts-parity-fallback] wrote');
  });
});
