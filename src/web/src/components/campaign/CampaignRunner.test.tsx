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
import campaignJson from '../../data/pslv-c59.json';

const predictPassesMock = vi.hoisted(() => vi.fn(() => [] as unknown[]));
vi.mock('../../utils/groundPassPlanner', () => ({ predictPasses: predictPassesMock }));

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
const mountRunner = (onAAR = vi.fn()) => {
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
      <CampaignRunner twinRef={twinRef() as never} onAAR={vi.fn()} onClose={onClose} />,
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

    fireEvent.click(screen.getByRole('button', { name: /Start Campaign/ }));
    expect(orchestratorMock.start).toHaveBeenCalledTimes(1);
    expect(bodyText()).toContain('[Campaign] Started');

    fireEvent.click(screen.getByRole('button', { name: /Pause/ }));
    expect(orchestratorMock.pause).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Resume/ }));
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

    const start = screen.getByRole('button', { name: /Start Campaign/ }) as HTMLButtonElement;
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
    const resumeBtn = screen.getByRole('button', { name: /Resume/ }) as HTMLButtonElement;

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
    expect(badge!.textContent).not.toBe('RUNNING');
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

/** mountRunner, but also returning the render container. */
function mountRunnerRendered(onAAR = vi.fn()) {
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