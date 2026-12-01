/**
 * resolveInitialView — the initial view contract for App's query string.
 *
 * Split out of App because the defect it guards lives entirely in this pure
 * function: App used to omit `?view=` for BOTH `landing` and `3d`, so the URL
 * after landing → "3D Twin" was bare `/` and a reload fell back to the landing
 * page. The fix is that landing alone omits `view`; every console view,
 * including `3d`, writes it. These cases pin both directions.
 *
 * Literal fixtures: the query strings are written out, not generated.
 */
import { describe, expect, it } from 'vitest';
import { resolveInitialView, viewParamFor } from './viewRouting';

describe('resolveInitialView', () => {
  it('bare "/" (empty search) is the landing front door', () => {
    expect(resolveInitialView('')).toBe('landing');
  });

  it('a no-`view`, no-`perf` query (utm/analytics) keeps the 3D default', () => {
    expect(resolveInitialView('?utm_source=newsletter')).toBe('3d');
  });

  it('?perf=1 (no view) is the perf harness 3D destination', () => {
    expect(resolveInitialView('?perf=1')).toBe('3d');
  });

  it('?view=3d is the 3D console (the landing → 3D deep link)', () => {
    expect(resolveInitialView('?view=3d')).toBe('3d');
  });

  it('?view=landing is accepted so a marketing link resolves to the front door', () => {
    expect(resolveInitialView('?view=landing')).toBe('landing');
  });

  it('?view=mcc resolves to the console workspace', () => {
    expect(resolveInitialView('?view=mcc')).toBe('mcc');
  });

  it('?quality=full (no view) is the 3D console', () => {
    expect(resolveInitialView('?quality=full')).toBe('3d');
  });

  it('the other console deep links resolve to themselves', () => {
    expect(resolveInitialView('?view=groundtrack')).toBe('groundtrack');
    expect(resolveInitialView('?view=wall')).toBe('wall');
    expect(resolveInitialView('?view=adopt')).toBe('adopt');
  });

  it('a leading "?" in the search string is handled', () => {
    expect(resolveInitialView('?view=wall')).toBe('wall');
    expect(resolveInitialView('view=wall')).toBe('wall');
  });
});

describe('viewParamFor — the URL-shaping half of the round-trip', () => {
  it('landing alone writes no view param (bare "/")', () => {
    expect(viewParamFor('landing')).toBe('');
  });

  it('the 3D view WRITES its param (the regression: landing → 3D → reload)', () => {
    expect(viewParamFor('3d')).toBe('3d');
  });

  it('every other console view writes its own name', () => {
    expect(viewParamFor('groundtrack')).toBe('groundtrack');
    expect(viewParamFor('mcc')).toBe('mcc');
    expect(viewParamFor('wall')).toBe('wall');
    expect(viewParamFor('adopt')).toBe('adopt');
  });

  it('round-trips: a written param resolves back to the same view', () => {
    for (const mode of ['3d', 'groundtrack', 'mcc', 'wall', 'adopt'] as const) {
      const qs = `?view=${viewParamFor(mode)}`;
      expect(resolveInitialView(qs)).toBe(mode);
    }
  });
});
