// @vitest-environment node
/**
 * TOKEN CONTRAST RATIOS — a numeric WCAG guard over the @theme hexes.
 *
 * WHY NUMBERS, NOT CLASS STRINGS. lightSurfaceContrast.test.ts pins the
 * class contract (the historical slate-400-on-light defect) and
 * primaryColourSemantics.test.ts pins family-accent wiring; neither COMPUTES
 * a ratio. A token edit — "lighten this hairline a touch" — could therefore
 * silently push a load-bearing input border below WCAG 2.2 SC 1.4.11
 * (non-text contrast, 3:1) or a text tier below SC 1.4.3 (4.5:1) while every
 * class-string assertion stayed green. This file parses the hexes out of
 * src/index.css with node:fs (legal here: tests/unit is outside
 * tsconfig.app's src/** include) and computes WCAG relative luminance:
 *
 *   channel c = v/255; linear = c <= 0.04045 ? c/12.92 : ((c+0.055)/1.055)^2.4
 *   L = 0.2126*R + 0.7152*G + 0.0722*B
 *   ratio = (Llighter + 0.05) / (Ldarker + 0.05)
 *
 * Sanity anchors (black/white = 21.00, #777777/white ≈ 4.48) are pinned first
 * so a broken luminance function fails loudly instead of passing vacuously.
 *
 * BORDER PAIRS PINNED AT >= 3.0 (SC 1.4.11, input/control borders):
 *   brief-line vs brief-sheet/paper/tint; mcc-line-strong vs mcc-panel2/panel/void.
 * mcc-line is deliberately NOT pinned: it is the decorative hairline
 * (244 use sites, mostly internal dividers / grid gaps / hover fills).
 * Lightening it to 3:1 on panel2 needs luminance >= 0.1712, which would drop
 * text-mcc-dim on bg-mcc-line hovers (5.56:1 today) below 4.5:1 — a worse
 * trade. SC 1.4.11 only requires 3:1 for borders that identify a component
 * or its state; internal dividers inside an already-identified card are
 * exempt, and FmecaMappingModal's textarea + .od-control ride the strong
 * tokens pinned here.
 *
 * TEXT PAIRS PINNED AT >= 4.5 (SC 1.4.3) on their worst-case hosts, so a
 * future token edit cannot silently regress the tiers the 2026-12 audit
 * measured at >= 5.5:1. Hosts sampled: brief-sheet/paper/tint (public
 * surfaces) and mcc-panel2/panel/void (console surfaces).
 *
 * RED-ON-REVERT: reverting brief-line to #cbd6e1 (1.27:1 on tint) or
 * mcc-line-strong to #456079 (2.17:1 on panel2) fails the border asserts.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const SRC = resolve(__dirname, '../../src');
const css = readFileSync(join(SRC, 'index.css'), 'utf8').replace(/\r\n/g, '\n');

function tokenHex(name: string): string {
  const m = css.match(new RegExp(`--color-${name}:\\s*(#[0-9a-fA-F]{6})`));
  if (!m) throw new Error(`--color-${name} not found in src/index.css @theme`);
  return m[1].toLowerCase();
}

function luminance(hex: string): number {
  const lin = (i: number): number => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(1) + 0.7152 * lin(3) + 0.0722 * lin(5);
}

function ratio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

const T = {
  'brief-paper': tokenHex('brief-paper'),
  'brief-sheet': tokenHex('brief-sheet'),
  'brief-tint': tokenHex('brief-tint'),
  'brief-ink': tokenHex('brief-ink'),
  'brief-muted': tokenHex('brief-muted'),
  'brief-line': tokenHex('brief-line'),
  'brief-mark': tokenHex('brief-mark'),
  'mcc-void': tokenHex('mcc-void'),
  'mcc-panel': tokenHex('mcc-panel'),
  'mcc-panel2': tokenHex('mcc-panel2'),
  'mcc-line': tokenHex('mcc-line'),
  'mcc-line-strong': tokenHex('mcc-line-strong'),
  'mcc-text': tokenHex('mcc-text'),
  'mcc-dim': tokenHex('mcc-dim'),
  'mcc-faint': tokenHex('mcc-faint'),
  'mcc-nominal': tokenHex('mcc-nominal'),
  'mcc-caution': tokenHex('mcc-caution'),
  'mcc-critical': tokenHex('mcc-critical'),
  'mcc-info': tokenHex('mcc-info'),
  'mcc-crew': tokenHex('mcc-crew'),
} as const;

describe('token contrast — luminance maths sanity', () => {
  it('black on white is 21:1 and #777777 on white is ~4.48:1', () => {
    expect(ratio('#000000', '#ffffff')).toBeCloseTo(21, 1);
    expect(ratio('#777777', '#ffffff')).toBeCloseTo(4.48, 1);
  });

  it('every pinned token parses as a 6-digit hex in @theme', () => {
    for (const [name, hex] of Object.entries(T)) {
      expect(hex, `--color-${name}`).toMatch(/^#[0-9a-f]{6}$/);
    }
    expect(css.length).toBeGreaterThan(2000);
  });
});

describe('WCAG 1.4.11 non-text borders >= 3:1 (input/control borders)', () => {
  it('brief-line clears 3:1 on sheet/paper/tint', () => {
    for (const host of ['brief-sheet', 'brief-paper', 'brief-tint'] as const) {
      expect(
        ratio(T['brief-line'], T[host]),
        `brief-line ${T['brief-line']} on ${host} ${T[host]}`,
      ).toBeGreaterThanOrEqual(3.0);
    }
  });

  it('mcc-line-strong clears 3:1 on panel2/panel/void', () => {
    for (const host of ['mcc-panel2', 'mcc-panel', 'mcc-void'] as const) {
      expect(
        ratio(T['mcc-line-strong'], T[host]),
        `mcc-line-strong ${T['mcc-line-strong']} on ${host} ${T[host]}`,
      ).toBeGreaterThanOrEqual(3.0);
    }
  });
});

describe('WCAG 1.4.3 text tiers >= 4.5:1 on worst-case hosts', () => {
  it('brief ink/muted/mark clear 4.5 on sheet/paper/tint', () => {
    for (const fg of ['brief-ink', 'brief-muted', 'brief-mark'] as const) {
      for (const host of ['brief-sheet', 'brief-paper', 'brief-tint'] as const) {
        expect(
          ratio(T[fg], T[host]),
          `${fg} ${T[fg]} on ${host} ${T[host]}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('mcc text/dim/faint/severity/info clear 4.5 on panel2/panel/void', () => {
    const fgs = [
      'mcc-text',
      'mcc-dim',
      'mcc-faint',
      'mcc-nominal',
      'mcc-caution',
      'mcc-critical',
      'mcc-info',
      'mcc-crew',
    ] as const;
    for (const fg of fgs) {
      for (const host of ['mcc-panel2', 'mcc-panel', 'mcc-void'] as const) {
        expect(
          ratio(T[fg], T[host]),
          `${fg} ${T[fg]} on ${host} ${T[host]}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('text on bg-mcc-line hover fills still clears 4.5 for text/dim (why mcc-line stays dark)', () => {
    // bg-mcc-line hosts hover fills under text-mcc-text / text-mcc-dim today.
    // Pinning this pair is what forbids "fixing" mcc-line by lightening it.
    expect(
      ratio(T['mcc-text'], T['mcc-line']),
      `mcc-text on mcc-line ${T['mcc-line']}`,
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      ratio(T['mcc-dim'], T['mcc-line']),
      `mcc-dim on mcc-line ${T['mcc-line']}`,
    ).toBeGreaterThanOrEqual(4.5);
  });
});
