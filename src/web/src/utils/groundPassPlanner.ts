/**
 * 4.6 GroundPassPlanner (advanced §5) — computes AOS/LOS/maxElevation/duration via SGP4
 * Used by Campaign Orchestrator for pslv-c59.yaml pass scheduling.
 */

import { OrbitPropagator } from '../sim/orbitPropagator';

export interface GroundStation {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  elevationM: number;
  minElevationDeg: number;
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
 * Reuses same math as physicsEngine.ts:710 computeLookAngles.
 */
function computeElevation(
  satLatDeg: number,
  satLngDeg: number,
  satAltKm: number,
  gsLatDeg: number,
  gsLngDeg: number,
  gsElevM: number,
): { elevationDeg: number; slantKm: number } {
  const R = 6378.137;
  const toRad = Math.PI / 180;
  const satLat = satLatDeg * toRad;
  const gsLat = gsLatDeg * toRad;
  const dLng = (satLngDeg - gsLngDeg) * toRad;
  const cosCentral = Math.sin(gsLat) * Math.sin(satLat) + Math.cos(gsLat) * Math.cos(satLat) * Math.cos(dLng);
  const central = Math.acos(Math.max(-1, Math.min(1, cosCentral)));
  const satR = R + satAltKm;
  const gsR = R + gsElevM / 1000;
  const slant = Math.sqrt(satR * satR + gsR * gsR - 2 * satR * gsR * Math.cos(central));
  const sinEl = (satR * Math.cos(central) - gsR) / Math.max(1e-6, slant);
  const elevDeg = Math.asin(Math.max(-1, Math.min(1, sinEl))) * 180 / Math.PI;
  return { elevationDeg: elevDeg, slantKm: slant };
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
  const prop = new OrbitPropagator(tleLine1, tleLine2);
  const passes: GroundPass[] = [];
  let inPass = false;
  let passStart: Date | null = null;
  let maxEl = -90;
  let maxElTime: Date | null = null;

  for (let t = windowStart.getTime(); t <= windowEnd.getTime(); t += stepSeconds * 1000) {
    const date = new Date(t);
    const pos = prop.propagate(date);
    if (!pos) continue;
    const { elevationDeg } = computeElevation(pos.latitudeDeg, pos.longitudeDeg, pos.altitudeKm, station.latitude, station.longitude, station.elevationM);
    const visible = elevationDeg > station.minElevationDeg;

    if (visible && !inPass) {
      inPass = true;
      passStart = date;
      maxEl = elevationDeg;
      maxElTime = date;
    } else if (visible && inPass) {
      if (elevationDeg > maxEl) {
        maxEl = elevationDeg;
        maxElTime = date;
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
