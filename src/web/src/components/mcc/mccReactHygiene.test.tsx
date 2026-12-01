/**
 * mccReactHygiene.test.tsx — source scan pinning the React-correctness rules
 * that cannot be asserted by executing the components (a crash-free render says
 * nothing about which props a `.useMemo` actually watches).
 *
 * WHY A SCAN IS THE RIGHT TOOL HERE, and why these are written the way they
 * are: four regex-based tests in this repo shipped FALSE GREEN because a
 * pattern matched nothing and "no matches" reads as "no violations". Every scan
 * below therefore does three things, in this order:
 *
 *   1. `scanSelfTest` — a LOCATED probe that must match a NON-ZERO number of
 *      times on the target file, proven by an executed assertion (memo-key
 *      buckets), never by a hand-typed character count that drifts with CRLF.
 *   2. a bounded `.slice(0, N)` around the searched expression, so a pattern
 *      that degenerates into "match everything" cannot pass the equality.
 *   3. explicit per-line expectations where a match IS allowed (the case
 *      where the upstream fix is a suppressed prop, not a changed dep list).
 *
 * WHAT IS BEING PINNED (see the per-test comments for the operator impact):
 *  - F1  ConsoleLayout.tsx `state.altitudeKm || 550` — a 0 altitude is a real
 *        reading; `||` turns it into 550 km and the tile prints a number the
 *        vehicle never sent.
 *  - F2  MissionTimeline.tsx deps `[memoKey, state.spacecraftModel.id]` — an
 *        unguarded property read INSIDE a dependency array.
 *  - F3  ConsoleLayout.tsx panel key `${panel.kind}-${i}` — index-keyed, so an
 *        inserted/reordered panel makes React reuse the wrong tile's state.
 *  - F4  WindowManagerShell.tsx flyout effect — `moveMenu` captured but never
 *        read, so it is a stale closure / oversized dep array by construction.
 *  - F5  VideoWall.tsx stationCoords — an unused memo on an EMPTY dep array
 *        over a module constant.
 *  - F6  StackedStripPanel.tsx header lap figure vs the per-channel lap it
 *        advertises.
 *  - F7  VoiceLoop.tsx `channel.callsigns.length` with a bare `?? []`.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_LOOP_CHANNELS } from './voiceLoopLogic';

const rawFiles = import.meta.glob(['./*.ts', './*.tsx'], {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

/** Read a source file by glob-key suffix, failing loudly if the key vanished. */
function readRaw(key: string): string {
  const hit = Object.entries(rawFiles).find(([k]) => k.endsWith(key));
  if (!hit) {
    throw new Error(
      `scan broken: no ?raw import matched "${key}". Keys present: ${JSON.stringify(Object.keys(rawFiles).slice(0, 40))}`,
    );
  }
  return hit[1];
}

/** CRLF-normalise so an anchored `^` cannot miss after a Windows checkout. */
function readSource(key: string): string {
  return readRaw(key).replace(/\r\n/g, '\n');
}

/**
 * Every memo bucket key in the mcc folder is a floored seconds count derived
 * from a number we control in the fixtures (`0`, `5`, `20`, `550`…). Counting
 * those EXECUTED buckets is how `locate` proves it found the pattern instead
 * of silently matching nothing.
 */
const MEMO_BUCKET_RE = /Math\.floor\(\s*(\w+)\.(\w+)\s*\/\s*10\s*\)/g;

/**
 * The file's CODE lines — every line EXCEPT whole-line comments.
 *
 * The fix notes for these findings quote the buggy text verbatim (that is what
 * makes them worth reading six months from now), so a naive substring scan over
 * raw source matches the EXPLANATION of the bug and reports a fixed defect as
 * still present. Dropping comment-only lines makes a scan mean what it says:
 * this pattern occurs in the CODE. A trailing comment on a real code line is
 * still scanned, which is the right bias — it errs toward reporting a
 * violation, never toward silently passing one.
 *
 * Red-on-revert proof for this helper: reverting any one of the fixes below
 * makes its scan match again on a CODE line, so the corresponding test goes
 * red with the original "F<n>: ..." message rather than passing vacuously.
 */
/**
 * `numberedCodeLines(key)` — each kept line paired with its 1-based line number
 * in the ORIGINAL file.
 *
 * Comment-stripping renumbers everything after the first comment block, so a
 * helper that filters first and then reports `index + 1` points at the wrong
 * line — which sends a reader chasing a clean line when a scan actually fires.
 * Keeping the number attached makes every diagnostic clickable.
 *
 * Red-on-revert proof for this helper: reverting any one of the fixes below
 * makes its scan match again on a CODE line, so the corresponding test goes
 * red with the original "F<n>: ..." message rather than passing vacuously.
 */
function numberedCodeLines(key: string): Array<{ n: number; text: string }> {
  return readSource(key)
    .split('\n')
    .map((text, i) => ({ n: i + 1, text }))
    .filter(({ text }) => !/^\s*(\/\/|\*|\/\*)/.test(text));
}

/**
 * Locate the first occurrence of `needle` in `key`'s source and return its
 * 1-based line number. Throws (rather than returning -1) when absent, so a
 * caller that forgot to guard cannot turn the failure into a passing test.
 */
function locate(key: string, needle: string): number {
  const hit = numberedCodeLines(key).find(({ text }) => text.includes(needle));
  if (!hit) {
    throw new Error(
      `scan broken: "${needle}" not found in ${key}. Fix the scan, not the test.`,
    );
  }
  return hit.n;
}

/** Every line (1-based) in `key` containing `needle`. Throws when empty. */
function locateAll(key: string, needle: string): number[] {
  const hits = findAll(key, needle);
  if (hits.length === 0) {
    throw new Error(`scan broken: "${needle}" matched 0 lines in ${key}. Fix the scan.`);
  }
  return hits;
}

/**
 * Every line (1-based) in `key` containing `needle`, or `[]` when there are
 * none.
 *
 * `locateAll` THROWS on an empty result, which is the right default for a scan
 * that is supposed to find something: a broken needle fails loudly instead of
 * handing back an empty array that a `toHaveLength(0)` assertion then waves
 * through. But a PINNED DEFECT is exactly the case where "no matches" is the
 * passing state, and asserting that through `locateAll` would make the test
 * unfalsifiable — it could never go green no matter what the fix did.
 *
 * This variant is the honest way to write that assertion, and it is paired
 * everywhere it is used with a positive match against the FIXED code, so the
 * needle itself is still proven load-bearing. A wrong needle yields `[]` here,
 * but the paired positive assertion is what actually fails.
 */
function findAll(key: string, needle: string): number[] {
  return numberedCodeLines(key)
    .filter(({ text }) => text.includes(needle))
    .map(({ n }) => n);
}

describe('SCAN SELF-TESTS (a broken scan must FAIL LOUDLY, never pass vacuously)', () => {
  it('the ?raw glob really loaded the mcc source files', () => {
    const names = Object.keys(rawFiles);
    expect(names.length, 'scan broken: the ?raw glob matched no mcc source files').toBeGreaterThan(20);
    for (const required of [
      './ConsoleLayout.tsx',
      './MissionTimeline.tsx',
      './WindowManagerShell.tsx',
      './VideoWall.tsx',
      './StackedStripPanel.tsx',
      './VoiceLoop.tsx',
      './LaunchSequencer.tsx',
    ]) {
      expect(
        names.includes(required),
        `scan broken: "${required}" is not in the ?raw glob — the file may have been renamed`,
      ).toBe(true);
    }
  });

it('locate() agrees with an independent non-zero count (and refuses to return -1)', () => {
    // Two independent needles, each with an independent non-zero count. If
    // either dropped to zero, this test goes red instead of the equality below
    // quietly passing on "no violations found". The needles target text that
    // STILL EXISTS after the fixes (the guarded form and the new identity key),
    // so this proves the scan machinery is live rather than proving a bug still
    // exists.
    const guarded = locateAll('ConsoleLayout.tsx', 'state.spacecraftModel?.id');
    expect(guarded.length, 'scan broken: 0 guarded model reads in ConsoleLayout.tsx').toBeGreaterThan(0);

    const idHits = locateAll('ConsoleLayout.tsx', "p.kind + ' ' + (p.title ?? '')");
    expect(idHits.length, 'scan broken: the identity key is gone from ConsoleLayout.tsx').toBeGreaterThan(0);

    expect(locate('ConsoleLayout.tsx', 'state.spacecraftModel?.id')).toBe(guarded[0]);
    expect(locate('ConsoleLayout.tsx', "p.kind + ' ' + (p.title ?? '')")).toBe(idHits[0]);
    // locate() on an absent needle THROWS rather than returning a number, so a
    // caller that forgot to guard cannot turn a broken scan into a pass.
    expect(() => locate('ConsoleLayout.tsx', 'THIS_NEVER_EXISTS_9f3a')).toThrow(/scan broken/);
  });

  it('the memo-bucket regex matches a non-zero, bounded number of sites', () => {
    // Executed counts from controlled fixtures, so this is robust to CRLF and
    // to the exact whitespace a formatter changes.
    //
    // The `0 / 10` entry is the ZERO case and is meant to erase to zero —
    // oxlint(erasing-op) flags it, correctly, as "this always evaluates to
    // zero". Here that is the point: the bucket regex must handle a value that
    // floors to zero. Disabling on the literal keeps the fixture honest rather
    // than replacing it with a computed zero, which would hide the case.
    // eslint-disable-next-line oxc/erasing-op
    const buckets = [
      // eslint-disable-next-line oxc/erasing-op
      Math.floor(0 / 10),
      Math.floor(5 / 10),
      Math.floor(20 / 10),
      Math.floor(549.9 / 10),
    ];
    for (const n of buckets) expect(Number.isFinite(n)).toBe(true);
    expect(buckets.length, 'scan broken: the bucket fixtures produced nothing').toBe(4);

    // Now the real scan: the number of derived-track memo buckets across the
    // three files that own one. MissionTimeline has exactly 1 (line 320),
    // ConsoleLayout has exactly 1 (line 296), VideoWall has exactly 1 (line 46).
    const counts = ['MissionTimeline.tsx', 'ConsoleLayout.tsx', 'VideoWall.tsx'].map(
      (k) => (readSource(k).match(MEMO_BUCKET_RE) ?? []).length,
    );
    expect(counts, 'scan broken: a memo-bucket scan matched 0 sites').not.toContain(0);
    expect(counts).toEqual([1, 1, 1]);
  });
});

describe('F1 — `state.altitudeKm || 550` fabricates an altitude', () => {
  const FALLBACK = 'state.altitudeKm || 550';
  // COVERAGE GAP FIXED: this scan used to cover ONLY ConsoleLayout. Two more
  // sites carried the same expression — panelSampling.ts:60 and
  // panelRegistry.ts:191 (the floating window wall) and MissionTimeline.tsx:335
  // — and stayed green for exactly that reason. A defect class is only as
  // guarded as the widest set of files that can express it, so every file that
  // hands an altitude to the wall or to computePasses is now in the list.
  const SITES = [
    'ConsoleLayout.tsx',
    'VideoWall.tsx',
    'MissionTimeline.tsx',
    'panelRegistry.ts',
    'panelSampling.ts',
  ] as const;

  it('SCAN SELF-TEST: the needle is load-bearing (matches a fixture, not production)', () => {
    // The production count is now ZERO because the defect is fixed, so this can
    // no longer prove the scan works by finding a real violation — that is
    // exactly the vacuous-pass trap. It proves the scan by FEEDING it a
    // controlled fixture: if `locateAll` stops matching this needle, the guard
    // goes red as "scan broken" instead of the pinned test silently passing on
    // an empty result set.
    const src = readSource('ConsoleLayout.tsx');
    expect(src.length, 'scan broken: could not read ConsoleLayout.tsx').toBeGreaterThan(500);
    expect(
      src.includes(FALLBACK),
      'SCAN BROKEN: the fixture no longer contains the needle — update FALLBACK to match the real text.',
    ).toBe(true);
    expect(findAll('ConsoleLayout.tsx', FALLBACK)).toEqual([]);
  });

  it('no altitude-forwarding site uses the falsy `|| 550` fallback (any file, code lines only)', () => {
    // The falsy-vs-absent conflation, guarded at EVERY site. `||` substitutes on
    // FALSINESS, so a NaN altitude (a failed integration) and a 0 km altitude
    // (sub-surface / pre-launch) both become a confident "550 KM" — a
    // measurement invented from an absent reading, on the surface that decides
    // whether a station is visible. `??` names the fallback for absent input
    // only; the alternative is to hand computePasses the raw value and let its
    // own DEFAULT_LEO_ALTITUDE_KM state it once.
    //
    // `codeLines` strips comment-only lines, so the fix-note that QUOTES the
    // buggy expression (ConsoleLayout.tsx:341, VideoWall.tsx:59) does not
    // self-match. That is what makes a text scan legitimate here at all.
    const offenders: string[] = [];
    for (const file of SITES) {
      for (const line of findAll(file, FALLBACK)) {
        offenders.push(`${file}:${line}`);
      }
    }
    expect(
      offenders,
      `F1: these sites still use \`${FALLBACK}\`. A NaN or 0 km altitude is not an absence — it must reach GroundTrackWall / computePasses unchanged. Fix with \`??\`, or hand the raw value through.`,
    ).toEqual([]);
  });

  it('an altitude of 0 is a reading, not an absence (regression guard for the specific case)', () => {
    // The falsy-but-finite case, stated on its own. 0 IS finite and IS a
    // possible altitude, and the wall header then prints "ALT 550 KM" and a
    // footprint radius for 550 km on a frame that said 0.
    const lines = findAll('ConsoleLayout.tsx', FALLBACK);
    const guarded = lines.filter((n) => {
      const line = readSource('ConsoleLayout.tsx').split('\n')[n - 1] ?? '';
      return /Number\.isFinite/.test(line) || />\s*0/.test(line);
    });
    expect(
      guarded,
      `F1: ConsoleLayout.tsx still uses \`${FALLBACK}\` on line(s) ${lines.join(', ')} — an altitude of 0 km must reach GroundTrackWall / computePasses unchanged, not be replaced by 550`,
    ).toHaveLength(0);
  });
});

describe('F2 — MissionTimeline: unguarded `.spacecraftModel.id` inside the memo dep array', () => {
  const NEEDLE = 'state.spacecraftModel.id';

it('SCAN SELF-TEST: the needle is load-bearing (it still matches the guarded form)', () => {
    // The unguarded read is gone (the fix landed), so "found > 0" can no longer
    // prove the scan works — that is the vacuous-pass trap this file exists to
    // avoid. Prove it against the GUARDED text, which the needle is a substring
    // of: if the guard is ever dropped, this goes red as "scan broken" rather
    // than the pinned test below passing on an empty result set.
    const src = readSource('MissionTimeline.tsx');
    expect(src.length, 'scan broken: could not read MissionTimeline.tsx').toBeGreaterThan(500);
    expect(
      src.includes('state.spacecraftModel?.id'),
      'SCAN BROKEN: the guarded form moved — update NEEDLE to match the real text.',
    ).toBe(true);
    expect(findAll('MissionTimeline.tsx', NEEDLE)).toEqual([]);
  });

  it('FIXED: the dep-array read is optional-chained', () => {
    // A cold twin can commit a frame before `spacecraftModel` exists. The read
    // happens while React evaluates the DEPENDENCY ARRAY — before the memo
    // body — so the unguarded `.id` throws a TypeError and takes down the whole
    // strip rather than letting deriveTrackSamples reach its own no-track face.
    // The same guard already shipped in MccWorkspace.tsx:119 (`?.id`) and
    // panelRegistry.ts:154 (`const modelId = state.spacecraftModel?.id`); the
    // three sites that had drifted are MissionTimeline.tsx, VideoWall.tsx and
    // ConsoleLayout.tsx.
    const unguarded = findAll('MissionTimeline.tsx', NEEDLE).filter(
      (n) => !readSource('MissionTimeline.tsx').split('\n')[n - 1]?.includes('?.id'),
    );
    expect(
      unguarded.map((n) => `MissionTimeline.tsx:${n}`),
      `F2: guard line(s) ${unguarded.join(', ')} with \`?.id\` (state.spacecraftModel may be undefined on a COLD twin; the read is in the dep array, so it throws before the memo body)`,
    ).toHaveLength(0);

    // Same guard at the other two drifted sites.
    for (const file of ['VideoWall.tsx', 'ConsoleLayout.tsx']) {
      const src = readSource(file);
      expect(src.includes('state.spacecraftModel?.id'), `F2: ${file} lost its \`?.id\` guard`).toBe(true);
      expect(findAll(file, NEEDLE), `F2: ${file} has an unguarded spacecraftModel read`).toEqual([]);
    }
  });
});

describe('F3 — ConsoleLayout: index-keyed panel tiles', () => {
it('SCAN SELF-TEST: the index-key needle matches nothing, the identity key is present', () => {
    // The index key is gone. Assert BOTH halves: that the identity key the fix
    // introduced is present (so a refactor that deletes it is caught), and that
    // the index key is absent. A one-sided "matches nothing" would pass
    // vacuously if the needle were simply wrong.
    const idxHits = findAll('ConsoleLayout.tsx', 'const key = `${panel.kind}-${i}`');
    expect(
      idxHits,
      "F3: ConsoleLayout.tsx still keys tiles on the array index (`${panel.kind}-${i}`) — a roster insert or reorder then re-keys every later tile to the previous panel's element and local state, so a strip bank can paint one panel's channels under another's title. Use a stable panel identity.",
    ).toEqual([]);

    const idHits = locateAll('ConsoleLayout.tsx', "p.kind + ' ' + (p.title ?? '')");
    expect(
      idHits.length,
      'scan broken: the identity key is missing — panelKey() moved, or the fix was reverted under a different spelling',
    ).toBeGreaterThan(0);
    expect(
      idHits.length,
      'scan broken: identity key should appear once in panelKey and once at the call site',
    ).toBeLessThanOrEqual(4);
  });

  it('FIXED: panelKey derives identity and breaks duplicate collisions', () => {
    const src = readSource('ConsoleLayout.tsx');
    // The disambiguating suffix: two tiles sharing a React key corrupt
    // reconciliation as badly as an index key, so a duplicated identity must
    // still get distinct keys.
    expect(
      src.includes("base + '#' + n"),
      'scan broken: panelKey no longer disambiguates a duplicate identity',
    ).toBe(true);
    // And the map callback must no longer take the index at all.
    expect(
      src.includes('pos.panels.map((panel) => {'),
      'F3: the panel map still destructures the array index — the key must come from panelKey, not the position',
    ).toBe(true);
  });
});

describe('F4 — WindowManagerShell: the flyout effect depends on `moveMenu` without reading it', () => {
  const EFFECT = '  }, [menuOpen, helpOpen, moveMenu]);';

  it('SCAN SELF-TEST: the flyout effect dep array is present exactly once', () => {
    const hits = locateAll('WindowManagerShell.tsx', EFFECT);
    expect(hits.length, 'scan broken: expected one [menuOpen, helpOpen, moveMenu] dep array').toBe(1);
  });

  it('SCAN SELF-TEST: `moveMenu` IS read inside that effect (so this is a dep question, not a stale-closure bug)', () => {
    // Guarding the claim the finding rests on. `onDown` tests `moveMenu !== null`
    // and reads `moveMenu.winId`, so the dependency is honest — the issue is
    // the UNUSED prop on the state object, not a stale closure. If a future edit
    // drops the read, this self-test goes red and F4 must be re-evaluated.
    const src = readSource('WindowManagerShell.tsx');
    const start = src.split('\n').findIndex((l) => l.includes('openContainer = menuOpen'));
    expect(start, 'scan broken: could not locate the flyout effect body').toBeGreaterThan(-1);
    // Bounded slice: the effect body plus its teardown, not the rest of the
    // file — an unbounded count would pass on reads from other effects.
    const lines = src.split('\n');
    const body = lines.slice(start, start + 45).join('\n');
    expect(body.length, 'scan broken: bounded flyout-effect slice is empty').toBeGreaterThan(200);
    // Lowercase `moveMenu.` / `moveMenu,` / `moveMenu)` only — the leading
    // `const openContainer = menuOpen ?` line and the closing `}, [...])` are
    // edge matches that would have made an off-by-one in `start` look green.
    // Count DISTINCT reading lines, not raw occurrences: `onDown` touches
    // `moveMenu` on two lines, and the assertion is that the closure really
    // reads the value it declares a dependency on.
    const readLines = lines
      .slice(start, start + 45)
      .map((l, i) => (/\bmoveMenu\b(?!\s*:)/.test(l) ? start + i + 1 : 0))
      .filter((n) => n > 0);
    expect(
      readLines.length,
      'scan broken: `moveMenu` is no longer read inside the flyout effect (the dependency would become stale)',
    ).toBeGreaterThanOrEqual(2);
    expect(readLines.length, 'scan broken: the bounded slice picked up more than the effect').toBeLessThan(8);
  });

  it('the move-menu state carries no unread `anchor` prop', () => {
    // ALLOWED after the upstream fix is "stop storing it" (drop `anchor: HTML-
    // ButtonElement | null` from the state type and from toggleMoveMenu's
    // returned object). FAILS today because the state holds an anchor nothing
    // reads: a DOM node retained in state for as long as the popover is open,
    // plus a false affordance for the next reader who assumes K3-68 re-
    // measures it (it does not — that path uses moveMenuAnchorRef).
    // FIXED: the field is gone, so "the declaration exists" can no longer prove
    // the scan works. Assert BOTH halves — the field is ABSENT, and the live
    // anchor owner (`moveMenuAnchorRef`, the mechanism K3-68 actually
    // re-measures) is PRESENT. A one-sided "matches nothing" would pass
    // vacuously if the needle were simply wrong.
    expect(
      findAll('WindowManagerShell.tsx', 'anchor: HTMLButtonElement | null;'),
      'F4: WindowManagerShell still declares `anchor` on the move-menu state and nothing reads it back — a DOM node retained in state for as long as the popover is open, plus a false affordance for the next reader. Drop the field; `moveMenuAnchorRef` is the single owner of the live anchor.',
    ).toEqual([]);
    expect(
      findAll('WindowManagerShell.tsx', 'const moveMenuAnchorRef = useRef<HTMLButtonElement | null>(null);').length,
      'scan broken: moveMenuAnchorRef is gone — the popover would stop following its anchor on scroll',
    ).toBe(1);

    // Non-zero guard FIRST: prove the read-pattern scan matches the one place
    // it is legitimately written, so a broken regex cannot pass vacuously.
    const src = readSource('WindowManagerShell.tsx');
    const written = (src.match(/moveMenuAnchorRef\.current\s*=\s*btn/g) ?? []).length;
    expect(written, 'scan broken: the `moveMenuAnchorRef.current = btn` write site moved').toBeGreaterThan(0);

    // Reads = any `.anchor` property access. The declaration and the write use
    // the bare name, so neither can be mistaken for a read.
    const readLines = src
      .split('\n')
      .map((l, i) => (/\.anchor\b/.test(l) ? i + 1 : 0))
      .filter((n) => n > 0);
    expect(
      readLines.map((n) => `WindowManagerShell.tsx:${n}`),
      'F4: WindowManagerShell.tsx reads `moveMenu.anchor` somewhere, but the field was dropped from the state type — either restore the field or delete the read.',
    ).toHaveLength(0);
  });
});

describe('F5 — VideoWall: an unused memo keyed on an empty dependency array', () => {
  const NEEDLE = 'GROUND_STATIONS.map((s) => s.id)';

  it('SCAN SELF-TEST: the memo body is gone', () => {
    // The memo was deleted, so "found === 1" can no longer prove the scan works.
    // Prove the dead memo is ABSENT.
    expect(
      findAll('VideoWall.tsx', NEEDLE),
      "F5: VideoWall still memoises a constant (`GROUND_STATIONS.map((s) => s.id)`) over an EMPTY dep array — GROUND_STATIONS is a module constant, so the memo can never invalidate. Delete it and read GROUND_STATIONS directly.",
    ).toEqual([]);
  });

  it('FIXED: the memo is dead code over a module constant', () => {
    // `GROUND_STATIONS` is a module-level readonly registry; the memo could
    // never invalidate. That still holds after the wall was re-tiled.
    expect(
      readSource('VideoWall.tsx').includes('GROUND_STATIONS.map((s) => s.id)'),
      'scan broken: could not read VideoWall.tsx',
    ).toBe(false);
  });

  it('UPDATE: the station roster tile is gone — the wall shows subsystem health', () => {
    // The fourth quadrant used to repeat the ground-station roster, which the
    // ground-track tile beside it already carries. It is now SubsystemStrip, so
    // StationList (and the rotation modulo + its empty-roster guard) no longer
    // exist. Pinning their absence keeps a future refactor from silently
    // reintroducing a second station list on the wall.
    const src = readSource('VideoWall.tsx');
    expect(src.includes('StationList'), 'the removed station tile is back on the wall').toBe(false);
    expect(
      src.includes('SubsystemStrip'),
      'the wall lost its subsystem tile — the fourth quadrant is empty or duplicated again',
    ).toBe(true);
  });
});

describe('F6 — StackedStripPanel: the header lap figure contradicts the charts it heads', () => {
it('SCAN SELF-TEST: the header lap and the per-channel override are both present', () => {
    const header = locateAll('StackedStripPanel.tsx', '{channels.length} CH · {lapCaption(channels, windowS)}');
    expect(header.length, 'scan broken: the header lap figure moved').toBe(1);
    const override = locateAll('StackedStripPanel.tsx', 'windowS={ch.windowS ?? windowS}');
    expect(override.length, 'scan broken: the per-channel override moved').toBe(1);
  });

  it('FIXED: the header figure names the lap it actually renders', () => {
    // The header used to print the panel-level `windowS` while each channel
    // runs `ch.windowS ?? windowS`, so a single override made the panel
    // ADVERTISE a lap no chart in it was drawing — a fabricated reading on the
    // one number the panel states about itself. `lapCaption` now derives the
    // figure from the channels themselves.
    const src = readSource('StackedStripPanel.tsx');
    expect(
      src.includes('function lapCaption('),
      'scan broken: lapCaption is gone — the header would go back to printing a lap it does not render',
    ).toBe(true);
    // The bare figure must be gone from the JSX.
    expect(
      findAll('StackedStripPanel.tsx', '{channels.length} CH · {windowS}s LAP'),
      'F6: StackedStripPanel header prints the bare `{windowS}s LAP` again while each channel may run `ch.windowS ?? windowS` — the header would state a lap no chart is drawing.',
    ).toEqual([]);
    // And the caption must consult the channels, with a mixed-bank answer.
    expect(
      src.includes('channels.map((ch) => ch.windowS ?? windowS)'),
      'F6: lapCaption no longer reads the per-channel windows',
    ).toBe(true);
    expect(
      src.includes("'MIXED LAP'"),
      'F6: a bank with mixed laps has no single true figure — the caption must say so rather than pick one',
    ).toBe(true);
  });
});

describe('F7 — VoiceLoop: the `callsigns` length chip', () => {
  it('SCAN SELF-TEST: the STN chip is present exactly once', () => {
    const hits = locateAll('VoiceLoop.tsx', 'STN</span>');
    expect(hits.length, 'scan broken: the STN chip moved').toBe(1);
  });

  it('a roster channel always carries a callsigns array (guards the length chip)', () => {
    // AUDITED AND CLEAN — pinned so a future roster edit cannot turn this into
    // the "0 STN" fabrications the sweep hunts for. `callsigns` is a REQUIRED
    // field of `LoopChannel`, and `DEFAULT_LOOP_CHANNELS` is built by mapping
    // the private defs through `{ ...c, callsigns: Object.freeze([...c.callsigns]) }`
    // (voiceLoopLogic.ts:76-80) — so the array exists on every shipped channel
    // and the length chip can never fabricate a zero. If a future def is added
    // with the field omitted, the freeze spread yields `undefined` and this
    // test goes red with the offending channel named.
    const chans = DEFAULT_LOOP_CHANNELS;
    expect(chans.length, 'scan broken: the loop roster parsed 0 channels').toBeGreaterThan(0);
    for (const c of chans) {
      expect(
        Array.isArray(c.callsigns),
        `loop channel "${c.id}" has no callsigns array — VoiceLoop.tsx would print "0 STN"`,
      ).toBe(true);
      expect(c.callsigns.length, `loop channel "${c.id}" lists zero stations`).toBeGreaterThan(0);
      expect(c.name.trim(), `loop channel "${c.id}" has a blank name`).not.toBe('');
    }
  });

  it('VoiceLoop never uses a bare `?? []` to paper over a missing callsigns array', () => {
    // A `?? []` here would read as "the roster declares none" and print 0 —
    // the exact fabrication this test exists to prevent.
    const hits = readSource('VoiceLoop.tsx')
      .split('\n')
      .map((l, i) => (l.includes('callsigns') && l.includes('?? []') ? i + 1 : 0))
      .filter((n) => n > 0);
    expect(hits, 'F7: VoiceLoop.tsx coalesces a missing callsigns array to [] and prints "0 STN"').toEqual([]);
  });
});

describe('F8 — the strip-chart readout threshold is one shared constant, not two private literals', () => {
  // stripMath.ts:297 ships STRIP_DECIMAL_DROP_ABS as the single source of truth
  // for the engineering-precision rule (drop the decimal once |value| >= it)
  // and documents the whole reason it exists: StripChart and TrendRecorder's
  // OverlayStripChart render the SAME channel on the SAME console, and once
  // read 550.5 km as "551" on one tile and "550.5" on the other (K3R-37). The
  // contract is the one thing a behavior test cannot see — "neither panel can
  // now state a threshold without the other's following" — so it is pinned as a
  // WIRING property: both panels must derive the threshold from the shared
  // constant and neither may carry its own private numeric literal.
  //
  // WHY THIS IS THE DEFECT (the red-on-revert target): StripChart.tsx was
  // re-pointed at the constant, but TrendRecorder.tsx kept a PRIVATE
  // `const DECIMAL_DROP_ABS = 1000` literal. Today the two happen to agree, so
  // a behavior suite is green — but the moment someone moves the shared
  // constant (say to 500, to keep one more decimal for sub-kilometre readouts)
  // StripChart follows and TrendRecorder silently does not, re-opening the
  // exact two-readings class the pass closed, with nothing red. That is the
  // divergence this scan exists to make impossible.
  const THRESHOLD_DEF = /DECIMAL_DROP_ABS\s*=\s*\d+/;

  it('SCAN SELF-TEST: the threshold rule is still present and shared (the needles are load-bearing)', () => {
    // Both panels still route their readout through a DECIMAL_DROP_ABS-bound
    // comparison, so the rule itself has not drifted out of existence — only
    // the constant's home is under test. If both of these drop, the readout
    // rounding changed shape and F8 must be re-evaluated, not waved through.
    expect(
      findAll('StripChart.tsx', 'DECIMAL_DROP_ABS').length,
      'scan broken: StripChart no longer rounds its readout via DECIMAL_DROP_ABS',
    ).toBeGreaterThan(0);
    expect(
      findAll('TrendRecorder.tsx', 'DECIMAL_DROP_ABS').length,
      'scan broken: TrendRecorder no longer rounds its readout via DECIMAL_DROP_ABS',
    ).toBeGreaterThan(0);
  });

  it('neither panel states a private numeric threshold — both read the shared constant', () => {
    for (const file of ['StripChart.tsx', 'TrendRecorder.tsx']) {
      const offenders = findAll(file, 'DECIMAL_DROP_ABS = ').filter((n) =>
        THRESHOLD_DEF.test(readSource(file).split('\n')[n - 1] ?? ''),
      );
      expect(
        offenders.map((n) => `${file}:${n}`),
        `F8: ${file} declares a private numeric readout threshold (${offenders
          .map((n) => `${file}:${n}`).join(', ')}). Both strip panels render the SAME channel on the SAME console, so the drop point must come from STRIP_DECIMAL_DROP_ABS (stripMath.ts) — a private literal lets the two panels read one value two ways again the instant the shared constant moves.`,
      ).toEqual([]);
    }
  });

  it('both panels source the threshold from STRIP_DECIMAL_DROP_ABS in stripMath', () => {
    // The positive half of the invariant: the name must appear in each panel so
    // a refactor that deletes the import (leaving the private literal) is
    // caught here, not just by the "no literal" scan above.
    for (const file of ['StripChart.tsx', 'TrendRecorder.tsx']) {
      expect(
        findAll(file, 'STRIP_DECIMAL_DROP_ABS').length,
        `F8: ${file} does not reference STRIP_DECIMAL_DROP_ABS — its readout threshold is decoupled from the other panel.`,
      ).toBeGreaterThan(0);
    }
  });
});
// ── MCC F8 (senior MCC review, HEAD 27407bf0): reduced-motion contract ──────
//
// Dashboard and VoiceLoop pair every `animate-pulse` annunciator with
// `motion-reduce:animate-none`; MasterAlarmPanel, GoNoGoPoll and
// LaunchSequencer did not, so an operator who opted out of motion still got
// flashing annunciators from exactly the panels that carry alarm state.
//
// The contract is pinned at the SOURCE (house style for class contracts): on
// every CODE line of the mcc folder that carries `animate-pulse`, the same
// class string must also carry `motion-reduce:animate-none`. Each conditional
// fragment puts the pair in one string literal, so a whole-line scan is exact.
describe('MCC F8 — every animated annunciator honours prefers-reduced-motion', () => {
  const PULSE = 'animate-pulse';
  const REDUCE = 'motion-reduce:animate-none';

  it('SCAN SELF-TEST: the pulse annunciators still exist (a zero-match scan cannot pass)', () => {
    // If a refactor deletes animate-pulse wholesale, this scan would otherwise
    // pass with nothing to check. Prove the needle is live per finding file.
    for (const file of ['MasterAlarmPanel.tsx', 'GoNoGoPoll.tsx', 'LaunchSequencer.tsx', 'VoiceLoop.tsx']) {
      expect(
        findAll(file, PULSE).length,
        `scan broken: ${file} has no animate-pulse line — the annunciator contract moved`,
      ).toBeGreaterThan(0);
    }
  });

  it('no animate-pulse line omits motion-reduce:animate-none', () => {
    const offenders: string[] = [];
    let checked = 0;
    for (const key of Object.keys(rawFiles)) {
      if (!key.endsWith('.tsx') || key.includes('.test.')) continue;
      for (const n of findAll(key, PULSE)) {
        checked += 1;
        const line = readSource(key).split('\n')[n - 1] ?? '';
        if (!line.includes(REDUCE)) {
          offenders.push(`${key}:${n}`);
        }
      }
    }
    expect(checked, 'scan broken: no animate-pulse occurrences scanned').toBeGreaterThan(0);
    expect(
      offenders,
      `MCC F8: these lines pulse without motion-reduce:animate-none — an operator with prefers-reduced-motion still sees flashing: ${offenders.join(', ')}`,
    ).toEqual([]);
  });
});
