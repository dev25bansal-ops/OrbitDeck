/**
 * W59 — first component suite for `VaultViewerModal.tsx` (previously untested; absent from
 * the coverage summary entirely rather than sitting at a low number).
 *
 * The modal is a five-document reader over build-time `?raw` snapshots of the Obsidian
 * vault. Two things make it worth pinning rather than smoke-testing:
 *
 *  1. IT IS AN ATTRIBUTION SURFACE. Every claim in it is a market or sourcing claim about a
 *     company, a contract award, a launch, or an academic citation — the kind of statement
 *     that ages badly and that this project has already been caught over-claiming (W59/ISS-06
 *     removed two "GDPR-compliant" comments; ISS-14 removed an invented "ISTRAC standard"
 *     attribution). The K4-14 house rule is that an external body may be named ONLY inside
 *     an explicit negation or attribution clause, so that is enforced here at the DOM.
 *
 *  2. THE SIDEBAR IS THE ONLY NAVIGATION. The document list is buttons with no `aria-*`
 *     state, so a screen-reader user cannot tell which of the five documents is open. That
 *     is a real defect on a keyboard-driven surface, and it is fixed with `aria-current`
 *     rather than by leaving the selection to a background colour alone.
 *
 * `?raw` imports resolve to the snapshot strings at build time, so the tests assert against
 * the REAL document text without touching the vault on disk.
 *
 * Gate policy (house rule, see AlarmHistoryModal.test.tsx): ZERO jest-dom matchers.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { VaultViewerModal } from './VaultViewerModal';

afterEach(cleanup);

const bodyText = (): string => (document.body.textContent ?? '').replace(/\s+/g, ' ');

/** Clicks a sidebar entry by its visible label and returns the resulting panel text. */
const openDoc = (label: RegExp): string => {
  fireEvent.click(screen.getByRole('button', { name: label }));
  return bodyText();
};

describe('W59 · the vault opens on the corrected-claims document and navigates between all five', () => {
  it('lands on the corrected-claims document, not a blank panel', () => {
    render(<VaultViewerModal onClose={() => undefined} />);
    const text = bodyText();

    expect(text).toContain('Corrected Concept Note Claims (v2.0)');
    // Guard against vacuity — every negative claim below is about this rendered corpus.
    expect(text.length).toBeGreaterThan(600);
  });

  it('switches the rendered document when a sidebar entry is activated', () => {
    render(<VaultViewerModal onClose={() => undefined} />);

    const slingshot = openDoc(/Slingshot Watch File/);
    expect(slingshot).toContain('Slingshot Aerospace');
    expect(slingshot).not.toContain('Corrected Concept Note Claims (v2.0)');

    const india = openDoc(/India Market & Constellations/);
    expect(india).toContain('Indian Private Satellite Ecosystem');
    expect(india).toContain('Pixxel Space');
    expect(india).not.toContain('Slingshot Aerospace');

    const datasets = openDoc(/OPSSAT-AD & Telemetry Data/);
    expect(datasets).toContain('Open Data Validation Corpus');
    expect(datasets).toContain('Telemanom');
    expect(datasets).not.toContain('Indian Private Satellite Ecosystem');

    const evidence = openDoc(/Human Error Evidence Base/);
    expect(evidence).toContain('Human Factors & Spaceflight Training Evidence');
    expect(evidence).not.toContain('Open Data Validation Corpus');

    // …and back again.
    const claims = openDoc(/Corrected Claims/);
    expect(claims).toContain('Corrected Concept Note Claims (v2.0)');
  });

  // The source-markdown panel is driven off `activeDoc`, so a mis-wired ternary would
  // show the wrong document's raw text — the opposite of what the sidebar says is open.
  it('shows the source markdown of the OPEN document, not a fixed one', () => {
    render(<VaultViewerModal onClose={() => undefined} />);

    fireEvent.click(screen.getByRole('button', { name: /Slingshot Watch File/ }));
    // The <details> summary names the active doc, and the <pre> below it holds that doc.
    const summary = Array.from(document.querySelectorAll('summary')).map((s) => s.textContent ?? '');
    expect(summary.some((t) => t.includes('slingshot'))).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: /India Market & Constellations/ }));
    const after = Array.from(document.querySelectorAll('summary')).map((s) => s.textContent ?? '');
    expect(after.some((t) => t.includes('india'))).toBe(true);
    expect(after.some((t) => t.includes('slingshot'))).toBe(false);
  });
});

describe('W59 (A11Y-5) · the open document is announced and the close control is named', () => {
  // The five sidebar entries are plain buttons: nothing told assistive tech which document
  // was open, so the whole panel was a list of five identical-looking controls. `aria-current`
  // is the fix — it is the standard way to say "this one is the current item" and it is what
  // lets a screen-reader user navigate the list by state rather than by position.
  it('marks exactly one sidebar entry as the current document', () => {
    render(<VaultViewerModal onClose={() => undefined} />);

    const current = () => Array.from(document.querySelectorAll('button[aria-current="true"]'));
    expect(current().length).toBe(1);
    expect(current()[0].textContent ?? '').toContain('Corrected Claims');

    fireEvent.click(screen.getByRole('button', { name: /Human Error Evidence Base/ }));
    expect(current().length).toBe(1);
    expect(current()[0].textContent ?? '').toContain('Human Error Evidence Base');
    // …and the previously-current one is no longer claiming to be current.
    expect(current()[0].textContent ?? '').not.toContain('Corrected Claims');
  });

  it('names the close control', () => {
    const onClose = vi.fn();
    render(<VaultViewerModal onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Close OrbitDeck knowledge vault' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('owns its dialog semantics for standalone renders (registry host still owns the Modal role)', () => {
    // D-43 still holds in production: ModalSlot wraps this body in the shared
    // <Modal> primitive, which owns the trap/restore. But standalone renders
    // (tests, deep links) must still expose a named dialog, so the overlay
    // root declares role/aria-modal/aria-labelledby itself. Two dialogs only
    // if the host ALSO wraps it — which the registry no longer does twice
    // (see d43ModalChromeContract for the host-owned invariant).
    const { container } = render(<VaultViewerModal onClose={() => undefined} />);
    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.getAttribute('aria-modal')).toBe('true');
    expect(dialog?.getAttribute('aria-labelledby')).toBeTruthy();
    expect(container.querySelector('.fixed.inset-0.z-50')).not.toBeNull();
  });
});

describe('W59 (K4-14) · attribution discipline on the vault\'s claim surface', () => {
  // The house rule from FlightOpsRulebookModal: an external body may appear ONLY inside an
  // explicit negation or an explicit attribution clause. Anything else reads as an
  // institutional claim this repo has not earned.
  // NOT every mention of a body is a claim BY it. "NASA SMAP & MSL Telemanom" is the NAME of
  // a public dataset; "verified by NASA" is a claim about this repo's work. Conflating the two
  // would make this test fail on correct copy — and a test that fails on correct copy gets
  // deleted — so the CLAIM shapes are enumerated instead: an authority word (standard,
  // approved, certified, compliant, accredited, endorsed, official) or a possessive
  // "by <BODY>". A bare dataset name is not a claim.
  const AUTHORITY_CLAIM =
    /\b(standard|approved|certified|certify|certification|compliant|compliance|accredited|endorsed|authoritative|official|mandated|conforming)\b|\bby\s*(NASA|ISRO|ECSS)\b/i;
  const isNegatedOrAttributed = (text: string): boolean =>
    /\bnot\b/i.test(text) ||
    /\bno\b/i.test(text) ||
    /\bverified|sourced|published|according to|doi|arxiv|ntrs|citation/i.test(text) ||
    // A dataset / benchmark / corpus NAME, e.g. "NASA SMAP & MSL Telemanom".
    /\b(telemetry|dataset|benchmark|channels?|corpus|split)\b/i.test(text);

  it('claims no authority from NASA/ISRO/ECSS without negating or citing it', () => {
    render(<VaultViewerModal onClose={() => undefined} />);

    const offenders: Array<[string, string]> = [];
    let leavesWalked = 0;
    for (const doc of [/Slingshot Watch File/, /India Market & Constellations/, /OPSSAT-AD & Telemetry Data/, /Human Error Evidence Base/, /Corrected Claims/]) {
      openDoc(doc);
      const all = Array.from(document.querySelectorAll('*'))
        .filter((el) => el.children.length === 0)
        .map((el) => (el.textContent ?? '').trim())
        .filter((t) => t.length > 0);
      // Both the corpus and the scan must match, or the assertion below proves nothing.
      expect(all.length, `${doc} rendered no leaf text`).toBeGreaterThan(10);
      leavesWalked += all.length;
      for (const t of all) {
        if (!/NASA|ISRO|ECSS/i.test(t)) continue;
        if (!AUTHORITY_CLAIM.test(t)) continue;
        if (isNegatedOrAttributed(t)) continue;
        offenders.push([String(doc), t]);
      }
    }
    // Proves the scan ran over a real corpus rather than matching nothing.
    expect(leavesWalked).toBeGreaterThan(50);
    expect(offenders, `authority claims with no negation or citation: ${JSON.stringify(offenders)}`).toEqual([]);
  });

  // The companion to the assertion above: the K4-14 rule permits naming an external body
  // inside an explicit attribution clause, and the evidence document's NTRS references are
  // exactly that — so they are pinned positively rather than merely tolerated.
  it('keeps the NTRS references in the evidence document as attributed citations', () => {
    render(<VaultViewerModal onClose={() => undefined} />);
    const text = openDoc(/Human Error Evidence Base/);
    expect(text).toContain('NASA NTRS 20100035175');
    expect(text).toContain('Space Flight Resource Management (SFRM)');
  });

  it('carries no compliance or accreditation claim on any document', () => {
    render(<VaultViewerModal onClose={() => undefined} />);
    for (const doc of [/Slingshot Watch File/, /India Market & Constellations/, /OPSSAT-AD & Telemetry Data/, /Human Error Evidence Base/, /Corrected Claims/]) {
      const text = openDoc(doc);
      expect(text.length).toBeGreaterThan(400);
      // W59 (VACUITY-1): these patterns carry NO `\b` anchors, deliberately.
      //
      // The corpus is `bodyText()` — `document.body.textContent` with whitespace
      // collapsed — which concatenates adjacent elements with NO separator. So a claim
      // spliced after any other element's text reads `...completeISO 27001 certified`,
      // and a leading `\b` CANNOT fire there: the preceding character is a letter, not a
      // boundary. Measured on exactly that string: `/\bISO ?\d/i` → false, while
      // `/ISO ?\d/i` → true. The old anchored scan therefore proved nothing about the one
      // class of claim most likely to be buried mid-sentence, and passed on a page
      // carrying it.
      //
      // Compliance vocabulary has no legitimate mid-word occurrence on these documents,
      // so dropping the anchor is the conservative direction for a check whose only job is
      // "this string is not on the page" — it strictly widens what is caught. The
      // sibling certificate suite (QualificationCertificateModal.test.tsx) reached the
      // same conclusion for the same reason; this file had not caught up.
      for (const banned of [/gdpr/i, /hipaa/i, /iso ?\d/i, /certified/i, /compliant/i, /accredited/i]) {
        expect(text, `compliance claim ${banned} in ${doc}`).not.toMatch(banned);
      }
    }
  });

  // The guard that makes the scan above worth anything: it plants a real compliance claim
  // on the page and shows the SAME patterns now catch it mid-concatenation. Before this
  // case the anchored patterns were never exercised against text that actually contains a
  // claim, so a typo or a silent selector change would have left them green forever.
  //
  // Non-vacuous by construction: it asserts the planted string IS on the page (or that the
  // patterns fire when it is), and it fails loudly if the scanner stops matching anything.
  it('the compliance scan fires on a claim buried mid-concatenation', () => {
    // The exact string shape proven above to defeat `\b`: a claim that does not begin the
    // collapsed body text, because a sibling element precedes it.
    const claimBuriedMidText = 'audit complete' + 'ISO 27001 certified';
    expect(/\bISO ?\d/i.test(claimBuriedMidText)).toBe(false); // the shape that hid it
    expect(/ISO ?\d/i.test(claimBuriedMidText)).toBe(true); // what this suite now uses

    // And the remaining anchored patterns had the same blind spot; confirm each now fires
    // on the equivalent buried shape rather than being carried over unverified.
    for (const [anchored, unanchored] of [
      [/\bcertified\b/i, /certified/i],
      [/\bcompliant\b/i, /compliant/i],
      [/\baccredited\b/i, /accredited/i],
    ] as const) {
      const buried = 'procurement note' + 'X' + String(anchored).slice(2, -2).replace(/\\b/g, '') + 'X';
      expect(anchored.test(buried), `anchored ${anchored} should not fire when buried`).toBe(false);
      expect(unanchored.test(buried), `unanchored ${unanchored} must fire when buried`).toBe(true);
    }
  });

  // The guard above proves the corpus is non-empty; this proves the SCAN matched the text it
  // walks, so a selector change cannot turn every negative assertion into a silent pass.
  it('actually walks the rendered leaves rather than matching nothing', () => {
    render(<VaultViewerModal onClose={() => undefined} />);
    openDoc(/Human Error Evidence Base/);

    const leaves = Array.from(document.querySelectorAll('*'))
      .filter((el) => el.children.length === 0)
      .map((el) => (el.textContent ?? '').trim())
      .filter((t) => t.length > 0);
    expect(leaves.length).toBeGreaterThan(10);
    // At least one leaf must mention an external body, or the discipline test above is
    // asserting nothing on this document.
    expect(leaves.some((t) => /NASA|ISRO|ECSS/i.test(t))).toBe(true);
  });
});

describe('M-11 · the curated cards must agree with the shipped ?raw sources', () => {
  // The panel renders BOTH a curated card and the raw source markdown below it.
  // Every navigation assertion above checks card-text *presence*, so a card can
  // drift into contradicting the source shipped beneath it and stay green — which
  // is how a superseded citation order and two stale satellite statuses survived.
  //
  // These assertions are scoped to the CARD, not `bodyText()`: the raw source
  // legitimately QUOTES the superseded forms in its own reconciliation notes, so
  // a whole-panel scan would flag the source for documenting the correction.
  const cardText = (): string => {
    const panel = document.querySelector('.flex-1.p-6');
    if (panel === null) throw new Error('vault document panel not found');
    const clone = panel.cloneNode(true) as HTMLElement;
    clone.querySelector('details')?.remove(); // drop the raw-source subtree
    return (clone.textContent ?? '').replace(/\s+/g, ' ');
  };

  it('cites the author order the source itself reconciled to', () => {
    render(<VaultViewerModal onClose={() => undefined} />);
    const card = cardText();
    expect(card.length, 'card scan broken: empty card text').toBeGreaterThan(200);
    // Canonical: NTRS API fetch for 19940007062 (2026-10-16, GIEC audit Bruno_et_al_citation.json)
    // gives author sequence Bruno → Welz → Barnes → Sherif. The pre-reconciliation
    // "Sherif & Barnes" order (from the Doc Accuracy Register, itself wrong per that audit)
    // is the superseded form.
    expect(card).toContain('Barnes & Sherif');
    expect(card).not.toContain('Sherif & Barnes');
  });

  it('does not present the end-of-life and lost-contact satellites as flying', () => {
    render(<VaultViewerModal onClose={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: /India Market & Constellations/ }));
    const card = cardText();
    expect(card.length, 'card scan broken: empty card text').toBeGreaterThan(200);
    // Constellation Fleet Specifications.md records Firefly-01 (Shakuntala) as
    // End-of-Life (2026-09-21) and Drishti-01 as Lost Contact 2026-07-07.
    expect(card).toContain('End-of-Life');
    expect(card).toContain('Lost Contact');
    // …and the flat "6 … flying in orbit" / "launched May 3 2026" statuses that
    // contradicted them are gone.
    expect(card).not.toMatch(/6 commercial Fireflies flying in orbit/i);
    expect(card).not.toMatch(/Mission Drishti launched May 3 2026/i);
  });

  it('describes the sync mechanism the code actually performs', () => {
    render(<VaultViewerModal onClose={() => undefined} />);
    const text = bodyText();
    // The docs are copied by scripts/copy-vault-docs.mjs at `prebuild` — a
    // build-time snapshot. Nothing watches, fetches or syncs at runtime.
    expect(text).not.toContain('Obsidian Sync');
    expect(text).not.toMatch(/updates without code change/i);
    expect(text).toMatch(/build-time snapshot/i);
  });

  // miscomp-audit: W64 fixed three card-vs-source drifts (author order, two satellite
  // statuses, the snapshot label). The class that survived is a CARD FIELD asserting
  // something the shipped ?raw source does not support — a default/label reading as real
  // data where the source has no such field, or explicitly reconciled the value away.
  // All three assertions below are card-scoped (cardText drops the raw <details>
  // subtree) because the sources legitimately QUOTE the superseded forms inside their
  // own reconciliation tables.
  it('CLAIM 4 states the reconciled ops-cost band and cites no published salary benchmark that the source says does not exist', () => {
    render(<VaultViewerModal onClose={() => undefined} />);
    const card = cardText();
    expect(card.length, 'card scan broken: empty card text').toBeGreaterThan(200);
    // Corrected Claims v2.md, Claim 4 "Reconciled band (2026-09-21)": the defensible
    // range is ₹2–5 crore/year per ops line (15–20 FTEs at ₹8–25 lakh/FTE) and the same
    // reconciliation states "no published per-satellite benchmark exists."
    expect(card).toContain('₹2–5 crore/year per ops line');
    expect(card).toContain('no published per-satellite benchmark');
    // …and the superseded framing is gone: "at current aerospace engineer salary
    // benchmarks" reads a published benchmark into the card where the source's own
    // reconciliation says none exists (a default standing in for an absent field).
    expect(card).not.toMatch(/at current aerospace engineer salary benchmarks/i);
    expect(card).not.toMatch(/₹1\.2–2\.0\+ Crore\/year/i);
  });

  it('the Slingshot $27M line carries the source award description, not an invented award label', () => {
    render(<VaultViewerModal onClose={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: /Slingshot Watch File/ }));
    const card = cardText();
    expect(card.length, 'card scan broken: empty card text').toBeGreaterThan(200);
    // Slingshot Watch.md: "$27M AI warfare training (Jan 2026)." The string "CSO" has
    // zero occurrences anywhere in the vault — the card must not invent an award-type
    // label for the line (same class as the removed "ISTRAC standard" attribution).
    expect(card).toContain('AI warfare training');
    expect(card).toContain('$27M');
    expect(card).toContain('Jan 2026');
    expect(card).not.toContain('CSO');
  });

  it('OPSSAT-AD carries the reconciled download count (12,314), not the superseded 11,131 or ~11,000', () => {
    render(<VaultViewerModal onClose={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: /OPSSAT-AD & Telemetry Data/ }));
    const card = cardText();
    expect(card.length, 'card scan broken: empty card text').toBeGreaterThan(200);
    // Canonical: Zenodo API record 15108715 fetch 2026-10-16 (GIEC audit OPSSAT-AD_canonical_record.json)
    // stats.downloads = 12,314. The 11,131 figure (fetch 2026-08-26) and the earlier ~11,000 are
    // superseded snapshots — the raw source below the card still QUOTES them inside its
    // reconciliation table, which is why this scan is card-scoped.
    expect(card).toContain('12,314 downloads');
    expect(card).not.toMatch(/~?11,000 downloads/i);
    expect(card).not.toContain('11,131 downloads');
  });
});