// @vitest-environment node
/**
 * The limits register is DERIVED — and a derived file with no freshness gate is
 * exactly the "surface that looks complete" defect this project keeps finding.
 *
 * THE DEFECT THIS CLOSES. `src/web/scripts/build-limits-register.mjs` exists so
 * the page that tells a reader what OrbitDeck cannot do "cannot drift from the
 * sections" (its own header). Nothing checked that it hadn't. Measured
 * 2026-11-29: the committed `__limits__.md` was two commits stale — an entire
 * "Honest limits" paragraph added to `fault-taxonomy-mapping.md` (the 78%
 * modelling-gap measurement) had never reached the register a buyer actually
 * reads, and neither had corrected `server.ts` citations from the same session.
 *
 * WHAT THIS DOES. Shells the generator's `--check` mode, which recomputes the
 * register from the source sections in memory and compares it byte-for-byte
 * against the committed file. Drift fails with a run-this-command message.
 *
 * WHAT IT DOES NOT PROVE. That the source sections are correct — only that the
 * aggregate faithfully reflects them. A wrong claim copied correctly still
 * passes here; the citation and content-drift suites are for that.
 */
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

/** src/web/tests/unit → src/web */
const WEB_ROOT = resolve(__dirname, '../..');
const SCRIPT = resolve(WEB_ROOT, 'scripts/build-limits-register.mjs');

describe('limits register freshness', () => {
  it('the generator exists where this test expects it', () => {
    // If the script moves, this test must fail loudly rather than silently pass
    // by never running the check — the failure mode of a guard that guards nothing.
    expect(existsSync(SCRIPT)).toBe(true);
  });

  it('__limits__.md is regenerated from the current sections', () => {
    let output = '';
    let failed = false;
    try {
      output = execFileSync(process.execPath, [SCRIPT, '--check'], { cwd: WEB_ROOT, encoding: 'utf8' });
    } catch (err) {
      failed = true;
      output = String((err as { stderr?: string; stdout?: string }).stderr
        ?? (err as { stdout?: string }).stdout ?? err);
    }
    expect(
      failed,
      `the limits register has drifted from its source sections:\n${output}\n` +
        'Regenerate it with: node src/web/scripts/build-limits-register.mjs',
    ).toBe(false);
    expect(output).toContain('is current');
  });

  /**
   * THE OTHER GENERATOR HAS A --check THAT NOTHING RAN.
   *
   * build-adoption.mjs already had a `--check` mode (its line 19) and its own
   * "is stale — run npm run adoption:build" guard, so it looked covered. But
   * grepping the tree on 2026-11-29 found no npm script, no CI step and no test
   * invoking it — the safety existed and was wired to nothing. This asserts the
   * `adoption:check` script is present AND actually passes, so a stale
   * adoptionRegistry.ts or adoptionContent.ts fails here rather than shipping.
   */
  it('the adoption registry and loader are also current (the unused --check is now used)', () => {
    const buildScript = resolve(WEB_ROOT, 'scripts/build-adoption.mjs');
    expect(existsSync(buildScript)).toBe(true);

    let output = '';
    let failed = false;
    try {
      output = execFileSync(process.execPath, [buildScript, '--check'], { cwd: WEB_ROOT, encoding: 'utf8' });
    } catch (err) {
      failed = true;
      output = String((err as { stderr?: string; stdout?: string }).stderr
        ?? (err as { stdout?: string }).stdout ?? err);
    }
    expect(
      failed,
      `adoptionRegistry.ts / adoptionContent.ts have drifted from the markdown:\n${output}\n` +
        'Regenerate with: node src/web/scripts/build-adoption.mjs',
    ).toBe(false);

    // The npm script must exist and chain BOTH checks, or a developer following
    // the docs runs only half the guard.
    const pkg = JSON.parse(
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      require('node:fs').readFileSync(resolve(WEB_ROOT, 'package.json'), 'utf8'),
    ) as { scripts?: Record<string, string> };
    const script = pkg.scripts?.['adoption:check'] ?? '';
    expect(script, 'no adoption:check script').toContain('build-adoption.mjs --check');
    expect(script, 'adoption:check omits the limits register').toContain('build-limits-register.mjs --check');
  });
});
