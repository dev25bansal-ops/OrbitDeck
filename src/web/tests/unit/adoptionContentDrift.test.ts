/**
 * ADOPTION CONTENT DRIFT GATE.
 *
 * WHY THIS EXISTS. The builder-facing adoption guide is shipped INTO the app
 * (adoptionRegistry.ts imports every ./content/*.md with `?raw`), so a wrong
 * number in it is not a stale doc — it is a false claim shown to a customer.
 *
 * The guide's fault vocabulary drifted TWICE without anything noticing:
 * it said "five faults" for two releases after COMMS_LINK_LOSS made it six,
 * then again after POWER_RAIL_FAILURE. Each time it was fixed by a manual
 * sweep of sixteen files (93f722de, 754670c3, 35bf4a45). A manual sweep is
 * not a gate — the next contributed fault would have repeated the cycle.
 *
 * WHAT THIS PINS. The registry's own honesty rule is "a section that cannot
 * cite a file does not make the claim". The prose DOES cite faultNames.ts, so
 * the citation is checkable: the counts the guide states must equal the counts
 * the source of truth produces.
 *
 * WHAT IT DOES NOT PROVE. It does not understand the prose. It checks the
 * specific numeric claims the guide makes about the fault vocabulary, because
 * those are the ones that have actually rotted. A section could still be wrong
 * in a way this cannot see, and the review pass remains the gate for that.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SUPPORTED_FAULT_TYPES, normalizeFaultType } from '@shared/faultNames';
import { FLIGHT_COMMANDS, TRAINEE_ALLOWED_COMMANDS } from '@shared/commandVocabulary';
import { SUPPORTED_FAULT_PARAMETERS } from '../../src/scenarios/faultRouting';

const CONTENT_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../src/data/adoption/content');

/** Every markdown body, keyed by file name. */
function readAllContent(): Map<string, string> {
  const out = new Map<string, string>();
  for (const entry of readdirSync(CONTENT_DIR)) {
    if (entry.endsWith('.md')) {
      out.set(entry, readFileSync(join(CONTENT_DIR, entry), 'utf8'));
    }
  }
  return out;
}

/** Words the guide uses instead of digits — it never writes "7 faults". */
const NUMBER_WORDS: Record<number, string> = {
  1: 'one', 2: 'two', 3: 'three', 4: 'four', 5: 'five', 6: 'six', 7: 'seven',
  8: 'eight', 9: 'nine', 10: 'ten', 11: 'eleven', 12: 'twelve',
  13: 'thirteen', 14: 'fourteen', 15: 'fifteen', 16: 'sixteen', 17: 'seventeen',
  18: 'eighteen', 19: 'nineteen', 20: 'twenty', 21: 'twenty-one',
  22: 'twenty-two', 23: 'twenty-three', 24: 'twenty-four', 25: 'twenty-five',
};
const word = (n: number): string => NUMBER_WORDS[n] ?? String(n);
/** Capitalised form for the sentence-initial uses the guide also contains. */
const Word = (n: number): string => (word(n).charAt(0).toUpperCase() + word(n).slice(1));

const FAULT_COUNT = SUPPORTED_FAULT_TYPES.length;
const PARAM_KEYS = new Set(Object.values(SUPPORTED_FAULT_PARAMETERS).flat());
const PARAM_COUNT = PARAM_KEYS.size;

describe('adoption content does not drift from the fault vocabulary', () => {
  const content = readAllContent();

  it('sanity: the guide is present and non-trivial', () => {
    expect(content.size).toBeGreaterThan(20);
    expect(PARAM_COUNT).toBeGreaterThan(0);
  });

  /**
   * The claim shapes the guide actually uses, established by grepping it:
   *   "seven faults" / "Seven faults" / "the seven-fault vocabulary"
   *   "seven supported faults" / "a three-of-seven fault selection"
   *
   * DELIBERATELY NARROW. Ordinary English that happens to contain a number and
   * the word "fault" is not a count claim — "run one fault end to end",
   * "respond to one fault", "a campaign teaches a team". Those are excluded by
   * requiring the plural "faults" or a hyphenated "N-fault" compound, which is
   * how the guide always writes an actual count.
   */
  it('no section states a stale fault count', () => {
    const offenders: string[] = [];
    for (const [file, body] of content) {
      for (const n of Object.keys(NUMBER_WORDS).map(Number)) {
        if (n === FAULT_COUNT) continue;
        for (const re of [
          // "five faults", "Five faults" — plural noun is the count form.
          new RegExp(`\\b${word(n)} faults\\b`, 'i'),
          new RegExp(`\\b${word(n)}-fault`, 'i'),
          // "five supported faults", "five shipped faults"
          new RegExp(`\\b${word(n)} (supported|shipped) faults\\b`, 'i'),
          // "a three-of-five fault selection" — the OF value must be the CURRENT
          // count, so the stale one is the other half. Guarded: only flag when
          // the total is NOT the live count (my first version matched the
          // correct "three-of-seven" and called it stale).
          new RegExp(`\\b${word(n)}-of-(?!${word(FAULT_COUNT)}\\b)\\w+ fault`, 'i'),
        ]) {
          const m = body.match(re);
          if (m) offenders.push(`${file}: "${m[0]}" (vocabulary is ${FAULT_COUNT})`);
        }
      }
    }
    expect(offenders, 'adoption content states a stale fault count').toEqual([]);
  });

  /** Same for the parameter inventory, which drifted alongside the fault count. */
  it('no section states a stale parameter count', () => {
    const offenders: string[] = [];
    for (const [file, body] of content) {
      for (const n of Object.keys(NUMBER_WORDS).map(Number)) {
        if (n === PARAM_COUNT) continue;
        for (const re of [
          // "of the nineteen allow-listed"
          new RegExp(`\\bof the ${word(n)} (allow-listed|fault parameter)`, 'i'),
          // "nineteen allow-listed keys" — requires the plural noun so ordinary
          // prose like "three allow-listed fault parameters are inert" (a
          // sentence about a SUBSET) is not mistaken for a total.
          new RegExp(`\\b${word(n)} allow-listed keys\\b`, 'i'),
          // "Thirteen of nineteen fault parameters"
          new RegExp(`\\bof ${word(n)} (allow-listed keys|fault parameters)`, 'i'),
        ]) {
          const m = body.match(re);
          if (m) offenders.push(`${file}: "${m[0]}" (allow-list holds ${PARAM_COUNT})`);
        }
      }
    }
    expect(offenders, 'adoption content states a stale parameter count').toEqual([]);
  });

  /**
   * THE POSITIVE DIRECTION — this is what actually catches a new fault.
   * Every file that discusses the vocabulary at all must be updated when the
   * vocabulary changes, so at least one section must name the current count.
   * Without this, deleting every count sentence would pass the two tests above.
   */
  it('the guide still names the current vocabulary size somewhere', () => {
    const names = [...content.values()].some(
      (body) =>
        new RegExp(`\\b${word(FAULT_COUNT)}[- ]fault`, 'i').test(body) ||
        new RegExp(`\\b${word(FAULT_COUNT)} supported fault`, 'i').test(body),
    );
    expect(names, `no section names the current ${FAULT_COUNT}-fault vocabulary`).toBe(true);
  });

  /**
   * COMMAND COUNTS DRIFTED THE SAME WAY AND NOTHING CAUGHT IT.
   *
   * Measured 2026-11-29: the guide said "9 `FLIGHT_COMMANDS`" (multiseat) and
   * "ten `FLIGHT_COMMANDS`" (what-it-is-not) while the source held 12 — the
   * three G2 recovery commands (COMMS_REACQUIRE_SIGNAL, EPS_RESTORE_BUS_SEGMENT,
   * EPS_CYCLE_SENSOR_RAIL) were added and no gate noticed. The fault and
   * parameter checks above are scoped to the words "fault"/"parameter", so a
   * command total was invisible to them.
   *
   * Shape of a real count claim: a digit or number-word IMMEDIATELY before the
   * backticked constant. That is how the guide always writes it, and it excludes
   * ordinary prose like "any of the `FLIGHT_COMMANDS`".
   */
  const FLIGHT_COUNT = FLIGHT_COMMANDS.length;
  const TRAINEE_COUNT = TRAINEE_ALLOWED_COMMANDS.length;

  it('no section states a stale FLIGHT_COMMANDS count', () => {
    const offenders: string[] = [];
    const allCounts = Object.keys(NUMBER_WORDS).map(Number).filter((n) => n !== FLIGHT_COUNT);
    for (const [file, body] of content) {
      for (const n of allCounts) {
        for (const token of [word(n), String(n)]) {
          // "the 9 `FLIGHT_COMMANDS`", "any of the 9 `FLIGHT_COMMANDS`"
          const re = new RegExp(`\\b${token}\\s+\`FLIGHT_COMMANDS\``, 'i');
          const m = body.match(re);
          if (m) offenders.push(`${file}: "${m[0]}" (vocabulary holds ${FLIGHT_COUNT})`);
        }
      }
    }
    expect(offenders, 'adoption content states a stale FLIGHT_COMMANDS count').toEqual([]);
  });

  it('the guide names the live FLIGHT_COMMANDS count somewhere', () => {
    // Guards the other direction: deleting the number sentence would pass the
    // negative check above while telling a buyer nothing.
    const names = [...content.values()].some((body) =>
      new RegExp(`\\b(${word(FLIGHT_COUNT)}|${FLIGHT_COUNT})\\s+\`FLIGHT_COMMANDS\``, 'i').test(body),
    );
    expect(names, `no section names the live ${FLIGHT_COUNT}-command vocabulary`).toBe(true);
  });

  /**
   * The trainee whitelist is a COMMAND LIST, not a count, so a count check
   * cannot catch a command that was added to the whitelist but never listed in
   * the guide. This asserts every trainee-permitted command appears in the
   * same section that describes the role matrix — a new whitelist entry with no
   * documentation is what makes a "trainees may only…" sentence wrong.
   */
  it('every trainee-permitted command is named where the role matrix is described', () => {
    // Three sections mention commandVocabulary.ts and "trainee" (capstone,
    // instructor-authoring, multiseat-classroom), and readdirSync order is not
    // a contract. The ROLE MATRIX section is the one that cites the whitelist
    // constant BY NAME — that is the sentence that enumerates what a trainee may
    // run, so it is the one that goes wrong when the whitelist grows.
    const roleSection = [...content.entries()].find(
      ([, body]) => body.includes('`FLIGHT_COMMANDS`') && /TRAINEE_ALLOWED|trainee/i.test(body)
        && /may uplink|only `/.test(body),
    );
    expect(roleSection, 'no section describes the trainee role matrix').toBeTruthy();
    const [, body] = roleSection!;
    const missing = TRAINEE_ALLOWED_COMMANDS.filter((cmd) => !body.includes(cmd));
    expect(missing, `role-matrix section omits trainee commands: ${missing.join(', ')}`).toEqual([]);
    // Keep the constant referenced so a future reader sees why it is imported
    // here even though the assertion is about membership, not count.
    expect(TRAINEE_COUNT).toBeGreaterThan(0);
  });

  /**
   * Backticked fault names must be REAL — accepted by the same resolver a pack
   * loader uses. That is the honest question: not "is it canonical" (the guide
   * legitimately cites aliases like `CARRIER_LOCK_LOSS`) but "would a pack
   * using this name load". `normalizeFaultType` answers both, so the test asks
   * it rather than re-deriving the alias table here.
   *
   * Scoped to tokens that END like a fault name, and to backticks (the guide
   * writes an exact pack string in code font). Identifiers such as
   * LIBRARY_SCENARIO_FAULTS and command names do not end that way.
   */
  it('no section cites a backticked fault name the resolver rejects', () => {
    const offenders: string[] = [];
    for (const [file, body] of content) {
      for (const m of body.matchAll(/`([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)`/g)) {
        const token = m[1];
        if (!/(FAULT|RUNAWAY|OVERPRESSURE|DROPOUT|DEGRADATION|LOCK_LOSS)$/.test(token)) continue;
        if (normalizeFaultType(token) === null) {
          offenders.push(`${file}: \`${token}\` ends like a fault name but the resolver rejects it`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});

/**
 * THE CERTIFICATE BOUNDARY MUST NOT BE OVERSTATED.
 *
 * `GET /api/aar/:id/verify` is owner-scoped: it returns 404 for a record the
 * caller does not own (src/server/src/server.ts:3029-3031). So a review board
 * or external auditor -- a different operator -- CANNOT verify a certificate.
 *
 * On 2026-11-29 the builder one-pager offered "a certificate chain a review
 * board can verify", and the strategy doc called it a "procurement-checkable
 * artefact". Both were false as built. This test pins the correction: the guide
 * must not tell a buyer a third party can verify, because a buyer who plans an
 * evaluation around that will discover it during the evaluation.
 *
 * Non-vacuity: restoring the old "review board can verify" sentence fails here.
 */
describe('the AAR certificate is not advertised as third-party verifiable', () => {
  it('no section offers a review board or auditor the ability to verify without owner credentials', () => {
    const offenders: string[] = [];
    for (const [file, body] of readAllContent()) {
      // The overstatement shapes the prose actually used.
      for (const re of [
        /review board can verify/i,
        /procurement-checkable/i,
        /auditor can verify/i,
        /externally verifiable/i,
      ]) {
        const m = body.match(re);
        // The corrected text also mentions "review board" — but only inside the
        // sentence saying they CANNOT verify. Exclude the negated form.
        if (m && !/cannot|can not|not built|owner-scoped|does not/i.test(body.slice(Math.max(0, m.index! - 220), m.index! + 160))) {
          offenders.push(`${file}: "${m[0]}" overstates the certificate boundary`);
        }
      }
    }
    expect(offenders, 'adoption content claims third-party certificate verification that does not exist').toEqual([]);
  });
});
