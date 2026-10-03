import { SpacecraftModel } from '../types/satellite';

/**
 * Validates the final NORAD checksum digit of a two-line element line.
 * Digits contribute their value, minus signs contribute one, and all other
 * characters contribute zero. The checksum character itself is excluded.
 */
export function validateTleChecksum(line: string): boolean {
  if (!/[0-9]$/.test(line)) return false;

  let sum = 0;
  for (const character of line.slice(0, -1)) {
    if (character >= '0' && character <= '9') {
      sum += Number(character);
    } else if (character === '-') {
      sum += 1;
    }
  }

  return sum % 10 === Number(line.at(-1));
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
    tleLine1: '1 59112U 24123A   25238.50000000  .00001234  00000-0  45678-4 0  9999',
    tleLine2: '2 59112  97.4000  45.0000 0012000  90.0000 270.0000 15.15322385 12345',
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
    tleLine1: '1 59113U 24123B   25238.50000000  .00001234  00000-0  45678-4 0  9990',
    tleLine2: '2 59113  97.4000  55.0000 0011000  92.0000 268.0000 15.14005312 12342',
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
    tleLine1: '1 59120U 26123A   25238.50000000  .00001020  00000-0  32100-4 0  9999',
    tleLine2: '2 59120  53.0000  48.0000 0010000  88.0000 272.0000 15.10393183  8009',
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
    tleLine1: '1 59121U 26123B   25238.50000000  .00001300  00000-0  50000-4 0  9990',
    tleLine2: '2 59121  98.2000  42.0000 0013000  85.0000 275.0000 15.20278457  8005',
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
    tleLine1: '1 59122U 26123C   25238.50000000  .00000900  00000-0  29000-4 0  9992',
    tleLine2: '2 59122  98.0000  50.0000 0008000  95.0000 265.0000 14.79785908  8004',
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
