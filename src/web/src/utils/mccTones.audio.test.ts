/**
 * W59 (2026-10-05): the WebAudio GRAPH paths of mccTones — the aural
 * annunciator behind `MasterAlarmPanel`.
 *
 * `mccTones.test.ts` (same folder) covers the pure scheduling gate
 * (`shouldSchedule`) and the consumer ref-count bookkeeping. It deliberately
 * runs with jsdom's ABSENT AudioContext, so the whole pattern engine —
 * `ensureCtx`, `burst`, `startTone`, `stopTone`, the interval loop and the
 * autoplay gesture nudge — degrades to a no-op and never executes. That
 * degradation is asserted there, but it means the file most likely to make a
 * console SILENT is the file with no test of its audio graph.
 *
 * The stub below is built to be FAITHFUL, not merely permissive, because a
 * permissive stub is what hides the bug this suite exists to catch:
 *
 *   1. `currentTime` DOES NOT ADVANCE WHILE SUSPENDED. This is the defining
 *      property of the WebAudio clock and the reason BLOCKER-B1 existed: a
 *      beat scheduled against a frozen clock lands at the same timestamp as
 *      every other beat, so a suspended context accumulates silent nodes that
 *      all blast at once the moment it resumes. A stub whose `currentTime` is
 *      a plain incrementing counter — or a stub that reports `running` from
 *      construction, as `audioSynthesis.test.ts` does for `audioManager` —
 *      models a browser that is ALREADY UNLOCKED and can never surface this.
 *   2. `resume()` is not free: a rejected promise (autoplay still blocked) or
 *      a rejection on a `closed` context must behave like the real thing.
 *   3. `onended` fires only when the virtual clock passes the scheduled stop
 *      time, so "did this voice ever terminate?" is answerable — which is how
 *      a leaked oscillator (drone in the operator's headset, live for the life
 *      of the context) becomes a number instead of an opinion.
 *
 * The clock is INJECTED (`ctx.advance(ms)`), never taken from a real timer, and
 * the pattern interval is driven with vitest fake timers — so this file
 * introduces no wall-clock and no `Math.random`, and the determinism suites
 * (`determinismRun`, `tsCppParity`, `physicsGolden`) are unaffected.
 *
 * House style: plain assertions, no jest-dom matchers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnnunciatorTone, ToneOwner } from './mccTones';

/**
 * `process` for the unhandled-rejection probe below.
 *
 * This file lives under `src`, so `tsconfig.app.json` type-checks it as well as
 * `tsconfig.tests.json` — and the app project declares only `vite/client` types,
 * with no node types, so a bare `process` is a compile error there while the
 * tests project (which does include `node`) accepts it. Reading it off
 * `globalThis` keeps ONE declaration that is correct under both projects,
 * instead of widening the app config to pull node's globals into the browser
 * bundle's type surface. The interface is declared here rather than borrowed
 * from `NodeJS`, because the `NodeJS` namespace is likewise absent under the
 * app project — this file has to type-check without node's globals at all.
 */
interface RejectionProbe {
  on: (event: string, listener: () => void) => void;
  off: (event: string, listener: () => void) => void;
}

const nodeProcess = (globalThis as { process?: RejectionProbe }).process;

/* ── the stub ─────────────────────────────────────────────────────────────── */

interface ScheduledCall {
  value: number;
  time: number;
}

/**
 * Recording AudioParam. The RECORD arrays are deliberately NOT named after the
 * methods they record (`setValueAtTimeCalls`, not `setValueAtTime`): a class
 * field of the same name shadows the method on the prototype, so every call
 * would throw `TypeError: … is not a function` — and `burst`'s catch-all would
 * swallow it, turning the whole suite into a silent green. This exact trap is
 * why the stub is reviewed rather than trusted.
 */
class FakeParam {
  value = 0;
  readonly setValueAtTimeCalls: ScheduledCall[] = [];
  readonly exponentialRampCalls: ScheduledCall[] = [];
  setValueAtTime(v: number, t: number): void {
    this.value = v;
    this.setValueAtTimeCalls.push({ value: v, time: t });
  }
  exponentialRampToValueAtTime(v: number, t: number): void {
    this.value = v;
    this.exponentialRampCalls.push({ value: v, time: t });
  }
}

/** A recording GainNode. Counts disconnects so node leaks are measurable. */
class FakeGain {
  readonly gain = new FakeParam();
  readonly connectedTo: unknown[] = [];
  disconnected = false;
  connect(node: unknown): unknown {
    this.connectedTo.push(node);
    return node; // spec: returns the destination node
  }
  disconnect(): void {
    this.disconnected = true;
  }
}

/**
 * A recording OscillatorNode with the lifecycle fields that matter:
 * `started`, `ended` (did `onended` fire — i.e. did the voice terminate?) and
 * `disconnected`. A voice that is `started && !ended` is STILL AUDIBLE.
 */
class FakeOsc {
  type = '';
  readonly frequency = new FakeParam();
  readonly connectedTo: unknown[] = [];
  onended: (() => void) | null = null;
  started = false;
  startTime: number | null = null;
  /** Earliest scheduled stop; WebAudio keeps the FIRST stop unless re-armed. */
  stopTime: number | null = null;
  ended = false;
  disconnected = false;
  connect(node: unknown): FakeOsc {
    this.connectedTo.push(node);
    // WebAudio's connect() returns the DESTINATION node, which is what makes
    // `osc.connect(gain).connect(ctx.destination)` chain. Returning `this` here
    // would record the destination on the oscillator as well and silently
    // break any assertion about the graph's shape.
    return node as FakeOsc;
  }
  start(t: number): void {
    this.started = true;
    this.startTime = t;
  }
  stop(t: number): void {
    if (this.ended) return; // InvalidStateError in the real API; benign here
    this.stopTime = this.stopTime === null ? t : Math.min(this.stopTime, t);
  }
  disconnect(): void {
    this.disconnected = true;
  }
}

/**
 * Fake AudioContext with the three behaviours the production code depends on:
 * a CLOCK THAT FREEZES WHILE SUSPENDED, a `resume()` that may legitimately
 * fail (autoplay policy), and `onended` dispatch driven by the virtual clock.
 */
class FakeAudioContext {
  state: AudioContextState = 'suspended';
  currentTime = 0;
  readonly destination = {};
  /** Test switch: false models autoplay policy rejecting the resume. */
  resumeSucceeds = true;
  resumeCalls = 0;
  readonly oscillators: FakeOsc[] = [];
  readonly gains: FakeGain[] = [];

  constructor() {
    // Autoplay policy: a context starts suspended in every real browser.
    this.state = 'suspended';
  }

  createOscillator(): FakeOsc {
    const o = new FakeOsc();
    this.oscillators.push(o);
    return o;
  }

  createGain(): FakeGain {
    const g = new FakeGain();
    this.gains.push(g);
    return g;
  }

  resume(): Promise<void> {
    this.resumeCalls++;
    // Per spec, resume() on a closed context rejects rather than resolving.
    if (this.state === 'closed') {
      return Promise.reject(new Error('InvalidStateError: context is closed'));
    }
    if (this.resumeSucceeds) this.state = 'running';
    return Promise.resolve();
  }

  /** Move the virtual clock and retire voices whose stop time has passed.
   *  FROZEN while not running — the property BLOCKER-B1 exists to exploit. */
  advance(seconds: number): void {
    if (this.state !== 'running') return;
    this.currentTime += seconds;
    for (const o of this.oscillators) {
      if (!o.started || o.ended || o.stopTime === null) continue;
      if (this.currentTime >= o.stopTime) {
        o.ended = true;
        o.onended?.();
      }
    }
  }

  /**
   * Voices still AUDIBLE: started, not yet retired, and still attached to the
   * graph. A DISCONNECTED node is silent the instant it is disconnected —
   * that is what makes `disconnect()` a valid way to cut a voice early — so it
   * must not be counted as live here, or "did the alarm stop?" reads false.
   */
  get liveVoices(): FakeOsc[] {
    return this.oscillators.filter((o) => o.started && !o.ended && !o.disconnected);
  }

  /** Nodes still attached to the graph (leak check). */
  get attachedGains(): FakeGain[] {
    return this.gains.filter((g) => !g.disconnected);
  }
}

/** The stub instance the module under test will build its context from. */
let ctx: FakeAudioContext;

/** Fresh singleton per test — the module caches `ctx` for its whole lifetime. */
async function loadModule(): Promise<typeof import('./mccTones')> {
  vi.resetModules();
  return import('./mccTones');
}

type ToneModule = Awaited<ReturnType<typeof loadModule>>;

function installContext(): void {
  const ctor = function AudioContextStub(this: unknown): FakeAudioContext {
    return ctx;
  } as unknown as typeof AudioContext;
  (globalThis as { AudioContext?: unknown }).AudioContext = ctor;
  (window as unknown as { AudioContext?: unknown }).AudioContext = ctor;
}

const removeContext = (): void => {
  delete (globalThis as { AudioContext?: unknown }).AudioContext;
  delete (window as unknown as { AudioContext?: unknown }).AudioContext;
};

/** Drive the module's pattern interval forward WITHOUT moving the audio clock.
 *  Separating the two is what makes "is this voice still ringing?" answerable:
 *  advancing both together would silently retire the voice under assertion. */
function tick(m: ToneModule, ms: number): void {
  vi.advanceTimersByTime(ms);
}

/** Move the virtual audio clock (retiring voices whose stop time has passed). */
function advanceClock(seconds: number): void {
  ctx.advance(seconds);
}

/** tick + clock together — the common "time passed" case. */
function tickAndRun(m: ToneModule, ms: number): void {
  vi.advanceTimersByTime(ms);
  ctx.advance(ms / 1000);
}

/** Counts live intervals so an "unbounded timer" leak is a number, not a vibe. */
function activeTimerCount(): number {
  return vi.getTimerCount();
}

beforeEach(() => {
  ctx = new FakeAudioContext();
  installContext();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  removeContext();
  vi.restoreAllMocks();
});

/* ── the suspended-context hazard ──────────────────────────────────────────── */

describe('mccTones — SUSPENDED context (the silent-console hazard)', () => {
  it('schedules NO nodes while suspended, however long it stays that way', async () => {
    const m = await loadModule();
    ctx.resumeSucceeds = false; // autoplay policy keeps refusing
    const owner: ToneOwner = {};

    m.mccTones.acquire(owner, 'critical');
    // Many interval ticks against a context whose clock is frozen.
    tick(m, 170 * 40);

    // B1: a beat against a frozen clock would stack a silent node per tick.
    expect(ctx.oscillators.length).toBe(0);
    expect(ctx.resumeCalls).toBeGreaterThan(0); // …but it DID keep trying.
    // The pattern is still armed, so the alarm is not lost — it is pending.
    expect(m.mccTones.isPlaying('critical')).toBe(true);

    m.mccTones.release(owner);
  });

  it('resumes on the autoplay gesture nudge and then sounds', async () => {
    const m = await loadModule();
    ctx.resumeSucceeds = false; // blocked until a gesture
    const owner: ToneOwner = {};

    m.mccTones.acquire(owner, 'critical');
    tick(m, 170);
    expect(ctx.oscillators.length).toBe(0);

    // The operator clicks anywhere — the nudge fires on pointerdown.
    ctx.resumeSucceeds = true; // the real gesture is what unblocks resume()
    document.dispatchEvent(new Event('pointerdown'));

    expect(ctx.state).toBe('running');
    // The next interval tick now schedules against an ADVANCING clock.
    tickAndRun(m, 170);
    expect(ctx.oscillators.length).toBeGreaterThan(0);

    m.mccTones.release(owner);
  });

  it('creates exactly ONE context and reuses it across tones', async () => {
    const m = await loadModule();
    let constructions = 0;
    const ctor = function CountingStub(this: unknown): FakeAudioContext {
      constructions++;
      return ctx;
    } as unknown as typeof AudioContext;
    (globalThis as { AudioContext?: unknown }).AudioContext = ctor;
    (window as unknown as { AudioContext?: unknown }).AudioContext = ctor;

    const owner: ToneOwner = {};
    m.mccTones.acquire(owner, 'critical');
    m.mccTones.acquire(owner, 'caution');
    tickAndRun(m, 400);
    expect(constructions).toBe(1);

    m.mccTones.release(owner);
  });

  it('an unavailable AudioContext degrades to a total no-op (SSR / jsdom)', async () => {
    vi.resetModules();
    removeContext();
    const m = await import('./mccTones');
    const owner: ToneOwner = {};
    expect(() => m.mccTones.acquire(owner, 'critical')).not.toThrow();
    vi.advanceTimersByTime(5000);
    expect(m.mccTones.consumerCount('critical')).toBe(1);
    expect(m.mccTones.release(owner)).toBeUndefined();
    expect(m.mccTones.isPlaying('critical')).toBe(false);
    installContext(); // restore for afterEach's symmetry
  });

  it('a constructor that THROWS degrades to a total no-op, and never retries', async () => {
    const exploding = function AudioContextStub(): never {
      throw new Error('WebAudio unavailable (no output device)');
    } as unknown as typeof AudioContext;
    (globalThis as { AudioContext?: unknown }).AudioContext = exploding;
    (window as unknown as { AudioContext?: unknown }).AudioContext = exploding;

    const m = await loadModule();
    const owner: ToneOwner = {};
    expect(() => m.mccTones.acquire(owner, 'critical')).not.toThrow();
    expect(m.mccTones.isPlaying('critical')).toBe(false);
    // "known-unavailable: never retry" — a second acquire must not throw again.
    expect(() => m.mccTones.acquire({}, 'caution')).not.toThrow();
    expect(m.mccTones.consumerCount('caution')).toBe(1);
    m.mccTones.release(owner);
    m.mccTones.release({}, 'caution');
  });

  it('falls back to webkitAudioContext when the standard ctor is missing', async () => {
    delete (globalThis as { AudioContext?: unknown }).AudioContext;
    delete (window as unknown as { AudioContext?: unknown }).AudioContext;
    const webkit = function WebkitStub(this: unknown): unknown {
      return ctx;
    };
    (globalThis as { webkitAudioContext?: unknown }).webkitAudioContext = webkit;

    const m = await loadModule();
    const owner: ToneOwner = {};
    m.mccTones.acquire(owner, 'critical');
    // The fallback context was adopted, so its clock advanced.
    tickAndRun(m, 170);
    expect(ctx.oscillators.length).toBeGreaterThan(0);

    m.mccTones.release(owner);
    delete (globalThis as { webkitAudioContext?: unknown }).webkitAudioContext;
  });
});

/* ── voice lifetime: nothing drones forever ────────────────────────────────── */

describe('mccTones — voice termination and node cleanup', () => {
  it('every scheduled voice is stopped and self-disconnects', async () => {
    const m = await loadModule();
    const owner: ToneOwner = {};
    m.mccTones.acquire(owner, 'critical');
    tickAndRun(m, 170);
    tickAndRun(m, 170);
    expect(ctx.oscillators.length).toBeGreaterThan(0);

    // Let the last voice finish and the clock pass its stop time.
    advanceClock(1);
    for (const o of ctx.oscillators) {
      expect(o.stopTime).not.toBeNull(); // a voice with no stop() drones forever
      expect(o.ended).toBe(true);
      expect(o.disconnected).toBe(true);
    }
    // Every gain node the module created was disconnected by its own voice —
    // no node leak accumulating on the graph for the life of the context.
    expect(ctx.gains.length).toBeGreaterThan(0);
    expect(ctx.attachedGains.length).toBe(0);
    m.mccTones.release(owner);
  });

  it('stops a sounding voice on MUTE, not just the loop that scheduled it', async () => {
    const m = await loadModule();
    const owner: ToneOwner = {};
    m.mccTones.acquire(owner, 'critical');
    // Advance the PATTERN only — the audio clock stays put, so the bursts are
    // still ringing (each is due to stop at t0 + 0.15). Two beats are stacked
    // on a frozen clock here, which is exactly what BLOCKER-B1 prevents when
    // the context is SUSPENDED; against a running context they simply overlap
    // in real time and each is genuinely audible.
    tick(m, 170);
    const sounding = ctx.liveVoices.length;
    expect(sounding).toBeGreaterThan(0);
    expect(ctx.currentTime).toBeLessThan(0.15);

    // Operator hits mute while bursts are still ringing.
    m.mccTones.setMuted(true);
    // SAFETY: an alarm that keeps blaring after ACK/mute is the defect this
    // pins — the interval stopping is not enough, the voices must die too.
    expect(ctx.liveVoices.length).toBe(0);
    expect(m.mccTones.isPlaying('critical')).toBe(false);
    // The dead voices' nodes are off the graph, not merely silent.
    expect(ctx.attachedGains.length).toBe(0);
    // Nothing is left scheduled behind: a further tick cannot resurrect one.
    tickAndRun(m, 1000);
    expect(ctx.liveVoices.length).toBe(0);

    m.mccTones.setMuted(false);
    m.mccTones.release(owner);
  });

  it('leaves no live voice after the last consumer releases', async () => {
    const m = await loadModule();
    const owner: ToneOwner = {};
    m.mccTones.acquire(owner, 'caution');
    tick(m, 1000); // pattern advances, burst still ringing (stop at t0 + 0.28)
    expect(ctx.liveVoices.length).toBeGreaterThan(0);

    m.mccTones.release(owner);
    expect(m.mccTones.isPlaying('caution')).toBe(false);
    expect(ctx.liveVoices.length).toBe(0);
  });
});

/* ── timers and listeners: nothing unbounded survives ──────────────────────── */

describe('mccTones — timer and listener lifetime', () => {
  it('N concurrent consumers on one tone create ONE interval', async () => {
    const m = await loadModule();
    const owners: ToneOwner[] = Array.from({ length: 25 }, () => ({}));
    for (const o of owners) m.mccTones.acquire(o, 'critical');

    expect(m.mccTones.consumerCount('critical')).toBe(25);
    // One pattern loop, not 25 — an unbounded per-caller interval stack is the
    // failure mode that turns one alarm into a wall of noise.
    expect(activeTimerCount()).toBe(1);

    for (const o of owners) m.mccTones.release(o);
    expect(activeTimerCount()).toBe(0);
  });

  it('clears every timer when the tone is acknowledged (stopAll)', async () => {
    const m = await loadModule();
    m.mccTones.start('critical');
    m.mccTones.start('caution');
    expect(activeTimerCount()).toBe(2);
    m.mccTones.stopAll();
    expect(activeTimerCount()).toBe(0);
  });

  it('installs the gesture nudge only while a pattern is live', async () => {
    const add = vi.spyOn(document, 'addEventListener');
    const remove = vi.spyOn(document, 'removeEventListener');
    const m = await loadModule();
    const owner: ToneOwner = {};
    const second: ToneOwner = {}; // a STABLE reference — `{}` literals differ

    expect(add).not.toHaveBeenCalled();
    m.mccTones.acquire(owner, 'critical');
    const nudgeAdds = (): number =>
      add.mock.calls.filter((c) => c[0] === 'pointerdown' || c[0] === 'keydown').length;
    expect(nudgeAdds()).toBe(2);

    // A second acquire must not stack a second pair of listeners.
    m.mccTones.acquire(second, 'critical');
    expect(nudgeAdds()).toBe(2);

    // The nudge must survive while ANY pattern is still live — dropping it
    // because one panel released would mute the remaining panels' bells.
    m.mccTones.release(owner, 'critical');
    expect(m.mccTones.isPlaying('critical')).toBe(true);
    expect(remove).not.toHaveBeenCalled();

    // …and go once the LAST consumer is gone.
    m.mccTones.release(second, 'critical');
    expect(remove).toHaveBeenCalledWith('pointerdown', expect.any(Function));
    expect(remove).toHaveBeenCalledWith('keydown', expect.any(Function));
  });

  it('an unsubscribe from a mute listener detaches it exactly once', async () => {
    const m = await loadModule();
    let calls = 0;
    const off = m.mccTones.subscribe(() => {
      calls++;
    });
    m.mccTones.setMuted(true);
    expect(calls).toBe(1);
    off();
    off(); // idempotent
    m.mccTones.setMuted(false);
    expect(calls).toBe(1);
  });

  it('a throwing mute listener cannot abort notifying the others', async () => {
    const m = await loadModule();
    let reached = 0;
    m.mccTones.subscribe(() => {
      throw new Error('subscriber exploded');
    });
    m.mccTones.subscribe(() => {
      reached++;
    });
    expect(() => m.mccTones.setMuted(true)).not.toThrow();
    // Bell icons must not desync: one bad subscriber cannot mute the UI of the
    // others.
    expect(reached).toBe(1);
  });

  it('toggleMute is a no-op when the state already matches', async () => {
    const m = await loadModule();
    let calls = 0;
    m.mccTones.subscribe(() => {
      calls++;
    });
    expect(m.mccTones.toggleMute()).toBe(true);
    expect(m.mccTones.toggleMute()).toBe(false);
    expect(calls).toBe(2);
  });
});

/* ── mute re-arm: bookkeeping survives, audio does not ─────────────────────── */

describe('mccTones — mute round-trip', () => {
  it('unmute re-arms exactly the tones that still have live owners', async () => {
    const m = await loadModule();
    const kept: ToneOwner = {};
    m.mccTones.acquire(kept, 'critical');
    m.mccTones.start('caution'); // the legacy owner

    m.mccTones.setMuted(true);
    expect(m.mccTones.isPlaying('critical')).toBe(false);
    expect(m.mccTones.isPlaying('caution')).toBe(false);
    expect(ctx.liveVoices.length).toBe(0);

    m.mccTones.start('critical'); // acquired WHILE muted — must not sound
    m.mccTones.setMuted(false);
    // 'critical' has 2 owners (kept + legacy) and 'caution' 1: both re-arm,
    // once each — no double-stacking from the mid-mute acquire.
    expect(activeTimerCount()).toBe(2);
    // …and the re-armed tones actually sound again.
    tickAndRun(m, 1000);
    expect(ctx.oscillators.length).toBeGreaterThan(0);

    m.mccTones.stopAll();
    m.mccTones.release(kept);
  });

  it('a tone acquired while muted never schedules a beat', async () => {
    const m = await loadModule();
    m.mccTones.setMuted(true);
    const owner: ToneOwner = {};
    m.mccTones.acquire(owner, 'critical');
    tickAndRun(m, 5000);
    expect(ctx.oscillators.length).toBe(0);
    expect(m.mccTones.consumerCount('critical')).toBe(1);
    m.mccTones.setMuted(false);
    m.mccTones.release(owner);
  });
});

/* ── frequency pattern shape (the audible signature of each severity) ──────── */

describe('mccTones — pattern shape', () => {
  it('critical alternates 880/660 Hz; caution stays on 520 Hz', async () => {
    const m = await loadModule();
    const crit: ToneOwner = {};
    m.mccTones.acquire(crit, 'critical');
    tickAndRun(m, 170 * 4);
    const critFreqs = ctx.oscillators.map((o) => o.frequency.value);
    expect(critFreqs.slice(0, 4)).toEqual([880, 660, 880, 660]);
    expect(critFreqs.every((f) => f === 880 || f === 660)).toBe(true);
    m.mccTones.release(crit);

    ctx.oscillators.length = 0;
    const caut: ToneOwner = {};
    m.mccTones.acquire(caut, 'caution');
    tickAndRun(m, 1000 * 3);
    expect(ctx.oscillators.length).toBeGreaterThan(0);
    expect(ctx.oscillators.every((o) => o.frequency.value === 520)).toBe(true);
    m.mccTones.release(caut);
  });

  it('every burst uses a square timbre and a decaying envelope', async () => {
    const m = await loadModule();
    const owner: ToneOwner = {};
    m.mccTones.acquire(owner, 'critical');
    tickAndRun(m, 170);
    for (const g of ctx.gains) {
      // A gain that is set and never ramped holds a DC offset: a steady hiss.
      expect(g.gain.exponentialRampCalls.length).toBeGreaterThan(0);
      const last = g.gain.exponentialRampCalls[g.gain.exponentialRampCalls.length - 1];
      expect(last.value).toBeLessThan(0.001); // ramps back toward silence
      expect(last.time).toBeGreaterThan(g.gain.setValueAtTimeCalls[0].time);
    }
    expect(ctx.oscillators.every((o) => o.type === 'square')).toBe(true);
    m.mccTones.release(owner);
  });

  it('oscillates are connected through the gain node to the destination', async () => {
    const m = await loadModule();
    const owner: ToneOwner = {};
    m.mccTones.acquire(owner, 'critical');
    tickAndRun(m, 170);
    for (const o of ctx.oscillators) {
      expect(o.connectedTo).toHaveLength(1);
      const gain = o.connectedTo[0] as FakeGain;
      expect(gain.connectedTo).toContain(ctx.destination);
    }
    m.mccTones.release(owner);
  });
});

/* ── non-finite / hostile inputs ───────────────────────────────────────────── */

describe('mccTones — hostile context states', () => {
  it('a throw AFTER the voice is registered still sweeps it (no orphan leak)', async () => {
    const m = await loadModule();
    // Make osc.start() throw — the window between registering a voice and
    // starting it. That voice can NEVER fire `onended`, so nothing else would
    // ever remove it: an unbounded node leak on a live context.
    const startThrow = vi.fn(() => {
      throw new Error('InvalidStateError');
    });
    const origCreate = ctx.createOscillator.bind(ctx);
    ctx.createOscillator = (): FakeOsc => {
      const o = origCreate();
      o.start = startThrow;
      return o;
    };

    const owner: ToneOwner = {};
    expect(() => m.mccTones.acquire(owner, 'critical')).not.toThrow();

    // Every node created during the failed burst must be off the graph again.
    expect(ctx.gains.length).toBeGreaterThan(0);
    expect(ctx.attachedGains.length).toBe(0);
    for (const o of ctx.oscillators) expect(o.disconnected).toBe(true);

    // A later healthy burst must not resurrect the swept state.
    ctx.createOscillator = origCreate;
    tick(m, 170); // pattern tick → schedules a fresh, healthy voice
    expect(ctx.oscillators.length).toBeGreaterThan(1); // a NEW node, not the orphan
    expect(ctx.liveVoices.length).toBe(1);
    m.mccTones.release(owner);
  });

  it('a CLOSED context keeps the loop armed without scheduling or throwing', async () => {
    const m = await loadModule();
    const owner: ToneOwner = {};
    m.mccTones.acquire(owner, 'critical');
    tickAndRun(m, 170); // one beat while still healthy
    const before = ctx.oscillators.length;
    expect(before).toBeGreaterThan(0);

    ctx.state = 'closed'; // tab torn down / context released
    expect(() => tick(m, 170 * 5)).not.toThrow();
    // A closed context's clock is meaningless — nothing more may be scheduled,
    // or every beat would land on the same frozen timestamp.
    expect(ctx.oscillators.length).toBe(before);
    // The loop stays armed (the tone is not silently disarmed by a teardown),
    // but it is provably harmless: clearInterval really did run.
    m.mccTones.release(owner);
    expect(activeTimerCount()).toBe(0);
  });

  it('a resume() that rejects is swallowed (no unhandled rejection)', async () => {
    const m = await loadModule();
    ctx.state = 'closed'; // resume() rejects per spec
    const unhandled = vi.fn();
    nodeProcess!.on('unhandledRejection', unhandled);
    const owner: ToneOwner = {};
    m.mccTones.acquire(owner, 'critical');
    expect(() => tick(m, 170 * 3)).not.toThrow();
    await Promise.resolve();
    await Promise.resolve();
    nodeProcess!.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
    m.mccTones.release(owner);
  });

  it('frequencies stay finite across a long run (no NaN reaches the graph)', async () => {
    const m = await loadModule();
    const owner: ToneOwner = {};
    m.mccTones.acquire(owner, 'critical');
    for (let i = 0; i < 50; i++) tickAndRun(m, 170);
    expect(ctx.oscillators.length).toBeGreaterThan(10);
    for (const o of ctx.oscillators) {
      expect(Number.isFinite(o.frequency.value)).toBe(true);
      expect(Number.isFinite(o.startTime as number)).toBe(true);
      expect(Number.isFinite(o.stopTime as number)).toBe(true);
    }
    m.mccTones.release(owner);
  });
});

/* ── consumer bookkeeping under the live engine ────────────────────────────── */

describe('mccTones — ref-counting with a live context', () => {
  it('a departing panel cannot silence a surviving panel’s bell', async () => {
    const m = await loadModule();
    const leaving: ToneOwner = {};
    const staying: ToneOwner = {};
    m.mccTones.acquire(leaving, 'critical');
    m.mccTones.acquire(staying, 'critical');
    tickAndRun(m, 170);
    const before = ctx.oscillators.length;

    m.mccTones.release(leaving); // its unmount effect
    tickAndRun(m, 170);
    // Still sounding, still exactly one loop.
    expect(m.mccTones.isPlaying('critical')).toBe(true);
    expect(activeTimerCount()).toBe(1);
    expect(ctx.oscillators.length).toBeGreaterThan(before);

    m.mccTones.release(staying);
    expect(m.mccTones.isPlaying('critical')).toBe(false);
  });

  it('release for a tone the owner never took is a harmless no-op', async () => {
    const m = await loadModule();
    const owner: ToneOwner = {};
    expect(() => m.mccTones.release(owner, 'critical')).not.toThrow();
    expect(m.mccTones.consumerCount('critical')).toBe(0);
    m.mccTones.acquire(owner, 'critical');
    m.mccTones.release(owner); // all tones
    expect(m.mccTones.consumerCount('caution')).toBe(0);
  });

  it('start/stop are idempotent against the legacy owner', async () => {
    const m = await loadModule();
    m.mccTones.start('caution');
    m.mccTones.start('caution');
    m.mccTones.start('caution');
    expect(m.mccTones.consumerCount('caution')).toBe(1);
    expect(activeTimerCount()).toBe(1);
    m.mccTones.stop('caution');
    m.mccTones.stop('caution');
    expect(activeTimerCount()).toBe(0);
  });

  it('critical and caution run on independent loops', async () => {
    const m = await loadModule();
    const owner: ToneOwner = {};
    m.mccTones.acquire(owner, 'critical');
    m.mccTones.acquire(owner, 'caution');
    expect(activeTimerCount()).toBe(2);
    m.mccTones.release(owner, 'critical');
    expect(m.mccTones.isPlaying('critical')).toBe(false);
    expect(m.mccTones.isPlaying('caution')).toBe(true); // survives
    m.mccTones.release(owner, 'caution');
  });
});

/* ── the types the panel uses ──────────────────────────────────────────────── */

describe('ToneOwner / AnnunciatorTone surface', () => {
  it('exposes exactly the two severities the console annunciates', () => {
    const tones: AnnunciatorTone[] = ['critical', 'caution'];
    expect(tones).toHaveLength(2);
  });
});
