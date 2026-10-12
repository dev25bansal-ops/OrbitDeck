/**
 * W59 — pure fleet selectors for ConstellationFleetView.
 *
 * WHY THIS IS A SEPARATE MODULE (W59, following the precedent set by
 * components/layout/modalFocusTrap.ts): these are React-free pure functions
 * whose edge cases — an EMPTY fleet, a filter that matches nothing, a
 * spacecraft with no twin — are exactly the cases the rendered view cannot
 * reach. With the shipped demo snapshot every filter matches at least one row,
 * so the empty-state branch is unreachable through the UI. Extracting the
 * predicates makes those branches testable directly and keeps the component
 * file to markup.
 *
 * `react/only-export-components` only permits component exports from a .tsx
 * module; exporting these from the component file would have tripped it on
 * every edit, which is the same fast-refresh problem modalFocusTrap.ts solved.
 */
import type { SpacecraftModel } from '../../types/satellite';
import { SPACECRAFT_MODELS } from '../../sim/spacecraftModels';

export type FleetStatus =
  | 'Nominal' | 'Anomaly Active' | 'In Pass' | 'Safe Mode' | 'Eclipse';

export type ConjunctionRisk = 'LOW' | 'MED' | 'HIGH';

export interface FleetSatellite {
  id: string;
  name: string;
  noradId: number;
  /** Undefined when the satellite has no twin in the registry — see below. */
  model?: SpacecraftModel;
  altitudeKm: number;
  lat: number;
  lng: number;
  healthPct: number;
  status: FleetStatus;
  activeAlarmCount: number;
  batterySocPct: number;
  solarWatts: number;
  nextPassGs: string;
  nextPassInMin: number;
  conjunctionRisk: ConjunctionRisk;
  missDistanceKm: number;
}

/** The three status filters, in display order. */
export const FLEET_FILTERS = ['ALL', 'NOMINAL', 'ALERT'] as const;
export type FleetFilter = (typeof FLEET_FILTERS)[number];

/**
 * W59/ISS-31: resolve a spacecraft twin by REGISTRY ID, never by array index.
 *
 * The rows used to bind `SPACECRAFT_MODELS[0..3]` positionally while the
 * registry order did not match the fleet order, so "Attach Console" on the
 * GalaxEye OptoSAR row handed the console `pixxel-firefly-02` — a
 * wrong-spacecraft attachment on an operator-facing console action.
 *
 * Returns undefined when there is no such twin; callers must render an
 * unavailable control rather than substitute a different spacecraft.
 */
export function resolveTwinModel(id: string): SpacecraftModel | undefined {
  return SPACECRAFT_MODELS.find((m) => m.id === id);
}

/**
 * Faulted = an active anomaly OR any unacked alarm. Shared by the row
 * highlight and the integrity card so the two can never disagree.
 */
export const isFaulted = (s: FleetSatellite): boolean =>
  s.status === 'Anomaly Active' || s.activeAlarmCount > 0;

/**
 * Mean bus health across the fleet, or null when the fleet is empty.
 *
 * W59: the empty case is a real division-by-zero guard. `sum / 0` is NaN, and
 * a NaN rendered into the operator-facing integrity index reads as a broken
 * console. Callers print an em-dash for null.
 */
export function fleetIntegrityPct(fleet: readonly FleetSatellite[]): number | null {
  if (fleet.length === 0) return null;
  const valid = fleet.filter((s) => typeof s.healthPct === 'number' && Number.isFinite(s.healthPct));
  if (valid.length === 0) return null;
  const sum = valid.reduce((acc, s) => acc + s.healthPct, 0);
  return sum / valid.length;
}

/** Ground passes currently in progress (AOS). */
export const activePasses = (fleet: readonly FleetSatellite[]) =>
  fleet.filter((s) => s.nextPassInMin === 0);

/** Conjunction alerts worth an operator's attention — MED watch or HIGH risk. */
export const conjunctionAlerts = (fleet: readonly FleetSatellite[]) =>
  fleet.filter((s) => s.conjunctionRisk !== 'LOW');

/**
 * NOMINAL treats Eclipse as nominal (the spacecraft is healthy, merely
 * unilluminated); ALERT matches an active anomaly OR any live alarm.
 *
 * NOTE (W59): NOMINAL and ALERT are deliberately NOT a partition. A satellite
 * can report `status: 'Nominal'` while `activeAlarmCount > 0`, and it then
 * appears under BOTH filters — which is correct, since they answer different
 * questions ("is the bus nominal?" vs "is anything alarmed?"). Pinned by
 * fleetSelectors.test.ts so a future tidy-up does not silently drop a
 * spacecraft from the operator's alert view.
 */
export const matchesFilter = (s: FleetSatellite, filter: FleetFilter): boolean => {
  if (filter === 'NOMINAL') return s.status === 'Nominal' || s.status === 'Eclipse';
  if (filter === 'ALERT') return s.status === 'Anomaly Active' || s.activeAlarmCount > 0;
  return true;
};

/** Apply a filter, returning the rows to render. */
export const filterFleet = (
  fleet: readonly FleetSatellite[],
  filter: FleetFilter,
): FleetSatellite[] => fleet.filter((s) => matchesFilter(s, filter));