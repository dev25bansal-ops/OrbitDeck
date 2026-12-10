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
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
      onStartSampleDrill={noop}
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
 * "Not implemented". Stub them so the toggle tests exercise the click path
 * rather than the jsdom gap. The play attempt is recorded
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

/**
 * jsdom does NOT implement IntersectionObserver — by default the act-2 latch
 * therefore degrades to the eager source (a dead black monitor is worse than a
 * download). The I5 tests install this controllable stub to pin the DEFERRED
 * path a real browser takes; `fire()` reports the observed element entering
 * the viewport.
 */
function stubIntersectionObserver(): { fire: () => void; observed: Element[] } {
  const observed: Element[] = [];
  const callbacks: IntersectionObserverCallback[] = [];
  class IOStub {
    constructor(cb: IntersectionObserverCallback) {
      callbacks.push(cb);
    }
    observe(el: Element) {
      observed.push(el);
    }
    disconnect() {
      /* no-op */
    }
    unobserve() {
      /* no-op */
    }
    takeRecords() {
      return [];
    }
    readonly root = null;
    readonly rootMargin = '';
    readonly thresholds = [];
  }
  Object.defineProperty(window, 'IntersectionObserver', {
    configurable: true,
    writable: true,
    value: IOStub,
  });
  return {
    observed,
    fire: () => {
      for (const cb of callbacks) {
        cb([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
      }
    },
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  // Remove the stub so later suites see jsdom's default (no matchMedia → the
  // component's try/catch treats it as "no preference", same as the AAR guard).
  delete (window as { matchMedia?: unknown }).matchMedia;
  delete (window as { IntersectionObserver?: unknown }).IntersectionObserver;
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
          onStartSampleDrill={noop}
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

  it('tells a first-time visitor what OrbitDeck is, who it is for, and what happens first', () => {
    renderLanding();
    const text = screen.getByTestId('landing-view').textContent ?? '';
    // Non-empty corpus first — the exact-string assertions below are vacuous on an empty render.
    expect(text.length).toBeGreaterThan(200);

    // WHAT + WHO on the first screen: the H1 states the activity; the line
    // after the lede names the audience (strategy: university CubeSat labs
    // and smallsat builders). The lede traces the drill path to the physics
    // engine (`src/sim/physicsEngine.ts` — "JS propagation below is the only
    // physics path"), so "physics-based model" is a traced claim, not a slogan.
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Practice satellite faults safely, before launch.');
    expect(text).toContain('For university CubeSat labs and teams building small satellites.');
    expect(text).toContain(
      'Run a simulated fault in a physics-based model of the satellite, work the recovery checklist, and review how the team responded.',
    );

    // Jargon glossed out of the flow step, with the computed count preserved
    // (the two count tests above pin the numbers; this pins the gloss).
    expect(text).not.toContain('spacecraft twin');
    expect(text).toContain(
      `one of ${SUPPORTED_FAULT_TYPES.length} modelled fault types in a physics-based model of the satellite`,
    );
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

  it('fires each door callback exactly once and starts the bundled reaction-wheel drill', () => {
    const onOpenConsole = vi.fn();
    const onStartSampleDrill = vi.fn();
    const onOpenAdoption = vi.fn();
    const onOpenPricing = vi.fn();
    const onOpenFmeca = vi.fn();
    renderLanding({ onOpenConsole, onStartSampleDrill, onOpenAdoption, onOpenPricing, onOpenFmeca });

    fireEvent.click(screen.getByRole('button', { name: /Open the console/i }));
    expect(onOpenConsole).toHaveBeenCalledTimes(1);
    expect(onOpenAdoption).toHaveBeenCalledTimes(0);
    expect(onStartSampleDrill).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Run a sample drill' }));
    expect(onStartSampleDrill).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'SCN-ADCS-01' }));

    fireEvent.click(screen.getByRole('button', { name: /How a team adopts it/i }));
    expect(onOpenAdoption).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Plans & pricing/i }));
    expect(onOpenPricing).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Check fault coverage' }));
    expect(onOpenFmeca).toHaveBeenCalledTimes(1);
  });

  it('links the pilot CTA to the named pilot section', () => {
    renderLanding();
    const pilot = screen.getByRole('region', { name: 'Start with one spacecraft.' });
    expect(screen.getByRole('link', { name: 'Scope a pilot' }).getAttribute('href')).toBe(`#${pilot.id}`);
  });

  it.each(['', 'pilot@example.invalid?cc=other@example.invalid', 'pilot@example.invalid\nother@example.invalid'])(
    'does not offer a pilot email with unconfigured or invalid input (%j)', (value) => {
      vi.stubEnv('VITE_PILOT_CONTACT_EMAIL', value);
      renderLanding();
      expect(screen.getByText(/No pilot contact is configured/)).toBeTruthy();
      expect(screen.queryByRole('link', { name: 'Email about a pilot' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Check fault coverage' })).toBeTruthy();
    },
  );

  it('opens a draft to the configured pilot mailbox without attaching coverage input', () => {
    vi.stubEnv('VITE_PILOT_CONTACT_EMAIL', ' pilot+lab@example.invalid ');
    renderLanding();
    const link = screen.getByRole('link', { name: 'Email about a pilot' });
    const draft = new URL((link as HTMLAnchorElement).href);
    expect(draft.protocol).toBe('mailto:');
    expect(draft.pathname).toBe('pilot+lab@example.invalid');
    expect([...draft.searchParams.keys()]).toEqual(['subject', 'body']);
    expect(draft.searchParams.get('body')).toContain('Could we schedule a short pilot fit call?');
    expect(draft.searchParams.get('body')).not.toContain('POWER_RAIL_FAILURE');
  });

  // ── N6: the signed-export claim is conditional on a configured key pair ──
  it('claims RS256 only conditionally — the badge names the key-pair requirement (N6)', () => {
    renderLanding();
    const text = screen.getByTestId('landing-view').textContent ?? '';
    // Measured corpus first — the absence below is vacuous on an empty render.
    expect(text.length).toBeGreaterThan(200);

    // THE DEFECT: the spec-board header read "RS256 verifiable" unconditionally,
    // but the default deployment has no RSA pair (the signed-export route
    // answers 501 NO_RS256_KEYS) and under an HS256-only deployment the
    // signature is not publicly verifiable at all. The claim must name its
    // requirement, not assert the capability flat.
    expect(text).not.toContain('RS256 verifiable');
    expect(text).toMatch(/RS256-signed when a key pair is configured/i);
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

  // ── I5: act 2 must not fetch its ~17 MB B-roll before it is near the viewport ──
  it('act 2 (17 MB B-roll) ships NO <source> until the monitor nears the viewport (I5)', () => {
    stubMatchMedia(false);
    const io = stubIntersectionObserver();
    renderLanding();
    const clip = screen.getByTestId('landing-clip-act2') as HTMLVideoElement;

    // Non-vacuity: the clip rendered and something was observed before the
    // absence assertions.
    expect(clip.tagName).toBe('VIDEO');
    expect(io.observed.length).toBe(1);
    expect(io.observed[0]).toBe(clip);

    // THE OUTCOME: no src and no nested <source> — the 17 MB cannot start.
    // `preload="none"` alone does not stop buffering on a src-bearing video,
    // which is the defect this pins.
    expect(clip.getAttribute('src')).toBeNull();
    expect(clip.querySelectorAll('source').length).toBe(0);
    expect(clip.autoplay).toBe(false);
    // The 29 KB poster is the eager placeholder.
    expect(clip.getAttribute('poster')).toBe(ACT_TWO_MEDIA.poster);
  });

  it('act 2 loads its source once it enters the viewport, and stays loaded (I5 latch)', async () => {
    stubMatchMedia(false);
    stubIntersectionObserver();
    const io2 = stubIntersectionObserver(); // replaces the stub; capture this one
    renderLanding();
    const clip = screen.getByTestId('landing-clip-act2') as HTMLVideoElement;
    expect(clip.querySelectorAll('source').length).toBe(0);

    // The monitor scrolls into range.
    act(() => {
      io2.fire();
    });

    await waitFor(() => {
      expect(clip.querySelectorAll('source').length).toBe(1);
    });
    const source = clip.querySelector('source')!;
    expect(source.getAttribute('src')).toBe(ACT_TWO_MEDIA.src);
    expect(clip.autoplay).toBe(true); // motion allowed → it runs now that it may load

    // Latch: a SECOND batch of observer entries (or a re-observe) must not
    // unload the playing clip — once loadable, stay loadable.
    act(() => {
      io2.fire();
    });
    expect(clip.querySelectorAll('source').length).toBe(1);
  });

  it('honors explicit playback before the video enters the viewport', async () => {
    stubMatchMedia(true);
    stubIntersectionObserver();
    stubMediaPlayback();
    renderLanding();
    const clip = screen.getByTestId('landing-clip-act2') as HTMLVideoElement;
    expect(clip.querySelector('source')).toBeNull();

    // The control sits above the observed video, so it can be activated while
    // the video is still below the fold. No observer event is needed to play.
    fireEvent.click(screen.getByRole('button', { name: 'Play background footage' }));

    expect(clip.querySelector('source')?.getAttribute('src')).toBe(ACT_TWO_MEDIA.src);
    expect(clip.autoplay).toBe(false);
    await waitFor(() => {
      expect((clip as HTMLVideoElement & { __played?: boolean }).__played).toBe(true);
    });
  });

  // ── I6: under reduced motion the control must tell the truth ──
  it('under reduced motion the toggle reads "Play" and its press PLAYS (I6)', async () => {
    stubMatchMedia(true);
    stubMediaPlayback();
    renderLanding();
    const clip = screen.getByTestId('landing-clip-act2') as HTMLVideoElement;

    // The defect: the button used to claim "Pause background footage" while
    // reduced motion guaranteed nothing was playing, and pressing it called
    // pause() then re-labelled to "Play" — a control that never started the clip.
    const resting = screen.getByTestId('landing-act2-toggle');
    expect(resting.getAttribute('aria-label')).toBe('Play background footage');
    expect(resting.textContent ?? '').toContain('Play');
    expect(clip.autoplay, 'reduced motion must not autoplay').toBe(false);

    fireEvent.click(resting);

    // THE OUTCOME: a deliberate press is an opt-in PLAY. Wait for the
    // playback effect to run after the video is ready.
    await waitFor(() => {
      expect((clip as HTMLVideoElement & { __played?: boolean }).__played).toBe(true);
    });
    const nowPlaying = screen.getByTestId('landing-act2-toggle');
    expect(nowPlaying.getAttribute('aria-label')).toBe('Pause background footage');
    // The autoplay ATTRIBUTE stays off — the visitor chose to play, the browser
    // was never asked to start it on load; the explicit play() call above is
    // the one that started it.
    expect(clip.autoplay).toBe(false);

    // And the same control then pauses, honestly labelled.
    fireEvent.click(nowPlaying);
    expect(screen.getByTestId('landing-act2-toggle').getAttribute('aria-label')).toBe(
      'Play background footage',
    );
  });
});
