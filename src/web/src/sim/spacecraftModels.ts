import { SpacecraftModel } from '../types/satellite';
import { FLEET_TLES, validateTleChecksum } from '@shared/tleRegistry';

// W59/ISS-01: `validateTleChecksum` and the element sets now live in the shared
// registry so the web table and the gateway's bundled fallback are ONE table
// validated by ONE function. See src/shared/tleRegistry.ts for why the
// duplication this removed was dangerous: the two copies had drifted (the
// server's carried a canned mean motion and invalid checksums), and because
// each side only validated itself, both test suites passed while the gateway
// served corrupt elements.
//
// Re-exported because spacecraftModels has been the import site for
// validateTleChecksum since it was introduced and a test pins that surface.
export { validateTleChecksum };

/** Looks up the shared element set for a NORAD id. Throws if absent — a
 *  missing entry is a wiring bug, and silently emitting an empty TLE would
 *  reintroduce exactly the drift this refactor exists to prevent. */
function fleetTle(noradId: number): { line1: string; line2: string } {
  const tle = FLEET_TLES.find((t) => t.noradId === noradId);
  if (!tle) throw new Error(`no shared TLE registered for NORAD ${noradId}`);
  return { line1: tle.line1, line2: tle.line2 };
}

export const SPACECRAFT_MODELS: SpacecraftModel[] = [
  {
    id: 'pixxel-firefly-01',
    name: 'Pixxel Firefly-01 (EO-Hyperspectral)',
    category: '16U CubeSat',
    busType: 'Pixxel Firefly Class',
    massKg: 24.5,
    orbitAltitudeKm: 520,
    inclinationDeg: 97.4, // Sun-synchronous
    primaryMission: 'Global 5m Hyperspectral Earth Observation',
    payloadType: 'VNIR+SWIR 5-meter Hyperspectral Imager',
    orbitalPeriodMin: 95.2,
    // I2: Representative SSO TLE (Pixxel Firefly epoch 2025-08-26, for SGP4 demo)
    tleLine1: fleetTle(59112).line1,
    tleLine2: fleetTle(59112).line2,
  },
  {
    id: 'pixxel-firefly-02',
    name: 'Pixxel Firefly-02 (Anand)',
    category: '16U CubeSat',
    busType: 'Pixxel Firefly Class',
    massKg: 24.5,
    orbitAltitudeKm: 524,
    inclinationDeg: 97.4, // Sun-synchronous
    primaryMission: 'Commercial Agricultural & Mineral Hyperspectral Mapping',
    payloadType: 'VNIR+SWIR 5-meter Hyperspectral Imager',
    orbitalPeriodMin: 95.4,
    tleLine1: fleetTle(59113).line1,
    tleLine2: fleetTle(59113).line2,
  },
  {
    id: 'galaxeye-drishti-01',
    name: 'GalaxEye Mission Drishti-01 (OptoSAR)',
    category: '100kg MicroSat',
    busType: 'GalaxEye OptoSAR Class',
    massKg: 110.0,
    orbitAltitudeKm: 535,
    inclinationDeg: 53.0, // Mid-inclination
    primaryMission: 'Co-registered Optical + Synthetic Aperture Radar (SAR)',
    payloadType: 'X-Band SAR + Sub-meter Optical Sensor Array',
    orbitalPeriodMin: 95.8,
    tleLine1: fleetTle(59120).line1,
    tleLine2: fleetTle(59120).line2,
  },
  {
    id: 'dhruva-p30-01',
    name: 'Dhruva Space P-30 Pathfinder',
    category: '100kg MicroSat',
    busType: 'Dhruva P-30 Platform',
    massKg: 38.0,
    orbitAltitudeKm: 505,
    inclinationDeg: 98.2,
    primaryMission: 'Hosted Payload & RF IoT Relay Services',
    payloadType: 'Multi-tenant SDR Payload + IoT Gateway',
    orbitalPeriodMin: 94.6,
    tleLine1: fleetTle(59121).line1,
    tleLine2: fleetTle(59121).line2,
  },
  {
    id: 'isro-ims1-01',
    name: 'ISRO IMS-1 MicroSat Platform',
    category: '100kg MicroSat',
    busType: 'ISRO IMS-1 Class',
    massKg: 95.0,
    orbitAltitudeKm: 630,
    inclinationDeg: 98.0,
    primaryMission: 'Oceanographic & Disaster Monitoring',
    payloadType: 'Multispectral Camera + Atmospheric Sounder',
    orbitalPeriodMin: 97.2,
    tleLine1: fleetTle(59122).line1,
    tleLine2: fleetTle(59122).line2,
  }
];

/** True when every TLE line in the registry has a valid NORAD checksum. */
export const TLE_CHECKSUMS_OK: boolean = SPACECRAFT_MODELS.every((model) =>
  Boolean(
    model.tleLine1 &&
    model.tleLine2 &&
    validateTleChecksum(model.tleLine1) &&
    validateTleChecksum(model.tleLine2)
  )
);
