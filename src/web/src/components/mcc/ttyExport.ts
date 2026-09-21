/**
 * W6D-PRINT (2026-09-19): ttyExport — TTY hardcopy PRINT (PDF) export.
 * Tears the current teletype roll off as a real PDF via jsPDF, laid out like
 * an MCC hardcopy printout: 8pt courier, a bold header line
 *   ORBITDECK TELETYPE HARDCOPY — <UTC> — CONSOLE <pos>
 * a rule, ~90 wrapped lines per page and a right-aligned PAGE n OF m footer.
 *
 * Design notes:
 * - All layout math lives in PURE exported helpers (`wrapLine`, `wrapAll`,
 *   `paginate`, `ttyFileName`, `hardcopyHeader`, `renderHardcopy`) so the
 *   test suite never instantiates jsPDF — `renderHardcopy` takes a minimal
 *   `TtyPdfDoc` interface and the tests inject a fake recording doc.
 * - `buildPdf` is the only impure entry point: it lazy-imports 'jspdf'
 *   INSIDE the function (keeps jsPDF out of the teletype/main chunk) and
 *   triggers `doc.save()` with an ISO-stamped filename.
 * - Line width: A4 portrait (595.28pt) minus 2×36pt margins = 523.28pt;
 *   courier advances 0.6em → 8pt × 0.6 = 4.8pt/char → 108 chars fit; we
 *   hard-wrap at 96 for the classic teletype right margin.
 * - D-08: the roll lines are keyed on MET, but the stamp on the paper is wall
 *   clock. `hardcopyStampMs` is the only place the two are bridged, and
 *   `ttyUtcStamp` rejects any pre-2000 value so a 1970 date can never be
 *   printed on a signed-off artifact.
 */

// ── layout constants (pt, A4 portrait) ───────────────────────────────────────

export const TTY_PAGE_W = 595.28;
export const TTY_PAGE_H = 841.89;
export const TTY_MARGIN = 36;
/** Hard-wrap column: teletype right margin at 8pt courier. */
export const TTY_COLS = 96;
/** Printed body lines per page (header + rule above, page footer below). */
export const TTY_LINES_PER_PAGE = 90;
export const TTY_FONT_SIZE = 8;
const LINE_H = 8.4;
const HEADER_Y = 44;
const RULE_Y = 50;
const BODY_Y = 62;
const FOOTER_Y = TTY_PAGE_H - 24;

// ── meta / doc contracts ─────────────────────────────────────────────────────

export interface TtyExportMeta {
  /** Console callsign printed on the header, e.g. 'FLIGHT'. */
  position: string;
  /** True wall-clock epoch ms of the newest printed frame — stamps header + filename. */
  tMs: number;
}

/** The newest printed frame, as far as the hardcopy stamp needs to know it. */
export interface HardcopyTimeSource {
  /** Twin's pinned mission epoch (ms); absent on mirror seats and authored history. */
  missionStartMs?: number;
  /** Frame's own wall-clock epoch ms (`SatelliteState.timestamp`). */
  frameTimestampMs?: number;
  /** Mission-elapsed seconds of that frame — a duration, never an epoch. */
  metSeconds?: number;
}

/** Minimal structural view of jsPDF that `renderHardcopy` needs (fake-injectable). */
export interface TtyPdfDoc {
  setFont(family: string, style?: string): void;
  setFontSize(size: number): void;
  text(content: string, x: number, y: number): void;
  line(x1: number, y1: number, x2: number, y2: number): void;
  addPage(): void;
}

// ── pure helpers ─────────────────────────────────────────────────────────────

const MS_PER_S = 1000;
/**
 * D-08: nothing earlier than this is a credible wall-clock stamp on a
 * signed-off hardcopy — a pre-2000 value means MET was misread as an epoch.
 */
const PLAUSIBLE_EPOCH_FLOOR_MS = Date.UTC(2000, 0, 1);

const finiteOr = (v: number | undefined, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;

const credibleEpochMs = (v: number | undefined): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= PLAUSIBLE_EPOCH_FLOOR_MS;

/**
 * MET → true wall-clock ms: `missionStartMs + metSeconds × 1000`, so the
 * hardcopy prints a real date instead of mission-elapsed time misread as a
 * Unix epoch (D-08). Degrades to the frame's own wall-clock time, then to the
 * print instant — a 1970 stamp must never reach a signed-off artifact.
 */
export function hardcopyStampMs(src: HardcopyTimeSource, nowMs: number = Date.now()): number {
  if (credibleEpochMs(src.missionStartMs)) {
    return src.missionStartMs + finiteOr(src.metSeconds, 0) * MS_PER_S;
  }
  return credibleEpochMs(src.frameTimestampMs) ? src.frameTimestampMs : nowMs;
}

/**
 * ISO-8601 UTC stamp with milliseconds trimmed: '2026-09-19T12:34:56Z'.
 * An implausible input (non-finite or pre-2000) is replaced by `nowMs`.
 */
export function ttyUtcStamp(tMs: number, nowMs: number = Date.now()): string {
  const ms = credibleEpochMs(tMs) ? tMs : nowMs;
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** Download name: 'orbitdeck-tty-20260919T123456Z.pdf' (ISO basic form). */
export function ttyFileName(tMs: number, nowMs: number = Date.now()): string {
  const iso = ttyUtcStamp(tMs, nowMs).replace(/[-:]/g, '');
  return `orbitdeck-tty-${iso}.pdf`;
}

/** One-line bold header for every page. */
export function hardcopyHeader(meta: TtyExportMeta): string {
  return `ORBITDECK TELETYPE HARDCOPY — ${ttyUtcStamp(meta.tMs)} — CONSOLE ${meta.position.toUpperCase()}`;
}

/**
 * Hard-wrap one roll line into chunks of at most `cols` chars (teletype
 * discipline: no mid-word soft breaks, the paper just runs out). An empty
 * line is preserved as one empty row so blank paper spacing survives.
 */
export function wrapLine(line: string, cols: number = TTY_COLS): string[] {
  const width = Math.max(1, Math.floor(cols));
  if (line.length <= width) return [line];
  const out: string[] = [];
  for (let i = 0; i < line.length; i += width) out.push(line.slice(i, i + width));
  return out;
}

/** Wrap every roll line and flatten into the printable row stream. */
export function wrapAll(lines: readonly string[], cols: number = TTY_COLS): string[] {
  return lines.flatMap((l) => wrapLine(l, cols));
}

/** Split the row stream into pages of at most `perPage` rows. */
export function paginate(rows: readonly string[], perPage: number = TTY_LINES_PER_PAGE): string[][] {
  const size = Math.max(1, Math.floor(perPage));
  const pages: string[][] = [];
  for (let i = 0; i < rows.length; i += size) pages.push(rows.slice(i, i + size));
  return pages;
}

// ── pure rendering (fake-doc testable) ───────────────────────────────────────

/**
 * Paint the whole hardcopy onto `doc` (header + rule + body + page footer on
 * every page). Returns the number of pages written. An empty roll still
 * produces one header-only page — honest blank paper, never a crash.
 */
export function renderHardcopy(
  doc: TtyPdfDoc,
  lines: readonly string[],
  meta: TtyExportMeta,
): number {
  const pages = paginate(wrapAll(lines));
  const count = Math.max(1, pages.length);
  const header = hardcopyHeader(meta);
  doc.setFontSize(TTY_FONT_SIZE);
  for (let p = 0; p < count; p++) {
    if (p > 0) doc.addPage();
    // Header + rule.
    doc.setFont('courier', 'bold');
    doc.text(header, TTY_MARGIN, HEADER_Y);
    doc.line(TTY_MARGIN, RULE_Y, TTY_PAGE_W - TTY_MARGIN, RULE_Y);
    // Body rows.
    doc.setFont('courier', 'normal');
    const rows = pages[p] ?? [];
    for (let r = 0; r < rows.length; r++) {
      doc.text(rows[r], TTY_MARGIN, BODY_Y + r * LINE_H);
    }
    // Right-aligned page number footer.
    doc.setFont('courier', 'bold');
    const tag = `PAGE ${p + 1} OF ${count}`;
    const tagW = tag.length * TTY_FONT_SIZE * 0.6; // courier advance = 0.6em
    doc.text(tag, TTY_PAGE_W - TTY_MARGIN - tagW, FOOTER_Y);
  }
  return count;
}

// ── impure entry point ───────────────────────────────────────────────────────

/**
 * Build the hardcopy PDF and trigger the browser download. jsPDF is imported
 * lazily HERE so it never enters the teletype window's chunk until PRINT is
 * actually pressed. Rejects (caller toasts) if the module or save fails.
 */
export async function buildPdf(
  lines: readonly string[],
  meta: TtyExportMeta,
): Promise<void> {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  renderHardcopy(doc as unknown as TtyPdfDoc, lines, meta);
  doc.save(ttyFileName(meta.tMs));
}
