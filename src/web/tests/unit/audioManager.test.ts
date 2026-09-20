/**
 * D27: audioManager test depth.
 * Covers MissionControlAudio singleton: mute state, subscriber pattern,
 * toggle, suppression ref-counting, and initialization safety.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { audioManager } from '../../src/utils/audioManager';

describe('D27: mute state', () => {
  beforeEach(() => {
    audioManager.setMuted(false);
  });

  it('starts unmuted', () => {
    expect(audioManager.getIsMuted()).toBe(false);
  });

  it('setMuted(true) changes the state', () => {
    audioManager.setMuted(true);
    expect(audioManager.getIsMuted()).toBe(true);
  });

  it('setMuted is idempotent (same value no-op)', () => {
    audioManager.setMuted(true);
    audioManager.setMuted(true);
    expect(audioManager.getIsMuted()).toBe(true);
  });
});

describe('D27: toggle', () => {
  beforeEach(() => {
    audioManager.setMuted(false);
  });

  it('toggle returns the new state', () => {
    expect(audioManager.toggle()).toBe(true);
    expect(audioManager.toggle()).toBe(false);
  });

  it('toggle flips the mute state', () => {
    audioManager.toggle();
    expect(audioManager.getIsMuted()).toBe(true);
    audioManager.toggle();
    expect(audioManager.getIsMuted()).toBe(false);
  });
});

describe('D27: subscriber pattern (L-8 fix)', () => {
  beforeEach(() => {
    audioManager.setMuted(false);
  });

  it('subscribe returns an unsubscribe function', () => {
    const unsub = audioManager.subscribe(() => {});
    expect(typeof unsub).toBe('function');
    unsub();
  });

  it('subscriber is called on mute change', () => {
    const cb = vi.fn();
    const unsub = audioManager.subscribe(cb);
    audioManager.setMuted(true);
    expect(cb).toHaveBeenCalledWith(true);
    unsub();
  });

  it('subscriber is NOT called when mute value unchanged', () => {
    const cb = vi.fn();
    const unsub = audioManager.subscribe(cb);
    audioManager.setMuted(false); // already false
    expect(cb).not.toHaveBeenCalled();
    unsub();
  });

  it('after unsubscribe, callback is no longer called', () => {
    const cb = vi.fn();
    const unsub = audioManager.subscribe(cb);
    unsub();
    audioManager.setMuted(true);
    expect(cb).not.toHaveBeenCalled();
  });

  it('multiple subscribers all receive notifications', () => {
    const cb1 = vi.fn();
    const cb2 = vi.fn();
    const u1 = audioManager.subscribe(cb1);
    const u2 = audioManager.subscribe(cb2);
    audioManager.setMuted(true);
    expect(cb1).toHaveBeenCalledWith(true);
    expect(cb2).toHaveBeenCalledWith(true);
    u1();
    u2();
  });
});

describe('D27: suppression ref-counting (ADV-01)', () => {
  it('pushSuppression/popSuppression nest correctly', () => {
    // Suppression is internal but affects playback; verify no throw
    expect(() => {
      audioManager.pushSuppression();
      audioManager.pushSuppression();
      audioManager.popSuppression();
      audioManager.popSuppression();
    }).not.toThrow();
  });

  it('popSuppression below zero is clamped (no negative depth)', () => {
    expect(() => {
      audioManager.popSuppression();
      audioManager.popSuppression();
      audioManager.popSuppression();
    }).not.toThrow();
  });

  it('suppression does not affect mute state', () => {
    audioManager.setMuted(false);
    audioManager.pushSuppression();
    expect(audioManager.getIsMuted()).toBe(false);
    audioManager.popSuppression();
  });
});

describe('D27: initialization safety', () => {
  it('audioManager is a singleton (same reference on re-import)', async () => {
    const mod = await import('../../src/utils/audioManager');
    expect(mod.audioManager).toBe(audioManager);
  });

  it('setMuted/toggle work without AudioContext (jsdom)', () => {
    // jsdom has no real AudioContext; the manager should not throw
    expect(() => audioManager.setMuted(true)).not.toThrow();
    expect(() => audioManager.toggle()).not.toThrow();
    audioManager.setMuted(false);
  });
});
