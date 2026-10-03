/**
 * ADV-02: Mission Theater — room-level session recording contract.
 *
 * The gateway journals every room mutation (RBAC injections, uplinks, clears,
 * host commands, seat membership and host-seat transitions) plus a 1 Hz
 * mirror sample stream from the host. Every entry — event or mirror — carries
 * a `seq` stamped from ONE per-room counter in true append order, and the
 * chain seals each entry over the previous head in that order. Verification
 * recomputes the chain by merging events and mirrors on `seq`, so the
 * recomputed head matches the published `chainHead` if and only if no entry
 * was inserted, dropped, or altered (seq is inside the hashed payload, so
 * reordering is tamper-evident too).
 *
 * Shared by server (journaler + GET endpoint) and web (Mission Theater).
 * The server seals synchronously with node:crypto; verification on EITHER
 * side recomputes the digests via async WebCrypto when available (browsers
 * AND Node ≥ 18) and falls back to a small pure-JS SHA-256 in non-secure
 * browsing contexts (plain-HTTP LAN deployments have no crypto.subtle).
 * SHA-256 is SHA-256: digests over identical canonical bytes are identical
 * across runtimes.
 */

/** One journaled room event (role-gated mutations, host commands, seat changes). */
export interface JournalEvent {
  /** Monotonic per-room sequence — SHARED with mirror samples (append order). */
  seq: number;
  /** Wall-clock ms when the gateway accepted the event. */
  ts: number;
  kind: 'inject' | 'clear' | 'command' | 'session';
  /** Who did it (gateway-stamped operator id). */
  actor: string;
  /** Gateway-stamped role of the actor. */
  role: string;
  faultType?: string;
  intensity?: number;
  commandName?: string;
  parameters?: Record<string, unknown>;
  label?: string;
}

/** One sampled mirror (1 Hz downsample of the host's 10 Hz host_state). */
export interface JournalMirrorSample {
  /** Monotonic per-room sequence — SHARED with events (append order). */
  seq: number;
  /** Mission time (s) reported by the host. */
  t: number;
  /** Wall-clock ms when the gateway sampled the mirror. */
  wallClockMs: number;
  /** Sampled channel values (channel name → value). */
  channels: Record<string, number>;
  /** Active alarm count at sample time. */
  alarms: number;
}

export interface RoomJournal {
  roomId: string;
  scenarioId: string;
  spacecraftId: string;
  /** Wall-clock session start (room creation). */
  startedAt: number;
  /** Wall-clock of the last journaled item (or start if empty). */
  lastActivityAt: number;
  events: JournalEvent[];
  mirrors: JournalMirrorSample[];
  /** SHA-256 chain head — see journalEntryCanonical / verifyJournalChain. */
  chainHead: string;
  /** Base64 RSA-SHA256 signature over `chainHead`, produced by the gateway. */
  chainHeadSig?: string;
  /** Algorithm routing; omitted is interpreted as the existing RS256 format. */
  chainHeadSigAlgorithm?: 'RS256';
}

export interface ChainVerdict {
  ok: boolean;
  /** When ok is false: why verification failed. */
  /**
   * `gateway-key-unavailable`: a signature IS present but no public key was
   * supplied, so the signature was never checked. Distinct from
   * `bad-signature` (checked and wrong) and from `unsigned-head` (nothing to
   * check) — an unverified signature must never render as verified (K6-04).
   */
  reason?:
    | 'tampered'
    | 'webcrypto-unavailable'
    | 'malformed'
    | 'unsigned-head'
    | 'bad-signature'
    | 'gateway-key-unavailable';
}

/** Canonical string for one journal entry (the hashed bytes). */
export function journalEntryCanonical(
  payload: JournalEvent | JournalMirrorSample,
  kind: 'event' | 'mirror',
  prevHead: string
): string {
  return JSON.stringify({ kind, prevHead, payload });
}

async function sha256HexWebCrypto(input: string): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;  try {
    const digest = await subtle.digest('SHA-256', new TextEncoder().encode(input));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    return null;
  }
}

// ── Pure-JS SHA-256 fallback ────────────────────────────────────────────────
// Non-secure browsing contexts (plain-HTTP LAN deployments, which the compose
// stack documents) expose no crypto.subtle; without this fallback the evidence
// verifier would throw there and the Theater could not distinguish "tampered"
// from "environment cannot verify". FIPS 180-4 reference implementation.
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256HexPureJs(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const padded = new Uint8Array((((bytes.length + 8) >> 6) + 1) << 6);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 4, bitLen >>> 0);
  dv.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000));

  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g; g = f; f = e;
      e = (d + t1) >>> 0;
      d = c; c = b; b = a;
      a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0; h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0; h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
  }
  return Array.from(h, (x) => x.toString(16).padStart(8, '0')).join('');
}

/** SHA-256 hex digest: WebCrypto when available, pure-JS otherwise. */
export async function sha256Hex(input: string): Promise<string> {
  return (await sha256HexWebCrypto(input)) ?? sha256HexPureJs(input);
}

/**
 * JOURNAL-1: is RSA signature verification even POSSIBLE here?
 * WebCrypto is unavailable in a non-secure browsing context (plain-HTTP LAN),
 * where `crypto.subtle` is absent. SHA-256 has a pure-JS fallback, but RSA
 * verification does not — so the caller must be told "cannot verify" rather
 * than being handed a false "signature invalid".
 */
function hasWebCryptoSubtle(): boolean {
  return typeof globalThis.crypto?.subtle?.importKey === 'function';
}

/** Compact base64-to-bytes decoder shared by journal signature verification. */
function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new TypeError('Invalid base64 value');
  }
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** Import a PEM or JSON-JWK RSA public key as a WebCrypto CryptoKey pinned to RSASSA-PKCS1-v1_5/SHA-256. */
async function importRs256PublicKey(publicKey: string, subtle: SubtleCrypto): Promise<CryptoKey> {
  const trimmed = publicKey.trim();
  if (trimmed.startsWith('{')) {
    const jwk = JSON.parse(trimmed) as JsonWebKey;
    if (jwk.kty !== 'RSA' || typeof jwk.n !== 'string' || typeof jwk.e !== 'string') {
      throw new TypeError('Invalid RSA JWK public key');
    }
    return subtle.importKey(
      'jwk',
      { ...jwk, ext: true },
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    );
  }
  const pem = trimmed.replace(/-----(?:BEGIN|END) PUBLIC KEY-----/g, '').replace(/\s/g, '');
  const binary = atob(pem);
  const keyBytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index++) keyBytes[index] = binary.charCodeAt(index);
  return subtle.importKey(
    'spki',
    keyBytes,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify'],
  );
}

/**
 * Verify the optional RSA-SHA256 signature over a journal chain head.
 * The signed bytes are the same ASCII `chainHead` string digested by the
 * RoundReceipt implementation; keep both sides on this helper's exact input.
 */
export async function verifyJournalHeadSignature(
  chainHead: string,
  signature: string,
  publicKey: string,
): Promise<boolean> {
  try {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) return false;
    const key = await importRs256PublicKey(publicKey, subtle);
    const valid = await subtle.verify(
      'RSASSA-PKCS1-v1_5',
      key,
      base64ToBytes(signature),
      new TextEncoder().encode(chainHead),
    );
    return valid;
  } catch {
    return false;
  }
}

/**
/**
 * The outcome of an RS256 head-signing attempt (K6-05).
 *
 * `undefined` used to mean BOTH "this deployment has no WebCrypto, sign nothing"
 * and "signing blew up", so a gateway that failed to sign served a 200 with an
 * unsigned journal and nothing said so. The two are now separate cases:
 *  - `signed`   — a base64 RSASSA-PKCS1-v1_5 / SHA-256 signature over `chainHead`.
 *  - `no-crypto`— no `crypto.subtle`: the HS256 dev-mode deployment. Expected, not a fault.
 *  - `failed`   — an unexpected error (unusable key, import failure). A FAULT, and it
 *                 warns once rather than degrading silently.
 */
export type JournalHeadSignOutcome =
  | { status: 'signed'; signature: string }
  | { status: 'no-crypto' }
  | { status: 'failed'; reason: string };

/** Reasons already warned about, so a broken key cannot flood the log on every reseal. */
const warnedSignFailureReasons = new Set<string>();

function warnSignFailureOnce(reason: string): void {
  if (warnedSignFailureReasons.has(reason)) return;
  warnedSignFailureReasons.add(reason);
  console.warn(
    `[missionJournal] RS256 chain-head signing FAILED (${reason}); the journal will be exported` +
      ' UNSIGNED, so clients cannot tell an unsigned head from a signed one. Treat this as an evidence-integrity fault.',
  );
}
/**
 * Clear the warn-once bookkeeping. The set is deliberately process-global — a
 * gateway that cannot sign says so once, not once per export — so this exists only
 * so a test can observe a warning another case already consumed. No production
 * caller uses it.
 */
export function resetJournalHeadSignWarningsForTest(): void {
  warnedSignFailureReasons.clear();
}

/**
 * W53 (audit S1): produce the RSA-SHA256 signature over a journal chain head.
 * Counterpart of verifyJournalHeadSignature — the gateway calls this on every
 * export so a recomputed-and-forked chain cannot pass verification.
 *
 * K6-05: reports a typed outcome instead of collapsing every failure into
 * `undefined`. Use this when you need to tell "cannot sign here" apart from
 * "signing failed"; `signJournalHeadSignature` below keeps the historical
 * `string | undefined` contract on top of it.
 */
export async function signJournalHeadSignatureOutcome(
  chainHead: string,
  privateKey: string
): Promise<JournalHeadSignOutcome> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return { status: 'no-crypto' };
  try {
    const pem = privateKey.replace(/-----BEGIN [^-]+-----/g, '').replace(/-----END [^-]+-----/g, '').replace(/\s+/g, '');
    const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
    const key = await subtle.importKey(
      'pkcs8',
      der,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const sig = await subtle.sign(
      'RSASSA-PKCS1-v1_5',
      key,
      new TextEncoder().encode(chainHead)
    );
    let bin = '';
    for (const b of new Uint8Array(sig)) bin += String.fromCharCode(b);
    return { status: 'signed', signature: btoa(bin) };
  } catch (err) {
    const reason = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    warnSignFailureOnce(reason);
    return { status: 'failed', reason };
  }
}

/**
 * Legacy entry point: the signature string, or undefined when no signature could
 * be produced (no WebCrypto, or a signing fault — which now warns). Callers that
 * must not treat a signing fault as "nothing to sign here" should call
 * `signJournalHeadSignatureOutcome` instead.
 */
export async function signJournalHeadSignature(
  chainHead: string,
  privateKey: string
): Promise<string | undefined> {
  const outcome = await signJournalHeadSignatureOutcome(chainHead, privateKey);
  return outcome.status === 'signed' ? outcome.signature : undefined;
}

type JournalChainInput = Pick<RoomJournal, 'events' | 'mirrors' | 'chainHead'> &
  Partial<Pick<RoomJournal, 'chainHeadSig' | 'chainHeadSigAlgorithm'>>;

async function verifyJournalHead(
  j: JournalChainInput,
  publicKey: string | undefined,
  requireSignature: boolean,
): Promise<ChainVerdict> {
  if (!Array.isArray(j.events) || !Array.isArray(j.mirrors)) {
    return { ok: false, reason: 'malformed' };
  }
  for (const appendedEntries of [j.events, j.mirrors]) {
    let previousSeq = 0;
    for (const entry of appendedEntries) {
      if (
        entry === null ||
        typeof entry !== 'object' ||
        typeof entry.seq !== 'number' ||
        !Number.isSafeInteger(entry.seq) ||
        entry.seq <= previousSeq
      ) {
        return { ok: false, reason: 'malformed' };
      }
      previousSeq = entry.seq;
    }
  }
  const sequenceCount = new Set([
    ...j.events.map((event) => event.seq),
    ...j.mirrors.map((mirror) => mirror.seq),
  ]).size;
  if (sequenceCount !== j.events.length + j.mirrors.length) {
    return { ok: false, reason: 'malformed' };
  }
  const entries: Array<{ seq: number; kind: 'event' | 'mirror'; payload: JournalEvent | JournalMirrorSample }> = [
    ...j.events.map((e) => ({ seq: e.seq, kind: 'event' as const, payload: e as JournalEvent })),
    ...j.mirrors.map((m) => ({ seq: m.seq, kind: 'mirror' as const, payload: m as JournalMirrorSample })),
  ];
  // Stable merge on the shared per-room seq — exactly the order the gateway
  // sealed. Ties (malformed journals) keep insertion order, which cannot
  // match a properly sealed chain anyway.
  entries.sort((a, b) => a.seq - b.seq);
  let head = 'GENESIS';
  for (const entry of entries) {
    head = await sha256Hex(journalEntryCanonical(entry.payload, entry.kind, head));
  }
  if (head !== j.chainHead) return { ok: false, reason: 'tampered' };
  if (typeof j.chainHeadSig !== 'string' || j.chainHeadSig.length === 0) {
    return requireSignature ? { ok: false, reason: 'unsigned-head' } : { ok: true };
  }
  if (j.chainHeadSigAlgorithm !== undefined && j.chainHeadSigAlgorithm !== 'RS256') {
    return { ok: false, reason: 'bad-signature' };
  }
  // K6-04: a signature IS present, so this caller has been handed a claim it
  // cannot check. `return { ok: true }` here made an unverified signature
  // indistinguishable from a verified one — and MissionTheaterModal takes
  // exactly this path whenever the JWKS fetch fails, so a forged head over an
  // intact chain rendered like a good one. "Cannot verify" is not "verified":
  // fail closed with a distinct reason. A journal with NO signature never
  // reaches here — that is the legitimate chain-only verdict just above.
  if (publicKey === undefined) return { ok: false, reason: 'gateway-key-unavailable' };
  // JOURNAL-1: `webcrypto-unavailable` was DECLARED in the ChainVerdict union
  // and rendered by MissionTheaterModal, but nothing could ever return it —
  // `sha256Hex` always falls back to pure JS, and a missing `crypto.subtle`
  // made signature verification return false, so the UI reported "the gateway
  // signature is invalid" when the truth was "cannot verify in this context"
  // (a plain-HTTP LAN, where `subtle` is absent). Distinguish them here.
  if (!hasWebCryptoSubtle()) {
    return { ok: false, reason: 'webcrypto-unavailable' };
  }
  const signatureValid = await verifyJournalHeadSignature(j.chainHead, j.chainHeadSig, publicKey);
  return signatureValid ? { ok: true } : { ok: false, reason: 'bad-signature' };
}

/**
 * Recompute the chain in true append order. A legacy journal that carries NO
 * signature keeps the historical chain-only verdict (nothing was claimed that
 * is not checked here). A journal that DOES carry a signature but is verified
 * without a publicKey returns ok:false/'gateway-key-unavailable' (K6-04) —
 * supply the key to opt into signature checking, where a supplied signature
 * is mandatory-valid.
 */
export async function verifyJournalChain(
  j: JournalChainInput,
  publicKey?: string,
): Promise<ChainVerdict> {
  return verifyJournalHead(j, publicKey, false);
}

/**
 * Strict signed-journal verification. Chain validity is checked first, then
 * RS256 presence and validity are required. Legacy unsigned journals retain
 * the historical `verifyJournalChain` verdict but cannot pass this entry point.
 */
export async function verifySignedJournal(
  j: JournalChainInput,
  publicKey: string,
): Promise<ChainVerdict> {
  return verifyJournalHead(j, publicKey, true);
}

/** Compact channel extractor for mirror samples (the debrief overlay set). */
export function sampleChannels(state: Record<string, unknown>): Record<string, number> {
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const s = state as {
    globalHealth?: unknown;
    battery?: { stateOfChargePct?: unknown; busVoltageV?: unknown };
    reactionWheels?: Array<{ id?: unknown; currentDrawAmps?: unknown; speedRpm?: unknown }>;
  };
  const wheels = Array.isArray(s.reactionWheels) ? s.reactionWheels : [];
  const rw = (id: number): number => {
    const w = wheels.find((x) => x && x.id === id);
    return num(w?.currentDrawAmps);
  };
  return {
    globalHealth: num(s.globalHealth),
    socPct: num(s.battery?.stateOfChargePct),
    busVoltageV: num(s.battery?.busVoltageV),
    rw2CurrentAmps: rw(2),
    rw4CurrentAmps: rw(4),
  };
}
