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
      // inside a quote on this line.
      let inS = false, inD = false, inT = false;
      for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (c === "'" && !inD && !inT) inS = !inS;
        else if (c === '"' && !inS && !inT) inD = !inD;
        else if (c === '`' && !inS && !inD) inT = !inT;
        else if (c === '/' && line[i + 1] === '/' && !inS && !inD && !inT) {
          return line.slice(0, i);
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

describe('OrbitalMotionRig frame loop — non-finite telemetry cannot poison the accumulator', () => {
  it('routes the period through the NaN-safe clamp, not a bare Math.max', () => {
    // W59: `Math.max(FLOOR, NaN * 60)` is NaN — Math.max propagates NaN. That NaN
    // reached `thetaRef.current += ...`, and because thetaRef is an ACCUMULATOR
    // the corruption persisted for the rest of the session even after telemetry
    // recovered. safeOrbitalPeriodSec (earthFrameMath.ts) maps it to the floor.
    expect(rigFrame).toContain('safeOrbitalPeriodSec(');
    expect(stripComments(rigFrame)).not.toMatch(/Math\.max\(ORBITAL_PERIOD_FLOOR_S/);
    // The bare-Math.max form must still be visible in the module's own test
    // surface... no: assert the raw JS semantics it is avoiding.
    expect(Math.max(60, NaN * 60)).toBeNaN();
  });

  it('routes the orbit radius through the NaN-safe helper', () => {
    // A NaN orbitRadius produced a NaN g.position, which is exactly what the rig
    // publishes into worldPosRef — and that is what RealisticSpaceEnvironment
    // turns into an all-NaN quaternion on the Earth, the clouds and the
    // ground-station sync group (three never recovers from a NaN matrixWorld).
    expect(rigFrame).toContain('orbitRadiusUnits(');
    expect(stripComments(rigFrame)).not.toMatch(/SCENE_EARTH_RADIUS \+ altitudeKm \/ KM_PER_UNIT/);
  });

  it('the phase accumulator recovers from a poisoned value instead of latching it', () => {
    // W59: the original guard was `if (theta > 2π) theta %= 2π` — upward only,
    // and no NaN recovery at all. Both directions are now handled plus a reset.
    expect(rigFrame).toContain('if (!Number.isFinite(thetaRef.current))');
    expect(rigFrame).toContain('thetaRef.current %= Math.PI * 2;');
    expect(rigFrame).toContain('thetaRef.current < -Math.PI * 2');
  });

  it('still publishes the world position in BOTH frame modes', () => {
    // W101/4.2 contract: LVLH pins the rig at the origin, but readers such as
    // GroundStationBeams need a valid satellite position in both modes. Two call
    // sites — one per branch — and losing either one silently starves the beams.
    expect(rigFrame.match(/g\.getWorldPosition\(/g)?.length ?? 0).toBe(2);
  });
});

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
    // The anchor write now sits inside the lonFinite block (the dot's latitude
    // capture shares the guard — reviewer finding #6 fix); the guard itself is
    // the contract, so pin the block opening + the write inside it.
    expect(envFrame).toContain('if (lonFinite) {');
    expect(envFrame).toContain('lonAnchorRef.current = s.longitudeDeg;');
    expect(envFrame).toContain('} else if (lonFinite) {');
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