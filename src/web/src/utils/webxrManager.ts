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
import { isAffirmation, matchCommandPhrase } from '../services/voiceIOService';

export interface ThermalOverlayData {
  id: string;
  name: string;
  temperatureC: number;
  status: string;
}

class WebXRManager {
  private entryGeneration = 0;
  private session: XRSession | null = null;
  private hitTestSource: XRHitTestSource | null = null;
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
    if (typeof navigator === 'undefined' || !(navigator as unknown as { xr?: unknown }).xr) {
      showToast('WebXR not supported — use Quest 3 / Vision Pro with HTTPS', 'warning');
      return;
    }
    if (this.session) this.exitAR();
    const generation = ++this.entryGeneration;
    this.onSessionChange = onSessionChange ?? null;
    try {
      const xr = (navigator as unknown as { xr: { requestSession: (mode: string, opts?: unknown) => Promise<XRSession>; isSessionSupported: (m: string) => Promise<boolean> } }).xr;
      const supported = await xr.isSessionSupported('immersive-ar');
      if (generation !== this.entryGeneration) return;
      if (!supported) {
        showToast('immersive-ar not supported on this device/browser', 'warning');
        this.cleanup();
        return;
      }
      showToast('Starting WebXR AR — allow camera access…', 'info');
      const session = await xr.requestSession('immersive-ar', {
        requiredFeatures: ['hit-test', 'local'],
        optionalFeatures: ['dom-overlay', 'hand-tracking'],
        domOverlay: { root: document.body } as unknown as Record<string, unknown>,
      } as unknown as Record<string, unknown>);
      // The pending native request cannot be aborted. End a late grant without
      // installing it, so neither exit nor a newer entry can be undone.
      if (generation !== this.entryGeneration) {
        this.endSession(session);
        return;
      }
      this.session = session;
      session.addEventListener('end', () => {
        if (this.session !== session) return;
        this.cleanup();
        showToast('WebXR session ended', 'info');
      }, { once: true });
      this.onSessionChange?.(true);
      if (generation !== this.entryGeneration) return;
      this.createThermalOverlay(thermalNodes);

      const viewerSpace = await session.requestReferenceSpace('viewer');
      if (generation !== this.entryGeneration) return;
      const refSpace = await session.requestReferenceSpace('local');
      if (generation !== this.entryGeneration) return;
      const hitTestSource = await session.requestHitTestSource?.({ space: viewerSpace });
      if (!hitTestSource) throw new Error('WebXR hit test source unavailable');
      if (generation !== this.entryGeneration) {
        this.cancelHitTestSource(hitTestSource);
        return;
      }
      this.hitTestSource = hitTestSource;
      this.startSpeech(onCommand);

      // Render loop — show the DOM overlay when a hit-test pose is available.
      const onFrame = (_time: number, frame: XRFrame) => {
        if (this.session !== session) return;
        session.requestAnimationFrame(onFrame);
        const hitResults = frame.getHitTestResults(hitTestSource);
        if (hitResults.length > 0) {
          const pose = hitResults[0].getPose(refSpace);
          if (pose) {
            const overlay = document.getElementById('orbitdeck-xr-overlay');
            if (overlay) {
              // Position overlay near hit point (simplified 2D anchor)
              overlay.style.display = 'block';
            }
          }
        }
      };
      session.requestAnimationFrame(onFrame);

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
      if (generation !== this.entryGeneration) return;
      console.warn('[WebXR] enterAR failed', e);
      showToast(`WebXR failed: ${String(e).slice(0, 80)} — fallback to 3D twin`, 'error');
      this.exitAR();
    }
  }

  private createThermalOverlay(nodes: ThermalOverlayData[]) {
    let overlay = document.getElementById('orbitdeck-xr-overlay');
    if (overlay) overlay.remove();
    overlay = document.createElement('div');
    overlay.id = 'orbitdeck-xr-overlay';
    overlay.className = 'mcc-panel fixed inset-x-4 top-4 z-[9998] mx-auto max-h-[calc(100dvh-2rem)] max-w-sm overflow-y-auto text-[13px] text-mcc-text';
    overlay.setAttribute('role', 'region');
    overlay.setAttribute('aria-labelledby', 'orbitdeck-xr-overlay-title');

    // D-47 part 2: node id/name/status are external strings (device and session
    // names can be hostile), and they used to be interpolated into an
    // innerHTML template — a script-injection sink. Everything below is built
    // with createElement + textContent, which renders hostile input as inert
    // text, never as markup.
    const header = document.createElement('div');
    header.className = 'px-4 py-3';
    const title = document.createElement('h2');
    title.id = 'orbitdeck-xr-overlay-title';
    title.className = 'text-lg font-semibold';
    title.textContent = 'Thermal readings';
    const subtitle = document.createElement('p');
    subtitle.className = 'text-mcc-dim';
    subtitle.textContent = 'Snapshot at AR entry';
    header.append(title, subtitle);
    overlay.appendChild(header);

    for (const n of nodes) {
      const row = document.createElement('div');
      row.className = 'grid grid-cols-2 items-baseline gap-3 border-t border-mcc-line px-4 py-2';

      const label = document.createElement('span');
      label.className = 'min-w-0 break-words text-mcc-dim';
      label.textContent = `${n.id} — ${n.name}`;

      const value = document.createElement('span');
      value.className = 'min-w-0 break-words text-right';
      const reading = document.createElement('strong');
      reading.className = 'font-mono text-xs font-semibold tabular-nums';
      const tempText = Number.isFinite(n.temperatureC) ? n.temperatureC.toFixed(1) : '—';
      reading.textContent = `${tempText}°C`;
      value.append(reading);
      if (n.status !== 'nominal') {
        const status = document.createElement('span');
        status.className = 'text-mcc-dim';
        status.textContent = ` (${n.status})`;
        value.append(status);
      }

      row.append(label, value);
      overlay.appendChild(row);
    }

    const hint = document.createElement('p');
    hint.className = 'border-t border-mcc-line px-4 py-3 text-mcc-dim';
    hint.textContent = 'With voice input enabled, say “OrbitDeck, show thermal” or “OrbitDeck, isolate battery cell.”';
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
          if (isAffirmation(stripped)) {
            const pending = this.pendingConfirmCommand;
            this.pendingConfirmCommand = null;
            showToast(`Voice APPS-42: ${stripped} confirmed`, 'success');
            onCommand?.(pending);
            return;
          }
          if (!isAffirmation(stripped) && /^(no|cancel)\b/.test(stripped)) {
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
    const session = this.session;
    this.cleanup();
    if (session) this.endSession(session);
  }

  private endSession(session: XRSession) {
    try {
      session.end()?.catch(() => {});
    } catch {
      /* session already ended or threw synchronously */
    }
  }

  private cancelHitTestSource(source: XRHitTestSource | null) {
    try {
      source?.cancel?.();
    } catch {
      /* session already gone / unsupported */
    }
  }

  private cleanup() {
    ++this.entryGeneration;
    const onSessionChange = this.session ? this.onSessionChange : null;
    this.session = null;
    this.onSessionChange = null;
    this.cancelHitTestSource(this.hitTestSource);
    this.hitTestSource = null;
    const rec = this.speechRecognition as { stop?: () => void } | null;
    this.speechRecognition = null;
    try { rec?.stop?.(); } catch { /* ignore */ }
    const overlay = document.getElementById('orbitdeck-xr-overlay');
    if (overlay) overlay.remove();
    onSessionChange?.(false);
  }

  isActive(): boolean {
    return !!this.session;
  }
}

export const webxrManager = new WebXRManager();
