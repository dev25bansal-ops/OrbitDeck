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
 *  - Consumers are REF-COUNTED per severity (A04 MAJOR-M4): a pattern stops
 *    only when its LAST owner releases it, so one panel unmounting can never
 *    silence another panel's live bells. The plain start/stop/stopAll API is
 *    kept as a compat wrapper over a shared internal "legacy" owner.
 *  - Global mute short-circuits scheduling and kills any running pattern;
 *    the consumer bookkeeping survives the mute so unmuting re-arms exactly
 *    the tones that still have live owners. The mute flag survives context
 *    failures (it is plain state).
 *  - Subscribers get mute changes (bell-icon sync), same contract shape as
 *    utils/audioManager so panels can mirror it.
 *
 * A04 audit fixes (2026-09-19):
 *  - BLOCKER-B1: fire() used to schedule oscillators on a possibly-SUSPENDED
 *    AudioContext. A suspended context freezes currentTime, so every beat
 *    stacked silent nodes at the same timestamp (unbounded graph growth) and
 *    they all blasted at once on eventual resume. Now: beats are gated on
 *    shouldSchedule(ctx.state); a non-running context gets a resume() poke
 *    and the beat is SKIPPED (the interval retries next tick). A one-time
 *    document pointerdown/keydown nudge (installed with the first pattern,
 *    removed when the last one stops) satisfies the autoplay gesture
 *    requirement. Oscillators disconnect themselves on `ended` (no leak).
 */

export type AnnunciatorTone = 'critical' | 'caution';

type MuteListener = (muted: boolean) => void;

/** Opaque tone-consumer identity (a mounted panel instance passes a ref). */
export type ToneOwner = object;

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

/**
 * A04 BLOCKER-B1 pure scheduling gate: a beat may only be scheduled when the
 * AudioContext clock is actually advancing. 'suspended' (autoplay policy) and
 * 'closed' (torn-down tab) both freeze/lose currentTime — scheduling against
 * them stacks silent nodes that all fire at once later. Extracted so the
 * decision is unit-testable without WebAudio (jsdom has none).
 */
export function shouldSchedule(ctxState: AudioContextState): boolean {
  return ctxState === 'running';
}

class MccTones {
  /** undefined = never attempted; null = attempted and unavailable. */
  private ctx: AudioContext | null | undefined = undefined;
  private timers = new Map<AnnunciatorTone, ReturnType<typeof setInterval>>();
  /** A04 M4: tone → live consumers. A pattern runs iff its set is non-empty. */
  private consumers = new Map<AnnunciatorTone, Set<ToneOwner>>();
  /** tone → oscillators handed to the graph that have not yet fired `ended`.
   *  Needed because clearing the pattern interval does not un-ring a voice. */
  private voices = new Map<AnnunciatorTone, Set<{ osc: OscillatorNode; env: GainNode }>>();
  private muted = false;
  private listeners = new Set<MuteListener>();
  /** A04 B1: gesture nudge installed while at least one pattern is live. */
  private unlockHandler: (() => void) | null = null;
  /** Shared owner behind the legacy start/stop/stopAll compat wrappers. */
  private static readonly LEGACY: ToneOwner = { legacyAnnunciator: true };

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

  // ── A04 B1: autoplay gesture nudge ───────────────────────────────────────
  /** Register the one-time pointerdown/keydown resume nudge (idempotent). */
  private ensureUnlockNudge(): void {
    if (this.unlockHandler !== null || typeof document === 'undefined') return;
    const handler = (): void => {
      const c = this.ctx;
      if (c && c.state !== 'running') void c.resume().catch(() => undefined);
    };
    this.unlockHandler = handler;
    document.addEventListener('pointerdown', handler, { passive: true });
    document.addEventListener('keydown', handler, { passive: true });
  }

  /** Drop the nudge once no pattern needs audio any more. */
  private removeUnlockNudge(): void {
    if (this.unlockHandler === null) return;
    if (typeof document !== 'undefined') {
      document.removeEventListener('pointerdown', this.unlockHandler);
      document.removeEventListener('keydown', this.unlockHandler);
    }
    this.unlockHandler = null;
  }

  // ── pattern engine ────────────────────────────────────────────────────────
  /** Schedule one oscillator burst at ctx.currentTime. Fire-and-forget. */
  private burst(ctx: AudioContext, p: TonePattern, freq: number, tone: AnnunciatorTone): void {
    // AUDIT P2: hoist so the catch block can clean up the single voice this
    // call registered — without these the catch cannot see the try-scoped
    // consts (TS2304) and the whole web tree fails tsc.
    let osc: OscillatorNode | null = null;
    let env: GainNode | null = null;
    let voice: { osc: OscillatorNode; env: GainNode } | null = null;
    try {
      const t0 = ctx.currentTime;
      const oscNode = ctx.createOscillator();
      const envNode = ctx.createGain();
      osc = oscNode;
      env = envNode;
      oscNode.type = 'square'; // harsh MCC bell timbre
      oscNode.frequency.value = freq;
      const dur = p.beatMs / 1000;
      envNode.gain.setValueAtTime(0.0001, t0);
      envNode.gain.exponentialRampToValueAtTime(p.gain, t0 + 0.012);
      envNode.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      oscNode.connect(envNode).connect(ctx.destination);
      // Track the voice so a stop/mute can kill it — clearing the interval
      // does NOT un-ring an oscillator already handed to the graph.
      voice = { osc: oscNode, env: envNode };
      const thisVoice = voice;
      let live = this.voices.get(tone);
      if (!live) {
        live = new Set();
        this.voices.set(tone, live);
      }
      live.add(thisVoice);
      // A04 B1: self-dispose the beat's nodes once the stop is processed —
      // without this every burst leaked an oscillator+gain pair on the graph.
      oscNode.onended = () => {
        live.delete(thisVoice);
        if (live.size === 0) this.voices.delete(tone);
        oscNode.disconnect();
        envNode.disconnect();
      };
      oscNode.start(t0);
      oscNode.stop(t0 + dur + 0.02);
    } catch {
      // AUDIT P2: the previous handler swept the WHOLE tone
      // (`this.killVoices(tone)`), so one oscillator that failed midway
      // through `burst()` silenced every other live voice of that severity —
      // an operator mid-alarm hearing a partial pattern would get silence for
      // the rest of the burst, and the throw would also wipe the voice SET
      // that `onended` would later try to `live.delete()` from. The failure
      // is scoped here to the single voice this call registered: only that
      // node pair is disconnected and only it leaves the live set. The pattern
      // timer keeps beating and the next burst schedules fresh nodes, so a
      // transient context hiccup degrades to a dropped beat, not a dead bell.
      try {
        osc?.disconnect();
        env?.disconnect();
      } catch {
        /* context torn down */
      }
      const liveSet = this.voices.get(tone);
      if (liveSet && voice) {
        liveSet.delete(voice);
        if (liveSet.size === 0) this.voices.delete(tone);
      }
    }
  }

  /**
   * Cut every voice of `tone` that is still ringing.
   *
   * Clearing the pattern interval only stops FUTURE beats. An oscillator that
   * was already started keeps sounding until its scheduled `stop`, so an
   * operator who ACKs or mutes a CRITICAL alarm still heard the final ~150 ms
   * burst (260 ms for caution) — on a console whose alarm behaviour is a
   * safety surface, "I muted it" must mean silence NOW. Disconnecting the
   * nodes is what actually silences them; `stop()` is belt-and-braces for the
   * normal path.
   */
  private killVoices(tone: AnnunciatorTone): void {
    const live = this.voices.get(tone);
    if (!live) return;
    this.voices.delete(tone);
    const now = this.ctx?.currentTime ?? 0;
    for (const { osc, env } of live) {
      // WebAudio throws InvalidStateError if stop() precedes start(); a voice
      // scheduled in the future must not take the whole sweep down with it.
      try {
        osc.stop(now);
      } catch {
        /* not yet started, or already stopped */
      }
      try {
        osc.disconnect();
        env.disconnect();
      } catch {
        /* context torn down */
      }
    }
    live.clear();
  }

  /** Real engine: start (or keep) the looping pattern for a severity. */
  private startTone(tone: AnnunciatorTone): void {
    if (this.muted) return;
    if (this.timers.has(tone)) return;
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const p = PATTERNS[tone];
    let beat = 0;
    const fire = () => {
      const c = this.ctx;
      if (!c) return;
      if (!shouldSchedule(c.state)) {
        // A04 B1: frozen/closed clock — poke resume and SKIP this beat (no
        // node stacking). The interval retries on the next tick, and the
        // document gesture nudge covers the autoplay-policy case.
        void c.resume().catch(() => undefined);
        return;
      }
      this.burst(c, p, p.freqs[beat % p.freqs.length], tone);
      beat += 1;
    };
    fire(); // immediate first chirp — no dead beat at pattern start
    this.timers.set(tone, setInterval(fire, p.beatMs + p.gapMs));
    this.ensureUnlockNudge();
  }

  /** Real engine: clear the pattern timer for a severity (idempotent). */
  private stopTone(tone: AnnunciatorTone): void {
    const timer = this.timers.get(tone);
    if (timer !== undefined) {
      clearInterval(timer);
      this.timers.delete(tone);
    }
    // …and silence whatever is still ringing from the last beat.
    this.killVoices(tone);
    if (this.timers.size === 0) this.removeUnlockNudge();
  }

  // ── ref-counted consumer API (A04 M4; the panel-facing shape) ────────────
  /** Register `owner` as wanting `tone` audible. Starts the pattern when it
   *  is the owner that needs it (idempotent per owner). */
  acquire(owner: ToneOwner, tone: AnnunciatorTone): void {
    let set = this.consumers.get(tone);
    if (!set) {
      set = new Set();
      this.consumers.set(tone, set);
    }
    const firstConsumer = set.size === 0 && !set.has(owner);
    set.add(owner);
    if (firstConsumer) this.startTone(tone);
  }

  /** Retire `owner`'s interest in `tone` (all tones when `tone` omitted).
   *  The pattern only stops when the LAST consumer releases. */
  release(owner: ToneOwner, tone?: AnnunciatorTone): void {
    const tones: AnnunciatorTone[] = tone ? [tone] : ['critical', 'caution'];
    for (const t of tones) {
      const set = this.consumers.get(t);
      if (!set || !set.has(owner)) continue;
      set.delete(owner);
      if (set.size === 0) this.stopTone(t);
    }
  }

  /** Live consumer count for a tone (diagnostics/tests). */
  consumerCount(tone: AnnunciatorTone): number {
    return this.consumers.get(tone)?.size ?? 0;
  }

  // ── legacy compat wrappers (pre-M4 call sites) ───────────────────────────
  /** Start (or keep) the looping pattern for a severity. Idempotent. */
  start(tone: AnnunciatorTone): void {
    this.acquire(MccTones.LEGACY, tone);
  }

  /** Stop the legacy interest in a severity. Idempotent. */
  stop(tone: AnnunciatorTone): void {
    this.release(MccTones.LEGACY, tone);
  }

  /** Silence the legacy interest everywhere (ACK press, mute). */
  stopAll(): void {
    this.release(MccTones.LEGACY);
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
    if (next) {
      // Silence every live pattern regardless of consumers; the consumer
      // sets survive so unmute below re-arms exactly the live tones.
      this.stopTone('critical');
      this.stopTone('caution');
    } else {
      for (const [tone, set] of this.consumers) {
        if (set.size > 0) this.startTone(tone);
      }
    }
    // Notify EVERY subscriber even if one throws. These listeners are panel
    // `setState`s driving the bell icon; a single throwing component (or a
    // listener left mounted against an unmounted tree) must not leave the
    // other panels showing the wrong mute state — and must not wedge the
    // setter midway through its own work.
    for (const l of this.listeners) {
      try {
        l(next);
      } catch {
        /* a broken subscriber cannot veto the mute for everyone else */
      }
    }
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
