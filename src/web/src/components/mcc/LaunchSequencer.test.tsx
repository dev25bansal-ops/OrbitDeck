/**
 * A05 (2026-09-19): LaunchSequencer component suite (MINOR-4). @testing-library/
 * react 16.3.2 is installed and the vitest environment is jsdom, so REAL
 * render tests are used (no pure-logic substitution was needed).
 *
 * A05 gate policy (team-lead): ZERO jest-dom matchers — plain DOM assertions
 * only (textContent / getAttribute / disabled), so this file type-checks
 * without pulling matcher augmentations into the tsc graph.
 *
 * Regression coverage:
 *  - BLOCKER-1: full + compact mounted on one clock — the crossing holds,
 *    RELEASE GO via the full panel, and the compact tile must NOT silently
 *    re-hold (actuation gated on !compact + released set lifted into the
 *    holdCoordinator singleton). Compact-only never actuates at all.
 *  - Two full instances share one released/ack truth (singleton).
 *  - MAJOR-2: AUTO HOLD off mid-hold discharges the freeze (resume + release).
 *  - MAJOR-3: a hold + phase-crossing landing on the same commit defers the
 *    handoff (missionClock pendingPhase) and resume() applies it — the
 *    handoff is never swallowed.
 *  - KEEP HOLD latch, RESET bookkeeping, phase crossings on a live clock,
 *    and the a11y pins (MINOR-7/8, NIT-11/12).
 *
 * The clock is a module singleton: every test arms it explicitly and
 * afterEach unmounts (cleanup) BEFORE resetting clock + coordinator so no
 * publish ever reaches an unmounted component.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { missionClock } from '../../state/missionClock';
import {
  pollSequencer,
  type PollConsole,
  type PollResponse,
  type PollState,
} from '../../state/pollSequencer';
import {
  DEFAULT_PSLV_SEQUENCE,
  computeSequenceView,
  holdCoordinator,
  type Milestone,
} from './launchSequence';
import { LaunchSequencer } from './LaunchSequencer';
import { correlateGoNoGoConflicts } from './launchGoNoGoCorrelation';
// K3-31: the SHIPPED poll roster (six CONSOLE_POSITIONS seats, GoNoGoPoll.tsx:31-35
// → pollSequencer.startPoll at GoNoGoPoll.tsx:123). Pinning the correlation to this
// instead of only the 2-entry fixture below is what catches owner↔console drift.
import { DEFAULT_POLL_CONSOLES } from './GoNoGoPoll';

const E = 1_700_000_000_000; // fixed fake wall clock for the whole suite

/** jsdom has no scrollIntoView — the board's auto-scroll effect calls it. */
beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(E);
  missionClock.reset();
  holdCoordinator.reset();
});

afterEach(() => {
  cleanup(); // unmount first: kills subscriptions before the resets below
  missionClock.reset();
  holdCoordinator.reset();
  vi.useRealTimers();
});

/** Drive the 1 Hz driver deterministically inside React's act(). */
const tick = (ms: number): void => {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
};

const armCountdown = (seconds: number): void => {
  act(() => {
    missionClock.startCountdown(seconds, Date.now() + seconds * 1000);
  });
};

const bannerCount = (): number => screen.queryAllByTestId('auto-hold-banner').length;

const isDisabled = (id: string): boolean =>
  (screen.getByTestId(id) as HTMLButtonElement).disabled;

/**
 * DEFAULT timeline math: LIFTOFF at 0, the single HOLD_POINT at T-60.
 * Arming a 61 s count and ticking 1 s puts the signed console time exactly
 * on the crossing (tSec = -60 → countdownController demands the hold).
 */
const crossIntoHold = (): void => {
  armCountdown(61);
  tick(1_000);
};

describe('BLOCKER-1 regression: full + compact on one clock', () => {
  it('RELEASE GO through the full panel survives the compact tile (no silent re-hold)', () => {
    render(
      <>
        <LaunchSequencer />
        <LaunchSequencer compact />
      </>,
    );
    crossIntoHold();
    // The crossing froze the clock and raised the banner.
    expect(missionClock.getSnapshot().phase).toBe('HELD');
    expect(bannerCount()).toBe(1);

    fireEvent.click(screen.getByTestId('release-go-btn'));
    expect(missionClock.getSnapshot().phase).toBe('COUNTDOWN');
    expect(holdCoordinator.isReleased('hold-s1-pressure')).toBe(true);

    // Several driver ticks with the compact instance still mounted: its
    // (gated) hold effect and the SHARED released set must keep the mission
    // running — pre-fix the compact copy re-held it right here.
    tick(3_000);
    expect(missionClock.getSnapshot().phase).toBe('COUNTDOWN');
    expect(bannerCount()).toBe(0);
  });

  it('a compact-only wall never actuates the clock (display tile)', () => {
    render(<LaunchSequencer compact />);
    crossIntoHold();
    tick(2_000);
    expect(missionClock.getSnapshot().phase).toBe('COUNTDOWN'); // never HELD
    expect(screen.queryByTestId('begin-countdown-btn')).toBeNull();
  });

  it('two full instances share one released set (singleton bookkeeping)', () => {
    render(
      <>
        <LaunchSequencer />
        <LaunchSequencer />
      </>,
    );
    crossIntoHold();
    expect(bannerCount()).toBe(2);
    fireEvent.click(screen.getAllByTestId('release-go-btn')[0]!);
    // The release is visible to BOTH instances: both banners are gone and
    // the clock stays resumed.
    expect(bannerCount()).toBe(0);
    tick(2_000);
    expect(missionClock.getSnapshot().phase).toBe('COUNTDOWN');
  });
});

describe('MAJOR-2: AUTO HOLD off mid-hold discharges the freeze', () => {
  it('turning the toggle off while HELD resumes and releases the target', () => {
    render(<LaunchSequencer />);
    crossIntoHold();
    expect(missionClock.getSnapshot().phase).toBe('HELD');

    fireEvent.click(screen.getByTestId('auto-hold-toggle'));
    expect(missionClock.getSnapshot().phase).toBe('COUNTDOWN'); // not stranded
    expect(holdCoordinator.isReleased('hold-s1-pressure')).toBe(true);
    expect(bannerCount()).toBe(0);
    tick(3_000);
    expect(missionClock.getSnapshot().phase).toBe('COUNTDOWN'); // stays running
  });

  it('toggling while NOT held is a plain preference flip (no clock action)', () => {
    render(<LaunchSequencer />);
    armCountdown(61); // T-61, before the crossing
    fireEvent.click(screen.getByTestId('auto-hold-toggle'));
    tick(1_000); // crossing with auto-hold OFF → no freeze
    expect(missionClock.getSnapshot().phase).toBe('COUNTDOWN');
    expect(bannerCount()).toBe(0);
  });
});

describe('MAJOR-3: hold + crossing on the same commit', () => {
  const RACE_SEQ: Milestone[] = [
    { id: 'hold-late', tOffsetS: 10, label: 'RACE HOLD', owner: 'FLIGHT', kind: 'HOLD_POINT' },
    { id: 'power-positive', tOffsetS: 10, label: 'POWER POSITIVE', owner: 'POWER', kind: 'EVENT' },
  ];

  it('the handoff defers through the hold and lands on resume (never lost)', () => {
    render(<LaunchSequencer sequence={RACE_SEQ} />);
    act(() => {
      missionClock.startMission(E);
      missionClock.markLiftoff(E); // MET 0, ASCENT
    });
    tick(10_000); // MET 10 → hold + crossing fire in the same commit
    let s = missionClock.getSnapshot();
    expect(s.phase).toBe('HELD'); // hold wins the commit
    expect(s.pendingPhase).toBe('NOMINAL_OPS'); // crossing parked, not clobbered

    fireEvent.click(screen.getByTestId('release-go-btn')); // RELEASE GO
    s = missionClock.getSnapshot();
    expect(s.phase).toBe('NOMINAL_OPS'); // resume applied the parked handoff
    expect(s.pendingPhase).toBeNull();
    tick(2_000);
    expect(missionClock.getSnapshot().phase).toBe('NOMINAL_OPS'); // stable
  });

  it('plain flight crossings apply immediately (no hold in the way)', () => {
    render(<LaunchSequencer />);
    act(() => {
      vi.setSystemTime(E + 1_805_000);
      missionClock.startMission(E);
      missionClock.markLiftoff(E); // MET 1805 → past power-positive
    });
    expect(missionClock.getSnapshot().phase).toBe('NOMINAL_OPS');
    expect(screen.getByTestId('phase-chip').textContent).toContain('NOMINAL OPS');

    act(() => {
      vi.setSystemTime(E + 3_601_000);
    });
    tick(1_000); // MET 3602 → past telem-nominal
    expect(missionClock.getSnapshot().phase).toBe('LEOP');
    expect(screen.getByTestId('phase-chip').textContent).toContain('LEOP');
  });

  it('compact never actuates crossings either', () => {
    render(<LaunchSequencer compact />);
    act(() => {
      missionClock.startMission(E);
      missionClock.markLiftoff(E); // MET 0
    });
    tick(1_801_000); // 1801 driver ticks sail past power-positive
    expect(missionClock.getSnapshot().phase).toBe('ASCENT'); // untouched
  });
});

describe('banner controls + RESET bookkeeping', () => {
  it('KEEP HOLD latches the crew ack (shared) while the clock stays frozen', () => {
    render(
      <>
        <LaunchSequencer />
        <LaunchSequencer compact />
      </>,
    );
    crossIntoHold();
    fireEvent.click(screen.getByTestId('keep-hold-btn'));
    expect(screen.getByTestId('keep-hold-btn').textContent).toContain('HOLD LATCHED');
    expect(holdCoordinator.isAcked('hold-s1-pressure')).toBe(true);
    expect(missionClock.getSnapshot().phase).toBe('HELD'); // still frozen
  });

  it('RESET colds the clock and wipes the shared released/ack bookkeeping', () => {
    render(<LaunchSequencer />);
    crossIntoHold();
    fireEvent.click(screen.getByTestId('keep-hold-btn'));
    fireEvent.click(screen.getByTestId('release-go-btn'));
    fireEvent.click(screen.getByTestId('reset-btn'));
    expect(missionClock.getSnapshot().phase).toBe('PRELAUNCH');
    expect(holdCoordinator.isReleased('hold-s1-pressure')).toBe(false);
    expect(holdCoordinator.isAcked('hold-s1-pressure')).toBe(false);
    expect(screen.getByTestId('hero-clock').textContent).toContain('T- --:--');
    expect(isDisabled('begin-countdown-btn')).toBe(false);
  });

  it('BEGIN COUNTDOWN arms the terminal count and clears stale releases', () => {
    render(<LaunchSequencer />);
    crossIntoHold();
    fireEvent.click(screen.getByTestId('release-go-btn'));
    fireEvent.click(screen.getByTestId('reset-btn'));
    expect(holdCoordinator.isReleased('hold-s1-pressure')).toBe(false);
    fireEvent.click(screen.getByTestId('begin-countdown-btn'));
    expect(missionClock.getSnapshot().phase).toBe('COUNTDOWN');
    expect(isDisabled('begin-countdown-btn')).toBe(true);
  });
});

describe('a11y pins (MINOR-7/8, NIT-11/12)', () => {
  it('board is a keyboard-reachable labelled region', () => {
    render(<LaunchSequencer />);
    const region = screen.getByRole('region', { name: 'Launch sequence milestones' });
    expect(region.getAttribute('tabindex')).toBe('0');
  });

  it('every row carries an sr-only status sentence', () => {
    render(<LaunchSequencer />);
    // Cold clock: everything PENDING.
    expect(screen.getByTestId('milestone-status-seq-start').textContent).toContain(
      'Status: pending.',
    );
    armCountdown(61);
    tick(1_000); // hold crossing: seq-start is DONE by then
    expect(screen.getByTestId('milestone-status-seq-start').textContent).toContain(
      'Status: complete.',
    );
  });

  it('hero clock is aria-live=off; AUTO HOLD exposes aria-pressed', () => {
    render(<LaunchSequencer />);
    expect(screen.getByTestId('hero-clock').getAttribute('aria-live')).toBe('off');
    const toggle = screen.getByTestId('auto-hold-toggle');
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
  });
});

// ── W54-M6: GO/NO-GO poll correlation (audit 2.4 enhancement) ───────────────

const POLL_ROSTER: PollConsole[] = [
  { id: 'flight', callsign: 'FLIGHT', role: 'Flight Director' },
  { id: 'ttc', callsign: 'TTC', role: 'Tracking, Telemetry & Command' },
];

/** A POLLING state with the given NO-GO console ids (structural, pure). */
const pollingWithNogo = (
  ...ids: string[]
): Pick<PollState, 'phase' | 'consoles' | 'responses'> => {
  const responses: Record<string, PollResponse> = {};
  for (const c of POLL_ROSTER) responses[c.id] = ids.includes(c.id) ? 'NOGO' : 'GO';
  return { phase: 'POLLING', consoles: POLL_ROSTER, responses };
};

type PollSlice = Pick<PollState, 'phase' | 'consoles' | 'responses'>;

describe('correlateGoNoGoConflicts (W54-M6 pure derivation)', () => {
  const rows = () => computeSequenceView(DEFAULT_PSLV_SEQUENCE, Number.NEGATIVE_INFINITY).rows;

  it('returns [] when the poll is not POLLING', () => {
    const idle: PollSlice = { phase: 'IDLE', consoles: POLL_ROSTER, responses: {} };
    expect(correlateGoNoGoConflicts(rows(), idle)).toEqual([]);
    const complete: PollSlice = {
      phase: 'COMPLETE',
      consoles: POLL_ROSTER,
      responses: { flight: 'GO' },
    };
    expect(correlateGoNoGoConflicts(rows(), complete)).toEqual([]);
    const aborted: PollSlice = {
      phase: 'ABORTED',
      consoles: POLL_ROSTER,
      responses: { flight: 'NOGO' },
    };
    expect(correlateGoNoGoConflicts(rows(), aborted)).toEqual([]);
  });

  it('returns [] when POLLING with no NO-GO answers', () => {
    expect(correlateGoNoGoConflicts(rows(), pollingWithNogo())).toEqual([]);
  });

  it('flags rows whose owner matches the NO-GO console id (case-insensitive)', () => {
    // owner 'FLIGHT' vs console id 'flight' → conflict on EVERY FLIGHT-owned
    // step; position names the console.
    const out = correlateGoNoGoConflicts(rows(), pollingWithNogo('flight'));
    expect(out).toEqual([
      { milestoneId: 'seq-start', position: 'FLIGHT (Flight Director)' },
      { milestoneId: 'liftoff', position: 'FLIGHT (Flight Director)' },
      { milestoneId: 'sc-sep', position: 'FLIGHT (Flight Director)' },
    ]);
  });

  it('flags rows whose owner matches the NO-GO callsign (alternate key)', () => {
    // console id 'ttc' with callsign 'TTC' vs owner 'TTC' → conflict.
    const out = correlateGoNoGoConflicts(rows(), pollingWithNogo('ttc'));
    expect(out).toEqual([
      { milestoneId: 'ttc-acq', position: 'TTC (Tracking, Telemetry & Command)' },
    ]);
  });

  it('excludes DONE rows (the cue is about steps still ahead)', () => {
    const done = computeSequenceView(DEFAULT_PSLV_SEQUENCE, 1e9).rows; // everything DONE
    expect(correlateGoNoGoConflicts(done, pollingWithNogo('flight', 'ttc'))).toEqual([]);
  });

  it('flags every matching row when several consoles are NO-GO', () => {
    const out = correlateGoNoGoConflicts(rows(), pollingWithNogo('flight', 'ttc'));
    expect(out.map((c) => c.milestoneId)).toEqual([
      'seq-start',
      'liftoff',
      'sc-sep',
      'ttc-acq',
    ]);
  });

  it('clears when the NO-GO answer is overridden back to GO', () => {
    const cleared: PollSlice = {
      phase: 'POLLING',
      consoles: POLL_ROSTER,
      responses: { flight: 'GO', ttc: 'NOGO' },
    };
    expect(correlateGoNoGoConflicts(rows(), cleared).map((c) => c.milestoneId)).toEqual([
      'ttc-acq',
    ]);
  });
});

describe('W54-M6 render wiring: amber cue on conflicted rows', () => {
  beforeEach(() => {
    act(() => {
      pollSequencer.resetPoll();
    });
  });

  afterEach(() => {
    act(() => {
      pollSequencer.resetPoll();
    });
  });

  it('a NO-GO console dots its owned step with a tooltip naming the position', () => {
    act(() => {
      pollSequencer.startPoll(POLL_ROSTER, 'LIFTOFF');
      pollSequencer.respond('ttc', 'NOGO');
    });
    render(<LaunchSequencer />);

    const dot = screen.getByTestId('milestone-conflict-ttc-acq');
    expect(dot.getAttribute('title')).toBe(
      'GO/NO-GO conflict — TTC (Tracking, Telemetry & Command) is NO-GO',
    );
    // sr-only sentence for assistive tech names the same conflict.
    expect(screen.getByTestId('milestone-conflict-sr-ttc-acq').textContent).toContain(
      'TTC (Tracking, Telemetry & Command) is NO-GO',
    );
    // The FLIGHT-owned step is not NO-GO → no dot.
    expect(screen.queryByTestId('milestone-conflict-seq-start')).toBeNull();
  });

  it('clearing the NO-GO to GO removes the cue', () => {
    act(() => {
      pollSequencer.startPoll(POLL_ROSTER, 'LIFTOFF');
      pollSequencer.respond('ttc', 'NOGO');
    });
    render(<LaunchSequencer />);
    expect(screen.getByTestId('milestone-conflict-ttc-acq')).toBeTruthy();

    act(() => {
      pollSequencer.respond('ttc', 'GO');
    });
    expect(screen.queryByTestId('milestone-conflict-ttc-acq')).toBeNull();
  });

  it('no cues while the poll is idle', () => {
    render(<LaunchSequencer />);
    expect(screen.queryByTestId('milestone-conflict-seq-start')).toBeNull();
    expect(screen.queryByTestId('milestone-conflict-ttc-acq')).toBeNull();
  });

  it('the compact tile shows the cue too (display path only)', () => {
    act(() => {
      pollSequencer.startPoll(POLL_ROSTER, 'LIFTOFF');
      pollSequencer.respond('flight', 'NOGO');
    });
    render(<LaunchSequencer compact />);
    // seq-start (FLIGHT) is in the next-3 list on the compact tile.
    expect(screen.getByTestId('milestone-conflict-seq-start')).toBeTruthy();
  });

  it('the poll is never actuated by the sequencer (read-only wiring)', () => {
    act(() => {
      pollSequencer.startPoll(POLL_ROSTER, 'LIFTOFF');
      pollSequencer.respond('ttc', 'NOGO');
    });
    render(<LaunchSequencer />);
    // Rendering + a clock tick must not change the poll store's phase/answers.
    tick(3_000);
    expect(pollSequencer.getSnapshot().phase).toBe('POLLING');
    expect(pollSequencer.getSnapshot().responses['ttc']).toBe('NOGO');
  });
});

// ── K3-31 (2026-10-02): the correlation pinned to the SHIPPED vocabularies ──
// Everything above uses a 2-entry fixture. These use DEFAULT_POLL_CONSOLES (the
// six CONSOLE_POSITIONS seats GoNoGoPoll actually hands startPoll) so the
// owner↔console overlap is a measured fact under test, not a comment.

/** Every production console answering NO-GO — the widest cueable surface. */
const productionAllNogo = (): PollSlice => {
  const responses: Record<string, PollResponse> = {};
  for (const c of DEFAULT_POLL_CONSOLES) responses[c.id] = 'NOGO';
  return { phase: 'POLLING', consoles: DEFAULT_POLL_CONSOLES, responses };
};

const sliceOf = (responses: Record<string, PollResponse>): PollSlice => ({
  phase: 'POLLING',
  consoles: DEFAULT_POLL_CONSOLES,
  responses,
});

describe('K3-31: correlateGoNoGoConflicts against the production rosters', () => {
  // Cold clock ⇒ every row PENDING, so no row is excluded as DONE and the
  // result IS the complete set of shipped steps the poll can ever cue.
  const coldRows = () =>
    computeSequenceView(DEFAULT_PSLV_SEQUENCE, Number.NEGATIVE_INFINITY).rows;

  it('cues exactly the 4 of 21 shipped rows whose owner holds a poll seat', () => {
    expect(coldRows()).toHaveLength(21);
    expect(correlateGoNoGoConflicts(coldRows(), productionAllNogo())).toEqual([
      { milestoneId: 'seq-start', position: 'FLIGHT (Flight Director)' },
      { milestoneId: 'liftoff', position: 'FLIGHT (Flight Director)' },
      { milestoneId: 'sc-sep', position: 'FLIGHT (Flight Director)' },
      { milestoneId: 'ttc-acq', position: 'TTC (Tracking, Telemetry & Command)' },
    ]);
  });

  it('a NO-GO from a seat that owns no step cues nothing (disjoint by design)', () => {
    // GNC owns nothing (guidance's step is stamped 'GUID', not 'GNC'), and EPS /
    // COMMS / SCIENCE own nothing at all: the six-console poll never canvasses
    // RANGE, STAGE1-4, GUID, POWER or LEOP, so there is no NO-GO answer to
    // correlate. RED if an owner→console lookup table is ever bolted on, and RED
    // if a milestone owner is renamed to a live callsign without this being
    // reviewed.
    expect(
      correlateGoNoGoConflicts(
        coldRows(),
        sliceOf({
          flight: 'GO',
          gnc: 'NOGO',
          eps: 'NOGO',
          ttc: 'GO',
          comms: 'NOGO',
          science: 'NOGO',
        }),
      ),
    ).toEqual([]);
  });
});

describe('K3-31: production roster through the live panel', () => {
  beforeEach(() => {
    act(() => {
      pollSequencer.resetPoll();
    });
  });

  afterEach(() => {
    act(() => {
      pollSequencer.resetPoll();
    });
  });

  it('a FLIGHT NO-GO dots the three FLIGHT-owned steps on the shipped board', () => {
    act(() => {
      pollSequencer.startPoll(DEFAULT_POLL_CONSOLES, 'LIFTOFF');
      pollSequencer.respond('flight', 'NOGO');
    });
    render(<LaunchSequencer />);
    for (const id of ['seq-start', 'liftoff', 'sc-sep']) {
      expect(screen.getByTestId(`milestone-conflict-${id}`).getAttribute('title')).toContain(
        'FLIGHT (Flight Director) is NO-GO',
      );
    }
    // POWER POSITIVE is stamped 'POWER' — no such seat, so no cue.
    expect(screen.queryByTestId('milestone-conflict-power-positive')).toBeNull();
  });

  it('an EPS NO-GO dots nothing (EPS owns no milestone)', () => {
    act(() => {
      pollSequencer.startPoll(DEFAULT_POLL_CONSOLES, 'LIFTOFF');
      pollSequencer.respond('eps', 'NOGO');
    });
    render(<LaunchSequencer />);
    expect(screen.queryAllByTestId(/^milestone-conflict-sr-/)).toHaveLength(0);
  });
});

// ── K3-32 (2026-10-02): once-PER-MOUNT, and what that guarantees ────────────

describe('K3-32: phase handoffs are once per mount and converge on remount', () => {
  /** Put the clock post-liftoff at MET = metMs/1000 (liftoff pinned at E). */
  const flyTo = (metMs: number): void => {
    act(() => {
      vi.setSystemTime(E + metMs);
      missionClock.startMission(E);
      missionClock.markLiftoff(E);
    });
  };

  it('a mid-mission remount re-applies both crossings and lands on LEOP', () => {
    const first = render(<LaunchSequencer />);
    flyTo(1_801_000); // MET 1801: past power-positive only
    expect(missionClock.getSnapshot().phase).toBe('NOMINAL_OPS');
    flyTo(3_601_000); // MET 3601: past telem-nominal too
    tick(1_000);
    expect(missionClock.getSnapshot().phase).toBe('LEOP'); // the continuous run

    // Reachable without a code change: MccWorkspace's wmMode ternary unmounts the
    // docked rail — the full, actuating panel included — on DOCKED → WINDOW MANAGER.
    first.unmount();
    render(<LaunchSequencer />);
    tick(1_000);
    // The fresh ref re-walks PHASE_CROSSINGS in declared order, which for
    // DEFAULT_PSLV_SEQUENCE is chronological, so the end state is the one the
    // continuous run had already reached. RED if the walk stops at the first
    // crossing (the remount would strand the clock in NOMINAL_OPS).
    expect(missionClock.getSnapshot().phase).toBe('LEOP');
    expect(screen.getByTestId('phase-chip').textContent).toContain('LEOP');
  });

  it('a remount before the later crossing does not jump ahead to LEOP', () => {
    render(<LaunchSequencer />);
    flyTo(1_801_000);
    expect(missionClock.getSnapshot().phase).toBe('NOMINAL_OPS');

    cleanup();
    render(<LaunchSequencer />);
    tick(1_000);
    // The re-applied set is filtered by the clock, not replayed wholesale:
    // telem-nominal (T+3600) is still ahead at MET 1802.
    expect(missionClock.getSnapshot().phase).toBe('NOMINAL_OPS');
    expect(screen.getByTestId('phase-chip').textContent).toContain('NOMINAL OPS');
  });
});
