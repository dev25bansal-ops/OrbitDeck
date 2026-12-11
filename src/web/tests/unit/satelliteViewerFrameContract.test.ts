/**
 * E-3d audit: Satellite3DViewerR3F frame-loop / dispose / diagnostic contract.
 *
 * These four defects live inside components that are NOT exported and inside
 * R3F render loops that jsdom cannot drive (no WebGL, no `useFrame`
 * scheduler), so they are pinned as SOURCE contracts — the same idiom already
 * used by `faultParameterContract.test.ts`,
 * `scenarioThresholdConsistency.test.ts` and six other suites in this
 * directory. Every predicate below fails on the pre-fix bytes
 * (backup/E3-Satellite3DViewerR3F.tsx.bak, 1255 lines).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';

// Suites run from the package root (src/web); anchor on process.cwd() — the same
// idiom faultParameterContract.test.ts uses (import.meta.url is not a file URL
// under this vitest config).
const src = readFileSync(
  resolve(process.cwd(), 'src/components/3d/Satellite3DViewerR3F.tsx'),
  'utf8',
);

/**
 * Slice from the first line containing `from` through the first line that
 * closes the declaration at column 0. The closer is `}` for a
 * `function`/`class`, `};` for a block-bodied const and `);` for the
 * implicit-return `const X = (...) => ( ... )` form the component had before
 * K4-33.
 *
 * AUDIT — the old version claimed "Throws if either anchor moves, so a rename
 * cannot silently void the contract". That was FALSE for the CLOSER half, and
 * it is the half that actually matters. With `split('\n')` against this
 * CRLF file, no interior line ever equalled `}`/`};`/`);`, so the loop fell
 * through to the very LAST line of a 1358-line file and returned a
 * 1242-line slice for `FrameClampRig` (real length: 35), 1195 for
 * `CinematicRig` (real: 136) and 898 for `ViewerUnavailable` (real: 32) —
 * each anchored past a hundred lines of unrelated component. Ten of the
 * eleven tests then passed on that garbage: `expect(panel).toContain(
 * 'error?: string | null')` was satisfied by a substring anywhere in the rest
 * of the file, which is the vacuity this suite was supposed to rule out. The
 * throw only fired when the START anchor vanished; nothing detected the slice
 * running 35x too long.
 *
 * `maxLines` makes that failure loud. It is a ceiling, not a target: every
 * real slice is well under it, so a CRLF regression, a reformatted closer or a
 * moved boundary all trip the throw instead of silently widening the scan.
 */
const MAX_SLICE_LINES = 400;

/**
 * Split on `\r?\n`, never bare `\n`. This source file is CRLF in the working
 * tree (1357 CRLF, 0 bare LF), so `split('\n')` leaves a trailing `\r` on every
 * line and none of them can ever equal `}` / `};` / `);`.
 */
const LINES = src.split(/\r?\n/);

const sliceUntil = (from: string): string => {
  const start = LINES.findIndex((l) => l.includes(from));
  if (start < 0) throw new Error('anchor not found: ' + from);
  for (let i = start; i < LINES.length; i++) {
    if (LINES[i] === '}' || LINES[i] === '};' || LINES[i] === ');') {
      const slice = LINES.slice(start, i + 1);
      if (slice.length > MAX_SLICE_LINES) {
        throw new Error(
          `slice for ${JSON.stringify(from)} ran ${slice.length} lines (> ${MAX_SLICE_LINES}); ` +
            `the column-0 closer was not found — the source is probably CRLF-split wrongly ` +
            `or the declaration was reformatted`,
        );
      }
      return slice.join('\n');
    }
  }
  throw new Error('closer never found for ' + from);
};

/**
 * Brace balance of a slice must be exactly 0 — a slice cut short mid-block
 * would otherwise satisfy every `toContain` whose needle happened to precede
 * the cut. Crude (it counts braces inside string literals too), which is fine:
 * these slices contain no brace-bearing strings, and the real answer is 0.
 */
const braceBalance = (text: string): number => {
  let bal = 0;
  for (const ch of text) {
    if (ch === '{') bal++;
    else if (ch === '}') bal--;
  }
  return bal;
};

describe('K4-35 — FrameClampRig allocates nothing per frame', () => {
  const rig = sliceUntil('function FrameClampRig(');

  /**
   * AUDIT: the two original predicates were `not.toMatch(/new THREE\./)` and
   * `not.toMatch(/\.clone\(/)`. THREE is a NAMESPACE import (`import * as
   * THREE from 'three'`), so a regression written as a bare `new Vector3()`
   * would never match `/new THREE\./` — the assertion passed vacuously
   * against the most idiomatic way to reintroduce the exact K4-35 defect.
   * `ALLOCATION` covers every allocation form the useFrame body could plausibly
   * grow, bare or namespaced.
   */
  const ALLOCATION =
    /new\s+(?:THREE\.|Math\.)?[A-Z]\w*\(|\.clone\(|JSON\.parse\(JSON\.stringify\(|\.toArray\(\)|new Float32Array|new Float64Array|new Array\(/;

  it('the slice really is the rig, not a runaway scan', () => {
    // Guards the guard: if `sliceUntil` ever regresses to a too-wide slice,
    // the two predicates below would pass on a whole-file substring search.
    expect(rig.split('\n').length).toBeLessThan(MAX_SLICE_LINES);
    expect(braceBalance(rig)).toBe(0);
    expect(rig).toContain('useFrame(');
    expect(rig).toContain('FRAME_CLAMP_LERP_MS');
  });

  it('the useFrame body allocates nothing — bare, namespaced, or cloned', () => {
    expect(rig).not.toMatch(ALLOCATION);
  });

  it('the useFrame body contains no Vector3 construction', () => {
    // RED on a bare `new Vector3()` too, which the old /new THREE\./ missed.
    expect(rig).not.toMatch(/\bnew\s+(?:THREE\.)?\w*Vector3\s*\(/);
  });

  it('the useFrame body contains no .clone() of a camera vector', () => {
    expect(rig).not.toMatch(/\.clone\(/);
  });

  it('the direction vector is a reused module-scope scratch instead', () => {
    expect(src).toContain('const CLAMP_SCRATCH = new THREE.Vector3();');
    expect(rig).toContain('CLAMP_SCRATCH.copy(cam.position).sub(controls.target)');
  });

  it('the scratch is a module-scope singleton, not allocated per frame', () => {
    // The positive half of the contract: exactly TWO occurrences — the
    // module-scope declaration and a single reuse inside useFrame. A third
    // would mean someone added a second scratch (or allocated per frame).
    expect([...src.matchAll(/CLAMP_SCRATCH/g)]).toHaveLength(2);
    const declLine = LINES.findIndex((l) => l.includes('const CLAMP_SCRATCH'));
    expect(declLine, 'CLAMP_SCRATCH must be declared').toBeGreaterThan(-1);
    // Declared before every component in the file => module scope, not render scope.
    const rigLine = LINES.findIndex((l) => l.includes('function FrameClampRig('));
    expect(declLine).toBeLessThan(rigLine);
    expect(rig.split('\n').filter((l) => l.includes('new THREE.Vector3')).length).toBe(0);
  });
});

describe('K4-36 — the flare material ref is released when the sprite unmounts', () => {
  const rig = sliceUntil('function CinematicRig(');

  it('the slice really is the cinematic rig', () => {
    expect(rig.split('\n').length).toBeLessThan(MAX_SLICE_LINES);
    expect(braceBalance(rig)).toBe(0);
    expect(rig).toContain('flareMatRef');
  });

  it('clears flareMatRef on deactivation/unmount (React never does it itself)', () => {
    expect(rig).toContain('flareMatRef.current = null;');
    expect(rig).toMatch(/useEffect\(\(\) => \(\) => \{[\s\S]*?\}, \[active\]\);/);
  });

  it('the cleanup is keyed on `active`, so it reruns on every activation change', () => {
    // A `[]` dep array would clear once on mount only — the SECOND playthrough
    // is exactly what K4-36 was about, and the lazy `[\s\S]*?` above matches it
    // just as happily. Pin the dep array and the cleared statement together.
    expect(rig).toMatch(
      /useEffect\(\(\) => \(\) => \{[^}]*flareMatRef\.current = null;[^}]*\}, \[active\]\);/,
    );
  });

  it('the material is still re-captured when a sprite mounts with a null ref', () => {
    expect(rig).toContain('if (!flareMatRef.current && flareSpriteRef.current) {');
  });
});

describe('K4-33 — the 3D fallback reports the cause it actually knows', () => {
  const panel = sliceUntil('const ViewerUnavailable:');

  it('the slice really is the fallback panel', () => {
    // Pre-fix this returned 898 lines, so every `toContain` below could be
    // satisfied by a substring anywhere in the remaining 1300 lines.
    expect(panel.split('\n').length).toBeLessThan(MAX_SLICE_LINES);
    expect(braceBalance(panel)).toBe(0);
    expect(panel).toContain('3D Digital Twin Unavailable');
  });

  it('accepts the caught error and shows it', () => {
    expect(panel).toContain('error?: string | null');
    expect(panel).toContain('{error}');
  });

  it('states the GPU cause ONLY when the context-lost path is the one that fired', () => {
    expect(panel).toContain('const causeKnown = onRetry !== undefined;');
    expect(panel).toContain("'The 3D view stopped on an error \u2014 cause unknown.'");
  });

  it('the unknown-cause string is in the `!causeKnown` branch, not the known one', () => {
    // Inverted-direction check: if the two ternary arms were swapped, the
    // original `toContain` pair would still pass — both strings exist in the
    // panel either way. Only their POSITION distinguishes them.
    const ternary = panel.match(/causeKnown\s*\?\s*([\s\S]*?):\s*([\s\S]*?);/);
    expect(ternary, 'causeKnown ternary is present').not.toBeNull();
    expect(ternary![1]).toContain('WebGL context lost');
    expect(ternary![2]).toContain('cause unknown');
    expect(ternary![2]).not.toContain('WebGL context lost');
  });

  it('a local boundary keeps the caught message and hands it to the fallback', () => {
    expect(src).toContain('class ViewerErrorBoundary extends React.Component<');
    expect(src).toContain('static getDerivedStateFromError(');
    expect(src).toContain('<ViewerUnavailable error={this.state.message} />');
  });
});

describe('K4-32 — the AR button is gated on a RESOLVED probe (VR adds a Full-tier clause)', () => {
  const arStart = src.indexOf('webxrManager.enterAR(');
  const arEnd = src.indexOf("aria-label={xrActive ? 'Exit WebXR' : 'Enter WebXR'}");
  expect(arStart, 'AR onClick anchor').toBeGreaterThan(-1);
  expect(arEnd, 'AR aria-label anchor').toBeGreaterThan(arStart);
  const ar = src.slice(arStart, arEnd);

  it('is disabled while the probe is still pending (xrSupported === null)', () => {
    expect(ar).toContain('disabled={xrSupported !== true}');
    expect(ar).not.toContain('disabled={xrSupported === false}');
  });

  it("still offers the pending reason in its tooltip", () => {
    expect(ar).toContain("'Checking WebXR support\u2026'");
  });

  it("matches the VR button's probe gate (VR adds an intentional tier clause)", () => {
    /**
     * AUDIT: this asserted `expect(src).toContain("disabled={xrVrSupported !== true}")`
     * against the WHOLE file. Any occurrence anywhere satisfied it — a comment,
     * a dead probe, a second button. The VR `<button>` lives at offset 59359,
     * well past this suite's AR window, so scope the assertion to it.
     *
     * The VR gate is now the canonical probe gate PLUS `|| quality?.tier !== 2`
     * ("VR requires the Full render-quality tier" — title branch, capability
     * text and a handler early-return back it up). So pin the full gate
     * exactly below, and pin the canonical equality against the probe half
     * only: strip the tier clause before comparing, so AR≡VR-probe-half
     * stays genuinely pinned while the intentional superset is explicit.
     */
    const vrStart = src.indexOf('onClick={handleEnterVr}');
    expect(vrStart, 'VR onClick anchor').toBeGreaterThan(arEnd);
    const vrEnd = src.indexOf("aria-label={xrVrActive ?", vrStart);
    expect(vrEnd, 'VR aria-label anchor').toBeGreaterThan(vrStart);
    const vr = src.slice(vrStart, vrEnd);
    expect(vr).toContain('disabled={xrVrSupported !== true || quality?.tier !== 2}');
    expect(vr).not.toContain('disabled={xrVrSupported === false}');
    // ...and the probe halves genuinely agree, rather than one file-wide
    // `toContain` standing in for both. The VR tier clause is stripped
    // before the canonical comparison so the superset stays explicit.
    const arGate = ar.match(/disabled=\{xrSupported[^}]*\}/);
    const vrGate = vr.match(/disabled=\{xrVrSupported[^}]*\}/);
    expect(arGate, 'AR disabled gate').not.toBeNull();
    expect(vrGate, 'VR disabled gate').not.toBeNull();
    const vrGateProbeHalf = vrGate![0].replace(' || quality?.tier !== 2', '');
    expect(arGate![0].replace('xrSupported', 'PROBE')).toBe(vrGateProbeHalf.replace('xrVrSupported', 'PROBE'));
  });

  it('the VR handler itself early-returns off-Full (defense in depth, not just the disabled gate)', () => {
    /**
     * AUDIT: the disabled gate above can be bypassed by keyboard/programmatic
     * activation — a disabled render is not a contract — which is why
     * handleEnterVr repeats the tier check as a top-level guard. Nothing
     * pinned that line: deleting it survived every test above while letting
     * the handler enter VR off-Full.
     *
     * This is an AST pin, not a text pin (reviewer-executed faults in the
     * former regex+strip version: a multi-line dead-branch guard at 4-space
     * indent passed, an escaped-backtick template strip failed open, and
     * non-lexical strips false-red on live code containing '/*' or '`'
     * strings). The TypeScript parser is lexical by construction: comments
     * and string/template contents never become statements, so only a LIVE
     * statement node can match.
     *
     * What this pins, exactly: handleEnterVr has exactly ONE top-level
     * IfStatement whose condition — after unwrapping any
     * ParenthesizedExpression layers around the whole condition and around
     * its left operand — is `quality?.tier !== 2` (binary !==,
     * optional-chain left, literal-2 right), whose consequent is a return
     * (bare `return;` or a Block holding exactly one return), and exactly
     * ONE `xrStore.enterVR` CallExpression anywhere in the handler body
     * (awaited or not, nested included), which must be the awaited call the
     * live file uses. The guard's top-level statement index must precede
     * the top-level statement containing that sole call, so every enterVR
     * path sits after the guard at top-level-statement granularity.
     *
     * NOT proven: reachability inside a nested block (the sole enter could
     * still sit in a conditional branch or behind a jump — ordering here is
     * top-level-statement granularity only), calls through an alias or a
     * different `xrStore` binding, and enters issued from any other handler.
     */

    const sf = ts.createSourceFile(
      'Satellite3DViewerR3F.tsx',
      src,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    );
    // Locate `const handleEnterVr = useCallback(async () => { ... })`.
    let handlerArrow: ts.ArrowFunction | undefined;
    let handleEnterVrDecls = 0;
    const findHandler = (node: ts.Node): void => {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === 'handleEnterVr' &&
        node.initializer &&
        ts.isCallExpression(node.initializer) &&
        node.initializer.arguments.length > 0 &&
        ts.isArrowFunction(node.initializer.arguments[0])
      ) {
        handleEnterVrDecls++;
        handlerArrow = node.initializer.arguments[0];
      }
      ts.forEachChild(node, findHandler);
    };
    findHandler(sf);
    expect(handleEnterVrDecls, 'handleEnterVr declaration').toBe(1);
    expect(handlerArrow, 'handleEnterVr arrow').toBeDefined();
    expect(ts.isBlock(handlerArrow!.body), 'handleEnterVr block body').toBe(true);
    const stmts = (handlerArrow!.body as ts.Block).statements;

    // ParenthesizedExpression is transparent: `if ((quality?.tier) !== 2)`
    // and `if ((quality?.tier !== 2))` are the same guard spelled safe.
    const unwrapParen = (node: ts.Node): ts.Node =>
      ts.isParenthesizedExpression(node) ? unwrapParen(node.expression) : node;
    const isTierGuardCondition = (node: ts.Node): boolean => {
      const cond = unwrapParen(node);
      if (!ts.isBinaryExpression(cond)) return false;
      if (cond.operatorToken.kind !== ts.SyntaxKind.ExclamationEqualsEqualsToken) return false;
      const left = unwrapParen(cond.left);
      if (!ts.isPropertyAccessExpression(left) || !left.questionDotToken) return false;
      if (!ts.isIdentifier(left.expression) || left.expression.text !== 'quality') return false;
      if (left.name.text !== 'tier') return false;
      return ts.isNumericLiteral(cond.right) && cond.right.text === '2';
    };
    const isReturnConsequent = (node: ts.Statement): boolean => {
      if (ts.isReturnStatement(node)) return true;
      if (!ts.isBlock(node)) return false;
      return (
        node.statements.length === 1 && ts.isReturnStatement(node.statements[0])
      );
    };
    const tierGuards = stmts.filter(
      (s): s is ts.IfStatement => ts.isIfStatement(s) && isTierGuardCondition(s.expression),
    );
    expect(tierGuards, 'top-level tier guards in handleEnterVr').toHaveLength(1);
    expect(isReturnConsequent(tierGuards[0].thenStatement), 'tier guard returns').toBe(true);
    const guardIndex = stmts.indexOf(tierGuards[0]);

    // Collect EVERY xrStore.enterVR CallExpression in the handler —
    // awaited or not, nested anywhere — and require exactly one. The sole
    // call must also be the awaited one in the live file (await
    // assertion folded into the count: a second non-awaited call REDs via
    // the count, and an un-awaited sole call REDs as below).
    const enterCalls: ts.CallExpression[] = [];
    const awaitedEnterCalls: ts.CallExpression[] = [];
    // `xrStore.enterVR`: a PropertyAccessExpression on the identifier
    // `xrStore` whose property name is `enterVR`. The isIdentifier check
    // short-circuits before `.text`, so deeper chains never dereference
    // undefined.
    const isEnterVRCall = (node: ts.Node): node is ts.CallExpression =>
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === 'xrStore' &&
      node.expression.name.text === 'enterVR';
    const findEnter = (node: ts.Node): void => {
      if (isEnterVRCall(node)) {
        enterCalls.push(node);
      }
      if (ts.isAwaitExpression(node) && isEnterVRCall(node.expression)) {
        awaitedEnterCalls.push(node.expression);
      }
      ts.forEachChild(node, findEnter);
    };
    findEnter(handlerArrow!.body);
    // Exactly one enterVR call, and it the awaited one. This count is what
    // closes the early-enter bypass: a second call before the guard is
    // invisible to an awaited-only scan but REDs here by count.
    expect(enterCalls, 'xrStore.enterVR() calls in handleEnterVr').toHaveLength(1);
    expect(awaitedEnterCalls, 'await xrStore.enterVR() calls in handleEnterVr').toHaveLength(1);
    expect(awaitedEnterCalls[0], 'the sole enterVR call is the awaited one').toBe(enterCalls[0]);
    const enterCall = enterCalls[0];
    // Ordering is pinned at top-level-statement granularity: the guard
    // statement must precede the top-level statement containing the sole
    // call.
    const enterIndex = stmts.findIndex(
      (s) => enterCall.getStart(sf) >= s.getStart(sf) && enterCall.getStart(sf) < s.end,
    );
    expect(enterIndex, 'enterVR top-level statement').toBeGreaterThan(-1);
    expect(guardIndex).toBeLessThan(enterIndex);
  });
});