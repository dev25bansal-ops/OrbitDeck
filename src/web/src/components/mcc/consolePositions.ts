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
 * payload channels the twin does NOT telemeter yet (no extractor in the
 * channel catalog) so the NO DATA path is exercised on a real console, not
 * only in tests.
 *
 * Architecture pass: the engineering-channel catalog + its twin-state
 * extractors moved to data/channelCatalog.ts (single source of truth shared
 * by ConsoleLayout and the trend recorder). This file re-exports them so MCC
 * consumers keep one import site for "console + channel" roster data.
 */

// ── types ────────────────────────────────────────────────────────────────────

// Console identity (roster tuple, id union, deep-link guard) moved to
// types/console.ts so the App shell can consume it without importing from
// components/mcc (layering inversion). Re-exported for the MCC feature's
// single-import-site convention.
import { CONSOLE_POSITION_IDS, type ConsolePositionId } from '../../types/console';

export { CONSOLE_POSITION_IDS };
export type { ConsolePositionId };
export { isConsolePositionId } from '../../types/console';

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

// ── channel catalog (canonical home: data/channelCatalog.ts) ────────────────

export { CHANNEL_CATALOG, getChannel } from '../../data/channelCatalog';
export type { ChannelDef, ChannelExtractor } from '../../types/channels';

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
      { kind: 'strip', title: 'POWER & BATTERY', channelIds: ['eps-bus-v', 'eps-soc', 'eps-load-i', 'eps-batt-t', 'eps-batt-t2'] },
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

// ── W54-M8 (2026-09-24): per-position identity keys (handover) ──────────────
//
// The seat ↔ window-position mapping the operator-seat handover consumes.
// One canonical identity key per console seat, derived from the SAME
// CONSOLE_POSITION_IDS tuple that drives seating (seatOccupancy.SEAT_ORDER),
// the tab order and the deep-link guard — so a seat can never drift from its
// window position. The key string is exactly the canonical position id:
// that is the string the window-manager persistence stores under
// (`orbitdeck.wm.<id>`, windowManager.WM_STORAGE_PREFIX), which is what makes
// the WINDOW LAYOUT FOLLOW THE SEAT — a handover that re-seats operators load
// the position's persisted layout, never the operator's.

/**
 * Canonical identity key of one console position (e.g. 'FLIGHT'). Equal to
 * the position id by design: ids are stable, unique, storage-safe strings,
 * and the persistence layer already keys under them, so the mapping is the
 * identity function — exposed here so the handover has ONE import site for
 * "which window position does seat X speak to".
 */
export function positionIdentityKey(positionId: ConsolePositionId): string {
  return positionId;
}

/**
 * The complete seat ↔ window-position identity table, frozen. Grows with
 * CONSOLE_POSITION_IDS automatically (single source of truth), so adding a
 * console extends both the handover's identity space and the seat map.
 */
export const POSITION_IDENTITY_KEYS = Object.freeze(
  Object.fromEntries(CONSOLE_POSITION_IDS.map((id) => [id, positionIdentityKey(id)])),
) as Readonly<Record<ConsolePositionId, string>>;

/**
 * True when `key` is exactly one canonical identity key — the runtime guard
 * for handover events arriving from the room gateway (untrusted strings).
 */
export function isPositionIdentityKey(key: string): key is ConsolePositionId {
  return (CONSOLE_POSITION_IDS as readonly string[]).includes(key);
}

/**
 * Reverse lookup: the seat a given identity key names, or null for unknown
 * keys. Unknown input must be REJECTED by the handover (never guessed).
 */
export function positionIdFromIdentityKey(key: string): ConsolePositionId | null {
  return isPositionIdentityKey(key) ? key : null;
}
