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
 *   3. PROFILE ROSTER (G1 §3-T2): under an active profile the strip renders
 *      only `curated ∩ activeCatalog` subsystems — an empty intersection is
 *      omitted silently (absence = the spacecraft has no such subsystem, NOT
 *      no-data), and grading runs over the declared subset only. The
 *      mocked-resolver half of that claim lives at the bottom of this suite;
 *      the real-profile half (example-cubesat compiled + activated) lives in
 *      the recording suite, which runs the real resolver — see its header.
 *
 * The twin slice and the channel catalog are stubbed so the grader can be fed
 * exact channel values (the shipped extractors would need a full SatelliteState
 * and would couple this suite to the extractor contract).
 *
 * House style: plain DOM assertions only, NO jest-dom matchers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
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
  /**
   * PROFILE ROSTER FIXTURES (G1 §3-T2). `hasProfile` gates the strip's roster
   * intersection: false is the default build (curated roster, byte-identical);
   * true makes `getChannelCatalog` return `catalogIds`. Membership is
   * DECOUPLED from `telemetered` on purpose: a declared-but-dark channel is
   * IN the catalog (it keeps the subsystem on the roster and grades nodata,
   * hence PARTIAL under W7), while an undeclared channel is out of the
   * catalog entirely (its subsystem vanishes). Conflating the two would pin
   * the wrong rule — presence is roster, telemetry is grading.
   */
  hasProfile: false,
  catalogIds: [] as string[],
  /**
   * Non-null profile revision counter. The stubbed subscribe fires listeners
   * on `bumpProfileRevision()` so the strip's useSyncExternalStore re-reads
   * its snapshot — the same contract the real resolver exposes.
   */
  profileRevision: 0,
  profileListeners: new Set<() => void>(),
  bumpProfileRevision(): void {
    h.profileRevision += 1;
    for (const listener of [...h.profileListeners]) listener();
  },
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
  // PROFILE ROSTER (G1 §3-T2): the strip now asks the resolver whether a
  // profile is active and, if so, which ids its catalog declares. The stub
  // answers from the fixture (`hasProfile`/`catalogIds`); the defs are
  // minimal because the strip reads only `.id` off the catalog.
  getActiveProfile: () => (h.hasProfile ? ({ id: 'mock-profile' } as never) : null),
  getChannelCatalog: () => h.catalogIds.map((id) => ({ id })),
  // The strip subscribes via useSyncExternalStore: subscribe must register,
  // the snapshot must be a referentially stable number between bumps.
  subscribeProfileChanged: (onStoreChange: () => void) => {
    h.profileListeners.add(onStoreChange);
    return () => {
      h.profileListeners.delete(onStoreChange);
    };
  },
  getProfileRevision: () => h.profileRevision,
}));

vi.mock('../../data/channelCatalog', () => ({
  CHANNEL_EXTRACTORS: new Proxy({} as Record<string, (s: unknown) => number | null>, {
    get: (_t, id: string) => (h.telemetered.includes(id) ? () => h.values[id] ?? null : undefined),
  }),
}));

beforeEach(() => {
  h.values = {};
  h.telemetered = [];
  // PROFILE ROSTER FIXTURES: default to the bundled-catalog build (no active
  // profile) so every pre-G1 case below keeps pinning the byte-identical
  // default. The G1 describe flips `hasProfile` per test.
  h.hasProfile = false;
  h.catalogIds = [];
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
  // Fail loud when a caller combines this with a partial catalog: the
  // intersection below is what the strip grades, so `makeAllNominal` only
  // proves "everything nominal" within the roster it seeds. (The G1 cases
  // seed `telemetered` explicitly instead.)
  if (h.hasProfile) {
    h.catalogIds = [...new Set(SUBSYSTEMS.flatMap((s) => s.channels))];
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

describe('SubsystemStrip — profile roster (G1 §3-T2)', () => {
  /**
   * Activate a mocked profile whose catalog declares exactly `declared`
   * (in catalog order). Membership is decoupled from telemetry: ids in
   * `declared` but not in `h.telemetered` are present-but-dark and must
   * grade nodata (→ PARTIAL per W7); ids absent from `declared` are not on
   * this spacecraft at all — a subsystem with none declared vanishes, and a
   * surviving subsystem grades only the declared subset.
   */
  function activateProfile(declared: readonly string[]): void {
    h.hasProfile = true;
    h.catalogIds = [...declared];
  }

  /** Seed telemetered nominal readings for `ids` (present AND reporting). */
  function makeLive(ids: readonly string[]): void {
    for (const id of ids) {
      h.telemetered.push(id);
      h.values[id] = 0; // no limits under the stub -> gradeChannel: nominal
    }
  }

  /** data-subsystem ids of the rendered rows, in display order. */
  function renderedSubsystemIds(): string[] {
    return [...document.querySelectorAll('[data-subsystem]')].map(
      (el) => el.getAttribute('data-subsystem') ?? '',
    );
  }

  it('renders only the declared subsystems under a profile; the rest are omitted, not NO DATA', () => {
    // A 6-channel bus like example-cubesat: EPS declares only its cell-2
    // temperature, COMMS declares TX + SNR. ADCS/Thermal/Propulsion declare
    // nothing — under the old static roster they rendered NO DATA rows for
    // subsystems this spacecraft does not have.
    activateProfile(['eps-batt-t2', 'comms-tx', 'ttc-snr']);
    makeLive(['eps-batt-t2', 'comms-tx', 'ttc-snr']);
    render(<SubsystemStrip />);

    expect(renderedSubsystemIds()).toEqual(['eps', 'comms']);
    expect(document.querySelector('[data-subsystem="adcs"]')).toBeNull();
    expect(document.querySelector('[data-subsystem="thermal"]')).toBeNull();
    expect(document.querySelector('[data-subsystem="propulsion"]')).toBeNull();
    // The surviving rows grade over their DECLARED subset only: eps-batt-t2
    // is the sole declared EPS channel and it reports nominal, so EPS is
    // NOMINAL — not the PARTIAL the static roster produced by counting the
    // undeclared eps-bus-v as a dark channel.
    expect(gradeWordOf('eps')).toBe('NOMINAL');
    expect(gradeWordOf('comms')).toBe('NOMINAL');
    expect(screen.getByTestId('subsystem-overall').textContent).toBe('NOMINAL');
  });

  it('witness falls back to the first telemetered declared channel when the shipped witness is not in the catalog', () => {
    // EPS's shipped witness is eps-bus-v (subsystems.ts:46), which this
    // catalog does not declare. The row must witness on eps-batt-t2 — the
    // first telemetered owned ∩ catalog channel — and show ITS title/value,
    // not a "—" over a channel id this spacecraft never carried.
    activateProfile(['eps-batt-t2', 'comms-tx', 'ttc-snr']);
    makeLive(['eps-batt-t2', 'comms-tx', 'ttc-snr']);
    render(<SubsystemStrip />);

    const epsRow = document.querySelector('[data-subsystem="eps"]') as HTMLElement;
    const label = epsRow.querySelector('.truncate') as HTMLElement;
    // getChannel is stubbed undefined, so the title falls back to the
    // witness id the strip picked (SubsystemStrip.tsx: title ?? witness).
    expect(label.nextElementSibling?.textContent).toBe('eps-batt-t2');
  });

  it('a present-but-dark declared channel keeps the subsystem on the roster and grades PARTIAL', () => {
    // eps-batt-t2 is DECLARED (in the catalog) but deliberately dark — the
    // subsystems.ts:110 honesty rule: present-but-dark is NO DATA grading,
    // not absence. EPS declares two channels (t2 dark, batt-t live): the
    // roster keeps the row, and W7 rolls the mixed pair up to PARTIAL.
    activateProfile(['eps-batt-t2', 'eps-batt-t', 'comms-tx']);
    makeLive(['eps-batt-t']);
    render(<SubsystemStrip />);

    expect(renderedSubsystemIds()).toEqual(['eps', 'comms']);
    const epsRow = document.querySelector('[data-subsystem="eps"]') as HTMLElement;
    expect(epsRow.getAttribute('data-grade')).toBe('partial');
    expect(gradeWordOf('eps')).toBe('PARTIAL');
    // Witness fallback prefers the LIVE peer over the dark first-declared:
    // eps-batt-t2 (first in roster order) is declared-but-dark, so the
    // witness is eps-batt-t.
    const label = epsRow.querySelector('.truncate') as HTMLElement;
    expect(label.nextElementSibling?.textContent).toBe('eps-batt-t');
    // COMMS declares only comms-tx, which is dark (not seeded telemetered):
    // a declared-dark single-channel subsystem is all-dark → NO DATA, and
    // the row stays (presence is roster).
    expect(gradeWordOf('comms')).toBe('NO DATA');
  });

  it('re-rosters live when the profile swaps in after mount (paused wall)', () => {
    // Boot renders with the bundled catalog; the profile fetch settles later
    // (ProfileGate). The strip subscribes to the profile revision, so the
    // swap re-rosters WITHOUT relying on the 1 Hz tick — the paused case the
    // subscription exists for. RED pre-fix: the [state, rec, clock] memo
    // kept the curated rows and ADCS/Thermal kept their false NO DATA rows.
    render(<SubsystemStrip />);
    expect(renderedSubsystemIds()).toEqual(SUBSYSTEMS.map((s) => s.id));

    activateProfile(['eps-batt-t2', 'comms-tx', 'ttc-snr']);
    act(() => {
      h.bumpProfileRevision();
    });

    expect(renderedSubsystemIds()).toEqual(['eps', 'comms']);
  });
});
