/**
 * W59 — the qualification-certificate HASH INPUT and DIGEST, extracted from
 * QualificationCertificateModal.tsx.
 *
 * WHY this split exists: the modal module carried two non-component exports — a
 * re-export of the shared canonicalisation helper `buildCertificateHashInput`, and the
 * local `computeCertificateHash`. oxlint's `react(only-export-components)` rule (Vite
 * Fast Refresh) reported both and blocked clean hot-reload of the modal. Both are pure
 * hashing concerns with no React in them, so they now share this `.ts` sibling — which
 * also means the hash INPUT and the hash FUNCTION that consumes it are stated next to
 * each other, where a future edit to one is obviously an edit to the pair.
 *
 * The contract is unchanged and worth restating here: the canonical input comes from
 * `src/shared/aarCanonicalization.ts`, the SAME implementation the server imports, so the
 * displayed SHA-256 and the server's can never drift; and `computeCertificateHash`
 * returns null when WebCrypto is unavailable — it never fabricates a hash.
 */

// FEAT-4 + ENH-10: canonical, deterministic JSON of the actual record fields — the input that the
// displayed SHA-256 is computed over. Single-sourced from src/shared/aarCanonicalization.ts
// (the server imports the SAME implementation, so the hash contract can never drift).
export { buildCertificateHashInput } from '@shared/aarCanonicalization';
import { buildCertificateHashInput } from '@shared/aarCanonicalization';

// FEAT-4: real SHA-256 via WebCrypto over the canonical input. Returns null when
// crypto.subtle is unavailable (never fabricates a hash).
export async function computeCertificateHash(canonicalInput: string): Promise<string | null> {
  if (!globalThis.crypto?.subtle) return null;
  const digest = await globalThis.crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(canonicalInput)
  );
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * COMP-01: sanitize user-supplied names for standard Helvetica PDF rendering.
 * Normalizes combining diacritics to their base Latin characters (e.g. é -> e)
 * and strips non-printable characters so jsPDF doesn't produce mojibake question marks.
 */
export function sanitizePdfName(name: string): string {
  if (!name) return '';
  return name.normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\x20-\x7E]/g, '').trim();
}

/**
 * W59: the canonical input re-exported under a local name as well, so this module
 * exposes both halves of the hash contract as its own public surface. The modal imports
 * `buildCertificateHashInput` from here; every pre-existing importer still resolves the
 * same binding through the modal's re-export.
 */
export { buildCertificateHashInput as certificateCanonicalInput };