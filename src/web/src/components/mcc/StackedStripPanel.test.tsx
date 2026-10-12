/**
 * D32 (2026-09-19): StackedStripPanel component suite.
 *
 * M08's panel is deliberately thin — header + layout + a props pass-through
 * mapping onto StripChart. All chart behaviour (canvas 2d, rAF sweep loop,
 * IntersectionObserver gate) lives in ./StripChart and is MOCKED here: jsdom
 * has no 2d canvas backend, so a real mount would only exercise the
 * "getContext() returned null" dead branch while starting an animation-frame
 * loop. The stub keeps the suite cheap, deterministic and able to assert the
 * exact props the panel forwards.
 *
 * Gate policy (house template: LaunchSequencer.test.tsx): ZERO jest-dom
 * matchers — plain DOM assertions only (textContent / getAttribute /
 * classList.contains / toBe), so no matcher augmentation enters the tsc graph.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import StackedStripPanelDefault, {
  StackedStripPanel,
  type StripChannel,
} from './StackedStripPanel';
import type { StripLimits, StripRange, StripSample } from './stripMath';

/** Props StripChart must accept — mirrors StripChartProps exactly. */
interface ChartStubProps {
  title: string;
  unit: string;
  samples: StripSample[];
  range: StripRange;
  limits?: StripLimits;
  nominalValue?: number;
  windowS: number;
}

// Cheap stand-in: every forwarded prop is projected onto a data attribute so
// the panel's mapping is observable without a canvas. Undefined optional
// props render as NO attribute, which lets the tests tell "not provided"
// apart from "provided as 0".
vi.mock('./StripChart', () => ({
  StripChart: (props: ChartStubProps) => (
    <div
      data-testid="stub-chart"
      data-title={props.title}
      data-unit={props.unit}
      data-window-s={String(props.windowS)}
      data-samples={JSON.stringify(props.samples)}
      data-range={JSON.stringify(props.range)}
      data-limits={props.limits === undefined ? null : JSON.stringify(props.limits)}
      data-nominal={props.nominalValue === undefined ? null : String(props.nominalValue)}
    >
      {props.title}
    </div>
  ),
  default: (props: ChartStubProps) => <div data-testid="stub-chart">{props.title}</div>,
}));

/* ── fixtures ───────────────────────────────────────────────────────────── */

const BASE_CLASS = 'bg-mcc-void border border-mcc-line rounded-md p-2 flex flex-col gap-2';

/** The panel's empty-bank row text (StackedStripPanel.tsx:59). */
const EMPTY_STATE = 'NO CHANNELS DOCKED';

const RANGE: StripRange = { min: 0, max: 30 };
const LIMITS: StripLimits = { warnHigh: 26, redlineHigh: 28 };
const SAMPLES: StripSample[] = [
  { tMs: 1_700_000_000_000, value: 24.5 },
  { tMs: 1_700_000_001_000, value: 27.2 },
];

const makeChannel = (over?: Partial<StripChannel>): StripChannel => ({
  id: 'eps-bus-v',
  title: 'BUS V',
  unit: 'V',
  samples: SAMPLES,
  range: RANGE,
  ...over,
});

const EPS_CHANNELS: StripChannel[] = [
  makeChannel(),
  makeChannel({
    id: 'eps-batt-soc',
    title: 'BATT SOC',
    unit: '%',
    limits: LIMITS,
    nominalValue: 82,
  }),
];

/* ── DOM helpers (plain queries, no matchers) ───────────────────────────── */

const getSection = (): HTMLElement => screen.getByRole('region');
const getTitle = (): HTMLElement => screen.getByRole('heading', { level: 3 });
const getCharts = (): HTMLElement[] => screen.getAllByTestId('stub-chart');
const chartCount = (): number => screen.queryAllByTestId('stub-chart').length;
const attr = (el: HTMLElement, name: string): string | null => el.getAttribute(name);

const countLine = (): string => {
  const span = getSection().querySelector('header span');
  return span === null ? '' : (span.textContent ?? '');
};

const renderPanel = (ui: ReactElement): ReturnType<typeof render> => render(ui);

afterEach(() => {
  cleanup(); // panels are stateless, but never leak a mounted tree into the next test
});

describe('panel shell + header', () => {
  it('is a labelled region named after the subsystem', () => {
    render(<StackedStripPanel subsystem="EPS" channels={EPS_CHANNELS} />);
    const section = getSection();
    expect(section.tagName).toBe('SECTION');
    expect(section.getAttribute('aria-label')).toBe('EPS engineering strips');
  });

  it('header shows the subsystem title and the channel/lap count', () => {
    render(<StackedStripPanel subsystem="EPS" channels={EPS_CHANNELS} />);
    expect(getTitle().textContent).toBe('EPS STRIPS');
    expect(countLine()).toBe('2 CH · 60s LAP');
  });

  it('defaults the sweep lap to 60 s and honours an explicit windowS', () => {
    const { rerender } = renderPanel(<StackedStripPanel subsystem="EPS" channels={EPS_CHANNELS} />);
    expect(attr(getCharts()[0]!, 'data-window-s')).toBe('60');

    rerender(
      <StackedStripPanel subsystem="EPS" channels={EPS_CHANNELS} windowS={45} />,
    );
    expect(countLine()).toBe('2 CH · 45s LAP');
    expect(attr(getCharts()[0]!, 'data-window-s')).toBe('45');
  });

  it('treats an explicit undefined windowS as "use the default"', () => {
    render(<StackedStripPanel subsystem="EPS" channels={EPS_CHANNELS} windowS={undefined} />);
    expect(countLine()).toBe('2 CH · 60s LAP');
  });

  it('header LAP is the window EVERY chart runs, not only the first (W67)', () => {
    // The invariant that makes the single "{windowS}s LAP" figure honest. A bank
    // with no per-channel override is the ONLY shape any shipped caller builds
    // (ConsoleLayout.tsx:154-162 + :191, panelSampling.ts:107-115 via
    // panelRegistry.ts:253), so in that bank every chart must sweep at the figure
    // the header prints — not just charts[0], which is all the test above checks.
    // Sensitivity (mutate StackedStripPanel.tsx:70 to
    // `windowS={ch.windowS ?? (index === 0 ? windowS : DEFAULT_WINDOW_S)}`): the
    // second data-window-s becomes '60' and this goes RED, while every other test
    // in this file survives it — they either read only charts[0] or run the panel
    // at 60, the same number as DEFAULT_WINDOW_S. NEW-SSP-1.
    const channels: StripChannel[] = [
      makeChannel(),
      makeChannel({ id: 'eps-batt-soc', title: 'BATT SOC', unit: '%' }),
      makeChannel({ id: 'eps-heater', title: 'HEATER CURRENT', unit: 'A' }),
    ];
    render(<StackedStripPanel subsystem="EPS" channels={channels} windowS={45} />);
    expect(countLine()).toBe('3 CH · 45s LAP');
    expect(getCharts().map((el) => attr(el, 'data-window-s'))).toEqual(['45', '45', '45']);
  });

  it('renders no chart markup for an empty channel list', () => {
    render(<StackedStripPanel subsystem="EPS" channels={[]} />);
    expect(chartCount()).toBe(0);
    expect(screen.getByText('NO CHANNELS DOCKED').textContent).toBe('NO CHANNELS DOCKED');
    // The header stays truthful about an empty bank instead of hiding it.
    expect(countLine()).toBe('0 CH · 60s LAP');
  });

  it('keeps the section class contract and appends a caller className', () => {
    const { rerender } = render(<StackedStripPanel subsystem="EPS" channels={EPS_CHANNELS} />);
    const section = getSection();
    expect(section.getAttribute('class')).toBe(BASE_CLASS);
    expect(section.classList.contains('flex-col')).toBe(true);

    rerender(<StackedStripPanel subsystem="EPS" channels={EPS_CHANNELS} className="h-64" />);
    expect(getSection().getAttribute('class')).toBe(`${BASE_CLASS} h-64`);
    expect(getSection().classList.contains('h-64')).toBe(true);

    // An empty className is filtered out, so no trailing separator survives.
    rerender(<StackedStripPanel subsystem="EPS" channels={EPS_CHANNELS} className="" />);
    expect(getSection().getAttribute('class')).toBe(BASE_CLASS);
  });
});

describe('channel → StripChart mapping', () => {
  it('renders one chart per channel, in prop order', () => {
    render(<StackedStripPanel subsystem="EPS" channels={EPS_CHANNELS} />);
    const charts = getCharts();
    expect(charts.length).toBe(2);
    expect(charts.map((el) => attr(el, 'data-title'))).toEqual(['BUS V', 'BATT SOC']);
    expect(charts.map((el) => attr(el, 'data-unit'))).toEqual(['V', '%']);
  });

  it('forwards samples and range untouched', () => {
    render(<StackedStripPanel subsystem="EPS" channels={EPS_CHANNELS} />);
    const first = getCharts()[0]!;
    expect(JSON.parse(attr(first, 'data-samples') ?? 'null')).toEqual(SAMPLES);
    expect(JSON.parse(attr(first, 'data-range') ?? 'null')).toEqual(RANGE);
  });

  it('forwards limits and nominalValue only when the channel declares them', () => {
    render(<StackedStripPanel subsystem="EPS" channels={EPS_CHANNELS} />);
    const [plain, dressed] = getCharts();
    expect(attr(plain!, 'data-limits')).toBeNull();
    expect(attr(plain!, 'data-nominal')).toBeNull();
    expect(JSON.parse(attr(dressed!, 'data-limits') ?? 'null')).toEqual(LIMITS);
    expect(attr(dressed!, 'data-nominal')).toBe('82');
  });

  it('lets a channel override the lap window without touching its siblings', () => {
    const channels: StripChannel[] = [
      makeChannel(),
      makeChannel({ id: 'eps-heater', title: 'HEATER CURRENT', unit: 'A', windowS: 15 }),
    ];
    render(<StackedStripPanel subsystem="EPS" channels={channels} windowS={90} />);
    const [slow, fast] = getCharts();
    expect(attr(slow!, 'data-window-s')).toBe('90');
    expect(attr(fast!, 'data-window-s')).toBe('15');
  });

  it('a zero lap window is a real value, not a fallback to the panel default', () => {
    // `??` (not `||`) on the per-channel override: windowS=0 must reach the
    // chart instead of silently collapsing back to 60 s.
    //
    // W68: the caption line was updated too. With a single channel overriding,
    // the bank IS uniform, so the header honestly reports that channel's lap —
    // `0s LAP` — rather than the panel default it is not drawing.
    render(
      <StackedStripPanel
        subsystem="EPS"
        channels={[makeChannel({ windowS: 0 })]}
        windowS={60}
      />,
    );
    expect(attr(getCharts()[0]!, 'data-window-s')).toBe('0');
    expect(countLine()).toBe('1 CH · 0s LAP');
  });

  it('BUG-1 (RESOLVED, W68): a mixed bank reports MIXED LAP, never a sweep no chart runs', () => {
    // Originally pinned as a live defect: the panel advertised a single "Ns LAP"
    // figure taken from `windowS`, while every channel may run its own lap
    // (`StripChannel.windowS`). With a mixed bank the header claimed a sweep
    // rate two-thirds of the column did not actually use.
    //
    // The OWNER DECISION this test left open has since been made, and implemented
    // in `lapCaption` (StackedStripPanel.tsx, marked CORRECTNESS F6): a mixed
    // bank has no single true figure, so it prints `MIXED LAP` rather than picking
    // one and hoping; a bank that agrees on one lap reports that lap, including
    // when that lap is `0`. This test now pins the RESOLVED contract, and the
    // sensitivity note is retained: re-reading `windowS` directly in the caption
    // turns the assertion below red while the per-channel tests still pass.
    const channels: StripChannel[] = [
      makeChannel({ windowS: 10 }),
      makeChannel({ id: 'eps-b', windowS: 20 }),
      makeChannel({ id: 'eps-c' }),
    ];
    render(<StackedStripPanel subsystem="EPS" channels={channels} windowS={60} />);
    expect(countLine()).toBe('3 CH · MIXED LAP');
    expect(getCharts().map((el) => attr(el, 'data-window-s'))).toEqual(['10', '20', '60']);
  });

  it('uses the channel id as the React key, never as visible text', () => {
    render(<StackedStripPanel subsystem="EPS" channels={EPS_CHANNELS} />);
    expect(getSection().textContent).not.toContain('eps-bus-v');
    expect(getSection().textContent).toContain('BATT SOC');
  });
});

describe('re-render behaviour (console wiring)', () => {
  it('docks and undocks charts as the channel list changes', () => {
    const { rerender } = render(<StackedStripPanel subsystem="EPS" channels={EPS_CHANNELS} />);
    expect(chartCount()).toBe(2);

    rerender(<StackedStripPanel subsystem="EPS" channels={[EPS_CHANNELS[1]!]} />);
    expect(chartCount()).toBe(1);
    expect(attr(getCharts()[0]!, 'data-title')).toBe('BATT SOC');
    expect(countLine()).toBe('1 CH · 60s LAP');
    // K3R-57: the placeholder must be ABSENT while a channel is still docked,
    // so the next rerender is what makes the empty-state assertion true — not
    // something the first render left in the DOM.
    expect(screen.queryByText(EMPTY_STATE)).toBeNull();

    rerender(<StackedStripPanel subsystem="EPS" channels={[]} />);
    expect(chartCount()).toBe(0);
    // The contract is a specific element, not "something matched": the panel's
    // own empty-state row — exact text, a bare DIV (a stub chart renders its
    // title into a data-testid div, so a channel *titled* EMPTY_STATE would
    // also satisfy queryByText), and a direct child of the section.
    const placeholder = screen.queryByText(EMPTY_STATE);
    expect(placeholder === null ? 'MISSING' : placeholder.textContent).toBe(EMPTY_STATE);
    expect(placeholder?.tagName).toBe('DIV');
    expect(placeholder?.hasAttribute('data-testid')).toBe(false);
    expect(placeholder?.parentElement?.getAttribute('aria-label')).toBe('EPS engineering strips');
    expect(countLine()).toBe('0 CH · 60s LAP');
  });

  it('a live telemetry push re-renders the forwarded samples', () => {
    const next: StripSample[] = [...SAMPLES, { tMs: 1_700_000_002_000, value: 28.9 }];
    const { rerender } = render(<StackedStripPanel subsystem="EPS" channels={EPS_CHANNELS} />);
    rerender(
      <StackedStripPanel
        subsystem="EPS"
        channels={[makeChannel({ samples: next }), EPS_CHANNELS[1]!]}
      />,
    );
    expect(JSON.parse(attr(getCharts()[0]!, 'data-samples') ?? 'null')).toEqual(next);
  });

  it('two panels on one console stay independent', () => {
    render(
      <>
        <StackedStripPanel subsystem="EPS" channels={EPS_CHANNELS} />
        <StackedStripPanel subsystem="GNC" channels={[makeChannel({ id: 'gnc-q', title: 'Q BODY' })]} />
      </>,
    );
    const regions = screen.getAllByRole('region');
    expect(regions.map((el) => attr(el, 'aria-label'))).toEqual([
      'EPS engineering strips',
      'GNC engineering strips',
    ]);
    expect(regions[0]!.querySelectorAll('header span')[0]!.textContent).toBe('2 CH · 60s LAP');
    expect(regions[1]!.querySelectorAll('header span')[0]!.textContent).toBe('1 CH · 60s LAP');
  });

  it('ignores interaction on the panel frame (no handlers of its own)', () => {
    render(<StackedStripPanel subsystem="EPS" channels={EPS_CHANNELS} />);
    expect(() => fireEvent.click(getSection())).not.toThrow();
    expect(chartCount()).toBe(2);
  });
});

describe('module surface', () => {
  it('exports the panel as both a named and a default binding', () => {
    expect(StackedStripPanelDefault).toBe(StackedStripPanel);
  });
});
