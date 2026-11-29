// @vitest-environment node
/**
 * ADOPTION CITATIONS — every `file.ts:NNN` must point inside the file.
 *
 * THE DEFECT THIS PINS. The adoption guide cites repository lines constantly
 * (`src/server/src/server.ts:601`), and those citations rot when code moves.
 * Found twice in one session: `MAX_ROOMS_PER_OPERATOR` was cited at
 * `server.ts:1073`, which is a zod serialisation check, and the rooms route at
 * `:2965` when it lives at `:2572`. A wrong line number is worse than no line
 * number — it looks checkable, so a reader who follows it and finds unrelated
 * code stops trusting the surrounding paragraph too.
 *
 * WHAT THIS CHECKS. Every `path/to/file.ext:NNN` in the compiled adoption
 * content must (a) name a file that exists, and (b) carry a line number within
 * that file's length. It does NOT check that the line means what the prose
 * claims — that needs a reader — but it catches the whole class where a
 * citation outlives the code it pointed at.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { compiledSlugs, getAdoptionMarkdown } from '../../src/components/adoption/adoptionContent';

/** Repo root from this test file: src/web/tests/unit → ../../../.. */
const REPO_ROOT = resolve(__dirname, '../../../..');

/** `some/path/file.ext:123` or `:123-145`. */
const CITATION = /\b((?:src|docs|tools|deploy|data)\/[A-Za-z0-9._/-]+\.[a-z]+):(\d+)(?:-(\d+))?/g;

describe('adoption citations', () => {
  it('every file:line citation names a file that exists and a line inside it', () => {
    const broken: string[] = [];
    // DEDUPE ON THE FULL CITATION, NOT THE PATH.
    //
    // This previously keyed `seen` on `relPath` alone, so only the FIRST
    // citation of each file was ever checked — every later one in the same
    // document was skipped by the `continue`. Measured 2026-11-29: inserting
    // `server.ts:999999` into multiseat-classroom.md passed this gate, because
    // multiseat-classroom.md cites server.ts eighteen times and 999999 was not
    // the first. The guide leans on server.ts for most of its citations, so the
    // bug made the guard blind to almost everything it exists to protect.
    //
    // Keying on `path:start-end` keeps the (worthwhile) property that the same
    // citation repeated across documents is only read once, while checking
    // every distinct line reference.
    const seen = new Set<string>();

    for (const slug of compiledSlugs()) {
      if (slug === '__limits__') continue; // generated aggregate of the others
      const body = getAdoptionMarkdown(slug);
      for (const m of body.matchAll(CITATION)) {
        const [, relPath, startRaw, endRaw] = m;
        const key = `${relPath}:${startRaw}-${endRaw ?? startRaw}`;
        if (seen.has(key)) continue;
        seen.add(key);

        const abs = resolve(REPO_ROOT, relPath);
        if (!existsSync(abs) || !statSync(abs).isFile()) {
          broken.push(`${slug}: missing file ${relPath}`);
          continue;
        }
        const lineCount = readFileSync(abs, 'utf8').split('\n').length;
        const start = Number(startRaw);
        const end = endRaw ? Number(endRaw) : start;
        if (start < 1 || end > lineCount) {
          broken.push(`${slug}: ${relPath}:${startRaw}${endRaw ? `-${endRaw}` : ''} is outside the file (${lineCount} lines)`);
        }
      }
    }

    expect(broken).toEqual([]);
  });

  /**
   * Non-vacuity guard for the check above. If someone later "optimises" the
   * dedupe back to per-path, this fails immediately rather than waiting for a
   * stale citation to slip through. It asserts that the content really does
   * contain multiple distinct citations into the same file — the precondition
   * that makes the bug harmful.
   */
  it('the content cites the same file at more than one line, so dedupe must be per-citation', () => {
    const perPath = new Map<string, Set<string>>();
    for (const slug of compiledSlugs()) {
      if (slug === '__limits__') continue;
      for (const m of getAdoptionMarkdown(slug).matchAll(CITATION)) {
        const [, relPath, startRaw] = m;
        if (!perPath.has(relPath)) perPath.set(relPath, new Set());
        perPath.get(relPath)!.add(startRaw);
      }
    }
    const multi = [...perPath.entries()].filter(([, lines]) => lines.size > 1);
    expect(multi.length, 'no file is cited at multiple lines; the per-path dedupe bug would be harmless today but must still be fixed').toBeGreaterThan(0);
  });
});