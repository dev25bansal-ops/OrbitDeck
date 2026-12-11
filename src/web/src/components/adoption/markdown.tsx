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
import React, { useState } from 'react';
import { parseMarkdown, slugifyHeading, type Block, type ListItem } from './markdownParse';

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
        <code key={key} className="rounded bg-brief-tint px-1.5 py-0.5 font-mono text-[0.82em] text-brief-mark">
          {m[1]}
        </code>,
      );
    } else if (m[2] !== undefined) {
      nodes.push(<strong key={key} className="font-semibold text-brief-ink">{renderInline(m[2], key, onNavigateSection)}</strong>);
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
            className="font-semibold text-brief-mark underline underline-offset-4 hover:text-brief-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brief-mark"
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
              className="font-semibold text-brief-mark underline underline-offset-4 hover:text-brief-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brief-mark"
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
      // H1..H4 in the source become h2..h5 — the workspace supplies the h1.
      // id = the heading's unique anchor slug (assigned by parseMarkdown, the
      // same value extractToc reports) so #fragment deep links land here;
      // slugifyHeading is the fallback for hand-built blocks without one.
      const cls =
        b.level === 1
          ? 'mt-9 mb-3 scroll-mt-24 font-display text-3xl font-semibold leading-tight tracking-tight text-brief-ink first:mt-0'
          : b.level === 2
            ? 'mt-9 mb-3 scroll-mt-24 font-display text-2xl font-semibold leading-tight tracking-tight text-brief-ink first:mt-0'
            : 'mt-6 mb-2 scroll-mt-24 text-lg font-semibold leading-snug text-brief-ink';
      return React.createElement(
        `h${Math.min(b.level + 1, 6)}`,
        { key: k, id: b.slug ?? slugifyHeading(b.text), className: cls },
        renderInline(b.text, k, onNavigateSection),
      );
    }
    case 'paragraph':
      return (
        <p key={k} className="text-base leading-relaxed text-brief-ink">
          {renderInline(b.text, k, onNavigateSection)}
        </p>
      );
    case 'code':
      return <CodeBlock key={k} blockKey={k} code={b.code} />;
    case 'list':
      return renderList(b.items, k, onNavigateSection);
    case 'quote':
      return (
        <blockquote key={k} className="rounded-r-md border-l-2 border-brief-mark bg-brief-tint px-4 py-3 text-base leading-relaxed text-brief-ink">
          {renderInline(b.text, k, onNavigateSection)}
        </blockquote>
      );
    case 'rule':
      return <hr key={k} className="my-7 border-brief-line" />;
    case 'table':
      return (
        <div key={k} role="region" aria-label="Guide comparison table" tabIndex={0} className="max-w-full overflow-x-auto rounded-lg border border-brief-line focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brief-mark">
          <table className="min-w-[28rem] w-full text-sm leading-relaxed">
            <thead>
              <tr className="bg-brief-tint">
                {b.header.map((h, idx) => (
                  <th key={idx} scope="col" className="border-b border-brief-line px-3 py-2.5 text-left align-top font-semibold text-brief-ink">
                    {renderInline(h, `${k}-h-${idx}`, onNavigateSection)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.rows.map((row, rIdx) => (
                <tr key={rIdx} className="border-b border-brief-line even:bg-brief-paper last:border-b-0">
                  {row.map((c, cIdx) => (
                    <td key={cIdx} className="px-3 py-2.5 align-top text-brief-ink">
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

const CodeBlock: React.FC<{ blockKey: string; code: string }> = ({ blockKey, code }) => {
  const [copied, setCopied] = useState(false);
  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
      /* clipboard unavailable (non-secure context): the code stays selectable. */
    }
  };
  return (
    <div key={blockKey} className="relative max-w-full">
      <pre className="max-w-full overflow-x-auto rounded-lg border border-brief-line bg-brief-tint p-4 pr-20 whitespace-pre-wrap break-words [overflow-wrap:anywhere] font-mono text-[13px] leading-relaxed text-brief-ink">
        <code>{code}</code>
      </pre>
      <button
        type="button"
        onClick={() => void copyCode()}
        aria-live="polite"
        className="absolute right-2 top-2 min-h-8 rounded-md border border-brief-line bg-brief-sheet px-2.5 text-sm font-semibold text-brief-mark hover:text-brief-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brief-mark"
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
};

/** Group consecutive same-kind items into one <ol>/<ul>; nest children inside their parent <li>. */
function renderList(items: ListItem[], k: string, onNavigateSection?: NavigateSection): React.ReactNode {
  const nodes: React.ReactNode[] = [];
  let run: ListItem[] = [];
  let runOrdered = false;
  const flush = () => {
    if (run.length === 0) return;
    const lis = run.map((it, idx) => (
      <li key={`${k}-li-${idx}-${it.text.slice(0, 24)}`} className="pl-1">
        {renderInline(it.text, `${k}-li-${idx}`, onNavigateSection)}
        {it.children.length > 0 && renderList(it.children, `${k}-li-${idx}-nested`, onNavigateSection)}
      </li>
    ));
    nodes.push(
      runOrdered ? (
        <ol key={`${k}-ol-${nodes.length}`} className="list-decimal space-y-2 pl-6 text-base leading-relaxed text-brief-ink">{lis}</ol>
      ) : (
        <ul key={`${k}-ul-${nodes.length}`} className="list-disc space-y-2 pl-6 text-base leading-relaxed text-brief-ink">{lis}</ul>
      ),
    );
    run = [];
  };
  for (const it of items) {
    if (run.length > 0 && it.ordered !== runOrdered) flush();
    runOrdered = it.ordered;
    run.push(it);
  }
  flush();
  return <React.Fragment key={k}>{nodes}</React.Fragment>;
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
    <div className={className ?? 'space-y-4'}>
      {rendered}
    </div>
  );
};
