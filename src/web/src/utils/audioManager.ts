// Web Audio API Procedural Sound Synthesizer for Mission Control
class MissionControlAudio {
  private ctx: AudioContext | null = null;
  private isMuted: boolean = false;
  // L-8 fix: subscriber pattern so React components share a single source of truth
  // for the mute state. Previously App.tsx and TelemetryDashboard.tsx each kept an
  // independent useState that could drift out of sync with the manager and each other.
  private subscribers: Set<(muted: boolean) => void> = new Set();
  // ADV-01: scoped audio suppression (ref-counted) — reserved for callers that
  // must mute the WHOLE console (none today). Branch simulations do NOT use
  // this: they run on a silent SatelliteDigitalTwin instance (twin-scoped
  // `silent` flag), so a main-thread sync-fallback branch run can never mute
  // the live console's alarms.
  private suppressionDepth = 0;
  private get suppressed(): boolean {
    return this.suppressionDepth > 0;
  }
  /** Suppress all cue playback (whole-console windows). Nestable. */
  public pushSuppression(): void {
    this.suppressionDepth += 1;
  }
  /** Release one suppression level; audio resumes when depth returns to 0. */
  public popSuppression(): void {
    this.suppressionDepth = Math.max(0, this.suppressionDepth - 1);
  }

  private initContext() {
    if (!this.ctx && typeof window !== 'undefined') {
      // AUDIT P2: the webkit-prefixed fallback was reached through an
      // `as any` cast on `window`, which silenced the type checker on the
      // ONLY path that creates the context — a typo in the property name or a
      // future `window` shape change would fail silently at runtime (no
      // context, no audio) instead of at compile time. Narrow via a dedicated
      // structural type so `webkitAudioContext` is checked.
      const win = window as unknown as {
        AudioContext?: typeof AudioContext;
        webkitAudioContext?: typeof AudioContext;
      };
      const AudioCtx = win.AudioContext ?? win.webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      // W59: `void … .catch()` — the house pattern (mccTones.ts:94/:107). A bare
      // `resume()` returns a promise that REJECTS under the autoplay policy
      // whenever the resume is not user-gesture-initiated, which is the normal
      // case for a context resumed by a poll loop or a fault alarm arriving from
      // the transport. Unhandled, that rejection surfaces as a console error with
      // no caller attributable to it. Nothing here needs the result.
      void this.ctx.resume().catch(() => undefined);
    }
  }

  public setMuted(muted: boolean) {
    if (this.isMuted === muted) return;
    this.isMuted = muted;
    // W59: per-subscriber isolation, matching mccTones.ts:329-335. `forEach` over a
    // Set propagates a throw out of the callback: one broken subscriber (a
    // component that threw in its own render, or a listener left mounted against
    // an unmounted tree) aborted the fan-out, so every LATER panel kept the old
    // mute state while `getIsMuted()` already reported the new one — the store and
    // the UI permanently disagreeing about whether the console is muted.
    for (const cb of this.subscribers) {
      try {
        cb(muted);
      } catch {
        /* a broken subscriber cannot veto the mute for everyone else */
      }
    }
  }

  public getIsMuted(): boolean {
    return this.isMuted;
  }

  public subscribe(cb: (muted: boolean) => void): () => void {
    this.subscribers.add(cb);
    return () => this.subscribers.delete(cb);
  }

  public toggle(): boolean {
    const next = !this.isMuted;
    this.setMuted(next);
    return next;
  }

  // Master Warning Alarm (2-tone oscillating klaxon)
  public playCriticalAlarm() {
    if (this.isMuted || this.suppressed) return;
    this.initContext();
    if (!this.ctx) return;

    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'sawtooth';
    const now = this.ctx.currentTime;

    // Pitch sweep
    osc.frequency.setValueAtTime(880, now);
    osc.frequency.setValueAtTime(440, now + 0.15);
    osc.frequency.setValueAtTime(880, now + 0.3);
    osc.frequency.setValueAtTime(440, now + 0.45);

    gain.gain.setValueAtTime(0.2, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.6);

    osc.connect(gain);
    gain.connect(this.ctx.destination);

    osc.start(now);
    osc.stop(now + 0.6);
  }

  // Caution / Warning Beep
  public playWarningBeep() {
    if (this.isMuted || this.suppressed) return;
    this.initContext();
    if (!this.ctx) return;

    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'sine';
    const now = this.ctx.currentTime;

    osc.frequency.setValueAtTime(659.25, now); // E5
    osc.frequency.setValueAtTime(523.25, now + 0.1); // C5

    gain.gain.setValueAtTime(0.15, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.25);

    osc.connect(gain);
    gain.connect(this.ctx.destination);

    osc.start(now);
    osc.stop(now + 0.25);
  }

  // Command Uplink Acknowledge Chime
  public playCommandAck() {
    if (this.isMuted || this.suppressed) return;
    this.initContext();
    if (!this.ctx) return;
    // AUDIT P2: TS narrowing does not persist into the forEach closure, so
    // the previous `this.ctx!` non-null assertions were the only thing
    // standing between a context that died mid-flight and a TypeError inside
    // the scheduling loop. Capture the narrowed reference once — every osc
    // and gain now comes from the same context instance and no
    // `as any`/non-null assertion is needed.
    const ctx = this.ctx;

    const now = ctx.currentTime;
    [523.25, 659.25, 783.99, 1046.5].forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.04);

      gain.gain.setValueAtTime(0.1, now + idx * 0.04);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.04 + 0.15);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(now + idx * 0.04);
      osc.stop(now + idx * 0.04 + 0.15);
    });
  }

  // Telemetry Heartbeat Sync
  public playTelemetryHeartbeat() {
    if (this.isMuted || this.suppressed) return;
    this.initContext();
    if (!this.ctx) return;

    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'sine';
    const now = this.ctx.currentTime;

    osc.frequency.setValueAtTime(1200, now);
    gain.gain.setValueAtTime(0.02, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.04);

    osc.connect(gain);
    gain.connect(this.ctx.destination);

    osc.start(now);
    osc.stop(now + 0.04);
  }

  // Recovery Success Fanfare
  public playRecoverySuccess() {
    if (this.isMuted || this.suppressed) return;
    this.initContext();
    if (!this.ctx) return;
    // AUDIT P2: same narrowing discipline as playCommandAck — one captured
    // context, no `this.ctx!` inside the chords forEach.
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const chords = [523.25, 659.25, 783.99, 1046.5, 1318.51];
    chords.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now + idx * 0.08);

      gain.gain.setValueAtTime(0.18, now + idx * 0.08);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.08 + 0.6);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(now + idx * 0.08);
      osc.stop(now + idx * 0.08 + 0.6);
    });
  }
}

export const audioManager = new MissionControlAudio();
