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
export type Block =
  | { kind: 'heading'; level: 1 | 2 | 3 | 4; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'code'; lang: string; code: string }
  | { kind: 'list'; ordered: boolean; items: string[] }
  | { kind: 'quote'; text: string }
  | { kind: 'rule' }
  | { kind: 'table'; header: string[]; rows: string[][] };

/**
 * Block-opening predicates, shared by the branch that CONSUMES a line and the
 * paragraph branch's stop list. They must stay the same object: a stop list
 * rejecting a BROADER set than the branches consume leaves a line that no branch
 * advances past, and the outer `while (i < lines.length)` spins forever pushing
 * empty paragraphs. A bare fence-prefix test did exactly that — it rejected
 * ```` and ```c++, neither of which the fence branch accepts. Measured
 * 2026-11-07; pinned by the termination contract in adoptionProgramme.test.tsx.
 *
 * None carries /g, so .test() and .match() never mutate lastIndex and sharing
 * them is safe. (The inline scanner's hazard is the opposite case: a GLOBAL
 * regex shared across recursion — see markdown.tsx.)
 */
const FENCE_LINE = /^\s*```\s*([\w-]*)\s*$/;
const FENCE_END = /^\s*```\s*$/;
const HEADING_LINE = /^(#{1,4})\s+(.*)$/;

/**
 * Split a markdown document into blocks. Deliberately line-based and forgiving:
 * an unrecognised line is treated as paragraph text rather than dropped, so a
 * malformed section still renders something readable instead of going blank.
 */
export function parseMarkdown(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;

  const isBlank = (l: string) => l.trim() === '';

  while (i < lines.length) {
    const line = lines[i];

    if (isBlank(line)) {
      i += 1;
      continue;
    }

    // Fenced code block.
    const fence = line.match(FENCE_LINE);
    if (fence) {
      const lang = fence[1] || '';
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !FENCE_END.test(lines[i])) {
        body.push(lines[i]);
        i += 1;
      }
      i += 1; // consume closing fence (or EOF)
      blocks.push({ kind: 'code', lang, code: body.join('\n') });
      continue;
    }

    const heading = line.match(HEADING_LINE);
    if (heading) {
      blocks.push({ kind: 'heading', level: heading[1].length as 1 | 2 | 3 | 4, text: heading[2].trim() });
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

    const ordered = /^\s*\d+[.)]\s+/.test(line);
    const bullet = /^\s*[-*+]\s+/.test(line);
    if (ordered || bullet) {
      const items: string[] = [];
      const re = ordered ? /^\s*\d+[.)]\s+(.*)$/ : /^\s*[-*+]\s+(.*)$/;
      while (i < lines.length) {
        const m = lines[i].match(re);
        if (m) {
          items.push(m[1]);
          i += 1;
          continue;
        }
        // A continuation line (indented, not a new item, not blank) joins the item.
        if (items.length > 0 && /^\s{2,}\S/.test(lines[i]) && !isBlank(lines[i])) {
          items[items.length - 1] += ' ' + lines[i].trim();
          i += 1;
          continue;
        }
        break;
      }
      blocks.push({ kind: 'list', ordered, items });
      continue;
    }

    // Paragraph: consume until a blank line or a line that starts another block.
    // Every predicate here is the SAME one its consuming branch above uses, so
    // any line this loop stops on is a line some branch will advance past.
    const para: string[] = [];
    while (
      i < lines.length &&
      !isBlank(lines[i]) &&
      !HEADING_LINE.test(lines[i]) &&
      !FENCE_LINE.test(lines[i]) &&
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
