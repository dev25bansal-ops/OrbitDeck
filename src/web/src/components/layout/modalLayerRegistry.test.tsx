/**
 * W59 — the registry layer: visibility, Escape priority, and the ModalSlot
 * chrome contract.
 *
 * WHY THIS SUITE EXISTS. `ModalLayer.tsx`, `ModalChrome.tsx`, `modalRegistry.tsx`
 * and `WorkspaceGrid.tsx` had NO test importing them at all, so a regression in
 * the Escape chain, the visible-set computation or the slot's dialog semantics
 * would ship green. This pins the behaviour that the d43ModalChromeContract test
 * assumes but does not itself exercise (that test renders three modals in
 * isolation; it never asks the registry to SHOW them).
 *
 * WHAT IS PINNED
 *  1. modalDefVisible — the flag gate, the 'aar' data gate, and the
 *     open-and-record composition (cert is the one def that needs both).
 *  2. closeModalDef — flag clearing, the aar record clear, and the fact that the
 *     'aar' id is data-driven so its flag is never set (clearing it is a no-op).
 *  3. getModalDef — lookup and the unknown-id throw.
 *  4. The Escape chain — the highest-priority VISIBLE overlay closes and ONLY
 *     it, a hidden higher-priority def never steals the keypress, and an
 *     unrelated key never closes anything.
 *  5. ModalSlot — exactly one dialog per slot, the error boundary fences a
 *     crashing modal, and Dismiss closes only that modal.
 *  6. Inverse registry integrity — the direction the blocks above do NOT pin:
 *     every def carries a callable render and the storeId ↔ id correspondence,
 *     every literal production open target resolves to a def, and every def is
 *     reachable (and visible) through the real store open path. Structural
 *     only — no pin on any literal title string.
 *
 * House rules (see d43ModalChromeContract.test.tsx / WindowFrame.test.tsx): the
 * heavy module graph (lazy modal chunks, twin store, socket service, physics) is
 * vi.mocked so the structure under test is the layering itself.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { ModalLayer } from './ModalLayer';
import { HeaderToolMenu, ModalSlot } from './ModalChrome';
import {
  MODAL_DEFS,
  closeModalDef,
  getModalDef,
  modalDefVisible,
  NAV_GROUP_A,
  NAV_GROUP_B,
  NAV_HEADER,
  type ModalCtx,
} from './modalRegistry';
import { openModalId, useModalStore, type ModalId } from '../../state/modalStore';

// ── heavy graph stubs ──────────────────────────────────────────────────────
// The registry's `render` bodies reference a lazy chunk per modal. Stubbing the
// store + the one eager import keeps importing modalRegistry from booting the
// instructor panel's own graph.
vi.mock('../../state/twinStore', () => {
  // One frozen, EMPTY snapshot + empty reads: the real (unstubbed) chunks read
  // their "no data yet" state off these members on mount — MissionDebriefModal
  // seeds useState from getHistory()/getMissionEventJournal()/getActiveScenario()
  // (`scenario.title` is the only dereference), and the twinStoreHooks slices
  // (AlarmHistoryModal's useTwinAlarms) extract `alarms` from getSnapshot().
  // Empty-but-real values keep those mounts on their honest empty states; a
  // MISSING member throws inside the chunk, RouteErrorBoundary swaps in its
  // "Could not open" panel, and the reachability pin's error-panel assertions
  // (below) fail — which is the point: the stub must feed every member a real
  // chunk reads at mount, or the door shows the operator an error panel.
  const emptySnapshot = {
    version: 0,
    state: {},
    alarms: [],
    history: [],
    isLive: true,
    playbackIndex: 0,
    runGeneration: 0,
  };
  return {
    twinStore: {
      transport: { onSnapshot: () => () => {} },
      // Referentially stable (one frozen object): hooks/tests compare identity.
      getSnapshot: () => emptySnapshot,
      subscribe: () => () => {},
      getHistory: () => [],
      getMissionEventJournal: () => [],
      getActiveScenario: () => ({ title: '' }),
      // The real 'room' chunk (MultiplayerRoomModal, unstubbed) calls these on
      // mount/unmount; no-ops keep its dialog mount observable without booting
      // a session.
      stopHosting: () => {},
      stopFollowing: () => {},
      startHosting: () => {},
      startFollowing: () => {},
    },
  };
});

vi.mock('../instructor/InstructorControlPanel', () => ({
  InstructorControlPanel: () => <div data-testid="instructor-panel" />,
}));

// W59: the registry `render` bodies are React.lazy dynamic imports. Without these
// stubs the slot renders a Suspense fallback and the dialog chrome never mounts,
// so the two structural assertions would measure the lazy boundary, not the
// contract. Stubbing the CHUNKS (rather than mocking React.lazy) keeps the real
// Modal primitive, the real ModalSlot and the real dialog semantics under test —
// only the leaf component each chunk provides is replaced.
const stubChunk = (testId: string) => {
  const Stub: React.FC = () => <div data-testid={testId} />;
  return Stub;
};
vi.mock('../theater/MissionTheaterModal', () => ({ MissionTheaterModal: stubChunk('theater') }));
vi.mock('../fod/FlightOpsRulebookModal', () => ({ FlightOpsRulebookModal: stubChunk('rulebook') }));
// The cert/aar stubs carry UNIQUELY-named buttons so a Tab landing in one
// dialog rather than the other is provable (see the sibling-stack test below).
vi.mock('../aar/QualificationCertificateModal', () => ({
  QualificationCertificateModal: () => (
    <div data-testid="cert-body"><button>CERT-DIALOG-FOCUSABLE</button></div>
  ),
}));
vi.mock('../aar/AfterActionReviewModal', () => ({
  AfterActionReviewModal: () => (
    <div data-testid="aar-body"><button>AAR-DIALOG-FOCUSABLE</button></div>
  ),
}));
// modalStore is the REAL store: the Escape chain and the open map are the unit
// under test, so mocking them away would make the suite assert nothing.

// ── production raw sources (inverse census) ──────────────────────────────────
// The inverse census pin below re-derives the literal production open-target
// set from source text instead of trusting the hand-pinned list alone.
// `?raw` glob (the dialogShellRatchet idiom — no node:fs, typechecks under
// tsconfig.tests.json): every non-test .ts/.tsx under src/. This file is at
// src/components/layout/, so '../../**/*.tsx' reaches src/App.tsx-level files
// and '../../**/*.ts' the state layer. Test files are excluded by key.
const RAW_PRODUCTION_ENTRIES: readonly (readonly [string, string])[] = Object.entries(
  import.meta.glob<string>(['../../**/*.ts', '../../**/*.tsx'], { query: '?raw', import: 'default', eager: true }),
).filter(([key]) => !/\.test\.(ts|tsx)$/.test(key));
const RAW_PRODUCTION_SOURCES: readonly string[] = RAW_PRODUCTION_ENTRIES.map(([, src]) => src);

afterEach(cleanup);

beforeEach(() => {
  // Reset the real store between cases so one test's open flags cannot leak into
  // the next one's Escape-priority assertion.
  useModalStore.setState({ open: {}, debriefForkTimeSec: undefined });
});

/** Minimal ModalCtx — only the fields the paths under test touch. */
// The `state` slice is the empty-but-real pre-telemetry SatelliteState the
// real chunks read on mount — AI co-pilot reads `state.reactionWheels`,
// ML reads `reactionWheels`/`battery.cells`/`thermalNodes`/`solarArrays[0]`,
// space-weather reads `state.spaceWeather.*`, CCSDS reads
// `attitude.ratesDegS`/`battery.*`/`propulsion.*`. Arrays present-but-empty
// and sub-objects present-but-zero keep every such read on its honest
// "nothing yet" path (absent-subsystem cards, NO DATA notes) instead of
// throwing into RouteErrorBoundary's "Could not open" panel — the failure
// the reachability pin below now asserts against. One frozen object:
// identity-stable across renders, exactly like the twinStore stub above.
const EMPTY_STATE = Object.freeze({
  timestamp: 0,
  missionTimeSeconds: 0,
  altitudeKm: 0,
  velocityKmS: 0,
  latitudeDeg: 0,
  longitudeDeg: 0,
  inclinationDeg: 0,
  inEclipse: false,
  orbitalPeriodMin: 0,
  apogeeKm: 0,
  perigeeKm: 0,
  globalHealth: 0,
  activeAlarmsCount: 0,
  spacecraftModel: {},
  spaceWeather: {
    solarXrayFlux: 'A',
    solarXrayMagnitude: 0,
    kpIndex: 0,
    solarWindSpeedKmS: 0,
    protonFluxPfu: 0,
    isInSaaRegion: false,
    seuRiskLevel: 'NOMINAL',
    atmosphericDensityKgM3: 0,
  },
  groundStations: [],
  activeGroundStation: {},
  attitude: {
    rollDeg: 0, pitchDeg: 0, yawDeg: 0, ratesDegS: [0, 0, 0],
    mode: 'SafeHold', targetQuat: [0, 0, 0, 1], estimatedQuat: [0, 0, 0, 1],
  },
  reactionWheels: [],
  magnetorquers: [],
  starTrackers: [],
  propulsion: { tankPressureBar: 0, thrustN: 0, isThrusterFiring: false },
  battery: {
    cells: [], totalVoltageV: 0, busVoltageV: 0, totalCurrentAmps: 0,
    stateOfChargePct: 0, netPowerWatts: 0, capacityAh: 0, status: 'NOMINAL',
  },
  solarArrays: [],
  thermalNodes: [],
  rf: {
    txPowerDbm: 0, rxSignalDbm: 0, snrDb: 0, downlinkDataRateKbps: 0,
    uplinkDataRateKbps: 0, carrierLock: false, frequencyMhz: 0,
    polarization: 'LHCP', dopplerShiftHz: 0,
  },
});
const makeCtx = (over: Partial<ModalCtx> = {}): ModalCtx =>
  ({
    state: EMPTY_STATE,
    // The campaign def hands ctx.twinRef to CampaignRunner, whose init effect
    // constructs a CampaignOrchestrator over `twinRef.current` — a ref to
    // nothing throws there and the door shows "Could not open". The stub is
    // the runner's own proven fake (CampaignRunner.test.tsx): no faults, no
    // alarms, no journal — the orchestrator constructs and idles.
    twinRef: {
      current: {
        injectFault: vi.fn(),
        clearAllFaults: vi.fn(),
        getAlarms: () => [],
        getMissionEventJournal: () => [],
      },
    },
    ringBufferRef: { current: null },
    aarRecord: null,
    clearAarRecord: vi.fn(),
    ...over,
  }) as unknown as ModalCtx;

/** The default open map (nothing open). */
const noOpen: Partial<Record<string, boolean>> = {};

describe('modalDefVisible — flag gate and data gate', () => {
  it('is closed for an unknown/unset flag and open for a set one', () => {
    const def = getModalDef('theater');
    expect(modalDefVisible(def, noOpen, makeCtx())).toBe(false);
    expect(modalDefVisible(def, { theater: true }, makeCtx())).toBe(true);
  });

  it("'aar' rides on the record alone — its flag is never consulted", () => {
    const def = getModalDef('aar');
    expect(modalDefVisible(def, noOpen, makeCtx({ aarRecord: null }))).toBe(false);
    // A stale `aar: true` flag must NOT conjure the dialog without a record. ('aar'
    // is deliberately not a ModalId, so this cast stands in for the untyped map the
    // store keeps for it.)
    expect(
      modalDefVisible(def, { aar: true } as Partial<Record<ModalId, boolean>>, makeCtx({ aarRecord: null })),
    ).toBe(false);
    expect(modalDefVisible(def, noOpen, makeCtx({ aarRecord: { id: 1 } as never }))).toBe(true);
  });

  it("'cert' requires BOTH the flag and the record", () => {
    const def = getModalDef('cert');
    expect(modalDefVisible(def, { cert: true }, makeCtx({ aarRecord: null }))).toBe(false);
    expect(modalDefVisible(def, { cert: false }, makeCtx({ aarRecord: { id: 1 } as never }))).toBe(false);
    expect(modalDefVisible(def, { cert: true }, makeCtx({ aarRecord: { id: 1 } as never }))).toBe(true);
  });
});

describe('closeModalDef — clear the flag, and the aar record', () => {
  it('clears the store flag for a flag-driven def', () => {
    openModalId('theater');
    expect(useModalStore.getState().open.theater).toBe(true);
    closeModalDef(getModalDef('theater'), makeCtx());
    expect(useModalStore.getState().open.theater).toBeUndefined();
  });

  it("clears the aar record via the def's close hook", () => {
    const clearAarRecord = vi.fn();
    closeModalDef(getModalDef('aar'), makeCtx({ clearAarRecord }));
    expect(clearAarRecord).toHaveBeenCalledTimes(1);
  });
});

describe('getModalDef — lookup', () => {
  it('returns the def and throws loudly on an unknown id', () => {
    // Resolves-and-throws behavior only: no literal title pin (non-emptiness
    // for every def is pinned in 'registry integrity' below) — a copy rename
    // must not red this lookup test.
    expect(getModalDef('theater'), 'theater def must resolve').toBeDefined();
    expect(() => getModalDef('nope' as never)).toThrow(/unknown modal id/);
  });
});

describe('registry integrity', () => {
  it('every def has a non-empty title, routeName and a unique id', () => {
    const ids = MODAL_DEFS.map((d) => d.id);
    expect(new Set(ids).size, 'duplicate modal id in the registry').toBe(ids.length);
    for (const def of MODAL_DEFS) {
      expect(def.title.trim(), `empty title for ${def.id}`).not.toBe('');
      expect(def.routeName.trim(), `empty routeName for ${def.id}`).not.toBe('');
      expect(Number.isFinite(def.escapeOrder), `bad escapeOrder for ${def.id}`).toBe(true);
    }
  });

  it('every escapeOrder is unique, so the Escape priority has no ties', () => {
    // A tie would make `.sort(...)[0]` depend on registry ORDER, i.e. a modal
    // closing on Escape would be whichever happened to be listed first.
    const orders = MODAL_DEFS.map((d) => d.escapeOrder);
    expect(new Set(orders).size, 'duplicate escapeOrder in the registry').toBe(orders.length);
  });

  it('every nav id in the header groups resolves to a real def', () => {
    for (const id of [...NAV_GROUP_A, ...NAV_GROUP_B]) {
      expect(() => getModalDef(id), `nav id ${id} is not in MODAL_DEFS`).not.toThrow();
    }
  });

  it('every header nav entry declares an accessible name', () => {
    // MissionHeader renders these as bare icon+text pills; without ariaLabel the
    // icon is announced and the label is decoration.
    for (const id of [...NAV_GROUP_A, ...NAV_GROUP_B]) {
      const nav = getModalDef(id).nav;
      expect(nav, `${id} is in a nav group but has no nav metadata`).toBeDefined();
      expect(nav!.ariaLabel.trim(), `${id} has an empty ariaLabel`).not.toBe('');
    }
  });

  it("the 'instructor' def is the docked panel variant, so it is not a dialog", () => {
    // If this ever flips to a dialog, the panel would gain a focus trap it cannot
    // support (it has no close affordance of its own).
    expect(getModalDef('instructor').variant).toBe('panel');
  });

  it('every def carries a callable render and a well-formed storeId', () => {
    // Inverse-direction shape pin (dup/empty-title/unique-escapeOrder above are
    // the forward direction — registry rows checked one at a time). A def with
    // a missing render or a half-wired storeId passes all of those yet renders
    // blank (ModalSlot calls def.render unconditionally) or can never be
    // opened/closed through the store: modalDefVisible reads openMap[def.id]
    // and closeModalDef clears def.storeId, so the two MUST agree — except the
    // one deliberately data-driven def. No title strings are pinned here.
    for (const def of MODAL_DEFS) {
      expect(typeof def.render, `${def.id} has no callable render`).toBe('function');
      expect(def.id.trim(), `${def.id} has an empty/whitespace id`).not.toBe('');
      if (def.storeId === null) {
        // The sole null-storeId def rides on aarRecord presence, never a flag.
        expect(def.id, `storeId is null on a flag-driven def: ${def.id}`).toBe('aar');
      } else {
        expect(def.storeId, `storeId/id mismatch on ${def.id}: opening sets one key, closing clears another`).toBe(def.id);
      }
    }
    // At most one data-driven def: a second null storeId would be a modal no
    // openModalId call can ever show.
    expect(MODAL_DEFS.filter((d) => d.storeId === null).map((d) => d.id), 'more than one data-driven (null storeId) def').toEqual(['aar']);
  });

  it('every NAV_HEADER id declares nav metadata with a non-empty label and icon', () => {
    // 'registry integrity' above walks NAV_GROUP_A/B (NAV_GROUP_A IS NAV_HEADER
    // today, so this also catches a future split that drops a header id out of
    // its only coverage) and pins ariaLabel. HeaderToolMenu renders
    // `TOOL_LABELS[id] ?? nav.label` and <Icon> from nav, so a header def whose
    // nav is missing/blank renders an executable row with no accessible label
    // or crashes on the icon. The label is checked NON-EMPTY only — never its
    // literal text, so a copy rename stays green.
    for (const id of NAV_HEADER) {
      const nav = getModalDef(id).nav;
      expect(nav, `${id} is in NAV_HEADER but has no nav metadata`).toBeDefined();
      expect(nav!.ariaLabel.trim(), `${id} has an empty ariaLabel`).not.toBe('');
      expect(nav!.label.trim(), `${id} has an empty nav label`).not.toBe('');
      expect(nav!.icon, `${id} has no nav icon`).toBeTruthy();
    }
  });

  it('every literal production open target resolves to a registry def', () => {
    // INVERSE of the nav pins above. Those prove nav → def; this proves the
    // production open calls → def. A literal openModalId('…') naming an id with
    // no def compiles ONLY because ModalId is a string union — rename a def id
    // and its door silently opens nothing. The census is pinned AS A SET: a
    // new literal open target must be added here deliberately, so this is both
    // "every target exists" and "no silently-added target".
    //
    // Census (2026-12-11, grep over src/** non-test .ts/.tsx, comments stripped):
    //   authoring     modalRegistry.tsx        (instructor panel door)
    //   cert          modalRegistry.tsx        (AAR "view certificate")
    //   debrief       App.tsx via requestDebriefFork (the fork-seeding store action)
    //   fleet         MissionHeader.tsx
    //   fmeca         App.tsx; adoption/AdoptionWorkspace.tsx
    //   pilot         App.tsx
    //   pricing       App.tsx
    //   spaceweather  mcc/ConsoleLayout.tsx
    // The only non-literal openModalId in production is ModalChrome's
    // openModalId(id), fed from NAV_HEADER ids — pinned resolvable above.
    // All patterns REQUIRE a quoted literal right after `(`, so non-literal
    // opens (variable/expression args) can never enter the found set.
    //
    // Spellings covered (2026-12-11 widening): single-, double- and
    // backtick-quoted literals after openModalId(/openModal(, plus
    // toggleModal( — a future door written in any of those spellings must
    // still trip this census instead of evading it silently.
    const PINNED_LITERAL_OPEN_TARGETS: readonly ModalId[] = [
      'authoring', 'cert', 'debrief', 'fleet', 'fmeca', 'pilot', 'pricing', 'spaceweather',
    ];
    expect([...PINNED_LITERAL_OPEN_TARGETS].sort(), 'the pinned census itself drifted (duplicate)').toEqual(
      [...new Set(PINNED_LITERAL_OPEN_TARGETS)].sort(),
    );
    for (const id of PINNED_LITERAL_OPEN_TARGETS) {
      expect(() => getModalDef(id), `literal open target '${id}' has no registry def — its door opens nothing`).not.toThrow();
    }
    // De-drift guard: the file-scoped raw glob must actually see the files the
    // census claims. If the glob shape silently stops matching (a folder move),
    // the assertions below would pass vacuously over an empty set.
    expect(RAW_PRODUCTION_SOURCES.length, 'production raw-source glob matched nothing').toBeGreaterThan(0);
    const found = new Set<string>();
    // Narrow guard: a direct useModalStore.setState({ open: … }) write in
    // production would be a door bypassing openModalId/openModal/toggleModal
    // entirely. The store's own definition file (state/modalStore.ts) is
    // excluded by path — it legitimately writes `open` keys internally; this
    // scan exists to keep every OTHER production file off that path.
    // Widened (2026-12-11 review): the old `{…}`-anchored form was evaded by
    // a nested first object (`{ nested: {...}, open: … }`) and by the
    // function-updater spelling (`setState((s) => ({ open: … }))`) — both
    // executed probes the old regex missed. The recount over the 219-file
    // production tree still finds ZERO hits outside state/modalStore (and
    // tests, excluded by the glob).
    // Widened again (2026-12-11 second review): a semicolon-bounded regex
    // was still evaded by (a) a block-body updater — the internal
    // `const o = …;` breaks the `[^;]` window before the `return { open: … }`
    // — and (b) quoted/computed `open` keys (`{ "open": … }`,
    // `{ ["open"]: … }`). The scan below therefore walks each
    // `useModalStore.setState(` — optionally chained, i.e.
    // `useModalStore.setState?.(` — to its BALANCED closing paren
    // (tolerating internal semicolons inside braces/parens) and tests the
    // call text for an `open:` key in bare form, quoted with ', ", or `
    // (`{ "open": … }`, `{ `open`: … }`), or computed with any of those
    // quote chars (`{ ["open"]: … }`, `{ [`open`]: … }`). The recount over
    // the same 219-file production tree still finds ZERO hits outside
    // state/modalStore (and tests, excluded by the glob).
    // Named blind spots (pinned by no-open self-probes below; this list is
    // NOT exhaustive — the walk is a single-quote-state paren counter, not
    // a parser): (1) a non-literal computed key (`{ [k]: … }`) writes
    // `open` without an `open`-key spelling to find; (2) a spread payload
    // (`{ ...patch }`) likewise; (3) template-nesting — the walk is not
    // template-nesting-aware, so a `)` inside a nested template literal
    // (e.g. `` `a ${fn(`b)c`)} d` ``) can end the slice before the `open:`
    // key; (4) regex literals — the walk is not regex-literal-aware, so a
    // `)` inside a regex literal before the `open:` key can likewise end
    // the slice early. Route opens through the doors instead of inventing
    // a payload spelling that hides the write.
    const setStateWritesOpen = (src: string): boolean => {
      const openKey = /(?:\bopen\s*:|["'`]open["'`]\s*:|\[\s*["'`]open["'`]\s*\]\s*:)/;
      for (const m of src.matchAll(/useModalStore\.setState\s*(?:\?\.)?\s*\(/g)) {
        let depth = 0;
        let quote = '';
        let end = src.length;
        for (let i = m.index + m[0].length - 1; i < src.length; i++) {
          const c = src[i];
          if (quote) {
            if (c === '\\') i++;
            else if (c === quote) quote = '';
            continue;
          }
          if (c === "'" || c === '"' || c === '`') { quote = c; continue; }
          if (c === '(') depth++;
          else if (c === ')') { depth--; if (depth === 0) { end = i + 1; break; } }
        }
        if (openKey.test(src.slice(m.index, end))) return true;
      }
      return false;
    };
    const directSetStateHits: string[] = [];
    for (const [key, src] of RAW_PRODUCTION_ENTRIES) {
      const stripped = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
      for (const m of stripped.matchAll(/openModalId\(\s*['"`]([^'"`]+)['"`]/g)) found.add(m[1]);
      for (const m of stripped.matchAll(/openModal\(\s*['"`]([^'"`]+)['"`]/g)) found.add(m[1]);
      for (const m of stripped.matchAll(/toggleModal\(\s*['"`]([^'"`]+)['"`]/g)) found.add(m[1]);
      if (/requestDebriefFork\(/.test(stripped)) found.add('debrief');
      if (!key.includes('state/modalStore') && setStateWritesOpen(stripped)) {
        directSetStateHits.push(key);
      }
    }
    expect(
      directSetStateHits,
      'production useModalStore.setState({ open: … }) bypasses the openModalId/openModal/toggleModal doors — route the open through one of them (or, if this is the store definition itself, check the exclusion path)',
    ).toEqual([]);
    // Guard self-probe (2026-12-11 review): each spelling below evaded the
    // pre-widening regex — a nested first object and a function updater both
    // write `open:` without matching `setState\s*\(\s*\{[^}]*\bopen\s*:`. If a
    // future tightening re-narrows the pattern, one of these goes red instead
    // of the bypass silently returning. (A no-`open` write must NOT match.)
    const setStateGuard = setStateWritesOpen;
    expect(setStateGuard("useModalStore.setState({ nested: { deep: true }, open: { pilot: true } });"), 'guard misses the nested-first-object spelling').toBe(true);
    expect(setStateGuard("useModalStore.setState((s) => ({ open: { pilot: true } }));"), 'guard misses the function-updater spelling').toBe(true);
    expect(setStateGuard("useModalStore.setState({ open: { pilot: true } });"), 'guard misses the plain spelling').toBe(true);
    expect(setStateGuard("useModalStore.setState((s) => { const o = {...s.open, pilot: true}; return { open: o }; });"), 'guard misses the block-body updater spelling').toBe(true);
    expect(setStateGuard('useModalStore.setState({ "open": { pilot: true } });'), 'guard misses the double-quoted open key spelling').toBe(true);
    expect(setStateGuard("useModalStore.setState({ 'open': { pilot: true } });"), 'guard misses the single-quoted open key spelling').toBe(true);
    expect(setStateGuard('useModalStore.setState({ ["open"]: { pilot: true } });'), 'guard misses the computed open key spelling').toBe(true);
    expect(setStateGuard('useModalStore.setState({ [`open`]: { pilot: true } });'), 'guard misses the backtick-computed open key spelling').toBe(true);
    expect(setStateGuard('useModalStore.setState({ `open`: { pilot: true } });'), 'guard misses the backtick-quoted open key spelling').toBe(true);
    expect(setStateGuard("useModalStore.setState?.({ open: { pilot: true } });"), 'guard misses the optional-chained setState spelling').toBe(true);
    expect(setStateGuard("useModalStore.setState ?.({ open: { pilot: true } });"), 'guard misses the spaced-before-optional-chain setState spelling').toBe(true);
    expect(setStateGuard("useModalStore.setState({ debriefForkTimeSec: undefined });"), 'guard false-positives a write with no open key').toBe(false);
    expect(setStateGuard("useModalStore.setState({ debriefForkTimeSec: undefined }); const x = { open: true };"), 'guard false-positives an open key in a later statement').toBe(false);
    expect(setStateGuard("useModalStore.setState({ [k]: { pilot: true } });"), 'documented blind spot: a non-literal computed key hides the open write').toBe(false);
    expect(setStateGuard("useModalStore.setState({ ...patch });"), 'documented blind spot: a spread payload hides the open write').toBe(false);
    expect(setStateGuard('useModalStore.setState((s) => { const t = `a ${fn(`b)c`)} d`; return { open: { pilot: true } } })'), 'documented blind spot: a ) inside a nested template literal ends the slice before the open key').toBe(false);
    expect(setStateGuard('useModalStore.setState((s) => { const r = /)/; return { open: { pilot: true } } })'), 'documented blind spot: a ) inside a regex literal ends the slice before the open key').toBe(false);
    expect([...found].sort(), 'literal production open-target census drifted from the pin — add/remove the target above deliberately').toEqual(
      [...PINNED_LITERAL_OPEN_TARGETS].sort(),
    );
  });

  it('every def is reachable and visible through the real store open path', async () => {
    // REACHABILITY — the inverse of "this def resolves". For each flag-driven
    // def: press the real openModalId, prove modalDefVisible flips true, render
    // the real ModalLayer, and prove the slot actually mounts. What each branch
    // catches, precisely:
    //   • marker branch (stubbed chunks): the def's body appears inside
    //     EXACTLY ONE dialog and that dialog does NOT contain the aar marker
    //     — catches an unmounted render, a wrongly-nested slot, and a def
    //     mounting inside the sibling's dialog.
    //   • panel branch: the body is present but inside NO dialog — catches a
    //     panel that (accidentally) gained dialog chrome / a focus trap.
    //   • unstubbed branch (real lazy chunks): the dialog count is EXACTLY
    //     baseline+1, where baseline is measured in-test with the SAME
    //     record-carrying ctx and nothing open (the aar sibling alone) —
    //     AND no [data-route-error] error panel exists, AND one dialog's
    //     accessible name is def.title. All three are needed: RouteErrorBoundary
    //     preserves the <Modal> wrapper when a chunk throws (or the slot's
    //     divider renders the panel inside the same dialog), so the count
    //     alone held while MissionDebriefModal/AlarmHistoryModal showed the
    //     operator "Could not open" — the error-panel assertion is what reds
    //     that door; the name assertion pins the +1 to THIS def's dialog.
    //     It cannot distinguish "def's dialog" from "some other extra dialog"
    //     by identity beyond the name — only the marker branch pins identity.
    // 'aar' is the one data-driven exception: storeId null, visible only with
    // a record. No literal titles asserted.
    //
    // The record context matters: cert's gate is open && record, so the ctx
    // carries a record for every iteration. That record ALSO makes the
    // data-driven 'aar' dialog visible alongside whichever def is under test,
    // so a plain total-count assertion (≥1) would pass on the aar sibling
    // alone even if the def under test rendered nothing — hence the
    // baseline-relative form, robust to any future sibling-wiring change.
    const record = { id: 1 } as never;
    const offenders: string[] = [];

    // Unique body marker per def where this suite stubs the chunk; the
    // remaining defs render real (unstubbed) lazy chunks whose empty state is
    // deterministic in this ctx (no authored scenario/satellite data reaches
    // them), so their marker is their rendered dialog's presence — asserted
    // via MOUNTED_MARKERS, falling back to dialog-containment of the stub.
    const BODY_MARKERS: Partial<Record<string, string>> = {
      cert: 'cert-body',
      aar: 'aar-body',
      theater: 'theater',
      rulebook: 'rulebook',
      instructor: 'instructor-panel',
    };

    const dialogsContaining = (container: HTMLElement, testId: string): HTMLElement[] =>
      Array.from(container.querySelectorAll<HTMLElement>('[role="dialog"]')).filter((d) =>
        d.contains(container.querySelector(`[data-testid="${testId}"]`)),
      );

    // Baseline for the unstubbed branch: dialogs visible with NOTHING open
    // under the same record-carrying ctx (today: the aar sibling alone).
    // Measured in-test so the +1 delta survives sibling-wiring changes.
    // 5000ms budget (2026-12-11 review): the baseline mounts the real lazy
    // aar chunk — a cold import can exceed RTL's 1s default, the same
    // artefact the FMECA pin below budgets 5000ms for (:946).
    const baselineCtx = makeCtx({ aarRecord: record, clearAarRecord: vi.fn() });
    const baselineRender = render(<ModalLayer ctx={baselineCtx} />);
    await waitFor(() => {
      expect(baselineRender.container.querySelector('[data-testid="aar-body"]'), 'baseline ctx did not mount the aar sibling').not.toBeNull();
    }, { timeout: 5000 });
    const baselineDialogCount = baselineRender.container.querySelectorAll('[role="dialog"]').length;
    baselineRender.unmount();

    for (const def of MODAL_DEFS) {
      useModalStore.setState({ open: {}, debriefForkTimeSec: undefined });
      const ctx = makeCtx({ aarRecord: record, clearAarRecord: vi.fn() });
      if (def.storeId === null) {
        expect(def.id).toBe('aar');
        expect(modalDefVisible(def, useModalStore.getState().open, makeCtx({ aarRecord: null })), 'aar visible with no record').toBe(false);
        expect(modalDefVisible(def, useModalStore.getState().open, ctx), 'aar invisible despite a record').toBe(true);
        const { container, unmount } = render(<ModalLayer ctx={ctx} />);
        await waitFor(() => {
          expect(container.querySelector('[data-testid="aar-body"]'), 'aar def did not mount its body with a record').not.toBeNull();
        });
        expect(dialogsContaining(container, 'aar-body'), 'the aar body is not in exactly one dialog').toHaveLength(1);
        unmount();
        continue;
      }
      openModalId(def.storeId);
      expect(useModalStore.getState().open[def.storeId], `${def.id} did not open through openModalId`).toBe(true);
      expect(modalDefVisible(def, useModalStore.getState().open, ctx), `${def.id} not visible after openModalId`).toBe(true);
      const { container, unmount } = render(<ModalLayer ctx={ctx} />);
      if (def.variant === 'panel') {
        // The one docked panel: mounts bare by design — its body is NOT
        // wrapped in a dialog. (The record-carrying ctx still opens the aar
        // sibling dialog, so the container holds one dialog — the aar's —
        // and the panel marker must live in NONE of them.)
        await waitFor(() => {
          expect(container.querySelector('[data-testid="instructor-panel"]'), `${def.id} panel body did not mount`).not.toBeNull();
        });
        expect(dialogsContaining(container, 'instructor-panel'), `${def.id} is a panel but its body sits inside a dialog`).toHaveLength(0);
      } else {
        const marker = BODY_MARKERS[def.id];
        if (marker) {
          await waitFor(() => {
            expect(container.querySelector(`[data-testid="${marker}"]`), `${def.id} body did not mount after openModalId`).not.toBeNull();
          });
          const own = dialogsContaining(container, marker);
          expect(own, `${def.id} marker is not in exactly one dialog (0 = unmounted, 2+ = nested)`).toHaveLength(1);
          const aarMarker = container.querySelector('[data-testid="aar-body"]');
          expect(aarMarker && own[0]!.contains(aarMarker), `${def.id} slot is nested inside the aar dialog`).toBeFalsy();
        } else {
          // Real lazy chunk, unstubbed: assert EXACTLY baseline+1 dialogs
          // (baseline = dialogs visible with nothing open under the same
          // record ctx, measured just below). Exactly-one-more is what makes
          // a null render red: the aar sibling alone accounts for the
          // baseline, so a def producing nothing lands ON the baseline and
          // fails — the previous ≥1/≤2 form passed on the sibling alone.
          // The count alone is NOT sufficient (2026-12-11 review): when the
          // real chunk throws, RouteErrorBoundary preserves the <Modal>
          // wrapper and renders its ModalErrorPanel inside the dialog — the
          // count still reads baseline+1 while the operator sees "Could not
          // open". So the same waitFor also requires NO [data-route-error]
          // element (the panel's machine marker, on its role="alert"
          // surface — RouteErrorBoundary.tsx:110) and a dialog whose
          // accessible name is def.title (the <Modal> sr-only aria-labelledby
          // span — Modal.tsx:255-262). A chunk that throws now reds here.
          // 5000ms: cold lazy imports exceed RTL's 1s default (see the FMECA
          // pin's budget note below).
          await waitFor(() => {
            const n = container.querySelectorAll('[role="dialog"]').length;
            expect(n, `${def.id} must add exactly one dialog over the nothing-open baseline (null render / double-mount?) — ${container.innerHTML.slice(0, 200)}`).toBe(baselineDialogCount + 1);
            expect(
              container.querySelector('[data-route-error]'),
              `${def.id} mounted its RouteErrorBoundary error panel ("Could not open") instead of its real chunk — the dialog count alone cannot see this`,
            ).toBeNull();
            const dialogNames = Array.from(container.querySelectorAll('[role="dialog"]')).map((d) => {
              const labelId = d.getAttribute('aria-labelledby');
              const labelEl = labelId ? d.querySelector(`[id="${labelId}"]`) : null;
              return (labelEl?.textContent ?? d.getAttribute('aria-label') ?? '').trim();
            });
            expect(
              dialogNames,
              `${def.id} added a dialog, but none is named for this def (expected ${JSON.stringify(def.title)})`,
            ).toContain(def.title);
          }, { timeout: 5000 });
        }
      }
      unmount();
      closeModalDef(def, ctx);
      if (useModalStore.getState().open[def.storeId] !== undefined) {
        offenders.push(def.id);
      }
    }
    expect(offenders, 'defs whose close path did not clear the store flag').toEqual([]);
  });
});

describe('ModalLayer — the M-5 Escape chain', () => {
  /** Render the layer with a ctx and return a helper to press a key on window. */
  function mountLayer(ctx: ModalCtx) {
    return render(<ModalLayer ctx={ctx} />);
  }

  it('closes the highest-priority visible overlay and nothing else', () => {
    // cert (order 0) and theater (order 13) both open: cert must win.
    useModalStore.setState({ open: { cert: true, theater: true } });
    const ctx = makeCtx({ aarRecord: { id: 1 } as never });
    mountLayer(ctx);
    fireEvent.keyDown(window, { key: 'Escape' });
    // cert's close clears the flag; the record is owned by 'aar', so it survives.
    expect(useModalStore.getState().open.cert).toBeUndefined();
    expect(useModalStore.getState().open.theater).toBe(true);
  });

  it('does not let a hidden higher-priority def steal the keypress', () => {
    // cert is flagged OPEN but has no record, so `modalDefVisible` is false for it.
    // Escape must therefore close theater rather than reach for the invisible cert.
    useModalStore.setState({ open: { cert: true, theater: true } });
    const ctx = makeCtx({ aarRecord: null });
    mountLayer(ctx);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(useModalStore.getState().open.theater).toBeUndefined();
    expect(useModalStore.getState().open.cert).toBe(true); // untouched
  });

  it('closes the aar dialog (data-driven) through the chain', () => {
    const clearAarRecord = vi.fn();
    const ctx = makeCtx({ aarRecord: { id: 1 } as never, clearAarRecord });
    mountLayer(ctx);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(clearAarRecord).toHaveBeenCalledTimes(1);
  });

  it('an unrelated key closes nothing', () => {
    useModalStore.setState({ open: { theater: true } });
    mountLayer(makeCtx());
    fireEvent.keyDown(window, { key: 'Enter' });
    fireEvent.keyDown(window, { key: 'a' });
    expect(useModalStore.getState().open.theater).toBe(true);
  });

  it('Escape with nothing open is a no-op (does not reach the console)', () => {
    mountLayer(makeCtx());
    expect(() => fireEvent.keyDown(window, { key: 'Escape' })).not.toThrow();
    expect(useModalStore.getState().open).toEqual({});
  });

  it('respects the LATEST ctx without re-binding the listener', () => {
    // The handler is bound once and reads ctx through a ref. If it closed over the
    // FIRST ctx, a later ctx's clearAarRecord would never be called.
    const first = vi.fn();
    const second = vi.fn();
    const record = { id: 1 } as never;
    const { rerender } = render(<ModalLayer ctx={makeCtx({ aarRecord: record, clearAarRecord: first })} />);
    rerender(<ModalLayer ctx={makeCtx({ aarRecord: record, clearAarRecord: second })} />);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('removes its window listener on unmount (no leaked handler)', () => {
    useModalStore.setState({ open: { theater: true } });
    const { unmount } = mountLayer(makeCtx());
    unmount();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(useModalStore.getState().open.theater).toBe(true); // no listener survived
  });

  it('renders exactly one dialog per visible slot — each slot’s marker in its own dialog', async () => {
    // The d43 contract requires one role="dialog" per SLOT; this pins it for the
    // registry path rather than for three hand-rendered modals.
    //
    // W59: awaited, because each slot's render body is a React.lazy dynamic import.
    // A synchronous count read the tree before the chunks resolved and saw only
    // whichever slot won the race — a measurement artifact, not the contract.
    //
    // W-layhooks (reviewer 2c): the old assertion was a TOTAL count of 2 dialogs
    // for 2 slots — a 2+0 split (both markers in one dialog, the other slot
    // nested inside it) would have passed while the "one per slot, never zero"
    // intent went unverified. Now pin it per slot: each slot's unique marker
    // lives in EXACTLY ONE dialog, and the two slots' dialogs are distinct
    // (neither marker's dialog contains the other marker).
    useModalStore.setState({ open: { theater: true, rulebook: true } });
    const { container } = render(<ModalLayer ctx={makeCtx()} />);
    const theaterMarker = await screen.findByTestId('theater');
    const rulebookMarker = await screen.findByTestId('rulebook');
    await waitFor(() => {
      expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(2);
    });
    const dialogs = Array.from(container.querySelectorAll('[role="dialog"]'));
    const theaterDialogs = dialogs.filter((d) => d.contains(theaterMarker));
    const rulebookDialogs = dialogs.filter((d) => d.contains(rulebookMarker));
    expect(
      theaterDialogs.length,
      'the theater slot is not in exactly one dialog (0 = unmounted, 2+ = nested)',
    ).toBe(1);
    expect(
      rulebookDialogs.length,
      'the rulebook slot is not in exactly one dialog (0 = unmounted, 2+ = nested)',
    ).toBe(1);
    // The two slots are siblings, not one nested in the other.
    expect(
      theaterDialogs[0]!.contains(rulebookMarker),
      'the rulebook slot is nested inside the theater dialog',
    ).toBe(false);
    expect(
      rulebookDialogs[0]!.contains(theaterMarker),
      'the theater slot is nested inside the rulebook dialog',
    ).toBe(false);
    // Each slot's dialog carries its own accessible name (the registry title).
    expect(theaterDialogs[0]!.getAttribute('aria-modal')).toBe('true');
    expect(rulebookDialogs[0]!.getAttribute('aria-modal')).toBe('true');
  });
});

describe('ModalLayer — data-driven visibility across a ctx update', () => {
  it('a data-driven dialog unmounts the moment the record is cleared (no stale run survives a swap)', async () => {
    // The W64 contract, layout half: the store clears `aarRecord` on a
    // spacecraft/scenario swap (twinStore.handleSelectSpacecraft /
    // handleSelectScenario), App rebuilds modalCtx with aarRecord === null, and
    // the registry must re-evaluate and UNMOUNT the aar slot — not keep the
    // previous run's debrief on screen reading the new run's telemetry. The
    // pure `modalDefVisible` gate is pinned above; this pins the RENDER path
    // end to end (store flag + record → visible slot → record gone → no dialog).
    const ctxWithRecord = makeCtx({ aarRecord: { id: 1 } as never, clearAarRecord: vi.fn() });
    const { container, rerender } = render(<ModalLayer ctx={ctxWithRecord} />);
    await waitFor(() => {
      expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    });
    expect(container.querySelector('[data-testid="aar-body"]')).not.toBeNull();

    // The swap lands: same ctx shape, record cleared.
    rerender(<ModalLayer ctx={makeCtx({ aarRecord: null, clearAarRecord: vi.fn() })} />);

    expect(container.querySelectorAll('[role="dialog"]'), 'the stale AAR dialog survived its record being cleared').toHaveLength(0);
    expect(container.querySelector('[data-testid="aar-body"]')).toBeNull();
  });

  it('a data-driven dialog that closes can be re-opened by a NEW record (the gate is not a ratchet)', async () => {
    // The mirror: after a swap clears the record, the NEXT completed run must
    // open the dialog again. A one-way latch (closed stays closed) would make
    // the trainer impossible to use a second time.
    const { container, rerender } = render(<ModalLayer ctx={makeCtx({ aarRecord: null, clearAarRecord: vi.fn() })} />);
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(0);

    rerender(<ModalLayer ctx={makeCtx({ aarRecord: null, clearAarRecord: vi.fn() })} />);
    rerender(<ModalLayer ctx={makeCtx({ aarRecord: { id: 2 } as never, clearAarRecord: vi.fn() })} />);

    await waitFor(() => {
      expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    });
    expect(container.querySelector('[data-testid="aar-body"]')).not.toBeNull();
  });

  it('a cleared record also clears the orphaned cert flag (W-layhooks: no stale open.cert)', async () => {
    // The reviewer-confirmed leak: the operator opens the certificate
    // (open.cert = true while aarRecord A is on screen), then a
    // spacecraft/scenario swap clears aarRecord IN THE STORE — a path that
    // never runs closeModalDef. Both slots unmount via visibility, but
    // open.cert survives. On the NEXT run's record the cert slot's gate
    // (open && record !== null) would then auto-open the NEW run's
    // certificate without the operator ever clicking "View Certificate".
    // ModalLayer reclaims the flag when the record is cleared.
    useModalStore.setState({ open: { cert: true } });
    const withRecord = makeCtx({ aarRecord: { id: 1 } as never, clearAarRecord: vi.fn() });
    const { container, rerender } = render(<ModalLayer ctx={withRecord} />);
    expect(useModalStore.getState().open.cert, 'fixture: cert must start open').toBe(true);

    // The swap lands: record cleared, cert flag still set (the store does not
    // touch it). The layer must reclaim it.
    rerender(<ModalLayer ctx={makeCtx({ aarRecord: null, clearAarRecord: vi.fn() })} />);
    expect(
      useModalStore.getState().open.cert,
      'open.cert survived the record being cleared — the next run would auto-open its certificate',
    ).toBeUndefined();

    // And the reclaimed state is the operator's real choice on the next run:
    // a new record with the flag unset renders AAR alone, no certificate.
    rerender(<ModalLayer ctx={makeCtx({ aarRecord: { id: 2 } as never, clearAarRecord: vi.fn() })} />);
    await waitFor(() => {
      expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    });
    expect(container.querySelector('[data-testid="aar-body"]')).not.toBeNull();
    expect(
      container.querySelector('[data-testid="cert-body"]'),
      'the new run’s certificate auto-opened from the orphaned flag',
    ).toBeNull();
  });

  it('an explicitly opened cert is NOT reclaimed while its record is still on screen', async () => {
    // The mirror guard: the reclaim must key on the RECORD, not clobber a
    // legitimate open state. Record present + open.cert = true is the
    // operator having clicked "View Certificate"; the layer must leave it.
    useModalStore.setState({ open: { cert: true } });
    render(<ModalLayer ctx={makeCtx({ aarRecord: { id: 1 } as never, clearAarRecord: vi.fn() })} />);
    expect(useModalStore.getState().open.cert, 'a live cert open was reclaimed with its record present').toBe(true);
    await waitFor(() => {
      expect(document.querySelectorAll('[data-testid="cert-body"]')).toHaveLength(1);
    });
  });
});

describe('ModalLayer — sibling-slot dialog stack ordering (production shape)', () => {
  // Same-z overlays are siblings. The certificate launched from the report must
  // be last in paint order, own escaped Tab, and close first with Escape.

  /** Render the layer with BOTH cert and aar visible (cert flag + shared record). */
  async function mountBothDialogs() {
    useModalStore.setState({ open: { cert: true } });
    const ctx = makeCtx({ aarRecord: { id: 1 } as never });
    const { container } = render(<ModalLayer ctx={ctx} />);
    await waitFor(() => {
      expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(2);
    });
    const dialogs = Array.from(container.querySelectorAll('[role="dialog"]'));
    const certDialog = dialogs.find((d) => d.textContent?.includes('CERT-DIALOG-FOCUSABLE'))!;
    const aarDialog = dialogs.find((d) => d.textContent?.includes('AAR-DIALOG-FOCUSABLE'))!;
    return { container, certDialog, aarDialog };
  }

  beforeEach(() => {
    // ModalSlot does NOT pass visibilityFilter, so <Modal> falls back to
    // DEFAULT_VISIBLE (getClientRects). jsdom never lays out, so without this
    // polyfill every focusable is filtered out and the trap is silently inert —
    // the test would pass for the wrong reason (no listener fired at all).
    Element.prototype.getClientRects = function () {
      return [{ width: 10, height: 10, top: 0, left: 0, bottom: 10, right: 10 }] as unknown as DOMRectList;
    };
  });

  it('paints the certificate above the report as a sibling', async () => {
    const { certDialog, aarDialog } = await mountBothDialogs();
    expect(aarDialog.contains(certDialog)).toBe(false);
    expect(certDialog.contains(aarDialog)).toBe(false);
    expect(aarDialog.compareDocumentPosition(certDialog) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  });

  it('routes an escaped Tab to the certificate rather than the underlying report', async () => {
    const { certDialog, aarDialog } = await mountBothDialogs();

    // Escape focus to the page background, then press Tab once. The trap must
    // bring it back to the same dialog that paints on top.
    const bg = document.createElement('button');
    bg.textContent = 'page background';
    document.body.appendChild(bg);
    bg.focus();
    expect(document.activeElement).toBe(bg);

    fireEvent.keyDown(document.body, { key: 'Tab' });

    const landed = document.activeElement as HTMLElement;
    expect(certDialog.contains(landed), 'Tab must land in the foreground certificate').toBe(true);
    expect(aarDialog.contains(landed), 'Tab must not land in the underlying report').toBe(false);
    bg.remove();
  });
});

describe('Tools menu — dialog focus handoff', () => {
  it('moves focus through the tools and returns it to the trigger on Escape', () => {
    render(<HeaderToolMenu />);
    const trigger = screen.getByRole('button', { name: /^Tools$/i });
    fireEvent.click(trigger);
    const items = screen.getAllByRole('menuitem');
    expect(items.length).toBeGreaterThan(1);
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0], { key: 'End' });
    expect(document.activeElement).toBe(items.at(-1));
    fireEvent.keyDown(items.at(-1)!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0], { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('restores focus to Tools after dismissing a dialog launched from a menu row', async () => {
    render(<><HeaderToolMenu /><ModalLayer ctx={makeCtx()} /></>);
    const trigger = screen.getByRole('button', { name: /^Tools$/i });
    trigger.focus();
    fireEvent.click(trigger);

    const tool = screen.getByRole('menuitem', { name: /open flight operations rulebook/i });
    tool.focus();
    fireEvent.click(tool);
    // Loose on purpose: this pins the focus handoff (dialog opens → focus
    // moves in → Escape returns focus to the trigger), not the dialog's
    // exact accessible-name copy — a title rename must not red it.
    const dialog = await screen.findByRole('dialog', { name: /rulebook/i });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(dialog);

    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});

/**
 * Menu geometry vs the replay footer (390px e2e, Mode 1 — PRODUCT BUG).
 *
 * The header stacks at z-20 (`relative z-20`, MissionHeader.tsx) and the
 * replay footer at z-30, so the menu's own z-50 is scoped inside the
 * header's stacking context and the footer paints OVER the menu's lower
 * rows whenever the menu extends into the footer's strip. The fix caps
 * the menu at the footer's top edge — this pins that math in jsdom by
 * seeding the two rects the measure reads (trigger bottom, footer top)
 * and a definite innerHeight (no visualViewport in jsdom, which the
 * measure already falls back from). Zero jest-dom matchers: the cap is
 * read off the inline style the menu renders.
 */
describe('Tools menu — height capped above the replay footer', () => {
  const originalRect = Element.prototype.getBoundingClientRect;
  const originalInnerHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight');

  const seedGeometry = (triggerBottom: number, footerTop: number | null) => {
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const bottom = this.getAttribute('aria-label') === 'Tools' ? triggerBottom : 0;
      const top = this.getAttribute('aria-label') === 'Telemetry replay' ? footerTop ?? 0 : 0;
      return {
        x: 0, y: top, width: 0, height: Math.max(0, bottom - top),
        top, right: 0, bottom, left: 0,
        toJSON: () => ({}),
      } as DOMRect;
    };
    if (footerTop !== null) {
      const footer = document.createElement('footer');
      footer.setAttribute('aria-label', 'Telemetry replay');
      document.body.appendChild(footer);
    }
  };

  const openMenu = () => {
    render(<HeaderToolMenu />);
    fireEvent.click(screen.getByRole('button', { name: /tools/i }));
    return screen.getByRole('menu');
  };

  afterEach(() => {
    Element.prototype.getBoundingClientRect = originalRect;
    if (originalInnerHeight) Object.defineProperty(window, 'innerHeight', originalInnerHeight);
    document.querySelectorAll('footer[aria-label="Telemetry replay"]').forEach((f) => f.remove());
  });

  it('caps the menu at the footer top when the footer intrudes', () => {
    seedGeometry(120, 700);
    // 700 (footer top) − 120 (trigger bottom) − 24 margin = 556.
    expect(openMenu().style.maxHeight).toBe('556px');
  });

  it('uses the full viewport when the footer is absent', () => {
    seedGeometry(120, null);
    // 844 (innerHeight) − 120 − 24 = 700.
    expect(openMenu().style.maxHeight).toBe('700px');
  });

  it('ignores a footer that sits below the viewport bottom', () => {
    seedGeometry(120, 900);
    expect(openMenu().style.maxHeight).toBe('700px');
  });

  it('collapses to zero rather than painting under the footer', () => {
    seedGeometry(120, 130);
    // 130 − 120 − 24 < 0 → clamped to 0.
    expect(openMenu().style.maxHeight).toBe('0px');
  });
});

describe('ModalLayer — one Escape dispatcher (I12)', () => {
  /**
   * THE DOUBLE-CLOSE THIS PINS. The header Tools menu binds its own window
   * keydown listener (ModalChrome.HeaderToolMenu) that closes the menu on
   * Escape; ModalLayer binds its own that closes the topmost modal. With the
   * menu open OVER a modal, ONE Escape fired BOTH: the menu closed and the
   * modal behind it closed too, even though the operator only dismissed the
   * menu. The menu handler now marks the event (preventDefault) and the modal
   * layer honours defaultPrevented.
   */
  it('menu Escape closes the menu only; a second Escape closes the modal', async () => {
    useModalStore.setState({ open: { theater: true } });
    const ctx = makeCtx();
    render(<ModalLayer ctx={ctx} />);
    render(<HeaderToolMenu />);
    await waitFor(() => {
      expect(useModalStore.getState().open.theater).toBe(true);
    });

    // Open the Tools menu (moves focus into it).
    fireEvent.click(screen.getByRole('button', { name: /Tools/i }));
    expect(screen.getByRole('menu')).toBeTruthy();

    // Dispatch where a REAL keydown lands: on the focused element, bubbling
    // through document to window — the path on which both listeners fire.
    // (fireEvent.keyDown(window) would only reach the window listener and the
    // menu's document listener would never run, disguising the double-close.)
    const focused = (document.activeElement ?? document.body) as HTMLElement;

    // ONE Escape: the menu closes, the theater modal STAYS.
    fireEvent.keyDown(focused, { key: 'Escape' });
    expect(screen.queryByRole('menu'), 'the menu did not close').toBeNull();
    expect(
      useModalStore.getState().open.theater,
      'one Escape closed both the menu and the modal behind it',
    ).toBe(true);

    // SECOND Escape: now the menu is gone, the modal closes.
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(useModalStore.getState().open.theater).toBeUndefined();
  });
});

describe('ModalSlot — chrome contract and error isolation', () => {
  it('wraps a dialog def in exactly one role="dialog" with an accessible name', async () => {
    const def = getModalDef('theater');
    const { container } = render(
      <ModalSlot def={def} ctx={makeCtx()} />,
    );
    // W59: awaited — the def's render body is a React.lazy chunk, so the <Modal>
    // wrapper only mounts once the chunk resolves (see the note in the layer test).
    const dialog = (await screen.findAllByRole('dialog'))[0];
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    const labelledBy = dialog.getAttribute('aria-labelledby');
    expect(labelledBy, 'dialog has no aria-labelledby').toBeTruthy();
    // The label target must actually exist — a dangling id announces nothing.
    const labelEl = container.querySelector(`#${CSS.escape(labelledBy!)}`);
    expect(labelEl, `aria-labelledby="${labelledBy}" points at no element`).not.toBeNull();
    expect(labelEl!.textContent).toBe(def.title);
    expect(dialog.getAttribute('aria-modal')).toBe('true');
  });

  it('a panel def renders NO dialog (docked panel, not a modal)', () => {
    const def = getModalDef('instructor');
    const { container } = render(<ModalSlot def={def} ctx={makeCtx()} />);
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(0);
  });

  it("renders nothing when the def's own render returns null", () => {
    // 'aar' with no record returns null from its render; the slot must not wrap a
    // null in a bare <Modal> — that would flash an empty overlay dialog.
    const def = getModalDef('aar');
    const { container } = render(<ModalSlot def={def} ctx={makeCtx({ aarRecord: null })} />);
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(0);
  });

  it('fences a throwing modal: the boundary renders instead of the console dying', () => {
    const Boom: React.FC = () => {
      throw new Error('modal chunk exploded');
    };
    const def: typeof MODAL_DEFS[number] = {
      id: 'theater',
      title: 'Exploding modal',
      routeName: '/modal:boom',
      escapeOrder: 99,
      // ModalDef.storeId is load-bearing (modalRegistry.tsx: `if (def.storeId
      // !== null) closeModalId(def.storeId)` on teardown); every shipped def
      // supplies it, so the synthetic def must too.
      storeId: 'theater',
      render: () => <Boom />,
    };
    // React logs the caught error; silence just this one so the run stays readable.
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { container } = render(<ModalSlot def={def} ctx={makeCtx()} />);
    const dialog = screen.getByRole('dialog', { name: 'Exploding modal' });
    const alert = screen.getByRole('alert');
    expect(container.querySelector('[role="alert"]')).toBe(alert);
    expect(dialog.contains(alert)).toBe(true);
    expect(screen.getByRole('heading', { name: 'Could not open: Exploding modal' })).toBeTruthy();
    spy.mockRestore();
  });
});

describe('FMECA intake — the "what now" step must exist', () => {
  /**
   * THE DEAD END THIS PINS. FmecaMappingModal declares an optional
   * `onOpenAdoption`, and for several commits no caller supplied it — so the
   * entire "What now / Open the adoption guide" action silently did not render.
   * A visitor mapped their FMECA, got a verdict, and found no next step. Same
   * class as the banner's dismiss-forever bug: a working-looking surface with a
   * door that opens onto a wall.
   *
   * Non-vacuity: withhold onNavigateView and the button disappears, which is
   * exactly the state the product shipped in.
   */
  it('renders the adoption step when the ctx can route views', async () => {
    useModalStore.setState({ open: { fmeca: true } });
    const onNavigateView = vi.fn();
    render(<ModalLayer ctx={makeCtx({ onNavigateView })} />);

    // EXPLICIT BUDGET, because FmecaMappingModal is React.lazy.
    //
    // RTL's default findBy window is 1 s. In isolation the chunk has already
    // been fetched by an earlier test or is served warm; in the full suite it
    // is a cold import and has repeatedly exceeded 1 s, failing this test with
    // "Unable to find a label with the text of /your failure modes/i" and an
    // empty <body><div/></body> — i.e. the modal had not mounted at all. That is
    // a timing artefact, not a behaviour regression, and it has now been the
    // red gate three times this session. 5 s is far above the observed cold
    // import and still fails fast on a real regression.
    const box = await screen.findByLabelText(/your failure modes/i, {}, { timeout: 5000 });
    fireEvent.change(box, { target: { value: 'Reaction wheel bearing friction' } });
    fireEvent.click(screen.getByRole('button', { name: /map my fmeca/i }));

    // Same reasoning: the results block renders after the click, and its
    // presence depends on the same lazy boundary having settled.
    const link = await screen.findByRole('button', { name: /open the adoption guide/i }, { timeout: 5000 });
    fireEvent.click(link);
    expect(onNavigateView).toHaveBeenCalledWith('adopt');
    // And the modal closed behind it, or the visitor lands on a route they cannot see.
    expect(useModalStore.getState().open.fmeca).toBeUndefined();
  });
});

describe('Plans & pricing — the modal that had no importer is now wired', () => {
  /**
   * THE ORPHAN THIS PINS. `PricingModal` was 516 lines with its own 380-line
   * suite, and on 2026-11-29 a grep of the tree found NO file importing it. It
   * rendered nowhere: a complete, honest price list that no visitor could
   * reach. The modal is now a registry def and the banner opens it.
   *
   * This asserts the two halves of the wiring that a unit test of the modal
   * itself cannot: getModalDef resolves the id, and opening it through the
   * store makes the real component appear in the layer.
   *
   * Non-vacuity: with the def removed `getModalDef('pricing')` throws.
   */
  it('resolves a registry def for the pricing id', () => {
    const def = getModalDef('pricing');
    expect(def.id).toBe('pricing');
    expect(def.title).toMatch(/pricing/i);
  });

  it('renders the real PricingModal when the id is opened', async () => {
    useModalStore.setState({ open: { pricing: true } });
    render(<ModalLayer ctx={makeCtx()} />);

    // Assert on the DIALOG and its content together, with a generous wait.
    // A bare findByText is order-fragile: under the full suite the lazy chunk
    // resolves later than in isolation, and an earlier suite's shared store
    // state can delay the render past the default timeout. Waiting on the
    // dialog role first, then reading its text, is stable either way.
    const dialog = await screen.findByRole('dialog', {}, { timeout: 5000 });
    expect(dialog.textContent ?? '').toMatch(/priced per organisation/i);
  });

  /**
   * THE BUG THIS PINS: `variant: 'panel'` renders the node BARE.
   *
   * ModalSlot (ModalChrome.tsx:171-174) wraps a def in <Modal> UNLESS
   * `variant === 'panel'`, which returns the node with no overlay. That variant
   * exists for the docked instructor side-panel, which supplies its own fixed
   * container. PricingModal renders dialog CONTENT and expects the wrapper.
   *
   * Shipped with `variant: 'panel'`, opening pricing set the store flag and drew
   * NOTHING — the modal component itself was fine (it renders 5,552 chars when
   * mounted directly) but the layer rendered it without a dialog frame. The test
   * above PASSED anyway, because `findByText` finds the content whether or not
   * it is inside a Modal — which is exactly why this needed its own assertion.
   *
   * The dialog ROLE is the thing that was missing. Asserting it here fails on
   * the panel variant and passes on the fixed def.
   */
  it('pricing opens inside a real dialog, not as a bare panel', async () => {
    useModalStore.setState({ open: { pricing: true } });
    render(<ModalLayer ctx={makeCtx()} />);

    const dialog = await screen.findByRole('dialog', {}, { timeout: 5000 });
    expect(dialog.textContent ?? '').toMatch(/plans & pricing/i);
  });

  it('the pricing def is not a panel variant', () => {
    // Direct assertion on the registry, so a future edit that re-adds
    // `variant: 'panel'` fails even if the role assertion is later loosened.
    expect(getModalDef('pricing').variant).not.toBe('panel');
  });
});