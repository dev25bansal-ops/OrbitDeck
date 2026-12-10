/**
 * FMECA → FAULT-TAXONOMY MAPPER — the honest gap list, as code.
 *
 * WHY THIS EXISTS. `docs/startup-strategy.md` §6 says the product's strongest
 * sales asset is not the demo but the *honest gap list*: "send us your FMECA
 * extract and one recorded pass, and we will tell you which lines we can
 * rehearse today and which we cannot." Before this module that asset could
 * only be produced by a person on a call. Here it is at the point of first
 * contact, against the seven fault models the twin actually implements.
 *
 * THE HARD CONSTRAINT. This must list UNMAPPED lines as prominently as mapped
 * ones, or it becomes exactly the vacuous marketing the repo's evidence
 * discipline exists to prevent (`docs/startup-strategy.md` opening note).
 * `mapped: false` is a first-class result, never a suppressed one.
 *
 * HOW A LINE IS MATCHED. Two independent routes, both traceable:
 *   1. Exact vocabulary: the line, upper-cased and underscored, resolves via
 *      the scenario loader's `normalizeFaultType`. The returned model name
 *      is supported vocabulary; the input and model fit are not validated.
 *   2. Keyword inference: the line's prose contains the vocabulary a real
 *      FMECA row uses for this failure family. This is a *suggestion*, and the
 *      result labels it as such (`matchedBy: 'keyword'`), because inferring a
 *      fault from free text is not the same as the engine declaring it
 *      supported.
 *
 * Everything else is reported as having no match from the wording. That is
 * not proof that no model could be adapted to the failure mode.
 */
import {
  SUPPORTED_FAULT_TYPES,
  normalizeFaultType,
  type SupportedFaultType,
} from '../../../shared/faultNames';

/**
 * The alias table is not exported from faultNames.ts (only
 * `normalizeFaultType` is). Rather than duplicating it — which would drift —
 * this module re-declares ONLY the exact-string route by calling the real
 * `normalizeFaultType`, and keeps the keyword vocabulary separate and labelled
 * as inference. See `matchLine`.
 */

/** Vocabulary a real FMECA row uses for each supported family. */
const KEYWORD_HINTS: ReadonlyArray<{
  readonly fault: SupportedFaultType;
  readonly keywords: readonly string[];
  /** Why this family exists — quoted to the user so the match is explainable. */
  readonly rationale: string;
}> = [
  {
    fault: 'RW2_BEARING_DEGRADATION',
    keywords: ['wheel', 'bearing', 'friction', 'momentum', 'rw-', 'rw2', 'reaction wheel', 'seizure'],
    rationale: 'Reaction-wheel bearing friction ramp to seizure (the Hubble RW-3 / Kepler failure class).',
  },
  {
    fault: 'BATTERY_CELL2_THERMAL_RUNAWAY',
    keywords: ['battery', 'cell', 'thermal runaway', 'exotherm', 'batt', 'overheat', 'temperature rise'],
    rationale: 'A single battery cell running exothermically hot while the pack reads falsely healthy.',
  },
  {
    fault: 'STAR_TRACKER_LOCK_LOSS',
    keywords: ['star tracker', 'tracker', 'attitude sensor', 'seu', 'bit flip', 'lock loss', 'blind'],
    rationale: 'Star-tracker loss of lock (radiation SEU or blinding) forcing an attitude reference fallback.',
  },
  {
    fault: 'PROPULSION_OVERPRESSURE',
    keywords: ['propulsion', 'propellant', 'tank', 'valve', 'overpressure', 'pressurant', 'thruster', 'leak'],
    rationale: 'Propulsion tank over-pressure or leak — the thermal/pressure ramp in the feed system.',
  },
  {
    fault: 'COMMS_LINK_LOSS',
    keywords: ['comms', 'transponder', 'carrier', 'downlink', 'uplink', 'rf', 'telemetry link', 'signal loss'],
    rationale: 'RF link loss — carrier/transponder failure driving Tx power to the floor.',
  },
  {
    fault: 'POWER_RAIL_FAILURE',
    keywords: ['power rail', 'bus', 'undervoltage', 'rail failure', 'eps', 'power distribution', 'bus voltage'],
    rationale: 'Main-bus / power-rail failure: the whole bus voltage moves, many loads affected at once.',
  },
  {
    fault: 'SENSOR_RAIL_DROPOUT',
    keywords: ['sensor power', 'sensor rail', 'thermistor', 'instrument power', 'sensor supply', 'rail loss'],
    rationale: 'A single sensor’s supply rail dies while the rest of the bus stays healthy — one channel goes dark.',
  },
];

/** A line as the visitor supplies it. */
export interface FmecaLine {
  /** The failure-mode text a customer wrote, verbatim. */
  readonly text: string;
}

/** One line's verdict. */
export interface FmecaMatch {
  readonly line: string;
  readonly mapped: boolean;
  /** Present iff mapped. */
  readonly fault?: SupportedFaultType;
  /** Present iff mapped — how we got there, so the claim is auditable. */
  readonly matchedBy?: 'exact' | 'keyword';
  /** Present iff mapped — a one-line description of the candidate model. */
  readonly rationale?: string;
}

/**
 * Normalize a line for exact-vocabulary comparison. The mapper translates
 * whitespace and hyphens to underscores before the shared normalizer checks
 * vocabulary, so copy the returned fault name rather than the input into YAML.
 */
function toVocabularyKey(text: string): string {
  return text.trim().toUpperCase().replace(/[\s-]+/g, '_');
}

/**
 * Match ONE line. Exact vocabulary wins; otherwise keyword inference; otherwise
 * honestly unmapped.
 */
export function matchLine(text: string): FmecaMatch {
  const raw = text.trim();
  if (!raw) return { line: text, mapped: false };

  // Route 1 — check the normalized key with the scenario loader's vocabulary.
  const exact = normalizeFaultType(toVocabularyKey(raw));
  if (exact) {
    return {
      line: raw,
      mapped: true,
      fault: exact,
      matchedBy: 'exact',
      rationale: KEYWORD_HINTS.find((h) => h.fault === exact)?.rationale,
    };
  }

  // Route 2 — keyword inference, labelled as inference.
  const lower = raw.toLowerCase();
  for (const hint of KEYWORD_HINTS) {
    if (hint.keywords.some((k) => lower.includes(k))) {
      return {
        line: raw,
        mapped: true,
        fault: hint.fault,
        matchedBy: 'keyword',
        rationale: hint.rationale,
      };
    }
  }

  return { line: raw, mapped: false };
}

/** The whole intake result: every line, mapped or not, plus the totals. */
export interface FmecaReport {
  readonly matches: readonly FmecaMatch[];
  readonly total: number;
  readonly mapped: number;
  readonly unmapped: number;
}

/**
 * Map a whole FMECA extract. Blank lines are dropped; every surviving line
 * appears in the result whether mapped or not — the unmapped ones are the
 * point.
 */
export function mapFmeca(lines: readonly string[]): FmecaReport {
  const matches = lines.map((l) => l.trim()).filter(Boolean).map(matchLine);
  const mapped = matches.filter((m) => m.mapped).length;
  return {
    matches,
    total: matches.length,
    mapped,
    unmapped: matches.length - mapped,
  };
}

/** Export every reviewed line in order as plain text, not a claim of flight coverage. */
export function formatFmecaCoverageNotes(report: FmecaReport): string {
  return [
    'OrbitDeck pilot — preliminary fault coverage',
    `${report.total} lines reviewed: ${report.mapped} candidate matches, ${report.unmapped} with no match found.`,
    'Exact vocabulary means the model name is supported, not that it reproduces your spacecraft. Confirm every match in a scenario.',
    'These notes include the lines you entered. Share only approved, redacted copies.',
    '',
    ...report.matches.map(({ line, fault, matchedBy }) => {
      if (!fault) return `${line} → no match found`;
      const basis = matchedBy === 'exact' ? 'exact vocabulary' : 'suggested; confirm in a scenario';
      return `${line} → ${fault} [${basis}]`;
    }),
    '',
  ].join('\n');
}

/** Exposed for the UI's "which faults exist" legend. */
export const SHIPPED_FAULTS: readonly SupportedFaultType[] = SUPPORTED_FAULT_TYPES;
