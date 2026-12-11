/**
 * 4.6 Campaign Orchestrator — chains YAML campaigns across orbital days with automated AAR
 * Loads campaigns/pslv-c59.yaml (10 scenarios T+00:00 → T+12:00) and drives twin via timed injects.
 * Produces AARRecord.seniorBaselineComparison (types/satellite.ts, AARRecord) per scenario.
 */

import { parse as parseYamlPackage } from 'yaml'; // WEB-B13: real dependency, was only reachable via undefined globalThis.jsyaml
import { FDIRScenario, AARRecord, InjectParams } from '../types/satellite';
import { SCENARIO_LIBRARY } from './scenarioLibrary';
// A11 MINOR-8: the AAR score formula now lives in ONE pure scorer (scoring.ts).
import { computeFdirScore } from './scoring';
import { normalizeFaultType } from '@shared/faultNames';
// W59-CAMP-1: fdir_phase is bounded by the scenario DSL's own phase vocabulary rather than a
// second list here, so the campaign cannot accept a phase name the scenario schema rejects.
import { SCHEMA_PHASES } from '@shared/scenarioSchema';
import { faultSelectionProblem, normalizeInjectParams } from './faultRouting';
// Evidence pack step 2: stamp the active profile's identity into campaign AARs.
// `getActiveProfile` is null under the bundled catalog/default profile, so the
// stamp omits itself there. Imported lazily-safe: channelResolver is a pure
// module (no store/React), so this adds no cycle to the orchestrator.
import { getActiveProfile } from '../data/channelResolver';
import { sha256HexOfSource } from '../services/scenarioSourceHash';
// Evidence pack step 3: the mission-journal snapshot sliced per scenario into
// each campaign AAR (services/journalSnapshot.ts).
import { snapshotMissionJournal } from '../services/journalSnapshot';
import type { MissionEvent } from '../sim/branchSimulator';

/**
 * ENH-03: the orchestrator only ever INJECTS faults into the twin — it never
 * reads state (state-derived metrics come in via completeCurrentScenario).
 * The constructor therefore accepts the structural fault-injection surface,
 * which both the real SatelliteDigitalTwin and the ENH-03 worker-transport
 * proxy (twinStore.twin) satisfy. Keeps working unchanged in unit tests.
 */
export interface TwinFaultInjector {
  injectFault(fault: string, intensity: number, params?: InjectParams): void;
  clearAllFaults(): void;
  /**
   * Evidence pack step 3 (OPTIONAL provider pattern): the console's
   * mission-event journal, oldest-first. When present, each scenario's AAR
   * carries the slice of events since the previous scenario's baseline
   * (`journalBaselineSeq`); when absent (a bare injector — most test
   * doubles), no snapshot is stamped and records are unchanged.
   */
  getMissionEventJournal?: () => readonly MissionEvent[];
  /**
   * Journal-snapshot residuals F1 (OPTIONAL): the journal restricted to the
   * CURRENT mode epoch (twinStore tags every event with the epoch it was
   * journaled under; mode transitions bump it). When present, the campaign
   * slice is taken from THIS view conjoined with the seq baseline — so a
   * room-epoch event journaled while hosting/following can never slice
   * into a later solo campaign AAR once the gate lifts (the seq baseline
   * alone cannot exclude it: the room event's seq is above the baseline,
   * and the gate does not advance the baseline while in a room). Absent ⇒
   * legacy full-journal slice (bare test doubles stay green).
   */
  getMissionEventsForCurrentEpoch?: () => readonly MissionEvent[];
  /**
   * a1925c02 #1 (OPTIONAL): true while THIS console hosts a room. While
   * hosting/following, `buildAAR` stamps NO journal slice (`[]`) — the
   * campaign producer gets the same gate the console producer has
   * (twinStore.ts), so `[Room]` actor labels never reach a signed
   * standalone AAR. Absent ⇒ treated as not hosting (bare doubles).
   */
  isHosting?: () => boolean;
  /** a1925c02 #1 (OPTIONAL): true while THIS console follows a room host. */
  isFollowing?: () => boolean;
  /**
   * a1925c02 #3 (OPTIONAL): the journal's generation counter — bumped by the
   * store on every journal reset. When present, the slice compares it
   * against the baseline's generation: a mismatch (reset + regrow) slices the
   * WHOLE journal instead of silently truncating on a stale `seq > baseline`.
   * Absent ⇒ the legacy seq-tail guard applies.
   */
  getMissionEventJournalGeneration?: () => number;
}

export interface CampaignScenario {
  at: string; // "T+00:00"
  /**
   * K2-10: optional at runtime BY DESIGN — D-25 validation deliberately does not require
   * it (see CAMPAIGN_SCENARIO_REQUIRED) and runScenario() handles a missing/empty id via
   * the FEAT-8 path. It was declared required here, so writes like the AAR's scenarioId
   * carried `undefined` through a type that claimed `string`. Mirrors
   * components/mcc/timelineMath.ts, which already models it as optional.
   */
  scenario_id?: string; // SCN-ADCS-01
  title: string;
  inject: { fault: string; intensity: number; onset_s: number; parameters?: Record<string, unknown> };
  pass?: { station: string; aos: string; los: string; max_elevation_deg: number };
  fdir_phase: string;
  time_limit_s: number;
  success_criteria?: string[];
  aar_briefing?: boolean;
}

export interface Campaign {
  campaign_id: string;
  title: string;
  description: string;
  spacecraft: string;
  ground_stations: string[];
  aar_baseline: { expert_time_seconds: number; average_operator_time_seconds: number; basis?: string };
  scenarios: CampaignScenario[];
}

/**
 * W59 (ISS-14): narrow the campaign's free-text `aar_baseline.basis` to the literal
 * union `AARRecord.seniorBaselineComparison.basis` accepts.
 *
 * `basis` is OPTIONAL on the campaign document and typed `string` there, because a
 * campaign is authored data — an unrecognised value is a document problem, not a
 * crash. The AAR record's field is a closed union, so the two cannot be reconciled by
 * the type system alone; this is the boundary.
 *
 * It returns `undefined` for anything it does not recognise, INCLUDING a missing
 * value. That is the honest direction to fail: an unrecognised basis drops the
 * qualifier and the renderer falls back to "basis not stated" — it never silently
 * promotes an unknown basis to a measurement. Adding a new basis to the union means
 * teaching THIS function about it, so a new claim cannot appear in the UI without
 * someone deciding what it is called.
 */
function campaignBaselineBasis(basis: string | undefined): 'planning_estimate' | undefined {
  return basis === 'planning_estimate' ? 'planning_estimate' : undefined;
}

// W24 FEAT-8: scenarios that could not be resolved are reported here instead of being
// silently remapped onto the first library scenario.
export interface CampaignSkippedScenario {
  scenarioId: string | null; // null when the id was missing entirely (library[0] fallback kept)
  title: string;
  reason: string;
}

export interface CampaignProgress {
  campaign: Campaign;
  currentIndex: number;
  currentScenario: CampaignScenario | null;
  startedAt: number;
  scenarioStartAt: number | null;
  completed: { scenario: CampaignScenario; aar: AARRecord }[];
  skipped: CampaignSkippedScenario[];
  isRunning: boolean;
}

// ── W24 FEAT-6: real FDIR run metrics ─────────────────────────────────────────
export interface CampaignStepCompletion {
  id: string;
  ok: boolean;
  seconds?: number; // seconds into the run when the step completed
}

export interface ScenarioCompletionData {
  elapsedSeconds?: number;
  stepCompletions?: CampaignStepCompletion[];
  rejectedCommands?: number;
  alarmsRaised?: number;
}

export interface CampaignFDIRTiming {
  elapsedSeconds: number;
  stepCompletions: CampaignStepCompletion[];
  rejectedCommands: number;
}

/**
 * W24 FEAT-6: module-level handoff carrying REAL FDIR run metrics from FDIRChecklistPanel
 * (which already measures elapsed time, per-step completion times and rejected uplinks) to
 * CampaignRunner, which passes them into CampaignOrchestrator.completeCurrentScenario.
 * Implemented as a bridge instead of new props because the panel and the campaign modal sit
 * on disjoint prop trees (App → WorkspaceGrid vs ModalLayer) and useSatelliteState is owned
 * by another agent. The buffer holds only the most recent completion and is consumed
 * (cleared) on read so one run's timings cannot be attributed to two scenarios.
 */
let latestCampaignFDIRTiming: CampaignFDIRTiming | null = null;

export function reportCampaignFDIRTiming(timing: CampaignFDIRTiming): void {
  latestCampaignFDIRTiming = timing;
}

export function takeCampaignFDIRTiming(): CampaignFDIRTiming | null {
  const timing = latestCampaignFDIRTiming;
  latestCampaignFDIRTiming = null;
  return timing;
}

/**
 * REVIEW-3 fix (campaign timing bridge leak): the buffer above persisted across campaigns,
 * so a timing completed under campaign A could be consumed by the first completion of
 * campaign B and attributed to the wrong scenario's AAR. loadCampaign()/start() now call
 * this to drop any stale handoff when a campaign is (re)loaded or begins.
 */
export function clearCampaignFDIRTiming(): void {
  latestCampaignFDIRTiming = null;
}

/**
 * D-25: the campaign DSL is now validated at load time. `T+HH:MM` is the only accepted
 * mission offset; anything else returns null (never 0) so a malformed `at` can no longer be
 * silently scheduled at T+0.
 */
function parseAtToSeconds(at: unknown): number | null {
  // "T+00:00" or "T+12:00" → seconds
  if (typeof at !== 'string') return null;
  const m = at.match(CAMPAIGN_AT_PATTERN);
  if (!m) return null;
  const seconds = parseInt(m[1], 10) * 3600 + parseInt(m[2], 10) * 60;
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

/**
 * W59-CAMP-1: mission clock → seconds for a ground-station contact stamp, which may carry
 * seconds ("T+00:02:30"). Mirrors components/mcc/timelineMath.ts's parseCampaignAt, which is
 * the consumer that draws these stamps onto the timeline: it accepts (0, 60) minutes and
 * seconds, so a stamp this function called valid but that function rendered as 0 — or one
 * this function rejected while the canonical campaign ships it — would be a disagreement
 * between the two readers of the same field. Returns null for anything unparseable, never 0,
 * matching parseAtToSeconds.
 */
function parsePassAtToSeconds(at: unknown): number | null {
  if (typeof at !== 'string') return null;
  const m = at.match(CAMPAIGN_PASS_AT_PATTERN);
  if (!m) return null;
  const hours = parseInt(m[1], 10);
  const minutes = parseInt(m[2], 10);
  const seconds = m[3] === undefined ? 0 : parseInt(m[3], 10);
  // 60 is EXCLUDED at both levels, so "T+01:60" cannot become an hour past its own boundary.
  if (!Number.isFinite(hours) || !Number.isFinite(minutes) || !Number.isFinite(seconds)) return null;
  if (minutes >= SECONDS_PER_MINUTE || seconds >= SECONDS_PER_MINUTE) return null;
  const total = hours * 3600 + minutes * SECONDS_PER_MINUTE + seconds;
  return total >= 0 ? total : null;
}

// ── D-25: campaign DSL runtime validation ────────────────────────────────────
// Hand-rolled required/type/finite subset in the same style as
// scenarios/loader.ts::validateScenarioAgainstSchema — zod is not a src/web dependency.

/** Top-level keys every campaign document must declare. */
const CAMPAIGN_REQUIRED = [
  'campaign_id',
  'title',
  'description',
  'spacecraft',
  'ground_stations',
  'aar_baseline',
  'scenarios',
] as const;

/**
 * `scenario_id` is deliberately absent: runScenario() already handles a missing id through
 * the FEAT-8 skip path (library[0] fallback, recorded in progress.skipped), so requiring it
 * here would turn a reported skip into a dropped scenario.
 */
const CAMPAIGN_SCENARIO_REQUIRED = ['at', 'title', 'inject', 'fdir_phase', 'time_limit_s'] as const;
const CAMPAIGN_INJECT_REQUIRED = ['fault', 'intensity', 'onset_s'] as const;
const CAMPAIGN_BASELINE_REQUIRED = ['expert_time_seconds', 'average_operator_time_seconds'] as const;
const CAMPAIGN_PASS_REQUIRED = ['station', 'aos', 'los', 'max_elevation_deg'] as const;

/** Mission clock offset: "T+HH:MM" (hours 1-4 digits, minutes exactly two). */
const CAMPAIGN_AT_PATTERN = /^T\+(\d{1,4}):(\d{2})$/;

/**
 * MISSION-PRECISION offset: "T+HH:MM" or "T+HH:MM:SS". A `pass.aos`/`pass.los` is a
 * ground-station contact, so it has to say WHEN inside the minute the station is acquired —
 * "T+00:02" cannot say, and src/campaigns/pslv-c59.yaml ships every pass with seconds
 * ("T+00:02:30"). The consumer already reads it this way: components/mcc/timelineMath.ts's
 * parseCampaignAt uses exactly this pattern.
 *
 * W59-CAMP-1: the per-scenario `at` deliberately keeps CAMPAIGN_AT_PATTERN (D-25's own
 * `T+HH:MM` contract, which the shipped campaign and every existing test depend on), while
 * the pass stamps use this wider one. Reusing the narrow pattern for the pass stamps is the
 * bug this closes: it accepted only a subset of the stamps the canonical campaign file
 * actually ships, and reported each one as "must be a T+HH:MM mission offset" — advice that
 * was wrong, since "T+00:02:30" is precisely the correct form.
 */
const CAMPAIGN_PASS_AT_PATTERN = /^T\+(\d{1,4}):(\d{2})(?::(\d{2}))?$/;

const SECONDS_PER_MINUTE = 60;

/**
 * A ground station's elevation as seen from the spacecraft. Zero means the station is on the
 * horizon (the instant of first contact) and 90 means it is directly overhead — so the open
 * interval is (0, 90). src/campaigns/pslv-c59.yaml's ten passes span 36.9-71.4 degrees, well
 * inside it.
 */
const MAX_PASS_ELEVATION_DEG = 90;

/** Routes an error line back to the scenario entry that produced it. */
const CAMPAIGN_ENTRY_ERROR_PATTERN = /^\/scenarios\/(\d+)(?:\/|:)/;

/**
 * K2-10: prefix for the AAR scenarioId sentinel written when a campaign entry legitimately
 * omitted `scenario_id` (D-25 does not require it). Chosen against the consumers of
 * AARRecord.scenarioId:
 *  - server POST /api/aar requires z.string().min(1).max(128) — null/undefined would 400,
 *    so the write must stay a non-empty string (src/server/src/server.ts AarRecordSchema);
 *  - shared/aarCanonicalization.ts embeds scenarioId in the signed certificate hash — a
 *    defined string keeps the key present instead of JSON.stringify silently dropping it;
 *  - AfterActionReviewModal matches /^SCN-([A-Z]+)/ and === 'SCN-ADCS-01', and every real
 *    library id is 'SCN-*' — this prefix can never collide with or be mistaken for one.
 * The `at` suffix is a validated "T+HH:MM" and D-25 enforces strictly-increasing `at`, so
 * each unresolved entry of a loaded campaign gets a distinct sentinel.
 */
const UNRESOLVED_AAR_SCENARIO_ID_PREFIX = 'UNRESOLVED:';

/** Sentinel `AARRecord.scenarioId` for a campaign entry that carried no scenario id. */
function unresolvedAarScenarioId(at: string): string {
  return `${UNRESOLVED_AAR_SCENARIO_ID_PREFIX}${at}`;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim() !== '';
}

/**
 * Mission clock → wall-clock scale for the campaign scheduler.
 *
 * A 12 h campaign is compressed to ~120 s of demo runtime (1 h → 10 s); setting
 * VITE_CAMPAIGN_REALTIME=true runs it at 1:1.
 *
 * W59: this was inlined as the same ternary in scheduleNext AND beginScenario. Two copies
 * meant the scenario advance and the fault inject could be compressed by DIFFERENT factors,
 * which shifts every inject relative to the scenario it belongs to — and inject timing is
 * precisely what the FDIR exercise measures. One reader, one factor.
 */
function campaignTimeCompression(): number {
  const env = (import.meta as unknown as { env?: Record<string, string> }).env;
  return env?.VITE_CAMPAIGN_REALTIME === 'true' ? 1 : 0.0027; // 12h -> 120s
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * W59 (ISS-21): accept a caller-supplied metric only when it is a REAL finite number,
 * otherwise substitute `fallback` and say so on stderr.
 *
 * Why a substitution and not a rejection: completeCurrentScenario is the product's
 * "operator clicked Complete" path. Refusing the whole AAR because one optional metric
 * arrived non-finite would discard a run the operator actually performed; silently
 * writing the bad value through would put NaN into a signed certificate. So the value is
 * neutralised, the record keeps its existing `isSynthetic` provenance claim, and the
 * substitution is loud — this repo's rule is "surfaced, never silent".
 *
 * `where`/`at` name the source so the log points at a specific scenario in a 10-entry
 * campaign rather than at "some campaign metric".
 */
function finiteOrFallback(
  value: number | undefined,
  fallback: number,
  where: string,
  at: string,
): number {
  if (value === undefined || Number.isFinite(value)) return value ?? fallback;
  console.error(
    `[Campaign] ${at}: non-finite ${where} (${String(value)}) is not a usable metric — ` +
      `substituting ${fallback}; the run's other metrics are unaffected`,
  );
  return fallback;
}

/**
 * W59: the first step-completion `seconds` that is a real number, or null when there is
 * none. Checklist order is preserved (FDIRChecklistPanel completes steps in order), so the
 * first finite entry is the earliest measurement that can be trusted.
 */
function firstFiniteStepSeconds(completions?: CampaignStepCompletion[]): number | null {
  for (const completion of completions ?? []) {
    if (isFiniteNumber(completion.seconds)) return completion.seconds;
  }
  return null;
}

/**
 * W59: sum the resolved scenario's step budgets, ignoring non-finite entries.
 *
 * A non-finite `timeLimitSeconds` is dropped rather than zeroed: treating "no usable
 * budget" as "zero budget" would WIDEN the operator's allowance the wrong way for a
 * failed step and NARROW it for a passing one, and either way it silently changes the
 * Recovered/Mission-Impaired verdict. Dropping the unusable entry leaves the remaining
 * budgets intact, which is the honest partial answer. Returns Infinity only when every
 * declared budget is non-finite — the caller treats that as "no step budget" and falls
 * back to the campaign's own limit.
 */
function sumFiniteStepBudgets(steps: FDIRScenario['steps']): number {
  let total = 0;
  for (const step of steps) {
    if (isFiniteNumber(step.timeLimitSeconds)) total += step.timeLimitSeconds;
    else {
      console.warn(
        `[Campaign] scenario step '${step.id}' carries a non-finite timeLimitSeconds ` +
          `(${String(step.timeLimitSeconds)}) — excluded from the AAR step budget`,
      );
    }
  }
  return Number.isFinite(total) ? total + 30 : Number.POSITIVE_INFINITY;
}

function typeOfValue(v: unknown): string {
  return v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v;
}

/** One `<path>: <message>` line per violation; an empty array means the document is valid. */
function checkRequiredStrings(
  obj: Record<string, unknown>,
  keys: readonly string[],
  path: string,
  errors: string[],
): void {
  for (const key of keys) {
    if (obj[key] === undefined) errors.push(`${path}/${key}: required field missing`);
  }
}

function checkNumber(
  value: unknown,
  path: string,
  errors: string[],
  { positive }: { positive: boolean },
): void {
  if (value === undefined) return;
  if (!isFiniteNumber(value)) {
    errors.push(`${path}: must be a finite number, got ${typeOfValue(value)}`);
    return;
  }
  if (positive ? value <= 0 : value < 0) {
    errors.push(`${path}: must be ${positive ? 'a positive' : 'a non-negative'} number, got ${value}`);
  }
}

/**
 * W59-CAMP-1: the ground_stations ids this campaign declares, or null when the list is
 * malformed (the document-level check reports that, and a station cross-check against a
 * broken list would invent errors that are really about the list).
 */
function declaredStationIds(raw: Record<string, unknown>): ReadonlySet<string> | null {
  const stations = raw['ground_stations'];
  if (!Array.isArray(stations)) return null;
  const ids = new Set<string>();
  for (const station of stations) {
    if (!isNonEmptyString(station)) return null;
    ids.add(station);
  }
  return ids;
}

function validateCampaignScenarioEntry(
  rawScenario: unknown,
  index: number,
  errors: string[],
  stationIds: ReadonlySet<string> | null,
): void {
  const path = `/scenarios/${index}`;
  if (!isPlainObject(rawScenario)) {
    errors.push(`${path}: campaign scenario must be a mapping, got ${typeOfValue(rawScenario)}`);
    return;
  }
  checkRequiredStrings(rawScenario, CAMPAIGN_SCENARIO_REQUIRED, path, errors);

  if (rawScenario['at'] !== undefined && parseAtToSeconds(rawScenario['at']) === null) {
    errors.push(
      `${path}/at: "${String(rawScenario['at'])}" must be a "T+HH:MM" mission offset — a finite, non-negative time (refusing to schedule it at T+0)`,
    );
  }
  if (rawScenario['title'] !== undefined && !isNonEmptyString(rawScenario['title'])) {
    errors.push(`${path}/title: must be a non-empty string`);
  }
  if (rawScenario['scenario_id'] !== undefined && typeof rawScenario['scenario_id'] !== 'string') {
    errors.push(`${path}/scenario_id: must be a string, got ${typeOfValue(rawScenario['scenario_id'])}`);
  }
  if (rawScenario['fdir_phase'] !== undefined && !isNonEmptyString(rawScenario['fdir_phase'])) {
    errors.push(`${path}/fdir_phase: must be a non-empty string`);
  } else if (rawScenario['fdir_phase'] !== undefined) {
    // W59-CAMP-1: fdir_phase is REQUIRED (CAMPAIGN_SCENARIO_REQUIRED) but was only ever
    // checked for being a non-empty string, so "nonexistent-phase-xyz" compiled clean. It is
    // the phase the campaign claims the operator is in, and the phases it can legitimately
    // claim are the four the scenario DSL itself defines (SCHEMA_PHASES in
    // shared/scenarioSchema.ts) — src/scenarios/library/04_PROP-VALVE-004.yaml ships detect /
    // recover / verify, and psLV-c59.yaml ships all four. This is a vocabulary bound, NOT a
    // library cross-check: whether the phase matches the particular resolved scenario is a
    // modelling question the validator deliberately does not make, so an entry is never
    // rejected for disagreeing with a checklist it may not resolve.
    if (!SCHEMA_PHASES.includes(rawScenario['fdir_phase'] as never)) {
      errors.push(
        `${path}/fdir_phase: "${String(rawScenario['fdir_phase'])}" not in ${SCHEMA_PHASES.join('|')}`,
      );
    }
  }
  checkNumber(rawScenario['time_limit_s'], `${path}/time_limit_s`, errors, { positive: true });

  const inject = rawScenario['inject'];
  if (inject !== undefined) {
    if (!isPlainObject(inject)) {
      errors.push(`${path}/inject: must be a mapping`);
    } else {
      checkRequiredStrings(inject, CAMPAIGN_INJECT_REQUIRED, `${path}/inject`, errors);
      if (inject['fault'] !== undefined && !isNonEmptyString(inject['fault'])) {
        errors.push(`${path}/inject/fault: must be a non-empty string`);
      } else if (inject['fault'] !== undefined && normalizeFaultType(inject['fault']) === null) {
        errors.push(`${path}/inject/fault: "${String(inject['fault'])}" is not a supported fault`);
      }
      if (inject['parameters'] !== undefined && !isPlainObject(inject['parameters'])) {
        errors.push(`${path}/inject/parameters: must be a mapping`);
      }
      checkNumber(inject['intensity'], `${path}/inject/intensity`, errors, { positive: false });
      checkNumber(inject['onset_s'], `${path}/inject/onset_s`, errors, { positive: false });
    }
  }

  const pass = rawScenario['pass'];
  if (pass !== undefined) {
    if (!isPlainObject(pass)) {
      errors.push(`${path}/pass: must be a mapping`);
    } else {
      checkRequiredStrings(pass, CAMPAIGN_PASS_REQUIRED, `${path}/pass`, errors);
      if (pass['station'] !== undefined && !isNonEmptyString(pass['station'])) {
        errors.push(`${path}/pass/station: must be a non-empty string`);
      }
      // W59-CAMP-1: a pass names a station this campaign declared. Nothing checked it, so
      // `pass.station: "SVALBARD-77"` validated clean and the station id went straight onto
      // the MCC timeline's GS lane (components/mcc/timelineMath.ts, `label: p.station`), where
      // it renders as a real contact bar against a station this mission never listed.
      if (stationIds && isNonEmptyString(pass['station']) && !stationIds.has(pass['station'])) {
        errors.push(
          `${path}/pass/station: "${pass['station']}" is not one of this campaign's ground_stations ` +
            `(${Array.from(stationIds).join(', ')})`,
        );
      }
      // W59-CAMP-1: AOS/LOS are both mission stamps and both D-25-REQUIRED once a pass exists,
      // but neither was checked for being a stamp at all, and their ORDER was never read. An
      // aos after its los is not a contact, it is a bar drawn backwards: timelineMath already
      // defends itself by dropping the end (`endS: losS >= aosS ? losS : null`) and leaving an
      // open-ended bar, so the defect is silent — an open-ended pass on the timeline is a real
      // shape, not a visibly broken one.
      const aosS = parsePassAtToSeconds(pass['aos']);
      const losS = parsePassAtToSeconds(pass['los']);
      for (const [key, seconds] of [
        ['aos', aosS],
        ['los', losS],
      ] as const) {
        if (pass[key] !== undefined && seconds === null) {
          errors.push(
            `${path}/pass/${key}: "${String(pass[key])}" must be a "T+HH:MM" or "T+HH:MM:SS" mission offset`,
          );
        }
      }
      if (aosS !== null && losS !== null && losS < aosS) {
        errors.push(`${path}/pass: los ("${String(pass['los'])}") must not precede aos ("${String(pass['aos'])}")`);
      }
      if (pass['max_elevation_deg'] !== undefined) {
        checkNumber(pass['max_elevation_deg'], `${path}/pass/max_elevation_deg`, errors, {
          positive: false,
        });
        // W59-CAMP-1: the negative half was already covered by checkNumber; this is the upper
        // half. An elevation past the zenith is not a bad station, it is a number the MCC
        // timeline prints verbatim ("maxEl 181°") and the ground-pass planner cannot resolve.
        const elevation = pass['max_elevation_deg'];
        if (
          typeof elevation === 'number' &&
          Number.isFinite(elevation) &&
          elevation > MAX_PASS_ELEVATION_DEG
        ) {
          errors.push(
            `${path}/pass/max_elevation_deg: must not exceed ${MAX_PASS_ELEVATION_DEG} degrees (the zenith), got ${elevation}`,
          );
        }
      }
    }
  }

  if (rawScenario['success_criteria'] !== undefined) {
    const criteria = rawScenario['success_criteria'];
    if (!Array.isArray(criteria)) {
      errors.push(`${path}/success_criteria: must be an array of strings`);
    } else {
      criteria.forEach((c, i) => {
        if (!isNonEmptyString(c)) errors.push(`${path}/success_criteria/${i}: must be a non-empty string`);
      });
    }
  }
  if (rawScenario['aar_briefing'] !== undefined && typeof rawScenario['aar_briefing'] !== 'boolean') {
    errors.push(`${path}/aar_briefing: must be a boolean`);
  }
}

/**
 * D-25: runtime validation for the campaign DSL (previously `parseCampaign`/`loadCampaign`
 * bare-cast any shape into `Campaign`). Mirrors the scenario-pack loader: path-qualified
 * errors, no schema library, and a malformed `at` is an ERROR rather than a silent 0.
 */
export function validateCampaignAgainstSchema(raw: unknown): string[] {
  const errors: string[] = [];
  if (!isPlainObject(raw)) {
    return ['/: campaign document must be a mapping'];
  }
  checkRequiredStrings(raw, CAMPAIGN_REQUIRED, '', errors);
  if (errors.length) return errors; // required keys first — the entry checks assume they exist

  for (const key of ['campaign_id', 'title', 'spacecraft'] as const) {
    if (!isNonEmptyString(raw[key])) errors.push(`/${key}: must be a non-empty string`);
  }
  if (typeof raw['description'] !== 'string') {
    errors.push(`/description: must be a string, got ${typeOfValue(raw['description'])}`);
  }

  const stations = raw['ground_stations'];
  if (!Array.isArray(stations)) {
    errors.push(`/ground_stations: must be an array of station ids`);
  } else {
    stations.forEach((s, i) => {
      if (!isNonEmptyString(s)) errors.push(`/ground_stations/${i}: must be a non-empty string`);
    });
  }

  const baseline = raw['aar_baseline'];
  if (!isPlainObject(baseline)) {
    errors.push(`/aar_baseline: must be a mapping`);
  } else {
    checkRequiredStrings(baseline, CAMPAIGN_BASELINE_REQUIRED, '/aar_baseline', errors);
    for (const key of CAMPAIGN_BASELINE_REQUIRED) {
      checkNumber(baseline[key], `/aar_baseline/${key}`, errors, { positive: true });
    }
  }

  const scenarios = raw['scenarios'];
  if (!Array.isArray(scenarios)) {
    errors.push(`/scenarios: must be an array of campaign scenarios`);
  } else {
    // An empty scenario list stays VALID: the orchestrator completes it immediately, and a
    // zero-inject rehearsal campaign is a legitimate document.
    let previousAtSeconds: number | null = null;
    const stationIds = declaredStationIds(raw);
    scenarios.forEach((entry, i) => {
      const errorCountBefore = errors.length;
      validateCampaignScenarioEntry(entry, i, errors, stationIds);
      if (errors.length > errorCountBefore) return;
      if (!isPlainObject(entry)) return;
      const atSeconds = parseAtToSeconds(entry['at']);
      if (atSeconds === null) return;
      if (previousAtSeconds !== null && atSeconds <= previousAtSeconds) {
        errors.push(`/scenarios/${i}/at: must be chronologically after the previous scenario`);
        return;
      }
      previousAtSeconds = atSeconds;
    });
  }
  return errors;
}

/** A campaign scenario entry the validator refused to load. */
export interface CampaignRejectedEntry {
  index: number;
  at: string | null;
  scenarioId: string | null;
  title: string;
  errors: string[];
}

export interface CampaignDiagnostic {
  source: string;
  errors: string[];
}

/**
 * W59: ring capacity for the campaign diagnostics list, matching loader.ts's
 * LOADER_DIAGNOSTICS_CAP. The array is module-level, so it outlives every campaign; a
 * host that re-parses a broken campaign on each catalog refresh (the mirror of the
 * scenarioPackService path that capped loaderDiagnostics) grew it without bound. The
 * console.error in inspectCampaign is NOT a substitute: nothing drains that either, and
 * this array is the one a diagnostics panel or a test reads.
 */
export const CAMPAIGN_DIAGNOSTICS_CAP = 200;

/**
 * Diagnostics for every campaign that failed D-25 validation — same "surfaced, never
 * silent" contract as loader.ts::loaderDiagnostics.
 */
export const campaignDiagnostics: CampaignDiagnostic[] = [];

/** Bounded append (drop-oldest) — the only writer of campaignDiagnostics. */
function recordCampaignDiagnostics(source: string, errors: string[]): void {
  if (!errors.length) return;
  campaignDiagnostics.push({ source, errors });
  if (campaignDiagnostics.length > CAMPAIGN_DIAGNOSTICS_CAP) {
    campaignDiagnostics.splice(0, campaignDiagnostics.length - CAMPAIGN_DIAGNOSTICS_CAP);
  }
}

/** Outcome of loadCampaign(): ok=false means nothing was loaded. */
export interface CampaignLoadResult {
  ok: boolean;
  campaign: Campaign | null;
  /** Document-level errors: the campaign itself was unusable. */
  errors: string[];
  /** Entry-level errors: these scenarios were dropped, the rest still runs. */
  rejected: CampaignRejectedEntry[];
}

interface CampaignInspection {
  documentErrors: string[];
  rejected: CampaignRejectedEntry[];
  /** Entries that passed validation, in document order (null when the document is unusable). */
  validScenarios: CampaignScenario[] | null;
  totalCount: number;
}

/** Split validation errors into document-level vs per-entry, and keep the valid entries. */
function inspectCampaign(raw: unknown, source: string): CampaignInspection {
  const errors = validateCampaignAgainstSchema(raw);
  if (errors.some((e) => !CAMPAIGN_ENTRY_ERROR_PATTERN.test(e))) {
    const documentErrors = errors.filter((e) => !CAMPAIGN_ENTRY_ERROR_PATTERN.test(e));
    for (const line of documentErrors) console.error(`[Campaign] D-25 invalid document (${source}) ${line}`);
    return { documentErrors, rejected: [], validScenarios: null, totalCount: 0 };
  }
  if (!errors.length) {
    const scenarios = (raw as Campaign).scenarios;
    return { documentErrors: [], rejected: [], validScenarios: scenarios, totalCount: scenarios.length };
  }

  const rawScenarios = (raw as { scenarios: unknown[] }).scenarios;
  const byIndex = new Map<number, string[]>();
  for (const line of errors) {
    const m = CAMPAIGN_ENTRY_ERROR_PATTERN.exec(line);
    if (!m) continue;
    const index = Number(m[1]);
    const bucket = byIndex.get(index);
    if (bucket) bucket.push(line);
    else byIndex.set(index, [line]);
  }
  const rejected: CampaignRejectedEntry[] = [];
  const validScenarios: CampaignScenario[] = [];
  rawScenarios.forEach((entry, index) => {
    const entryErrors = byIndex.get(index);
    if (!entryErrors) {
      validScenarios.push(entry as CampaignScenario);
      return;
    }
    const record = isPlainObject(entry) ? entry : {};
    rejected.push({
      index,
      at: typeof record['at'] === 'string' ? (record['at'] as string) : null,
      scenarioId: typeof record['scenario_id'] === 'string' && record['scenario_id'] ? (record['scenario_id'] as string) : null,
      title: isNonEmptyString(record['title']) ? record['title'] : `scenarios[${index}]`,
      errors: entryErrors,
    });
  });
  for (const entry of rejected) {
    for (const line of entry.errors) console.error(`[Campaign] D-25 rejected scenario (${source}) ${line}`);
  }
  return { documentErrors: [], rejected, validScenarios, totalCount: rawScenarios.length };
}

export class CampaignOrchestrator {
  private twin: TwinFaultInjector;
  private scenarioLibrary: FDIRScenario[];
  private campaign: Campaign | null = null;
  private progress: CampaignProgress | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  // W24 FEAT-7: fault injections run on their own setTimeout — without a handle, pause()
  // could not cancel them and the fault fired while the campaign was paused.
  private injectTimer: ReturnType<typeof setTimeout> | null = null;
  // W24 WEB-B12: absolute wake times for the pending timers, kept so pause()/resume() can
  // re-arm only the REMAINING delay instead of replaying the full inter-scenario gap.
  private scenarioDueAt: number | null = null;
  private scheduledScenarioIndex: number | null = null;
  private injectDueAt: number | null = null;
  private pendingInjectScenario: CampaignScenario | null = null;
  private pausedAt: number | null = null;
  private started = false;
  private finished = false;
  /**
   * Evidence pack step 3: the journal `seq` baseline for the NEXT scenario's
   * snapshot slice. `null` until the first slice is taken (the first scenario
   * of a campaign snapshots the whole journal). Advanced inside `buildAAR`
   * to the slice's tail seq — and only there: a scenario that never completes
   * must not consume its events into an AAR that was never built.
   */
  private journalBaselineSeq: number | null = null;
  /**
   * a1925c02 #3: the journal generation the baseline above was taken under.
   * `null` alongside a null baseline; reset with it (loadCampaign) and
   * re-pinned on every slice. A generation mismatch at slice time means the
   * journal was reset (and may have regrown past the baseline seq) — the
   * whole new journal is sliced rather than a stale subset.
   */
  private journalBaselineGeneration: number | null = null;
  private onScenarioStart?: (sc: CampaignScenario, fdir: FDIRScenario) => void;
  private onCampaignComplete?: (progress: CampaignProgress) => void;
  private onAAR?: (aar: AARRecord) => void;

  constructor(twin: TwinFaultInjector, scenarioLibrary: FDIRScenario[] = SCENARIO_LIBRARY) {
    this.twin = twin;
    // W24 FEAT-8: injectable library so tests (and embedders) can supply the exact scenario set.
    this.scenarioLibrary = scenarioLibrary;
  }

  loadCampaign(campaign: Campaign): CampaignLoadResult {
    // REVIEW-4 fix: a previous campaign may still have a pending scenario-advance timer
    // and/or fault-inject timer. Clear both (plus the wake state reset below) so loading
    // a new campaign cannot fire the old campaign's timers against the new run.
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.injectTimer) clearTimeout(this.injectTimer);
    this.injectTimer = null;
    this.started = false;
    this.finished = false;
    // REVIEW-3 fix: drop any FDIR timing bridged by a previous campaign so the new run
    // cannot consume a stale handoff from the other bridge side (FDIRChecklistPanel).
    clearCampaignFDIRTiming();
    this.scenarioDueAt = null;
    this.scheduledScenarioIndex = null;
    this.injectDueAt = null;
    this.pendingInjectScenario = null;
    this.pausedAt = null;
    // a1925c02 #4: a new campaign starts a new journal baseline epoch. Without
    // this reset the previous campaign's tail seq would slice-filter the new
    // campaign's first AAR (dropping its early events) — or, on a fresh
    // campaign after a reset, whole-journal-slice a stale numbering. Nulling
    // the baseline (and its generation) makes the first slice the whole
    // journal, matching the "first scenario" contract.
    //
    // Journal-snapshot residuals F3 (supersedes the #6 pin's accepted
    // whole-journal first slice): that pin's justification — "the store
    // clears the journal on scenario selection" — was unwired, because
    // CampaignRunner never selects a scenario before loadCampaign, so a
    // prior solo run's events stamped into campaign scenario 1. Instead of
    // making the runner reset operator console state on modal mount
    // (outside campaign scope), seed the baseline HERE from the tail of the
    // CURRENT-EPOCH journal when the injector exposes it (the production
    // twinStore proxy does): the first slice is then `seq > seededTail`
    // over the current epoch only, and pre-campaign events never stamp.
    // A bare injector without the epoch provider keeps the legacy null
    // baseline (whole full journal on the first completion).
    this.journalBaselineSeq = null;
    this.journalBaselineGeneration = null;
    // Journal-snapshot residuals F3 (getter hardening): BOTH property reads
    // live INSIDE the try — a throwing getter (disposed-store proxy) must
    // degrade to the legacy null baseline just like a throwing provider CALL.
    try {
      const epochProvider = this.twin.getMissionEventsForCurrentEpoch;
      const journalProvider = this.twin.getMissionEventJournal;
      if (journalProvider && epochProvider) {
        const epochJournal = epochProvider.call(this.twin);
        if (epochJournal.length > 0) {
          this.journalBaselineSeq = epochJournal[epochJournal.length - 1]!.seq;
          const generationProvider = this.twin.getMissionEventJournalGeneration;
          this.journalBaselineGeneration = generationProvider
            ? generationProvider.call(this.twin)
            : null;
        }
      }
    } catch {
      // A throwing epoch provider must not block campaign load; the
      // null baseline keeps the legacy whole-journal first slice.
      this.journalBaselineSeq = null;
      this.journalBaselineGeneration = null;
    }

    // D-25: the campaign DSL is validated before anything is installed. A document that does
    // not describe a campaign at all leaves the orchestrator empty (start() keeps throwing
    // 'No campaign loaded'); invalid scenario ENTRIES are dropped the way invalid scenario
    // packs are excluded from the library — reported, never silently scheduled at T+0.
    const inspection = inspectCampaign(campaign, String(campaign?.campaign_id ?? '<unknown>'));
    if (inspection.documentErrors.length) {
      recordCampaignDiagnostics('loadCampaign', inspection.documentErrors);
      this.campaign = null;
      this.progress = null;
      console.error(
        `[Campaign] Rejected invalid campaign (${inspection.documentErrors.length} schema error(s)) — nothing loaded`,
      );
      return { ok: false, campaign: null, errors: inspection.documentErrors, rejected: [] };
    }

    const rejected = inspection.rejected;
    recordCampaignDiagnostics(
      'loadCampaign',
      rejected.flatMap((r) => r.errors),
    );
    const validScenarios = inspection.validScenarios ?? [];
    const normalizedScenarios = validScenarios.map((scenario) => {
      const normalizedFault = normalizeFaultType(scenario.inject.fault);
      return normalizedFault && normalizedFault !== scenario.inject.fault
        ? { ...scenario, inject: { ...scenario.inject, fault: normalizedFault } }
        : scenario;
    });
    const scenariosChanged = normalizedScenarios.some((scenario, index) => scenario !== validScenarios[index]);
    const loaded: Campaign =
      rejected.length === 0 && !scenariosChanged
        ? campaign
        : { ...campaign, scenarios: normalizedScenarios };

    this.campaign = loaded;
    this.progress = {
      campaign: loaded,
      currentIndex: -1,
      currentScenario: null,
      startedAt: Date.now(),
      scenarioStartAt: null,
      completed: [],
      skipped: [], // W24 FEAT-8
      isRunning: false,
    };
    for (const entry of rejected) {
      this.progress.skipped.push({
        scenarioId: entry.scenarioId,
        title: entry.title,
        reason: `campaign validation rejected this entry (D-25): ${entry.errors.join('; ')}`,
      });
    }
    console.log(
      `[Campaign] Loaded ${loaded.campaign_id}: ${loaded.scenarios.length} scenarios, ${loaded.title}` +
        (rejected.length ? ` — ${rejected.length} rejected by validation (D-25)` : ''),
    );
    return { ok: true, campaign: loaded, errors: [], rejected };
  }

  /**
   * Load YAML text (from /campaigns/pslv-c59.yaml fetch) and parse.
   * WEB-B13 fix: this previously only worked through `globalThis.jsyaml`, which is never
   * defined, so every real YAML payload threw. JSON is still tried first (the build-time
   * campaigns/pslv-c59.json fallback keeps working), then the `yaml` package (a real
   * dependency, already used by ScenarioAuthoringModal) parses the document.
   *
   * D-25: the parse result is validated instead of bare-cast. Entries that fail validation
   * are dropped (and reported through `campaignDiagnostics` + console.error) so a malformed
   * `at` can never reach the scheduler; a document-level failure is reported here and then
   * refused by loadCampaign(), which is the single gate that installs a campaign.
   */
  static parseYaml(yamlText: string): Campaign {
    const trimmed = yamlText.trim();
    let raw: unknown;
    if (trimmed.startsWith('{')) {
      try {
        raw = JSON.parse(trimmed);
      } catch (jsonError) {
        // AUDIT P2: the JSON→YAML fallback used to be silent, so a payload
        // that LOOKED like JSON but only parsed as YAML (a hand-edited
        // campaign file with a trailing comma, say) was accepted without any
        // signal that the JSON reader rejected it — and if the YAML reader
        // then produced a subtly different document (anchors, duplicate keys
        // resolved last-wins), nothing on the path said so. Surface the
        // fallback; the parse itself still proceeds exactly as before.
        console.warn(
          `[Campaign] parseYaml: payload is JSON-shaped but JSON.parse failed (${jsonError instanceof Error ? jsonError.message : String(jsonError)}) — falling back to the YAML parser`,
        );
        raw = parseYamlPackage(trimmed); // malformed JSON may still be valid YAML
      }
    } else {
      raw = parseYamlPackage(trimmed);
    }

    const campaign = raw as Campaign;
    const inspection = inspectCampaign(raw, 'parseYaml');
    const entryErrors = inspection.rejected.flatMap((r) => r.errors);
    recordCampaignDiagnostics('parseYaml', entryErrors.length ? entryErrors : inspection.documentErrors);
    if (inspection.documentErrors.length || !inspection.rejected.length) return campaign;
    return { ...campaign, scenarios: inspection.validScenarios ?? [] };
  }

  on(event: 'scenarioStart', cb: (sc: CampaignScenario, fdir: FDIRScenario) => void): void;
  on(event: 'campaignComplete', cb: (p: CampaignProgress) => void): void;
  on(event: 'aar', cb: (aar: AARRecord) => void): void;
  on(event: string, cb: unknown) {
    if (event === 'scenarioStart') this.onScenarioStart = cb as typeof this.onScenarioStart;
    else if (event === 'campaignComplete') this.onCampaignComplete = cb as typeof this.onCampaignComplete;
    else if (event === 'aar') this.onAAR = cb as typeof this.onAAR;
  }

  start() {
    if (!this.campaign || !this.progress) throw new Error('No campaign loaded');
    // W24 WEB-B12: idempotence guard — a double start() must not stack a second timer chain,
    // and a start after terminal completion must not resurrect a finished campaign.
    if (this.started || this.progress.isRunning) return;
    // REVIEW-3 fix (belt): also clear at run start in case a timing was bridged between
    // loadCampaign() and start().
    clearCampaignFDIRTiming();
    this.started = true;
    this.finished = false;
    // BUG-06: a pause() issued before start() froze pausedAt with no timer state to
    // protect; leaving it set makes a later resume() replay delay that elapsed before
    // the campaign even began (resume() measures remaining against that stale stamp).
    this.pausedAt = null;
    this.progress.isRunning = true;
    this.progress.startedAt = Date.now();
    this.scheduleNext(0);
    console.log('[Campaign] Started');
  }

  private scheduleNext(index: number) {
    if (!this.campaign || !this.progress) return;
    if (index >= this.campaign.scenarios.length) {
      this.finishCampaign();
      return;
    }
    const sc = this.campaign.scenarios[index];
    // D-25: loadCampaign() rejects a malformed `at` before anything is scheduled, so reaching
    // this guard means the campaign bypassed validation (a raw `progress.campaign` write).
    // Skip the entry with a recorded reason instead of the old silent `0` → T+0 inject.
    //
    // W59: the offset is resolved ONCE, for the entry AND its predecessor, and a single
    // `skipUnschedulable` helper performs the skip. This used to be two near-identical
    // 10-line blocks with the same reason string; the second one re-tested `atSeconds === null`
    // (already known non-null at that point) to cover only `prevSeconds`. Two copies of a
    // skip means two places for the `progress.skipped` shape and the console line to drift.
    const atSeconds = parseAtToSeconds(sc.at);
    const prevSeconds = index === 0 ? 0 : parseAtToSeconds(this.campaign.scenarios[index - 1].at);
    if (atSeconds === null || prevSeconds === null) {
      this.skipUnschedulable(sc, index, prevSeconds);
      return;
    }
    const delayMs = (atSeconds - prevSeconds) * 1000;
    const compressedDelay = Math.max(3000, delayMs * campaignTimeCompression());

    // BUG-06: scheduleNext is reachable while the campaign is PAUSED —
    // completeCurrentScenario() can be called during a pause (its UI button is not
    // disabled on pause), and it advances via scheduleNext. Arming a live timer here
    // would let the next scenario runScenario/beginScenario (and its fault inject)
    // fire mid-pause. When paused we instead record the due time — shifted so that NO
    // delay elapses during the pause — and let resume() arm the timer.
    if (this.pausedAt !== null) {
      this.scenarioDueAt = this.pausedAt + compressedDelay;
      this.scheduledScenarioIndex = index;
      this.timer = null;
      return;
    }
    // W24 WEB-B12: record the absolute wake time + index so pause()/resume() can re-arm
    // only the remaining delay.
    this.scenarioDueAt = Date.now() + compressedDelay;
    this.scheduledScenarioIndex = index;
    this.timer = setTimeout(() => {
      this.timer = null;
      // W24 WEB-B12: the wake time is consumed — pause() must not try to re-arm it.
      this.scenarioDueAt = null;
      this.scheduledScenarioIndex = null;
      this.runScenario(this.campaign!.scenarios[index], index);
    }, compressedDelay);
  }

  /**
   * W59: terminal state for a campaign whose last index has been scheduled past. Extracted
   * from scheduleNext so the "what marks a campaign finished" contract lives in one place:
   * `finished` is what makes resume() a no-op after completion (W24 WEB-B12), and the wake
   * pair must be cleared or a later pause/resume finds a dueAt in the past.
   */
  private finishCampaign(): void {
    if (!this.progress) return;
    this.progress.isRunning = false;
    this.finished = true; // W24 WEB-B12: marks resume() as a no-op after completion
    this.scenarioDueAt = null;
    this.scheduledScenarioIndex = null;
    this.onCampaignComplete?.(this.progress);
    console.log('[Campaign] Complete — AAR briefing ready');
  }

  /**
   * W59: the ONE way an entry is dropped for an unusable mission offset. `prevSeconds` is
   * passed in because a malformed PREVIOUS entry is as fatal to this one as a malformed
   * current one, and the two used to be two copies of this block with the same message.
   * Recorded in progress.skipped (never silent) and hands over to the next index so the
   * timer chain survives.
   */
  private skipUnschedulable(sc: CampaignScenario, index: number, prevSeconds: number | null): void {
    if (!this.progress) return;
    const which = prevSeconds === null && parseAtToSeconds(sc.at) !== null ? 'the preceding entry' : 'this entry';
    const reason =
      `invalid 'at' offset: this scenario declares "${String(sc.at)}" and the preceding entry ` +
      `resolves to ${prevSeconds === null ? 'no offset' : `${prevSeconds} s`} (D-25) — ` +
      `not scheduled, because the gap to ${which} cannot be computed`;
    console.error(`[Campaign] ${reason} — skipping '${sc.title}'`);
    this.progress.skipped.push({
      scenarioId: sc.scenario_id || null,
      title: sc.title,
      reason,
    });
    this.scheduleNext(index + 1);
  }

  private runScenario(sc: CampaignScenario, index: number) {
    if (!this.campaign || !this.progress) return;
    this.progress.currentIndex = index;
    this.progress.currentScenario = sc;
    this.progress.scenarioStartAt = Date.now();

    // W24 FEAT-8: resolve the FDIR checklist by id. Unknown ids are SKIPPED (warned and
    // recorded in progress.skipped) instead of being silently remapped to SCENARIO_LIBRARY[0]
    // (ADCS-RW-001) — a campaign mid-run must not crash, and the AAR must not credit the
    // wrong scenario. The library[0] fallback is kept ONLY for a missing/empty scenario_id,
    // and that fallback is recorded in the result too.
    if (!sc.scenario_id) {
      // K2-08: the library is injectable and may be EMPTY — `scenarioLibrary[0]` is then
      // undefined, which beginScenario would hand to onScenarioStart inside a setTimeout
      // callback (a subscriber dereferencing the checklist throws there, invisibly to
      // callers, and the campaign timer chain dies mid-run). An unresolvable step in this
      // file is handled exactly one way (see the unknown-id branch below and the D-25
      // invalid-'at' branches in scheduleNext): warn, record the skip, clear the active
      // scenario stamps, and schedule the next index.
      const fallback = this.scenarioLibrary[0];
      if (!fallback) {
        const reason = 'scenario_id missing and the scenario library is empty — no fallback scenario available (K2-08)';
        console.warn(`[Campaign] ${reason} — skipping '${sc.title}'`);
        this.progress.skipped.push({ scenarioId: null, title: sc.title, reason });
        this.progress.currentScenario = null;
        this.progress.scenarioStartAt = null;
        this.scheduleNext(index + 1);
        return;
      }
      this.progress.skipped.push({
        scenarioId: null,
        title: sc.title,
        reason: 'scenario_id missing — defaulted to first library scenario (FEAT-8)',
      });
      this.beginScenario(sc, fallback);
      return;
    }
    const fdir = this.scenarioLibrary.find((s) => s.id === sc.scenario_id);
    if (!fdir) {
      console.warn(`[Campaign] Scenario id '${sc.scenario_id}' not in library — skipping '${sc.title}' (FEAT-8)`);
      this.progress.skipped.push({
        scenarioId: sc.scenario_id,
        title: sc.title,
        reason: 'scenario_id not found in library — skipped (FEAT-8)',
      });
      this.progress.currentScenario = null;
      this.progress.scenarioStartAt = null;
      this.scheduleNext(index + 1);
      return;
    }
    this.beginScenario(sc, fdir);
  }

  private beginScenario(sc: CampaignScenario, fdir: FDIRScenario) {
    this.twin.clearAllFaults();
    // Schedule fault injection after onset_s (also compressed).
    // W24 FEAT-7: keep the handle + wake time so pause() cancels the injection and
    // resume() re-arms only the remaining delay.
    const compress = campaignTimeCompression();
    // BUG-06 residual: a re-begin must never orphan a live inject handle. Pre-fix this
    // assignment overwrote injectTimer without clearing it, so any path reaching
    // beginScenario with an inject already pending (e.g. the resume-path duplicate
    // restart) left TWO live firePendingInject timers — the orphan fired at the earlier
    // of the two due times, landing the inject before its recomputed onset.
    if (this.injectTimer) clearTimeout(this.injectTimer);
    this.pendingInjectScenario = sc;
    this.injectDueAt = Date.now() + sc.inject.onset_s * 1000 * compress;
    this.injectTimer = setTimeout(() => this.firePendingInject(), this.injectDueAt - Date.now());
    this.onScenarioStart?.(sc, fdir);
  }

  private firePendingInject() {
    this.injectTimer = null;
    const sc = this.pendingInjectScenario;
    this.pendingInjectScenario = null;
    this.injectDueAt = null;
    if (!sc) return;
    // G2 D1-enforcement: twinStore.injectFault now refuses a profile-excluded
    // fault (warning toast + void early return), so an unconditional call here
    // followed by the success log below would claim an injection that never
    // happened. Consult the same gate BEFORE injecting: on a problem, log the
    // refusal (naming the fault and why) and do NOT claim "Injected". The
    // scenario itself still runs and completes exactly as before — this is log
    // truthfulness only; scoring/completion are untouched.
    const problem = faultSelectionProblem(sc.inject.fault);
    if (problem) {
      console.warn(
        `[Campaign] Refused to inject ${sc.inject.fault} @ ${sc.at} — ${sc.title}: ${problem.message}`,
      );
      return;
    }
    const params = normalizeInjectParams(sc.inject.parameters);
    if (Object.keys(params).length > 0) {
      this.twin.injectFault(sc.inject.fault, sc.inject.intensity, params);
    } else {
      this.twin.injectFault(sc.inject.fault, sc.inject.intensity);
    }
    console.log(`[Campaign] Injected ${sc.inject.fault} @ ${sc.at} — ${sc.title}`);
  }

  /**
   * Call when operator completes current scenario (via FDIRChecklistPanel onComplete).
   * Computes AAR with seniorBaselineComparison and advances.
   *
   * W24 FEAT-6: when the caller supplies real FDIR run data (elapsed time, per-step
   * completions, rejected uplinks, alarms) the AAR is derived from it; the synthetic
   * constants are only used when NO real data was provided.
   */
  completeCurrentScenario(opts: ScenarioCompletionData & { hesitationCount?: number; mistakes?: string[] } = {}): AARRecord | null {
    if (!this.campaign || !this.progress || !this.progress.currentScenario || this.progress.scenarioStartAt === null) return null;
    const sc = this.progress.currentScenario;
    const durationSeconds = (Date.now() - this.progress.scenarioStartAt) / 1000;
    // W59: `baseline` moved into buildAAR with the rest of the record construction — it is
    // read in exactly one place now, so there is no second handle on campaign state here.

    // W59 (ISS-21): coerce the caller-supplied run metrics ONCE, here, at the boundary.
    // Every downstream consumer is arithmetic (`elapsed * 0.3`, `rejected * 4`,
    // `100 - penalty`), and arithmetic on a non-finite input does not error — it
    // produces a number that is merely wrong. Observed before this guard:
    //   completeCurrentScenario({ elapsedSeconds: NaN, alarmsRaised: NaN })
    //     -> reactionTimeSeconds  NaN
    //     -> subsystemIntegrityPcts  { adcs: NaN, eps: NaN, thermal: NaN, comms: NaN }
    // NaN is the one value that survives every downstream comparison (including the
    // `durationSeconds <= effectiveTimeLimitS` verdict, which a NaN duration makes
    // silently false) and then renders as "NaN" in the AAR panel. It is also a
    // coordinate in the certificate hash, and buildCertificateHashInput THROWS on a
    // non-finite field by deliberate fail-closed design
    // (src/shared/aarCanonicalization.ts) — so one bad metric made the whole
    // after-action record un-signable. Before the fix, integrity was NaN on EVERY
    // subsystem while `status` could still read 'Recovered': the record simultaneously
    // claimed a healthy recovery and carried no health numbers at all.
    //
    // The direction of the fix is "measure, degrade, say so" — never "throw": the
    // operator pressed a button mid-run and the run's AAR must still be produced. A
    // non-finite caller value falls back to the SAME neutral default the no-real-data
    // branch uses for that field, the record's `isSynthetic` claim is already carried
    // on it, and the substitution is reported on stderr rather than swallowed.
    const caller = {
      elapsedSeconds: finiteOrFallback(opts.elapsedSeconds, durationSeconds, 'elapsedSeconds', sc.at),
      rejectedCommands: finiteOrFallback(opts.rejectedCommands, 0, 'rejectedCommands', sc.at),
      alarmsRaised: finiteOrFallback(opts.alarmsRaised, 0, 'alarmsRaised', sc.at),
      hesitationCount: finiteOrFallback(opts.hesitationCount, 0, 'hesitationCount', sc.at),
    };

    const stepCompletions = opts.stepCompletions;
    const hasRealData =
      Boolean(stepCompletions?.length) ||
      opts.elapsedSeconds !== undefined ||
      opts.rejectedCommands !== undefined ||
      opts.alarmsRaised !== undefined;

    const aar = this.buildAAR(sc, durationSeconds, { caller, stepCompletions, hasRealData }, opts.mistakes ?? []);
    this.progress.completed.push({ scenario: sc, aar });
    this.onAAR?.(aar);
    // BUG-06: the completed scenario's pending fault inject must not survive into the
    // next scenario's window. completeCurrentScenario is callable while the campaign is
    // PAUSED (the UI's "Complete Current" button stays enabled on pause); without this
    // reset, a later resume() would fire the completed scenario's inject into whichever
    // scenario is running by then — a reordering of the campaign timeline. Clearing both
    // the timer and the slot state here makes the inject's lifecycle end with its scenario.
    if (this.injectTimer) {
      clearTimeout(this.injectTimer);
      this.injectTimer = null;
    }
    this.pendingInjectScenario = null;
    this.injectDueAt = null;
    // Advance
    this.scheduleNext(this.progress.currentIndex + 1);
    return aar;
  }

/**
   * W59: build the AAR record for a completed run. Split out of completeCurrentScenario,
   * which was ~150 lines carrying four concerns (input coercion, metric derivation, the
   * verdict budget, and the record literal); the coercion now happens once at the
   * completeCurrentScenario boundary and the rest is here, so the record's shape is
   * readable in one place.
   *
   * The `caller` metrics are ALREADY finite (see finiteOrFallback); `hasRealData` decides
   * whether the numbers are measured or the documented demo fallback.
   */
  private buildAAR(
    sc: CampaignScenario,
    durationSeconds: number,
    metrics: {
      caller: {
        elapsedSeconds: number;
        rejectedCommands: number;
        alarmsRaised: number;
        hesitationCount: number;
      };
      stepCompletions?: CampaignStepCompletion[];
      hasRealData: boolean;
    },
    mistakes: string[],
  ): AARRecord {
    const baseline = this.campaign!.aar_baseline;
    const { caller, stepCompletions, hasRealData } = metrics;

    let stepsCompleted: number;
    let totalSteps: number;
    let reactionTimeSeconds: number;
    let subsystemIntegrityPcts: AARRecord['subsystemIntegrityPcts'];

    if (hasRealData) {
      // W24 FEAT-6: derive every metric from the actual run.
      stepsCompleted = stepCompletions?.length ?? 0;
      totalSteps = this.resolveLibraryScenario(sc)?.steps.length ?? stepsCompleted;
      // Reaction time = real detect-phase duration, i.e. when the FIRST (detect) step completed.
      // W59: read the first FINITE `seconds` in checklist order rather than stepCompletions[0]
      // - a panel whose first step reported an unset clock would otherwise poison the reaction
      // time while the remaining steps were perfectly good measurements. Only LEADING
      // non-finite entries are skipped; stepsCompleted still counts every completion.
      reactionTimeSeconds = firstFiniteStepSeconds(stepCompletions) ?? caller.elapsedSeconds ?? durationSeconds * 0.3;
      // Deterministic integrity model: start at 100 and subtract a documented penalty per
      // rejected uplink (4 pts), missed step (6 pts) and raised alarm (2 pts), clamped to
      // [0, 100]. The value is uniform across subsystems - per-subsystem telemetry stays in
      // the twin (useSatelliteState) and is out of scope for the campaign AAR.
      const missedSteps = Math.max(0, totalSteps - stepsCompleted);
      const penalty = caller.rejectedCommands * 4 + missedSteps * 6 + caller.alarmsRaised * 2;
      // caller.* is already finite and missedSteps is a clamped integer, so penalty cannot be
      // non-finite here. The guard is the fail-closed backstop that stops a future edit from
      // putting an unvalidated number back into this expression: an integrity of NaN is
      // indistinguishable from "no integrity data" at every render site.
      const integrity = Number.isFinite(penalty)
        ? Math.max(0, Math.min(100, 100 - penalty))
        : 0;
      subsystemIntegrityPcts = { adcs: integrity, eps: integrity, thermal: integrity, comms: integrity };
    } else {
      // DEMO-ONLY FALLBACK (W24 FEAT-6): synthetic placeholder metrics for runs with no
      // interactive FDIR checklist data. These are NOT measured values - never present them
      // as real operator performance; they only keep demo campaigns rendering.
      stepsCompleted = 3;
      totalSteps = 3;
      reactionTimeSeconds = durationSeconds * 0.3;
      subsystemIntegrityPcts = { adcs: 96, eps: 94, thermal: 98, comms: 100 };
    }

    // A11 MINOR-7: the "Recovered" verdict must not contradict the checklist's own budget.
    // The campaign's time_limit_s is a shorthand (e.g. 30 s for SCN-PROP-04) while the
    // resolved library scenario's steps can declare a much larger total (45+60+40 = 145 s).
    // An operator who stays inside EVERY step's declared limit would still be marked
    // "Mission Impaired" by the campaign line alone. The effective limit is therefore
    // max(campaign time_limit_s, sum of resolved step time_limit_s + 30 s slack); when the
    // scenario id does not resolve, only the campaign limit applies.
    //
    // W59: `st.timeLimitSeconds ?? 0` only defends against undefined. The loader now rejects a
    // non-finite time_limit_s at compile time, but the library is INJECTABLE - an embedder (or
    // a hand-built FDIRScenario in a test) can supply NaN or Infinity - and a single NaN
    // poisons the whole reduce: stepBudgetS is NaN, Math.max(time_limit_s, NaN) is NaN, and
    // `durationSeconds <= NaN` is false, so EVERY completed scenario is stamped
    // 'Mission Impaired' with no stated reason.
    const resolvedScenario = this.resolveLibraryScenario(sc);
    const stepBudgetS = resolvedScenario ? sumFiniteStepBudgets(resolvedScenario.steps) : 0;
    const effectiveTimeLimitS = Number.isFinite(stepBudgetS)
      ? Math.max(sc.time_limit_s, stepBudgetS)
      : sc.time_limit_s;

    // W59: expert_time_seconds is campaign-authored data. It reaches the validator through
    // validateCampaignAgainstSchema when a campaign is loaded normally, but an embedder that
    // installs a campaign another way can carry NaN - and computeFdirScore would return NaN, a
    // score that compares false against every threshold and still renders. Guarded at the same
    // boundary as the caller metrics.
    const expertTimeSeconds = finiteOrFallback(
      baseline.expert_time_seconds,
      0,
      'expert_time_seconds',
      sc.at,
    );

    // Evidence pack step 3 (store-only, never hashed): this scenario's slice
    // of the console mission journal. The slice is every event with
    // `seq > journalBaselineSeq` (the whole journal on the first completion),
    // and the baseline advances to the slice's tail HERE — the single point
    // an AAR is built — so each event is evidence for exactly one scenario.
    //
    // a1925c02 #1: hosting/following gate (same as the console producer,
    // twinStore.ts). While this console hosts or follows a room, the slice is
    // `[]` and NO snapshot is stamped — a room FOLLOW and a campaign were
    // simultaneously possible, which stamped `[Room]` actor labels into a
    // signed standalone AAR. The room's server RoomJournal is authoritative
    // there. The baseline is NOT advanced while gated: those events belong to
    // the room's record, and advancing would silently drop them from a later
    // solo slice either way; leaving the baseline put keeps the gate's effect
    // purely "no stamp while in a room" with no side effects after exit.
    //
    // a1925c02 #3: generation guard. The seq-reset guard below only fires when
    // the tail seq is BELOW the baseline — a reset-and-regrow past the baseline
    // silently truncated the slice. When the injector exposes a journal
    // generation, a mismatch against the baseline's generation slices the
    // WHOLE journal instead. When no generation provider exists, the legacy
    // seq-tail guard is the only signal and is kept.
    //
    // Seq-reset guard (legacy/no-provider): if the journal's tail seq is BELOW
    // the baseline (the store cleared the journal and restarted its counter
    // mid-campaign, e.g. an operator spacecraft/scenario switch), the baseline
    // refers to a dead numbering; the slice is then the whole (new) journal
    // rather than an empty or stale-subset one. No provider (a bare injector)
    // => no slice, no snapshot, record unchanged.
    //
    // Journal-snapshot residuals F1: when the injector exposes the
    // current-epoch journal, the slice source is THAT view (conjoined with
    // the seq baseline below), never the full journal. The hosting/following
    // gate above only suppresses stamping WHILE in a room and deliberately
    // does not advance the baseline, so a room-epoch event (seq > baseline)
    // would otherwise slice into the first post-exit solo AAR. The epoch
    // view excludes it by construction. Origin note: `getMissionEventJournal`
    // remains required for the slice — an epoch provider without it has no
    // sequenced full journal to baseline against and must not stamp.
    let journalSlice = ((): readonly MissionEvent[] => {
      // Journal-snapshot residuals F1 (guard): a provider that throws AFTER
      // loadCampaign (store disposed mid-campaign) must degrade to the
      // legacy no-stamp slice [] — mirroring F3's guarded load path — never
      // wedging buildAAR before completeCurrentScenario records completion.
      try {
        const provider = this.twin.getMissionEventJournal;
        if (!provider) return [];
        if (this.twin.isHosting?.call(this.twin) || this.twin.isFollowing?.call(this.twin)) return [];
        const epochProvider = this.twin.getMissionEventsForCurrentEpoch;
        const journal = epochProvider ? epochProvider.call(this.twin) : provider.call(this.twin);
        if (journal.length === 0) return journal;
        const baselineSeq = this.journalBaselineSeq;
        if (baselineSeq === null) return journal;
        const generationProvider = this.twin.getMissionEventJournalGeneration;
        if (generationProvider) {
          const generation = generationProvider.call(this.twin);
          if (this.journalBaselineGeneration !== null && generation !== this.journalBaselineGeneration) {
            return journal;
          }
        }
        const tailSeq = journal[journal.length - 1]!.seq;
        if (tailSeq < baselineSeq) return journal;
        return journal.filter((event) => event.seq > baselineSeq);
      } catch (err) {
        // Slice/baseline-rows reviewer, defect 2: degradation to [] is
        // adjudicated correct, but the fully-silent catch was not — the
        // baseline stays put, so this scenario's events fall through and
        // stamp into the NEXT scenario's AAR with nothing saying why. Record
        // the dropped slice through the module diagnostics sink (same
        // "surfaced, never silent" contract as finiteOrFallback) instead of
        // swallowing it.
        const message = `journal slice read failed for scenario ${JSON.stringify(sc.scenario_id ?? sc.at)}: ${err instanceof Error ? err.message : String(err)} — no snapshot stamped for this scenario; the baseline was not advanced, so its events remain in the next slice`;
        recordCampaignDiagnostics('buildAAR', [message]);
        console.error(`[Campaign] ${message}`);
        return [];
      }
    })();
    if (journalSlice.length > 0) {
      // Slice/baseline-rows reviewer, defect 1: this advance read used to sit
      // OUTSIDE the slice IIFE's try/catch, so a generation provider healthy
      // inside the slice but throwing here propagated out of buildAAR and
      // wedged completeCurrentScenario before `completed.push` — the F1
      // wedge via a narrower trigger. Guard it the same way (degrade to [],
      // never throw). Reading the generation FIRST keeps the advance atomic:
      // on a throw neither baseline field moves (no seq advanced under a
      // stale generation), the slice is dropped, and the drop is diagnosed —
      // its events remain for the next scenario's slice, with the reason
      // recorded. Capturing the generation inside the IIFE instead was
      // traced and rejected: it eliminates the second read, but then a
      // provider that would throw on the advance read still advances the
      // baseline on its healthy in-slice read — changing the specified
      // no-advance-when-the-advance-read-fails semantics.
      try {
        const generationProvider = this.twin.getMissionEventJournalGeneration;
        const generation = generationProvider ? generationProvider.call(this.twin) : null;
        this.journalBaselineSeq = journalSlice[journalSlice.length - 1]!.seq;
        this.journalBaselineGeneration = generation;
      } catch (err) {
        const message = `journal generation read failed for scenario ${JSON.stringify(sc.scenario_id ?? sc.at)}: ${err instanceof Error ? err.message : String(err)} — slice dropped, baseline not advanced; its events remain in the next slice`;
        recordCampaignDiagnostics('buildAAR', [message]);
        console.error(`[Campaign] ${message}`);
        journalSlice = [];
      }
    }
    const journalSnapshot = snapshotMissionJournal(journalSlice);

    return {
      // K2-10: AARRecord.scenarioId is a non-null `string`, but this path is reachable from a
      // campaign entry whose scenario_id was missing or empty (FEAT-8 fallback run) - the
      // bare write used to put `undefined`/`''` into that field. `||` matches runScenario's
      // own `!sc.scenario_id` falsy check, so any entry that took the fallback records the
      // collision-safe UNRESOLVED sentinel here instead.
      scenarioId: sc.scenario_id || unresolvedAarScenarioId(sc.at),
      scenarioTitle: sc.title,
      // Evidence pack step 2 (store-only, never hashed): stamp the profile and
      // scenario-pack identity that produced this run. `resolvedScenario` is
      // already resolved above for the verdict budget — reuse it, never a
      // second lookup. `undefined` keeps the key out entirely: the bundled
      // default profile nulls `getActiveProfile()`, a bundled-library scenario
      // carries no packId/source, and an unresolved entry has neither, so a
      // default campaign record is byte-identical to a pre-step-2 one. No
      // `spacecraftModelId` here: this orchestrator never reads twin state
      // (see the TwinFaultInjector note at the top of this file).
      profileId: getActiveProfile()?.id,
      profileSchemaVersion: getActiveProfile()?.schemaVersion,
      scenarioPackId: resolvedScenario?.packId,
      scenarioSourceHash: resolvedScenario?.customYamlSource
        ? sha256HexOfSource(resolvedScenario.customYamlSource)
        : undefined,
      // Evidence pack step 3 (store-only, never hashed): this scenario's
      // mission-journal slice, computed above. `undefined` (no provider, or
      // an empty slice) keeps the key out entirely.
      journalSnapshot,
      // Evidence pack step 7: opt NEW records into the marker-gated extended
      // signing set (step-2 identity + step-4 timings + redacted journal).
      // Historical records never gain the marker, so their issued digests are
      // preserved forever — the marker is minted here, at completion, only.
      certificateHashV2: true,
      startTime: this.progress!.scenarioStartAt!,
      endTime: Date.now(),
      durationSeconds,
      status: durationSeconds <= effectiveTimeLimitS ? 'Recovered' : 'Mission Impaired',
      // A11 MINOR-8: 'campaign' scoring model (time vs expert baseline + 5 pts per
      // hesitation) - formula canonical in scenarios/scoring.ts.
      score: computeFdirScore('campaign', {
        elapsedSeconds: durationSeconds,
        expertSeconds: expertTimeSeconds,
        hesitationCount: caller.hesitationCount,
      }),
      reactionTimeSeconds,
      stepsCompleted,
      totalSteps,
      // Evidence pack step 4 (store-only, never hashed): the run's measured
      // per-step seconds with ids (`ok` stripped — the record's shape has no
      // such field), finite entries only, and the real rejected-command
      // count. Undefined on the synthetic demo-fallback branch, so the keys
      // stay out of those records entirely. `hesitationCount` below rides
      // ONLY an explicit caller count — NEVER the rejected count, which the
      // campaign score would otherwise subtract 5 pts per rejection for
      // (scoring.ts `computeFdirScore('campaign', …)`).
      stepCompletions: hasRealData
        ? stepCompletions
            ?.filter((c) => isFiniteNumber(c.seconds))
            .map((c) => ({ id: c.id, seconds: c.seconds as number }))
        : undefined,
      rejectedCommands: hasRealData ? caller.rejectedCommands : undefined,
      hesitationCount: caller.hesitationCount,
      mistakes,
      // Evidence pack: minted here, at completion, with the same format the
      // console path uses (`OD-CERT-<last 6 digits of now>-TN26`,
      // twinStore.handleScenarioComplete), so a campaign record can be stored,
      // signed and hashed over the same number the certificate prints. Without
      // it the campaign AAR was display-only: nothing durable, nothing signable.
      certNumber: `OD-CERT-${String(Date.now()).slice(-6)}-TN26`,
      seniorBaselineComparison: {
        expertTimeSeconds,
        averageOperatorTimeSeconds: baseline.average_operator_time_seconds,
        userTimeSeconds: durationSeconds,
        // W59 (ISS-14): the campaign's own `aar_baseline.basis` rides into the record. It was
        // parsed and carried on the campaign type but then dropped on the floor here, which is
        // why the baseline rendered as an unnamed standard even though the YAML that defines it
        // says `planning_estimate` three fields above. Narrowed from the campaign's
        // `string | undefined` to the record's literal union by campaignBaselineBasis() - an
        // unrecognised or missing basis must fall through to "unknown", never to a measurement.
        basis: campaignBaselineBasis(baseline.basis),
      },
      // Still a proxy (10 logs/s) - real per-run log counts live in the ring buffer, which the
      // campaign orchestrator has no access to (see useSatelliteState AAR builder).
      telemetryLogCount: Number.isFinite(durationSeconds) ? Math.floor(durationSeconds * 10) : 0,
      subsystemIntegrityPcts,
      // ARCH-03: explicitly flag when AAR metrics are from the demo fallback
      isSynthetic: !hasRealData,
    };
  }
  private resolveLibraryScenario(sc: CampaignScenario): FDIRScenario | undefined {
    return sc.scenario_id ? this.scenarioLibrary.find((s) => s.id === sc.scenario_id) : undefined;
  }

  pause() {
    // W24 FEAT-7: cancel BOTH pending timers — the scenario advance and the fault injection.
    // W24 WEB-B12: freeze pausedAt once so repeated pauses don't leak remaining delay.
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.injectTimer) clearTimeout(this.injectTimer);
    this.injectTimer = null;
    if (this.pausedAt === null) this.pausedAt = Date.now();
    if (this.progress) this.progress.isRunning = false;
  }

  resume() {
    // W24 WEB-B12: no-op unless we are resuming a paused, non-finished campaign —
    // previously resume() after completion re-fired onCampaignComplete.
    if (!this.started || this.finished || !this.progress || this.progress.isRunning) return;
    const now = Date.now();
    const pausedAt = this.pausedAt ?? now;
    this.pausedAt = null;
    this.progress.isRunning = true;
    // Re-arm the pending scenario advance with only the REMAINING delay (WEB-B12),
    // not the full inter-scenario gap.
    if (this.scenarioDueAt !== null && this.scheduledScenarioIndex !== null) {
      // BUG-06: completeCurrentScenario() while paused leaves a LIVE timer armed by its
      // scheduleNext() call. resume() must clear it before re-arming, or the handle is
      // orphaned and runScenario fires TWICE (duplicate onScenarioStart, and the second
      // beginScenario overwrites pendingInjectScenario without clearing the first inject
      // timer → a double injectFault / clear-then-reinject blip).
      if (this.timer) clearTimeout(this.timer);
      const remaining = Math.max(0, this.scenarioDueAt - pausedAt);
      this.scenarioDueAt = now + remaining;
      const index = this.scheduledScenarioIndex;
      this.timer = setTimeout(() => {
        this.timer = null;
        // BUG-06 residual: consume the wake pair HERE, exactly like scheduleNext's own
        // callback above. Pre-fix, this callback left scenarioDueAt/scheduledScenarioIndex
        // stale, so a SECOND pause/resume cycle issued while this resume-started scenario
        // was running found the pair set with a dueAt already in the past →
        // remaining = max(0, dueAt − pausedAt) = 0 → runScenario fired IMMEDIATELY and
        // duplicate-restarted the scenario: a second onScenarioStart, a clearAllFaults()
        // wiping live injects, a reset scenarioStartAt (distorting the AAR
        // durationSeconds basis) and an orphaned inject timer firing early.
        this.scenarioDueAt = null;
        this.scheduledScenarioIndex = null;
        this.runScenario(this.campaign!.scenarios[index], index);
      }, remaining);
    }
    // Re-arm the pending fault injection with its remaining delay (FEAT-7).
    if (this.pendingInjectScenario && this.injectDueAt !== null) {
      const remaining = Math.max(0, this.injectDueAt - pausedAt);
      this.injectDueAt = now + remaining;
      this.injectTimer = setTimeout(() => this.firePendingInject(), remaining);
    }
  }

  getProgress(): CampaignProgress | null {
    return this.progress;
  }

  destroy() {
    if (this.timer) clearTimeout(this.timer);
    if (this.injectTimer) clearTimeout(this.injectTimer); // W24 FEAT-7
    this.injectTimer = null;
    this.timer = null;
    this.started = false;
    this.finished = false;
    this.pausedAt = null;
    this.scenarioDueAt = null;
    this.scheduledScenarioIndex = null;
    this.injectDueAt = null;
    this.pendingInjectScenario = null;
    if (this.progress) {
      this.progress.isRunning = false;
      this.progress.scenarioStartAt = null;
    }
    clearCampaignFDIRTiming();
  }
}
