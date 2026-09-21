/**
 * D-20: the journal parameters blob is bounded as a WHOLE — per-value byte
 * caps existed, but a hostile member could flood key names (one journal entry
 * ~GB across MAX_JOURNAL_EVENTS) because neither the schema nor the shrinker
 * capped key count or total payload. Pins the two new bounds.
 */
import { describe, it, expect, beforeAll } from 'vitest';

type Shrink = (p: Record<string, unknown> | undefined) => Record<string, unknown> | undefined;

describe('D-20 journal payload caps', () => {
  let shrink: Shrink;
  beforeAll(async () => {
    const mod = await import('../src/server.js');
    shrink = mod.__test__.journalSafeParameters;
  });

  it('caps the key count at 64', () => {
    const big: Record<string, unknown> = {};
    for (let i = 0; i < 200; i++) big[`key${i}`] = i;
    const out = shrink(big)!;
    expect(Object.keys(out).length).toBeLessThanOrEqual(64);
    expect(Object.keys(out).length).toBeGreaterThan(0);
  });

  it('caps the total serialized payload', () => {
    const big: Record<string, unknown> = {};
    for (let i = 0; i < 64; i++) big[`k${i}`] = 'x'.repeat(400);
    const out = shrink(big)!;
    const totalBytes = Object.entries(out).reduce((acc, [k, v]) => acc + k.length + String(v).length, 0);
    expect(totalBytes).toBeLessThanOrEqual(16 * 1024);
  });

  it('keeps small finite scalars intact', () => {
    expect(shrink({ a: 1, b: 'ok', c: true })).toEqual({ a: 1, b: 'ok', c: true });
  });

  it('still drops non-scalars and non-finite numbers', () => {
    expect(shrink({ a: { nested: true }, b: [1], c: Number.NaN, d: 1 })).toEqual({ d: 1 });
  });
});