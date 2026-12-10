/**
 * SubsystemStrip — the wall's subsystem-health tile, in isolation.
 *
 * The VideoWall suite mounts this strip inside the wall; this suite pins the
 * two things the senior review filed against the surface itself:
 *   1. LEGIBILITY (W2): the grade word (the one token a viewer reads at wall
 *      distance) and the row label must be large enough to read, not the 8px /
 *      10px the wall shipped. Pinned by class, because the defect was a type
 *      size nobody could see on a projector.
 *   2. HONESTY (W7): partial darkness — some channels reporting, some dark, none
 *      critical — must NOT roll up to NOMINAL. It grades PARTIAL, a distinct
 *      state, while all-dark stays NO DATA and all-reporting-in-limits stays
 *      NOMINAL.
 *
 * The twin slice and the channel catalog are stubbed so the grader can be fed
 * exact channel values (the shipped extractors would need a full SatelliteState
 * and would couple this suite to the extractor contract).
 *
 * House style: plain DOM assertions only, NO jest-dom matchers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { SubsystemStrip } from './SubsystemStrip';
import { SUBSYSTEMS } from '../../data/subsystems';

/* ── fixtures ──────────────────────────────────────────────────────────── */

const h = vi.hoisted(() => ({
  /** Channel id → the value the stubbed extractor returns. An id absent here
   *  behaves as a dark channel (extractor returns null). */
  values: {} as Record<string, number | null>,
  /** Channel ids that are "telemetered" (i.e. have an extractor). Every other
   *  id in the subsystem list is dark. */
  telemetered: [] as string[],
  /** What `getPanelExtractor` resolves to. Default (per test, in beforeEach)
   *  mirrors the stubbed catalog; the R-TR-2 suite overrides it with the REAL
   *  recording seam so the wall's grading path is exercised end to end. */
  panelExtractor: ((_id: string) => undefined) as (
    id: string,
  ) => ((s: unknown) => number | null) | undefined,
}));

vi.mock('../../state/twinStoreHooks', () => ({
  // The strip selects `s.state` and never reads a field off it directly; the
  // extractors (stubbed below) do the reading. A constant empty frame is enough.
  useTwinSlice: (sel: (s: unknown) => unknown) => sel({ state: {} }),
}));

vi.mock('../../data/channelResolver', () => ({
  isChannelTelemetered: (id: string) => h.telemetered.includes(id),
  // getChannel drives unit + title; the strip tolerates an unknown def (falls
  // back to the witness id / empty unit), so undefined is a valid answer here.
  getChannel: () => undefined,
  // R-TR-2: the strip must resolve values through the SAME seam the strips use.
  getPanelExtractor: (id: string) => h.panelExtractor(id),
}));

vi.mock('../../data/channelCatalog', () => ({
  CHANNEL_EXTRACTORS: new Proxy({} as Record<string, (s: unknown) => number | null>, {
    get: (_t, id: string) => (h.telemetered.includes(id) ? () => h.values[id] ?? null : undefined),
  }),
}));

beforeEach(() => {
  h.values = {};
  h.telemetered = [];
  // Default seam = the stubbed catalog (the pre-recording behaviour every
  // existing case pins). The R-TR-2 cases replace this with the recording.
  h.panelExtractor = (id) =>
    h.telemetered.includes(id) ? () => h.values[id] ?? null : undefined;
});

afterEach(cleanup);

/* ── helpers ───────────────────────────────────────────────────────────── */

/** Make EVERY channel of every subsystem report a nominal reading. */
function makeAllNominal(): void {
  for (const sub of SUBSYSTEMS) {
    for (const id of sub.channels) {
      h.telemetered.push(id);
      h.values[id] = 0; // no limits published under the stub -> gradeChannel: nominal
    }
  }
}

/** The grade word rendered on one subsystem row (the row's LAST child span). */
function gradeWordOf(id: string): string {
  const row = document.querySelector(`[data-subsystem="${id}"]`) as HTMLElement;
  return (row.lastElementChild as HTMLElement).textContent ?? '';
}

describe('SubsystemStrip — legibility (W2)', () => {
  it('renders the grade word at >= 12px and row labels at >= 13px', () => {
    makeAllNominal();
    render(<SubsystemStrip />);

    const row = document.querySelector('[data-subsystem="eps"]') as HTMLElement;
    const word = row.lastElementChild as HTMLElement;
    // The 8px grade word was the headline defect: unreadable at wall distance.
    expect(word.className).toContain('text-[12px]');
    expect(word.className).not.toContain('text-[8px]');

    // The row title uses 13px and is followed by its witness channel.
    const label = row.querySelector('.truncate') as HTMLElement;
    expect(label.className).toContain('text-[13px]');
    expect(label.className).not.toContain('text-[10px]');
    // This fixture omits catalogue definitions, so the witness falls back to the real channel id.
    expect(label.nextElementSibling?.textContent).toBe(SUBSYSTEMS.find((s) => s.id === 'eps')?.witnessChannel);

    // The status dot is still present — legibility must not drop the affordance.
    expect(row.querySelector('.rounded-full')).not.toBeNull();
  });
});

describe('SubsystemStrip — honest roll-up (W7)', () => {
  it('grades a fully dark subsystem NO DATA', () => {
    // Nothing telemetered: every channel dark.
    render(<SubsystemStrip />);
    expect(gradeWordOf('eps')).toBe('NO DATA');
    expect(gradeWordOf('eps')).not.toBe('NOMINAL');
  });

  it('grades a fully reporting, in-limits subsystem NOMINAL', () => {
    makeAllNominal();
    render(<SubsystemStrip />);
    expect(gradeWordOf('eps')).toBe('NOMINAL');
  });

  it('grades PARTIAL (not NOMINAL) when some channels are dark and none are failing', () => {
    // EPS owns six channels. Let three report nominal and leave three dark.
    // The old worstGrade returned 'nominal' here — a green tile over half a
    // dark subsystem, the exact "absent reading is a pass" claim the file
    // forbids. W7 makes that middle state visible as PARTIAL.
    const eps = SUBSYSTEMS.find((s) => s.id === 'eps')!;
    for (const id of eps.channels.slice(0, 3)) {
      h.telemetered.push(id);
      h.values[id] = 0;
    }
    render(<SubsystemStrip />);
    expect(gradeWordOf('eps')).toBe('PARTIAL');
    expect(gradeWordOf('eps')).not.toBe('NOMINAL');
    // The row carries the partial state on its data-grade too.
    const row = document.querySelector('[data-subsystem="eps"]') as HTMLElement;
    expect(row.getAttribute('data-grade')).toBe('partial');
  });

  it('shows PARTIAL in the overall header when only a partial row exists', () => {
    const eps = SUBSYSTEMS.find((s) => s.id === 'eps')!;
    // Only EPS has any telemetered channel, and only half of it. Every other
    // subsystem is all-dark (NO DATA). The header is NOT a pass just because
    // EPS reports something.
    for (const id of eps.channels.slice(0, 3)) {
      h.telemetered.push(id);
      h.values[id] = 0;
    }
    render(<SubsystemStrip />);
    const overall = screen.getByTestId('subsystem-overall');
    expect(overall.textContent).toBe('PARTIAL');
  });
});
