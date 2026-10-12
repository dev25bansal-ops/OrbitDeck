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
  // The suppression depth is a PRIVATE field with no getter, so a bare
  // `expect(...).not.toThrow()` observed nothing: it stayed green for a build
  // where push/pop were empty stubs. The only public surface that reads the
  // depth is the playback gate (`if (this.isMuted || this.suppressed) return;`
  // at the head of every play*), so every case below measures that gate.
  //
  // No AudioContext exists in jsdom, so `initContext()` leaves ctx null and
  // play* would return at the `if (!this.ctx) return` line REGARDLESS of
  // suppression. Installing a counting fake AudioContext makes the ctx non-null
  // so the suppression gate is the ONLY thing standing between the test and
  // audible nodes — which is what makes these assertions able to fail.
  let created: number;
  let startedOscillators: number;

  beforeEach(() => {
    created = 0;
    startedOscillators = 0;
    vi.stubGlobal('AudioContext', class {
      state = 'running';
      currentTime = 0;
      destination = {};
      resume = vi.fn();
      createOscillator = vi.fn(() => {
        created += 1;
        return {
          type: 'sine',
          frequency: { setValueAtTime: vi.fn() },
          connect: vi.fn(),
          start: vi.fn(() => { startedOscillators += 1; }),
          stop: vi.fn(),
        };
      });
      createGain = vi.fn(() => ({
        gain: {
          setValueAtTime: vi.fn(),
          exponentialRampToValueAtTime: vi.fn(),
        },
        connect: vi.fn(),
      }));
    });
    audioManager.setMuted(false);
  });

  afterEach(() => {
    // Drain any depth this block left behind: the singleton outlives the file.
    audioManager.popSuppression();
    audioManager.popSuppression();
    audioManager.popSuppression();
    audioManager.popSuppression();
    vi.unstubAllGlobals();
  });

  it('a cue plays when nothing is suppressing it', () => {
    audioManager.playWarningBeep();
    expect(startedOscillators, 'baseline: the gate must be OPEN with depth 0').toBe(1);
  });

  it('pushSuppression silences playback; popSuppression restores it', () => {
    audioManager.pushSuppression();
    audioManager.playWarningBeep();
    expect(startedOscillators, 'a suppressed console must build no oscillator').toBe(0);

    audioManager.popSuppression();
    audioManager.playWarningBeep();
    expect(startedOscillators, 'audio must resume once depth returns to 0').toBe(1);
  });

  it('ref-counts: ONE pop does not release a double push', () => {
    audioManager.pushSuppression();
    audioManager.pushSuppression();
    audioManager.popSuppression(); // depth 1 — still suppressed
    audioManager.playWarningBeep();
    expect(startedOscillators, 'nested suppression survives a single release').toBe(0);

    audioManager.popSuppression(); // depth 0 — released
    audioManager.playWarningBeep();
    expect(startedOscillators).toBe(1);
  });

  it('popSuppression below zero is clamped at 0 — an over-pop does not bank credit', () => {
    audioManager.popSuppression();
    audioManager.popSuppression();
    audioManager.playWarningBeep();
    expect(startedOscillators, 'depth never goes negative, so audio is NOT suppressed').toBe(1);

    // The clamp is what makes this observable. If the depth could go negative,
    // a single push after two pops would land back on 0 and leave audio OPEN —
    // which is exactly the state this assertion rejects. So the play that
    // follows MUST be silent, proving the two pops did not bank credit.
    audioManager.pushSuppression();
    audioManager.playWarningBeep();
    expect(startedOscillators, 'one push after over-popping must leave depth > 0, so the cue is silent').toBe(1);
  });

  it('suppression does not affect mute state', () => {
    audioManager.pushSuppression();
    expect(audioManager.getIsMuted()).toBe(false);
    expect(() => audioManager.popSuppression()).not.toThrow();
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
