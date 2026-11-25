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
import type { ChannelDef, ChannelExtractor, StripLimits, StripRange } from '../types/channels';
import { CHANNEL_EXTRACTORS } from './channelCatalog';
import {
  SUPPORTED_FAULT_TYPES,
  normalizeFaultType,
  type SupportedFaultType,
} from '@shared/faultNames';
import { MAX_INJECT_INTENSITY, MIN_INJECT_INTENSITY } from '../scenarios/faultRouting';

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
  | 'profile/unknown-fault'
  | 'profile/bad-faults';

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
    defs.push(def);
  });

  // ── faults (spec D3): a SELECTION, never physics. Absent block = all four,
  // which is today's behaviour.
  const faults = readFaults(raw.faults, problems);

  if (problems.length > 0) return reject();

  const byId = new Map(defs.map((def) => [def.id, def] as const));
  const profile: SpacecraftProfile = {
    id: id as string,
    name: name as string,
    schemaVersion: PROFILE_SCHEMA_VERSION,
    channels: defs,
    faults,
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
