/**
 * W59 — the CCSDS SPP packet rules, extracted from CCSDSPacketInspectorModal.tsx.
 *
 * WHY this split exists: the modal module carried two exported pure functions
 * (`crc16Ccitt` and `nextSequenceCount`) alongside its component, and oxlint's
 * `react(only-export-components)` rule (Vite Fast Refresh) reported both — so
 * every edit to the inspector markup triggered a full chunk reload instead of a
 * Fast Refresh patch. Neither function touches React: one is a CRC-16-CCITT
 * over a byte array, the other is the §4.2.2 per-APID sequence counter.
 *
 * G0/G1 (standards honesty): this surface visualises Space Packets only. It is
 * not a TM/TC transfer-frame inspector — no transfer-frame header, sync coding
 * or TC/CLTU is modelled — and SPP packets carry no frame check field, so the
 * trailing CRC-16 below is an illustrative trailer, not a frame check (FECF).
 * The two constants at the end of this file state the payload honesty (G1) and
 * the unsupported list (G0) in one place so the modal copy and its tests share
 * a single source.
 *
 * Both functions are pinned by `tests/unit/ccsds.test.ts` and
 * `tests/unit/ccsdsSequence.test.ts`, which now import them from here.
 */

// I15: CRC-16-CCITT (poly 0x1021 = x16+x12+x5+1). Shown by the inspector as an
// illustrative trailer only — an SPP packet has no frame check field; the
// transfer-frame FECF belongs to CCSDS 132.0-B-2 (TM) / 232.0-B-3 (TC).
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

/**
 * G2 — the canonical APID spelling: `0x` followed by exactly three UPPERCASE
 * hex digits (e.g. `0x101`). This is the same grammar the profile compiler
 * admits (`^0x[0-9A-F]{3}$`), so a table row, the filter options and the
 * detail panel spell an APID identically. Pure formatting: no validation.
 */
export function formatApid(apid: number): string {
  return `0x${apid.toString(16).toUpperCase().padStart(3, '0')}`;
}

/**
 * G1 — payload honesty, stated once here and rendered by the inspector.
 * The builder fills the user-data octets with random filler; the engineering
 * values come separately from twin state. A reader must not be able to mistake
 * one for a decoding of the other.
 */
export const PAYLOAD_ILLUSTRATIVE_NOTE =
  'Payload is illustrative: user-data octets are random filler — the values below are twin state, not decoded from payload bytes.';

/**
 * G0/G1 — the fixed packet-type / segmentation constraints and the layers this
 * surface does not represent, stated once here so copy and tests share it.
 * Every generated packet is type=telemetry (0) and unsegmented (grouping
 * flags 11); telecommand packets and segmented packets cannot be represented
 * today, and neither can transfer frames, SDLS or USLP.
 */
export const PACKET_CONSTRAINT_LABEL =
  'Telemetry packets only (type 0) · unsegmented only (flags 11)';

export const UNSUPPORTED_SCOPE_NOTE =
  'Not represented: TM/TC transfer frames (CCSDS 132.0/232.0), SDLS (355.0), USLP (732.1), segmented packets, TC packets.';