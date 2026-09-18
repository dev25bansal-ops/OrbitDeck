import { describe, it, expect } from 'vitest';
import { crc16Ccitt } from '../../src/components/ccsds/CCSDSPacketInspectorModal';

describe('CCSDS CRC-16 (I15)', () => {
  it('produces known CCITT-FALSE vector', () => {
    const data = Array.from('123456789').map(c => c.charCodeAt(0));
    expect(crc16Ccitt(data).toString(16).toUpperCase()).toBe('29B1');
  });
  it('produces stable crc for header', () => {
    const header = [0x08, 0x01, 0xC0, 0x01, 0x00, 0x0E];
    const crc = crc16Ccitt(header);
    expect(crc).toBeGreaterThan(0);
    expect(crc).toBeLessThan(0xFFFF);
  });
});
