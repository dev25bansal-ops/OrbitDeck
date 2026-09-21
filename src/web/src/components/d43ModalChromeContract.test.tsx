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
 * Cited broken shapes (now forbidden):
 *  - MissionDebriefModal + MissionTheaterModal rendered a SECOND <Modal>
 *    inside the slot's — two role="dialog" elements with the same name and
 *    two competing autofocus owners.
 *  - MultiplayerRoomModal had NO overlay root: a `p-6 flex-1 …` in-flow
 *    strip at the page bottom.
 *
 * Assertions per component:
 *  1. standalone render exposes NO role="dialog" (the slot owns the role);
 *  2. wrapped in the shared <Modal> primitive there is EXACTLY one
 *     role="dialog";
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

vi.mock('../services/socketService', () => ({
  onRoomConnectionChange: () => () => {},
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

/** walkthrough helper: the component render must own its overlay root and
 *  hand ZERO dialog roles (plus its pre-fix behavior was the opposite). */
function expectOverlayRootNoDialog(container: HTMLElement) {
  expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(0);
  expect(container.querySelector('.fixed.inset-0.z-50')).not.toBeNull();
}

describe('D-43 modal chrome contract (one dialog role, host-owned)', () => {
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
    expectOverlayRootNoDialog(container);
    const root = container.firstElementChild;
    expect(root).not.toBeNull();
    const classes = root!.className;
    expect(classes).toContain('fixed');
    expect(classes).toContain('inset-0');
    expect(classes).toContain('z-50');
    expect(classes).not.toContain('flex-1'); // old in-flow page-bottom strip gone
    expect(screen.getByText('SEAT ROLE')).toBeTruthy(); // content preserved
  });

  it('MultiplayerRoomModal inside the shared Modal mounts exactly one dialog', () => {
    const { container } = render(
      <Modal title="Multiplayer Training Room — Instructor / Trainee Session">
        <MultiplayerRoomModal onClose={noop} />
      </Modal>
    );
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  });
});