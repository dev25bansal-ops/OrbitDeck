/**
 * Scene sun/Earth geometry — the math that makes the 3D twin's Earth REAL.
 *
 * Before this module the viewer's directional light sat at a FIXED scene
 * position ([15,12,18]) regardless of where the satellite was, and the Earth
 * mesh spun from an arbitrary phase. Result: the day/night terminator never
 * matched the eclipse physics, the night side glowed flat cyan under a
 * sky-blue ambient, and the continents under the spacecraft had nothing to
 * do with the live ground track (the 2D map and the 3D globe disagreed).
 *
 * Now the globe is ORIENTED, not spun: every frame the environment builds a
 * quaternion that points the TRUE sub-satellite point (live SGP4 lat/lon)
 * at the spacecraft, and the sun rides the same transform from the real
 * sub-solar point (declination + westward 15°/hour drift). The terminator
 * falls where it actually falls on Earth; the scene umbra falls out of the
 * geometry (sun behind the globe's angular disk) and agrees with the
 * engine's eclipse physics by construction, not by tuning.
 *
 * THE TEXTURE CONVENTION (empirically verified against three r1xx
 * SphereGeometry by sampling uv(0.5,0.5) → +X, north pole → +Y, 90°E →
 * −Z — see the node check in the 2026-09-21 session; the old
 * GroundStationCones helper had this 90° wrong, which is why station
 * footprints sat in the ocean):
 *
 *   p(lat, lon) = ( cos·lat·cos·lon,  sin·lat,  −cos·lat·sin·lon )
 *
 * This file is pure (no THREE imports, no DOM): every function is
 * unit-tested in sunGeometry.test.ts.
 */

const DEG2RAD = Math.PI / 180;

/** Nodal shift between SUCCESSIVE equator crossings (deg/orbit): the Earth
 *  turns ~24° east while the satellite completes one 95-min pass, so each
 *  ground track walks ~23.8° west. NOT the instantaneous motion. */
export const GROUND_TRACK_DRIFT_DEG_PER_ORBIT = -23.8;

/** Instantaneous sub-satellite longitude advance (deg/orbit): the satellite
 *  flies east at 360°/orbit while the Earth turns 23.8° east beneath it —
 *  this is what the globe's geography must track under the spacecraft. */
export const SUBSAT_LON_RATE_DEG_PER_ORBIT = 360 + GROUND_TRACK_DRIFT_DEG_PER_ORBIT; // ≈ 336.2

/** Apparent solar westward drift across the ground (deg/hour): 360°/24h. */
export const SOLAR_DRIFT_DEG_PER_HOUR = -15;

/**
 * Unit vector of a geographic point in the EQUIRECTANGULAR TEXTURE frame
 * (the frame the Earth mesh's local coordinates live in). See the header
 * for the empirical derivation. latDeg/lonDeg in degrees (east positive).
 */
export function texUnitVector(latDeg: number, lonDeg: number): [number, number, number] {
  const lat = latDeg * DEG2RAD;
  const lon = lonDeg * DEG2RAD;
  const c = Math.cos(lat);
  return [c * Math.cos(lon), Math.sin(lat), -c * Math.sin(lon)];
}

/** Day-of-year (1..366) for an epoch instant, on the UTC calendar — the SAME
 *  convention physicsEngine derives its eclipse doy from, so scene and physics
 *  agree. T2-6: this used to read the LOCAL calendar (`new Date(d.getFullYear(),
 *  0, 0)`), which made a pinned-epoch replay host-dependent — 2026-12-31T20:00Z
 *  is doy 365 in UTC but doy 1 in IST — shifting the declination ~0.4° and
 *  knifing the beta/eclipse edge. UTC-only arithmetic now: same instant, same
 *  day number, every machine. */
export function dayOfYear(epochMs: number): number {
  const d = new Date(epochMs);
  // Date.UTC(year, 0, 0) is the UTC midnight before Jan 1 in UTC terms, so the
  // division counts whole UTC days — and it never touches the local offset.
  return Math.floor((epochMs - Date.UTC(d.getUTCFullYear(), 0, 0)) / 86400000);
}

/** Solar declination δ (deg) — same 23.44° sinusoid the engine uses. */
export function solarDeclinationDeg(epochMs: number): number {
  return 23.44 * Math.sin((2 * Math.PI * (dayOfYear(epochMs) - 81)) / 365);
}

/**
 * Solar beta angle (rad) — standard expression
 *   sin β = cos δ · sin i · sin(Ω−α) + sin δ · cos i
 * with (Ω−α) ≈ −22.5° for the 10:30 LTAN sun-synchronous orbit.
 * physicsEngine imports this as its single source (extracted from its
 * former inline math so the two can never drift).
 */
export function solarBetaRad(inclinationDeg: number, doy: number, ltanRad = -22.5 * DEG2RAD): number {
  const deltaRad = solarDeclinationDegFromDoy(doy) * DEG2RAD;
  const incRad = inclinationDeg * DEG2RAD;
  const sinBeta =
    Math.cos(deltaRad) * Math.sin(incRad) * Math.sin(ltanRad) +
    Math.sin(deltaRad) * Math.cos(incRad);
  return Math.asin(Math.max(-1, Math.min(1, sinBeta)));
}

/** Declination from a day-of-year (the pure core of solarDeclinationDeg). */
export function solarDeclinationDegFromDoy(doy: number): number {
  return 23.44 * Math.sin((2 * Math.PI * (doy - 81)) / 365);
}

/**
 * Sub-solar longitude in the geographic (texture) frame at scene time.
 * Mission start is local noon at the anchor longitude (the engine's
 * phase-0 convention), then the sun walks west at 15°/hour of SCENE time
 * (compressed preview time) — so the sun completes one apparent circuit
 * per orbit relative to the satellite, exactly like the engine's
 * noon-phase-0 / eclipse-phase-0.5 eclipse model.
 */
export function subsolarLongitudeDeg(lonAnchorDeg: number, tSceneSinceAnchorS: number): number {
  return lonAnchorDeg + SOLAR_DRIFT_DEG_PER_HOUR * (tSceneSinceAnchorS / 3600);
}

/**
 * Sub-satellite longitude advanced to COMPRESSED scene time. The live SGP4
 * longitude is real-time; at 60× preview speed the globe would lag the sun
 * sweep if we fed the raw value, so we extrapolate the MEAN instantaneous
 * sub-satellite rate from the mission-start anchor instead:
 *   λ(t) ≈ λ₀ + 336.2°/orbit · (tScene / period)
 * lonDeg0 is the live longitude captured at mount (SGP4-accurate).
 */
export function sceneLongitude(lonDeg0: number, missionTimeS: number, orbitalPeriodMin: number, timeCompression: number): number {
  const periodS = Math.max(1, orbitalPeriodMin * 60);
  const orbits = (missionTimeS * timeCompression) / periodS;
  return lonDeg0 + SUBSAT_LON_RATE_DEG_PER_ORBIT * orbits;
}
