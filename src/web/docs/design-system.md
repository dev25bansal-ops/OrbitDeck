# OrbitDeck: Flight Test design system

OrbitDeck is a rehearsal product for satellite teams. It should look like serious test equipment and a clear engineering brief, not a game HUD. Layout, typography, information density and states are part of the redesign. A global color swap alone is not a redesign.

## Two surfaces, one product

| Role | Public brief / adoption | Operating workspace / tools |
| --- | --- | --- |
| Canvas | `brief-paper` `#f3f6f9` | `mcc-void` `#0c1621` |
| Main surface | `brief-sheet` `#ffffff` | `mcc-panel` `#142230` |
| Raised surface | `brief-tint` `#e9eef5` | `mcc-panel2` `#1c2c3c` |
| Text | `brief-ink` `#14243a` | `mcc-text` `#eef3f9` |
| Supporting text | `brief-muted` `#4f6176` | `mcc-dim` `#b6c4d2` / `mcc-faint` `#9aafc2` |
| Rules | `brief-line` `#cbd6e1` | `mcc-line` `#314559` / `mcc-line-strong` `#456079` |
| Action and focus | `brief-mark` `#234e9a` | `mcc-info` / `mcc-accent` `#8abaff` |

- **Typography:** self-hosted Instrument Sans for hierarchy, body and controls. JetBrains Mono only for measurements, packet fields, coordinates and command text. Use sentence case and normal tracking for prose. Default controls/body ≥13 px; public body 16–18 px; use 12 px only for instrument units, chart axes and genuinely secondary metadata. Monospace values use tabular digits.
- **Operational color:** `mcc-nominal` `#80d2a9`, `mcc-caution` `#f0bd75`, `mcc-critical` `#ffa398`, `mcc-crew` `#85ced7`. Use color only when it communicates status or signal identity; pair it with text or an icon. No bloom, glow, glass, neon ramps, per-tool accent rainbows, fake live indicators or strobing. Dark mode remains deliberate; light marketing is not a forced global light theme.
- **Geometry:** 8 px surface radius, 6 px small controls. Prefer one continuous surface with inset instruments over nested boxes. Use one hairline as a divider, not stacked borders. Desktop major gaps 24–32 px, inside 12–20 px, mobile gutters ≥16 px. Do not let a row, code line, map, menu or dialog widen the body. Wide metrics tables may scroll in their own labelled area.
- **Controls:** clear hierarchy: one filled primary action per decision, neutral secondary, tertiary text. Reuse `od-control` (dark neutral), `od-control od-control-primary` (dark primary), `od-public-button` (paper outline), `od-public-button od-public-primary` (paper filled). Keep visible focus, radio/tab semantics, reduced-motion, disabled versus loading, and icon labels. Preserve tool motion/shortcuts, data validation, names/IDs used by current tests, and capability limits.
- **Tools:** `od-dialog-backdrop`, `od-dialog-surface`, `od-dialog-header`, `od-icon-button` are shared styling hooks. They don't implement role, focus, close or z-order. `layout/Modal` still owns dialog semantics. Keep component-specific width/height/layout and responsive scroll. Do not wrap extra `role=dialog`, or reparent a long-body region out of the focus trap. `mcc-panel`, `mcc-inset`, `mcc-tile-head`, `mcc-label`, `mcc-tab` stay the shared runtime primitives. See `src/index.css` for the CSS.

## Layout by job

- **Public home:** product in the first frame: a locally drawn vehicle/instrument plate and real fault walkthrough. Clear verbs: run a sample, scope a pilot, open console. Do not imply endorsement, live flight, guaranteed recovery or signed output on an unconfigured gateway. Move contextual footage below the working demo and evidence. Keep credit and no unrequested hero autoplay.
- **Adoption and pricing:** reading area with readable line length and section navigation; practical plan comparison and local coverage notes instead of game chrome. Leave pricing/entitlements/mailbox routing unchanged.
- **Console and wall:** show view/desk and operational state without repeating every tool. Separate instrument movement from actions. Use stable panel headers, readable alarm status and consistent chart grids. A small console can stack without losing a control. Dense tables must not scroll the application horizontally.
- **Windows and 3D:** show orientation, selection, resize and dismissal affordances without dressing them up as decoration. Preserve capability fallbacks, host/follower meaning and existing geometry/performance. The viewer is not replaced by an image.
- **Scenario, room and data tools:** forms and skimmable lists, no styling that hides constraints or empty state. Operational commands remain simulated and gated as before.
- **Evidence:** lead with actual result and source, then the time series or checklist, then export. A worked example is display-only. Preserve signatures, record IDs, scoring, and print/export behavior.

## Change and verification protocol

Visual-only where possible: change layout and styling, not the twin, transport, parsing, records, or deployment. Preserve current test contracts that encode behavior; adjust an exact styling assertion only when the new outcome is intentional and a new assertion proves it. Every surface gets an owner and a visible redesign; headless utilities are not visual surfaces. Check 1440 and 390 px plus keyboard paths; test per-lane and together. Nothing is published or deployed by this design pass.
