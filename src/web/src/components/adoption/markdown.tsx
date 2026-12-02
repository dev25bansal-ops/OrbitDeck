/**
 * markdown.tsx — the RENDER half of the adoption markdown renderer.
 *
 * The parser lives in markdownParse.ts, deliberately: this repo keeps
 * component modules component-only so Vite fast-refresh boundaries stay
 * precise (the same split modalRegistry.ts / ModalChrome.tsx uses).
 *
 * There is no dangerouslySetInnerHTML here — every node is a React element,
 * and raw HTML in the source text is escaped and shown verbatim.
 */
import React from 'react';
import { parseMarkdown, type Block } from './markdownParse';

const MAX_SOURCE_LENGTH = 100_000;

/** Whitelist: http(s), fragment, or same-origin absolute path — never protocol-relative. */
const SAFE_HREF = /^(https?:\/\/|#|\/(?!\/))/;

/**
 * N2: in-guide cross-section links. The adoption corpus is a directory of
 * markdown files, so every section links to its neighbours by BARE SLUG —
 * `[x](lab-deployment)` or `[x](licensing-costs.md)`. Those are neither
 * external URLs nor site paths, so they fall through SAFE_HREF; before this
 * fix they rendered as plain text spans and 58 in-guide links were dead.
 * A target is a section slug when it is one lowercase word and (optionally)
 * a `.md` suffix — no scheme, no `#`, no slashes.
 */
const INTERNAL_SECTION = /^([a-z0-9][a-z0-9_-]*?)(\.md)?$/;

/** The section slug an in-guide href names, or null when the href is not one. */
function internalSectionSlug(href: string): string | null {
  if (SAFE_HREF.test(href)) return null;
  const m = INTERNAL_SECTION.exec(href);
  return m ? m[1] : null;
}

/** N2: navigation callback for in-guide links; owned by AdoptionWorkspace. */
export type NavigateSection = (slug: string) => void;

/**
 * Single combined token regex, scanned once with exec() advancing lastIndex.
 * Groups: 1=code, 2=bold, 3=asterisk-italic, 4=underscore-italic, 5=link label, 6=link href.
 * Each alternative is anchored at the scan position by the global exec loop,
 * so the whole inline string is visited in one left-to-right pass (O(n)),
 * never rescanned per construct.
 */
const INLINE_TOKEN = /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*|_([^_]+)_|\[([^\]]+)\]\(([^)\s]+)\)/g;

function renderInline(text: string, keyPrefix = 'i', onNavigateSection?: NavigateSection): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  let n = 0;
  let last = 0;
  // K4-26 class bug (wave 2): the module-level INLINE_TOKEN is NOT
  // reentrancy-safe — renderInline recurses for bold/italic, the inner call
  // resets lastIndex, and the outer exec loop then rescans from 0 forever
  // (unbounded node growth → 4 GB OOM, which hung the Adoption view for any
  // body containing a bold/italic token and killed the adoption test file
  // before a single test ran). Each invocation gets its OWN matcher over the
  // same source so recursion cannot clobber the outer scan state.
  const token = new RegExp(INLINE_TOKEN.source, 'g');
  let m: RegExpExecArray | null;
  while ((m = token.exec(text)) !== null) {
    if (m.index > last) nodes.push(text.slice(last, m.index));
    const key = `${keyPrefix}-${n++}`;
    if (m[1] !== undefined) {
      nodes.push(
        <code key={key} className="px-1 py-0.5 rounded bg-mcc-panel2 border border-mcc-line text-mcc-info font-mono text-[11px]">
          {m[1]}
        </code>,
      );
    } else if (m[2] !== undefined) {
      nodes.push(<strong key={key} className="font-bold text-mcc-text">{renderInline(m[2], key, onNavigateSection)}</strong>);
    } else if (m[3] !== undefined || m[4] !== undefined) {
      nodes.push(<em key={key} className="italic">{renderInline(m[3] ?? m[4]!, key, onNavigateSection)}</em>);
    } else if (m[5] !== undefined) {
      const label = m[5];
      const href = m[6] ?? '';
      if (SAFE_HREF.test(href)) {
        nodes.push(
          <a
            key={key}
            href={href}
            className="text-mcc-info underline hover:text-mcc-text"
            {...(/^https?:/.test(href) ? { target: '_blank', rel: 'noreferrer noopener' } : {})}
          >
            {label}
          </a>,
        );
      } else {
        // N2: an in-guide cross-section link (`slug` or `slug.md`). When the
        // caller supplied navigation, render a REAL anchor carrying the deep
        // link and move the active section in place — never a document
        // navigation. Without a callback (a bare <Markdown> mount) it must
        // stay plain text: an anchor with a query-string href would reload
        // the page and land nowhere.
        const slug = internalSectionSlug(href);
        if (slug !== null && onNavigateSection) {
          nodes.push(
            <a
              key={key}
              href={`?view=adopt&section=${slug}`}
              className="text-mcc-info underline hover:text-mcc-text"
              onClick={(e) => {
                e.preventDefault();
                onNavigateSection(slug);
              }}
            >
              {label}
            </a>,
          );
        } else {
          // Unsafe href: render the label as plain text in a span, never a dead <a>.
          nodes.push(<span key={key}>{label}</span>);
        }
      }
    }
    last = token.lastIndex;
    // Guard against zero-width matches stalling the scan.
    if (m[0].length === 0) token.lastIndex++;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

/** Render one parsed block to a React element. */
function renderBlock(b: Block, k: string, onNavigateSection?: NavigateSection): React.ReactNode {
  switch (b.kind) {
    case 'heading': {
      const cls =
        b.level <= 2
          ? 'text-sm font-bold text-mcc-text mt-5 mb-2 first:mt-0'
          : 'text-xs font-bold text-mcc-text mt-4 mb-1.5';
      return React.createElement(`h${Math.min(b.level + 1, 6)}`, { key: k, className: cls }, renderInline(b.text, k, onNavigateSection));
    }
    case 'paragraph':
      return (
        <p key={k} className="text-[13px] leading-relaxed text-mcc-dim">
          {renderInline(b.text, k, onNavigateSection)}
        </p>
      );
    case 'code':
      return (
        <pre
          key={k}
          className="bg-mcc-void border border-mcc-line rounded-lg p-3 overflow-x-auto text-[11px] font-mono text-mcc-text"
        >
          <code>{b.code}</code>
        </pre>
      );
    case 'list': {
      const items = b.items.map((it, idx) => (
        <li key={`${k}-${idx}`} className="pl-1">
          {renderInline(it, `${k}-${idx}`, onNavigateSection)}
        </li>
      ));
      return b.ordered ? (
        <ol key={k} className="list-decimal list-inside space-y-1 text-[13px] text-mcc-dim">{items}</ol>
      ) : (
        <ul key={k} className="list-disc list-inside space-y-1 text-[13px] text-mcc-dim">{items}</ul>
      );
    }
    case 'quote':
      return (
        <blockquote key={k} className="border-l-2 border-mcc-caution pl-3 text-[13px] text-amber-200/90">
          {renderInline(b.text, k, onNavigateSection)}
        </blockquote>
      );
    case 'rule':
      return <hr key={k} className="border-mcc-line" />;
    case 'table':
      return (
        <div key={k} className="overflow-x-auto">
          <table className="w-full text-[11px] border border-mcc-line">
            <thead>
              <tr className="bg-mcc-panel2">
                {b.header.map((h, idx) => (
                  <th key={idx} className="text-left px-2 py-1 font-bold text-mcc-text border-b border-mcc-line">
                    {renderInline(h, `${k}-h-${idx}`, onNavigateSection)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.rows.map((row, rIdx) => (
                <tr key={rIdx} className={rIdx % 2 ? 'bg-mcc-panel/40' : ''}>
                  {row.map((c, cIdx) => (
                    <td key={cIdx} className="px-2 py-1 text-mcc-dim border-b border-mcc-line/60">
                      {renderInline(c, `${k}-${rIdx}-${cIdx}`, onNavigateSection)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
}

/** Memoized per-block renderer so unchanged blocks are not re-rendered. */
const BlockRenderer = React.memo(function BlockRenderer({
  block,
  index,
  onNavigateSection,
}: {
  block: Block;
  index: number;
  onNavigateSection?: NavigateSection;
}) {
  return <>{renderBlock(block, `b${index}`, onNavigateSection)}</>;
});

/** Render a whole markdown document. */
export const Markdown: React.FC<{
  source: string;
  className?: string;
  /**
   * N2: move to an in-guide section (`[x](slug)` / `[x](slug.md)` links).
   * Without it those links render as plain text — a bare <Markdown> must not
   * emit an anchor whose query-string href would reload the page.
   */
  onNavigateSection?: NavigateSection;
}> = ({ source, className, onNavigateSection }) => {
  const capped = source.length > MAX_SOURCE_LENGTH ? source.slice(0, MAX_SOURCE_LENGTH) : source;
  const blocks = React.useMemo(() => parseMarkdown(capped), [capped]);
  const rendered = React.useMemo(
    () => blocks.map((b, idx) => (
      <BlockRenderer key={`b${idx}`} block={b} index={idx} onNavigateSection={onNavigateSection} />
    )),
    [blocks, onNavigateSection],
  );
  return (
    <div className={className ?? 'space-y-3'}>
      {rendered}
    </div>
  );
};
