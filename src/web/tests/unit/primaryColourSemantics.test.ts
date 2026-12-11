// @vitest-environment node
/**
 * PRIMARY-ACTION RULE pin (the rule text lives as a comment on
 * `.od-control-primary` in src/index.css — update that comment and this
 * test together).
 *
 * THE RULE: a primary action takes the interactive accent of its surface
 * family — console (dark) → --color-mcc-info on .od-control-primary;
 * brief/paper (public) → --color-brief-mark on .od-public-primary. The same
 * accent is the family's focus-visible colour (:focus-visible default vs
 * the .od-public/.od-landing override). Severity colours never fill a
 * primary action.
 *
 * WHY A SOURCE GUARD: a `?raw` import of index.css returns the empty string
 * under vitest (the @tailwindcss/vite plugin transforms CSS before ?raw can
 * see it — groundWallMath.test.ts documents the same trap), and jsdom
 * resolves class STRINGS, not computed colour (mccPaletteContract.test.ts).
 * So this reads index.css from disk with node:fs (legal here: tests/unit is
 * outside tsconfig.app's src/** include and may use node types) and pins the
 * class→token wiring textually, plus the family usage halves: the two
 * primary classes must still be USED on their own families (a rename that
 * drops every caller would otherwise pass the absence scans vacuously).
 *
 * RED-ON-REVERT: reverting .od-public-primary to the old blue, or
 * .od-control-primary to brief-mark, fails the fill assertions; deleting
 * the rule comment fails the comment assertion; un-coupling
 * --color-mcc-accent from --color-mcc-info fails the alias assertion.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const SRC = resolve(__dirname, '../../src');
const css = readFileSync(join(SRC, 'index.css'), 'utf8').replace(/\r\n/g, '\n');

/** Body of the first `selector { … }` block (flat CSS: no nesting inside). */
function ruleBody(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  if (!m) throw new Error(`selector ${selector} not found in src/index.css`);
  return m[1];
}

describe('primary-action rule — one accent per surface family (index.css)', () => {
  it('SCAN SELF-TEST: index.css loaded from disk and is non-empty', () => {
    expect(css.length).toBeGreaterThan(2000);
    expect(css).toContain('@theme');
  });

  it('the PRIMARY-ACTION RULE is written in index.css', () => {
    expect(css).toContain('PRIMARY-ACTION RULE');
    expect(css).toContain('--color-mcc-info');
    expect(css).toContain('--color-brief-mark');
  });

  it('.od-control-primary fills with the console accent (mcc-info), void text', () => {
    const body = ruleBody('.od-control-primary');
    expect(body).toContain('background: var(--color-mcc-info)');
    expect(body).toContain('border-color: var(--color-mcc-info)');
    expect(body).toContain('color: var(--color-mcc-void)');
    expect(body).not.toContain('brief-mark');
  });

  it('.od-public-primary fills with the brief accent (brief-mark), sheet text', () => {
    const body = ruleBody('.od-public-primary');
    expect(body).toContain('background: var(--color-brief-mark)');
    expect(body).toContain('border-color: var(--color-brief-mark)');
    expect(body).toContain('color: var(--color-brief-sheet)');
    expect(body).not.toContain('mcc-info');
  });

  it('focus-visible accent matches the family: console mcc-info, brief brief-mark', () => {
    const focus = css.match(/:where\(:focus-visible\)\s*\{([^}]*)\}/);
    if (!focus) throw new Error(':where(:focus-visible) rule not found in index.css');
    expect(focus[1]).toContain('outline: 2px solid var(--color-mcc-info)');
    expect(css).toMatch(
      /:where\(\.od-public,\s*\.od-landing\)\s*:where\(:focus-visible\)[\s\S]{0,160}outline-color:\s*var\(--color-brief-mark\)/,
    );
  });

  it('@theme aliases stay coupled: --color-mcc-accent === --color-mcc-info value', () => {
    const info = css.match(/--color-mcc-info:\s*(#[0-9a-fA-F]+)/)?.[1];
    const accent = css.match(/--color-mcc-accent:\s*(#[0-9a-fA-F]+)/)?.[1];
    expect(info, '--color-mcc-info declaration missing from @theme').toBeTruthy();
    expect(accent, '--color-mcc-accent declaration missing from @theme').toBeTruthy();
    expect(accent!.toLowerCase()).toBe(info!.toLowerCase());
  });

  it('no severity colour fills a primary class', () => {
    for (const sel of ['.od-control-primary', '.od-public-primary']) {
      const body = ruleBody(sel);
      expect(body, sel).not.toMatch(/mcc-(nominal|caution|critical|crew)/);
    }
  });

  it('the primary classes are still USED (family halves are load-bearing)', () => {
    const consoleUse = readFileSync(join(SRC, 'components/layout/ModalChrome.tsx'), 'utf8');
    expect(consoleUse).toContain('od-control-primary');
    const landingUse = readFileSync(join(SRC, 'components/landing/LandingView.tsx'), 'utf8');
    expect(landingUse).toContain('od-public-primary');
    const adoptionUse = readFileSync(join(SRC, 'components/adoption/AdoptionWorkspace.tsx'), 'utf8');
    expect(adoptionUse).toContain('od-public-primary');
  });
});
