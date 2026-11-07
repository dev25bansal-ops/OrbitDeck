/**
 * ARCH-02 follow-on — the compiled-twin citation drift gate.
 *
 * WHY THIS EXISTS (measured, not theorised)
 * -----------------------------------------
 * `verify_twin.cpp` has no stable section markers, so every `verify_twin.cpp:N`
 * line citation in the repo is a pointer into a moving target. On 2026-11-06 a
 * comment-only edit (the FP-ENV block plus `print_usage` plus argument parsing)
 * inserted ~70 lines into the harness. Every downstream citation shifted by that
 * amount at once, and NOTHING in the repo noticed: the tests still passed, the
 * CI job still ran, and the pointers simply named different constructs.
 *
 * The damage was not cosmetic. Before the shift, `tsCppParity.test.ts:276`
 * cited `verify_twin.cpp:321-323` as the place where `ADCS_SWITCH_WHEEL_SPARE`
 * zeroes RW-2's friction and current. Lines 321-323 of the CURRENT harness are
 * inside G3's latitude loop — the citation pointed at the ground-track gate
 * while describing the telecommand. It had in fact pointed at the wrong FILE
 * even when the number was in range: those three lines are written in
 * `orbitdeck_twin_model.cpp`, not in the harness.
 *
 * A pointer that silently changes meaning is the same defect class as a gate
 * that cannot fail, which is the catalog's central shape: the reader stops
 * checking because the citation looks authoritative.
 *
 * THE CONVENTION THIS GATE ENFORCES
 * ---------------------------------
 *     <file>.cpp:<start>[-<end>]<#symbol>
 * e.g.  verify_twin.cpp:111-123#fnv1a
 *
 * The anchor is an identifier that MUST appear inside the cited line range of
 * the named file. `checkOne` below resolves it. A citation without an anchor is
 * itself a failure — the "rejects every bare pointer" test — so the set cannot
 * quietly stop being checked.
 *
 * SCOPE IS DELIBERATELY `.cpp` ONLY
 * --------------------------------
 * `.ts:` / `.tsx:` citations across the whole repo number in the hundreds and
 * most of them are accurate today; converting them blind would produce a wall
 * of failures with no evidence behind it. The twin harness is where line numbers
 * move fastest (one source, edited by several lanes) and where a stale pointer
 * misleads a numeric claim. Widening the convention is a follow-up that should
 * start from a measured count, not a guess.
 *
 * DATED ANALYSIS DOCUMENTS ARE EXCLUDED ON PURPOSE
 * ------------------------------------------------
 * `research/ENGINEERING-ASSESSMENT-2026-10-17.md` and the OrbitDeckVault issue
 * catalog quote line numbers as a record of what was true when they were
 * written. Re-pinning those would rewrite measurement history, which is worse
 * than a stale pointer labelled with a date. They are not scanned; the last
 * test asserts that exclusion rather than leaving it as an absence.
 */

import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const WEB_DIR = process.cwd();
const ROOT_DIR = path.resolve(WEB_DIR, '../..');
const TWIN_DIR = path.resolve(WEB_DIR, '../models/twin');

/** Files whose prose may cite twin sources. A missing file is a failure, not a
 *  skipped scan — a broken path is exactly how a source-scan gate goes quiet. */
const SCANNED_SOURCES: ReadonlyArray<readonly [string, string]> = Object.freeze([
  ['tests/unit/tsCppParity.test.ts', path.resolve(WEB_DIR, 'tests/unit/tsCppParity.test.ts')],
  ['src/models/twin/parity_golden.txt', path.join(TWIN_DIR, 'parity_golden.txt')],
  ['src/models/twin/parity_golden_ts.txt', path.join(TWIN_DIR, 'parity_golden_ts.txt')],
  ['src/models/twin/CMakeLists.txt', path.join(TWIN_DIR, 'CMakeLists.txt')],
  ['src/models/twin/README.md', path.join(TWIN_DIR, 'README.md')],
  ['.github/workflows/ci.yml', path.resolve(ROOT_DIR, '.github/workflows/ci.yml')],
]);

/** Documents frozen at a date, excluded from re-pinning. Listed so the
 *  exclusion is visible in the diff instead of being an absence. */
const FROZEN_EXCLUSIONS: ReadonlyArray<string> = Object.freeze([
  'research/ENGINEERING-ASSESSMENT-2026-10-17.md',
  'research/FOLDER-SWEEP-REPORT-2026-10-17.md',
  'OrbitDeckVault/50 Analysis/Issue Catalog 2026-09-05.md',
  'OrbitDeckVault/50 Analysis/Models Folder Audit 2026-09-23.md',
]);

export interface Citation {
  /** basename as written in the prose, e.g. `verify_twin.cpp` */
  readonly file: string;
  readonly start: number;
  readonly end: number;
  /** empty string means the citation is bare — no anchor was written */
  readonly anchor: string;
  /** the scanned document's line the citation appears on, 1-based */
  readonly onLine: number;
}

const CITATION_SHAPE = /([A-Za-z0-9_.-]+\.cpp):(\d+)(?:-(\d+))?(#([A-Za-z_]\w*))?/g;

/** Every `.cpp:<lines>` mention in one document, anchored or not. Pure over the
 *  text so the two attacks can be proven against synthetic input; an unproven
 *  scan is how a drift gate ends up asserting nothing. */
export function extractCitations(text: string): Citation[] {
  const out: Citation[] = [];
  const lines = text.split(/\r?\n/);
  for (const [i, line] of lines.entries()) {
    CITATION_SHAPE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = CITATION_SHAPE.exec(line)) !== null) {
      const start = Number(m[2]);
      const endRaw = m[3];
      out.push({
        file: m[1],
        start,
        end: endRaw === undefined ? start : Number(endRaw),
        anchor: m[5] ?? '',
        onLine: i + 1,
      });
    }
  }
  return out;
}

export interface ResolvedSource {
  readonly lines: ReadonlyArray<string>;
  readonly sourcePath: string;
}

/** Only the twin's own sources may be cited, and only by basename. A citation
 *  to a file this map does not know is a defect, not a skip: silently dropping
 *  unknown targets is how the scan would lose coverage as the harness grows. */
export function resolveSource(file: string): ResolvedSource | null {
  const sourcePath = path.join(TWIN_DIR, file);
  if (!existsSync(sourcePath)) return null;
  return { lines: readFileSync(sourcePath, 'utf8').split(/\r?\n/), sourcePath };
}

/** One citation -> a list of human-readable defects (empty means it resolves).
 *  Rule set, mirroring what a reader actually needs to trust the pointer:
 *    1. the named file must exist among the twin sources;
 *    2. the citation must carry an anchor;
 *    3. the range must be in bounds and not inverted;
 *    4. the anchor must occur within the cited range. */
export function checkOne(c: Citation, src: ResolvedSource | null): string[] {
  const where = `${c.file}:${c.start}${c.end === c.start ? '' : `-${c.end}`}`;
  if (src === null) {
    return [`${where} names a file that is not in src/models/twin — the citation cannot be resolved`];
  }
  if (c.anchor === '') {
    return [`${where} has no #anchor; a bare line pointer is not checkable (${src.sourcePath})`];
  }
  if (c.start < 1 || c.end < c.start || c.end > src.lines.length) {
    return [`${where} is out of bounds: ${src.sourcePath} has ${src.lines.length} lines`];
  }
  const range = src.lines.slice(c.start - 1, c.end).join('\n');
  if (!range.includes(c.anchor)) {
    const found = src.lines.findIndex((l) => l.includes(c.anchor));
    return [
      `${src.sourcePath} does not contain \`${c.anchor}\` in lines ${c.start}-${c.end}. ` +
        (found === -1
          ? `\`${c.anchor}\` appears nowhere in that file: the anchor is wrong, not just the number.`
          : `It is on line ${found + 1} now — the citation is stale by ${found + 1 > c.end ? found + 1 - c.end : c.start - (found + 1)} lines.`),
    ];
  }
  return [];
}

/** Whole-document scan: every citation, each checked. Reads the target files
 *  once per citation is fine here (the set is small and this is a test). */
export function scanDocument(text: string): string[] {
  const defects: string[] = [];
  for (const c of extractCitations(text)) defects.push(...checkOne(c, resolveSource(c.file)));
  return defects;
}

// Read every scanned document at MODULE scope. Nothing in this file writes them,
// but a reader that takes its input after a writer could still be made vacuous by
// a future test in the same directory, and the repo's rule is to read first.
const SCANNED_TEXT: ReadonlyArray<readonly [string, string]> = Object.freeze(
  SCANNED_SOURCES.map(([label, p]) => [label, existsSync(p) ? readFileSync(p, 'utf8') : `\u0000MISSING:${p}`] as const),
);

const ALL_DEFECTS: ReadonlyArray<readonly [string, string[]]> = Object.freeze(
  SCANNED_TEXT.map(([label, text]) => [label, text.startsWith('\u0000MISSING:') ? [`scanned document is missing: ${text.slice('\u0000MISSING:'.length)}`] : scanDocument(text)] as const),
);

const ALL_CITATIONS: ReadonlyArray<readonly [string, Citation]> = Object.freeze(
  SCANNED_TEXT.flatMap(([label, text]) => (text.startsWith('\u0000MISSING:') ? [] : extractCitations(text).map((c) => [label, c] as const))),
);

const ANCHORLESS = ALL_CITATIONS.filter(([, c]) => c.anchor === '');
const BROKEN = ALL_DEFECTS.filter(([, d]) => d.length > 0);

describe('ARCH-02 — compiled-twin citation drift gate', () => {
  it('has a non-empty, anchored citation set to check', () => {
    // The floor is the defence against the whole gate going quiet: if a path in
    // SCANNED_SOURCES breaks, or the anchors are stripped, the two assertions
    // below would pass on an EMPTY set. Re-measured 2026-11-06 after the G6
    // contract rewrite: 22 anchored citations across 4 of the 6 scanned
    // documents (13 in tsCppParity.test.ts, 1 in parity_golden.txt, 1 in
    // src/models/twin/README.md, 7 in .github/workflows/ci.yml). The floor stays
    // at 12 — below the corpus as it stood when this gate was written — so
    // adding citations never fails it and deleting the corpus does.
    expect(ALL_CITATIONS.length, 'no .cpp line citations were found in the scanned documents').toBeGreaterThanOrEqual(12);
    expect(
      ALL_CITATIONS.filter(([, c]) => c.anchor !== '').length,
      'fewer than 12 ANCHORED citations: the #anchor convention is not in force',
    ).toBeGreaterThanOrEqual(12);
  });

  it('rejects every bare `.cpp:<lines>` pointer (no un-checkable citations)', () => {
    expect(
      ANCHORLESS.map(([label, c]) => `${label}:${c.onLine} ${c.file}:${c.start}-${c.end} has no #anchor`),
      'every line pointer into the twin must carry an #anchor so this file can resolve it',
    ).toEqual([]);
  });

  it('resolves every citation: file exists, range in bounds, anchor inside the range', () => {
    expect(
      BROKEN.flatMap(([label, d]) => d.map((message) => `${label}: ${message}`)),
      'a citation that no longer points at the construct it describes is a false pointer in a document that reads like evidence',
    ).toEqual([]);
  });

  it('proves the scanner flags four attack shapes, and passes the honest case', () => {
    // A source scan that has never been shown to match a synthetic pre-fix
    // string is a scan that may be asserting nothing. Each synthetic here is the
    // exact shape of a defect the real documents could acquire.
    const target = 'verify_twin.cpp';

    // ATTACK 1 — a bare pointer (the status quo ante, before the #anchor
    // convention was adopted for this corpus).
    const bare = extractCitations(`see ${target}:111-123 for the hash`);
    expect(bare).toHaveLength(1);
    expect(bare[0].anchor).toBe('');
    expect(checkOne(bare[0], resolveSource(target))).toEqual([
      expect.stringContaining('has no #anchor'),
    ]);

    // ATTACK 2 — a citation whose number rotted while its anchor stayed put.
    // This is the drift this gate exists for: the file still parses, the prose
    // still reads confidently, the pointer is wrong.
    const drifted = extractCitations(`see ${target}:1-2#fnv1a`);
    const driftDefects = checkOne(drifted[0], resolveSource(target));
    expect(drifted).toHaveLength(1);
    expect(driftDefects).toHaveLength(1);
    expect(driftDefects[0]).toContain('does not contain `fnv1a` in lines 1-2');

    // ATTACK 3 — a range that runs past the end of the file.
    const oob = extractCitations(`${target}:900000-900001#fnv1a`);
    expect(oob).toHaveLength(1);
    expect(checkOne(oob[0], resolveSource(target))[0]).toContain('is out of bounds');

    // ATTACK 4 — a citation naming a file the harness does not have.
    const ghost = extractCitations('orbitdeck_quantum.cpp:10-12#fnv1a');
    expect(checkOne(ghost[0], resolveSource('orbitdeck_quantum.cpp'))[0]).toContain(
      'names a file that is not in src/models/twin',
    );

    // POSITIVE CONTROL — the honest shape resolves clean, which is what makes
    // the four attacks above evidence rather than decoration.
    const honest = extractCitations(`${target}:111-123#fnv1a`);
    expect(checkOne(honest[0], resolveSource(target))).toEqual([]);

    // The anchor must be able to be a single line, so `file:146#parity_run` is
    // legal and must resolve; otherwise the convention would force ranges.
    const single = extractCitations(`${target}:146#parity_run`);
    expect(single[0].start).toBe(146);
    expect(single[0].end).toBe(146);
    expect(checkOne(single[0], resolveSource(target))).toEqual([]);
  });

  it('keeps the dated reports out of the re-pin set, and says why', () => {
    const scannedPaths = SCANNED_SOURCES.map(([, p]) => path.relative(ROOT_DIR, p).replace(/\\/g, '/'));
    for (const frozen of FROZEN_EXCLUSIONS) {
      // The two lists must stay disjoint. Fails if someone adds a dated report
      // to SCANNED_SOURCES and forgets to remove it here — the only way this
      // pair of constants can silently become a lie.
      expect(scannedPaths, `${frozen} is both excluded and scanned — pick one`).not.toContain(frozen);

      // Each named report really exists, so the exclusion names documents and
      // not deleted files (a stale exclusion is invisible otherwise).
      const p = path.resolve(ROOT_DIR, frozen);
      expect(existsSync(p), `${frozen} no longer exists; drop it from FROZEN_EXCLUSIONS`).toBe(true);

      // And each really does carry pointers this gate would reject — measured
      // 2026-11-06 at 3 / 1 / 3 / 7 bare citations across the four reports. If
      // someone re-pins one to the #anchor convention, this fails on purpose:
      // the document has become checkable and must move into SCANNED_SOURCES.
      const bareCount = extractCitations(readFileSync(p, 'utf8')).filter((c) => c.anchor === '').length;
      expect(bareCount, `${frozen} is now anchor-clean — reclassify it as a scanned document`).toBeGreaterThan(0);
    }
  });

  it('keeps the two golden parsers in agreement about what a value line is', () => {
    // Adjacent to the same failure mode: verify_twin.cpp:444-478#fgets and the
    // CI drift gate's awk must not disagree about parity_golden.txt, or a future
    // edit can satisfy one parser and disarm the other. Pinned here from the TS
    // side; the CI step pins it from the harness side.
    const goldenPath = path.join(TWIN_DIR, 'parity_golden.txt');
    const raw = readFileSync(goldenPath, 'utf8');
    const valueLines = raw
      .split(/\r?\n/)
      .map((l) => l.replace(/^[ \t]+/, ''))
      .filter((l) => l.length > 0 && !l.startsWith('#') && /^[0-9a-fA-F]/.test(l));
    expect(valueLines, 'parity_golden.txt must hold exactly one value line').toHaveLength(1);
    expect(/verify_twin\.cpp:444-478#fgets/.test(readFileSync(path.resolve(ROOT_DIR, '.github/workflows/ci.yml'), 'utf8')),
      'the drift gate must cite the C++ parser it mirrors').toBe(true);
  });
});
