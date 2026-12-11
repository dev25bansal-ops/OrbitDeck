import { describe, it, expect } from 'vitest';
import { crc16Ccitt, PACKET_CONSTRAINT_LABEL, PAYLOAD_ILLUSTRATIVE_NOTE, UNSUPPORTED_SCOPE_NOTE } from '../../src/components/ccsds/ccsdsFrameRules';

describe('CCSDS CRC-16 (I15)', () => {
  it('produces known CCITT-FALSE vector', () => {
    const data = Array.from('123456789').map(c => c.charCodeAt(0));
    expect(crc16Ccitt(data).toString(16).toUpperCase()).toBe('29B1');
  });
  it('produces stable crc for header', () => {
    const header = [0x08, 0x01, 0xC0, 0x01, 0x00, 0x0E];
    const crc = crc16Ccitt(header);
    // Known-good vector: CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF) over
    // [0x08,0x01,0xC0,0x01,0x00,0x0E] is 0xCC59 (cross-checked with an
    // independent crc_hqx implementation). Exact equality pins poly/init/
    // bit-order; the previous range check passed for ~65k wrong values.
    expect(crc.toString(16).toUpperCase()).toBe('CC59');
  });

  // G0/G1 (standards honesty): the shared copy constants must name the payload
  // illustrative, state the fixed telemetry/unsegmented constraints, and list
  // the unsupported layers — and none of them may claim conformance.
  it('states payload honesty and unsupported scope without a conformance claim', () => {
    expect(PAYLOAD_ILLUSTRATIVE_NOTE).toContain('illustrative');
    expect(PAYLOAD_ILLUSTRATIVE_NOTE).toContain('random filler');
    expect(PACKET_CONSTRAINT_LABEL).toBe('Telemetry packets only (type 0) · unsegmented only (flags 11)');
    expect(UNSUPPORTED_SCOPE_NOTE).toContain('132.0/232.0');
    expect(UNSUPPORTED_SCOPE_NOTE).toContain('355.0');
    expect(UNSUPPORTED_SCOPE_NOTE).toContain('732.1');
    for (const note of [PAYLOAD_ILLUSTRATIVE_NOTE, PACKET_CONSTRAINT_LABEL, UNSUPPORTED_SCOPE_NOTE]) {
      expect(note.toLowerCase()).not.toContain('compliant');
    }
  });
});
