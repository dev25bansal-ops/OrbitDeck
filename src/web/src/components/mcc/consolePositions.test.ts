/**
 * M03 (2026-09-18): consolePositions roster + channel catalog invariants.
 *
 * Pure data suite (no DOM, no store): the console layout and video wall
 * resolve every docked strip channel against CHANNEL_CATALOG at runtime, so
 * a typo'd or orphaned channel id would surface as a silently missing strip
 * on a flight console. These tests make that class of bug a build failure
 * instead: unique ids, non-empty rosters, and full channelId → catalog
 * coverage.
 */
import { describe, expect, it } from 'vitest';
import {
  CHANNEL_CATALOG,
  CONSOLE_POSITIONS,
  getChannel,
  getConsolePosition,
  type ConsolePositionId,
} from './consolePositions';

const EXPECTED_IDS: ConsolePositionId[] = ['FLIGHT', 'GNC', 'EPS', 'TTC', 'COMMS', 'SCIENCE'];

describe('console roster', () => {
  it('ships exactly the six flight positions', () => {
    expect(CONSOLE_POSITIONS.map((p) => p.id).sort()).toEqual([...EXPECTED_IDS].sort());
  });

  it('every position id is unique', () => {
    const ids = CONSOLE_POSITIONS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('every position has a non-empty panel roster and identity text', () => {
    for (const pos of CONSOLE_POSITIONS) {
      expect(pos.panels.length, `${pos.id} panels`).toBeGreaterThan(0);
      expect(pos.callsign.trim().length, `${pos.id} callsign`).toBeGreaterThan(0);
      expect(pos.title.trim().length, `${pos.id} title`).toBeGreaterThan(0);
      expect(pos.blurb.trim().length, `${pos.id} blurb`).toBeGreaterThan(0);
    }
  });

  it('every strip panel docks at least one channel', () => {
    for (const pos of CONSOLE_POSITIONS) {
      for (const panel of pos.panels) {
        if (panel.kind === 'strip') {
          expect(panel.channelIds?.length ?? 0, `${pos.id} strip "${panel.title}"`).toBeGreaterThan(0);
        }
      }
    }
  });
});

describe('getConsolePosition', () => {
  it('resolves every roster id', () => {
    for (const id of EXPECTED_IDS) {
      expect(getConsolePosition(id)?.id).toBe(id);
    }
  });

  it('returns undefined for unknown ids', () => {
    expect(getConsolePosition('CAPCOM')).toBeUndefined();
    expect(getConsolePosition('')).toBeUndefined();
    expect(getConsolePosition('flight')).toBeUndefined(); // case-sensitive
  });
});

describe('CHANNEL_CATALOG', () => {
  it('channel ids are unique', () => {
    const ids = CHANNEL_CATALOG.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('every definition is plottable (title, id form, sane range)', () => {
    for (const ch of CHANNEL_CATALOG) {
      expect(ch.title.trim().length, ch.id).toBeGreaterThan(0);
      expect(ch.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(ch.range.max, ch.id).toBeGreaterThan(ch.range.min);
      if (ch.limits) {
        const lims = Object.values(ch.limits).filter((v): v is number => v !== undefined);
        for (const v of lims) expect(Number.isFinite(v), `${ch.id} limit`).toBe(true);
      }
      if (ch.nominalValue !== undefined) {
        expect(ch.nominalValue).toBeGreaterThanOrEqual(ch.range.min);
        expect(ch.nominalValue).toBeLessThanOrEqual(ch.range.max);
      }
    }
  });

  it('every channelId referenced by a strip panel exists in the catalog', () => {
    for (const pos of CONSOLE_POSITIONS) {
      for (const panel of pos.panels) {
        for (const channelId of panel.channelIds ?? []) {
          expect(getChannel(channelId), `${pos.id} → ${channelId} missing from CHANNEL_CATALOG`).toBeDefined();
        }
      }
    }
  });

  it('getChannel returns undefined for unknown ids', () => {
    expect(getChannel('no-such-channel')).toBeUndefined();
  });
});
