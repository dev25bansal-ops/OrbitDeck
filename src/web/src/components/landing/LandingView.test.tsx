/**
 * LandingView — the public front door.
 *
 * House rules this suite follows deliberately:
 *  - NO jest-dom matchers. Assertions are plain values: textContent, getAttribute,
 *    null-checks, callback spies.
 *  - Literal fixtures. The reduced-motion MediaQueryList and the mocked import
 *    lengths are written out here, not derived from the modules under test.
 *  - Negative claims are measured against a NON-EMPTY corpus first: "no '$'"
 *    asserts the page text is substantial before it asserts absence, and the
 *    act-1 "no src" assertion asserts the clip rendered before it asserts the
 *    absence — an empty render would otherwise pass every negative silently.
 *
 * What is pinned (OUTCOMES, not attributes — the old suite pinned the
 * `preload` attribute, which passed while 297 MB still downloaded):
 *  1. The step counts are COMPUTED from the imports. A second test replaces the
 *     imports with different-length fixtures and proves the render follows them.
 *  2. NASA is credited visibly.
 *  3. The disclaimer is present, names the footage as illustration, not hidden.
 *  4. No '$' or '%' appears anywhere in the copy.
 *  5. Each door callback fires exactly once from its button.
 *  6. Act 1 (Apollo 13, 62 min): the <video> ships NO src / currentSrc until the
 *     visitor presses play; the visible "Play NASA footage" control sets the src;
 *     a second press clears it. Non-vacuous: the button and the clip must exist
 *     before the absence is asserted.
 *  7. Act 2 (short B-roll): autoplay is on ONLY when reducedMotion=false, and a
 *     visible pause control exists and toggles aria-pressed.
 *  8. `prefers-reduced-motion: reduce` turns act-2 autoplay off.
 *  9. Both clips carry `preload="none"` and a poster (PERF-01 as a test).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { SUPPORTED_FAULT_TYPES } from '@shared/faultNames';
import { SCENARIO_LIBRARY } from '../../scenarios/scenarioLibrary';
import { LandingView } from './LandingView';
import { ACT_ONE_MEDIA, ACT_TWO_MEDIA } from './landingMedia';

const noop = () => undefined;

const renderLanding = (overrides: Partial<Parameters<typeof LandingView>[0]> = {}) =>
  render(
    <LandingView
      onOpenConsole={noop}
      onOpenAdoption={noop}
      onOpenPricing={noop}
      onOpenFmeca={noop}
      {...overrides}
    />,
  );

/** Install a matchMedia stub that reports the given reduced-motion preference. */
function stubMatchMedia(reducedMotion: boolean): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: reducedMotion && query === '(prefers-reduced-motion: reduce)',
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
}

/**
 * jsdom's HTMLMediaElement does not implement play()/pause() — they throw
 * "Not implemented". The component calls them inside a setTimeout; stub them so
 * the toggle tests exercise the click path rather than the jsdom gap. Recorded
 * on the element so a test can assert play() was actually attempted.
 */
function stubMediaPlayback(): void {
  vi.spyOn(window.HTMLMediaElement.prototype, 'play').mockImplementation(function (
    this: HTMLMediaElement & { __played?: boolean },
  ) {
    this.__played = true;
    return Promise.resolve();
  });
  vi.spyOn(window.HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  // Remove the stub so later suites see jsdom's default (no matchMedia → the
  // component's try/catch treats it as "no preference", same as the AAR guard).
  delete (window as { matchMedia?: unknown }).matchMedia;
});

describe('LandingView', () => {
  it('renders both acts with the counts computed from the shipped imports', () => {
    renderLanding();
    const text = screen.getByTestId('landing-view').textContent ?? '';

    // Non-empty corpus first — this is what makes the absence assertions below
    // meaningful, and it guards against a render that silently produced nothing.
    expect(SUPPORTED_FAULT_TYPES.length).toBeGreaterThan(0);
    expect(SCENARIO_LIBRARY.length).toBeGreaterThan(0);
    expect(text.length).toBeGreaterThan(200);

    expect(text).toContain(`one of ${SUPPORTED_FAULT_TYPES.length} modelled fault types`);
    expect(text).toContain(`one of ${SCENARIO_LIBRARY.length} bundled scenarios`);
  });

  it('follows the imports rather than literals (mocked lengths 3 and 4)', async () => {
    // Literal fixtures: the mocked modules report 3 fault types and 4 scenarios.
    // If the component hardcoded 7 / 10 (the current shipped counts), this fails.
    vi.resetModules();
    vi.doMock('@shared/faultNames', () => ({
      SUPPORTED_FAULT_TYPES: ['F_A', 'F_B', 'F_C'],
    }));
    vi.doMock('../../scenarios/scenarioLibrary', () => ({
      SCENARIO_LIBRARY: [{}, {}, {}, {}],
    }));
    try {
      const mod = await import('./LandingView');
      const { container } = render(
        <mod.LandingView
          onOpenConsole={noop}
          onOpenAdoption={noop}
          onOpenPricing={noop}
          onOpenFmeca={noop}
        />,
      );
      const text = container.textContent ?? '';
      expect(text).toContain('one of 3 modelled fault types');
      expect(text).toContain('one of 4 bundled scenarios');
    } finally {
      vi.doUnmock('@shared/faultNames');
      vi.doUnmock('../../scenarios/scenarioLibrary');
    }
  });

  it('credits NASA visibly for both clips', () => {
    renderLanding();
    const text = screen.getByTestId('landing-view').textContent ?? '';
    // Literal expected credits written out here, plus the exported constants —
    // upgraded 2026-12-01 from 4:3 1970 footage (baked-in pillarbox bars) to
    // native 16:9 NASA media; a swap of either source must update both places.
    expect(text).toContain('NASA GSFC — Dellingr CubeSat deployment in low Earth orbit (2017)');
    expect(text).toContain('NASA JSC — Orion Mission Evaluation Room B-roll (2025)');
    expect(text).toContain(ACT_ONE_MEDIA.credit);
    expect(text).toContain(ACT_TWO_MEDIA.credit);
    expect(text).toContain('NASA');
    expect(text).toContain('public domain');
  });

  it('shows the disclaimer naming the footage as illustration, visibly', () => {
    renderLanding();
    const disclaimer = screen.getByText(/illustrate the class of problem/i);
    // Present and rendered (not display-suppressed via a utility class).
    const classes = disclaimer.className ?? '';
    expect(classes).not.toContain('hidden');
    expect(classes).not.toContain('sr-only');
    expect(disclaimer.getAttribute('aria-hidden')).toBeNull();
    // The required copy, in one place: not a recording of OrbitDeck, and not a
    // recording of these missions using it.
    expect(disclaimer.textContent ?? '').toMatch(/not a recording of\s+OrbitDeck/i);
    expect(disclaimer.textContent ?? '').toMatch(/not a recording of these missions using it/i);
  });

  it('carries no dollar or percent marketing claims', () => {
    renderLanding();
    const text = screen.getByTestId('landing-view').textContent ?? '';
    // Measured against a non-empty corpus — see the first test for the floor.
    expect(text.length).toBeGreaterThan(200);
    expect(text).not.toContain('$');
    expect(text).not.toContain('%');
  });

  it('fires each door callback exactly once', () => {
    const onOpenConsole = vi.fn();
    const onOpenAdoption = vi.fn();
    const onOpenPricing = vi.fn();
    const onOpenFmeca = vi.fn();
    renderLanding({ onOpenConsole, onOpenAdoption, onOpenPricing, onOpenFmeca });

    fireEvent.click(screen.getByRole('button', { name: /Open the console/i }));
    expect(onOpenConsole).toHaveBeenCalledTimes(1);
    expect(onOpenAdoption).toHaveBeenCalledTimes(0);

    fireEvent.click(screen.getByRole('button', { name: /How a team adopts it/i }));
    expect(onOpenAdoption).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Plans & pricing/i }));
    expect(onOpenPricing).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Map your FMECA/i }));
    expect(onOpenFmeca).toHaveBeenCalledTimes(1);
  });

  // ── DEFECT 1a: act 1 never autoplays; it loads only on an explicit press. ──
  it('act 1 (Apollo 13) ships NO src until the visitor presses play (PERF-01)', () => {
    stubMediaPlayback();
    renderLanding();
    const clip = screen.getByTestId('landing-clip-act1') as HTMLVideoElement;
    const playButton = screen.getByRole('button', { name: /Play NASA footage/i });

    // Non-vacuous: the clip and its control both rendered before the absence.
    expect(clip.tagName).toBe('VIDEO');
    expect(playButton).toBeTruthy();

    // THE OUTCOME: no video bytes are requested on first paint.
    expect(clip.getAttribute('src')).toBeNull();
    expect(clip.currentSrc).toBe('');
    expect(clip.getAttribute('autoplay')).toBeNull();
    expect(clip.autoplay).toBe(false);
    // No nested <source> either — that would be a src the assertion above misses.
    expect(clip.querySelectorAll('source').length).toBe(0);
  });

  it('act 1 sets its src when play is pressed and clears it on a second press', () => {
    stubMediaPlayback();
    renderLanding();
    const clip = screen.getByTestId('landing-clip-act1') as HTMLVideoElement;

    fireEvent.click(screen.getByRole('button', { name: /Play NASA footage/i }));
    expect(clip.getAttribute('src')).toBe(ACT_ONE_MEDIA.src);

    fireEvent.click(screen.getByRole('button', { name: /Stop NASA footage/i }));
    expect(clip.getAttribute('src')).toBeNull();
    // And the control flips back to the play affordance.
    expect(screen.getByRole('button', { name: /Play NASA footage/i })).toBeTruthy();
  });

  // ── DEFECT 1b: act 2 autoplays only when motion is allowed, with a toggle. ──
  it('act 2 autoplays when reducedMotion=false, with a working pause control', () => {
    stubMatchMedia(false);
    stubMediaPlayback();
    renderLanding();
    const clip = screen.getByTestId('landing-clip-act2') as HTMLVideoElement;

    // Autoplay ON for the short B-roll when the user has no reduced-motion ask.
    expect(clip.autoplay).toBe(true);
    expect(clip.hasAttribute('autoplay')).toBe(true);
    // It keeps src/loop/muted/playsInline as the one that may auto-run.
    expect(clip.getAttribute('preload')).toBe('none');
    expect(clip.muted).toBe(true);
    expect(clip.loop).toBe(true);

    // WCAG 2.2.2 — the stop mechanism exists and toggles.
    const pause = screen.getByRole('button', { name: /Pause background footage/i });
    expect(pause.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(pause);
    const resume = screen.getByRole('button', { name: /Play background footage/i });
    expect(resume.getAttribute('aria-pressed')).toBe('true');
    // Toggling back returns to the pause affordance.
    fireEvent.click(resume);
    expect(screen.getByRole('button', { name: /Pause background footage/i }).getAttribute('aria-pressed')).toBe('false');
  });

  it('reduced motion turns act 2 autoplay off and keeps the stop control', () => {
    stubMatchMedia(true);
    renderLanding();
    const clip = screen.getByTestId('landing-clip-act2') as HTMLVideoElement;
    expect(clip.autoplay).toBe(false);
    expect(clip.hasAttribute('autoplay')).toBe(false);
    // The control is still present (a stop mechanism must remain reachable).
    expect(screen.getByTestId('landing-act2-toggle')).toBeTruthy();
  });

  it('act 1 never autoplays even with no reduced-motion preference', () => {
    stubMatchMedia(false);
    stubMediaPlayback();
    renderLanding();
    const clip = screen.getByTestId('landing-clip-act1') as HTMLVideoElement;
    expect(clip.autoplay).toBe(false);
    expect(clip.hasAttribute('autoplay')).toBe(false);
    expect(clip.getAttribute('src')).toBeNull();
  });

  it('ships preload="none" and a poster for each clip (PERF-01)', () => {
    renderLanding();
    const clips = [
      screen.getByTestId('landing-clip-act1') as HTMLVideoElement,
      screen.getByTestId('landing-clip-act2') as HTMLVideoElement,
    ];
    expect(clips.length).toBe(2);
    const posters = clips.map((c) => c.getAttribute('poster'));
    expect(posters).toContain(ACT_ONE_MEDIA.poster);
    expect(posters).toContain(ACT_TWO_MEDIA.poster);
    for (const clip of clips) {
      expect(clip.getAttribute('preload')).toBe('none');
      expect(clip.muted).toBe(true);
    }
  });
});
