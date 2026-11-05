/**
 * FUNC-T1 — OPSSAT-AD CITATION CONVENTION (source contract).
 *
 * The dataset is citable two ways and the house convention (Doc Accuracy Register
 * §"SETTLED (2026-10-16)"; Data Assets.md:34) is the CONCEPT DOI
 * `10.5281/zenodo.12588358`, which is version-stable — the version DOI
 * `10.5281/zenodo.15108715` still RESOLVES to the same dataset, but it drifts the
 * moment ESA publishes another version, and a stale version DOI in a submission
 * is a citation that points at an arbitrary snapshot.
 *
 * This suite pins that convention across every production surface that renders a
 * DOI, plus the two test fixtures that model the gateway response, so the
 * correction applied on 2026-10-17 cannot silently regress.
 *
 * MANDATORY DISCIPLINE (same rule as earthFrameLoopContract.test.ts): this repo
 * has been burned by vacuous source scans, so EVERY negative assertion below is
 * preceded by a POSITIVE assertion proving the anchor was actually found. If a
 * path moves, `read()` throws "scan broken" instead of passing as "no
 * violations found".
 *
 * ESCAPE HATCH: if ESA ever retires the concept record, update the CONCEPT_DOI
 * constant below AND the negative pattern together — never one without the other.
 */
import { describe, it, expect } from 'vitest';
// `?raw` is the folder's established convention for source-contract reads and is
// strictly better than readFileSync here: a `node:fs` import inside `src/**`
// breaks `npx tsc -b` (tsconfig.app.json includes all of src with
// types: ["vite/client"]), and `?raw` fails at BUILD time if a file moves.
import liveModalSrc from './RealDataStreamingModal.tsx?raw';
import vaultModalSrc from '../vault/VaultViewerModal.tsx?raw';
import serviceSrc from '../../services/liveTelemetryService.ts?raw';
import fixtureSrc from './RealDataStreamingModal.test.tsx?raw';
import w59FixtureSrc from './RealDataStreamingModal.w59.test.tsx?raw';

const CONCEPT_DOI = '10.5281/zenodo.12588358';
const VERSION_DOI = '10.5281/zenodo.15108715';

const read = (name: string, text: string): string => {
  if (text.length < 500) {
    throw new Error(`source scan broken: ${name} read only ${text.length} bytes`);
  }
  return text;
};

/**
 * Strip `//` line comments and `/* ... *\/` block comments. Used for the
 * NEGATIVE scan only, so a comment that merely RECORDS the retired version DOI
 * (as the correction notes do) is documentation, not a citation.
 *
 * Deliberately NOT applied to the positive scan: pairing the opening block
 * comment to its closing marker is
 * unreliable across these files (a stray `/*` inside a regex literal or path
 * string shifts every subsequent pair and can swallow live code), so stripping
 * there would weaken the anchor rather than strengthen it.
 */
const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

const PRODUCTION: Array<[string, string]> = [
  ['RealDataStreamingModal.tsx', liveModalSrc],
  ['VaultViewerModal.tsx', vaultModalSrc],
  ['liveTelemetryService.ts', serviceSrc],
];

const FIXTURES: Array<[string, string]> = [
  ['RealDataStreamingModal.test.tsx', fixtureSrc],
  ['RealDataStreamingModal.w59.test.tsx', w59FixtureSrc],
];

describe('OPSSAT-AD citation convention — concept DOI only', () => {
  for (const [name, raw] of PRODUCTION) {
    it(`${name} cites the concept DOI and never the version DOI`, () => {
      const rawSrc = read(name, raw);
      const codeOnly = stripComments(rawSrc);

      // POSITIVE (unstripped): the convention is actually in force in this file.
      expect(rawSrc, `${name}: concept DOI anchor missing`).toContain(CONCEPT_DOI);
      // NEGATIVE (comments stripped): no executable string may cite the
      // drifting version DOI.
      expect(
        codeOnly,
        `${name}: version DOI ${VERSION_DOI} still cited`,
      ).not.toContain(VERSION_DOI);
    });
  }

  for (const [name, raw] of FIXTURES) {
    it(`${name} fixture models the concept DOI`, () => {
      const rawSrc = read(name, raw);
      expect(rawSrc, `${name}: concept DOI anchor missing`).toContain(CONCEPT_DOI);
      expect(
        stripComments(rawSrc),
        `${name}: version DOI ${VERSION_DOI} still modelled`,
      ).not.toContain(VERSION_DOI);
    });
  }

  it('the two DOIs are genuinely different records (guard against a typo collapsing the test)', () => {
    expect(CONCEPT_DOI).not.toBe(VERSION_DOI);
    // 12588358 is the concept record; 15108715 is a version record under it.
    expect(CONCEPT_DOI.endsWith('12588358')).toBe(true);
    expect(VERSION_DOI.endsWith('15108715')).toBe(true);
  });
});
