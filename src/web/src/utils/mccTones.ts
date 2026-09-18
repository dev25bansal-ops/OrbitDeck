/**
 * M04 (2026-09-18): aural annunciator tones — dependency-free WebAudio.
 *
 * Classic MCC aural pattern, per severity:
 *  - CRITICAL: fast repeating two-tone (880 Hz / 660 Hz alternating, ~7 Hz
 *    cycle) — the "don't ignore me" warble.
 *  - CAUTION:  slower single-tone pulse (520 Hz, ~1 Hz repetition).
 *
 * Design constraints:
 *  - Module singleton with a LAZY AudioContext: browsers forbid audio until
 *    a user gesture, and jsdom (vitest) has no AudioContext at all. Both
 *    cases degrade to a safe no-op — every public method is total.
 *  - start/stop are idempotent per severity, so the React effect that drives
 *    this from alarm state can re-run freely at 10 Hz snapshot cadence.
 *  - Global mute short-circuits start() and kills any running pattern; the
 *    mute flag survives context failures (it is plain state).
 *  - Subscribers get mute changes (bell-icon sync), same contract shape as
 *    utils/audioManager so panels can mirror it.
 */

export type AnnunciatorTone = 'critical' | 'caution';

type MuteListener = (muted: boolean) => void;

interface TonePattern {
  /** Oscillator frequencies cycled per beat (Hz). */
  freqs: number[];
  /** Beat length in ms (one tone burst). */
  beatMs: number;
  /** Silence gap after each beat in ms. */
  gapMs: number;
  /** Burst gain 0..1 (kept low — MCC tones are annoying on purpose, not painful). */
  gain: number;
}

const PATTERNS: Record<AnnunciatorTone, TonePattern> = {
  critical: { freqs: [880, 660], beatMs: 130, gapMs: 40, gain: 0.06 },
  caution: { freqs: [520], beatMs: 260, gapMs: 740, gain: 0.05 },
};

class MccTones {
  /** undefined = never attempted; null = attempted and unavailable. */
  private ctx: AudioContext | null | undefined = undefined;
  private timers = new Map<AnnunciatorTone, ReturnType<typeof setInterval>>();
  private muted = false;
  private listeners = new Set<MuteListener>();

  // ── context lifecycle ─────────────────────────────────────────────────────
  /** Lazily create (and best-effort resume) the shared AudioContext.
   *  Returns null when WebAudio is unavailable (SSR/jsdom/ancient browser). */
  private ensureCtx(): AudioContext | null {
    if (this.ctx === null) return null; // known-unavailable: never retry
    if (this.ctx) {
      // Autoplay policy: a context created before the first gesture starts
      // suspended; every user-driven start() gets one resume attempt.
      if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => undefined);
      return this.ctx;
    }
    try {
      const Ctor: typeof AudioContext | undefined =
        typeof AudioContext !== 'undefined'
          ? AudioContext
          : (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) {
        this.ctx = null;
        return null;
      }
      this.ctx = new Ctor();
      if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => undefined);
      return this.ctx;
    } catch {
      this.ctx = null;
      return null;
    }
  }

  // ── pattern engine ────────────────────────────────────────────────────────
  /** Schedule one oscillator burst at ctx.currentTime. Fire-and-forget. */
  private burst(ctx: AudioContext, p: TonePattern, freq: number): void {
    try {
      const t0 = ctx.currentTime;
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = 'square'; // harsh MCC bell timbre
      osc.frequency.value = freq;
      const dur = p.beatMs / 1000;
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.exponentialRampToValueAtTime(p.gain, t0 + 0.012);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(env).connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + dur + 0.02);
    } catch {
      // Context closed mid-flight (tab teardown etc.): drop this beat only.
    }
  }

  /** Start (or keep) the looping pattern for a severity. Idempotent. */
  start(tone: AnnunciatorTone): void {
    if (this.muted) return;
    if (this.timers.has(tone)) return;
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const p = PATTERNS[tone];
    let beat = 0;
    const fire = () => {
      const c = this.ctx;
      if (!c) return;
      this.burst(c, p, p.freqs[beat % p.freqs.length]);
      beat += 1;
    };
    fire(); // immediate first chirp — no dead beat at pattern start
    this.timers.set(tone, setInterval(fire, p.beatMs + p.gapMs));
  }

  /** Stop the pattern for a severity. Idempotent. */
  stop(tone: AnnunciatorTone): void {
    const timer = this.timers.get(tone);
    if (timer !== undefined) {
      clearInterval(timer);
      this.timers.delete(tone);
    }
  }

  /** Silence everything (ACK press, unmount, mute). */
  stopAll(): void {
    this.stop('critical');
    this.stop('caution');
  }

  /** True while a pattern is audibly looping (tests/diagnostics). */
  isPlaying(tone: AnnunciatorTone): boolean {
    return this.timers.has(tone);
  }

  // ── global mute ───────────────────────────────────────────────────────────
  isMuted(): boolean {
    return this.muted;
  }

  setMuted(next: boolean): void {
    if (this.muted === next) return;
    this.muted = next;
    if (next) this.stopAll();
    for (const l of this.listeners) l(next);
  }

  toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  /** Subscribe to mute changes; returns the unsubscribe function. */
  subscribe(listener: MuteListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

/** App-wide singleton — import this, never construct. */
export const mccTones = new MccTones();
