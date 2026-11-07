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
 * Single combined token regex, scanned once with exec() advancing lastIndex.
 * Groups: 1=code, 2=bold, 3=asterisk-italic, 4=underscore-italic, 5=link label, 6=link href.
 * Each alternative is anchored at the scan position by the global exec loop,
 * so the whole inline string is visited in one left-to-right pass (O(n)),
 * never rescanned per construct.
 *
 * The regex is constructed PER CALL, inside renderInline, and must stay there.
 * This function recurses for bold and italic; a module-level /g regex has its
 * lastIndex reset to 0 by the inner call, so the outer exec loop re-matches the
 * SAME token forever and `nodes` grows until V8 dies. Measured 2026-11-07: a
 * 4074 MB heap death, all 31 adoption pages frozen (every one contains bold),
 * and the web suite stuck at 321/322 with one dead worker. A synchronous loop
 * cannot be interrupted by testTimeout, so the only fast gate is the source
 * contract in adoptionProgramme.test.tsx.
 */
function renderInline(text: string, keyPrefix = 'i'): React.ReactNode[] {
  const token = /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*|_([^_]+)_|\[([^\]]+)\]\(([^)\s]+)\)/g;
  const nodes: React.ReactNode[] = [];
  let n = 0;
  let last = 0;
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
      nodes.push(<strong key={key} className="font-bold text-mcc-text">{renderInline(m[2], key)}</strong>);
    } else if (m[3] !== undefined || m[4] !== undefined) {
      nodes.push(<em key={key} className="italic">{renderInline(m[3] ?? m[4]!, key)}</em>);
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
        // Unsafe href: render the label as plain text in a span, never a dead <a>.
        nodes.push(<span key={key}>{label}</span>);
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
function renderBlock(b: Block, k: string): React.ReactNode {
  switch (b.kind) {
    case 'heading': {
      const cls =
        b.level <= 2
          ? 'text-sm font-bold text-mcc-text mt-5 mb-2 first:mt-0'
          : 'text-xs font-bold text-mcc-text mt-4 mb-1.5';
      return React.createElement(`h${Math.min(b.level + 1, 6)}`, { key: k, className: cls }, renderInline(b.text, k));
    }
    case 'paragraph':
      return (
        <p key={k} className="text-[11.5px] leading-relaxed text-mcc-dim">
          {renderInline(b.text, k)}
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
          {renderInline(it, `${k}-${idx}`)}
        </li>
      ));
      return b.ordered ? (
        <ol key={k} className="list-decimal list-inside space-y-1 text-[11.5px] text-mcc-dim">{items}</ol>
      ) : (
        <ul key={k} className="list-disc list-inside space-y-1 text-[11.5px] text-mcc-dim">{items}</ul>
      );
    }
    case 'quote':
      return (
        <blockquote key={k} className="border-l-2 border-mcc-caution pl-3 text-[11.5px] text-amber-200/90">
          {renderInline(b.text, k)}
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
                    {renderInline(h, `${k}-h-${idx}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.rows.map((row, rIdx) => (
                <tr key={rIdx} className={rIdx % 2 ? 'bg-mcc-panel/40' : ''}>
                  {row.map((c, cIdx) => (
                    <td key={cIdx} className="px-2 py-1 text-mcc-dim border-b border-mcc-line/60">
                      {renderInline(c, `${k}-${rIdx}-${cIdx}`)}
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
const BlockRenderer = React.memo(function BlockRenderer({ block, index }: { block: Block; index: number }) {
  return <>{renderBlock(block, `b${index}`)}</>;
});

/** Render a whole markdown document. */
export const Markdown: React.FC<{ source: string; className?: string }> = ({ source, className }) => {
  const capped = source.length > MAX_SOURCE_LENGTH ? source.slice(0, MAX_SOURCE_LENGTH) : source;
  const blocks = React.useMemo(() => parseMarkdown(capped), [capped]);
  const rendered = React.useMemo(
    () => blocks.map((b, idx) => <BlockRenderer key={`b${idx}`} block={b} index={idx} />),
    [blocks],
  );
  return (
    <div className={className ?? 'space-y-3'}>
      {rendered}
    </div>
  );
};
