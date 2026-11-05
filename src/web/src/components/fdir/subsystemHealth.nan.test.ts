/**
 * subsystemHealth — the NON-FINITE (NaN / no-data) rollup contract.
 *
 * WHY THIS SUITE EXISTS. `getSubsystemHealth` is the band that (a) the FDIR
 * checklist's §3.A auto-verify path signs off on, and (b) the completed-row
 * health badge freezes. It decides a subsystem is 'nominal' by comparing a
 * live channel against a limit: `w.health < 70`, `n.temperatureC > max`,
 * `rf.snrDb < 3`, `globalHealth < 85`. Every one of those comparisons is
 * FALSE when the value is NaN — and `typeof NaN === 'number'` is TRUE, so the
 * `typeof … === 'number'` guards that exist to skip ABSENT readings do NOT
 * skip a PRESENT-but-non-finite one.
 *
 * THE DEFECT (W-CFF, deterministic). A channel that carries NaN — a reading the
 * twin could not produce — therefore sailed past every fault/degrade test and
 * rolled into 'nominal': the rollup certified a subsystem healthy on the
 * strength of a reading it could not actually read. That is optimistic
 * fabrication, the exact class the AAR integrity grid refuses to do
 * (AfterActionReviewModal: `hasUnreadableIntegrity` / `fmtPct` → '—') and the
 * twin's own honesty contract forbids (absent telemetry must never masquerade
 * as a measurement). Reverting the `isUnreadable` guards in subsystemHealth.ts
 * makes every assertion below go 'nominal' again — RED-on-revert by
 * construction.
 *
 * These are EXECUTED assertions on the real (unmocked) derivation — no source
 * scans.
 */
import { describe, expect, it } from 'vitest';
import type { PropulsionState, SatelliteState } from '../../types/satellite';
import { getSubsystemHealth } from './subsystemHealth';

/** A fully-populated RF object so the `rf` override type-checks against the real type. */
function rf(over: { snrDb?: number } = {}): SatelliteState['rf'] {
  return {
    txPowerDbm: 10,
    rxSignalDbm: -90,
    snrDb: 12,
    bitErrorRate: 1e-6,
    downlinkDataRateKbps: 2048,
    uplinkDataRateKbps: 2048,
    carrierLock: true,
    frequencyMhz: 2350,
    polarization: 'RHCP',
    dopplerShiftHz: 0,
    ...over,
  };
}

/** A nominal-but-sparse state: every field the derivation reads is present and
 *  finite UNLESS a test overrides it to NaN. Wheels are all active so the adcs
 *  pool is unambiguous; the other subsystems get a minimal finite baseline. */
function state(overrides: Partial<SatelliteState> = {}): SatelliteState {
  return {
    reactionWheels: Array.from({ length: 4 }, (_, i) => ({
      id: i + 1,
      serialNumber: `RW-${i + 1}`,
      speedRpm: 1200,
      targetSpeedRpm: 1200,
      currentDrawAmps: 0.1,
      temperatureC: 20,
      frictionCoeff: 0.01,
      health: 100,
      status: 'nominal',
      isActive: true,
    })),
    battery: { status: 'nominal', busVoltageV: 28, stateOfChargePct: 90, cells: [] },
    thermalNodes: [
      { id: 'OBC', name: 'OBC', temperatureC: 20, minTempLimitC: -10, maxTempLimitC: 50, heaterActive: false, status: 'nominal' },
    ],
    rf: rf(),
    // `propulsion: undefined` is the documented "fall back to the globalHealth proxy"
    // path (subsystemHealth.ts:88), so the nominal baseline keeps it present; tests
    // that exercise the proxy set it to undefined explicitly.
    propulsion: { status: 'nominal' } as PropulsionState,
    globalHealth: 100,
    activeAlarmsCount: 0,
    ...overrides,
  } as SatelliteState;
}

describe('subsystemHealth — a NaN channel must not roll into "nominal"', () => {
  it('reports ADCS degraded, not nominal, when an active wheel\'s health is NaN', () => {
    const s = state();
    s.reactionWheels[0]!.health = Number.NaN;
    // status is still 'nominal'; only the numeric health channel is unreadable.
    s.reactionWheels[0]!.status = 'nominal';
    // RED-on-revert: with the guards gone, `NaN < 70` is false → 'nominal'.
    expect(getSubsystemHealth('adcs', s)).toBe('degraded');
    // A FINITE low reading must still degrade (the guard must not mask the real floor).
    const low = state();
    low.reactionWheels[0]!.health = 40;
    expect(getSubsystemHealth('adcs', low)).toBe('degraded');
    // And a fully finite, healthy fleet is still nominal (no over-degrade).
    expect(getSubsystemHealth('adcs', state())).toBe('nominal');
  });

  it('reports THERMAL degraded, not nominal, when a node temperature is NaN', () => {
    const s = state();
    s.thermalNodes![0]!.temperatureC = Number.NaN;
    // limits stay finite and in-range; only the reading is unreadable.
    expect(getSubsystemHealth('thermal', s)).toBe('degraded');
    // A finite in-limits temperature is still nominal.
    expect(getSubsystemHealth('thermal', state())).toBe('nominal');
  });

  it('reports COMMS degraded, not nominal, when SNR is NaN but the carrier is locked', () => {
    const s = state({ rf: rf({ snrDb: Number.NaN }) });
    // carrier lock is up, so the only degradation signal is the unreadable SNR.
    expect(getSubsystemHealth('comms', s)).toBe('degraded');
    // A finite SNR above the 3 dB margin is still nominal.
    expect(getSubsystemHealth('comms', state())).toBe('nominal');
  });

  it('reports PROPULSION degraded, not nominal, when the globalHealth proxy is NaN', () => {
    const s = state({ propulsion: undefined as unknown as PropulsionState });
    s.globalHealth = Number.NaN;
    s.activeAlarmsCount = 0;
    // RED-on-revert: `NaN < 60` and `NaN < 85` are both false → 'nominal'.
    expect(getSubsystemHealth('propulsion', s)).toBe('degraded');
  });

  it('reports a proxy-only subsystem (payload) degraded, not nominal, on NaN globalHealth', () => {
    const s = state();
    s.globalHealth = Number.NaN;
    s.activeAlarmsCount = 0;
    expect(getSubsystemHealth('payload', s)).toBe('degraded');
    expect(getSubsystemHealth('obc', s)).toBe('degraded');
  });

  it('reports ADCS degraded when the wheel pool is empty', () => {
    expect(getSubsystemHealth('adcs', state({ reactionWheels: [] }))).toBe('degraded');
  });

  it('reports EPS degraded when battery or cells are missing', () => {
    expect(getSubsystemHealth('eps', state({ battery: undefined as unknown as SatelliteState['battery'] }))).toBe('degraded');
    const withCells = state();
    withCells.battery.cells = [{ status: 'nominal' } as SatelliteState['battery']['cells'][number]];
    expect(getSubsystemHealth('eps', withCells)).toBe('nominal');
  });

  it('reports THERMAL degraded when there are no nodes', () => {
    expect(getSubsystemHealth('thermal', state({ thermalNodes: [] }))).toBe('degraded');
  });

  it('judges COMMS from RF lock, not battery status', () => {
    const locked = state();
    locked.battery.status = 'critical';
    locked.rf.carrierLock = true;
    expect(getSubsystemHealth('comms', locked)).toBe('nominal');
    const lost = state({ rf: rf({ snrDb: 12 }) });
    lost.rf.carrierLock = false;
    expect(getSubsystemHealth('comms', lost)).toBe('faulted');
  });

  it('never rolls a NaN channel into nominal for ANY subsystem (sweep)', () => {
    // The load-bearing invariant: for every subsystem, a NaN-injected state must
    // not come back 'nominal'. This is the whole contract in one assertion and it
    // fails loudly if any branch regresses the optimistic-fabrication path.
    const subs: Array<Parameters<typeof getSubsystemHealth>[0]> = [
      'adcs', 'eps', 'thermal', 'comms', 'payload', 'obc', 'propulsion',
    ];
    const injections: Record<string, (s: SatelliteState) => void> = {
      adcs: (s) => { s.reactionWheels[0]!.health = Number.NaN; },
      thermal: (s) => { s.thermalNodes![0]!.temperatureC = Number.NaN; },
      comms: (s) => { s.rf = rf({ snrDb: Number.NaN }); },
      propulsion: (s) => { s.propulsion = undefined as unknown as PropulsionState; s.globalHealth = Number.NaN; },
      payload: (s) => { s.globalHealth = Number.NaN; },
      obc: (s) => { s.globalHealth = Number.NaN; },
      // eps baseline in `state()` has no cells; with the empty-pool guard it is
      // degraded (cannot certify nominal on absent cells), not nominal.
      eps: () => {},
    };
    for (const sub of subs) {
      const s = state();
      injections[sub](s);
      const band = getSubsystemHealth(sub, s);
      if (sub !== 'eps') {
        expect(band, `${sub} with a NaN channel must not certify nominal`).not.toBe('nominal');
      } else {
        expect(band).toBe('degraded');
      }
    }
  });
});
