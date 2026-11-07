/**
 * NEW-TCLK-2 — the mission-clock stamp census, as a gate rather than a comment.
 *
 * `src/components/mcc/missionClockFormat.ts` carries a convention: a surface that
 * renders mission-elapsed time imports the formatter instead of writing its own
 * arithmetic. For four weeks the enforcement was a `grep` written inside a
 * doc-comment, with the matching sites enumerated by hand. That census was wrong
 * every time anyone re-ran it — the 2026-10-11 edition claimed "eleven non-test
 * sites across eight files" while four of its line numbers pointed at prose and
 * one named file contained no template at all, and its grep had no test-file
 * exclusion despite describing the result as "non-test".
 *
 * So the enumeration moved here, where a failing test is the update mechanism.
 * Three properties make it a gate and not a mirror of the same mistake:
 *
 *   1. It scans BOTH textual forms of the stamp. The comment's pattern was
 *      `T+${`, which is the template-literal form only; the JSX text form
 *      (`T+{expr}` inside a `.tsx` render) is the same arithmetic and was
 *      invisible to it. Widening the pattern is what surfaced a raw, unguarded
 *      JSX stamp in the FDIR checklist — exactly the divergence the convention
 *      forbids. That surface now calls `formatTPlusSeconds`, so its row is gone
 *      from CENSUS below; deleting the entry when the bug is fixed is the entry's
 *      whole design. The JSX pattern stays, because the form it catches is still
 *      writable by the next author.
 *   2. It keys on (file, line count), not line numbers. A comment-only edit
 *      200 lines above a stamp must not fail this test; that is how the old
 *      census trained people to edit the list instead of reading it.
 *   3. Every entry carries a written reason, and an entry without one fails.
 *      An allowance you cannot justify is a bug with paperwork.
 *
 * Adding a site is not done by editing CENSUS. It is done by importing
 * `formatTPlusSeconds` (or a `CLOCK_*` preset) in the new surface, so the scan
 * finds nothing to report.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

/** Root the scan at `src/web/src` — the same tree the doc-comment's grep meant,
 *  but resolved absolutely, because `grep -r src` from the repo root silently
 *  includes `src/server/src` and the old census was ambiguous about which one it
 *  had run. */
const WEB_SRC = path.resolve(process.cwd(), 'src');

/** Template-literal form: `T+${…}`. Escaped `$` so this is a pattern, not a hole. */
const TEMPLATE_FORM = /T\+\$\{/;
/** JSX text form: a literal `T+` immediately followed by an expression brace. */
const JSX_FORM = /T\+\{/;

/** Test/spec sources are excluded: they quote the pre-fix templates on purpose to
 *  prove the old behaviour was wrong, and counting them would make the census
 *  track the test suite rather than the product. */
function isTestPath(rel: string): boolean {
  return /(\.test\.|\.spec\.|[\\/]__tests__[\\/])/.test(rel);
}

/** This module is the formatter, not a consumer of it. */
function isFormatterSource(rel: string): boolean {
  return rel.replace(/\\/g, '/').endsWith('components/mcc/missionClockFormat.ts');
}

export function walkSources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const abs = path.join(dir, entry);
    if (statSync(abs).isDirectory()) {
      out.push(...walkSources(abs));
    } else if (/\.(ts|tsx)$/.test(entry)) {
      out.push(abs);
    }
  }
  return out.sort();
}

/** One "site" is one LINE carrying either stamp form. A line with two templates
 *  counts once, which is deliberate: the census polices surfaces, and a surface
 *  that stamps twice in one expression is one surface. */
export function scanStampLines(files: string[], { excludeTests = true } = {}): { rel: string; line: number }[] {
  const sites: { rel: string; line: number }[] = [];
  for (const abs of files) {
    const rel = path.relative(WEB_SRC, abs).replace(/\\/g, '/');
    if (excludeTests && (isTestPath(rel) || isFormatterSource(rel))) continue;
    if (!excludeTests && isFormatterSource(rel)) continue;
    const lines = readFileSync(abs, 'utf8').split(/\r?\n/);
    lines.forEach((text, i) => {
      if (TEMPLATE_FORM.test(text) || JSX_FORM.test(text)) {
        sites.push({ rel, line: i + 1 });
      }
    });
  }
  return sites;
}

/** Group to the key the census compares against: `path -> line count`. */
export function toCensusKey(sites: { rel: string; line: number }[]): Record<string, number> {
  const key: Record<string, number> = {};
  for (const s of sites) key[s.rel] = (key[s.rel] ?? 0) + 1;
  return key;
}

/**
 * The allowances. `why` is load-bearing — see the last test.
 * Ordered by how defensible each one is.
 */
export const CENSUS: Record<string, { sites: number; why: string }> = {
  'state/missionClock.ts': {
    sites: 1,
    why: 'The hero `T+HHH:MM:SS` clock. Owns the pad() arithmetic for a three-digit hours field; the module doc records that it should be repointed at CLOCK_3H but that the file belongs to another lead, so the divergence is a known TODO, not an accident.',
  },
  'services/telemetryExport.ts': {
    sites: 1,
    why: 'CSV `T+MM:SS` column. Deliberately hours-free with TOTAL minutes (3725 s -> "T+62:05"), which formatMissionClock can never produce; pinned as an export artifact by tests/unit/telemetryCsv.test.ts, where a width change is a data regression.',
  },
  'sim/physicsEngine.ts': {
    sites: 1,
    why: 'Engine-internal health readout string (`mission T+<n>s`). The twin is the deterministic source of truth and must not depend on a React-layer formatter; its own behaviour is pinned by physicsGolden.test.ts.',
  },
  'sim/packFlightTest.ts': {
    sites: 1,
    why: 'Flight-test report line (`first warn/crit alarm at T+<n>s`). A build-time pack validator, not a render surface; it stamps a seconds value it produced itself.',
  },
  'components/scenarios/ScenarioAuthoringModal.tsx': {
    sites: 1,
    why: 'Authoring preview prose for the first alarm timing. Already gates non-finite inline (`Number.isFinite ? … : "—"`) so it cannot print T+NaN, but it duplicates formatTPlusSeconds semantics with the prefix outside the expression — a candidate for repointing, kept censused rather than silently allowed.',
  },
  'components/theater/MissionTheaterModal.tsx': {
    sites: 1,
    why: 'The scrub readout `T+<n> s`, via the local fmtScrubSec whose trailing " s" is part of the layout. The chart tick/tooltip copies of the shared formatter were folded into formatTPlusSeconds in NEW-TCLK-2; this one differs only in the unit suffix.',
  },
  'components/ml/MLAnomalyMonitorModal.tsx': {
    sites: 1,
    why: 'Renders a WALL-CLOCK age (`Date.now() - receivedAt`) under a `T+` prefix, i.e. mission-elapsed notation for non-mission time. Kept visible here rather than fixed blind: the correct label ("N s ago", no T+) is a product decision, and calling `Date.now()` in render is its own defect.',
  },
};

const SCANNED = walkSources(WEB_SRC);

describe('NEW-TCLK-2 — mission-clock stamp census', () => {
  it('the scan patterns are not dead letters (synthetic pre-fix strings match)', () => {
    // Without this, a broken regex would report an empty census and every
    // assertion below would pass on a scan that found nothing.
    expect(TEMPLATE_FORM.test('  return `T+${pad(h, 3)}:${pad(m)}:${pad(s)}`;')).toBe(true);
    expect(JSX_FORM.test('  <span>T+{step.completedAt}s</span>')).toBe(true);
    // And the two forms must not be interchangeable: the JSX pattern is what
    // catches the site the old comment could never have seen.
    expect(TEMPLATE_FORM.test('  <span>T+{x}s</span>')).toBe(false);
    expect(JSX_FORM.test('  const s = `T+${x}`;')).toBe(false);
  });

  it('finds sites in the real tree, and the test-file exclusion is load-bearing', () => {
    const filtered = scanStampLines(SCANNED);
    expect(filtered.length, 'census scan found nothing — the scan is broken, not the tree').toBeGreaterThan(0);
    const unfiltered = scanStampLines(SCANNED, { excludeTests: false });
    expect(
      unfiltered.length,
      'no test file contains a T+ stamp, so the exclusion is doing nothing and is untested',
    ).toBeGreaterThan(filtered.length);
  });

  it('the scanned sites are exactly the censused files, with the censused counts', () => {
    const found = toCensusKey(scanStampLines(SCANNED));
    const unexpected = Object.entries(found).filter(
      ([rel, n]) => CENSUS[rel] === undefined || CENSUS[rel].sites !== n,
    );
    expect(
      unexpected,
      `Uncensused mission-clock stamps (add the import, do not add a row): ${JSON.stringify(unexpected)}. `
      + 'Stale rows are reported by the next test.',
    ).toEqual([]);
  });

  it('every census entry still describes a site that exists (no allowance outlives its bug)', () => {
    const found = toCensusKey(scanStampLines(SCANNED));
    const stale = Object.keys(CENSUS).filter((rel) => found[rel] === undefined);
    expect(
      stale,
      `These census entries no longer match a stamp in the tree — the surface was fixed `
      + `or renamed, so delete the entry: ${stale.join(', ')}`,
    ).toEqual([]);
  });

  it('every entry states a reason long enough to be a decision, not a label', () => {
    for (const [rel, entry] of Object.entries(CENSUS)) {
      expect(entry.why.length, `${rel}: empty rationale`).toBeGreaterThan(60);
      expect(entry.sites).toBeGreaterThan(0);
    }
  });

  it('the formatter module does not restate the census in a comment', () => {
    // The failure this whole file exists to prevent: a second copy of the
    // numbers, in prose, drifting out of agreement with the first.
    const src = readFileSync(path.join(WEB_SRC, 'components', 'mcc', 'missionClockFormat.ts'), 'utf8');
    const restated = /\b(eleven|eight|nine|ten|twelve|seven)\b[^\n]{0,40}(sites|files)/i.test(src)
      || /\d+ non-test sites/.test(src)
      || /sites across \d+ files/.test(src);
    expect(
      restated,
      'missionClockFormat.ts re-enumerates the census by hand; missionClockCensus.test.ts is the census',
    ).toBe(false);
  });
});
