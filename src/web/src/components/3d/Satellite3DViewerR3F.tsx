import React, { useRef, useState, useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import { XR, createXRStore, type XRStore } from '@react-three/xr';
import { SatelliteState } from '../../types/satellite';
import {
  Eye, AlertTriangle, Layers, Sun, Thermometer, Navigation, Activity,
  Orbit, Glasses, Play, Square, Gauge
} from 'lucide-react';
import { webxrManager } from '../../utils/webxrManager';
import { VoiceCommandExecutor } from '../../components/mcc/voiceUplink';
import { ErrorBoundary } from '../ErrorBoundary';
import { useTwinStateRef, useTwinOrbitStatic, useTwinRw2Telemetry, useTwinViewerPins, useTwinHealth, useTwinReactionWheels, useTwinAttitude } from '../../state/twinStoreHooks';
import { getChannel, subscribeProfileChanged, getProfileRevision } from '../../data/channelResolver';
import { GpuProbe } from './ViewerContext';
import { GpuContext, QualityContext, type GpuCaps, useXrGatedQuality } from './viewerContexts';
import { resolveQualityTier, tierToQuality, persistQualityTier, QUALITY_TIER_OPTIONS, type QualityTier, ResolvedQuality } from './qualityTiers';
import { viewerKeyAction, shadingAfterAction, VIEWER_SHORTCUTS } from './viewerKeymap';
import { FrameBudgetProbe, FrameBudgetChip } from './FrameBudgetOverlay';
import { isPerfOverlayEnabled } from './frameStatsStore';
import { NeighbourhoodBackdropBadge } from './neighbourhoodBackdropBadge';
import { OrbitalMotionRig, FrameMode } from './OrbitalMotionRig';
import RealisticSpaceEnvironment from './RealisticSpaceEnvironment';
import { NeighbourhoodBackdrop } from './neighbourhoodBackdrop';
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
  COLOR_SUN_VEC_AMBER,
  COLOR_NADIR_VEC_SKY,
  COLOR_VEL_VEC_GREEN,
  COLOR_X_AXIS_RED,
  COLOR_Y_AXIS_GREEN,
  COLOR_Z_AXIS_BLUE,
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
import './viewer.css';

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

const CAMERA_CONTROLS: { id: CameraPreset; label: string; description: string }[] = [
  { id: 'default', label: 'Free', description: 'Camera: Free Orbit Preset' },
  { id: 'nadir', label: 'Nadir', description: 'Camera: Nadir Earth-Facing Payload' },
  { id: 'solar', label: 'Solar', description: 'Camera: Solar Array Wings' },
  { id: 'adcs', label: 'ADCS', description: 'Camera: ADCS Reaction Wheel Bay' },
];

const qualityLabels = { safe: 'Safe', reduced: 'Reduced', full: 'Full' } as const;
const shadingLabels = { standard: 'Standard', thermal: 'Thermal infrared', wireframe: 'CAD wireframe' } as const;
const VECTOR_LEGEND = [
  ['Sun', COLOR_SUN_VEC_AMBER], ['Nadir', COLOR_NADIR_VEC_SKY], ['Velocity', COLOR_VEL_VEC_GREEN],
  ['Body X', COLOR_X_AXIS_RED], ['Body Y', COLOR_Y_AXIS_GREEN], ['Body Z', COLOR_Z_AXIS_BLUE],
] as const;
// VR entry is Full-tier only: when support is detected but the tier gate
// blocks it, the capability line must say so — 'Support detected' alone
// would promise a button that stays disabled. AR does not pass the flag.
const xrCapabilityText = (supported: boolean | null, active: boolean, requiresFullTier = false) =>
  active ? 'Session active' : supported === null ? 'Checking support…' : !supported ? 'Unavailable in this browser' : requiresFullTier ? 'Requires Full quality tier' : 'Support detected';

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
    <div className="min-w-0" role="group" aria-label="Spacecraft attitude">
      <div className="mb-1 flex flex-wrap items-baseline gap-x-2 text-[13px] text-mcc-dim">
        <span className="font-semibold">Attitude</span>
        <span className="text-xs text-mcc-faint">{a.mode}</span>
      </div>
      <dl className="grid grid-cols-3 divide-x divide-mcc-line text-[13px]">
        {([
          ['Roll', a.rollDeg],
          ['Pitch', a.pitchDeg],
          ['Yaw', a.yawDeg],
        ] as const).map(([label, value]) => (
          <div key={label} className="min-w-0 px-2 first:pl-0 last:pr-0">
            <dt className="text-xs text-mcc-faint">{label}</dt>
            <dd className="break-words font-mono tabular-nums text-mcc-text">{deg(value)}°</dd>
          </div>
        ))}
      </dl>
    </div>
  );
});

const pinStatusText = (status: string | null) =>
  status === 'critical' || status === 'emergency' ? 'Critical'
    : status === 'warning' ? 'Caution'
    : status === null ? 'No status'
    : 'Nominal';

const pinStatusColor = (status: string | null) =>
  status === 'critical' || status === 'emergency' ? 'text-mcc-critical'
    : status === 'warning' ? 'text-mcc-caution'
    : status === null ? 'text-mcc-faint'
    : 'text-mcc-nominal';

/** Telemetry annotation values and severity still come from the store slices. */
const HotspotPins: React.FC<{ onSelectComponent: (id: string) => void }> = React.memo(function HotspotPins({ onSelectComponent }) {
  const rw2 = useTwinRw2Telemetry();
  const pins = useTwinViewerPins();
  const rw2Amps = rw2.currentDrawAmps?.toFixed(2);
  const rw2Temp = rw2.temperatureC?.toFixed(1);
  const hasRw2 = rw2Amps !== undefined && rw2Temp !== undefined;
  const entries = [
    {
      id: 'RW-2', label: 'RW-2', status: rw2.status,
      value: hasRw2 ? `${rw2Amps} A · ${rw2Temp} °C` : 'No data',
      spoken: hasRw2 ? `${rw2Amps} amps ${rw2Temp} degrees` : 'no data',
    },
    {
      id: 'RW-1', label: 'RW-1', status: pins.rw1Status,
      value: pins.rw1Rpm === null ? 'No data' : `${pins.rw1Rpm.toFixed(0)} rpm`,
      spoken: pins.rw1Rpm === null ? 'no data' : `${pins.rw1Rpm.toFixed(0)} rpm`,
    },
    {
      id: 'BatteryModule', label: 'Battery', status: pins.batStatus,
      value: `${pins.batTempC === null ? 'No data' : `${pins.batTempC.toFixed(1)} °C`} · ${pins.socPct.toFixed(0)}%`,
      spoken: `${pins.batTempC === null ? 'no data' : `${pins.batTempC.toFixed(1)} degrees`} ${pins.socPct.toFixed(0)} percent`,
    },
  ];
  return (
    <div className="od-imaging-pin-row text-[13px]" role="group" aria-label="Telemetry hotspot pins">
      <span className="mr-0.5 text-[13px] text-mcc-dim">Component readings</span>
      {entries.map(({ id, label, status, value, spoken }) => (
        <button
          key={id}
          type="button"
          onClick={() => onSelectComponent(id)}
          aria-label={`${label} hotspot, ${pinStatusText(status)}: ${spoken}`}
          className="od-control od-imaging-control od-imaging-pin"
        >
          <span className="font-semibold">{label}</span>
          <span className={`text-xs ${pinStatusColor(status)}`}>{pinStatusText(status)}</span>
          <span className="font-mono text-xs tabular-nums text-mcc-dim">{value}</span>
        </button>
      ))}
    </div>
  );
});

const RwStatusBar: React.FC<{ onSelectComponent: (id: string) => void }> = React.memo(function RwStatusBar({ onSelectComponent }) {
  const reactionWheels = useTwinReactionWheels();
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Reaction wheels">
      <span className="mr-0.5 text-[13px] text-mcc-dim">Reaction wheels</span>
      {reactionWheels.map(rw => (
        <button key={rw.id} type="button" onClick={() => onSelectComponent(`RW-${rw.id}`)} className="od-control od-imaging-control flex-wrap">
          <span className="font-semibold">RW-{rw.id}</span>
          <span className={rw.isActive ? 'font-mono text-xs tabular-nums text-mcc-dim' : 'text-xs text-mcc-dim'}>
            {rw.isActive ? `${Math.round(rw.speedRpm)} rpm` : 'Standby'}
          </span>
          {(rw.status === 'critical' || rw.status === 'warning') && (
            <span className={`text-xs ${pinStatusColor(rw.status)}`}>{pinStatusText(rw.status)}</span>
          )}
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
 *  fixed ("1 ALARMS" → "1 ALARM").
 *  Resolution goes through channelResolver (profile-aware): identical to the
 *  bundled catalog with no profile, and follower of a profile that redefines
 *  `flt-health` otherwise. The profile-revision subscription below is load-
 *  bearing — this badge is memoized with no props, so a profile settling
 *  after mount (boot fetches async, main.tsx) would otherwise leave the
 *  bands frozen on the bundled limits (ConsoleLayout StripTile pattern). */
const BusIntegrityBadge: React.FC = React.memo(function BusIntegrityBadge() {
  const h = useTwinHealth();
  useSyncExternalStore(subscribeProfileChanged, getProfileRevision);
  const limits = getChannel('flt-health')?.limits;
  const warnLow = limits?.warnLow ?? 70;
  const redlineLow = limits?.redlineLow ?? 40;
  const status = h.globalHealth > warnLow ? 'nominal' : h.globalHealth > redlineLow ? 'warning' : 'critical';
  return (
    <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-1">
      {/* Keep the existing text selector for 3D readiness checks. */}
      <span className="od-imaging-legacy-caption font-medium text-mcc-dim">BUS INTEGRITY:</span>
      <span className="font-mono font-semibold tabular-nums text-mcc-text">{h.globalHealth.toFixed(1)}%</span>
      <span className={pinStatusColor(status)}>{pinStatusText(status)}</span>
      {h.activeAlarmsCount > 0 && (
        <span className="inline-flex items-center gap-1.5 font-semibold text-mcc-critical">
          <AlertTriangle className="size-3.5" aria-hidden="true" />
          {h.activeAlarmsCount} {h.activeAlarmsCount === 1 ? 'alarm' : 'alarms'}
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
    <div role="alert" className="mcc-panel grid h-full min-h-40 w-full place-items-center overflow-auto px-4 py-6 text-mcc-text">
      <div className="w-full min-w-0 max-w-md">
        <AlertTriangle className="mb-2 size-5 text-mcc-caution" aria-hidden="true" />
        <h2 className="text-lg font-semibold">3D Digital Twin Unavailable</h2>
        <p className="mt-2 text-sm text-mcc-dim">
          {causeKnown
            ? 'WebGL context lost.'
            : 'The 3D view stopped on an error — cause unknown.'}
        </p>
        <p className="mt-1 text-sm text-mcc-dim">Telemetry and the 2D view are still available.</p>
        {error && (
          <pre className="mcc-inset mt-3 max-h-24 overflow-auto whitespace-pre-wrap break-words p-2 text-xs text-mcc-dim">
            {error}
          </pre>
        )}
        {onRetry && (
          <button type="button" onClick={onRetry} className="od-control od-control-primary mt-4">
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
          {/* Neighbourhood backdrop pilot (default OFF): estimated CelesTrak
              context points around the Earth, gated inside the component on
              ?backdrop=1/localStorage + non-Safe tier by the loader. */}
          <NeighbourhoodBackdrop />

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
          // Pan discipline: LVLH pans the target off the (origin-pinned)
          // satellite into empty space with nothing to re-anchor it, so pan
          // is OFF there. In ECI pan stays available (the follow cam and the
          // Earth-centred overview both re-anchor the target), and the
          // three-stdlib build drei wraps has NO maxTargetRadius/cursor clamp
          // (verified against its .d.ts — that API exists only in three's own
          // examples OrbitControls), so ECI panning is bounded only by the
          // target re-anchoring in FollowCamRig / applyFrameModePose.
          enablePan={frameMode !== 'lvlh'}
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
    return () => {
      cancelled = true;
      // Switching to the 2D view must close AR even if permission is still pending.
      webxrManager.exitAR();
    };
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
  // oxlint-disable react-hooks/exhaustive-deps -- setCameraPreset is declared further down (after this callback) and re-created every render, so listing it here would read it before initialization (TDZ); the empty array keeps startCinematic identity-stable as the toggle handler expects. Do not add it to the deps.
  const startCinematic = useCallback(() => {
    // The dolly owns the camera: clear any pending clamp + preset highlight.
    clampRef.current = null;
    setClampAnimating(false);
    setActivePreset(null);
    // Reduced-motion gate: the 20 s camera dolly is exactly the kind of
    // sustained non-essential motion `prefers-reduced-motion` exists to
    // suppress. Fall back to the static Free preset (an instant pose, no
    // flight) instead of starting the dolly. Checked at click time so an
    // OS-setting change mid-session is honoured on the next press.
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      setCinematicActive(false);
      setCameraPreset('default');
      return;
    }
    setCinematicActive(true);
  }, []);
  // oxlint-enable react-hooks/exhaustive-deps
  const handleEnterVr = useCallback(async () => {
    // Defense in depth: the button is disabled off-Full, but a disabled
    // render is not a contract — keyboard/programmatic activation must not
    // bypass the gate. Full-tier behaviour below is unchanged.
    if (quality?.tier !== 2) return;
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
  }, [xrStore, quality?.tier]);

  // Stable callback so <GpuProbe/> doesn't re-run its layout effect every render.
  const handleProbe = useCallback((caps: GpuCaps) => {
    setGpu(caps);
    setQuality(resolveQualityTier(caps));
  }, []);

  // Render-quality selector: the probe only ever resolves tier 0 or 2, so
  // tier 1 ("reduced") was unreachable without hand-setting ?quality= or
  // localStorage. The toolbar pick persists under `orbitdeck.quality`
  // (the key readOverride honors on the next probe) and re-resolves the
  // tier live through tierToQuality, applied by CanvasStage to the canvas
  // dpr and to the IBL/cloud/star/night-lights gates. The user's pick
  // supersedes a ?quality= param for the rest of the session; the probe
  // result is kept as `isSoftware` provenance.
  const handleQualityChange = useCallback((tier: QualityTier) => {
    const label = tier === 0 ? 'safe' : tier === 1 ? 'reduced' : 'full';
    persistQualityTier(label);
    setQuality((prev) => tierToQuality(tier, { isSoftware: prev?.isSoftware ?? gpu?.isSoftware ?? false, source: 'localStorage' }));
  }, [gpu]);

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
    //
    // ECI: the satellite orbits at ~EARTH_GROUP_POSITION + orbit radius
    // (e.g. [0,-42,-22]-ish), NOT at the origin. Anchoring an ECI preset on
    // (0,0,0) framed empty space and pointed the camera away from the twin.
    // Resolve the preset RELATIVE to the satellite's live world position
    // (satelliteWorldPosRef, published by OrbitalMotionRig every frame) so
    // the close-up presets still land on the spacecraft in either frame.
    // LVLH: the rig pins the satellite at the origin, so the preset vectors
    // are used verbatim — unchanged behaviour.
    if (frameMode === 'eci' && satelliteWorldPosRef.current) {
      const [px, py, pz] = CAMERA_PRESET_POSITIONS[preset];
      const sat = satelliteWorldPosRef.current;
      cam.position.set(sat.x + px, sat.y + py, sat.z + pz);
      controlsRef.current.target.copy(sat);
    } else {
      cam.position.set(...CAMERA_PRESET_POSITIONS[preset]);
      controlsRef.current.target.set(0, 0, 0);
    }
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

  // Stable identities — CanvasStage is React.memo'd; fresh arrows on UI
  // renders would defeat the memo.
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
      <div className="mcc-panel od-imaging">
        <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-4 py-3">
          <div className="min-w-0">
            <p className="text-[13px] font-medium text-mcc-dim">Spacecraft imaging</p>
            <h2 className="break-words text-lg font-semibold leading-snug text-mcc-text">{orbitStatic.modelName}</h2>
            <p className="flex flex-wrap gap-x-2 text-[13px] text-mcc-dim">
              <span>{orbitStatic.modelCategory}</span>
              <span className="text-mcc-faint">
                {contextLost ? 'Rendering paused' : effectiveQuality ? `Render quality: ${qualityLabels[effectiveQuality.label]}${xrVrActive ? ' (VR)' : ''}` : 'Checking render capability…'}
              </span>
              <NeighbourhoodBackdropBadge />
            </p>
          </div>
          <AttitudeCompass />
        </header>

        <div className="mcc-panel od-imaging-toolbar" role="group" aria-label="Viewport controls">
          <div className="od-imaging-toolbar-row">
            <div className="od-imaging-toolbar-row" role="group" aria-label="Camera presets">
              <span className="text-[13px] text-mcc-dim">Camera</span>
              <div className="flex flex-wrap gap-1">
                {CAMERA_CONTROLS.map(({ id, label, description }) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => { setCameraPreset(id); if (shadingMode === 'wireframe') setShadingMode('standard'); }}
                    aria-pressed={activePreset === id && shadingMode !== 'wireframe'}
                    aria-label={description}
                    className="od-control od-imaging-control"
                    title={description}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="od-imaging-toolbar-row" role="group" aria-label="Reference frame and speed controls">
              <button
                type="button"
                onClick={() => { setCinematicActive(false); setFrameMode(frameMode === 'lvlh' ? 'eci' : 'lvlh'); }}
                aria-pressed={frameMode === 'eci'}
                aria-label={frameMode === 'lvlh' ? 'Frame LVLH active. Switch to ECI orbital view' : 'Frame ECI active. Switch back to LVLH attitude frame'}
                className="od-control od-imaging-control"
                title={frameMode === 'lvlh' ? 'LVLH: spacecraft-fixed view. Switch to ECI.' : 'ECI: Earth-centered inertial view. Switch to LVLH.'}
              >
                <Orbit className="size-3.5" aria-hidden="true" />
                {frameMode === 'lvlh' ? 'LVLH' : 'ECI'}
              </button>
              <label className="flex items-center gap-1.5 text-[13px] text-mcc-dim">
                Speed
                <select
                  value={timeCompression}
                  onChange={(e) => setTimeCompression(Number(e.target.value))}
                  className="od-control od-imaging-control"
                  title="Orbit simulation speed (compression factor)"
                  aria-label="Orbit simulation speed"
                >
                  {ORBIT_TIME_COMPRESSION_OPTIONS.map((opt, i) => (
                    <option key={opt} value={opt}>{ORBIT_TIME_COMPRESSION_LABELS[i]}</option>
                  ))}
                </select>
              </label>
              {frameMode === 'eci' && (
                <button
                  type="button"
                  onClick={() => setFollowSatellite(!followSatellite)}
                  aria-pressed={followSatellite}
                  className="od-control od-imaging-control"
                  title="Follow the satellite with the camera target (ECI only)"
                >
                  Follow
                </button>
              )}
              <label className="flex items-center gap-1.5 text-[13px] text-mcc-dim">
                <Gauge className="size-3.5" aria-hidden="true" /> Quality
                <select
                  value={quality?.label ?? ''}
                  onChange={(e) => {
                    const opt = QUALITY_TIER_OPTIONS.find((o) => o.label === e.target.value);
                    if (opt) handleQualityChange(opt.tier);
                  }}
                  disabled={quality === null}
                  className="od-control od-imaging-control"
                  title="Render quality: pixel-ratio cap and the IBL, cloud, starfield and night-lights detail gates. Saved for your next visit."
                  aria-label="Render quality tier"
                >
                  {quality === null && <option value="" disabled>Checking…</option>}
                  {QUALITY_TIER_OPTIONS.map((opt) => (
                    <option key={opt.label} value={opt.label}>{qualityLabels[opt.label]}</option>
                  ))}
                </select>
              </label>
            </div>
          </div>

          <div className="od-imaging-toolbar-row">
            <div className="od-imaging-toolbar-row" role="group" aria-label="Overlay and shading controls">
              <span className="text-[13px] text-mcc-dim">Display</span>
              <div className="flex flex-wrap gap-1">
                <button type="button" onClick={() => setShowVectors(!showVectors)} aria-label="Toggle orbital guidance vectors" aria-pressed={showVectors} className="od-control od-imaging-control" title="Sun, nadir and velocity vectors">
                  <Navigation className="size-3.5" aria-hidden="true" /> Vectors
                </button>
                <button type="button" onClick={() => setShowHotspots(!showHotspots)} aria-label="Toggle telemetry hotspot pins" aria-pressed={showHotspots} className="od-control od-imaging-control" title="Show or hide component readings">
                  <Activity className="size-3.5" aria-hidden="true" /> Pins
                </button>
                <button type="button" onClick={() => setShadingMode(shadingMode === 'thermal' ? 'standard' : 'thermal')} aria-label="Toggle thermal infrared shading" aria-pressed={shadingMode === 'thermal'} className="od-control od-imaging-control" title="Thermal infrared shading">
                  <Thermometer className="size-3.5" aria-hidden="true" /> Thermal
                </button>
                <button type="button" onClick={() => setShadingMode(shadingMode === 'wireframe' ? 'standard' : 'wireframe')} aria-label="Toggle CAD wireframe shading" aria-pressed={shadingMode === 'wireframe'} className="od-control od-imaging-control" title="Structural CAD wireframe shading">
                  <Layers className="size-3.5" aria-hidden="true" /> Wireframe
                </button>
              </div>
            </div>
            <button
              type="button"
              onClick={() => (cinematicActive ? setCinematicActive(false) : startCinematic())}
              aria-label="Toggle orbital cinematography"
              aria-pressed={cinematicActive}
              className="od-control od-imaging-control"
              title="20-second guided camera path"
            >
              {cinematicActive ? <Square className="size-3.5" aria-hidden="true" /> : <Play className="size-3.5" aria-hidden="true" />}
              {cinematicActive ? 'Stop flyover' : 'Flyover'}
            </button>
            <details className="od-imaging-tools">
              <summary className="od-control od-imaging-control od-imaging-summary cursor-pointer">Camera keys &amp; XR</summary>
              <div className="mcc-panel od-imaging-popover p-3 text-[13px] text-mcc-text">
                <p className="mb-2 font-semibold">Camera keys</p>
                <ul className="space-y-1 text-mcc-dim">
                  {VIEWER_SHORTCUTS.map((s) => (
                    <li key={s.keys} className="flex items-baseline gap-2">
                      <kbd className="min-w-6 rounded bg-mcc-panel2 px-1 py-0.5 text-center font-mono text-xs text-mcc-text">{s.keys}</kbd>
                      <span>{s.label}</span>
                    </li>
                  ))}
                </ul>
                <div className="mt-3 grid gap-2 border-t border-mcc-line pt-3" role="group" aria-label="Immersive viewing">
                  <p className="font-semibold">Immersive viewing</p>
                  <div className="grid grid-cols-[auto_1fr] items-center gap-2">
                    {/* AR is a thermal DOM overlay, not the immersive R3F canvas. */}
                    <button
                      type="button"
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
                      className="od-control od-imaging-control"
                      title={
                        xrSupported === false
                          ? 'Immersive AR is unavailable in this browser'
                          : xrSupported === null
                          ? 'Checking WebXR support…'
                          : xrActive ? 'Exit the AR telemetry overlay' : 'Open the AR telemetry overlay'
                      }
                      aria-label={xrActive ? 'Exit WebXR' : 'Enter WebXR'}
                    >
                      <Eye className="size-3.5" aria-hidden="true" /> {xrActive ? 'Exit AR' : 'AR overlay'}
                    </button>
                    <span className="text-mcc-dim">{xrCapabilityText(xrSupported, xrActive)}</span>
                    <button
                      type="button"
                      onClick={handleEnterVr}
                      disabled={xrVrSupported !== true || quality?.tier !== 2}
                      className="od-control od-imaging-control"
                      title={xrVrActive ? 'Exit the immersive 3D view' : quality?.tier !== 2 ? 'VR requires the Full render-quality tier' : 'View this 3D twin in immersive VR'}
                      aria-label={xrVrActive ? 'Exit immersive VR' : 'Enter immersive VR'}
                    >
                      <Glasses className="size-3.5" aria-hidden="true" /> {xrVrActive ? 'Exit VR' : 'VR view'}
                    </button>
                    <span className="text-mcc-dim">{xrCapabilityText(xrVrSupported, xrVrActive, quality?.tier !== 2)}</span>
                  </div>
                </div>
              </div>
            </details>
          </div>
        </div>

        <div className="od-imaging-plate">
          <div className="od-imaging-canvas">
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
          </div>
        </div>

        <footer className="grid min-w-0 gap-2 border-t border-mcc-line px-4 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 text-[13px]" role="status">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-mcc-dim">
              <span>Shading: <strong className="font-semibold text-mcc-text">{shadingLabels[shadingMode]}</strong></span>
              {orbitStatic.inEclipse && (
                <span className="inline-flex items-center gap-1.5 font-semibold text-mcc-caution">
                  <Sun className="size-3.5" aria-hidden="true" /> Eclipse (umbra)
                </span>
              )}
            </div>
            <BusIntegrityBadge />
          </div>
          {showVectors && (
            <ul className="flex flex-wrap gap-x-3 gap-y-1 text-[13px] text-mcc-dim" aria-label="Guidance vector legend">
              {VECTOR_LEGEND.map(([label, color]) => (
                <li key={label} className="inline-flex items-center gap-1.5">
                  <span className="h-0.5 w-3" style={{ backgroundColor: `#${color.toString(16).padStart(6, '0')}` }} aria-hidden="true" />
                  {label}
                </li>
              ))}
            </ul>
          )}
          {showHotspots && <HotspotPins onSelectComponent={onSelectComponent} />}
          <RwStatusBar onSelectComponent={onSelectComponent} />
          {isPerfOverlayEnabled() && (
            <FrameBudgetChip qualityLabel={quality?.label ?? 'probing'} tier={quality?.tier ?? -1} />
          )}
        </footer>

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