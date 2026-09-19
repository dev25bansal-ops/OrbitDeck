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
import { holdCoordinator, type Milestone } from './launchSequence';
import { LaunchSequencer } from './LaunchSequencer';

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
