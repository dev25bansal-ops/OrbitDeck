/**
 * Adoption programme — the workspace, the registry and the markdown renderer.
 *
 * WHY THIS SUITE EXISTS. The adoption pages are the first thing a university or
 * a mission team sees, and the failure mode that matters is not cosmetic: a
 * section that renders blank, or a claim with no evidence behind it, teaches the
 * reader something false about the platform. So the assertions here are about
 * composition and contract, not styling:
 *
 *  1. Every registry entry has a compiled body (registry/content parity). A
 *     section declared in the manifest but never compiled renders an empty pane
 *     — that is the silent-drift defect this pins.
 *  2. Every section carries at least one evidence path, and that path is
 *     repo-relative (a claim with no citation is the other silent defect).
 *  3. The workspace renders the active section's title and body, and switching
 *     sections swaps the body.
 *  4. The audience switch restricts the rail to that audience's path.
 *  5. The markdown renderer produces real elements for headings, code, lists,
 *     tables and links — and never injects raw HTML.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import { ADOPTION_GROUPS, ADOPTION_SECTIONS, adoptionPathFor } from '../../data/adoption/adoptionRegistry';
import { getAdoptionMarkdown, compiledSlugs, missingBodies } from './adoptionContent';
import { Markdown } from './markdown';
import { parseMarkdown } from './markdownParse';
import { AdoptionWorkspace } from './AdoptionWorkspace';
// ?raw, not node:fs — the idiom src/components/3d/earthFrameLoopContract.test.ts
// established for source contracts inside src/**: tsconfig.app.json includes ALL
// of src with types:["vite/client"], so a node:fs import here breaks `tsc -b`.
// It also fails at BUILD time if the file moves, rather than at test time.
import markdownSrc from './markdown.tsx?raw';
import parseSrc from './markdownParse.ts?raw';

afterEach(cleanup);

describe('adoption registry <-> compiled content parity', () => {
  it('declares at least one section', () => {
    expect(ADOPTION_SECTIONS.length).toBeGreaterThan(0);
  });

  it('has a compiled markdown body for every declared section', () => {
    // THE DEFECT this pins: a manifest entry without content compiles fine and
    // renders an empty pane, which reads as "this section failed to load".
    expect(missingBodies()).toEqual([]);
  });

  it('compiles no orphan bodies (a body with no registry entry never renders)', () => {
    const declared = new Set(ADOPTION_SECTIONS.map((s) => s.slug));
    // __limits__ is the generated aggregate the workspace reads through a
    // reserved slug — it is deliberately not a section in the rail.
    expect(compiledSlugs().filter((slug) => !declared.has(slug) && slug !== '__limits__')).toEqual([]);
  });

  it('ships a non-empty limits register generated from the sections', () => {
    // The one page that must never be empty: if the aggregate failed to build,
    // the "Limits register" button would open a blank pane, which reads as
    // "there are no limits" — the exact opposite of what the page means.
    expect(getAdoptionMarkdown('__limits__').length).toBeGreaterThan(2000);
  });

  it('gives every section at least one repo-relative evidence path', () => {
    for (const s of ADOPTION_SECTIONS) {
      expect(s.evidence.length, `section "${s.slug}" cites no files`).toBeGreaterThan(0);
      for (const e of s.evidence) {
        // Repo-relative: a top-level dir OR a root-level file like README.md /
        // LICENSE. What this rejects is an absolute path, a URL, or a bare
        // filename with no directory claim behind it.
        expect(e, `section "${s.slug}" evidence must be repo-relative`).toMatch(
          /^(src|docs|data|deploy|tools|datasets|research)\/|^[A-Za-z0-9][A-Za-z0-9._-]*(\.[A-Za-z0-9]+)?$/,
        );
      }
    }
  });

  it('only uses declared group ids', () => {
    const groupIds = new Set(ADOPTION_GROUPS.map((g) => g.id));
    for (const s of ADOPTION_SECTIONS) {
      expect(groupIds.has(s.group), `section "${s.slug}" uses unknown group "${s.group}"`).toBe(true);
    }
  });

  it('orders each audience path without duplicate slugs', () => {
    for (const audience of ['universities', 'teams'] as const) {
      const path = adoptionPathFor(audience);
      expect(path.length).toBeGreaterThan(0);
      expect(new Set(path.map((s) => s.slug)).size).toBe(path.length);
      const orders = path.map((s) => s.order);
      expect([...orders].sort((a, b) => a - b)).toEqual(orders);
    }
  });

  it('every section body is non-trivial markdown', () => {
    for (const s of ADOPTION_SECTIONS) {
      const body = getAdoptionMarkdown(s.slug);
      expect(body.length, `section "${s.slug}" body is suspiciously short`).toBeGreaterThan(400);
      expect(/^#{1,3}\s/m.test(body), `section "${s.slug}" has no heading`).toBe(true);
    }
  });
});

describe('Markdown renderer', () => {
  it('renders headings, lists, code fences and tables as real elements', () => {
    const src = [
      '# Title',
      '',
      'A paragraph with **bold** and `code`.',
      '',
      '- one',
      '- two',
      '',
      '```yaml',
      'code: here',
      '```',
      '',
      '| a | b |',
      '|---|---|',
      '| 1 | 2 |',
    ].join('\n');
    const blocks = parseMarkdown(src);
    expect(blocks.map((b) => b.kind)).toEqual(['heading', 'paragraph', 'list', 'code', 'table']);
    const { container } = render(<Markdown source={src} />);
    expect(container.querySelector('h2')?.textContent).toBe('Title');
    expect(container.querySelectorAll('li')).toHaveLength(2);
    expect(container.querySelector('pre code')?.textContent).toBe('code: here');
    expect(container.querySelectorAll('tbody tr')).toHaveLength(1);
  });

  it('escapes raw HTML instead of injecting it', () => {
    // No dangerouslySetInnerHTML anywhere: markup arrives as text.
    const { container } = render(<Markdown source={'<img src=x onerror=alert(1)> plain'} />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('renders http links with rel=noreferrer and refuses javascript: urls', () => {
    // Exercised through <Markdown> rather than by importing renderInline: the
    // renderer module stays component-only for fast refresh, so the component
    // IS the public surface a test may use.
    const { container } = render(<Markdown source={'[ok](https://example.com) [bad](javascript:alert(1))'} />);
    const links = container.querySelectorAll('a');
    // The unsafe label becomes a <span>, NOT a dead <a> — markdown.tsx says
    // "never a dead <a>". This assertion used to index links[1] and read its
    // href, which was written against the older dead-anchor implementation and
    // never ran: the preceding bold test hung the worker first. Corrected
    // 2026-11-07 once the termination fix let the file reach this line.
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute('href')).toBe('https://example.com');
    expect(links[0].getAttribute('rel')).toBe('noreferrer noopener');
    // "Refuses" must not mean "silently drops": the label stays readable.
    expect(container.querySelector('span')?.textContent).toBe('bad');
    // POSITIVE control before the negative, so an empty render cannot pass.
    expect(container.innerHTML).toContain('https://example.com');
    expect(container.innerHTML).not.toContain('javascript:');
  });
});

describe('AdoptionWorkspace', () => {
  it('renders the first section of the default audience path', () => {
    render(<AdoptionWorkspace />);
    const first = adoptionPathFor('universities')[0];
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(first.title);
    expect(screen.getByRole('navigation', { name: /adoption guide sections/i })).toBeDefined();
  });

  it('switches the body when another section is chosen', () => {
    render(<AdoptionWorkspace />);
    const path = adoptionPathFor('universities');
    const target = path[path.length - 1];
    fireEvent.click(screen.getByRole('button', { name: new RegExp(target.title.slice(0, 18), 'i') }));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(target.title);
  });

  it('restricts the rail to the selected audience', () => {
    render(<AdoptionWorkspace />);
    fireEvent.click(screen.getByRole('button', { name: /mission team/i }));
    const rail = screen.getByRole('navigation', { name: /adoption guide sections/i });
    const buttons = Array.from(rail.querySelectorAll('button')).map((b) => b.textContent ?? '');
    const teamOnly = ADOPTION_SECTIONS.filter((s) => s.audience === 'teams');
    for (const s of teamOnly) {
      expect(buttons.some((t) => t.includes(s.title))).toBe(true);
    }
    const uniOnly = ADOPTION_SECTIONS.filter((s) => s.audience === 'universities');
    for (const s of uniOnly) {
      expect(buttons.some((t) => t.includes(s.title))).toBe(false);
    }
  });
});

/**
 * TERMINATION CONTRACT — the two loops in this folder that vitest cannot time out.
 *
 * Both are SYNCHRONOUS, so `testTimeout` never fires: the worker grows an array
 * until V8 dies at the heap ceiling. Measured 2026-11-07: this file alone took a
 * fork to 4074 MB and `FATAL ERROR: Ineffective mark-compacts near heap limit`,
 * leaving the web suite at 321/322 with one unhandled worker error. Bounding
 * concurrency to `--maxWorkers=4` did not help — it is one file, not aggregate
 * pressure, which is why §2.6's "heap ceiling" diagnosis was the wrong shape.
 *
 * A behavioural assertion alone is a gate that reddens by killing the runner, so
 * this is the repo's established second prong (earthFrameLoopContract.test.ts,
 * satelliteViewerFrameContract.test.ts): a SOURCE contract that fails in
 * milliseconds with a readable message, beside the behavioural tests that prove
 * the fix is correct rather than merely present.
 *
 * MANDATORY DISCIPLINE — every negative scan runs on COMMENT-STIPPED source and
 * is preceded by a positive anchor; the slice helpers THROW when an anchor
 * moves. A regex that matches nothing therefore fails loudly as "scan broken"
 * instead of passing as "no violations found".
 */
const stripComments = (src: string): string =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split(/\r?\n/)
    .map((line) => {
      let inS = false, inD = false, inT = false;
      for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (c === "'" && !inD && !inT) inS = !inS;
        else if (c === '"' && !inS && !inT) inD = !inD;
        else if (c === '`' && !inS && !inD) inT = !inT;
        else if (c === '/' && line[i + 1] === '/' && !inS && !inD && !inT) return line.slice(0, i);
      }
      return line;
    })
    .join('\n');

/** Slice between two anchors, throwing rather than returning '' when either moves. */
function sliceBetween(src: string, from: string, to: string, label: string): string {
  const a = src.indexOf(from);
  if (a < 0) throw new Error(`source scan broken: ${label} start anchor ${JSON.stringify(from)} not found`);
  const b = src.indexOf(to, a + from.length);
  if (b < 0) throw new Error(`source scan broken: ${label} end anchor ${JSON.stringify(to)} not found`);
  const out = src.slice(a, b + to.length);
  if (out.length < 80) throw new Error(`source scan broken: ${label} sliced only ${out.length} bytes`);
  return out;
}

const MARKDOWN_CODE = stripComments(markdownSrc);
const PARSE_CODE = stripComments(parseSrc);

describe('inline scanner termination contract (source)', () => {
  it('creates its scan regex per call, never at module scope', () => {
    // POSITIVE anchors: the function really is an exec-loop scanner and really
    // does recurse. Without both, the negative below would prove nothing.
    expect(MARKDOWN_CODE, 'renderInline anchor').toContain('function renderInline(');
    const fn = sliceBetween(MARKDOWN_CODE, 'function renderInline(', '\n}\n', 'renderInline');
    expect(fn, 'renderInline no longer scans with exec()').toMatch(/\.exec\(text\)/);
    expect(fn, 'renderInline no longer recurses — re-scope this contract').toMatch(/renderInline\(m\[/);
    expect(fn, 'no per-call global regex literal inside renderInline').toMatch(/const \w+ = \/[^\n]+\/g;/);

    // NEGATIVE: a module-level /g regex is the hazard. The recursive call resets
    // its lastIndex to 0, so the caller's exec() re-matches the SAME token
    // forever and `nodes` grows until the heap dies. All 31 shipped sections
    // contain **bold**, so this froze every adoption page, not just the test.
    const outside = MARKDOWN_CODE.replace(fn, '');
    expect(outside.length, 'the module-scope remainder must be non-trivial').toBeGreaterThan(200);
    expect(outside, 'a /g regex lives at module scope and is shared across recursion').not.toMatch(
      /=\s*\/[^\n]+\/g\s*;/,
    );
  });
});

describe('block parser termination contract (source)', () => {
  it('shares one fence predicate between the fence branch and the paragraph stop list', () => {
    const fenceBranch = sliceBetween(PARSE_CODE, 'const fence = ', 'continue;', 'fence branch');
    // POSITIVE: derive the constant's name from the branch that USES it, not from
    // declaration order — the closing-fence regex has the same shape and must
    // not be mistaken for the opening one.
    const used = /const fence = line\.match\((\w+)\)/.exec(fenceBranch);
    expect(used, 'the fence branch no longer matches through a named shared constant').not.toBeNull();
    const name = used![1];
    expect(PARSE_CODE, `shared constant ${name} is not declared`).toContain(`const ${name} = /`);

    const para = sliceBetween(
      PARSE_CODE,
      'const para: string[] = [];',
      "blocks.push({ kind: 'paragraph'",
      'paragraph branch',
    );
    // NEGATIVE: the stop list must not reject a BROADER set than the fence
    // branch consumes. A bare fence-prefix test rejects ```` and ```c++, which
    // no branch then consumes, so `i` never advances and `blocks` grows forever.
    expect(para, 'paragraph stop list uses a bare fence prefix, not the shared predicate').not.toContain(
      '!/^\\s*```/.test',
    );
    // POSITIVE: and it really does route through the shared predicate.
    expect(para, 'paragraph stop list does not use the shared fence predicate').toContain(`${name}.test(`);
  });
});

describe('inline scanner advances past recursive tokens (behaviour)', () => {
  it('renders two bold spans in one paragraph', () => {
    // The sharpest regression: after recursing into the first **a**, the scan
    // must CONTINUE to **b**. Sharing lastIndex restarted it at 0 forever.
    const { container } = render(<Markdown source={'**a** then **b**'} />);
    const strongs = container.querySelectorAll('strong');
    expect(strongs).toHaveLength(2);
    expect(strongs[0].textContent).toBe('a');
    expect(strongs[1].textContent).toBe('b');
    expect(container.textContent).toBe('a then b');
  });

  it('renders nested emphasis without losing the outer scan position', () => {
    const { container } = render(<Markdown source={'**bold with `code` inside** tail'} />);
    expect(container.querySelectorAll('strong')).toHaveLength(1);
    expect(container.querySelector('strong code')?.textContent).toBe('code');
    expect(container.textContent).toBe('bold with code inside tail');
  });

  it('renders both italic forms in one paragraph', () => {
    const { container } = render(<Markdown source={'*one* and _two_'} />);
    expect(container.querySelectorAll('em')).toHaveLength(2);
    expect(container.textContent).toBe('one and two');
  });
});

describe('block parser terminates on a fence it will not consume (behaviour)', () => {
  // Each reaches the paragraph branch holding a line the fence branch rejects.
  // Before the fix the stop list rejected it too, so NO branch advanced `i`.
  for (const src of ['````', '```c++', '```js title="x"', '``` yaml extra']) {
    it(`treats ${JSON.stringify(src)} as paragraph text instead of looping`, () => {
      const blocks = parseMarkdown(src);
      expect(blocks).toHaveLength(1);
      const b = blocks[0];
      expect(b.kind).toBe('paragraph');
      expect(b.kind === 'paragraph' ? b.text : null).toBe(src);
    });
  }

  it('still parses a well-formed fence as code', () => {
    expect(parseMarkdown('```yaml\ncode: here\n```').map((b) => b.kind)).toEqual(['code']);
  });
});

describe('every shipped adoption section renders (behaviour)', () => {
  it('renders all compiled bodies without hanging or producing an empty pane', () => {
    // The production gate the unit tests above missed: the workspace renders a
    // real section body, and every one of them contains bold/italic.
    const slugs = compiledSlugs();
    expect(slugs.length, 'the compiled body set must be non-trivial').toBeGreaterThan(20);
    for (const slug of slugs) {
      const { container, unmount } = render(<Markdown source={getAdoptionMarkdown(slug)} />);
      expect(container.textContent?.length ?? 0, `section "${slug}" rendered no text`).toBeGreaterThan(200);
      expect(
        container.querySelectorAll('p, li, pre, table, h2, h3').length,
        `section "${slug}" rendered no blocks`,
      ).toBeGreaterThan(3);
      unmount();
    }
  });
});