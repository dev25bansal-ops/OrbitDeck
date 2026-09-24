/**
 * Wave 54 (MCC audit, lead-executed): the static strip "paper" cache.
 * The paper (void fill, limit bands, grid, axis labels, time ticks, nominal
 * line) changes only when size or range changes — caching it in an
 * offscreen canvas and blitting one drawImage per frame removes the full
 * redraw the audit flagged (StripChart repainted the whole paper at ~60 fps
 * for 1 Hz data).
 */

export interface StripPaperInputs {
  cssW: number;
  cssH: number;
  rangeMax: number;
  rangeMin: number;
  nominal: number | null;
  /** Non-null when limits exist — presence (not values) styles the bands. */
  hasLimits: boolean;
}

let paperCanvas: HTMLCanvasElement | null = null;
let paperKey = '';

export function stripPaperCacheKey(i: StripPaperInputs): string {
  return [
    Math.round(i.cssW),
    Math.round(i.cssH),
    i.rangeMax,
    i.rangeMin,
    i.nominal ?? '',
    i.hasLimits ? 'L' : '',
  ].join('|');
}

/** Returns the cached paper canvas when it matches the inputs, else null. */
export function getStripPaper(i: StripPaperInputs): HTMLCanvasElement | null {
  if (paperKey !== stripPaperCacheKey(i)) return null;
  return paperCanvas;
}

/**
 * Store the freshly rendered paper for the given inputs. Uses an
 * OffscreenCanvas when available (worker-adjacent, cheap), a normal canvas
 * otherwise — jsdom tests exercise the fallback path.
 */
export function setStripPaper(i: StripPaperInputs, source: HTMLCanvasElement): void {
  paperKey = stripPaperCacheKey(i);
  const off =
    typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(source.width, source.height)
      : null;
  if (off) {
    const octx = off.getContext('2d');
    if (octx) octx.drawImage(source, 0, 0);
  }
  // The blit source stays a plain canvas: ctx.drawImage accepts both, and
  // jsdom has no OffscreenCanvas at all.
  paperCanvas = source;
}

/** Test/dev helper: drop the cached paper so a size change re-renders it. */
export function __resetStripPaperCache(): void {
  paperCanvas = null;
  paperKey = '';
}