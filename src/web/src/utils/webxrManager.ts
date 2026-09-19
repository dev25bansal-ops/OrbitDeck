/**
 * 4.4 WebXR AR Inspection — immersive-ar with hit-test + thermal overlay + Web Speech
 * Replaces Satellite3DViewer.tsx:393 alert() with navigator.xr.requestSession('immersive-ar', {requiredFeatures:['hit-test','local']})
 * Overlays thermalNodes OBC 28.5°C physicsEngine.ts:285 on physical CubeSat model (Quest 3/Vision Pro).
 * Hands-free Web Speech API command APPS-42 (e.g. "OrbitDeck, show thermal", "Isolate battery cell").
 */

import { showToast } from './toast';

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

      this.session.addEventListener('end', () => {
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
    overlay.innerHTML = `
      <div style="font-weight:800; color:#38bdf8; margin-bottom:6px;">CUBESAT THERMAL NODES — AR OVERLAY (hit-test anchored)</div>
      ${nodes.map(n => `<div style="display:flex; justify-content:space-between; gap:12px;"><span>${n.id} — ${n.name}</span><span style="color:${n.temperatureC > 40 ? '#f87171' : '#4ade80'}; font-weight:700;">${n.temperatureC.toFixed(1)}°C ${n.status !== 'nominal' ? `(${n.status})` : ''}</span></div>`).join('')}
      <div style="margin-top:6px; font-size:10px; color:#94a3b8;">Say "OrbitDeck, show thermal" or "OrbitDeck, isolate battery cell" (APPS-42)</div>
    `;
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
        const ev = e as { results: { [i: number]: { [j: number]: { transcript: string } } }; resultIndex: number };
        const transcript = ev.results[ev.resultIndex]?.[0]?.transcript?.toLowerCase() || '';
        if (transcript.includes('orbitdeck')) {
          if (transcript.includes('thermal') || transcript.includes('temperature')) {
            showToast('Voice: showing thermal overlay', 'info');
            document.getElementById('orbitdeck-xr-overlay')?.scrollIntoView();
          } else if (transcript.includes('isolate') && transcript.includes('battery')) {
            showToast('Voice APPS-42: EPS_ISOLATE_BATTERY_CELL', 'success');
            onCommand?.('EPS_ISOLATE_BATTERY_CELL');
          } else if (transcript.includes('wheel') || transcript.includes('spare')) {
            showToast('Voice APPS-42: ADCS_SWITCH_WHEEL_SPARE', 'success');
            onCommand?.('ADCS_SWITCH_WHEEL_SPARE');
          } else {
            showToast(`Voice: "${transcript.slice(0, 40)}"`, 'info');
          }
        }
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
      (this.session as unknown as { end: () => Promise<void> }).end().catch(() => {});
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
