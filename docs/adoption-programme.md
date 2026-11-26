# OrbitDeck adoption programme

How a university laboratory or a small-satellite mission team uses OrbitDeck with
**their own** spacecraft, rendered inside the product at `?view=adopt` (the
**Adopt** button in the console header).

This document is for whoever maintains that content. It is not the content itself.

---

## What the Adopt view is, and is not

It **is** a guide: what the platform does, what a reader has to do to use it, and
the concrete files and commands involved. Every section carries an `evidence`
list of repo-relative paths, and the section is expected to be defensible against
those files.

It **is not** a marketing site. Two rules hold across every section:

1. **A section states what the platform cannot do as plainly as what it can.**
   Where OrbitDeck falls short, the section says so in its own
   "Honest limits" subsection. The consolidated limits register (`?view=adopt&section=__limits__`)
   is the blunt, complete list shown to every adopter.
2. **A section that cannot cite a file does not make the claim.** A claim with no
   `evidence` entry is a bug, not a stylistic choice.

The reason is practical, not moral: a lecturer who plans a module around a
capability the platform does not have finds out in week 3, in front of students.

---

## Where the content lives

```
src/web/src/data/adoption/
  content/
    manifest.json          # metadata: one entry per section
    <slug>.md              # the section body (markdown)
    __limits__.md          # GENERATED — limits register, aggregated from sections
  adoptionRegistry.ts      # GENERATED — types, groups, ADOPTION_SECTIONS
src/web/src/components/adoption/
  AdoptionWorkspace.tsx    # the view (left rail, body, evidence rail)
  markdown.tsx             # the render half (component-only, for fast refresh)
  markdownParse.ts         # the parse half (pure functions)
  adoptionContent.ts       # GENERATED — one `?raw` import per section
scripts/build-adoption.mjs        # registry + loader generator, and the drift gate
scripts/build-limits-register.mjs # aggregates every section's "Honest limits"
```

**Why the markdown lives under `src/web` and not in `docs/`.** The Docker web
stage copies `src/web/` wholesale and nothing outside it, so a markdown file
stored in `docs/` would build fine locally and silently not ship in the image.
The content is imported with Vite's `?raw` at build time — the same mechanism
the vault snapshot uses — so there is no runtime fetch, and therefore no 404
behind nginx (the server does not serve static files; see `docker-compose.yml`).

---

## Editing a section

1. Edit `src/web/src/data/adoption/content/<slug>.md`.
2. If the section is new, add its entry to `content/manifest.json`:

```json
{
  "slug": "curriculum-integration",
  "title": "Fitting OrbitDeck into a space systems engineering curriculum",
  "audience": "universities",
  "group": "universities",
  "summary": "A 12-week module plan a lecturer can paste into a syllabus.",
  "evidence": ["src/web/src/scenarios/library/01_ADCS-RW-001.yaml"],
  "order": 20
}
```

3. Compile and verify (from `src/web`; these scripts are not yet wired as npm
   aliases, so call them directly — verified 2026-11-26):

```bash
node scripts/build-adoption.mjs
```

```bash
node scripts/build-limits-register.mjs
```

```bash
node scripts/build-adoption.mjs --check
```

4. Rebuild the app (`npm --prefix src/web run build`). `prebuild` runs
   `scripts/copy-vault-docs.mjs`, NOT the adoption generator, so run the two
   scripts above yourself before building — a stale registry is only caught by
   the `--check` form.

### Fields

| Field | Required | Notes |
|---|---|---|
| `slug` | yes | lower-case kebab-case; the content file name and the `?section=` value |
| `title` | yes | shown in the rail and as the page heading |
| `audience` | yes | `universities`, `teams`, or `both` |
| `group` | yes | one of `start`, `universities`, `teams`, `operate`, `limits` |
| `summary` | yes | one line, shown under the heading and in lists |
| `evidence` | no (but see below) | repo-relative paths the claims rest on |
| `order` | yes | reading order across the whole path |

---

## The limits register

`?view=adopt&section=__limits__` opens one page collecting every limitation the
guide states. It is **generated** by `scripts/build-limits-register.mjs`, which
extracts each section's `## Honest limits` subsection verbatim and concatenates
them. It is not hand-maintained, so a limitation added to a section appears on
the register without anyone remembering to copy it — which matters because the
one page that must never drift is the one that says what the platform cannot do.

`__limits__` is a reserved slug: the orphan-body gate skips it, the workspace
reads it through the reserved key, and a test asserts it is non-empty (a blank
register would read as "there are no limits").

## The drift gates

`build-adoption.mjs` fails the build (exit 1) on any of:

- a manifest entry missing a required field;
- a duplicate slug, or a slug that is not kebab-case;
- an `audience` outside the union;
- a manifest entry with **no** content file (declared but never compiled);
- a content file with **no** manifest entry (an orphan body that will never render).

The last two are the failure modes that matter: both compile cleanly and both
present to the reader as a blank pane that looks like a load error. The test
suite (`adoptionProgramme.test.tsx`) asserts the same parity at runtime, plus:

- every section cites at least one repo-relative evidence path;
- every section body is non-trivial (has a heading, is longer than 400 chars);
- the renderer escapes raw HTML and refuses `javascript:` URLs.

---

## Adding a section

Adding a page is a content change, not a code change: add the markdown, add the
manifest entry, run the generator. The workspace, the rail and the deep link all
derive from the registry, so no component needs to know the new slug exists.

---

## Deep links

| URL | Opens |
|---|---|
| `?view=adopt` | the first section of the default (university) path |
| `?view=adopt&section=<slug>` | that section |
| `?view=adopt&section=__limits__` | the consolidated limits register |

The URL is kept in step with the live selection via `replaceState` (no history
entry), matching the contract `?view=mcc&console=eps` established.