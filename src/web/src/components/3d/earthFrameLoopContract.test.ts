/**
 * W59 — SOURCE CONTRACT for the two 3D files whose frame loops jsdom cannot drive.
 *
 * `OrbitalMotionRig.tsx` and `RealisticSpaceEnvironment.tsx` are ~90 % `useFrame`
 * bodies, and vitest has no WebGL and no R3F scheduler here, so the arithmetic
 * inside them cannot be executed — only read. This is the repo's established
 * second prong (the same idiom as tests/unit/satelliteViewerFrameContract.test.ts,
 * faultParameterContract.test.ts and five other suites).
 *
 * MANDATORY DISCIPLINE — this repo has been burned three times by vacuous source
 * scans, so every negative assertion below is preceded by a POSITIVE assertion
 * that the anchor was actually found. `sliceUntil` THROWS rather than returning
 * '' when its anchor moves, and the file-read itself asserts the two files are
 * non-trivial. A regex that matches nothing therefore fails loudly as
 * "scan broken" instead of passing as "no violations found".
 *
 * What is pinned here is the part the extracted `.ts` siblings cannot see: the
 * CALL-SITE wiring. The maths is verified numerically in earthFrameMath.test.ts,
 * orbitalMotionPhase.test.ts and groundStationFootprint.test.ts; these assertions
 * verify that the component still ROUTES through them and that the guards the
 * maths depends on are actually present at the call site.
 */
import { describe, it, expect } from 'vitest';
// W59: `?raw` is the folder's established convention for source-contract reads
// (see GuidanceVectorsSun.test.ts / satelliteModelFrameContract.test.ts) and is
// strictly better here than `readFileSync(resolve(process.cwd(), ...))`: it needs
// no node types — which matters because `tsconfig.app.json` includes ALL of `src`
// with `types: ["vite/client"]`, so a `node:fs` import inside `src/**` breaks
// `npx tsc -b` — and it fails at BUILD time if the file moves, rather than at
// test time.
import rigSrc from './OrbitalMotionRig.tsx?raw';
import envSrc from './RealisticSpaceEnvironment.tsx?raw';

const read = (name: string, text: string): string => {
  // A zero-length read means the path moved and every assertion below would pass
  // vacuously. Fail at module load instead.
  if (text.length < 500) {
    throw new Error(`source scan broken: ${name} read only ${text.length} bytes`);
  }
  return text;
};

/**
 * Strip `//` line comments and `/* ... *\/` block comments (shader source
 * included) before any negative source scan.
 *
 * W59: without this the assertions lie in both directions. A PROSE mention of
 * `.normalize()` inside a W59 comment made "no inline normalize" fail even
 * though the code was already migrated; worse, a future comment could have
 * made an invariant PASS by naming the offending symbol. The code under test
 * is the code that executes, not the prose describing it.
 */
const stripComments = (src: string): string =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split(/\r?\n/)
    .map((line) => {
      // Keep string-literal contents intact: only cut at a `//` that is not
      // inside a quote on this line. While in a string, a `\` escapes the
      // NEXT character (`\'` must not close the string) — otherwise the
      // quote state flips, a later `//` inside the same string reads as a
      // comment start, and the rest of the line (bad literal included) is
      // truncated away before any negative scan sees it.
      let inS = false, inD = false, inT = false, inR = false, inClass = false;
      // Template state needs a `${}` stack, not a bare toggle: a backtick
      // opens a template only in code mode and closes it only in
      // template-text mode; `${` pushes code mode and its matching `}` (at
      // brace depth 0 for that frame) pops back to template text. Without
      // the stack, a nested template's closing backtick flipped inT off
      // while still inside the outer template, so a `//` in the outer tail
      // read as a comment start and truncated the line unseen.
      // Regex literals need state too: a `/` in regex-capable position
      // (after an operator/punctuator or a keyword like `return`) opens a
      // regex in which `//` is literal text, `\` escapes the next char and
      // `/` inside `[...]` does not close it. Division (`a / b`, `) / c`)
      // never opens one. This is a heuristic scanner, not a parser — the
      // pins below cover the probed truncations.
      //
      // KNOWN LIMITATION (pinned below, not fixed here): REGEX_AFTER
      // deliberately excludes `)` and `}` — adding `)` would misread
      // division (`(a+b)/c`) as a regex — so a regex literal directly
      // after `)` or `}` is NOT recognised: its `//` reads as a comment
      // start and the rest of the line is truncated unseen (the same
      // false-green shape as the earlier pins). Exposure in the scanned
      // file is currently nil: grep-verified, its only `)`-then-`/`
      // sites (RealisticSpaceEnvironment.tsx:182, :748) are divisions,
      // and it has no `}/` regex site — if that changes, this limitation
      // becomes a live hole and the scanner needs a real parser.
      const interpStack: number[] = [];
      let prevSig = '';
      let prevWord = '';
      const REGEX_AFTER = '(,=:[!&|?{;+-*%<>^~';
      const REGEX_AFTER_WORD = new Set([
        'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete',
        'void', 'yield', 'await', 'case', 'do', 'else',
      ]);
      for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (c === '\\' && (inS || inD || inT || inR)) { i++; continue; }
        if (inR) {
          if (c === '[') inClass = true;
          else if (c === ']') inClass = false;
          else if (c === '/' && !inClass) inR = false;
          continue;
        }
        if (inT) {
          if (c === '`') inT = false;
          else if (c === '$' && line[i + 1] === '{') {
            interpStack.push(0);
            inT = false;
            i++; // consume the `{` of `${`
          }
          continue;
        }
        if (c === "'" && !inD) inS = !inS;
        else if (c === '"' && !inS) inD = !inD;
        else if (c === '`' && !inS && !inD) inT = !inT;
        else if (c === '/' && line[i + 1] === '/' && !inS && !inD) {
          return line.slice(0, i);
        } else if (
          c === '/' && !inS && !inD &&
          (prevSig === '' || REGEX_AFTER.includes(prevSig) || REGEX_AFTER_WORD.has(prevWord))
        ) {
          inR = true;
          inClass = false;
          prevSig = '/';
          prevWord = '';
          continue;
        }
        // Brace-depth bookkeeping for the innermost `${}` frame (code only).
        if (!inS && !inD && interpStack.length > 0) {
          const top = interpStack.length - 1;
          if (c === '{') interpStack[top] += 1;
          else if (c === '}') {
            if (interpStack[top] === 0) {
              interpStack.pop();
              inT = true;
            } else {
              interpStack[top] -= 1;
            }
          }
        }
        if (!inS && !inD) {
          if (/[A-Za-z0-9_$]/.test(c)) prevWord += c;
          else if (c !== ' ' && c !== '\t') prevWord = '';
          if (c !== ' ' && c !== '\t') prevSig = c;
        }
      }
      return line;
    })
    .join('\n');

const RIG = read('OrbitalMotionRig.tsx', rigSrc);
const ENV = read('RealisticSpaceEnvironment.tsx', envSrc);

/**
 * W59: `ENV_CODE` is pre-stripped because many environment assertions are
 * negative. `RIG_CODE` is deliberately NOT declared: the rig's frame-body
 * assertions slice a narrower region and strip per-assertion, so a whole-file
 * stripped copy would be dead weight.
 */
const ENV_CODE = stripComments(ENV);

/**
 * Slice from the first line containing `from` through the first line that closes
 * the declaration at column 0 (`}` for a function/arrow block). Throws if either
 * anchor moves, so a rename cannot silently void the contract.
 */
const sliceUntil = (src: string, from: string): string => {
  const lines = src.split(/\r?\n/);
  const start = lines.findIndex((l) => l.includes(from));
  if (start < 0) throw new Error('anchor not found: ' + from);
  for (let i = start; i < lines.length; i++) {
    if (lines[i] === '}' || lines[i] === '};') return lines.slice(start, i + 1).join('\n');
  }
  throw new Error('closer never found for ' + from);
};

/**
 * Brace-matched block slice — the `commandEchoPool.test.ts:52-83`
 * `sliceFunction` idiom, copied and parameterised here.
 *
 * WHY: `sliceUntil` stops at the first column-0 closer; a guard block's own
 * closer is indented, so it cannot slice an `if` body at all. The previous
 * anchor pin asserted four substrings co-exist ANYWHERE in the ~400-line
 * `envFrame` window — moving the `lonAnchorRef` write OUTSIDE `if (lonFinite)`
 * kept every string present and stayed GREEN: text-exact yet structure-blind.
 * Brace matching pins the write INSIDE the block instead.
 *
 * Sentinel discipline mirrors `sliceFunction`: throws when the anchor is
 * missing, when no closing brace is found, or when the slice exceeds the
 * plausibility bound — so a moved anchor fails loudly as "scan broken"
 * rather than slicing the wrong window and passing or failing vacuously.
 * Comments are stripped from `src` first (`sliceBrace` callers pass
 * `ENV_CODE`), so a prose mention of a brace in a comment cannot skew the
 * depth count.
 */
const sliceBrace = (src: string, anchor: string, maxSliceLines = 50): string => {
  const start = src.indexOf(anchor);
  if (start < 0) throw new Error('source scan broken: anchor not found: ' + anchor);
  let depth = 0;
  let began = false;
  let end = -1;
  for (let i = start; i < src.length; i++) {
    const ch = src[i];
    if (ch === '{') {
      depth += 1;
      began = true;
    } else if (ch === '}') {
      depth -= 1;
      if (began && depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end < 0) throw new Error('source scan broken: no closing brace for ' + anchor);
  const body = src.slice(start, end + 1);
  const lineCount = body.split(/\r?\n/).length;
  if (lineCount > maxSliceLines) {
    throw new Error(
      'source scan mis-scanned: "' + anchor + '" slice is ' + lineCount +
        ' lines (max ' + maxSliceLines + '). The anchor probably matched the wrong window — ' +
        'fix the scan rather than trusting the result.',
    );
  }
  return body;
};

// The `useFrame((_, delta) => {` body of the rig: from its opening line to the
// `return <group` that closes the component.
const rigFrame = RIG.slice(
  RIG.indexOf('useFrame((_frameState, delta) => {'),
  RIG.indexOf('  return <group ref={rigRef}>'),
);
// ...and the same for the environment. Both anchors are asserted first.
expect(RIG, 'rig useFrame anchor').toContain('useFrame((_frameState, delta) => {');
expect(ENV, 'environment useFrame anchor').toContain('useFrame((_, delta) => {');
expect(rigFrame.length, 'rig frame body must be non-empty').toBeGreaterThan(200);
const envFrame = ENV.slice(
  ENV.indexOf('useFrame((_, delta) => {'),
  ENV.lastIndexOf('  return (\n    <group>'),
);
expect(envFrame.length, 'environment frame body must be non-empty').toBeGreaterThan(200);

describe('OrbitalMotionRig frame loop — zero per-frame allocation', () => {
  it('the frame body constructs no THREE object', () => {
    // W59: the scratch objects (THREE.Vector3/Quaternion) all live in useRef or
    // useMemo above the frame body. A `new THREE.*` down here would be a fresh
    // allocation per frame per instance at the ~60 Hz render rate — the exact regression the
    // FrameClampRig contract (tests/unit/satelliteViewerFrameContract.test.ts)
    // already forbids for that rig; this extends the same standard to this one.
    //
    // The ONE documented exception is the two lazy `worldPosRef.current ?? (=
    // new THREE.Vector3())` memoisations, which run on the FIRST frame of each
    // frame mode and never again. They are stripped before the negative check so
    // this assertion cannot pass by simply not finding them either.
    const steadyState = rigFrame.replace(
      /g\.getWorldPosition\(worldPosRef\.current \?\? \(worldPosRef\.current = new THREE\.Vector3\(\)\)\)/g,
      'g.getWorldPosition(<MEMOISED_SCRATCH>)',
    );
    expect(steadyState.match(/new THREE\./g) ?? []).toEqual([]);
    // The strip really did remove both sites (so the assertion above was not
    // vacuous and the exception list has not silently grown).
    expect(rigFrame.match(/new THREE\.Vector3\(\)/g)?.length ?? 0).toBe(2);
  });

  it('the frame body clones nothing', () => {
    expect(rigFrame.replace(/\/\/.*$/gm, '')).not.toMatch(/\.clone\(/);
  });

  it('it reuses one world-position scratch rather than allocating per frame', () => {
    // The publish site is `g.getWorldPosition(worldPosRef.current ?? (worldPosRef.current = new THREE.Vector3()))`
    // — the Vector3 is constructed ONCE and memoised into the ref, so steady-state
    // frames allocate nothing. Pinned because the lazy `??` makes it easy to
    // "simplify" into an unconditional `new THREE.Vector3()`.
    expect(rigFrame.match(/new THREE\.Vector3\(\)/g)?.length ?? 0).toBe(2);
    expect(rigFrame).toContain(
      'g.getWorldPosition(worldPosRef.current ?? (worldPosRef.current = new THREE.Vector3()))',
    );
  });
});

// NaN-routing (period/radius helpers, accumulator recovery, dual-mode
// publish) is owned behaviourally by OrbitalMotionRig.frame.test.tsx
// (:466 finite publish, :549 negative wrap, :589 poisoned recovery,
// :609/:621 period floor incl. NaN, :319 LVLH publishes) — no scan here.

describe('RealisticSpaceEnvironment frame loop — the NaN latch is wired', () => {
  it('routes the globe orientation through the extracted, guardable helper', () => {
    // The old inline `scratch.q.setFromUnitVectors(vSub, vDir)` could not fail:
    // a zero vDir came back as the identity quaternion and a NaN one as all-NaN,
    // both written straight onto three objects. computeGlobeQuaternion returns
    // null instead, and the frame body skips the write.
    expect(ENV).toContain('function computeGlobeQuaternion(');
    expect(envFrame).toContain('computeGlobeQuaternion(');
    expect(envFrame).toContain('if (globeQuat !== null)');
  });

  it('only writes the three orientation targets when the latch is set', () => {
    // W59: earthRef, cloudSphereRef and earthSpinSyncRef share ONE quaternion.
    // A NaN there is unrecoverable in three.js, so all three writes must sit
    // behind the same guard — this is the assertion that keeps them together.
    expect(ENV).toContain('const globeQuatValidRef = useRef(false);');
    expect(envFrame).toContain('if (globeQuatValidRef.current) {');
    expect(envFrame).toContain('earthRef.current?.quaternion.copy(scratch.qGlobe);');
    expect(envFrame).toContain('cloudSphereRef.current.quaternion.copy(scratch.qGlobe);');
    expect(envFrame).toContain(
      'earthSpinSyncRef?.current?.quaternion.copy(scratch.qGlobe);',
    );
  });

  it('never normalises a direction inline (every direction is guarded)', () => {
    // The hazard model: `Vector3.normalize()` of a zero vector returns (0,0,0)
    // and of a NaN vector returns NaN — neither raises. Every direction in this
    // body must therefore come from earthFrameMath's null-returning helpers.
    expect(stripComments(envFrame)).not.toMatch(/\.normalize\(\)/);
    // `sunDirFromSubsolar` runs IN the frame body; `earthFacingDir` runs inside
    // the extracted computeGlobeQuaternion helper (pinned separately below), so
    // asserting it against envFrame here would be the wrong scope.
    expect(envFrame).toContain('sunDirFromSubsolar(');
    expect(ENV_CODE).toContain('earthFacingDir(sat.x, sat.y, sat.z, earthCenter)');
  });

  it('computes solar declination ONCE, not per frame', () => {
    // W59: the old line was `solarDeclinationDeg(Date.now())` INSIDE the frame
    // body — two `Date` allocations every frame (against this file's own
    // "zero per-frame allocation" contract), and it read the WALL CLOCK, so the
    // rendered terminator drifted at 1x against a scene running at 60-900x.
    // Scanned over the WHOLE file: the point is that `Date.now()` now feeds the
    // ref only, behind the latch, and never the per-frame `const decl` path.
    expect(ENV_CODE).not.toMatch(/const decl = solarDeclinationDeg\(Date\.now\(\)\)/);
    expect(envFrame).toContain('if (solarDeclDegRef.current === null) {');
    expect(envFrame).toContain('const decl = solarDeclDegRef.current;');
    expect(ENV).toContain('const solarDeclDegRef = useRef<number | null>(null);');
  });

  it('guards the anchor re-arm against non-finite longitude', () => {
    // W59: lonAnchorRef is only ever re-written on a KEY CHANGE. Writing a NaN
    // longitude into it during a history seek therefore poisoned the globe's
    // geography for the rest of the session.
    expect(envFrame).toContain('const lonFinite = Number.isFinite(s.longitudeDeg);');
    // STRUCTURAL pin (brace-matched — see sliceBrace above): the previous pin
    // asserted the declaration, `if (lonFinite) {`, the write and
    // `} else if (lonFinite) {` merely co-exist ANYWHERE in envFrame, so
    // moving the write OUTSIDE the guard — the exact NaN-poisoning regression
    // — kept all four strings present and stayed green. Slicing by brace
    // match proves BOTH anchor writes execute only under the finite guard:
    //   - lonAnchorRef <- s.longitudeDeg (directly under `if (lonFinite)`)
    //   - latAnchorRef <- s.latitudeDeg, nested in the finite-latitude
    //     capture inside that same block, so a finite-lon/NaN-lat seek frame
    //     cannot poison the dot texel either (reviewer finding #6).
    const lonGuard = sliceBrace(ENV_CODE, 'if (lonFinite) {');
    expect(lonGuard).toContain('lonAnchorRef.current = s.longitudeDeg;');
    expect(lonGuard).toContain(
      'if (Number.isFinite(s.latitudeDeg)) latAnchorRef.current = s.latitudeDeg;',
    );
    // The enclosing re-arm block (`if (anchorKeyRef.current !== newAnchorKey)`)
    // must clear the ground-track ring on EVERY re-arm — including one whose
    // telemetry is non-finite (seek) — because the stale track belongs to the
    // OLD anchor. The clear sits after the if/else sun-anchor chain, still
    // inside the brace-matched re-arm block, NOT inside the lonFinite guard.
    const rearm = sliceBrace(ENV_CODE, 'if (anchorKeyRef.current !== newAnchorKey) {');
    expect(rearm).toContain('clearGroundTrackRing(groundTrackRef.current);');
    expect(rearm).not.toContain('if (lonFinite) {\n        clearGroundTrackRing');
    // The first-frame sun-anchor seed chain lives in the same re-arm block
    // (it is `if (prev) {...} else if (lonFinite) {...}`, NOT chained to the
    // first guard block above, which closes before it) — pin its presence in
    // the slice so the seed cannot be dropped silently.
    expect(rearm).toContain('} else if (lonFinite) {');
    // Sentinel/mutation proof (in-test synthetic string through the same
    // helper — production source is NOT mutated): the regression shape this
    // pin exists to catch must be REJECTED by the brace slice.
    const poisoned =
      'const lonFinite = Number.isFinite(s.longitudeDeg);\n' +
      'if (lonFinite) {\n' +
      '  if (Number.isFinite(s.latitudeDeg)) latAnchorRef.current = s.latitudeDeg;\n' +
      '}\n' +
      'lonAnchorRef.current = s.longitudeDeg;\n' +
      'if (prev) { sunAnchorRef.current = { lonDeg: 0, tSceneS: 0 }; } else if (lonFinite) {\n' +
      '  sunAnchorRef.current = { lonDeg: s.longitudeDeg, tSceneS: tScene };\n' +
      '}\n';
    const poisonedSlice = sliceBrace(poisoned, 'if (lonFinite) {');
    expect(poisonedSlice).not.toContain('lonAnchorRef.current = s.longitudeDeg;');
    expect(poisonedSlice).toContain('latAnchorRef.current = s.latitudeDeg;');
    // Anti-vacuity: a moved anchor must throw, never return '' or a slice.
    expect(() => sliceBrace(ENV_CODE, 'if (lonFiniteMovedAway) {')).toThrow(/anchor not found/);
  });

  it('uses the guarded anchorKey, not a bare template literal', () => {
    // `${s.spacecraftModel.id}|${timeCompression}` stringifies an undefined id
    // into a key that never matches again, wedging the anchor. anchorKey returns
    // null for that shape and the call site falls back to a fixed sentinel.
    expect(stripComments(envFrame)).not.toMatch(
      /\$\{s\.spacecraftModel\.id\}\|\$\{timeCompression\}/,
    );
    expect(envFrame).toContain('anchorKey(s.spacecraftModel.id, timeCompression)');
    expect(envFrame).toContain("?? 'invalid-anchor'");
  });

  it('the sun rig is skipped entirely when the sun direction is unusable', () => {
    // The old code multiplied a (possibly NaN) vector by 220 and wrote it onto
    // THREE.DirectionalLight.position — three renders such a light as invisible,
    // so the whole Earth went flat-lit with nothing logged.
    expect(envFrame).toContain('if (sunDir !== null) {');
    expect(envFrame).toContain('sceneSunState.dir.copy(scratch.vSub);');
    expect(envFrame).toContain('isInEarthUmbra(');
  });

  it('the umbra comparison uses the finite-clamped umbraCos', () => {
    // W59: `Math.asin(Math.min(1, R/dist))` is NaN when dist is degenerate, and
    // `Math.cos(NaN)` is NaN — which makes the per-frame `<` permanently false
    // (the scene pinned to full daylight with no eclipse, ever, and silently).
    expect(ENV).toContain('Math.max(0, Math.min(1, SCENE_EARTH_RADIUS / Math.max(dist, 1e-6)))');
    expect(ENV_CODE).not.toMatch(/const rho = Math\.asin\(Math\.min\(1, SCENE_EARTH_RADIUS \/ dist\)\)/);
  });

  it('the frame body allocates no THREE object and clones nothing', () => {
    // Same standard as the rig: the scratch block above is the only allocation
    // site, and every write goes through `copy()` / `set()` on those instances.
    expect(stripComments(envFrame)).not.toMatch(/new THREE\./);
    expect(stripComments(envFrame)).not.toMatch(/\.clone\(\)/);
    // W59: a plain `[a, b, c]` / `{ a, b }` literal is the same hazard wearing
    // a different hat — one short-lived object per frame per instance. The only
    // literal left in this body is the anchor struct, written at most once per
    // model/compression change and explicitly asserted below, so every OTHER
    // literal would be a violation.
    expect(stripComments(envFrame)).toContain('sunAnchorRef.current = {');
    const frameCode = stripComments(envFrame);
    // W59: NO array literal may remain in this body. The last one — re-boxing
    // texUnitVector's destructured `[sx, sy, sz]` back into an array to pass to
    // `sunDirFromSubsolar` — was removed by changing that helper to take the
    // tuple directly: destructuring an array is free, re-boxing it is a
    // per-frame allocation at the ~60 Hz render rate. A raw bracket COUNT is not usable as the
    // assertion because it also matches TS type syntax (`number[]`,
    // `Vector3 | null[]`); pinning the two literal sites by identity is.
    expect(frameCode).not.toContain('[sx, sy, sz]');
    expect(frameCode).not.toMatch(/isInEarthUmbra\(sunDir, \[/);
    expect(frameCode).toContain('const subsolar = texUnitVector(decl, sunLon);');
  });
});

describe('RealisticSpaceEnvironment — umbra memo and orbit ring stay finite', () => {
  it('the orbit ring radius goes through the NaN-safe helper', () => {
    // A NaN inner/outer radius makes RingGeometry produce a degenerate buffer —
    // the drawn orbit path silently vanishes and the satellite looks un-orbited.
    expect(ENV).toContain('orbitRadiusUnits(');
    expect(ENV_CODE).not.toMatch(/return SCENE_EARTH_RADIUS \+ altitudeKm \/ KM_PER_UNIT;/);
  });

  it('the centre direction is derived without mutating the source vector', () => {
    // W59: `const dir = d.normalize()` mutates `d` in place. Harmless today (d
    // is local), but `dist` is read BEFORE the normalize here, so the ordering is
    // load-bearing and the mutation is a trap for the next editor. The clone()
    // makes the "read length, then normalize" order self-evident.
    const memo = sliceUntil(ENV, 'const { earthCenterTuple, umbraCos } = useMemo(() => {');
    expect(memo).toContain('const dist = d.length();');
    expect(memo).toContain('const dir = d.clone().normalize();');
    // ...and it is published as a plain TUPLE so the per-frame umbra call does
    // not allocate `[x, y, z]` inline at the ~60 Hz render rate.
    expect(memo).toContain(
      'const earthCenterTuple: [number, number, number] = [dir.x, dir.y, dir.z];',
    );
    // The frame body must consume the hoisted tuple, never rebuild it.
    expect(envFrame).toContain('isInEarthUmbra(sunDir, earthCenterTuple, umbraCos)');
    expect(envFrame).not.toMatch(/isInEarthUmbra\(sunDir, \[/);
  });
});

describe('RealisticSpaceEnvironment — photo texture URLs are BASE_URL-relative', () => {
  // Production builds resolve BASE_URL to './' (vite.config base:'./');
  // dev/vitest resolve '/'. The five photo-Earth loader.load URLs must
  // join BASE_URL exactly once — '/textures/earth/...' at the root (the
  // pre-fix string, behavior-identical) and './textures/earth/...' under
  // a subpath — never './/textures/...' nor a missing slash. There was
  // no pin before: the URLs were root-absolute literals no test named.
  const PHOTO_LAYERS = [
    'earth_atmos_2048.jpg',
    'earth_clouds_2048.jpg',
    'earth_roughness_2048.jpg',
    'earth_normal_2048.jpg',
    'earth_lights_2048.jpg',
  ] as const;

  it('builds TEXTURES_BASE from BASE_URL with exactly one join', () => {
    expect(ENV_CODE).toContain(
      "const TEXTURES_BASE = `${import.meta.env.BASE_URL}textures/earth/`;",
    );
  });

  it('passes a TEXTURES_BASE-relative URL to every loader.load', () => {
    for (const file of PHOTO_LAYERS) {
      expect(ENV_CODE, file).toContain('`${TEXTURES_BASE}' + file + '`');
    }
  });

  it('no root-absolute texture literal survives in executable code', () => {
    // The contiguous check alone misses the split spelling
    // `'/textures' + '/earth/...'`, which assembles the same root-absolute
    // path at runtime without ever containing '/textures/earth/'. Ban the
    // fragments separately: no quoted '/textures' fragment may appear at
    // all — the one legitimate construction, TEXTURES_BASE itself
    // (`${BASE_URL}textures/earth/`, no leading slash), stays allowed.
    expect(ENV_CODE).not.toMatch(/['"`]\/textures\/earth\//);
    expect(ENV_CODE).not.toMatch(/['"`]\/textures(['"`+]|$)/);
    // The split-inside-the-segment spelling evades BOTH bans above:
    // `"/tex" + "tures/earth/…"` never contains a quoted `/textures`
    // fragment (the `/` and `tex` sit in one literal, `tures/earth/` in
    // the next), and so does its template-literal form
    // `` `/tex${…}tures/earth/…` ``. Ban the quoted `/tex` fragment itself:
    // no quoted literal in this file may BEGIN `/tex` — the legitimate
    // TEXTURES_BASE construction starts `textures/…` with no leading
    // slash, so it stays allowed, and a split spelling still has to open
    // with a quoted `/tex` literal to assemble the path.
    expect(ENV_CODE).not.toMatch(/['"`]\/tex/);
    // Every surviving textures/earth/ occurrence must be the TEXTURES_BASE
    // construction itself (preceded by `BASE_URL}`), never a fresh literal.
    // A split spelling ALSO leaves a `tures/earth/` tail behind, so count
    // those against the constructions too: a tail with no construction to
    // pair with is an assembled-from-fragments path, not the base join.
    const occurrences = ENV_CODE.match(/textures\/earth\//g) ?? [];
    const constructions = ENV_CODE.match(/BASE_URL}textures\/earth\//g) ?? [];
    expect(occurrences.length).toBe(constructions.length);
    const splitTails = ENV_CODE.match(/tures\/earth\//g) ?? [];
    // Each construction contributes exactly ONE `tures/earth/` match (inside
    // `textures/earth/`); any surplus tail is a split-spelled path.
    expect(splitTails.length).toBe(constructions.length);
  });

  it('the split-spelling and escaped-quote fixtures FAIL the pin logic (mutation sentinel)', () => {
    // In-test synthetic strings through the SAME assertions (the poisoned-
    // fixture idiom above) — production source is NOT mutated. Pre-fix, both
    // fixtures passed every assertion: the split spelling evaded the
    // fragments bans, and the escaped quote flipped stripComments' quote
    // state so the bad literal after `//` was truncated away unseen.
    const textureAssertions = (code: string): boolean =>
      !/['"`]\/textures\/earth\//.test(code) &&
      !/['"`]\/textures(['"`+]|$)/.test(code) &&
      !/['"`]\/tex/.test(code) &&
      (code.match(/textures\/earth\//g) ?? []).length ===
        (code.match(/BASE_URL}textures\/earth\//g) ?? []).length &&
      (code.match(/tures\/earth\//g) ?? []).length ===
        (code.match(/BASE_URL}textures\/earth\//g) ?? []).length;

    const splitConcat = 'const p = "/tex" + "tures/earth/earth_atmos_2048.jpg";';
    expect(textureAssertions(stripComments(splitConcat))).toBe(false);

    const splitTemplate = 'const p = `/tex${""}tures/earth/earth_atmos_2048.jpg`;';
    expect(textureAssertions(stripComments(splitTemplate))).toBe(false);

    // Escaped-quote fixture: `\'` inside the string must NOT close it, so
    // the `//` stays inside the string and stripComments keeps the whole
    // line — including the bad literal after it, which the ban then catches.
    const escapedQuote =
      "const note = 'it\\'s // fine'; const bad = '/textures/earth/earth_atmos_2048.jpg';";
    const stripped = stripComments(escapedQuote);
    expect(stripped).toContain("'/textures/earth/earth_atmos_2048.jpg'");
    expect(textureAssertions(stripped)).toBe(false);
    // ...and the well-formed line (no bad literal) still passes, proving the
    // escape handling did not simply break the stripper.
    expect(textureAssertions(stripComments("const note = 'it\\'s // fine';"))).toBe(true);
  });

  it('a nested template inside ${} does not flip template state early (mutation sentinel)', () => {
    // Pre-fix stripComments toggled inT on EVERY backtick with no ${} stack:
    // the inner template's closing backtick flipped inT off while still
    // inside the outer template, so the '//' in the outer template's tail
    // read as a comment start and truncated the line — hiding the bad
    // literal after it from the :423 pin.
    const textureAssertions = (code: string): boolean =>
      !/['"`]\/textures\/earth\//.test(code) &&
      !/['"`]\/textures(['"`+]|$)/.test(code) &&
      !/['"`]\/tex/.test(code) &&
      (code.match(/textures\/earth\//g) ?? []).length ===
        (code.match(/BASE_URL}textures\/earth\//g) ?? []).length &&
      (code.match(/tures\/earth\//g) ?? []).length ===
        (code.match(/BASE_URL}textures\/earth\//g) ?? []).length;

    // eslint-disable-next-line no-template-curly-in-string
    const nested =
      'const s = `a${`b//c`}d//e`; const bad = \'/textures/earth/earth_atmos_2048.jpg\';';
    const strippedNested = stripComments(nested);
    expect(strippedNested).toContain("'/textures/earth/earth_atmos_2048.jpg'");
    expect(textureAssertions(strippedNested)).toBe(false);
    // Well-formed nested template (no bad literal) still passes.
    // eslint-disable-next-line no-template-curly-in-string
    expect(textureAssertions(stripComments('const s = `a${`b//c`}d//e`;'))).toBe(true);
  });

  it('a regex literal containing // does not truncate the line (mutation sentinel)', () => {
    // Pre-fix stripComments had no regex state: the '//' inside /\// read as
    // a comment start and truncated the rest of the line, hiding a bad
    // literal placed after the regex from the :423 pin.
    const textureAssertions = (code: string): boolean =>
      !/['"`]\/textures\/earth\//.test(code) &&
      !/['"`]\/textures(['"`+]|$)/.test(code) &&
      !/['"`]\/tex/.test(code) &&
      (code.match(/textures\/earth\//g) ?? []).length ===
        (code.match(/BASE_URL}textures\/earth\//g) ?? []).length &&
      (code.match(/tures\/earth\//g) ?? []).length ===
        (code.match(/BASE_URL}textures\/earth\//g) ?? []).length;

    const regexLine =
      "const r = /\\//; const bad = '/textures/earth/earth_atmos_2048.jpg';";
    const strippedRegex = stripComments(regexLine);
    expect(strippedRegex).toContain("'/textures/earth/earth_atmos_2048.jpg'");
    expect(textureAssertions(strippedRegex)).toBe(false);
    // Well-formed regex line (no bad literal) still passes.
    expect(textureAssertions(stripComments('const r = /\\//;'))).toBe(true);
  });

  it('KNOWN LIMITATION: a regex after ) or } is not recognised and truncates the line (documented, grep-verified nil exposure)', () => {
    // LIMITATION PIN — this test pins the CURRENT (broken) behaviour so the
    // hole is documented and loud, not silent. REGEX_AFTER excludes `)` and
    // `}` because adding `)` would transcribe division (`(a+b)/c`) as a
    // regex; consequently a regex literal directly after `)` or `}` — e.g.
    // `if(x) /\//.test(s); <bad literal>` — is not recognised, its `//`
    // reads as a comment start, and the bad literal after it is truncated
    // away unseen (the same false-green shape as the pins above, in the
    // one position they did not cover). DO NOT "fix" this pin by deleting
    // it: either the pins above start failing because the scanner learned
    // real parsing (then update this test), or a `)/` or `}/` regex site
    // appears in RealisticSpaceEnvironment.tsx and this limitation becomes
    // a live hole that must be fixed with a parser, not another heuristic
    // character. Exposure is currently nil — grep-verified at pin time:
    // the file's only `)`-then-`/` sites are the divisions at
    // RealisticSpaceEnvironment.tsx:182 and :748, and there is no `}/`
    // regex site (its `}`-whitespace-`/` hits are JSX `/>` closings).
    const textureAssertions = (code: string): boolean =>
      !/['"`]\/textures\/earth\//.test(code) &&
      !/['"`]\/textures(['"`+]|$)/.test(code) &&
      !/['"`]\/tex/.test(code) &&
      (code.match(/textures\/earth\//g) ?? []).length ===
        (code.match(/BASE_URL}textures\/earth\//g) ?? []).length &&
      (code.match(/tures\/earth\//g) ?? []).length ===
        (code.match(/BASE_URL}textures\/earth\//g) ?? []).length;

    const BAD = '/textures/earth/bad.jpg';
    // Regex after `)`: the whole tail (bad literal included) truncates,
    // so the ban sees a clean line and the assertions pass — the hole.
    const afterParen = "if(x) /\\//.test(s); const bad='" + BAD + "';";
    const strippedParen = stripComments(afterParen);
    expect(strippedParen).not.toContain(BAD);
    expect(textureAssertions(strippedParen)).toBe(true);
    // Regex after `}`: same truncation, same false green.
    const afterBrace = "if(x){} /\\//.test(s); const bad='" + BAD + "';";
    const strippedBrace = stripComments(afterBrace);
    expect(strippedBrace).not.toContain(BAD);
    expect(textureAssertions(strippedBrace)).toBe(true);
    // Anti-vacuity: the SAME bad literal after a recognised regex position
    // IS caught (the pin above), so the truncation — not the ban — is what
    // lets the two lines above through.
    const recognised = "const r = /\\//; const bad='" + BAD + "';";
    expect(stripComments(recognised)).toContain(BAD);
    expect(textureAssertions(stripComments(recognised))).toBe(false);
    // ...and division after `)` is not transcribed as a regex: the line
    // survives whole, bad literal and all, so a bad literal after a real
    // division is still caught. (This is why `)` cannot simply join
    // REGEX_AFTER.)
    const division = "const q=(a+b)/c; const bad='" + BAD + "';";
    expect(stripComments(division)).toContain(BAD);
    expect(textureAssertions(stripComments(division))).toBe(false);
  });

  it('resolves both bases exactly once (root unchanged, subpath relative)', () => {
    // The identical template the component evaluates, replayed for both
    // BASE_URL values Vite hands out: '/' (dev/vitest) and './' (prod).
    const join = (base: string) =>
      PHOTO_LAYERS.map((file) => `${base}textures/earth/${file}`);
    expect(join('/')).toEqual([
      '/textures/earth/earth_atmos_2048.jpg',
      '/textures/earth/earth_clouds_2048.jpg',
      '/textures/earth/earth_roughness_2048.jpg',
      '/textures/earth/earth_normal_2048.jpg',
      '/textures/earth/earth_lights_2048.jpg',
    ]);
    expect(join('./')).toEqual([
      './textures/earth/earth_atmos_2048.jpg',
      './textures/earth/earth_clouds_2048.jpg',
      './textures/earth/earth_roughness_2048.jpg',
      './textures/earth/earth_normal_2048.jpg',
      './textures/earth/earth_lights_2048.jpg',
    ]);
    for (const url of [...join('/'), ...join('./')]) {
      expect(url).not.toContain('//');
      expect(url).not.toContain('.//');
    }
  });
});

describe('RealisticSpaceEnvironment — computeGlobeQuaternion composition is preserved', () => {
  const helper = sliceUntil(ENV, 'function computeGlobeQuaternion(');

  it('it exists, is module-scope, and is not exported (component-module purity)', () => {
    expect(ENV).toContain('function computeGlobeQuaternion(');
    expect(ENV_CODE).not.toMatch(/export\s+function\s+computeGlobeQuaternion/);
  });

  it('the LVLH roll correction still premultiplies about world +Y', () => {
    // The correction is unchanged maths: minimum twist can leave the north pole
    // sideways, so it is rotated about the view axis to read "north up". Changing
    // premultiply to multiply would rotate in the wrong frame and visibly roll the
    // globe as the satellite tracks.
    // W59: `ny` is deliberately elided (`const [nx, , nz]`) -- only the pole's
    // SCREEN-plane components feed the roll. The elision is pinned so a
    // future edit that renames the tuple does not silently change the axes.
    expect(helper).toContain('const [nx, , nz] = rotateVectorByQuaternion(0, 1, 0,');
    expect(helper).toContain('const roll = Math.atan2(-nx, nz);');
    expect(helper).toContain('return multiplyQuaternions(');
    expect(helper).toContain('qRoll[0], qRoll[1], qRoll[2], qRoll[3],');
    expect(helper).toContain('q[0], q[1], q[2], q[3],');
  });

  it('the roll correction is LVLH-only and gated on the mesh being mounted', () => {
    expect(helper).toContain("if (frameMode === 'eci' || !earthMeshMounted) return q;");
  });

  it('ECI uses the satellite direction; anything unusable falls back to +Y', () => {
    expect(helper).toContain('to = earthFacingDir(sat.x, sat.y, sat.z, earthCenter);');
    expect(helper).toContain('to = [0, 1, 0];');
  });

  it('it returns null (never a partial quaternion) when the subsolar point is bad', () => {
    expect(helper).toContain('const from = safeNormalize(px, py, pz);');
    expect(helper).toContain('if (from === null) return null;');
    expect(helper).toContain('if (q === null) return null;');
  });
});