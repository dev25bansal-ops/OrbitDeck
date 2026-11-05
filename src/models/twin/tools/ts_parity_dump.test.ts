import { describe, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { SatelliteDigitalTwin } from '../../../web/src/sim/physicsEngine';
import { SPACECRAFT_MODELS } from '../../../web/src/sim/spacecraftModels';

const PARITY_STEPS = 1000;
const PARITY_DT = 0.01;
const PARITY_EPOCH_MS = Date.UTC(2026, 0, 1, 0, 0, 0);
const FAULT_RATE = 0.0015;
const SPARE_SWITCH_STEP = 250;
const OUT = process.env.PARITY_DUMP_OUT || 'D:/OrbitDeck/.tmp-models-build/dump/parity_ts.csv';

describe('ts parity dump', () => {
  it('dumps', () => {
    const twin = new SatelliteDigitalTwin(SPACECRAFT_MODELS[0], {
      missionStartMs: PARITY_EPOCH_MS,
      enableLiveFeeds: false,
    });
    const lines: string[] = [];
    for (let s = 0; s < PARITY_STEPS; s++) {
      if (s === 0) {
        twin.injectFault('RW2_BEARING_DEGRADATION', 1.0, { friction_rate_per_sec: FAULT_RATE });
      }
      if (s === SPARE_SWITCH_STEP) {
        twin.executeCommand('ADCS_SWITCH_WHEEL_SPARE');
      }
      twin.update(PARITY_DT);
      const st = twin.getState();
      const v = [
        st.latitudeDeg, st.longitudeDeg, st.velocityKmS,
        st.battery.busVoltageV, st.battery.stateOfChargePct,
        ...st.reactionWheels.map((w) => w.speedRpm),
        ...st.reactionWheels.map((w) => w.currentDrawAmps),
        ...st.reactionWheels.map((w) => w.temperatureC),
        ...st.reactionWheels.map((w) => w.frictionCoeff),
      ];
      if (v.length !== 21) throw new Error('bad length ' + v.length);
      lines.push(s + ',' + v.map((x) => x.toPrecision(17)).join(','));
    }
    twin.destroy();
    writeFileSync(OUT, lines.join('\n') + '\n', 'utf8');
    console.log('[ts-parity-dump] wrote ' + OUT);
  });
});
