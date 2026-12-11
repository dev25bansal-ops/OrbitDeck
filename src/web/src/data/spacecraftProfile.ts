/**
 * G1 — runtime-loaded spacecraft profile: compile + validate.
 *
 * The contract is `docs/g1-spacecraft-profile-spec.md`; the executable half is
 * `tests/unit/g1SpacecraftProfile.test.ts`. This module is the ONLY place a
 * YAML profile document becomes a channel catalog, and it compiles onto the
 * EXISTING shapes so no consumer has to learn a second one:
 *
 *  - a compiled channel is structurally a `ChannelDef`
 *    (`types/channels.ts:40-50`) — the profile adds exactly one key,
 *    `extractor: string`, and the compiler strips it into a separate map;
 *  - that map holds `ChannelExtractor` (`types/channels.ts:57`) references
 *    taken from `CHANNEL_EXTRACTORS` — the shipped functions themselves, never
 *    a wrapper. A profile therefore cannot fabricate a value; it can only
 *    select a signal the twin already telemeters (spec D2, limit 1).
 *
 * HONESTY RULE (spec D4), both halves:
 *  - `extractor` key ABSENT  => legal, deliberately untelemetered. The def is
 *    kept, `isTelemetered()` is false, `getExtractor()` is undefined, exactly
 *    like the three dark SCIENCE channels (`channelCatalog.ts:69-73,106-112`).
 *  - `extractor` key PRESENT but unresolvable, including the empty string =>
 *    `profile/unknown-extractor`. A typo must not silently degrade to NO DATA:
 *    the customer would read a permanently blank strip as a telemetry outage.
 *    Absence has a syntax (omit the key); a name has to resolve.
 *
 * All-or-nothing: any problem returns `{ profile: null, problems }`. A v2
 * document is never half-applied (spec §2c, `profile/unsupported-version`).
 *
 * Pure module: no fetch, no React, no store. The loader
 * (`data/profileLoader.ts`) owns transport; `data/channelResolver.ts` owns the
 * active-profile singleton the console reads.
 */
import type { ChannelDef, ChannelExtractor, ChannelProvenance, StripLimits, StripRange } from '../types/channels';
import type { SpacecraftModel } from '../types/satellite';
import { CHANNEL_EXTRACTORS } from './channelCatalog';
import {
  SUPPORTED_FAULT_TYPES,
  normalizeFaultType,
  type SupportedFaultType,
} from '@shared/faultNames';
import { MAX_INJECT_INTENSITY, MIN_INJECT_INTENSITY } from '../scenarios/faultRouting';
import { validateTleChecksum } from '@shared/tleRegistry';

/** The only schema this build understands. Exact integer match, else refuse. */
export const PROFILE_SCHEMA_VERSION = 1;

/** Channel id / profile id grammar (spec D2 schema). */
const ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

/**
 * Problem codes. The first six are pinned by the spike suite (spec §2c); the
 * rest are the structural guards the same section's reasoning requires and are
 * documented here so they are not mistaken for test surface.
 */
export type ProfileProblemCode =
  // ── pinned by tests/unit/g1SpacecraftProfile.test.ts ──
  | 'profile/unknown-extractor'
  | 'profile/duplicate-id'
  | 'profile/bad-range'
  | 'profile/bad-limits'
  | 'profile/unsupported-version'
  // ── structural guards (not pinned; see each emit site) ──
  | 'profile/invalid-document'
  | 'profile/bad-id'
  | 'profile/bad-name'
  | 'profile/no-channels'
  | 'profile/bad-channel'
  | 'profile/bad-nominal'
  | 'profile/bad-provenance'
  | 'profile/unknown-fault'
  | 'profile/bad-faults'
  // ── spacecraft block guards ──
  | 'profile/bad-spacecraft'
  | 'profile/bad-tle'
  // ── packets (G2) block guards ──
  | 'profile/bad-packets'
  | 'profile/bad-apid';

export interface ProfileProblem {
  code: ProfileProblemCode;
  /** Actionable text: names the channel id and/or the offending value. */
  message: string;
  /** Present when the problem is about one channel. */
  channelId?: string;
}

/** Parsed `faults:` block (spec D3). Absent block = today's full set. */
export interface ProfileFaultSelection {
  /** Subset of `SUPPORTED_FAULT_TYPES` this spacecraft admits. */
  readonly enabled: readonly SupportedFaultType[];
  /** Per-fault default intensity, clamped like `faultRouting.ts:48-52`. */
  readonly defaults: Readonly<Partial<Record<SupportedFaultType, number>>>;
}

/** Packet type enum admitted by the `packets:` block (G2). */
export type ProfilePacketType = 'telemetry' | 'telecommand';

/** Secondary-header policy enum admitted by the `packets:` block (G2). */
export type ProfilePacketSecondaryHeader = 'none' | 'timecode' | 'ancillary' | 'both';

/**
 * User-data octets in every packet the inspector generates (G2). SINGLE
 * SOURCE OF TRUTH: the `ancillaryOctets` bound in `readPackets` below and
 * the modal's tick generator both read this one constant — if it changes,
 * the validator's bound and the generated frames move together, so an
 * at-max profile can never validate here and then overflow the 16-bit
 * Packet Data Length field (``secHdrLen + userDataLen - 1 ≤ 0xFFFF``) at
 * generation time, where the length bytes would mask silently.
 */
export const GENERATED_USER_DATA_OCTETS = 14;

/**
 * One compiled CCSDS APID-map entry (G2). `apidValue` is parsed ONCE from the
 * declaration's hex string (see `readPackets`) — consumers never re-parse.
 */
export interface ProfilePacketApid {
  /** APID name, as declared (dup name rejects the whole document). */
  readonly name: string;
  /** Numeric APID 0x000–0x7FE (0x7FF Idle is reserved; 0x800+ is out of range). */
  readonly apidValue: number;
  /** Hex-string spelling as declared (`^0x[0-9A-F]{3}$`), kept alongside the value. */
  readonly apid: string;
  /** Packet type bit: 'telemetry' (0) or 'telecommand' (1). */
  readonly type: ProfilePacketType;
  /** Secondary-header policy; drives the flag bit and secondary-header length. */
  readonly secondaryHeader: ProfilePacketSecondaryHeader;
  /** Ancillary octet count; defined iff `secondaryHeader` is 'ancillary' or 'both'. */
  readonly ancillaryOctets?: number;
}

/** The compiled `packets:` block (G2): the profile's APID map, in declaration order. */
export interface ProfilePacketTable {
  readonly apids: readonly ProfilePacketApid[];
}

export interface SpacecraftProfile {
  readonly id: string;
  readonly name: string;
  readonly schemaVersion: number;
  /** The channel def list, in profile order. Structurally `ChannelDef[]`. */
  readonly channels: readonly ChannelDef[];
  /**
   * Fault selection (spec D3). Parsed and validated only in v1 — the four
   * faults' physics stays in `sim/physicsEngine.ts`; a profile selects a
   * subset and supplies default intensities, it does not define behaviour.
   */
  readonly faults: ProfileFaultSelection;
  /**
   * Plain-data spacecraft model (G1 vertical slice): the orbit/identity block
   * a profile may name, or null when the document declares none — the shipped
   * profiles stay valid unchanged. This is the ONLY field allowed to cross to
   * the physics worker (via the existing `setSpacecraftModel` RPC): the profile
   * itself holds closures (extractors) and must never be posted.
   */
  readonly spacecraft: SpacecraftModel | null;
  /**
   * The profile's CCSDS packet (APID) map (G2), or null when the document
   * declares no `packets:` block — the shipped profiles stay valid unchanged
   * and the inspector falls back to its bundled default table. Plain data, no
   * closures, same plain-data discipline as `spacecraft`.
   */
  readonly packets: ProfilePacketTable | null;
  /** Look up a definition by channel id. Undefined for unknown ids. */
  getChannel(id: string): ChannelDef | undefined;
  /** True when the profile resolved an extractor for this channel. */
  isTelemetered(id: string): boolean;
  /** The shipped extractor this channel resolves to, if any. */
  getExtractor(id: string): ChannelExtractor | undefined;
}

export interface CompileProfileResult {
  profile: SpacecraftProfile | null;
  problems: ProfileProblem[];
}

/**
 * The named-extractor registry (spec D2 option a). It IS
 * `CHANNEL_EXTRACTORS` — not a copy — so the "two maps drift" hazard the
 * catalog header (`channelCatalog.ts:1-19`) exists to prevent cannot return:
 * a profile reference and a bundled lookup yield the same function object.
 * Names are the shipped channel ids, which makes the default profile a
 * mechanical re-serialisation of `CHANNEL_CATALOG`.
 */
export const PROFILE_EXTRACTOR_REGISTRY: Readonly<Record<string, ChannelExtractor>> =
  CHANNEL_EXTRACTORS;

/**
 * Prototype-safe registry lookup. Direct `record[name]` would resolve
 * `constructor` / `toString` through `Object.prototype` and hand back a
 * built-in function as if it were an extractor.
 */
export function getRegisteredExtractor(name: string): ChannelExtractor | undefined {
  return Object.prototype.hasOwnProperty.call(PROFILE_EXTRACTOR_REGISTRY, name)
    ? PROFILE_EXTRACTOR_REGISTRY[name]
    : undefined;
}

// ── small validators ─────────────────────────────────────────────────────────

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/**
 * Intensity sanitizer mirroring `sanitizeIntensity` in
 * `scenarios/faultRouting.ts:48-52` (not exported there, so the behaviour —
 * non-finite or non-positive => neutral 1.0, else clamp to the exported
 * [MIN_INJECT_INTENSITY, MAX_INJECT_INTENSITY] — is reproduced verbatim rather
 * than re-invented; the constants ARE imported so they cannot drift).
 */
function sanitizeIntensity(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  if (!Number.isFinite(n) || n <= 0) return 1.0;
  return Math.min(Math.max(n, MIN_INJECT_INTENSITY), MAX_INJECT_INTENSITY);
}

/**
 * Validate a `limits` mapping. The renderer derives amber from
 * warn..redline and red beyond it (`types/channels.ts:20-21`), so the bands
 * must be ordered: redlineLow <= warnLow <= warnHigh <= redlineHigh, with each
 * pair strictly ascending when both ends are declared. A crossed pair inverts
 * the derivation and paints a caution band red.
 */
function readLimits(raw: unknown, at: string, problems: ProfileProblem[], channelId: string): StripLimits | undefined {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) {
    problems.push({ code: 'profile/bad-limits', message: `${at}: limits must be a mapping`, channelId });
    return undefined;
  }
  const keys = ['warnLow', 'warnHigh', 'redlineLow', 'redlineHigh'] as const;
  const out: StripLimits = {};
  let ok = true;
  for (const key of keys) {
    const value = raw[key];
    if (value === undefined) continue;
    if (!isFiniteNumber(value)) {
      problems.push({ code: 'profile/bad-limits', message: `${at}: limits.${key} must be a finite number`, channelId });
      ok = false;
      continue;
    }
    out[key] = value;
  }
  if (!ok) return undefined;
  // Bands must nest: redlineLow <= warnLow <= warnHigh <= redlineHigh.
  // A crossed pair inverts the amber/red derivation (`types/channels.ts:20-21`).
  const { warnLow, warnHigh, redlineLow, redlineHigh } = out;
  const crossed: string[] = [];
  if (warnLow !== undefined && warnHigh !== undefined && warnLow >= warnHigh) crossed.push('warnLow >= warnHigh');
  if (redlineLow !== undefined && redlineHigh !== undefined && redlineLow >= redlineHigh) crossed.push('redlineLow >= redlineHigh');
  if (redlineLow !== undefined && warnLow !== undefined && warnLow < redlineLow) crossed.push('warnLow below redlineLow');
  if (warnHigh !== undefined && redlineHigh !== undefined && warnHigh > redlineHigh) crossed.push('warnHigh beyond redlineHigh');
  if (crossed.length > 0) {
    problems.push({
      code: 'profile/bad-limits',
      message: `${at}: limits invert the caution/redline bands (${crossed.join(', ')})`,
      channelId,
    });
    return undefined;
  }
  return out;
}

function readRange(raw: unknown, at: string, problems: ProfileProblem[], channelId: string): StripRange | undefined {
  if (!isPlainObject(raw) || !isFiniteNumber(raw.min) || !isFiniteNumber(raw.max)) {
    problems.push({ code: 'profile/bad-range', message: `${at}: range.min and range.max must both be finite numbers`, channelId });
    return undefined;
  }
  if (!(raw.min < raw.max)) {
    problems.push({
      code: 'profile/bad-range',
      message: `${at}: range.min (${raw.min}) must be less than range.max (${raw.max}); the strip would render an empty plot`,
      channelId,
    });
    return undefined;
  }
  return { min: raw.min, max: raw.max };
}

// ── compile ──────────────────────────────────────────────────────────────────

/**
 * Compile a parsed profile document (the caller owns YAML parsing) into a
 * `SpacecraftProfile`. Any problem rejects the WHOLE document.
 */
export function compileSpacecraftProfile(raw: unknown): CompileProfileResult {
  const problems: ProfileProblem[] = [];
  const reject = (): CompileProfileResult => ({ profile: null, problems });

  if (!isPlainObject(raw)) {
    problems.push({ code: 'profile/invalid-document', message: 'profile root must be a YAML mapping' });
    return reject();
  }

  // ── schemaVersion: exact integer match. A v2 document must not be
  // half-applied by a v1 build (spec §2c).
  const version = raw.schemaVersion;
  if (typeof version !== 'number' || !Number.isInteger(version) || version !== PROFILE_SCHEMA_VERSION) {
    problems.push({
      code: 'profile/unsupported-version',
      message: `unsupported schemaVersion ${JSON.stringify(version)}; this build supports ${PROFILE_SCHEMA_VERSION}`,
    });
    return reject();
  }

  // ── identity
  const id = raw.id;
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
    problems.push({
      code: 'profile/bad-id',
      message: `id ${JSON.stringify(id)} must match ${ID_PATTERN}`,
    });
  }
  const name = raw.name;
  if (!isNonEmptyString(name)) {
    problems.push({ code: 'profile/bad-name', message: 'name must be a non-empty string' });
  }

  // ── channels
  const rawChannels = raw.channels;
  if (!Array.isArray(rawChannels) || rawChannels.length === 0) {
    problems.push({ code: 'profile/no-channels', message: 'channels must be a non-empty array' });
    return reject();
  }

  const defs: ChannelDef[] = [];
  const extractors = new Map<string, ChannelExtractor>();
  const seen = new Set<string>();

  rawChannels.forEach((rawChannel, index) => {
    if (!isPlainObject(rawChannel)) {
      problems.push({ code: 'profile/bad-channel', message: `channel #${index + 1} must be a mapping` });
      return;
    }
    const channelIdRaw = rawChannel.id;
    if (typeof channelIdRaw !== 'string' || channelIdRaw === '') {
      problems.push({ code: 'profile/bad-channel', message: `channel #${index + 1} has no id` });
      return;
    }
    const channelId = channelIdRaw;
    const at = `channel "${channelId}"`;

    // getChannel is a first-match lookup, so a duplicate silently hides the
    // second definition (spec §2c → profile/duplicate-id).
    if (seen.has(channelId)) {
      problems.push({ code: 'profile/duplicate-id', message: `duplicate channel id "${channelId}"`, channelId });
      return;
    }
    seen.add(channelId);

    const problemsBefore = problems.length;

    const title = rawChannel.title;
    if (!isNonEmptyString(title)) {
      problems.push({ code: 'profile/bad-channel', message: `${at}: title must be a non-empty string`, channelId });
    }
    // unit is REQUIRED but may be "" (the catalog has three: gnc-st1-lock,
    // ttc-lock, comms-ber). A missing key is a different thing from an empty
    // unit, so presence is checked explicitly.
    const unit = rawChannel.unit;
    if (typeof unit !== 'string') {
      problems.push({ code: 'profile/bad-channel', message: `${at}: unit must be a string (use "" for a unitless channel)`, channelId });
    }

    const range = readRange(rawChannel.range, at, problems, channelId);
    const limits = readLimits(rawChannel.limits, at, problems, channelId);

    let nominalValue: number | undefined;
    if (rawChannel.nominalValue !== undefined) {
      if (!isFiniteNumber(rawChannel.nominalValue)) {
        problems.push({ code: 'profile/bad-nominal', message: `${at}: nominalValue must be a finite number`, channelId });
      } else if (range && (rawChannel.nominalValue < range.min || rawChannel.nominalValue > range.max)) {
        problems.push({
          code: 'profile/bad-nominal',
          message: `${at}: nominalValue ${rawChannel.nominalValue} is outside range [${range.min}, ${range.max}]`,
          channelId,
        });
      } else {
        nominalValue = rawChannel.nominalValue;
      }
    }

    // ── provenance: ABSENT is legal (undeclared — every shipped def); PRESENT
    // must be a `ChannelProvenance` member, else the whole document is
    // rejected. A typo here must not silently degrade to "measured": the
    // field exists so a customer validating the twin can tell a sensed value
    // from a model estimate, and a silent default would recreate exactly the
    // conflation it was added to remove. Metadata only — the extractor
    // resolution below is untouched.
    let provenance: ChannelProvenance | undefined;
    if (rawChannel.provenance !== undefined) {
      if (
        rawChannel.provenance === 'measured' ||
        rawChannel.provenance === 'estimated' ||
        rawChannel.provenance === 'predicted'
      ) {
        provenance = rawChannel.provenance;
      } else {
        problems.push({
          code: 'profile/bad-provenance',
          message: `${at}: provenance ${JSON.stringify(rawChannel.provenance)} is not a known provenance; supported: measured, estimated, predicted`,
          channelId,
        });
      }
    }

    // ── extractor: ABSENT is legal NO DATA; PRESENT must resolve.
    const rawExtractor = rawChannel.extractor;
    if (rawExtractor !== undefined) {
      if (typeof rawExtractor !== 'string' || rawExtractor === '') {
        problems.push({
          code: 'profile/unknown-extractor',
          message: `${at}: empty extractor name — omit the key to declare a deliberately untelemetered channel`,
          channelId,
        });
      } else {
        const extract = getRegisteredExtractor(rawExtractor);
        if (!extract) {
          problems.push({
            code: 'profile/unknown-extractor',
            message: `${at}: extractor "${rawExtractor}" is not a shipped extractor`,
            channelId,
          });
        } else {
          extractors.set(channelId, extract);
        }
      }
    }

    if (problems.length !== problemsBefore || range === undefined) return;

    const def: ChannelDef = { id: channelId, title: title as string, unit: unit as string, range };
    if (limits !== undefined) def.limits = limits;
    if (nominalValue !== undefined) def.nominalValue = nominalValue;
    if (provenance !== undefined) def.provenance = provenance;
    defs.push(def);
  });

  // ── faults (spec D3): a SELECTION, never physics. Absent block = all four,
  // which is today's behaviour.
  const faults = readFaults(raw.faults, problems);

  // ── spacecraft: an OPTIONAL plain-data model. Absent block = null, which
  // keeps both shipped YAMLs valid unchanged; a present block is validated
  // strictly and any problem rejects the whole document (all-or-nothing).
  const spacecraft = readSpacecraft(raw.spacecraft, problems);

  // ── packets (G2): an OPTIONAL CCSDS APID map. Absent block = null (the
  // inspector's bundled default); present block strictly validated, any
  // problem rejects the whole document (all-or-nothing, same as spacecraft).
  const packets = readPackets(raw.packets, problems);

  if (problems.length > 0) return reject();

  const byId = new Map(defs.map((def) => [def.id, def] as const));
  const profile: SpacecraftProfile = {
    id: id as string,
    name: name as string,
    schemaVersion: PROFILE_SCHEMA_VERSION,
    channels: defs,
    faults,
    spacecraft,
    packets,
    getChannel: (channelId) => byId.get(channelId),
    isTelemetered: (channelId) => extractors.has(channelId),
    getExtractor: (channelId) => extractors.get(channelId),
  };
  return { profile, problems };
}

/**
 * Parse the optional `faults:` block. Unknown names are `profile/unknown-fault`
 * rather than a silent drop: an instructor rehearsing a fault must not have it
 * quietly disabled by a typo (spec §3).
 */
function readFaults(raw: unknown, problems: ProfileProblem[]): ProfileFaultSelection {
  const all: readonly SupportedFaultType[] = SUPPORTED_FAULT_TYPES;
  if (raw === undefined) return { enabled: all, defaults: {} };
  if (!isPlainObject(raw)) {
    problems.push({ code: 'profile/bad-faults', message: 'faults must be a mapping with optional enabled/defaults keys' });
    return { enabled: all, defaults: {} };
  }

  let enabled: SupportedFaultType[] = [...all];
  const rawEnabled = raw.enabled;
  if (rawEnabled !== undefined) {
    if (!Array.isArray(rawEnabled)) {
      problems.push({ code: 'profile/bad-faults', message: 'faults.enabled must be an array of fault names' });
    } else {
      const selected: SupportedFaultType[] = [];
      for (const entry of rawEnabled) {
        const normalized = normalizeFaultType(entry);
        if (!normalized) {
          problems.push({
            code: 'profile/unknown-fault',
            message: `faults.enabled names unknown fault ${JSON.stringify(entry)}; supported: ${SUPPORTED_FAULT_TYPES.join(', ')}`,
          });
        } else if (!selected.includes(normalized)) {
          selected.push(normalized);
        }
      }
      enabled = selected;
    }
  }

  const defaults: Partial<Record<SupportedFaultType, number>> = {};
  const rawDefaults = raw.defaults;
  if (rawDefaults !== undefined) {
    if (!isPlainObject(rawDefaults)) {
      problems.push({ code: 'profile/bad-faults', message: 'faults.defaults must be a mapping of fault name to intensity' });
    } else {
      for (const [key, value] of Object.entries(rawDefaults)) {
        const normalized = normalizeFaultType(key);
        if (!normalized) {
          problems.push({
            code: 'profile/unknown-fault',
            message: `faults.defaults names unknown fault ${JSON.stringify(key)}; supported: ${SUPPORTED_FAULT_TYPES.join(', ')}`,
          });
          continue;
        }
        defaults[normalized] = sanitizeIntensity(value);
      }
    }
  }

  return { enabled, defaults };
}

/**
 * The `SpacecraftModel.category` union (`types/satellite.ts:64`). The type
 * comment warns it cannot be used as a closed discriminator, but a profile
 * document is untyped user input: a customer string outside this set cannot
 * be coerced to a member, so the whole profile is REJECTED (spec asks for a
 * clear profile/* code, all-or-nothing) rather than silently defaulting.
 */
const SPACECRAFT_CATEGORIES: readonly SpacecraftModel['category'][] = [
  '16U CubeSat',
  '100kg MicroSat',
  '500kg SmallSat',
  'GEO ComSat',
];

/** The `SpacecraftModel.busType` union (`types/satellite.ts:65`). */
const SPACECRAFT_BUS_TYPES: readonly SpacecraftModel['busType'][] = [
  'Pixxel Firefly Class',
  'GalaxEye OptoSAR Class',
  'Dhruva P-30 Platform',
  'ISRO IMS-1 Class',
];

/** Plausible LEO bounds for a customer orbit. Anything outside is a typo
 *  (e.g. feet, or a missing digit), not a spacecraft this twin can fly. */
const MIN_ORBIT_ALTITUDE_KM = 150;
const MAX_ORBIT_ALTITUDE_KM = 40000;

function requireFiniteNumber(
  value: unknown,
  key: string,
  problems: ProfileProblem[],
): number | null {
  if (!isFiniteNumber(value)) {
    problems.push({
      code: 'profile/bad-spacecraft',
      message: `spacecraft.${key} must be a finite number, got ${JSON.stringify(value)}`,
    });
    return null;
  }
  return value;
}

function requireNonEmptyString(
  value: unknown,
  key: string,
  problems: ProfileProblem[],
): string | null {
  if (!isNonEmptyString(value)) {
    problems.push({
      code: 'profile/bad-spacecraft',
      message: `spacecraft.${key} must be a non-empty string`,
    });
    return null;
  }
  return value;
}

/**
 * Parse the optional `spacecraft:` block into a PLAIN-DATA `SpacecraftModel`
 * subset (G1 vertical slice). Mirrors `readFaults`: absent block → null (the
 * shipped profiles compile unchanged); a present block is validated strictly
 * and ANY problem rejects the whole document, matching the compiler's
 * all-or-nothing discipline — a bad TLE or a nonsensical altitude must not
 * silently degrade to "keep driving the old vehicle".
 *
 * Only fields the twin consumes are carried: identity/display (id, name,
 * category, busType, massKg, primaryMission, payloadType) plus the orbit the
 * propagator flies (orbitAltitudeKm, inclinationDeg, orbitalPeriodMin,
 * tleLine1/2). The result is plain data — no closures — so it (and only it)
 * may cross the worker boundary via the existing `setSpacecraftModel` RPC.
 */
function readSpacecraft(raw: unknown, problems: ProfileProblem[]): SpacecraftModel | null {
  if (raw === undefined) return null;
  if (!isPlainObject(raw)) {
    problems.push({
      code: 'profile/bad-spacecraft',
      message: 'spacecraft must be a mapping with id/name/category/busType/massKg/orbitAltitudeKm/inclinationDeg/primaryMission/payloadType and optional orbitalPeriodMin/tleLine1/tleLine2',
    });
    return null;
  }

  const before = problems.length;

  const id = requireNonEmptyString(raw.id, 'id', problems);
  const name = requireNonEmptyString(raw.name, 'name', problems);
  const primaryMission = requireNonEmptyString(raw.primaryMission, 'primaryMission', problems);
  const payloadType = requireNonEmptyString(raw.payloadType, 'payloadType', problems);

  let category: SpacecraftModel['category'] | null = null;
  const rawCategory = raw.category;
  if (typeof rawCategory === 'string' && (SPACECRAFT_CATEGORIES as readonly string[]).includes(rawCategory)) {
    category = rawCategory as SpacecraftModel['category'];
  } else {
    problems.push({
      code: 'profile/bad-spacecraft',
      message: `spacecraft.category ${JSON.stringify(rawCategory)} is not a known category; supported: ${SPACECRAFT_CATEGORIES.join(', ')}`,
    });
  }

  let busType: SpacecraftModel['busType'] | null = null;
  const rawBusType = raw.busType;
  if (typeof rawBusType === 'string' && (SPACECRAFT_BUS_TYPES as readonly string[]).includes(rawBusType)) {
    busType = rawBusType as SpacecraftModel['busType'];
  } else {
    problems.push({
      code: 'profile/bad-spacecraft',
      message: `spacecraft.busType ${JSON.stringify(rawBusType)} is not a known bus type; supported: ${SPACECRAFT_BUS_TYPES.join(', ')}`,
    });
  }

  const massKg = requireFiniteNumber(raw.massKg, 'massKg', problems);
  if (massKg !== null && massKg <= 0) {
    problems.push({
      code: 'profile/bad-spacecraft',
      message: `spacecraft.massKg must be positive, got ${massKg}`,
    });
  }

  const orbitAltitudeKm = requireFiniteNumber(raw.orbitAltitudeKm, 'orbitAltitudeKm', problems);
  if (
    orbitAltitudeKm !== null &&
    (orbitAltitudeKm < MIN_ORBIT_ALTITUDE_KM || orbitAltitudeKm > MAX_ORBIT_ALTITUDE_KM)
  ) {
    problems.push({
      code: 'profile/bad-spacecraft',
      message: `spacecraft.orbitAltitudeKm ${orbitAltitudeKm} is outside the plausible range ${MIN_ORBIT_ALTITUDE_KM}..${MAX_ORBIT_ALTITUDE_KM} km`,
    });
  }

  const inclinationDeg = requireFiniteNumber(raw.inclinationDeg, 'inclinationDeg', problems);
  if (inclinationDeg !== null && (inclinationDeg < 0 || inclinationDeg > 180)) {
    problems.push({
      code: 'profile/bad-spacecraft',
      message: `spacecraft.inclinationDeg ${inclinationDeg} is outside 0..180`,
    });
  }

  let orbitalPeriodMin: number | undefined;
  if (raw.orbitalPeriodMin !== undefined) {
    const period = requireFiniteNumber(raw.orbitalPeriodMin, 'orbitalPeriodMin', problems);
    if (period !== null) {
      if (period <= 0) {
        problems.push({
          code: 'profile/bad-spacecraft',
          message: `spacecraft.orbitalPeriodMin must be positive, got ${period}`,
        });
      } else {
        orbitalPeriodMin = period;
      }
    }
  }

  // TLEs are optional as a PAIR: one line without the other is a truncated
  // element set, and a checksum failure means the propagator would fly
  // corrupt elements — reject the whole profile (profile/bad-tle).
  let tleLine1: string | undefined;
  let tleLine2: string | undefined;
  const hasLine1 = raw.tleLine1 !== undefined;
  const hasLine2 = raw.tleLine2 !== undefined;
  if (hasLine1 !== hasLine2) {
    problems.push({
      code: 'profile/bad-tle',
      message: 'spacecraft.tleLine1 and spacecraft.tleLine2 must be declared together',
    });
  } else if (hasLine1) {
    if (!isNonEmptyString(raw.tleLine1)) {
      problems.push({ code: 'profile/bad-tle', message: 'spacecraft.tleLine1 must be a non-empty string' });
    } else if (!validateTleChecksum(raw.tleLine1)) {
      problems.push({
        code: 'profile/bad-tle',
        message: 'spacecraft.tleLine1 fails the NORAD checksum — the element set is corrupt',
      });
    } else {
      tleLine1 = raw.tleLine1;
    }
    if (!isNonEmptyString(raw.tleLine2)) {
      problems.push({ code: 'profile/bad-tle', message: 'spacecraft.tleLine2 must be a non-empty string' });
    } else if (!validateTleChecksum(raw.tleLine2)) {
      problems.push({
        code: 'profile/bad-tle',
        message: 'spacecraft.tleLine2 fails the NORAD checksum — the element set is corrupt',
      });
    } else {
      tleLine2 = raw.tleLine2;
    }
  }

  if (problems.length !== before) return null;

  const model: SpacecraftModel = {
    id: id as string,
    name: name as string,
    category: category as SpacecraftModel['category'],
    busType: busType as SpacecraftModel['busType'],
    massKg: massKg as number,
    orbitAltitudeKm: orbitAltitudeKm as number,
    inclinationDeg: inclinationDeg as number,
    primaryMission: primaryMission as string,
    payloadType: payloadType as string,
  };
  if (orbitalPeriodMin !== undefined) model.orbitalPeriodMin = orbitalPeriodMin;
  if (tleLine1 !== undefined) model.tleLine1 = tleLine1;
  if (tleLine2 !== undefined) model.tleLine2 = tleLine2;
  return model;
}

// ── packets (G2): the CCSDS APID map ─────────────────────────────────────────

/**
 * APID hex grammar (G2): `^0x[0-9A-F]{3}$` only, and a STRING only. Lowercase
 * (`0x0a1`), an integer (`257`), or any other spelling rejects — a hand-written
 * YAML map with one canonical spelling cannot be grepped two ways. Parsed once
 * in `readPackets`; consumers read `apidValue`.
 */
const APID_HEX_PATTERN = /^0x[0-9A-F]{3}$/;

const PACKET_TYPES: readonly ProfilePacketType[] = ['telemetry', 'telecommand'];
const PACKET_SECONDARY_HEADERS: readonly ProfilePacketSecondaryHeader[] = [
  'none',
  'timecode',
  'ancillary',
  'both',
];

/** CCSDS 133.0-B-2: 0x7FF is the Idle packet APID; 11 bits cap a real APID. */
const APID_IDLE_VALUE = 0x7ff;
const APID_MAX_VALUE = 0x7fe;

/**
 * Parse the optional `packets:` block into a plain-data `ProfilePacketTable`
 * (G2). Mirrors `readSpacecraft`: absent block → null (the inspector's bundled
 * default table, byte-identical to today); a present block is validated
 * strictly and ANY problem rejects the whole document (all-or-nothing) —
 * a bad APID or an unknown enum in an APID map must not silently degrade to
 * the default table, or the operator would inspect the wrong spacecraft's
 * packets believing they are theirs.
 *
 * Block shape: `packets` is a mapping with an `apids` array; each entry is a
 * mapping with `name`, `apid` (hex string), `type`, `secondaryHeader`, and
 * `ancillaryOctets` (required iff `secondaryHeader` is 'ancillary' or 'both',
 * forbidden otherwise). Plain data only — no closures.
 */
function readPackets(raw: unknown, problems: ProfileProblem[]): ProfilePacketTable | null {
  if (raw === undefined) return null;
  if (!isPlainObject(raw)) {
    problems.push({
      code: 'profile/bad-packets',
      message: 'packets must be a mapping with an apids array',
    });
    return null;
  }
  const rawApids = raw.apids;
  if (!Array.isArray(rawApids) || rawApids.length === 0) {
    problems.push({
      code: 'profile/bad-packets',
      message: 'packets.apids must be a non-empty array',
    });
    return null;
  }

  const before = problems.length;
  const apids: ProfilePacketApid[] = [];
  const seenNames = new Map<string, number>();
  const seenValues = new Map<number, string>();

  rawApids.forEach((entry, index) => {
    const at = `packets.apids #${index + 1}`;
    if (!isPlainObject(entry)) {
      problems.push({ code: 'profile/bad-packets', message: `${at} must be a mapping` });
      return;
    }

    const entryBefore = problems.length;

    // ── name: non-empty string, dup name rejects (a name is the operator's
    // handle on the packet; two entries claiming it would mislabel one).
    let name: string | null = null;
    if (!isNonEmptyString(entry.name)) {
      problems.push({
        code: 'profile/bad-packets',
        message: `${at}: name must be a non-empty string`,
      });
    } else {
      name = entry.name;
      if (seenNames.has(name)) {
        problems.push({
          code: 'profile/bad-apid',
          message: `${at}: duplicate packet name "${name}" (first declared at packets.apids #${seenNames.get(name)})`,
        });
      } else {
        seenNames.set(name, index + 1);
      }
    }

    // ── apid: hex STRING only (^0x[0-9A-F]{3}$); parsed ONCE here.
    let apidValue: number | null = null;
    const rawApid = entry.apid;
    if (typeof rawApid !== 'string' || !APID_HEX_PATTERN.test(rawApid)) {
      problems.push({
        code: 'profile/bad-apid',
        message: `${at}: apid ${JSON.stringify(rawApid)} must be a hex string matching ^0x[0-9A-F]{3}$`,
      });
    } else {
      const value = Number.parseInt(rawApid.slice(2), 16);
      if (value === APID_IDLE_VALUE) {
        problems.push({
          code: 'profile/bad-apid',
          message: `${at}: apid ${rawApid} is the CCSDS Idle packet APID (0x7FF, reserved) and cannot name a packet`,
        });
      } else if (value > APID_MAX_VALUE) {
        problems.push({
          code: 'profile/bad-apid',
          message: `${at}: apid ${rawApid} is outside the 11-bit APID range 0x000..0x7FE`,
        });
      } else if (seenValues.has(value)) {
        problems.push({
          code: 'profile/bad-apid',
          message: `${at}: duplicate APID ${rawApid} (already claimed by "${seenValues.get(value)}")`,
        });
      } else {
        apidValue = value;
        seenValues.set(value, name ?? at);
      }
    }

    // ── type enum: unknown rejects naming the supported set.
    let type: ProfilePacketType | null = null;
    const rawType = entry.type;
    if (typeof rawType === 'string' && (PACKET_TYPES as readonly string[]).includes(rawType)) {
      type = rawType as ProfilePacketType;
    } else {
      problems.push({
        code: 'profile/bad-packets',
        message: `${at}: type ${JSON.stringify(rawType)} is not a known packet type; supported: ${PACKET_TYPES.join(', ')}`,
      });
    }

    // ── secondaryHeader enum: unknown rejects naming the supported set.
    let secondaryHeader: ProfilePacketSecondaryHeader | null = null;
    const rawSecHdr = entry.secondaryHeader;
    if (
      typeof rawSecHdr === 'string' &&
      (PACKET_SECONDARY_HEADERS as readonly string[]).includes(rawSecHdr)
    ) {
      secondaryHeader = rawSecHdr as ProfilePacketSecondaryHeader;
    } else {
      problems.push({
        code: 'profile/bad-packets',
        message: `${at}: secondaryHeader ${JSON.stringify(rawSecHdr)} is not a known secondary-header policy; supported: ${PACKET_SECONDARY_HEADERS.join(', ')}`,
      });
    }

    // ── ancillaryOctets: required iff ancillary|both, forbidden otherwise.
    // In the required branch it must also be ≥ 1 (a 0-octet secondary header
    // with flag 1 is byte-identical to `none` except the flag) and bounded
    // so the generated frame's packet-data-length field fits its 16 bits:
    // secHdrLen + userDataLen - 1 ≤ 0xFFFF. The user-data length is the
    // shared GENERATED_USER_DATA_OCTETS constant (14 today) — the SAME value
    // the inspector's tick generator emits — so secHdrLen ≤ 65522 with it:
    // ancillary ≤ 65522 for ancillary-only, ≤ 65516 when a 6-octet time code
    // is also present (`both`). Unbounded, a huge value would overflow the
    // length field (≥65523) or hang the tab generating giant frames.
    let ancillaryOctets: number | undefined;
    if (secondaryHeader !== null) {
      const needsAncillary = secondaryHeader === 'ancillary' || secondaryHeader === 'both';
      const rawAncillary = entry.ancillaryOctets;
      if (needsAncillary) {
        if (rawAncillary === undefined) {
          problems.push({
            code: 'profile/bad-packets',
            message: `${at}: ancillaryOctets is required when secondaryHeader is '${secondaryHeader}'`,
          });
        } else if (!Number.isInteger(rawAncillary) || (rawAncillary as number) < 1) {
          problems.push({
            code: 'profile/bad-packets',
            message: `${at}: ancillaryOctets must be a positive integer (at least 1) when secondaryHeader is '${secondaryHeader}', got ${JSON.stringify(rawAncillary)}`,
          });
        } else {
          const timecodeOctets = secondaryHeader === 'both' ? 6 : 0;
          const maxAncillaryOctets = 0xffff + 1 - GENERATED_USER_DATA_OCTETS - timecodeOctets;
          if ((rawAncillary as number) > maxAncillaryOctets) {
            problems.push({
              code: 'profile/bad-packets',
              message: `${at}: ancillaryOctets ${rawAncillary} exceeds the CCSDS packet data length field (secondary header ${timecodeOctets + (rawAncillary as number)} + user data ${GENERATED_USER_DATA_OCTETS} - 1 must be <= 65535; maximum ancillaryOctets for secondaryHeader '${secondaryHeader}' is ${maxAncillaryOctets})`,
            });
          } else {
            ancillaryOctets = rawAncillary as number;
          }
        }
      } else if (rawAncillary !== undefined) {
        problems.push({
          code: 'profile/bad-packets',
          message: `${at}: ancillaryOctets is forbidden when secondaryHeader is '${secondaryHeader}' (it is required only for ancillary/both)`,
        });
      }
    }

    if (problems.length !== entryBefore || name === null || apidValue === null || type === null || secondaryHeader === null) {
      return;
    }

    const apidEntry: ProfilePacketApid = {
      name,
      apidValue,
      apid: rawApid as string,
      type,
      secondaryHeader,
      ...(ancillaryOctets !== undefined ? { ancillaryOctets } : {}),
    };
    apids.push(apidEntry);
  });

  if (problems.length !== before) return null;
  return { apids };
}
