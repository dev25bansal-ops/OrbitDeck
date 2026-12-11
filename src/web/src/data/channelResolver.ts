import {
  CHANNEL_CATALOG,
  CHANNEL_EXTRACTORS,
  getChannel as getBundledChannel,
} from './channelCatalog';
import {
  getRegisteredExtractor,
  type ProfileFaultSelection,
  type ProfilePacketTable,
  type SpacecraftProfile,
} from './spacecraftProfile';
import { hasRecording, recordingExtractor } from '../state/recordingStore';
import type { SpacecraftModel } from '../types/satellite';

/**
 * The SINGLE channel-resolution point (spec D3, `docs/g1-spacecraft-profile-spec.md`).
 *
 * Every consumer that resolves a channel def or its extractor — ConsoleLayout,
 * panelSampling, the trend recorder — must come through this module. The
 * catalog header (`channelCatalog.ts:1-19`) records why: this repo has shipped
 * the "two surfaces drift silently" defect repeatedly, and a profile loader
 * with two independent resolution paths would reintroduce it.
 *
 * With no profile loaded, resolution returns the compiled catalog, so the
 * default behaviour is byte-identical to the pre-profile build (spec D3: no
 * feature flag — absence of a profile IS the default). A profile, once
 * activated by the boot loader, replaces the def list and the extractor map
 * together, never one without the other.
 */

let activeProfile: SpacecraftProfile | null = null;

/**
 * Profile-version subscription (useSyncExternalStore-safe, mirroring
 * recordingStore's revision pattern). Boot now renders App immediately with
 * the bundled catalog and swaps the profile in when the fetch settles
 * (main.tsx ProfileGate) — a bare re-render cannot reach panels whose defs
 * are memoized without the profile in their deps, so consumers that might
 * resolve early subscribe here and key their memos on the revision. The
 * revision is a monotonic counter, referentially stable between publishes.
 */
let profileRevision = 0;
const profileListeners = new Set<() => void>();
export function subscribeProfileChanged(onStoreChange: () => void): () => void {
  profileListeners.add(onStoreChange);
  return () => {
    profileListeners.delete(onStoreChange);
  };
}
export function getProfileRevision(): number {
  return profileRevision;
}

/**
 * Activate a compiled profile. Called once at boot by the profile loader after
 * `compileSpacecraftProfile` returns a non-null profile; the loader must call
 * `setActiveProfile(null)` (and surface a visible diagnostic) when the fetch
 * fails, so a broken profile degrades to the bundled catalog rather than to an
 * empty console.
 */
export function setActiveProfile(profile: SpacecraftProfile | null): void {
  activeProfile = profile;
  profileRevision++;
  for (const listener of [...profileListeners]) listener();
}

/** The profile currently driving resolution, or null for the bundled catalog. */
export function getActiveProfile(): SpacecraftProfile | null {
  return activeProfile;
}

/** Channel defs in display order: the active profile's, else the bundled list. */
export function getChannelCatalog(): readonly (typeof CHANNEL_CATALOG)[number][] {
  return activeProfile ? activeProfile.channels : CHANNEL_CATALOG;
}

/** Look up a definition by id. Undefined for unknown ids (prototype-safe). */
export function getChannel(id: string): (typeof CHANNEL_CATALOG)[number] | undefined {
  return activeProfile ? activeProfile.getChannel(id) : getBundledChannel(id);
}

/**
 * The extractor for a channel id, as the shipped function object itself — never
 * a wrapper (the equivalence gate pins that identity). Undefined means the
 * channel is honestly untelemetered and must render NO DATA.
 */
export function getExtractor(id: string): (typeof CHANNEL_EXTRACTORS)[string] | undefined {
  return activeProfile ? activeProfile.getExtractor(id) : getRegisteredExtractor(id);
}

/**
 * The extractor a CONSOLE PANEL should actually read from.
 *
 * G3: when a recording is loaded, channel values come from it, not from the
 * simulator. This is a separate entry point from `getExtractor` on purpose —
 * `getExtractor` answers "what can this build sample", which the equivalence
 * gate pins to the shipped function objects; `getPanelExtractor` answers "what
 * should this panel draw right now", which depends on whether the operator has
 * loaded their own data.
 *
 * Resolution order: imported recording → active profile → bundled catalog.
 * A recording wins because loading one is an explicit, deliberate act: the
 * operator chose to look at their data.
 *
 * Returns undefined when the recording lacks the channel, so the panel renders
 * NO DATA (the honest state) rather than falling through to simulator values
 * that would look like the recording contained them.
 */
export function getPanelExtractor(id: string): (typeof CHANNEL_EXTRACTORS)[string] | undefined {
  if (hasRecording()) {
    return recordingExtractor(id) as (typeof CHANNEL_EXTRACTORS)[string] | undefined;
  }
  return getExtractor(id);
}

/** True when this channel is telemetered under the active resolution. */
export function isChannelTelemetered(id: string): boolean {
  return activeProfile
    ? activeProfile.isTelemetered(id)
    : Object.prototype.hasOwnProperty.call(CHANNEL_EXTRACTORS, id);
}

/**
 * The active profile's fault selection, or null under the bundled catalog.
 *
 * G1 v1 PARSES AND EXPOSES this block only (spec D3): the faults' physics
 * stays in `sim/physicsEngine.ts`, and a profile selects which faults a
 * spacecraft admits and their default intensities — it does not define
 * behaviour. Null means "no profile", which is today's full fault set, not
 * "all faults disabled"; consumers must treat the two the same way they treat
 * `getActiveProfile() === null`.
 *
 * CONSUMERS (the earlier "no consumer reads this yet" is no longer true): the
 * enforcement half is `scenarios/faultRouting.ts` (`faultSelectionProblem`,
 * :332, which refuses an excluded fault with a named diagnostic); the
 * discoverability halves that filter a picker to the admitted set are
 * `components/multiplayer/MultiplayerRoomModal.tsx` (:197) and
 * `components/instructor/InstructorControlPanel.tsx`.
 */
export function getActiveFaultSelection(): ProfileFaultSelection | null {
  return activeProfile ? activeProfile.faults : null;
}

/**
 * The active profile's plain-data spacecraft model, or null when the bundled
 * catalog is active (or the profile declares no `spacecraft:` block).
 *
 * This is the ONLY profile-derived value allowed across the worker boundary:
 * the profile itself holds closures and must never be posted; the model is
 * plain data and travels via the existing `setSpacecraftModel` RPC. The boot
 * policy (when a profile model may replace the driving vehicle) lives in
 * `state/twinStore.ts`, not here — this accessor is a pure read.
 */
export function getActiveSpacecraftModel(): SpacecraftModel | null {
  return activeProfile ? activeProfile.spacecraft : null;
}

/**
 * The active profile's CCSDS packet (APID) table (G2), or null when no
 * profile is active (or the profile declares no `packets:` block) — the
 * inspector then falls back to its bundled default table, byte-identical to
 * today. Mirrors `getActiveSpacecraftModel` (:153-155): a pure read of plain
 * data. Consumers that must react to a mid-session profile swap subscribe via
 * `subscribeProfileChanged`/`getProfileRevision`.
 */
export function getActivePacketTable(): ProfilePacketTable | null {
  return activeProfile ? activeProfile.packets : null;
}
