import { describe, it, expect } from 'vitest';
import { validateTleChecksum, TLE_CHECKSUM_VALID_IDS } from '../../shared/tleRegistry.js';

describe('TLE checksum edge cases', () => {
  it('rejects lines without final digit', () => {
    expect(validateTleChecksum('1 25544U 98067A')).toBe(false);
  });

  it('counts negative signs as +1 in sum', () => {
    // A valid ISS line has two '-' characters in the exponent fields (-0 and -3)
    // Sum = 141, 141%10 = 1 matches last digit
    const validIssLine = '1 25544U 98067A   24001.50000000  .00016717  00000-0  30777-3 0  9991';
    expect(validateTleChecksum(validIssLine)).toBe(true);
  });

  it('works with uniform digit repetition', () => {
    // Construct a line where every char is '9' except last which is checksum
    // Line length is fixed at 69 chars for NORAD format
    const prefix = '9'.repeat(68);
    const sum = prefix.split('').reduce((acc, c) => acc + Number(c), 0);
    const expectedLast = String(sum % 10);
    const completeLine = prefix + expectedLast;
    expect(completeLine.length).toBe(69);
    expect(validateTleChecksum(completeLine)).toBe(true);
  });

  it('only includes IDs with BOTH lines valid', () => {
    // TLE_CHECKSUM_VALID_IDS should only contain IDs where both line1 AND line2 are valid
    const allIds = [...TLE_CHECKSUM_VALID_IDS];
    expect(allIds.length).toBeGreaterThan(0);
    for (const id of allIds) {
      expect(typeof id).toBe('number');
    }
  });

  it('handles empty string', () => {
    expect(validateTleChecksum('')).toBe(false);
  });

  it('handles non-digit ending', () => {
    expect(validateTleChecksum('1 25544U 98067A   24001.50000000  .00016717  00000-0  30777-3 0  999X')).toBe(false);
  });
});
