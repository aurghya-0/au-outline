# Design

<!-- impeccable:design-schema 1 -->

## Mode

Operate — a desktop writing tool; familiarity, legibility and speed outrank ornament.

## Direction

**Reference-setting ruled page.** A quiet study desk under a lamp: paper, ink, and one rubric accent reserved for the active mark, checkboxes and focus brackets. The outline is treated like a typeset reference page rather than a generic list: a continuous hairline margin rail runs down the writing column, row focus is a pair of 1px accent brackets, and chrome is set in small, tracked sans capitals while the writing itself is a serif text face. Light and dark are two lighting conditions of the same desk, not a generic light/dark inversion; four tonal families (blue, grey, red, purple) tint that desk.

## Palettes

Four coordinated color families, each rendered in light and dark modes (`data-palette` + `data-theme`). Red is the default and the original bone/ink/vermilion desk. All body, muted, token and accent-on-accent pairs measure at least 4.5:1 (minimum 5.10:1 across the eight palettes).

| Palette | Light: ground / ink / accent | Dark: ground / ink / accent | Character |
|---|---|---|---|
| Blue | `#edf2f5` / `#18232b` / `#1d5f88` | `#11181e` / `#e2ebf0` / `#66b3e6` | Cool marine ledger; quiet cyan paper |
| Grey | `#f2f1ee` / `#1c1b19` / `#403d37` | `#161615` / `#e9e7e2` / `#cbc6bc` | Neutral graphite; ink-wash study |
| Red | `#f4f0e6` / `#1f1d19` / `#b23520` | `#171614` / `#ece6d9` / `#e86a4f` | Original bone paper + vermilion rubric |
| Purple | `#f3eff5` / `#261b2c` / `#7a3c96` | `#151118` / `#ece3ef` / `#c38cda` | Plum ink and violet rubric |

Additional derived tokens per palette live in `src/styles.css`: raised surface, secondary panel, muted ink, rules, row hover/focus/selected, control hover/active, semantic date/time/reminder marks, highlight and checkbox border. The four swatches in the sidebar footer and Settings show both light and dark accents split diagonally.

## Typography

- **Prose** (outline rows, page titles, outline title, modal headings, settings headings): `"Sitka Text", Charter, "Iowan Old Style", "Palatino Linotype", Georgia, serif`. Rows 16px / 1.55; page titles 30px / 1.2, weight 600, tracking -0.015em; outline title 19px.
- **UI chrome** (toolbar, labels, buttons, breadcrumbs, status): `"Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, sans-serif`, 10–13px. Toolbar labels are 10px uppercase, weight 600, tracking 0.06em.
- **Code** (math source, MCP snippets, kbd): `"Cascadia Mono", Consolas, "SFMono-Regular", Menlo, monospace`.

## Composition and signature

- **Sidebar**: paper-toned **index ledger** — 14px double-square emblem + `au-outline` serif wordmark, a full-width ink-filled `New outline` button (turns accent on hover), an `Index` header with zero-padded outline count, and numbered outline entries (`01`, `02`, …) in the prose face. The active entry is a selected paper band with a 1px accent-tinted ring and accent index number; delete appears on hover/focus/selection. A bottom footer holds the four palette swatches. At ≤760px the sidebar compacts to 164px, hides the footer label and keeps horizontal swatches.
- **Main shell**: quiet wrapping toolbar; continuous hairline rail at the left edge of the 920px writing column; thin framed footer status strip.
- **Signature move**: the ruled rail plus square focus brackets around the active row, with accent ink only where action/state lives. Sidebar index numbers, emblem, active outline band, palette swatches, row controls, checkbox squares and primary buttons all draw from the active palette accent.
- **Settings appearance**: the Appearance section offers Light/Dark mode buttons and four labeled palette options with split light/dark swatches; changes apply immediately and persist in `settings.json`.
- **Shape and elevation**: square corners (0–2px radius only on inputs/small controls); depth comes from paper tones and 1px rules rather than drop shadows; overlays are ink-bordered sheets on a dimmed ground.
- **Icons**: authored 16px SVG stroke set (`Icon.tsx`) for chevrons, grip, plus, close, sun/moon, help, search, history, settings and sync; no emoji or text glyph icons.
- **Checkboxes**: `[ ]` / `[x]` markers render as 16px square controls on idle rows, page titles and the focused editor alike; unchecked is a 1.5px ink outline, checked fills vermilion with a bone check; completed rows mute and strike their text. The focused editor shows only the task body next to the checkbox (typing a leading `[ ] ` converts live; Backspace on an empty task removes its box), so editing never reverts a checkbox to raw marker text.
- **Row controls and banking motion**: drag handles sit just off the left edge and bank into place on row hover/focus, controls get a subtle paper-well backing on hover, and collapse chevrons rotate 90° smoothly instead of swapping glyphs. Dragged rows lift and bank (translate + slight rotation + paper shadow) above their siblings; keyboard focus brackets still frame the full row, including controls.
- **States**: hover tints paper; focus brackets on rows; row focus/selection, drop lines, search active hit, disabled 0.45–0.5 opacity, inline errors in accent-strong; toasts are full-bordered paper slips with an accent square marker, not side bars.
- **Motion**: 120–180ms ease-out on color/border/transform feedback; drag banking uses a 180ms cubic-bezier settle; no page-load choreography; `prefers-reduced-motion` reduces transitions to near-zero.
- **Responsive**: at 760px the sidebar narrows to 164px with compact numbering and palette swatches, toolbar wraps, Settings navigation becomes horizontal, and the writing column keeps its rail; verified at 480px width with no horizontal overflow.

## Files

- `src/styles.css` — tokens and all component styles.
- `src/ui/Icon.tsx`, `src/ui/TaskCheckbox.tsx` — authored icons and checkbox control.
- `src/ui/OutlineView.tsx`, `src/ui/NodePageHeader.tsx`, `src/ui/Sidebar.tsx`, `src/ui/Settings.tsx`, `src/App.tsx` — shell and surfaces.
- `PRODUCT.md` — product truth; `docs/plan.md` — architecture, milestones and release record.
