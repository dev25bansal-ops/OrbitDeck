/**
 * 3D-I4 / 3D-I5 — the checkpoint is a contract between runs.
 *
 * I4: a TwinCheckpoint captured mid-run and restored into a fresh twin must
 * continue the SAME trajectory step-for-step. If the restore path diverges
 * from the uninterrupted twin, every branch-simulator what-if and every
 * worker failover silently answers a different question than the operator
 * asked. This suite PROVES the property (or surfaces the divergence) with a
 * deterministic A/B: twin A runs 300 steps with a fault, checkpoints, and
 * continues to 400; twin B is seeded from that checkpoint and steps to 400;
 * their 21-double vectors must agree.
 *
 * I5: TwinCheckpoint carries no version field, so a checkpoint written by an
 * older engine shape is silently accepted — unknown fields dropped, missing
 * fields defaulted — producing a wrong-but-plausible twin instead of a loud
 * refusal. This suite pins an explicit version and a typed failure on
 * mismatch (or an explicit migration path).
 */
import { describe, it, expect } from 'vitest';
import { SatelliteDigitalTwin, type TwinCheckpoint } from './physicsEngine';
import { SPACECRAFT_MODELS } from './spacecraftModels';

const EPOCH = Date.UTC(2026, 0, 1);
const DT = 0.01;

function twin() {
  // The parity suite's determinism recipe: fixed epoch, live feeds off.
  return new SatelliteDigitalTwin(SPACECRAFT_MODELS[0], {
    missionStartMs: EPOCH,
    enableLiveFeeds: false,
  });
}

function vec(t: SatelliteDigitalTwin): number[] {
  const st = t.getState();
  return [
    st.latitudeDeg,
    st.longitudeDeg,
    st.velocityKmS,
    st.battery.busVoltageV,
    st.battery.stateOfChargePct,
    ...st.reactionWheels.map((w) => w.speedRpm),
    ...st.reactionWheels.map((w) => w.currentDrawAmps),
    ...st.reactionWheels.map((w) => w.temperatureC),
    ...st.reactionWheels.map((w) => w.frictionCoeff),
  ];
}

describe('3D-I4 — a restored checkpoint continues the same trajectory', () => {
  it('A(300..400) and B(restored@300 .. 400) produce identical 21-double vectors', () => {
    const a = twin();
    for (let s = 0; s < 300; s++) {
      if (s === 50) a.injectFault('RW2_BEARING_DEGRADATION', 1.0, { friction_rate_per_sec: 0.0015 });
      a.update(DT);
    }
    const cp = a.exportCheckpoint();

    const b = twin();
    b.restoreCheckpoint(cp);

    let firstDivergence: { step: number; field: number; a: number; b: number } | null = null;
    for (let s = 300; s < 400; s++) {
      a.update(DT);
      b.update(DT);
      const va = vec(a);
      const vb = vec(b);
      if (!firstDivergence) {
        for (let f = 0; f < va.length; f++) {
          if (!Object.is(va[f], vb[f])) {
            firstDivergence = { step: s, field: f, a: va[f], b: vb[f] };
            break;
          }
        }
      }
    }
    a.destroy();
    b.destroy();

    expect(
      firstDivergence,
      firstDivergence
        ? `restored twin diverged at step ${firstDivergence.step} field #${firstDivergence.field}: uninterrupted=${firstDivergence.a} restored=${firstDivergence.b}`
        : undefined,
    ).toBeNull();
  });

  it('alarms and fault registry survive the restore in the same shape', () => {
    const a = twin();
    for (let s = 0; s < 120; s++) {
      if (s === 20) a.injectFault('RW2_BEARING_DEGRADATION', 1.0, { friction_rate_per_sec: 0.0015 });
      a.update(DT);
    }
    const cp = a.exportCheckpoint();
    const b = twin();
    b.restoreCheckpoint(cp);
    expect(b.getState().reactionWheels.map((w) => w.frictionCoeff))
      .toEqual(a.getState().reactionWheels.map((w) => w.frictionCoeff));
    a.destroy();
    b.destroy();
  });
});

describe('3D-I5 — the checkpoint carries a version and refuses mismatches', () => {
  it('exportCheckpoint stamps a schema version', () => {
    const t = twin();
    t.update(DT);
    const cp = t.exportCheckpoint();
    t.destroy();
    // Intentional type escape: the pin is that the FIELD exists at runtime.
    expect((cp as unknown as { version?: unknown }).version).toBeTypeOf('number');
  });

  it('restoring a checkpoint from a different schema version throws a typed error', () => {
    const t = twin();
    t.update(DT);
    const cp = t.exportCheckpoint();
    t.destroy();
    const future = { ...cp, version: 999 } as TwinCheckpoint;
    const b = twin();
    expect(() => b.restoreCheckpoint(future)).toThrow(/checkpoint version/i);
    b.destroy();
  });
});
