/**
 * modalStore — the overlay/modal visibility registry (Zustand).
 *
 * Before the architecture pass, every dialog's visibility was a `useState`
 * boolean in App.tsx (17 of them), each setter prop-drilled into
 * MissionHeader (22 props) and back into ModalLayer (49 props), with the
 * Escape priority hardcoded as an 18-branch chain in ModalLayer. Opening a
 * new modal meant editing four files.
 *
 * Now: ONE store keyed by ModalId, one registry (layout/modalRegistry.tsx)
 * that declares title / error-boundary route / Escape priority / header nav
 * button / render, and one hook-up point per added modal.
 *
 * The AAR dialog is deliberately NOT flag-driven: its visibility is the
 * presence of `aarRecord` (set by twinStore on scenario completion and by
 * the campaign runner), so the store-side "mission finished" signal opens
 * the dialog without the state layer importing UI concerns.
 */
import { create } from 'zustand';

export type ModalId =
  | 'aicopilot'
  | 'ml'
  | 'realdata'
  | 'spaceweather'
  | 'authoring'
  | 'fleet'
  | 'simulink'
  | 'ccsds'
  | 'rulebook'
  | 'cert'
  | 'room'
  | 'debrief'
  | 'theater'
  | 'alarmHistory'
  | 'campaign'
  | 'fmeca'
  | 'instructor'
  // The pricing surface existed, with its own 380-line test suite, and nothing
  // imported it — a complete price list with no door. See modalRegistry's
  // 'pricing' def for the wiring and ColdEntryBanner for the entry point.
  | 'pricing'
  // The pilot report and its owner-scoped AAR reader shipped fully tested and
  // mounted nowhere. This id is its door (see modalRegistry's 'pilot' def and
  // the banner / adoption-guide entry points).
  | 'pilot';

/** Flag-driven modals only; 'aar' rides on aarRecord presence (see header). */
type OpenMap = Partial<Record<ModalId, boolean>>;

interface ModalStoreState {
  open: OpenMap;
  /** ADV-01: fork preselect (mission time s) captured when FORK was pressed. */
  debriefForkTimeSec: number | undefined;
  openModal: (id: ModalId) => void;
  closeModal: (id: ModalId) => void;
  toggleModal: (id: ModalId) => void;
  /** Replay-bar FORK COUNTERFACTUAL: seed the debrief and open it. */
  requestDebriefFork: (timeSec: number | undefined) => void;
}

export const useModalStore = create<ModalStoreState>((set) => ({
  open: {},
  debriefForkTimeSec: undefined,
  openModal: (id) => set((s) => (s.open[id] ? s : { open: { ...s.open, [id]: true } })),
  closeModal: (id) =>
    set((s) => {
      if (!s.open[id]) return s;
      const next = { ...s.open };
      delete next[id];
      return { open: next };
    }),
  toggleModal: (id) => set((s) => ({ open: { ...s.open, [id]: !s.open[id] } })),
  requestDebriefFork: (timeSec) =>
    set((s) => ({ debriefForkTimeSec: timeSec, open: { ...s.open, debrief: true } })),
}));

/** Non-hook read for callbacks and the Escape chain. */
export const isModalOpen = (id: ModalId): boolean => useModalStore.getState().open[id] === true;
export const closeModalId = (id: ModalId): void => useModalStore.getState().closeModal(id);
export const openModalId = (id: ModalId): void => useModalStore.getState().openModal(id);

/**
 * True when ANY flag-driven overlay is open. The cold-entry banner's Escape
 * listener consults it so a keypress meant to close an opened dialog is never
 * also taken as the banner's dismissal (I3). Delegates to isModalOpen so the
 * strict `=== true` semantics have exactly one definition.
 */
export const isAnyModalOpen = (): boolean =>
  Object.keys(useModalStore.getState().open).some((id) => isModalOpen(id as ModalId));
