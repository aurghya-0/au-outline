---
name: au-outline
description: A fast, local-first outline editor with a quiet ruled-page study desk.
colors:
  primary: "#b23520"
  primary-strong: "#8e2818"
  primary-contrast: "#fbf8f0"
  paper: "#f4f0e6"
  paper-raised: "#fbf8f0"
  paper-muted: "#ece6d9"
  ink: "#1f1d19"
  ink-muted: "#665e51"
  rule: "#d6cdbb"
  rule-strong: "#b3a894"
  dark-primary: "#e86a4f"
  dark-paper: "#171614"
  dark-ink: "#ece6d9"
typography:
  page-title:
    fontFamily: '"Sitka Text", Charter, "Iowan Old Style", "Palatino Linotype", Georgia, serif'
    fontSize: "30px"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "-0.015em"
  prose:
    fontFamily: '"Sitka Text", Charter, "Iowan Old Style", "Palatino Linotype", Georgia, serif'
    fontSize: "16px"
    fontWeight: 400
    lineHeight: 1.55
  ui:
    fontFamily: '"Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, sans-serif'
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.45
  label:
    fontFamily: '"Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, sans-serif'
    fontSize: "10px"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "0.06em"
  mono:
    fontFamily: '"Cascadia Mono", Consolas, "SFMono-Regular", Menlo, monospace'
    fontSize: "11px"
    fontWeight: 400
    lineHeight: 1.45
rounded:
  none: "0px"
  sm: "2px"
  dot: "50%"
components:
  new-outline:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    rounded: "{rounded.sm}"
    padding: "9px 10px"
  new-outline-hover:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.primary-contrast}"
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.primary-contrast}"
    rounded: "{rounded.sm}"
    padding: "7px 12px"
  button-secondary:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    rounded: "{rounded.sm}"
    padding: "7px 12px"
  task-checkbox:
    backgroundColor: "transparent"
    textColor: "{colors.primary-contrast}"
    rounded: "{rounded.sm}"
    size: "16px"
  outline-item:
    backgroundColor: "{colors.paper-muted}"
    textColor: "{colors.ink}"
    rounded: "{rounded.sm}"
    padding: "8px 4px 8px 0"
  palette-swatch:
    rounded: "{rounded.sm}"
    size: "14px"
  field-input:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.sm}"
    padding: "7px 8px"
  modal:
    backgroundColor: "{colors.paper-raised}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
    padding: "22px 24px"
  toast:
    backgroundColor: "{colors.paper-raised}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
    padding: "9px 10px"
---
# Design System: au-outline

<!-- impeccable:design-schema 1 -->

## Mode
## Overview

Operate — a desktop writing tool; familiarity, legibility and speed outrank ornament.
**Creative North Star: "The Reference-Setting Ruled Page"**

## Direction
A quiet desk under a lamp: paper, ink and one accent for action, checkboxes and focus brackets. Outlines are typeset pages with a 920px hairline rail, 1px accent focus brackets, tracked sans chrome and serif writing; light/dark × blue/grey/red/purple are conditions of the same desk (red default).

**Reference-setting ruled page.** A quiet study desk under a lamp: paper, ink, and one rubric accent reserved for the active mark, checkboxes and focus brackets. The outline is treated like a typeset reference page rather than a generic list: a continuous hairline margin rail runs down the writing column, row focus is a pair of 1px accent brackets, and chrome is set in small, tracked sans capitals while the writing itself is a serif text face. Light and dark are two lighting conditions of the same desk, not a generic light/dark inversion; four tonal families (blue, grey, red, purple) tint that desk.
## Palettes
- Paper ground, ink type, one accent for state/action.
- 1px rules and square brackets; no cards or ambient shadows.
- Serif writing vs tracked UI sans; mono for code, math, counts and keys.
- Four palettes × light/dark ≥4.5:1 (min 5.10:1).

Four coordinated color families, each rendered in light and dark modes (`data-palette` + `data-theme`). Red is the default and the original bone/ink/vermilion desk. All body, muted, token and accent-on-accent pairs measure at least 4.5:1 (minimum 5.10:1 across the eight palettes).
## Colors

| Palette | Light: ground / ink / accent | Dark: ground / ink / accent | Character |
|---|---|---|---|
| Blue | `#edf2f5` / `#18232b` / `#1d5f88` | `#11181e` / `#e2ebf0` / `#66b3e6` | Cool marine ledger; quiet cyan paper |
| Grey | `#f2f1ee` / `#1c1b19` / `#403d37` | `#161615` / `#e9e7e2` / `#cbc6bc` | Neutral graphite; ink-wash study |
| Red | `#f4f0e6` / `#1f1d19` / `#b23520` | `#171614` / `#ece6d9` / `#e86a4f` | Original bone paper + vermilion rubric |
| Purple | `#f3eff5` / `#261b2c` / `#7a3c96` | `#151118` / `#ece3ef` / `#c38cda` | Plum ink and violet rubric |
**Primary:** Rubric Vermilion #b23520 (#8e2818 strong), Lamp Vermilion #e86a4f (#ff8b70 strong), Bone Highlight #fbf8f0; accents Blue #1d5f88/#66b3e6, Grey #403d37/#cbc6bc, Purple #7a3c96/#c38cda (light/dark). **Neutral:** #f4f0e6 paper, #fbf8f0 raised, #ece6d9 muted, #1f1d19 ink, #665e51 muted ink, #d6cdbb/#b3a894 rules; dark #171614/#1f1d1a/#ece6d9/#a79e8e/#35312b/#554f44. Tokens in `src/styles.css` switch via `data-palette` + `data-theme`.

Additional derived tokens per palette live in `src/styles.css`: raised surface, secondary panel, muted ink, rules, row hover/focus/selected, control hover/active, semantic date/time/reminder marks, highlight and checkbox border. The four swatches in the sidebar footer and Settings show both light and dark accents split diagonally.
**The Rubric Accent Rule.** Accent marks action, selection and state only (checkboxes, focus brackets, active index, primary buttons, active palette/Settings markers, reminders); body copy, reading surfaces and large backgrounds stay paper and ink.

## Typography

- **Prose** (outline rows, page titles, outline title, modal headings, settings headings): `"Sitka Text", Charter, "Iowan Old Style", "Palatino Linotype", Georgia, serif`. Rows 16px / 1.55; page titles 30px / 1.2, weight 600, tracking -0.015em; outline title 19px.
- **UI chrome** (toolbar, labels, buttons, breadcrumbs, status): `"Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, sans-serif`, 10–13px. Toolbar labels are 10px uppercase, weight 600, tracking 0.06em.
- **Code** (math source, MCP snippets, kbd): `"Cascadia Mono", Consolas, "SFMono-Regular", Menlo, monospace`.
Prose `"Sitka Text", Charter, "Iowan Old Style", Georgia, serif`; UI `"Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif`; Mono `"Cascadia Mono", Consolas, monospace`. Page title 30px/600/1.2/-0.015em; outline title 19px/600; rows 16px/1.55; headings 23–25px; UI 12–13px; labels 10px/600 uppercase 0.06–0.08em; mono 11px.

## Composition and signature
**The Prose-and-Chrome Rule.** Writing uses serif prose; commands, labels and metadata use small tracked uppercase UI sans; mono is only for code, math, counts and keys. Never set long writing in UI sans or toolbar commands in serif.

- **Sidebar**: paper-toned **index ledger** — 14px double-square emblem at the top (no program name), a full-width ink-filled `New outline` button (turns accent on hover), an `Index` header with zero-padded outline count, and numbered outline entries (`01`, `02`, …) in the prose face. The active entry is a selected paper band with a 1px accent-tinted ring and accent index number; delete appears on hover/focus/selection. A bottom footer holds the four palette swatches. At ≤760px the sidebar compacts to 164px, hides the footer label and keeps horizontal swatches.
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
## Layout

## Files
`252px` sidebar (emblem-only, New outline, Index + count, numbered list, palette footer) + main with full-width bottom status. Writing column max `920px`, `12px` left padding + 1px rail; Settings fixed full-screen (`220px` nav + `720px` panel); modals 460px (search 680px, history 780px). At 760px: sidebar 164px, topbar wraps, Settings nav horizontal, rows 15px, titles 24px; verified at 480px.

- `src/styles.css` — tokens and all component styles.
- `src/ui/Icon.tsx`, `src/ui/TaskCheckbox.tsx` — authored icons and checkbox control.
- `src/ui/OutlineView.tsx`, `src/ui/NodePageHeader.tsx`, `src/ui/Sidebar.tsx`, `src/ui/Settings.tsx`, `src/App.tsx` — shell and surfaces.
- `PRODUCT.md` — product truth; `docs/plan.md` — architecture, milestones and release record.
## Elevation & Depth

Flat: paper tones (`--bg`, `--surface`, `--surface-muted`) and 1px rules separate layers; overlays use `rgba(18, 16, 13, 0.52)` with a 1px ink border; only a dragged row lifts (`0 1px 0 var(--border), 0 8px 18px -14px color-mix(in srgb, var(--fg) 55%, transparent)` at `translateX(6px) rotate(-0.4deg)`).

**The Rule-Not-Shadow Rule.** Paper tones and 1px rules separate layers; shadows belong only to the lifted drag row and bare dimming backdrop. Never add ambient elevation or card shadows to panels, popovers or buttons.

## Shapes

`0px` on rows, sidebar items, modal sheets, history panes and Settings nav; `2px` on buttons, inputs, tags, checkboxes, palette buttons and token highlights; `50%` only on the 5px bullet dot. Emblem 14px square (1.5px accent border + inset fill); focused row uses 5px-wide open 1px accent brackets; `:focus-visible` 2px accent outline offset 2px; inputs use a bottom accent rule.

## Components

- **Sidebar/topbar:** `--surface-muted` ledger with 1px right rule, 14px emblem only, 10px uppercase ink `New outline` (`9px 10px`, 2px radius, hover accent, active press 1px), `Index` + mono count, 8.5px mono index + 14px prose title entries; selected `--row-selected` band + inset accent ring + accent index; four 24px palette buttons with 14px split swatches. Title 19px prose; buttons 28px high, 10px uppercase 600, hover `--surface` + `--border`, active `--row-selected`, disabled 0.5.
- **Rows/checkboxes:** 16px/1.55 prose, `3px 10px 3px 8px`; hover/focus/selected `--row-*`; focused rows get 1px accent brackets; 14×24 drag handle banks in (translateX -3→0, opacity 0→.72, accent while dragging); collapse chevron rotates 90°; 5px bullet dot; tools get 2px `--control-hover` well and active scale .92; drag lifts/tilts; drop lines 2px accent, drop-inside `--accent-wash`. Checkboxes 16px square, 2px radius, 1.5px `--check-border`; checked `--accent` + `--accent-contrast` check; completed rows mute + 1px strike; visible in idle rows, focused editors and titles (editor shows body only; leading `[ ] ` converts live; empty Backspace removes box); click or `Ctrl/Cmd+Shift+Enter`.
- **Page/controls/overlays:** breadcrumb 10px uppercase; page title 30px prose + visible checkbox; primary button accent fill / `--accent-contrast`, hover `--accent-strong`, `7px 12px`, 10px uppercase 600; secondary transparent + 1px `--border-strong`; disabled .45–.5; inputs 13px UI (`7px 8px`, 1px rule, 2px radius, accent focus border). Modal `--surface`, 1px `--border-strong`, 0px radius, `22px 24px`, h2 23px prose; Settings nav active `--row-selected`/600 + 5px accent square; toast 0px `--surface` slip (`9px 10px`) led by 6px accent square, never a side bar. Inline code .86em mono; links `--accent-strong`; tokens .82em UI 500; MathJax SVG + mono source; authored 16px SVG icons.

## Do's and Don'ts

### Do:
- **Do** use accent only for state/action/selection; keep reading surfaces paper/ink.
- **Do** keep rows/panels/modals square (`0px`), small controls `2px`, 1px rules.
- **Do** keep writing serif and chrome tracked uppercase UI sans; mono for code/math/counts/keys.
- **Do** keep checkboxes visible in idle rows, focused editors and titles with undo/persistence.
- **Do** keep sidebar emblem-only (no program name), authored SVG icons, ≥4.5:1 contrast, reduced-motion.
### Don't:
- **Don't** paint accent across large backgrounds/body copy.
- **Don't** add ambient shadows/rounded cards; only dragged rows lift and backdrop dims bare.
- **Don't** add a sidebar program name or restore the tri-state todo cycle; tasks are `[ ]`/`[x]`.
- **Don't** show raw checkbox markers in focused editors; show the box beside body-only editor.
- **Don't** use heavier focus rings/glow or serif toolbar/UI-sans prose.
