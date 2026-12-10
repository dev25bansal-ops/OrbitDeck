/**
 * D35 (2026-09-21): GoNoGoPoll component-behaviour (render) suite.
 *
 * Scope: the poll CONSOLE as the user meets it — the lifecycle (IDLE →
 * POLLING → COMPLETE / ABORTED), every answer state on a chip (GO / NOGO /
 * STANDBY / PENDING), the aggregate indication, the human-override cycle, the
 * abort path, the round-complete annunciation contract, and the a11y surface
 * of an annunciation-adjacent control (live regions, aria-current, role=alert,
 * keyboard-operable rows). Plus the exported `DEFAULT_POLL_CONSOLES`
 * invariants (one entry per console position, unique lower-cased ids).
 *
 * Gate policy (fleet-wide, same as LaunchSequencer.test.tsx): ZERO jest-dom
 * matchers — plain DOM assertions only (textContent / getAttribute /
 * classList.contains / disabled), so this file stays out of the jest-dom
 * augmentation in the tsc graph.
 *
 * Determinism. `pollSequencer` is a module singleton, so every test resets it
 * through its OWN exported `resetPoll()` action (beforeEach + afterEach); that
 * also puts `roundId` back to 0, so the round a test opens by clicking BEGIN
 * POLL is always roundId 1 and replays the same seeded script. Fake timers
 * drive the panel's 200 ms driver: the store's deadlines are ABSOLUTE (anchored
 * at `startedAtMs`, taken from the faked Date.now), so a round's whole timeline
 * is fixed the instant BEGIN is clicked and nothing here depends on how fast
 * the machine is. afterEach restores real timers.
 *
 * The scripted answers below are pinned as literals (NOT re-derived from
 * `seededConsoleDraws`), so a change to the seed or the draw bands is an alarm
 * in this file. mulberry32(roundId ^ 0x5f3759df), one (delay, answer) pair per
 * console consumed in roster order → the first N slots of a round are identical
 * for any roster of length ≥ N, which is why the 2/3/6-console fixtures share
 * one table:
 *   roundId 1: FLIGHT GO 1458 · GNC GO 804 · EPS NOGO 1068 · TTC GO 839
 *              · COMMS GO 1001 · SCI STANDBY 1120
 *     cumulative 1458 / 2262 / 3330 / 4169 / 5170 / 6290 ms from round start
 *   roundId 2: an all-GO board, cumulative 1683 / 3335 / 4869 … ms
 * All clock moves are multiples of the driver tick, so every assertion lands on
 * the first tick that can observe a given deadline.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { pollSequencer, type PollConsole, type PollSnapshot } from '../../state/pollSequencer';
import { CONSOLE_POSITIONS } from './consolePositions';
import { DEFAULT_POLL_CONSOLES, GoNoGoPoll } from './GoNoGoPoll';

// ── fixed clock + the pinned seeded script ──────────────────────────────────

const EPOCH = 1_700_000_000_000; // fake wall clock for the whole suite
const TICK_MS = 200; // GoNoGoPoll's driver cadence (DRIVER_INTERVAL_MS)

/** Absolute deadline of each roundId-1 slot, ms after the round opened. */
const R1_FLIGHT_MS = 1458; // → GO
const R1_GNC_MS = 2262; // → GO
const R1_EPS_MS = 3330; // → NOGO (holds the round)
const R1_TTC_MS = 4169; // → GO
const R1_COMMS_MS = 5170; // → GO
const R1_SCI_MS = 6290; // → STANDBY (counts as responded)

/** Last slot of the all-GO roundId-2 script, ms after that round opened. */
const R2_ALL_ANSWERED_MS = 4869;

const ROSTER_3: PollConsole[] = [
  { id: 'flight', callsign: 'FLIGHT', role: 'Flight Director' },
  { id: 'gnc', callsign: 'GNC', role: 'Guidance, Navigation & Control' },
  { id: 'eps', callsign: 'EPS', role: 'Electrical Power System' },
];

const ROSTER_2: PollConsole[] = ROSTER_3.slice(0, 2);

const ROSTER_6: PollConsole[] = [
  ...ROSTER_3,
  { id: 'ttc', callsign: 'TTC', role: 'Tracking, Telemetry & Command' },
  { id: 'comms', callsign: 'COMMS', role: 'Communications' },
  { id: 'sci', callsign: 'SCI', role: 'Science Operations' },
];

const EMPTY_ROSTER: PollConsole[] = [];

// ── harness ─────────────────────────────────────────────────────────────────

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(EPOCH);
  pollSequencer.resetPoll(); // cold console: phase IDLE, roundId 0
});

afterEach(() => {
  cleanup(); // unmount first: no publish should reach a dead subscriber
  pollSequencer.resetPoll();
  vi.useRealTimers();
});

const snapshot = (): PollSnapshot => pollSequencer.getSnapshot();

/** onRoundComplete spy — the prop signature is stated once, here. */
const roundCompleteSpy = () => vi.fn((_ok: boolean): void => {});

const text = (testId: string): string => (screen.getByTestId(testId).textContent ?? '').trim();

const chip = (consoleId: string): HTMLElement => screen.getByTestId(`poll-chip-${consoleId}`);

const chipText = (consoleId: string): string => (chip(consoleId).textContent ?? '').trim();

const chipTexts = (consoleId: string): string[] =>
  screen.getAllByTestId(`poll-chip-${consoleId}`).map((el) => (el.textContent ?? '').trim());

const row = (consoleId: string): HTMLButtonElement =>
  screen.getByTestId(`poll-row-${consoleId}`) as HTMLButtonElement;

const rows = (): HTMLButtonElement[] =>
  screen.queryAllByTestId(/^poll-row-/).map((el) => el as HTMLButtonElement);

const rowsFor = (consoleId: string): HTMLButtonElement[] =>
  screen.queryAllByTestId(`poll-row-${consoleId}`).map((el) => el as HTMLButtonElement);

const markedRows = (): HTMLButtonElement[] =>
  rows().filter((r) => r.getAttribute('aria-current') === 'step');

const button = (testId: string): HTMLButtonElement =>
  screen.getByTestId(testId) as HTMLButtonElement;

const isDisabled = (testId: string): boolean => button(testId).disabled;

const headerText = (): string =>
  (screen.getByTestId('gonogo-poll').querySelector('h3')?.textContent ?? '').trim();

const phaseText = (): string => text('poll-phase');

const progressText = (): string => text('poll-progress');

const progressTexts = (): string[] =>
  screen.getAllByTestId('poll-progress').map((el) => (el.textContent ?? '').trim());

const bannerText = (): string | null => {
  const el = screen.queryByTestId('poll-nogo-banner');
  return el ? (el.textContent ?? '').trim() : null;
};

const tick = (ms: number): void => {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
};

/** Milliseconds of faked wall clock elapsed since the suite epoch. */
const elapsedMs = (): number => Date.now() - EPOCH;

/** Run the driver forward to an absolute ms-since-epoch mark (tick-aligned). */
const driveTo = (msSinceEpoch: number): void => {
  const remaining = msSinceEpoch - elapsedMs();
  const steps = Math.ceil(remaining / TICK_MS) * TICK_MS;
  if (steps > 0) tick(steps);
};

/** Land on the last tick before a deadline, then cross it with the next tick. */
const crossDeadline = (deadlineSinceEpoch: number): void => {
  const boundary = Math.floor(deadlineSinceEpoch / TICK_MS) * TICK_MS;
  driveTo(boundary);
  expect(elapsedMs()).toBeLessThan(deadlineSinceEpoch);
  tick(TICK_MS); // first tick that can observe the deadline
};

const beginPoll = (): void => {
  fireEvent.click(screen.getByTestId('poll-begin-btn'));
};

const stopPoll = (): void => {
  fireEvent.click(screen.getByTestId('poll-stop-btn'));
};

/** Open round 1 from the panel's own BEGIN button; returns the round's start
 *  offset (ms since the suite epoch) so later rounds can be timed from it. */
const openRound = (): number => {
  beginPoll();
  expect(snapshot().phase).toBe('POLLING');
  expect(snapshot().roundId).toBe(1);
  return elapsedMs();
};

/** Drive a round 1 poll to the scripted NOGO parked on slot 2 (EPS). */
const driveToScriptedNogo = (): void => {
  openRound();
  driveTo(R1_FLIGHT_MS + TICK_MS); // FLIGHT = GO
  driveTo(R1_GNC_MS + TICK_MS); // GNC = GO
  driveTo(R1_EPS_MS + TICK_MS); // EPS = NOGO → the round is held
  expect(chipText('eps')).toBe('NOGO');
};

// ── exported roster invariants ───────────────────────────────────────────────

describe('DEFAULT_POLL_CONSOLES (exported roster invariants)', () => {
  it('has exactly one entry per console position, in CONSOLE_POSITIONS order', () => {
    expect(DEFAULT_POLL_CONSOLES.length).toBe(CONSOLE_POSITIONS.length);
    DEFAULT_POLL_CONSOLES.forEach((c, i) => {
      const position = CONSOLE_POSITIONS[i];
      expect(c.id).toBe(position.id.toLowerCase());
      expect(c.callsign).toBe(position.callsign);
      expect(c.role).toBe(position.title);
    });
  });

  it('uses unique, lower-cased ids and a non-empty callsign/role on every entry', () => {
    const ids = DEFAULT_POLL_CONSOLES.map((c) => c.id);
    // VACUOUS-LOOP FIX: nothing before this line proved the array is non-empty,
    // so an emptied or truncated roster would delete every iteration below and
    // the case would pass having asserted nothing. This is the shape the repo
    // already uses in MccWorkspace.test.tsx (`expect(n).toBeGreaterThan(0)`
    // BEFORE the per-item scan) and in PassLutTable.test.tsx:475.
    expect(
      ids.length,
      'scan broken: DEFAULT_POLL_CONSOLES is empty, so the per-entry loop below would never run',
    ).toBeGreaterThan(0);
    expect(new Set(ids).size).toBe(ids.length); // one key per console in the store
    for (const c of DEFAULT_POLL_CONSOLES) {
      expect(c.id).toBe(c.id.toLowerCase());
      expect(c.id.length).toBeGreaterThan(0);
      expect(c.callsign.length).toBeGreaterThan(0);
      expect(c.role.length).toBeGreaterThan(0);
    }
  });

  it('keeps the placard callsign distinct from the console id (SCI ≠ SCIENCE)', () => {
    const science = DEFAULT_POLL_CONSOLES.find((c) => c.id === 'science');
    expect(science?.callsign).toBe('SCI');
    expect(science?.role).toBe('Science Operations');
  });
});

// ── rehearsal disclosure ─────────────────────────────────────────────────────

describe('rehearsal disclosure (the simulator is product behaviour, so it must say so)', () => {
  // The poll's answers are produced by a seeded PRNG simulator
  // (`pollSequencer.autoRespondNext` over `seededConsoleDraws`), not by crew.
  // That is intended — this is a rehearsal platform — but before this gate no
  // SIM/REHEARSAL literal appeared anywhere on the surface, so a screenshot or
  // AAR capture of per-console GO chips and an "ALL GO" banner read as a real
  // flight poll. Disclosure must be visible in EVERY phase: the roster is
  // mistaken for crew answers whether or not a round is open.
  it('marks the panel as REHEARSAL on every phase of the round', () => {
    render(<GoNoGoPoll consoles={ROSTER_3} label="LEOP" />);
    expect(screen.getByTestId('poll-rehearsal'), 'IDLE: the rehearsal marker is missing').toBeTruthy();

    openRound();
    expect(screen.getByTestId('poll-rehearsal'), 'POLLING: the rehearsal marker is missing').toBeTruthy();

    driveToScriptedNogo();
    stopPoll();
    expect(screen.getByTestId('poll-rehearsal'), 'ABORTED: the rehearsal marker is missing').toBeTruthy();
  });

  it('states the poll is SIMULATED in the panel header, not only in a tooltip', () => {
    render(<GoNoGoPoll consoles={ROSTER_3} label="LEOP" />);
    const header = screen.getByTestId('gonogo-poll').querySelector('header') as HTMLElement;
    expect(header).toBeTruthy();
    // Visible text in the header: a screenshot can carry it off the page even
    // when no title attribute can.
    expect(header.textContent).toMatch(/rehearsal/i);
    // The marker must carry a SIMULATED claim too (accessible name and title),
    // so the status-poll is unmistakably a rehearsal to AT and on hover.
    const marker = screen.getByTestId('poll-rehearsal');
    expect(marker.getAttribute('aria-label') ?? '').toMatch(/simulat/i);
    expect(marker.getAttribute('title') ?? '').toMatch(/simulat/i);
    // Compact: the header is a 375 px surface, so no sentence of prose here.
    expect((marker.textContent ?? '').trim().length).toBeLessThanOrEqual(24);
  });

  it('an all-GO roll is annunciated as SIMULATED, never as a bare ALL GO', () => {
    // The aggregate chip is the one string an AAR reads as the poll result.
    // A green ALL GO beside simulated answers is the defect class this test
    // exists for; the phase tag must qualify the claim.
    const onComplete = roundCompleteSpy();
    render(<GoNoGoPoll consoles={ROSTER_2} label="LIFTOFF" onRoundComplete={onComplete} />);
    openRound();
    driveTo(R1_GNC_MS + TICK_MS);
    expect(snapshot().phase).toBe('COMPLETE');
    expect(phaseText()).toBe('ALL GO · SIMULATED');
  });

  it('the non-all-GO aggregate also qualifies itself as SIMULATED', () => {
    const onComplete = roundCompleteSpy();
    render(<GoNoGoPoll consoles={ROSTER_3} label="LIFTOFF" onRoundComplete={onComplete} />);
    driveToScriptedNogo();
    fireEvent.click(row('eps')); // hold cleared to STANDBY → round complete
    expect(snapshot().phase).toBe('COMPLETE');
    expect(phaseText()).toBe('COMPLETE · SIMULATED');
  });
});

// ── not started ──────────────────────────────────────────────────────────────

describe('not started (IDLE)', () => {
  it('previews the prop roster with every chip PENDING behind a STANDBY tag', () => {
    render(<GoNoGoPoll consoles={ROSTER_3} label="SEQUENCE" />);
    expect(phaseText()).toBe('STANDBY');
    expect(rows().length).toBe(3);
    expect(chipText('flight')).toBe('PENDING');
    expect(chipText('gnc')).toBe('PENDING');
    expect(chipText('eps')).toBe('PENDING');
    expect(progressText()).toBe('0/3');
    expect(snapshot().phase).toBe('IDLE');
    expect(screen.queryByTestId('poll-nogo-banner')).toBeNull();
  });

  it('locks the vote surface: rows and STOP are inert, only BEGIN is armed', () => {
    render(<GoNoGoPoll consoles={ROSTER_3} />);
    for (const c of ROSTER_3) {
      expect(row(c.id).disabled).toBe(true);
      expect(row(c.id).getAttribute('aria-current')).toBe(null);
    }
    expect(isDisabled('poll-stop-btn')).toBe(true);
    expect(isDisabled('poll-begin-btn')).toBe(false);
    // Clicked through the disabled gate on purpose: the reducer is the guard.
    fireEvent.click(row('flight'));
    expect(snapshot().phase).toBe('IDLE');
    expect(chipText('flight')).toBe('PENDING');
  });

  it('shows the prop label in the header while no round exists', () => {
    render(<GoNoGoPoll consoles={ROSTER_3} label="LIFTOFF" />);
    expect(headerText()).toContain('Status Poll');
    expect(headerText()).toContain('LIFTOFF');
  });
});

// ── opening a round ──────────────────────────────────────────────────────────

describe('opening a round', () => {
  it('BEGIN POLL canvasses the prop roster: POLLING tag, fresh PENDING answers', () => {
    render(<GoNoGoPoll consoles={ROSTER_3} label="LEOP" />);
    beginPoll();
    const s = snapshot();
    expect(s.phase).toBe('POLLING');
    expect(s.roundId).toBe(1);
    expect(s.roundLabel).toBe('LEOP');
    expect(s.consoles.length).toBe(3);
    expect(phaseText()).toBe('POLLING');
    expect(progressText()).toBe('0/3');
    expect(chipText('flight')).toBe('PENDING');
    expect(isDisabled('poll-begin-btn')).toBe(true);
    expect(isDisabled('poll-stop-btn')).toBe(false);
  });

  it('ignores a second BEGIN while a round is in flight (one round at a time)', () => {
    render(<GoNoGoPoll consoles={ROSTER_3} />);
    openRound();
    driveTo(R1_FLIGHT_MS + TICK_MS); // one console already answered
    beginPoll(); // disabled — and the store must ignore it regardless
    const s = snapshot();
    expect(s.roundId).toBe(1);
    expect(s.responses.flight).toBe('GO');
    expect(s.responses.gnc).toBe('PENDING');
  });

  it('keeps showing the live round label even when the label prop changes', () => {
    const view = render(<GoNoGoPoll consoles={ROSTER_3} label="LIFTOFF" />);
    openRound();
    view.rerender(<GoNoGoPoll consoles={ROSTER_3} label="LEOP" />);
    expect(headerText()).toContain('LIFTOFF');
    expect(headerText()).not.toContain('LEOP');
    stopPoll();
    expect(headerText()).toContain('LIFTOFF'); // ABORTED still shows the round
  });

  it('arms every console row for voting while POLLING — no seat or role gating', () => {
    render(<GoNoGoPoll consoles={ROSTER_6} />);
    openRound();
    const enabled = rows().filter((r) => r.disabled === false);
    expect(enabled.length).toBe(6);
    for (const r of enabled) {
      expect(r.getAttribute('type')).toBe('button');
      expect(r.getAttribute('aria-disabled')).toBe(null);
    }
    // FLIGHT's own row is votable from this panel, exactly like the five seats
    // the local operator does not occupy: the component takes no identity,
    // seat or role input at all (see the D35 permission-gating ticket).
    expect(row('flight').disabled).toBe(false);
    expect(row('sci').disabled).toBe(false);
  });
});

// ── simulated poll lifecycle ─────────────────────────────────────────────────

describe('simulated poll (seeded round 1: GO, GO, NOGO, GO, GO, STANDBY)', () => {
  it('answers consoles in roster order on the seeded absolute deadlines', () => {
    render(<GoNoGoPoll consoles={ROSTER_3} />);
    openRound();

    driveTo(R1_FLIGHT_MS - TICK_MS); // still short of FLIGHT's deadline
    expect(chipText('flight')).toBe('PENDING');
    expect(progressText()).toBe('0/3');

    crossDeadline(R1_FLIGHT_MS);
    expect(chipText('flight')).toBe('GO');
    expect(progressText()).toBe('1/3');
    expect(snapshot().currentIndex).toBe(1);
    expect(row('gnc').getAttribute('aria-current')).toBe('step');

    crossDeadline(R1_GNC_MS);
    expect(chipText('gnc')).toBe('GO');
    expect(progressText()).toBe('2/3');

    crossDeadline(R1_EPS_MS);
    expect(chipText('eps')).toBe('NOGO');
    expect(snapshot().phase).toBe('POLLING');
  });

  it('parks the cursor and raises the hold alert on the scripted NOGO', () => {
    render(<GoNoGoPoll consoles={ROSTER_3} />);
    driveToScriptedNogo();

    const banner = screen.getByTestId('poll-nogo-banner');
    expect(banner.getAttribute('role')).toBe('alert');
    expect(banner.classList.contains('border-mcc-critical')).toBe(true); // steady severity marker
    expect(bannerText()).toBe('NOGO — EPS — POLL HELD');
    expect(markedRows().length).toBe(1);
    expect(row('eps').getAttribute('aria-current')).toBe('step');
    expect(progressText()).toBe('2/3');
    expect(phaseText()).toBe('POLLING'); // no distinct NO-GO aggregate phase

    // The sim never clears its own hold, however long the board waits.
    tick(4_000);
    expect(chipText('eps')).toBe('NOGO');
    expect(progressText()).toBe('2/3');
    expect(snapshot().phase).toBe('POLLING');
  });

  it('rolls to COMPLETE once a human override clears the hold', () => {
    const onComplete = roundCompleteSpy();
    render(<GoNoGoPoll consoles={ROSTER_6} label="LIFTOFF" onRoundComplete={onComplete} />);
    driveToScriptedNogo();
    expect(snapshot().currentIndex).toBe(2);

    fireEvent.click(row('eps')); // NOGO → STANDBY clears the hold
    expect(bannerText()).toBe(null);
    expect(chipText('eps')).toBe('STANDBY');
    expect(progressText()).toBe('3/6');
    expect(snapshot().currentIndex).toBe(3);

    crossDeadline(R1_TTC_MS);
    expect(chipText('ttc')).toBe('GO');
    crossDeadline(R1_COMMS_MS);
    expect(chipText('comms')).toBe('GO');
    crossDeadline(R1_SCI_MS);

    expect(chipText('sci')).toBe('STANDBY'); // STANDBY counts as responded
    expect(progressText()).toBe('6/6');
    expect(snapshot().phase).toBe('COMPLETE');
    // EPS and SCI both answered STANDBY, so the aggregate is COMPLETE, not ALL GO.
    expect(phaseText()).toBe('COMPLETE · SIMULATED');
    expect(rows().every((r) => r.disabled)).toBe(true);
    expect(isDisabled('poll-stop-btn')).toBe(true);
    expect(isDisabled('poll-begin-btn')).toBe(false);
    expect(markedRows().length).toBe(0);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith(true);
  });

  it('re-seeds the script for the next round (round 2 is an all-GO board)', () => {
    const onComplete = roundCompleteSpy();
    render(<GoNoGoPoll consoles={ROSTER_3} label="LIFTOFF" onRoundComplete={onComplete} />);
    driveToScriptedNogo();
    stopPoll(); // abandon the held round instead of overriding it
    expect(onComplete).toHaveBeenCalledTimes(0);

    beginPoll();
    expect(snapshot().roundId).toBe(2);
    expect(chipText('flight')).toBe('PENDING');
    const round2Start = elapsedMs();
    driveTo(round2Start + R2_ALL_ANSWERED_MS + TICK_MS);
    expect(chipText('flight')).toBe('GO');
    expect(chipText('gnc')).toBe('GO');
    expect(chipText('eps')).toBe('GO');
    expect(progressText()).toBe('3/3');
    // Simulated answers are disclosed in the aggregate (see the rehearsal
    // disclosure block); the all-GO claim itself is unchanged.
    expect(phaseText()).toBe('ALL GO · SIMULATED');
    expect(bannerText()).toBe(null);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith(true);
  });
});

// ── manual override ──────────────────────────────────────────────────────────

describe('manual override cycle (GO → NOGO → STANDBY)', () => {
  it('cycles one console through every answer state', () => {
    render(<GoNoGoPoll consoles={ROSTER_3} />);
    openRound(); // no ticks: nothing is auto-answered under fake timers
    expect(chipText('flight')).toBe('PENDING');
    fireEvent.click(row('flight'));
    expect(chipText('flight')).toBe('GO');
    fireEvent.click(row('flight'));
    expect(chipText('flight')).toBe('NOGO');
    fireEvent.click(row('flight'));
    expect(chipText('flight')).toBe('STANDBY');
    fireEvent.click(row('flight'));
    expect(chipText('flight')).toBe('GO');
    expect(snapshot().responses.flight).toBe('GO');
    expect(snapshot().phase).toBe('POLLING'); // GNC/EPS still open
  });

  it('counts GO and STANDBY as responded and takes a NOGO out of the tally', () => {
    render(<GoNoGoPoll consoles={ROSTER_3} />);
    openRound();
    fireEvent.click(row('gnc')); // → GO
    expect(progressText()).toBe('1/3');
    fireEvent.click(row('gnc')); // → NOGO
    expect(progressText()).toBe('0/3');
    expect(bannerText()).toBe('NOGO — GNC — POLL HELD');
    fireEvent.click(row('gnc')); // → STANDBY
    expect(progressText()).toBe('1/3');
    expect(bannerText()).toBe(null);

    // FLIGHT is still unanswered, so the cursor stays at index 0.
    expect(snapshot().currentIndex).toBe(0);
    expect(row('flight').getAttribute('aria-current')).toBe('step');
    expect(phaseText()).toBe('POLLING');

    fireEvent.click(row('eps')); // → GO
    expect(progressText()).toBe('2/3');
    fireEvent.click(row('flight')); // → GO: board is now all answered
    expect(progressText()).toBe('3/3');
    expect(snapshot().phase).toBe('COMPLETE');
    // GNC answered STANDBY, so this round is COMPLETE but NOT all-GO. The green
    // ALL GO chip is reserved for a board where every console answered GO.
    expect(chipText('gnc')).toBe('STANDBY');
    expect(phaseText()).toBe('COMPLETE · SIMULATED');
  });

  it('lists every held console in one alert and clears it console by console', () => {
    render(<GoNoGoPoll consoles={ROSTER_3} />);
    openRound();
    fireEvent.click(row('flight'));
    fireEvent.click(row('flight')); // FLIGHT = NOGO
    fireEvent.click(row('gnc'));
    fireEvent.click(row('gnc')); // GNC = NOGO
    expect(bannerText()).toBe('NOGO — FLIGHT / GNC — POLL HELD');
    expect(snapshot().currentIndex).toBe(0);

    fireEvent.click(row('flight')); // NOGO → STANDBY
    expect(bannerText()).toBe('NOGO — GNC — POLL HELD');
    expect(snapshot().currentIndex).toBe(1);
    fireEvent.click(row('gnc'));
    expect(bannerText()).toBe(null);
    expect(snapshot().currentIndex).toBe(2);
    expect(phaseText()).toBe('POLLING');
  });

  it('paints the chip colour class for each answer state', () => {
    render(<GoNoGoPoll consoles={ROSTER_3} />);
    expect(chip('flight').classList.contains('text-mcc-dim')).toBe(true); // PENDING
    openRound();
    fireEvent.click(row('flight'));
    expect(chip('flight').classList.contains('text-mcc-nominal')).toBe(true); // GO
    fireEvent.click(row('flight'));
    expect(chip('flight').classList.contains('text-mcc-critical')).toBe(true); // NOGO
    fireEvent.click(row('flight'));
    expect(chip('flight').classList.contains('border-mcc-caution')).toBe(true); // STANDBY
    expect(chip('eps').classList.contains('text-mcc-nominal')).toBe(false); // untouched
  });
});

// ── abort path ───────────────────────────────────────────────────────────────

describe('abort path (STOP)', () => {
  it('kills the driver, keeps the answers on the board and tags ABORTED', () => {
    render(<GoNoGoPoll consoles={ROSTER_3} />);
    driveToScriptedNogo();
    stopPoll();

    expect(snapshot().phase).toBe('ABORTED');
    expect(phaseText()).toBe('ABORTED');
    expect(progressText()).toBe('2/3');
    expect(chipText('flight')).toBe('GO');
    expect(chipText('eps')).toBe('NOGO');
    expect(rows().every((r) => r.disabled)).toBe(true);
    expect(isDisabled('poll-stop-btn')).toBe(true);
    expect(isDisabled('poll-begin-btn')).toBe(false);
    expect(markedRows().length).toBe(0);

    tick(5_000); // the 200 ms driver must be gone
    expect(snapshot().phase).toBe('ABORTED');
    expect(chipText('eps')).toBe('NOGO');
    expect(snapshot().responses.eps).toBe('NOGO');
    expect(Object.keys(snapshot().responses).length).toBe(3); // roster unchanged
  });

  it('hides the hold alert once the round stops polling (answers stay visible)', () => {
    render(<GoNoGoPoll consoles={ROSTER_3} />);
    driveToScriptedNogo();
    expect(bannerText()).toBe('NOGO — EPS — POLL HELD');
    stopPoll();
    // Current design: the banner is a POLLING-only hold indication, so an
    // aborted round keeps the NOGO chips but loses the "why" strip.
    expect(screen.queryByTestId('poll-nogo-banner')).toBeNull();
    expect(chipText('eps')).toBe('NOGO');
  });

  it('never announces an aborted round as complete', () => {
    const onComplete = roundCompleteSpy();
    render(<GoNoGoPoll consoles={ROSTER_6} onRoundComplete={onComplete} />);
    openRound();
    driveTo(R1_GNC_MS + TICK_MS);
    stopPoll();
    driveTo(R1_SCI_MS + TICK_MS);
    expect(onComplete).toHaveBeenCalledTimes(0);
    expect(phaseText()).toBe('ABORTED');
  });

  it('lets BEGIN start a clean round after an abort', () => {
    render(<GoNoGoPoll consoles={ROSTER_3} />);
    driveToScriptedNogo();
    stopPoll();
    beginPoll();
    expect(snapshot().roundId).toBe(2);
    expect(snapshot().phase).toBe('POLLING');
    for (const c of ROSTER_3) expect(chipText(c.id)).toBe('PENDING');
    expect(progressText()).toBe('0/3');
    expect(isDisabled('poll-stop-btn')).toBe(false);
  });
});

// ── aggregate + completion contract ─────────────────────────────────────────

describe('aggregate indication and onRoundComplete contract', () => {
  it('fires once, with ok = true, when the board rolls to COMPLETE', () => {
    const onComplete = roundCompleteSpy();
    render(<GoNoGoPoll consoles={ROSTER_2} label="LIFTOFF" onRoundComplete={onComplete} />);
    openRound();
    expect(onComplete).toHaveBeenCalledTimes(0);
    driveTo(R1_GNC_MS + TICK_MS);
    expect(progressText()).toBe('2/2');
    expect(phaseText()).toBe('ALL GO · SIMULATED');
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith(true);
  });

  it('fires at most once per round across extra ticks and re-renders', () => {
    const onComplete = roundCompleteSpy();
    const view = render(
      <GoNoGoPoll consoles={ROSTER_2} label="LIFTOFF" onRoundComplete={onComplete} />,
    );
    openRound();
    driveTo(R1_GNC_MS + TICK_MS);
    expect(snapshot().phase).toBe('COMPLETE');
    tick(2_000);
    view.rerender(
      <GoNoGoPoll consoles={ROSTER_2} label="LIFTOFF" onRoundComplete={roundCompleteSpy()} />,
    );
    tick(2_000);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it('reports the result once from a panel mounted after the roll', () => {
    const early = roundCompleteSpy();
    const late = roundCompleteSpy();
    const view = render(<GoNoGoPoll consoles={ROSTER_2} onRoundComplete={early} />);
    openRound();
    driveTo(R1_GNC_MS + TICK_MS);
    expect(early).toHaveBeenCalledTimes(1);

    view.rerender(
      <>
        <GoNoGoPoll consoles={ROSTER_2} onRoundComplete={early} />
        <GoNoGoPoll consoles={ROSTER_2} onRoundComplete={late} />
      </>,
    );
    expect(late).toHaveBeenCalledTimes(1);
    expect(late).toHaveBeenCalledWith(true);
    expect(early).toHaveBeenCalledTimes(1); // still one per panel per round
  });

  it('BUG-2 (FIXED): a reset round is announced too — roundId repeats, so the guard keys on roundId + startedAtMs', () => {
    // The replay contract is deliberate (pollSequencer K1-17): resetPoll() colds
    // the store to REPLAY_BASE_ROUND_ID so a re-run gets the identical seeded
    // script — the next round is roundId 1 AGAIN. roundId alone therefore cannot
    // identify a round, and the old per-roundId guard (A04 m5) had already spent
    // that key, so it muted the second round while the board showed ALL GO. The
    // guard now pairs roundId with startedAtMs. Pinned here: one announcement per
    // round including after a reset, exactly-once per round, no double-fire on a
    // re-render, and a panel mounted after the roll still reports once.
    const onComplete = roundCompleteSpy();
    const view = render(
      <GoNoGoPoll consoles={ROSTER_2} label="LIFTOFF" onRoundComplete={onComplete} />,
    );

    // Round 1 announces once (retained premise of the original pin).
    const round1Start = openRound();
    expect(snapshot().startedAtMs).toBe(EPOCH + round1Start); // the round’s own stamp
    driveTo(R1_GNC_MS + TICK_MS);
    expect(snapshot().phase).toBe('COMPLETE');
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith(true);

    // Reset, and the very next round reuses the seed (retained): roundId is 1
    // again — but startedAtMs, the new co-key, is stamped afresh by startPoll.
    act(() => {
      pollSequencer.resetPoll();
    });
    expect(snapshot().phase).toBe('IDLE');
    const round2Start = openRound();
    expect(snapshot().roundId).toBe(1); // same SEED as the already-announced round
    expect(snapshot().startedAtMs).not.toBe(EPOCH + round1Start);
    expect(snapshot().startedAtMs).toBe(EPOCH + round2Start);

    // The round completes visibly (retained) AND is announced — the silent drop.
    driveTo(round2Start + R1_GNC_MS + TICK_MS);
    expect(snapshot().phase).toBe('COMPLETE');
    expect(phaseText()).toBe('ALL GO · SIMULATED');
    expect(progressText()).toBe('2/2');
    expect(onComplete).toHaveBeenCalledTimes(2); // was pinned at 1
    expect(onComplete).toHaveBeenLastCalledWith(true);

    // Exactly-once per round survives the reset: extra ticks and a re-render with
    // a new callback identity must not re-announce this round.
    tick(2_000);
    view.rerender(
      <GoNoGoPoll consoles={ROSTER_2} label="LIFTOFF" onRoundComplete={roundCompleteSpy()} />,
    );
    tick(2_000);
    expect(snapshot().phase).toBe('COMPLETE');
    expect(onComplete).toHaveBeenCalledTimes(2);

    // A panel mounted after this post-reset roll reports it once from its own
    // unspent guard, and does not re-announce into the first panel.
    cleanup();
    const late = roundCompleteSpy();
    render(<GoNoGoPoll consoles={ROSTER_2} label="LIFTOFF" onRoundComplete={late} />);
    expect(late).toHaveBeenCalledTimes(1);
    expect(late).toHaveBeenCalledWith(true);
    expect(onComplete).toHaveBeenCalledTimes(2);
  });

  it('BUG-1: an empty roster rolls to COMPLETE without claiming ALL GO', () => {
    // startPoll([]) leaves no open slot, so advance() completes the round on the
    // same action. Every console vacuously "answered", so the phase is COMPLETE —
    // but zero consoles polled is not an all-GO board, and the chip must not say
    // so (the green ALL GO label is reserved for a board that really is all GO).
    const onComplete = roundCompleteSpy();
    render(<GoNoGoPoll consoles={EMPTY_ROSTER} label="LEOP" onRoundComplete={onComplete} />);
    expect(rows().length).toBe(0);
    expect(progressText()).toBe('0/0');
    beginPoll();
    expect(snapshot().phase).toBe('COMPLETE');
    expect(phaseText()).toBe('COMPLETE · SIMULATED');
    expect(progressText()).toBe('0/0');
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith(true);
  });

  it('shows COMPLETE, not ALL GO, when a console answered STANDBY (NOT_READY)', () => {
    // isAllGo() counts STANDBY as answered, so a board with an outstanding
    // not-ready console still rolls to COMPLETE — but the aggregate chip must
    // name that honestly rather than annunciating ALL GO beside an amber STANDBY.
    const onComplete = roundCompleteSpy();
    render(<GoNoGoPoll consoles={ROSTER_3} label="LIFTOFF" onRoundComplete={onComplete} />);
    driveToScriptedNogo();
    fireEvent.click(row('eps')); // hold cleared to STANDBY → round complete
    expect(snapshot().phase).toBe('COMPLETE');
    expect(chipText('eps')).toBe('STANDBY');
    expect(chip('eps').classList.contains('border-mcc-caution')).toBe(true);
    expect(phaseText()).toBe('COMPLETE · SIMULATED');
    expect(onComplete).toHaveBeenCalledWith(true);
  });
});

// ── shared store across panels ───────────────────────────────────────────────

describe('shared poll store across panels', () => {
  it('mirrors one round into both panels without doubling the driver', () => {
    render(
      <>
        <GoNoGoPoll consoles={ROSTER_3} label="A" />
        <GoNoGoPoll consoles={ROSTER_3} label="B" />
      </>,
    );
    const beginButtons = screen.getAllByTestId('poll-begin-btn');
    expect(beginButtons.length).toBe(2);
    fireEvent.click(beginButtons[0] as HTMLButtonElement);
    expect(snapshot().roundId).toBe(1);

    // One answer per deadline even though BOTH panels run a 200 ms driver.
    crossDeadline(R1_FLIGHT_MS);
    expect(chipTexts('flight')).toEqual(['GO', 'GO']);
    expect(chipTexts('gnc')).toEqual(['PENDING', 'PENDING']);
    expect(progressTexts()).toEqual(['1/3', '1/3']);

    // A vote cast in panel B writes through the singleton and shows in A.
    const epsRows = rowsFor('eps');
    expect(epsRows.length).toBe(2);
    fireEvent.click(epsRows[1] as HTMLButtonElement);
    expect(snapshot().responses.eps).toBe('GO');
    expect(chipTexts('eps')).toEqual(['GO', 'GO']);
    expect(progressTexts()).toEqual(['2/3', '2/3']);

    const stopButtons = screen.getAllByTestId('poll-stop-btn');
    fireEvent.click(stopButtons[1] as HTMLButtonElement);
    expect(snapshot().phase).toBe('ABORTED');
    expect(progressTexts()).toEqual(['2/3', '2/3']);
  });
});

// ── a11y + keyboard ──────────────────────────────────────────────────────────

describe('a11y and keyboard operability', () => {
  it('is a labelled region with a polite phase live-region and a status tally', () => {
    render(<GoNoGoPoll consoles={ROSTER_3} />);
    const region = screen.getByRole('region', { name: 'Go/No-Go status poll' });
    expect(region.getAttribute('data-testid')).toBe('gonogo-poll');

    const progress = screen.getByTestId('poll-progress');
    expect(progress.getAttribute('role')).toBe('status');
    expect(progress.getAttribute('aria-label')).toBe('0 of 3 consoles responded');

    const phase = screen.getByTestId('poll-phase');
    expect(phase.getAttribute('aria-live')).toBe('polite');
    expect(phase.textContent?.trim()).toBe('STANDBY');

    const list = screen.getByTestId('gonogo-poll').querySelector('ul');
    expect(list?.tagName).toBe('UL');
    expect(list?.getAttribute('aria-label')).toBe('Console roster');
    expect(list?.children.length).toBe(3);

    openRound();
    expect(screen.getByTestId('poll-phase').textContent?.trim()).toBe('POLLING');
    expect(screen.getByTestId('poll-phase').getAttribute('aria-live')).toBe('polite');
  });

  it('keeps the console identity and its answer inside the control name', () => {
    render(<GoNoGoPoll consoles={ROSTER_3} />);
    expect(row('eps').getAttribute('title')).toBe(null); // no hint while locked
    openRound();
    fireEvent.click(row('flight'));
    expect(progressText()).toBe('1/3');
    const flightRow = row('flight');
    expect(flightRow.textContent).toContain('FLIGHT');
    expect(flightRow.textContent).toContain('Flight Director');
    expect(flightRow.textContent).toContain('GO'); // the answer is announced
    expect(flightRow.getAttribute('title')).toContain('manual override');
    expect(row('eps').getAttribute('title')).toContain('manual override');
    expect(chip('flight').hasAttribute('aria-pressed')).toBe(false); // text, not toggle state
  });

  it('marks exactly the polled console with aria-current=step', () => {
    render(<GoNoGoPoll consoles={ROSTER_3} />);
    openRound();
    expect(markedRows().length).toBe(1);
    expect(row('flight').getAttribute('aria-current')).toBe('step');
    crossDeadline(R1_FLIGHT_MS);
    expect(markedRows().length).toBe(1);
    expect(row('gnc').getAttribute('aria-current')).toBe('step');
    crossDeadline(R1_EPS_MS);
    expect(row('eps').getAttribute('aria-current')).toBe('step');
    stopPoll();
    expect(markedRows().length).toBe(0);
  });

  it('votes from the keyboard: rows are focusable buttons once a round is open', () => {
    render(<GoNoGoPoll consoles={ROSTER_3} />);
    // jsdom honours the disabled attribute for focus, and a native <button> is
    // what makes Enter/Space activate a row in a real browser — so focusability
    // plus click activation is the keyboard contract pinned here.
    const locked = row('flight');
    locked.focus();
    expect(document.activeElement).not.toBe(locked); // unfocusable while IDLE

    const beginBtn = button('poll-begin-btn');
    beginBtn.focus();
    expect(document.activeElement).toBe(beginBtn);
    expect(beginBtn.getAttribute('type')).toBe('button'); // never a form submit
    fireEvent.click(beginBtn);
    expect(snapshot().phase).toBe('POLLING');

    const target = row('gnc');
    target.focus();
    expect(document.activeElement).toBe(target);
    fireEvent.click(target);
    expect(chipText('gnc')).toBe('GO');
    expect(snapshot().responses.gnc).toBe('GO');

    const stopBtn = button('poll-stop-btn');
    stopBtn.focus();
    expect(document.activeElement).toBe(stopBtn);
    fireEvent.click(stopBtn);
    expect(snapshot().phase).toBe('ABORTED');
    target.focus();
    expect(document.activeElement).not.toBe(target); // votes go with the round
  });

  it('hides the decorative status dots and control icons from the a11y tree', () => {
    render(<GoNoGoPoll consoles={ROSTER_2} />);
    openRound();
    const hidden = screen.getByTestId('gonogo-poll').querySelectorAll('[aria-hidden="true"]');
    expect(hidden.length).toBe(4); // one status dot per row + the two button icons
    const beginIcons = screen.getByTestId('poll-begin-btn').querySelectorAll('svg');
    expect(beginIcons.length).toBe(1);
    expect((beginIcons[0] as SVGSVGElement).getAttribute('aria-hidden')).toBe('true');
    expect(chip('flight').hasAttribute('aria-hidden')).toBe(false); // the answer IS announced
  });
});
