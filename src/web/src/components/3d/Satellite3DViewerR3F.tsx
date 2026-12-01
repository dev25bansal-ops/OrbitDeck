import React, { useRef, useState, useCallback, useEffect, useMemo } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import { XR, createXRStore, type XRStore } from '@react-three/xr';
import { SatelliteState } from '../../types/satellite';
import {
  Eye, Zap, AlertTriangle, Layers, RotateCcw, Crosshair, Sun,
  Thermometer, Navigation, Compass, Activity, Orbit, Glasses, Play
} from 'lucide-react';
import { webxrManager } from '../../utils/webxrManager';
import { VoiceCommandExecutor } from '../../components/mcc/voiceUplink';
import { ErrorBoundary } from '../ErrorBoundary';
import { useTwinStateRef, useTwinOrbitStatic, useTwinRw2Telemetry, useTwinViewerPins, useTwinHealth, useTwinReactionWheels, useTwinAttitude } from '../../state/twinStoreHooks';
import { getChannel } from '../../data/channelCatalog';
import { GpuProbe } from './ViewerContext';
import { GpuContext, QualityContext, type GpuCaps, useXrGatedQuality } from './viewerContexts';
import { resolveQualityTier, ResolvedQuality } from './qualityTiers';
import { viewerKeyAction, shadingAfterAction, VIEWER_SHORTCUTS } from './viewerKeymap';
import { FrameBudgetProbe, FrameBudgetChip } from './FrameBudgetOverlay';
import { isPerfOverlayEnabled } from './frameStatsStore';
import { OrbitalMotionRig, FrameMode } from './OrbitalMotionRig';
import RealisticSpaceEnvironment from './RealisticSpaceEnvironment';
import { sceneSunState } from './sceneSunState';
import GroundStationCones from './GroundStationCones';
import GroundStationBeams from './GroundStationBeams';
import CommandEchoLayer from './CommandEchoLayer';
import { ViewShading } from './SatelliteModel';
import SatelliteModelGltfOrProcedural from './SatelliteModelGLTF';
import { getSunLensFlare } from './proceduralTextures';
import {
  ORBIT_TIME_COMPRESSION_DEFAULT,
  ORBIT_TIME_COMPRESSION_OPTIONS,
  ORBIT_TIME_COMPRESSION_LABELS,
  FOLLOW_MIN_DISTANCE,
  FOLLOW_TARGET_LERP_K,
  EARTH_GROUP_POSITION,
  CAMERA_PRESET_POSITIONS,
  CAMERA_ECI_OVERVIEW_POSITION,
  LVLH_MAX_DISTANCE,
  ECI_MAX_DISTANCE,
  FRAME_CLAMP_LERP_MS,
  XR_FOVEATION,
  XR_RENDER_SCALE,
  CINEMATIC_KEYFRAMES,
  CINEMATIC_TOTAL_DURATION_S,
  CINEMATIC_FLARE_DISTANCE,
  CINEMATIC_FLARE_SCALE,
  CINEMATIC_FLARE_MAX_OPACITY,
} from './tuning';

/**
 * W101 ECI follow-cam: lerps OrbitControls' target onto the satellite's world
 * position each frame. Only the TARGET moves — the camera keeps the user's
 * zoom/orbit angle, and a min-distance guard prevents fighting a close zoom.
 */
function FollowCamRig({
  enabled,
  satellitePosRef,
  controlsRef,
}: {
  enabled: boolean;
  satellitePosRef: React.MutableRefObject<THREE.Vector3 | null>;
  controlsRef: React.MutableRefObject<any>;
}) {
  // AUDIT FIX: this used to call controls.update() itself — but drei's
  // <OrbitControls/> already updates every frame at priority -1 (before
  // this default-priority callback). Double-updating made the tuned
  // dampingFactor effectively ~2× as snappy and guaranteed a 1-frame lag
  // (the camera was positioned from the target BEFORE our lerp). Now the
  // lerp runs at priority -2 so drei's own update tick sees the fresh
  // target and damping stays single-sourced.
  useFrame((_, delta) => {
    const controls = controlsRef.current;
    if (!enabled || !controls || !satellitePosRef.current) return;
    const sat = satellitePosRef.current;
    if (controls.object.position.distanceTo(sat) < FOLLOW_MIN_DISTANCE) return;
    const k = 1 - Math.exp(-FOLLOW_TARGET_LERP_K * delta);
    controls.target.lerp(sat, k);
  }, -2);
  return null;
}

interface Props {
  /** Initial-state seed for the satellite model. NOT ignored: SatelliteModel
   *  and SatelliteModelGLTF both declare and consume it (it seeds their
   *  first render before the live `stateRef` store ref takes over the frame
   *  loop). The viewer itself deliberately never reads it — per-tick data
   *  flows through `useTwinStateRef()` so the canvas never re-renders on the
   *  10 Hz tick. Kept optional so WorkspaceGrid's call site needs no
   *  coordinated change. */
  state?: SatelliteState;
  onSelectComponent: (id: string) => void;
}

type CameraPreset = 'default' | 'nadir' | 'solar' | 'adcs';

/** Audit 2.1a: pending ECI->LVLH zoom re-clamp request. When the user
 *  returns to LVLH while zoomed past LVLH_MAX_DISTANCE, the clamp is
 *  animated (smoothstep distance lerp) instead of OrbitControls' hard snap. */
// Module-scope scratch for the re-clamp rig (same shape as FLARE_SCRATCH
// below): FrameClampRig’s useFrame runs on EVERY frame of the ~20 s lerp,
// so `cam.position.clone()` there allocated a Vector3 per frame for the
// whole animation. The value is read and written inside the one frame — it
// never escapes — so one shared instance is correct.
const CLAMP_SCRATCH = new THREE.Vector3();

interface FrameClampRequest {
  startDist: number;
  startAt: number;
  /** Completion flag — cleared each request so a later request re-arms. */
  done?: boolean;
}

/** Rig that executes the animated zoom re-clamp. It owns the camera distance
 *  while a request is pending; maxDistance stays at ECI_MAX_DISTANCE until it
 *  reports done, so OrbitControls' per-frame clamp (which WOULD snap) never
 *  fires mid-animation. */
function FrameClampRig({
  controlsRef,
  clampRef,
  onDone,
}: {
  controlsRef: React.MutableRefObject<any>;
  clampRef: React.MutableRefObject<FrameClampRequest | null>;
  onDone: () => void;
}) {
  useFrame(() => {
    const controls = controlsRef.current;
    const req = clampRef.current;
    if (!req || !controls || req.done) return;
    const cam = controls.object;
    const elapsed = performance.now() - req.startAt;
    const t = Math.min(elapsed / FRAME_CLAMP_LERP_MS, 1);
    const eased = t * t * (3 - 2 * t); // smoothstep: zero velocity at both ends
    const dir = CLAMP_SCRATCH.copy(cam.position).sub(controls.target);
    if (dir.lengthSq() < 1e-8) {
      req.done = true;
      clampRef.current = null;
      onDone();
      return;
    }
    dir.normalize();
    const dist = req.startDist + (LVLH_MAX_DISTANCE - req.startDist) * eased;
    cam.position.copy(controls.target).addScaledVector(dir, dist);
    if (t >= 1) {
      req.done = true;
      clampRef.current = null;
      onDone();
    }
  });
  return null;
}

/**
 * A52 / audit 3.2 orbital cinematography rig: a scripted ~20 s camera dolly
 * through CINEMATIC_KEYFRAMES (solar-wing close-up -> nadir Earth reveal ->
 * ECI pull-back). While active it owns OrbitControls' position/target
 * (user control is paused: <OrbitControls enabled={false}/>), and it mounts
 * the getSunLensFlare() sprite on the live sun ray for the money shot.
 * Fires onComplete when the dolly lands on the last keyframe.
 */
// Module-scope scratch: written in useFrame, never rendered from.
const FLARE_SCRATCH = new THREE.Vector3();

function CinematicRig({
  active,
  controlsRef,
  onComplete,
}: {
  active: boolean;
  controlsRef: React.MutableRefObject<any>;
  onComplete: () => void;
}) {
  const startTimeRef = useRef(0);
  const wasActiveRef = useRef(false);
  // Sprite/mat refs are written imperatively in useFrame — no per-frame
  // React state, so the parent never re-renders during the dolly.
  const flareSpriteRef = useRef<THREE.Sprite | null>(null);
  const flareMatRef = useRef<THREE.SpriteMaterial | null>(null);
  // Cache-mutating generator, memoized (folder convention: never call texture
  // generators in render scope un-memoized).
  // K4-09: getSunLensFlare() paints a 1024² canvas through eight stacked
  // radial/linear gradient layers — on the order of a million main-thread
  // canvas ops. The sprite it feeds is only rendered while `active` (the
  // `return active ? ... : null` below), so building it on every viewer mount
  // was wasted work for every session that never played the cinematic.
  // Gating the memo on `active` moves the build onto the render that first
  // activates the cinematic — the activation frame, and before the sprite
  // mounts, so the map is never momentarily null on a visible sprite.
  const flareTex = useMemo(() => (active ? getSunLensFlare() : null), [active]);

  // K4-36: the material is captured IMPERATIVELY (the lazy-capture block
  // inside useFrame below), so React never clears this ref when the
  // <sprite> unmounts — it kept pointing at the previous playthrough’s
  // DISPOSED SpriteMaterial. Because re-capture is gated on
  // `!flareMatRef.current`, a SECOND cinematic never re-bound: the freshly
  // mounted sprite kept its JSX defaults (opacity 0 / visible false) and
  // the lens flare never appeared again for the rest of the session. Clear
  // it on every deactivation (and on unmount) so the next activation binds
  // the sprite it just mounted. The completion-frame hide at
  // elapsed >= CINEMATIC_TOTAL_DURATION_S still runs BEFORE React commits,
  // so the flare still fades out on the landing frame.
  useEffect(() => () => {
    flareMatRef.current = null;
  }, [active]);

  useFrame(({ clock }) => {
    const controls = controlsRef.current;
    if (!controls) return;
    if (!active) {
      if (wasActiveRef.current && flareMatRef.current) {
        flareMatRef.current.visible = false;
        flareMatRef.current.opacity = 0;
      }
      wasActiveRef.current = false;
      startTimeRef.current = 0;
      return;
    }
    if (!wasActiveRef.current) {
      // Activation frame: latch the clock so the dolly is wall-clock exact.
      startTimeRef.current = clock.getElapsedTime();
      wasActiveRef.current = true;
    }
    const elapsed = clock.getElapsedTime() - startTimeRef.current;
    if (elapsed >= CINEMATIC_TOTAL_DURATION_S) {
      // Land exactly on the final keyframe, then hand control back.
      const last = CINEMATIC_KEYFRAMES[CINEMATIC_KEYFRAMES.length - 1];
      controls.object.position.set(...last.position);
      controls.target.set(...last.target);
      controls.update();
      startTimeRef.current = 0;
      wasActiveRef.current = false;
      if (flareMatRef.current) {
        flareMatRef.current.visible = false;
        flareMatRef.current.opacity = 0;
      }
      onComplete();
      return;
    }
    // Find the bracketing keyframe pair and ease between them.
    let i = 0;
    while (i < CINEMATIC_KEYFRAMES.length - 2 && elapsed > CINEMATIC_KEYFRAMES[i + 1].at) i++;
    const a = CINEMATIC_KEYFRAMES[i];
    const b = CINEMATIC_KEYFRAMES[i + 1];
    const seg = Math.max(b.at - a.at, 1e-3);
    const t = Math.min(Math.max((elapsed - a.at) / seg, 0), 1);
    const k = t * t * (3 - 2 * t);
    const cam = controls.object;
    cam.position.set(
      a.position[0] + (b.position[0] - a.position[0]) * k,
      a.position[1] + (b.position[1] - a.position[1]) * k,
      a.position[2] + (b.position[2] - a.position[2]) * k,
    );
    controls.target.set(
      a.target[0] + (b.target[0] - a.target[0]) * k,
      a.target[1] + (b.target[1] - a.target[1]) * k,
      a.target[2] + (b.target[2] - a.target[2]) * k,
    );
    controls.update();

    // Money shot: the lens-flare sprite rides the live sun direction from the
    // camera (same screen ray as the real sun), fading with the keyframes.
    if (!flareMatRef.current && flareSpriteRef.current) {
      // Lazy material capture on first use — the child <spriteMaterial/>
      // is attached by the time the first frame runs.
      flareMatRef.current = flareSpriteRef.current.material as THREE.SpriteMaterial | null;
    }
    const flareA = a.flare ?? 0;
    const flareB = b.flare ?? 0;
    const flareK = flareA + (flareB - flareA) * k;
    if (flareMatRef.current) {
      flareMatRef.current.visible = flareK > 0.01;
      flareMatRef.current.opacity = flareK * CINEMATIC_FLARE_MAX_OPACITY;
    }
    if (flareSpriteRef.current && flareK > 0.01) {
      FLARE_SCRATCH.set(0, 0, 0)
        .addScaledVector(sceneSunState.dir, CINEMATIC_FLARE_DISTANCE)
        .add(cam.position);
      flareSpriteRef.current.position.copy(FLARE_SCRATCH);
    }
  });

  return active ? (
    <sprite
      ref={flareSpriteRef}
      scale={[CINEMATIC_FLARE_SCALE, CINEMATIC_FLARE_SCALE, 1]}
      position={[0, -1000, 0]}
      renderOrder={2}
    >
      <spriteMaterial
        map={flareTex}
        blending={THREE.AdditiveBlending}
        transparent
        depthWrite={false}
        opacity={0}
        visible={false}
      />
    </sprite>
  ) : null;
}

// ── ENH-01: self-subscribing HUD leaves + memoized canvas stage ──────────
// These leaves subscribe to twinStore slices THEMSELVES, so per-tick updates
// re-render a handful of tiny DOM nodes instead of the whole viewer (and the
// expensive canvas subtree never re-renders on tick at all).

/** Attitude R/P/Y compass: re-renders only when a displayed digit changes. */
const AttitudeCompass: React.FC = React.memo(function AttitudeCompass() {
  const a = useTwinAttitude();
  // FINITE-GUARDED, matching twinStoreHooks' own `n()` helper (line 19). The
  // comparison key that decides whether to re-render ALREADY uses that guard,
  // but the render called `.toFixed(2)` raw — so a non-finite attitude on the
  // first tick (before the worker snapshot lands) printed "NaN°" and then
  // corrected itself on the next frame. That first-paint flash was visible on
  // every view carrying this compass. '·' is the store's own "no reading"
  // glyph, so the two paths now agree instead of diverging.
  const deg = (v: number | undefined): string =>
    v === undefined || !Number.isFinite(v) ? '·' : v.toFixed(2);
  return (
    <div className="flex items-center space-x-2 bg-mcc-void/88 backdrop-blur-md px-3 py-1.5  border border-mcc-line text-[11px] font-mono text-mcc-text shadow-md pointer-events-auto flex-shrink-0">
      <div className="flex items-center space-x-1">
        <span className="text-mcc-dim">R:</span>
        <strong className="text-mcc-info">{deg(a.rollDeg)}°</strong>
      </div>
      <span className="text-slate-600">•</span>
      <div className="flex items-center space-x-1">
        <span className="text-mcc-dim">P:</span>
        <strong className="text-mcc-info">{deg(a.pitchDeg)}°</strong>
      </div>
      <span className="text-slate-600">•</span>
      <div className="flex items-center space-x-1">
        <span className="text-mcc-dim">Y:</span>
        <strong className="text-mcc-info">{deg(a.yawDeg)}°</strong>
      </div>
      <span className="text-slate-600 hidden md:inline">•</span>
      <div className="hidden md:flex items-center space-x-1 text-mcc-nominal">
        <Crosshair className="w-3 h-3" />
        <span>{a.mode}</span>
      </div>
    </div>
  );
});

/** Interactive 3D telemetry hotspot pins (RW-2/RW-1/BAT).
 *  AUDIT FIXES:
 *   - BAT colour used to be a LOCAL `> 45 °C` rule that contradicted the
 *     engine's flight rules (warning >35, critical >55) and had no amber
 *     tier — a 46 °C cell blinked red here while the annunciator said
 *     CAUTION. All three pins now derive colour from the engine's own
 *     `status` field (single source of truth, shared severityChipClass).
 *   - RW-1 was hardwired nominal-green even during a critical — same fix.
 *   - Missing telemetry renders an honest NO DATA chip instead of a
 *     fabricated seed value (see useTwinViewerPins). */
const HotspotPins: React.FC<{ onSelectComponent: (id: string) => void }> = React.memo(function HotspotPins({ onSelectComponent }) {
  const rw2 = useTwinRw2Telemetry();
  const pins = useTwinViewerPins();
  const statusClass = (status: string | null): string =>
    status === 'critical' || status === 'emergency'
      ? 'bg-mcc-critical text-white border-mcc-critical animate-pulse'
      : status === 'warning'
      ? 'bg-mcc-caution text-black border-mcc-caution'
      : 'bg-slate-900/80 text-mcc-info border-mcc-line hover:bg-mcc-panel2';
  const dotClass = (status: string | null): string =>
    status === 'critical' || status === 'emergency' ? 'bg-mcc-critical'
      : status === 'warning' ? 'bg-mcc-caution'
      : 'bg-mcc-nominal';
  const statusText = (status: string | null): string =>
    status === 'critical' || status === 'emergency' ? 'CRITICAL'
      : status === 'warning' ? 'CAUTION'
      : 'NOMINAL';
  const statusLabel = (status: string | null): string => statusText(status);
  return (
    <div className="absolute top-[8.5rem] left-3 z-10 space-y-1.5 pointer-events-auto" role="group" aria-label="Telemetry hotspot pins">
      <button
        onClick={() => onSelectComponent('RW-2')}
        aria-label={`RW-2 hotspot, ${statusText(rw2.status)}: ${rw2.currentDrawAmps === null || rw2.temperatureC === null ? 'no data' : `${rw2.currentDrawAmps.toFixed(2)} amps ${rw2.temperatureC.toFixed(1)} degrees`}`}
        className={`px-2.5 py-1  text-[10px] font-mono font-bold border backdrop-blur-md shadow flex items-center space-x-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${statusClass(rw2.status)}`}
      >
        <Zap className="w-3 h-3" />
        <span>
          {rw2.currentDrawAmps === null || rw2.temperatureC === null
            ? 'RW-2: NO DATA'
            : `RW-2: ${rw2.currentDrawAmps.toFixed(2)}A / ${rw2.temperatureC.toFixed(1)}°C`}
        </span>
        <span aria-hidden="true" className="text-[8px] font-extrabold">{statusLabel(rw2.status)}</span>
      </button>
      <button
        onClick={() => onSelectComponent('RW-1')}
        aria-label={`RW-1 hotspot, ${statusText(pins.rw1Status)}: ${pins.rw1Rpm === null ? 'no data' : `${pins.rw1Rpm.toFixed(0)} rpm`}`}
        className={`px-2.5 py-1  text-[10px] font-mono font-bold border backdrop-blur-md shadow flex items-center space-x-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${statusClass(pins.rw1Status)}`}
      >
        <Zap className="w-3 h-3" />
        <span>{pins.rw1Rpm === null ? 'RW-1: NO DATA' : `RW-1: ${pins.rw1Rpm.toFixed(0)} RPM`}</span>
        <span aria-hidden="true" className="text-[8px] font-extrabold">{statusLabel(pins.rw1Status)}</span>
      </button>
      <button
        onClick={() => onSelectComponent('BatteryModule')}
        aria-label={`Battery hotspot, ${statusText(pins.batStatus)}: ${pins.batTempC === null ? 'no data' : `${pins.batTempC.toFixed(1)} degrees`} ${pins.socPct.toFixed(0)} percent`}
        className={`px-2.5 py-1  text-[10px] font-mono font-bold border backdrop-blur-md shadow flex items-center space-x-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${statusClass(pins.batStatus)}`}
      >
        <span className={`w-2 h-2  ${dotClass(pins.batStatus)}`} />
        <span>
          {pins.batTempC === null
            ? `BAT: NO DATA (${pins.socPct.toFixed(0)}%)`
            : `BAT: ${pins.batTempC.toFixed(1)}°C (${pins.socPct.toFixed(0)}%)`}
        </span>
        <span aria-hidden="true" className="text-[8px] font-extrabold">{statusLabel(pins.batStatus)}</span>
      </button>
    </div>
  );
});

/** Bottom-left reaction-wheel status pills. */
const RwStatusBar: React.FC<{ onSelectComponent: (id: string) => void }> = React.memo(function RwStatusBar({ onSelectComponent }) {
  const reactionWheels = useTwinReactionWheels();
  return (
    <div className="flex items-center space-x-2 pointer-events-auto">
      {reactionWheels.map(rw => (
        <button
          key={rw.id}
          onClick={() => onSelectComponent(`RW-${rw.id}`)}
          className={`px-2.5 py-1.5  text-[11px] font-mono font-bold border backdrop-blur-md shadow transition flex items-center space-x-1.5 ${
            rw.status === 'critical'
              ? 'bg-mcc-critical/15 border-mcc-critical text-mcc-critical animate-pulse'
              : rw.status === 'warning'
              ? 'bg-mcc-caution/15 border-mcc-caution text-mcc-caution'
              : rw.isActive
              ? 'bg-mcc-panel/92 border-mcc-line text-mcc-text hover:border-sky-500'
              : // AUDIT FIX (WCAG 1.4.3): standby text-mcc-dim on
                // bg-slate-100/80 measured ~2.8:1 — fails AA for 11px text.
                'bg-mcc-panel2 border-mcc-line text-mcc-dim'
          }`}
        >
          <Zap className="w-3 h-3" />
          <span>RW-{rw.id}: {rw.isActive ? `${Math.round(rw.speedRpm)} RPM` : 'STANDBY'}</span>
        </button>
      ))}
    </div>
  );
});

/** Bottom-right bus integrity + alarm count badge.
 *  AUDIT FIX: the colour bands were LOCAL (80/50) and disagreed with the
 *  flight-rule catalog (`flt-health`: warnLow 70 / redlineLow 40) — the MCC
 *  strip and this badge would grade the same health value differently.
 *  Thresholds now read from the canonical channel catalog; pluralisation
 *  fixed ("1 ALARMS" → "1 ALARM"). */
const BusIntegrityBadge: React.FC = React.memo(function BusIntegrityBadge() {
  const h = useTwinHealth();
  const limits = getChannel('flt-health')?.limits;
  const warnLow = limits?.warnLow ?? 70;
  const redlineLow = limits?.redlineLow ?? 40;
  return (
    <div className="px-3 py-1.5 bg-mcc-panel/92 backdrop-blur-md  border border-mcc-line text-xs font-mono flex items-center space-x-2 shadow-md">
      <span className="text-mcc-faint font-semibold">BUS INTEGRITY:</span>
      <span className={`font-black ${
        h.globalHealth > warnLow ? 'text-mcc-nominal' : h.globalHealth > redlineLow ? 'text-mcc-caution' : 'text-mcc-critical'
      }`}>
        {h.globalHealth.toFixed(1)}%
      </span>
      {h.activeAlarmsCount > 0 && (
        <span className="flex items-center space-x-1 text-mcc-critical font-bold ml-1 animate-pulse">
          <AlertTriangle className="w-3.5 h-3.5" />
          <span>{h.activeAlarmsCount} {h.activeAlarmsCount === 1 ? 'ALARM' : 'ALARMS'}</span>
        </span>
      )}
    </div>
  );
});

/** Shared "twin not painting" fallback — used by the context-loss branch
 *  (event path: the cause IS known, and a restore button is offered) and by
 *  the throw paths (cause NOT known). A02 NIT (audit): the boundary fallback
 *  must read as an alert to AT.
 *
 *  K4-33: the copy used to assert "WebGL context lost or shader compile
 *  failed" for EVERY throw in this subtree — a plain TypeError in a toolbar
 *  read as a GPU fault, and the real message was thrown away. The cause is
 *  stated only when it is actually known (an ¹onRetry¹ means the
 *  `contextlost` event fired); otherwise it says so, and `error` carries the
 *  message that was actually caught. */
const ViewerUnavailable: React.FC<{ onRetry?: () => void; error?: string | null }> = ({
  onRetry,
  error,
}) => {
  const causeKnown = onRetry !== undefined;
  return (
    <div role="alert" className="relative w-full h-full bg-slate-900 flex items-center justify-center text-mcc-text font-mono text-xs border border-mcc-line ">
      <div className="text-center p-4">
        <div className="text-mcc-caution font-bold mb-1">3D Digital Twin Unavailable</div>
        <div className="text-mcc-dim">
          {causeKnown
            ? 'WebGL context lost or shader compile failed.'
            : 'The 3D view stopped on an error — cause unknown.'}{' '}
          Telemetry + 2D views are still active.
        </div>
        {error && (
          <pre className="mt-2 max-w-md overflow-auto rounded border border-mcc-line bg-slate-950/70 p-2 text-left text-[11px] text-amber-200">
            {error}
          </pre>
        )}
        {onRetry && (
          <button
            onClick={onRetry}
            className="mt-3 px-3 py-1.5  bg-sky-600 hover:bg-mcc-accent text-mcc-void font-bold transition cursor-pointer"
          >
            Restore 3D View
          </button>
        )}
      </div>
    </div>
  );
};

/** K4-33: the shared <ErrorBoundary> renders a fixed `fallback` NODE, so it can
 *  never hand the caught error down — the 3D panel therefore had no way to
 *  show what actually went wrong. This boundary is deliberately a few lines
 *  narrower: it keeps the message and hands it to ViewerUnavailable, which then
 *  reports the cause as unknown instead of inventing a GPU fault. The shared
 *  ErrorBoundary stays OUTSIDE it, unchanged, as the net for anything thrown
 *  above this point. */
interface ViewerErrorBoundaryProps {
  children: React.ReactNode;
}

interface ViewerErrorBoundaryState {
  message: string | null;
}

class ViewerErrorBoundary extends React.Component<
  ViewerErrorBoundaryProps,
  ViewerErrorBoundaryState
> {
  state: ViewerErrorBoundaryState = { message: null };

  static getDerivedStateFromError(error: unknown): ViewerErrorBoundaryState {
    return { message: error instanceof Error ? error.message : String(error) };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo): void {
    console.error('[Satellite3DViewerR3F] Uncaught error:', error, info.componentStack);
  }

  render(): React.ReactNode {
    if (this.state.message !== null) return <ViewerUnavailable error={this.state.message} />;
    return this.props.children;
  }
}

/**
 * Memoized canvas subtree: re-renders ONLY when its props change, and every
 * prop is either user-action state (frameMode/timeCompression/follow/gpu),
 * the orbit-static slice (eclipse transitions, model switches), or stable
 * refs. Per-tick telemetry reaches the canvas through `stateRef` inside the
 * R3F useFrame loops — zero React renders for 10 Hz data.
 */
const CanvasStage: React.FC<{
  orbitStatic: ReturnType<typeof useTwinOrbitStatic>;
  frameMode: FrameMode;
  timeCompression: number;
  followSatellite: boolean;
  shadingMode: ViewShading;
  showVectors: boolean;
  gpu: GpuCaps | null;
  /** ENH-02: resolved quality tier (null until the GPU probe fires). */
  quality: ResolvedQuality | null;
  onProbe: (caps: GpuCaps) => void;
  /** LIVE store ref — canvas children read `.current` inside useFrame, so
   *  10 Hz telemetry never triggers a React render in this subtree. */
  stateRef: React.MutableRefObject<SatelliteState>;
  onSelectComponent: (id: string) => void;
  controlsRef: React.MutableRefObject<any>;
  satelliteWorldPosRef: React.MutableRefObject<THREE.Vector3 | null>;
  /** Group wrapping the ground-station cones; the environment copies the
   *  Earth's live orientation onto it each frame (geographic sync). */
  earthSpinRef: React.MutableRefObject<THREE.Group | null>;
  /** Fired when the user grabs the controls — clears the preset highlight
   *  (audit: the chip stayed lit on "Nadir" after a manual orbit). */
  onOrbitStart: () => void;
  /** Fired on WEBGL_context_lost so the parent can show an honest fallback
   *  with a restore action (audit: the ErrorBoundary text promised this
   *  case but nothing ever listened for the event). */
  onContextLost: () => void;
  /** AUDIT 2.1a: true while the ECI->LVLH zoom re-clamp animation runs —
   *  maxDistance stays at ECI_MAX_DISTANCE so OrbitControls' per-frame
   *  clamp does not snap mid-lerp. */
  clampAnimating: boolean;
  /** Pending re-clamp request (ref) consumed by <FrameClampRig/>. */
  clampRef: React.MutableRefObject<FrameClampRequest | null>;
  /** FrameClampRig fires this when the lerp lands at LVLH_MAX_DISTANCE —
   *  only then does maxDistance flip back to the LVLH clamp. */
  onClampDone: () => void;
  /** A52 / audit 3.2: cinematic dolly active — pauses user camera control. */
  cinematicActive: boolean;
  /** CinematicRig fires this when the dolly lands on the final keyframe. */
  onCinematicComplete: () => void;
  /** AUDIT 2.2: shared immersive-VR store; <XR> wraps the whole subtree so a
   *  session renders the same three objects. When no session presents the
   *  wrapper only provides context — no extra objects, no loop changes, so
   *  the desktop render stays byte-identical to pre-XR. */
  xrStore: XRStore;
}> = React.memo(function CanvasStage({
  orbitStatic, frameMode, timeCompression, followSatellite, shadingMode, showVectors, gpu, quality, onProbe, stateRef, onSelectComponent, controlsRef, satelliteWorldPosRef, earthSpinRef, onOrbitStart, onContextLost,
  clampAnimating, clampRef, onClampDone, cinematicActive, onCinematicComplete, xrStore,
}) {
  // AUDIT FIX: `alpha` defaulted true → the opaque scene composited against
  // the page for nothing; stencil is unused. Both off is a free win. The
  // pre-probe dpr default softened [1,2]→[1,1.5] so the first (worst)
  // frames don't run 2× on machines that resolve to tier 0.
  return (
    <div className="w-full h-full cursor-grab active:cursor-grabbing">
      <Canvas
        // A11y (audit): the Canvas renders a bare <canvas> with no accessible
        // name and no described keyboard alternative — a screen-reader user
        // landed on an anonymous graphic. `role="img"` + this label give the
        // viewport a name; the shortcut disclosure below lists the keyboard
        // grammar, and <Canvas tabIndex> is left at three's default (the
        // canvas itself is not the keyboard surface — the document-level
        // keymap is), so focus never gets trapped on the GL surface.
        role="img"
        aria-label="3D satellite digital twin viewport"
        camera={{ position: [3.8, 2.4, 4.2], fov: 48 }}
        gl={{ antialias: true, powerPreference: 'high-performance', alpha: false, stencil: false }}
        // RENDERER TONE MAPPING. Without this, three.js uses NoToneMapping,
        // which clips every value above 1.0. In an orbital scene the dynamic
        // range is extreme — a sunlit MLI blanket and specular glint on a solar
        // panel sit next to deep shadow — so clipping collapsed that range and
        // every lit surface read as flat plastic. That is what made the twin
        // look like a placeholder rather than a spacecraft photograph.
        //
        // ACES Filmic is the industry-standard curve for this: it rolls
        // highlights off instead of clipping them, which is what gives sunlit
        // metal its characteristic sheen and keeps the Earth's day side from
        // blowing out to white. Exposure is a separate dial from light
        // intensity on purpose — brightness is the art direction, not the
        // physics, so it lives in the renderer rather than in the sun's
        // intensity (which the eclipse logic drives).
        dpr={quality?.dpr ?? [1, 1.5]}
        onCreated={({ gl }) => {
          gl.toneMapping = THREE.ACESFilmicToneMapping;
          gl.toneMappingExposure = 1.45;
          // GPU drivers recycle the context (tab sleep, driver update, VRAM
          // pressure). Without a listener R3F keeps rendering into a dead
          // context — a frozen black canvas the ErrorBoundary never sees.
          const canvas = gl.domElement;
          canvas.addEventListener('webglcontextlost', (e) => {
            e.preventDefault();
            onContextLost();
          }, { once: true });
          // AUDIT 1.6: drivers that *spontaneously restore* the context
          // (VRAM-pressure blip) leave three.js attached to a restored GL
          // context with every GPU resource wiped (textures, PMREM RTs,
          // compiled programs) — renders black until a manual restore.
          // three does not reliably re-upload disposed state, so a fresh
          // mount is the only safe recovery — hence the same setContextLost
          // path instead of letting the restored context limp along.
          canvas.addEventListener('webglcontextrestored', () => {
            onContextLost();
          }, { once: true });
        }}
      >
        {/* AUDIT 2.2: immersive-VR wrapper. With no session presenting this
            only provides context — no extra objects, no loop changes. */}
        <XR store={xrStore}>
        <GpuProbe onProbe={onProbe} />
        {/* D-34: explicit opt-in (`?perf=1`) — the probe is NOT mounted in
            dev by default; when it is, its 2 Hz stream goes to the external
            store, never into viewer React state. */}
        {isPerfOverlayEnabled() && <FrameBudgetProbe />}

        <GpuContext.Provider value={gpu}>
        {/* A16-M1: publish the resolved quality tier so the mesh/environment
            consumers can gate IBL + normal maps on the TIER, not just the
            raw probe (tier 1 "reduced" disables IBL on real hardware). */}
        <QualityContext.Provider value={quality}>
          <RealisticSpaceEnvironment
            stateRef={stateRef}
            satelliteWorldPosRef={satelliteWorldPosRef}
            earthSpinSyncRef={earthSpinRef}
            orbitalPeriodMin={orbitStatic.orbitalPeriodMin}
            frameMode={frameMode}
            altitudeKm={orbitStatic.altitudeKm}
            inclinationDeg={orbitStatic.inclinationDeg}
            timeCompression={timeCompression}
            cloudLayer={quality?.cloudLayer ?? true}
            nightLights={quality?.nightLights ?? true}
            starCount={quality?.starCount ?? 1500}
          />

          <OrbitalMotionRig
            frameMode={frameMode}
            orbitalPeriodMin={orbitStatic.orbitalPeriodMin}
            altitudeKm={orbitStatic.altitudeKm}
            inclinationDeg={orbitStatic.inclinationDeg}
            timeCompression={timeCompression}
            worldPosRef={satelliteWorldPosRef}
          >
            <SatelliteModelGltfOrProcedural
              stateRef={stateRef}
              shadingMode={shadingMode}
              showVectors={showVectors}
              onSelect={onSelectComponent}
            />
            {/* C07: confirmed-OK telecommand uplinks flash an echo pulse on
                the model. Mounted INSIDE the motion rig so the pulse rides
                with the satellite; the console only emits on OK (see
                commandConsoleLogic.commandEchoDetail), so a rejected
                command can never fake a visual confirmation. */}
            <CommandEchoLayer />
          </OrbitalMotionRig>

          {/* C05: ground-station footprint cones — sized by horizon geometry
              from the orbit-static altitude slice (falls back to a documented
              550 km default; no live-sizing claim is made in any UI copy).
              "Make it real" pass: the wrapper sits at the Earth's position
              and the environment copies the globe's live orientation onto
              it every frame — the discs are geographic features and must
              spin with the continents (they used to sit inertially fixed
              while the Earth turned under them). */}
          <group position={EARTH_GROUP_POSITION} ref={earthSpinRef}>
            <GroundStationCones
              altitudeKm={orbitStatic.altitudeKm}
              quality={quality}
            />

            {/* K4-04: the uplink-beam layer ships complete but was never mounted.
                It MUST sit inside the same earthSpinRef group as the cones: its
                station anchors and sub-satellite endpoint are computed in the
                earth-local skin frame, so the group quaternion that
                RealisticSpaceEnvironment syncs every frame is what keeps the beams
                glued to a spinning globe. Props per its MOUNT CONTRACT (lines
                11-29): the live stateRef read imperatively, the SAME
                satelliteWorldPosRef the orbital rig publishes into, the static
                altitude fallback, and the resolved quality tier. */}
            <GroundStationBeams
              stateRef={stateRef}
              satelliteWorldPosRef={satelliteWorldPosRef}
              altitudeKm={orbitStatic.altitudeKm}
              quality={quality}
            />
          </group>

          <FollowCamRig
            enabled={frameMode === 'eci' && followSatellite && !cinematicActive}
            satellitePosRef={satelliteWorldPosRef}
            controlsRef={controlsRef}
          />

          {/* AUDIT 2.1a: animated ECI->LVLH zoom re-clamp (was a hard snap). */}
          <FrameClampRig
            controlsRef={controlsRef}
            clampRef={clampRef}
            onDone={onClampDone}
          />

          {/* A52 / audit 3.2: orbital cinematography dolly + sun-flare shot. */}
          <CinematicRig
            active={cinematicActive}
            controlsRef={controlsRef}
            onComplete={onCinematicComplete}
          />
        </QualityContext.Provider>
        </GpuContext.Provider>

        <OrbitControls
          ref={controlsRef}
          enableDamping
          dampingFactor={0.05}
          minDistance={2.0}
          maxDistance={
            frameMode === 'eci' || clampAnimating || cinematicActive
              ? ECI_MAX_DISTANCE
              : LVLH_MAX_DISTANCE
          }
          maxPolarAngle={Math.PI - 0.1}
          onStart={onOrbitStart}
          // Cinematic rig owns position/target for the dolly — user control
          // is paused (audit 3.2 trade-off), restored on completion/cancel.
          enabled={!cinematicActive}
        />
        </XR>
      </Canvas>
    </div>
  );
});


// K4-10: how many animation frames the post-context-loss pose restore is
// willing to wait for R3F to attach the fresh OrbitControls before giving
// up. ~130 ms at 60 Hz — comfortably longer than the measure → root
// create → reconciler render chain R3F runs on the remount.
const POSE_RESTORE_MAX_FRAMES = 8;

/**
 * Top-level R3F viewer.
 *
 * Architecture (post Q-01 split):
 *   * Canvas/ErrorBoundary/toolbar wiring lives here (~200 LOC).
 *   * GPU probe + capability context:           `ViewerContext.tsx`
 *   * Orbital motion rig (LVLH/ECI):            `OrbitalMotionRig.tsx`
 *   * Spacecraft mesh assembly + useFrame:      `SatelliteModel.tsx`
 *   * Earth / atmosphere / starfield / IBL:     `RealisticSpaceEnvironment.tsx`
 *   * Shared color + tuning constants:          `tuning.ts`
 *
 * The split follows report.json §2.4 Q-01. Splitting kept the public
 * export surface identical (`Satellite3DViewerR3F`) so callers in
 * `components/layout/WorkspaceGrid.tsx` need no changes.
 */
export const Satellite3DViewerR3F: React.FC<Props> = ({ onSelectComponent }) => {
  // ENH-01: the viewer subscribes to the orbit-static slice (eclipse/model
  // changes only) and reads per-tick data through the live store ref. The
  // whole component (and the memoized canvas subtree) no longer re-renders on
  // the 10 Hz tick — the HUD leaves below own their own fine-grained
  // subscriptions instead.
  const orbitStatic = useTwinOrbitStatic();
  const stateRef = useTwinStateRef();
  const [shadingMode, setShadingMode] = useState<ViewShading>('standard');
  const [frameMode, setFrameMode] = useState<FrameMode>('lvlh');
  const [showVectors, setShowVectors] = useState(false);
  const [showHotspots, setShowHotspots] = useState(true);
  const [gpu, setGpu] = useState<GpuCaps | null>(null);
  // ENH-02: quality tier resolved once the GPU probe fires (probe → tier 0/2,
  // or user override via ?quality= / localStorage).
  const [quality, setQuality] = useState<ResolvedQuality | null>(null);
  // AUDIT FIX: the camera physically STARTS at the 'default' pose, so the
  // highlight must begin there too (was null — the Free chip read dim while
  // describing the live view). Manual grabs clear it via OrbitControls
  // onStart (below); preset clicks re-arm it.
  const [activePreset, setActivePreset] = useState<CameraPreset | null>('default');
  // Honest context-loss state: the fallback below is now reachable for the
  // case its copy already promised (driver recycled the WebGL context).
  const [contextLost, setContextLost] = useState(false);
  // K4-10: bumped by the restore button. Not render output — it exists so
  // the pose effect above re-runs against the controls of the NEW canvas
  // (see the restore effect). 0 means "never restored".
  const [canvasGeneration, setCanvasGeneration] = useState(0);
  const controlsRef = useRef<any>(null);
  // W101: orbital time compression + ECI follow-cam state.
  const [timeCompression, setTimeCompression] = useState<number>(ORBIT_TIME_COMPRESSION_DEFAULT);
  const [followSatellite, setFollowSatellite] = useState(false);
  const satelliteWorldPosRef = useRef<THREE.Vector3 | null>(null);
  // Wrapper group for the ground-station cones — quaternion-synced to the
  // Earth by RealisticSpaceEnvironment every frame.
  const earthSpinRef = useRef<THREE.Group | null>(null);

  // A16-H3: WebXR capability + live session state. `isSupported()` is probed
  // once on mount (it is async and device-fixed); the launch button is gated
  // on the result. `xrActive` is driven by the manager's session-change
  // callback so the aria-label flips truthfully when a session ends —
  // reading webxrManager.isActive() during render was stale.
  const [xrSupported, setXrSupported] = useState<boolean | null>(null);
  const [xrActive, setXrActive] = useState(false);
  useEffect(() => {
    let cancelled = false;
    webxrManager.isSupported().then((ok) => {
      if (!cancelled) setXrSupported(ok);
    });
    return () => { cancelled = true; };
  }, []);

  // ── A52 / audit 2.2: immersive-VR store for THIS R3F canvas ─────────────
  // Single store for the component lifetime (useState lazy init — no render
  // ref reads): <XR store> in CanvasStage and the toolbar button share it.
  // offerSession/emulate are off so the library injects NOTHING on a desktop
  // mount (byte-identical rendering): only our gated button can request a
  // session.
  const [xrStore] = useState<XRStore>(() => createXRStore({
    offerSession: false,
    emulate: false,
    foveation: XR_FOVEATION, // maximum foveation: Quest-class periphery cost
    domOverlay: false, // the AR dom-overlay path belongs to webxrManager
  }));

  // Gate for the immersive-VR button, per audit 2.2: probe
  // navigator.xr.isSessionSupported('immersive-vr') once on mount.
  const [xrVrSupported, setXrVrSupported] = useState<boolean | null>(null);
  const [xrVrActive, setXrVrActive] = useState(false);
  useEffect(() => {
    let cancelled = false;
    const xrNav = navigator as Navigator & {
      xr?: { isSessionSupported?: (mode: string) => Promise<boolean> };
    };
    if (!xrNav.xr?.isSessionSupported) {
      setXrVrSupported(false);
      return () => { cancelled = true; };
    }
    xrNav.xr
      .isSessionSupported('immersive-vr')
      .then((ok) => { if (!cancelled) setXrVrSupported(ok); })
      .catch(() => { if (!cancelled) setXrVrSupported(false); });
    return () => { cancelled = true; };
  }, []);

  // xrVrActive mirrors the store's session lifecycle (covers sessionend from
  // the headset side, which audit 2.2 requires the recovery path to tolerate).
  useEffect(() => {
    const unsubscribe = xrStore.subscribe((state) => {
      setXrVrActive(state.session != null);
    });
    return unsubscribe;
  }, [xrStore]);

  // ── A52 / audit 3.2: orbital cinematography + animated re-clamp ─────────
  const [cinematicActive, setCinematicActive] = useState(false);
  const [clampAnimating, setClampAnimating] = useState(false);
  const clampRef = useRef<FrameClampRequest | null>(null);

  const handleClampDone = useCallback(() => setClampAnimating(false), []);
  const handleCinematicComplete = useCallback(() => setCinematicActive(false), []);
  const startCinematic = useCallback(() => {
    // The dolly owns the camera: clear any pending clamp + preset highlight.
    clampRef.current = null;
    setClampAnimating(false);
    setActivePreset(null);
    setCinematicActive(true);
  }, []);
  const handleEnterVr = useCallback(async () => {
    const { session } = xrStore.getState();
    if (session) {
      try { await session.end(); } catch (e) { console.warn('[WebXR immersive-vr] end failed', e); }
      return;
    }
    try {
      const newSession = await xrStore.enterVR();
      if (newSession) {
        // Audit 2.2: the XR session owns the framebuffer. Render scale 0.8
        // keeps Quest-class GPUs at 72 Hz; the dpr is already pinned to
        // [1,1] by the XR quality gating so the canvas cannot double-scale.
        (newSession as XRSession & { updateRenderScale?: (scale: number) => void })
          .updateRenderScale?.(XR_RENDER_SCALE);
      }
    } catch (e) {
      console.warn('[WebXR immersive-vr] enter failed', e);
    }
  }, [xrStore]);

  // Stable callback so <GpuProbe/> doesn't re-run its layout effect every render.
  const handleProbe = useCallback((caps: GpuCaps) => {
    setGpu(caps);
    setQuality(resolveQualityTier(caps));
  }, []);

  // A52 / audit 2.2: inside an immersive-VR session the tier is overlaid with
  // XR gating (dpr pinned, IBL/clouds off) via the xrActive signal. Outside
  // XR this is reference-equal to `quality`, so the memoized canvas stage
  // and the quality context consumers do not re-render at all.
  const effectiveQuality = useXrGatedQuality(quality, xrVrActive);

  // Publish the resolved tier for the perf gate + console introspection.
  useEffect(() => {
    if (quality) {
      window.__orbitdeckPerfQuality = { tier: quality.tier, label: quality.label, source: quality.source };
    }
  }, [quality]);

  // W101: returning to LVLH snaps the satellite to the origin — reset the orbit
  // target so the camera doesn't keep staring at the last ECI position.
  // K4-10: extracted to a callback so the context-loss restore re-applies the
  // EXACT same pose + clamp instead of duplicating (and drifting from) it.
  const applyFrameModePose = useCallback((controls: any) => {
    if (frameMode === 'lvlh') {
      controls.target.set(0, 0, 0);
    } else {
      // ECI: pull back to a full-orbit overview (Earth center + offset).
      controls.target.set(...EARTH_GROUP_POSITION);
      controls.object.position.set(...CAMERA_ECI_OVERVIEW_POSITION);
    }
    // AUDIT 2.1a: previously OrbitControls' per-frame clamp hard-snapped the
    // camera inward when returning to LVLH zoomed past LVLH_MAX_DISTANCE.
    // Now the clamp is animated (FrameClampRig) while maxDistance stays wide.
    if (frameMode === 'lvlh') {
      const cam = controls.object;
      const dist = cam.position.distanceTo(controls.target);
      if (dist > LVLH_MAX_DISTANCE + 1e-3) {
        clampRef.current = { startDist: dist, startAt: performance.now() };
        setClampAnimating(true);
      } else {
        clampRef.current = null;
        setClampAnimating(false);
      }
    } else {
      clampRef.current = null;
      setClampAnimating(false);
    }
    controls.update();
  }, [frameMode]);

  useEffect(() => {
    if (!controlsRef.current) return;
    if (cinematicActive) return; // the dolly owns position/target
    applyFrameModePose(controlsRef.current);
  }, [applyFrameModePose, cinematicActive]);

  // K4-10: a context-loss restore remounts <CanvasStage/> onto a fresh GL
  // context, which rebuilds the camera at the Canvas default pose
  // (`[3.8, 2.4, 4.2]`, target 0,0,0) and a fresh OrbitControls. `frameMode`
  // lives in THIS component, so it survives the remount — which is exactly
  // the bug: restoring while in ECI left the toolbar reading "ECI" over a
  // camera still aimed at the origin, so the frame-mode badge and the actual
  // view silently diverged. The effect above cannot repair it either, because
  // neither of its deps changed.
  //
  // `controlsRef.current` is only populated once R3F has rendered the scene
  // into the new context, which lands at least one commit AFTER this
  // component re-renders — so a bare dependency on the restore is not
  // enough. The pose is therefore (re)applied on the next animation frame,
  // bounded by POSE_RESTORE_MAX_FRAMES, until the new controls exist.
  useEffect(() => {
    if (canvasGeneration === 0) return; // nothing restored yet
    let attempts = 0;
    let handle = 0;
    const apply = () => {
      const controls = controlsRef.current;
      if (!controls) {
        attempts += 1;
        if (attempts < POSE_RESTORE_MAX_FRAMES) handle = requestAnimationFrame(apply);
        return;
      }
      // The dolly still owns position/target if a cinematic is running.
      if (!cinematicActive) applyFrameModePose(controls);
    };
    handle = requestAnimationFrame(apply);
    return () => { if (handle) cancelAnimationFrame(handle); };
  }, [canvasGeneration, applyFrameModePose, cinematicActive]);

  const setCameraPreset = (preset: CameraPreset) => {
    if (!controlsRef.current) return;
    // Any manual camera grab cancels the cinematic dolly (audit 3.2: the
    // dolly pauses user control; clicking a control hands it back) and a
    // pending re-clamp lerp.
    setCinematicActive(false);
    clampRef.current = null;
    setClampAnimating(false);
    const cam = controlsRef.current.object;
    // AUDIT 2.1c: preset vectors live in tuning.ts (single source of truth,
    // also reused as cinematic keyframes).
    cam.position.set(...CAMERA_PRESET_POSITIONS[preset]);
    controlsRef.current.target.set(0, 0, 0);
    controlsRef.current.update();
    setActivePreset(preset);
  };

  // ── Keyboard dispatch (viewerKeymap) ────────────────────────────────────
  // The keymap module exists and is unit-tested, but nothing bound it to the
  // DOM, so `Satellite3DViewerR3F.keymap.test.tsx` (5/8 red) and the shortcuts
  // the module documents were both dead. The listener lives on `document`
  // because the presets are document-level camera controls, not canvas-local
  // ones; it resolves every key through `viewerKeyAction` (which owns the
  // typing-target and modifier guards) and never touches `controlsRef` for a
  // preset the harness cannot supply — the preset branch is a no-op without a
  // live controls instance, matching the button handler's own guard. A
  // dedicated `applyKeyAction` callback (rather than an inline closure over
  // several setters) keeps the effect's dependency list honest.
  const keyActionRef = useRef<((a: ReturnType<typeof viewerKeyAction>) => void) | null>(null);
  keyActionRef.current = (action) => {
    if (!action) return;
    if (action.type === 'preset') {
      setCameraPreset(action.preset);
      setShadingMode((s) => shadingAfterAction(s, action));
    } else if (action.type === 'toggle-thermal' || action.type === 'toggle-wireframe') {
      setShadingMode((s) => shadingAfterAction(s, action));
    } else if (action.type === 'toggle-frame') {
      setCinematicActive(false);
      setFrameMode((m) => (m === 'lvlh' ? 'eci' : 'lvlh'));
    } else if (action.type === 'toggle-cinematic') {
      setCinematicActive((c) => !c);
    }
  };
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const action = viewerKeyAction({
        key: e.key,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        altKey: e.altKey,
        shiftKey: e.shiftKey,
        target: e.target,
      });
      if (action) keyActionRef.current?.(action);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  const busModel = {
    name: orbitStatic.modelName,
    category: orbitStatic.modelCategory,
  };

  // Stable identities — CanvasStage is React.memo'd and the parent
  // re-renders at 2 Hz (frame stats); fresh arrows would defeat the memo.
  const handleOrbitStart = useCallback(() => setActivePreset(null), []);
  const handleContextLost = useCallback(() => {
    // Audit 2.2 trade-off: the recovery path must tolerate sessionend. An
    // immersive session holds this same WebGL context; a context loss ends
    // it out of order. Ending it here (safe to call twice) keeps the XR
    // store flag truthful before the canvas unmounts for the fresh mount.
    const session = xrStore.getState().session;
    if (session) {
      try { void session.end(); } catch { /* driver already ended it */ }
    }
    setContextLost(true);
  }, [xrStore]);

  const handleContextRestore = useCallback(() => {
    // K4-10: clearing `contextLost` remounts <CanvasStage/> onto a fresh GL
    // context. The generation bump is what re-arms the pose-restore effect:
    // without it the frame-mode badge and the camera silently diverge (an
    // "ECI" badge over a camera still aimed at the origin).
    setContextLost(false);
    setCanvasGeneration((g) => g + 1);
  }, []);

  return (
    <ErrorBoundary fallback={<ViewerUnavailable />}>
      <ViewerErrorBoundary>
      <div className="relative w-full h-full bg-slate-950 overflow-hidden border border-mcc-line  shadow-lg flex flex-col select-none">
        {/* Top Viewport Header Bar (Title on Left, Attitude Compass on Right) */}
        <div className="absolute top-3 left-3 right-3 z-10 flex items-center justify-between pointer-events-none gap-2">
          {/* Spacecraft Metadata Badge — below sm it wraps: the name (truncated
              to 130 px) plus the full category ("16U CubeSat") did not fit in
              the ~100 px left half of the viewport header at 375 px, so the
              category was clipped mid-word. Wrapping puts the category on its
              own line instead of cutting it. */}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 bg-mcc-panel/92 backdrop-blur-md px-3 py-1.5  border border-mcc-line shadow-md text-xs font-mono text-mcc-text pointer-events-auto min-w-0">
            <div className="w-2.5 h-2.5  bg-emerald-500 animate-pulse flex-shrink-0" />
            <span className="font-extrabold text-mcc-text truncate max-w-[130px] sm:max-w-[200px]">{busModel.name.toUpperCase()}</span>
            <span className="text-mcc-text hidden sm:inline">|</span>
            <span className="text-mcc-info font-bold flex-shrink-0">{busModel.category}</span>
          </div>

          {/* Attitude Vector Compass HUD (Top Right) — self-subscribing leaf */}
          <AttitudeCompass />
        </div>

        {/* Viewport Navigation Bar (Row 2: Camera Presets on Left, Frame & Speed on Right) */}
        <div className="absolute top-12 left-3 right-3 z-10 flex flex-wrap items-center justify-between pointer-events-none gap-2 gap-y-1">
          {/* Camera Presets Segmented Group */}
          <div className="flex items-center bg-mcc-panel/92 backdrop-blur-md  border border-mcc-line shadow text-xs pointer-events-auto" role="group" aria-label="Camera presets">
            <button
              onClick={() => { setCameraPreset('default'); if (shadingMode === 'wireframe') setShadingMode('standard'); }}
              aria-pressed={activePreset === 'default' && shadingMode !== 'wireframe'}
              aria-label="Camera: Free Orbit Preset"
              className={`px-2 py-1 rounded-l-lg flex items-center space-x-1 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${
                activePreset === 'default' && shadingMode !== 'wireframe'
                  ? 'bg-mcc-info text-mcc-void font-bold'
                  : 'text-mcc-text hover:text-mcc-info'
              }`}
              title="Camera: Free Orbit Preset"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Free</span>
            </button>
            <button
              onClick={() => { setCameraPreset('nadir'); if (shadingMode === 'wireframe') setShadingMode('standard'); }}
              aria-pressed={activePreset === 'nadir' && shadingMode !== 'wireframe'}
              aria-label="Camera: Nadir Earth-Facing Payload"
              className={`px-2 py-1 flex items-center space-x-1 border-l border-mcc-line transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${
                activePreset === 'nadir' && shadingMode !== 'wireframe'
                  ? 'bg-mcc-info text-mcc-void font-bold'
                  : 'text-mcc-text hover:text-mcc-info'
              }`}
              title="Camera: Nadir Earth-Facing Payload"
            >
              <Crosshair className="w-3.5 h-3.5" />
              <span>Nadir</span>
            </button>
            <button
              onClick={() => { setCameraPreset('solar'); if (shadingMode === 'wireframe') setShadingMode('standard'); }}
              aria-pressed={activePreset === 'solar' && shadingMode !== 'wireframe'}
              aria-label="Camera: Solar Array Wings"
              className={`px-2 py-1 flex items-center space-x-1 border-l border-mcc-line transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${
                activePreset === 'solar' && shadingMode !== 'wireframe'
                  ? 'bg-mcc-info text-mcc-void font-bold'
                  : 'text-mcc-text hover:text-mcc-info'
              }`}
              title="Camera: Solar Array Wings"
            >
              <Sun className="w-3.5 h-3.5" />
              <span>Solar</span>
            </button>
            <button
              onClick={() => { setCameraPreset('adcs'); if (shadingMode === 'wireframe') setShadingMode('standard'); }}
              aria-pressed={activePreset === 'adcs' && shadingMode !== 'wireframe'}
              aria-label="Camera: ADCS Reaction Wheel Bay"
              className={`px-2 py-1 rounded-r-lg flex items-center space-x-1 border-l border-mcc-line transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${
                activePreset === 'adcs' && shadingMode !== 'wireframe'
                  ? 'bg-mcc-info text-mcc-void font-bold'
                  : 'text-mcc-text hover:text-mcc-info'
              }`}
              title="Camera: ADCS Reaction Wheel Bay"
            >
              <Compass className="w-3.5 h-3.5" />
              <span>ADCS</span>
            </button>
          </div>

          {/* Reference-frame & Speed Controls */}
          <div className="flex items-center space-x-1.5 pointer-events-auto" role="group" aria-label="Reference frame and speed controls">
            <button
              onClick={() => { setCinematicActive(false); setFrameMode(frameMode === 'lvlh' ? 'eci' : 'lvlh'); }}
              aria-pressed={frameMode === 'eci'}
              aria-label={frameMode === 'lvlh' ? 'Frame LVLH active. Switch to ECI orbital view' : 'Frame ECI active. Switch back to LVLH attitude frame'}
              className={`px-2 py-1  border text-xs shadow transition font-bold flex items-center space-x-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${
                frameMode === 'eci'
                  ? 'bg-amber-600 text-white border-amber-600'
                  : 'bg-mcc-panel/92 text-mcc-text border-mcc-line hover:bg-mcc-panel2'
              }`}
              title={
                frameMode === 'lvlh'
                  ? 'Frame: LVLH (satellite fixed, Earth rotates) — correct for ADCS/FDIR. Click for ECI orbital view.'
                  : 'Frame: ECI (satellite orbits a fixed Earth). Click to return to LVLH attitude frame.'
              }
            >
              <Orbit className="w-3.5 h-3.5" />
              <span>{frameMode === 'lvlh' ? 'LVLH' : 'ECI'}</span>
            </button>

            {/* W101: simulation speed */}
            <select
              value={timeCompression}
              onChange={(e) => setTimeCompression(Number(e.target.value))}
              className="px-1.5 py-1  border text-xs shadow bg-mcc-panel/92 text-mcc-text border-mcc-line font-medium"
              title="Orbit simulation speed (compression factor)"
              aria-label="Orbit simulation speed"
            >
              {ORBIT_TIME_COMPRESSION_OPTIONS.map((opt, i) => (
                <option key={opt} value={opt}>
                  {ORBIT_TIME_COMPRESSION_LABELS[i]}
                </option>
              ))}
            </select>

            {/* W101: ECI follow-cam — keeps OrbitControls' target on the satellite */}
            {frameMode === 'eci' && (
              <button
                onClick={() => setFollowSatellite(!followSatellite)}
                aria-pressed={followSatellite}
                className={`px-2 py-1  border text-xs shadow transition font-bold flex items-center space-x-1 ${
                  followSatellite
                    ? 'bg-mcc-nominal text-mcc-void font-bold border-mcc-nominal'
                    : 'bg-mcc-panel/92 text-mcc-text border-mcc-line hover:bg-mcc-panel2'
                }`}
                title="Follow the satellite with the camera target (ECI only)"
              >
                <span>Follow</span>
              </button>
            )}
          </div>
        </div>

        {/* Viewport Display Mode Toggles (Vertical Dock on Right Edge) */}
        <div className="absolute right-3 top-24 z-10 flex flex-col space-y-1.5 bg-mcc-panel/92 backdrop-blur-md p-1  border border-mcc-line shadow-md pointer-events-auto">
          {/* AUDIT FIX (WCAG 4.1.2): icon-only toggles had no accessible
              name and no pressed state — screen readers announced four
              anonymous buttons. Each now carries aria-label + aria-pressed. */}
          {/* Guidance Vectors Toggle */}
          <button
            onClick={() => setShowVectors(!showVectors)}
            aria-label="Toggle orbital guidance vectors"
            aria-pressed={showVectors}
            className={`p-1.5  border text-xs shadow transition ${
              showVectors ? 'bg-mcc-info text-mcc-void border-mcc-info font-bold' : 'bg-mcc-panel/92 text-mcc-text border-mcc-line hover:bg-mcc-panel2'
            }`}
            title="Toggle Orbital Guidance Vectors (Sun / Nadir / Velocity)"
          >
            <Navigation className="w-3.5 h-3.5" />
          </button>

          {/* 3D Telemetry Hotspot Pins Toggle */}
          <button
            onClick={() => setShowHotspots(!showHotspots)}
            aria-label="Toggle telemetry hotspot pins"
            aria-pressed={showHotspots}
            className={`p-1.5  border text-xs shadow transition ${
              showHotspots ? 'bg-mcc-info text-mcc-void border-mcc-info font-bold' : 'bg-mcc-panel/92 text-mcc-text border-mcc-line hover:bg-mcc-panel2'
            }`}
            title="Toggle 3D Live Component Telemetry Hotspot Pins"
          >
            <Activity className="w-3.5 h-3.5" />
          </button>

          {/* Thermal FLIR Mode Toggle */}
          <button
            onClick={() => setShadingMode(shadingMode === 'thermal' ? 'standard' : 'thermal')}
            aria-label="Toggle thermal infrared shading"
            aria-pressed={shadingMode === 'thermal'}
            className={`p-1.5  border text-xs shadow transition ${
              shadingMode === 'thermal' ? 'bg-rose-600 text-white border-rose-600 font-bold' : 'bg-mcc-panel/92 text-mcc-text border-mcc-line hover:bg-mcc-panel2'
            }`}
            title="Toggle Thermal Infrared (FLIR) Heatmap Shading Mode"
          >
            <Thermometer className="w-3.5 h-3.5" />
          </button>

          {/* Wireframe / CAD Mode Toggle */}
          <button
            onClick={() => setShadingMode(shadingMode === 'wireframe' ? 'standard' : 'wireframe')}
            aria-label="Toggle CAD wireframe shading"
            aria-pressed={shadingMode === 'wireframe'}
            className={`p-1.5  border text-xs shadow transition ${
              shadingMode === 'wireframe' ? 'bg-mcc-info text-mcc-void border-mcc-info font-bold' : 'bg-mcc-panel/92 text-mcc-text border-mcc-line hover:bg-mcc-panel2'
            }`}
            title="Toggle Structural CAD Wireframe Mode"
          >
            <Layers className="w-3.5 h-3.5" />
          </button>

          {/* WebXR AR Mode — A16-H3: gated behind the mount-time
              isSupported() probe; disabled with a reason tooltip when the
              device/browser cannot run immersive-ar. aria-label tracks the
              LIVE session state via the manager callback, not a
              render-time isActive() read. */}
          <button
            onClick={async () => {
              if (webxrManager.isActive()) {
                webxrManager.exitAR();
                return;
              }
              await webxrManager.enterAR(
                stateRef.current.thermalNodes.map((n) => ({ id: n.id, name: n.name, temperatureC: n.temperatureC, status: n.status })),
                (cmd) => document.dispatchEvent(new CustomEvent('orbitdeck-voice-command', { detail: { command: cmd } })),
                setXrActive,
              );
            }}
            disabled={xrSupported !== true}
            className={`p-1.5 text-white  text-xs font-mono font-bold flex items-center justify-center shadow transition ${
              xrSupported !== true
                ? 'bg-slate-600 opacity-40 cursor-not-allowed'
                : 'bg-indigo-600 hover:bg-indigo-700 active:scale-95'
            }`}
            title={
              xrSupported === false
                ? 'WebXR immersive-AR not supported on this device/browser (needs Quest 3 / Vision Pro over HTTPS)'
                : xrSupported === null
                ? 'Checking WebXR support…'
                : 'Launch Immersive WebXR / Meta Quest 3 Session'
            }
            aria-label={xrActive ? 'Exit WebXR' : 'Enter WebXR'}
          >
            <Eye className="w-3.5 h-3.5" />
          </button>

          {/* WebXR immersive-VR — A52 / audit 2.2: renders THIS R3F twin in
              the headset via @react-three/xr (the AR button above stays on
              the legacy dom-overlay path). Gated behind the mount-time
              navigator.xr.isSessionSupported('immersive-vr') probe. */}
          <button
            onClick={handleEnterVr}
            disabled={xrVrSupported !== true}
            className={`p-1.5 text-white  text-xs font-mono font-bold flex items-center justify-center shadow transition ${
              xrVrSupported !== true
                ? 'bg-slate-600 opacity-40 cursor-not-allowed'
                : xrVrActive
                ? 'bg-violet-700 hover:bg-violet-600 active:scale-95'
                : 'bg-violet-600 hover:bg-violet-500 active:scale-95'
            }`}
            title={
              xrVrSupported !== true
                ? 'Immersive VR needs a WebXR headset (Quest 3) over HTTPS — this device/browser reports no immersive-vr session support'
                : xrVrActive
                ? 'Exit Immersive VR (this 3D twin in the headset)'
                : 'Enter Immersive VR — the LVLH diorama rendered in your headset'
            }
            aria-label={xrVrActive ? 'Exit immersive VR' : 'Enter immersive VR'}
          >
            <Glasses className="w-3.5 h-3.5" />
          </button>

          {/* Orbital cinematography — A52 / audit 3.2: a scripted ~20 s dolly
              (solar-wing close-up → nadir Earth reveal → ECI pull-back) with
              the sun lens-flare money shot. Pauses user control while active
              (OrbitControls disabled); any camera control cancels it. */}
          <button
            onClick={() => (cinematicActive ? setCinematicActive(false) : startCinematic())}
            aria-label="Toggle orbital cinematography"
            aria-pressed={cinematicActive}
            className={`p-1.5  border text-xs shadow transition ${
              cinematicActive
                ? 'bg-amber-600 text-white border-amber-600 font-bold animate-pulse'
                : 'bg-mcc-panel/92 text-mcc-text border-mcc-line hover:bg-mcc-panel2 hover:text-amber-600'
            }`}
            title="20-second orbital cinematography dolly (wing close-up → nadir Earth reveal → ECI pull-back, with a sun lens flare)"
          >
            <Play className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Keyboard camera list disclosure (audit): `VIEWER_SHORTCUTS` is the
            single source for the keymap's human-readable grammar, but nothing
            rendered it, so a keyboard-only operator had no discoverable way to
            learn that 1-4 move the camera. A visible, always-available list
            (not a hover tooltip) next to the preset group closes that gap; the
            <details> keeps the visual footprint to one line until expanded.
            Reading VIEWER_SHORTCUTS keeps this from drifting from the grammar
            viewerKeymap.test.ts pins. */}
        <div className="absolute top-24 left-3 z-10 pointer-events-auto bg-mcc-panel/92 backdrop-blur-md  border border-mcc-line shadow">
          <details className="text-mcc-text">
            <summary className="px-2 py-1 text-[11px] font-mono font-bold cursor-pointer select-none">
              Camera keys
            </summary>
            <ul className="px-2 pb-1.5 text-[11px] font-mono space-y-0.5">
              {VIEWER_SHORTCUTS.map((s) => (
                <li key={s.keys} className="flex items-center gap-1.5">
                  <kbd className="inline-block min-w-[14px] text-center px-0.5 rounded bg-mcc-panel2 font-bold">{s.keys}</kbd>
                  <span>{s.label}</span>
                </li>
              ))}
            </ul>
          </details>
        </div>

        {/* 3D Telemetry Overlay Badges (Interactive 2D HUD Tags, Left Side) —
            self-subscribing leaves; the parent no longer re-renders per tick */}
        {showHotspots && <HotspotPins onSelectComponent={onSelectComponent} />}

        {/* Three.js R3F WebGL Canvas — memoized stage; 10 Hz data flows via
            stateRef into the useFrame loops, never through React props. */}
        {/* ENH-02/D-34: frame-budget HUD chip — mounted only behind the
            explicit `?perf=1` opt-in, and it self-subscribes to the probe's
            external store, so the viewer never re-renders for stats. Sits
            above the RW pills row so it never overlaps the status bar. */}
        {isPerfOverlayEnabled() && (
          <FrameBudgetChip qualityLabel={quality?.label ?? 'probing'} tier={quality?.tier ?? -1} />
        )}

        {/* Context lost → unmount the dead canvas, show the honest fallback
            with a one-click restore (fresh mount = fresh GL context). */}
        {contextLost ? (
          <ViewerUnavailable onRetry={handleContextRestore} />
        ) : (
          <CanvasStage
            orbitStatic={orbitStatic}
            frameMode={frameMode}
            timeCompression={timeCompression}
            followSatellite={followSatellite}
            shadingMode={shadingMode}
            showVectors={showVectors}
            gpu={gpu}
            quality={effectiveQuality}
            onProbe={handleProbe}
            stateRef={stateRef}
            onSelectComponent={onSelectComponent}
            controlsRef={controlsRef}
            satelliteWorldPosRef={satelliteWorldPosRef}
            earthSpinRef={earthSpinRef}
            onOrbitStart={handleOrbitStart}
            onContextLost={handleContextLost}
            clampAnimating={clampAnimating}
            clampRef={clampRef}
            onClampDone={handleClampDone}
            cinematicActive={cinematicActive}
            onCinematicComplete={handleCinematicComplete}
            xrStore={xrStore}
          />
        )}

        {/* Bottom Subsystem Status Action Toolbar */}
        <div className="absolute bottom-3 left-3 right-3 z-10 flex flex-wrap items-center justify-between pointer-events-none gap-2">
          {/* Reaction Wheel Live Health Indicators — self-subscribing leaf */}
          <RwStatusBar onSelectComponent={onSelectComponent} />

          {/* Bus Health, Thermal Mode & Eclipse Badges. The status chips are
              status (not controls), so they are not focusable and they are not
              split into separate nodes: one text node per chip, visually the
              same chip. The thermal chip names the shading mode and the eclipse
              chip names the lighting state, so a screen-reader user hears what
              the chip means, not just its colour. */}
          <div className="flex items-center space-x-2 pointer-events-auto" role="status">
            {shadingMode === 'thermal' && (
              <span className="px-2.5 py-1 bg-rose-950/90 text-mcc-critical border border-rose-700  text-[11px] font-mono font-bold flex items-center space-x-1 shadow">
                <Thermometer className="w-3.5 h-3.5 text-mcc-critical" aria-hidden="true" />
                <span>THERMAL IR FLIR</span>
              </span>
            )}
            {orbitStatic.inEclipse && (
              <span className="px-2.5 py-1 bg-mcc-void/92 text-mcc-caution border border-mcc-line  text-[11px] font-mono font-bold flex items-center space-x-1 shadow">
                <Sun className="w-3.5 h-3.5 text-amber-500" aria-hidden="true" />
                <span>ECLIPSE UMBRA</span>
              </span>
            )}
            <BusIntegrityBadge />
          </div>
        </div>

        {/* W65: VoiceCommandExecutor listens for orbitdeck-voice-command events
            (detail={command}). Dispatched by webxrManager.onCommand with the
            canonical {command} shape; it runs commands through the twinStore/gateway
            uplink path and fires toast-once-at-execution-time (never before).
            Mounted here so all AR voice interactions reach execution. */}
        <VoiceCommandExecutor />
      </div>
      </ViewerErrorBoundary>
    </ErrorBoundary>
  );
};