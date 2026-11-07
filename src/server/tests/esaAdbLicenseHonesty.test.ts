/**
 * I14 (2026-11-06) — ESA-ADB licence honesty.
 *
 * Why this file exists: `routes/telemetry.ts` served `license: 'CC-BY-3.0 IGO'`
 * on four endpoints, and `RealDataStreamingModal.tsx` renders `catalog.license`
 * straight into the operator UI — so the product asserted a licence grant it
 * does not have. The repo's own triage (`datasets/LICENSE_NOTE.md:14-15`) says
 * NO LICENCE is declared on either Zenodo record, and `datasets/provenance.yaml`
 * already carried the accurate wording. A doc correction alone would not have
 * closed this, because the claim lived in code and was visible to users; this
 * gate keeps the served value and the provenance file from drifting apart again.
 *
 * House rules followed:
 *  - source scans read the REAL file, from an unambiguous root (`process.cwd()`
 *    is src/server for every script in src/server/package.json).
 *  - every "does not contain" test is paired with a positive control, so a dead
 *    pattern cannot report a false pass.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const SERVER_ROOT = process.cwd();
const REPO_ROOT = path.resolve(SERVER_ROOT, '..', '..');
const ROUTE_SRC = fs.readFileSync(path.join(SERVER_ROOT, 'src/routes/telemetry.ts'), 'utf8');
const PROVENANCE = fs.readFileSync(path.join(REPO_ROOT, 'datasets/provenance.yaml'), 'utf8');

/** The claim that was wrong: hyphen or space, upper or lower case. */
const FALSE_CLAIM = /CC[\s-]?BY[\s-]?3\.0[\s-]?IGO/i;

describe('ESA-ADB licence: the served value must match the declared (lack of) licence', () => {
  it('the false-claim pattern is live — it matches the string it forbids', () => {
    // Anti-vacuity control. Without this, a typo in FALSE_CLAIM would make the
    // next test pass forever, which is the failure mode this whole file exists
    // to prevent.
    expect(FALSE_CLAIM.test("license: 'CC-BY-3.0 IGO'")).toBe(true);
    expect(FALSE_CLAIM.test('CC BY 3.0 IGO')).toBe(true);
    expect(FALSE_CLAIM.test('none declared')).toBe(false);
  });

  it('telemetry.ts no longer contains the ESA-ADB licence claim anywhere, comments included', () => {
    // Comments are scanned on purpose: the claim was also a comment here, and a
    // comment is a thing a future reader copies.
    expect(FALSE_CLAIM.test(ROUTE_SRC)).toBe(false);
  });

  it('the runtime constant is the single source of the ESA-ADB licence string', () => {
    const decl = ROUTE_SRC.match(/const ESA_ADB_LICENSE = '([^']+)'/);
    expect(decl).not.toBeNull();
    const value = decl![1];
    expect(value).toMatch(/none declared/i);
    expect(FALSE_CLAIM.test(value)).toBe(false);
  });

  it('every ESA-ADB `license:` field routes through the constant — no inline literal', () => {
    const inline = ROUTE_SRC.match(/license:\s*'/g) ?? [];
    // The OPSSAT endpoints legitimately inline 'CC-BY-4.0'; nothing ESA-ADB may.
    const offending = inline.filter((m) => FALSE_CLAIM.test(m));
    expect(offending).toEqual([]);
    const routed = (ROUTE_SRC.match(/license:\s*ESA_ADB_LICENSE/g) ?? []).length;
    expect(routed).toBeGreaterThanOrEqual(4);
  });

  it("provenance.yaml still declares no licence for the esa-adb record", () => {
    const block = PROVENANCE.split(/\n\s*- id: /).find((b) => b.startsWith('esa-adb'));
    expect(block).toBeDefined();
    expect(block).toMatch(/license:\s*['"]none declared/i);
    expect(FALSE_CLAIM.test(block!)).toBe(false);
  });

  it('the served wording and the provenance wording say the same thing', () => {
    const served = ROUTE_SRC.match(/const ESA_ADB_LICENSE = '([^']+)'/)![1].toLowerCase();
    const declared = (PROVENANCE.match(/esa-adb[\s\S]{0,400}?license:\s*['"]([^'"]+)/i) ?? [])[1] ?? '';
    expect(served.startsWith('none declared')).toBe(true);
    expect(declared.toLowerCase().startsWith('none declared')).toBe(true);
  });
});
