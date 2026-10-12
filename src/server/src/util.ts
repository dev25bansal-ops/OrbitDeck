/**
 * Small shared helpers used across the gateway modules.
 *
 * W59/ISS-08 (modularization): `qStr` lived inline in server.ts. It is imported by
 * every route module, so extracting it here avoids each new module importing
 * server.ts — which would be an import cycle, because server.ts registers the
 * routes they provide.
 */

/**
 * Narrow an unknown value to a string, or `undefined`.
 *
 * Used pervasively for header and query access (`req.headers.authorization`,
 * `req.query.x`), whose types are `string | string[] | undefined` /
 * `unknown`. Centralising the narrowing keeps every call site consistent — an
 * array-valued header is treated as absent rather than coerced to a comma-joined
 * string, which is the safer default for an auth token.
 */
export function qStr(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}