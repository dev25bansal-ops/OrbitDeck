/**
 * G3 — the telemetry-recording ROUND TRIP.
 *
 * The replay bar ships "Export CSV" and "Load recording" side by side, but the
 * file Export produced could never be loaded back:
 *
 *   - Export's first header cell was `Timestamp`; the parser requires `time`.
 *   - Export's time was `T+MM:SS` (or ISO); the parser requires a NUMBER.
 *   - Export's channel names (`AltKm`, `BusVoltageV`, …) matched no catalog id,
 *     so even a hand-fixed file drove no console panel.
 *
 * This suite is the contract test for the fix: take a fixture ring buffer /
 * history, assemble the document with the REAL exporter, feed the EXACT text to
 * the REAL parser, and assert the parsed recording carries the same channel
 * ids and the same sample count, with each value equal to what the exporter
 * rounded to (tolerance 1e-4).
 *
 * The expected channel roster below is written as a LITERAL on purpose: the
 * test pins the published contract rather than importing whatever the exporter
 * happens to call its roster today, so a silent rename of a header cell fails
 * here instead of quietly changing every team's file.
 */
import { describe, expect, it } from 'vitest';
import { buildTelemetryCsv, TELEMETRY_CSV_HEADER } from '../../src/services/telemetryExport';
import { parseTelemetryCsv } from '../../src/data/telemetryRecording';
import { TelemetryRingBuffer } from '../../src/utils/telemetryRingBuffer';
import type { TelemetrySnapshot } from '../../src/types/replay';

/**
 * The canonical channel roster, in header order. Every id is a real
 * CHANNEL_CATALOG id, so a parsed export drives the console's strips.
 */
const EXPECTED_CHANNEL_IDS = [
  'flt-alt',
  'flt-vel',
  'flt-health',
  'flt-kp',
  'gnc-roll',
  'gnc-pitch',
  'gnc-yaw',
  'gnc-rate-x',
  'gnc-rw2-current',
  'eps-bus-v',
  'eps-soc',
  'eps-load-i',
  'eps-batt-t',
];

/** 12-slot ring frame, in the order twinStore pushes it. */
function ringValueFrame(v: {
  alt: number;
  rateX: number;
  rw2Current: number;
  busVoltage: number;
  soc: number;
}): number[] {
  return [
    v.alt, // 0 altitudeKm        → flt-alt
    12.9716, // 1 latitudeDeg    (no catalog id — dropped)
    77.5946, // 2 longitudeDeg   (no catalog id — dropped)
    v.rateX, // 3 ratesDegS[0]     → gnc-rate-x
    -0.04, // 4 ratesDegS[1]      (no catalog id — dropped)
    0.15, // 5 ratesDegS[2]       (no catalog id — dropped)
    0.42, // 6 RW-1 current       (no catalog id — dropped)
    v.rw2Current, // 7 RW-2 current → gnc-rw2-current
    24.1, // 8 RW-2 temperature   (no catalog id — dropped)
    v.busVoltage, // 9 bus voltage → eps-bus-v
    v.soc, // 10 battery SoC      → eps-soc
    18.2, // 11 tank pressure      (no catalog id — dropped)
  ];
}

function historySnapshot(timeSec: number): TelemetrySnapshot {
  return {
    timeSec,
    timestamp: '2026-12-01T00:00:00Z',
    state: {
      missionTimeSeconds: timeSec,
      altitudeKm: 412.3,
      velocityKmS: 7.612,
      globalHealth: 95.4,
      spaceWeather: { kpIndex: 2.4 },
      latitudeDeg: 12.9716,
      longitudeDeg: 77.5946,
      attitude: { rollDeg: 0.08, pitchDeg: -0.04, yawDeg: 0.15, ratesDegS: [0.1234, -0.2222, 0.3333] },
      reactionWheels: [
        { id: 1, currentDrawAmps: 0.42, speedRpm: 2450, temperatureC: 23.5 },
        { id: 2, currentDrawAmps: 0.555, speedRpm: 1820, temperatureC: 24.1 },
      ],
      battery: {
        busVoltageV: 28.8,
        stateOfChargePct: 77.7,
        totalCurrentAmps: 3.72,
        cells: [
          { id: 1, temperatureC: 21.4 },
          { id: 2, temperatureC: 24.1 },
        ],
      },
      propulsion: { tankPressureBar: 21.2 },
    },
  } as unknown as TelemetrySnapshot;
}

function parseOrThrow(csv: string) {
  const result = parseTelemetryCsv(csv);
  if (!result.ok) {
    throw new Error(`export rejected by the parser:\n${result.errors.map((e) => `  line ${e.line}: ${e.message}`).join('\n')}`);
  }
  return result.recording;
}

describe('Export CSV → Load recording round trip', () => {
  it('the exported document is accepted by the parser and keeps every catalog channel', () => {
    const ring = new TelemetryRingBuffer(600, 12);
    const history = [historySnapshot(0), historySnapshot(1), historySnapshot(2)];
    const csv = buildTelemetryCsv(ring, history);

    // The header is the published contract: `time` first, catalog ids after.
    expect(TELEMETRY_CSV_HEADER).toBe(`time,${EXPECTED_CHANNEL_IDS.join(',')}\n`);

    const recording = parseOrThrow(csv);
    expect(recording.channels).toEqual(EXPECTED_CHANNEL_IDS);
    expect(recording.timesSec).toEqual([0, 1, 2]);
    expect(recording.emptyCells).toBe(0);
  });

  it('a history-sourced export round-trips every value at the exporter’s rounding', () => {
    const ring = new TelemetryRingBuffer(600, 12);
    const history = [historySnapshot(0), historySnapshot(1)];
    const recording = parseOrThrow(buildTelemetryCsv(ring, history));

    const at = (channel: string, i: number) => recording.samples.get(channel)?.[i];
    const expectClose = (channel: string, i: number, expected: number) => {
      const got = at(channel, i);
      expect(typeof got, `${channel}[${i}] is present`).toBe('number');
      expect(Math.abs((got as number) - expected), `${channel}[${i}]`).toBeLessThanOrEqual(1e-4);
    };

    expectClose('flt-alt', 0, 412.3);
    expectClose('flt-vel', 0, 7.612);
    expectClose('flt-health', 0, 95.4);
    expectClose('flt-kp', 0, 2.4);
    expectClose('gnc-roll', 0, 0.08);
    expectClose('gnc-pitch', 0, -0.04);
    expectClose('gnc-yaw', 0, 0.15);
    expectClose('gnc-rate-x', 0, 0.1234);
    expectClose('gnc-rw2-current', 0, 0.555);
    expectClose('eps-bus-v', 0, 28.8);
    expectClose('eps-soc', 0, 77.7);
    expectClose('eps-load-i', 0, 3.72);
    expectClose('eps-batt-t', 0, 21.4);
    expectClose('eps-bus-v', 1, 28.8);
  });

  it('a ring-sourced export round-trips the channels the ring carries and leaves the rest absent', () => {
    const ring = new TelemetryRingBuffer(600, 12);
    for (let i = 0; i < 6; i += 1) {
      ring.push(i * 0.1, ringValueFrame({ alt: 400, rateX: 0.001, rw2Current: 0.2, busVoltage: 28, soc: 80 }));
    }
    // No history → the ring (span 0.5 s) wins.
    const recording = parseOrThrow(buildTelemetryCsv(ring, []));

    expect(recording.channels).toEqual(EXPECTED_CHANNEL_IDS);
    expect(recording.timesSec).toEqual([0, 0.1, 0.2, 0.3, 0.4, 0.5]);

    const expectClose = (channel: string, expected: number) => {
      const series = recording.samples.get(channel)!;
      for (let i = 0; i < series.length; i += 1) {
        expect(typeof series[i], `${channel}[${i}] is present`).toBe('number');
        expect(Math.abs((series[i] as number) - expected), `${channel}[${i}]`).toBeLessThanOrEqual(1e-4);
      }
    };
    expectClose('flt-alt', 400);
    expectClose('gnc-rate-x', 0.001);
    expectClose('gnc-rw2-current', 0.2);
    expectClose('eps-bus-v', 28);
    expectClose('eps-soc', 80);

    // Channels only the 1 Hz history can supply are honestly ABSENT, never 0.
    for (const ch of ['flt-vel', 'flt-health', 'gnc-roll', 'eps-load-i', 'eps-batt-t']) {
      const series = recording.samples.get(ch)!;
      expect(series, `${ch} column present`).toBeDefined();
      expect(series.every((v) => v === undefined), `${ch} stays absent`).toBe(true);
    }
  });
});
