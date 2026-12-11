/**
 * markdownParse.ts — the PARSE half of the adoption markdown renderer.
 *
 * Small, dependency-free markdown parser for the adoption pages.
 *
 * WHY NOT A LIBRARY. The app ships no markdown parser; the vault modal
 * hand-writes JSX per document, which does not scale to 30 sections. Pulling in
 * marked/remark would add ~30-40 KB to the bundle for a surface that renders
 * static, first-party, build-time markdown only. This covers exactly the subset
 * the adoption content uses: headings, paragraphs, bold/italic/code, fenced code
 * blocks, ordered and unordered lists, blockquotes, horizontal rules, links and
 * tables.
 *
 * SAFETY. Markdown here is first-party and build-time (it is imported with
 * `?raw` and compiled by the bundler), so it is not an injection vector the way
 * user-supplied markdown would be. Even so, raw HTML is NOT passed through:
 * any `<...>` in the text is escaped and shown verbatim. The render half
 * (markdown.tsx) builds real React elements; nothing here emits HTML.
 *
 * These functions are kept out of markdown.tsx so that module stays
 * component-only and Vite fast refresh keeps working on it.
 */
export interface ListItem {
  text: string;
  /** Marker kind of THIS item (`1.` vs `-`); the renderer groups runs of it. */
  ordered: boolean;
  children: ListItem[];
}

export type Block =
  // `slug` is always assigned by parseMarkdown (unique within the document);
  // it is optional only so hand-built Block literals keep type-checking.
  | { kind: 'heading'; level: 1 | 2 | 3 | 4; text: string; slug?: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'code'; lang: string; code: string }
  | { kind: 'list'; ordered: boolean; items: ListItem[] }
  | { kind: 'quote'; text: string }
  | { kind: 'rule' }
  | { kind: 'table'; header: string[]; rows: string[][] };

/**
 * Split a markdown document into blocks. Deliberately line-based and forgiving:
 * an unrecognised line is treated as paragraph text rather than dropped, so a
 * malformed section still renders something readable instead of going blank.
 */
export function parseMarkdown(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  // Heading-anchor registry for THIS document: base slug -> times issued.
  const headingSlugs = new Map<string, number>();
  let i = 0;

  const isBlank = (l: string) => l.trim() === '';

  while (i < lines.length) {
    const line = lines[i];

    if (isBlank(line)) {
      i += 1;
      continue;
    }

    // Fenced code block.
    const fence = line.match(/^\s*```\s*([\w-]*)\s*$/);
    if (fence) {
      const lang = fence[1] || '';
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        body.push(lines[i]);
        i += 1;
      }
      i += 1; // consume closing fence (or EOF)
      blocks.push({ kind: 'code', lang, code: body.join('\n') });
      continue;
    }

    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      const text = heading[2].trim();
      blocks.push({
        kind: 'heading',
        level: heading[1].length as 1 | 2 | 3 | 4,
        text,
        slug: uniqueSlug(slugifyHeading(text), headingSlugs),
      });
      i += 1;
      continue;
    }

    if (/^\s*(---|\*\*\*|___)\s*$/.test(line)) {
      blocks.push({ kind: 'rule' });
      i += 1;
      continue;
    }

    // Table: a header row followed by a separator row of dashes/colons.
    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1])) {
      const header = splitRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes('|') && !isBlank(lines[i])) {
        rows.push(splitRow(lines[i]));
        i += 1;
      }
      blocks.push({ kind: 'table', header, rows });
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        body.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      blocks.push({ kind: 'quote', text: body.join(' ') });
      continue;
    }

    // Lists — indent-based nesting. LIMITS: level is derived from leading
    // whitespace (tabs count as 2 spaces), so a stray extra space deepens a
    // level; mixed ordered/unordered children under one parent keep each
    // item's own marker kind and the renderer groups consecutive runs.
    const listItem = (l: string): { indent: number; ordered: boolean; text: string } | null => {
      const m = l.match(/^([ \t]*)(?:(\d+)[.)]|[-*+])\s+(.*)$/);
      if (!m) return null;
      return { indent: m[1].replace(/\t/g, '  ').length, ordered: m[2] !== undefined, text: m[3] };
    };
    if (listItem(line)) {
      const flat: Array<{ indent: number; ordered: boolean; text: string }> = [];
      while (i < lines.length) {
        const item = listItem(lines[i]);
        if (item) {
          flat.push(item);
          i += 1;
          continue;
        }
        // A continuation line (indented, not a new item, not blank) joins the item.
        if (flat.length > 0 && /^\s{2,}\S/.test(lines[i]) && !isBlank(lines[i])) {
          flat[flat.length - 1].text += ' ' + lines[i].trim();
          i += 1;
          continue;
        }
        break;
      }
      const baseIndent = flat[0].indent;
      const buildLevel = (start: number, levelIndent: number): { items: ListItem[]; next: number } => {
        const items: ListItem[] = [];
        let j = start;
        while (j < flat.length && flat[j].indent >= levelIndent) {
          if (flat[j].indent > levelIndent && items.length > 0) {
            const child = buildLevel(j, flat[j].indent);
            items[items.length - 1].children.push(...child.items);
            j = child.next;
            continue;
          }
          items.push({ text: flat[j].text, ordered: flat[j].ordered, children: [] });
          j += 1;
        }
        return { items, next: j };
      };
      const { items } = buildLevel(0, baseIndent);
      blocks.push({ kind: 'list', ordered: flat[0].ordered, items });
      continue;
    }

    // Paragraph: consume until a blank line or a line that starts another block.
    const para: string[] = [];
    while (
      i < lines.length &&
      !isBlank(lines[i]) &&
      !/^(#{1,4})\s+/.test(lines[i]) &&
      !/^\s*```/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+[.)]\s+/.test(lines[i])
    ) {
      para.push(lines[i].trim());
      i += 1;
    }
    blocks.push({ kind: 'paragraph', text: para.join(' ') });
  }

  return blocks;
}

function splitRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

/**
 * Slugify a heading's text for use as an anchor id. Rule order:
 *  1. lowercase;
 *  2. strip inline markdown formatting (`**`, `*`, `_`, `` ` ``, `[label](href)`
 *     -> label), so a formatted heading anchors on its rendered text;
 *  3. transliterate the common accented-Latin letters to ASCII, then drop
 *     every remaining char outside [a-z0-9 _-] (punctuation, symbols, other
 *     scripts) — the result iterates over code points, so no lone surrogate
 *     can survive into an id;
 *  4. collapse each whitespace run to one '-' and trim '-' from both ends;
 *  5. fall back to 'section' when nothing survives (e.g. an all-emoji heading).
 */
export function slugifyHeading(text: string): string {
  const plain = text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`]/g, '');
  let out = '';
  for (const ch of plain.toLowerCase()) {
    if (/[a-z0-9]/.test(ch)) {
      out += ch;
    } else if (ch === ' ' || ch === '\t' || ch === '-' || ch === '_') {
      out += ch;
    } else {
      const ascii = ACCENT_MAP[ch];
      if (ascii) out += ascii;
      // Anything else (punctuation, symbols) is dropped, never an error.
    }
  }
  const slug = out.replace(/[ \t]+/g, '-').replace(/^-+|-+$/g, '');
  return slug === '' ? 'section' : slug;
}

const ACCENT_MAP: Record<string, string> = {
  'à': 'a', 'á': 'a', 'â': 'a', 'ã': 'a', 'ä': 'a', 'å': 'a', 'æ': 'ae', 'ç': 'c',
  'è': 'e', 'é': 'e', 'ê': 'e', 'ë': 'e', 'ì': 'i', 'í': 'i', 'î': 'i', 'ï': 'i',
  'ñ': 'n', 'ò': 'o', 'ó': 'o', 'ô': 'o', 'õ': 'o', 'ö': 'o', 'ø': 'o', 'œ': 'oe',
  'ù': 'u', 'ú': 'u', 'û': 'u', 'ü': 'u', 'ý': 'y', 'ÿ': 'y', 'ß': 'ss', 'ð': 'd', 'þ': 'th',
};

/**
 * Register `base` in `seen` and return a collision-free variant.
 * The per-base counter alone is NOT enough: a natural heading "Setup 1"
 * slugifies to `setup-1`, which a suffixed duplicate of "Setup" would also
 * claim. So the issued set is checked too — every returned slug is added to
 * `seen` before returning, guaranteeing document-wide uniqueness.
 */
function uniqueSlug(base: string, seen: Map<string, number>): string {
  let count = seen.get(base) ?? 0;
  let candidate = count === 0 ? base : `${base}-${count}`;
  while (seen.has(candidate)) {
    count += 1;
    candidate = `${base}-${count}`;
  }
  seen.set(candidate, 0);
  seen.set(base, count + 1);
  return candidate;
}

/** One table-of-contents entry: a heading, its depth, and its anchor slug. */
export interface TocEntry {
  depth: number;
  text: string;
  slug: string;
}

/**
 * Extract a table of contents from markdown source: one entry per heading,
 * in document order. Built on parseMarkdown, so `slug` is exactly the id the
 * renderer puts on the heading element and fenced-code `#` lines never appear.
 * `text` is the heading's raw markdown text (formatting intact) — strip it
 * with slugifyHeading's rules if a plain-text label is needed.
 */
export function extractToc(markdown: string): TocEntry[] {
  const toc: TocEntry[] = [];
  for (const block of parseMarkdown(markdown)) {
    if (block.kind === 'heading') {
      toc.push({ depth: block.level, text: block.text, slug: block.slug ?? slugifyHeading(block.text) });
    }
  }
  return toc;
}
