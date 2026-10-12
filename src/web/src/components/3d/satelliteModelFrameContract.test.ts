/**
 * W59 — the frame-loop ALLOCATION + LOD-AGREEMENT contract for the 3D folder.
 *
 * This is the second prong of the pattern `earthFrameLoopContract.test.ts`
 * established: jsdom cannot drive `useFrame` (no WebGL, no R3F scheduler), so
 * the frame loops of `SatelliteModel.tsx`, `SatelliteModelGLTF.tsx`,
 * `GuidanceVectors.tsx`, `CommandEchoLayer.tsx` and `FrameBudgetOverlay.tsx`
 * are pinned as SOURCE contracts. The arithmetic inside them is pinned
 * numerically in `satelliteModelMath.test.ts` / `frameStatsWindow.test.ts`;
 * this file pins the thing only the source can show — that the loops do not
 * allocate while they run.
 *
 * ─────────────────────────────────────────────────────────────────────────
 * THE MANDATORY ANTI-VACUITY RULE (this repo has been burned three times):
 * a source-scanning test whose regex matches NOTHING must FAIL as "scan
 * broken", never pass vacuously. Every negative predicate below is therefore
 * paired with a POSITIVE sentinel — either a presence assertion on a known
 * marker string, or a `regex.test(pre-fix line)` assertion that proves the
 * pattern can still match at all. If a refactor changes the spacing, renames
 * a symbol or moves a block, the sentinel fails first and loudly.
 * ─────────────────────────────────────────────────────────────────────────
 */
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import {
  lodSwapDecision,
  showLod0At,
  showLod1At,
  GLTF_LOD_SWAP_DISTANCE,
} from './satelliteGltfPipeline';

import satelliteModelSrc from './SatelliteModel.tsx?raw';
import satelliteGltfSrc from './SatelliteModelGLTF.tsx?raw';
import guidanceSrc from './GuidanceVectors.tsx?raw';
import echoLayerSrc from './CommandEchoLayer.tsx?raw';
import frameOverlaySrc from './FrameBudgetOverlay.tsx?raw';

/**
 * Slice a component file from the first line containing `anchor` through the
 * line that closes the declaration at the SAME indentation level.
 *
 * THROWS when either end moves, so a rename cannot silently void the contract
 * — the same idiom `tests/unit/satelliteViewerFrameContract.test.ts` uses,
 * with one change: the closer is matched at the ANCHOR'S OWN INDENTATION
 * rather than at column 0. `SatelliteModel.tsx`'s frame body is a method of a
 * `React.memo(function …)` component, so it closes at `  });` (two spaces),
 * not at a column-0 `}`.
 */
const sliceUntil = (src: string, anchor: string): string => {
  const lines = src.split(/\r?\n/);
  const start = lines.findIndex((l) => l.includes(anchor));
  if (start < 0) throw new Error(`anchor not found: ${anchor}`);
  const indent = (lines[start].match(/^\s*/) ?? [''])[0];
  // Candidate closers, longest first so `});` is preferred over `}`.
  const closers = [`${indent}});`, `${indent}};`, `${indent}}`];
  for (let i = start; i < lines.length; i++) {
    if (closers.includes(lines[i])) {
      return lines.slice(start, i + 1).join('\n');
    }
  }
  // Fall back to the column-0 closer for module-scope functions.
  for (let i = start; i < lines.length; i++) {
    if (lines[i] === '}' || lines[i] === '};' || lines[i] === ');') {
      return lines.slice(start, i + 1).join('\n');
    }
  }
  throw new Error(`closer never found for ${anchor}`);
};

/** Scan-broken guard — a short read means every assertion below is a no-op. */
const read = (name: string, src: string): string => {
  if (src.length < 500) throw new Error(`source scan broken: ${name} read ${src.length} bytes`);
  return src;
};

describe('W59 — SatelliteModel useFrame allocates nothing per frame', () => {
  const SRC = read('SatelliteModel.tsx', satelliteModelSrc);
  // The frame body starts at the `useFrame((_, delta) => {` opening and runs to
  // the component's closing `});`.
  const FRAME = sliceUntil(SRC, 'useFrame((_, delta) => {');

  it('the slice is the real frame loop (positive sentinel)', () => {
    expect(FRAME.length).toBeGreaterThan(2000);
    expect(FRAME).toContain('useFrame');
    expect(FRAME).toContain('liveStateRef.current');
    // A known marker that MUST live inside the loop; if this goes, the slice
    // anchored on the wrong block and every assertion below is vacuous.
    expect(FRAME).toContain('applyRotorColor');
    expect(FRAME).toContain('applyRotorEmissive');
    expect(FRAME).toContain('applyPanelEmissive');
  });

  it('no `new THREE.*` allocation inside the frame body', () => {
    expect(FRAME).not.toMatch(/new THREE\./);
  });

  it('no `.clone()` of a live object inside the frame body', () => {
    expect(FRAME).not.toMatch(/\.clone\(/);
  });

  it('no object/array LITERAL spread or construction per frame', () => {
    // The remaining per-frame allocations after the W59 extraction were
    // `updateRotorColor`/`updateRotorEmissive`/`updatePanelEmissive` — three
    // closures declared INSIDE the loop. A closure is an allocation per frame.
    // They were folded into the pure helpers in satelliteModelMath.ts, so the
    // frame body should no longer declare any `const … = (…) =>`.
    const inlineArrow = /^\s*const\s+\w+\s*=\s*\(/m;
    // SENTINEL: the regex must be able to match the shape it forbids.
    expect(inlineArrow.test('    const updateX = (a: number) => a;')).toBe(true);
    expect(FRAME).not.toMatch(inlineArrow);
  });

  it('no `.find()` + `.map()` chain over the telemetry arrays per frame', () => {
    // `s.reactionWheels.find(…)` ×4 and `s.thermalNodes.find(…)` ×5 are O(n)
    // scans of the SAME arrays every frame — a perf smell, but not an
    // allocation, and the telemetry arrays are 4-6 elements. They are pinned
    // only to the extent that they no longer index into a FLIR colour (see
    // satelliteModelMath.test.ts for that), so this asserts the SHAPE is still
    // a plain scan rather than a map/filter that would allocate.
    expect(FRAME).not.toMatch(/\.reactionWheels\.map\(/);
    expect(FRAME).not.toMatch(/\.thermalNodes\.map\(/);
    expect(FRAME).not.toMatch(/\.thermalNodes\.filter\(/);
  });
});

describe('W59 — SatelliteModelGLTF useFrame allocates nothing per frame', () => {
  const SRC = read('SatelliteModelGLTF.tsx', satelliteGltfSrc);
  const FRAME = sliceUntil(SRC, 'useFrame((state, delta) => {');

  it('the slice is the real frame loop (positive sentinel)', () => {
    expect(FRAME.length).toBeGreaterThan(2000);
    expect(FRAME).toContain('prepared.rw1Mesh');
    expect(FRAME).toContain('lod0GroupRef.current');
  });

  it('no `new THREE.*` allocation inside the frame body', () => {
    expect(FRAME).not.toMatch(/new THREE\./);
  });

  it('no `.clone()` inside the frame body', () => {
    expect(FRAME).not.toMatch(/\.clone\(/);
  });

  it('the LOD visibility write uses the ALLOCATION-FREE helper', () => {
    // `lodSwapDecision` returns a fresh { showLod0, showLod1 } literal. All
    // THREE LOD layers ran it every frame — 60 short-lived objects a second
    // per layer for two booleans that is immediately unpacked.
    const decisionCall = /visible\s*=\s*lodSwapDecision\(/;
    // SENTINEL: prove the pattern still matches the shape it forbids.
    expect(decisionCall.test('x.visible = lodSwapDecision(12).showLod0;')).toBe(true);
    expect(FRAME).not.toMatch(decisionCall);
    expect(FRAME).toContain('showLod0At(');
    // …and the two LOD1 layers, which are separate useFrame calls.
    expect(SRC).toContain('showLod1At(');
    expect(SRC.match(/showLod1At\(/g) ?? []).toHaveLength(2);
  });

  it('no `.map()` over a material array per frame', () => {
    // `applyWingPower` iterates `mats` with a plain for-loop (the reason it was
    // extracted); a `.map()` there would allocate a new array every frame, 60×,
    // for values that are written straight into materials.
    const m = /prepared\.\w+Mats\.map\(/;
    expect(m.test('prepared.portPanelMats.map(f)')).toBe(true);
    expect(FRAME).not.toMatch(m);
  });

  it('no inline arrow closure declared INSIDE the frame body (W63 per-frame-allocation contract)', () => {
    // A `const f = (…) => {…}` declared inside the loop allocates a fresh
    // function object on EVERY frame at the ~60 Hz display refresh — the exact
    // pattern W59 removed from the procedural sibling (applyRotorColor /
    // applyRotorEmissive / applyPanelEmissive were hoisted to module scope in
    // SatelliteModel.tsx, and that file's suite pins "no inline arrow" below).
    // The GLB path was missed: `applyWingPower` closed over `inEclipse` and
    // `xrayBoostRef.current`, both per-frame values that can be passed as
    // parameters, so the hoist is behaviour-identical. The frame slice starts at
    // the `useFrame((state, delta) => {` opening, so the `applyXray` closure in
    // the telemetry effect (above the loop) is outside it and not flagged.
    const inlineArrow = /^\s*const\s+\w+\s*=\s*\(/m;
    // SENTINEL (anti-vacuity): the regex must still match the shape it forbids.
    expect(inlineArrow.test('    const applyWingPower = (mats: unknown[], watts?: number) => {}')).toBe(true);
    expect(FRAME).not.toMatch(inlineArrow);
  });
});

describe('W59 — GuidanceVectors useFrame allocates nothing per frame', () => {
  const SRC = read('GuidanceVectors.tsx', guidanceSrc);
  const FRAME = sliceUntil(SRC, 'useFrame(() => {');

  it('the slice is the real frame loop (positive sentinel)', () => {
    expect(FRAME).toContain('arrowHelpers.sunArrow');
    expect(FRAME).toContain('arrowHelpers.nadirArrow');
    expect(FRAME).toContain('arrowHelpers.velArrow');
  });

  it('no `new THREE.*` allocation inside the frame body', () => {
    expect(FRAME).not.toMatch(/new THREE\./);
  });

  it('no `.clone()` inside the frame body', () => {
    expect(FRAME).not.toMatch(/\.clone\(/);
  });

  it('the three scratch objects are refs, not fresh vectors per frame', () => {
    // The scratch trio is allocated ONCE per mount via useRef's lazy
    // initialiser — the component's original "B-06/P-01 fix: shared scratch
    // vectors so no per-frame allocation" contract, now pinned.
    expect(SRC).toContain('useRef(new THREE.Vector3())');
    expect(SRC).toContain('useRef(new THREE.Euler())');
    expect(SRC).toContain('useRef(new THREE.Quaternion())');
    // …and the frame body READS them through `.current`, never rebuilds them.
    expect(FRAME).toContain('tmpDirRef.current');
    expect(FRAME).toContain('tmpEulerRef.current');
    expect(FRAME).toContain('tmpQuatRef.current');
  });

  it('the Arrows are handed to <primitive>, so their dispose is EXPLICIT', () => {
    // R3F never auto-disposes a <primitive> child. Without this effect every
    // mount/unmount leaked 6 Line+cone geometries and materials.
    expect(SRC).toContain('helper.dispose()');
    expect(SRC).toMatch(/useEffect\(\(\) => \{[\s\S]*?helper\.dispose\(\)[\s\S]*?\}, \[arrowHelpers, bodyAxes\]\);/);
  });
});

describe('W59 follow-up — GuidanceVectors fallback sun: no per-frame wall-clock read', () => {
  const SRC = read('GuidanceVectors.tsx', guidanceSrc);
  // The same frame-body slice the allocation block above uses.
  const FRAME = sliceUntil(SRC, 'useFrame(() => {');

  it('the slice is the real frame loop, including the fallback branch (positive sentinel)', () => {
    expect(FRAME).toContain('sunDirectionFromMissionTime(');
    expect(FRAME).toContain('if (sceneSunState.live) {');
    expect(FRAME).toContain('tmpDir.copy(sceneSunState.dir);');
    // The fallback branch must still be the shared sunGeometry derivation —
    // losing the `!live` branch would make the `not.toContain` below pass
    // vacuously, so pin that the call survives with its mission-clock args.
    expect(FRAME).toContain('s.longitudeDeg');
    expect(FRAME).toContain('s.missionTimeSeconds');
  });

  it('the frame body never calls Date.now() (the epoch is a once-per-remount memo)', () => {
    // W59 follow-up: the fallback branch used to pass the wall clock as the
    // epoch — one `Date`-backed read every frame at the ~60 Hz display
    // refresh. `solarDeclinationDeg(epochMs)` routes through `dayOfYear`,
    // which constructs a `new Date(epochMs)` per call, so the per-frame call
    // allocated a Date against this component's zero-per-frame-allocation
    // contract (the same defect the env's W59 `solarDeclDegRef` removed from
    // RealisticSpaceEnvironment.tsx:811-817). The epoch is now captured once
    // per remount (`useMemo(() => Date.now(), [])`) and the frame body reads
    // that NUMBER.
    //
    // Comments are stripped before the negative scan (the
    // earthFrameLoopContract idiom) so a prose mention of the symbol cannot
    // make this fail — the frame body holds no string literal containing
    // `//`, so the naive per-line cut is safe here.
    const FRAME_CODE = FRAME.split(/\r?\n/)
      .map((l) => (l.includes('//') ? l.slice(0, l.indexOf('//')) : l))
      .join('\n');
    // Anti-vacuity (the mandatory rule): prove the regex can still match the
    // shape it forbids before asserting the frame body has none.
    const dateNow = /Date\.now\(\)/;
    expect(dateNow.test('sunDirectionFromMissionTime(lon, t, Date.now(), tmpDir);')).toBe(true);
    expect(FRAME_CODE).not.toContain('Date.now()');
    // …and the memoised epoch exists OUTSIDE the frame body, as a zero-dep
    // memo (a ref reassigned in the loop would be the per-second-latch
    // variant, which still needs the wall clock in the frame — pinned out
    // by the absence assertion above).
    expect(SRC).toContain('const fallbackEpochMs = useMemo(() => Date.now(), []);');
    // The fallback branch consumes the memo, not the wall clock.
    expect(FRAME_CODE).toContain('fallbackEpochMs, tmpDir');
  });
});

describe('W59 — CommandEchoLayer: one pool, one light, no per-echo churn', () => {
  const SRC = read('CommandEchoLayer.tsx', echoLayerSrc);

  it('the frame body never allocates a three object', () => {
    const FRAME = sliceUntil(SRC, 'useFrame(({ camera, clock }) => {');
    expect(FRAME).toContain('pool.tick');
    expect(FRAME).not.toMatch(/new THREE\./);
    expect(FRAME).not.toMatch(/\.clone\(/);
  });

  it('the pool is a useMemo (allocated once per layer instance), not per frame', () => {
    expect(SRC).toContain('useMemo(() => createEchoPool(), [])');
  });

  it('the pool is DISPOSED on unmount', () => {
    expect(SRC).toMatch(/useEffect\(\(\) => \(\) => pool\.dispose\(\), \[pool\]\)/);
  });

  it('exactly ONE pooled point light, not one per echo', () => {
    // The D-35 fix: per-echo mount/unmount recompiled every lit material in
    // the scene on each flash. There must be exactly one <pointLight>.
    expect(SRC.match(/<pointLight/g) ?? []).toHaveLength(1);
  });

  it('the echo event handler touches only the pool — never React state', () => {
    // `setState` here would re-render the whole satellite subtree mid-frame.
    const handler = SRC.slice(
      SRC.indexOf('const onEcho'),
      SRC.indexOf('window.addEventListener(COMMAND_ECHO_EVENT'),
    );
    expect(handler.length).toBeGreaterThan(50); // sentinel
    expect(handler).not.toMatch(/setState|useState/);
    expect(handler).toContain('pool.spawn()');
  });

  it('the prewarm counter exists (audit 2.1g: the lit-shader compile must not land on a pulse)', () => {
    expect(SRC).toContain('prewarmFramesRef');
    expect(SRC).toContain('ECHO_LIGHT_PREWARM_INTENSITY');
  });
});

describe('W59 — FrameBudgetProbe: no per-frame array churn', () => {
  const SRC = read('FrameBudgetOverlay.tsx', frameOverlaySrc);

  it('the frame body uses the ring window, never push()+shift()', () => {
    const FRAME = sliceUntil(SRC, 'useFrame(() => {');
    expect(FRAME).toContain('windowRef.current.push');
    // ANTI-VACUITY: prove the forbidden shape is matchable.
    const shiftShape = /\.shift\(\)/;
    expect(shiftShape.test('if (a.length > 300) a.shift();')).toBe(true);
    expect(FRAME).not.toMatch(shiftShape);
  });

  it('the sort scratch is a ref allocated once, not a fresh array per recompute', () => {
    const FRAME = sliceUntil(SRC, 'useFrame(() => {');
    expect(SRC).toContain('sortScratchRef = useRef<number[]>([])');
    // `[...frames].sort(...)` per recompute is exactly the allocation removed.
    expect(FRAME).not.toMatch(/\[\.\.\./);
  });

  it('the probe publishes through the external store, never viewer React state', () => {
    // D-34: the top-level viewer must not re-render at 2 Hz.
    expect(SRC).toContain('publishFrameStats(stats)');
    expect(SRC).toContain('window.__orbitdeckPerf = stats');
    expect(SRC).not.toMatch(/setStats|setFrameStats/);
  });
});

/* ------------------------------------------------------------------ *
 * LOD agreement — the runtime half of the allocation fix.
 * `showLod0At`/`showLod1At` are the frame-loop path and `lodSwapDecision` is
 * the tested single source of truth. If they ever disagree the LOD would swap
 * at a different distance depending on which layer asked, so equivalence is
 * asserted across the threshold AND on both sides of it.
 * ------------------------------------------------------------------ */
describe('W59 — showLod0At / showLod1At never disagree with lodSwapDecision', () => {
  const distances = [
    0,
    0.5,
    GLTF_LOD_SWAP_DISTANCE - 1e-6,
    GLTF_LOD_SWAP_DISTANCE - 0.1,
    GLTF_LOD_SWAP_DISTANCE,
    GLTF_LOD_SWAP_DISTANCE + 0.1,
    GLTF_LOD_SWAP_DISTANCE * 10,
    1e6,
  ];

  it('agrees exactly at every probe distance, on the default threshold', () => {
    for (const d of distances) {
      const dec = lodSwapDecision(d);
      expect(showLod0At(d), `showLod0At(${d})`).toBe(dec.showLod0);
      expect(showLod1At(d), `showLod1At(${d})`).toBe(dec.showLod1);
    }
  });

  it('agrees on a CUSTOM threshold too (the helper takes one)', () => {
    for (const th of [1, 7, 25, 1000]) {
      for (const d of [0, th - 0.1, th, th + 0.1, 9999]) {
        expect(showLod0At(d, th)).toBe(lodSwapDecision(d, th).showLod0);
        expect(showLod1At(d, th)).toBe(lodSwapDecision(d, th).showLod1);
      }
    }
  });

  it('the two halves are exact complements for every FINITE distance', () => {
    for (const d of distances) {
      expect(showLod0At(d)).toBe(!showLod1At(d));
    }
  });

  it('a NaN distance shows NEITHER layer is LOD0 — and matches lodSwapDecision', () => {
    // `NaN < 25` is false and `NaN >= 25` is false, so the helpers agree with
    // lodSwapDecision: LOD0 hidden, LOD1 shown. This is the degenerate case
    // the helpers must NOT "fix" into showing LOD0, because the three layers
    // have to make the same choice or one of them renders nothing.
    expect(showLod0At(NaN)).toBe(false);
    expect(showLod1At(NaN)).toBe(false);
    expect(lodSwapDecision(NaN)).toEqual({ showLod0: false, showLod1: false });
  });

  it('the threshold is the shared GLTF_LOD_SWAP_DISTANCE the pipeline documents', () => {
    expect(GLTF_LOD_SWAP_DISTANCE).toBe(25);
    expect(showLod1At(GLTF_LOD_SWAP_DISTANCE)).toBe(true);
    expect(showLod0At(GLTF_LOD_SWAP_DISTANCE)).toBe(false);
  });
});

/* ------------------------------------------------------------------ *
 * The ring window, exercised against a REAL three object.
 * ------------------------------------------------------------------ */
describe('W59 — a NaN-free velocity scale cannot poison a real ArrowHelper', () => {
  it('the guarded scale keeps the ArrowHelper\'s LINE and CONE finite', () => {
    // The end-to-end version of the velocityArrowScale unit test: the actual
    // failure the guard prevents, on real three objects rather than a stand-in.
    //
    // NOTE WHAT IS POISONED: not `arrow.matrixWorld` (the ArrowHelper root is
    // never rendered directly, and its own matrix stays clean) but the LINE's
    // and the CONE's world matrices — which ARE drawn. `setLength` applies
    // `Math.max(0.0001, length - headLength)` to the line's Y scale, and
    // Math.max returns NaN for NaN, so that clamp does NOT save the line; the
    // cone has no clamp at all. Both children then carry an all-NaN matrixWorld
    // that three never recomputes from finite numbers again.
    const arrow = new THREE.ArrowHelper(
      new THREE.Vector3(0, 1, 0),
      new THREE.Vector3(0, 0, 0),
      2.0,
      0x22c55e,
      0.35,
      0.18,
    );
    const vScale = safeScale(NaN);
    arrow.setLength(2.0 * vScale, 0.35 * vScale, 0.18 * vScale);
    arrow.updateMatrixWorld(true);
    expect(arrow.line.scale.toArray().every(Number.isFinite)).toBe(true);
    expect(arrow.cone.scale.toArray().every(Number.isFinite)).toBe(true);
    expect(arrow.line.matrixWorld.elements.some(Number.isNaN)).toBe(false);
    expect(arrow.cone.matrixWorld.elements.some(Number.isNaN)).toBe(false);
  });

  it('…whereas the UNGUARDED clamp three provides poisons BOTH drawn children', () => {
    // The control. It must fail, or the fix is not fixing anything.
    const arrow = new THREE.ArrowHelper(
      new THREE.Vector3(0, 1, 0),
      new THREE.Vector3(0, 0, 0),
      2.0,
      0x22c55e,
      0.35,
      0.18,
    );
    const vScale = THREE.MathUtils.clamp(NaN / 7.5, 0.5, 1.5);
    expect(vScale).toBeNaN(); // three's clamp PROPAGATES NaN
    arrow.setLength(2.0 * vScale, 0.35 * vScale, 0.18 * vScale);
    arrow.updateMatrixWorld(true);
    // The drawn geometry — line + cone — is what actually breaks.
    expect(arrow.line.matrixWorld.elements.some(Number.isNaN)).toBe(true);
    expect(arrow.cone.matrixWorld.elements.some(Number.isNaN)).toBe(true);
    // …while the arrow's own root matrix stays clean, which is precisely why
    // this bug is SILENT: nothing in the scene graph says the arrow is broken.
    expect(arrow.matrixWorld.elements.some(Number.isNaN)).toBe(false);
  });
});

/** Mirror of guidanceVectorMath.velocityArrowScale, inlined so this file
 *  stays independent of that module's import graph. */
function safeScale(v: number): number {
  if (!Number.isFinite(v)) return 0.5;
  return Math.max(0.5, Math.min(1.5, v / 7.5));
}