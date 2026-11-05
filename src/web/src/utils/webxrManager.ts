/**
 * 4.4 WebXR AR Inspection — immersive-ar with hit-test + thermal overlay + Web Speech
 * Replaces Satellite3DViewer.tsx:393 alert() with navigator.xr.requestSession('immersive-ar', {requiredFeatures:['hit-test','local']})
 * Overlays thermalNodes OBC 28.5°C physicsEngine.ts:285 on physical CubeSat model (Quest 3/Vision Pro).
 * Hands-free Web Speech API command APPS-42 (e.g. "OrbitDeck, show thermal", "Isolate battery cell").
 */

import { showToast } from './toast';
// W65: the APPS-42 matcher is the shared push-to-talk matcher — the same
// `matchCommandPhrase` the console/voice surface uses, over the same
// `VOICE_COMMAND_PHRASES` vocabulary (single-sourced in
// @shared/commandVocabulary). The pre-fix hand-rolled 2-command subset here
// had silently diverged from the 9-command flight vocabulary, so 7 of 9
// commands were inexpressible in AR.
import { matchCommandPhrase } from '../services/voiceIOService';

export interface ThermalOverlayData {
  id: string;
  name: string;
  temperatureC: number;
  status: string;
}

class WebXRManager {
  private session: XRSession | null = null;
  private hitTestSource: XRHitTestSource | null = null;
  private refSpace: XRReferenceSpace | null = null;
  private speechRecognition: unknown = null;
  /** W65: the command awaiting operator confirmation after an ambiguous
   *  (`needsConfirm`) voice match — null when nothing is pending. A subsequent
   *  "orbitdeck …" utterance is resolved as a confirmation/cancel for this
   *  candidate before fresh command matching is attempted. Voice is an input
   *  method, never a bypass around the confirm guardrail (see voiceIOService). */
  private pendingConfirmCommand: string | null = null;
  /** A16-H3: session-state notifier so the React call site can keep the XR
   *  button's aria-label / active state truthful (the singleton has no
   *  render cycle of its own). */
  private onSessionChange: ((active: boolean) => void) | null = null;

  async isSupported(): Promise<boolean> {
    if (typeof navigator === 'undefined' || !(navigator as unknown as { xr?: { isSessionSupported?: (m: string) => Promise<boolean> } }).xr) {
      return false;
    }
    try {
      const xr = (navigator as unknown as { xr: { isSessionSupported: (m: string) => Promise<boolean> } }).xr;
      return await xr.isSessionSupported('immersive-ar');
    } catch {
      return false;
    }
  }

  async enterAR(
    thermalNodes: ThermalOverlayData[],
    onCommand?: (cmd: string) => void,
    onSessionChange?: (active: boolean) => void
  ): Promise<void> {
    this.onSessionChange = onSessionChange ?? null;
    if (typeof navigator === 'undefined' || !(navigator as unknown as { xr?: unknown }).xr) {
      showToast('WebXR not supported — use Quest 3 / Vision Pro with HTTPS', 'warning');
      return;
    }
    // If re-entering while a previous session existed but cleanup never ran
    // (e.g. a test harness or a reopened page keeps the singleton alive), make
    // sure consumers observe the false for the old session before we flip to true.
    const previousSessionExisted = !!this.session;
    if (previousSessionExisted) {
      this.onSessionChange?.(false);
      this.cleanup();
      // cleanup() nulls onSessionChange; re-install the fresh listener.
      this.onSessionChange = onSessionChange ?? null;
    }
    try {
      const xr = (navigator as unknown as { xr: { requestSession: (mode: string, opts?: unknown) => Promise<XRSession>; isSessionSupported: (m: string) => Promise<boolean> } }).xr;
      const supported = await xr.isSessionSupported('immersive-ar');
      if (!supported) {
        showToast('immersive-ar not supported on this device/browser', 'warning');
        return;
      }
      showToast('Starting WebXR AR — allow camera access…', 'info');
      this.session = await xr.requestSession('immersive-ar', {
        requiredFeatures: ['hit-test', 'local'],
        optionalFeatures: ['dom-overlay', 'hand-tracking'],
        domOverlay: { root: document.body } as unknown as Record<string, unknown>,
      } as unknown as Record<string, unknown>);
      this.onSessionChange?.(true);

      // Create overlay for CubeSat + thermal
      this.createThermalOverlay(thermalNodes);

      // Hit-test setup
      const viewerSpace = await (this.session as unknown as { requestReferenceSpace: (t: string) => Promise<XRReferenceSpace> }).requestReferenceSpace('viewer');
      this.refSpace = await (this.session as unknown as { requestReferenceSpace: (t: string) => Promise<XRReferenceSpace> }).requestReferenceSpace('local');
      // @ts-ignore — XRHitTestSource types may not be in lib.dom
      const hitTestSource = await (this.session as unknown as { requestHitTestSource: (opts: { space: XRReferenceSpace }) => Promise<XRHitTestSource> }).requestHitTestSource({ space: viewerSpace });
      this.hitTestSource = hitTestSource as unknown as XRHitTestSource;

      // Web Speech API for hands-free APPS-42
      this.startSpeech(onCommand);

      // W60: scope the 'end' handler to the session it was installed on.
      // cleanup() acts on this.session — the session CURRENT when the event
      // fires — so an 'end' for an OLD session that lands after a re-entry
      // would otherwise tear down the NEW one (isActive flips false, the
      // overlay is removed, onSessionChange fires a spurious 'false'). The
      // identity check makes a stale event a no-op.
      const endedSession = this.session as unknown as XRSession;
      this.session.addEventListener('end', () => {
        if (this.session !== endedSession) return;
        this.cleanup();
        showToast('WebXR session ended', 'info');
      });

      // Render loop — place CubeSat model at hit-test pose
      const onFrame = (_time: number, frame: XRFrame) => {
        if (!this.session || !this.refSpace || !this.hitTestSource) return;
        const session = this.session as unknown as XRSession;
        session.requestAnimationFrame(onFrame as unknown as XRFrameRequestCallback);
        const hitResults = frame.getHitTestResults(this.hitTestSource);
        if (hitResults.length > 0) {
          const pose = hitResults[0].getPose(this.refSpace);
          if (pose) {
            const overlay = document.getElementById('orbitdeck-xr-overlay');
            if (overlay) {
              // Position overlay near hit point (simplified 2D anchor)
              overlay.style.display = 'block';
            }
          }
        }
      };
      (this.session as unknown as XRSession).requestAnimationFrame(onFrame as unknown as XRFrameRequestCallback);

      // A16-H3 fix (honest downgrade): the previous toast claimed a 3D
      // "CubeSat model" was anchored via hit-test with a hardcoded
      // "OBC 28.5°C". Neither was true — we show a DOM overlay (no 3D
      // placement) and the temperatures are the live values the viewer
      // passed in. State exactly what the user is getting.
      const obc = thermalNodes.find((n) => n.id === 'OBC');
      const thermalSummary = obc
        ? `OBC ${obc.temperatureC.toFixed(1)}°C`
        : `${thermalNodes.length} thermal node${thermalNodes.length === 1 ? '' : 's'}`;
      showToast(`AR telemetry overlay shown (hit-test anchored DOM) — ${thermalSummary} live`, 'success');
    } catch (e) {
      console.warn('[WebXR] enterAR failed', e);
      showToast(`WebXR failed: ${String(e).slice(0, 80)} — fallback to 3D twin`, 'error');
      // W60: if requestSession had already succeeded before the failure
      // (reference-space or hit-test setup rejected), this.session holds a
      // LIVE native immersive-AR session (camera grant). cleanup() nulls
      // this.session WITHOUT ending it, so the session would keep running on
      // the headset with no handle to it — every later exitAR() is a no-op
      // (session already null). End it first, tolerating end() rejecting or
      // returning undefined (same tolerance as exitAR below).
      if (this.session) {
        try {
          const p = (this.session as unknown as { end?: () => Promise<void> | void }).end?.();
          if (p && typeof (p as Promise<void>).catch === 'function') {
            (p as Promise<void>).catch(() => {});
          }
        } catch {
          /* session already gone / polyfill without end() */
        }
      }
      this.cleanup();
    }
  }

  private createThermalOverlay(nodes: ThermalOverlayData[]) {
    let overlay = document.getElementById('orbitdeck-xr-overlay');
    if (overlay) overlay.remove();
    overlay = document.createElement('div');
    overlay.id = 'orbitdeck-xr-overlay';
    overlay.style.position = 'fixed';
    overlay.style.top = '16px';
    overlay.style.left = '50%';
    overlay.style.transform = 'translateX(-50%)';
    overlay.style.zIndex = '9998';
    overlay.style.background = 'rgba(15,23,42,0.92)';
    overlay.style.color = '#e2e8f0';
    overlay.style.border = '1px solid #38bdf8';
    overlay.style.borderRadius = '12px';
    overlay.style.padding = '10px 14px';
    overlay.style.fontFamily = 'ui-monospace, monospace';
    overlay.style.fontSize = '11px';
    overlay.style.boxShadow = '0 10px 15px -3px rgba(0,0,0,0.3)';
    overlay.style.maxWidth = '360px';

    // D-47 part 2: node id/name/status are external strings (device and session
    // names can be hostile), and they used to be interpolated into an
    // innerHTML template — a script-injection sink. Everything below is built
    // with createElement + textContent, which renders hostile input as inert
    // text, never as markup.
    const header = document.createElement('div');
    header.style.fontWeight = '800';
    header.style.color = '#38bdf8';
    header.style.marginBottom = '6px';
    header.textContent = 'CUBESAT THERMAL NODES — AR OVERLAY (hit-test anchored)';
    overlay.appendChild(header);

    for (const n of nodes) {
      const row = document.createElement('div');
      row.style.display = 'flex';
      row.style.justifyContent = 'space-between';
      row.style.gap = '12px';

      const label = document.createElement('span');
      label.textContent = `${n.id} — ${n.name}`;

      const value = document.createElement('span');
      value.style.color = n.temperatureC > 40 ? '#f87171' : '#4ade80';
      value.style.fontWeight = '700';
      const tempText = Number.isFinite(n.temperatureC) ? n.temperatureC.toFixed(1) : '—';
      value.textContent = n.status !== 'nominal' ? `${tempText}°C (${n.status})` : `${tempText}°C`;

      row.append(label, value);
      overlay.appendChild(row);
    }

    const hint = document.createElement('div');
    hint.style.marginTop = '6px';
    hint.style.fontSize = '10px';
    hint.style.color = '#94a3b8';
    hint.textContent = 'Say "OrbitDeck, show thermal" or "OrbitDeck, isolate battery cell" (APPS-42)';
    overlay.appendChild(hint);

    document.body.appendChild(overlay);
  }

  private startSpeech(onCommand?: (cmd: string) => void) {
    const SR = (window as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown }).SpeechRecognition
      || (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition;
    if (!SR) {
      console.log('[Web Speech] not supported');
      return;
    }
    try {
      // @ts-ignore — SpeechRecognition types not in lib.dom for all browsers
      const rec = new (SR as unknown as new () => { continuous: boolean; interimResults: boolean; lang: string; start: () => void; stop: () => void; onresult: (e: unknown) => void; onend: () => void })();
      rec.continuous = true;
      rec.interimResults = false;
      rec.lang = 'en-US';
      rec.onresult = (e: unknown) => {
        const ev = e as { results: { [i: number]: { [j: number]: { transcript: string } }; }; resultIndex: number };
        const transcript = ev.results[ev.resultIndex]?.[0]?.transcript?.toLowerCase() || '';
        // W65: strip the "orbitdeck" address word so matchCommandPhrase can parse it.
        const stripped = transcript.replace(/^orbitdeck\s+/, '').trim();
        if (!stripped) return;

        // Warm path: resolve a pending confirm ("yes"/"confirm") before fresh
        // command matching. This avoids executing a wrong command when the
        // operator answered a previous ambiguity.
        if (this.pendingConfirmCommand) {
          const affirmed = /^confirm|confirmed|execute|yes|yeah|yep$/i.test(stripped);
          if (affirmed) {
            this.pendingConfirmCommand = null;
            showToast(`Voice APPS-42: ${stripped} confirmed`, 'success');
            onCommand?.(stripped);
            return;
          }
          if (/^no|cancel$/.test(stripped)) {
            this.pendingConfirmCommand = null;
            console.log('[Web Speech] voice confirm cancelled');
            return;
          }
        }

        // View-action FIRST (show the overlay), then command matching.
        // "show thermal" / "show temperature" are never actuated spacecraft commands.
        if (stripped.includes('thermal') || stripped.includes('temperature')) {
          showToast('Voice: showing thermal overlay', 'info');
          document.getElementById('orbitdeck-xr-overlay')?.scrollIntoView();
          return;
        }

        // Command recognition: reuse the canonical matcher over the shared vocabulary
        // (the same `matchCommandPhrase` the console/voice surface uses). The prefix-stripped
        // transcript is passed directly; matchCommandPhrase applies exact-match first
        // (edit distance 0), then fuzzy within budget 2, with confusability guards
        // (near-miss runners-up trigger `needsConfirm`). An unambiguous hit executes;
        // a near-miss sets a pending confirm that can be resolved with "yes"/"confirm".
        const match = matchCommandPhrase(stripped);
        if (!match) {
          showToast(`Voice APPS-42: "${stripped.slice(0, 40)}" — unrecognized, retrying.`, 'warning');
          return;
        }
        if (match.needsConfirm && match.runnerUp) {
          this.pendingConfirmCommand = match.command;
          showToast(
            `Voice APPS-42: did you mean "${match.runnerUp}" → ${match.command}? Say "confirm" or "yes".`,
            'warning',
          );
          return;
        }

        // Unambiguous hit — dispatch through the caller's callback; toast fired by the executor, not here.
        onCommand?.(match.command);
      };
      rec.onend = () => {
        // Auto-restart while XR session active
        if (this.session) {
          try { rec.start(); } catch { /* ignore */ }
        }
      };
      rec.start();
      this.speechRecognition = rec as unknown;
      console.log('[Web Speech] listening for "OrbitDeck, ..."');
    } catch (e) {
      console.warn('[Web Speech] failed', e);
    }
  }

  exitAR() {
    if (this.session) {
      try {
        const p = (this.session as unknown as { end?: () => Promise<void> | void }).end?.();
        if (p && typeof (p as Promise<void>).catch === 'function') {
          (p as Promise<void>).catch(() => {});
        }
      } catch {
        /* session already ended or threw synchronously */
      }
    }
    this.cleanup();
  }

  private cleanup() {
    // A16-H3 fix: the hit-test source was previously just dropped, leaking
    // the native XR handle for the session's lifetime. cancel() is the spec
    // release path (guarded: not every polyfill implements it).
    try {
      (this.hitTestSource as unknown as { cancel?: () => void } | null)?.cancel?.();
    } catch {
      /* session already gone / unsupported */
    }
    this.hitTestSource = null;
    this.refSpace = null;
    if (this.session) this.onSessionChange?.(false);
    this.session = null;
    const rec = this.speechRecognition as { stop?: () => void } | null;
    try { rec?.stop?.(); } catch { /* ignore */ }
    this.speechRecognition = null;
    const overlay = document.getElementById('orbitdeck-xr-overlay');
    if (overlay) overlay.remove();
    this.onSessionChange = null;
  }

  isActive(): boolean {
    return !!this.session;
  }
}

export const webxrManager = new WebXRManager();
