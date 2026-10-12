import * as satellite from 'satellite.js';

export class OrbitPropagator {
  private satrec: satellite.SatRec | null = null;
  /**
   * W59: satellite.js NEVER throws on a malformed element pair.
   * `twoline2satrec` returns a record with a numeric `error` code (always 0 in
   * the pinned version) and NON-FINITE element fields, and `propagate` on it
   * yields `{position:{x:null,…}, velocity:{x:null,…}}`. Every number derived
   * from that is `null` or NaN, so the OLD guards (`typeof positionEci ===
   * 'boolean'`, `!positionEci`) all passed and `propagate()` returned
   * `{latitudeDeg: null, longitudeDeg: NaN, altitudeKm: null,
   * velocityKmS: null}` while its declared return type promised four `number`s.
   *
   * Impact when those reached the engine: physicsEngine.update() takes the
   * `if (sgp4)` branch (a non-null object IS truthy) and writes the values into
   * `state.latitudeDeg/longitudeDeg/altitudeKm/velocityKmS`. They then flow
   * into `groundTrackLatitudeDeg`, the SAA band test and `lookAngles`
   * (Math.cos(NaN) → NaN slant range), so the ground track, the ground-station
   * look angles and the RF link budget all go NaN for any model carrying a
   * corrupt element set. Treating the pair as unusable at construction makes
   * `propagate()` return the documented `null` — the contract physicsEngine
   * already handles by falling back to the sine model.
   */
  private unusableReason: string | null = null;

  constructor(tleLine1?: string, tleLine2?: string) {
    if (tleLine1 && tleLine2) {
      this.setTle(tleLine1, tleLine2);
    }
  }

  public setTle(tleLine1: string, tleLine2: string): void {
    // W59: route BOTH entry points through one construction so the
    // unusable-element latch can never be skipped — the constructor used to
    // call twoline2satrec directly and could leave a stale latch behind.
    this.satrec = null;
    this.unusableReason = null;
    const rec = satellite.twoline2satrec(tleLine1, tleLine2);
    // W59: detect the library's "parsed but produced nothing usable" shape.
    // satellite.js sets a numeric `error` code (always 0 in the version this
    // repo pins — verified) and signals failure by leaving the element fields
    // NON-FINITE: inclination and epoch come back NaN. A real element set
    // always has a finite inclination and a finite Julian epoch.
    const inclo = (rec as { inclo?: unknown } | null)?.inclo;
    const jdsatepoch = (rec as { jdsatepoch?: unknown } | null)?.jdsatepoch;
    if (!Number.isFinite(inclo) || !Number.isFinite(jdsatepoch)) {
      this.unusableReason = `inclination=${String(inclo)}, epoch=${String(jdsatepoch)}`;
      // W59/ISS-01 house rule: never swallow a failure silently. Name the
      // criterion at the moment it happens, so a corrupt element set is
      // diagnosable where it is loaded rather than at the first NaN on the
      // ground track. Once per setTle — never per 10 Hz tick.
      console.warn(
        `[OrbitDeck] orbitPropagator: unusable element set (${this.unusableReason}) — ` +
        'propagation falls back to the sine model for this spacecraft.'
      );
      return;
    }
    this.satrec = rec;
  }

  /** True when the current element set was rejected (diagnostics only). */
  get hasUsableTle(): boolean {
    return this.satrec !== null;
  }

  public propagate(date: Date): {
    latitudeDeg: number;
    longitudeDeg: number;
    altitudeKm: number;
    velocityKmS: number;
  } | null {
    // W59: no element set at all, or one latched unusable at setTle() — the
    // documented `null` the callers already treat as "use the fallback".
    if (!this.satrec) return null;

    const positionAndVelocity = satellite.propagate(this.satrec, date);
    // W59 (follow-up): the `typeof … === 'boolean'` arms are GONE. They existed
    // only to satisfy a local `src/types/satellite.js.d.ts` that declared
    // `PositionAndVelocity.position` as `EciVec3<number> | boolean`. The real
    // package type has no boolean arm at all, and satellite.js has never
    // produced one — so those branches were unreachable code written to satisfy
    // a type shape the library does not have. That file has been deleted (it
    // shadowed satellite.js@7.1.0's own bundled `dist/index.d.ts` and had
    // drifted from it), and the guards are removed with it.
    //
    // The `null` checks REMAIN and are load-bearing: `propagate()` is genuinely
    // declared `PositionAndVelocity | null`, and returns null for a decayed or
    // undetermined orbit. Only the boolean arms were fiction.
    if (!positionAndVelocity) return null;
    const positionEci = positionAndVelocity.position;
    const velocityEci = positionAndVelocity.velocity;

    if (!positionEci || !velocityEci) {
      return null;
    }

    const gmst = satellite.gstime(date);
    const positionGd = satellite.eciToGeodetic(positionEci, gmst);

    const lat = satellite.degreesLat(positionGd.latitude);
    let lng = satellite.degreesLong(positionGd.longitude);
    lng = (lng + 360) % 360;

    const vx = velocityEci.x;
    const vy = velocityEci.y;
    const vz = velocityEci.z;
    const velKmS = Math.sqrt(vx * vx + vy * vy + vz * vz);

    // W59: final finiteness gate. satellite.js hands back nulls (and therefore
    // NaN) for a failed propagation even when twoline2satrec reported no
    // error — e.g. a date far outside the element set's usable span. The
    // return type promises four `number`s, so anything non-finite is reported
    // as the same `null` the callers already handle, never as a NaN that
    // silently poisons the ground track.
    if (
      !Number.isFinite(lat) || !Number.isFinite(lng) ||
      !Number.isFinite(positionGd.height) || !Number.isFinite(velKmS)
    ) {
      return null;
    }

    return {
      latitudeDeg: lat,
      longitudeDeg: lng,
      altitudeKm: positionGd.height,
      velocityKmS: velKmS,
    };
  }
}
