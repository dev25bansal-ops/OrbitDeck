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

writeFileSync(join(dir, '__limits__.md'), `${header}\n\n${parts.join('\n\n')}\n`);
console.log(`[limits] wrote __limits__.md from ${parts.length} sections (${missing.length} had no limits subsection)`);
if (missing.length) console.log(`[limits] no limits subsection: ${missing.join(', ')}`);