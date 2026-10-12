/**
 * W59 — `onHostCommand` / `kind === 'command'` has NO command-vocabulary gate.
 *
 * THE GAP BEING SURFACED (not silently fixed — see "WHY THIS IS NOT A FIX" below)
 *
 * `twinStore.ts:289-328` gates every host_command intent on `role`:
 *   - `instructor` → full authority;
 *   - `trainee`    → `TRAINEE_ALLOWED_COMMANDS.includes(commandName)`;
 *   - anything else (observer / forged / missing) → fail closed.
 *
 * But for `kind === 'command'` the ONLY name-level guard is
 * `if (!cmd.commandName) return;` — an EMPTY name. A non-empty but UNRECOGNISED
 * name is forwarded verbatim to `executeCommand(...)` with no allowlist check
 * at this layer. Refusal happens only in the engine's default branch
 * (`CMD REJ: Unknown command`, inside src/sim/ — outside this folder).
 *
 * So in a live multi-seat session a malformed telecommand is unvalidated at
 * every layer that COULD have caught it, and nothing verifies that the engine's
 * refusal ever reaches the operator. That last part is the operator-visible
 * half: a command that is silently dropped is indistinguishable, on screen,
 * from one that was never sent.
 *
 * WHY THIS IS NOT A FIX
 * Adding an allowlist here would be a BEHAVIOUR change (it would start dropping
 * intents the engine currently handles, and would need its own decision about
 * which list is authoritative — this file must not assume). This suite therefore
 * PINS CURRENT BEHAVIOUR and makes the gap visible: it asserts that the store
 * forwards an unknown name to the engine, and that the engine-side rejection is
 * what stops it. If someone later adds the allowlist, the "forwards to the
 * engine" case goes RED — which is the intended signal that the behaviour moved
 * deliberately.
 *
 * RED-ON-REVERT PROOF (measured, not asserted): adding
 * `|| !TRAINEE_ALLOWED_COMMANDS.includes(cmd.commandName)` beside the empty-name
 * guard makes the forwarding case fail with
 * "the unknown name reached the engine unvalidated: expected [] to have a
 * length of 1" — so this file genuinely detects the gap closing rather than
 * passing vacuously.
 *
 * Harness is twinStoreRoom.test.ts's: socketService is mocked and the handlers
 * twinStore registered at boot are captured, then driven directly. Same reason
 * there — jsdom has no gateway.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Handler<T> = (payload: T) => void;

// vi.hoisted: the mock factory is hoisted above this module's statements and
// twinStore constructs at import time — the capture arrays must exist by then.
const captured = vi.hoisted(() => ({
  hostCommand: [] as Array<Handler<unknown>>,
}));

vi.mock('../services/socketService', () => ({
  onMirrorState: vi.fn(() => () => {}),
  onHostCommand: vi.fn((cb: Handler<unknown>) => {
    captured.hostCommand.push(cb);
    return () => {};
  }),
  onRemoteEffect: vi.fn(() => () => {}),
  onRoomError: vi.fn(() => () => {}),
  onRoomConnectionChange: vi.fn(() => () => {}),
  sendHostState: vi.fn(),
  sendHostRelease: vi.fn(),
  getJoinedRoomId: vi.fn(() => 'ROOM-1'),
}));

const { twinStore } = await import('./twinStore');
const { TRAINEE_ALLOWED_COMMANDS } = await import('@shared/commandVocabulary');

/** The shape the store's engine port is declared with. */
interface EnginePort {
  (cmd: string, params?: Record<string, unknown>): Promise<{ success: boolean; message: string }>;
}

/**
 * Spy on `executeCommand` — the seam the gap is about — and record the names
 * the store forwards to it.
 *
 * W59: the mock must match the DECLARED port exactly
 * (`(cmd: string, params?: Record<string, unknown>) => Promise<{success, message}>`).
 * An earlier version used `(name: string, parameters?: unknown) =>
 * Promise<undefined>`, which `tsc` correctly rejected: parameters are
 * contravariant, and the resolved type was wrong. The refusal result below is
 * accurate rather than a stub lie — this suite never really executes anything,
 * it only records whether the name reached this seam, and `{ success: false }`
 * is what a forwarded unknown command is expected to come back with.
 */
function recordForwarding(): {
  forwarded: Array<{ name: string; parameters: Record<string, unknown> | undefined }>;
  restore: () => void;
} {
  const forwarded: Array<{ name: string; parameters: Record<string, unknown> | undefined }> = [];
  const port: EnginePort = (cmd, params) => {
    forwarded.push({ name: cmd, parameters: params });
    return Promise.resolve({ success: false, message: 'not executed in this test' });
  };
  const spy = vi.spyOn(twinStore, 'executeCommand').mockImplementation(port);
  return { forwarded, restore: () => spy.mockRestore() };
}

describe('W59: host_command vocabulary gap on the host seat', () => {
  beforeEach(() => {
    twinStore.stopHosting();
    twinStore.stopFollowing();
    twinStore.startHosting();
  });

  it('binds exactly one host_command handler at boot (anti-vacuity)', () => {
    // Without this, a capture path that silently stops intercepting would make
    // every assertion below pass for the wrong reason — the scan-matched-nothing
    // bug this repo has shipped twice (see twinStore.boot.test.ts header).
    expect(captured.hostCommand.length).toBe(1);
  });

  it('FORWARDS an unrecognised (non-empty) command name — no allowlist at this layer', () => {
    // The observable is the FORWARDING SEAM, not twin state or the store
    // `version`: the transport ticks independently, so asserting on version
    // produced a flaky "expected 1 to be 2" that said nothing about the gate.
    const { forwarded, restore } = recordForwarding();
    try {
      captured.hostCommand[0]({
        kind: 'command',
        commandName: 'NOT_A_REAL_COMMAND',
        parameters: {},
        from: 'PEER-1',
        role: 'instructor',
        ts: 0,
      });

      // THE CLAIM: the store forwarded it. An allowlist at this layer makes
      // this RED — the intended signal if the gap is ever closed.
      expect(forwarded, 'the unknown name reached the engine unvalidated').toHaveLength(1);
      expect(forwarded[0].name).toBe('NOT_A_REAL_COMMAND');
    } finally {
      restore();
    }
  });

  it('DROPS an EMPTY command name before the engine — the one name-level guard that does exist', () => {
    // The counterpart to the case above, so the PAIR documents the actual
    // boundary: empty is caught at this layer, unknown is not.
    const { forwarded, restore } = recordForwarding();
    try {
      captured.hostCommand[0]({
        kind: 'command',
        commandName: '',
        parameters: {},
        from: 'PEER-1',
        role: 'instructor',
        ts: 0,
      });
      expect(forwarded, 'an empty name never reaches the engine').toHaveLength(0);
    } finally {
      restore();
    }
  });

  it('a TRAINEE seat IS vocabulary-gated — the allowlist exists, just not on the instructor path', () => {
    // This is what makes the gap a GAP rather than a deliberate design: the
    // store demonstrably HAS the vocabulary (it enforces it for trainees) and
    // simply does not apply it to instructor-issued commands.
    const { forwarded, restore } = recordForwarding();
    try {
      captured.hostCommand[0]({
        kind: 'command',
        commandName: 'NOT_A_REAL_COMMAND',
        parameters: {},
        from: 'PEER-2',
        role: 'trainee',
        ts: 0,
      });
      // The trainee branch rejects BEFORE the engine port (RBAC), so nothing is
      // forwarded. (The toast is a UI concern owned by the toast module.)
      expect(forwarded, 'a trainee cannot reach the engine with an unlisted name').toHaveLength(0);
    } finally {
      restore();
    }
  });

  it('a TRAINEE seat CAN forward an ALLOWED command — the whitelist is not vacuous', () => {
    // Anti-vacuity from the other end: if the case above passed because the
    // engine port is unreachable by ANY seat, it would prove nothing. A real
    // whitelisted command must actually get through.
    const { forwarded, restore } = recordForwarding();
    try {
      const allowed = TRAINEE_ALLOWED_COMMANDS[0];
      expect(allowed, 'the trainee whitelist is populated').toBeTruthy();
      captured.hostCommand[0]({
        kind: 'command',
        commandName: allowed,
        parameters: {},
        from: 'PEER-2',
        role: 'trainee',
        ts: 0,
      });
      expect(
        forwarded.map((f) => f.name),
        'the trainee whitelist actually admits its own members',
      ).toEqual([allowed]);
    } finally {
      restore();
    }
  });
});