import { describe, it, expect } from 'vitest';
import { SatelliteDigitalTwin } from '/d/OrbitDeck/src/web/src/sim/physicsEngine';
const MS = Date.UTC(2026, 0, 1, 0, 0, 0);
function make() { const t = new SatelliteDigitalTwin(undefined, { missionStartMs: MS, enableLiveFeeds: false }); t.silent = true; return t; }
const rw2 = (t: SatelliteDigitalTwin) => t.getStateRef().reactionWheels.find((w) => w.id === 2)!;

describe('probe', () => {
  it('defect 1 friction gap window', () => {
    const a = make();
    a.injectFault('RW2_BEARING_DEGRADATION', 1.0);
    for (let i = 0; i < 20; i++) a.update(0.1);
    a.clearFault('RW2_BEARING_DEGRADATION');
    const fAt: number[] = [];
    for (let i = 0; i < 10; i++) { a.update(0.1); fAt.push(rw2(a).frictionCoeff); }
    console.log('friction after clear, ticks 1..10:', fAt.map(f => f.toFixed(6)).join(' '));
    console.log('f5 delta vs 0.011:', (fAt[4]-0.011).toFixed(6), 'in gap [0.001,0.0015]?', (fAt[4]-0.011) > 0.001 && (fAt[4]-0.011) <= 0.0015);
    a.destroy();

    const b = make();
    b.injectFault('BATTERY_CELL2_THERMAL_RUNAWAY', 1.0);
    for (let i = 0; i < 8; i++) b.update(0.1);
    const cell2 = b.getStateRef().battery.cells.find((c) => c.id === 2)!;
    console.log('t=8 cell2 temp', cell2.temperatureC.toFixed(3), 'volt', cell2.voltageV.toFixed(4), 'curr', cell2.currentDrawAmps.toFixed(4), 'status', cell2.status);
    b.executeCommand('EPS_ISOLATE_BATTERY_CELL', { cellId: 2 });
    for (let i = 0; i < 8; i++) b.update(0.1);
    const c2 = b.getStateRef().battery.cells.find((c) => c.id === 2)!;
    console.log('t=16 (post-isolate 8 ticks) temp', c2.temperatureC.toFixed(3), 'volt', c2.voltageV.toFixed(4), 'curr', c2.currentDrawAmps.toFixed(4), 'status', c2.status);
    console.log('volt delta vs 4.11:', (c2.voltageV - 4.11).toFixed(4), 'temp delta vs 24.5:', (c2.temperatureC-24.5).toFixed(3), 'temp<=25?', c2.temperatureC <= 25);
    b.destroy();
  });
});
