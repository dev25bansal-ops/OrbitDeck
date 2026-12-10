// @vitest-environment node
/**
 * LIGHT-BACKGROUND TEXT CONTRAST — a source-level guard.
 *
 * THE DEFECT THIS PINS. Measured live 2026-11-30 with a canvas-based colour
 * resolver (jsdom cannot do real colour maths, so a DOM assertion would be
 * unreliable): the Real Ingest modal's tile attributions — "NOAA SWPC",
 * "GOES-18 1-8Å", "NASA WIND RTSW", "CelesTrak GP" — rendered at 8px in
 * `text-slate-400` on `bg-emerald-50`. Computed contrast: **2.43:1**, against
 * the 4.5:1 AA minimum for text that size. The Kp/X-Ray inline stamps had the
 * same problem at 10px.
 *
 * WHY A SOURCE GUARD AND NOT A RENDERED ONE. jsdom's getComputedStyle returns
 * the class string, not a resolved colour, and Tailwind v4 emits oklch() that
 * jsdom will not convert. A rendered contrast test would either be a no-op or
 * assert the wrong thing — the exact trap that produced three false audit
 * results in a row this session. So this test checks the CLASS CONTRACT at the
 * source: small, muted text must not use a token that is only legible on a dark
 * background when it sits inside a light-surface component.
 *
 * WHAT IT DOES NOT PROVE. That the resulting colour meets AA — only that the
 * known-bad pairing (small + slate-400 + light surface) is absent. A different
 * low-contrast pairing could still exist; the browser audit is the gate for
 * that, and this is the regression fence around the one that shipped.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const COMPONENTS = resolve(__dirname, '../../src/components');

/** Every .tsx under components/, excluding tests. */
function allComponentFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (entry.endsWith('.tsx') && !entry.includes('.test.')) out.push(full);
    }
  };
  walk(COMPONENTS);
  return out;
}

/**
 * `text-slate-400` is #94a3b8 — fine on the dark mcc-void shell (~7:1), but
 * 2.3-2.4:1 on slate-100 / emerald-50. A class string is treated as a
 * light-surface context when it carries one of those light background tokens.
 */
const LIGHT_SURFACE = /bg-(white|slate-50|slate-100|emerald-50|sky-50|amber-50|brief-sheet|brief-paper|brief-tint)/;
const LOW_CONTRAST_MUTED = /text-(slate-400|gray-400|slate-300)/;

describe('small muted text is not placed on a light surface', () => {
  it('no element pairs a low-contrast muted colour with a light background', () => {
    const offenders: string[] = [];
    for (const file of allComponentFiles()) {
      const src = readFileSync(file, 'utf8');
      // Walk class strings (rough heuristic: quoted regions) rather than lines,
      // so a className split across lines is still one unit.
      for (const m of src.matchAll(/"[^"\n]*"|'[^'\n]*'/g)) {
        const cls = m[0];
        if (!LIGHT_SURFACE.test(cls)) continue;
        const muted = cls.match(LOW_CONTRAST_MUTED);
        if (!muted) continue;
        // DISABLED CONTROLS ARE EXEMPT (WCAG 2.1 SC 1.4.3: "text or images of
        // text that are part of an inactive user interface component ... have no
        // contrast requirement"). The CampaignRunner hits are disabled Pause /
        // Resume / Complete buttons in `bg-slate-100 text-slate-400` — the
        // conventional disabled affordance. Raising their contrast would make a
        // disabled control look enabled, which is the worse defect.
        //
        // The guard lives OUTSIDE the quoted class string, e.g.
        //   <button disabled={!isRunning} className={`... ${!isRunning
        //     ? 'bg-slate-100 text-slate-400 border-slate-200' : ...}`}>
        // so scan the enclosing statement (back to the previous `<` tag start).
        const tagStart = src.lastIndexOf('<', m.index!);
        const context = src.slice(Math.max(0, tagStart), m.index! + cls.length);
        const isDisabledState = /\bdisabled=\{/.test(context) || /Disabled\s*\?/.test(cls);
        if (isDisabledState) continue;
        const line = src.slice(0, m.index).split('\n').length;
        offenders.push(`${file.slice(file.indexOf('components'))}:${line} — ${muted[0]} on a light surface`);
      }
    }
    expect(offenders, 'small muted text placed on a light background fails WCAG AA').toEqual([]);
  });

  /**
   * Positive-direction guard: the fix must remain visible. If someone deletes
   * the attribution lines entirely this passes trivially — so assert the
   * component still SHOWS those attributions, in a legible class.
   *
   * CONTRACT UPDATE (2026-12-01): the Real Ingest modal was dark-themed, so the
   * old `text-[8px] text-slate-600` pairing (legible on light emerald-50, but
   * ~2:1 on the dark panel) is now WRONG on the surface it sits on. The muted
   * tier on this surface is `text-mcc-faint` (#8296ae), the token index.css
   * documents as clearing WCAG AA on every surface incl. panel2 (5.08:1 worst
   * case). This still fails if someone regresses to slate-400-on-light.
   */
  it('the Real Ingest attributions still render, in a legible class', () => {
    const src = readFileSync(
      join(COMPONENTS, 'live/RealDataStreamingModal.tsx'),
      'utf8',
    );
    // The sources a user must be able to read.
    for (const source of ['NOAA SWPC', 'GOES-18', 'NASA WIND RTSW', 'CelesTrak GP']) {
      expect(src, `attribution "${source}" disappeared`).toContain(source);
    }
    // The actual source cells now inherit normal body size and use the dark-surface token.
    expect(src).toMatch(/<dd className="[^"]*text-mcc-faint">\{source\}<\/dd>/);
    expect(src).not.toMatch(/text-\[8px\][^"\n]*\{source\}/);
    expect(src).not.toContain('text-[8px] text-slate-400');
    expect(src).not.toContain('text-[8px] text-slate-600');
  });
});
