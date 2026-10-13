/**
 * M05a — Ground-station network registry (typed, data-driven).
 *
 * Single source of truth for the mission-control ground network. This registry
 * IS what the twin reads: physicsEngine.ts imports and calls
 * buildInitialGroundStations() (see sim/groundStationSeed.ts), which builds the
 * five twin stations from GROUND_STATIONS by id — there is no hard-coded
 * station array left in the engine. ids and coordinates here are therefore
 * load-bearing for both the engine and the console UI. The registry also covers
 * the real ISTRAC/ISRO network and an NSGS/DSN-style deep-space trio with
 * realistic coordinates.
 *
 * NOTE: this interface intentionally differs from the runtime
 * `GroundStation` in src/types/satellite.ts (which carries live pass state).
 * This file is static network metadata only — no per-tick fields.
 */

export type StationAgency = 'ISRO' | 'NASA' | 'ESA' | 'private';

export type StationRole = 'primary' | 'istrac' | 'dsn' | 'leop' | 'backup';

export type NetworkPhase = 'LEOP' | 'NOMINAL' | 'DEEP_SPACE';

export interface GroundStation {
  /** Stable identifier; the 5 physicsEngine ids must never change. */
  id: string;
  /** Full display name. */
  name: string;
  /** Compact callsign-style tag for console chips (<= 6 chars). */
  shortCode: string;
  agency: StationAgency;
  /** Geodetic latitude, degrees north. */
  latDeg: number;
  /** Geodetic longitude, degrees east. */
  lonDeg: number;
  /** Site altitude above WGS84 ellipsoid, metres. */
  altM: number;
  /** Minimum antenna pointing elevation for a usable pass, degrees. */
  minElevationDeg: number;
  /** Human-readable antenna / band inventory. */
  antennas: string[];
  role: StationRole;
}

/**
 * Static registry. Coordinates of the first five entries mirror
 * physicsEngine.ts exactly (id / latitude / longitude / elevationM /
 * minElevationDeg). ISTRAC and DSN entries use published real-site
 * coordinates rounded to 4 decimals.
 */
const GROUND_STATIONS_RAW: GroundStation[] = [
  // ─── Legacy physicsEngine set (ids + coords MUST stay identical) ───
  {
    id: 'istrac-blr',
    name: 'ISTRAC Bengaluru GS-1',
    shortCode: 'BLR1',
    agency: 'ISRO',
    latDeg: 12.9716,
    lonDeg: 77.5946,
    altM: 920,
    minElevationDeg: 5,
    antennas: ['S-Band 15m Cassegrain', 'S-Band 7.6m'],
    role: 'primary',
  },
  {
    id: 'svalbard-norway',
    name: 'Svalbard Polar Ground Station (KSAT)',
    shortCode: 'SG02',
    agency: 'private',
    latDeg: 78.2232,
    lonDeg: 15.6267,
    altM: 400,
    minElevationDeg: 5,
    antennas: ['X-Band 11.8m', 'S-Band 7.6m'],
    role: 'backup',
  },
  {
    id: 'kiruna-sweden',
    name: 'ESOC Kiruna Station',
    shortCode: 'KIR',
    agency: 'ESA',
    latDeg: 67.8558,
    lonDeg: 20.2253,
    altM: 500,
    minElevationDeg: 5,
    antennas: ['S-Band 15m'],
    role: 'backup',
  },
  {
    id: 'port-blair',
    name: 'ISTRAC Port Blair Downrange',
    shortCode: 'PBL',
    agency: 'ISRO',
    latDeg: 11.6234,
    lonDeg: 92.7265,
    altM: 16,
    minElevationDeg: 5,
    antennas: ['S-Band 10m'],
    role: 'istrac',
  },
  {
    id: 'santiago-chile',
    name: 'Santiago Ground Facility (AGSO)',
    shortCode: 'SCL',
    agency: 'ESA',
    latDeg: -33.4489,
    lonDeg: -70.6693,
    altM: 570,
    minElevationDeg: 5,
    antennas: ['X-Band 3.5m'],
    role: 'backup',
  },

  // ─── Real ISTRAC / ISRO network ───
  {
    id: 'istrac-hq-blr',
    name: 'ISTRAC Headquarters, Bangalore',
    shortCode: 'HQBL',
    agency: 'ISRO',
    latDeg: 12.9935,
    lonDeg: 77.5505,
    altM: 920,
    minElevationDeg: 5,
    antennas: ['S-Band 10m', 'Network Ops Centre'],
    role: 'istrac',
  },
  {
    id: 'sdsc-shar',
    name: 'Satish Dhawan Space Centre, Sriharikota',
    shortCode: 'SHAR',
    agency: 'ISRO',
    latDeg: 13.7199,
    lonDeg: 80.2304,
    altM: 26,
    minElevationDeg: 5,
    antennas: ['S-Band 10m LEOP', 'L-Band radar tracking'],
    role: 'leop',
  },
  {
    id: 'lmcc-colombo',
    name: 'ISRO Tracking Station / LMCC Colombo',
    shortCode: 'CMB',
    agency: 'ISRO',
    latDeg: 6.87,
    lonDeg: 79.88,
    altM: 8,
    minElevationDeg: 5,
    antennas: ['S-Band 5m'],
    role: 'istrac',
  },
  {
    id: 'legniyino-moscow',
    name: 'Legniyino Tracking Site (Moscow), IPMT partner',
    shortCode: 'LGI',
    agency: 'ISRO',
    latDeg: 55.7,
    lonDeg: 37.9,
    altM: 150,
    minElevationDeg: 5,
    antennas: ['S-Band 8m (IPMT)'],
    role: 'leop',
  },
  {
    id: 'mlo-moscow',
    name: 'MLO Tracking Site (Moscow), IPMT partner',
    shortCode: 'MLO',
    agency: 'ISRO',
    latDeg: 55.75,
    lonDeg: 37.62,
    altM: 150,
    minElevationDeg: 5,
    antennas: ['S-Band 5m (IPMT)'],
    role: 'backup',
  },
  {
    id: 'biak',
    name: 'ISRO Biak Station (Indonesia)',
    shortCode: 'BIAK',
    agency: 'ISRO',
    latDeg: -0.9167,
    lonDeg: 122.8833,
    altM: 5,
    minElevationDeg: 5,
    antennas: ['S-Band 10m'],
    role: 'leop',
  },
  {
    id: 'mahendragiri',
    name: 'ISRO Propulsion Complex, Mahendragiri',
    shortCode: 'MAH',
    agency: 'ISRO',
    latDeg: 8.27,
    lonDeg: 77.55,
    altM: 100,
    minElevationDeg: 5,
    antennas: ['S-Band 5m downrange'],
    role: 'istrac',
  },

  // ─── NSGS / DSN-style deep-space trio ───
  {
    id: 'goldstone',
    name: 'Goldstone Deep Space Communications Complex',
    shortCode: 'GDSC',
    agency: 'NASA',
    latDeg: 35.4267,
    lonDeg: -116.89,
    altM: 1040,
    minElevationDeg: 5,
    antennas: ['70m DSS-14', '34m HEF DSS-25'],
    role: 'dsn',
  },
  {
    id: 'madrid',
    name: 'Madrid Deep Space Communications Complex',
    shortCode: 'MDSC',
    agency: 'NASA',
    latDeg: 40.4314,
    lonDeg: -4.2489,
    altM: 810,
    minElevationDeg: 5,
    // A06 N4: Madrid's 34 m BWG is DSS-65 (DSS-25 is a Goldstone HEF dish).
    antennas: ['70m DSS-63', '34m BWG DSS-65'],
    role: 'dsn',
  },
  {
    id: 'canberra',
    name: 'Canberra Deep Space Communications Complex',
    shortCode: 'CBSC',
    agency: 'NASA',
    latDeg: -35.4011,
    lonDeg: 148.9816,
    altM: 550,
    minElevationDeg: 5,
    // A06 N4: Canberra's 70 m is DSS-43; its 34 m BWG pair is DSS-35/36.
    antennas: ['70m DSS-43', '34m BWG DSS-35/36'],
    role: 'dsn',
  },
];

// W68: the runtime matches the declared `readonly` type. `sim/groundStationSeed.ts`
// reads this registry at BOOT (buildInitialGroundStations) and the MCC surfaces
// render from it, so a mutation would poison the physics seed AND every later
// render for the session (the W64 shared-reference-mutation class). Freezing is
// safe — a read-only write-scan across all consumers found no writes. Pinned by
// data/groundStations.freeze.test.ts. Each station AND its nested `antennas`
// array are frozen (Object.freeze is shallow), so no part of a station can drift.
// The cast is type-only: Object.freeze widens `antennas` to `readonly string[]`,
// which the declared `GroundStation['antennas']` (`string[]`) doesn't accept, but
// the runtime value IS a GroundStation (the readonly-ness is exactly the point,
// and every member is immutable now, so no consumer can ever write through it).
export const GROUND_STATIONS: readonly GroundStation[] = Object.freeze(
  GROUND_STATIONS_RAW.map((s) => Object.freeze({ ...s, antennas: Object.freeze([...s.antennas]) })),
) as unknown as readonly GroundStation[];

/** Look up a station by id. Returns undefined for unknown ids. */
export function getStation(id: string): GroundStation | undefined {
  return GROUND_STATIONS.find((s) => s.id === id);
}

/** All stations operated by a given agency. */
export function listByAgency(agency: StationAgency): GroundStation[] {
  return GROUND_STATIONS.filter((s) => s.agency === agency);
}

/**
 * Recommended station subset for a mission phase:
 * - LEOP: launch/acquisition chain (LEOP sites + primary + ISTRAC).
 * - NOMINAL: routine LEO operations (primary + ISTRAC + polar/intl backup).
 * - DEEP_SPACE: the DSN-style 120°-spaced trio.
 */
export function networkFor(phase: NetworkPhase): GroundStation[] {
  switch (phase) {
    case 'LEOP':
      return GROUND_STATIONS.filter(
        (s) => s.role === 'leop' || s.role === 'primary' || s.role === 'istrac',
      );
    case 'NOMINAL':
      return GROUND_STATIONS.filter(
        (s) => s.role === 'primary' || s.role === 'istrac' || s.role === 'backup',
      );
    case 'DEEP_SPACE':
      return GROUND_STATIONS.filter((s) => s.role === 'dsn');
    default:
      return [];
  }
}
