/**
 * W59 — types/ integrity suite.
 *
 * `src/types/` is where a type can lie quietly: a declaration that promises
 * something the runtime cannot deliver compiles fine and then corrupts a
 * downstream number. These are the cheapest files in the repo to check (pure,
 * no jsdom) and the highest blast radius, so they get real assertions.
 *
 * THE SOURCE-SCAN HAZARD, stated up front because it bit this repo three times:
 * a source-text scan that matches nothing PASSES VACUOUSLY. Two agents shipped
 * false-green tests that way — one because a CRLF split broke a closer match,
 * one because a `^const` anchor missed `export const` and reported ZERO matches
 * while the suite went green. Every scan below therefore (a) normalises line
 * endings, (b) avoids line-start anchors, and (c) asserts a NON-ZERO match
 * count so a broken scan FAILS LOUDLY as "scan broken" instead of passing.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_AAR_BASELINE } from './satellite';
import { isConsolePositionId, CONSOLE_POSITION_IDS } from './console';

/**
 * W59 — source text is read through Vite's `?raw` import, NOT `node:fs`.
 *
 * A test living under `src/` is compiled by BOTH tsconfigs: `tsconfig.app.json`
 * (`"types": ["vite/client"]`) and `tsconfig.tests.json` (`["vite/client",
 * "node"]`). Only the latter has Node's types, so importing `node:fs` fails
 * `tsc -b` with TS2591 — a failure the tests-only typecheck never reveals.
 * `src/components/d43ModalChromeContract.test.tsx` carries exactly that error
 * today, which is how this trap is easy to miss.
 *
 * `import.meta.glob` is bundler-native, needs no @types/node, and is already
 * the established idiom here (see src/scenarios/scenarioLibrary.ts).
 */
const rawFiles = import.meta.glob(['./satellite.js.d.ts', './satellite.ts'], {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

/** Read a source file by its glob key suffix, failing loudly if the key vanished. */
function read(key: string): string {
  const hit = Object.entries(rawFiles).find(([k]) => k.endsWith(key));
  if (!hit) {
    throw new Error(
      `scan broken: no ?raw import matched "${key}". Keys present: ${JSON.stringify(Object.keys(rawFiles))}`,
    );
  }
  return hit[1];
}

/** CRLF-safe: the repo's checked-out files have been seen with both endings. */
const norm = (s: string): string => s.replace(/\r\n/g, '\n');

/**
 * W69-B — read the INSTALLED satellite.js package, not this directory.
 *
 * Resolution goes through `import.meta.glob` on an explicit
 * `../../node_modules/...` specifier. That is deliberate on two counts:
 *
 *  1. NO NODE TYPES. This file compiles under `tsconfig.app.json`
 *     (`types: ["vite/client"]`) as well as `tsconfig.tests.json`, so
 *     `node:fs`/`node:path` are TS2591 here (see the ?raw note above). Vite's
 *     glob is bundler-native and needs neither.
 *  2. IT CANNOT MATCH NOTHING SILENTLY — the hazard this whole file is
 *     written around. `nodeModuleRaw()` throws by name when a key is absent,
 *     so a resolution failure surfaces as "scan broken" rather than as a
 *     passing assertion over an empty object.
 */
const SATELLITE_JS_PKG_KEY = '../../node_modules/satellite.js/package.json';

/** satellite.js@7.1.0's declared types entry point. Globbed as well so its
 *  EXISTENCE can be asserted, not merely its name inside the manifest. */
const SATELLITE_JS_TYPES_KEY = '../../node_modules/satellite.js/dist/index.d.ts';

// NOTE the two literal specifiers: `import.meta.glob` patterns must be string
// literals for Vite to transform them at build time — an array built from
// variables fails the transform with "invalid glob import syntax" (verified:
// that is a hard transform error, not a silent no-match).
const nodeModuleFiles = import.meta.glob(
  ['../../node_modules/satellite.js/package.json', '../../node_modules/satellite.js/dist/index.d.ts'],
  {
    query: '?raw',
    import: 'default',
    eager: true,
  },
) as Record<string, string>;

/** SCAN SELF-TEST: the package glob must have matched, and matched a bounded slice. */
function assertNodeModuleScanWorks(): void {
  const found = Object.keys(nodeModuleFiles);
  if (found.length === 0) {
    throw new Error(
      'scan broken: the node_modules glob matched ZERO files — every satellite.js ' +
        'packaging assertion in this file would now pass vacuously.',
    );
  }
  // Bounded slice: a glob that matched something unexpected fails loudly here
  // rather than quietly asserting against the wrong file.
  expect(found.length).toBeLessThan(10);
  expect(found).toContain(SATELLITE_JS_PKG_KEY);
}

function nodeModuleRaw(key: string): string {
  assertNodeModuleScanWorks();
  const hit = nodeModuleFiles[key];
  if (hit === undefined) {
    throw new Error(
      `scan broken: no ?raw import matched "${key}". Keys present: ${JSON.stringify(
        Object.keys(nodeModuleFiles),
      )}`,
    );
  }
  return hit;
}

/**
 * Strip comments before scanning.
 *
 * My first version of this suite scanned the RAW file and passed even after I
 * deliberately broke the declaration — because the W59 header comment quotes
 * `declare module 'satellite.js'` in prose, so the scan matched the
 * DOCUMENTATION rather than the code. That is the vacuous-pass trap in its
 * purest form, committed by me, caught by verifying the test could fail.
 *
 * Stripping block and line comments first is what makes "the declaration is
 * really there" a claim about CODE. It also means these assertions stay honest
 * as the header comment is reworded.
 */
const stripComments = (s: string): string =>
  norm(s).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');

describe('satellite.js types come from the package, not a local shadow', () => {
  // W59 (follow-up): this block previously asserted the OPPOSITE — that
  // `src/types/satellite.js.d.ts` exists and declares the module ambiently.
  // That file has since been REMOVED, because it was shadowing satellite.js's
  // own bundled types and had drifted from them.
  //
  // The drift was not cosmetic. The package declares:
  //     propagate(satrec, date): PositionAndVelocity | null
  // and the local copy declared it non-nullable, so every caller had to defend
  // against a null the type promised could not happen. That in turn is what
  // forced `src/sim/orbitPropagator.ts` to carry `typeof positionEci ===
  // 'boolean'` guards — code written to satisfy a `| boolean` arm the library
  // never actually produces. Deleting the copy lets the real types apply.
  //
  // The assertion below is the INVERSE of what this block used to assert, and
  // it keeps the anti-vacuity discipline the rest of this file uses: the glob
  // is read, and a MISSING file is the expected PASS condition — asserted
  // positively, so a scan that silently stops matching (the hazard that has
  // bitten this repo three times) fails rather than passing for the wrong
  // reason.
  const keys = Object.keys(rawFiles);

  it('SCAN SELF-TEST: the glob is readable and non-empty (fails if the scan breaks)', () => {
    expect(keys.length).toBeGreaterThan(0);
    expect(keys).toContain('./satellite.ts');
  });

  it("no local satellite.js.d.ts shadows the bundled package types", () => {
    // A file at this path is an ambient `declare module 'satellite.js'`, and an
    // ambient declaration takes precedence over node_modules. Its return here
    // is the CORRECT outcome — assert it directly rather than tolerating it.
    const shadow = keys.find((k) => k.endsWith('satellite.js.d.ts'));
    expect(
      shadow,
      'a local satellite.js.d.ts reappeared — it shadows satellite.js@7.1.0 dist/index.d.ts and has already drifted from it',
    ).toBeUndefined();
  });

  it('the package really does ship its own types (so removing the copy was safe)', () => {
    // THIS ASSERTION USED TO BE A TAUTOLOGY, and the coordinator's W69-B report
    // is the reason it is not one any more.
    //
    // The old body was `expect(keys.some((k) => k.endsWith('satellite.js.d.ts'))).toBe(false)`
    // — the SAME predicate as the test above it. `keys` comes from an
    // `import.meta.glob` scoped to `src/types/` and matching two literal
    // filenames, so it has ZERO visibility into node_modules: it could only ever
    // answer "is the local file still absent". Both tests therefore asserted the
    // same file's continued absence, and NEITHER would go red if satellite.js
    // stopped shipping types altogether — which is precisely the hazard the
    // test's own comment names ("had satellite.js shipped no types, removing
    // the local file would have left `import * as satellite from 'satellite.js'`
    // untyped, not better typed").
    //
    // So this now READS THE PACKAGE. The test name is the claim again.
    //
    // Type-resolving a package.json without @types/node is the whole
    // implementation problem: this file is compiled by `tsconfig.app.json`
    // (`types: ["vite/client"]`) as well as `tsconfig.tests.json`, so
    // `node:fs`/`node:path` are unavailable (TS2591) — see the ?raw note above.
    // `?raw` on a JSON file is not JSON-parsed by Vite, and the glob is
    // restricted to this directory, so neither reaches node_modules either.
    //
    // The resolution below therefore uses `import.meta.resolve`-free, specifier-
    // relative resolution through Vite's own `?raw` glob over a path that is
    // declared as an EXTERNAL dependency: `import.meta.glob` with a `../../
    // node_modules/...` pattern is resolved by Vite at build time, needs no Node
    // types, and — critically — CANNOT match nothing silently, which is
    // asserted below.
    const pkgRaw = nodeModuleRaw(SATELLITE_JS_PKG_KEY);
    const pkg = JSON.parse(pkgRaw) as {
      name?: string;
      version?: string;
      types?: string;
      typings?: string;
      exports?: Record<string, Record<string, string> | string>;
    };

    // Bound 1: we actually read satellite.js's manifest, not some other file.
    expect(pkg.name, 'resolved a different package than satellite.js').toBe('satellite.js');

    // Bound 2: the resolved slice is real — a manifest with no version could not
    // be the one we resolved.
    expect(typeof pkg.version, 'satellite.js package.json has no version').toBe('string');

    // The declared types entry point, covering both the classic `types`/`typings`
    // fields and the modern `exports["."].types` condition. satellite.js@7.1.0
    // sets BOTH, but only requiring one keeps the test honest across a release
    // that publishes one spelling only.
    const rootCondition =
      typeof pkg.exports?.['.'] === 'string' ? undefined : pkg.exports?.['.']?.['types'];
    const declaredTypes = pkg.types ?? pkg.typings ?? rootCondition;

    expect(
      declaredTypes,
      'satellite.js@' +
        String(pkg.version) +
        ' declares no `types`/`typings` and no exports["."].types condition. ' +
        'Deleting the local src/types/satellite.js.d.ts was then NOT safe: every ' +
        "`import * as satellite from 'satellite.js'` in src/sim/orbitPropagator.ts " +
        'and src/sim/orbitPropagator consumers is now UNTYPED (implicit any), which ' +
        'is exactly the silent type-truth regression this test exists to prevent.',
    ).toBeTypeOf('string');

    // A `types` entry that is not a .d.ts is the same failure wearing a disguise
    // (a .js or a directory), so require the declaration file extension.
    expect(String(declaredTypes).endsWith('.d.ts'), 'types entry is not a .d.ts: ' + String(declaredTypes)).toBe(
      true,
    );

    // AND THE FILE IT NAMES MUST ACTUALLY EXIST AND BE READABLE. A manifest can
    // point `types` at a file that was never published — the declaration above
    // would then be satisfied by a string while every `import * as satellite
    // from 'satellite.js'` silently degrades to `any`. This is the step the
    // original tautology could not take at all.
    const declaredBase = String(declaredTypes).replace(/^\.\//, '').replace(/^dist\//, '');
    expect(
      declaredBase,
      'could not reduce the declared types path to a package-relative filename: ' +
        String(declaredTypes),
    ).toBe('index.d.ts');
    // Resolved against the installed package, this is the file the compiler
    // actually loads for the bare specifier.
    const typesSource = nodeModuleRaw(SATELLITE_JS_TYPES_KEY);
    expect(
      typesSource.length,
      'satellite.js@' +
        String(pkg.version) +
        ' declares ' +
        String(declaredTypes) +
        ' but that file is empty or unreadable — the import would be untyped.',
    ).toBeGreaterThan(0);
    // A real .d.ts is TypeScript declarations, not a re-export of nothing: it
    // declares at least one exported module member.
    expect(
      /export\s+(declare\s+)?(const|function|class|interface|type|\*)/.test(typesSource),
      'satellite.js dist/index.d.ts declares no exported members — the import is untyped.',
    ).toBe(true);
  });
});

describe('DEFAULT_AAR_BASELINE — self-reported planning estimate', () => {
  it('keeps the agreed numbers (95 expert / 165 average)', () => {
    expect(DEFAULT_AAR_BASELINE.expert_time_seconds).toBe(95);
    expect(DEFAULT_AAR_BASELINE.average_operator_time_seconds).toBe(165);
  });

  it('carries the planning_estimate qualifier so no render path can present it as measured', () => {
    // Dropping `basis` is how a planning estimate silently becomes a
    // measurement claim. It is load-bearing, not decoration.
    expect(DEFAULT_AAR_BASELINE.basis).toBe('planning_estimate');
  });

  it('is readonly at the type level (as const), so a consumer cannot mutate the shared baseline', () => {
    expect(DEFAULT_AAR_BASELINE).toBeTypeOf('object');
    // `as const` is a compile-time guarantee; at runtime we assert the values
    // are primitives (nothing here is a nested object a consumer could edit
    // in place and poison every later reader).
    for (const v of Object.values(DEFAULT_AAR_BASELINE)) {
      expect(typeof v).not.toBe('object');
    }
  });

  it('AARRecord.baseline keeps basis OPTIONAL, so a pre-W59 record cannot break the canonical hash', () => {
    // Documented intent in satellite.ts: absent `basis` drops the key rather
    // than serialising null, keeping canonical JSON byte-identical and every
    // already-issued certificate hash verifying. If someone makes it required,
    // that guarantee is gone — so assert the type shape via the source text,
    // comment-stripped so this is a claim about CODE.
    const sat = stripComments(read('satellite.ts'));
    expect(sat).toContain("basis?: 'planning_estimate'");
    expect(sat.match(/basis\?:/g) ?? [], 'scan broken: optional basis field not found').toHaveLength(1);
  });
});

describe('isConsolePositionId — deep-link guard', () => {
  it('accepts exactly the canonical roster ids', () => {
    for (const id of CONSOLE_POSITION_IDS) {
      expect(isConsolePositionId(id)).toBe(true);
    }
  });

  it('is case-SENSITIVE, so ?console=eps falls back to FLIGHT rather than resolving', () => {
    // Documented contract in console.ts: "canonical upper-case, case-sensitive —
    // unknown and lower-cased input must fall back to FLIGHT, not be accepted".
    expect(isConsolePositionId('eps')).toBe(false);
    expect(isConsolePositionId('Eps')).toBe(false);
  });

  it('rejects unknown, empty and whitespace-padded ids (no trimming)', () => {
    for (const bad of ['', ' ', ' FLIGHT', 'FLIGHT ', 'UNKNOWN', 'flight\n']) {
      expect(isConsolePositionId(bad)).toBe(false);
    }
  });

  it('rejects prototype keys — the guard must be an allowlist, not a property lookup', () => {
    // `includes` on a fixed array is an allowlist; a `value in CONSOLE_...`
    // implementation would let 'constructor' and '__proto__' through, which
    // for a URL parameter is a real (if minor) injection surface.
    for (const bad of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      expect(isConsolePositionId(bad)).toBe(false);
    }
  });
});