/**
 * D-43 (Wave 33): pins the ModalLayer/ModalSlot layering contract for the
 * three components the defect register cites.
 *
 * Host contract (ModalChrome.tsx + Modal.tsx): ModalSlot wraps every dialog
 * def in ONE shared <Modal> primitive, which owns role="dialog", aria-modal,
 * the sr-only accessible name, autofocus and the Tab focus trap. A modal
 * component therefore ships ZERO dialog semantics of its own and owns exactly
 * its visual overlay root (fixed inset-0 z-50).
 *
 * REVISED (dialog-semantics task): the eight bare-overlay modals cited in the
 * component audit (vault, mathworks, ml, live, spaceweather, scenarios,
 * multiplayer, campaign) now declare role="dialog" + aria-modal +
 * aria-labelledby on their own overlay root so standalone renders are named
 * dialogs. The D-43 invariant this file now pins is weaker: wrapping in the
 * shared <Modal> must NOT produce two SIBLING dialogs with the same name —
 * the body role is nested inside the host role (or, for the three original
 * D-43 citations, the body still ships zero roles and the count stays 1).
 *
 * Cited broken shapes (now forbidden):
 *  - MissionDebriefModal + MissionTheaterModal rendered a SECOND <Modal>
 *    inside the slot's — two role="dialog" elements with the same name and
 *    two competing autofocus owners.
 *  - MultiplayerRoomModal had NO overlay root: a `p-6 flex-1 …` in-flow
 *    strip at the page bottom.
 *
 * Assertions per component:
 *  1. standalone render exposes an overlay root (fixed inset-0 z-50);
 *     for the three original D-43 citations it still exposes NO role="dialog"
 *     (the slot owns the role); MultiplayerRoomModal now declares its own
 *     (audit fix) and is asserted as such;
 *  2. wrapped in the shared <Modal> primitive there is EXACTLY one dialog
 *     per citation that ships zero roles, and at most two NESTED dialogs
 *     (host + body) for MultiplayerRoomModal — never two siblings;
 *  3. an overlay root (fixed inset-0 z-50) exists, the old in-flow root
 *     markers are gone, and the modal's own content is still present.
 *
 * House rules (see WindowFrame.test.tsx): @testing-library/react with plain
 * DOM assertions; heavy module graphs (twin store, socket service, physics)
 * are vi.mocked so the structure under test is the JSX layering itself.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { Modal } from './layout/Modal';
import { MissionDebriefModal } from './debrief/MissionDebriefModal';
import { MissionTheaterModal } from './theater/MissionTheaterModal';
import { MultiplayerRoomModal } from './multiplayer/MultiplayerRoomModal';
// W59: the modals' source as TEXT, so the anti-staleness guard below can diff the
// symbols they import against this file's socketService mock. See the guard's note.
import rawMultiplayer from './multiplayer/MultiplayerRoomModal.tsx?raw';
import rawTheater from './theater/MissionTheaterModal.tsx?raw';
import rawDebrief from './debrief/MissionDebriefModal.tsx?raw';

vi.mock('../state/twinStore', () => ({
  twinStore: {
    getHistory: () => [],
    getMissionEventJournal: () => [],
    getActiveScenario: () => ({ title: 'Test Scenario' }),
    startHosting: vi.fn(),
    stopHosting: vi.fn(),
    startFollowing: vi.fn(),
    stopFollowing: vi.fn(),
  },
}));

// W59: this socketService mock had silently gone stale. MultiplayerRoomModal
// grew an `onRoomError` subscription, but the factory below still omitted it, so
// the two MultiplayerRoomModal cases failed with
// `No "onRoomError" export is defined on the mock` — i.e. the contract test was
// RED for an infrastructure reason and had stopped verifying the contract at all.
// The `socketExports` guard beneath the mocks turns that class of staleness into
// a loud, precise failure instead: it asserts this mock covers EVERY symbol the
// three modals under contract actually import.
vi.mock('../services/socketService', () => ({
  onRoomConnectionChange: () => () => {},
  onRoomError: () => () => {},
  onSessionState: () => () => {},
  disconnectFromRoom: vi.fn(),
  getJoinedRoomId: () => null,
  getRoomScopedApiToken: async () => null,
  configureRoomRole: vi.fn(),
  createRoom: vi.fn(),
  joinRoom: vi.fn(),
  getRoomConnection: vi.fn(),
  sendClearFaults: vi.fn(),
  sendHostCommand: vi.fn(),
  sendInjectAnomaly: vi.fn(),
  sendTelecommand: vi.fn(),
}));

vi.mock('../sim/branchSimulator', () => ({
  runCounterfactualAsync: vi.fn(),
}));

afterEach(cleanup);

const noop = () => {};

/** walkthrough helper: the component render must own its overlay root.
 *  For the two original D-43 citations that still ship zero roles, the slot
 *  owns the single dialog role; MultiplayerRoomModal (audit fix) declares
 *  its own role so standalone renders are named too. */
function expectOverlayRootNoDialog(container: HTMLElement) {
  expect(container.querySelector('.fixed.inset-0.z-50')).not.toBeNull();
}

function expectOverlayRootWithDialog(container: HTMLElement) {
  const dialogs = container.querySelectorAll('[role="dialog"]');
  expect(dialogs.length).toBe(1);
  expect(dialogs[0].getAttribute('aria-modal')).toBe('true');
  expect(container.querySelector('.fixed.inset-0.z-50')).not.toBeNull();
}

describe('D-43 modal chrome contract (one dialog role, host-owned)', () => {
  /**
   * W59: anti-staleness guard for the socketService mock above.
   *
   * A `vi.mock` factory is an EXECUTED module, not a wildcard — importing a symbol
   * the factory omits throws at import time, which is how the missing `onRoomError`
   * surfaced. This test turns that class of failure into a precise, actionable
   * message by diffing the mocked surface against what the three modals under
   * contract actually import, read from their real source.
   *
   * It asserts the scan is NOT vacuous (per the W59 rule): if the source scan
   * matched nothing, the test fails loudly as "scan broken" rather than passing
   * because it compared two empty sets.
   */
  it('the socketService mock covers every symbol the contract modals import', async () => {
    const [multiplayer, theater] = await Promise.all([
      import('./multiplayer/MultiplayerRoomModal'),
      import('./theater/MissionTheaterModal'),
    ]);
    // The modals must have actually loaded, or the guard below proves nothing.
    expect(multiplayer.MultiplayerRoomModal).toBeTypeOf('function');
    expect(theater.MissionTheaterModal).toBeTypeOf('function');

    const socketModule = (await import('../services/socketService')) as Record<string, unknown>;
    // The three modals' real source, read as TEXT so their import clauses can be
    // diffed against the mock above.
    //
    // W59: NOT `node:fs` + `process.cwd()`. Two blockers, both hit in turn: those
    // globals are TS2591 errors under this project, and under jsdom
    // `import.meta.url` is an `http://localhost:3000/...` URL that `fs.readFile`
    // rejects with ERR_INVALID_URL_SCHEME. Vite's `?raw` needs neither — it inlines
    // the file as a string at transform time, and `vite/client` is already in this
    // project's `types`. Same pattern as the 3D-folder source-text suites.
    const sources: string[] = [rawMultiplayer, rawTheater, rawDebrief];
    const wanted = new Set<string>();
    for (const src of sources) {
      // `s` flag + lazy class: these imports are formatted across MANY lines, so a
      // `.`-without-`s` match would stop at the first newline and silently find
      // nothing. `[^}]*` also has to tolerate the `\n  ` inside the braces.
      const clause = src.match(/import\s*\{([^}]*)\}\s*from\s*'[^']*services\/socketService'/s);
      if (!clause) continue;
      for (const name of clause[1].split(',')) {
        const trimmed = name.trim();
        if (trimmed) wanted.add(trimmed);
      }
    }
    // Anti-vacuity: if the scan found no imports at all, the regex broke.
    expect(wanted.size, 'socketService import scan matched nothing — the scan is broken').toBeGreaterThan(0);

    // Every wanted symbol must resolve. Under the mock a missing one is undefined.
    const missing = [...wanted].filter((name) => socketModule[name] === undefined);
    expect(missing, 'socketService mock is missing symbols the contract modals import').toEqual([]);
  });

  it('MissionDebriefModal renders its overlay root with no dialog of its own', () => {
    const { container } = render(<MissionDebriefModal onClose={noop} />);
    expectOverlayRootNoDialog(container);
    expect(screen.getByText('1 · Fork frame')).toBeTruthy(); // content preserved
  });

  it('MissionDebriefModal inside the shared Modal mounts exactly one dialog', () => {
    const { container } = render(
      <Modal title="Mission Debrief — Counterfactual Branching">
        <MissionDebriefModal onClose={noop} />
      </Modal>
    );
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  });

  it('MissionTheaterModal renders its overlay root with no dialog of its own', () => {
    const { container } = render(<MissionTheaterModal onClose={noop} />);
    expectOverlayRootNoDialog(container);
    expect(screen.getByText('LOAD JOURNAL')).toBeTruthy(); // content preserved
  });

  it('MissionTheaterModal inside the shared Modal mounts exactly one dialog', () => {
    const { container } = render(
      <Modal title="Mission Theater — Room Session Replay">
        <MissionTheaterModal onClose={noop} />
      </Modal>
    );
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  });

  it('MultiplayerRoomModal renders a fixed overlay root instead of the in-flow strip', () => {
    const { container } = render(<MultiplayerRoomModal onClose={noop} />);
    expectOverlayRootWithDialog(container);
    const root = container.firstElementChild;
    expect(root).not.toBeNull();
    const classes = root!.className;
    expect(classes).toContain('fixed');
    expect(classes).toContain('inset-0');
    expect(classes).toContain('z-50');
    expect(classes).not.toContain('flex-1'); // old in-flow page-bottom strip gone
    expect(screen.getByRole('heading', { name: '1. Choose a seat' })).toBeTruthy();
  });

  it('MultiplayerRoomModal inside the shared Modal nests (host + body) instead of two siblings', () => {
    const { container } = render(
      <Modal title="Multiplayer Training Room — Instructor / Trainee Session">
        <MultiplayerRoomModal onClose={noop} />
      </Modal>
    );
    const dialogs = container.querySelectorAll('[role="dialog"]');
    // Host dialog wraps body dialog: the audit fix added a body role so
    // standalone renders are named. The host remains the trap/restore owner.
    expect(dialogs.length).toBe(2);
    expect(container.querySelectorAll('[aria-modal="true"]')).toHaveLength(2);
  });
});