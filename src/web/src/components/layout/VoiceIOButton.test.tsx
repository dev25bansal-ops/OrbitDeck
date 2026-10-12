/**
 * VoiceIOButton — the push-to-talk (mic) control must be operable by keyboard.
 *
 * The mic is a hold-to-talk: pointerdown starts a recognition burst, pointerup
 * stops it. Before this suite it was the ONE control in the header with no
 * keyboard activation on the control itself — its only keyboard path was a
 * GLOBAL Shift+V listener on `window`, which (a) is not on the element, (b) is
 * not in its accessible name, and (c) is not exposed via aria-keyshortcuts, so
 * a screen-reader or keyboard-only user focusing the button had no discoverable
 * way to talk. That is a mouse-only control, which this file pins against.
 *
 * Pinned here:
 *  1. the keyboard alternative is DISCOVERABLE on the control (aria-keyshortcuts
 *     names Shift+V) — not only in the mouse-only `title` of the wrapping span;
 *  2. focusing the button and pressing Enter (the conventional activation key)
 *     STARTS the burst — the control responds to keyboard, not only pointer.
 *
 * Hermetic stubs (house rules — see MissionHeaderWorkspaceGrid.test.tsx): the
 * voice service is mocked so the REAL mic <button> renders (recognition
 * available) while the recognition session is a no-op; twinStore / socket /
 * command-logic / toast are stubbed so importing VoiceIOButton does not boot the
 * physics worker, a socket, or toast DOM. The component under test is the real
 * VoiceIOButton; only the leaf it reaches out to is replaced.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { VoiceIOButton } from './VoiceIOButton';

vi.mock('../../state/twinStore', () => ({
  twinStore: { isFollowing: () => false, executeCommand: async () => ({ success: true, message: '' }) },
}));
vi.mock('../../services/socketService', () => ({
  getRoomRole: () => 'INSTRUCTOR',
  isRoomConnected: () => false,
}));
vi.mock('../mcc/commandConsoleLogic', () => ({
  consoleAccess: () => ({ canUplink: true, label: 'INSTRUCTOR', allowedCommands: [] }),
}));
vi.mock('../../utils/toast', () => ({ showToast: () => {} }));
// The recognition service: force "available" so the real mic button renders, and
// make the session a no-op so startSession() only flips `listening` (the state
// that drives aria-pressed) without a real mic stream.
vi.mock('../../services/voiceIOService', () => {
  class PushToTalkSession {
    burstId = 1;
    constructor(_cfg: unknown) {}
    start() {}
    stop() {}
  }
  const voiceIO = {
    isRecognitionAvailable: () => true,
    isAnnunciationEnabled: () => false,
    setAnnunciation: () => {},
    speak: () => {},
    setPendingConfirm: () => {},
    getPendingConfirm: () => null,
    tryResolveConfirmWord: () => false,
    clearPendingConfirm: () => {},
    dispose: () => {},
  };
  return { voiceIO, PushToTalkSession, matchCommandPhrase: () => null };
});

afterEach(cleanup);

describe('VoiceIOButton — push-to-talk keyboard operability', () => {
  it('exposes its keyboard alternative on the control itself (not only a mouse title)', () => {
    render(<VoiceIOButton />);
    const mic = screen.getByRole('button', { name: /hold to talk/i });
    expect(mic).not.toBeNull();
    // The wrapping <span> carries the "or Shift+V" hint in a mouse-only title;
    // the control must also declare it for screen readers / keyboard help.
    expect(mic.getAttribute('aria-keyshortcuts')).toBe('Shift+V');
  });

  it('focusing the button and pressing Enter starts the burst (not mouse-only)', () => {
    render(<VoiceIOButton />);
    const mic = screen.getByRole('button', { name: /hold to talk/i });
    expect(mic.getAttribute('aria-pressed')).toBe('false');

    mic.focus();
    expect(document.activeElement).toBe(mic);

    // Enter is the conventional "activate this button" key. The hold-to-talk
    // semantics: keydown starts the burst.
    fireEvent.keyDown(mic, { key: 'Enter', code: 'Enter' });
    expect(mic.getAttribute('aria-pressed')).toBe('true');
  });

  it('Space also starts the burst (the other conventional activation key)', () => {
    render(<VoiceIOButton />);
    const mic = screen.getByRole('button', { name: /hold to talk/i });
    mic.focus();
    fireEvent.keyDown(mic, { key: ' ', code: 'Space' });
    expect(mic.getAttribute('aria-pressed')).toBe('true');
  });
});
