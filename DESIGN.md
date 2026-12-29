---
name: au-outline
description: A fast, local-first outline editor with a quiet ruled-page study desk.
colors:
  primary: "#e11d2e"
  primary-strong: "#b91c1c"
  primary-contrast: "#ffffff"
  paper: "#f6f6f7"
  paper-raised: "#ffffff"
  paper-muted: "#eeeef0"
  ink: "#111114"
  ink-muted: "#52525b"
  rule: "#d3d3d8"
  rule-strong: "#8f8f98"
  dark-primary: "#ff4d5a"
  dark-paper: "#0e0f12"
  dark-ink: "#f4f5f7"
  blue: "#1d5bff"
  blue-dark: "#1d5bff"
  grey: "#27272a"
  grey-dark: "#e4e4e7"
  purple: "#7c3aed"
  purple-dark: "#a855f7"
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

<!-- impeccable:design-map -->
Map: src/styles.css
Full: .impeccable/design-full.md (read a section when you need its detail)

## Overview

**Creative North Star: "The Reference-Setting Ruled Page"**

A quiet desk under a lamp: paper, ink and one accent for action, checkboxes and focus brackets. Outlines are typeset pages with a 920px hairline rail, 1px accent focus brackets, tracked sans chrome and serif writing; light/dark × blue/grey/red/purple are conditions of the same desk (red default).

- Paper ground, ink type, one accent for state/action.
- 1px rules and square brackets; no cards or ambient shadows.
- Serif writing by default vs tracked UI sans; user-selectable serif/sans/mono writing font in Settings → Appearance (`data-font`); mono for code, math, counts and keys.
- Four palettes × light/dark share one neutral paper/ink base with strong contrast (primary text ≥17:1, muted text ≥7.1:1, strong accent text ≥5.99:1, accent chip/button contrast ≥4.7:1); palettes differ only by vibrant accent family, not background tint.

## Colors

**Neutral base (all palettes, light):** #f6f6f7 paper, #ffffff raised, #eeeef0 muted, #111114 ink, #52525b muted ink, #d3d3d8/#8f8f98 rules; dark #0e0f12/#17181d/#121317/#f4f5f7/#a9acb6/#2d2f36/#4b4d57. No warm/tinted backgrounds in either mode. **Vibrant accents (light/dark):** Red #e11d2e / #ff4d5a (strong #b91c1c / #ff9ba8), Blue #1d5bff / #1d5bff (strong #1145d6 / #9db8ff), Grey #27272a / #e4e4e7, Purple #7c3aed / #a855f7 (strong #5b21b6 / #d0b3ff). Tokens in `src/styles.css` switch via `data-palette` + `data-theme`.

**The Rubric Accent Rule.** Accent marks action, selection and state only (checkboxes, focus brackets, active index, primary buttons, active palette/Settings markers, reminders); body copy, reading surfaces and large backgrounds stay paper and ink.

## Typography

Prose `"Sitka Text", Charter, "Iowan Old Style", Georgia, serif`; UI `"Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif`; Mono `"Cascadia Mono", Consolas, monospace`. Page title 30px/600/1.2/-0.015em; outline title 19px/600; rows 16px/1.55; headings 23–25px; UI 12–13px; labels 10px/600 uppercase 0.06–0.08em; mono 11px.

**The Prose-and-Chrome Rule.** Writing defaults to serif prose; Appearance → Writing font can switch the writing surface and outline titles to sans or monospace (`data-font` on `<html>`, persisted in settings) on desktop and web. Toolbar commands, labels and metadata stay tracked uppercase UI sans; mono remains for code, math, counts and keys.

## Layout

Public home/login gate: sticky full-width `--surface` header/rule with wordmark, dark-strong section nav (The page, Features, Sync, Self-host) and Account link; split ruled-paper hero columns inside a 1120px frame — left serif headline (clamp 42–68px, max 11ch) with lede and ruled fact rows with 6px accent square markers; right `--surface` auth sheet separated by a 1px left rule, covering Sign in / Create account tabs + form + server notes; single column under 760px. Below the hero: “The page itself.” screenshot plates (full-width desktop light, then dark desktop + mobile in a ruled pair; 1px `--border-strong` image borders, mono/uppercase captions with 6px accent squares, lazy-loaded PNGs from `public/screenshots/`), then feature/sync/self-host sections. No cards, ambient shadows or gradients.

Web app shell (`WebShell`, distinct from desktop): full-width `--surface` header with menu icon (below 900px), serif `au-outline` wordmark, title input, cloud-check sync indicator (`data-testid=sync-status`) and theme/account icon buttons; a second 1px-rule toolbar with search/history/export/import/sync/shortcuts; 240px outline sidebar on desktop, off-canvas slide-in drawer (86vw max 300px, backdrop) below 900px; `--bg` editor main. The bottom footer is removed on web in favor of the header sync indicator. Below 640px the header/title use 44px icon targets, the brand hides, the toolbar keeps Search + Sync + a More popover (History, Export, Import, Keyboard shortcuts), rows use 14px per-level indents with subtle guide lines, 32px tree controls, 15px idle text / 16px editable text, stacked TODO/NOW badges under the row text, and a sticky 44px touch editing bar (outdent, indent, progress/horizon, move up/down, add child, delete) sits above the keyboard (`interactive-widget=resizes-content` + `--app-height`). Web account centre (`Settings` with web sections) uses Account (username, password, sessions, desktop devices, sync/sign-out, delete-account danger) + Appearance/Encryption/Maintenance; same full-screen sheet and focus trap.

Outline views (shared desktop/web, switched by a 28px ruled tab strip under the toolbar: `Outline` | `Kanban` | `Tasks`): active tab is accent fill with contrast text; Kanban and Tasks use `--bg` panels with a serif h2, hint, and All/Open/Done filters on Tasks. Kanban shows only progress-assigned rows in TODO/DOING/DONE columns (unassigned and horizon-only rows are excluded); columns are flat `--surface-muted` ruled panels with a 2px top status rule (accent for DOING, ink for DONE), card count, and `--surface` cards with 1px rules and a 2px left edge (accent on hover); cards carry rich text, checkbox, status chips, parent crumb, and an Open action. Tasks lists only rows with progress or horizon status (`1px --border` rows) with checkbox/bullet, text, parent crumb, chips and Open; completed rows mute + strike. `view-open-button` is a 22px bordered uppercase control. On mobile the tab strip and segment controls meet 44px, Kanban columns become a horizontal 78vw snap/scroll row inside the panel (no page overflow), and task actions wrap under the text.

Public node share (`/share/<token>`): sticky `--surface` header with serif wordmark and a bordered `View only` badge; max-920px ruled sheet with muted uppercase outline name, a serif 30px root title (24px mobile) and 16px child rows with 5px bullets, 20px indents (14px mobile), static status chips and read-only checkboxes; no editing controls or account chrome; centered loading/error state for missing or revoked links; footer with a muted read-only note and an `Open au-outline` link. Node page headers add a compact outlined `Public link` action next to status chips (icon-only under 640px); the share dialog uses the same ruled modal/input/button styles with a read-only mono URL field, copy, and revoke actions.

People directory and mentions: People opens as a max-900px ruled modal (two-column directory list/editor on desktop, stacked under 640px) with a search field, Add person action, 44px mobile targets, validation/error text, inline delete confirmation, sync badge, privacy note and a Mention updates queue section with Retry/Dismiss actions. Mention profiles use a compact 460px ruled card listing only the present fields; absent profiles show only the saved display name. Mention chips are inline accent-underlined buttons with `@Name` text (muted static text in public pages or after unlink). The `@` picker is an accessible listbox anchored under the focused row/title with option name plus muted designation/relation metadata, keyboard/IME handling, active-option highlight and a Create “query” row; dimensions use `--surface`, `--border-strong` and `--row-hover` with the same square-corner rules.

`252px` sidebar (no masthead icon or wordmark, New outline, Index + count, numbered list, palette footer) + main with full-width bottom status. Writing column max `920px`, `12px` left padding + 1px rail; Settings fixed full-screen (`220px` nav + `720px` panel); modals 460px (search 680px, history 780px). At 760px: sidebar 164px, topbar wraps, Settings nav horizontal, rows 15px, titles 24px; verified at 480px.

## Elevation & Depth

Flat: paper tones (`--bg`, `--surface`, `--surface-muted`) and 1px rules separate layers; overlays use `rgba(18, 16, 13, 0.52)` with a 1px ink border; only a dragged row lifts (`0 1px 0 var(--border), 0 8px 18px -14px color-mix(in srgb, var(--fg) 55%, transparent)` at `translateX(6px) rotate(-0.4deg)`).

**The Rule-Not-Shadow Rule.** Paper tones and 1px rules separate layers; shadows belong only to the lifted drag row and bare dimming backdrop. Never add ambient elevation or card shadows to panels, popovers or buttons.

## Shapes

`0px` on rows, sidebar items, modal sheets, history panes and Settings nav; `2px` on buttons, inputs, tags, checkboxes, status chips, palette buttons and token highlights; `50%` only on the 5px bullet dot. Focused row uses 5px-wide open 1px accent brackets; `:focus-visible` 2px accent outline offset 2px; inputs use a bottom accent rule.

## Components

- **Home/login gate:** `au-outline` serif wordmark + compact section nav (`Features`, `Sync`, `Self-host`) + `Account` link in a `--surface` header with 1px bottom rule; hero keeps left intro on `--bg` (headline, lede, four ruled fact rows with 6px accent-square markers) and right auth sheet on `--surface` (Sign in / Create account tabs with 2px accent underline, accent submit button, muted notes). Below the hero, a max-1120px ruled landing (`Write first. Sync second.` three-column features; `Your desk, everywhere.` 2×2 online/offline/concurrent/encryption facts; `Self-host in one command.` split with mono command block and ruled capability list) ends in the `--surface-muted` footer. No cards, shadows or gradients; header nav collapses below 900px and sections stack to one column; token-driven in light/dark and verified at 390px.
- **Web shell/account centre:** web-only responsive chrome (header brand + toolbar + drawer sidebar) keeps desktop chrome untouched; account settings rows use 1px bottom rules, bordered mono device tokens, danger action outlined in accent, no cards/shadows; drawer backdrop dims bare `rgba(18,16,13,0.45)`; touch targets 34–36px on mobile.
- **Sidebar/topbar:** `--surface-muted` ledger with 1px right rule, no masthead icon or wordmark, 10px uppercase ink `New outline` (`9px 10px`, 2px radius, hover accent, active press 1px), `Index` + mono count, 8.5px mono index + 14px prose title entries; selected `--row-selected` band + inset accent ring + accent index; four 24px palette buttons with 14px split swatches. Title 19px prose; buttons 28px high, 10px uppercase 600, hover `--surface` + `--border`, active `--row-selected`, disabled 0.5.
- **Rows/checkboxes:** 16px/1.55 prose, `3px 10px 3px 8px`; hover/focus/selected `--row-*`; focused rows get 1px accent brackets; 14×24 drag handle banks in (translateX -3→0, opacity 0→.72, accent while dragging); collapse chevron rotates 90°; 5px bullet dot; tools get 2px `--control-hover` well and active scale .92; drag lifts/tilts; drop lines 2px accent, drop-inside `--accent-wash`. A 1px accent SVG hierarchy line stair-steps from the focused row bullet up through rendered ancestor bullets to the top-level ancestor. Checkboxes 16px square, 2px radius, 1.5px `--check-border`; checked `--accent` + `--accent-contrast` check; completed rows mute + 1px strike; visible in idle rows, focused editors and titles (editor shows body only; leading `[ ] ` converts live; empty Backspace removes box); click or `Ctrl/Cmd+Shift+Enter`.
- **Tags and status chips:** inline `#tag` tokens render as accent-wash 2px chips on idle rows and page titles; clicking filters search (`tag:<name>`), while focused rows keep raw text. Progress (`TODO`/`DOING`/`DONE`) and horizon (`NOW`/`LATER`) chips are 19px-high, 9px uppercase 600 with 2px radius at the row's right; unset chips are hidden until row hover/focus (dashed muted border), set values stay visible (TODO `--surface` outline, DOING `--accent-wash`/`--accent-strong`, DONE ink fill, NOW accent fill, LATER `--surface-muted`/`--muted`); click cycles and undo applies.
- **Page/controls/overlays:** breadcrumb 10px uppercase; page title 30px prose + visible checkbox; primary button accent fill / `--accent-contrast`, hover `--accent-strong`, `7px 12px`, 10px uppercase 600; secondary transparent + 1px `--border-strong`; disabled .45–.5; inputs 13px UI (`7px 8px`, 1px rule, 2px radius, accent focus border). Modal `--surface`, 1px `--border-strong`, 0px radius, `22px 24px`, h2 23px prose; Settings nav active `--row-selected`/600 + 5px accent square; toast 0px `--surface` slip (`9px 10px`) led by 6px accent square, never a side bar. Inline code .86em mono; links `--accent-strong`; tokens .82em UI 500; MathJax SVG + mono source; authored 16px SVG icons. Pressing Enter on a checkbox row continues with an unchecked `[ ]` sibling; focused task rows hide the marker in the textarea while keeping the rendered checkbox beside it.

## Admin dashboard (web only)

Admin is a Settings section available only to web `admin`/`superadmin` accounts: the same ruled-paper full-screen sheet and left nav (`Account`, `Admin`, `Appearance`, `Encryption`, `Maintenance`), with a wider 1080px panel. The top is a four-cell hairline ledger (users, logical storage + disk blobs, outlines, sessions) — mono values, tracked labels, no cards or shadows — followed by a responsive hairline user table (user/role/disabled, storage vs. quota with update/snapshot split, outlines, activity, role select + save and disable/enable controls for superadmins). Read-only admins see role badges and a view-only note; normal users never see the section. Loading uses static ruled skeleton lines, errors are role=alert with Retry, and the table scrolls inside its wrapper on narrow screens without widening the page.

## Do's and Don'ts

### Do:
- **Do** use accent only for state/action/selection; keep reading surfaces paper/ink.
- **Do** keep rows/panels/modals square (`0px`), small controls `2px`, 1px rules.
- **Do** keep writing serif by default (user-selectable sans/mono writing font) and chrome tracked uppercase UI sans; mono for code/math/counts/keys.
- **Do** keep checkboxes visible in idle rows, focused editors and titles with undo/persistence.
- **Do** keep the sidebar free of masthead icons/wordmark, use authored SVG icons, keep ≥4.5:1 contrast, and honor reduced-motion.
### Don't:
- **Don't** paint accent across large backgrounds/body copy.
- **Don't** add ambient shadows/rounded cards; only dragged rows lift and backdrop dims bare.
- **Don't** add a sidebar masthead icon or program name, or restore the removed glyph-based tri-state control; tasks are `[ ]`/`[x]` and progress/horizon use text chips.
- **Don't** show raw checkbox markers in focused editors; show the box beside body-only editor.
- **Don't** use heavier focus rings/glow or serif toolbar/UI-sans prose.
