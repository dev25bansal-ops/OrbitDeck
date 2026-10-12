/**
 * W59 — the CCSDS FRAME rules, extracted from CCSDSPacketInspectorModal.tsx.
 *
 * WHY this split exists: the modal module carried two exported pure functions
 * (`crc16Ccitt` and `nextSequenceCount`) alongside its component, and oxlint's
 * `react(only-export-components)` rule (Vite Fast Refresh) reported both — so
 * every edit to the inspector markup triggered a full chunk reload instead of a
 * Fast Refresh patch. Neither function touches React: one is a CRC-16-CCITT
 * over a byte array, the other is the §4.2.2 per-APID sequence counter.
 *
 * Both are pinned by `tests/unit/ccsds.test.ts` and `tests/unit/ccsdsSequence.test.ts`,
 * which now import them from here.
 */

// I15: CRC-16-CCITT (poly 0x1021 = x16+x12+x5+1) for CCSDS frame validation per CCSDS 133.0-B-2 §4
export function crc16Ccitt(bytes: number[]): number {
  let crc = 0xFFFF;
  for (const b of bytes) {
    crc ^= (b << 8);
    for (let i = 0; i < 8; i++) {
      if (crc & 0x8000) crc = ((crc << 1) ^ 0x1021) & 0xFFFF;
      else crc = (crc << 1) & 0xFFFF;
    }
  }
  return crc & 0xFFFF;
}

// FEAT-13: CCSDS 133.0-B-2 §4.2.2 requires the packet sequence count to be a per-APID
// monotonically incrementing counter (14-bit, wraps at 16384) — not random values.
// `counters` maps APID → next count; exported for unit testing.
export function nextSequenceCount(counters: Map<number, number>, apid: number): number {
  const current = counters.get(apid) ?? 0;
  const count = current & 0x3FFF;
  counters.set(apid, (count + 1) & 0x3FFF);
  return count;
}