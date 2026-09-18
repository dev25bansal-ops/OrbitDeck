import { describe, it, expect, afterEach } from 'vitest';
import { audioManager } from '../../src/utils/audioManager';
import { webxrManager } from '../../src/utils/webxrManager';

// W31: logic-only tests for the two DOM-heavy manager singletons.
//
// audioManager: the mute state machine (setMuted/toggle/subscribe) is pure
// subscriber logic with no Web Audio dependency — jsdom ships no AudioContext, so
// `initContext()` leaves `ctx` null and every play*() call early-returns. That
// makes the muted / no-AudioContext guard paths safely testable in Node.
//
// webxrManager: the AR session/hit-test/speech paths all require navigator.xr and
// document overlays — those are DOM-heavy and NOT covered here (see the skip note
// in the W31 report). Only the no-XR guard paths are pinned.

afterEach(() => {
  // Restore the shared singleton to its default (unmuted) state for the next file.
  audioManager.setMuted(false);
});

describe('audioManager mute state machine (W31, logic-only)', () => {
  it('starts unmuted', () => {
    expect(audioManager.getIsMuted()).toBe(false);
  });

  it('toggle() flips the state, returns the new value and notifies subscribers once per change', () => {
    const seen: boolean[] = [];
    const unsub = audioManager.subscribe((m) => seen.push(m));

    expect(audioManager.toggle()).toBe(true);
    expect(audioManager.getIsMuted()).toBe(true);
    expect(audioManager.toggle()).toBe(false);
    expect(audioManager.getIsMuted()).toBe(false);

    expect(seen).toEqual([true, false]);
    unsub();
  });

  it('setMuted(sameValue) is a no-op that does not re-notify subscribers (L-8 fix)', () => {
    const seen: boolean[] = [];
    const unsub = audioManager.subscribe((m) => seen.push(m));

    audioManager.setMuted(false); // already false -> no event
    audioManager.setMuted(true);
    audioManager.setMuted(true);  // already true -> no event

    expect(seen).toEqual([true]);
    expect(audioManager.getIsMuted()).toBe(true);
    unsub();
  });

  it('unsubscribe stops notifications', () => {
    const seen: boolean[] = [];
    const unsub = audioManager.subscribe((m) => seen.push(m));
    unsub();

    audioManager.setMuted(true);
    expect(seen).toEqual([]);
    expect(audioManager.getIsMuted()).toBe(true);
  });

  it('play*() never throws without an AudioContext, muted or unmuted', () => {
    // jsdom has no window.AudioContext -> initContext() leaves ctx null and every
    // play path early-returns. The muted branch returns before initContext entirely.
    audioManager.setMuted(true);
    expect(() => {
      audioManager.playCriticalAlarm();
      audioManager.playWarningBeep();
      audioManager.playCommandAck();
      audioManager.playTelemetryHeartbeat();
      audioManager.playRecoverySuccess();
    }).not.toThrow();

    audioManager.setMuted(false);
    expect(() => {
      audioManager.playCriticalAlarm();
      audioManager.playWarningBeep();
      audioManager.playCommandAck();
      audioManager.playTelemetryHeartbeat();
      audioManager.playRecoverySuccess();
    }).not.toThrow();
  });
});

describe('webxrManager no-XR guard paths (W31, logic-only)', () => {
  // AR session entry (enterAR), hit-test anchoring and the Web Speech command loop
  // are DOM/XR-heavy and intentionally NOT unit tested here.

  it('isSupported() resolves false when navigator.xr is unavailable (jsdom)', async () => {
    await expect(webxrManager.isSupported()).resolves.toBe(false);
  });

  it('isActive() is false outside a session and exitAR() is a safe no-op', () => {
    expect(webxrManager.isActive()).toBe(false);
    expect(() => webxrManager.exitAR()).not.toThrow();
    expect(webxrManager.isActive()).toBe(false);
  });
});
