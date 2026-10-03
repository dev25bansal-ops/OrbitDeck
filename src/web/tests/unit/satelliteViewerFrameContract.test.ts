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
 * K4-33. Throws if either anchor moves, so a rename cannot silently void the
 * contract.
 */
const LINES = src.split('\n');

const sliceUntil = (from: string): string => {
  const start = LINES.findIndex((l) => l.includes(from));
  if (start < 0) throw new Error('anchor not found: ' + from);
  for (let i = start; i < LINES.length; i++) {
    if (LINES[i] === '}' || LINES[i] === '};' || LINES[i] === ');') {
      return LINES.slice(start, i + 1).join('\n');
    }
  }
  throw new Error('closer never found for ' + from);
};

describe('K4-35 — FrameClampRig allocates nothing per frame', () => {
  const rig = sliceUntil('function FrameClampRig(');

  it('the useFrame body contains no Vector3 construction', () => {
    expect(rig).not.toMatch(/new THREE\./);
  });

  it('the useFrame body contains no .clone() of a camera vector', () => {
    expect(rig).not.toMatch(/\.clone\(/);
  });

  it('the direction vector is a reused module-scope scratch instead', () => {
    expect(src).toContain('const CLAMP_SCRATCH = new THREE.Vector3();');
    expect(rig).toContain('CLAMP_SCRATCH.copy(cam.position).sub(controls.target)');
  });
});

describe('K4-36 — the flare material ref is released when the sprite unmounts', () => {
  const rig = sliceUntil('function CinematicRig(');

  it('clears flareMatRef on deactivation/unmount (React never does it itself)', () => {
    expect(rig).toContain('flareMatRef.current = null;');
    expect(rig).toMatch(/useEffect\(\(\) => \(\) => \{[\s\S]*?\}, \[active\]\);/);
  });

  it('the material is still re-captured when a sprite mounts with a null ref', () => {
    expect(rig).toContain('if (!flareMatRef.current && flareSpriteRef.current) {');
  });
});

describe('K4-33 — the 3D fallback reports the cause it actually knows', () => {
  const panel = sliceUntil('const ViewerUnavailable:');

  it('accepts the caught error and shows it', () => {
    expect(panel).toContain('error?: string | null');
    expect(panel).toContain('{error}');
  });

  it('states the GPU cause ONLY when the context-lost path is the one that fired', () => {
    expect(panel).toContain('const causeKnown = onRetry !== undefined;');
    expect(panel).toContain("'The 3D view stopped on an error \u2014 cause unknown.'");
  });

  it('a local boundary keeps the caught message and hands it to the fallback', () => {
    expect(src).toContain('class ViewerErrorBoundary extends React.Component<');
    expect(src).toContain('static getDerivedStateFromError(');
    expect(src).toContain('<ViewerUnavailable error={this.state.message} />');
  });
});

describe('K4-32 — the AR button is gated on a RESOLVED probe, like the VR button', () => {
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

  it("matches the VR button's stricter gate", () => {
    expect(src).toContain('disabled={xrVrSupported !== true}');
  });
});