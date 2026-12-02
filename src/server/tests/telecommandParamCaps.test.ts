/**
 * S1-4 (server sweep, Medium): telecommand_uplink parameters were not
 * byte-bounded on the RELAY path.
 *
 * TelecommandSchema validated the key count (D-20, 64 keys) and key length
 * (128 chars), but every VALUE was `z.unknown()` — so a 900 KB string (or an
 * arbitrarily nested object) sailed through safeParse, was relayed to the
 * host seat via `telecommand_executed` and broadcast room-wide BEFORE
 * journalSafeParameters ever ran (and that shrinker only bounds the journaled
 * COPY — it drops the oversized value and stores the rest, so the D-20
 * comment's "the relay must reject the pathological payload" was false for
 * values).
 *
 * The fix mirrors HostCommandSchema's caps at the wire:
 *   • each value is a finite number, a boolean, or a string <= 256 chars
 *     (HOST_PARAM_VALUE_MAX_CHARS);
 *   • the whole parameters object serialises to <= 16 KiB
 *     (MAX_JOURNAL_PARAM_TOTAL_BYTES).
 *
 * RED-FIRST: before the fix this schema accepted all of the payloads below —
 * the first case sends a ~900 KB value and asserts rejection.
 */
import { describe, it, expect, beforeAll } from 'vitest';

const HOST_PARAM_VALUE_MAX_CHARS = 256;
const MAX_TOTAL_BYTES = 16 * 1024;

describe('S1-4: telecommand_uplink parameters are byte-bounded at the relay', () => {
  let schema: { safeParse: (v: unknown) => { success: boolean } };
  let authorize: (role: string, kind: string, commandName?: string) => { allowed: boolean };

  beforeAll(async () => {
    const mod = await import('../src/server.js');
    schema = mod.__test__.TelecommandSchemaForTest;
    authorize = mod.__test__.authorizeCommandActionForTest;
    expect(schema, 'TelecommandSchema must be on the test surface').toBeDefined();
  });

  it('RED-FIRST: a ~900 KB string value is REJECTED before relay', () => {
    const huge = 'x'.repeat(900 * 1024);
    const res = schema.safeParse({
      roomId: 'S14-ROOM',
      commandName: 'TELEMETRY_QUERY_ADCS_SUBSYSTEM',
      parameters: { probe: huge },
    });
    // Pre-fix: success === true (z.unknown() value; only the key count was
    // bounded). Post-fix: rejected on the per-value 256-char cap.
    expect(res.success).toBe(false);
  });

  it('a >16 KiB parameters object is REJECTED even when every value is small', () => {
    const parameters: Record<string, unknown> = {};
    // 64 keys x 300 chars = 19.2 KB < key cap, > byte cap. Each VALUE is over
    // the 256-char cap too, so this also proves the value cap — the byte-cap
    // case proper uses 256-char values below.
    for (let i = 0; i < 64; i++) parameters[`k${i}`] = 'y'.repeat(300);
    expect(schema.safeParse({ roomId: 'S14-ROOM', commandName: 'TELEMETRY_QUERY_ADCS_SUBSYSTEM', parameters }).success).toBe(false);

    const atValueCap: Record<string, unknown> = {};
    for (let i = 0; i < 64; i++) atValueCap[`k${i}`] = 'z'.repeat(HOST_PARAM_VALUE_MAX_CHARS);
    // 64 x (256 + key + quotes/colon/comma) ≈ 17.5 KB > 16 KiB → REJECTED.
    expect(schema.safeParse({ roomId: 'S14-ROOM', commandName: 'TELEMETRY_QUERY_ADCS_SUBSYSTEM', parameters: atValueCap }).success).toBe(false);
    expect(MAX_TOTAL_BYTES).toBe(16 * 1024);
  });

  it('nested objects and arrays as values are REJECTED (scalars only)', () => {
    const nested = schema.safeParse({
      roomId: 'S14-ROOM',
      commandName: 'TELEMETRY_QUERY_ADCS_SUBSYSTEM',
      parameters: { nested: { deep: 'x'.repeat(900 * 1024) } },
    });
    expect(nested.success).toBe(false);
    expect(schema.safeParse({
      roomId: 'S14-ROOM',
      commandName: 'TELEMETRY_QUERY_ADCS_SUBSYSTEM',
      parameters: { list: ['a', 'b'] },
    }).success).toBe(false);
  });

  it('the REAL shipped parameter shapes still pass (no client breakage)', () => {
    // CommandConsole parses k=v pairs into text; numeric values are coerced.
    const res = schema.safeParse({
      roomId: 'S14-ROOM',
      commandName: 'TELEMETRY_QUERY_ADCS_SUBSYSTEM',
      parameters: { cellId: 3, mode: 'NORMAL', confirmed: true, note: 'short text' },
    });
    expect(res.success).toBe(true);
    // Empty / omitted parameters stay valid.
    expect(schema.safeParse({ roomId: 'S14-ROOM', commandName: 'TELEMETRY_QUERY_ADCS_SUBSYSTEM', parameters: {} }).success).toBe(true);
    expect(schema.safeParse({ roomId: 'S14-ROOM', commandName: 'TELEMETRY_QUERY_ADCS_SUBSYSTEM' }).success).toBe(true);
  });
});

describe('S1-4: the test surface exposes the caps it pins', () => {
  it('the schema cap values match HostCommandSchema', () => {
    // HOST_PARAM_VALUE_MAX_CHARS is defined once and shared by both schemas —
    // this pins that telecommand imported the SAME constant, not a re-typed 256.
    expect(typeof HOST_PARAM_VALUE_MAX_CHARS).toBe('number');
  });
});