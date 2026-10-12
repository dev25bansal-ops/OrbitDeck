/**
 * Engineering-channel catalog — THE single source of truth for MCC channels.
 *
 * Before the architecture pass, a channel's plot definition lived in
 * components/mcc/consolePositions.ts while its twin-state extractor lived in
 * components/mcc/ConsoleLayout.tsx — and state/trendRecorder.ts kept a
 * documented *replica* of the extractor map because it could not import from
 * a component file. Three files, two concepts, one silent drift hazard.
 *
 * Definition + extraction now sit side by side here (pure data, leaf of the
 * data layer): ConsoleLayout, TrendRecorder and trendRecorder.ts all resolve
 * channels through getChannel()/CHANNEL_EXTRACTORS, so a channel can never
 * be plottable in one surface and dead in another.
 *
 * Honesty rule (unchanged): an id with NO extractor is deliberately
 * untelemetered — the SCIENCE payload channels are the live example. Console
 * strips must render an honest NO DATA stub for those, never a fabricated
 * trace. `isTelemetered()` encodes that contract next to the data it governs.
 */
import type { SatelliteState } from '../types/satellite';
import type { ChannelDef, ChannelExtractor } from '../types/channels';

export type { ChannelDef, ChannelExtractor } from '../types/channels';

export const CHANNEL_CATALOG: readonly ChannelDef[] = [
  // ── GNC: attitude, body rates, reaction wheels, star tracker ──
  { id: 'gnc-roll', title: 'ROLL ANGLE', unit: 'deg', range: { min: -30, max: 30 }, nominalValue: 0, limits: { warnLow: -15, warnHigh: 15, redlineLow: -25, redlineHigh: 25 } },
  { id: 'gnc-pitch', title: 'PITCH ANGLE', unit: 'deg', range: { min: -30, max: 30 }, nominalValue: 0, limits: { warnLow: -15, warnHigh: 15, redlineLow: -25, redlineHigh: 25 } },
  { id: 'gnc-yaw', title: 'YAW ANGLE', unit: 'deg', range: { min: -180, max: 180 }, nominalValue: 0 },
  { id: 'gnc-rate-x', title: 'BODY RATE X', unit: 'deg/s', range: { min: -2, max: 2 }, nominalValue: 0, limits: { warnLow: -1, warnHigh: 1, redlineLow: -1.6, redlineHigh: 1.6 } },
  { id: 'gnc-rw1-speed', title: 'RW-1 WHEEL SPEED', unit: 'rpm', range: { min: 0, max: 6000 }, limits: { warnHigh: 4500, redlineHigh: 5500 } },
  { id: 'gnc-rw2-speed', title: 'RW-2 WHEEL SPEED', unit: 'rpm', range: { min: 0, max: 6000 }, limits: { warnHigh: 4500, redlineHigh: 5500 } },
  { id: 'gnc-rw3-speed', title: 'RW-3 WHEEL SPEED', unit: 'rpm', range: { min: 0, max: 6000 }, limits: { warnHigh: 4500, redlineHigh: 5500 } },
  { id: 'gnc-rw4-speed', title: 'RW-4 WHEEL SPEED', unit: 'rpm', range: { min: 0, max: 6000 }, limits: { warnHigh: 4500, redlineHigh: 5500 } },
  { id: 'gnc-rw2-current', title: 'RW-2 MOTOR CURRENT', unit: 'A', range: { min: 0, max: 5 }, nominalValue: 1.2, limits: { warnHigh: 3.5, redlineHigh: 4.5 } },
  { id: 'gnc-st1-lock', title: 'ST-1 LOCK', unit: '', range: { min: 0, max: 1 }, nominalValue: 1, limits: { redlineLow: 0.5 } },

  // ── EPS: bus, battery, load, solar arrays ──
  { id: 'eps-bus-v', title: 'BUS VOLTAGE', unit: 'V', range: { min: 20, max: 34 }, nominalValue: 28, limits: { warnLow: 26, warnHigh: 30, redlineLow: 24, redlineHigh: 32 } },
  { id: 'eps-soc', title: 'BATTERY SoC', unit: '%', range: { min: 0, max: 100 }, nominalValue: 75, limits: { warnLow: 25, redlineLow: 12 } },
  { id: 'eps-load-i', title: 'TOTAL LOAD CURRENT', unit: 'A', range: { min: 0, max: 20 }, limits: { warnHigh: 14, redlineHigh: 18 } },
  { id: 'eps-net-p', title: 'NET POWER', unit: 'W', range: { min: -150, max: 400 }, nominalValue: 60 },
  { id: 'eps-sa-cur-p', title: 'SA-PORT CURRENT', unit: 'A', range: { min: 0, max: 12 }, nominalValue: 6 },
  { id: 'eps-sa-cur-s', title: 'SA-STARBOARD CURRENT', unit: 'A', range: { min: 0, max: 12 }, nominalValue: 6 },
  { id: 'eps-batt-t', title: 'BATT CELL-1 TEMP', unit: '°C', range: { min: -10, max: 45 }, nominalValue: 22, limits: { warnLow: 5, warnHigh: 35, redlineLow: -5, redlineHigh: 40 } },
  // NEW-BATTC2: cell #2 is the one the EPS drill faults BY ID (physicsEngine.ts:1424),
  // so the console gains its own channel instead of seven surfaces watching cells[1].
  { id: 'eps-batt-t2', title: 'BATT CELL-2 TEMP', unit: '°C', range: { min: -10, max: 45 }, nominalValue: 22, limits: { warnLow: 5, warnHigh: 35, redlineLow: -5, redlineHigh: 40 } },

  // ── TTC: TT&C link budget ──
  { id: 'ttc-rx', title: 'RX SIGNAL', unit: 'dBm', range: { min: -120, max: -60 }, nominalValue: -85, limits: { warnLow: -108, redlineLow: -112 } },
  { id: 'ttc-snr', title: 'DOWNLINK SNR', unit: 'dB', range: { min: 0, max: 30 }, nominalValue: 14, limits: { warnLow: 6, redlineLow: 3 } },
  { id: 'ttc-dl-rate', title: 'DOWNLINK RATE', unit: 'kbps', range: { min: 0, max: 512 }, nominalValue: 256 },
  { id: 'ttc-lock', title: 'CARRIER LOCK', unit: '', range: { min: 0, max: 1 }, nominalValue: 1, limits: { redlineLow: 0.5 } },
  { id: 'ttc-doppler', title: 'DOPPLER SHIFT', unit: 'Hz', range: { min: -12000, max: 12000 }, nominalValue: 0 },

  // ── COMMS: transponder / payload RF ──
  { id: 'comms-tx', title: 'TX POWER', unit: 'dBm', range: { min: 20, max: 44 }, nominalValue: 33, limits: { warnHigh: 40, redlineHigh: 43 } },
  { id: 'comms-ul-rate', title: 'UPLINK RATE', unit: 'kbps', range: { min: 0, max: 64 }, nominalValue: 32 },
  { id: 'comms-ber', title: 'BIT ERROR RATE', unit: '', range: { min: 0, max: 0.001 }, nominalValue: 0, limits: { warnHigh: 0.0001, redlineHigh: 0.0005 } },
  { id: 'comms-freq', title: 'DOWNLINK FREQ', unit: 'MHz', range: { min: 2200, max: 2300 }, nominalValue: 2250 },

  // ── FLIGHT: bus-integrity summary ──
  { id: 'flt-alt', title: 'ALTITUDE', unit: 'km', range: { min: 400, max: 700 }, nominalValue: 550 },
  { id: 'flt-vel', title: 'ORBITAL VELOCITY', unit: 'km/s', range: { min: 7, max: 8.5 }, nominalValue: 7.6 },
  { id: 'flt-health', title: 'GLOBAL HEALTH', unit: '%', range: { min: 0, max: 100 }, nominalValue: 95, limits: { warnLow: 70, redlineLow: 40 } },
  { id: 'flt-kp', title: 'K-INDEX', unit: 'Kp', range: { min: 0, max: 9 }, limits: { warnHigh: 5, redlineHigh: 7 } },

  // ── SCIENCE: payload bay + (not-yet-telemetered) instrument channels ──
  { id: 'sci-bay-temp', title: 'PAYLOAD BAY TEMP', unit: '°C', range: { min: -20, max: 50 }, nominalValue: 20, limits: { warnLow: -5, warnHigh: 35, redlineLow: -15, redlineHigh: 45 } },
  { id: 'sci-cam-current', title: 'CAMERA HARNESS CURRENT', unit: 'A', range: { min: 0, max: 4 }, nominalValue: 1.5 },
  { id: 'sci-data-rate', title: 'PAYLOAD DATA RATE', unit: 'Mbps', range: { min: 0, max: 150 }, nominalValue: 100 },
  { id: 'sci-nadir-error', title: 'POINTING ERROR (NADIR)', unit: 'arcsec', range: { min: 0, max: 60 }, nominalValue: 12, limits: { warnHigh: 30, redlineHigh: 45 } },
];

/** Look up a channel definition by id. Undefined for unknown ids. */
export function getChannel(id: string): ChannelDef | undefined {
  return CHANNEL_CATALOG.find((c) => c.id === id);
}

const rw = (s: SatelliteState, id: number) => s.reactionWheels?.find((w) => w.id === id);

/**
 * K2-07 (W69): resolve one member of a twin array by its DECLARED identity,
 * never by its position. This is the W66 reaction-wheel defect class — the
 * RW-2 tiles read `reactionWheels[1]` while the strip chart read
 * `find(w => w.id === 2)`, so `ADCS_SWITCH_WHEEL_SPARE` reordering the array
 * let a tile print another wheel's current and raise a FALSE annunciator.
 * `types/satellite.ts` gives cells and thermal nodes an `id`/`ThermalNodeId`
 * too, so the same order assumption is observable here, not theoretical.
 *
 * The `?? members[0]` tail is NOT a way to keep the old bug alive on a real
 * frame: every producer (`physicsEngine.getInitialNominalState`, its snapshot
 * clone, the twin transport) stamps declared ids AND carries every declared
 * member, so identity always wins in flight. It only covers a frame that does
 * not hold the target member at all — which four existing suites feed this
 * catalog: `mcc/trendRecorder.test.ts`, `mcc/ConsoleLayout.test.tsx` and
 * `tests/unit/panelRegistry.test.ts` give cells/nodes with no `id`, and
 * `mcc/panelSampling.test.ts` ships a PAYLOAD-less `thermalNodes`. Removing
 * the tail means fixing those fixtures first; see report X2/report-W69.
 */
function byIdentity<T>(members: readonly T[] | undefined | null, isTarget: (m: T) => boolean): T | undefined {
  return members?.find(isTarget) ?? members?.[0];
}

/**
 * channel id → SatelliteState extraction. Absent ids are NOT telemetered on
 * the twin: their strips render NO DATA. sci-cam-current / sci-data-rate /
 * sci-nadir-error are deliberately absent: the payload harness is not on the
 * telemetry map yet, which keeps the honest NO DATA path exercised on a real
 * console (SCIENCE), not only in tests.
 */
export const CHANNEL_EXTRACTORS: Readonly<Record<string, ChannelExtractor>> = {
  // GNC
  'gnc-roll': (s) => s.attitude?.rollDeg ?? null,
  'gnc-pitch': (s) => s.attitude?.pitchDeg ?? null,
  'gnc-yaw': (s) => s.attitude?.yawDeg ?? null,
  // DEFECT-2: this was the only extractor of the 32 that could return a value
  // outside the declared `number | null` — `ratesDegS[0]` on a short array is
  // `undefined`, which is neither. Every sibling extractor guards its lookup
  // (`rw(s, n)?.x ?? null`, `byIdentity(...)?.x ?? null`, `find(...) ? … : null`).
  // The consumers gate on `Number.isFinite` so no strip ever PLOTTED the stray
  // value, which is exactly why it survived: the broken contract was invisible.
  //
  // The guard is a LENGTH check, NOT `?? null`: `??` fires only on null/undefined,
  // so a first-axis rate of 0 would still read 0 — correct — but the honest
  // reading of a 1-element array is "index 0 IS present", and `?? null` would
  // also have masked a genuine 0-vs-absent confusion if the array were sparse.
  // `ratesDegS` is documented as a 3-element per-axis triple, so anything shorter
  // is an absent axis.
  'gnc-rate-x': (s) =>
    s.attitude?.ratesDegS && s.attitude.ratesDegS.length > 0
      ? (s.attitude.ratesDegS[0] ?? null)
      : null,
  'gnc-rw1-speed': (s) => rw(s, 1)?.speedRpm ?? null,
  'gnc-rw2-speed': (s) => rw(s, 2)?.speedRpm ?? null,
  'gnc-rw3-speed': (s) => rw(s, 3)?.speedRpm ?? null,
  'gnc-rw4-speed': (s) => rw(s, 4)?.speedRpm ?? null,
  'gnc-rw2-current': (s) => rw(s, 2)?.currentDrawAmps ?? null,
  'gnc-st1-lock': (s) => {
    const st = s.starTrackers?.find((t) => t.id === 1);
    return st && typeof st.locked === 'boolean' ? (st.locked ? 1 : 0) : null;
  },
  // EPS
  'eps-bus-v': (s) => s.battery?.busVoltageV ?? null,
  'eps-soc': (s) => s.battery?.stateOfChargePct ?? null,
  'eps-load-i': (s) => s.battery?.totalCurrentAmps ?? null,
  'eps-net-p': (s) => s.battery?.netPowerWatts ?? null,
  'eps-sa-cur-p': (s) => s.solarArrays?.find((a) => a.panel === 'Port')?.currentAmps ?? null,
  'eps-sa-cur-s': (s) => s.solarArrays?.find((a) => a.panel === 'Starboard')?.currentAmps ?? null,
  // Cell #1 by its declared `id` — the title says CELL-1, so the twin's cell
  // 1 is what the strip must plot even if a pack ever ships out of order.
  'eps-batt-t': (s) => byIdentity(s.battery?.cells, (c) => c.id === 1)?.temperatureC ?? null,
  // NEW-BATTC2: cell #2 by id, same discipline — the title must never quietly
  // plot whatever cell happens to sit at index 1.
  'eps-batt-t2': (s) => byIdentity(s.battery?.cells, (c) => c.id === 2)?.temperatureC ?? null,
  // TTC
  'ttc-rx': (s) => s.rf?.rxSignalDbm ?? null,
  'ttc-snr': (s) => s.rf?.snrDb ?? null,
  'ttc-dl-rate': (s) => s.rf?.downlinkDataRateKbps ?? null,
  'ttc-lock': (s) =>
    typeof s.rf?.carrierLock === 'boolean' ? (s.rf.carrierLock ? 1 : 0) : null,
  'ttc-doppler': (s) => s.rf?.dopplerShiftHz ?? null,
  // COMMS
  'comms-tx': (s) => s.rf?.txPowerDbm ?? null,
  'comms-ul-rate': (s) => s.rf?.uplinkDataRateKbps ?? null,
  'comms-ber': (s) => s.rf?.bitErrorRate ?? null,
  'comms-freq': (s) => s.rf?.frequencyMhz ?? null,
  // FLIGHT
  'flt-alt': (s) => s.altitudeKm ?? null,
  'flt-vel': (s) => s.velocityKmS ?? null,
  'flt-health': (s) => s.globalHealth ?? null,
  'flt-kp': (s) => s.spaceWeather?.kpIndex ?? null,
  // SCIENCE
  // The PAYLOAD node by its ThermalNodeId. `thermalNodes[0]` is OBC in every
  // frame the twin ships (physicsEngine seeds OBC, BAT, PAYLOAD, …), so the
  // positional read plotted the On-Board-Computer core temperature on a strip
  // titled PAYLOAD BAY TEMP — 28.5 C nominal read where the channel declares
  // nominalValue 20 and the payload's own limit is 35 C.
  'sci-bay-temp': (s) => byIdentity(s.thermalNodes, (n) => n.id === 'PAYLOAD')?.temperatureC ?? null,
};

/** True when the twin actually telemeters this channel (extractor present). */
export function isTelemetered(id: string): boolean {
  return Object.prototype.hasOwnProperty.call(CHANNEL_EXTRACTORS, id);
}
