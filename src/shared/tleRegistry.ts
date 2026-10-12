/**
 * Canonical TLE registry — the SINGLE source of truth for bundled orbital
 * elements, shared by the web client (`src/web/src/sim/spacecraftModels.ts`)
 * and the session gateway (`src/server/src/server.ts` `BUNDLED_TLES`).
 *
 * ── Why this file exists (W59/A14-dupe) ──────────────────────────────────
 * Until now both halves of the product carried their own copy of the fleet
 * element sets, and the server's copy had drifted:
 *
 *   • The server comment claimed the entries were "copied verbatim from
 *     SPACECRAFT_MODELS". They were not — all five line-2 mean motions were a
 *     canned `14.85000000` instead of the per-craft values, and four of the
 *     five line-2 NORAD checksums were INVALID. `GET /api/tle/:noradId`
 *     served those invalid elements labelled 'bundled-fallback'.
 *   • The web table's checksums were all valid, so the client's own
 *     `TLE_CHECKSUMS_OK` assertion passed and nobody noticed — each side was
 *     validating only itself.
 *
 * Duplication is what let a checksum-invalid table ship past both test
 * suites. Single-sourcing makes it one table with one validator, so this
 * class of drift is a test failure rather than a silent serving bug.
 *
 * ── Fidelity note (unchanged by this refactor) ───────────────────────────
 * These fleet elements are REPRESENTATIVE demo TLEs ("for SGP4 demo"), not
 * live tracking data — see each entry's `provenance`. Only the ISS entry is a
 * real snapshot, and it is deliberately stale. Clients must treat every
 * `bundled-fallback` response as offline reference data and prefer a
 * 'celestrak' response whenever one is available.
 */

/** One bundled element set. */
export interface BundledTle {
  /** NORAD catalogue number — also the map key. */
  noradId: number;
  /** Human-readable craft name. */
  name: string;
  line1: string;
  line2: string;
  /**
   * `representative` — synthetic-but-well-formed demo elements for the fleet.
   * `real-stale`      — a genuine historical snapshot, kept as the offline
   *                     fallback for an id we do not otherwise model.
   */
  provenance: 'representative' | 'real-stale';
}

/**
 * Validates the final NORAD checksum digit of a two-line element line.
 * Digits contribute their value, minus signs contribute one, and all other
 * characters contribute zero. The checksum character itself is excluded.
 *
 * Digits-only by design: the NORAD modulo-10 algorithm counts `-` as 1 to
 * account for the negative-exponent sign in the field layout, which is the
 * convention the reference TLE format uses.
 */
export function validateTleChecksum(line: string): boolean {
  if (!/[0-9]$/.test(line)) return false;

  let sum = 0;
  for (const character of line.slice(0, -1)) {
    if (character >= '0' && character <= '9') {
      sum += Number(character);
    } else if (character === '-') {
      sum += 1;
    }
  }

  return sum % 10 === Number(line.at(-1));
}

/**
 * The five modelled fleet craft. Element values are byte-identical to the
 * table that previously lived in `spacecraftModels.ts` (the corrected copy);
 * the server's drifted copy is deleted, not merged.
 */
export const FLEET_TLES: readonly BundledTle[] = [
  {
    noradId: 59112,
    name: 'Pixxel Firefly-01 (EO-Hyperspectral)',
    line1: '1 59112U 24123A   25238.50000000  .00001234  00000-0  45678-4 0  9999',
    line2: '2 59112  97.4000  45.0000 0012000  90.0000 270.0000 15.15322385 12345',
    provenance: 'representative',
  },
  {
    noradId: 59113,
    name: 'Pixxel Firefly-02 (Anand)',
    line1: '1 59113U 24123B   25238.50000000  .00001234  00000-0  45678-4 0  9990',
    line2: '2 59113  97.4000  55.0000 0011000  92.0000 268.0000 15.14005312 12342',
    provenance: 'representative',
  },
  {
    noradId: 59120,
    name: 'GalaxEye Mission Drishti-01 (OptoSAR)',
    line1: '1 59120U 26123A   25238.50000000  .00001020  00000-0  32100-4 0  9999',
    line2: '2 59120  53.0000  48.0000 0010000  88.0000 272.0000 15.10393183  8009',
    provenance: 'representative',
  },
  {
    noradId: 59121,
    name: 'Dhruva Space P-30 Pathfinder',
    line1: '1 59121U 26123B   25238.50000000  .00001300  00000-0  50000-4 0  9990',
    line2: '2 59121  98.2000  42.0000 0013000  85.0000 275.0000 15.20278457  8005',
    provenance: 'representative',
  },
  {
    noradId: 59122,
    name: 'ISRO IMS-1 MicroSat Platform',
    line1: '1 59122U 26123C   25238.50000000  .00000900  00000-0  29000-4 0  9992',
    line2: '2 59122  98.0000  50.0000 0008000  95.0000 265.0000 14.79785908  8004',
    provenance: 'representative',
  },
];

/**
 * The ISS snapshot is server-only and deliberately stale: 25544 is the one
 * id we serve that is not a modelled fleet craft, and it exists purely as the
 * offline fallback for a real catalogue number. Kept here (rather than only
 * in the server) so the shared validator covers it too.
 *
 * NOTE (W59/A14-dupe): both checksum digits were WRONG in the copy this
 * replaced — line 1 ended `9993` (should be 1) and line 2 ended `9770`
 * (should be 9). So every one of the six bundled sets the gateway served was
 * checksum-invalid, not four of six. Corrected here; the shared validator now
 * covers this entry as well, which is how the fifth failure was found.
 */
export const ISS_FALLBACK_TLE: BundledTle = {
  noradId: 25544,
  name: 'ISS (ZARYA)',
  line1: '1 25544U 98067A   24001.50000000  .00016717  00000-0  30777-3 0  9991',
  line2: '2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.50000000429779',
  provenance: 'real-stale',
};

/** Every bundled element set, keyed by NORAD id. */
export const BUNDLED_TLE_REGISTRY: ReadonlyMap<number, BundledTle> = new Map(
  [...FLEET_TLES, ISS_FALLBACK_TLE].map((tle) => [tle.noradId, tle]),
);

/**
 * Ids whose element sets carry valid NORAD checksums on both lines.
 *
 * Exported so a caller can gate on it rather than re-deriving the answer —
 * and so a test can assert the set is COMPLETE. A bundler that ships a
 * checksum-invalid element set is shipping elements a conforming SGP4 reader
 * is entitled to reject; that is a correctness bug, not a style issue.
 */
export const TLE_CHECKSUM_VALID_IDS: ReadonlySet<number> = new Set(
  [...FLEET_TLES, ISS_FALLBACK_TLE]
    .filter((tle) => validateTleChecksum(tle.line1) && validateTleChecksum(tle.line2))
    .map((tle) => tle.noradId),
);

/** Ids bundled with a deliberately stale or synthetic epoch. */
export const TLE_STALE_IDS: ReadonlySet<number> = new Set(
  [...FLEET_TLES, ISS_FALLBACK_TLE]
    .filter((tle) => tle.provenance !== 'representative')
    .map((tle) => tle.noradId),
);
