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
---
# Design System: au-outline

<!-- impeccable:design-map -->
Map: src/styles.css
Full: .impeccable/design-full.md (read a section when you need its detail)

## Overview

**Creative North Star: "The Reference-Setting Ruled Page"**

A quiet study desk under a lamp: paper, ink, one rubric accent. Outlines are typeset reference pages — a hairline rail down the 920px writing column, 1px accent focus brackets, small tracked sans chrome and a serif text face. Light/dark and blue/grey/red/purple are conditions of the same desk; red is default.

**Key Characteristics:**
- Paper ground, ink type, one palette accent only for state and action.
- 1px rules, square focus brackets, no cards or ambient shadows.
- Serif writing against tracked UI sans; mono for code, math, counts and keys.
- Four palettes × light/dark at ≥4.5:1 contrast (minimum 5.10:1).

## Colors

**Primary:** Rubric Vermilion #b23520 (#8e2818 strong), Lamp Vermilion #e86a4f (#ff8b70 strong), Bone Highlight #fbf8f0. Palette accents light/dark: Blue #1d5f88/#66b3e6, Grey #403d37/#cbc6bc, Purple #7a3c96/#c38cda.

**Neutral:** Lamp-lit Paper #f4f0e6, Raised Paper #fbf8f0, Shaded Paper #ece6d9, Iron-gall Ink #1f1d19, Muted Ink #665e51, Hairline Rule #d6cdbb, Strong Rule #b3a894; dark desk #171614 / #1f1d1a / #ece6d9 / #a79e8e / #35312b / #554f44. Tokens in `src/styles.css` switch via `data-palette` + `data-theme`.

**The Rubric Accent Rule.** Accent ink marks action, selection and state only — checkboxes, focus brackets, active index, primary buttons, active palette/Settings markers and reminders. Body copy, reading surfaces and large backgrounds stay paper and ink.

## Typography

Prose: `"Sitka Text", Charter, "Iowan Old Style", Georgia, serif`; UI: `"Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif`; Mono: `"Cascadia Mono", Consolas, "SFMono-Regular", monospace`.

- **Page title** prose 30px / 1.2 / 600 / -0.015em; outline title 19px / 1.3 / 600.
- **Prose** 16px / 1.55 rows; search 15px; modal/settings headings 23–25px. **UI** 12–13px / 1.45.
- **Label** 10px / 600 / 0.06–0.08em uppercase: commands, field labels, breadcrumbs, nav. **Mono** 11px: code, keys, counts, math source.

**The Prose-and-Chrome Rule.** Set writing and document titles in the serif prose face and interface commands, labels and metadata in small tracked uppercase UI sans. Never set long writing in UI sans or toolbar commands in serif; reserve mono for code, math, counts and keys.

## Layout

- **Shell:** `252px` sidebar + main with full-width bottom status. Sidebar: no masthead icon or wordmark, full-width `New outline`, `Index` + zero-padded count, numbered list, palette footer.
- **Writing column:** max-width `920px`, `12px` left padding + 1px rail; scroll padding `20px clamp(14px, 4vw, 48px) 72px`; topbar `13px clamp(14px, 3vw, 36px) 10px`; node-page header `18px clamp(14px, 4vw, 48px) 14px`.
- **Settings/modals:** Settings fixed full-screen, `220px` nav + `720px` content panel (`28px clamp(20px, 4vw, 56px) 48px` padding); modals 460px (search 680px, history 780px) on `24px` backdrop padding.
- **Responsive:** at 760px, sidebar `164px`, topbar wraps, Settings nav horizontal, rows 15px, page titles 24px; verified at 480px without horizontal overflow.

## Elevation & Depth

Flat: paper tones (`--bg`, `--surface`, `--surface-muted`) and 1px rules separate layers; overlays sit on `rgba(18, 16, 13, 0.52)` with a 1px ink border. The only lift is a dragged row: `0 1px 0 var(--border), 0 8px 18px -14px color-mix(in srgb, var(--fg) 55%, transparent)` at `translateX(6px) rotate(-0.4deg)`.

**The Rule-Not-Shadow Rule.** Use paper tones and 1px rules to separate layers; reserve shadows for the physically lifted drag row and the bare dimming backdrop. Never add ambient elevation or card shadows to panels, popovers or buttons.

## Shapes

`0px` on rows, sidebar items, modal sheets, history panes and Settings nav; `2px` on buttons, inputs, tags, checkboxes, palette buttons and token highlights; `50%` only on the 5px bullet dot. Emblem 14px square with 1.5px accent border and inset filled square. Focused row: 5px-wide open 1px accent brackets; `:focus-visible` 2px accent outline offset 2px; inputs use a bottom accent rule.

## Components

- **Sidebar index ledger** (`--surface-muted`, 1px right rule): no masthead icon or wordmark; `New outline` 10px uppercase ink fill, `9px 10px`, 2px radius, hover accent, active press 1px; `Index` 9px tracked uppercase + mono count; entries 8.5px mono index + 14px prose title; selected = `--row-selected` band + inset accent-tinted 1px ring + accent index; footer four 24px palette buttons with 14px split light/dark swatches.
- **Topbar & rows:** title 19px prose with bottom hover rule / accent focus rule; buttons 28px high, 10px uppercase 600, hover `--surface` + `--border`, active `--row-selected`, disabled 0.5. Rows 16px / 1.55 prose, `3px 10px 3px 8px`; hover/focus/selected `--row-*`; focused rows get 1px accent brackets; 14×24 drag handle banks from `translateX(-3px)` to `0` (opacity 0 → 0.72, accent while dragging); 18×24 collapse chevron rotates 90°; 5px bullet dot; controls get 2px `--control-hover` well and active scale 0.92; dragging lifts with shadow/tilt; drop-before/after 2px accent, drop-inside `--accent-wash` + accent border. A 1px accent SVG hierarchy line stair-steps from the focused row bullet up through rendered ancestor bullets to the top-level ancestor.
- **Tags and status chips:** inline `#tag` tokens render as clickable accent-wash 2px chips on idle rows and page titles (click filters search with `tag:<name>`); focused rows keep raw text. Progress (`TODO`/`DOING`/`DONE`) and horizon (`NOW`/`LATER`) chips are 19px high, 9px uppercase 600, 2px radius at row right; unset chips appear on hover/focus (dashed muted), set values stay visible; click cycles and undo applies.
- **Task checkboxes:** 16px square, 2px radius, 1.5px `--check-border`; checked fills `--accent` with `--accent-contrast` check, hover `--accent-strong`; completed rows mute with 1px `--border-strong` strike. Visible in idle rows, focused editors and page titles; focused editor shows body only (leading `[ ] ` converts live; Backspace on empty task removes box). Click or `Ctrl/Cmd+Shift+Enter`; range uses grouped undo.
- **Node page, buttons, fields:** breadcrumb 10px uppercase; page title 30px prose with editable textarea and visible checkbox; bottom rule. Primary buttons accent fill / `--accent-contrast`, hover `--accent-strong`, `7px 12px`, 10px uppercase 600; secondary transparent + 1px `--border-strong`, hover `--row-hover`; disabled 0.45–0.5. Labels 10px uppercase muted; inputs 13px UI on `--bg`, 1px rule, 2px radius, `7px 8px`, accent focus border; errors `--accent-strong`.
- **Modals, Settings, toasts, rich text:** modal `--surface`, 1px `--border-strong`, 0px radius, `22px 24px`, h2 23px prose, hint 11px muted. Settings nav active `--row-selected`/600 + 5px accent square; Appearance buttons active `--row-selected` + accent border. Toast 0px `--surface` slip (1px `--border-strong`, `9px 10px`) led by a 6px accent square, never a side bar. Inline code 0.86em mono on `--surface-muted`; links `--accent-strong`; mirrors dashed `--border-strong`; date/time/reminder tokens 0.82em UI 500; MathJax SVG + mono source; icons authored 16px SVG strokes.

## Do's and Don'ts

### Do:

- **Do** use the active palette accent only for state, action and selection marks; keep reading surfaces paper and ink.
- **Do** keep rows, panels and modals square (`0px`) and small controls at `2px` radius with 1px rules.
- **Do** set writing in serif prose and chrome in small tracked uppercase UI sans; reserve mono for code, math, counts and keys.
- **Do** keep checkboxes visible as 16px square controls in idle rows, focused editors and page titles, preserving undo and persistence.
- **Do** keep the sidebar free of masthead icons/wordmark, use authored SVG icons rather than emoji/glyphs, keep ≥4.5:1 contrast and reduced-motion.
- **Do** preserve the 4.5:1 contrast floor across all four palettes in light and dark modes, and honor `prefers-reduced-motion`.

### Don't:

- **Don't** paint accent color across large backgrounds or body copy; accent is a rubric mark, not a surface.
- **Don't** add ambient shadows or rounded cards; the only lift shadow is the dragged row and the bare modal backdrop.
- **Don't** add a sidebar masthead icon or program name, or restore the removed glyph-based tri-state control; tasks are `[ ]` / `[x]` and progress/horizon use text chips.
- **Don't** render raw checkbox markers while editing a focused row or page title; show the checkbox beside the body-only editor.
- **Don't** replace the 1px accent brackets / 2px focus-visible outline with heavier rings or glow effects.
- **Don't** use the serif face for toolbar buttons or the UI sans for long writing; keep the two registers distinct.
