/**
 * FRONTEND-I5 (audit, VERIFIED in code; impact measured by the perf gate) —
 * act-2's NASA B-roll (`ACT_TWO_MEDIA.src`, ~17.0 MB) was stamped into a
 * `<source>` tag at FIRST RENDER. `preload="none"` does not stop a browser
 * fetching a `src`-bearing video once autoplay is allowed, so the whole file
 * downloaded on first paint even though act 2 sits below the fold. Act 1
 * (LandingView.tsx:113) already defers its src until an explicit press; act 2
 * had no viewport gate at all.
 *
 * The contract pinned here (source-setting logic only — the pause/play LABEL
 * behaviour belongs to the sibling I6 fix and is pinned in LandingView.test.tsx):
 *
 *  1. Before the monitor intersects the viewport, the video carries NO `src`
 *     and NO nested `<source>` — nothing can request video bytes.
 *  2. Once it intersects: src is set, and autoplay is on exactly when motion is
 *     allowed (reduced-motion=false, not paused by the operator).
 *  3. `prefers-reduced-motion: reduce`: src IS set (the poster alone would
 *     leave a dead frame — the clip only loads near the viewport), but autoplay
 *     stays OFF.
 *  4. jsdom has no IntersectionObserver: without the API the component must
 *     degrade to the eager src (a blank monitor is worse than a download),
 *     covered by the pre-existing LandingView suite rendering un-stubbed.
 *
 * IntersectionObserver is stubbed HERE, per-file, never globally: the driver
 * captures the callback the component registers and fires synthetic entries.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import React from 'react';
import { LandingView } from './LandingView';
import { ACT_TWO_MEDIA } from './landingMedia';

const noop = () => undefined;

const renderLanding = () =>
  render(
    <LandingView
      onOpenConsole={noop}
      onStartSampleDrill={noop}
      onOpenAdoption={noop}
      onOpenPricing={noop}
      onOpenFmeca={noop}
    />,
  );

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
 * Install a controllable IntersectionObserver and return the driver that fires
 * the component's registered callback. Mirrors TrendRecorder.test.tsx:163-199.
 */
function installIntersectionObserver(): (isIntersecting: boolean) => void {
  let fire: ((entries: IntersectionObserverEntry[]) => void) | null = null;
  class SpyIO {
    constructor(cb: IntersectionObserverCallback) {
      fire = cb as unknown as (entries: IntersectionObserverEntry[]) => void;
    }
    observe(): void {
      /* no writes */
    }
    unobserve(): void {
      /* no writes */
    }
    disconnect(): void {
      /* no writes */
    }
    takeRecords(): IntersectionObserverEntry[] {
      return [];
    }
    readonly root = null;
    readonly rootMargin = '';
    readonly thresholds: readonly number[] = [];
  }
  vi.stubGlobal('IntersectionObserver', SpyIO);
  return (isIntersecting: boolean) => {
    act(() => {
      fire?.([{ isIntersecting } as IntersectionObserverEntry]);
    });
  };
}

const actTwoClip = (): HTMLVideoElement =>
  screen.getByTestId('landing-clip-act2') as HTMLVideoElement;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (window as { matchMedia?: unknown }).matchMedia;
});

describe('FRONTEND-I5 — act 2 fetches its video only near the viewport', () => {
  it('ships NO src and NO <source> before the monitor intersects', () => {
    stubMatchMedia(false);
    installIntersectionObserver();
    renderLanding();

    const clip = actTwoClip();
    // Non-vacuous: the clip and its poster rendered before the absence.
    expect(clip.tagName).toBe('VIDEO');
    expect(clip.getAttribute('poster')).toBe(ACT_TWO_MEDIA.poster);

    // RED on the pre-fix bytes: <source src=ACT_TWO_MEDIA.src> was present from
    // first paint, so the ~17 MB file could be requested while still below the fold.
    expect(clip.getAttribute('src')).toBeNull();
    expect(clip.querySelectorAll('source').length).toBe(0);
    expect(clip.currentSrc).toBe('');
  });

  it('sets src and autoplays once intersecting (motion allowed)', () => {
    stubMatchMedia(false);
    const intersect = installIntersectionObserver();
    renderLanding();

    expect(actTwoClip().querySelectorAll('source').length).toBe(0);

    intersect(true);

    const clip = actTwoClip();
    expect(clip.querySelector('source')?.getAttribute('src')).toBe(ACT_TWO_MEDIA.src);
    // Motion allowed + not paused by the operator ⇒ autoplay is permitted.
    expect(clip.autoplay).toBe(true);
    expect(clip.hasAttribute('autoplay')).toBe(true);
    // The load-saving attributes still hold.
    expect(clip.getAttribute('preload')).toBe('none');
    expect(clip.muted).toBe(true);
    expect(clip.loop).toBe(true);
  });

  it('reduced motion: src is set on intersect, but autoplay stays off', () => {
    stubMatchMedia(true);
    const intersect = installIntersectionObserver();
    renderLanding();

    intersect(true);

    const clip = actTwoClip();
    // The source IS set — the monitor must actually show the film the visitor
    // scrolled to; the poster alone would be a dead frame.
    expect(clip.querySelector('source')?.getAttribute('src')).toBe(ACT_TWO_MEDIA.src);
    // RED if the viewport gate also re-enabled autoplay for a reduced-motion user.
    expect(clip.autoplay).toBe(false);
    expect(clip.hasAttribute('autoplay')).toBe(false);
  });

  it('without IntersectionObserver (jsdom legacy), the src is set eagerly so nothing breaks', () => {
    // No stub installed: globalThis.IntersectionObserver is undefined, as in
    // jsdom. The component must not leave a silent black box — it degrades to
    // eager src, which the pre-existing LandingView suite also exercises.
    stubMatchMedia(false);
    renderLanding();

    const clip = actTwoClip();
    expect(clip.querySelector('source')?.getAttribute('src')).toBe(ACT_TWO_MEDIA.src);
  });
});
