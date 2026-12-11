/**
 * VoiceLoop transcript filtering contract.
 *
 * The full-size panel exposes a live transcript search. The compact video-wall
 * tile stays monitor-only: it has no search surface, preserving the limited
 * space and the existing compact transcript behavior.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  INITIAL_MISSION_CLOCK_STATE,
  advanceClock,
  deriveClock,
  formatClockHMS,
  formatMet,
  formatTminus,
  missionClock,
  type MissionClockState,
} from '../../state/missionClock';
import type { MissionClockView } from '../../hooks/useMissionClock';
import { VoiceLoop } from './VoiceLoop';
import { makeTranscriptEntry, voiceSession } from './voiceLoopLogic';

/**
 * W68 / V1 (2026-10-02, NEW-VLPT-1) harness seam — see the K3R-41 block below
 * for why it exists. `useMissionClock` is mocked at its module boundary (the
 * same seam CommandConsole.test.tsx:74 mocks) but the mock DELEGATES to the
 * real hook unless a case installs a hand-built view, so every other spec in
 * this file keeps reading the real `missionClock` store exactly as before.
 */
const clockHarness = vi.hoisted((): { view: MissionClockView | null } => ({ view: null }));

vi.mock('../../hooks/useMissionClock', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../hooks/useMissionClock')>();
  return {
    ...actual,
    useMissionClock: () => clockHarness.view ?? actual.useMissionClock(),
  };
});

/** Hand-built clock view for one raw state, derived through the REAL pure
 *  clock core (`advanceClock`), so a corrupt reference arrives at the component
 *  the way a future widening producer would send it. No casts: the literal
 *  carries every `MissionClockView` field. */
const clockViewFor = (state: MissionClockState, nowMs: number): MissionClockView => {
  const tick = advanceClock(state, nowMs);
  return {
    ...tick,
    version: missionClock.getSnapshot().version,
    metDisplay: formatMet(tick.metSeconds),
    tMinusDisplay: tick.tMinusSeconds === null ? null : formatTminus(tick.tMinusSeconds),
    tetDisplay: formatClockHMS(tick.tetSeconds),
    formatters: { met: formatMet, tminus: formatTminus, clockHms: formatClockHMS },
  };
};

/** A running, post-rollover clock that carries `liftoffAtMs` verbatim — the
 *  field W67 (NEW-MC-PRODUCER) made impossible to poison through the store, so
 *  block (a) rebuilds it by hand (corrupt or finite) and hands the reading to
 *  the component at the boundary. */
const ascentState = (liftoffAtMs: number): MissionClockState => ({
  ...INITIAL_MISSION_CLOCK_STATE,
  phase: 'ASCENT',
  running: true,
  epochMs: 100_000,
  liftoffAtMs,
});

beforeEach(() => {
  missionClock.reset();
  missionClock.startMission(Date.now());
  voiceSession.reset();
});

afterEach(() => {
  cleanup();
  clockHarness.view = null;
  missionClock.reset();
  voiceSession.reset();
  vi.useRealTimers();
});

const lineText = (line: HTMLElement): string => (line.textContent ?? '').trim();
const searchInput = (): HTMLInputElement => screen.getByTestId('vo-transcript-search') as HTMLInputElement;
const resetButton = (): HTMLButtonElement => screen.getByTestId('vo-transcript-filter-reset') as HTMLButtonElement;
const lineCount = (): number => screen.queryAllByTestId('vo-line').length;
const transcriptText = (): string => (screen.getByTestId('vo-transcript').textContent ?? '').trim();

const seedTranscript = (): void => {
  act(() => {
    voiceSession.appendMany([
      makeTranscriptEntry('early', 'ag-primary', 'FLIGHT', 'Vehicle on internal power.', -60_000, 'IN'),
      makeTranscriptEntry('middle', 'pad-intercom', 'RANGE', 'Range is GO for launch.', -120_000, 'IN'),
      makeTranscriptEntry('late', 'ag-primary', 'TTC', 'Telemetry nominal.', 30_000, 'IN'),
    ]);
  });
};

describe('VoiceLoop transcript search (full-size panel)', () => {
  it('exposes a search control and keeps all lines in chronological order before filtering', () => {
    seedTranscript();
    expect(voiceSession.getSnapshot().transcript).toHaveLength(3);
    render(<VoiceLoop />);
    expect(voiceSession.getSnapshot().transcript).toHaveLength(3);

    const input = searchInput();
    expect(input.tagName).toBe('INPUT');
    expect(input.getAttribute('type')).toBe('search');
    expect(input.getAttribute('aria-label')).toBe('Search loop transcript');
    expect(lineCount()).toBe(3);
    expect(screen.getAllByTestId('vo-line').map(lineText)).toEqual([
      expect.stringContaining('Vehicle on internal power.'),
      expect.stringContaining('Range is GO for launch.'),
      expect.stringContaining('Telemetry nominal.'),
    ]);
  });

  it('filters case-insensitively and resets to the full chronological transcript', () => {
    seedTranscript();
    render(<VoiceLoop />);

    fireEvent.change(searchInput(), { target: { value: 'rAnGe' } });
    expect(lineCount()).toBe(1);
    expect(transcriptText()).toContain('Range is GO for launch.');
    expect(transcriptText()).not.toContain('Vehicle on internal power.');

    fireEvent.click(resetButton());
    expect(searchInput().value).toBe('');
    expect(lineCount()).toBe(3);
    expect(screen.getAllByTestId('vo-line').map(lineText)).toEqual([
      expect.stringContaining('Vehicle on internal power.'),
      expect.stringContaining('Range is GO for launch.'),
      expect.stringContaining('Telemetry nominal.'),
    ]);
  });

  it('keeps live entries visible when they match the active query', () => {
    seedTranscript();
    render(<VoiceLoop />);
    fireEvent.change(searchInput(), { target: { value: 'range' } });

    act(() => {
      voiceSession.append(
        makeTranscriptEntry('live', 'ag-primary', 'RANGE', 'Range copy received.', 60_000, 'IN'),
      );
    });

    expect(lineCount()).toBe(2);
    expect(screen.getAllByTestId('vo-line').map(lineText)).toEqual([
      expect.stringContaining('Range is GO for launch.'),
      expect.stringContaining('Range copy received.'),
    ]);
  });

  it('reports no matches instead of showing the quiet state for an empty log', () => {
    render(<VoiceLoop />);
    fireEvent.change(searchInput(), { target: { value: 'anything' } });

    expect(screen.queryByTestId('vo-transcript-empty')).not.toBeNull();
    expect(screen.queryByTestId('vo-transcript-empty')?.textContent).toContain('No transcript lines match');
    expect(screen.queryByTestId('vo-transcript-empty')?.textContent).not.toContain('Loop quiet');
  });

  it('shows an honest no-match state while a query has no results', () => {
    seedTranscript();
    render(<VoiceLoop />);

    fireEvent.change(searchInput(), { target: { value: 'no-such-transcript' } });
    expect(lineCount()).toBe(0);
    expect(screen.getByTestId('vo-transcript-empty').textContent).toContain('No transcript lines match');
    expect(screen.getByTestId('vo-transcript-empty').textContent).toContain('no-such-transcript');

    fireEvent.click(resetButton());
    expect(screen.queryByTestId('vo-transcript-empty')).toBeNull();
    expect(lineCount()).toBe(3);
  });

  it('keeps the search control and unfiltered transcript out of compact mode', () => {
    seedTranscript();
    render(<VoiceLoop compact />);

    expect(screen.queryByTestId('vo-transcript-search')).toBeNull();
    expect(screen.queryByTestId('vo-transcript-filter-reset')).toBeNull();
    expect(lineCount()).toBe(3);
  });
});

/**
 * K3R-41 — the OUT-line stamp must be FINITE, not merely non-null.
 *
 * `tSec` is `number | null`, but `tSec ?? 0` only catches null, so a corrupt
 * clock reference reached the SHARED voiceSession transcript as
 * `Math.round(x * 1000)` — a non-finite tMs that every other VoiceLoop window
 * reads. The guard must also not swallow the legitimate edges: T- seconds are
 * negative and T+0 is exactly zero, and neither of those counts as absent.
 *
 * 2026-10-02 / W68 / V1 — RE-POINTED (finding NEW-VLPT-1). Wave W67's
 * NEW-MC-PRODUCER fix (state/missionClock.ts:319, :349, :422) made the clock
 * ACTIONS reject non-finite input as a dev-warned no-op, so the two
 * store-driven cases below could no longer build a corrupt clock — and the
 * K3R-41 assertions under them stayed GREEN while passing on the COLD path
 * (`tSec === null` -> stamp 0), i.e. vacuously. Verified against the shipped
 * bytes: no `missionClock` action can any longer write a non-finite
 * `epochMs` / `liftoffAtMs` / `holdOffsetS` / `holdStartedAtMs`, so no
 * snapshot the store publishes can carry one. This block is split along that
 * seam, following the precedent U1 set in state/missionClock.publish.test.ts
 * (pure contract :50-89, refusal + "0 publishes across 5 ticks" :103-131):
 *
 *  (a) THE GUARD ITSELF (VoiceLoop.tsx:282). Driven by the PURE `deriveClock`
 *      / `advanceClock` with a hand-built corrupt liftoff reference — they
 *      still return NaN / +Infinity for such a state, which is their exported
 *      contract and they have no production callers — fed to the REAL
 *      component through the `useMissionClock` module-boundary mock at the top
 *      of this file. Guards: the OUT stamp is finite and 0, the rendered row
 *      shows `T+00:00` and never `--:--`, the whole shared transcript stays
 *      finite, and each case asserts the injected reference itself is really
 *      non-finite first (otherwise it silently slides back onto the cold
 *      path). The two finite-control cases prove the harness transmits real
 *      seconds, so (a) can never pass by blanket-zeroing.
 *      RED IF VoiceLoop.tsx:282 reverts to `tSec ?? 0`.
 *  (b) THE PRODUCER CONTRACT (NEW-MC-PRODUCER): what the store now promises
 *      the transcript stamper — the action is REFUSED (dev-warned, snapshot
 *      identity unchanged), the field that used to leak (`tMinusSeconds`,
 *      `metSeconds`) is null / 0, the refusal publishes nothing across driver
 *      ticks, and no hostile action sequence can hand `tSec` a non-finite
 *      reading. The two surviving store cases (a real negative T-, the cold
 *      clock) are the acceptance half of the same contract: finite and null
 *      input are NOT refused.
 *
 * Deliberately NOT covered any more: a corrupt clock reached THROUGH THE
 * STORE — that input no longer exists, which is the whole point of W67.
 * MissionHeader's T- render decision is moot on the same grounds
 * (`hooks/useMissionClock.ts:47` -> `formatTminus` -> `clampSec`,
 * state/missionClock.ts:198, already neutralises NaN to `T-00:00`), so no
 * guard was added there; it is reported in
 * outputs/audit-2026-09-30/reports/V1/report-W68.md instead.
 */
describe('VoiceLoop transcript stamp on a non-finite clock reference (K3R-41)', () => {
  const transmit = (text: string): void => {
    const input = screen.getByTestId('vo-input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: text } });
    fireEvent.keyDown(input, { key: 'Enter' });
  };
  const outLine = (text: string) =>
    voiceSession.getSnapshot().transcript.filter((e) => e.dir === 'OUT' && e.text === text);
  /** The transcript is SHARED module state: one corrupt OUT line is read back
   *  by every other VoiceLoop window, so the whole log has to stay finite. */
  const everyStampIsFinite = (): boolean =>
    voiceSession.getSnapshot().transcript.every((e) => Number.isFinite(e.tMs));

  /** Frozen instant for the hand-built views, so (a) can assert exact seconds. */
  const FIXED_NOW_MS = 100_000;

  /** Hand the REAL component a clock view derived by the PURE clock core. */
  const armHandBuiltClock = (liftoffAtMs: number): void => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_NOW_MS);
    clockHarness.view = clockViewFor(ascentState(liftoffAtMs), FIXED_NOW_MS);
  };

  // ── (a) the K3R-41 guard, against a corrupt clock REFERENCE ──────────────
  describe('(a) the finite-stamp guard against a corrupt clock reference', () => {
    it('stamps 0, not NaN, when the pure clock core leaks a NaN liftoff reference (was: tMs = NaN)', () => {
      armHandBuiltClock(Number.NaN);
      // Harness honesty BEFORE the guard: the injected reference must itself be
      // non-finite, or this case silently slides back onto the cold path — the
      // exact drift W67 caused. `deriveClock` produced that value, so it is
      // re-derived and asserted here rather than assumed.
      const derived = deriveClock(ascentState(Number.NaN), FIXED_NOW_MS);
      expect(derived.tMinusSeconds).not.toBeNull();
      expect(Number.isNaN(derived.tMinusSeconds)).toBe(true);
      expect(derived.liftoffReached).toBe(false);

      render(<VoiceLoop />);
      transmit('CHECKPOINT');

      const entry = outLine('CHECKPOINT');
      expect(entry).toHaveLength(1);
      expect(Number.isFinite(entry[0]!.tMs)).toBe(true);
      expect(entry[0]!.tMs).toBe(0);
      // The rendered row must not fall back to the non-finite placeholder.
      expect(screen.getByTestId('vo-transcript').textContent).toContain('T+00:00');
      expect(screen.getByTestId('vo-transcript').textContent).not.toContain('--:--');
      expect(everyStampIsFinite()).toBe(true);
    });

    it('stamps 0, not Infinity, when the corrupt reference leaks +Infinity MET (was: tMs = Infinity)', () => {
      armHandBuiltClock(Number.NEGATIVE_INFINITY);
      const derived = deriveClock(ascentState(Number.NEGATIVE_INFINITY), FIXED_NOW_MS);
      expect(derived.metSeconds).toBe(Number.POSITIVE_INFINITY);
      expect(derived.liftoffReached).toBe(true);

      render(<VoiceLoop />);
      transmit('INFINITE RUN');

      const entry = outLine('INFINITE RUN');
      expect(entry).toHaveLength(1);
      expect(Number.isFinite(entry[0]!.tMs)).toBe(true);
      expect(entry[0]!.tMs).toBe(0);
      expect(screen.getByTestId('vo-transcript').textContent).not.toContain('--:--');
      expect(everyStampIsFinite()).toBe(true);
    });

    it('stamps real MET through the same harness — the guard is not blanket-zero', () => {
      armHandBuiltClock(FIXED_NOW_MS - 42_000); // finite: T+00:42
      expect(deriveClock(ascentState(FIXED_NOW_MS - 42_000), FIXED_NOW_MS).metSeconds).toBe(42);

      render(<VoiceLoop />);
      transmit('FINITE RUN');

      const entry = outLine('FINITE RUN');
      expect(entry).toHaveLength(1);
      expect(entry[0]!.tMs).toBe(42_000);
      expect(everyStampIsFinite()).toBe(true);
    });

    it('stamps real negative T- through the same harness — a finite time is never absent', () => {
      armHandBuiltClock(FIXED_NOW_MS + 30_000); // finite: T-00:30
      expect(deriveClock(ascentState(FIXED_NOW_MS + 30_000), FIXED_NOW_MS).tMinusSeconds).toBe(30);

      render(<VoiceLoop />);
      transmit('STILL COUNTING');

      const entry = outLine('STILL COUNTING');
      expect(entry).toHaveLength(1);
      expect(entry[0]!.tMs).toBe(-30_000);
      expect(everyStampIsFinite()).toBe(true);
    });
  });

  // ── (b) what the STORE now promises the stamper (NEW-MC-PRODUCER) ────────
  describe('(b) the store refuses to build a corrupt clock — W67 contract', () => {
    /** The three values that used to be able to poison the clock reference.
     *  Zero and negative finite values are NOT here: they are legitimate. */
    const hostile: readonly number[] = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];

    it('startCountdown(60, NaN) is refused: the snapshot stays finite and the OUT stamp is 0', () => {
      vi.useFakeTimers();
      vi.setSystemTime(FIXED_NOW_MS);
      missionClock.reset();
      const before = missionClock.getSnapshot();
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

      missionClock.startCountdown(60, Number.NaN);

      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]![0]).toContain('startCountdown ignored');
      warn.mockRestore();
      // RE-POINTED 2026-10-02 (W68/V1): this assertion was
      //   expect(missionClock.getSnapshot().tMinusSeconds).toBeNaN();
      // which pinned the OLD producer contract — a corrupt reference reaching
      // a published snapshot. W67 refuses the input, so the store-level truth
      // is now the refusal plus an unchanged, finite snapshot; the corrupt
      // reference itself is covered by block (a).
      expect(missionClock.getSnapshot()).toBe(before);
      expect(missionClock.getSnapshot().phase).toBe('PRELAUNCH');
      expect(missionClock.getSnapshot().liftoffAtMs).toBeNull();
      expect(missionClock.getSnapshot().tMinusSeconds).toBeNull();
      expect(missionClock.getSnapshot().metSeconds).toBe(0);

      // The refusal is silent: nothing publishes across 5 driver ticks (U1's
      // net at missionClock.publish.test.ts:103, re-checked from the side that
      // actually consumes the clock).
      const versionAtRefusal = missionClock.getSnapshot().version;
      let publishes = 0;
      const unsub = missionClock.subscribe(() => {
        publishes += 1;
      });
      vi.advanceTimersByTime(5_000);
      unsub();
      expect(publishes).toBe(0);
      expect(missionClock.getSnapshot().version).toBe(versionAtRefusal);

      render(<VoiceLoop />);
      transmit('CHECKPOINT');
      const entry = outLine('CHECKPOINT');
      expect(entry).toHaveLength(1);
      expect(Number.isFinite(entry[0]!.tMs)).toBe(true);
      expect(entry[0]!.tMs).toBe(0);
      expect(screen.getByTestId('vo-transcript').textContent).toContain('T+00:00');
      expect(screen.getByTestId('vo-transcript').textContent).not.toContain('--:--');
      expect(everyStampIsFinite()).toBe(true);
    });

    it('startCountdown(60, -Infinity) is refused: MET stays 0 and the OUT stamp is finite', () => {
      vi.useFakeTimers();
      vi.setSystemTime(FIXED_NOW_MS);
      missionClock.reset();
      const before = missionClock.getSnapshot();
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

      missionClock.startCountdown(60, Number.NEGATIVE_INFINITY);

      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]![0]).toContain('startCountdown ignored');
      warn.mockRestore();
      // Was `expect(missionClock.getSnapshot().metSeconds).toBe(Infinity)`.
      expect(missionClock.getSnapshot()).toBe(before);
      expect(missionClock.getSnapshot().metSeconds).toBe(0);
      expect(missionClock.getSnapshot().tMinusSeconds).toBeNull();
      expect(missionClock.getSnapshot().liftoffReached).toBe(false);

      render(<VoiceLoop />);
      transmit('INFINITE RUN');
      const entry = outLine('INFINITE RUN');
      expect(entry).toHaveLength(1);
      expect(Number.isFinite(entry[0]!.tMs)).toBe(true);
      expect(entry[0]!.tMs).toBe(0);
      expect(everyStampIsFinite()).toBe(true);
    });

    it('a hostile action sweep can never hand tSec a non-finite reading', () => {
      // VoiceLoop.tsx:150-154 builds `tSec` out of exactly three published
      // fields. As long as those hold, the component's finite guard has no
      // corrupt input to meet — which is why (a) has to come from the pure
      // clock core, not from the store.
      vi.useFakeTimers();
      vi.setSystemTime(FIXED_NOW_MS);
      missionClock.reset();
      missionClock.startMission(FIXED_NOW_MS);
      missionClock.startCountdown(120, FIXED_NOW_MS + 60_000);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

      const published = [missionClock.getSnapshot()];
      for (const bad of hostile) {
        missionClock.startMission(bad);
        missionClock.startCountdown(bad, bad);
        missionClock.markLiftoff(bad);
        published.push(missionClock.getSnapshot());
      }
      expect(warn).toHaveBeenCalledTimes(9);
      warn.mockRestore();

      expect(published).toHaveLength(4);
      for (const s of published) {
        expect(Number.isFinite(s.metSeconds)).toBe(true);
        expect(s.tMinusSeconds === null || Number.isFinite(s.tMinusSeconds)).toBe(true);
        expect(s.epochMs === null || Number.isFinite(s.epochMs)).toBe(true);
        expect(s.liftoffAtMs === null || Number.isFinite(s.liftoffAtMs)).toBe(true);
      }
      // The healthy clock is the one still standing: refused writes never land.
      expect(missionClock.getSnapshot().liftoffAtMs).toBe(FIXED_NOW_MS + 60_000);
      expect(missionClock.getSnapshot().tMinusSeconds).toBe(60);
    });

    // SURVIVORS, unchanged in intent (2026-10-02 / W68): these two never
    // depended on a corrupt clock, so they are still valid — they are the
    // ACCEPTANCE half of the W67 contract. Both go red if the store starts
    // refusing legitimate input (a real negative T-, or a cold clock).
    it('keeps a real negative T- stamp — a finite value is never treated as absent', () => {
      missionClock.reset();
      missionClock.startCountdown(120, Date.now() + 120_000);
      render(<VoiceLoop />);

      transmit('STILL ON THE PAD');
      const entry = outLine('STILL ON THE PAD');
      expect(entry).toHaveLength(1);
      expect(Number.isFinite(entry[0]!.tMs)).toBe(true);
      expect(entry[0]!.tMs).toBeLessThan(0);
    });

    it('keeps the cold-clock (tSec === null) stamp at 0 — existing behaviour preserved', () => {
      missionClock.reset();
      render(<VoiceLoop />);

      transmit('COLD CLOCK');
      const entry = outLine('COLD CLOCK');
      expect(entry).toHaveLength(1);
      expect(entry[0]!.tMs).toBe(0);
    });
  });
});

/**
 * K3R-40 — the channel selector is an ARIA radiogroup: ONE tab stop with a
 * roving tabindex, arrow keys move the selection, Tab leaves the group.
 *
 * RED INPUT: the pre-fix markup renders the three role="radio" buttons with
 * NO tabIndex attribute at all, so every one of them is natively tabbable and
 * `getAttribute('tabindex')` is null for all three — `tabbable()` below finds
 * 0 where the pattern requires exactly 1, and no arrow key moves anything.
 */
describe('VoiceLoop TX phase is a polite live region (WCAG gap #1)', () => {
  it('announces Monitoring → Transmitting through role=status, without per-second chatter', () => {
    render(<VoiceLoop />);
    const phase = screen.getByTestId('vo-ptt-phase');
    expect(phase.getAttribute('role')).toBe('status');
    expect(phase.getAttribute('aria-live')).toBe('polite');
    expect(phase.getAttribute('aria-label')).toBe('Monitoring');
    expect(phase.textContent).toContain('Monitoring');

    // Key the mic via the transmit input (the same seam the K3R-40 block uses).
    const input = screen.getByTestId('vo-input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'GAP ONE CHECK' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    const tx = screen.getByTestId('vo-ptt-phase');
    expect(tx.textContent).toContain('TX');
    // The accessible name carries the phase transition; the visible countdown
    // number is presentation so AT never hears a per-second tick storm.
    expect(tx.getAttribute('aria-label')).toMatch(/^Transmitting, put to output range \d+ seconds$/);
    const visualCountdown = tx.querySelector('[aria-hidden="true"]');
    expect(visualCountdown, 'the visible TX countdown must be aria-hidden (no tick chatter)').not.toBeNull();
    expect(visualCountdown!.textContent).toContain('TX');
  });
});

describe('VoiceLoop channel radiogroup keyboard pattern (K3R-40)', () => {
  const CHANNEL_IDS = ['ag-primary', 'ag-backup', 'pad-intercom'];
  const group = () => screen.getByRole('radiogroup', { name: 'Loop channels' });
  const radio = (id: string) => screen.getByTestId(`vo-channel-${id}`);
  const tabbable = () =>
    CHANNEL_IDS.map((id) => radio(id)).filter((el) => el.getAttribute('tabindex') === '0');
  const checkedId = () => CHANNEL_IDS.find((id) => radio(id).getAttribute('aria-checked') === 'true');

  it('exposes exactly one tab stop, on the checked radio', () => {
    render(<VoiceLoop />);

    expect(CHANNEL_IDS.map((id) => radio(id))).toHaveLength(3);
    expect(tabbable()).toHaveLength(1);
    expect(tabbable()[0]).toBe(radio('ag-primary'));
    expect(radio('ag-primary').getAttribute('tabindex')).toBe('0');
    expect(radio('ag-backup').getAttribute('tabindex')).toBe('-1');
    expect(radio('pad-intercom').getAttribute('tabindex')).toBe('-1');
    expect(checkedId()).toBe('ag-primary');
  });

  it('ArrowRight moves the selection AND the focus, and the tab stop follows', () => {
    render(<VoiceLoop />);

    fireEvent.keyDown(group(), { key: 'ArrowRight' });
    expect(checkedId()).toBe('ag-backup');
    expect(document.activeElement).toBe(radio('ag-backup'));
    expect(radio('ag-backup').getAttribute('tabindex')).toBe('0');
    expect(radio('ag-primary').getAttribute('tabindex')).toBe('-1');
    expect(tabbable()).toHaveLength(1);
  });

  it('ArrowUp/ArrowDown are not dead keys on the horizontal row', () => {
    render(<VoiceLoop />);

    fireEvent.keyDown(group(), { key: 'ArrowDown' });
    expect(checkedId()).toBe('ag-backup');
    fireEvent.keyDown(group(), { key: 'ArrowDown' });
    expect(checkedId()).toBe('pad-intercom');
    fireEvent.keyDown(group(), { key: 'ArrowUp' });
    expect(checkedId()).toBe('ag-backup');
  });

  it('ArrowLeft wraps from the first channel to the last', () => {
    render(<VoiceLoop />);

    fireEvent.keyDown(group(), { key: 'ArrowLeft' });
    expect(checkedId()).toBe('pad-intercom');
    expect(document.activeElement).toBe(radio('pad-intercom'));
  });

  it('Home and End jump to the ends of the group', () => {
    render(<VoiceLoop />);

    fireEvent.keyDown(group(), { key: 'End' });
    expect(checkedId()).toBe('pad-intercom');
    fireEvent.keyDown(group(), { key: 'Home' });
    expect(checkedId()).toBe('ag-primary');
  });

  it('keeps native button semantics so Space/Enter still activate a radio', () => {
    render(<VoiceLoop />);
    const second = radio('ag-backup');

    // Plain <button type="button">: the browser still turns Space/Enter into a
    // click on the focused radio, which is what the old panel relied on.
    expect(second.tagName).toBe('BUTTON');
    expect(second.getAttribute('type')).toBe('button');
    expect(second.getAttribute('role')).toBe('radio');
    expect(second.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(second);
    expect(second.getAttribute('aria-checked')).toBe('true');
  });

  it('does not switch loops while the mic is keyed', () => {
    render(<VoiceLoop />);
    const input = screen.getByTestId('vo-input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'KEYED UP CHECK' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByTestId('vo-ptt-phase').textContent).toContain('TX');

    fireEvent.keyDown(group(), { key: 'ArrowRight' });
    expect(checkedId()).toBe('ag-primary');
  });
});
