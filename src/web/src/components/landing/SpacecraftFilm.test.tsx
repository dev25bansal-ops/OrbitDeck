/**
 * SpacecraftFilm — the landing hero animation must fail honestly.
 *
 * House style mirrors LandingView.test.tsx: no jest-dom matchers, plain
 * textContent / getAttribute / null assertions, and every negative is
 * measured against a render that is first shown to be non-empty.
 *
 * jsdom does not implement HTMLMediaElement.play()/pause(), so three tests
 * install per-test stubs on the prototype. The error-event test needs no
 * stub: it fires the element's own `error` event, which jsdom dispatches
 * to React's onError handler.
 *
 * NOTE on the autoplay guard: the component's autoplay effect also calls
 * play() when the poster is ready, the visitor allows motion, and the
 * element is visible. These tests keep autoplay out of the way by stubbing
 * prefers-reduced-motion to match (autoplay requires
 * `motion?.matches === false`), so the only play() attempts under test are
 * the visitor's own presses — except the happy-path test's second half,
 * which drives the element through its real `play`/`pause` events.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SpacecraftFilm } from './SpacecraftFilm';

function stubReducedMotion(): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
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

function stubPlayRejects(name: string): void {
  vi.spyOn(window.HTMLMediaElement.prototype, 'play').mockImplementation(() =>
    Promise.reject(Object.assign(new Error(`play() rejected: ${name}`), { name })),
  );
  vi.spyOn(window.HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
}

function stubPlayResolves(): { played: () => boolean } {
  let played = false;
  vi.spyOn(window.HTMLMediaElement.prototype, 'play').mockImplementation(() => {
    played = true;
    return Promise.resolve();
  });
  vi.spyOn(window.HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  return { played: () => played };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete (window as { matchMedia?: unknown }).matchMedia;
});

const unavailableCopy = /Preview unavailable/;

describe('SpacecraftFilm failure honesty', () => {
  it('shows the unavailable state when play() rejects with a fatal error, and drops the live control', async () => {
    stubReducedMotion();
    // NotSupportedError is the fatal class: the media format/source cannot
    // play at all, so retrying from the same control would never succeed.
    stubPlayRejects('NotSupportedError');
    render(<SpacecraftFilm />);

    const control = screen.getByRole('button', { name: /Play animation/i });
    const film = screen.getByTestId('spacecraft-film') as HTMLVideoElement;
    // Non-vacuity: the film and its control rendered, and nothing is
    // unavailable before the press.
    expect(film.tagName).toBe('VIDEO');
    expect(control).toBeTruthy();
    expect(screen.queryByText(unavailableCopy)).toBeNull();

    fireEvent.click(control);

    // The rejection must surface visibly...
    await waitFor(() => {
      expect(screen.getByText(unavailableCopy)).toBeTruthy();
    });
    // ...and the control that implied playback must no longer be live:
    // it is replaced by a status region, not merely relabelled.
    expect(screen.queryByRole('button', { name: /Play animation/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Pause animation/i })).toBeNull();
    const status = screen.getByRole('status');
    expect(status.textContent).toContain('could not load');
    // The unavailable state is terminal for this instance: pressing again
    // is impossible because there is no control left to press.
  });

  it.each(['NotAllowedError', 'AbortError'])('keeps a retryable Play control when play() rejects with a transient %s, and a later press succeeds', async (transientName) => {
    stubReducedMotion();
    // First attempt: autoplay-policy style rejection (NotAllowedError) or a
    // play() interrupted by pause()/load() (AbortError). The catch must NOT
    // latch `unavailable` for either class — the poster and Play control
    // stay so the visitor's own gesture can start the film.
    const playSpy = vi.spyOn(window.HTMLMediaElement.prototype, 'play');
    playSpy.mockImplementationOnce(() =>
      Promise.reject(Object.assign(new Error(`play() rejected: ${transientName}`), { name: transientName })),
    );
    vi.spyOn(window.HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
    render(<SpacecraftFilm />);

    const control = screen.getByRole('button', { name: /Play animation/i });
    const film = screen.getByTestId('spacecraft-film') as HTMLVideoElement;
    // Non-vacuity: film and control rendered, nothing unavailable yet.
    expect(film.tagName).toBe('VIDEO');
    expect(control).toBeTruthy();
    expect(screen.queryByText(unavailableCopy)).toBeNull();

    // User gesture: play() rejects transiently...
    fireEvent.click(control);
    await waitFor(() => {
      expect(playSpy).toHaveBeenCalled();
    });
    // ...and the dust settles on the retryable Play control: no
    // unavailable status, control still present and labelled Play.
    await waitFor(() => {
      expect(screen.queryByText(unavailableCopy)).toBeNull();
      expect(screen.getByRole('button', { name: /Play animation/i })).toBeTruthy();
    });

    // Simulated user-gesture retry: play() now resolves (fall through to
    // the spy's default implementation), and the element event a browser
    // would fire flips the label to Pause with no unavailable state.
    playSpy.mockResolvedValue(undefined);
    fireEvent.click(screen.getByRole('button', { name: /Play animation/i }));
    expect(playSpy).toHaveBeenCalledTimes(2);
    fireEvent.play(film);
    expect(screen.getByRole('button', { name: /Pause animation/i })).toBeTruthy();
    expect(screen.queryByText(unavailableCopy)).toBeNull();
  });

  it('shows the unavailable state on a video error event', async () => {
    stubReducedMotion();
    render(<SpacecraftFilm />);

    const film = screen.getByTestId('spacecraft-film') as HTMLVideoElement;
    // Non-vacuity first: control present, no unavailable copy yet.
    expect(screen.getByRole('button', { name: /Play animation/i })).toBeTruthy();
    expect(screen.queryByText(unavailableCopy)).toBeNull();

    fireEvent.error(film);

    await waitFor(() => {
      expect(screen.getByText(unavailableCopy)).toBeTruthy();
    });
    expect(screen.queryByRole('button', { name: /Play animation/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Pause animation/i })).toBeNull();
  });

  it('happy path: a successful play shows no unavailable state and the label follows the element', async () => {
    stubReducedMotion();
    const playback = stubPlayResolves();
    render(<SpacecraftFilm />);

    const film = screen.getByTestId('spacecraft-film') as HTMLVideoElement;
    expect(screen.queryByText(unavailableCopy)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Play animation/i }));
    expect(playback.played()).toBe(true);
    // play() resolved: still no unavailable state after the dust settles.
    await waitFor(() => {
      expect(screen.queryByText(unavailableCopy)).toBeNull();
    });

    // Labels derive from the element's real state (onPlay/onPause), not
    // from the intent flag set at click time. jsdom's stubbed play() does
    // not fire a `play` event, so the test fires the element events a
    // browser would: after `play`, the control must read "Pause
    // animation"; after `pause`/`ended`, it must read "Play animation".
    fireEvent.play(film);
    expect(screen.getByRole('button', { name: /Pause animation/i })).toBeTruthy();
    expect(screen.queryByText(unavailableCopy)).toBeNull();

    fireEvent.pause(film);
    expect(screen.getByRole('button', { name: /Play animation/i })).toBeTruthy();

    fireEvent.play(film);
    expect(screen.getByRole('button', { name: /Pause animation/i })).toBeTruthy();
    // Unit-only pin of the inert `ended` branch: with `loop` set, a real
    // browser wraps and never fires `ended`, so this synthetic event only
    // proves the latent guard behaves if `loop` is ever removed. It is not
    // production-reachable behaviour under the current loop setting.
    fireEvent.ended(film);
    expect(screen.getByRole('button', { name: /Play animation/i })).toBeTruthy();
    expect(screen.queryByText(unavailableCopy)).toBeNull();
  });
});
