/**
 * W59 (state-folder audit): modalStore suite.
 *
 * modalStore had NO dedicated test file before this one. It is small (73
 * lines) but it is the single source of truth for EVERY overlay's visibility
 * and for the modal-layer Escape priority chain, so a silent regression here
 * is visible to the operator as "I closed the dialog and it reopened", "two
 * modals stacked", or "Escape did nothing".
 *
 * The contract pinned here is the no-op / referential-stability one. The store
 * publishes `open: OpenMap`, and ModalLayer.tsx subscribes to that map
 * WHOLESALE (`useModalStore((s) => s.open)`), so every action that does not
 * actually change visibility must leave the SAME map object in place — zustand
 * re-renders a subscriber whenever its selected value fails `Object.is`.
 * A `closeModal` on an already-closed modal that rebuilt the map would
 * re-render the entire modal layer on every Escape keypress.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  closeModalId,
  isAnyModalOpen,
  isModalOpen,
  openModalId,
  useModalStore,
  type ModalId,
} from './modalStore';

/** Every id the union declares — a new ModalId must appear here or not at all. */
const ALL_IDS: ModalId[] = [
  'aicopilot',
  'ml',
  'realdata',
  'spaceweather',
  'authoring',
  'fleet',
  'simulink',
  'ccsds',
  'rulebook',
  'cert',
  'room',
  'debrief',
  'theater',
  'alarmHistory',
  'campaign',
  'instructor',
];

const reset = (): void => {
  useModalStore.setState({ open: {}, debriefForkTimeSec: undefined });
};

describe('W59 modalStore: visibility basics', () => {
  beforeEach(reset);
  afterEach(reset);

  it('starts with every modal closed', () => {
    expect(useModalStore.getState().open).toEqual({});
    expect(useModalStore.getState().debriefForkTimeSec).toBeUndefined();
    for (const id of ALL_IDS) expect(isModalOpen(id)).toBe(false);
  });

  it('openModal / closeModal / toggleModal flip exactly one id', () => {
    openModalId('ml');
    expect(isModalOpen('ml')).toBe(true);
    expect(isModalOpen('fleet')).toBe(false); // no cross-talk

    closeModalId('ml');
    expect(isModalOpen('ml')).toBe(false);

    useModalStore.getState().toggleModal('ccsds');
    expect(isModalOpen('ccsds')).toBe(true);
    useModalStore.getState().toggleModal('ccsds');
    expect(isModalOpen('ccsds')).toBe(false);
  });

  it('independent modals coexist (opening one never closes another)', () => {
    openModalId('aicopilot');
    openModalId('theater');
    openModalId('campaign');
    expect(ALL_IDS.filter(isModalOpen).sort()).toEqual(['aicopilot', 'campaign', 'theater']);
    closeModalId('theater');
    expect(ALL_IDS.filter(isModalOpen).sort()).toEqual(['aicopilot', 'campaign']);
  });

  it('isModalOpen is strict about the boolean (a stray truthy value is not "open")', () => {
    // ModalChrome.tsx reads `s.open[id] === true`, so a non-boolean written by
    // a future caller must NOT read as open there while isModalOpen agrees.
    useModalStore.setState({ open: { ml: 1 as unknown as boolean } });
    expect(isModalOpen('ml')).toBe(false);
    useModalStore.setState({ open: { ml: true } });
    expect(isModalOpen('ml')).toBe(true);
  });

  it('every declared ModalId round-trips through the store', () => {
    for (const id of ALL_IDS) {
      openModalId(id);
      expect(isModalOpen(id), `${id} did not open`).toBe(true);
      closeModalId(id);
      expect(isModalOpen(id), `${id} did not close`).toBe(false);
    }
  });
});

describe('W59 modalStore: no-op actions preserve object identity', () => {
  beforeEach(reset);
  afterEach(reset);

  it('openModal on an ALREADY-open modal returns the SAME state object', () => {
    useModalStore.getState().openModal('ml');
    const opened = useModalStore.getState().open;
    useModalStore.getState().openModal('ml');
    expect(useModalStore.getState().open).toBe(opened);
  });

  it('closeModal on an ALREADY-closed modal leaves the open map untouched', () => {
    // Typed as a real ModalId (the action is typed against the union, so a
    // bogus id is a compile error — not a runtime case worth testing). One
    // modal is genuinely open; closing a DIFFERENT, closed one must not
    // disturb it.
    useModalStore.getState().openModal('ml');
    const before = useModalStore.getState().open;
    useModalStore.getState().closeModal('fleet');
    expect(useModalStore.getState().open).toBe(before);
    expect(useModalStore.getState().open).toEqual({ ml: true });
  });

  it('a REAL open replaces the map object (so subscribers actually re-render)', () => {
    const before = useModalStore.getState().open;
    openModalId('ml');
    expect(useModalStore.getState().open).not.toBe(before);
  });

  it('a REAL close removes the key rather than storing false', () => {
    openModalId('ml');
    openModalId('fleet');
    closeModalId('ml');
    // `'ml' in open` must be false: the Escape chain and the registry both
    // treat key-absence as "closed", and a lingering `ml: false` would make
    // `Object.keys(open)` disagree with the visible overlay set.
    expect(Object.prototype.hasOwnProperty.call(useModalStore.getState().open, 'ml')).toBe(false);
    expect(useModalStore.getState().open).toEqual({ fleet: true });
  });

  it('subscribers are notified once per real change and not at all for a no-op', () => {
    const seen: Array<Record<string, boolean>> = [];
    const un = useModalStore.subscribe((s) => seen.push(s.open));
    openModalId('ml'); // 1 real change
    openModalId('ml'); // no-op
    closeModalId('theater'); // no-op
    useModalStore.getState().toggleModal('ml'); // 1 real change
    un();
    openModalId('ml'); // after unsubscribe → nobody to hear it
    // toggleModal stores an explicit `false` (it must, to record "this one is
    // now closed" in place), whereas closeModal removes the key entirely.
    expect(seen).toEqual([{ ml: true }, { ml: false }]);
  });
});

describe('W59 modalStore: debrief fork (ADV-01)', () => {
  beforeEach(reset);
  afterEach(reset);

  it('requestDebriefFork seeds the time AND opens the debrief in one write', () => {
    useModalStore.getState().requestDebriefFork(1234.5);
    const s = useModalStore.getState();
    expect(s.debriefForkTimeSec).toBe(1234.5);
    expect(isModalOpen('debrief')).toBe(true);
  });

  it('requestDebriefFork(undefined) still opens the debrief with no fork time', () => {
    useModalStore.getState().requestDebriefFork(42);
    expect(useModalStore.getState().debriefForkTimeSec).toBe(42);
    useModalStore.getState().requestDebriefFork(undefined);
    const s = useModalStore.getState();
    expect(s.debriefForkTimeSec).toBeUndefined();
    expect(isModalOpen('debrief')).toBe(true); // still open — the click happened
  });

  it('requestDebriefFork overwrites a previous fork time (latest request wins)', () => {
    useModalStore.getState().requestDebriefFork(100);
    useModalStore.getState().requestDebriefFork(200);
    expect(useModalStore.getState().debriefForkTimeSec).toBe(200);
  });

  it('closing the debrief does not clear the fork time (it is a stored handoff)', () => {
    useModalStore.getState().requestDebriefFork(77);
    closeModalId('debrief');
    expect(isModalOpen('debrief')).toBe(false);
    // The fork instant is read by the debrief view when it mounts, so it must
    // survive the modal being dismissed — clearing it here would silently
    // replay the debrief at T+0.
    expect(useModalStore.getState().debriefForkTimeSec).toBe(77);
  });

  it('a zero fork time is honoured, not treated as absent', () => {
    // `0` is falsy: a naive `||` default would drop a fork at exactly T+0.
    useModalStore.getState().requestDebriefFork(0);
    expect(useModalStore.getState().debriefForkTimeSec).toBe(0);
  });
});

describe('W59 modalStore: isAnyModalOpen (I11 — isModalOpen gains a real consumer)', () => {
  beforeEach(reset);
  afterEach(reset);

  it('is false with every overlay closed and true once any flag is set', () => {
    expect(isAnyModalOpen()).toBe(false);
    openModalId('pricing');
    expect(isAnyModalOpen()).toBe(true);
    closeModalId('pricing');
    expect(isAnyModalOpen()).toBe(false);
  });

  it('inherits isModalOpen strictness (a stray truthy value is not "open")', () => {
    // Banner's Escape gate delegates here; a loose `Object.values().some(v => v)`
    // implementation would let `ml: 1` swallow Escape meant for the banner.
    useModalStore.setState({ open: { ml: 1 as unknown as boolean } });
    expect(isAnyModalOpen()).toBe(false);
    useModalStore.setState({ open: { ml: true, theater: false } });
    expect(isAnyModalOpen()).toBe(true);
  });
});

describe('W59 modalStore: isolation from the audit (no leaked state)', () => {  afterEach(() => {
    reset();
    vi.restoreAllMocks();
  });

  it('the reset helper used by the suites really does close everything', () => {
    for (const id of ALL_IDS) openModalId(id);
    useModalStore.getState().requestDebriefFork(5);
    expect(ALL_IDS.filter(isModalOpen)).toHaveLength(ALL_IDS.length);
    reset();
    expect(ALL_IDS.filter(isModalOpen)).toHaveLength(0);
    expect(useModalStore.getState().debriefForkTimeSec).toBeUndefined();
  });
});