import { describe, it, expect } from 'vitest';
import {
  formatTPlusTimestamp,
  formatIsoTimestamp,
  pickTelemetryCsvSource,
  buildRingCsvRow,
  buildHistoryCsvRow,
} from '../../src/services/telemetryExport';
import type { TelemetrySnapshot } from '../../src/types/replay';

// WEB-B22: the CSV exporter keeps two telemetry sources (10 Hz ring @600 frames
// = 60 s, 1 Hz history @120 entries = 120 s) and must emit ONE unified
// timestamp column (T+MM:SS from mission time). These tests pin the pure
// helpers extracted from App.tsx; nothing here touches the DOM or a store.

describe('telemetry CSV export helpers (WEB-B22, pure logic)', () => {
  it('unifies the timestamp column: zero-padded T+MM:SS from mission time, clamped to T+00:00', () => {
    expect(formatTPlusTimestamp(0)).toBe('T+00:00');
    expect(formatTPlusTimestamp(59.9)).toBe('T+00:59');
    expect(formatTPlusTimestamp(3600 + 125)).toBe('T+62:05');
    expect(formatTPlusTimestamp(-4)).toBe('T+00:00');
    expect(formatTPlusTimestamp(Number.NaN)).toBe('T+00:00');
  });

  it('prefers the longer-span source: 1 Hz history only when strictly longer, ring on ties', () => {
    expect(pickTelemetryCsvSource(60, 120)).toBe('history');
    expect(pickTelemetryCsvSource(60, 60)).toBe('ring'); // tie → 10 Hz fidelity wins
    expect(pickTelemetryCsvSource(42.5, 12)).toBe('ring');
    expect(pickTelemetryCsvSource(0, 0)).toBe('ring');
  });

  it('ring and history rows share the canonical numeric-time + catalog-channel layout', () => {
    // G3 ROUND-TRIP CONTRACT CHANGE (deliberate): the exported row is now the
    // document `parseTelemetryCsv` accepts — numeric mission seconds in column
    // 0, then real channelCatalog ids. This assertion previously pinned
    // `T+MM:SS` in column 0 and the pre-catalog names (AltKm/Lat/Lng/…), which
    // is exactly the format the parser rejected. Those quantities that have no
    // catalog id are dropped; the ring cells it cannot supply are EMPTY.
    const ringRow = buildRingCsvRow({
      timeSec: 32.4,
      values: [412.3, 10.001, 20.002, 0.1234, -0.2222, 0.3333, 0.123, 0.555, 31.2, 28.8, 77.7, 21.2],
    });
    expect(ringRow).toBe('32.4,412.3,,,,,,,0.1234,0.555,28.80,77.7,,\n');

    const snapshot = {
      timeSec: 75,
      timestamp: '10:01:15', // legacy wall-clock stamp — must NOT reach the export
      state: {
        missionTimeSeconds: 75,
        altitudeKm: 412.3,
        latitudeDeg: 10.001,
        longitudeDeg: 20.002,
        attitude: { ratesDegS: [0.1234, -0.2222, 0.3333] },
        reactionWheels: [
          { id: 1, currentDrawAmps: 0.123 },
          { id: 2, currentDrawAmps: 0.555, temperatureC: 31.2 },
        ],
        battery: { busVoltageV: 28.8, stateOfChargePct: 77.7 },
        propulsion: { tankPressureBar: 21.2 },
      },
    } as unknown as TelemetrySnapshot;
    expect(buildHistoryCsvRow(snapshot)).toBe('75,412.3,,,,,,,0.1234,0.555,28.80,77.7,,\n');
  });

  it('neutralizes formula-like unparseable timestamps before CSV output', () => {
    expect(formatIsoTimestamp('=1+1')).toBe("'=1+1");
    expect(formatIsoTimestamp('=1+1,2')).toBe("\"'=1+1,2\"");
    // A-05e: leading whitespace/control chars are stripped by Excel before it
    // evaluates a cell, so " =1+1" and "\t=cmd" must also be neutralized.
    expect(formatIsoTimestamp(' =1+1')).toBe("' =1+1");
    expect(formatIsoTimestamp('\t=1+1')).toBe("'\t=1+1");
  });

  it('falls back to a numeric mission time (not ISO) and rounds it, so the row stays parseable', () => {
    // G3 ROUND-TRIP CONTRACT CHANGE (deliberate): the time column MUST be a
    // number. The old test pinned an ISO string (`2026-09-05T10:01:15.000Z`) in
    // column 0 when `timeSec` was non-finite — a format `parseTelemetryCsv`
    // rejects ("time … is not a number"). The row builder now falls back to
    // `state.missionTimeSeconds`. With BOTH times non-finite the row is SKIPPED
    // (empty string) rather than emit a non-numeric time; the ISO helper is
    // retained separately (asserted below) but no longer reaches the export.
    expect(formatIsoTimestamp('2026-09-05T10:01:15Z')).toBe('2026-09-05T10:01:15.000Z');

    const snapshot = {
      timeSec: Number.NaN,
      timestamp: '2026-09-05T10:01:15Z',
      state: {
        missionTimeSeconds: 95,
        altitudeKm: 412.3,
        latitudeDeg: 10.001,
        longitudeDeg: 20.002,
        attitude: { ratesDegS: [0.1234, -0.2222, 0.3333] },
        reactionWheels: [
          { id: 1, currentDrawAmps: 0.123 },
          { id: 2, currentDrawAmps: 0.555, temperatureC: 31.2 },
        ],
        battery: { busVoltageV: 28.8, stateOfChargePct: 77.7 },
        propulsion: { tankPressureBar: 21.2 },
      },
    } as unknown as TelemetrySnapshot;
    // timeSec is NaN, so the fallback state.missionTimeSeconds (95) is the time.
    expect(buildHistoryCsvRow(snapshot).startsWith('95,')).toBe(true);

    // Both times non-finite → no representable time → the row is skipped.
    const noTime = { ...snapshot, state: { ...snapshot.state, missionTimeSeconds: Number.NaN } } as unknown as TelemetrySnapshot;
    expect(buildHistoryCsvRow(noTime)).toBe('');
  });
});
