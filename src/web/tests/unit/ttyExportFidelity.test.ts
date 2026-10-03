/**
 * K3 wave-3 (2026-09-30): TTY hardcopy EXPORT FIDELITY (D-mcc).
 *
 * The printed hardcopy is the artifact an operator signs off on, so these
 * tests attack the three ways it can lie: a row silently blanked or deleted by
 * the wrap math, a header field blank because it was undefined, and a stamp
 * that throws instead of degrading. The body row count is pinned to the page
 * geometry so the constant cannot drift away from the footer band again.
 */
import { describe, expect, it } from 'vitest';
import {
  hardcopyHeader,
  hardcopyStampMs,
  renderHardcopy,
  ttyFileName,
  ttyUtcStamp,
  TTY_LINES_PER_PAGE,
  TTY_PAGE_H,
  TTY_COLS,
  wrapAll,
  wrapLine,
  type TtyExportMeta,
  type TtyPdfDoc,
} from '../../src/components/mcc/ttyExport';

const T_MS = Date.UTC(2026, 8, 19, 12, 34, 56);
const NOW_MS = Date.UTC(2026, 8, 19, 13, 0, 0);
const META: TtyExportMeta = { position: 'flight', tMs: T_MS };

/** Recording fake doc: jsPDF is never instantiated in this suite. */
function fakeDoc() {
  const doc: TtyPdfDoc & {
    texts: { text: string; x: number; y: number }[];
    pages: number;
  } = {
    texts: [],
    pages: 1,
    setFont: () => {},
    setFontSize: () => {},
    text: (text, x, y) => {
      doc.texts.push({ text, x, y });
    },
    line: () => {},
    addPage: () => {
      doc.pages += 1;
    },
  };
  return doc;
}

// ── K3-18: the wrap width must never blank or delete a roll line ────────────

describe('K3-18 wrapLine width guard', () => {
  it('a non-finite width returns the line itself, not a blanked row', () => {
    // Pre-fix bytes: Math.floor(NaN) is NaN, Math.max(1, NaN) is NaN,
    // `'x'.length <= NaN` is false, and the loop pushes slice(0, NaN) === ''
    // once before `i += NaN` ends it -- the row reached the paper BLANK.
    expect(wrapLine('x', Number.NaN)).toEqual(['x']);
    expect(wrapLine('HK  T+000:12:34  BUS 28.02V', Number.NaN)).toEqual([
      'HK  T+000:12:34  BUS 28.02V',
    ]);
    expect(wrapLine('a'.repeat(200), Number.NaN).join('')).toBe('a'.repeat(200));
  });

  it('an infinite width does not lose the line either', () => {
    expect(wrapLine('x', Number.POSITIVE_INFINITY)).toEqual(['x']);
    expect(wrapLine('x', Number.NEGATIVE_INFINITY)).toEqual(['x']);
  });

  it('no row of the stream vanishes at a bad width', () => {
    const roll = ['SEQ 0001', 'LONG ' + 'b'.repeat(150), '', 'SEQ 0002'];
    // A bad width falls back to the teletype margin, so a long line still wraps
    // -- but not one character of any line is dropped or blanked.
    expect(wrapAll(roll, Number.NaN)).toEqual(roll.flatMap((l) => wrapLine(l, TTY_COLS)));
    expect(roll.map((l) => wrapLine(l, Number.NaN).join(''))).toEqual(roll);
  });

  it('a non-finite width keeps the printed row (render never blanks it)', () => {
    const doc = fakeDoc();
    expect(renderHardcopy(doc, wrapAll(['KEEP'], Number.NaN), META)).toBe(1);
    expect(doc.texts.some((t) => t.text === 'KEEP')).toBe(true);
  });
});

// ── export fidelity: wrapping is the only transformation, so it is lossless ─

describe('TTY export fidelity', () => {
  it('join(wrapLine(s)) === s -- a 250-char roll line round-trips intact', () => {
    const s = 'HK  T+000:12:34  BUS 28.02V  ARRAY 118.4W  ' + 'Z'.repeat(230);
    const chunks = wrapLine(s);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.length <= TTY_COLS)).toBe(true);
    expect(chunks.join('')).toBe(s);
  });

  it('every field the console hands the exporter reaches the header', () => {
    const h = hardcopyHeader({ position: 'range', tMs: T_MS });
    expect(h.startsWith('ORBITDECK TELETYPE HARDCOPY')).toBe(true);
    expect(h).toContain('2026-09-19T12:34:56Z');
    expect(h).toContain('CONSOLE RANGE');
  });
});
// ── K3-39: a stamp must degrade, never throw RangeError out of toISOString ──

describe('K3-39 plausible-epoch bounds', () => {
  it('a far-future stamp degrades to now instead of throwing', () => {
    // Pre-fix bytes: credibleEpochMs only tested the floor, so 1e18 passed and
    // `new Date(1e18).toISOString()` threw RangeError out of the export.
    expect(() => ttyUtcStamp(1e18, NOW_MS)).not.toThrow();
    expect(ttyUtcStamp(1e18, NOW_MS)).toBe('2026-09-19T13:00:00Z');
    expect(ttyUtcStamp(Date.UTC(2200, 0, 1), NOW_MS)).toBe('2026-09-19T13:00:00Z');
    expect(ttyFileName(1e18, NOW_MS)).toBe('orbitdeck-tty-20260919T130000Z.pdf');
  });

  it('a genuine far-future-but-plausible date is still honoured', () => {
    expect(ttyUtcStamp(Date.UTC(2099, 0, 1), NOW_MS)).toBe('2099-01-01T00:00:00Z');
  });

  it('the floor still rejects misread MET as an epoch', () => {
    expect(ttyUtcStamp(754 * 1000, NOW_MS)).toBe('2026-09-19T13:00:00Z');
    expect(ttyUtcStamp(0, NOW_MS)).toBe('2026-09-19T13:00:00Z');
    expect(ttyUtcStamp(Number.NaN, NOW_MS)).toBe('2026-09-19T13:00:00Z');
  });

  it('an overflowing or underflowing MET degrades the whole stamp to now', () => {
    const MISSION_START_MS = Date.UTC(2026, 8, 19, 12, 22, 0);
    // 1e15 s of MET pushes the result past any credible calendar date.
    expect(hardcopyStampMs({ missionStartMs: MISSION_START_MS, metSeconds: 1e15 }, NOW_MS)).toBe(
      NOW_MS,
    );
    expect(hardcopyStampMs({ missionStartMs: MISSION_START_MS, metSeconds: -1e12 }, NOW_MS)).toBe(
      NOW_MS,
    );
    expect(hardcopyStampMs({ frameTimestampMs: 1e18 }, NOW_MS)).toBe(NOW_MS);
  });

  it('the whole print path stays throw-free on a garbage frame clock', () => {
    const MISSION_START_MS = Date.UTC(2026, 8, 19, 12, 22, 0);
    const tMs = hardcopyStampMs({ missionStartMs: MISSION_START_MS, metSeconds: 1e15 }, NOW_MS);
    expect(() => hardcopyHeader({ position: 'flight', tMs })).not.toThrow();
    expect(ttyFileName(tMs, NOW_MS)).toBe('orbitdeck-tty-20260919T130000Z.pdf');
  });

  it('a sane mission stamp is untouched by the new bounds', () => {
    const MISSION_START_MS = Date.UTC(2026, 8, 19, 12, 22, 0);
    expect(hardcopyStampMs({ missionStartMs: MISSION_START_MS, metSeconds: 754 }, NOW_MS)).toBe(
      MISSION_START_MS + 754_000,
    );
    expect(ttyUtcStamp(T_MS, NOW_MS)).toBe('2026-09-19T12:34:56Z');
  });
});

// ── K3-56: the header console field is validated like every other one ───────

describe('K3-56 hardcopyHeader position guard', () => {
  it('an undefined position prints CONSOLE UNKNOWN, never a thrown TypeError', () => {
    const missing = undefined as unknown as string;
    // Pre-fix bytes: `meta.position.toUpperCase()` threw on a non-string.
    expect(() => hardcopyHeader({ position: missing, tMs: T_MS })).not.toThrow();
    expect(hardcopyHeader({ position: missing, tMs: T_MS })).toBe(
      'ORBITDECK TELETYPE HARDCOPY — 2026-09-19T12:34:56Z — CONSOLE UNKNOWN',
    );
  });

  it('a blank position is not a silently omitted field', () => {
    expect(hardcopyHeader({ position: '', tMs: T_MS })).toContain('CONSOLE UNKNOWN');
    expect(hardcopyHeader({ position: '   ', tMs: T_MS })).toContain('CONSOLE UNKNOWN');
  });

  it('a real callsign is still upper-cased exactly as before', () => {
    expect(hardcopyHeader({ position: 'flight', tMs: T_MS })).toContain('CONSOLE FLIGHT');
    expect(hardcopyHeader({ position: 'Stage2', tMs: T_MS })).toContain('CONSOLE STAGE2');
  });

  it('a window prop carrying no position still prints a full hardcopy', () => {
    const doc = fakeDoc();
    const missing = undefined as unknown as string;
    expect(() => renderHardcopy(doc, ['ROW'], { position: missing, tMs: T_MS })).not.toThrow();
    expect(renderHardcopy(doc, ['ROW'], { position: missing, tMs: T_MS })).toBe(1);
    expect(
      doc.texts.some(
        (t) => t.text.startsWith('ORBITDECK TELETYPE') && t.text.endsWith('CONSOLE UNKNOWN'),
      ),
    ).toBe(true);
  });
});
// ── K3-54: the body row count is structural, not two hand-tuned constants ───

describe('K3-54 body rows follow the page geometry', () => {
  it('the row count is DERIVED from the page height and the footer band', async () => {
    // Pre-fix bytes: `export const TTY_LINES_PER_PAGE = 90;` was a literal that
    // happened to fit; nothing tied it to BODY_Y / LINE_H / FOOTER_Y.
    const mod = (await import('../../src/components/mcc/ttyExport')) as unknown as Record<
      string,
      unknown
    >;
    const derive = mod.ttyLinesPerPage as
      | ((bodyY: number, lineH: number, footerY: number, gutterPt?: number) => number)
      | undefined;
    expect(typeof derive).toBe('function');
    if (typeof derive !== 'function') return;
    // The exported constant IS that derivation at production geometry, and it
    // still prints 90 rows -- the change is structural, not a print change.
    expect(TTY_LINES_PER_PAGE).toBe(derive(62, 8.4, TTY_PAGE_H - 24));
    expect(TTY_LINES_PER_PAGE).toBe(90);
    // A shorter page holds strictly fewer rows: impossible for a hard literal.
    expect(derive(62, 8.4, 400)).toBeLessThan(TTY_LINES_PER_PAGE);
    expect(derive(62, 8.4, 1200)).toBeGreaterThan(TTY_LINES_PER_PAGE);
    // Degenerate geometry still yields one printable row, never 0 or NaN.
    expect(derive(62, 8.4, 70)).toBe(1);
    expect(derive(62, 0, 817.89)).toBe(1);
    expect(derive(62, Number.NaN, 817.89)).toBe(1);
    expect(derive(62, 8.4, Number.NaN)).toBe(1);
  });

  it('the painted layout honours the gutter and is maximal', () => {
    const doc = fakeDoc();
    const rows = Array.from({ length: TTY_LINES_PER_PAGE }, (_, i) => `L${i}`);
    expect(renderHardcopy(doc, rows, META)).toBe(1);
    const bodyY = doc.texts.filter((t) => /^L\d+$/.test(t.text)).map((t) => t.y);
    expect(bodyY).toHaveLength(TTY_LINES_PER_PAGE);
    const footerY = doc.texts.find((t) => /^PAGE \d+ OF \d+$/.test(t.text))?.y ?? -1;
    expect(footerY).toBeCloseTo(TTY_PAGE_H - 24, 6);
    const pitch = bodyY[1]! - bodyY[0]!;
    const last = bodyY[bodyY.length - 1]!;
    // The last body baseline clears the footer band by the declared gutter...
    expect(footerY - last).toBeGreaterThanOrEqual(6);
    // ...and the count is maximal: one more row would print BELOW the footer.
    expect(last + pitch).toBeGreaterThan(footerY);
  });
});
