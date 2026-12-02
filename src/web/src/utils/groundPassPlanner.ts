/**
 * 4.6 GroundPassPlanner (advanced §5) — computes AOS/LOS/maxElevation/duration via SGP4
 * Used by Campaign Orchestrator for pslv-c59.yaml pass scheduling.
 */

import { OrbitPropagator } from '../sim/orbitPropagator';
import type { GroundStation as RegistryGroundStation } from '../data/groundStations';
import { lookAngles } from './orbitalGeometry';

/**
 * A06 N3: this planner-local shape (flat latitude/longitude/elevationM field
 * names, as consumed by CampaignRunner) is NOT the station registry. The
 * source of truth for real stations is `src/data/groundStations.ts` (M05a) —
 * adapt entries with {@link toPlannerStation} instead of duplicating data.
 */
export interface GroundStation {
  id: string;
  name: string;
  /** Geodetic latitude, degrees north (= registry `latDeg`). */
  latitude: number;
  /** Geodetic longitude, degrees east (= registry `lonDeg`). */
  longitude: number;
  /** Site altitude, metres (= registry `altM`). */
  elevationM: number;
  minElevationDeg: number;
}

/** The M05a registry station type, re-exported so callers can type the
 *  adapter without a second import path. */
export type { RegistryGroundStation };

/** Adapter: M05a registry entry → planner-local shape. Pure data mapping,
 *  no behaviour change to pass prediction. */
export function toPlannerStation(s: RegistryGroundStation): GroundStation {
  return {
    id: s.id,
    name: s.name,
    latitude: s.latDeg,
    longitude: s.lonDeg,
    elevationM: s.altM,
    minElevationDeg: s.minElevationDeg,
  };
}

export interface GroundPass {
  stationId: string;
  stationName: string;
  aos: Date; // Acquisition of Signal
  los: Date; // Loss of Signal
  maxElevationDeg: number;
  durationSeconds: number;
  aosMissionSec: number;
  losMissionSec: number;
}

/**
 * Compute look angles for a given sat position vs station.
 * Architecture pass: this was the third hand-copy of the law-of-cosines
 * ("Reuses same math as physicsEngine" per the old comment) — it now
 * delegates to the canonical utils/orbitalGeometry implementation. The
 * operation sequence is identical, so outputs are bit-for-bit unchanged.
 */
function computeElevation(
  satLatDeg: number,
  satLngDeg: number,
  satAltKm: number,
  gsLatDeg: number,
  gsLngDeg: number,
  gsElevM: number,
): { elevationDeg: number; slantKm: number } {
  const { elevationDeg, slantRangeKm } = lookAngles(
    satLatDeg, satLngDeg, satAltKm, gsLatDeg, gsLngDeg, gsElevM,
  );
  return { elevationDeg, slantKm: slantRangeKm };
}

/**
 * Predict next passes for a TLE over a time window via SGP4 sampling.
 * Sampling step 10s, elevation > minElevationDeg triggers AOS/LOS.
 */
export function predictPasses(
  tleLine1: string,
  tleLine2: string,
  station: GroundStation,
  windowStart: Date,
  windowEnd: Date,
  stepSeconds = 10,
): GroundPass[] {
  // A06 T1: a non-positive step would never advance the scan loop — fail fast.
  if (!(stepSeconds > 0)) {
    throw new TypeError(`predictPasses: stepSeconds must be > 0, got ${stepSeconds}`);
  }
  const prop = new OrbitPropagator(tleLine1, tleLine2);
  const passes: GroundPass[] = [];
  let inPass = false;
  let passStart: Date | null = null;
  let maxEl = -90;
  // AUDIT P2: count consecutive null propagations from SGP4. A handful of
  // nulls near the TLE epoch edge is benign (satellite.js returns no position
  // outside its propagation span), but a run that never breaks means the
  // element set cannot propagate ANYWHERE in the window — OrbitPropagator's
  // own constructor already warned once ("unusable element set"); this is the
  // planner-side symptom: every scan step is being skipped and the caller gets
  // an empty pass list that looks like "no passes" rather than "no data".
  let nullRun = 0;
  let warnedForNullRun = false;
  // T2-4 (2026-12-02 review): the streak warning above could never fire for a
  // window in which NOTHING propagated — the old `continue` skipped the check
  // on every null sample, and a trailing null run never reached a non-null
  // sample to break it. The honest distinction is now made at the WINDOW
  // level: count attempted vs non-null samples, and when the window had at
  // least one sample but zero positions, emit the documented no-data
  // diagnostic. An empty/inverted window attempts nothing and stays silent —
  // there was no scan to fail.
  let attemptedCount = 0;
  let propagatedCount = 0;
  // Threshold: ≥ 12 consecutive nulls (2 minutes at the default 10 s step) is
  // well past any legitimate epoch-edge gap and well below a whole empty orbit.
  const NULL_RUN_WARN_THRESHOLD = 12;
  // W59: maxElTime is written on every max-elevation update but never read —
  // GroundPass carries maxElevationDeg, not the time of culmination. Dropped;
  // the assignments at the two update sites go with it.

  for (let t = windowStart.getTime(); t <= windowEnd.getTime(); t += stepSeconds * 1000) {
    attemptedCount += 1;
    const date = new Date(t);
    const pos = prop.propagate(date);
    if (!pos) {
      nullRun += 1;
      continue;
    }
    propagatedCount += 1;
    if (nullRun >= NULL_RUN_WARN_THRESHOLD && !warnedForNullRun) {
      warnedForNullRun = true;
      console.warn(
        `[OrbitDeck] groundPassPlanner: ${nullRun} consecutive SGP4 propagations returned no position ` +
          `at ${station.id} (window start ${windowStart.toISOString()}, step ${stepSeconds}s) — ` +
          'the element set appears unable to propagate in this window; the pass list will be empty.',
      );
    }
    nullRun = 0;
    const { elevationDeg } = computeElevation(pos.latitudeDeg, pos.longitudeDeg, pos.altitudeKm, station.latitude, station.longitude, station.elevationM);
    const visible = elevationDeg > station.minElevationDeg;

    if (visible && !inPass) {
      inPass = true;
      passStart = date;
      maxEl = elevationDeg;
    } else if (visible && inPass) {
      if (elevationDeg > maxEl) {
        maxEl = elevationDeg;
      }
    } else if (!visible && inPass) {
      inPass = false;
      if (passStart) {
        passes.push({
          stationId: station.id,
          stationName: station.name,
          aos: passStart,
          los: date,
          maxElevationDeg: parseFloat(maxEl.toFixed(1)),
          durationSeconds: (date.getTime() - passStart.getTime()) / 1000,
          aosMissionSec: (passStart.getTime() - windowStart.getTime()) / 1000,
          losMissionSec: (date.getTime() - windowStart.getTime()) / 1000,
        });
      }
      passStart = null;
      maxEl = -90;
    }
  }
  // T2-4: the window-level verdict the streak check structurally could not
  // deliver. At least one sample was attempted and NONE produced a position —
  // that is "no data", not "no passes", and it must be said out loud. (A
  // trailing null run after successful samples is covered by the streak check
  // only if it breaks before window end; a window that STARTED healthy and
  // died mid-scan still produced data, so it is intentionally not re-labelled.)
  if (attemptedCount > 0 && propagatedCount === 0) {
    console.warn(
      `[OrbitDeck] groundPassPlanner: no data — 0 of ${attemptedCount} SGP4 propagations ` +
        `returned a position for ${station.id} across the window ` +
        `[${windowStart.toISOString()} .. ${windowEnd.toISOString()}] (step ${stepSeconds}s); ` +
        'the empty pass list means NO DATA for this window, not an absence of passes.',
    );
  }
  // Handle pass that extends beyond window
  if (inPass && passStart) {
    passes.push({
      stationId: station.id,
      stationName: station.name,
      aos: passStart,
      los: windowEnd,
      maxElevationDeg: parseFloat(maxEl.toFixed(1)),
      durationSeconds: (windowEnd.getTime() - passStart.getTime()) / 1000,
      aosMissionSec: (passStart.getTime() - windowStart.getTime()) / 1000,
      losMissionSec: (windowEnd.getTime() - windowStart.getTime()) / 1000,
    });
  }
  return passes;
}

/**
 * For campaign YAML: compute passes for all stations over campaign duration (12h).
 * Returns next 3 passes per station.
 */
export function planCampaignPasses(
  tleLine1: string,
  tleLine2: string,
  stations: GroundStation[],
  campaignStart: Date,
  durationHours = 12,
): Record<string, GroundPass[]> {
  const end = new Date(campaignStart.getTime() + durationHours * 3600 * 1000);
  const result: Record<string, GroundPass[]> = {};
  for (const gs of stations) {
    result[gs.id] = predictPasses(tleLine1, tleLine2, gs, campaignStart, end).slice(0, 3);
  }
  return result;
}
