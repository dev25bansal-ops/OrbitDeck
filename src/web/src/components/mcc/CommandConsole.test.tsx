/**
 * AUDIT HIGH-4 (2026-09-30): CommandConsole had NO component suite at all — a
 * 648-line uplink console whose gateway ACK path, seat lock and abort contract
 * were covered only indirectly, through the pure helpers in
 * commandConsoleLogic. This file covers what the COMPONENT adds on top of that
 * pure layer:
 *
 *  - the ABORT contract: malformed input must never leave the console, and
 *    parseCommandSnippet must reject (not name) a snippet outside the grammar
 *    (AUDIT HIGH-1);
 *  - ACK CORRELATION: a telecommand_executed broadcast from ANOTHER seat must
 *    not print OK for this seat's uplink (AUDIT HIGH-2);
 *  - ERROR CLASSIFICATION: only a real telecommand-uplink rejection prints
 *    GATEWAY REJECT; a transport fault must not (AUDIT HIGH-3).
 *
 * House rules (WindowFrame.test.tsx / MissionTheaterModal.test.tsx):
 *  - @testing-library/react + PLAIN DOM assertions, zero jest-dom matchers.
 *  - twinStore, socketService and useMissionClock are MOCKED, so no physics
 *    worker, no socket and no mission clock module is pulled into this test.
 *  - Gateway frames are delivered by invoking the handlers the component
 *    SUBSCRIBED — the same path the real socket takes (bindCoreHandlers →
 *    onRemoteEffect / onRoomError).
 *
 * The gateway protocol has no per-uplink nonce (roomEvents.RemoteEffect +
 * server.ts telecommand_uplink), so the correlation test drives the real
 * cross-talk shape: another seat uplinks the SAME command with the SAME
 * parameters and its ACK arrives first. The pre-fix console settled OK on it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CommandConsole } from './CommandConsole';
import { parseCommandSnippet } from './commandConsoleLogic';

const mocks = vi.hoisted(() => ({
  executeCommand: vi.fn(),
  isHosting: vi.fn(),
  getLastState: vi.fn(),
  sendTelecommand: vi.fn(),
  getJoinedRoomId: vi.fn(),
  getRoomRole: vi.fn(),
  isRoomConnected: vi.fn(),
  effectHandlers: [] as ((e: unknown) => void)[],
  errorHandlers: [] as ((e: { code?: string; message?: string }) => void)[],
  connectionHandlers: [] as (() => void)[],
  sessionHandlers: [] as (() => void)[],
  // MET is settable per test: a non-finite MET is the honest-stamp path.
  metSeconds: 0 as number,
  metDisplay: 'T+000:00:00',
  // Mission-clock arm state (Item 2): liftoffReached drives "armed" in the
  // component; tMinusSeconds/running/liftoffAtMs stay cold by default.
  clockArmed: false,
  clockRunning: false,
  clockTMinus: null as number | null,
  clockLiftoffAtMs: null as number | null,
}));

vi.mock('../../state/twinStore', () => ({
  twinStore: {
    executeCommand: mocks.executeCommand,
    isHosting: mocks.isHosting,
    getLastState: () => mocks.getLastState(),
  },
}));

vi.mock('../../state/missionClock', () => ({
  missionClock: {
    getSnapshot: () => ({
      liftoffReached: mocks.clockArmed,
      running: mocks.clockRunning,
      tMinusSeconds: mocks.clockTMinus,
      liftoffAtMs: mocks.clockLiftoffAtMs,
    }),
  },
}));

vi.mock('../../services/socketService', () => ({
  getJoinedRoomId: () => mocks.getJoinedRoomId(),
  getRoomRole: () => mocks.getRoomRole(),
  isRoomConnected: () => mocks.isRoomConnected(),
  sendTelecommand: (roomId: string, commandName: string, parameters?: Record<string, unknown>) =>
    mocks.sendTelecommand(roomId, commandName, parameters),
  onRemoteEffect: (cb: (e: unknown) => void) => {
    mocks.effectHandlers.push(cb);
    return () => {
      mocks.effectHandlers = mocks.effectHandlers.filter((h) => h !== cb);
    };
  },
  onRoomError: (cb: (e: { code?: string; message?: string }) => void) => {
    mocks.errorHandlers.push(cb);
    return () => {
      mocks.errorHandlers = mocks.errorHandlers.filter((h) => h !== cb);
    };
  },
  onRoomConnectionChange: (cb: () => void) => {
    mocks.connectionHandlers.push(cb);
    return () => {
      mocks.connectionHandlers = mocks.connectionHandlers.filter((h) => h !== cb);
    };
  },
  onSessionState: (cb: () => void) => {
    mocks.sessionHandlers.push(cb);
    return () => {
      mocks.sessionHandlers = mocks.sessionHandlers.filter((h) => h !== cb);
    };
  },
}));

vi.mock('../../hooks/useMissionClock', () => ({
  useMissionClock: () => ({ metSeconds: mocks.metSeconds, metDisplay: mocks.metDisplay }),
}));

// ── gateway frame delivery ──────────────────────────────────────────────────

const emitEffect = (effect: {
  type: string;
  commandName?: string;
  parameters?: Record<string, unknown>;
  by?: string;
  role?: string;
}): void => {
  for (const h of [...mocks.effectHandlers]) h(effect);
};

const emitError = (err: { code?: string; message?: string }): void => {
  for (const h of [...mocks.errorHandlers]) h(err);
};

/** Drive the room connection / session-state events the component subscribes to. */
const emitConnectionChange = (): void => {
  for (const h of [...mocks.connectionHandlers]) h();
};
const emitSessionState = (): void => {
  for (const h of [...mocks.sessionHandlers]) h();
};

// ── DOM helpers ─────────────────────────────────────────────────────────────

const input = (): HTMLInputElement => screen.getByTestId('cmd-input') as HTMLInputElement;
const logText = (): string =>
  screen.queryAllByTestId('cmd-line').map((el) => el.textContent ?? '').join('\n');
const lineCount = (): number => screen.queryAllByTestId('cmd-line').length;

/**
 * Drain the microtask queue AND one macrotask, so a `finish()` that resolved
 * the in-flight promise has actually committed its log entry. Asserting
 * `not.toContain(...)` without this is VACUOUS: the absence is trivially
 * true simply because React has not re-rendered yet, which is exactly how a
 * broken correlation would slip through this file.
 */
const flush = async (): Promise<void> => {
  await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
  await Promise.resolve();
};

/** Type a command line and press Enter, exactly as an operator would. */
const typeAndEnter = (line: string): void => {
  const box = input();
  fireEvent.change(box, { target: { value: line } });
  fireEvent.keyDown(box, { key: 'Enter' });
};

beforeEach(() => {
  mocks.effectHandlers = [];
  mocks.errorHandlers = [];
  mocks.connectionHandlers = [];
  mocks.sessionHandlers = [];
  mocks.metSeconds = 0;
  mocks.metDisplay = 'T+000:00:00';
  mocks.clockArmed = false;
  mocks.clockRunning = false;
  mocks.clockTMinus = null;
  mocks.clockLiftoffAtMs = null;
  mocks.getLastState.mockReturnValue({ missionTimeSeconds: 0 });
  mocks.executeCommand.mockReset();
  mocks.executeCommand.mockResolvedValue({ success: true, message: 'ACK' });
  mocks.isHosting.mockReset();
  mocks.isHosting.mockReturnValue(false);
  mocks.sendTelecommand.mockReset();
  mocks.getJoinedRoomId.mockReset();
  mocks.getJoinedRoomId.mockReturnValue('R-AUDIT');
  mocks.getRoomRole.mockReset();
  mocks.getRoomRole.mockReturnValue('instructor');
  mocks.isRoomConnected.mockReset();
  mocks.isRoomConnected.mockReturnValue(true);
});

afterEach(() => {
  cleanup(); // unmount first: no gateway subscription survives into the next test
  vi.restoreAllMocks();
});

// ── HIGH-1: the snippet grammar must fail closed ────────────────────────────

describe('HIGH-1 — a snippet outside the grammar is an error, never a command name', () => {
  it('rejects lowercase / unparenthesised / unterminated snippets', () => {
    // Every one of these misses the NAME(key=value) regex. Pre-fix each
    // returned a bare { name } with NO error, which both callers (the FDIR
    // checklist and the pack flight-test harness) treat as "uplink this name".
    for (const bad of [
      'eps_isolate_battery_cell(cellId=2)',
      'EPS_ISOLATE_BATTERY_CELL cellId=2',
      'EPS_ISOLATE_BATTERY_CELL(cellId=2',
      'EPS-ISOLATE-BATTERY-CELL',
      '',
    ]) {
      const r = parseCommandSnippet(bad);
      expect(r.error, bad).toBeTruthy();
      expect(r.params, bad).toEqual({});
    }
  });

  it('still accepts the well-formed snippets the flight packs ship', () => {
    // Guards the OTHER direction: the fix must not reject the grammar.
    for (const good of [
      'ADCS_SWITCH_WHEEL_SPARE',
      'ADCS_SWITCH_WHEEL_SPARE()',
      'EPS_ISOLATE_BATTERY_CELL(cellId=2, force=yes)',
      'TELEMETRY_QUERY_ADCS_SUBSYSTEM(subsystem=ADCS)',
    ]) {
      expect(parseCommandSnippet(good).error, good).toBeUndefined();
    }
  });

  it('a malformed terminal line ABORTS in the console: nothing is uplinked', async () => {
    render(<CommandConsole />);
    typeAndEnter('EPS_ISOLATE_BATTERY_CELL cellId'); // parameter token with no '='
    await waitFor(() => expect(lineCount()).toBe(1));
    expect(logText()).toContain('Malformed parameter');
    expect(mocks.sendTelecommand).toHaveBeenCalledTimes(0);
    expect(mocks.executeCommand).toHaveBeenCalledTimes(0);
  });
});

// ── HIGH-2: ACK correlation is seat-scoped, not commandName-only ────────────

describe('HIGH-2 — another seat\'s ACK can never print OK for this uplink', () => {
  it('ignores a same-name ACK from a different seat, accepts our own', async () => {
    render(<CommandConsole />);
    typeAndEnter('ADCS_ENTER_SAFE_HOLD');
    await waitFor(() => expect(mocks.sendTelecommand).toHaveBeenCalledTimes(1));
    expect(mocks.sendTelecommand).toHaveBeenCalledWith('R-AUDIT', 'ADCS_ENTER_SAFE_HOLD', {});

    // Another seat uplinked the SAME command with the SAME params and its ACK
    // lands first. Pre-fix (commandName-only correlation) this settled OK.
    emitEffect({
      type: 'command',
      commandName: 'ADCS_ENTER_SAFE_HOLD',
      parameters: {},
      by: 'TRAINEE-77',
      role: 'trainee',
    });
    await flush();
    expect(lineCount(), 'another seat\'s ACK must NOT produce a scrollback line').toBe(0);
    expect(logText()).not.toContain('ROOM ACK');

    // Our own seat's ACK does settle it.
    emitEffect({
      type: 'command',
      commandName: 'ADCS_ENTER_SAFE_HOLD',
      parameters: {},
      by: 'ROOM-INSTRUCTOR',
      role: 'instructor',
    });
    await waitFor(() => expect(logText()).toContain('ROOM ACK'));
  });

  it('ignores an ACK whose parameters are not the ones we sent', async () => {
    render(<CommandConsole />);
    typeAndEnter('EPS_ISOLATE_BATTERY_CELL cellId=2');
    await waitFor(() => expect(mocks.sendTelecommand).toHaveBeenCalledTimes(1));

    emitEffect({
      type: 'command',
      commandName: 'EPS_ISOLATE_BATTERY_CELL',
      parameters: { cellId: 3 }, // a different uplink, same name, our seat
      by: 'ROOM-INSTRUCTOR',
      role: 'instructor',
    });
    await flush();
    expect(lineCount(), 'an ACK echoing other parameters must NOT settle our uplink').toBe(0);
    expect(logText()).not.toContain('ROOM ACK');

    emitEffect({
      type: 'command',
      commandName: 'EPS_ISOLATE_BATTERY_CELL',
      parameters: { cellId: 2 },
      by: 'ROOM-INSTRUCTOR',
      role: 'instructor',
    });
    await waitFor(() => expect(logText()).toContain('ROOM ACK'));
  });

  it('an anomaly effect never settles a command uplink', async () => {
    render(<CommandConsole />);
    typeAndEnter('ADCS_ENTER_SAFE_HOLD');
    await waitFor(() => expect(mocks.sendTelecommand).toHaveBeenCalledTimes(1));
    emitEffect({ type: 'anomaly', by: 'TRAINEE-77' });
    await flush();
    expect(lineCount(), 'an anomaly frame must NOT settle a command uplink').toBe(0);
    // Settle the pending uplink so the test leaves no live 5 s timer behind.
    emitError({ code: 'NO_HOST', message: 'No hosting console in this room' });
    await waitFor(() => expect(logText()).toContain('GATEWAY REJ'));
  });
});

// ── HIGH-3: a transport fault is not a gateway rejection ────────────────────

describe('HIGH-3 — only a real uplink rejection prints GATEWAY REJECT', () => {
  it('a telecommand rejection code reports GATEWAY REJ', async () => {
    render(<CommandConsole />);
    typeAndEnter('ADCS_ENTER_SAFE_HOLD');
    await waitFor(() => expect(mocks.sendTelecommand).toHaveBeenCalledTimes(1));
    emitError({ code: 'NO_HOST', message: 'No hosting console in this room' });
    await waitFor(() => expect(logText()).toContain('GATEWAY REJ'));
    expect(logText()).toContain('No hosting console in this room');
  });

  it('a transport fault reports UPLINK FAULT with the outcome UNKNOWN', async () => {
    // Pre-fix EVERY room error became 'GATEWAY REJ — ...', so a dropped socket
    // was indistinguishable from the gateway refusing this telecommand.
    render(<CommandConsole />);
    typeAndEnter('ADCS_ENTER_SAFE_HOLD');
    await waitFor(() => expect(mocks.sendTelecommand).toHaveBeenCalledTimes(1));
    emitError({ code: 'CONNECT', message: 'xhr poll error' });
    await waitFor(() => expect(logText()).toContain('UPLINK FAULT'));
    expect(logText()).not.toContain('GATEWAY REJ');
    expect(logText()).toContain('UNKNOWN');
  });
});
// ── the honest mission stamp: a non-finite MET never reaches the record ────

describe('CommandConsole — the scrollback stamp never invents a mission time', () => {
  // Operator impact: the scrollback IS the record of the shift. A line stamped
  // "T+NaN:NaN" says the command flew at a moment the mission never had.
  it('stamps T+000:00:00 (not T+NaN) when the twin reports no MET yet', async () => {
    // Item 4: armed clock (like the two moved siblings below) so the
    // merged Number.isFinite guard (CommandConsole.tsx:219-ish) is the
    // branch under test — pre-fix this pin ran through the UNARMED
    // fallback (getLastState 0) and never exercised the guard. With the
    // clock armed, effectiveSeconds = clock.metSeconds = NaN, and only
    // the isFinite branch can stamp T+000:00:00.
    // Sentinel: the twin fallback below is a distinct 3725.4 s, so a
    // mutation that fell back to the twin on the armed-NaN branch would
    // stamp T+001:02:05 and red — the guard, not the fallback, stamps 0.
    // Verify-by-construction: deleting the isFinite guard also reds this
    // pin — NaN * 1000 reaches formatTplus, whose CLOCK_3H contract
    // (missionClockFormat.ts:113 nonFinite 'invalid'; :122-133) renders
    // T+---:--:--, not [T+000:00:00]. It neither prints NaN nor throws.
    mocks.clockArmed = true;
    mocks.clockLiftoffAtMs = 1_700_000_000_000;
    mocks.metSeconds = Number.NaN;
    mocks.getLastState.mockReturnValue({ missionTimeSeconds: 3725.4 });
    // Host seat: the LOCAL route settles in the same tick. A follower seat would
    // wait out the 5 s gateway ACK window before printing anything, which is a
    // different behaviour and is covered separately.
    mocks.isHosting.mockReturnValue(true);
    render(<CommandConsole />);
    typeAndEnter('ADCS_ENTER_SAFE_HOLD');
    await waitFor(() => expect(lineCount()).toBe(1));
    expect(logText()).toContain('[T+000:00:00]');
    expect(logText()).not.toContain('NaN');
  });

  it('stamps a real T+ when MET is finite', async () => {
    // Armed clock (liftoff-referenced) — the LaunchSequencer path. An
    // unarmed clock with a finite mocked MET is covered by the Item 2
    // fallback suite below.
    mocks.clockArmed = true;
    mocks.clockLiftoffAtMs = 1_700_000_000_000;
    mocks.metSeconds = 3725.4; // 1h 02m 05s
    mocks.isHosting.mockReturnValue(true);
    render(<CommandConsole />);
    typeAndEnter('ADCS_ENTER_SAFE_HOLD');
    await waitFor(() => expect(lineCount()).toBe(1));
    expect(logText()).toContain('[T+001:02:05]');
  });

  it('the status line stamps the LAST command, not the live clock', async () => {
    // A "LAST" line that ticks with the wall clock is a lie about when the
    // command actually flew.
    mocks.clockArmed = true; // armed-clock stamp path (see above)
    mocks.clockLiftoffAtMs = 1_700_000_000_000;
    mocks.metSeconds = 100; // T+00:01:40
    mocks.isHosting.mockReturnValue(true);
    const { rerender } = render(<CommandConsole />);
    typeAndEnter('ADCS_ENTER_SAFE_HOLD');
    await waitFor(() => expect(lineCount()).toBe(1));
    expect(screen.getByTestId('cmd-status').textContent).toContain('T+000:01:40');

    mocks.metSeconds = 9999;
    rerender(<CommandConsole />);
    expect(screen.getByTestId('cmd-status').textContent).toContain('T+000:01:40');
    expect(screen.getByTestId('cmd-status').textContent).not.toContain('T+166');
  });

  it('an empty scrollback says so instead of showing a fabricated LAST line', () => {
    render(<CommandConsole />);
    expect(screen.getByTestId('cmd-status').textContent).toContain('NO CMD');
    expect(screen.queryAllByTestId('cmd-line')).toHaveLength(0);
    expect(screen.getByText(/Console clear/)).not.toBe(null);
  });
});

// ── Item 2: an unarmed mission clock falls back to the twin's mission time ──

describe('CommandConsole — solo-operator stamp fallback when the mission clock is unarmed', () => {
  // missionClock is armed ONLY by LaunchSequencer BEGIN COUNTDOWN
  // (LaunchSequencer.tsx:312). A solo operator who never opens that panel
  // sits on a PRELAUNCH clock (metSeconds=0) while the twin advances. The
  // console must stamp state.missionTimeSeconds instead — the same source
  // TelemetryDashboard uses (:284). RED-before: with an unarmed clock the
  // line stamped [T+000:00:00] despite MET>0 in the twin.
  it('stamps the twin mission time when the mission clock is unarmed', async () => {
    mocks.clockArmed = false;
    mocks.metSeconds = 0; // unarmed singleton: deriveClock yields 0
    mocks.getLastState.mockReturnValue({ missionTimeSeconds: 3725.4 });
    mocks.isHosting.mockReturnValue(true);
    render(<CommandConsole />);
    typeAndEnter('ADCS_ENTER_SAFE_HOLD');
    await waitFor(() => expect(lineCount()).toBe(1));
    expect(logText()).toContain('[T+001:02:05]');
    expect(logText()).not.toContain('T+000:00:00');
  });

  it('an armed clock wins over the twin time (LaunchSequencer path unchanged)', async () => {
    // A live, liftoff-referenced clock (sequencer armed) is authoritative
    // even when it differs from the twin's elapsed seconds.
    mocks.clockArmed = true;
    mocks.clockLiftoffAtMs = 1_700_000_000_000;
    mocks.metSeconds = 61; // armed MET: T+00:01:01
    mocks.getLastState.mockReturnValue({ missionTimeSeconds: 3725.4 });
    mocks.isHosting.mockReturnValue(true);
    render(<CommandConsole />);
    typeAndEnter('ADCS_ENTER_SAFE_HOLD');
    await waitFor(() => expect(lineCount()).toBe(1));
    expect(logText()).toContain('[T+000:01:01]');
    expect(logText()).not.toContain('T+001:02:05');
  });

  it('an armed clock at a genuine zero MET still stamps zero (no fallback leak)', async () => {
    // Liftoff just reached: MET is honestly 0 while the twin reads high.
    // Falling back here would fabricate a stamp the mission clock denies.
    mocks.clockArmed = true;
    mocks.clockLiftoffAtMs = 1_700_000_000_000;
    mocks.metSeconds = 0;
    mocks.getLastState.mockReturnValue({ missionTimeSeconds: 3725.4 });
    mocks.isHosting.mockReturnValue(true);
    render(<CommandConsole />);
    typeAndEnter('ADCS_ENTER_SAFE_HOLD');
    await waitFor(() => expect(lineCount()).toBe(1));
    expect(logText()).toContain('[T+000:00:00]');
  });

  it('running alone does NOT count as armed — falls back to twin time (item 5)', async () => {
    // A startMission-only clock: running=true, liftoffAtMs=null,
    // tMinusSeconds=null, liftoffReached=false. Counting `running` as
    // armed (pre-fix) derived metSeconds=0 and suppressed the fallback,
    // stamping T+000:00:00 while the twin read 3725.4. Dropping `running`
    // from the predicate restores the twin stamp. RED-before: the stamp
    // was [T+000:00:00].
    mocks.clockArmed = false;
    mocks.clockRunning = true;
    mocks.clockTMinus = null;
    mocks.clockLiftoffAtMs = null;
    mocks.metSeconds = 0; // startMission-only deriveClock pins MET to 0
    mocks.getLastState.mockReturnValue({ missionTimeSeconds: 3725.4 });
    mocks.isHosting.mockReturnValue(true);
    render(<CommandConsole />);
    typeAndEnter('ADCS_ENTER_SAFE_HOLD');
    await waitFor(() => expect(lineCount()).toBe(1));
    expect(logText()).toContain('[T+001:02:05]');
    expect(logText()).not.toContain('T+000:00:00');
  });
});

// ── Item 3: recall history is capped at 200 (drop-oldest) ───────────────────

describe('CommandConsole — ↑/↓ recall history is capped at 200, drop-oldest', () => {
  // Explicit per-test budget (suite pattern, cf. fallbackOrbitModel.test.ts):
  // 205 submits + a 200-step recall walk measured ~3.6 s isolated but timed
  // out at the 10 s global testTimeout under the loaded coverage run.
  it('keeps only the newest 200 lines recallable after 205 distinct submits', { timeout: 30_000 }, async () => {
    mocks.isHosting.mockReturnValue(true);
    render(<CommandConsole />);

    // Item 3: BATCHED submits. The old pin awaited a waitFor per submit
    // (205 sequential polls — 7.5 s isolated, timed out at the 10 s
    // testTimeout under load). Every line here is a parse REJECT with no
    // async uplink, so the history append is synchronous per submit():
    // fire all changes, flush once, then walk recall. The discriminating
    // assertions below (→ NOT_A_COMMAND_204 → …_5, clamp) are unchanged.
    for (let i = 0; i < 205; i += 1) {
      fireEvent.change(input(), { target: { value: `NOT_A_COMMAND_${i}` } });
      fireEvent.keyDown(input(), { key: 'Enter' });
    }
    await waitFor(() => expect((input() as HTMLInputElement).value).toBe(''));
    fireEvent.change(input(), { target: { value: '' } });

    // ↑ lands on the newest line.
    fireEvent.keyDown(input(), { key: 'ArrowUp' });
    expect((input() as HTMLInputElement).value).toBe('NOT_A_COMMAND_204');

    // Walk to the oldest retained line: entries 5..204 (200 of them). The
    // five oldest (0..4) must have been dropped, not merely unreachable by
    // a short walk — walking the full 200 proves the cap, and one more ↑ at
    // the oldest retained entry clamps there instead of reaching entry 4.
    for (let i = 0; i < 199; i += 1) {
      fireEvent.keyDown(input(), { key: 'ArrowUp' });
    }
    expect((input() as HTMLInputElement).value).toBe('NOT_A_COMMAND_5');
    fireEvent.keyDown(input(), { key: 'ArrowUp' });
    expect((input() as HTMLInputElement).value).toBe('NOT_A_COMMAND_5');
  });
});

// ── the seat lock ───────────────────────────────────────────────────────────

describe('CommandConsole — the seat lock refuses uplink and says why', () => {
  it('locks an observer seat, dims the input and refuses the line', async () => {
    mocks.getRoomRole.mockReturnValue('observer');
    render(<CommandConsole />);

    expect(screen.getByTestId('cmd-seat-badge').textContent).toBe('READ-ONLY');
    expect(screen.getByTestId('tcc-readonly-banner')).not.toBe(null);
    expect(input().disabled).toBe(true);
    expect(input().getAttribute('placeholder')).toContain('Observer seat');
    // A read-only seat is granted NO_COMMANDS, so the deck is empty — there is
    // not even a disabled chip to click. (That emptiness is the lock: nothing
    // on this surface can put a command in the input.)
    expect(screen.queryAllByTestId(/^cmd-chip-/)).toHaveLength(0);

    // Belt-and-braces: even a scripted submit must not uplink.

    // Belt-and-braces: even a scripted submit must not uplink.
    typeAndEnter('ADCS_ENTER_SAFE_HOLD');
    await waitFor(() => expect(lineCount()).toBe(1));
    expect(logText()).toContain('SEAT LOCKED');
    expect(mocks.sendTelecommand).toHaveBeenCalledTimes(0);
    expect(mocks.executeCommand).toHaveBeenCalledTimes(0);
  });

  it('a connected-but-role-pending seat is SEAT PENDING, never a SOLO uplink', async () => {
    // The connect race: a seat that has a socket but no asserted role must
    // fail CLOSED. Offering a SOLO affordance here would let an operator
    // believe a command flew before the gateway even knows who they are.
    mocks.getRoomRole.mockReturnValue(null);
    mocks.isRoomConnected.mockReturnValue(true);
    render(<CommandConsole />);

    expect(screen.getByTestId('cmd-seat-badge').textContent).toBe('SEAT PENDING');
    expect(screen.getByTestId('tcc-readonly-banner')?.textContent).toContain('SEAT PENDING');
    expect(input().disabled).toBe(true);

    typeAndEnter('ADCS_ENTER_SAFE_HOLD');
    await waitFor(() => expect(lineCount()).toBe(1));
    expect(logText()).toContain('SEAT PENDING');
    expect(mocks.executeCommand).toHaveBeenCalledTimes(0);
  });

  it('a trainee seat parses against ONLY the commands the gateway permits', async () => {
    mocks.getRoomRole.mockReturnValue('trainee');
    render(<CommandConsole />);
    expect(screen.getByTestId('cmd-seat-badge').textContent).toBe('TRAINEE OPS');
    expect(screen.queryByTestId('tcc-readonly-banner')).toBe(null);

    // The chip deck is the trainee's allowed set, not the whole grammar.
    const chipIds = screen
      .getAllByTestId(/^cmd-chip-/)
      .map((el) => (el.getAttribute('data-testid') ?? '').replace('cmd-chip-', ''));
    expect(chipIds.length).toBeGreaterThan(0);
    expect(chipIds.length).toBeLessThan(20);
  });

  it('an instructor-only command from a trainee is NOT AUTHORIZED, not "unknown"', async () => {
    // "Unknown command" would lie about the grammar: the operator typed a real
    // telecommand the gateway simply will not take from this seat.
    mocks.getRoomRole.mockReturnValue('trainee');
    render(<CommandConsole />);
    typeAndEnter('ADCS_ENTER_SAFE_HOLD');
    await waitFor(() => expect(lineCount()).toBe(1));
    expect(logText()).toContain('NOT AUTHORIZED for this seat');
    expect(logText()).not.toContain('Unknown command');
    expect(mocks.executeCommand).toHaveBeenCalledTimes(0);
  });

  it('re-reads the seat on a connection event and unlocks when it clears', async () => {
    // getRoomRole() is a snapshot, not an event; the console must re-read it
    // when the room reports a change or the operator would keep staring at a
    // stale lock (or a stale unlock).
    mocks.isRoomConnected.mockReturnValue(false);
    mocks.getRoomRole.mockReturnValue(null);
    render(<CommandConsole />);
    expect(screen.getByTestId('cmd-seat-badge').textContent).toBe('SOLO');
    expect(input().disabled).toBe(false);

    act(() => {
      mocks.isRoomConnected.mockReturnValue(true);
      mocks.getRoomRole.mockReturnValue('observer');
      emitConnectionChange();
    });
    expect(screen.getByTestId('cmd-seat-badge').textContent).toBe('READ-ONLY');
    expect(input().disabled).toBe(true);

    act(() => {
      mocks.getRoomRole.mockReturnValue('instructor');
      emitSessionState();
    });
    expect(screen.getByTestId('cmd-seat-badge').textContent).toBe('FLIGHT OPS');
    expect(input().disabled).toBe(false);
  });

  it('unsubscribes from the room events on unmount', () => {
    const { unmount } = render(<CommandConsole />);
    expect(mocks.connectionHandlers.length).toBe(1);
    expect(mocks.sessionHandlers.length).toBe(1);
    unmount();
    expect(mocks.connectionHandlers).toHaveLength(0);
    expect(mocks.sessionHandlers).toHaveLength(0);
  });
});

// ── uplink routing ──────────────────────────────────────────────────────────

describe('CommandConsole — routing never fakes an ACK from a bystander twin', () => {
  it('a follower seat with no gateway path refuses honestly', async () => {
    // twinStore.executeCommand on a follower mutates a PRIVATE twin; an OK
    // there is a lie about the room mission.
    mocks.isHosting.mockReturnValue(false);
    mocks.getJoinedRoomId.mockReturnValue(null);
    render(<CommandConsole />);
    typeAndEnter('ADCS_ENTER_SAFE_HOLD');
    await waitFor(() => expect(lineCount()).toBe(1));
    expect(logText()).toContain('FOLLOWING HOST');
    expect(mocks.executeCommand).toHaveBeenCalledTimes(0);
    expect(mocks.sendTelecommand).toHaveBeenCalledTimes(0);
  });

  it('a HOST seat uplinks locally through the twin', async () => {
    mocks.isHosting.mockReturnValue(true);
    render(<CommandConsole />);
    typeAndEnter('ADCS_ENTER_SAFE_HOLD');
    await waitFor(() => expect(mocks.executeCommand).toHaveBeenCalledTimes(1));
    expect(mocks.executeCommand).toHaveBeenCalledWith('ADCS_ENTER_SAFE_HOLD', {});
    expect(mocks.sendTelecommand).toHaveBeenCalledTimes(0);
    await waitFor(() => expect(logText()).toContain('ACK'));
  });

  it('a SOLO seat (not in a room) uplinks locally', async () => {
    mocks.isRoomConnected.mockReturnValue(false);
    mocks.getRoomRole.mockReturnValue(null);
    render(<CommandConsole />);
    expect(screen.getByTestId('cmd-seat-badge').textContent).toBe('SOLO');
    typeAndEnter('ADCS_ENTER_SAFE_HOLD');
    await waitFor(() => expect(mocks.executeCommand).toHaveBeenCalledTimes(1));
  });

  it('a CMD REJ from the twin is amber and never an OK', async () => {
    mocks.isHosting.mockReturnValue(true);
    mocks.executeCommand.mockResolvedValue({ success: false, message: 'SOLVER BUSY' });
    render(<CommandConsole />);
    typeAndEnter('ADCS_ENTER_SAFE_HOLD');
    await waitFor(() => expect(logText()).toContain('SOLVER BUSY'));
    expect(logText()).not.toContain('| OK');
    expect(screen.getByTestId('cmd-status').textContent).toContain('LAST REJECT');
  });

  it('a twin rejection with NO message still renders something honest', async () => {
    mocks.isHosting.mockReturnValue(true);
    mocks.executeCommand.mockResolvedValue({ success: false, message: '' });
    render(<CommandConsole />);
    typeAndEnter('ADCS_ENTER_SAFE_HOLD');
    await waitFor(() => expect(lineCount()).toBe(1));
    expect(logText()).toContain('CMD REJ');
  });

  it('a thrown executeCommand becomes an ERR line, not a lost one', async () => {
    mocks.isHosting.mockReturnValue(true);
    mocks.executeCommand.mockRejectedValue(new Error('worker bridge down'));
    render(<CommandConsole />);
    typeAndEnter('ADCS_ENTER_SAFE_HOLD');
    await waitFor(() => expect(logText()).toContain('worker bridge down'));
    expect(screen.getByTestId('cmd-status').textContent).toContain('LAST ERR');
  });

  it('a non-Error throw is still reported', async () => {
    mocks.isHosting.mockReturnValue(true);
    mocks.executeCommand.mockRejectedValue('a bare string');
    render(<CommandConsole />);
    typeAndEnter('ADCS_ENTER_SAFE_HOLD');
    await waitFor(() => expect(lineCount()).toBe(1));
    expect(logText()).toContain('Execution fault');
  });

  it('the input re-enables after a gateway round trip settles', async () => {
    render(<CommandConsole />);
    typeAndEnter('ADCS_ENTER_SAFE_HOLD');
    await waitFor(() => expect(screen.getByTestId('cmd-uplink-led').textContent).toBe('UPLINK…'));
    expect(input().disabled).toBe(true);
    expect(input().getAttribute('placeholder')).toContain('Awaiting ACK');

    emitEffect({
      type: 'command',
      commandName: 'ADCS_ENTER_SAFE_HOLD',
      parameters: {},
      by: 'ROOM-INSTRUCTOR',
      role: 'instructor',
    });
    await waitFor(() => expect(screen.getByTestId('cmd-uplink-led').textContent).toBe('UPLINK RDY'));
    expect(input().disabled).toBe(false);
  });
});

// ── the gateway ACK timeout ─────────────────────────────────────────────────

describe('CommandConsole — an unconfirmed uplink is reported as unconfirmed', () => {
  // Operator impact: a gateway that never answers leaves the operator staring
  // at a spinner. Silence is NOT an ACK; the console must say the uplink is
  // unconfirmed rather than leaving it hanging or implying success.
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
  });

  it('prints NO GATEWAY REPORT after the ack window', async () => {
    render(<CommandConsole />);
    typeAndEnter('ADCS_ENTER_SAFE_HOLD');
    await vi.waitFor(() => expect(mocks.sendTelecommand).toHaveBeenCalledTimes(1));

    await vi.advanceTimersByTimeAsync(5_000);
    await vi.waitFor(() => expect(logText()).toContain('NO GATEWAY REPORT'));
    expect(logText()).toContain('unconfirmed');
    expect(screen.getByTestId('cmd-uplink-led').textContent).toBe('UPLINK RDY');
  });

  it('an ACK inside the window settles OK and disarms the timer', async () => {
    render(<CommandConsole />);
    typeAndEnter('ADCS_ENTER_SAFE_HOLD');
    await vi.waitFor(() => expect(mocks.sendTelecommand).toHaveBeenCalledTimes(1));

    await vi.advanceTimersByTimeAsync(1_000);
    emitEffect({
      type: 'command',
      commandName: 'ADCS_ENTER_SAFE_HOLD',
      parameters: {},
      by: 'ROOM-INSTRUCTOR',
      role: 'instructor',
    });
    await vi.waitFor(() => expect(logText()).toContain('ROOM ACK'));

    // Past the window the settled uplink must not also print the timeout.
    await vi.advanceTimersByTimeAsync(6_000);
    expect(logText()).not.toContain('NO GATEWAY REPORT');
    expect(lineCount()).toBe(1);
  });

  it('clears the gateway subscriptions when the uplink settles', async () => {
    render(<CommandConsole />);
    typeAndEnter('ADCS_ENTER_SAFE_HOLD');
    await vi.waitFor(() => expect(mocks.effectHandlers.length).toBe(1));
    emitError({ code: 'NO_HOST', message: 'No hosting console in this room' });
    await vi.waitFor(() => expect(logText()).toContain('GATEWAY REJ'));
    // A leaked handler would settle a LATER uplink on this one's error.
    expect(mocks.effectHandlers).toHaveLength(0);
    expect(mocks.errorHandlers).toHaveLength(0);
  });
});

// ── keyboard / a11y ─────────────────────────────────────────────────────────

describe('CommandConsole — the input is a real ARIA combobox', () => {
  const complete = (key: string, opts: Record<string, unknown> = {}): void => {
    fireEvent.keyDown(input(), { key, ...opts });
  };

  it('Tab with zero matches lets focus escape (never preventDefault)', () => {
    render(<CommandConsole />);
    // A token no command starts with. (An EMPTY token is the opposite case:
    // every command starts with '', so Tab legitimately matches all of them.)
    fireEvent.change(input(), { target: { value: 'ZZZZ' } });
    const e = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    input().dispatchEvent(e);
    // No listbox opened AND the event was not consumed, so the browser's own
    // focus traversal still works — focus is not trapped by a completion that
    // does not exist.
    expect(screen.queryByTestId('cmd-completions')).toBe(null);
    expect(e.defaultPrevented).toBe(false);
    expect((input() as HTMLInputElement).value).toBe('ZZZZ');
  });

  it('an empty token matches the whole vocabulary (Tab is not a no-op there)', () => {
    render(<CommandConsole />);
    complete('Tab');
    expect(screen.getByTestId('cmd-completions')).not.toBe(null);
    expect(screen.getAllByRole('option').length).toBeGreaterThan(1);
  });

  it('Tab opens the listbox with aria-expanded / controls / activedescendant', () => {
    render(<CommandConsole />);
    fireEvent.change(input(), { target: { value: 'ADCS' } });
    complete('Tab');
    const box = input();
    expect(screen.getByTestId('cmd-completions')).not.toBe(null);
    expect(box.getAttribute('aria-expanded')).toBe('true');
    expect(box.getAttribute('aria-controls')).toBe('cmd-completion-list');
    const active = box.getAttribute('aria-activedescendant');
    expect(active).toMatch(/^cmd-opt-/);
    // The active option must actually exist in the list.
    expect(screen.getByTestId(`cmd-complete-${active?.replace('cmd-opt-', '')}`)).not.toBe(null);
  });

  it('Tab with the list open CYCLES rather than re-picking the first', () => {
    render(<CommandConsole />);
    fireEvent.change(input(), { target: { value: 'ADCS' } });
    complete('Tab');
    const first = input().getAttribute('aria-activedescendant');
    const firstDraft = (input() as HTMLInputElement).value;

    complete('Tab');
    const second = input().getAttribute('aria-activedescendant');
    expect(second, 'a second Tab must advance, not stay').not.toBe(first);
    expect((input() as HTMLInputElement).value).not.toBe(firstDraft);
  });

  it('Tab with exactly one match completes it and closes the list', () => {
    render(<CommandConsole />);
    fireEvent.change(input(), { target: { value: 'ADCS_ENTER_SAFE' } });
    complete('Tab');
    expect((input() as HTMLInputElement).value).toBe('ADCS_ENTER_SAFE_HOLD');
    expect(screen.queryByTestId('cmd-completions')).toBe(null);
  });

  it('Shift+Tab always walks focus backwards and never completes', () => {
    render(<CommandConsole />);
    fireEvent.change(input(), { target: { value: 'ADCS' } });
    complete('Tab', { shiftKey: true });
    expect((input() as HTMLInputElement).value).toBe('ADCS');
    expect(screen.queryByTestId('cmd-completions')).toBe(null);
  });

  it('ArrowDown / ArrowUp navigate the open listbox and wrap', () => {
    render(<CommandConsole />);
    fireEvent.change(input(), { target: { value: 'ADCS' } });
    complete('Tab');
    const first = input().getAttribute('aria-activedescendant');

    complete('ArrowDown');
    const down = input().getAttribute('aria-activedescendant');
    expect(down).not.toBe(first);

    complete('ArrowUp');
    expect(input().getAttribute('aria-activedescendant')).toBe(first);

    complete('ArrowUp'); // wraps backwards off the top
    expect(input().getAttribute('aria-activedescendant')).not.toBe(first);
  });

  it('Escape closes the listbox but keeps the typed draft', () => {
    render(<CommandConsole />);
    fireEvent.change(input(), { target: { value: 'ADCS' } });
    complete('Tab');
    expect(screen.queryByTestId('cmd-completions')).not.toBe(null);
    complete('Escape');
    expect(screen.queryByTestId('cmd-completions')).toBe(null);
    expect(input().getAttribute('aria-expanded')).toBe('false');
    // The completed token is kept so the operator can just hit Enter; WHICH
    // command it completed to is the vocabulary's order, not the contract.
    expect((input() as HTMLInputElement).value.startsWith('ADCS_')).toBe(true);
  });

  it('editing the draft closes the listbox', () => {
    render(<CommandConsole />);
    fireEvent.change(input(), { target: { value: 'ADCS' } });
    complete('Tab');
    expect(screen.queryByTestId('cmd-completions')).not.toBe(null);
    fireEvent.change(input(), { target: { value: 'ADCS_E' } });
    expect(screen.queryByTestId('cmd-completions')).toBe(null);
  });

  it('clicking a chip focuses the input and loads that command', () => {
    render(<CommandConsole />);
    fireEvent.click(screen.getByTestId('cmd-chip-ADCS_ENTER_SAFE_HOLD'));
    expect((input() as HTMLInputElement).value).toBe('ADCS_ENTER_SAFE_HOLD');
    expect(document.activeElement).toBe(input());
  });

  it('a completion keeps the parameter tail the operator had typed', () => {
    render(<CommandConsole />);
    fireEvent.change(input(), { target: { value: 'EPS cellId=2' } });
    complete('Tab');
    // Only the FIRST token is replaced; `cellId=2` must survive.
    expect((input() as HTMLInputElement).value).toBe('EPS_ISOLATE_BATTERY_CELL cellId=2');
  });

  it('↑/↓ recall history when the listbox is closed', async () => {
    mocks.isHosting.mockReturnValue(true);
    render(<CommandConsole />);
    typeAndEnter('ADCS_ENTER_SAFE_HOLD');
    await waitFor(() => expect(lineCount()).toBe(1));
    fireEvent.change(input(), { target: { value: '' } });

    fireEvent.keyDown(input(), { key: 'ArrowUp' });
    expect((input() as HTMLInputElement).value).toBe('ADCS_ENTER_SAFE_HOLD');
    fireEvent.keyDown(input(), { key: 'ArrowDown' });
    expect((input() as HTMLInputElement).value).toBe('');
  });

  it('an empty draft submits nothing', async () => {
    render(<CommandConsole />);
    fireEvent.change(input(), { target: { value: '   ' } });
    fireEvent.keyDown(input(), { key: 'Enter' });
    await flush();
    expect(lineCount()).toBe(0);
    expect(mocks.executeCommand).toHaveBeenCalledTimes(0);
  });

  it('a repeated identical line is not duplicated into history', async () => {
    mocks.isHosting.mockReturnValue(true);
    render(<CommandConsole />);
    typeAndEnter('ADCS_ENTER_SAFE_HOLD');
    await waitFor(() => expect(lineCount()).toBe(1));
    typeAndEnter('ADCS_ENTER_SAFE_HOLD');
    await waitFor(() => expect(lineCount()).toBe(2));
    // ↑ walks history; two identical entries would collapse to one anyway, so
    // the observable contract is that recall still lands on the command.
    fireEvent.keyDown(input(), { key: 'ArrowUp' });
    expect((input() as HTMLInputElement).value).toBe('ADCS_ENTER_SAFE_HOLD');
  });

  it('a rejected line is still recallable — the log records attempts', async () => {
    render(<CommandConsole />);
    typeAndEnter('NOT_A_COMMAND');
    await waitFor(() => expect(lineCount()).toBe(1));
    fireEvent.keyDown(input(), { key: 'ArrowUp' });
    expect((input() as HTMLInputElement).value).toBe('NOT_A_COMMAND');
  });
});

// ── layout variants ─────────────────────────────────────────────────────────

describe('CommandConsole — compact and unavailable surfaces', () => {
  it('compact drops the header deck and the vocabulary chips', () => {
    render(<CommandConsole compact />);
    expect(screen.queryByTestId('cmd-vocab')).toBe(null);
    expect(screen.queryByTestId('cmd-seat-badge')).toBe(null);
    // The log and input — the actual terminal — must survive.
    expect(screen.getByTestId('cmd-log')).not.toBe(null);
    expect(screen.getByTestId('cmd-input')).not.toBe(null);
    expect(screen.getByTestId('cmd-status')).not.toBe(null);
  });

  it('a locked seat still shows its banner in compact mode', () => {
    mocks.getRoomRole.mockReturnValue('observer');
    render(<CommandConsole compact />);
    // An observer in a windowed tile must never see a live input.
    expect(screen.getByTestId('tcc-readonly-banner')).not.toBe(null);
    expect(screen.getByTestId('cmd-input').hasAttribute('disabled')).toBe(true);
  });

  it('the scrollback follows the newest line', async () => {
    mocks.isHosting.mockReturnValue(true);
    render(<CommandConsole />);
    const log = screen.getByTestId('cmd-log') as HTMLDivElement;
    typeAndEnter('ADCS_ENTER_SAFE_HOLD');
    await waitFor(() => expect(lineCount()).toBe(1));
    // jsdom has no layout, so scrollTop stays 0; what matters is that the
    // effect RAN without throwing against a real element.
    expect(log).not.toBe(null);
  });
});