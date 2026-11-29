/**
 * G3 — an imported recording drives what the console panels read.
 *
 * THE CAPABILITY THIS PINS. Load a recording and `getPanelExtractor` must
 * return an extractor backed by the recording, not the simulator. Clear it and
 * resolution must fall back to the profile/catalog path unchanged.
 *
 * WHY THIS SUITE EXISTS SEPARATELY from the parser tests. Parsing a CSV
 * correctly and *using* it are different failures. While building this, the
 * parse worked on the first try and the wiring broke twice: once because tiles
 * memoised on `[defs, history]` (neither changes on load, so nothing
 * recomputed) and once because the sampling path walked the twin's history,
 * which is empty on a stopped console. Neither is visible from a parser test.
 * This suite exercises the resolver contract those paths depend on.
 *
 * THE HONEST CASE IS ASSERTED TOO: a channel the recording lacks must resolve
 * to undefined so the panel renders NO DATA, never a simulator value that would
 * look like it came from the recording.
 */
import { describe, expect, it, beforeEach } from 'vitest';
import { parseTelemetryCsv } from '../../src/data/telemetryRecording';
import {
  loadRecording,
  clearRecording,
  hasRecording,
  getRecordingRevision,
  recordingExtractor,
} from '../../src/state/recordingStore';
import { getPanelExtractor, getExtractor } from '../../src/data/channelResolver';

const CSV = 'time,eps-batt-t,eps-bus-v\n0,21.4,28.1\n10,99.3,30.3\n';

function loadFixture(): void {
  const r = parseTelemetryCsv(CSV);
  if (!r.ok) throw new Error('fixture failed to parse');
  loadRecording(r.recording);
}

beforeEach(() => {
  clearRecording();
});

describe('a loaded recording takes over panel resolution', () => {
  it('reports whether a recording is active', () => {
    expect(hasRecording()).toBe(false);
    loadFixture();
    expect(hasRecording()).toBe(true);
    clearRecording();
    expect(hasRecording()).toBe(false);
  });

  it('getPanelExtractor returns a recording-backed function for a carried channel', () => {
    loadFixture();
    const extract = getPanelExtractor('eps-batt-t');
    expect(extract).toBeDefined();
    // The value comes from the recording's clock (0 s → first sample), and the
    // simulator state argument is ignored entirely.
    expect(extract!({} as never)).toBe(21.4);
  });

  it('a channel the recording does NOT carry resolves to undefined (renders NO DATA)', () => {
    loadFixture();
    // The recording has two channels; this is a real catalog channel it lacks.
    expect(getPanelExtractor('eps-soc')).toBeUndefined();
  });

  it('clearing restores the normal profile/catalog resolution', () => {
    loadFixture();
    expect(getPanelExtractor('eps-batt-t')).toBeDefined();
    clearRecording();
    // Back to the shipped extractor — the same function object the catalog holds.
    expect(getPanelExtractor('eps-batt-t')).toBe(getExtractor('eps-batt-t'));
  });

  it('the revision advances on load and on clear, so tiles can recompute', () => {
    const before = getRecordingRevision();
    loadFixture();
    const afterLoad = getRecordingRevision();
    expect(afterLoad).toBeGreaterThan(before);
    clearRecording();
    expect(getRecordingRevision()).toBeGreaterThan(afterLoad);
  });

  it('recordingExtractor returns undefined when no recording is loaded', () => {
    expect(recordingExtractor('eps-batt-t')).toBeUndefined();
  });

  it('absent samples surface as NaN, never 0', () => {
    const r = parseTelemetryCsv('time,ch-gap\n0,\n10,5\n');
    if (!r.ok) throw new Error('fixture failed');
    loadRecording(r.recording);
    const extract = getPanelExtractor('ch-gap');
    expect(extract).toBeDefined();
    // Clock is 0 → the nearest sample is the EMPTY one, and it must not read 0.
    const v = extract!({} as never);
    expect(Number.isNaN(v)).toBe(true);
    expect(v).not.toBe(0);
  });
});
