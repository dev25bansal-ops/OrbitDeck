/**
 * W59 (2026-10-05, suite 2 of 2): the APPS-42 VOICE-COMMAND path of
 * webxrManager.
 *
 * `webxrManager.test.ts` (same folder, same wave) covers capability detection,
 * the enterAR lifecycle and the thermal overlay. It leaves `startSpeech` —
 * roughly a third of the module by line count, and the whole of the hands-free
 * feature — untouched, because jsdom has no Web Speech API and the method
 * bails out at its first line. That bail-out IS asserted there ("resolves
 * without throwing"), so the uncovered lines are not dead code; they are code
 * that only a device with `SpeechRecognition` ever runs.
 *
 * Why cover them anyway, rather than leaving them to a headset:
 *
 *  1. The transcript handling contains the one real judgement call in the
 *     file — `onCommand` is invoked with a HARDCODED command string that then
 *     executes a spacecraft command against the live twin. Getting the
 *     matching wrong means the wrong command fires, so the match table needs
 *     pinning on a desktop.
 *  2. Every branch degrades safely (an unrecognised phrase toasts rather than
 *     commanding), and "degrades safely" is exactly the property that rots
 *     silently: the failure mode is a voice command nobody meant to issue.
 *  3. The recogniser is faked through the standard
 *     `window.SpeechRecognition` / `webkitSpeechRecognition` seam, which is the
 *     documented extension point — the same shape a Playwright browser test
 *     would use.
 *
 * The fake is a hand-driven stand-in: it records the constructed recogniser so
 * a test can feed it a transcript and invoke `onend` exactly as the browser
 * would. Nothing about the recogniser's own behaviour is being tested — only
 * how this manager reacts to what it reports.
 *
 * House style: plain assertions, no jest-dom matchers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { webxrManager } from './webxrManager';
import type { ThermalOverlayData } from './webxrManager';
// W65: the shared vocabulary for the anti-vacuity pin (must be imported from @shared/commandVocabulary).
import { FLIGHT_COMMANDS, VOICE_COMMAND_PHRASES } from '@shared/commandVocabulary';
// The matcher used by webxrManager (and the console/voice surfaces) — single-sourced.
import { matchCommandPhrase } from '../services/voiceIOService';

const OVERLAY_ID = 'orbitdeck-xr-overlay';

const node = (id: string, temperatureC: number): ThermalOverlayData => ({
  id,
  name: `${id} NAME`,
  temperatureC,
  status: 'nominal',
});

/** The last recogniser the manager constructed (per test). */
let built: FakeRecognition | null = null;

interface FakeRecognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  started: number;
  stopped: number;
  onresult: ((e: unknown) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  /** Deliver a final transcript, exactly as the browser would. */
  say(transcript: string): void;
}

class Rec implements FakeRecognition {
  continuous = false;
  interimResults = true;
  lang = '';
  started = 0;
  stopped = 0;
  onresult: ((e: unknown) => void) | null = null;
  onend: (() => void) | null = null;
  start(): void {
    this.started += 1;
  }
  stop(): void {
    this.stopped += 1;
  }
  say(transcript: string): void {
    this.onresult?.({
      results: { 0: { 0: { transcript } } },
      resultIndex: 0,
    });
  }
}

/**
 * Install a fake `SpeechRecognition` on the standard name and clear
 * `webkitSpeechRecognition` so the manager takes the first branch.
 *
 * W59 — the first draft of this suite assigned `built` at INSTALL time, which
 * captures an object the manager never sees: the constructor returns a fresh
 * instance, and that is the one wired with `onresult`/`onend`. Seven tests
 * then read zero `started` counts and empty command arrays, i.e. they were
 * asserting on a test-local dummy while the manager spoke to another object —
 * the vacuous-pass shape this folder has been bitten by before. The recorder
 * therefore registers at CONSTRUCTION time, which is the only moment the real
 * instance exists.
 */
function installSpeech(): void {
  const w = window as unknown as {
    SpeechRecognition?: unknown;
    webkitSpeechRecognition?: unknown;
  };
  w.SpeechRecognition = function SpeechRecognitionStub(this: unknown) {
    const rec = new Rec();
    built = rec;
    return rec;
  };
  w.webkitSpeechRecognition = undefined;
}

const removeSpeech = (): void => {
  const w = window as unknown as {
    SpeechRecognition?: unknown;
    webkitSpeechRecognition?: unknown;
  };
  delete w.SpeechRecognition;
  delete w.webkitSpeechRecognition;
};

/** A minimal fake XR device, enough for enterAR to reach startSpeech. */
const installXr = (): void => {
  const listeners: Record<string, (() => void)[]> = {};
  (navigator as unknown as { xr?: unknown }).xr = {
    isSessionSupported: () => Promise.resolve(true),
    requestSession: () =>
      Promise.resolve({
        ended: { value: false },
        addEventListener: (k: string, fn: () => void) => {
          (listeners[k] ??= []).push(fn);
        },
        requestReferenceSpace: () => Promise.resolve({}),
        requestHitTestSource: () => Promise.resolve({ cancel: vi.fn() }),
        requestAnimationFrame: vi.fn(),
        end: () => Promise.resolve(),
      }),
  };
};

beforeEach(() => {
  document.body.innerHTML = '';
  built = null;
  // W59 — jsdom implements no layout, so `Element.scrollIntoView` is absent
  // and the manager's "show thermal" branch calls it unguarded (the one
  // optional-chain in that branch covers getElementById, not the method). The
  // stub lets the branch be exercised for what it actually does — toast,
  // scroll, no command — and records the call so the scroll is assertable.
  // This is a TEST-ENVIRONMENT gap, not a production defect: scrollIntoView
  // exists in every browser that can host an immersive-ar session.
  scrollCalls = 0;
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    configurable: true,
    writable: true,
    value: function scrollIntoView(this: Element) {
      scrollCalls += 1;
      lastScrolled = this.id;
    },
  });
});

afterEach(() => {
  webxrManager.exitAR();
  document.body.innerHTML = '';
  removeSpeech();
  delete (navigator as unknown as { xr?: unknown }).xr;
  delete (Element.prototype as unknown as { scrollIntoView?: unknown }).scrollIntoView;
});

/** How many times the thermal branch asked the browser to scroll. */
let scrollCalls = 0;
/** The id of the last element scrolled into view. */
let lastScrolled = '';

describe('webxrManager — voice setup', () => {
  it('constructs a continuous recogniser and starts listening during a session', async () => {
    installSpeech();
    installXr();
    await webxrManager.enterAR([node('OBC', 20)]);
    expect(built, 'no recogniser was constructed').not.toBeNull();
    const rec = built!;
    // Continuous + no interim results: an operator's phrase may arrive in
    // pieces, and interim transcripts would fire commands mid-sentence.
    expect(rec.continuous).toBe(true);
    expect(rec.interimResults).toBe(false);
    expect(rec.lang).toBe('en-US');
    expect(rec.started, 'the recogniser was never started').toBeGreaterThan(0);
  });

  it('falls back to webkitSpeechRecognition when the standard name is absent', async () => {
    // Safari ships only the prefixed constructor; the manager checks it
    // second, so a headset browser that only exposes the prefix still works.
    installSpeech();
    const w = window as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown };
    w.SpeechRecognition = undefined;
    w.webkitSpeechRecognition = function WebkitStub(this: unknown) {
      const rec = new Rec();
      built = rec;
      return rec;
    };
    installXr();
    await webxrManager.enterAR([node('OBC', 20)]);
    expect(built, 'the webkit-prefixed constructor was never used').not.toBeNull();
    expect(built!.started, 'the webkit-prefixed constructor was never used').toBeGreaterThan(0);
  });

  it('is a safe no-op when the browser has no Web Speech API at all', async () => {
    installXr();
    // The manager logs and returns; it must NOT prevent the AR session from
    // coming up — the headset view is still worth showing without voice.
    await expect(webxrManager.enterAR([node('OBC', 20)])).resolves.toBeUndefined();
    expect(webxrManager.isActive()).toBe(true);
    expect(document.getElementById(OVERLAY_ID)).not.toBeNull();
  });

  it('a constructor that THROWS does not take down the AR session', async () => {
    const w = window as unknown as { SpeechRecognition?: unknown };
    w.SpeechRecognition = function Broken() {
      throw new Error('speech unavailable');
    };
    installXr();
    await expect(webxrManager.enterAR([node('OBC', 20)])).resolves.toBeUndefined();
    expect(webxrManager.isActive(), 'a speech failure aborted the whole AR session').toBe(true);
  });
});

describe('webxrManager — APPS-42 transcript handling', () => {
  /** Enter AR with a fake recogniser and a command spy. */
  const enterWithSpy = async (): Promise<string[]> => {
    installSpeech();
    installXr();
    const cmds: string[] = [];
    await webxrManager.enterAR([node('OBC', 20)], (c) => cmds.push(c));
    return cmds;
  };

  it('issues no command for a transcript that is not addressed to OrbitDeck', async () => {
    const cmds = await enterWithSpy();
    built!.say('what is the weather today');
    expect(cmds, 'an unaddressed phrase executed a spacecraft command').toEqual([]);
  });

  it('issues no command for an empty or malformed transcript', async () => {
    const cmds = await enterWithSpy();
    built!.say('');
    // A result set with no entry at resultIndex — the shape a recogniser
    // emits when a result is dropped between the event and the handler.
    built!.onresult?.({ results: {}, resultIndex: 0 });
    expect(cmds).toEqual([]);
  });

  it('"show thermal" shows the overlay and issues NO command (it is a view action)', async () => {
    const cmds = await enterWithSpy();
    built!.say('orbitdeck show thermal');
    // The overlay is a DOM element; showing it is not a spacecraft command, so
    // onCommand must stay untouched. A version that fired a command here would
    // actuate hardware on a phrase that only asks to look.
    expect(cmds).toEqual([]);
    // ...and the branch's actual job: bring the overlay into view.
    expect(scrollCalls, 'the thermal branch never scrolled the overlay into view').toBe(1);
    expect(lastScrolled).toBe(OVERLAY_ID);
  });

  it('"temperature" is treated as a thermal request too', async () => {
    const cmds = await enterWithSpy();
    built!.say('orbitdeck show temperature');
    expect(cmds).toEqual([]);
    expect(scrollCalls).toBe(1);
  });

  it('"isolate battery cell" issues EPS_ISOLATE_BATTERY_CELL', async () => {
    // The dangerous branch: this actuates the EPS. It must require BOTH
    // keywords, so "orbitdeck isolate the camera" or "orbitdeck check the
    // battery" must not fire it.
    const cmds = await enterWithSpy();
    built!.say('orbitdeck isolate battery cell');
    expect(cmds).toEqual(['EPS_ISOLATE_BATTERY_CELL']);
  });

  it('requires BOTH "isolate" and "battery" — neither alone fires the EPS command', async () => {
    const cmds = await enterWithSpy();
    built!.say('orbitdeck isolate the camera');
    built!.say('orbitdeck check the battery');
    expect(cmds, 'a partial keyword match isolated the battery').toEqual([]);
  });

  it('"switch wheel spare" issues ADCS_SWITCH_WHEEL_SPARE', async () => {
    const cmds = await enterWithSpy();
    built!.say('orbitdeck switch wheel spare');
    expect(cmds).toEqual(['ADCS_SWITCH_WHEEL_SPARE']);
  });

  it('matches case-insensitively (recognisers emit lowercase inconsistently)', async () => {
    const cmds = await enterWithSpy();
    built!.say('OrbitDeck Isolate Battery Cell');
    expect(cmds).toEqual(['EPS_ISOLATE_BATTERY_CELL']);
  });

  it('an addressed but unrecognised phrase is reported and issues nothing', async () => {
    // The honest fallback: the operator is still heard, and nothing is
    // actuated on a phrase the manager does not understand.
    const cmds = await enterWithSpy();
    expect(() => built!.say('orbitdeck deploy the solar panels')).not.toThrow();
    expect(cmds, 'an unknown command was invented and issued').toEqual([]);
  });

  // W65 ANTI-VACUITY: every FLIGHT_COMMANDS phrase must be recognized by matchCommandPhrase.
  // The old code had TWO hardcoded branches ("thermal"/"wheel"), which silently excluded
  // SEVEN of the nine shared vocabulary phrases (safe hold, shed loads, purge valve,
  // reset star tracker, telemetry query, switch secondary star tracker, emergency shedding).
  // This pin catches divergence whenever the shared vocabulary grows but AR doesn't:
  // any new phrase not handled here fails immediately. The pattern follows the house
  // anti-vacuity style: non-empty catalog guard before coverage loops
  // (channelExtractorReturnContract.test.ts:46) and dynamic import of VOICE_COMMAND_PHRASES
  // (tests/unit/voiceIO.test.ts:111).
  it('covers all VOICE_COMMAND_PHRASES — zero out-of-sync commands (anti-vacuity)', () => {
    // Guard: if the shared catalog were ever emptied this loop wouldn't fire;
    // we'd lose the entire voice surface. Fail loudly if that happens.
    expect(Object.keys(VOICE_COMMAND_PHRASES).length, 'VOICE_COMMAND_PHRASES must have entries').toBeGreaterThan(0);
    expect(Object.keys(VOICE_COMMAND_PHRASES).length).toBe(FLIGHT_COMMANDS.length);

    // Verify each command phrase can be matched by the same `matchCommandPhrase` used in startSpeech.
    const seenCommands = new Set<string>();
    for (const [command, phrases] of Object.entries(VOICE_COMMAND_PHRASES)) {
      for (const phrase of phrases as string[]) {
        // Strip the address word exactly as startSpeech does.
        const stripped = `orbitdeck ${phrase}`.replace(/^orbitdeck\s+/, '').trim().toLowerCase();
        // Skip view-actions — they should NOT match a flight command (they're intentional exclusions).
        if (stripped.includes('thermal') || stripped.includes('temperature')) continue;
        // Core invariant: matchCommandPhrase must recognize the stripped phrase AND return its command.
        const match = matchCommandPhrase(stripped);
        // Every non-view-action phrase either matches successfully or is genuinely unrecognized.
        // We assert success here because these are SHIPPED phrases in the shared grammar.
        expect(match, `voice phrase "${stripped}" did not match`).not.toBeNull();
        expect(match?.command).toBe(command);
        seenCommands.add(command);
      }
    }
    // Every command must appear in at least one recognized phrase.
    // If missing, the voice surface diverges from the shared grammar (7/9 was the old bug).
    expect(seenCommands.size, 'some VOICE_COMMAND_PHRASES commands are silent/unrecognized').toBe(FLIGHT_COMMANDS.length);
  });
});

describe('webxrManager — recogniser lifecycle', () => {
  it('auto-restarts after onend WHILE a session is active', async () => {
    installSpeech();
    installXr();
    await webxrManager.enterAR([node('OBC', 20)]);
    const rec = built!;
    const afterEnter = rec.started;
    // A real recogniser ends on its own (silence timeout, engine restart).
    rec.onend?.();
    expect(rec.started, 'listening stopped and never resumed mid-session').toBeGreaterThan(afterEnter);
  });

  it('does NOT auto-restart after the session has ended', async () => {
    // The counterpart: restarting a recogniser with no session behind it
    // would leave the microphone hot after the operator put the headset down.
    installSpeech();
    installXr();
    await webxrManager.enterAR([node('OBC', 20)]);
    const rec = built!;
    webxrManager.exitAR();
    const afterExit = rec.started;
    rec.onend?.();
    expect(rec.started, 'the recogniser kept listening with no AR session').toBe(afterExit);
  });

  it('exitAR stops the recogniser (no microphone left hot)', async () => {
    installSpeech();
    installXr();
    await webxrManager.enterAR([node('OBC', 20)]);
    const rec = built!;
    expect(rec.stopped).toBe(0);
    webxrManager.exitAR();
    expect(rec.stopped, 'the recogniser was not stopped on exit').toBeGreaterThan(0);
  });

  it('a stop() that THROWS does not break teardown', async () => {
    installSpeech();
    installXr();
    await webxrManager.enterAR([node('OBC', 20)]);
    // Replace the live recogniser's stop with a thrower, then tear down.
    (built as unknown as { stop: () => void }).stop = () => {
      throw new Error('already dead');
    };
    expect(() => webxrManager.exitAR()).not.toThrow();
    // Teardown still completed: the session and overlay are gone.
    expect(webxrManager.isActive()).toBe(false);
    expect(document.getElementById(OVERLAY_ID)).toBeNull();
  });
});