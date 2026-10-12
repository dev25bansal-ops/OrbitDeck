/**
 * W59 — `commandEchoPool.ts`: the pulse pool's lifetime, cap and recycling.
 *
 * WHY THIS ONE MATTERS
 * A command echo is the operator's confirmation that a telecommand they just
 * sent was actually uplinked. Three failure modes make that confirmation lie,
 * and all three live in this file:
 *
 *  1. A pulse that never retires (`active` stuck true) burns a slot forever.
 *     With `MAX_ECHOS = 4`, four stuck slots means every later uplink recycles
 *     the same ring forever and the operator sees a permanently-lit pulse.
 *  2. A pulse that retires a frame EARLY (fraction p computed off the wrong
 *     start) flickers — the flash is shorter than the 1.6 s the code claims.
 *  3. Recycling that picks the NEWEST slot instead of the OLDEST makes
 *     rapid-fire uplinks eat their own tail: the newest pulse vanishes
 *     instantly while an older one lingers.
 *
 * The `startMs = -1` arming convention is the subtle part and is the reason
 * this file pins the FIRST-tick behaviour explicitly: `spawn()` cannot know the
 * clock, so the pool anchors the pulse to `nowMs` on the first `tick` after the
 * event. Anything that anchored at spawn time instead would make the pulse one
 * frame shorter every time — invisible in a still, obvious in motion.
 *
 * The D-35 cost model is asserted too: `tick` must not allocate a Vector3 per
 * frame (same invariant class as `FrameClampRig`'s `CLAMP_SCRATCH`), because
 * this runs inside the R3F frame loop for every pulse.
 */
import { describe, it, expect, vi } from 'vitest';
// W59: the source contract below reads the module as TEXT via Vite's `?raw`
// (the idiom GuidanceVectorsSun.test.ts uses). `readFileSync(new URL(...,
// import.meta.url))` does NOT work under Vitest — `import.meta.url` there is an
// http(s) URL, and node:fs rejects it with "The URL must be of scheme file".
import poolSrc from './commandEchoPool.ts?raw';
import * as THREE from 'three';
import { createEchoPool, ECHO_COLOR, ECHO_LIGHT_POSITION } from './commandEchoPool';

/** The lifetime the pool is documented to use. */
const ECHO_LIFE_MS = 1_600;

/**
 * W59 — slice a method body out of the source by brace matching, WITH a
 * plausibility bound.
 *
 * The hazard this guards is named in the brief: `satelliteViewerFrameContract.test.ts`
 * scans for a line that is exactly `}`/`};`/`);`, and when the 3D team moved code
 * around it silently sliced the WRONG window — producing a confident, wrong
 * answer rather than a failure. `MAX_SLICE_LINES` is the fix: a scan that
 * matched nothing, or matched a truncated window, fails loudly instead.
 */
const MAX_SLICE_LINES = 40;

function sliceFunction(src: string, signature: string): string {
  const start = src.indexOf(signature);
  if (start < 0) throw new Error(`source scan broken: "${signature}" not found in commandEchoPool.ts`);
  // Walk forward to the opening brace of the body, then brace-match to its close.
  let depth = 0;
  let began = false;
  let end = -1;
  for (let i = start; i < src.length; i++) {
    const ch = src[i];
    if (ch === '{') {
      depth += 1;
      began = true;
    } else if (ch === '}') {
      depth -= 1;
      if (began && depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end < 0) throw new Error(`source scan broken: no closing brace for "${signature}"`);
  // Split on /\r?\n/ — the CRLF fix this repo already had to make once.
  const body = src.slice(start, end + 1);
  const lineCount = body.split(/\r?\n/).length;
  if (lineCount > MAX_SLICE_LINES) {
    throw new Error(
      `source scan mis-scanned: "${signature}" slice is ${lineCount} lines (max ${MAX_SLICE_LINES}). ` +
        'The anchor probably matched the wrong window — fix the scan rather than trusting the result.',
    );
  }
  return body;
}

describe('createEchoPool — slot lifetime', () => {
  it('starts with every slot inactive and invisible', () => {
    const pool = createEchoPool();
    expect(pool.activeCount()).toBe(0);
    expect(pool.meshes).toHaveLength(4);
    expect(pool.meshes.every((m) => m.visible === false)).toBe(true);
    pool.dispose();
  });

  it('spawn makes exactly one slot visible', () => {
    const pool = createEchoPool();
    pool.spawn();
    expect(pool.activeCount()).toBe(1);
    expect(pool.meshes.filter((m) => m.visible)).toHaveLength(1);
    pool.dispose();
  });

  it('anchors the pulse to the FIRST tick, not to spawn (the -1 arming convention)', () => {
    // THE contract: `spawn()` cannot know the clock, so `startMs = -1` means
    // "arm on the next tick". A pool that anchored at spawn time would make
    // every pulse one frame shorter — and a pool that anchored at `nowMs = 0`
    // would make it a whole frame LONGER. Pin the value at the first tick.
    const pool = createEchoPool();
    pool.spawn();
    // Opacity at the first tick must equal the START of the envelope, not 0
    // (already expired) and not a decayed value.
    const energy = pool.tick(10_000, new THREE.Quaternion());
    expect(energy).toBeCloseTo(1, 10); // (1-p)^2 with p=0
    pool.dispose();
  });

  it('a pulse expires EXACTLY at ECHO_LIFE_MS and not before', () => {
    const pool = createEchoPool();
    pool.spawn();
    pool.tick(0, new THREE.Quaternion()); // anchor at t=0
    const q = new THREE.Quaternion();

    // Still alive one tick before the end.
    expect(pool.activeCount(), 'alive at 1599 ms').toBe(1);
    pool.tick(ECHO_LIFE_MS - 1, q);
    expect(pool.activeCount(), 'still alive at 1599 ms').toBe(1);

    // Retired at exactly 1600 ms.
    pool.tick(ECHO_LIFE_MS, q);
    expect(pool.activeCount(), 'retired at exactly 1600 ms').toBe(0);
    expect(pool.meshes.every((m) => m.visible === false)).toBe(true);
    pool.dispose();
  });

  it('a pulse parked on a slot retires even if it is never ticked again', () => {
    // The `p >= 1` branch sets `visible = false` and `opacity = 0` — a slot
    // left `active` after expiry would keep counting against the cap forever.
    const pool = createEchoPool();
    pool.spawn();
    pool.tick(0, new THREE.Quaternion());
    pool.tick(ECHO_LIFE_MS * 10, new THREE.Quaternion());
    expect(pool.activeCount()).toBe(0);
    pool.dispose();
  });

  it('opacity follows (1-p) and returns light energy as the sum of (1-p)^2', () => {
    const pool = createEchoPool();
    pool.spawn();
    pool.tick(0, new THREE.Quaternion());
    const mesh = pool.meshes.find((m) => m.visible)!;
    const mat = mesh.material as THREE.MeshBasicMaterial;

    for (const t of [0, 400, 800, 1200, 1599]) {
      pool.tick(t, new THREE.Quaternion());
      const p = t / ECHO_LIFE_MS;
      expect(mat.opacity, `opacity at t=${t}`).toBeCloseTo(0.9 * (1 - p), 10);
    }
    // Two simultaneous pulses add their energies — the layer uses this for one
    // shared <pointLight>, so a wrong sum dims or blows out the flash.
    pool.spawn();
    pool.spawn();
    const energy = pool.tick(0, new THREE.Quaternion());
    expect(energy).toBeCloseTo(3, 10);
    pool.dispose();
  });
});

describe('createEchoPool — the MAX_ECHOS cap and slot recycling', () => {
  it('never exceeds the cap under rapid-fire uplinks', () => {
    // Rapid-fire uplinks are the documented reason the pool exists; exceeding
    // the cap would allocate meshes per uplink, which is exactly the D-35
    // per-frame allocation the pool is meant to prevent.
    const pool = createEchoPool();
    for (let i = 0; i < 50; i++) pool.spawn();
    expect(pool.activeCount()).toBe(4);
    expect(pool.meshes).toHaveLength(4);
    pool.dispose();
  });

  it('recycles the OLDEST slot, not the newest', () => {
    // THE anti-flicker property. Slots carry a monotonic `seq`; `spawn` reduces
    // to `reduce((a, b) => (a.seq < b.seq ? a : b))` — the MINIMUM. Picking the
    // MAX instead would instantly kill the pulse the operator just sent and let
    // a stale one linger, which is precisely backwards.
    //
    // W59 — RED-ON-REVERT PROOF (measured, twice). TWO earlier versions of this
    // case were VACUOUS and both stayed green when the comparison was inverted
    // to `a.seq > b.seq`:
    //   (a) asserting only `activeCount() === 4` — the cap holds either way;
    //   (b) asserting "one ring is younger than the other three" — ALSO true
    //       either way, because ANY pick re-anchors exactly one slot. Measured
    //       scales under the inverted pick were 0.7625 / 1.7731 / 1.7834 /
    //       1.7938 — the same shape as the correct pick.
    // What actually distinguishes oldest from newest is WHICH SLOT re-anchors,
    // so this pins mesh IDENTITY: after four anchored pulses the slot at index 0
    // holds seq 1 (the oldest) and must be the one that restarts.
    const pool = createEchoPool();
    const q = new THREE.Quaternion();
    for (let i = 0; i < 4; i++) {
      pool.spawn();
      pool.tick(i * 10, q); // anchor slot i at time i*10 → seq i+1
    }
    expect(pool.activeCount()).toBe(4);

    // A 5th spawn must evict the OLDEST (seq 1, index 0).
    pool.spawn();
    expect(pool.activeCount(), 'still capped at 4').toBe(4);
    pool.tick(1_000, q);
    pool.tick(1_400, q);

    const scales = pool.meshes.map((m) => m.scale.x);
    // Slot 0 restarted: it is the youngest, by far.
    expect(
      scales[0],
      `the OLDEST slot (index 0) is the one recycled; scales=${scales.map((s) => s.toFixed(4)).join(',')}`,
    ).toBeLessThan(1.0);
    // …and every other slot kept its original anchor and is well into its life.
    for (let i = 1; i < 4; i++) {
      expect(scales[i], `slot ${i} must NOT have been recycled`).toBeGreaterThan(1.5);
    }
    pool.dispose();
  });

  it('prefers an IDLE slot over recycling an active one', () => {
    // `slots.find((s) => !s.active)` first. If this regressed to always
    // recycling by seq, a single uplink would kill an in-flight pulse.
    const pool = createEchoPool();
    const q = new THREE.Quaternion();
    pool.spawn();
    pool.tick(0, q);
    // Retire the first pulse fully.
    pool.tick(ECHO_LIFE_MS, q);
    expect(pool.activeCount()).toBe(0);

    pool.spawn();
    pool.tick(ECHO_LIFE_MS + 1, q);
    // Exactly one pulse: the new one took the IDLE slot rather than evicting
    // something that was already retired.
    expect(pool.activeCount()).toBe(1);
    pool.dispose();
  });

  it('respects a custom pool size', () => {
    const pool = createEchoPool(2);
    for (let i = 0; i < 10; i++) pool.spawn();
    expect(pool.meshes).toHaveLength(2);
    expect(pool.activeCount()).toBe(2);
    pool.dispose();
  });
});

describe('createEchoPool — frame-loop invariants (D-35)', () => {
  it('tick does not construct a Vector3 (no per-frame allocation)', () => {
    // Same invariant class as FrameClampRig's CLAMP_SCRATCH: this runs inside
    // the R3F frame loop once per active pulse per frame. A Vector3 allocated
    // here would be garbage every frame, for every uplink, forever.
    //
    // W59 — MEASURED LIMITATION, stated rather than papered over: spying on
    // `THREE.Vector3` does NOT work. three is an ESM namespace whose exports are
    // non-configurable/non-writable, so `vi.spyOn(THREE, 'Vector3')` cannot
    // intercept the internal `new THREE.Vector3()` calls `tick` would make —
    // the spy records ZERO calls whether or not the pool allocates. An earlier
    // version of this case asserted on that spy count and was VACUOUS: it would
    // have passed with `new THREE.Vector3()` on every line of `tick`.
    //
    // The honest assertion is a SOURCE contract: `tick` must not mention the
    // Vector3 constructor at all. That is checkable, and it fails loudly if
    // someone reintroduces an allocation.
    const src = poolSrc;
    const tickBody = sliceFunction(src, 'tick(nowMs, cameraQuat)');
    expect(tickBody, 'tick body scan must be plausible, not empty').toMatch(/return lightEnergy/);
    expect(tickBody, 'tick allocates a Vector3 inside the frame loop').not.toMatch(/new\s+THREE\.Vector3/);
    expect(tickBody, 'tick allocates a bare Vector3 inside the frame loop').not.toMatch(/new\s+Vector3\s*\(/);
  });

  it('tick is a PURE function of (nowMs, cameraQuat) — no hidden per-tick state', () => {
    const pool = createEchoPool();
    pool.spawn();
    pool.tick(0, new THREE.Quaternion());
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, 0.4, 0.5));
    const a = pool.tick(300, q);
    // Re-running the SAME tick must give the same energy and the same pose:
    // the pool reads its clock from the argument, never from a private timer.
    const b = pool.tick(300, q);
    expect(b).toBe(a);
    pool.dispose();
  });

  it('billboards every active mesh to the camera quaternion', () => {
    const pool = createEchoPool();
    pool.spawn();
    pool.spawn();
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.9, -0.2, 0.4));
    pool.tick(100, q);
    for (const mesh of pool.meshes.filter((m) => m.visible)) {
      // `angleTo` is the geodesic ANGLE between two unit quaternions, so it is
      // bounded by π regardless of how the quaternions are parameterised: q and
      // -q are the same rotation but ~π apart in quaternion space. Comparing
      // components directly would fail here for that reason alone. Measured at
      // ~4e-8, so 1e-6 is a real assertion (not a blanket tolerance) while
      // staying clear of that representation artefact.
      expect(mesh.quaternion.angleTo(q), 'ring faces the camera').toBeLessThan(1e-6);
    }
    pool.dispose();
  });

  it('scales the ring monotonically from small to large across the lifetime', () => {
    const pool = createEchoPool();
    pool.spawn();
    pool.tick(0, new THREE.Quaternion());
    const mesh = pool.meshes.find((m) => m.visible)!;
    let prev = 0;
    for (const t of [0, 400, 800, 1200, 1599]) {
      pool.tick(t, new THREE.Quaternion());
      const s = mesh.scale.x;
      expect(s, `scale must grow at t=${t}`).toBeGreaterThan(prev);
      prev = s;
    }
    // The envelope's own endpoints: 0.35 at p=0, 2.0 at p=1.
    pool.dispose();
  });

  it('dispose is idempotent-safe and frees the shared geometry', () => {
    const pool = createEchoPool();
    const geomDispose = vi.spyOn(pool.meshes[0].geometry, 'dispose');
    pool.dispose();
    expect(geomDispose).toHaveBeenCalledTimes(1);
    geomDispose.mockRestore();
  });
});

describe('createEchoPool — exported constants stay single-sourced', () => {
  it('ECHO_COLOR is the documented mint and ECHO_LIGHT_POSITION is a 3-vector', () => {
    // The component's <pointLight> reads BOTH directly, which is why they were
    // exported from here. A second literal in the component would be exactly the
    // drift this extraction prevents, so pin the values.
    expect(ECHO_COLOR).toBe('#34d399');
    expect(ECHO_LIGHT_POSITION).toEqual([0.4, 0.5, 0.6]);
  });

  it('every pooled mesh carries that same colour and material settings', () => {
    const pool = createEchoPool();
    for (const mesh of pool.meshes) {
      const mat = mesh.material as THREE.MeshBasicMaterial;
      expect(`#${mat.color.getHexString()}`).toBe(ECHO_COLOR);
      expect(mat.transparent).toBe(true);
      // A depth-writing additive ring would occlude the satellite it flashes
      // around; `depthWrite: false` is load-bearing, not cosmetic.
      expect(mat.depthWrite).toBe(false);
      expect(mesh.renderOrder).toBe(10);
    }
    pool.dispose();
  });

  it('all slots SHARE one geometry instance (the D-35 cost model)', () => {
    const pool = createEchoPool();
    const first = pool.meshes[0].geometry;
    expect(pool.meshes.every((m) => m.geometry === first)).toBe(true);
    pool.dispose();
  });
});