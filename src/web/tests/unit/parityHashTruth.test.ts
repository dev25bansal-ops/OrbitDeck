/**
 * PARITY-HASH TRUTH — customer-facing docs may only cite measured hashes.
 *
 * THE DEFECT THIS PINS. Three adoption documents (the pages a buyer is shown)
 * cited the TypeScript parity hash as `369edbd5274d6fe2`. That value appears
 * in no golden and is not reproduced by the current engine: `parity_golden_ts.txt`
 * records `# tsHash = d9fc6b24cd4adac0`, `tsCppParity.test.ts` passes against
 * it, and the C++ hashes recorded in `parity_golden.txt` (current MSVC
 * `00fff8b8c443fbd3`, superseded GCC/clang `8834ee2acbb4375e`) match the
 * README measurement log. The
 * cited hash was a WIP value during an October 2026 re-baseline and never
 * shipped into a golden — so the docs contradicted the artifact they pointed
 * at, on the one page whose entire argument is "we do not claim parity we
 * cannot show".
 *
 * WHY A SOURCE GUARD AND NOT A GOLDEN COMPARISON. A rendered test would need
 * the parity suite's 1000-step vector to re-derive the hash, and the failure
 * we are fencing is a DOC stale against a committed artifact — the artifact's
 * self-check (`tsCppParity.test.ts`) already runs. This test asserts the
 * weaker, exact property that matters: every 16-hex hash a shipped doc cites
 * is one the committed goldens actually contain.
 *
 * WHAT IT DOES NOT PROVE. That the runner reproduces the hash on every
 * platform — only that the docs and the goldens say the same thing.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const WEB = resolve(__dirname, '../..');
const TWIN = resolve(WEB, '../models/twin');
const CONTENT = join(WEB, 'src/data/adoption/content');

/** Every 16-hex token a golden actually contains. */
function goldenHashes(): Set<string> {
  const out = new Set<string>();
  for (const f of ['parity_golden_ts.txt', 'parity_golden.txt']) {
    const src = readFileSync(join(TWIN, f), 'utf8');
    for (const m of src.matchAll(/\b[0-9a-f]{16}\b/g)) out.add(m[0]);
  }
  return out;
}

describe('the parity harness locates its goldens independently of cwd', () => {
  it('tsCppParity.test.ts derives the twin dir from the test file, not process.cwd()', () => {
    // I7 (CONFIRMED): with cwd at the repo root, path.resolve(cwd,
    // '../models/twin') is D:\models\twin — nonexistent — so readTsGoldenHash()
    // returns null and the golden comparison silently degrades to a no-op.
    // The suite passes only because npm scripts happen to run with cwd=src/web.
    const src = readFileSync(resolve(__dirname, 'tsCppParity.test.ts'), 'utf8');
    expect(src).not.toContain('process.cwd()');
    expect(src).toContain("resolve(__dirname, '../../../models/twin')");
  });
});

describe('adoption docs cite only measured parity hashes', () => {
  it('no shipped doc cites a 16-hex hash absent from the goldens', () => {
    const known = goldenHashes();
    // Sanity: the guard is pointless if the goldens themselves yield nothing.
    expect(known.has('d9fc6b24cd4adac0'), 'TS golden hash missing from goldens').toBe(true);
    expect(known.has('00fff8b8c443fbd3'), 'current C++ hash missing from goldens').toBe(true);
    expect(known.has('8834ee2acbb4375e'), 'superseded C++ hash missing from goldens').toBe(true);

    const offenders: string[] = [];
    for (const entry of readdirSync(CONTENT)) {
      if (!entry.endsWith('.md')) continue;
      const src = readFileSync(join(CONTENT, entry), 'utf8');
      for (const m of src.matchAll(/\b[0-9a-f]{16}\b/g)) {
        if (!known.has(m[0])) {
          const line = src.slice(0, m.index).split('\n').length;
          offenders.push(`${entry}:${line} cites ${m[0]}`);
        }
      }
    }
    expect(offenders, 'a shipped doc cites a hash that exists in no golden').toEqual([]);
  });
});
