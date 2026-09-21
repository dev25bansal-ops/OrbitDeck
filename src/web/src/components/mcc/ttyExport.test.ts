/**
 * W6D-PRINT (2026-09-19): ttyExport suite — the pure half of the TTY hardcopy
 * PDF export: wrap-column math, pagination splits, ISO filename/header and
 * the full page paint against a FAKE recording doc (jsPDF is never
 * instantiated here; `buildPdf`'s lazy import stays production-only).
 */
import { describe, expect, it } from 'vitest';
import {
  hardcopyHeader,
  hardcopyStampMs,
  paginate,
  renderHardcopy,
  ttyFileName,
  ttyUtcStamp,
  TTY_COLS,
  TTY_LINES_PER_PAGE,
  wrapAll,
  wrapLine,
  type TtyExportMeta,
  type TtyPdfDoc,
} from './ttyExport';

// ── fixtures ─────────────────────────────────────────────────────────────────

const META: TtyExportMeta = { position: 'flight', tMs: Date.UTC(2026, 8, 19, 12, 34, 56) };

/** Recording fake doc: captures every text() as { text, x, y } plus page breaks. */
function fakeDoc() {
  const doc: TtyPdfDoc & {
    texts: { text: string; x: number; y: number }[];
    pages: number;
    linesDrawn: number;
  } = {
    texts: [],
    pages: 1,
    linesDrawn: 0,
    setFont: () => {},
    setFontSize: () => {},
    text: (text, x, y) => {
      doc.texts.push({ text, x, y });
    },
    line: () => {
      doc.linesDrawn += 1;
    },
    addPage: () => {
      doc.pages += 1;
    },
  };
  return doc;
}

// ── wrap math ────────────────────────────────────────────────────────────────

describe('wrapLine', () => {
  it('passes short lines through untouched', () => {
    expect(wrapLine('HK  T+000:12:34  BUS 28.02V', 96)).toEqual([
      'HK  T+000:12:34  BUS 28.02V',
    ]);
  });

  it('keeps a line of exactly `cols` chars on one row', () => {
    const s = 'x'.repeat(96);
    expect(wrapLine(s, 96)).toEqual([s]);
  });

  it('hard-wraps cols+1 chars into two rows with the remainder last', () => {
    const s = 'a'.repeat(96) + 'bc';
    const out = wrapLine(s, 96);
    expect(out).toHaveLength(2);
    expect(out[0]).toHaveLength(96);
    expect(out[1]).toBe('bc');
  });

  it('splits a 200-char line into ceil(200/10)=20 rows at cols=10', () => {
    const out = wrapLine('0123456789'.repeat(20), 10);
    expect(out).toHaveLength(20);
    expect(out.every((r) => r === '0123456789')).toBe(true);
  });

  it('preserves blank lines as one empty row (paper spacing survives)', () => {
    expect(wrapLine('', 96)).toEqual(['']);
  });

  it('default column width is the module constant', () => {
    expect(wrapLine('y'.repeat(TTY_COLS + 1))).toHaveLength(2);
  });
});

describe('wrapAll', () => {
  it('flattens mixed short/long lines into the printable row stream', () => {
    const rows = wrapAll(['AB', 'a'.repeat(150), ''], 96);
    expect(rows).toHaveLength(1 + 2 + 1);
    expect(rows[0]).toBe('AB');
    expect(rows[3]).toBe('');
  });
});

// ── pagination math ──────────────────────────────────────────────────────────

describe('paginate', () => {
  it('empty row stream produces zero pages', () => {
    expect(paginate([], 90)).toEqual([]);
  });

  it('exactly one page when rows == perPage', () => {
    const rows = Array.from({ length: 90 }, (_, i) => `L${i}`);
    const pages = paginate(rows, 90);
    expect(pages).toHaveLength(1);
    expect(pages[0]).toHaveLength(90);
  });

  it('one overflow row spills onto a second page', () => {
    const rows = Array.from({ length: 91 }, (_, i) => `L${i}`);
    const pages = paginate(rows, 90);
    expect(pages.map((p) => p.length)).toEqual([90, 1]);
    expect(pages[1][0]).toBe('L90');
  });

  it('181 rows at 90/page split 90/90/1 with order preserved', () => {
    const rows = Array.from({ length: 181 }, (_, i) => `L${i}`);
    const pages = paginate(rows, 90);
    expect(pages.map((p) => p.length)).toEqual([90, 90, 1]);
    expect(pages[0][0]).toBe('L0');
    expect(pages[1][0]).toBe('L90');
    expect(pages[2][0]).toBe('L180');
  });

  it('default page size is the module constant', () => {
    const pages = paginate(Array.from({ length: TTY_LINES_PER_PAGE + 5 }, () => 'x'));
    expect(pages.map((p) => p.length)).toEqual([TTY_LINES_PER_PAGE, 5]);
  });
});

// ── filename / header stamps ─────────────────────────────────────────────────

describe('ttyFileName / ttyUtcStamp / hardcopyHeader', () => {
  it('filename is orbitdeck-tty-<ISO basic>.pdf', () => {
    expect(ttyFileName(Date.UTC(2026, 8, 19, 12, 34, 56))).toBe(
      'orbitdeck-tty-20260919T123456Z.pdf',
    );
  });

  it('filename matches the strict ISO shape (no colons/dots leak in)', () => {
    expect(ttyFileName(Date.now())).toMatch(
      /^orbitdeck-tty-\d{8}T\d{6}Z\.pdf$/,
    );
  });

  it('millis are trimmed from the header stamp', () => {
    expect(ttyUtcStamp(1_770_000_896_123)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  });

  it('header carries the canonical phrase, UTC stamp and upper-cased console', () => {
    expect(hardcopyHeader(META)).toBe(
      'ORBITDECK TELETYPE HARDCOPY — 2026-09-19T12:34:56Z — CONSOLE FLIGHT',
    );
  });
});

// ── D-08: the stamp on the paper is wall clock, never misread MET ────────────

describe('hardcopyStampMs', () => {
  /** Mission epoch pinned by the twin: 2026-09-19T12:22:00Z. */
  const MISSION_START_MS = Date.UTC(2026, 8, 19, 12, 22, 0);
  /** MET of a hardcopy torn off 12 min 34 s into the flight. */
  const MET_S = 754;

  it('stamps mission start plus MET on both the header and the filename', () => {
    const tMs = hardcopyStampMs({ missionStartMs: MISSION_START_MS, metSeconds: MET_S });
    expect(tMs).toBe(MISSION_START_MS + MET_S * 1000);
    expect(ttyUtcStamp(tMs)).toBe('2026-09-19T12:34:34Z');
    expect(ttyFileName(tMs)).toBe('orbitdeck-tty-20260919T123434Z.pdf');
    expect(hardcopyHeader({ position: 'flight', tMs })).toContain('2026-09-19T12:34:34Z');
  });

  it('yields a plausible post-2000 date for every stamp path', () => {
    const floor = Date.UTC(2000, 0, 1);
    const fromEpoch = hardcopyStampMs({ missionStartMs: MISSION_START_MS, metSeconds: MET_S });
    const fromFrame = hardcopyStampMs({ frameTimestampMs: MISSION_START_MS + MET_S * 1000 });
    const fromNow = hardcopyStampMs({ metSeconds: MET_S });
    for (const tMs of [fromEpoch, fromFrame, fromNow]) {
      expect(Date.parse(ttyUtcStamp(tMs))).toBeGreaterThan(floor);
    }
  });

  it('refuses to print MET-as-epoch: an implausible stamp falls back to now', () => {
    // 754000 ms is MET seconds × 1000 with no epoch — the pre-fix value.
    expect(ttyUtcStamp(MET_S * 1000, MISSION_START_MS)).toBe('2026-09-19T12:22:00Z');
    expect(ttyUtcStamp(0, MISSION_START_MS)).toBe('2026-09-19T12:22:00Z');
    expect(ttyFileName(Number.NaN, MISSION_START_MS)).toBe('orbitdeck-tty-20260919T122200Z.pdf');
  });

  it('degrades to the frame wall clock, then the print instant, without a mission epoch', () => {
    const frameMs = Date.UTC(2026, 8, 19, 13, 0, 0);
    const nowMs = Date.UTC(2026, 8, 19, 14, 0, 0);
    expect(hardcopyStampMs({ frameTimestampMs: frameMs, metSeconds: MET_S }, nowMs)).toBe(frameMs);
    expect(hardcopyStampMs({ metSeconds: MET_S }, nowMs)).toBe(nowMs);
    // A pre-2000 "epoch" IS misread MET, so it must not be trusted as mission start.
    expect(hardcopyStampMs({ missionStartMs: 0, frameTimestampMs: frameMs }, nowMs)).toBe(frameMs);
  });

  it('treats a missing or non-finite MET as the mission epoch itself', () => {
    expect(hardcopyStampMs({ missionStartMs: MISSION_START_MS }, 0)).toBe(MISSION_START_MS);
    expect(
      hardcopyStampMs({ missionStartMs: MISSION_START_MS, metSeconds: Number.NaN }, 0),
    ).toBe(MISSION_START_MS);
  });
});

// ── page paint against a fake doc (no jsPDF) ─────────────────────────────────

describe('renderHardcopy', () => {
  it('empty roll still paints one header-only page (honest blank paper)', () => {
    const doc = fakeDoc();
    expect(renderHardcopy(doc, [], META)).toBe(1);
    expect(doc.pages).toBe(1);
    const header = doc.texts.find((t) => t.text.startsWith('ORBITDECK TELETYPE'));
    expect(header?.text).toContain('CONSOLE FLIGHT');
    expect(doc.texts.filter((t) => /^PAGE \d+ OF \d+$/.test(t.text))).toHaveLength(1);
  });

  it('90 body lines fit on one page with no addPage', () => {
    const doc = fakeDoc();
    const lines = Array.from({ length: 90 }, (_, i) => `L${i}`);
    expect(renderHardcopy(doc, lines, META)).toBe(1);
    expect(doc.pages).toBe(1);
    expect(doc.texts.filter((t) => /^L\d+$/.test(t.text))).toHaveLength(90);
  });

  it('91 lines paginate to 2 pages; the overflow row starts page 2', () => {
    const doc = fakeDoc();
    const lines = Array.from({ length: 91 }, (_, i) => `L${i}`);
    expect(renderHardcopy(doc, lines, META)).toBe(2);
    expect(doc.pages).toBe(2);
    const body = doc.texts.filter((t) => /^L\d+$/.test(t.text));
    expect(body[90].text).toBe('L90');
  });

  it('a 192-char line occupies two rows of the same page', () => {
    const doc = fakeDoc();
    expect(renderHardcopy(doc, ['z'.repeat(192)], META)).toBe(1);
    const zRows = doc.texts.filter((t) => /^z+$/.test(t.text));
    expect(zRows).toHaveLength(2);
    expect(zRows[0].text).toHaveLength(96);
    expect(zRows[1].text).toHaveLength(96);
    expect(zRows[1].y).toBeGreaterThan(zRows[0].y);
  });

  it('footer counts pages on every page (PAGE n OF m)', () => {
    const doc = fakeDoc();
    const lines = Array.from({ length: 181 }, (_, i) => `L${i}`);
    expect(renderHardcopy(doc, lines, META)).toBe(3);
    const footers = doc.texts.filter((t) => /^PAGE \d+ OF \d+$/.test(t.text)).map((t) => t.text);
    expect(footers).toEqual(['PAGE 1 OF 3', 'PAGE 2 OF 3', 'PAGE 3 OF 3']);
  });

  it('header + rule are painted on every page', () => {
    const doc = fakeDoc();
    const lines = Array.from({ length: TTY_LINES_PER_PAGE * 2 + 3 }, (_, i) => `L${i}`);
    const pages = renderHardcopy(doc, lines, META);
    expect(pages).toBe(3);
    expect(doc.texts.filter((t) => t.text.startsWith('ORBITDECK TELETYPE'))).toHaveLength(3);
    expect(doc.linesDrawn).toBe(3); // one rule per page
  });
});
