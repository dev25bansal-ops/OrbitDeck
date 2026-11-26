/**
 * G2 — SENSOR_RAIL_DROPOUT, the seventh fault and the fourth contributed family.
 *
 * This suite proves the one property the shared registry suite cannot: that the
 * effect is REAL AND PASS-INDEPENDENT. The registry suite
 * (`faultModelsEffect.test.ts`) drives 25 s and compares healthy vs faulted; a
 * fault could pass that and still be vacuous in the field if its witness only
 * moves while the spacecraft is inside a ground pass. That is exactly how
 * wave 11's first COMMS_LINK_LOSS arm failed: it watched SNR, which is 0 in
 * BOTH states outside a pass, so the delta outside a pass was 0.
 *
 * WHAT THIS FILE PINS, and why each is not redundant with the registry suite:
 *
 *  1. NO-PASS DELTA — the twin is driven to a measured no-pass window
 *     (t = 1800 s, confirmed by asserting `isInPass === false` at the sample
 *     point), the fault is injected THERE, and `eps-batt-t` must still move by
 *     more than the epsilon. If the witness were link-adjacent this is the
 *     assertion that fails.
 *  2. THE CONTRAST — in that same no-pass frame, `ttc-snr` does NOT distinguish
 *     the two states (it is 0 healthy and faulted), while `eps-batt-t` does.
 *     This is the wave-11 trap made explicit so a future edit that moves the
 *     observable onto a link channel fails here with a readable message rather
 *     than silently passing.
 *  3. THE BUS IS HEALTHY — `eps-bus-v` is unchanged in the faulted run. This is
 *     the whole difference between this fault and POWER_RAIL_FAILURE: there the
 *     BUS moves, here ONE SENSOR dies and the bus is fine. A future copy-paste
 *     that drives the bus instead fails this.
 *  4. THE ALARM TIER — at a longer horizon the reading crosses the channel's OWN
 *     published redlineLow (-5 °C, channelCatalog.ts:45) and the declared alarm
 *     fires. The registry suite cannot check this: its 25 s window is shorter
 *     than this suite's drive, by design (see FAULT_TICKS there). At the 1.2 °C/s
 *     default the crossing lands at 22 s, so the 120 s drive below is a margin,
 *     not the crossing time.
 *  5. RECOVERY RESTORES THE READING — after the command clears the fault the
 *     thermistor decays back to nominal rather than freezing at the faulted
 *     floor (the WEB-B2 defect class).
 *
 * Determinism: pinned missionStartMs, live feeds off, `silent = true` — the same
 * harness as faultModelsEffect.test.ts.
 */
import { describe, expect, it } from 'vitest';

import { SatelliteDigitalTwin } from '../sim/physicsEngine';
import { CHANNEL_EXTRACTORS } from '../data/channelCatalog';
import { FAULT_MODELS } from './faultModels';

const MISSION_START_MS = Date.UTC(2026, 0, 1, 0, 0, 0);

/** Same bound the registry suites use, same units (°C on eps-batt-t). */
const EFFECT_EPSILON = 0.5;

/**
 * Ticks to reach the measured no-pass window. The twin BOOTS in a pass
 * (getInitialNominalState seeds GS-1 active), which is why a naive short run
 * proves nothing about pass independence: at t = 25 s it is still in one.
 * Measured on the real twin: the first LOS is at ~1780 s and the next AOS at
 * ~2890 s, so 1800 s is safely inside the no-pass window.
 */
const TICKS_TO_NO_PASS = 1800;
/** 1020 more seconds → sample at t = 2820 s, still before the 2890 s AOS. */
const TICKS_INSIDE_NO_PASS = 1020;

/** Ticks, at dt = 1 s, to drive the reading well past its -5 °C redline. The
 *  crossing happens at (21.4 - (-5)) / 1.2 = 22 s; 120 s is a margin that also
 *  reaches the -18 °C floor, so the alarm assertion does not sit on the edge. */
const TICKS_TO_ALARM = 120;

function makeTwin(): SatelliteDigitalTwin {
  const twin = new SatelliteDigitalTwin(undefined, {
    missionStartMs: MISSION_START_MS,
    enableLiveFeeds: false,
  });
  twin.silent = true;
  return twin;
}

function channelValue(twin: SatelliteDigitalTwin, channelId: string): number | null {
  const extractor = CHANNEL_EXTRACTORS[channelId];
  expect(extractor, `no extractor for ${channelId}`).toBeDefined();
  return extractor(twin.getStateRef());
}

function inAnyPass(twin: SatelliteDigitalTwin): boolean {
  return twin.getStateRef().groundStations.some((gs) => gs.isInPass);
}

const MODEL = FAULT_MODELS.SENSOR_RAIL_DROPOUT;

/** The twin parked at the no-pass sample point (t = 2820 s), fault optionally active. */
function twinAtNoPassSample(withFault: boolean): SatelliteDigitalTwin {
  const twin = makeTwin();
  for (let i = 0; i < TICKS_TO_NO_PASS; i++) twin.update(1);
  if (withFault) twin.injectFault('SENSOR_RAIL_DROPOUT', 1.0);
  for (let i = 0; i < TICKS_INSIDE_NO_PASS; i++) twin.update(1);
  return twin;
}

describe('SENSOR_RAIL_DROPOUT — the fault is registered as a contributed fault', () => {
  it('is a registry entry observing a catalog-telemetered channel', () => {
    expect(MODEL.type).toBe('SENSOR_RAIL_DROPOUT');
    expect(MODEL.observableChannelId).toBe('eps-batt-t');
    expect(Object.keys(CHANNEL_EXTRACTORS)).toContain(MODEL.observableChannelId);
    // Two live params, both real reads — declared here so a registry edit that
    // drops one is a visible failure rather than a silently smaller contract.
    expect(MODEL.consumedParameters.map((p) => p.key).sort()).toEqual([
      'sensor_temp_drop_c_per_sec',
      'sensor_temp_floor_c',
    ]);
  });
});

describe('SENSOR_RAIL_DROPOUT — non-vacuity OUTSIDE a ground pass (wave-11 bar)', () => {
  it('moves eps-batt-t by more than epsilon with NO pass in progress', () => {
    const clean = twinAtNoPassSample(false);
    // The precondition is the point of this suite: if this ever becomes a pass,
    // the "pass-independent" claim below would be untested while still green.
    expect(inAnyPass(clean), 'the sample point must be OUTSIDE a ground pass').toBe(false);
    const nominal = channelValue(clean, 'eps-batt-t');
    clean.destroy();

    const faulted = twinAtNoPassSample(true);
    expect(inAnyPass(faulted), 'the faulted sample point must be OUTSIDE a ground pass').toBe(false);
    const degraded = channelValue(faulted, 'eps-batt-t');
    faulted.destroy();

    expect(typeof nominal).toBe('number');
    expect(typeof degraded).toBe('number');
    const delta = Math.abs((degraded as number) - (nominal as number));
    expect(
      delta,
      `SENSOR_RAIL_DROPOUT moved eps-batt-t by ${delta} OUTSIDE a pass, at or below epsilon ${EFFECT_EPSILON}`,
    ).toBeGreaterThan(EFFECT_EPSILON);
  });

  it('is the ONLY witness: SNR cannot distinguish the states outside a pass', () => {
    // This is the wave-11 trap, asserted as a property of the CURRENT tree. A
    // future edit that moves the observable onto a link channel would make the
    // two SNR readings equal AND the fault unobservable outside a pass; this
    // pins the contrast that justifies the chosen channel.
    const clean = twinAtNoPassSample(false);
    const cleanSnr = channelValue(clean, 'ttc-snr');
    clean.destroy();

    const faulted = twinAtNoPassSample(true);
    const faultedSnr = channelValue(faulted, 'ttc-snr');
    faulted.destroy();

    expect(cleanSnr, 'outside a pass SNR is at its floor').toBe(0);
    expect(faultedSnr, 'outside a pass the faulted SNR is at the SAME floor').toBe(cleanSnr);
  });

  it('leaves the main bus healthy — this is a SENSOR fault, not POWER_RAIL_FAILURE', () => {
    const clean = twinAtNoPassSample(false);
    const nominalBus = channelValue(clean, 'eps-bus-v');
    clean.destroy();

    const faulted = twinAtNoPassSample(true);
    const faultedBus = channelValue(faulted, 'eps-bus-v');
    faulted.destroy();

    expect(nominalBus).toBe(28.12);
    expect(faultedBus, 'the 28 V bus must stay regulated while only a sensor rail is dead').toBe(nominalBus);
  });
});

describe('SENSOR_RAIL_DROPOUT — the alarm fires at the channel\'s own published redline', () => {
  it('crosses -5 °C and raises the declared alarm', () => {
    const twin = makeTwin();
    twin.injectFault('SENSOR_RAIL_DROPOUT', 1.0);
    for (let i = 0; i < TICKS_TO_ALARM; i++) twin.update(1);

    const reading = channelValue(twin, 'eps-batt-t') as number;
    const alarms = twin.getAlarms().map((a) => a.id);
    twin.destroy();

    // -5 °C is the eps-batt-t redlineLow in data/channelCatalog.ts — the same
    // number the operator's own strip polices, not an invented tier.
    expect(reading, `reading ${reading} never crossed the -5 °C redline`).toBeLessThan(-5);
    expect(alarms).toContain('eps_sensor_rail_dropout');
    expect(MODEL.alarms).toContain('eps_sensor_rail_dropout');
  });
});

describe('SENSOR_RAIL_DROPOUT — recovery restores the reading', () => {
  it('EPS_CYCLE_SENSOR_RAIL clears the fault and the thermistor returns to nominal', () => {
    const twin = makeTwin();
    twin.injectFault('SENSOR_RAIL_DROPOUT', 1.0);
    for (let i = 0; i < TICKS_TO_ALARM; i++) twin.update(1);
    const degraded = channelValue(twin, 'eps-batt-t') as number;
    expect(degraded).toBeLessThan(-5);

    const ack = twin.executeCommand('EPS_CYCLE_SENSOR_RAIL');
    expect(ack.success, ack.message).toBe(true);
    expect(twin.exportCheckpoint().activeFaults.some((f) => f.type === 'SENSOR_RAIL_DROPOUT')).toBe(false);

    // Past the 10 s recovery-tail duration.
    for (let i = 0; i < 22; i++) twin.update(1);
    const recovered = channelValue(twin, 'eps-batt-t') as number;
    twin.destroy();

    expect(recovered, 'the reading froze at the faulted floor instead of recovering').toBeCloseTo(21.4, 1);
  });
});
