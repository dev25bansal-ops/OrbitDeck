/**
 * W56: wake-triggered re-authentication is now budgeted.
 *
 * `onWake` in socketService.ts is wired to BOTH `document.visibilitychange` and
 * `window.online`. Those fire for the same user-visible recovery routinely (a tab
 * restored with the interface up; a machine whose NIC drops and returns), and each
 * un-budgeted invocation cleared the API token, nulled the room-token cache and
 * minted a fresh room token — an authenticated POST against the gateway. A flapping
 * link could therefore mint unboundedly many tokens per minute.
 *
 * The budget is a 30 s sliding window, not a lifetime cap: the wake path exists to
 * keep a long rehearsal alive, so a cap that permanently disabled recovery would be
 * worse than the amplification it prevents.
 *
 * `shouldReauthOnWake` is the PURE decision the handler consults, so it is pinned
 * here directly rather than by dispatching DOM events and watching a token mint.
 *
 * RED WITHOUT THE FIX — exact inputs per assertion:
 *   - `shouldReauthOnWake(1_000, 1_000)` must be false; before the fix this symbol did
 *     not exist and the handler re-authenticated unconditionally, so any second wake
 *     inside the window minted again.
 *   - `WAKE_REAUTH_MIN_INTERVAL_MS` must be 30_000; changing the window silently
 *     weakens or breaks the guarantee without failing anything else.
 */
import { describe, it, expect } from 'vitest';
import { shouldReauthOnWake, WAKE_REAUTH_MIN_INTERVAL_MS } from '../../src/services/socketService';

describe('socket wake re-auth budget (W56)', () => {
  it('publishes a 30 s window', () => {
    // RED WITHOUT THE FIX: the constant did not exist.
    expect(WAKE_REAUTH_MIN_INTERVAL_MS).toBe(30_000);
    expect(Number.isFinite(WAKE_REAUTH_MIN_INTERVAL_MS)).toBe(true);
  });

  it('allows the FIRST wake of a session', () => {
    // RED WITHOUT THE FIX: `lastWakeReauthAtMs` is initialised to -Infinity and this
    // must read as "no prior wake", not as "long ago, allowed" by accident of arithmetic.
    expect(shouldReauthOnWake(1_000, -Infinity)).toBe(true);
  });

  it('REFUSES a second wake inside the window', () => {
    // RED WITHOUT THE FIX: exact input = wake at t=1000 accepted, then a second wake at
    // t=1000 (the same millisecond — `visibilitychange` and `online` for one recovery).
    // Un-budgeted, the handler ran again and minted a second token.
    expect(shouldReauthOnWake(1_000, 1_000)).toBe(false);
    expect(shouldReauthOnWake(1_001, 1_000)).toBe(false);
    expect(shouldReauthOnWake(1_000 + WAKE_REAUTH_MIN_INTERVAL_MS - 1, 1_000)).toBe(false);
  });

  it('ALLOWS a wake exactly at the window edge', () => {
    // RED WITHOUT THE FIX: exact input = last accepted wake at t=1000, next wake at
    // t=31000. An off-by-one here (`>` instead of `>=`) would delay recovery by one
    // whole extra window — an invisible stall on a genuinely reconnecting seat.
    expect(shouldReauthOnWake(1_000 + WAKE_REAUTH_MIN_INTERVAL_MS, 1_000)).toBe(true);
    expect(shouldReauthOnWake(1_000 + WAKE_REAUTH_MIN_INTERVAL_MS + 1, 1_000)).toBe(true);
  });

  it('bounds amplification: N wakes inside one window yield at most one re-auth', () => {
    // RED WITHOUT THE FIX: exact input = 1_000 wake events spread over 10 s — the
    // flapping-link case. Un-budgeted every event mints; budgeted, only the first
    // passes the predicate, so the granted count is 1.
    let last = -Infinity;
    let granted = 0;
    for (let i = 0; i < 1_000; i += 1) {
      const now = i * 10;
      if (shouldReauthOnWake(now, last)) {
        granted += 1;
        last = now;
      }
    }
    expect(granted).toBe(1);
  });

  it('fails closed on a non-finite clock reading', () => {
    // RED WITHOUT THE FIX: exact input = `Date.now()` returning NaN. `NaN - x < y` is
    // false, so a naive `now - last >= min` would read as "allowed" and re-auth on a
    // broken clock; this must be denied.
    expect(shouldReauthOnWake(Number.NaN, 0)).toBe(false);
    expect(shouldReauthOnWake(Number.POSITIVE_INFINITY, 0)).toBe(false);
  });

  it('honours a caller-supplied window', () => {
    // The pure function takes the interval as an argument so the edge semantics are
    // pinned independently of the shipped constant.
    expect(shouldReauthOnWake(1_000, 1_000, 0)).toBe(true);
    expect(shouldReauthOnWake(1_001, 1_000, 5_000)).toBe(false);
  });
});