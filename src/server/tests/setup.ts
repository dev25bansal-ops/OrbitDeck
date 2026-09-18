// Vitest global setup for the session-service test suite.
// Force NODE_ENV=test so server.ts skips binding PORT and registering signal
// handlers, and so child modules can short-circuit optional integrations.
process.env.NODE_ENV = 'test';
process.env.ORBITDECK_TEST = '1';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-for-unit-tests';
process.env.TOKEN_REGISTRATION_SECRET = process.env.TOKEN_REGISTRATION_SECRET || 'test-registration-secret';
// Tests need deterministic auth: don't allow unauthenticated guest connections.
process.env.ALLOW_GUEST = 'false';
// Disable the external stream poller so tests don't hit NOAA/CelesTrak.
process.env.DISABLE_STREAMS = '1';