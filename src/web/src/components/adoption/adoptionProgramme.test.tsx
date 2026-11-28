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
import { isModalOpen, closeModalId } from '../../state/modalStore';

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
      for (const m of body.matchAll(/\]\(([a-z0-9][a-z0-9-]*)\)/g)) {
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
  it('the Indian-operations claim cites the files that back it', () => {
    render(<AdoptionWorkspace />);
    const aside = screen.getByRole('complementary', { name: /section evidence/i });
    const copy = aside.textContent ?? '';
    expect(copy).toMatch(/Built around Indian operations/i);
    // The claim must name the operators…
    for (const name of ['Pixxel Firefly', 'GalaxEye Drishti', 'Dhruva', 'ISRO IMS-1']) {
      expect(copy, `copy names ${name}`).toContain(name);
    }
    // …and cite the two registries that prove it, so a reader can check. The
    // separate groundStations.freeze test pins the ISTRAC content of the
    // station registry; this pins that the copy points at it.
    expect(copy).toContain('spacecraftModels.ts');
    expect(copy).toContain('groundStations.ts');
  });
});