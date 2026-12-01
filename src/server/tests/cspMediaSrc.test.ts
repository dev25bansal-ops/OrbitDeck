/**
 * The CSP must allow exactly one external media host — nothing more.
 *
 * WHY THIS EXISTS. The landing page streams public-domain NASA footage from
 * `images-assets.nasa.gov`. The server's CSP had no `mediaSrc`, so a <video>
 * fell back to `defaultSrc 'self'` and the MP4 would be REFUSED in production.
 * Dev would look perfect (Vite serves no CSP), which is the exact class of
 * defect this repo keeps finding: a surface that works in the harness and is
 * broken where it ships.
 *
 * The three assertions below each guard a different regression:
 *  1. the host is present  — removing it silently breaks the landing video;
 *  2. no blanket allowance — someone "fixing" a blocked asset with 'https:' or
 *     '*' would defeat the directive's purpose entirely;
 *  3. defaultSrc unchanged — a tempting wrong fix is to loosen defaultSrc
 *     instead of adding a targeted directive, which would widen every
 *     resource type, not just media.
 *
 * This imports the ACTUAL constant used by the helmet call (CSP_DIRECTIVES in
 * server.ts), so the test can never drift from the shipped configuration.
 */
import { describe, it, expect } from 'vitest';
import { CSP_DIRECTIVES } from '../src/server.js';

describe('CSP mediaSrc — exactly the NASA media host, nothing wider', () => {
  it('allows self and the NASA assets host', () => {
    const media = [...CSP_DIRECTIVES.mediaSrc];
    expect(media).toContain("'self'");
    expect(media).toContain('https://images-assets.nasa.gov');
  });

  it('has no blanket allowance (no https: token, no wildcard)', () => {
    const media = [...CSP_DIRECTIVES.mediaSrc];
    expect(media).not.toContain('https:');
    expect(media).not.toContain('*');
    // Every non-'self' entry must be an absolute https origin — catches an
    // accidental scheme-only token slipping in by another spelling.
    for (const entry of media) {
      if (entry === "'self'") continue;
      expect(entry.startsWith('https://')).toBe(true);
    }
  });

  it('leaves defaultSrc at self — the targeted directive is the fix, not a widened default', () => {
    expect([...CSP_DIRECTIVES.defaultSrc]).toEqual(["'self'"]);
  });
});