/**
 * W68 — `data/pslv-c59.json`: in-scope structural audit.
 *
 * The shipped campaign JSON is consumed by components/campaign/CampaignRunner.tsx
 * (the 12-h→120-s compressed rehearsal). AAR-baseline parity against
 * `DEFAULT_AAR_BASELINE` is already pinned in geoDataIntegrity.test.ts and
 * YAML↔JSON field parity in tests/unit/campaignYamlParity.test.ts, but nothing
 * in scope checked the JSON's OWN referential integrity:
 *   - a scenario `pass.station` that names a station outside data/groundStations.ts
 *     (the registry every MCC surface renders from) would render a pass no map
 *     can draw;
 *   - an `inject.fault` outside @shared/faultNames SUPPORTED_FAULT_TYPES would
 *     inject a fault the twin has no physics branch for (healthPenaltyForFault → 0,
 *     the FEAT-1 "silent fake" class the instructor deck was pruned of);
 *   - a pass with LOS before AOS, or a max_elevation_deg outside [0, 90], is a
 *     pass model that cannot exist.
 *
 * Every assertion is on EXECUTED values from the parsed JSON — no source scan.
 * Compiles under BOTH web tsconfigs: only vitest, the JSON, and the @shared
 * alias (confirmed working in src/ tests, e.g. twinStore.boot.test.ts).
 */
import { describe, expect, it } from 'vitest';
import campaignJson from './pslv-c59.json';
import { SUPPORTED_FAULT_TYPES } from '@shared/faultNames';
import { GROUND_STATIONS } from './groundStations';

type AnyJson = null | boolean | number | string | AnyJson[] | { [key: string]: AnyJson };
const c = campaignJson as unknown as {
  campaign_id: string;
  title: string;
  spacecraft: string;
  ground_stations: string[];
  scenarios: AnyJson[];
};

/** 'T+HH:MM' or 'T+HH:MM:SS' → seconds since T+0 (the only two shapes the JSON uses). */
function tPlusSeconds(stamp: string): number {
  const m = /^T\+(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(stamp);
  if (!m) throw new Error(`unparseable campaign stamp: ${stamp}`);
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] ?? '0');
}

const STATION_IDS = new Set(GROUND_STATIONS.map((s) => s.id));
const FAULTS = new Set<string>(SUPPORTED_FAULT_TYPES);

describe('pslv-c59.json — referential integrity', () => {
  it('every declared ground station is a real entry in the ground-station registry', () => {
    expect(c.ground_stations.length).toBeGreaterThan(0);
    for (const id of c.ground_stations) {
      expect(STATION_IDS.has(id), `campaign ground station "${id}" is not in data/groundStations.ts`).toBe(true);
    }
  });

  for (const s of c.scenarios) {
    const sc = s as {
      at: string;
      scenario_id: string;
      title: string;
      inject: { fault: string; intensity: number; onset_s: number };
      pass: { station: string; aos: string; los: string; max_elevation_deg: number };
      fdir_phase: string;
      time_limit_s: number;
      success_criteria: string[];
    };

    it(`${sc.scenario_id}: the injected fault is flight-qualified (twin has a branch for it)`, () => {
      expect(FAULTS.has(sc.inject.fault), `${sc.scenario_id} injects "${sc.inject.fault}" which is not in SUPPORTED_FAULT_TYPES`).toBe(true);
      // Intensity is a finite positive scalar — the recurrence drills deliberately
      // intensify (1.2 / 1.5) and relax (0.8 / 0.6) the base drill, so it is not
      // necessarily an integer.
      expect(Number.isFinite(sc.inject.intensity) && sc.inject.intensity > 0, `${sc.scenario_id} intensity = ${sc.inject.intensity}`).toBe(true);
      expect(Number.isInteger(sc.inject.onset_s) && sc.inject.onset_s >= 0, `${sc.scenario_id} onset_s = ${sc.inject.onset_s}`).toBe(true);
    });

    it(`${sc.scenario_id}: the pass is a real station, AOS before LOS, elevation in [0, 90]`, () => {
      expect(STATION_IDS.has(sc.pass.station), `${sc.scenario_id} pass station "${sc.pass.station}" is not in the registry`).toBe(true);
      const aos = tPlusSeconds(sc.pass.aos);
      const los = tPlusSeconds(sc.pass.los);
      expect(los, `${sc.scenario_id} LOS ${sc.pass.los} must be after AOS ${sc.pass.aos}`).toBeGreaterThan(aos);
      expect(
        Number.isFinite(sc.pass.max_elevation_deg) && sc.pass.max_elevation_deg >= 0 && sc.pass.max_elevation_deg <= 90,
        `${sc.scenario_id} max_elevation_deg = ${sc.pass.max_elevation_deg}`,
      ).toBe(true);
    });

    it(`${sc.scenario_id}: scenario starts at a parseable T+ stamp within the 12-hour window`, () => {
      // The campaign is a 12-hour LEOP rehearsal and its closeout scenario
      // legitimately sits EXACTLY at T+12:00, so the window is inclusive.
      expect(Number.isFinite(tPlusSeconds(sc.at)) && tPlusSeconds(sc.at) <= 12 * 3600).toBe(true);
      expect(Number.isInteger(sc.time_limit_s) && sc.time_limit_s > 0).toBe(true);
      expect(Array.isArray(sc.success_criteria) && sc.success_criteria.length > 0, `${sc.scenario_id} has no success criteria`).toBe(true);
    });
  }
});

describe('pslv-c59.json — campaign-level invariants', () => {
  it('scenario stamps are non-decreasing and every scenario starts at a unique time', () => {
    const stamps = c.scenarios.map((s) => tPlusSeconds((s as { at: string }).at));
    for (let i = 1; i < stamps.length; i++) {
      expect(stamps[i], `scenario ${i} is earlier in the day than scenario ${i - 1}`).toBeGreaterThanOrEqual(stamps[i - 1]);
    }
    // NOTE: `scenario_id` values deliberately REPEAT — the campaign is built
    // from recurrence drills (SCN-ADCS-01 re-injects at higher intensity at
    // T+05:00 and T+10:30, etc.), so id uniqueness is NOT an invariant. The
    // invariant is that no two scenarios start at the same moment.
    const ats = c.scenarios.map((s) => (s as { at: string }).at);
    expect(new Set(ats).size, `two scenarios start at the same stamp: ${ats.join(', ')}`).toBe(ats.length);
  });

  it('every pass station is one of the campaign-declared ground stations', () => {
    const declared = new Set(c.ground_stations);
    for (const s of c.scenarios) {
      const station = (s as { pass: { station: string } }).pass.station;
      expect(declared.has(station), `${(s as { scenario_id: string }).scenario_id} passes over undeclared station "${station}"`).toBe(true);
    }
  });
});
