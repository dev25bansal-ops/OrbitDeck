// Builds __limits__.md — the consolidated limits register shown to every
// adopter — out of the "Honest limits" subsection of each section.
//
// Why generate it rather than write it: a limits page people maintain by hand
// drifts from the sections it summarises, and the one page that must never
// drift is the one that tells a reader what the platform cannot do. Deriving it
// from the sections means a limitation added to a section appears here without
// anyone remembering to copy it.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'data', 'adoption', 'content');

const LIMITS_HEADING = /^##[ \t]+Honest limits[ \t]*$/m;
const NEXT_H2 = /^##[ \t]/m;
const H1 = /^#[ \t]+(.+)$/m;

const parts = [];
const missing = [];

for (const file of readdirSync(dir).filter((f) => f.endsWith('.md') && f !== '__limits__.md').sort()) {
  const src = readFileSync(join(dir, file), 'utf8');
  const start = src.search(LIMITS_HEADING);
  if (start < 0) {
    missing.push(file);
    continue;
  }
  const afterHeading = src.indexOf('\n', start) + 1;
  const rest = src.slice(afterHeading);
  const endMatch = rest.search(NEXT_H2);
  const body = (endMatch < 0 ? rest : rest.slice(0, endMatch)).trim();
  if (!body) {
    missing.push(file);
    continue;
  }
  const title = (src.match(H1)?.[1] ?? file.replace(/\.md$/, '')).trim();
  parts.push(`## ${title}\n\n${body}`);
}

const header = [
  '# Limits register',
  '',
  'Every limitation the adoption guide states, collected in one place. Each entry is',
  'taken verbatim from the "Honest limits" subsection of the section it belongs to, so',
  'this page cannot drift from the sections. If a claim in the guide is not backed by a',
  'file in the repository, that is a defect — report it.',
  '',
  `Sections contributing: ${parts.length}.`,
].join('\n');

const output = `${header}\n\n${parts.join('\n\n')}\n`;
const outPath = join(dir, '__limits__.md');

// `--check` verifies the committed register is current instead of overwriting.
//
// WHY. This script's own header says the limits page "must never drift from the
// sections" — but until this flag existed nothing checked that it hadn't.
// Measured 2026-11-29: the committed __limits__.md was TWO COMMITS stale. A
// whole "Honest limits" paragraph added to fault-taxonomy-mapping.md (the 78%
// modelling-gap measurement) had never made it into the register a buyer reads,
// and neither had the corrected server.ts citations. A derived file with no
// freshness gate is the same "surface that looks complete" defect this project
// keeps finding, one level up: the source was right and the aggregate was wrong.
//
// Exit 1 on drift so a CI gate or test can consume it.
if (process.argv.includes('--check')) {
  let current = '';
  try {
    current = readFileSync(outPath, 'utf8');
  } catch {
    console.error('[limits] __limits__.md is missing; run without --check to generate it');
    process.exit(1);
  }
  if (current !== output) {
    console.error('[limits] __limits__.md is STALE — run: node scripts/build-limits-register.mjs');
    process.exit(1);
  }
  console.log(`[limits] __limits__.md is current (${parts.length} sections)`);
  process.exit(0);
}

writeFileSync(outPath, output);
console.log(`[limits] wrote __limits__.md from ${parts.length} sections (${missing.length} had no limits subsection)`);
if (missing.length) console.log(`[limits] no limits subsection: ${missing.join(', ')}`);