/**
 * PilotReportModal — the mount contract for the pilot report surface.
 *
 * WHY THIS FILE EXISTS. `PilotReport` and `aarHistory` shipped fully tested and
 * wired to NOTHING: an independent check found no importer of PilotReport
 * outside its own directory. A complete, honest report with a door onto a wall
 * is this session's recurring defect class. This suite pins the mount itself:
 *
 *   1. THE REPORT ACTUALLY RENDERS (RED first). The modal is mounted the way the
 *      registry mounts it, its fetch is stubbed at the global boundary the way
 *      PilotReport.test.tsx stubs it, and the heading + a fixture row must
 *      appear. Before the modal existed this could not pass.
 *
 *   2. THE D-43 CHROME CONTRACT. The registry wraps a dialog def in the shared
 *      <Modal> primitive, which owns role="dialog" / aria-modal / the focus
 *      trap. So the modal body itself must ship ZERO dialog semantics: a bare
 *      render has an overlay root and no role="dialog"; wrapped in <Modal> it
 *      has exactly one.
 *
 *   3. AN ANONYMOUS VISITOR READS A QUIET STATE, NOT AN ERROR BANNER. PilotReport
 *      is owner-scoped; a session with no gateway token cannot read stored runs.
 *      That is a NORMAL condition (aarHistory.ts says so), so the no-token state
 *      must not carry role="alert" or the critical colour — a visitor who simply
 *      has not signed in must not be shown a fault.
 *
 *   4. IT DOES NOT WIDEN THE DOCUMENT. jsdom has no layout engine, so pixel
 *      overflow cannot be measured here; what CAN be pinned is the structural
 *      bound the console-fit work relies on — a full-width panel capped by a
 *      max-width, inside an inset overlay with padding, with the report's own
 *      table region scrolling horizontally rather than pushing the page.
 *
 * House rules: ZERO jest-dom matchers, literal fixtures, fetch stubbed at the
 * global boundary, injected deterministic `storedAt` values (never `new Date()`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { PilotReportModal } from './PilotReportModal';
import { Modal } from '../layout/Modal';
import type { StoredAarRecord } from '../../services/aarHistory';

vi.mock('../../services/apiAuth', () => ({
  getApiToken: vi.fn().mockResolvedValue('test-token'),
  clearApiToken: vi.fn(),
}));

import { getApiToken } from '../../services/apiAuth';

/** One complete stored record literal, every renderable field present. */
const record = (overrides: Partial<StoredAarRecord> = {}): StoredAarRecord => ({
  id: 'rec-mount-1',
  scenarioId: 'SCN-RW2-01',
  scenarioTitle: 'RW-2 Bearing Friction — Separation Tip-Off',
  startTime: 1_760_000_000_000,
  endTime: 1_760_000_090_000,
  durationSeconds: 90,
  stepsCompleted: 4,
  totalSteps: 4,
  status: 'Recovered',
  score: 91,
  reactionTimeSeconds: 8,
  hesitationCount: 1,
  mistakes: [],
  seniorBaselineComparison: {
    expertTimeSeconds: 95,
    averageOperatorTimeSeconds: 165,
    userTimeSeconds: 90,
    basis: 'planning_estimate',
  },
  telemetryLogCount: 512,
  subsystemIntegrityPcts: { adcs: 100, eps: 96, thermal: 98, comms: 100 },
  ...overrides,
});

const FIXTURE = [
  { id: 'rec-mount-1', storedAt: '2026-11-02T07:15:00.000Z', record: record() },
];

function stubFetchOk(body: unknown): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, status: 200, json: async () => body })),
  );
}

const noop = () => undefined;

beforeEach(() => {
  vi.mocked(getApiToken).mockReset().mockResolvedValue('test-token');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('PilotReportModal — the report is actually mounted and reads the store', () => {
  it('renders the pilot-report heading and a stored fixture row', async () => {
    stubFetchOk({ aars: FIXTURE, total: 1, returned: 1, limit: 50, offset: 0 });
    render(<PilotReportModal onClose={noop} />);

    // The heading is the visible proof the surface mounted. Level 2 is the
    // report's own heading; the modal chrome's h2 carries the def title, so
    // match by level so both cannot satisfy the assertion.
    await waitFor(() => {
      expect(screen.getByTestId('pilot-modal')).not.toBeNull();
    });
    expect(screen.getByRole('heading', { level: 2, name: /pilot report stored run trajectory/i })).not.toBeNull();
    expect(screen.getByRole('heading', { level: 3, name: 'Source and scope' })).not.toBeNull();

    // And the report read the stubbed store: the fixture's own row appears.
    await waitFor(() => {
      expect(screen.getByTestId('pilot-row-rec-mount-1')).not.toBeNull();
    });
    const row = screen.getByTestId('pilot-row-rec-mount-1');
    expect(row.textContent).toContain(FIXTURE[0].record.scenarioTitle);
    expect(row.textContent).toContain('91');
  });

  it('closes when the close control is clicked', () => {
    stubFetchOk({ aars: [] });
    const onClose = vi.fn();
    render(<PilotReportModal onClose={onClose} />);
    screen.getByRole('button', { name: /close pilot report/i }).click();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('PilotReportModal — D-43 chrome contract (host owns the dialog role)', () => {
  it('bare render has an overlay root and ships NO role="dialog" of its own', async () => {
    stubFetchOk({ aars: [] });
    const { container } = render(<PilotReportModal onClose={noop} />);
    const overlay = container.querySelector('[data-testid="pilot-modal"]');
    expect(overlay).not.toBeNull();
    expect(overlay!.className).toContain('fixed');
    expect(overlay!.className).toContain('inset-0');
    expect(overlay!.className).toContain('z-50');
    // The <Modal> slot supplies the role; the body must not declare a second one.
    expect(container.querySelectorAll('[role="dialog"]').length).toBe(0);
  });

  it('wrapped in the shared <Modal> there is exactly one dialog', async () => {
    stubFetchOk({ aars: [] });
    const { container } = render(
      <Modal title="Pilot Report — Stored Run Trajectory">
        <PilotReportModal onClose={noop} />
      </Modal>,
    );
    expect(container.querySelectorAll('[role="dialog"]').length).toBe(1);
  });
});

describe('PilotReportModal — an anonymous visitor sees a quiet state, not a fault', () => {
  it('a missing token reads as a quiet note with no alert role and no numbers', async () => {
    vi.mocked(getApiToken).mockResolvedValue(null);
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ aars: FIXTURE }) }));
    vi.stubGlobal('fetch', fetchMock);

    render(<PilotReportModal onClose={noop} />);

    await waitFor(() => {
      expect(screen.getByTestId('pilot-failure')).not.toBeNull();
    });
    const failure = screen.getByTestId('pilot-failure');
    // The reason is tagged, but the presentation is quiet — no alert, no red.
    expect(failure.getAttribute('data-reason')).toBe('no-token');
    expect(failure.getAttribute('role')).not.toBe('alert');
    expect(failure.className).not.toContain('mcc-critical');
    // And it does not fabricate a history or a number.
    expect(failure.textContent).not.toContain('No stored runs yet');
    expect(document.body.textContent ?? '').not.toMatch(/\d+(\.\d+)? ?s vs expert/);
    // The scope is honest: no request was attempted without a token.
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('PilotReportModal — bounded layout that does not widen the document', () => {
  it('is a full-width panel capped by a max-width, scrolling its own body and table', async () => {
    stubFetchOk({ aars: FIXTURE });
    render(<PilotReportModal onClose={noop} />);
    // The table renders only after the stubbed fetch resolves.
    await waitFor(() => {
      expect(screen.getByTestId('pilot-row-rec-mount-1')).not.toBeNull();
    });

    const panel = screen.getByTestId('pilot-modal-panel');
    expect(panel.className).toContain('w-full');
    expect(panel.className).toMatch(/max-w-\S+/); // never an unbounded width
    expect(panel.className).not.toMatch(/\bw-\[\d+px\]/); // no fixed pixel width

    const body = screen.getByTestId('pilot-modal-body');
    expect(body.className).toContain('overflow-y-auto');

    const overlay = screen.getByTestId('pilot-modal');
    expect(overlay.className).toMatch(/\bp-\d/); // padding keeps the panel off the edge

    // The report's own table region scrolls horizontally rather than pushing the
    // page wide (PilotReport already owns this wrapper).
    const tableRegion = document.querySelector('[aria-label="Stored run table"]');
    expect(tableRegion).not.toBeNull();
    expect(tableRegion!.className).toContain('overflow-x-auto');
    expect(tableRegion!.className).toContain('max-w-full');
    expect(tableRegion!.getAttribute('tabindex')).toBe('0');
    expect(tableRegion!.querySelector('table')).toBe(screen.getByTestId('pilot-table'));
  });
});
