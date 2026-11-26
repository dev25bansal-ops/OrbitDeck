# Market and competitor research — relocated out of the product

This material used to ship **inside the app**, behind Tools → "OrbitDeck Knowledge
Vault". It has been removed from the product and lives here instead, where it
belongs: it is business research, not satellite-ops tooling, and a customer
opening the Tools menu should not find a dossier on a defence contractor.

## Where the documents actually live

Nothing was deleted. The source of truth is the vault at the repository root:

| Document | Path |
|---|---|
| Corrected concept-note claims (v2) | `OrbitDeckVault/10 Research/Corrected Claims v2.md` |
| Competitor watch (Slingshot et al.) | `OrbitDeckVault/30 Competitors/Slingshot Watch.md` |
| Global competitor matrix | `OrbitDeckVault/30 Competitors/Global Competitor Matrix.md` |
| Constellation / fleet specifications | `OrbitDeckVault/10 Research/Constellation Fleet Specifications.md` |
| Data assets | `OrbitDeckVault/10 Research/Data Assets.md` |
| Human-error evidence base | `OrbitDeckVault/10 Research/Evidence Base.md` |

The full vault (`OrbitDeckVault/`, 83 tracked files including `20 Concept Note`,
`40 Build`, `50 Analysis`, `60 Codebase Map`) is unchanged and tracked in git.

## What was removed from the product

- `src/web/src/components/vault/VaultViewerModal.tsx` — the modal
- its `modalRegistry` entry and the `'vault'` modal id
- `src/web/src/data/vault-snapshot/` — the build-time copy of the five docs
- `src/web/scripts/copy-vault-docs.mjs` and the `prebuild` hook that ran it

The copier existed only to snapshot vault docs into the web package so the app
could build without the vault as a sibling checkout. With no in-app reader, the
snapshot has no consumer, so both went with it.

## If this ever needs to come back

The honest form would be a **separate internal build** or a non-shipped route —
not a customer-facing tool menu entry. The material is legitimate and useful; it
was simply in the wrong surface.
