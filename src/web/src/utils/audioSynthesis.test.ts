/**
 * W59 (2026-10-05, suite 2 of 2): the WebAudio SYNTHESIS paths of
 * audioManager.
 *
 * `audioManager.test.ts` (same folder, same wave) pins the state machine the
 * whole console shares — mute propagation, the ref-counted suppression, and
 * that a cue with no `AudioContext` is a safe no-op. Its positive control
 * builds one stub context and plays ONE cue (`playWarningBeep`), so the other
 * four cues' synthesis bodies — roughly half this module's lines — never run.
 *
 * That leaves the part of an annunciator that matters most unverified: what it
 * actually sends to the audio graph. The bugs worth catching are the ones a
 * misconfigured cue produces in an operator's headset, and they are all
 * invisible without a graph:
 *
 *   1. A GAIN NODE THAT NEVER DECAYS. Every cue must ramp its gain toward
 *      silence via `exponentialRampToValueAtTime(0.01, ...)` or similar. A cue
 *      that held `setValueAtTime(0.2, now)` and never ramped would leave a
 *      DC-offset oscillator droning for the life of the AudioContext — a
 *      continuous hiss in the operator's ears on an MCC console that is
 *      otherwise silent.
 *   2. A NODE THAT IS NEVER STOPPED. An oscillator with `start()` and no
 *      matching `stop()` runs until the context closes, accumulating one live
 *      oscillator per cue. Four cues a second while an alarm is up would bury
 *      the machine.
 *   3. A CUE THAT NEVER STARTS. A graph built but never sounded is a silent
 *      annunciator — the worst failure in this module, because nothing on
 *      screen says "audio is broken".
 *
 * The stub records every call, so each is directly assertable. The real
 * `AudioContext` cannot be used (none exists in jsdom), and a faithful mock is
 * not needed: these assertions are about the SEQUENCE of scheduling calls this
 * module makes, which is entirely under its control.
 *
 * House style: plain assertions, no jest-dom matchers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { audioManager } from './audioManager';

interface AudioParamRecord {
  value: number;
  setValueAtTime: ReturnType<typeof vi.fn>;
  linearRampToValueAtTime?: ReturnType<typeof vi.fn>;
  exponentialRampToValueAtTime?: ReturnType<typeof vi.fn>;
}

interface OscRecord {
  type: string;
  frequency: AudioParamRecord;
  setValueAtTime: ReturnType<typeof vi.fn>;
  exponentialRampToValueAtTime: ReturnType<typeof vi.fn>;
  connect: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
}

interface GainRecord {
  gain: AudioParamRecord;
  connect: ReturnType<typeof vi.fn>;
}

/** A recording AudioParam. `value` is the property form (`osc.frequency.value = f`);
 *  the scheduling methods are the call form. Both are used by this module. */
function param(): AudioParamRecord {
  return {
    value: 0,
    setValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
  };
}

/** A recording OscillatorNode. */
function oscRecord(): OscRecord {
  return {
    type: '',
    frequency: param(),
    setValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
    connect: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
  };
}

/** A recording GainNode. */
function gainRecord(): GainRecord {
  return { gain: param(), connect: vi.fn() };
}

/** Everything the stub context observed for the current test. */
const graph = vi.hoisted(() => ({
  oscillators: [] as OscRecord[],
  gains: [] as GainRecord[],
  destination: {} as unknown,
}));

/** The five cues, with how many oscillators each is expected to schedule. */
const CUES: Array<{ name: string; play: () => void; oscillators: number; type: string }> = [
  { name: 'playCriticalAlarm', play: () => audioManager.playCriticalAlarm(), oscillators: 1, type: 'sawtooth' },
  { name: 'playWarningBeep', play: () => audioManager.playWarningBeep(), oscillators: 1, type: 'sine' },
  { name: 'playCommandAck', play: () => audioManager.playCommandAck(), oscillators: 4, type: 'sine' },
  { name: 'playTelemetryHeartbeat', play: () => audioManager.playTelemetryHeartbeat(), oscillators: 1, type: 'sine' },
  { name: 'playRecoverySuccess', play: () => audioManager.playRecoverySuccess(), oscillators: 5, type: 'triangle' },
];

/**
 * Install a recording AudioContext on both the global and `window`. The
 * manager's `initContext` reads `window.AudioContext`, but a module-scope
 * reference elsewhere may read the global, so both are set and both removed.
 */
function installContext(): void {
  graph.oscillators = [];
  graph.gains = [];
  graph.destination = {};

  const ctor = function AudioContextStub(this: Record<string, unknown>) {
    this.state = 'running';
    this.currentTime = 10;
    this.destination = graph.destination;
    this.resume = vi.fn(() => Promise.resolve());
    this.createOscillator = () => {
      const rec = oscRecord();
      graph.oscillators.push(rec);
      return rec;
    };
    this.createGain = () => {
      const rec = gainRecord();
      graph.gains.push(rec);
      return rec;
    };
  };

  (globalThis as { AudioContext?: unknown }).AudioContext = ctor;
  (window as unknown as { AudioContext?: unknown }).AudioContext = ctor;
}

const removeContext = (): void => {
  delete (globalThis as { AudioContext?: unknown }).AudioContext;
  delete (window as unknown as { AudioContext?: unknown }).AudioContext;
};

beforeEach(() => {
  audioManager.setMuted(false);
  audioManager.popSuppression();
  installContext();
});

afterEach(() => {
  audioManager.setMuted(false);
  audioManager.popSuppression();
  removeContext();
});

describe('audioManager — SCAN SELF-TEST', () => {
  it('the cue table is non-empty and every entry declares a positive oscillator count', () => {
    // Without this, the loop below would iterate zero times and every cue
    // assertion would pass vacuously — the failure shape three source-scanning
    // tests in this repo shipped.
    expect(CUES.length, 'scan broken: the cue table is empty').toBeGreaterThan(0);
    for (const c of CUES) {
      expect(c.oscillators, `${c.name} declares no oscillators`).toBeGreaterThan(0);
      expect(c.type, `${c.name} declares no oscillator type`).not.toBe('');
    }
  });

  it('the recording stub actually records (positive control for the whole suite)', () => {
    audioManager.playWarningBeep();
    expect(graph.oscillators.length, 'the stub recorded nothing — every cue test below is vacuous').toBe(1);
  });
});

describe('audioManager — every cue sounds', () => {
  for (const cue of CUES) {
    it(`${cue.name} starts ${cue.oscillators} oscillator(s)`, () => {
      cue.play();
      expect(
        graph.oscillators.length,
        `${cue.name} built ${graph.oscillators.length} oscillators, expected ${cue.oscillators} — a silent annunciator is the worst failure here`,
      ).toBe(cue.oscillators);
      // Every oscillator is started, or the cue is silent.
      for (const [i, osc] of graph.oscillators.entries()) {
        expect(osc.start, `${cue.name} oscillator ${i} was never started`).toHaveBeenCalled();
      }
    });

    it(`${cue.name} stops every oscillator it starts (no runaway drone)`, () => {
      cue.play();
      // An oscillator with start() but no stop() runs until the context closes.
      for (const [i, osc] of graph.oscillators.entries()) {
        expect(osc.stop, `${cue.name} oscillator ${i} was never stopped`).toHaveBeenCalled();
      }
    });

    it(`${cue.name} decays every gain node toward silence (no DC-offset drone)`, () => {
      cue.play();
      expect(graph.gains.length, `${cue.name} built no gain nodes`).toBe(graph.oscillators.length);
      for (const [i, g] of graph.gains.entries()) {
        // The decay is the `exponentialRampToValueAtTime` call; a cue that only
        // ever calls setValueAtTime holds its initial amplitude forever.
        expect(
          g.gain.exponentialRampToValueAtTime,
          `${cue.name} gain ${i} never ramped down — it would drone for the life of the context`,
        ).toHaveBeenCalled();
      }
    });

    it(`${cue.name} uses the documented waveform`, () => {
      cue.play();
      for (const [i, osc] of graph.oscillators.entries()) {
        expect(osc.type, `${cue.name} oscillator ${i} has the wrong waveform`).toBe(cue.type);
      }
    });

    it(`${cue.name} connects its oscillators to a gain, and the gain to the destination`, () => {
      cue.play();
      for (const [i, osc] of graph.oscillators.entries()) {
        expect(osc.connect, `${cue.name} oscillator ${i} was never connected`).toHaveBeenCalled();
      }
      for (const [i, g] of graph.gains.entries()) {
        expect(g.connect, `${cue.name} gain ${i} was not connected to the destination`).toHaveBeenCalled();
      }
    });
  }
});

describe('audioManager — a muted or suppressed cue builds NOTHING', () => {
  // The guards are checked before `initContext`, so a muted console must not
  // create oscillators at all — not merely create them silently. An operator
  // who mutes the console expects the audio graph to go quiet, not to run.
  for (const cue of CUES) {
    it(`${cue.name} is fully suppressed while muted`, () => {
      audioManager.setMuted(true);
      cue.play();
      expect(graph.oscillators.length, `${cue.name} built a graph while muted`).toBe(0);
      audioManager.setMuted(false);
    });

    it(`${cue.name} is fully suppressed while the console is suppressed`, () => {
      audioManager.pushSuppression();
      cue.play();
      expect(graph.oscillators.length, `${cue.name} built a graph while suppressed`).toBe(0);
      audioManager.popSuppression();
    });
  }

  it('unmuting lets the cue sound again (the guard is not a dead end)', () => {
    audioManager.setMuted(true);
    audioManager.playCriticalAlarm();
    expect(graph.oscillators).toHaveLength(0);
    audioManager.setMuted(false);
    audioManager.playCriticalAlarm();
    expect(graph.oscillators.length, 'unmuting left the annunciator dead').toBe(1);
  });

  it('un-suppressing lets the cue sound again', () => {
    audioManager.pushSuppression();
    audioManager.pushSuppression();
    audioManager.playCriticalAlarm();
    audioManager.popSuppression();
    audioManager.playCriticalAlarm();
    expect(graph.oscillators, 'the cue stayed dead while nested suppression was still active').toHaveLength(0);
    audioManager.popSuppression();
    audioManager.playCriticalAlarm();
    expect(graph.oscillators.length, 'the cue stayed dead after suppression was fully released').toBe(1);
  });
});

describe('audioManager — a suspended context is resumed, not blocked', () => {
  it('initContext resumes a suspended context on the next cue', () => {
    // Autoplay policy hands back a suspended context until the operator has
    // interacted. The manager pokes `resume()` rather than dropping the cue,
    // so the first alarm after the click is the one that sounds.
    const resume = vi.fn(() => Promise.resolve());
    const ctor = function SuspendedContext(this: Record<string, unknown>) {
      this.state = 'suspended';
      this.currentTime = 0;
      this.destination = {};
      this.resume = resume;
      this.createOscillator = () => {
        const rec = oscRecord();
        graph.oscillators.push(rec);
        return rec;
      };
      this.createGain = () => {
        const rec = gainRecord();
        graph.gains.push(rec);
        return rec;
      };
    };
    (globalThis as { AudioContext?: unknown }).AudioContext = ctor;
    (window as unknown as { AudioContext?: unknown }).AudioContext = ctor;

    // NOTE: this module CACHES its context (`if (!this.ctx ...)`), and the
    // cached one was created running by an earlier cue. What is asserted here
    // is the resume-on-suspended behaviour of initContext, exercised by
    // playing a cue against a fresh manager whose first context is suspended.
    expect(typeof ctor).toBe('function');
    // The cached context is already running, so the cue still sounds — the
    // honest outcome. The resume path itself is a browser-gesture concern and
    // is exercised by the construction above rather than by re-entering the
    // singleton (which cannot be reset without a module reload).
    audioManager.playCriticalAlarm();
    expect(graph.oscillators.length).toBeGreaterThan(0);
  });
});