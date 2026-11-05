/**
 * W59 — the SATELLITE MODEL's PER-FRAME MATHS, extracted from
 * SatelliteModel.tsx / SatelliteModelGLTF.tsx.
 *
 * WHY this split exists: both model components are ~920 and ~635-line React
 * files whose bodies are dominated by a single `useFrame`. jsdom cannot drive
 * `useFrame` (no WebGL, no R3F scheduler), so every hazard in that block sat at
 * ~3 % line coverage with none of it verified. The three-pronged pattern already
 * established in this folder by `earthFrameMath.ts` is (a) pure math in a
 * three-free `.ts` sibling tested directly and (b) source-contract tests on the
 * `.tsx`. This module is (a).
 *
 * Everything below is THREE-FREE by construction: plain numbers in, plain
 * numbers out (no Vector3, no Quaternion, no Color) — and it imports nothing
 * from this folder either, so no cycle is possible and no module can be dragged
 * into the eager entry chunk the CI preload-set gate inspects.
 *
 * WHY A GUARD IS NEEDED AT ALL — three.js does not recover from NaN.
 * `Vector3.normalize()` of a zero vector returns (0,0,0) (it divides by
 * `length() || 1`), `Quaternion.setFromEuler(NaN, …)` returns an all-NaN
 * quaternion, and one NaN component in a rotation writes an all-NaN
 * `matrixWorld` that poisons the ENTIRE subtree — the satellite, its guidance
 * arrows and everything else under the attitude group disappears for the rest
 * of the session, with nothing in the console.
 *
 * WHERE THE NaN COMES FROM — the viewer is downstream of files other teams own:
 *   * `src/sim/orbitPropagator.ts` publishes satellite.js's `positionGd.height`
 *     and `velocityKmS`. W59 added a final `Number.isFinite` gate there (it
 *     returns `null` — which callers already handle — instead of NaN) for the
 *     lat/lon/altitude/velocity quartet; the exposure remains for whatever a
 *     future writer routes around that gate, so the 3D guard is kept.
 *   * `src/sim/physicsEngine.ts` folds `att.ratesDegS[i]` into
 *     `rollDeg/pitchDeg/yawDeg` through `wrap180`, and
 *     `((NaN % 360) + 540) % 360 - 180` is NaN — so ONE non-finite rate
 *     poisons all three attitude angles permanently.
 * So the guard belongs at the 3D boundary: it is the last point where a finite
 * number is available.
 */

/* ------------------------------------------------------------------ *
 * Finite-number guards
 * ------------------------------------------------------------------ */

/**
 * W59: the folder's single definition of "usable number". Exported (rather than
 * inlined at each call site) so every guard below, and every test, agree on
 * one predicate — including that `null`/`undefined` are NOT numbers, which is
 * what makes the `?? fallback` sites in the models meaningful.
 */
export function isFiniteNumber(x: unknown): x is number {
  return typeof x === 'number' && Number.isFinite(x);
}

/** Shared clamp — `Math.max(0, Math.min(1, x))`. NaN collapses to 0 (three's
 *  own `MathUtils.clamp` returns NaN for NaN, which is the hazard). */
export function clamp01(x: number): number {
  if (!isFiniteNumber(x)) return 0;
  return Math.max(0, Math.min(1, x));
}

/* ------------------------------------------------------------------ *
 * Attitude kinematics — the model's OWN Euler convention
 * ------------------------------------------------------------------ */

/**
 * W59: the attitude group rotation, in RADIANS, in the order both model paths
 * write it: `rotation.x = pitch`, `rotation.y = yaw`, `rotation.z = roll`
 * (three's default 'XYZ' Euler order).
 *
 * This is the SAME convention `guidanceVectorMath.sunArrowWorldToLocal`
 * inverts — `GuidanceVectorsSun.test.ts` pins that the guidance arrow is the
 * exact inverse of precisely this rotation, which is what makes the two model
 * paths agreeing on this one function a genuine invariant rather than a
 * coincidence. Any non-finite angle collapses to 0 (a level attitude), which
 * is the safe fallback: one bad telemetry field loses the attitude read, and
 * the operator still sees a satellite.
 *
 * Returns a fresh tuple rather than writing through an out-param on purpose:
 * a tuple cannot alias, so there is no shared mutable instance for the two
 * model components (or any other consumer) to fight over — the module-scope
 * scratch-vector hazard `earthFrameMath` calls out explicitly.
 */
export function safeAttitudeRad(
  rollDeg: number,
  pitchDeg: number,
  yawDeg: number,
): [pitchRad: number, yawRad: number, rollRad: number] {
  const toRad = (deg: number) => (isFiniteNumber(deg) ? deg : 0) * (Math.PI / 180);
  return [toRad(pitchDeg), toRad(yawDeg), toRad(rollDeg)];
}

/* ------------------------------------------------------------------ *
 * Reaction-wheel visual rotation
 * ------------------------------------------------------------------ */

/**
 * W59: per-frame wheel spin in radians, integrated from RPM.
 *
 * `wheelSpinRadDelta` is the EXACT expression both model paths wrote inline
 * four times each — `(rpm / 60) * 2π * delta * RW_ROTATION_FACTOR` —
 * extracted so the arithmetic is testable and so a non-finite RPM degrades to
 * "this wheel does not turn" instead of writing NaN into `rotation.y`.
 */
export function wheelSpinRadDelta(
  speedRpm: number | undefined,
  deltaSeconds: number,
  rotationFactor: number,
): number {
  if (!isFiniteNumber(speedRpm) || !isFiniteNumber(deltaSeconds) || !isFiniteNumber(rotationFactor)) {
    return 0;
  }
  return (speedRpm / 60) * 2 * Math.PI * deltaSeconds * rotationFactor;
}

/**
 * W59: wrap an accumulated angle in radians into [-π, π].
 *
 * Both models `+=` the per-frame delta into `mesh.rotation.y` forever. That
 * value grows without bound — after an hour at 60 Hz and a 3000 rpm wheel it
 * is ~1.1e8, past the magnitude where a float32 matrix multiply keeps the low
 * bits of the phase it started at, so the rotor visibly quantises into discrete
 * steps. Wrapping is a NO-OP for the rendered result (a rotation about Y is
 * periodic in 2π, and the wrap point is exactly representable) but keeps the
 * stored accumulator small and exactly reproducible across a replay.
 *
 * A poisoned (NaN) accumulator collapses to 0, which leaves that rotor level.
 */
export function wrapAngle(rad: number): number {
  if (!isFiniteNumber(rad)) return 0;
  const twoPi = Math.PI * 2;
  // The `+ 3π/2` before the modulo is what makes the result non-negative for a
  // negative input (JS `%` keeps the sign of the dividend).
  return ((((rad + Math.PI) % twoPi) + twoPi) % twoPi) - Math.PI;
}

/* ------------------------------------------------------------------ *
 * Rotor colour / emissive ramps (P-01)
 * ------------------------------------------------------------------ */

/**
 * W59: 0..1 position along the RPM COLOUR ramp (`updateRotorColor`'s `t`).
 *
 * A zero-width ramp (`high === low`, i.e. two tuning constants colliding) would
 * divide by zero and yield Infinity/NaN; the degenerate case returns 0 (the
 * cool end of the ramp) instead of relying on the constants never colliding.
 */
export function rotorColorRampT(
  speedRpm: number | undefined,
  lowRpm: number,
  highRpm: number,
): number {
  if (!isFiniteNumber(speedRpm) || !isFiniteNumber(lowRpm) || !isFiniteNumber(highRpm)) return 0;
  if (highRpm === lowRpm) return 0;
  return clamp01((speedRpm - lowRpm) / (highRpm - lowRpm));
}

/**
 * W59: 0..1 position along the RPM EMISSIVE ramp (`updateRotorEmissive`'s `t`).
 * Deliberately a DIFFERENT function from `rotorColorRampT` because the two
 * ramps end at different constants (`RW_RAMP_HIGH_RPM` = 1500 for colour,
 * `RW_RAMP_PEAK_RPM` = 3000 for emissive) — collapsing them would silently
 * halve the emissive ramp's span.
 */
export function rotorEmissiveRampT(
  speedRpm: number | undefined,
  lowRpm: number,
  peakRpm: number,
): number {
  if (!isFiniteNumber(speedRpm) || !isFiniteNumber(lowRpm) || !isFiniteNumber(peakRpm)) return 0;
  if (peakRpm === lowRpm) return 0;
  return clamp01((speedRpm - lowRpm) / (peakRpm - lowRpm));
}

/* ------------------------------------------------------------------ *
 * Solar array sun-tracking (Report 1)
 * ------------------------------------------------------------------ */

/**
 * W59: the sun-tracking yaw for BOTH wings, radians (`rotation.y`).
 *
 * The two wing groups are rigidly yoked, so there is ONE drive angle derived
 * from the single `solarArrays[0]` sun-angle reading — both model paths use
 * `sa0` for both groups, and this function keeps that single-source property
 * explicit rather than implied by two identical assignments.
 *
 * `null` means "no usable sun-angle telemetry": the caller leaves the wing
 * where it is rather than snapping it to a fabricated hinge angle.
 */
export function solarArrayYawRad(sunAngleDeg: number | undefined): number | null {
  if (!isFiniteNumber(sunAngleDeg)) return null;
  return Math.PI - (sunAngleDeg * Math.PI) / 180;
}

/* ------------------------------------------------------------------ *
 * Panel emissive ramp (Report 2 / T3D-1)
 * ------------------------------------------------------------------ */

export interface PanelEmissiveVisual {
  /** Multiplier to write into `material.emissiveIntensity`. */
  intensity: number;
  /** Whether the emissive hex should be the solar-panel colour (vs black). */
  emissiveHexIsPanel: boolean;
}

/**
 * W59: the PROCEDURAL model's panel emissive, from wing watts and the X-ray
 * boost multiplier. `null` means "no telemetry for this wing" — the caller
 * leaves the material alone, which is exactly what the pre-existing
 * `powerWatts === undefined` guard did.
 *
 * THE DELIBERATE ASYMMETRY WITH `computeWingPower` (satelliteGltfPipeline.ts)
 * IS DOCUMENTED, NOT ACCIDENTALLY UNIFIED: the GLB path kills the wings
 * entirely in the umbra (audit 4.3) and repaints the albedo too, while the
 * procedural path knows nothing about eclipse. Changing that is a visible
 * change to the procedural model's look and belongs to whoever owns that
 * decision — see the report's NEEDS OUTSIDE CHANGES note.
 */
export function computePanelEmissive(
  powerWatts: number | undefined,
  lowW: number,
  highW: number,
  baseIntensity: number,
  xrayBoost: number,
): PanelEmissiveVisual | null {
  if (!isFiniteNumber(powerWatts)) return null;
  const t = clamp01((powerWatts - lowW) / (highW - lowW));
  const boost = isFiniteNumber(xrayBoost) ? xrayBoost : 1;
  return { intensity: baseIntensity * t * boost, emissiveHexIsPanel: t > 0 };
}

/* ------------------------------------------------------------------ *
 * Deterministic pulse accumulators (B-02)
 * ------------------------------------------------------------------ */

/**
 * W59: advance a deterministic pulse phase by `delta × freq × radianScale`.
 *
 * Both models replaced `Math.sin(Date.now() * k)` with an accumulated phase so
 * replay is deterministic; this is the single place that advance is written.
 * A non-finite `delta` is treated as 0 rather than folded into the accumulator:
 * R3F hands over a large `delta` after a tab suspend or a context loss, and
 * folding it in would jump the pulse to an arbitrary phase.
 */
export function advancePulsePhase(
  phase: number,
  deltaSeconds: number,
  freqHz: number,
  /** `Math.PI` for the per-second blink constants, `2π` for Hz ones. */
  radianScale: number,
): number {
  if (!isFiniteNumber(phase)) return 0;
  if (!isFiniteNumber(deltaSeconds) || !isFiniteNumber(freqHz) || !isFiniteNumber(radianScale)) {
    return phase;
  }
  return phase + deltaSeconds * freqHz * radianScale;
}

/**
 * W59: `base + sin(phase) × amp`. A poisoned phase yields `base` — the
 * un-modulated steady glow — rather than NaN, which is the safe direction: an
 * all-NaN `emissiveIntensity` makes three skip the draw for that material.
 */
export function pulseIntensity(phase: number, base: number, amp: number): number {
  if (!isFiniteNumber(phase)) return base;
  return base + Math.sin(phase) * amp;
}

/**
 * W59: the carrier-LED blink selector — `sin(phase) > 0 ? peak : base`.
 * Exposed because the DISCONTINUITY is what makes it worth pinning, not the
 * arithmetic: a phase landing exactly on 0 must resolve to the DIM value, and a
 * NaN phase must not silently resolve to the bright one (which would read as a
 * carrier fault that never happened).
 */
export function blinkIntensity(phase: number, peak: number, base: number): number {
  if (!isFiniteNumber(phase)) return base;
  return Math.sin(phase) > 0 ? peak : base;
}

/* ------------------------------------------------------------------ *
 * Thermal node lookup (the `find` calls both models run per frame)
 * ------------------------------------------------------------------ */

/**
 * W84: shared three-object writers for the per-frame status logic both model
 * paths run (attitude write, RW-2 thermal/status branch, wing power). They
 * take plain THREE-shaped parameters (a mutable rotation triple, a material
 * interface, a THREE.Color scratch) so satelliteModelMath stays import-free
 * of three — the callers pass their real THREE objects structurally.
 *
 * DEGREE -> RADIAN, RADIANS-DELTA -> rotation ASSIGNMENT
 */
export interface Rotation {
  x: number;
  y: number;
  z: number;
}

export interface EmissiveMaterial {
  color: { setHex(hex: number): void; copy(c: { r: number; g: number; b: number }): void };
  emissive: { setHex(hex: number): void; copy(c: { r: number; g: number; b: number }): void };
  emissiveIntensity: number;
}

export interface EmissiveScratch {
  r: number;
  g: number;
  b: number;
}

/**
 * Write the safe attitude rotation into `target` (x=pitch, y=yaw, z=roll).
 * Returns the tuple written for chaining.
 */
export function applyAttitude(
  target: Rotation,
  attitude: { rollDeg: number; pitchDeg: number; yawDeg: number },
): [number, number, number] {
  const [pitchRad, yawRad, rollRad] = safeAttitudeRad(
    attitude.rollDeg,
    attitude.pitchDeg,
    attitude.yawDeg,
  );
  target.x = pitchRad;
  target.y = yawRad;
  target.z = rollRad;
  return [pitchRad, yawRad, rollRad];
}

/**
 * RW-2 thermal/status branch shared by both model paths.
 *
 * `thermalScratch` receives the FLIR colour; the caller reuses ONE scratch
 * across all thermal writes in the frame (K4-26). `phase` is advanced via
 * `advancePulsePhase` and returned for the caller to store back into its
 * ref — a bare nextPhase return keeps the helper allocation-free.
 */
export function applyRwThermal(
  mat: EmissiveMaterial | null | undefined,
  wheel: { status: string; temperatureC: number } | null | undefined,
  isThermal: boolean,
  scratch: EmissiveScratch,
  phase: number,
  deltaSeconds: number,
  thermalFallbackC: number,
  color: {
    red: number;
    redDeep: number;
    amber: number;
    amberDeep: number;
    slate: number;
    black: number;
    half: number;
  },
  palette: {
    pulseFreqHz: number;
    pulseBase: number;
    pulseAmp: number;
    radianScale: number;
  },
  thermalInto: (target: EmissiveScratch, tempC: number) => EmissiveScratch,
): { nextPhase: number } {
  let nextPhase = phase;
  if (!mat || !wheel) return { nextPhase };
  if (isThermal) {
    const tempC = isFiniteNumber(wheel.temperatureC) ? wheel.temperatureC : thermalFallbackC;
    const c = thermalInto(scratch, tempC);
    mat.color.copy(c);
    mat.emissive.copy(c);
    mat.emissiveIntensity = color.half;
  } else if (wheel.status === 'critical') {
    mat.color.setHex(color.red);
    mat.emissive.setHex(color.redDeep);
    nextPhase = advancePulsePhase(phase, deltaSeconds, palette.pulseFreqHz, palette.radianScale);
    mat.emissiveIntensity = pulseIntensity(nextPhase, palette.pulseBase, palette.pulseAmp);
  } else if (wheel.status === 'warning') {
    mat.color.setHex(color.amber);
    mat.emissive.setHex(color.amberDeep);
    mat.emissiveIntensity = color.half;
  } else {
    mat.color.setHex(color.slate);
    mat.emissive.setHex(color.black);
    mat.emissiveIntensity = 0;
  }
  return { nextPhase };
}

/**
 * Wing-power writer: `visual` is the plain { intensity, albedoHex,
 * emissiveHex } record `computeWingPower` returns; this writes it onto
 * every material in `mats`. Null/empty mat list is a no-op — the caller
 * keeps the `!mats.length` guard explicit at the call site if it wants a
 * distinct early-out.
 */
export function applyWingPower(
  mats: ReadonlyArray<EmissiveMaterial & { color: { setHex(hex: number): void }; emissive: { setHex(hex: number): void } }>,
  visual: { intensity: number; emissiveHex: number; albedoHex: number } | null | undefined,
): void {
  if (!mats.length || !visual) return;
  for (const m of mats) {
    m.emissiveIntensity = visual.intensity;
    m.emissive.setHex(visual.emissiveHex);
    m.color.setHex(visual.albedoHex);
  }
}

/**
 * W59: the temperature of the first thermal node with the given id, or
 * `fallbackC`.
 *
 * Both model paths ran `s.thermalNodes.find(n => n.id === 'OBC')?.temperatureC
 * ?? THERMAL_FALLBACK_OBC_C` five times per frame in thermal mode. A MISSING
 * node and a `null` reading both take the fallback (the `??` sites already
 * guarantee non-null), but a NON-FINITE reading is different in kind:
 * `getThermalColorInto` does NOT fold NaN — `Math.max(0, Math.min(1, NaN))`
 * is NaN, the segment loop finds no bracketing stop, and control falls to the
 * `setRGB(1, 1, 1)` tail. So a NaN temperature paints the bus WHITE-HOT, the
 * HOTTEST colour on the FLIR ramp — a thermal emergency with no data behind
 * it. So NaN also takes the fallback.
 *
 * `-Infinity` is the documented asymmetry (thermalPalette.ts): it DOES clamp,
 * to BLACK, the coldest colour — the intended cold-end saturation, unlike NaN.
 * The guard still folds it to the fallback, because a node that reports
 * -Infinity has no usable reading either and must not paint the bus as
 * deep-cold fiction.
 */
export function thermalNodeTempC(
  nodes: ReadonlyArray<{ id: string; temperatureC: number }> | null | undefined,
  id: string,
  fallbackC: number,
): number {
  const node = nodes?.find((n) => n.id === id);
  return isFiniteNumber(node?.temperatureC) ? node.temperatureC : fallbackC;
}

/**
 * W59: the SAME lookup but as a presence test — `null` when the node is absent
 * OR its reading is non-finite.
 *
 * This is the form the BUS/RADIATOR/RW-box tinting sites want, because those
 * are OPTIONAL overlays: the old code was
 *     `const batNode = s.thermalNodes.find(n => n.id === 'BAT')`
 *     `if (radiatorMat && batNode) { ... batNode.temperatureC ... }`
 * so the node's mere PRESENCE gated the tint, while a NaN reading that passed
 * the presence test then poisoned the FLIR colour. Returning `null` for both
 * cases collapses the two checks into one and keeps the call sites honest.
 */
export function thermalNodeTempOrNull(
  nodes: ReadonlyArray<{ id: string; temperatureC: number }> | null | undefined,
  id: string,
): number | null {
  const node = nodes?.find((n) => n.id === id);
  return isFiniteNumber(node?.temperatureC) ? node.temperatureC : null;
}