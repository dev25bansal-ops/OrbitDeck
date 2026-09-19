/**
 * A04 audit (2026-09-19): unit suite for the aural annunciator core.
 *
 * jsdom has no AudioContext, so the pattern ENGINE degrades to a total
 * no-op here (isPlaying stays false) — that degradation is itself asserted.
 * What IS covered at full strength:
 *  - shouldSchedule, the pure BLOCKER-B1 gate (only a running clock may
 *    schedule beats; suspended/closed freeze currentTime and would stack
 *    silent nodes for a later blast);
 *  - the MAJOR-M4 consumer ref-count bookkeeping (acquire/release, last
 *    owner out stops the tone, legacy start/stop/stopAll share one owner
 *    bucket and can never silence a live ref-counted consumer).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { mccTones, shouldSchedule, type ToneOwner } from './mccTones';

describe('shouldSchedule — B1 pure scheduling gate', () => {
  it('only a running context may schedule beats', () => {
    expect(shouldSchedule('running')).toBe(true);
  });

  it('suspended (autoplay policy) is never schedulable', () => {
    expect(shouldSchedule('suspended')).toBe(false);
  });

  it('closed (torn-down tab) is never schedulable', () => {
    expect(shouldSchedule('closed')).toBe(false);
  });
});

describe('mccTones in a WebAudio-less environment (jsdom)', () => {
  it('every public method is total — no throw, no audible pattern', () => {
    const owner: ToneOwner = {};
    expect(() => mccTones.start('critical')).not.toThrow();
    expect(() => mccTones.acquire(owner, 'caution')).not.toThrow();
    expect(() => mccTones.stop('critical')).not.toThrow();
    expect(() => mccTones.release(owner)).not.toThrow();
    expect(() => mccTones.stopAll()).not.toThrow();
    expect(mccTones.isPlaying('critical')).toBe(false);
    expect(mccTones.isPlaying('caution')).toBe(false);
  });
});

describe('consumer ref-counting (A04 MAJOR-M4)', () => {
  beforeEach(() => {
    // Every test below releases its own owners; drain the legacy bucket as
    // a safety net so counts start from a known-zero baseline.
    mccTones.stopAll();
    expect(mccTones.isMuted()).toBe(false);
    expect(mccTones.consumerCount('critical')).toBe(0);
    expect(mccTones.consumerCount('caution')).toBe(0);
  });

  it('each acquire registers a distinct consumer', () => {
    const a: ToneOwner = {};
    const b: ToneOwner = {};
    mccTones.acquire(a, 'critical');
    expect(mccTones.consumerCount('critical')).toBe(1);
    mccTones.acquire(b, 'critical');
    expect(mccTones.consumerCount('critical')).toBe(2);
    // re-acquiring the SAME owner is idempotent (no double count)
    mccTones.acquire(a, 'critical');
    expect(mccTones.consumerCount('critical')).toBe(2);
    mccTones.release(a, 'critical');
    mccTones.release(b, 'critical');
    expect(mccTones.consumerCount('critical')).toBe(0);
  });

  it('one panel unmounting cannot silence another panel (M4 core case)', () => {
    const unmounting: ToneOwner = {};
    const surviving: ToneOwner = {};
    mccTones.acquire(unmounting, 'critical');
    mccTones.acquire(surviving, 'critical');
    mccTones.release(unmounting); // its unmount effect
    // The survivor's interest is intact — nothing was force-stopped.
    expect(mccTones.consumerCount('critical')).toBe(1);
    mccTones.release(surviving);
    expect(mccTones.consumerCount('critical')).toBe(0);
  });

  it('release(owner) without a tone retires the owner from BOTH tones', () => {
    const owner: ToneOwner = {};
    mccTones.acquire(owner, 'critical');
    mccTones.acquire(owner, 'caution');
    mccTones.release(owner);
    expect(mccTones.consumerCount('critical')).toBe(0);
    expect(mccTones.consumerCount('caution')).toBe(0);
  });

  it('legacy start/stop/stopAll share one owner bucket', () => {
    mccTones.start('caution');
    mccTones.start('caution'); // idempotent: one legacy consumer
    expect(mccTones.consumerCount('caution')).toBe(1);
    const live: ToneOwner = {};
    mccTones.acquire(live, 'caution');
    expect(mccTones.consumerCount('caution')).toBe(2);
    // Legacy stopAll must NOT evict the ref-counted consumer (B1-era bug:
    // a stray stopAll silencing every panel).
    mccTones.stopAll();
    expect(mccTones.consumerCount('caution')).toBe(1);
    mccTones.release(live, 'caution');
    expect(mccTones.consumerCount('caution')).toBe(0);
  });

  it('stop(tone) releases only the legacy interest, not live consumers', () => {
    const owner: ToneOwner = {};
    mccTones.start('critical');
    mccTones.acquire(owner, 'critical');
    mccTones.stop('critical');
    expect(mccTones.consumerCount('critical')).toBe(1);
    mccTones.release(owner, 'critical');
  });

  it('mute does not drop consumer bookkeeping (unmute re-arms live tones)', () => {
    const owner: ToneOwner = {};
    mccTones.acquire(owner, 'critical');
    mccTones.setMuted(true);
    expect(mccTones.consumerCount('critical')).toBe(1);
    mccTones.setMuted(false);
    expect(mccTones.consumerCount('critical')).toBe(1);
    mccTones.release(owner, 'critical');
    expect(mccTones.consumerCount('critical')).toBe(0);
  });
});
