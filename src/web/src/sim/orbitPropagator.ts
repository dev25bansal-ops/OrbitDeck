import * as satellite from 'satellite.js';

export class OrbitPropagator {
  private satrec: satellite.SatRec | null = null;

  constructor(tleLine1?: string, tleLine2?: string) {
    if (tleLine1 && tleLine2) {
      this.satrec = satellite.twoline2satrec(tleLine1, tleLine2);
    }
  }

  public setTle(tleLine1: string, tleLine2: string): void {
    this.satrec = satellite.twoline2satrec(tleLine1, tleLine2);
  }

  public propagate(date: Date): {
    latitudeDeg: number;
    longitudeDeg: number;
    altitudeKm: number;
    velocityKmS: number;
  } | null {
    if (!this.satrec) return null;

    const positionAndVelocity = satellite.propagate(this.satrec, date);
    if (!positionAndVelocity || typeof positionAndVelocity === 'boolean') return null;
    const positionEci = positionAndVelocity.position;
    const velocityEci = positionAndVelocity.velocity;

    if (!positionEci || typeof positionEci === 'boolean' || !velocityEci || typeof velocityEci === 'boolean') {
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

    return {
      latitudeDeg: lat,
      longitudeDeg: lng,
      altitudeKm: positionGd.height,
      velocityKmS: velKmS,
    };
  }
}
