/**
 * Wave 54 (MCC audit, lead-executed): the static strip "paper" cache.
 * The paper (void fill, limit bands, grid, axis labels, time ticks, nominal
 * line) changes only when size or range changes — caching it in an
 * offscreen canvas and blitting one drawImage per frame removes the full
 * redraw the audit flagged (StripChart repainted the whole paper at ~60 fps
 * for 1 Hz data).
 */

export interface StripPaperInputs {
  /**
   * Owning painter ('StripChart' | 'OverlayStripChart'). The two panels share
   * this cache, and their papers can coincide on every other input (same size,
   * same 0..100 range, no limits/nominal) while having been painted by
   * different code — e.g. with different PAD_L gutters. The owner in the key
   * makes a cross-panel blit impossible by construction instead of relying on
   * the two PAD_L constants staying equal. Optional so existing literals
   * (tests) keep type-checking; both production call sites always set it.
   */
  owner?: string;
  /**
   * Left gutter (PAD_L) the paper was painted with. The grid/labels are offset
   * by it, so a paper painted at one gutter must never blit into a canvas
   * expecting another. Optional for the same reason as `owner`.
   */
  padL?: number;
  cssW: number;
  cssH: number;
  rangeMax: number;
  rangeMin: number;
  nominal: number | null;
  /** Non-null when limits exist — presence (not values) styles the bands. */
  hasLimits: boolean;
  /**
   * Sweep window the time-tick LABELS are drawn from (StripChart.tsx paints
   * them). Optional so existing literals keep type-checking.
   */
  windowS?: number;
  /** Limit VALUES the paper paints as caution/critical bands. */
  warnLow?: number;
  warnHigh?: number;
  redlineLow?: number;
  redlineHigh?: number;
}

/**
 * AUDIT HIGH-5: the cache used to be a SINGLE global slot, so any tile with
 * two or more channels (StackedStripPanel) thrashed it every frame — channel
 * A stored its paper, channel B evicted it before the next frame, and each
 * miss allocated a full-size canvas. The documented optimisation was worse
 * than no cache at all. It is now a small bounded map with one slot per live
 * channel's paper, recency-refreshed and oldest-evicted so a resizing panel
 * cannot grow it without bound.
 */
const PAPER_CACHE_SLOTS = 8;

/** key -> rendered paper canvas. A JS Map iterates in insertion order (LRU-ish). */
const paperSlots = new Map<string, HTMLCanvasElement>();

export function stripPaperCacheKey(i: StripPaperInputs): string {
  return [
    // Owner + gutter FIRST: a paper belongs to exactly one painter at exactly
    // one PAD_L. Everything below is painted pixels; these two decide WHOSE
    // pixels they are, so a cross-panel collision is impossible by construction
    // even if every painted input coincides.
    i.owner ?? '',
    i.padL ?? '',
    Math.round(i.cssW),
    Math.round(i.cssH),
    i.rangeMax,
    i.rangeMin,
    i.nominal ?? '',
    i.hasLimits ? 'L' : '',
    // W54-A1: the key used to carry only the PRESENCE of limits, not their
    // values, and omitted the sweep window entirely — yet the paper PAINTS both
    // (bands from the limit values, tick labels from the window). With
    // `StackedStripPanel.tsx` honouring a per-channel `windowS`, two channels in
    // one tile could collide and one would blit the other's canvas, printing
    // the wrong tick labels or the wrong caution/critical bands. Every input the
    // renderer paints must participate in the key.
    i.windowS ?? '',
    i.warnLow ?? '',
    i.warnHigh ?? '',
    i.redlineLow ?? '',
    i.redlineHigh ?? '',
  ].join('|');
}

/**
 * Returns the cached paper canvas when it matches the inputs, else null.
 * A hit refreshes the entry's recency so a live channel is never the next
 * eviction victim.
 */
export function getStripPaper(i: StripPaperInputs): HTMLCanvasElement | null {
  const key = stripPaperCacheKey(i);
  const hit = paperSlots.get(key);
  if (hit === undefined) return null;
  paperSlots.delete(key);
  paperSlots.set(key, hit);
  return hit;
}

/**
 * Store the freshly rendered paper for the given inputs. The canvas is stored
 * by reference and never mutated afterwards (StripChart only ever paints a
 * canvas it has just allocated), so sharing it with the caller's own slot is
 * safe. The previous version also allocated a second full-size
 * OffscreenCanvas and blitted into it on every miss and then DISCARDED the
 * result — a per-frame allocation that bought nothing.
 */
export function setStripPaper(i: StripPaperInputs, source: HTMLCanvasElement): void {
  const key = stripPaperCacheKey(i);
  paperSlots.delete(key);
  paperSlots.set(key, source);
  while (paperSlots.size > PAPER_CACHE_SLOTS) {
    const oldest = paperSlots.keys().next();
    if (oldest.done === true) break;
    paperSlots.delete(oldest.value);
  }
}

/** Test/dev helper: drop every cached paper so a size change re-renders it. */
export function __resetStripPaperCache(): void {
  paperSlots.clear();
}