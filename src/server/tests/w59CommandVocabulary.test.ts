/**
 * W59/ISS-26 — a command intent is validated against the VOCABULARY, not just
 * the role.
 *
 * ── The gap this closes ───────────────────────────────────────────────────
 * `authorizeCommandAction` opened with:
 *
 *     if (role === 'instructor') return { allowed: true };
 *
 * so an instructor's `command` intent was authorised on ROLE alone and the
 * command NAME was never checked. An unrecognised name was relayed to the host
 * seat, forwarded by `twinStore` to the physics worker, and refused only by the
 * engine's default branch — several layers below the last place that could
 * reasonably validate it, with nothing verifying the refusal ever reached the
 * operator. A malformed command from a peer seat was unvalidated at every layer
 * that could have caught it.
 *
 * The gate lives here because this is the ONE function both command paths
 * already call: `telecommand_uplink` and the `host_command` relay. Validating
 * in each route and again in the client store would be three copies of the
 * same rule, which is how the gap opened in the first place.
 *
 * `FLIGHT_COMMANDS` is the vocabulary a console may legitimately send;
 * `ENGINE_ONLY_COMMANDS` are state-restoring commands the ENGINE implements
 * but which are not uplink intents. So the gate must reject engine-internal
 * names too — admitting them would be a different bug.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { FLIGHT_COMMANDS, ENGINE_ONLY_COMMANDS, TRAINEE_ALLOWED_COMMANDS } from '../../shared/commandVocabulary.js';

let app: import('express').Express;
let srvMod: { __test__: Record<string, unknown> };

/** The decision function under test, reached through the module's test surface. */
function decide(role: string, kind: string, commandName?: string): {
  allowed: boolean;
  code?: string;
  message?: string;
} {
  const fn = srvMod.authorizeCommandActionForTest as (
    r: string,
    k: string,
    n?: string,
  ) => { allowed: boolean; code?: string; message?: string };
  return fn(role, kind, commandName);
}

beforeAll(async () => {
  const mod = await import('../src/server.js');
  srvMod = mod.__test__ as never;
  app = mod.__test__.app as never;
});

describe('W59/ISS-26 — command vocabulary gate', () => {
  it('REJECTS an unrecognised command name even for an instructor', () => {
    const decision = decide('instructor', 'command', 'NOT_A_REAL_COMMAND');
    expect(decision.allowed).toBe(false);
    // The message must NAME the offending command, so a rejection reaching an
    // operator or a journal is actionable rather than a bare refusal.
    expect(decision.message).toContain('NOT_A_REAL_COMMAND');
  });

  it('REJECTS an engine-internal command name', () => {
    // ENGINE_ONLY_COMMANDS are state-restoring commands the engine implements
    // but which are not valid uplink intents. Admitting them would be a
    // different (and subtler) bug than the one being fixed.
    for (const name of ENGINE_ONLY_COMMANDS) {
      expect(decide('instructor', 'command', name).allowed).toBe(false);
    }
  });

  it('ACCEPTS every real flight command for an instructor', () => {
    // The anti-vacuity guard: without this, "rejects unknown" would also pass
    // if the gate rejected EVERYTHING, including the legitimate commands.
    for (const name of FLIGHT_COMMANDS) {
      expect(decide('instructor', 'command', name).allowed, `${name} must be uplinkable by an instructor`).toBe(true);
    }
  });

  it('does not widen trainee authority', () => {
    // The new gate must not become a backdoor: a trainee may still send only
    // the whitelisted subset, and the vocabulary check must not change that.
    expect(decide('trainee', 'command', TRAINEE_ALLOWED_COMMANDS[0]).allowed).toBe(true);
    const notWhitelisted = FLIGHT_COMMANDS.find(
      (c) => !(TRAINEE_ALLOWED_COMMANDS as readonly string[]).includes(c),
    );
    expect(notWhitelisted).toBeDefined();
    expect(decide('trainee', 'command', notWhitelisted).allowed).toBe(false);
  });

  it('instructor-only intents stay instructor-only', () => {
    expect(decide('instructor', 'inject').allowed).toBe(true);
    expect(decide('instructor', 'clear').allowed).toBe(true);
    expect(decide('trainee', 'inject').allowed).toBe(false);
    expect(decide('trainee', 'clear').allowed).toBe(false);
    expect(decide('observer', 'inject').allowed).toBe(false);
  });

  it('an EMPTY command name cannot reach the gate — zod rejects it upstream', () => {
    // Documenting a real property rather than asserting a wish: the socket
    // schemas REQUIRE `commandName` when `kind === 'command'`
    // (`if (val.kind === 'command' && !val.commandName) ctx.addIssue(...)`),
    // so an empty name is rejected before authorizeCommandAction is ever
    // called. The gate therefore skips its vocabulary check for an empty name
    // and falls through to the ROLE gate — which is correct as a backstop, and
    // is why this asserts the schema contract instead of the gate's behaviour.
    //
    // If someone later relaxes the zod rule, this test is the thing that tells
    // them the gate was relying on it.
    const server = readFileSync(resolve(process.cwd(), 'src/server.ts'), 'utf8');
    expect(
      server.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''),
    ).toMatch(/kind === 'command' && !val\.commandName/);
  });
});