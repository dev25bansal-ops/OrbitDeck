// TEMPORARY pre-fix capture — deleted after the golden is recorded.
import { it } from 'vitest';
import { SatelliteDigitalTwin } from '../../src/sim/physicsEngine';

const MS = Date.UTC(2026, 0, 1, 0, 0, 0);

function fly(mode: string | undefined): number[][] {
  const t = new SatelliteDigitalTwin(undefined, { missionStartMs: MS, enableLiveFeeds: false });
  t.silent = true;
  if (mode) t.executeCommand('SET_ATTITUDE_MODE', { mode });
  const out: number[][] = [];
  for (let i = 0; i < 50; i++) {
    t.update(1.0);
    const a = t.getStateRef().attitude;
    out.push([a.rollDeg, a.pitchDeg, a.yawDeg]);
  }
  t.destroy();
  return out;
}

it('capture', () => {
  const nadir = fly('NadirPointing');
  const sun = fly('SunPointing');
  const target = fly('TargetTracking');
  const same = JSON.stringify(nadir) === JSON.stringify(sun) && JSON.stringify(nadir) === JSON.stringify(target);
  console.log('PREFIX_SAME=' + same);
  console.log('NADIR_GOLDEN=' + JSON.stringify(nadir));
  console.log('SUN_PREFIX=' + JSON.stringify(sun));
  console.log('TARGET_PREFIX=' + JSON.stringify(target));
  const probe = new SatelliteDigitalTwin(undefined, { missionStartMs: MS, enableLiveFeeds: false });
  probe.silent = true;
  probe.update(1.0);
  const gs = probe.getStateRef().activeGroundStation;
  console.log('GS=' + gs.id + ' az=' + gs.azimuthDeg + ' el=' + gs.elevationDeg + ' inPass=' + gs.isInPass);
  probe.destroy();
  const r = new SatelliteDigitalTwin(undefined, { missionStartMs: MS, enableLiveFeeds: false });
  r.silent = true;
  r.executeCommand('SET_ATTITUDE_MODE', { mode: 'NadirPointing' });
  const rej = r.executeCommand('SET_ATTITUDE_MODE', { mode: 'NOT_A_MODE' });
  console.log('UNKNOWN_PREFIX=' + JSON.stringify(rej));
  console.log('MODE_AFTER=' + r.getStateRef().attitude.mode);
  r.destroy();
}, 60_000);