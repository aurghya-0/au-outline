# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Tauri v2 + Rust shell + web SPA, React 19 + TypeScript + Vite, Loro CRDT, optional first-party self-hosted Go sync server (Go + Postgres + filesystem blobs, Docker Compose), online MCP server hosted by the sync server, with app-hosted tool execution over WebSocket.

## Users

Individuals who keep outlines for notes, plans, reading lists, and work logs. They write at a desk, often for long stretches, mostly from the keyboard, and need the app to stay out of the way while remaining fast on large outlines. Inferred from the repo's README, plan, and existing keyboard-first workflows; no user interviews are recorded.

## Product Purpose

A fast, private, local-first outline editor in the spirit of Workflowy and Dynalist. Nodes nest arbitrarily, edits save locally with undo/redo and history checkpoints, outlines can optionally sync through a self-hosted server, and coding agents can read and edit synced outlines through an online MCP server relayed to the running app.

## Positioning

An outline editor that keeps the linear keyboard editing model instant while adding optional end-to-end encrypted sync and an opt-in online MCP server relayed through the self-hosted sync server. The desktop app requires no account and stays local-only until you sign in; the web app is a login-gated desk served from your own server. MCP clients authenticate to the sync server with scoped MCP tokens; outline data and E2E keys stay in the app.

## Operating Context

Desktop app on Windows ARM64 (currently verified), with Windows x64 and Linux builds produced in CI. Users keep multiple outlines in a compact numbered sidebar index with a palette footer (no masthead icon or program name), write nested bullets, use inline Markdown, semantic date/time/reminder highlighting, MathJax math, inline clickable `#tags`, optional clickable progress/horizon status chips, mirrors, history checkpoints, full-text search, and a focused node-page view with a hierarchy banking line up to the root ancestor. Four palettes (blue, grey, red, purple), each with light and dark modes, are available from the sidebar footer and Settings Appearance. Coding agents use the online MCP endpoint on the sync server while an app (desktop, Android or web) is connected and serving outlines.

## Capabilities and Constraints

- Virtualized outline rows; 100k-node load/search/collapse memory and latency budgets are tested gates.
- One focused `<textarea>` per outline, with raw Markdown while focused and rendered inline Markdown/MathJax on idle rows (task checkboxes remain rendered controls beside the focused editor).
- Markdown checkboxes (`[ ]` / `[x]` at the start of a row) are supported: click or press `Ctrl/Cmd+Shift+Enter` to toggle, with undo and persistence through the existing Loro document. Checkboxes stay visible and clickable while a row or page title is being edited; the editor shows only the task body, and typing a leading `[ ] ` converts a plain row live.
- Progress (`TODO`, `DOING`, `DONE`) and horizon (`NOW`, `LATER`) are optional structured CRDT status maps. Rows and page titles show compact clickable chips that cycle on click (unset → next → … → unset), stay visible when set, and support undo. Every outline can switch between Outline, Kanban and Tasks views: Kanban shows only rows with progress assigned (TODO, DOING or DONE), grouped into those columns with drag-between-columns and chip cycling; Tasks lists rows with progress or horizon assigned (TODO, DOING, DONE, NOW or LATER; rows with neither status are excluded) with All/Open/Done filters, checkbox toggling, status chips and an Open-in-outline action.
- Inline `#tags` render as clickable chips on idle rows and page titles; clicking filters search with `tag:<name>`. Tagged rows also list tag chips in the focused links bar, and search/MCP read tags.
- Appearance settings let users choose a serif, sans or monospace writing font across desktop and web; the public home page includes real product screenshot plates.
- A thin accent hierarchy banking line connects the focused row upward through its ancestors to its top-level parent, making nested relationships legible while editing.
- The earlier glyph-based tri-state todo status control was removed at user request and is not coming back; the new progress/horizon cycles are text chips, not status glyphs.
- Reminders, structured search, sync, MCP reads/writes, history, import/export, and the four light/dark palettes are existing product scope and must keep working.
- The web client is reachable through a public landing home page (features, sync behavior, self-host deploy details, and a Sign in / Create account sheet); without a valid session the web app, local browser storage and sync are not accessible. The web surface uses its own responsive shell (mobile outline drawer, compact header/toolbar with overflow actions, touch editing bar above the keyboard, stacked status badges and narrow indents) and account centre (username, password, sessions, desktop devices, delete account); the desktop UI is unchanged. The desktop app starts local-only without login and connects from Settings → Sync.
- Server roles are `user`, `admin` and `superadmin`. On the web, admins see a read-only Admin section with server/user storage and usage insights; superadmins can also change roles and disable/enable accounts. First superadmin is promoted with the server CLI; normal users do not see the Admin section.
- Sharing and real-time multiplayer are supported for existing accounts: owners share outlines as editor or viewer, every sync endpoint enforces membership roles, viewers are read-only, and live WebSocket presence shows remote cursors/selections and row badges with `/wait` fallback. Owners can also create a public read-only URL for a specific node from its node page; the `/share/<token>` page renders only that node’s subtree without requiring an account, and its snapshot refreshes while the owner’s outline is open. End-to-end encrypted outlines cannot be shared or linked publicly yet; invite acceptance, comments, per-outline keys, plugins, attachments and arbitrary filesystem/terminal tools remain out of scope.
- A private, account-wide people directory stores name, email, phone, designation, relation and free-form notes in a separate owner-only Loro document that syncs between the user's devices and is never exposed through outline sharing, outline listings, public links or MCP outline tools. It opens from the WebShell More menu (desktop web also has a toolbar action) and from a compact desktop header More menu; the sidebar is unchanged. Typing `@` in an editable row or node title opens an accessible search/create picker and inserts an opaque-id mention with an escaped display-name fallback (`@[Name](au-person:p_…)`). Clicking a mention opens the local profile when present; otherwise it shows only the saved display name. Renames and deletions maintain a durable retryable queue keyed by person and outline that updates writable outlines with minimal CRDT splices; read-only, offline/unavailable or deleted outlines retain their fallback and surface blocked/pending status with retry/dismiss actions. Contact fields never appear in outline text, mention URLs, clipboard payloads, logs, MCP outline responses or shared outline documents. Plain exports reduce mentions to readable `@Name` text and normal text search finds displayed names. Local web storage and desktop files are not encrypted at rest; when E2E encryption is off, server operators can read people profile details from the people-document blobs. Enable E2E encryption to encrypt the people document with the same transport wrapper. Local-to-account onboarding moves an offline local-only directory into the first account; other accounts are isolated. Per-outline key envelopes remain deferred.

## Brand Commitments

The product name is `au-outline`. The repo ships a simple banner at `docs/assets/banner.svg`; there is no established logo system. The visual language is the ruled-page study desk (`DESIGN.md`): paper/ink tones, one rubric accent and four light/dark palettes, serif prose and tracked UI chrome, with no sidebar masthead icon or wordmark. The product voice is direct, lowercase, separator-light, and practical.

## Evidence on Hand

- `README.md` — feature scope, shortcuts, setup, known limits.
- `docs/plan.md` — architecture, data model, budgets, milestones, risks.
- `docs/mcp.md` — online MCP protocol, tools, tokens and limits.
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
