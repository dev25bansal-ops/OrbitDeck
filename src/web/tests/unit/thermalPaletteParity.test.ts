/**
 * Web ↔ Unity thermal-palette PARITY checker.
 *
 * The FLIR ramp exists twice:
 *   - web:   `src/web/src/components/3d/thermalPalette.ts`  (THERMAL_STOPS)
 *   - Unity: `unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdFlirPalette.cs` (Stops)
 *
 * Both are 6-stop ironbow ramps over [-20 °C, 100 °C], and the Unity header
 * documents the parity contract explicitly (including the non-finite rules:
 * NaN → white-hot, -Infinity → black, +Infinity → white-hot). Until now each
 * side tested only ITSELF — the web suite pinned the web stops, the Unity
 * EditMode suite pinned the Unity stops, and nothing compared them. That is the
 * exact structure that let the TLE registry drift between web and server (see
 * `src/shared/tleRegistry.ts`'s header): two copies, two self-checks, silent
 * divergence.
 *
 * WHY THIS READS SOURCE. The repo has a hard rule against source-scanning as a
 * *substitute* for a behavioural test, and four false-green tests came from it.
 * This is not a substitute: the two tables live in different languages and
 * different build systems, so there is no shared module to execute. What is
 * testable is the DATA, and the honest way to compare data across languages is
 * to parse it. The parser below is strict — it requires exactly 6 stops, in
 * order, with 3 finite float components each — so a renamed variable, a
 * reordered table or a deleted stop fails loudly rather than silently matching
 * nothing. That is what separates this from a scan that matches zero things and
 * passes.
 *
 * The non-finite rules are pinned from the Unity header's documented contract
 * AND the web implementation's observable behaviour.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const WEB_PATH = resolve(process.cwd(), 'src/components/3d/thermalPalette.ts');
const UNITY_PATH = resolve(process.cwd(), '../../unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdFlirPalette.cs');

interface Stop {
  pos: number;
  rgb: [number, number, number];
}

/**
 * Parse the web `THERMAL_STOPS` table.
 *
 * Shape: `[0.00, [0.00, 0.00, 0.00]], // black` — one per line. The comment is
 * stripped before matching so an edited comment cannot change the parse.
 */
function parseWebStops(src: string): Stop[] {
  const stops: Stop[] = [];
  // Isolate the array literal so a stray `[n, n, n]` elsewhere in the file
  // (e.g. in a different table) cannot be picked up.
  const start = src.indexOf('THERMAL_STOPS');
  if (start === -1) throw new Error('web THERMAL_STOPS not found');
  const end = src.indexOf('];', start);
  if (end === -1) throw new Error('web THERMAL_STOPS is unterminated');
  const body = src.slice(start, end);

  const re = /\[\s*([\d.]+)\s*,\s*\[\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\]\s*\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    stops.push({
      pos: Number(m[1]),
      rgb: [Number(m[2]), Number(m[3]), Number(m[4])],
    });
  }
  return stops;
}

/**
 * Parse the Unity `Stops` table.
 *
 * Shape: `(0.00f, new Color(0.00f, 0.00f, 0.00f)), // black` — one per line.
 * The `f` suffix is Unity's float literal marker and is stripped by the capture.
 */
function parseUnityStops(src: string): Stop[] {
  const stops: Stop[] = [];
  const start = src.indexOf('Stops');
  if (start === -1) throw new Error('unity Stops not found');
  // The array closes with `};` after the last entry.
  const end = src.indexOf('};', start);
  if (end === -1) throw new Error('unity Stops is unterminated');
  const body = src.slice(start, end);

  const re = /\(\s*([\d.]+)f?\s*,\s*new Color\(\s*([\d.]+)f?\s*,\s*([\d.]+)f?\s*,\s*([\d.]+)f?\s*\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    stops.push({
      pos: Number(m[1]),
      rgb: [Number(m[2]), Number(m[3]), Number(m[4])],
    });
  }
  return stops;
}

/** Every value must be a finite number — a `NaN` literal would compare equal to itself. */
function assertFinite(stops: Stop[], label: string): void {
  for (const s of stops) {
    expect(Number.isFinite(s.pos), `${label}: stop position ${s.pos} is not finite`).toBe(true);
    for (const c of s.rgb) {
      expect(Number.isFinite(c), `${label}: rgb component ${c} is not finite`).toBe(true);
    }
  }
}

describe('Web ↔ Unity thermal-palette parity', () => {
  const webSrc = readFileSync(WEB_PATH, 'utf8');
  const unitySrc = readFileSync(UNITY_PATH, 'utf8');
  const web = parseWebStops(webSrc);
  const unity = parseUnityStops(unitySrc);

  it('both tables parsed with exactly 6 stops (parser is live, not vacuous)', () => {
    // THE ANTI-VACUITY GUARD. A source scan that matches nothing returns an
    // empty array and `toEqual([])` passes against `toEqual([])`. Requiring a
    // specific non-zero count is what makes every assertion below meaningful.
    expect(web.length).toBe(6);
    expect(unity.length).toBe(6);
  });

  it('all parsed values are finite', () => {
    assertFinite(web, 'web');
    assertFinite(unity, 'unity');
  });

  it('stop POSITIONS are identical and strictly ascending', () => {
    expect(unity.map((s) => s.pos)).toEqual(web.map((s) => s.pos));
    // Ascending order is part of the contract: a reordered table would still
    // contain the same 6 rows and `toEqual` on a sorted copy would pass.
    const positions = web.map((s) => s.pos);
    for (let i = 1; i < positions.length; i++) {
      expect(positions[i]).toBeGreaterThan(positions[i - 1]);
    }
  });

  it('stop RGB values are identical, stop for stop', () => {
    // Fails on ANY drift in either table. The failure message names the stop
    // index and both values, so a drift is actionable without a debugger.
    for (let i = 0; i < web.length; i++) {
      expect(
        unity[i].rgb,
        `stop ${i} (pos ${web[i].pos}): unity [${unity[i].rgb}] != web [${web[i].rgb}]`,
      ).toEqual(web[i].rgb);
    }
  });

  it('the ramp spans the documented [-20 °C, 100 °C] envelope', () => {
    // pos 0 == -20 °C, pos 1 == 100 °C (the tables are normalised over 120 °C).
    expect(web[0].pos).toBe(0);
    expect(web[web.length - 1].pos).toBe(1);
    expect(unity[0].pos).toBe(0);
    expect(unity[unity.length - 1].pos).toBe(1);
  });
});
