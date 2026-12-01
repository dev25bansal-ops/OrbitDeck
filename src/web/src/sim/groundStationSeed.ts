/**
 * Ground-station seed for the digital twin (architecture pass).
 *
 * The engine used to hardcode its five stations inline in
 * getInitialNominalState() — ids, names, coordinates, bands AND initial
 * pass dynamics — while data/groundStations.ts carried the SAME five
 * coordinates again as the "single source of truth" registry the MCC
 * surfaces render from. At the time, even the registry's own header admitted
 * the integration pass had not been done (that header has since been
 * corrected to name the registry as the source the engine reads). Two
 * parallel station sets = silent divergence hazard.
 *
 * Now: static site metadata (name/coords/min-elevation) comes from the
 * registry; only the per-tick INITIAL DYNAMICS (who's in pass, look angles,
 * countdowns) live in this seed table, keyed by the same stable ids. The
 * nominal pass durations the LOS scheduler re-arms also come from here, so
 * the old second copy inside physicsEngine.update() is gone.
 *
 * Values are byte-identical to the historical inline array (same ids, names,
 * coordinates and pass durations), so the engine's derived numbers do not move.
 * `tests/unit/physicsGolden.test.ts` pins the RUN's invariants (finiteness, the
 * westward ground-track drift, RW current bands) rather than these station
 * values, so it would NOT catch a station-coordinate edit — `data/
 * geoDataIntegrity.test.ts` is the suite that checks these rows.
 */
import { GROUND_STATIONS } from '../data/groundStations';
import type { GroundStation } from '../types/satellite';

/** The twin's operational five (registry order; ids are load-bearing). */
export const TWIN_STATION_IDS = [
  'istrac-blr',
  'svalbard-norway',
  'kiruna-sweden',
  'port-blair',
  'santiago-chile',
] as const;

export type TwinStationId = (typeof TWIN_STATION_IDS)[number];

/** Initial radio + pass-phase seed per station (the dynamic half). */
interface StationDynamicsSeed {
  country: string;
  frequencyBand: GroundStation['frequencyBand'];
  isInPass: boolean;
  azimuthDeg: number;
  elevationDeg: number;
  slantRangeKm: number;
  nextPassInSeconds: number;
  /** Also the LOS re-arm duration (H-1 scheduler) — single source now. */
  passDurationSeconds: number;
  maxElevationDeg: number;
}

const DYNAMICS: Record<TwinStationId, StationDynamicsSeed> = {
  'istrac-blr': {
    country: 'India', frequencyBand: 'S-Band',
    isInPass: true, azimuthDeg: 142.4, elevationDeg: 38.6, slantRangeKm: 785.2,
    nextPassInSeconds: 0, passDurationSeconds: 580, maxElevationDeg: 78.4,
  },
  'svalbard-norway': {
    country: 'Norway', frequencyBand: 'X-Band',
    isInPass: false, azimuthDeg: 310.2, elevationDeg: 0, slantRangeKm: 2150.0,
    nextPassInSeconds: 840, passDurationSeconds: 620, maxElevationDeg: 82.0,
  },
  'kiruna-sweden': {
    country: 'Sweden', frequencyBand: 'S-Band',
    isInPass: false, azimuthDeg: 28.5, elevationDeg: 0, slantRangeKm: 3400.0,
    nextPassInSeconds: 1240, passDurationSeconds: 540, maxElevationDeg: 65.2,
  },
  'port-blair': {
    country: 'India', frequencyBand: 'S-Band',
    isInPass: false, azimuthDeg: 88.0, elevationDeg: 0, slantRangeKm: 1650.0,
    nextPassInSeconds: 420, passDurationSeconds: 510, maxElevationDeg: 59.0,
  },
  'santiago-chile': {
    country: 'Chile', frequencyBand: 'X-Band',
    isInPass: false, azimuthDeg: 210.0, elevationDeg: 0, slantRangeKm: 8900.0,
    nextPassInSeconds: 2890, passDurationSeconds: 590, maxElevationDeg: 71.0,
  },
};

/**
 * Build the runtime GroundStation[] the twin's nominal state seeds with:
 * registry metadata (id/name/coords/min-elevation) merged with the initial
 * dynamics above. Throws on a registry/seed id mismatch — a loud boot
 * failure beats a silently divergent station table.
 */
export function buildInitialGroundStations(): GroundStation[] {
  return TWIN_STATION_IDS.map((id) => {
    const reg = GROUND_STATIONS.find((s) => s.id === id);
    if (!reg) {
      throw new Error(`groundStationSeed: "${id}" missing from data/groundStations registry`);
    }
    const d = DYNAMICS[id];
    return {
      id: reg.id,
      name: reg.name,
      // GT-06: distinct label for the console surfaces (the twins' five names
      // do not collide on their first token, but the registry-wide ISTRAC
      // entries do — carry the field so every consumer can prefer it).
      shortCode: reg.shortCode,
      country: d.country,
      latitude: reg.latDeg,
      longitude: reg.lonDeg,
      elevationM: reg.altM,
      frequencyBand: d.frequencyBand,
      minElevationDeg: reg.minElevationDeg,
      isInPass: d.isInPass,
      azimuthDeg: d.azimuthDeg,
      elevationDeg: d.elevationDeg,
      slantRangeKm: d.slantRangeKm,
      nextPassInSeconds: d.nextPassInSeconds,
      passDurationSeconds: d.passDurationSeconds,
      maxElevationDeg: d.maxElevationDeg,
    };
  });
}

/** LOS re-arm durations (was a second hardcoded map inside the tick loop). */
export const NOMINAL_PASS_DURATION_S: Readonly<Record<string, number>> = Object.fromEntries(
  TWIN_STATION_IDS.map((id) => [id, DYNAMICS[id].passDurationSeconds]),
);
