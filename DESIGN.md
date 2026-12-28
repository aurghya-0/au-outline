# Design

<!-- impeccable:design-schema 1 -->

## Mode

Operate — a desktop writing tool; familiarity, legibility and speed outrank ornament.

## Direction

**Reference-setting ruled page.** A quiet study desk under a lamp: unbleached bone paper, iron-black ink, and a single rubric vermilion reserved for the active mark, checkboxes and focus brackets. The outline is treated like a typeset reference page rather than a generic list: a continuous hairline margin rail runs down the writing column, row focus is a pair of 1px vermilion brackets, and chrome is set in small, tracked sans capitals while the writing itself is a serif text face. Light and dark are two lighting conditions of the same desk, not a generic light/dark inversion.

## Tokens

| Role | Light | Dark |
|---|---|---|
| Ground (paper) | `#f4f0e6` | `#171614` |
| Raised surface | `#fbf8f0` | `#1f1d1a` |
| Secondary panel | `#ece6d9` | `#1b1916` |
| Ink (text) | `#1f1d19` | `#ece6d9` |
| Muted ink | `#665e51` | `#a79e8e` |
| Rule / border | `#d6cdbb` | `#35312b` |
| Vermilion accent | `#b23520` | `#e86a4f` |
| Accent strong | `#8e2818` | `#ff8b70` |
| On-accent | `#fbf8f0` | `#171614` |
| Row hover | `#ede7d9` | `#24211c` |
| Row focus / selected | `#f1e8d8` / `#e9dfcb` | `#282219` / `#30291f` |

Semantic marks: dates on `#e8e1d1` / `#2d2a23`, times on `#e2ddd1` / `#292823`, reminders on `#f1dcd4` / `#3b211b`. Markdown highlight uses `#efd18a`/`#6d5318`.

## Typography

- **Prose** (outline rows, page titles, outline title, modal headings, settings headings): `"Sitka Text", Charter, "Iowan Old Style", "Palatino Linotype", Georgia, serif`. Rows 16px / 1.55; page titles 30px / 1.2, weight 600, tracking -0.015em; outline title 19px.
- **UI chrome** (toolbar, labels, buttons, breadcrumbs, status): `"Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, sans-serif`, 10–13px. Toolbar labels are 10px uppercase, weight 600, tracking 0.06em.
- **Code** (math source, MCP snippets, kbd): `"Cascadia Mono", Consolas, "SFMono-Regular", Menlo, monospace`.

## Composition and signature

- **Shell**: 252px sidebar in the secondary paper tone with a brand rule and square detents for the active outline; main column with a quiet wrapping toolbar; continuous hairline rail at the left edge of the 920px writing column; thin framed footer status strip.
- **Signature move**: the ruled rail plus square focus brackets around the active row, with vermilion only where action/state lives. Row controls bank in on hover/focus and dragged rows tilt/lift; checkbox squares, active outline detent, and primary buttons carry the same rubric accent.
- **Shape and elevation**: square corners (0–2px radius only on inputs/small controls); depth comes from paper tones and 1px rules rather than drop shadows; overlays are ink-bordered sheets on a dimmed ground.
- **Icons**: authored 16px SVG stroke set (`Icon.tsx`) for chevrons, grip, plus, close, sun/moon, help, search, history, settings and sync; no emoji or text glyph icons.
- **Checkboxes**: `[ ]` / `[x]` markers render as 16px square controls on idle rows, page titles and the focused editor alike; unchecked is a 1.5px ink outline, checked fills vermilion with a bone check; completed rows mute and strike their text. The focused editor shows only the task body next to the checkbox (typing a leading `[ ] ` converts live; Backspace on an empty task removes its box), so editing never reverts a checkbox to raw marker text.
- **Row controls and banking motion**: drag handles sit just off the left edge and bank into place on row hover/focus, controls get a subtle paper-well backing on hover, and collapse chevrons rotate 90° smoothly instead of swapping glyphs. Dragged rows lift and bank (translate + slight rotation + paper shadow) above their siblings; keyboard focus brackets still frame the full row, including controls.
- **States**: hover tints paper; focus brackets on rows; row focus/selection, drop lines, search active hit, disabled 0.45–0.5 opacity, inline errors in accent-strong; toasts are full-bordered paper slips with a vermilion square marker, not side bars.
- **Motion**: 120–180ms ease-out on color/border/transform feedback; drag banking uses a 180ms cubic-bezier settle; no page-load choreography; `prefers-reduced-motion` reduces transitions to near-zero.
- **Responsive**: at 760px the sidebar narrows to 164px, toolbar wraps, Settings navigation becomes horizontal, and the writing column keeps its rail; verified at 480px width with no horizontal overflow.

## Files

- `src/styles.css` — tokens and all component styles.
- `src/ui/Icon.tsx`, `src/ui/TaskCheckbox.tsx` — authored icons and checkbox control.
- `src/ui/OutlineView.tsx`, `src/ui/NodePageHeader.tsx`, `src/ui/Sidebar.tsx`, `src/ui/Settings.tsx`, `src/App.tsx` — shell and surfaces.
- `PRODUCT.md` — product truth; `docs/plan.md` — architecture, milestones and release record.
