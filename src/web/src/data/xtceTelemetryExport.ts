/**
 * G6 step 1 — dictionary-only XTCE telemetry export.
 *
 * Claim wording (honesty rule): based on XTCE 1.2 (ParameterTypeSet/ParameterSet
 * subset). This module never claims XTCE compliance. It emits exactly one
 * SpaceSystem with a TelemetryMetaData dictionary — no containers, no
 * DataEncoding, no calibrators, no DefaultValue — and the gaps are stated
 * once here in {@link XTCE_UNSUPPORTED_NOTE}, which is also carried into
 * every generated document as an XML comment and returned to the caller as
 * `unsupported`, following the `components/ccsds/ccsdsFrameRules.ts` precedent
 * (the fixed constraint constants at the end of that file exist so modal copy
 * and tests share a single source; this module's note plays the same role).
 *
 * WHAT IS EMITTED
 * ---------------
 *   SpaceSystem[name]
 *     TelemetryMetaData
 *       ParameterTypeSet: one FloatType per channel, named after the channel
 *         id, carrying UnitType when the channel unit is non-empty (sanitised
 *         per UNIT_TYPE_MAP below — OrbitDeck units like "°C"/"deg/s" are not
 *         portable XTCE unit names), ValidRange from the channel's plot
 *         `range`, and one Alarms element per static threshold limit
 *         (warn → warning, redline → critical).
 *       ParameterSet: one Parameter per channel — name = channel id,
 *         description = channel title, ParameterTypeRef = the FloatType.
 *
 * Every channel is emitted, including dark channels with no extractor: a
 * dictionary entry states what a value would mean, not whether the twin
 * currently produces it, so dropping dark channels would misdescribe the
 * database. They appear as unreferenced parameters (no container references
 * them — there are no containers at all in this subset).
 *
 * WHAT IS DELIBERATELY NOT EMITTED (see XTCE_UNSUPPORTED_NOTE)
 * -----------------------------------------------------------
 *   - ContainerSet / containers: no packet layout is known, so no parameter
 *     is placed in a frame. Inventing a layout would be fabrication.
 *   - DataEncoding: the on-wire encoding (size, byte order, signedness) is
 *     unknown for every channel; a FloatType without one is a dictionary
 *     type only, not a decoding.
 *   - Calibrators: no polynomial/exponential calibrators exist in the source
 *     data (`ChannelDef` has no calibrator field).
 *   - DefaultValue from nominalValue: `nominalValue` is a dashed green
 *     reference line on a strip chart, not a parameter default; mapping it
 *     to XTCE DefaultValue would invent semantics the source never had.
 *
 * EXTRATOR / PROVENANCE SIDE CHANNEL
 * ----------------------------------
 * Extractor names and provenance are OrbitDeck-internal concepts with no
 * XTCE 1.2 dictionary semantics for them. They are returned ONLY in the JSON
 * sidecar (`sidecar[channelId] = { extractor?, provenance? }`) and never
 * written into the XML — putting the extractor function name into a
 * description or annotation would let a downstream tool mistake an
 * implementation detail for wire-format metadata.
 *
 * VALID RANGE CAVEAT
 * ------------------
 * `ChannelDef.range` is the flight-rule PLOT domain (y axis of a strip
 * chart), not a warranted physical valid range. It is exported as ValidRange
 * because the plot domain is the only range the source declares, and it is
 * labelled as such in the note so a consumer does not read it as a sensor
 * specification.
 *
 * Pure function: no I/O, no DOM, no React. The caller owns any download UI
 * (none exists in this lane).
 */
import type { ChannelDef } from '../types/channels';

/** Options for {@link exportXtceTelemetryDictionary}. */
export interface XtceTelemetryExportOptions {
  /** SpaceSystem `name` attribute, emitted verbatim (XML-escaped). */
  spaceSystemName: string;
  /**
   * Resolve the extractor NAME for a channel id, or undefined when the
   * channel has no extractor (dark channel). The name is sidecar-only; it
   * never reaches the XML.
   */
  extractorNameFor: (id: string) => string | undefined;
}

/**
 * One sidecar entry: the OrbitDeck-internal metadata XTCE has no words for.
 * Both fields optional and emitted only when defined — a dark channel with
 * no declared provenance yields an empty object `{}`, which still records
 * that the channel was considered and found to have neither.
 */
export interface XtceSidecarEntry {
  extractor?: string;
  provenance?: string;
}

/** Result of {@link exportXtceTelemetryDictionary}. */
export interface XtceTelemetryExportResult {
  /** The generated XTCE document (well-formed XML, UTF-8 declaration). */
  xml: string;
  /** channel id → extractor/provenance, sidecar-only (never in the XML). */
  sidecar: Record<string, XtceSidecarEntry>;
  /** The unsupported list, verbatim {@link XTCE_UNSUPPORTED_NOTE}. */
  unsupported: readonly string[];
}

/**
 * G0/G1-style honesty note (ccsdsFrameRules precedent): the fixed list of
 * what this subset does not represent, stated once here so the XML comment,
 * the returned `unsupported` list and the tests all share one source.
 * Tests pin this string exactly — change it deliberately.
 */
export const XTCE_UNSUPPORTED_NOTE =
  'Telemetry dictionary based on XTCE 1.2 (ParameterTypeSet/ParameterSet subset; no containers, encodings, or calibrators). Not represented: containers (ContainerSet) and packet layout, DataEncoding (size/byte-order/signedness), calibrators, DefaultValue from nominalValue. ValidRange is the channel plot domain, not a warranted physical range. Extractor and provenance are sidecar-only and are not in this XML.';

/**
 * Unit sanitisation table. OrbitDeck display units are not portable XTCE
 * unit names: "°C" carries a degree sign a downstream dictionary may not
 * accept, "deg/s" packs a slope into one token, "%" is a bare symbol. Each
 * OrbitDeck unit maps to the XTCE UnitType text below (looked up after
 * trimming surrounding whitespace, with a case-insensitive fallback so
 * "hz"/"°c" map like their canonical spellings instead of leaking raw
 * display units downstream); a unit that is empty once trimmed omits
 * UnitType entirely (the three unitless shipped channels), and a unit with
 * no table entry passes through escaped-verbatim so a future profile unit
 * is visible rather than silently dropped — the golden tests pin every
 * unit actually shipped, so an unmapped unit appearing in a golden fails
 * loudly rather than passing through unnoticed. One carve-out: an UNMAPPED
 * unit containing a degree sign is refused with a throw, not passed
 * through — a raw degree sign in a dictionary is exactly the non-portable
 * spelling this table exists to prevent, and this pure function has no
 * warning channel, so loud is the available honest signal. The refusal
 * covers the look-alike glyphs too (U+2218 RING OPERATOR, U+02DA RING
 * ABOVE — review residual R6): they render as degree signs downstream
 * and must not leak into UnitType either.
 */
// A Map, not a record: a unit literally named "toString"/"constructor"/
// "__proto__" must miss the table and pass through verbatim, not walk the
// prototype chain into a function value.
const UNIT_TYPE_MAP: ReadonlyMap<string, string> = new Map<string, string>([
  ['°C', 'Cel'],
  ['%', 'Percent'],
  ['deg', 'deg'],
  ['deg/s', 'deg/s'],
  ['deg/hr', 'deg/hr'],
  ['rpm', 'rpm'],
  ['A', 'A'],
  ['V', 'V'],
  ['W', 'W'],
  ['dBm', 'dBm'],
  ['dB', 'dB'],
  ['kbps', 'kbps'],
  ['Mbps', 'Mbps'],
  ['Hz', 'Hz'],
  ['MHz', 'MHz'],
  ['km', 'km'],
  ['km/s', 'km/s'],
  ['Kp', 'Kp'],
  ['arcsec', 'arcsec'],
  ['nT', 'nT'],
  ['cps', 'cps'],
]);

/**
 * Case-insensitive fallback index over UNIT_TYPE_MAP. Built once from the
 * map's own keys, so the two can never drift; on a hypothetical key collision
 * differing only by case, the first-listed map entry wins (insertion order),
 * keeping lookups deterministic.
 */
const UNIT_TYPE_MAP_CASEFOLDED: ReadonlyMap<string, string> = (() => {
  const folded = new Map<string, string>();
  for (const [key, value] of UNIT_TYPE_MAP) {
    const lowered = key.toLowerCase();
    if (!folded.has(lowered)) folded.set(lowered, value);
  }
  return folded;
})();

/**
 * NCName gate for every name this exporter puts in an XML attribute
 * (FloatType/@name, Parameter/@name, the ParameterTypeRef TEXT, and the
 * derived alarm names — all of which embed the channel id). Channel ids
 * reach this module from the profile compiler, whose id rule ADMITS
 * leading-digit ids ("123-x") and hyphens; an NCName additionally forbids
 * leading digits/dots/hyphens and any whitespace/control, and XTCE schema
 * validation reads these names as NCNames, so a non-NCName id would export
 * schema-invalid XML silently. Refusing loudly (the fmtNum precedent —
 * this function throws on every unrepresentable input) moves the rejection
 * to the export boundary with a precise message instead of a downstream
 * tool's schema failure. `${id}Type` and the alarm-name derivations can
 * only repair a TRAILING position; they cannot fix a leading digit or
 * embedded space, so the id itself is what is gated.
 *
 * Deliberate exception: `spaceSystemName` (SpaceSystem/@name) is NOT gated.
 * XTCE types it as a free-form string (NameType), not an NCName, and callers
 * legitimately pass display labels ("OrbitDeckBundled", profile ids, even
 * '&'-bearing labels). It is XML-escaped like every other emitted value.
 *
 * The rest class also admits the XML 1.0 NCName extras Unicode's \p{L}/
 * \p{N} miss: U+00B7 MIDDLE DOT, U+0300–U+036F combining diacriticals
 * (a decomposed "é" id is a legal NCName), and U+203F–U+2040
 * connector punctuation (review residual R5). Only the REST position is
 * widened — these marks cannot start a name, exactly as in XML 1.0.
 */
const NCNAME_PATTERN = /^[\p{L}_][\p{L}\p{N}._\-·̀-ͯ‿-⁀]*$/u;

function assertNcName(channelId: string): void {
  if (!NCNAME_PATTERN.test(channelId)) {
    throw new Error(
      `xtceTelemetryExport: channel id "${channelId}" is not a valid NCName and cannot be emitted as an XTCE name`,
    );
  }
}

/**
 * The ONE escaping helper for every attribute and text node this module
 * writes. Escapes the five XML metacharacters; `&` first is unnecessary
 * with a single regex pass (each matched char is replaced independently),
 * which is exactly why one helper with one replace map is safer than
 * chained replaces. Titles are operator-authored text (a profile YAML file
 * a customer edits), so they are treated as adversarial input: every title,
 * name, unit and number passes through here.
 *
 * Two literal characters need more than the metacharacter map:
 *   - Tab/LF/CR as character references (&#9;/&#10;/&#13;). A literal
 *     tab/LF/CR inside an ATTRIBUTE value is normalised to a space by XML
 *     attribute-value normalisation, silently corrupting the title; a
 *     character reference is not normalised and round-trips exactly. In
 *     TEXT nodes the same encoding is harmless (parsers return the
 *     character), so one helper serves both contexts.
 *   - Characters outside the XML 1.0 Char production are REFUSED with a
 *     throw (same loud pattern as fmtNum): emitting one raw would produce a
 *     malformed document no parser can read. The check is code-point based
 *     (the `u` flag makes the iterator yield lone surrogates as single code
 *     units 0xD800–0xDFFF, which never match a legal range and so throw).
 */
function escapeXml(value: string): string {
  for (const ch of value) {
    const cp = ch.codePointAt(0) as number;
    const legal =
      cp === 0x9 || cp === 0xa || cp === 0xd ||
      (cp >= 0x20 && cp <= 0xd7ff) ||
      (cp >= 0xe000 && cp <= 0xfffd) ||
      (cp >= 0x10000 && cp <= 0x10ffff);
    if (!legal) {
      throw new Error(
        `xtceTelemetryExport: character U+${cp.toString(16).toUpperCase().padStart(4, '0')} is not representable in XML 1.0 and cannot be emitted as XTCE`,
      );
    }
  }
  return value.replace(/[&<>"'\t\n\r]/g, (ch) => {
    switch (ch) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '"': return '&quot;';
      case '\t': return '&#9;';
      case '\n': return '&#10;';
      case '\r': return '&#13;';
      default: return '&apos;';
    }
  });
}

/**
 * Format a finite number for an XML numeric attribute. `String(n)` uses the
 * shortest round-trip decimal (e.g. 0.0001, -60000), which is valid XTCE
 * double lexical form. Non-finite values would produce "Infinity"/"NaN" —
 * invalid — so they are refused loudly rather than emitted: a channel with
 * a non-finite range/limit is a corrupt definition, and a silent fallback
 * would misdescribe it. (Compiled profiles reject non-finite values at the
 * border; this guards direct programmatic callers.)
 */
function fmtNum(n: number): string {
  if (!Number.isFinite(n)) {
    throw new Error(`xtceTelemetryExport: non-finite numeric value ${String(n)} cannot be emitted as XTCE`);
  }
  return String(n);
}

/**
 * One Alarm element for one static threshold. `severity` is the XTCE
 * AlarmLevel enumeration spelling: warn thresholds → `warning`, redline
 * thresholds → `critical` (the same amber/red derivation `StripLimits`
 * documents: warn..redline = caution, beyond redline = critical).
 * `side` selects the threshold kind: a HighAlarm fires at/above its value,
 * a LowAlarm at/below it, mirroring how the strip chart derives its bands.
 */
function alarmLines(
  lines: string[],
  indent: string,
  channelId: string,
  kind: 'warning' | 'critical',
  side: 'High' | 'Low',
  value: number,
): void {
  lines.push(`${indent}<${side}Alarm name="${escapeXml(`${channelId}-${kind}-${side.toLowerCase()}`)}" level="${kind}">`);
  lines.push(`${indent}  <StaticAlarmCondition type="${side}">`);
  lines.push(`${indent}    <Value>${fmtNum(value)}</Value>`);
  lines.push(`${indent}  </StaticAlarmCondition>`);
  lines.push(`${indent}</${side}Alarm>`);
}

/**
 * Export a channel list as a dictionary-only XTCE 1.2 subset document.
 *
 * Deterministic: channels are emitted in input order, numbers via
 * `String(n)`, no timestamps, no randomness — the same input always yields
 * byte-identical XML, which is what the goldens under
 * `src/data/__fixtures__/xtce/` pin. Empty input yields a well-formed
 * document with empty ParameterTypeSet/ParameterSet.
 */
export function exportXtceTelemetryDictionary(
  channels: readonly ChannelDef[],
  opts: XtceTelemetryExportOptions,
): XtceTelemetryExportResult {
  // Null-prototype sidecar: an id of "__proto__" must land as a real key,
  // not invoke the Object.prototype setter and vanish.
  const sidecar: Record<string, XtceSidecarEntry> = Object.create(null) as Record<string, XtceSidecarEntry>;
  const seenIds = new Set<string>();
  const lines: string[] = [];

  lines.push('<?xml version="1.0" encoding="UTF-8"?>');
  // The unsupported note travels INSIDE every generated document (precedent:
  // the ccsdsFrameRules constants are rendered by the inspector surface that
  // consumes them). The note is a compile-time constant with no "--" and no
  // trailing "-", so it is safe verbatim inside an XML comment.
  lines.push(`<!-- ${XTCE_UNSUPPORTED_NOTE} -->`);
  lines.push(`<SpaceSystem name="${escapeXml(opts.spaceSystemName)}">`);
  lines.push('  <TelemetryMetaData>');
  lines.push('    <ParameterTypeSet>');

  for (const ch of channels) {
    if (seenIds.has(ch.id)) {
      throw new Error(`xtceTelemetryExport: duplicate channel id "${ch.id}" cannot be emitted as XTCE`);
    }
    seenIds.add(ch.id);
    assertNcName(ch.id);
    // fmtNum runs here (before any line for this channel) so a non-finite
    // bound is refused before a fragment is half-built.
    const rangeMin = fmtNum(ch.range.min);
    const rangeMax = fmtNum(ch.range.max);
    if (!(ch.range.min < ch.range.max)) {
      throw new Error(
        `xtceTelemetryExport: channel "${ch.id}" has inverted or empty range [${rangeMin}, ${rangeMax}] and cannot be emitted as XTCE`,
      );
    }
    const typeName = `${ch.id}Type`;
    const trimmedUnit = ch.unit.trim();
    // Exact match first, then case-insensitive ("hz" -> "Hz", "°c" -> "Cel").
    // A case-insensitive HIT means the unit is known, so the raw display
    // spelling (degree sign and all) never leaks through the fallback.
    let unit: string | undefined;
    if (trimmedUnit !== '') {
      unit = UNIT_TYPE_MAP.get(trimmedUnit) ?? UNIT_TYPE_MAP_CASEFOLDED.get(trimmedUnit.toLowerCase());
      if (unit === undefined) {
        // Degree-sign refusal (U+00B0), extended to the look-alike glyphs
        // U+2218 RING OPERATOR and U+02DA RING ABOVE (review residual R6):
        // all three render as a degree sign downstream, and all three are
        // exactly the non-portable spelling the map exists to prevent. A
        // unit that IS in the map ("°C" → Cel) never reaches this branch.
        if (trimmedUnit.includes('°') || trimmedUnit.includes('∘') || trimmedUnit.includes('˚')) {
          throw new Error(
            `xtceTelemetryExport: channel "${ch.id}" has unmapped unit "${trimmedUnit}" containing a degree sign and cannot be emitted as XTCE`,
          );
        }
        unit = trimmedUnit;
      }
    }
    lines.push(`      <FloatType name="${escapeXml(typeName)}">`);
    if (unit !== undefined) {
      lines.push(`        <UnitType>${escapeXml(unit)}</UnitType>`);
    }
    lines.push('        <ValidRange>');
    lines.push(`          <ValidRangeSet minInclusive="${rangeMin}" maxInclusive="${rangeMax}"/>`);
    lines.push('        </ValidRange>');
    const limits = ch.limits;
    if (limits) {
      // Bands must nest, not cross: warning inside critical inside range.
      // Each check runs only when both sides are declared.
      const crossed = (label: string): never => {
        throw new Error(`xtceTelemetryExport: channel "${ch.id}" has crossing ${label} limits and cannot be emitted as XTCE`);
      };
      if (limits.warnHigh !== undefined && limits.warnLow !== undefined && !(limits.warnLow < limits.warnHigh)) crossed('warning');
      if (limits.redlineHigh !== undefined && limits.redlineLow !== undefined && !(limits.redlineLow < limits.redlineHigh)) crossed('redline');
      if (limits.warnHigh !== undefined && limits.redlineHigh !== undefined && !(limits.redlineHigh > limits.warnHigh)) crossed('high warning/redline');
      if (limits.warnLow !== undefined && limits.redlineLow !== undefined && !(limits.redlineLow < limits.warnLow)) crossed('low warning/redline');
      // Cross-side bands must not overlap either: a value must never be
      // simultaneously warning and critical. warnHigh vs redlineLow: 50 is
      // both >= warnHigh(20) and <= redlineLow(80) in the reviewer example.
      if (limits.warnHigh !== undefined && limits.redlineLow !== undefined && !(limits.redlineLow < limits.warnHigh)) crossed('high warning/low redline');
      if (limits.warnLow !== undefined && limits.redlineHigh !== undefined && !(limits.redlineHigh > limits.warnLow)) crossed('low warning/high redline');
      if (limits.warnHigh !== undefined && !(limits.warnHigh <= ch.range.max)) crossed('warning-high/range');
      if (limits.warnLow !== undefined && !(limits.warnLow >= ch.range.min)) crossed('warning-low/range');
      if (limits.redlineHigh !== undefined && !(limits.redlineHigh <= ch.range.max)) crossed('redline-high/range');
      if (limits.redlineLow !== undefined && !(limits.redlineLow >= ch.range.min)) crossed('redline-low/range');
      if (limits.warnHigh !== undefined) alarmLines(lines, '        ', ch.id, 'warning', 'High', limits.warnHigh);
      if (limits.warnLow !== undefined) alarmLines(lines, '        ', ch.id, 'warning', 'Low', limits.warnLow);
      if (limits.redlineHigh !== undefined) alarmLines(lines, '        ', ch.id, 'critical', 'High', limits.redlineHigh);
      if (limits.redlineLow !== undefined) alarmLines(lines, '        ', ch.id, 'critical', 'Low', limits.redlineLow);
    }
    lines.push('      </FloatType>');
  }

  lines.push('    </ParameterTypeSet>');
  lines.push('    <ParameterSet>');

  for (const ch of channels) {
    lines.push(`      <Parameter name="${escapeXml(ch.id)}" description="${escapeXml(ch.title)}">`);
    lines.push(`        <ParameterTypeRef>${escapeXml(`${ch.id}Type`)}</ParameterTypeRef>`);
    lines.push('      </Parameter>');

    // Sidecar: extractor + provenance ONLY, and only here — never in XML.
    const entry: XtceSidecarEntry = {};
    const extractor = opts.extractorNameFor(ch.id);
    if (extractor !== undefined) entry.extractor = extractor;
    if (ch.provenance !== undefined) entry.provenance = ch.provenance;
    sidecar[ch.id] = entry;
  }

  lines.push('    </ParameterSet>');
  lines.push('  </TelemetryMetaData>');
  lines.push('</SpaceSystem>');

  return {
    xml: `${lines.join('\n')}\n`,
    sidecar,
    unsupported: [XTCE_UNSUPPORTED_NOTE],
  };
}
