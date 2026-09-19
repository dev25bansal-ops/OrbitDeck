import React, { useRef, useState, useCallback, useEffect } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import { SatelliteState } from '../../types/satellite';
import {
  Eye, Zap, AlertTriangle, Layers, RotateCcw, Crosshair, Sun,
  Thermometer, Navigation, Compass, Activity, Orbit, Box
} from 'lucide-react';
import { webxrManager } from '../../utils/webxrManager';
import { ErrorBoundary } from '../ErrorBoundary';
import { useTwinStateRef, useTwinOrbitStatic, useTwinRw2Telemetry, useTwinViewerPins, useTwinHealth, useTwinReactionWheels, useTwinAttitude } from '../../state/twinStoreHooks';
import { GpuContext, QualityContext, GpuProbe, GpuCaps } from './ViewerContext';
import { resolveQualityTier, ResolvedQuality } from './qualityTiers';
import { FrameBudgetProbe, FrameBudgetChip, FrameBudgetStats } from './FrameBudgetOverlay';
import { OrbitalMotionRig, FrameMode } from './OrbitalMotionRig';
import RealisticSpaceEnvironment from './RealisticSpaceEnvironment';
import { ViewShading } from './SatelliteModel';
import SatelliteModelGltfOrProcedural from './SatelliteModelGLTF';
import {
  ORBIT_TIME_COMPRESSION_DEFAULT,
  ORBIT_TIME_COMPRESSION_OPTIONS,
  ORBIT_TIME_COMPRESSION_LABELS,
  FOLLOW_MIN_DISTANCE,
  FOLLOW_TARGET_LERP_K,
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
  useFrame((_, delta) => {
    const controls = controlsRef.current;
    if (!enabled || !controls || !satellitePosRef.current) return;
    const sat = satellitePosRef.current;
    if (controls.object.position.distanceTo(sat) < FOLLOW_MIN_DISTANCE) return;
    const k = 1 - Math.exp(-FOLLOW_TARGET_LERP_K * delta);
    controls.target.lerp(sat, k);
    controls.update();
  });
  return null;
}

interface Props {
  /** Ignored since ENH-01 — the viewer subscribes to twinStore directly
   *  (orbit-static slice + state ref). Kept optional so WorkspaceGrid's call
   *  site needs no coordinated change. */
  state?: SatelliteState;
  onSelectComponent: (id: string) => void;
}

type CameraPreset = 'default' | 'nadir' | 'solar' | 'adcs';

// ── ENH-01: self-subscribing HUD leaves + memoized canvas stage ──────────
// These leaves subscribe to twinStore slices THEMSELVES, so per-tick updates
// re-render a handful of tiny DOM nodes instead of the whole viewer (and the
// expensive canvas subtree never re-renders on tick at all).

/** Attitude R/P/Y compass: re-renders only when a displayed digit changes. */
const AttitudeCompass: React.FC = React.memo(function AttitudeCompass() {
  const a = useTwinAttitude();
  return (
    <div className="flex items-center space-x-2 bg-slate-900/85 backdrop-blur-md px-3 py-1.5 rounded-full border border-slate-700 text-[11px] font-mono text-slate-200 shadow-md pointer-events-auto flex-shrink-0">
      <div className="flex items-center space-x-1">
        <span className="text-slate-400">R:</span>
        <strong className="text-sky-400">{a.rollDeg.toFixed(2)}°</strong>
      </div>
      <span className="text-slate-600">•</span>
      <div className="flex items-center space-x-1">
        <span className="text-slate-400">P:</span>
        <strong className="text-sky-400">{a.pitchDeg.toFixed(2)}°</strong>
      </div>
      <span className="text-slate-600">•</span>
      <div className="flex items-center space-x-1">
        <span className="text-slate-400">Y:</span>
        <strong className="text-sky-400">{a.yawDeg.toFixed(2)}°</strong>
      </div>
      <span className="text-slate-600 hidden md:inline">•</span>
      <div className="hidden md:flex items-center space-x-1 text-emerald-400">
        <Crosshair className="w-3 h-3" />
        <span>{a.mode}</span>
      </div>
    </div>
  );
});

/** Interactive 3D telemetry hotspot pins (RW-2/RW-1/BAT). */
const HotspotPins: React.FC<{ onSelectComponent: (id: string) => void }> = React.memo(function HotspotPins({ onSelectComponent }) {
  const rw2 = useTwinRw2Telemetry();
  const pins = useTwinViewerPins();
  return (
    <div className="absolute top-24 left-3 z-10 space-y-1.5 pointer-events-auto">
      <button
        onClick={() => onSelectComponent('RW-2')}
        className={`px-2.5 py-1 rounded-lg text-[10px] font-mono font-bold border backdrop-blur-md shadow flex items-center space-x-1.5 transition ${
          rw2.status === 'critical' ? 'bg-rose-600 text-white border-rose-400 animate-pulse' :
          rw2.status === 'warning' ? 'bg-amber-500 text-white border-amber-300' :
          'bg-slate-900/80 text-sky-300 border-slate-700 hover:bg-slate-800'
        }`}
      >
        <Zap className="w-3 h-3" />
        <span>RW-2: {rw2.currentDrawAmps.toFixed(2)}A / {rw2.temperatureC.toFixed(1)}°C</span>
      </button>
      <button
        onClick={() => onSelectComponent('RW-1')}
        className="px-2.5 py-1 rounded-lg text-[10px] font-mono font-bold border backdrop-blur-md shadow bg-slate-900/80 text-sky-300 border-slate-700 hover:bg-slate-800 flex items-center space-x-1.5 transition"
      >
        <Zap className="w-3 h-3 text-emerald-400" />
        <span>RW-1: {pins.rw1Rpm.toFixed(0)} RPM</span>
      </button>
      <button
        onClick={() => onSelectComponent('BatteryModule')}
        className={`px-2.5 py-1 rounded-lg text-[10px] font-mono font-bold border backdrop-blur-md shadow flex items-center space-x-1.5 transition ${
          pins.batTempC > 45 ? 'bg-rose-600 text-white border-rose-400 animate-pulse' :
          'bg-slate-900/80 text-sky-300 border-slate-700 hover:bg-slate-800'
        }`}
      >
        <span className="w-2 h-2 rounded-full bg-emerald-400" />
        <span>BAT: {pins.batTempC.toFixed(1)}°C ({pins.socPct.toFixed(0)}%)</span>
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
          className={`px-2.5 py-1.5 rounded-lg text-[11px] font-mono font-bold border backdrop-blur-md shadow transition flex items-center space-x-1.5 ${
            rw.status === 'critical'
              ? 'bg-rose-50 border-rose-400 text-rose-700 animate-pulse'
              : rw.status === 'warning'
              ? 'bg-amber-50 border-amber-400 text-amber-800'
              : rw.isActive
              ? 'bg-white/95 border-slate-200 text-slate-800 hover:border-sky-500'
              : 'bg-slate-100/80 border-slate-300 text-slate-400'
          }`}
        >
          <Zap className="w-3 h-3" />
          <span>RW-{rw.id}: {rw.isActive ? `${Math.round(rw.speedRpm)} RPM` : 'STANDBY'}</span>
        </button>
      ))}
    </div>
  );
});

/** Bottom-right bus integrity + alarm count badge. */
const BusIntegrityBadge: React.FC = React.memo(function BusIntegrityBadge() {
  const h = useTwinHealth();
  return (
    <div className="px-3 py-1.5 bg-white/95 backdrop-blur-md rounded-lg border border-slate-200 text-xs font-mono flex items-center space-x-2 shadow-md">
      <span className="text-slate-500 font-semibold">BUS INTEGRITY:</span>
      <span className={`font-black ${
        h.globalHealth > 80 ? 'text-emerald-600' : h.globalHealth > 50 ? 'text-amber-600' : 'text-rose-600'
      }`}>
        {h.globalHealth.toFixed(1)}%
      </span>
      {h.activeAlarmsCount > 0 && (
        <span className="flex items-center space-x-1 text-rose-600 font-bold ml-1 animate-pulse">
          <AlertTriangle className="w-3.5 h-3.5" />
          <span>{h.activeAlarmsCount} ALARMS</span>
        </span>
      )}
    </div>
  );
});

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
  /** ENH-02: frame-budget probe stream (2 Hz). */
  onFrameStats: (s: FrameBudgetStats) => void;
  onProbe: (caps: GpuCaps) => void;
  /** LIVE store ref — canvas children read `.current` inside useFrame, so
   *  10 Hz telemetry never triggers a React render in this subtree. */
  stateRef: React.MutableRefObject<SatelliteState>;
  onSelectComponent: (id: string) => void;
  controlsRef: React.MutableRefObject<any>;
  satelliteWorldPosRef: React.MutableRefObject<THREE.Vector3 | null>;
}> = React.memo(function CanvasStage({
  orbitStatic, frameMode, timeCompression, followSatellite, shadingMode, showVectors, gpu, quality, onFrameStats, onProbe, stateRef, onSelectComponent, controlsRef, satelliteWorldPosRef,
}) {
  return (
    <div className="w-full h-full cursor-grab active:cursor-grabbing">
      <Canvas
        camera={{ position: [3.8, 2.4, 4.2], fov: 48 }}
        gl={{ antialias: true, powerPreference: 'high-performance' }}
        dpr={quality?.dpr ?? [1, 2]}
      >
        <GpuProbe onProbe={onProbe} />
        <FrameBudgetProbe onStats={onFrameStats} />

        <GpuContext.Provider value={gpu}>
        {/* A16-M1: publish the resolved quality tier so the mesh/environment
            consumers can gate IBL + normal maps on the TIER, not just the
            raw probe (tier 1 "reduced" disables IBL on real hardware). */}
        <QualityContext.Provider value={quality}>
          <RealisticSpaceEnvironment
            inEclipse={orbitStatic.inEclipse}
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
          </OrbitalMotionRig>

          <FollowCamRig
            enabled={frameMode === 'eci' && followSatellite}
            satellitePosRef={satelliteWorldPosRef}
            controlsRef={controlsRef}
          />
        </QualityContext.Provider>
        </GpuContext.Provider>

        <OrbitControls
          ref={controlsRef}
          enableDamping
          dampingFactor={0.05}
          minDistance={2.0}
          maxDistance={frameMode === 'eci' ? 130 : 14.0}
          maxPolarAngle={Math.PI - 0.1}
        />
      </Canvas>
    </div>
  );
});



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
  const [frameStats, setFrameStats] = useState<FrameBudgetStats | null>(null);
  const [activePreset, setActivePreset] = useState<CameraPreset | null>(null);
  const controlsRef = useRef<any>(null);
  // W101: orbital time compression + ECI follow-cam state.
  const [timeCompression, setTimeCompression] = useState<number>(ORBIT_TIME_COMPRESSION_DEFAULT);
  const [followSatellite, setFollowSatellite] = useState(false);
  const satelliteWorldPosRef = useRef<THREE.Vector3 | null>(null);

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

  // Stable callback so <GpuProbe/> doesn't re-run its layout effect every render.
  const handleProbe = useCallback((caps: GpuCaps) => {
    setGpu(caps);
    setQuality(resolveQualityTier(caps));
  }, []);

  // Publish the resolved tier for the perf gate + console introspection.
  useEffect(() => {
    if (quality) {
      window.__orbitdeckPerfQuality = { tier: quality.tier, label: quality.label, source: quality.source };
    }
  }, [quality]);

  // W101: returning to LVLH snaps the satellite to the origin — reset the orbit
  // target so the camera doesn't keep staring at the last ECI position.
  useEffect(() => {
    if (frameMode === 'lvlh' && controlsRef.current) {
      controlsRef.current.target.set(0, 0, 0);
      controlsRef.current.update();
    }
  }, [frameMode]);

  const setCameraPreset = (preset: CameraPreset) => {
    if (!controlsRef.current) return;
    const cam = controlsRef.current.object;
    if (preset === 'default') {
      cam.position.set(3.8, 2.4, 4.2);
    } else if (preset === 'nadir') {
      cam.position.set(0.8, 4.2, 3.2);
    } else if (preset === 'solar') {
      cam.position.set(-4.2, 1.8, 0);
    } else if (preset === 'adcs') {
      cam.position.set(2.4, 0.4, 1.5);
    }
    controlsRef.current.target.set(0, 0, 0);
    controlsRef.current.update();
    setActivePreset(preset);
  };

  const busModel = {
    name: orbitStatic.modelName,
    category: orbitStatic.modelCategory,
  };

  return (
    <ErrorBoundary fallback={
      <div className="relative w-full h-full bg-slate-900 flex items-center justify-center text-slate-200 font-mono text-xs border border-slate-300 rounded-xl">
        <div className="text-center p-4">
          <div className="text-amber-300 font-bold mb-1">3D Digital Twin Unavailable</div>
          <div className="text-slate-400">WebGL context lost or shader compile failed. Telemetry + 2D views are still active.</div>
        </div>
      </div>
    }>
      <div className="relative w-full h-full bg-slate-950 overflow-hidden border border-slate-300 rounded-xl shadow-lg flex flex-col select-none">
        {/* Top Viewport Header Bar (Title on Left, Attitude Compass on Right) */}
        <div className="absolute top-3 left-3 right-3 z-10 flex items-center justify-between pointer-events-none gap-2">
          {/* Spacecraft Metadata Badge */}
          <div className="flex items-center space-x-2 bg-white/95 backdrop-blur-md px-3 py-1.5 rounded-lg border border-slate-200 shadow-md text-xs font-mono text-slate-700 pointer-events-auto min-w-0">
            <div className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse flex-shrink-0" />
            <span className="font-extrabold text-slate-900 truncate max-w-[130px] sm:max-w-[200px]">{busModel.name.toUpperCase()}</span>
            <span className="text-slate-300">|</span>
            <span className="text-sky-700 font-bold flex-shrink-0">{busModel.category}</span>
          </div>

          {/* Attitude Vector Compass HUD (Top Right) — self-subscribing leaf */}
          <AttitudeCompass />
        </div>

        {/* Viewport Navigation Bar (Row 2: Camera Presets on Left, Frame & Speed on Right) */}
        <div className="absolute top-12 left-3 right-3 z-10 flex items-center justify-between pointer-events-none gap-2">
          {/* Camera Presets Segmented Group */}
          <div className="flex items-center bg-white/95 backdrop-blur-md rounded-lg border border-slate-200 shadow text-xs pointer-events-auto">
            <button
              onClick={() => { setCameraPreset('default'); if (shadingMode === 'wireframe') setShadingMode('standard'); }}
              className={`px-2 py-1 rounded-l-lg flex items-center space-x-1 transition ${
                activePreset === 'default' && shadingMode !== 'wireframe'
                  ? 'bg-sky-600 text-white font-bold'
                  : 'text-slate-700 hover:text-sky-600'
              }`}
              title="Camera: Free Orbit Preset"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Free</span>
            </button>
            <button
              onClick={() => { setCameraPreset('nadir'); if (shadingMode === 'wireframe') setShadingMode('standard'); }}
              className={`px-2 py-1 flex items-center space-x-1 border-l border-slate-200 transition ${
                activePreset === 'nadir' && shadingMode !== 'wireframe'
                  ? 'bg-sky-600 text-white font-bold'
                  : 'text-slate-700 hover:text-sky-600'
              }`}
              title="Camera: Nadir Earth-Facing Payload"
            >
              <Crosshair className="w-3.5 h-3.5" />
              <span>Nadir</span>
            </button>
            <button
              onClick={() => { setCameraPreset('solar'); if (shadingMode === 'wireframe') setShadingMode('standard'); }}
              className={`px-2 py-1 flex items-center space-x-1 border-l border-slate-200 transition ${
                activePreset === 'solar' && shadingMode !== 'wireframe'
                  ? 'bg-sky-600 text-white font-bold'
                  : 'text-slate-700 hover:text-sky-600'
              }`}
              title="Camera: Solar Array Wings"
            >
              <Sun className="w-3.5 h-3.5" />
              <span>Solar</span>
            </button>
            <button
              onClick={() => { setCameraPreset('adcs'); if (shadingMode === 'wireframe') setShadingMode('standard'); }}
              className={`px-2 py-1 rounded-r-lg flex items-center space-x-1 border-l border-slate-200 transition ${
                activePreset === 'adcs' && shadingMode !== 'wireframe'
                  ? 'bg-sky-600 text-white font-bold'
                  : 'text-slate-700 hover:text-sky-600'
              }`}
              title="Camera: ADCS Reaction Wheel Bay"
            >
              <Compass className="w-3.5 h-3.5" />
              <span>ADCS</span>
            </button>
          </div>

          {/* Reference-frame & Speed Controls */}
          <div className="flex items-center space-x-1.5 pointer-events-auto">
            <button
              onClick={() => setFrameMode(frameMode === 'lvlh' ? 'eci' : 'lvlh')}
              className={`px-2 py-1 rounded-lg border text-xs shadow transition font-bold flex items-center space-x-1 ${
                frameMode === 'eci'
                  ? 'bg-amber-600 text-white border-amber-600'
                  : 'bg-white/95 text-slate-700 border-slate-200 hover:bg-white'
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
              className="px-1.5 py-1 rounded-lg border text-xs shadow bg-white/95 text-slate-700 border-slate-200 font-medium"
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
                className={`px-2 py-1 rounded-lg border text-xs shadow transition font-bold flex items-center space-x-1 ${
                  followSatellite
                    ? 'bg-emerald-600 text-white border-emerald-600'
                    : 'bg-white/95 text-slate-700 border-slate-200 hover:bg-white'
                }`}
                title="Follow the satellite with the camera target (ECI only)"
              >
                <span>Follow</span>
              </button>
            )}
          </div>
        </div>

        {/* Viewport Display Mode Toggles (Vertical Dock on Right Edge) */}
        <div className="absolute right-3 top-24 z-10 flex flex-col space-y-1.5 bg-white/95 backdrop-blur-md p-1 rounded-xl border border-slate-200 shadow-md pointer-events-auto">
          {/* Guidance Vectors Toggle */}
          <button
            onClick={() => setShowVectors(!showVectors)}
            className={`p-1.5 rounded-lg border text-xs shadow transition ${
              showVectors ? 'bg-sky-600 text-white border-sky-600 font-bold' : 'bg-white/90 text-slate-700 border-slate-200 hover:bg-slate-100'
            }`}
            title="Toggle Orbital Guidance Vectors (Sun / Nadir / Velocity)"
          >
            <Navigation className="w-3.5 h-3.5" />
          </button>

          {/* 3D Telemetry Hotspot Pins Toggle */}
          <button
            onClick={() => setShowHotspots(!showHotspots)}
            className={`p-1.5 rounded-lg border text-xs shadow transition ${
              showHotspots ? 'bg-sky-600 text-white border-sky-600 font-bold' : 'bg-white/90 text-slate-700 border-slate-200 hover:bg-slate-100'
            }`}
            title="Toggle 3D Live Component Telemetry Hotspot Pins"
          >
            <Activity className="w-3.5 h-3.5" />
          </button>

          {/* Thermal FLIR Mode Toggle */}
          <button
            onClick={() => setShadingMode(shadingMode === 'thermal' ? 'standard' : 'thermal')}
            className={`p-1.5 rounded-lg border text-xs shadow transition ${
              shadingMode === 'thermal' ? 'bg-rose-600 text-white border-rose-600 font-bold' : 'bg-white/90 text-slate-700 border-slate-200 hover:bg-slate-100'
            }`}
            title="Toggle Thermal Infrared (FLIR) Heatmap Shading Mode"
          >
            <Thermometer className="w-3.5 h-3.5" />
          </button>

          {/* Wireframe / CAD Mode Toggle */}
          <button
            onClick={() => setShadingMode(shadingMode === 'wireframe' ? 'standard' : 'wireframe')}
            className={`p-1.5 rounded-lg border text-xs shadow transition ${
              shadingMode === 'wireframe' ? 'bg-sky-600 text-white border-sky-600 font-bold' : 'bg-white/90 text-slate-700 border-slate-200 hover:bg-slate-100'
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
                (cmd) => document.dispatchEvent(new CustomEvent('orbitdeck-voice-command', { detail: cmd })),
                setXrActive,
              );
            }}
            disabled={xrSupported === false}
            className={`p-1.5 text-white rounded-lg text-xs font-mono font-bold flex items-center justify-center shadow transition ${
              xrSupported === false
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
        </div>

        {/* 3D Telemetry Overlay Badges (Interactive 2D HUD Tags, Left Side) —
            self-subscribing leaves; the parent no longer re-renders per tick */}
        {showHotspots && <HotspotPins onSelectComponent={onSelectComponent} />}

        {/* Three.js R3F WebGL Canvas — memoized stage; 10 Hz data flows via
            stateRef into the useFrame loops, never through React props. */}
        {/* ENH-02: frame-budget HUD chip (dev builds / ?perf=1 only) — sits
            above the RW pills row so it never overlaps the status bar. */}
        <FrameBudgetChip stats={frameStats} qualityLabel={quality?.label ?? 'probing'} tier={quality?.tier ?? -1} />

        <CanvasStage
          orbitStatic={orbitStatic}
          frameMode={frameMode}
          timeCompression={timeCompression}
          followSatellite={followSatellite}
          shadingMode={shadingMode}
          showVectors={showVectors}
          gpu={gpu}
          quality={quality}
          onFrameStats={setFrameStats}
          onProbe={handleProbe}
          stateRef={stateRef}
          onSelectComponent={onSelectComponent}
          controlsRef={controlsRef}
          satelliteWorldPosRef={satelliteWorldPosRef}
        />

        {/* Bottom Subsystem Status Action Toolbar */}
        <div className="absolute bottom-3 left-3 right-3 z-10 flex flex-wrap items-center justify-between pointer-events-none gap-2">
          {/* Reaction Wheel Live Health Indicators — self-subscribing leaf */}
          <RwStatusBar onSelectComponent={onSelectComponent} />

          {/* Bus Health, Thermal Mode & Eclipse Badges */}
          <div className="flex items-center space-x-2 pointer-events-auto">
            {shadingMode === 'thermal' && (
              <div className="px-2.5 py-1 bg-rose-950/90 text-rose-300 border border-rose-700 rounded-lg text-[11px] font-mono font-bold flex items-center space-x-1 shadow">
                <Thermometer className="w-3.5 h-3.5 text-rose-400" />
                <span>THERMAL IR FLIR</span>
              </div>
            )}
            {orbitStatic.inEclipse && (
              <div className="px-2.5 py-1 bg-slate-900/90 text-amber-400 border border-slate-700 rounded-lg text-[11px] font-mono font-bold flex items-center space-x-1 shadow">
                <Sun className="w-3.5 h-3.5 text-amber-500" />
                <span>ECLIPSE UMBRA</span>
              </div>
            )}
            <BusIntegrityBadge />
          </div>
        </div>
      </div>
    </ErrorBoundary>
  );
};