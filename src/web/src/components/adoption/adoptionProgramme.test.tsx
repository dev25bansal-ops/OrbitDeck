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
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import { ADOPTION_GROUPS, ADOPTION_SECTIONS, adoptionPathFor } from '../../data/adoption/adoptionRegistry';
import { getAdoptionMarkdown, compiledSlugs, missingBodies } from './adoptionContent';
import { Markdown } from './markdown';
import { parseMarkdown } from './markdownParse';
import { AdoptionWorkspace } from './AdoptionWorkspace';
import { isModalOpen, closeModalId } from '../../state/modalStore';

/** jsdom gives every test the same URL; reset it so a case that navigates
 *  (the N2 link-click test writes ?section=) cannot steer the next mount. */
afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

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

  it('every cross-section link resolves to a real section', () => {
    // THE DEFECT this pins: a `[text](slug)` link to a section that was renamed
    // or never written renders as a dead link inside the guide. Nothing else
    // catches it — the body compiles fine, the section renders fine, and the
    // reader clicks into nothing. Same silent-drift class as an orphan body.
    const declared = new Set(ADOPTION_SECTIONS.map((s) => s.slug));
    const broken: string[] = [];
    for (const slug of compiledSlugs()) {
      if (slug === '__limits__') continue; // generated aggregate; its links are
      // the union of every section's, checked once per real section below.
      const body = getAdoptionMarkdown(slug);
      // Markdown links whose target is a bare slug (not http, not a file path).
      // 2026-12-02 (N2): the original pattern only matched `](slug)`, so the
      // TEN `](slug.md)` links in the shipped corpus were never even
      // resolution-checked — the renderer refused both forms. `(?:\.md)?`
      // brings the .md form under the same check (the renderer strips .md).
      for (const m of body.matchAll(/\]\(([a-z0-9][a-z0-9_-]*)(?:\.md)?\)/g)) {
        if (!declared.has(m[1])) broken.push(`${slug} -> ${m[1]}`);
      }
    }
    expect(broken).toEqual([]);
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

  it('renders nested lists and a copyable, wrapping code block', () => {
    const src = ['- parent', '  - child a', '  - child b', '- sibling', '', '```', 'a very long code line that goes on and on and on and on and on', '```'].join('\n');
    const { container } = render(<Markdown source={src} />);
    const lists = container.querySelectorAll('ul');
    expect(lists.length).toBeGreaterThanOrEqual(2);
    expect(lists[1].textContent).toContain('child a');
    expect(container.querySelector('pre')?.className).toContain('whitespace-pre-wrap');
    expect(screen.getByRole('button', { name: /copy/i })).toBeDefined();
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
    // CONTRACT (markdown.tsx renderInline): an unsafe href renders its label as
    // plain text, NEVER as a dead <a> — so exactly one anchor exists and the
    // refused URL appears nowhere in the DOM. This assertion used to read
    // `links[1].getAttribute('href')` and crash once the renderer stopped
    // emitting a dead anchor; the security property is the same, stated in the
    // shape the contract actually pins.
    const links = container.querySelectorAll('a');
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute('href')).toBe('https://example.com');
    expect(links[0].getAttribute('rel')).toBe('noreferrer noopener');
    expect(container.textContent).toContain('bad');
    expect(container.innerHTML).not.toContain('javascript:');
  });

  /**
   * N2 (2026-12-02): THE DEAD CROSS-SECTION LINKS.
   *
   * Every in-guide link is written as a bare slug — `[x](lab-deployment)` or
   * `[x](licensing-costs.md)` — because the content is a directory of markdown
   * files. The parser accepts both, but the renderer's SAFE_HREF whitelist
   * (https?:// | # | /…) rejected them, so 48 bare-slug and 10 .md links in the
   * SHIPPED corpus rendered as PLAIN TEXT SPANS: the reader clicks into
   * nothing. Pre-fix, all four assertions below fail because zero anchors
   * render (each label is a <span>).
   *
   * The contract fixed here: an in-guide link is a REAL anchor whose href
   * carries the deep link (?view=adopt&section=<slug>, .md stripped), and a
   * click calls onNavigateSection with the slug WITHOUT a page reload
   * (preventDefault; jsdom would throw "Not implemented: navigation" on a real
   * anchor default).
   */
  it('renders bare-slug and .md guide links as real anchors that navigate in-app (N2)', () => {
    const onNavigateSection = vi.fn();
    const { container } = render(
      <Markdown
        source={'See [deploy](lab-deployment) and [cost](licensing-costs.md).'}
        onNavigateSection={onNavigateSection}
      />,
    );

    const links = Array.from(container.querySelectorAll('a'));
    expect(links.map((a) => a.textContent)).toEqual(['deploy', 'cost']);
    expect(links[0].getAttribute('href')).toBe('?view=adopt&section=lab-deployment');
    expect(links[1].getAttribute('href')).toBe('?view=adopt&section=licensing-costs');

    fireEvent.click(links[0]);
    fireEvent.click(links[1]);
    expect(onNavigateSection.mock.calls.map((c) => c[0])).toEqual(['lab-deployment', 'licensing-costs']);
  });

  it('keeps external links external and refuses everything else — unchanged (N2 boundary)', () => {
    const onNavigateSection = vi.fn();
    const { container } = render(
      <Markdown
        source={'[ext](https://example.com) [frag](#x) [root](/docs/x) [bad](javascript:alert(1)) [proto](//evil.example)'}
        onNavigateSection={onNavigateSection}
      />,
    );
    const links = Array.from(container.querySelectorAll('a'));
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['https://example.com', '#x', '/docs/x']);
    // The two unsafe targets stay plain text, never dead anchors.
    expect(container.textContent).toContain('bad');
    expect(container.textContent).toContain('proto');
    expect(container.innerHTML).not.toContain('javascript:');
    expect(container.innerHTML).not.toContain('//evil.example');
  });

  it('renders guide links as plain text when the caller supplies no navigation (direct mounts)', () => {
    // The component stays usable without a Workspace: a bare <Markdown> must not
    // emit an anchor that would navigate the document and reload the page.
    const { container } = render(<Markdown source={'[deploy](lab-deployment)'} />);
    expect(container.querySelectorAll('a')).toHaveLength(0);
    expect(container.textContent).toBe('deploy');
  });

  /**
   * N2, end-to-end shape: the test gap the sweep named. The corpus test above
   * proves every target RESOLVES; this proves the workspace RENDERS a clickable
   * anchor for one — the shipped default section's own body — and that clicking
   * it moves the active section without a reload.
   */
  it('a rendered guide body link moves the active section in AdoptionWorkspace (N2)', async () => {
    render(<AdoptionWorkspace />);
    const first = adoptionPathFor('universities')[0];
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(first.title);

    // The default section (builder-one-pager) links to its neighbours by bare
    // slug; the body arrives through React.lazy, hence findByRole.
    const link = await screen.findByRole('link', { name: /licensing and cost/i });
    fireEvent.click(link);

    // The title of the licensing-costs section is now the page heading, and the
    // URL contract was written by the same selectSlug the rail buttons use.
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      ADOPTION_SECTIONS.find((s) => s.slug === 'licensing-costs')?.title,
    );
    expect(new URLSearchParams(window.location.search).get('section')).toBe('licensing-costs');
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
    expect(document.activeElement).toBe(screen.getByRole('article', { name: 'Guide section' }));
    expect(screen.getByRole('button', { name: new RegExp(target.title.slice(0, 18), 'i') }).getAttribute('aria-current')).toBe('true');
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

  /**
   * THE DEAD END THIS PINS. The FMECA intake is reached from the cold-entry
   * banner, and that banner PERSISTS DISMISSAL in localStorage. Before this
   * button existed, one click of the banner's X made the product's strongest
   * first-contact asset unreachable for the life of the browser profile —
   * and a visitor following a shared `?view=adopt` link never saw it at all.
   *
   * Non-vacuity: this fails if the button is removed, which is exactly the
   * regression it exists to catch.
   */
  it('REACHES THE FMECA INTAKE FROM THE ADOPTION GUIDE — the banner is dismissible, this is not', () => {
    render(<AdoptionWorkspace />);
    const button = screen.getByRole('button', { name: /map your fmeca/i });
    expect(button).toBeDefined();
    // Opening routes through the shared modal store, the same path the banner
    // uses, so there is exactly one intake implementation.
    fireEvent.click(button);
    expect(isModalOpen('fmeca')).toBe(true);
    closeModalId('fmeca'); // leave the store as we found it
  });

  /**
   * The "Built around Indian operations" claim is a credibility asset for this
   * buyer, and it is only honest if the copy cites the registries that back it.
   * This pins the operators named and the two file paths, so a refactor that
   * renames or drops an operator leaves a marketing sentence pointing at
   * nothing and this test goes red. The ISTRAC content of the station registry
   * itself is pinned separately by data/groundStations.freeze.test.ts.
   */
  it('the Indian-operations claim cites the registries that back it', () => {
    render(<AdoptionWorkspace />);
    const aside = screen.getByRole('complementary', { name: /section evidence/i });
    const copy = aside.textContent ?? '';
    expect(copy).toMatch(/Built around Indian operations/i);
    // The claim must name the operators…
    for (const name of ['Pixxel Firefly', 'GalaxEye Drishti', 'Dhruva', 'ISRO IMS-1']) {
      expect(copy, `copy names ${name}`).toContain(name);
    }
    // …and name the registries in human terms, without raw repo paths.
    expect(copy).toContain('Spacecraft models');
    expect(copy).toContain('Ground stations');
    expect(copy).not.toContain('spacecraftModels.ts');
    expect(copy).not.toContain('groundStations.ts');
  });

  it('shows a friendly not-found state for an unknown ?section= slug, with no build instructions', () => {
    window.history.replaceState(null, '', '/?view=adopt&section=does-not-exist');
    render(<AdoptionWorkspace />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Section not found');
    expect(document.body.textContent ?? '').not.toContain('npm run adoption:build');
    expect(screen.getByRole('button', { name: /start at/i })).toBeDefined();
  });

  it('moves to the first section of the new path when the audience changes away from the current section', () => {
    window.history.replaceState(null, '', '/?view=adopt&section=curriculum-integration');
    render(<AdoptionWorkspace />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      ADOPTION_SECTIONS.find((s) => s.slug === 'curriculum-integration')?.title,
    );
    fireEvent.click(screen.getByRole('button', { name: /mission team/i }));
    const firstTeamPath = adoptionPathFor('teams')[0];
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(firstTeamPath.title);
    expect(screen.getByRole('button', { name: new RegExp(firstTeamPath.title.slice(0, 18), 'i') }).getAttribute('aria-current')).toBe('true');
  });

  it('shows a limits header with a way back that keeps the previous section highlighted', async () => {
    render(<AdoptionWorkspace />);
    const first = adoptionPathFor('universities')[0];
    fireEvent.click(screen.getByRole('button', { name: /limits register/i }));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Limits register');
    expect(screen.getByRole('button', { name: /back to guide/i }).getAttribute('aria-current')).toBeNull();
    expect(screen.getByRole('button', { name: new RegExp(first.title.slice(0, 18), 'i') }).getAttribute('aria-current')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: /back to guide/i }));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(first.title);
  });

});
