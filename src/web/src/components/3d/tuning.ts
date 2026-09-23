/**
 * OrbitDeck 3D Viewer — tuning constants.
 *
 * Magic numbers extracted from Satellite3DViewerR3F.tsx (Q-02 refactor).
 * Grouped by domain so reviewers can reason about a subsystem without
 * scanning the entire viewer file.
 *
 * Conventions:
 *   * Hex color literals use uppercase (e.g. `0x94A3B8`) and live next to
 *     the domain they belong to.
 *   * All numbers are typed (e.g. `number` for floats) so accidental string
 *     concatenation becomes a compile error.
 *   * Do not export `as const` enums — keep flat `export const` for Vite tree-shaking.
 */

// ---------------------------------------------------------------------------
// ORBITAL / attitude domain
// ---------------------------------------------------------------------------

/** Minimum effective orbital period (60 s) — keeps derived spin rates sane
 *  for very short scenarios (otherwise divide-by-zero in environment spin). */
export const ORBITAL_PERIOD_FLOOR_S = 60;

// ---------------------------------------------------------------------------
// W101 — Simulation speed (orbit time compression)
// ---------------------------------------------------------------------------
// A real 95-minute LEO orbit swept at wall-clock speed is imperceptibly slow
// (theta advances 0.0011 rad/s). `timeCompression` multiplies the elapsed
// clock time fed to the orbital phase so the motion becomes visible while
// LVLH stays pinned and Earth's relative spin stays coherent.

/** Default compression (60x → a 95 min orbit plays in ~95 s). */
export const ORBIT_TIME_COMPRESSION_DEFAULT = 60;

/** Toolbar choices: real-time → 60x → 300x → 900x. Kept as a plain number
 *  array (not `as const`) per the file's tree-shaking convention. */
export const ORBIT_TIME_COMPRESSION_OPTIONS: number[] = [1, 60, 300, 900];

/** Human labels for the compression options, index-aligned with
 *  ORBIT_TIME_COMPRESSION_OPTIONS (shown in the "Simulation speed" select). */
export const ORBIT_TIME_COMPRESSION_LABELS: string[] = [
  'Real-time',
  '60\u00d7',
  '300\u00d7',
  '900\u00d7',
];

/** W101 ECI follow-cam: minimum camera-to-target distance (scene units) the
 *  follow logic tolerates. The follow mode only ever moves OrbitControls'
 *  target (never the camera); when the user has zoomed closer than this the
 *  target update is skipped so the follow never fights the user's zoom. */
export const FOLLOW_MIN_DISTANCE = 6;

/** W101 ECI follow-cam: per-frame exponential-lerp factor for the target
 *  (frame-rate independent: target += (sat - target) * (1 - exp(-k*dt))). */
export const FOLLOW_TARGET_LERP_K = 4;

/** W101 ECI sub-satellite ground-track dot radius (scene units). The Earth
 *  globe itself is 36 units, so 0.4 reads as a soft dot, not a moon. */
export const SUBSATELLITE_DOT_RADIUS = 0.4;

// ---------------------------------------------------------------------------
// CAMERA PRESETS / orbit-control clamps
// ---------------------------------------------------------------------------

/** Canonical camera positions for the toolbar presets (audit 2.1c: moved
 *  out of the setCameraPreset branches so tuning constants live in one file
 *  and the cinematic rig can reuse the same vectors as keyframes). */
export const CAMERA_PRESET_POSITIONS: Record<
  'default' | 'nadir' | 'solar' | 'adcs',
  [number, number, number]
> = {
  default: [3.8, 2.4, 4.2],
  nadir: [0.8, 4.2, 3.2],
  solar: [-4.2, 1.8, 0],
  adcs: [2.4, 0.4, 1.5],
};

/** W101 ECI full-orbit overview pose (pull-back to watch the satellite orbit). */
export const CAMERA_ECI_OVERVIEW_POSITION: [number, number, number] = [58, 22, 74];

/** OrbitControls maxDistance per frame mode — LVLH keeps the user inside the
 *  satellite diorama, ECI lets them pull back to the whole orbit. */
export const LVLH_MAX_DISTANCE = 14;
export const ECI_MAX_DISTANCE = 130;

/** Audit 2.1a: returning from ECI to LVLH while zoomed beyond LVLH_MAX_DISTANCE
 *  used to snap (OrbitControls clamps on its first update). The clamp is now
 *  animated over this duration (smoothstep-eased distance lerp). */
export const FRAME_CLAMP_LERP_MS = 600;

/** Reference velocity for the guidance velocity arrow (km/s). 7.5 km/s is
 *  nominal LEO prograde velocity; arrow length scales ±50% around this. */
export const VELOCITY_REF_KMS = 7.5;
export const VELOCITY_ARROW_MIN_SCALE = 0.5;
export const VELOCITY_ARROW_MAX_SCALE = 1.5;

/** Earth radius (km) and scene-globe radius (units). Used in the orbital
 *  rig, environment, and HUD. Don't change these without auditing all
 *  scene scaling. */
export const EARTH_RADIUS_KM = 6371;
export const SCENE_EARTH_RADIUS = 36;

/** T3D-2 fix: world-space position of the Earth group. Single source of truth
 *  shared by RealisticSpaceEnvironment (which places the Earth mesh and draws
 *  the ECI orbit ring around it) and OrbitalMotionRig (which offsets the ECI
 *  satellite path by it) so the orbit stays concentric with the drawn ring. */
export const EARTH_GROUP_POSITION: [number, number, number] = [0, -42, -22];

// ---------------------------------------------------------------------------
// THERMAL / fallbacks
// ---------------------------------------------------------------------------

/** Fallback temperatures when a thermal node is missing. OBC ambient +5°C,
 *  Payload cold-side radiator equilibrium. */
export const THERMAL_FALLBACK_OBC_C = 28;
export const THERMAL_FALLBACK_PAYLOAD_C = 18;

// ---------------------------------------------------------------------------
// MATERIAL / emissive intensity domain
// ---------------------------------------------------------------------------

/** "Baseline" emissive half-intensity (0.5). Used as the standard on-state
 *  glow for reaction wheels, optical payload lens, antenna LED, etc.
 *  (A16-L1: unreferenced EMISSIVE_BASE removed.) */
export const EMISSIVE_HALF = 0.5;
export const EMISSIVE_NONE = 0;

/** Reaction wheel rotor color ramp — RPM-based cool blue → warm amber. */
export const RW_RAMP_LOW_RPM = 100;
export const RW_RAMP_HIGH_RPM = 1500;
export const RW_RAMP_PEAK_RPM = 3000;

/** Reaction-wheel rotor visual rotation factor (0..1). The rotor mesh
 *  rotates by (speedRpm / 60) × 2π × delta × RW_ROTATION_FACTOR. */
export const RW_ROTATION_FACTOR = 0.1;

/** RW-2 critical pulse — deterministic, frame-rate-independent. */
export const RW2_PULSE_FREQ_HZ = 3.2;
export const RW2_PULSE_BASE = 0.8;
export const RW2_PULSE_AMP = 0.4;

/** Star Tracker 1 lock-loss pulse. */
export const ST1_PULSE_FREQ = 4;
export const ST1_PULSE_BASE = 0.9;
export const ST1_PULSE_AMP = 0.3;

/** Gimbal RF LED — 1 Hz blink when carrier lock is lost. */
export const LED_BLINK_FREQ_HZ = 1;
export const LED_LOCKED_INTENSITY = 0.6;
export const LED_UNLOCKED_PEAK = 1;
export const LED_UNLOCKED_BASE = 0.15;

// ---------------------------------------------------------------------------
// W102 — Satellite model additions (dish sway, safe-mode tumble)
// ---------------------------------------------------------------------------

/** W102a high-gain dish gimbal sway — slow ±3° sinusoid, deterministic via
 *  accumulated phase (no Date.now/Math.random in frame loops). */
export const DISH_SWAY_FREQ_HZ = 0.14;
export const DISH_SWAY_DEG = 3;
/** Secondary sway axis runs at an irrational-multiple rate so the two-axis
 *  Lissajous figure does not repeat visibly. */
export const DISH_SWAY_FREQ2_RATIO = 1.618;

// A16-L1: the W102d safe-mode TUMBLE_* constants were removed — the tumble
// behaviour they documented never shipped in OrbitalMotionRig and no module
// referenced them (grep-verified). Re-introduce them together with the
// feature, not before it.

/** Solar panel emissive — maps powerWatts in [5 W, 50 W] to [0, 1] glow. */
export const SOLAR_POWER_LOW_W = 5;
export const SOLAR_POWER_HIGH_W = 50;
export const SOLAR_POWER_BASE_INTENSITY = 0.2;

/** Solar panel X-ray flare boost — multiplier applied to emissive when an
 *  X-class flare is reported by NOAA SWPC. */
export const SOLAR_XRAY_BOOST = 1.5;

// A16-L1: XRAY_POLL_INTERVAL_MS removed — the poll cadence lives in the
// telemetry service (the only consumer); nothing in src/ referenced this
// duplicate.

// ---------------------------------------------------------------------------
// COLOR PALETTE — semantic palette for the 3D viewer
// ---------------------------------------------------------------------------
// These mirror Tailwind's color tokens but as `number` (0xRRGGBB) so they
// can be passed straight into `THREE.Color` / `setHex`. Keep in sync with
// the design system if you change one of them.

// Slate ramp (greys used for chassis, frame rails, structural MLI)
// A16-L1: COLOR_SLATE_300 removed — unreferenced (the RW stator housing uses
// COLOR_RW2_HEX_SLATE, which carries the same 0x94a3b8 value).
export const COLOR_SLATE_500 = 0x64748b; // frame rails, rotor de-energized
export const COLOR_SLATE_HOUSING = 0x475569; // RW-4 spare housing, gimbal box

// Sky / water / atmospheric blues
export const COLOR_SKY_BLUE = 0x38bdf8; // rotor idle glow, satellite cyan trim
export const COLOR_OCEAN_BLUE = 0x0ea5e9; // atmosphere mid shell
export const COLOR_DEEP_BLUE = 0x0284c7; // star-tracker lens base, ambient fill
export const COLOR_NAVY_INDIGO = 0x1e3a8a; // solar-panel emissive at peak power
// W50: deep-space background. The canvas was pure WebGL black (alpha:false,
// no clear colour), which clashed with the navy MCC theme around it. This is
// a navy-lifted near-black — darker than --color-mcc-void (#0b1220) so space
// still reads as space, but the same hue family.
export const COLOR_DEEP_SPACE_BG = 0x060d1c; // scene background (space void)
export const COLOR_SUN_VEC_AMBER = 0xfbbf24; // sun-vector arrow
export const COLOR_NADIR_VEC_SKY = 0x38bdf8; // nadir-vector arrow (sky)
export const COLOR_VEL_VEC_GREEN = 0x22c55e; // velocity-vector arrow / LED locked

// Amber / warning (RW-2 fault escalation)
export const COLOR_AMBER_500 = 0xf59e0b; // bus housing, RCS pod, generic warm
export const COLOR_AMBER_900 = 0xd97706; // SAR radar array, RW-2 warning glow
export const COLOR_WARM_AMBER = 0xf59e0b; // rotor ramp peak color

// Red / critical (RW-2 fault escalation)
export const COLOR_RED_CRITICAL = 0xef4444; // star-tracker lens lock-loss, LED unlocked
export const COLOR_RED_DEEP = 0xdc2626; // RW-2 critical pulse emissive
export const COLOR_RW2_HEX_RED = 0xef4444;
export const COLOR_RW2_HEX_AMBER = 0xf59e0b;
export const COLOR_RW2_HEX_SLATE = 0x94a3b8;

// RW housing aliases
export const COLOR_RW2_HOUSING_AMBER = 0xf59e0b;
export const COLOR_RW2_HOUSING_HEX = 0x475569;
export const COLOR_INDIGO_RW2_PULSE_BASE = 0x059669; // RW-4 active spare glow

// Misc hex
export const COLOR_SOLAR_PANEL_EMISSIVE = 0x1e3a8a; // solar panel active glow
export const COLOR_HEX_WHITE = 0xffffff;
export const COLOR_HEX_BLACK = 0x000000;

// Green / status
export const COLOR_GREEN_ACTIVE = 0x10b981; // RW-4 active, star-tracker locked, status good

// Body-frame axes
export const COLOR_X_AXIS_RED = 0xef4444;
export const COLOR_Y_AXIS_GREEN = 0x10b981;
export const COLOR_Z_AXIS_BLUE = 0x3b82f6;

// ---------------------------------------------------------------------------
// WEBXR immersive-VR session (audit 2.2)
// ---------------------------------------------------------------------------

/** Foveation for the immersive-VR session: 1 = maximum (Quest-class GPUs
 *  render the periphery cheaply; the twin sits in the foveal region anyway). */
export const XR_FOVEATION = 1;

/** Framebuffer render scale applied via session.updateRenderScale() once the
 *  immersive-VR session starts. The session owns the framebuffer size — the
 *  canvas dpr must NOT also scale it (applyXrGating pins dpr to [1,1]). */
export const XR_RENDER_SCALE = 0.8;

// ---------------------------------------------------------------------------
// CINEMATIC RIG (audit 3.2) — scripted ~20 s camera dolly
// ---------------------------------------------------------------------------

/** One keyframe of the orbital cinematography dolly. `flare` is the sun
 *  lens-flare intensity (0..1) for the money shot at that moment. */
export interface CinematicKeyframe {
  /** Seconds from rig start. */
  at: number;
  /** Camera position (world units) at this keyframe. */
  position: [number, number, number];
  /** Look-at target (world units) at this keyframe. */
  target: [number, number, number];
  /** getSunLensFlare() intensity at this keyframe (0..1). */
  flare?: number;
}

/** Total duration of the cinematic dolly (last keyframe time). */
export const CINEMATIC_TOTAL_DURATION_S = 20;

/** The dolly: solar-wing close-up -> nadir Earth reveal -> ECI pull-back.
 *  Positions are the same scene units as CAMERA_PRESET_POSITIONS; the final
 *  segment lands exactly on CAMERA_ECI_OVERVIEW_POSITION so the shot dovetails
 *  with the manual ECI overview. The flare ramps in on the pull-back for the
 *  money shot (getSunLensFlare, additive sprite on the live sun ray). */
export const CINEMATIC_KEYFRAMES: readonly CinematicKeyframe[] = [
  { at: 0, position: [-4.6, 1.0, 1.2], target: [-2.0, 0.5, 0.2], flare: 0 },
  { at: 6, position: [4.8, 3.6, 9.5], target: [0, -17, -9], flare: 0 },
  { at: 12, position: [24, 15, 46], target: EARTH_GROUP_POSITION, flare: 0.35 },
  { at: 20, position: CAMERA_ECI_OVERVIEW_POSITION, target: EARTH_GROUP_POSITION, flare: 0.9 },
];

/** The lens-flare sprite sits this far from the camera along the live sun
 *  direction while the money shot plays — on the same screen ray as the real
 *  sun (sceneSunState.dir), so it overlays the sun's disk when the sun is in
 *  frame and stays honest (invisible) when the sun is behind the camera. */
export const CINEMATIC_FLARE_DISTANCE = 55;

/** World scale of the flare sprite (the texture is 1024x1024). */
export const CINEMATIC_FLARE_SCALE = 16;

/** Master opacity multiplier for the flare sprite (keyframe flare 0..1 × this). */
export const CINEMATIC_FLARE_MAX_OPACITY = 0.85;