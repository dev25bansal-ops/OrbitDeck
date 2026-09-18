/**
 * M03 (2026-09-18): consolePositions — the flight-console roster + the
 * engineering channel catalog for the MCC conversion.
 *
 * Pure data module (no React, no store imports beyond strip types): six
 * ISRO/NASA-style console positions (FLIGHT, GNC, EPS, TTC, COMMS, SCIENCE),
 * each declaring the panel tiles it docks and — for strip tiles — the exact
 * channel ids it telemeters. ConsoleLayout resolves these ids against
 * CHANNEL_CATALOG (plot ranges / flight-rule limits) and against the
 * twinStore 1 Hz history; a channel id with no live data must render an
 * honest "NO DATA" state, never a fabricated trace.
 *
 * Channel ids are stable strings ("eps-bus-v"); SCIENCE intentionally docks
 * payload channels the twin does NOT telemeter yet (no extractor in
 * ConsoleLayout) so the NO DATA path is exercised on a real console, not
 * only in tests.
 */
import type { StripLimits, StripRange } from './stripMath';

// ── types ────────────────────────────────────────────────────────────────────

export type ConsolePositionId =
  | 'FLIGHT'
  | 'GNC'
  | 'EPS'
  | 'TTC'
  | 'COMMS'
  | 'SCIENCE';

export type PanelKind =
  | 'strip'
  | 'alarms'
  | 'map'
  | 'checklist'
  | 'telemetry'
  | 'spacewx'
  | 'clock';

/** One docked tile on a console. */
export interface PanelRef {
  kind: PanelKind;
  /** 'strip' panels: channel ids into CHANNEL_CATALOG. */
  channelIds?: string[];
  /** Tile header override (defaults derived from kind/channels). */
  title?: string;
}

export interface ConsolePosition {
  id: ConsolePositionId;
  /** Short callsign on the console placard, e.g. "FLIGHT". */
  callsign: string;
  /** Full console title, e.g. "Flight Director". */
  title: string;
  /** One-line duty blurb for the identity column. */
  blurb: string;
  panels: PanelRef[];
}

/** Engineering channel definition: how to plot it, not where the bits come
 *  from (the twinStore→channel extraction map lives in ConsoleLayout). */
export interface ChannelDef {
  id: string;
  title: string;
  unit: string;
  /** Flight-rule plot domain (y axis). */
  range: StripRange;
  /** Optional caution/redline bands. */
  limits?: StripLimits;
  /** Dashed green nominal reference. */
  nominalValue?: number;
}

// ── channel catalog ──────────────────────────────────────────────────────────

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

// ── console roster ───────────────────────────────────────────────────────────

export const CONSOLE_POSITIONS: readonly ConsolePosition[] = [
  {
    id: 'FLIGHT',
    callsign: 'FLIGHT',
    title: 'Flight Director',
    blurb: 'Overall mission authority. Watches bus integrity, master events and the big board; owns GO/NO-GO polls.',
    panels: [
      { kind: 'clock', title: 'MISSION ELAPSED TIME' },
      { kind: 'alarms' },
      { kind: 'strip', title: 'BUS INTEGRITY SUMMARY', channelIds: ['flt-health', 'flt-alt', 'flt-vel', 'flt-kp'] },
      { kind: 'map', title: 'ORBIT / GROUND TRACK' },
      { kind: 'telemetry', title: 'TELEMETRY DASHBOARD' },
    ],
  },
  {
    id: 'GNC',
    callsign: 'GNC',
    title: 'Guidance, Navigation & Control',
    blurb: 'Attitude determination and control: quaternion modes, body rates, reaction-wheel cluster and star-tracker health.',
    panels: [
      { kind: 'clock', title: 'MET / T-BOARD' },
      { kind: 'alarms' },
      { kind: 'strip', title: 'ADCS ATTITUDE', channelIds: ['gnc-roll', 'gnc-pitch', 'gnc-yaw', 'gnc-rate-x'] },
      { kind: 'strip', title: 'REACTION WHEEL CLUSTER', channelIds: ['gnc-rw1-speed', 'gnc-rw2-speed', 'gnc-rw3-speed', 'gnc-rw4-speed', 'gnc-rw2-current', 'gnc-st1-lock'] },
    ],
  },
  {
    id: 'EPS',
    callsign: 'EPS',
    title: 'Electrical Power System',
    blurb: 'Bus regulation, battery state of charge and thermal margin, load profile and solar-array output through eclipse.',
    panels: [
      { kind: 'clock', title: 'MET / T-BOARD' },
      { kind: 'alarms' },
      { kind: 'strip', title: 'POWER & BATTERY', channelIds: ['eps-bus-v', 'eps-soc', 'eps-load-i', 'eps-batt-t'] },
      { kind: 'strip', title: 'SOLAR GENERATION', channelIds: ['eps-sa-cur-p', 'eps-sa-cur-s', 'eps-net-p'] },
    ],
  },
  {
    id: 'TTC',
    callsign: 'TTC',
    title: 'Tracking, Telemetry & Command',
    blurb: 'Ranging and link budget across the ground network: carrier lock, SNR, Doppler and commandability on each pass.',
    panels: [
      { kind: 'clock', title: 'MET / T-BOARD' },
      { kind: 'alarms' },
      { kind: 'strip', title: 'TT&C LINK BUDGET', channelIds: ['ttc-rx', 'ttc-snr', 'ttc-lock', 'ttc-dl-rate', 'ttc-doppler'] },
      { kind: 'map', title: 'ANTENNA POINTING' },
      { kind: 'checklist', title: 'FDIR RESPONSE CHECKLIST' },
    ],
  },
  {
    id: 'COMMS',
    callsign: 'COMMS',
    title: 'Communications',
    blurb: 'Transponder and payload RF: TX harness, uplink/downlink rates, spectrum and link quality during contacts.',
    panels: [
      { kind: 'clock', title: 'MET / T-BOARD' },
      { kind: 'alarms' },
      { kind: 'strip', title: 'TRANSPONDER / RF', channelIds: ['comms-tx', 'comms-ul-rate', 'comms-ber', 'comms-freq', 'ttc-rx', 'ttc-snr'] },
      { kind: 'spacewx', title: 'SPACE WEATHER' },
    ],
  },
  {
    id: 'SCIENCE',
    callsign: 'SCI',
    title: 'Science Operations',
    blurb: 'Payload health and observation planning. Instrument harness channels are not yet on the telemetry map — NO DATA is honest.',
    panels: [
      { kind: 'clock', title: 'MET / T-BOARD' },
      { kind: 'alarms' },
      { kind: 'strip', title: 'PAYLOAD HEALTH', channelIds: ['sci-bay-temp', 'sci-cam-current', 'sci-data-rate', 'sci-nadir-error'] },
      { kind: 'telemetry', title: 'TELEMETRY DASHBOARD' },
      { kind: 'spacewx', title: 'SPACE WEATHER' },
    ],
  },
];

/** Look up a console position by id. Undefined for unknown ids. */
export function getConsolePosition(id: string): ConsolePosition | undefined {
  return CONSOLE_POSITIONS.find((p) => p.id === id);
}
