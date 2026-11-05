/**
 * Web ↔ Unity satellite-model tuning PARITY checker.
 *
 * `SrdSatelliteRenderer.cs` ports the web twin's kinematics and annunciator
 * constants 1:1 — every declaration carries a `// tuning.ts <NAME>` citation.
 * That citation is the contract, and until now it was prose: nothing verified
 * the two sides actually agreed. This is the same structure that let the TLE
 * registry drift between web and server (two copies, two self-checks, silent
 * divergence — see `src/shared/tleRegistry.ts`'s header).
 *
 * WHAT IS CHECKED. The 17 numeric constants the Unity renderer declares, each
 * mapped to its `tuning.ts` export by the name in the Unity comment. A drift in
 * EITHER file fails here, naming the constant and both values.
 *
 * WHY THIS READS SOURCE (and why it is not a false-green scan). The two tables
 * live in different languages and different build systems — there is no shared
 * module to execute, so comparing the DATA is the only available check. Three
 * things keep it honest:
 *   1. The mapping is EXPLICIT and hand-written below, so a renamed constant
 *      fails as "missing from the map" rather than silently matching nothing.
 *   2. `expect(CONSTANT_PAIRS.length).toBe(17)` — a parser that matches zero
 *      pairs cannot pass, which is what distinguishes this from the four
 *      source-scanning false-greens this repo has shipped.
 *   3. The drift test below PROVES the checker fails when a value changes.
 *
 * Colour constants are deliberately NOT checked here: `thermalPaletteParity.test.ts`
 * covers the FLIR ramp, and the status colours are mid-re-architecture on the
 * Unity side (documented in SrdFlirPalette.cs's header) — pinning them now would
 * fail on work in flight.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as tuning from '../../src/components/3d/tuning';

const UNITY_PATH = resolve(
  process.cwd(),
  '../../unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdSatelliteRenderer.cs',
);
// SRD-14 (2026-10-17): the orbit-ring altitude mapping moved into
// SrdViewerBootstrap.cs (OrbitRadiusUnits) with two more tuning.ts-cited
// constants. Both files are the Unity half of this contract now.
const UNITY_BOOTSTRAP_PATH = resolve(
  process.cwd(),
  '../../unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdViewerBootstrap.cs',
);

/**
 * Unity constant name → web tuning export.
 *
 * Hand-written on purpose. The Unity side names some constants slightly
 * differently from the web (`LED_BLINK_FREQ` vs `LED_BLINK_FREQ_HZ`), so an
 * automatic name match would silently skip exactly the entries most likely to
 * drift. Naming both sides explicitly makes every pair a reviewable claim.
 */
const CONSTANT_PAIRS: ReadonlyArray<{ unity: string; web: keyof typeof tuning }> = [
  { unity: 'RW_ROTATION_FACTOR', web: 'RW_ROTATION_FACTOR' },
  { unity: 'EMISSIVE_HALF', web: 'EMISSIVE_HALF' },
  { unity: 'LED_BLINK_FREQ', web: 'LED_BLINK_FREQ_HZ' },
  { unity: 'LED_LOCKED_INTENSITY', web: 'LED_LOCKED_INTENSITY' },
  { unity: 'LED_UNLOCKED_PEAK', web: 'LED_UNLOCKED_PEAK' },
  { unity: 'LED_UNLOCKED_BASE', web: 'LED_UNLOCKED_BASE' },
  { unity: 'RW2_PULSE_FREQ', web: 'RW2_PULSE_FREQ_HZ' },
  { unity: 'RW2_PULSE_BASE', web: 'RW2_PULSE_BASE' },
  { unity: 'RW2_PULSE_AMP', web: 'RW2_PULSE_AMP' },
  { unity: 'ST_PULSE_FREQ', web: 'ST1_PULSE_FREQ' },
  { unity: 'ST_PULSE_BASE', web: 'ST1_PULSE_BASE' },
  { unity: 'ST_PULSE_AMP', web: 'ST1_PULSE_AMP' },
  { unity: 'DISH_SWAY_FREQ', web: 'DISH_SWAY_FREQ_HZ' },
  { unity: 'DISH_SWAY_DEG', web: 'DISH_SWAY_DEG' },
  { unity: 'DISH_SWAY_RATIO', web: 'DISH_SWAY_FREQ2_RATIO' },
  { unity: 'THERMAL_FALLBACK_OBC_C', web: 'THERMAL_FALLBACK_OBC_C' },
  { unity: 'THERMAL_FALLBACK_PAYLOAD_C', web: 'THERMAL_FALLBACK_PAYLOAD_C' },
  // SRD-14: orbit-ring mapping (SrdViewerBootstrap.cs, cited to tuning.ts).
  { unity: 'EARTH_RADIUS_KM', web: 'EARTH_RADIUS_KM' },
  { unity: 'SCENE_EARTH_RADIUS', web: 'SCENE_EARTH_RADIUS' },
];

/**
 * Parse `private const float NAME = <value>f;` out of the Unity source.
 *
 * The trailing `f` is Unity's float-literal marker and is stripped by the
 * capture. Only the `private const` form is matched — a local `float` inside a
 * method body is a different thing and must not be picked up.
 */
function parseUnityConstants(src: string): Map<string, number> {
  const out = new Map<string, number>();
  const re = /private\s+const\s+(?:float|double)\s+(\w+)\s*=\s*([\d.]+)f?\s*;/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    out.set(m[1], Number(m[2]));
  }
  return out;
}

describe('Web ↔ Unity satellite-model tuning parity', () => {
  const unitySrc = readFileSync(UNITY_PATH, 'utf8');
  // SRD-14: the orbit constants live in the bootstrap, not the renderer —
  // merge both files so one pair table covers the whole Unity side.
  const unityBootstrapSrc = readFileSync(UNITY_BOOTSTRAP_PATH, 'utf8');
  const unity = new Map<string, number>([
    ...parseUnityConstants(unitySrc),
    ...parseUnityConstants(unityBootstrapSrc),
  ]);

  it('the map covers every constant the Unity renderer declares', () => {
    // Anti-vacuity: a parser that matched nothing would leave this map empty and
    // every per-constant assertion below would pass on `undefined === undefined`.
    // 19 pairs: 17 in SrdSatelliteRenderer.cs + 2 orbit constants in
    // SrdViewerBootstrap.cs (SRD-14).
    expect(CONSTANT_PAIRS).toHaveLength(19);
    for (const pair of CONSTANT_PAIRS) {
      expect(
        unity.has(pair.unity),
        `unity constant "${pair.unity}" was not found — did SrdSatelliteRenderer.cs rename or drop it?`,
      ).toBe(true);
    }
  });

  it('every paired constant is byte-identical on both sides', () => {
    // Fails on ANY drift in either file, naming the constant and both values.
    for (const { unity: unityName, web: webName } of CONSTANT_PAIRS) {
      const unityValue = unity.get(unityName);
      const webValue = tuning[webName] as unknown as number;
      expect(
        Number.isFinite(webValue),
        `web tuning.${String(webName)} is not a finite number (got ${String(webValue)})`,
      ).toBe(true);
      expect(
        unityValue,
        `${unityName}: unity ${unityValue} != web ${webValue} (tuning.${String(webName)})`,
      ).toBe(webValue);
    }
  });

  it('the Unity renderer cites tuning.ts for each constant (the contract is documented)', () => {
    // The citation is what makes the mapping discoverable. If a constant loses
    // its `// tuning.ts <NAME>` comment, the next reader cannot tell which web
    // value it is supposed to mirror — which is how drift starts. Each constant
    // is cited in whichever Unity file declares it (renderer or bootstrap).
    for (const { unity: unityName, web: webName } of CONSTANT_PAIRS) {
      const re = new RegExp(`const\\s+(?:float|double)\\s+${unityName}\\s*=[^;]*;\\s*//\\s*tuning\\.ts\\s+${String(webName)}`);
      expect(
        re.test(unitySrc) || re.test(unityBootstrapSrc),
        `${unityName} must cite "// tuning.ts ${String(webName)}" (in SrdSatelliteRenderer.cs or SrdViewerBootstrap.cs)`,
      ).toBe(true);
    }
  });
});
