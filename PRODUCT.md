# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Tauri v2 + Rust shell, React 19 + TypeScript + Vite, Loro CRDT, optional Cloudflare R2 sync, stdio MCP sidecar.

## Users

Individuals who keep outlines for notes, plans, reading lists, and work logs. They write at a desk, often for long stretches, mostly from the keyboard, and need the app to stay out of the way while remaining fast on large outlines. Inferred from the repo's README, plan, and existing keyboard-first workflows; no user interviews are recorded.

## Product Purpose

A fast, private, local-first outline editor in the spirit of Workflowy and Dynalist. Nodes nest arbitrarily, edits save locally with undo/redo and history checkpoints, and outlines can optionally sync to Cloudflare R2 or be read and edited by local coding agents through an stdio MCP server.

## Positioning

An outline editor that keeps the linear keyboard editing model instant while adding optional end-to-end encrypted sync and a local, opt-in MCP write bridge. No account is required and no network listener is opened for MCP; data lives in the local app-data directory first.

## Operating Context

Desktop app on Windows ARM64 (currently verified), with Windows x64 and Linux builds produced in CI. Users keep multiple outlines in a numbered sidebar index with a palette footer, write nested bullets, use inline Markdown, semantic date/time/reminder highlighting, MathJax math, tags, mirrors, history checkpoints, full-text search, and a focused node-page view. Four palettes (blue, grey, red, purple), each with light and dark modes, are available from the sidebar footer and Settings Appearance. Coding agents use the MCP sidecar through an authenticated loopback bridge when the app is open, or standalone under a per-outline lock when closed.

## Capabilities and Constraints

- Virtualized outline rows; 100k-node load/search/collapse memory and latency budgets are tested gates.
- One focused `<textarea>` per outline, with raw Markdown while focused and rendered inline Markdown/MathJax on idle rows (task checkboxes remain rendered controls beside the focused editor).
- Markdown checkboxes (`[ ]` / `[x]` at the start of a row) are supported: click or press `Ctrl/Cmd+Shift+Enter` to toggle, with undo and persistence through the existing Loro document. Checkboxes stay visible and clickable while a row or page title is being edited; the editor shows only the task body, and typing a leading `[ ] ` converts a plain row live. The earlier tri-state todo status cycle (`todo` / `doing` / `done`) was removed at user request.
- Reminders, structured search, sync, MCP reads/writes, history, import/export, and the four light/dark palettes are existing product scope and must keep working.
- No real-time multiplayer, web/mobile clients, plugins, attachments, or arbitrary filesystem/terminal tools.

## Brand Commitments

The product name is `au-outline`. The repo ships a simple banner at `docs/assets/banner.svg`; there is no established logo system, typography, or color identity. The current visual language is a neutral Workflowy-like desktop utility. The product voice is direct, lowercase, separator-light, and practical.

## Evidence on Hand

- `README.md` — feature scope, shortcuts, setup, known limits.
- `docs/plan.md` — architecture, data model, budgets, milestones, risks.
- `docs/mcp.md` — MCP tools, bridge, storage and limits.
- `docs/assets/banner.svg` — existing banner asset.
- `src/` — incumbent implementation and tests; default app data includes real outline content.
- No marketing screenshots, customer quotes, testimonials, or external imagery exist in the repo.

## Product Principles

1. Keep editing instant and predictable; never trade typing latency for decoration.
2. Local data first; sync, agents, and network access are optional.
3. Keyboard and pointer are equals; every action has a visible, focusable control and a recoverable state.
4. Show only the state that helps the next action; quiet chrome, clear hierarchy.
5. Preserve data and explain failure; destructive actions are explicit and undo or restore remain available.

## Accessibility & Inclusion

Keyboard-first operation with visible focus rings and full keymap, semantic buttons/labels/dialog ARIA, focus trap/restore in modals and the Settings screen, live regions for search counts and errors, reduced-motion support where animation is used, and four palettes in light and dark modes with WCAG AA contrast (≥4.5:1) for body text and controls.
