/**
 * markdownAnchors — heading anchors, TOC extraction, responsive tables.
 *
 * Pins the contract AdoptionWorkspace's rendering relies on:
 *  1. every rendered heading carries a stable, unique id slugified from its
 *     text, and extractToc reports exactly those ids (TOC <-> DOM parity);
 *  2. parseMarkdown stays backward-compatible: existing block kinds and the
 *     fields the renderer reads are unchanged, heading blocks only gain slug;
 *  3. tables render inside a horizontally scrollable container so a wide
 *     table scrolls instead of breaking the layout.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { Markdown } from './markdown';
import { extractToc, parseMarkdown, slugifyHeading, type Block } from './markdownParse';

afterEach(() => cleanup());

const SRC = [
  '# Getting Started',
  '',
  'Intro.',
  '',
  '## Install & Setup',
  '',
  '```sh',
  '# not a heading',
  '```',
  '',
  "### What's new in 2.0?",
  '',
  '## Install & Setup',
  '',
  '| a | b |',
  '|---|---|',
  '| 1 | 2 |',
].join('\n');

describe('extractToc', () => {
  it('lists headings in order with depth, text and unique slugs', () => {
    expect(extractToc(SRC)).toEqual([
      { depth: 1, text: 'Getting Started', slug: 'getting-started' },
      { depth: 2, text: 'Install & Setup', slug: 'install-setup' },
      { depth: 3, text: "What's new in 2.0?", slug: 'whats-new-in-20' },
      { depth: 2, text: 'Install & Setup', slug: 'install-setup-1' },
    ]);
  });

  it('ignores #-lines inside fenced code blocks', () => {
    expect(extractToc(SRC).map((e) => e.text)).not.toContain('not a heading');
  });

  it('never collides a suffixed duplicate with a natural "-1" heading', () => {
    // "Setup 1" slugifies to setup-1 — the same slug a duplicate "Setup"
    // would claim as its suffix. The registry must skip past it.
    const toc = extractToc('# Setup 1\n\n# Setup\n\n# Setup');
    expect(toc.map((e) => e.slug)).toEqual(['setup-1', 'setup', 'setup-2']);
  });

  it('returns [] for heading-free input', () => {
    expect(extractToc('plain text\n\n- one\n- two')).toEqual([]);
    expect(extractToc('')).toEqual([]);
  });
});

describe('slugifyHeading', () => {
  it('lowercases, drops punctuation and collapses whitespace to hyphens', () => {
    expect(slugifyHeading('Hello, World!')).toBe('hello-world');
    expect(slugifyHeading("What's new in 2.0?")).toBe('whats-new-in-20');
    expect(slugifyHeading('  Spaced   out  ')).toBe('spaced-out');
  });

  it('strips inline markdown formatting before slugifying', () => {
    expect(slugifyHeading('**Bold** and `code`')).toBe('bold-and-code');
    expect(slugifyHeading('[the guide](lab-deployment) here')).toBe('the-guide-here');
  });

  it('transliterates common accented letters to ASCII', () => {
    expect(slugifyHeading('Café Über Straß')).toBe('cafe-uber-strass');
  });

  it('falls back to "section" when no slug characters survive', () => {
    expect(slugifyHeading('!!!')).toBe('section');
    expect(slugifyHeading('🎉 🎉')).toBe('section');
  });
});

describe('parseMarkdown heading blocks', () => {
  it('assigns a unique slug per heading while keeping the old fields intact', () => {
    const headings = parseMarkdown(SRC).filter((b): b is Extract<Block, { kind: 'heading' }> => b.kind === 'heading');
    expect(headings.map((h) => [h.level, h.text])).toEqual([
      [1, 'Getting Started'],
      [2, 'Install & Setup'],
      [3, "What's new in 2.0?"],
      [2, 'Install & Setup'],
    ]);
    const slugs = headings.map((h) => h.slug);
    expect(slugs).toEqual(['getting-started', 'install-setup', 'whats-new-in-20', 'install-setup-1']);
    expect(new Set(slugs).size).toBe(slugs.length);
  });
});

describe('Markdown heading anchors', () => {
  it('renders each heading with the slug extractToc reports', () => {
    const { container } = render(<Markdown source={SRC} />);
    const rendered = [...container.querySelectorAll('h2, h3, h4, h5, h6')].map((el) => el.id);
    expect(rendered).toEqual(extractToc(SRC).map((e) => e.slug));
    expect(new Set(rendered).size).toBe(rendered.length);
  });

  it('deep-links: an in-page #slug href resolves to a rendered heading', () => {
    const { container } = render(<Markdown source={'# Target\n\n[jump](#target)'} />);
    const anchor = container.querySelector('a[href="#target"]');
    expect(anchor).not.toBeNull();
    expect(container.querySelector('#target')?.tagName).toBe('H2');
  });
});

describe('responsive tables', () => {
  it('wraps the table in a horizontally scrollable container', () => {
    const { container } = render(<Markdown source={SRC} />);
    const table = container.querySelector('table');
    expect(table).not.toBeNull();
    const wrapper = table?.parentElement;
    expect(wrapper?.className).toContain('overflow-x-auto');
    expect(table?.className).toContain('min-w-[28rem]');
  });
});
