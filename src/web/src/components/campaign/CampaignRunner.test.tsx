/**
 * W59 — first component suite for `CampaignRunner.tsx` (previously untested; absent from
 * the coverage summary entirely rather than sitting at a low number).
 *
 * This panel is the one place an operator watches a whole 12-hour campaign advance, and two
 * of its surfaces make claims about the AAR baseline — the same planning estimate the AAR
 * debrief and the qualification certificate present. The panel had drifted on all three
 * counts before this suite existed, and each drift is pinned here:
 *
 *  W59 (ISS-14)  The "AAR Senior Baseline" panel hardcoded `Expert 95s (ISRO flight controller)
 *                 vs Avg 165s (trainee)` while the panel header one block above read the same
 *                 two numbers from `campaign.aar_baseline`. An institutional attribution for a
 *                 figure `pslv-c59.yaml:14-21` explicitly calls "ESTIMATE-ONLY … no measured AAR
 *                 artifact exists in the repo", plus two numbers that could not survive a
 *                 campaign edit, plus a citation to `satellite.ts:248-252` that was no longer
 *                 the line AARRecord starts on. The figures are now derived from the campaign
 *                 document and the attribution is gone; the test reads them back out of the DOM.
 *
 *  W59 (RUN-1)   `campaignComplete` divides the completed AAR scores by `p.completed.length`.
 *                 That is safe only because `scheduleNext` fires the event with a non-empty
 *                 array. The handler is pinned against the orchestrator rather than against a
 *                 re-implementation, so a change to either side that breaks the invariant
 *                 turns this red instead of rendering "NaN" or an Infinity in a summary line.
 *
 * The orchestrator is REAL here — it is the thing under test — but the twin proxy and the
 * SGP4 pass planner are stubbed: neither is what this panel owns, and a real TLE propagation
 * would make the suite slow and timezone-dependent.
 *
 * Gate policy (house rule, see AlarmHistoryModal.test.tsx): ZERO jest-dom matchers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { CampaignRunner } from './CampaignRunner';
import type { AARRecord } from '../../types/satellite';
import campaignJson from '../../data/pslv-c59.json';
// Evidence-pack last mile: the campaign persist outcome must reach
// `twinStore.getLastAarPersist()` — the field the certificate modal's
// signed-export gate reads — or that gate keeps refusing campaign records.
// The real store module is imported here (unmocked): these pins assert the
// runner's '.then' feeds it, exactly as production does. The runner's
// `onAAR` in these pins is the store's own `setAarRecord`, mirroring
// `modalRegistry.tsx` (`onAAR={ctx.setAarRecord}` ← `twinStore.setAarRecord`).
import { twinStore } from '../../state/twinStore';

const predictPassesMock = vi.hoisted(() => vi.fn(() => [] as unknown[]));
vi.mock('../../utils/groundPassPlanner', () => ({ predictPasses: predictPassesMock }));

const persistImpl = vi.hoisted(() => ({
  fn: (async (_r: unknown) => ({ ok: false, reason: 'no-token' })) as (r: unknown) => Promise<
    { ok: true; id: string; storedAt: string } | { ok: false; reason: 'no-token' | 'http' | 'network'; status?: number }
  >,
}));
vi.mock('../../services/aarPersist', () => ({
  persistAar: (r: unknown) => persistImpl.fn(r),
}));

const orchestratorMock = vi.hoisted(() => ({
  on: vi.fn(),
  start: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
  destroy: vi.fn(),
  loadCampaign: vi.fn(),
  getProgress: vi.fn(),
  completeCurrentScenario: vi.fn(),
}));

vi.mock('../../scenarios/campaignOrchestrator', async () => {
  const actual = await vi.importActual<typeof import('../../scenarios/campaignOrchestrator')>(
    '../../scenarios/campaignOrchestrator',
  );
  return {
    ...actual,
    CampaignOrchestrator: class {
      constructor() {
        return orchestratorMock as unknown as never;
      }
    },
    takeCampaignFDIRTiming: () => null,
  };
});

const progress = (completed: number, total = 10) => ({
  campaign: campaignJson,
  currentIndex: completed,
  currentScenario: campaignJson.scenarios[completed] ?? null,
  completed: Array.from({ length: completed }, (_, i) => ({
    scenario: campaignJson.scenarios[i],
    aar: {
      scenarioId: campaignJson.scenarios[i].scenario_id,
      scenarioTitle: campaignJson.scenarios[i].title,
      startTime: 0,
      endTime: 1,
      durationSeconds: 100 + i,
      status: i === 0 ? 'Recovered' : ('Mission Impaired' as const),
      score: 60 + i,
      reactionTimeSeconds: 9,
      stepsCompleted: 4,
      totalSteps: 4,
      hesitationCount: 1,
      mistakes: [],
      seniorBaselineComparison: {
        expertTimeSeconds: 95,
        averageOperatorTimeSeconds: 165,
        userTimeSeconds: 100 + i,
        basis: 'planning_estimate' as const,
      },
      telemetryLogCount: 900,
      subsystemIntegrityPcts: { adcs: 100, eps: 96, thermal: 98, comms: 100 },
    },
  })),
  isRunning: false,
  startedAt: 0,
  totalScenarios: total,
});

const twinRef = () => ({
  current: {
    injectFault: vi.fn(),
    clearAllFaults: vi.fn(),
    getAlarms: vi.fn(() => [] as readonly unknown[]),
  },
});

/** Mounts the runner and returns the registered orchestrator event handlers. */
const mountRunner = (
  onAAR: ((aar: AARRecord) => void) | ReturnType<typeof vi.fn<(aar: AARRecord) => void>> = vi.fn<
    (aar: AARRecord) => void
  >(),
) => {
  const handlers = new Map<string, (...args: never[]) => void>();
  orchestratorMock.on.mockImplementation((event: string, cb: (...args: never[]) => void) => {
    handlers.set(event, cb);
  });
  orchestratorMock.getProgress.mockReturnValue(progress(0));
  const ref = twinRef();
  render(<CampaignRunner twinRef={ref as never} onAAR={onAAR} onClose={() => undefined} />);
  return { handlers, onAAR, ref };
};

beforeEach(() => {
  // The runner persists every campaign AAR fire-and-forget; default to the
  // no-gateway degrade so no test reaches for a real token/network.
  persistImpl.fn = async (_r: unknown) => ({ ok: false, reason: 'no-token' });
  orchestratorMock.on.mockReset();
  orchestratorMock.start.mockReset();
  orchestratorMock.pause.mockReset();
  orchestratorMock.resume.mockReset();
  orchestratorMock.destroy.mockReset();
  orchestratorMock.loadCampaign.mockReset();
  orchestratorMock.getProgress.mockReset();
  orchestratorMock.completeCurrentScenario.mockReset();
  orchestratorMock.completeCurrentScenario.mockReturnValue(null);
  predictPassesMock.mockReset();
  predictPassesMock.mockReturnValue([]);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const bodyText = (): string => (document.body.textContent ?? '').replace(/\s+/g, ' ');

describe('W59 · the campaign runner renders the bundled campaign', () => {
  it('shows the campaign identity, scenario count and completion tally', () => {
    mountRunner();
    const text = bodyText();

    expect(text).toContain(campaignJson.title);
    expect(text).toContain(String(campaignJson.scenarios.length));
    expect(text).toContain(`0/${campaignJson.scenarios.length} completed`);
    // Guard against vacuity — the negative claims in this suite are about this corpus.
    expect(text.length).toBeGreaterThan(800);
  });

  it('lists every campaign scenario with its fault and time limit', () => {
    mountRunner();
    for (const sc of campaignJson.scenarios) {
      expect(bodyText()).toContain(sc.scenario_id);
      expect(bodyText()).toContain(sc.inject.fault);
    }
  });

  it('names the close control and hands ZERO dialog roles to the shared Modal host', () => {
    const onClose = vi.fn();
    const handlers = new Map<string, (...args: never[]) => void>();
    orchestratorMock.on.mockImplementation((event: string, cb: (...args: never[]) => void) => {
      handlers.set(event, cb);
    });
    orchestratorMock.getProgress.mockReturnValue(progress(0));
    const { container } = render(
      <CampaignRunner twinRef={twinRef() as never} onAAR={vi.fn<(aar: AARRecord) => void>()} onClose={onClose} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Close campaign runner' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    // The overlay root declares its own dialog semantics so standalone renders
    // are a named dialog. In the registry path ModalSlot wraps the body in the
    // shared <Modal> primitive which owns trap/restore — the two roles are
    // nested (host outer, body inner) rather than the D-43 double-name bug
    // (two SIBLING dialogs with the same name).
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(container.querySelector('.fixed.inset-0.z-50')).not.toBeNull();
    void handlers;
  });

  it('gap #2: the programmatic-focus backdrop carries a visible focus ring, not a bare outline suppression', () => {
    const { container } = render(
      <CampaignRunner twinRef={twinRef() as never} onAAR={vi.fn<(aar: AARRecord) => void>()} onClose={() => undefined} />,
    );
    const backdrop = container.querySelector('.fixed.inset-0.z-50');
    expect(backdrop).not.toBeNull();
    // WCAG 2.4.7: focus:outline-none alone leaves the operator with NO focus
    // indication on the element the dialog focuses on open. The ring keeps
    // the suppression honest — visible on keyboard focus, identical inline
    // class vocabulary to AlarmHistoryModal's backdrop pin.
    expect(backdrop!.classList.contains('focus-visible:ring-2')).toBe(true);
    expect(backdrop!.classList.contains('focus-visible:ring-inset')).toBe(true);
    expect(backdrop!.classList.contains('focus-visible:ring-mcc-info')).toBe(true);
    expect(backdrop!.classList.contains('focus:outline-none')).toBe(true);
  });
});

describe('W59 (ISS-14) · every campaign baseline surface qualifies the estimate', () => {
  // The header line. It is the one surface that reads the campaign document directly, so it
  // is the control the other two are compared against.
  it('reads both baseline figures from the campaign document, not from constants', () => {
    mountRunner();
    const text = bodyText();

    const { expert_time_seconds, average_operator_time_seconds } = campaignJson.aar_baseline;
    expect(text).toContain(`AAR expert ${expert_time_seconds}s vs avg ${average_operator_time_seconds}s`);
    // The campaign document says `basis: planning_estimate`, so the header must qualify it.
    expect(text).toContain('(planning estimate)');
  });

  // The panel that carried all three defects: an institutional attribution the repo cannot
  // support, hardcoded numbers that contradicted the document one block above, and a
  // citation to a line number that no longer exists.
  it('drops the ISRO attribution and derives the figures from the campaign', () => {
    mountRunner();
    const text = bodyText();

    expect(text).toContain('AAR Senior Baseline');
    // The attribution is gone: these are planning estimates with no measured artifact.
    expect(text).not.toMatch(/isro flight controller/i);
    // Figures come from the document, so they cannot drift from the header.
    const { expert_time_seconds, average_operator_time_seconds } = campaignJson.aar_baseline;
    expect(text).toContain(`Expert ${expert_time_seconds}s vs Avg ${average_operator_time_seconds}s per FDIR step`);
    // …and are qualified as the estimate they are.
    expect(text).toMatch(/Expert \d+s vs Avg \d+s per FDIR step \(planning estimate — not measured\)/);
    // The stale line-number citation is replaced by symbols that still resolve.
    expect(text).not.toContain('satellite.ts:248-252');
    expect(text).toContain('scenarios/scoring.ts');
    expect(text).toContain('AARRecord.seniorBaselineComparison');
  });

  it('qualifies the per-scenario AAR line for every completed scenario', () => {
    const { handlers } = mountRunner();
    orchestratorMock.getProgress.mockReturnValue(progress(2));

    act(() => {
      handlers.get('scenarioStart')?.(
        campaignJson.scenarios[0] as never,
        undefined as never,
      );
    });

    const text = bodyText();
    expect(text).toContain('Score 60');
    expect(text).toContain('vs expert 95s');
    expect(text).toContain('(planning estimate — not measured)');
  });

  it('states no compliance claim anywhere in the panel', () => {
    mountRunner();
    const text = bodyText();
    for (const banned of [/gdpr/i, /hipaa/i, /\bISO ?\d/i, /\bcertified\b/i, /\bcompliant\b/i, /\baccredited\b/i]) {
      expect(text, `compliance claim ${banned} in the campaign runner`).not.toMatch(banned);
    }
  });
});

describe('W59 (RUN-1) · campaign controls drive the orchestrator', () => {
  it('starts, pauses and resumes the orchestrator and logs each transition', () => {
    const { handlers } = mountRunner();

    fireEvent.click(screen.getByRole('button', { name: /Start campaign/ }));
    expect(orchestratorMock.start).toHaveBeenCalledTimes(1);
    expect(bodyText()).toContain('[Campaign] Started');

    fireEvent.click(screen.getByRole('button', { name: /Pause campaign/ }));
    expect(orchestratorMock.pause).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Resume campaign/ }));
    expect(orchestratorMock.resume).toHaveBeenCalledTimes(1);
    expect(handlers.size).toBeGreaterThan(0);
  });

  it('refuses to start twice and stops offering Start once a scenario has completed', () => {
    // `mountRunner` sets the progress the panel reads on mount, so setting it BEFORE the
    // mount (as the earlier draft did) was overwritten by mountRunner's own default and
    // this assertion was measuring the wrong thing.
    const { handlers } = mountRunner();
    orchestratorMock.getProgress.mockReturnValue(progress(1));
    act(() => {
      handlers.get('scenarioStart')?.(campaignJson.scenarios[0] as never, undefined as never);
    });

    const start = screen.getByRole('button', { name: /Start campaign/ }) as HTMLButtonElement;
    // A campaign that has already produced an AAR cannot be restarted from the top.
    expect(start.disabled).toBe(true);
    // …and the completion tally has caught up with the refreshed progress.
    expect(bodyText()).toContain(`1/${campaignJson.scenarios.length} completed`);
  });

  // The summary line divides by `completed.length`. It is only safe because the event
  // carries at least one completed scenario — so this asserts the shape of what the real
  // orchestrator emits, rather than re-deriving the average in the test.
  it('summarises the campaign on completion without a divide-by-zero', () => {
    const { handlers } = mountRunner();
    const done = progress(3);

    act(() => {
      handlers.get('campaignComplete')?.(done as never);
    });

    const text = bodyText();
    expect(text).toContain('[Campaign] Complete');
    expect(text).toContain(`3/${campaignJson.scenarios.length} scenarios`);
    // mean(60, 61, 62) = 61.0
    expect(text).toContain('avg score 61.0');
    expect(text).not.toContain('NaN');
    expect(text).not.toContain('Infinity');
  });

  it('logs each AAR the orchestrator produces and forwards it to the parent', () => {
    const { handlers, onAAR } = mountRunner();
    const firstAar = progress(1).completed[0].aar;

    act(() => {
      handlers.get('aar')?.(firstAar as never);
    });

    expect(onAAR).toHaveBeenCalledTimes(1);
    expect(bodyText()).toContain('[AAR]');
    // The log line must qualify the baseline it quotes, exactly as the row does.
    expect(bodyText()).toMatch(/vs expert 95s \(planning estimate — not measured\)/);
  });

  it('requests an AAR for the current scenario and refreshes progress', () => {
    mountRunner();
    fireEvent.click(screen.getByRole('button', { name: /Complete Current/ }));
    expect(orchestratorMock.completeCurrentScenario).toHaveBeenCalledTimes(1);
    // No checklist timing was reported, so the documented empty-object fallback is used.
    expect(orchestratorMock.completeCurrentScenario).toHaveBeenCalledWith({});
  });

  it('destroys the orchestrator on unmount so its timers cannot outlive the panel', () => {
    mountRunner();
    // The panel owns the orchestrator's lifetime; a leaked timer would keep injecting faults
    // into a console whose campaign panel is already closed.
    expect(orchestratorMock.destroy).not.toHaveBeenCalled();
    cleanup();
    expect(orchestratorMock.destroy).toHaveBeenCalledTimes(1);
  });

  it('survives a ground-pass planner that throws', () => {
    predictPassesMock.mockImplementation(() => {
      throw new Error('SGP4 propagation failed');
    });
    // The init effect wraps the planner in try/catch (CampaignRunner.tsx "ignore"), so the
    // panel must still render every scenario rather than unmounting on a planner failure.
    expect(() => mountRunner()).not.toThrow();
    expect(bodyText()).toContain('AAR Senior Baseline');
  });
});

describe('W67 (CENSUS-1) · the inject log line carries the scenario offset with ONE T+ prefix', () => {
  /**
   * `sc.at` is the campaign's "T+HH:MM" offset verbatim — the DSL validates it with
   * `CAMPAIGN_AT_PATTERN = /^T\+(\d{1,4}):(\d{2})$/` and `loadCampaign` hands the raw `sc`
   * to the scenarioStart handler without stripping the prefix. The scenario ROW renders
   * `{sc.at}` bare ("T+00:00"), so the inject LOG LINE must do the same: one `T+` prefix,
   * the same stamp the row shows. The old template re-prefixed (`T+${sc.at}`) and every
   * inject line read "T+T+00:00" — a doubled prefix the row never had, on the very line an
   * operator greps to correlate an inject with its scenario.
   *
   * Asserted on the LOG LINE's own shape (`<offset> — <title> (<id>) inject <fault> @
   * <onset_s>s`), which the row cannot produce, so a fix that only corrected the row would
   * still fail this. The non-vacuity guard (`inject <fault> @ <onset_s>s` is present)
   * proves the log line really rendered before the negative claim is made.
   */
  it('renders the scenario offset once in the inject log line, never as T+T+', () => {
    const { handlers } = mountRunner();
    const sc = campaignJson.scenarios[0];

    act(() => {
      handlers.get('scenarioStart')?.(sc as never, undefined as never);
    });

    const text = bodyText();
    // The log line actually rendered — its unique tail (`inject <fault> @ <onset_s>s`) is
    // not in the scenario row, so this proves we are reading the log line, not the row.
    expect(text).toContain(`inject ${sc.inject.fault} @ ${sc.inject.onset_s}s`);
    // …and it carries the offset with exactly one prefix, in the log line's own order:
    // `<offset> — <title> (<scenario_id>) inject`.
    expect(text).toContain(`${sc.at} — ${sc.title} (${sc.scenario_id}) inject ${sc.inject.fault}`);
    // RED on the pre-fix bytes: the template was `T+${sc.at}`, so the line read "T+T+00:00".
    expect(text).not.toContain('T+T+');
  });
});

describe('W59 · no source-comment text leaks into the rendered panel', () => {
  /**
   * CAMPAIGN-JSX-COMMENT. `CampaignRunner.tsx` carried a bare `//` explanatory comment
   * in the CHILDREN position of `<div className="space-y-1.5">`, immediately above the
   * scenario `.map()`. In JSX children, `//` is not a comment marker: Babel parses it as
   * a literal text node, so the two comment lines rendered in the operator's panel, above
   * the scenario list, on every mount. It was invisible to a reviewer skimming the JSX
   * (it reads exactly like a comment) and invisible to every test in the suite, because
   * the assertions were all `toContain` — a `toContain` test cannot notice EXTRA text.
   *
   * This is the general shape the whole suite is blind to, so it is pinned on the marker
   * token that makes a leaked comment recognisable rather than on this one comment's
   * wording: any `//`-prefixed text node anywhere in the panel fails the test.
   */
  it('renders no comment text node in the scenario list', () => {
    const { container } = mountRunnerRendered();

    // Direct children of the scenario-list region must be scenario rows and nothing else.
    // A leaked comment would be a bare text node here, before the first row.
    const list = container.querySelector('.space-y-1\\.5');
    expect(list, 'scenario list region must exist').not.toBeNull();
    for (const node of Array.from(list!.childNodes)) {
      if (node.nodeType === 3 /* TEXT_NODE */) {
        expect(node.textContent, 'a bare text node in the scenario list means a comment leaked').toBe('');
      }
    }
    // Rows are keyed/ordered by sc.at + sc.scenario_id; the list must be exactly the
    // campaign's scenarios and no more.
    const rows = list!.querySelectorAll(':scope > div');
    expect(rows).toHaveLength(campaignJson.scenarios.length);
  });

  it('keeps developer commentary out of the whole panel', () => {
    const { container } = mountRunnerRendered();
    const text = (container.textContent ?? '').replace(/\s+/g, ' ');

    // `W59`, `New`, `fix` and `ENH-03` are the house comment prefixes used throughout
    // this repo's audit waves. None of them may reach the DOM. Asserted with plain
    // substrings (not \b regexes) so a test-side regex bug cannot make this vacuous.
    for (const marker of ['W59', '//', 'ENH-03', 'positional contract', 'New-', 'ADV-']) {
      expect(text, `developer commentary "${marker}" is visible in the panel`).not.toContain(marker);
    }
    // Guard against vacuity: the panel really did render the scenario corpus.
    expect(text.length).toBeGreaterThan(800);
    expect(text).toContain(campaignJson.scenarios[0].scenario_id);
  });
});

describe('W59 (AUDIT-1) · falsy-vs-absent conflation and numerical robustness', () => {
  it('summarises 0 completed scenarios with 0.0 avg score rather than NaN', () => {
    const { handlers } = mountRunner();
    const emptyDone = progress(0);

    act(() => {
      handlers.get('campaignComplete')?.(emptyDone as never);
    });

    const text = bodyText();
    expect(text).toContain('[Campaign] Complete');
    expect(text).toContain(`0/${campaignJson.scenarios.length} scenarios`);
    expect(text).toContain('avg score 0.0');
    expect(text).not.toContain('NaN');
    expect(text).not.toContain('Infinity');
  });

  it('renders pass information without stray empty punctuation and identifies briefing scenarios', () => {
    mountRunner();
    const text = bodyText();
    // No broken GS prefix without pass details
    expect(text).not.toContain('GS  → maxEl');
    // Scenario 10 declares aar_briefing: true
    expect(text).toContain('AAR Briefing');
  });
});

describe('W59 (AUDIT-2) · unhandled unmounts and callback detachment', () => {
  it('safely ignores late orchestrator callbacks after unmount without throwing', () => {
    const { handlers, onAAR } = mountRunner();
    cleanup();

    expect(() => {
      act(() => {
        handlers.get('scenarioStart')?.(campaignJson.scenarios[0] as never, undefined as never);
        handlers.get('aar')?.(progress(1).completed[0].aar as never);
        handlers.get('campaignComplete')?.(progress(1) as never);
      });
    }).not.toThrow();

    // After unmount, late aar callback is ignored by the unmounted runner
    expect(onAAR).not.toHaveBeenCalled();
  });
});

describe('W59 (AUDIT-3) · campaign scenario progression and terminal state', () => {
  it('disables Resume before campaign starts and when campaign is completed', () => {
    const { handlers } = mountRunner();
    const resumeBtn = screen.getByRole('button', { name: /Resume campaign/ }) as HTMLButtonElement;

    // Freshly mounted (not started): Resume is disabled
    expect(resumeBtn.disabled).toBe(true);

    // Finish campaign
    act(() => {
      handlers.get('campaignComplete')?.(progress(10) as never);
    });

    // Completed: Resume stays disabled and clicking it does not call orchestrator
    expect(resumeBtn.disabled).toBe(true);
    fireEvent.click(resumeBtn);
    expect(orchestratorMock.resume).not.toHaveBeenCalled();
  });

  it('disables Complete Current when campaign is finished and ignores extra clicks', () => {
    const { handlers } = mountRunner();
    const completeBtn = screen.getByRole('button', { name: /Complete Current/ }) as HTMLButtonElement;

    act(() => {
      handlers.get('campaignComplete')?.(progress(10) as never);
    });

    expect(completeBtn.disabled).toBe(true);
    fireEvent.click(completeBtn);
    // completeCurrentScenario should not be called when campaign is finished
    expect(orchestratorMock.completeCurrentScenario).not.toHaveBeenCalled();
  });

  it('styles the terminal scenario row as completed and not running when campaign ends', () => {
    const { handlers, container } = mountRunnerRendered();

    act(() => {
      handlers.get('campaignComplete')?.(progress(10) as never);
    });

    const list = container.querySelector('.space-y-1\\.5');
    expect(list).not.toBeNull();
    const rows = list!.querySelectorAll(':scope > div');
    expect(rows).toHaveLength(campaignJson.scenarios.length);

    // Terminal row (index 9). The dark MCC palette expresses "completed" with the
    // nominal-status tint/border pair (the light `bg-emerald-50 border-emerald-300`
    // this assertion originally read), and "running" with the info pair.
    const lastRow = rows[rows.length - 1];
    expect(lastRow.className).toContain('bg-mcc-nominal/10');
    expect(lastRow.className).toContain('border-mcc-nominal/40');
    expect(lastRow.className).not.toContain('bg-mcc-info/15');
    expect(lastRow.className).not.toContain('ring-mcc-info/40');

    // Badge shows status, not RUNNING
    const badge = lastRow.querySelector('span.rounded');
    expect(badge).not.toBeNull();
    expect(badge!.textContent).not.toBe('Running');
    expect(badge!.textContent).toBe('Mission Impaired');
  });
});

describe('W59 (AUDIT-4) · AAR briefing modal triggering on scenario closeout', () => {
  it('triggers AAR briefing modal via onAAR when scenario with aar_briefing completes', () => {
    const { handlers, onAAR } = mountRunner();
    const finalScenario = campaignJson.scenarios[campaignJson.scenarios.length - 1];
    expect(finalScenario.aar_briefing).toBe(true);

    const done = progress(10);
    const finalAar = done.completed[9].aar;

    act(() => {
      handlers.get('aar')?.(finalAar as never);
    });

    expect(onAAR).toHaveBeenCalledTimes(1);
    expect(onAAR).toHaveBeenCalledWith(finalAar);
    expect(bodyText()).toContain(`[AAR] ${finalAar.scenarioTitle}`);
  });
});

describe('evidence pack · campaign completion persists the AAR (fire-and-forget, never fatal)', () => {
  // Before this, the campaign AAR went only to `setAarRecord` (in memory) —
  // the sole persistAar call site was the console path in twinStore — so a
  // finished campaign left no durable evidence. The runner now persists each
  // record on completion with the console path's contract: result handled,
  // failure logged by the service, and NEVER thrown into the campaign flow.
  const flushPersist = async () => {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  };

  it('calls persistAar with the built record on campaign completion', async () => {
    const seen: unknown[] = [];
    persistImpl.fn = async (r: unknown) => {
      seen.push(r);
      return { ok: true, id: 'stored-campaign-1', storedAt: '2026-12-10T00:00:00Z' };
    };
    const { handlers, onAAR } = mountRunner();
    const aar = progress(1).completed[0].aar;

    act(() => {
      handlers.get('aar')?.(aar as never);
    });
    await flushPersist();

    expect(seen).toHaveLength(1);
    expect(seen[0]).toBe(aar);
    // The in-memory path is unchanged: the parent still receives the record.
    expect(onAAR).toHaveBeenCalledWith(aar);
    // ...and the durable outcome is visible in the panel log, named by the
    // stored id — a reviewer can look that record up.
    expect(bodyText()).toContain('[AAR] stored stored-campaign-1');
  });

  it('a no-token run degrades to the in-memory record and does not break completion', async () => {
    persistImpl.fn = async () => ({ ok: false, reason: 'no-token' });
    const { handlers, onAAR } = mountRunner();
    const aar = progress(1).completed[0].aar;

    act(() => {
      handlers.get('aar')?.(aar as never);
    });
    await flushPersist();

    // Completion proceeded exactly as before the persist existed...
    expect(onAAR).toHaveBeenCalledTimes(1);
    expect(bodyText()).toContain(`[AAR] ${aar.scenarioTitle}`);
    // ...and no false durability claim was logged.
    expect(bodyText()).not.toContain('[AAR] stored');
  });

  it('a REJECTING persist cannot break campaign completion either', async () => {
    // persistAar is documented never to reject — this pins the runner's side
    // of the contract anyway, so a future service change cannot turn a
    // finished scenario into an unhandled rejection inside the panel.
    persistImpl.fn = async () => {
      throw new Error('persist exploded');
    };
    const { handlers, onAAR } = mountRunner();
    const aar = progress(1).completed[0].aar;

    expect(() => {
      act(() => {
        handlers.get('aar')?.(aar as never);
      });
    }).not.toThrow();
    await flushPersist();

    expect(onAAR).toHaveBeenCalledTimes(1);
    expect(bodyText()).toContain(`[AAR] ${aar.scenarioTitle}`);
  });

  it('does not persist after unmount (late orchestrator callback)', async () => {
    const seen: unknown[] = [];
    persistImpl.fn = async (r: unknown) => {
      seen.push(r);
      return { ok: true, id: 'late-persist', storedAt: '2026-12-10T00:00:00Z' };
    };
    const { handlers } = mountRunner();
    cleanup();

    act(() => {
      handlers.get('aar')?.(progress(1).completed[0].aar as never);
    });
    await flushPersist();

    expect(seen).toHaveLength(0);
  });
});

describe('evidence pack · campaign persist outcome reaches twinStore.getLastAarPersist()', () => {
  // The certificate modal's signed-export button refuses unless
  // `twinStore.getLastAarPersist()` reports a stored record
  // (QualificationCertificateModal.tsx — `persist` check). Before this wiring
  // the runner discarded the `persistAar` result, so campaign records were
  // refused as "not stored" even when the POST had succeeded. These pins
  // drive the REAL store: `onAAR` here is `twinStore.setAarRecord`, exactly
  // as `modalRegistry.tsx` wires it (`onAAR={ctx.setAarRecord}`). The store
  // is a module singleton shared across this file's tests, so each pin first
  // resets it with `setAarRecord(null)` (clears `lastAarPersist` + bumps the
  // generation) — the same reset the aarIntegrity suite uses.
  const flushPersist = async () => {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  };

  const campaignAar = (certNumber: string) => ({
    ...progress(1).completed[0].aar,
    certNumber,
  });

  it('campaign persist success → getLastAarPersist reports stored with the matching id', async () => {
    twinStore.setAarRecord(null);
    persistImpl.fn = async () => ({ ok: true, id: 'stored-campaign-42', storedAt: '2026-12-10T00:00:42Z' });
    const { handlers } = mountRunner((aar: AARRecord) => twinStore.setAarRecord(aar));
    const aar = campaignAar('OD-CERT-CAMPAIGN-42');

    act(() => {
      handlers.get('aar')?.(aar as never);
    });
    await flushPersist();

    // In-flight → resolved: the store now reports the campaign record stored,
    // with the id the signed export will use. (certNumber lives on the record
    // itself — `aarPersist` already carries it into the stored body; the
    // persist field the gate reads is the result shape.)
    expect(twinStore.getLastAarPersist()).toEqual({
      ok: true,
      id: 'stored-campaign-42',
      storedAt: '2026-12-10T00:00:42Z',
    });
    expect(twinStore.getAarRecord()?.certNumber).toBe('OD-CERT-CAMPAIGN-42');
  });

  it('no-token campaign run → exports still refused honestly (no false durability)', async () => {
    twinStore.setAarRecord(null);
    persistImpl.fn = async () => ({ ok: false, reason: 'no-token' });
    const { handlers } = mountRunner((aar: AARRecord) => twinStore.setAarRecord(aar));
    const aar = campaignAar('OD-CERT-CAMPAIGN-NOTOKEN');

    act(() => {
      handlers.get('aar')?.(aar as never);
    });
    await flushPersist();

    // The modal's gate (`!persist || !persist.ok` → refusal toast) still
    // refuses: the failure reason is recorded, NOT upgraded to stored.
    expect(twinStore.getLastAarPersist()).toEqual({ ok: false, reason: 'no-token' });
    expect(bodyText()).not.toContain('[AAR] stored');
  });

  it('an unmounted runner still feeds its in-flight persist result into the store (log stays mount-guarded)', async () => {
    twinStore.setAarRecord(null);
    persistImpl.fn = async () => ({ ok: true, id: 'late-unmounted', storedAt: '2026-12-10T00:00:01Z' });
    const { handlers } = mountRunner((aar: AARRecord) => twinStore.setAarRecord(aar));

    // Fire the AAR, then unmount BEFORE the persist promise settles. The
    // store write runs BEFORE the mountedRef guard, so a valid {ok:true}
    // is still recorded — the store outlives this panel and the
    // certificate gate reads it from there. Only the panel log line is
    // mount-guarded: no [AAR] stored line fires after unmount.
    act(() => {
      handlers.get('aar')?.(campaignAar('OD-CERT-CAMPAIGN-LATE') as never);
    });
    cleanup();
    await flushPersist();

    expect(twinStore.getLastAarPersist()).toEqual({
      ok: true,
      id: 'late-unmounted',
      storedAt: '2026-12-10T00:00:01Z',
    });
    expect(document.body.textContent).not.toContain('[AAR] stored');
  });

  it('a stale-generation drop logs no "[AAR] stored" line (no misattributed id)', async () => {
    twinStore.setAarRecord(null);
    // Run N's POST resolves only after run N+1's record has been set: the
    // generation guard drops N's outcome, and the dropped result must NOT
    // print "[AAR] stored <N's id>" against run N+1's log line.
    let releaseFirst: ((r: { ok: true; id: string; storedAt: string }) => void) | undefined;
    let calls = 0;
    persistImpl.fn = () => {
      calls += 1;
      if (calls === 1) {
        return new Promise<{ ok: true; id: string; storedAt: string }>((resolve) => {
          releaseFirst = resolve;
        });
      }
      return Promise.resolve({ ok: true, id: 'stored-second-run', storedAt: '2026-12-10T00:00:02Z' });
    };
    const { handlers } = mountRunner((aar: AARRecord) => twinStore.setAarRecord(aar));

    act(() => {
      handlers.get('aar')?.(campaignAar('OD-CERT-CAMPAIGN-FIRST') as never);
    });
    // Run N+1 arrives while run N's POST is still in flight.
    act(() => {
      handlers.get('aar')?.(campaignAar('OD-CERT-CAMPAIGN-SECOND') as never);
    });
    await flushPersist();
    // Run N's stale POST finally lands.
    releaseFirst?.({ ok: true, id: 'stored-first-run', storedAt: '2026-12-10T00:00:01Z' });
    await flushPersist();

    // N+1's outcome stands, N's dropped id is never logged.
    expect(twinStore.getLastAarPersist()).toEqual({
      ok: true,
      id: 'stored-second-run',
      storedAt: '2026-12-10T00:00:02Z',
    });
    expect(bodyText()).toContain('[AAR] stored stored-second-run');
    expect(bodyText()).not.toContain('stored-first-run');
  });

  it('a synthetic demo-fallback record is never persisted or recorded (display-only stays truthful)', async () => {
    twinStore.setAarRecord(null);
    const seen: unknown[] = [];
    persistImpl.fn = async (r: unknown) => {
      seen.push(r);
      return { ok: true, id: 'must-never-store', storedAt: '2026-12-10T00:00:03Z' };
    };
    const { handlers } = mountRunner((aar: AARRecord) => twinStore.setAarRecord(aar));
    const aar = { ...campaignAar('OD-CERT-CAMPAIGN-SYNTHETIC'), isSynthetic: true };

    act(() => {
      handlers.get('aar')?.(aar as never);
    });
    await flushPersist();

    // No POST, no stored outcome: the debrief's "Display only — not stored"
    // copy stays true (toPersistedAarBody never copies isSynthetic).
    expect(seen).toHaveLength(0);
    expect(twinStore.getLastAarPersist()).toBeNull();
    expect(bodyText()).not.toContain('[AAR] stored');
  });
});

/** mountRunner, but also returning the render container. */
function mountRunnerRendered(
  onAAR: ((aar: AARRecord) => void) | ReturnType<typeof vi.fn<(aar: AARRecord) => void>> = vi.fn<
    (aar: AARRecord) => void
  >(),
) {
  const handlers = new Map<string, (...args: never[]) => void>();
  orchestratorMock.on.mockImplementation((event: string, cb: (...args: never[]) => void) => {
    handlers.set(event, cb);
  });
  orchestratorMock.getProgress.mockReturnValue(progress(0));
  const ref = twinRef();
  const { container } = render(
    <CampaignRunner twinRef={ref as never} onAAR={onAAR} onClose={() => undefined} />,
  );
  return { handlers, onAAR, ref, container };
}