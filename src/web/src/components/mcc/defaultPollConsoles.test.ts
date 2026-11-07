/**
 * W59: `defaultPollConsoles` — the default GO/NO-GO poll roster.
 *
 * WHY THIS MATTERS. `DEFAULT_POLL_CONSOLES` is derived from the single
 * `CONSOLE_POSITIONS` roster (M11 NIT-3 — one source of truth for the six
 * flight consoles). It is what a Go/No-Go poll is built from when the panel is
 * mounted without an explicit `consoles` prop, and it is the roster half of
 * the launch correlation's production-overlap pin (see
 * launchGoNoGoCorrelation.test.ts). If the derivation drifts, every default poll
 * asks a station that does not exist — or, worse, silently drops a seat that
 * does.
 *
 * The id transform is the load-bearing part: the poll store keys `responses` by
 * console id, and the correlation matches milestone `owner` strings against
 * those ids. The derivation therefore lower-cases the position id and keeps
 * callsign/title verbatim. Both are asserted here against `CONSOLE_POSITIONS`
 * directly, not against a copied literal, so a rename on the roster side moves
 * the expectations with it.
 *
 * Pure suite: no React, no jsdom, no store.
 */
import { describe, expect, it } from 'vitest';
import { CONSOLE_POSITIONS } from './consolePositions';
import { DEFAULT_POLL_CONSOLES } from './defaultPollConsoles';

describe('DEFAULT_POLL_CONSOLES', () => {
  it('has exactly one seat per flight console, in roster order', () => {
    // The poll walks `consoles` in array order and shows "console N of M", so
    // the count and the order are both operator-visible.
    expect(DEFAULT_POLL_CONSOLES).toHaveLength(CONSOLE_POSITIONS.length);
    expect(CONSOLE_POSITIONS).toHaveLength(6);
    expect(DEFAULT_POLL_CONSOLES.map((c) => c.callsign)).toEqual(
      CONSOLE_POSITIONS.map((p) => p.callsign),
    );
  });

  it('lower-cases the position id into the poll store key space', () => {
    // `PollState.responses` is keyed by console id and every consumer looks it
    // up with a lower-cased seat id; an id left as "FLIGHT" would never match.
    expect(DEFAULT_POLL_CONSOLES.map((c) => c.id)).toEqual(
      CONSOLE_POSITIONS.map((p) => p.id.toLowerCase()),
    );
    for (const c of DEFAULT_POLL_CONSOLES) {
      expect(c.id).toBe(c.id.toLowerCase());
    }
  });

  it('carries the callsign verbatim and the role from the console title', () => {
    expect(DEFAULT_POLL_CONSOLES.map((c) => c.callsign)).toEqual(
      CONSOLE_POSITIONS.map((p) => p.callsign),
    );
    expect(DEFAULT_POLL_CONSOLES.map((c) => c.role)).toEqual(CONSOLE_POSITIONS.map((p) => p.title));
  });

  it('uses unique ids — the responses map would silently drop a duplicate seat', () => {
    const ids = DEFAULT_POLL_CONSOLES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('matches the FLIGHT and TTC seats the launch correlation depends on', () => {
    // The correlation's whole cueable set comes from these two ids. If either
    // seat were renamed the 4 cueable rows would silently become 3 or 0 — this
    // names the dependency at its source.
    const ids = DEFAULT_POLL_CONSOLES.map((c) => c.id);
    expect(ids).toContain('flight');
    expect(ids).toContain('ttc');
  });

  it('is a module-level constant with a stable identity across reads', async () => {
    // Consumers memoise against it (and React's deps compare by identity), so a
    // fresh array per import would re-run poll effects for no reason.
    //
    // `expect(X).toBe(X)` was the assertion here and it is a tautology: it is
    // true even if the export becomes a getter that rebuilds on every access.
    // Two import handles plus an element-level identity check is the same claim
    // made falsifiable — a rebuilt array would still deep-equal, but not be.
    const mod1 = await import('./defaultPollConsoles');
    const mod2 = await import('./defaultPollConsoles');
    expect(mod1.DEFAULT_POLL_CONSOLES).toBe(DEFAULT_POLL_CONSOLES);
    expect(mod2.DEFAULT_POLL_CONSOLES).toBe(mod1.DEFAULT_POLL_CONSOLES);
    expect(mod2.DEFAULT_POLL_CONSOLES[0]).toBe(DEFAULT_POLL_CONSOLES[0]);
    expect(DEFAULT_POLL_CONSOLES).toHaveLength(6);
  });
});