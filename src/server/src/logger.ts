import pino from 'pino';

/**
 * W59/ISS-08 (modularization): the shared structured logger.
 *
 * Previously declared inline in server.ts (`const log = pino({...})`) and used by
 * every module that needed logging. Extracted so extracted modules can log
 * without importing server.ts — which would be a cycle, since server.ts
 * registers the routes they provide.
 *
 * The level logic is unchanged and deliberate: `LOG_LEVEL` overrides, and the
 * suite runs `silent` so 619 tests stay quiet while every call site keeps
 * structured output. That behaviour is load-bearing for test readability — a
 * suite that logs is a suite whose failures get buried in noise.
 */
const isTest = process.env.NODE_ENV === 'test' || process.env.ORBITDECK_TEST === '1';

export const log = pino({
  level: process.env.LOG_LEVEL ?? (isTest ? 'silent' : 'info'),
});

export { isTest };