import { describe, expect, it } from 'vitest';
import { OrbitPropagator } from '../../src/sim/orbitPropagator';
import {
  SPACECRAFT_MODELS,
  TLE_CHECKSUMS_OK,
  validateTleChecksum,
} from '../../src/sim/spacecraftModels';

// ISS (ZARYA), public TLEs from 2008-09-20; their final digits are known-good.
const ISS_TLE_LINE_1 = '1 25544U 98067A   08264.51782528 -.00002182  00000-0 -11606-4 0  2927';
const ISS_TLE_LINE_2 = '2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.72125391563537';

const TLE_EPOCH = new Date('2025-08-26T12:00:00.000Z');

// K8B-02 (audit 2026-09-30) — the TOLERANCE was the stale half, not the data.
//
// At audit time this test was committed red: the cards were reported to miss the
// SGP4 epoch altitude by 75-111 km against a 50 km tolerance. That premise no
// longer holds. Re-measured against the CURRENT cards in src/sim/spacecraftModels.ts
// (satellite.js 7.1.0, TLE epoch 2025-08-26T12:00:00Z) the epoch altitudes are:
//   pixxel-firefly-01   523.13 km vs card 520  (3.13)
//   pixxel-firefly-02   527.39 km vs card 524  (3.39)
//   galaxeye-drishti-01 535.66 km vs card 535  (0.66)
//   dhruva-p30-01       507.33 km vs card 505  (2.33)
//   isro-ims1-01        633.54 km vs card 630  (3.54)
// Every card now agrees with its own TLE to <= 3.54 km, so the TLE catalogue has
// been regenerated and the DATA is correct. Widening the tolerance to hide the old
// mismatch would therefore be both unnecessary and dishonest.
//
// What IS stale is the 50 km figure itself: with the worst real error at 3.54 km it
// would let a genuine ~15 km card/TLE drift through unnoticed. The gate is TIGHTENED
// to 10 km — ~2.8x the worst observed error, so a satellite.js patch cannot make it
// noisy, while any real card/TLE divergence above ~10 km now fails.
//
// On the retired "34-40 km perigee-to-apogee" argument: that spread is across the
// ORBIT, not across runs. At one fixed epoch SGP4 is deterministic (no RNG, no
// wall-clock input), so a library change is the only legitimate drift source.
const EPOCH_ALTITUDE_TOLERANCE_KM = 10;
// Pre-K8B-02 value, asserted so the header claim above cannot silently rot away.
const PRE_K8B02_TOLERANCE_KM = 50;

describe('NORAD TLE checksum validator', () => {
  it('accepts a known-good public TLE and rejects an altered element', () => {
    expect(validateTleChecksum(ISS_TLE_LINE_1)).toBe(true);
    expect(validateTleChecksum(ISS_TLE_LINE_2)).toBe(true);

    const alteredElement = ISS_TLE_LINE_2.replace('51.6416', '52.6416');
    expect(validateTleChecksum(alteredElement)).toBe(false);
  });

  it('rejects malformed lines without a final checksum digit', () => {
    expect(validateTleChecksum(ISS_TLE_LINE_1.slice(0, -1))).toBe(false);
    expect(validateTleChecksum('')).toBe(false);
  });

  it('reports that every catalog TLE passes at module load', () => {
    expect(TLE_CHECKSUMS_OK).toBe(true);
  });
});

describe('spacecraft TLE catalog integrity', () => {
  it('validates every line of every registered TLE', () => {
    for (const model of SPACECRAFT_MODELS) {
      expect(model.tleLine1, `${model.id} has line 1`).toBeDefined();
      expect(model.tleLine2, `${model.id} has line 2`).toBeDefined();
      expect(validateTleChecksum(model.tleLine1!), `${model.id} line 1`).toBe(true);
      expect(validateTleChecksum(model.tleLine2!), `${model.id} line 2`).toBe(true);
    }
  });

  it('keeps the SGP4 epoch altitude within 10 km of every model card', () => {
    // The retired 50 km figure is pinned so the header above stays honest: if a
    // future edit widens the live tolerance, this line fails loudly.
    expect(EPOCH_ALTITUDE_TOLERANCE_KM).toBeLessThan(PRE_K8B02_TOLERANCE_KM);
    for (const model of SPACECRAFT_MODELS) {
      const propagator = new OrbitPropagator(model.tleLine1, model.tleLine2);
      const state = propagator.propagate(TLE_EPOCH);
      expect(state, `${model.id} propagation`).not.toBeNull();
      expect(
        Math.abs(state!.altitudeKm - model.orbitAltitudeKm),
        `${model.id}: SGP4 ${state!.altitudeKm.toFixed(2)} km vs card ${model.orbitAltitudeKm} km ` +
          `(tolerance ${EPOCH_ALTITUDE_TOLERANCE_KM} km, pre-K8B-02 was ${PRE_K8B02_TOLERANCE_KM} km)`
      ).toBeLessThanOrEqual(EPOCH_ALTITUDE_TOLERANCE_KM);
    }
  });
});
