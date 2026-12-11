/**
 * Evidence bundle assembler — the pure half of step 6 v1.
 *
 * Pins the envelope contract a reviewer relies on:
 *   - schema/version and the INJECTED `assembledAt` (the assembler never reads
 *     the clock, so assembly is deterministic and testable);
 *   - `signedAar` and the embedded CSV carried VERBATIM (same reference / same
 *     string — no re-serialisation, no metadata header prepended);
 *   - the embedded CSV still satisfies the published G3 round-trip contract:
 *     its header line is `TELEMETRY_CSV_HEADER` and the REAL
 *     `parseTelemetryCsv` accepts it with no special-casing;
 *   - `journalSnapshot` is ABSENT (`in` check) until that step lands — an
 *     envelope must not name an artefact it does not carry;
 *   - `manifest.signatureScope` is `signedAarOnly`, so nobody mistakes the
 *     whole envelope (CSV included) for RS256-signed content;
 *   - empty buffers ⇒ header-only CSV, `rowCount` 0.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  assembleEvidenceBundle,
  downloadEvidenceBundle,
  truncateTelemetryCsv,
} from './evidenceBundle';
import type { SignedAarBundle } from './aarPersist';
import {
  TELEMETRY_CSV_HEADER,
  buildTelemetryCsv,
} from './telemetryExport';
import { parseTelemetryCsv } from '../data/telemetryRecording';
import { TelemetryRingBuffer } from '../utils/telemetryRingBuffer';

const ASSEMBLED_AT = '2026-12-10T12:00:00.000Z';

const signedAar: SignedAarBundle = {
  id: 'stored-1',
  storedAt: '2026-12-01T00:00:00Z',
  record: { scenarioId: 'SCN-ADCS-01', score: 91 },
  recordHash: 'a'.repeat(64),
  signature: 'c2lnbmF0dXJl',
  algorithm: 'RS256',
  signedOver: 'recordHash',
  verifyPath: '/api/aar/verify-signed?recordHash=aaaa&signature=c2ln',
};

/** Real ring buffer with two frames; slots the row builder reads are set. */
function ringWithFrames(): TelemetryRingBuffer {
  const ring = new TelemetryRingBuffer(600, 32);
  const values = (altKm: number) => {
    const v = new Array<number>(32).fill(0);
    v[0] = altKm; // flt-alt
    v[3] = 0.5; // gnc-rate-x
    v[7] = 0.12; // gnc-rw2-current
    v[9] = 28.1; // eps-bus-v
    v[10] = 87.5; // eps-soc
    return v;
  };
  ring.push(0, values(412.3));
  ring.push(0.1, values(412.4));
  return ring;
}

describe('assembleEvidenceBundle — envelope shape', () => {
  it('stamps schema, version and the injected assembledAt', () => {
    const bundle = assembleEvidenceBundle({
      signedAar,
      telemetryCsv: TELEMETRY_CSV_HEADER,
      assembledAtISO: ASSEMBLED_AT,
    });

    expect(bundle.schema).toBe('orbitdeck-evidence-bundle');
    expect(bundle.version).toBe(1);
    expect(bundle.assembledAt).toBe(ASSEMBLED_AT);
  });

  it('carries the signed AAR verbatim — same reference, no re-serialisation', () => {
    const bundle = assembleEvidenceBundle({
      signedAar,
      telemetryCsv: TELEMETRY_CSV_HEADER,
      assembledAtISO: ASSEMBLED_AT,
    });

    expect(bundle.signedAar).toBe(signedAar);
    expect(bundle.signedAar.recordHash).toBe('a'.repeat(64));
    expect(bundle.signedAar.signature).toBe('c2lnbmF0dXJl');
  });

  it('names the signature scope honestly: signedAarOnly, CSV unsigned', () => {
    const bundle = assembleEvidenceBundle({
      signedAar,
      telemetryCsv: TELEMETRY_CSV_HEADER,
      assembledAtISO: ASSEMBLED_AT,
    });

    expect(bundle.manifest.signatureScope).toBe('signedAarOnly');
    const byPath = new Map(bundle.manifest.artefacts.map((a) => [a.path, a]));
    expect(byPath.get('signedAar')?.signed).toBe(true);
    expect(byPath.get('telemetryCsv.csv')?.signed).toBe(false);
  });

  it('has NO journalSnapshot key until that step lands', () => {
    const bundle = assembleEvidenceBundle({
      signedAar,
      telemetryCsv: TELEMETRY_CSV_HEADER,
      assembledAtISO: ASSEMBLED_AT,
    });

    expect('journalSnapshot' in bundle).toBe(false);
  });
});

describe('assembleEvidenceBundle — embedded telemetry CSV', () => {
  it('embeds the CSV byte-for-byte (=== input, no metadata header)', () => {
    const csv = buildTelemetryCsv(ringWithFrames(), []);
    const bundle = assembleEvidenceBundle({
      signedAar,
      telemetryCsv: csv,
      assembledAtISO: ASSEMBLED_AT,
    });

    expect(bundle.telemetryCsv.csv).toBe(csv);
    expect(bundle.telemetryCsv.rowCount).toBe(2);
  });

  it('keeps the published header as line 1 and round-trips through the real parser', () => {
    const csv = buildTelemetryCsv(ringWithFrames(), []);
    const bundle = assembleEvidenceBundle({
      signedAar,
      telemetryCsv: csv,
      assembledAtISO: ASSEMBLED_AT,
    });

    expect(bundle.telemetryCsv.csv.split('\n')[0]).toBe(
      TELEMETRY_CSV_HEADER.trimEnd(),
    );
    const parsed = parseTelemetryCsv(bundle.telemetryCsv.csv);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.recording.timesSec).toEqual([0, 0.1]);
    }
  });

  it('empty buffers ⇒ header-only CSV and rowCount 0', () => {
    const csv = buildTelemetryCsv(new TelemetryRingBuffer(600, 32), []);
    expect(csv).toBe(TELEMETRY_CSV_HEADER);

    const bundle = assembleEvidenceBundle({
      signedAar,
      telemetryCsv: csv,
      assembledAtISO: ASSEMBLED_AT,
    });

    expect(bundle.telemetryCsv.csv).toBe(TELEMETRY_CSV_HEADER);
    expect(bundle.telemetryCsv.rowCount).toBe(0);
    // The parser REJECTS a zero-row document ("no data rows") — exactly why
    // rowCount is stamped on the envelope: an honest empty capture must not
    // masquerade as a parseable recording.
    const parsed = parseTelemetryCsv(bundle.telemetryCsv.csv);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.errors[0].message).toBe('no data rows');
  });
});

// ─── re-review MEDIUM 1 / HIGH refutation: the CSV is bounded on the mission clock ──
// The buffers are live after completion: the operator dwells on the certificate
// and post-completion frames keep arriving, so a click-time snapshot still
// contains dwell frames labelled as the signed run's evidence. The assembler
// truncates rows past the record's end-of-run MISSION time (`endMissionTimeSec`
// — the same clock the CSV `time` column is keyed by) and stamps the bound in
// the manifest. (It previously bounded by the wall-clock `durationSeconds`,
// a different clock with a different origin — the HIGH refutation this pins
// against regressing. These pins stay at the pure-assembler level with an
// already-mission-keyed bound; the modal-level pin proves the right VALUE is
// passed.) These pins cover the pure truncation, the manifest stamp, and the
// additive-envelope compatibility (`version: 1` unchanged).
describe('assembleEvidenceBundle — telemetry bound to the signed run', () => {
  /** Ring with frames at 0, 0.1 and a dwell frame at 95 s (run ends at mission 90 s). */
  function dwellRing(): TelemetryRingBuffer {
    const ring = new TelemetryRingBuffer(600, 32);
    const values = (altKm: number) => {
      const v = new Array<number>(32).fill(0);
      v[0] = altKm;
      v[3] = 0.5;
      v[7] = 0.12;
      v[9] = 28.1;
      v[10] = 87.5;
      return v;
    };
    ring.push(0, values(412.3));
    ring.push(0.1, values(412.4));
    ring.push(95, values(413.0)); // post-completion dwell frame
    return ring;
  }

  it('drops post-run rows past the bound and counts them (dwell frames excluded)', () => {
    const csv = buildTelemetryCsv(dwellRing(), []);
    const bundle = assembleEvidenceBundle({
      signedAar,
      telemetryCsv: csv,
      assembledAtISO: ASSEMBLED_AT,
      maxTelemetryTimeSec: 90,
    });

    expect(bundle.telemetryCsv.rowCount).toBe(2);
    expect(bundle.telemetryCsv.csv).not.toContain('\n95,');
    expect(bundle.manifest.telemetryCsvBound).toEqual({
      maxTimeSec: 90,
      rowsExcluded: 1,
      truncated: true,
    });
    // The surviving document still round-trips through the real parser.
    const parsed = parseTelemetryCsv(bundle.telemetryCsv.csv);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.recording.timesSec).toEqual([0, 0.1]);
  });

  it('keeps a row exactly at the bound (time <= maxTimeSec is inclusive)', () => {
    const csv = buildTelemetryCsv(dwellRing(), []);
    const bundle = assembleEvidenceBundle({
      signedAar,
      telemetryCsv: csv,
      assembledAtISO: ASSEMBLED_AT,
      maxTelemetryTimeSec: 95,
    });

    expect(bundle.telemetryCsv.rowCount).toBe(3);
    expect(bundle.manifest.telemetryCsvBound).toEqual({
      maxTimeSec: 95,
      rowsExcluded: 0,
      truncated: false,
    });
  });

  it('without a bound is unbounded and the manifest says so (maxTimeSec null)', () => {
    const csv = buildTelemetryCsv(dwellRing(), []);
    const bundle = assembleEvidenceBundle({
      signedAar,
      telemetryCsv: csv,
      assembledAtISO: ASSEMBLED_AT,
    });

    // Byte-for-byte: no truncation pass may touch the document.
    expect(bundle.telemetryCsv.csv).toBe(csv);
    expect(bundle.telemetryCsv.rowCount).toBe(3);
    expect(bundle.manifest.telemetryCsvBound).toEqual({
      maxTimeSec: null,
      rowsExcluded: 0,
      truncated: false,
    });
  });

  it('a non-finite bound applies nothing and stamps null, never a fabricated cut', () => {
    const csv = buildTelemetryCsv(dwellRing(), []);
    const bundle = assembleEvidenceBundle({
      signedAar,
      telemetryCsv: csv,
      assembledAtISO: ASSEMBLED_AT,
      maxTelemetryTimeSec: Number.NaN,
    });

    expect(bundle.telemetryCsv.csv).toBe(csv);
    expect(bundle.manifest.telemetryCsvBound.maxTimeSec).toBeNull();
    expect(bundle.manifest.telemetryCsvBound.rowsExcluded).toBe(0);
  });

  it('keeps the v1 envelope compatible: additive manifest field, version unchanged', () => {
    const csv = buildTelemetryCsv(dwellRing(), []);
    const bundle = assembleEvidenceBundle({
      signedAar,
      telemetryCsv: csv,
      assembledAtISO: ASSEMBLED_AT,
      maxTelemetryTimeSec: 90,
    });

    expect(bundle.version).toBe(1);
    expect(bundle.schema).toBe('orbitdeck-evidence-bundle');
    // JSON round-trip: the stamp survives serialisation (null-safe by design).
    const revived = JSON.parse(JSON.stringify(bundle)) as typeof bundle;
    expect(revived.manifest.telemetryCsvBound).toEqual({
      maxTimeSec: 90,
      rowsExcluded: 1,
      truncated: true,
    });
    expect(revived.telemetryCsv.rowCount).toBe(2);
  });

  // LOW (re-review): the additive-compatibility claim above was previously
  // pinned by JSON round-trip alone — which proves the bytes SURVIVE, not
  // that a pre-bound v1 reader can CONSUME them. Pin the actual contract:
  // strip the additive `telemetryCsvBound` field (a pre-bound v1 reader
  // never sees it) and assert the remaining document still parses as a
  // well-formed v1 envelope — every required key present with the right
  // type, and the embedded CSV still round-trips through the real G3 parser.
  it('a pre-bound v1 reader (telemetryCsvBound stripped) still parses a well-formed envelope', () => {
    const csv = buildTelemetryCsv(dwellRing(), []);
    const bundle = assembleEvidenceBundle({
      signedAar,
      telemetryCsv: csv,
      assembledAtISO: ASSEMBLED_AT,
      // Mission-clock end bound (see the dwell test above): row at 95 > 90
      // is post-run dwell and is excluded before the reader ever sees it.
      maxTelemetryTimeSec: 90,
    });

    // Simulate the older reader: parse the raw JSON, drop the additive field.
    const raw = JSON.parse(JSON.stringify(bundle)) as Record<string, unknown>;
    const manifest = raw.manifest as Record<string, unknown>;
    delete manifest.telemetryCsvBound;
    const v1 = raw as unknown as {
      schema: unknown;
      version: unknown;
      assembledAt: unknown;
      signedAar: { recordHash: unknown; signature: unknown; algorithm: unknown; verifyPath: unknown };
      telemetryCsv: { csv: unknown; rowCount: unknown };
      manifest: { signatureScope: unknown; artefacts: unknown };
    };

    // Required v1 keys, right types — the shape a pre-bound reader validates.
    expect(v1.schema).toBe('orbitdeck-evidence-bundle');
    expect(v1.version).toBe(1);
    expect(typeof v1.assembledAt).toBe('string');
    expect(typeof v1.signedAar.recordHash).toBe('string');
    expect(typeof v1.signedAar.signature).toBe('string');
    expect(v1.signedAar.algorithm).toBe('RS256');
    expect(typeof v1.signedAar.verifyPath).toBe('string');
    expect(typeof v1.telemetryCsv.csv).toBe('string');
    expect(typeof v1.telemetryCsv.rowCount).toBe('number');
    expect(v1.telemetryCsv.rowCount).toBe(2);
    expect(v1.manifest.signatureScope).toBe('signedAarOnly');
    expect(Array.isArray(v1.manifest.artefacts)).toBe(true);
    expect('telemetryCsvBound' in v1.manifest).toBe(false);
    expect('journalSnapshot' in v1).toBe(false);

    // And the embedded (bounded) CSV is still a document the real G3 parser
    // accepts with no special-casing — header verbatim, run rows only.
    const parsed = parseTelemetryCsv(v1.telemetryCsv.csv as string);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.recording.timesSec).toEqual([0, 0.1]);
  });

  // Item 3 disclosure: the bound is UPPER-only — a pre-run row (time <= bound)
  // survives, so the manifest object must not read as "only the signed run's
  // rows". The v1 bound carries exactly the three stamped keys (maxTimeSec,
  // rowsExcluded, truncated); the upper-only semantics are disclosed in the
  // module docs, and any future manifest disclosure key must update the
  // exact-shape pins in this file AND the modal suite together.
  it('stamps exactly the three v1 bound keys (upper-only semantics live in the docs, not a 4th key)', () => {
    const csv = buildTelemetryCsv(dwellRing(), []);
    const bundle = assembleEvidenceBundle({
      signedAar,
      telemetryCsv: csv,
      assembledAtISO: ASSEMBLED_AT,
      maxTelemetryTimeSec: 90,
    });

    expect(Object.keys(bundle.manifest.telemetryCsvBound).sort()).toEqual([
      'maxTimeSec',
      'rowsExcluded',
      'truncated',
    ]);
    // The pre-run row at time 0 is still present: only rows PAST the bound go.
    expect(bundle.telemetryCsv.csv).toContain('\n0,');
    expect(bundle.telemetryCsv.csv).not.toContain('\n95,');

    // Additive v1-safe: stripping the whole bound object (pre-bound reader)
    // leaves a well-formed envelope, and the bound object serialises cleanly.
    const revived = JSON.parse(JSON.stringify(bundle)) as typeof bundle;
    expect(revived.manifest.telemetryCsvBound).toEqual({
      maxTimeSec: 90,
      rowsExcluded: 1,
      truncated: true,
    });
    expect(revived.version).toBe(1);
  });

  it('truncateTelemetryCsv drops whole rows only — survivors are byte-identical lines', () => {
    const csv = buildTelemetryCsv(dwellRing(), []);
    const { csv: bounded, rowsExcluded } = truncateTelemetryCsv(csv, 90);

    expect(rowsExcluded).toBe(1);
    const survivors = bounded.split('\n').filter((line) => line !== '');
    const original = csv.split('\n').filter((line) => line !== '');
    expect(survivors).toEqual(original.slice(0, 3)); // header + 2 run rows
    expect(bounded.endsWith('\n')).toBe(true);
    expect(bounded.startsWith(TELEMETRY_CSV_HEADER)).toBe(true);
  });
});

describe('downloadEvidenceBundle — the download trigger', () => {
  it('downloads `${certNumber}.evidence.json` once and revokes the URL after the deferred window', () => {
    const bundle = assembleEvidenceBundle({
      signedAar,
      telemetryCsv: TELEMETRY_CSV_HEADER,
      assembledAtISO: ASSEMBLED_AT,
    });
    const createObjectURL = vi.fn<(blob: Blob | MediaSource) => string>(() => 'blob:evidence-bundle');
    const revokeObjectURL = vi.fn<(url: string) => void>(() => undefined);
    (URL as unknown as Record<string, unknown>).createObjectURL = createObjectURL;
    (URL as unknown as Record<string, unknown>).revokeObjectURL = revokeObjectURL;
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    // Finding 2 pin: revoke must be DEFERRED (telemetryExport idiom, 2000 ms),
    // never synchronous after `click()` — async-download browsers cancel
    // silently when the URL dies immediately. Capture the scheduled callback
    // instead of advancing a clock, so the pin cannot pass on a sync revoke.
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');

    try {
      downloadEvidenceBundle(bundle, 'OD-CERT-123456-TN26');

      expect(createObjectURL).toHaveBeenCalledTimes(1);
      const blob = createObjectURL.mock.calls[0][0] as Blob;
      expect(blob.type).toBe('application/json');
      expect(clickSpy).toHaveBeenCalledTimes(1);
      const anchor = clickSpy.mock.instances[0] as unknown as HTMLAnchorElement;
      expect(anchor.download).toBe('OD-CERT-123456-TN26.evidence.json');
      expect(anchor.download).toMatch(/\.evidence\.json$/);
      // Not revoked synchronously at return...
      expect(revokeObjectURL).not.toHaveBeenCalled();
      // ...but scheduled for the deferred window the codebase shares.
      const deferred = setTimeoutSpy.mock.calls.find((call) => call[1] === 2000);
      expect(deferred, 'revoke scheduled via setTimeout(..., 2000)').toBeDefined();
      (deferred![0] as () => void)();
      expect(revokeObjectURL).toHaveBeenCalledTimes(1);
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:evidence-bundle');
    } finally {
      clickSpy.mockRestore();
      setTimeoutSpy.mockRestore();
    }
  });
});
