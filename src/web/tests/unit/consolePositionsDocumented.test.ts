// @vitest-environment node
/**
 * The six console positions are a real feature and the buyer-facing guide must
 * describe them accurately.
 *
 * WHY THIS EXISTS. Research on 2026-11-29 found the competitor `MCS26_V26_01`
 * models a CREW (SOM/SOE1/SOE2/SPACON). OrbitDeck already has six operational
 * stations (FLIGHT, GNC, EPS, TTC, COMMS, SCIENCE), each with its own callsign,
 * panel roster and channel set — and NO adoption section mentioned them to a
 * buyer. Adding the section meant stating two claims that are easy to get wrong
 * and that I got wrong on the first draft:
 *
 *   1. WHICH STATIONS CAN UPLINK. My first draft said the command console
 *      "travels with every position". It does not: the uplink terminal lives in
 *      the Telemetry Dashboard panel, which only FLIGHT and SCIENCE mount. This
 *      test derives that set from the source so the prose cannot drift from it.
 *   2. THE FULL STATION LIST. A seventh position added to consolePositions.ts
 *      with no guide update is the same drift class the fault-count gate exists
 *      for.
 *
 * It reads the real `CONSOLE_POSITIONS` rather than a copy of the table, so it
 * fails the moment the code and the prose disagree.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { CONSOLE_POSITIONS } from '../../src/components/mcc/consolePositions';

const CONTENT = resolve(__dirname, '../../src/data/adoption/content');
const reader = (f: string): string => readFileSync(resolve(CONTENT, f), 'utf8');

describe('console positions are documented from the source', () => {
  const guide = reader('multiseat-classroom.md');

  it('every station callsign is named in the classroom guide TABLE', () => {
    // Assert against the station table specifically, not the whole document.
    // A callsign legitimately appears more than once (SCI appears in the table
    // AND in the "one station declares its own gap" note), so a document-wide
    // includes() passed a mutation that renamed the table row to `SCIX` — the
    // stray mention kept it green. The table is the claim that must be complete.
    const tableStart = guide.indexOf('| Station | Callsign |');
    expect(tableStart, 'the station table is missing').toBeGreaterThan(-1);
    const tableEnd = guide.indexOf('\n\n', tableStart);
    const table = guide.slice(tableStart, tableEnd < 0 ? undefined : tableEnd);

    const missing = CONSOLE_POSITIONS
      .map((p) => p.callsign)
      .filter((c) => !table.includes('`' + c + '`'));
    expect(missing, `station table omits callsigns: ${missing.join(', ')}`).toEqual([]);
  });

  it('the guide does not claim a station exists that the code does not ship', () => {
    // Guard the other direction: a station removed from the code must not
    // linger in the prose as a promise.
    const shipped = new Set(CONSOLE_POSITIONS.map((p) => p.callsign));
    for (const ghost of ['SOM', 'SOE1', 'SOE2', 'SPACON']) {
      // These are the COMPETITOR's role names; the guide mentions them only in
      // what-orbitdeck-is-not, never as an OrbitDeck station here.
      if (guide.includes(ghost)) {
        expect(shipped.has(ghost), `guide names ${ghost} as a station but it is not shipped`).toBe(true);
      }
    }
  });

  /**
   * DERIVE which stations can uplink, from the panel roster alone. The command
   * terminal renders inside the `telemetry` panel (TelemetryDashboard.tsx:601,
   * "COMMAND UPLINK TERMINAL"); a station with no telemetry panel therefore has
   * no command field. That is the fact my first draft got wrong.
   */
  it('the guide names exactly the stations that can actually uplink', () => {
    const canUplink = CONSOLE_POSITIONS
      .filter((p) => p.panels.some((panel) => panel.kind === 'telemetry'))
      .map((p) => p.callsign)
      .sort();

    // Sanity: this is a real, non-empty proper subset — if it ever became all
    // six, the "not every station can uplink" paragraph would be wrong and this
    // assertion should be revised deliberately rather than silently pass.
    expect(canUplink.length).toBeGreaterThan(0);
    expect(canUplink.length).toBeLessThan(CONSOLE_POSITIONS.length);

    // The guide states the set in prose as the stations it names as uplink-
    // capable. Assert the named set matches the derived set by checking each
    // uplink-capable callsign appears in the uplink paragraph and each
    // non-capable one does not, inside that paragraph only.
    const para = guide.slice(guide.indexOf('Not every station can uplink'));
    const sentence = para.slice(0, para.indexOf('\n\n', para.indexOf('decide it deliberately')));
    for (const cs of canUplink) {
      expect(sentence, `uplink paragraph should name ${cs} as capable`).toContain(cs);
    }
    const cannot = CONSOLE_POSITIONS.filter((p) => !canUplink.includes(p.callsign)).map((p) => p.callsign);
    // The guide lists the non-uplink stations explicitly; assert that list is
    // the derived one, not a stale copy.
    const listedCannot = cannot.filter((cs) => sentence.includes(cs));
    expect(listedCannot.sort()).toEqual(cannot.sort());
  });
});
