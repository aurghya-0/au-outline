<div align="center">

<img src="docs/assets/banner.svg" alt="au-outline" width="640" height="160" />

### ✍️ A local-first desktop outline editor in the spirit of Workflowy &amp; Dynalist

**Fast · Offline · Private · Yours**

[![Tauri](https://img.shields.io/badge/Tauri-v2-24C8DB?style=for-the-badge&logo=tauri&logoColor=white)](https://v2.tauri.app/)
[![React](https://img.shields.io/badge/React-19-61DAFB?style=for-the-badge&logo=react&logoColor=black)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Rust](https://img.shields.io/badge/Rust-stable-000000?style=for-the-badge&logo=rust&logoColor=white)](https://www.rust-lang.org/)
[![Loro CRDT](https://img.shields.io/badge/Loro-CRDT-8B5CF6?style=for-the-badge)](https://loro.dev/)
[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers%20%2B%20R2-F38020?style=for-the-badge&logo=cloudflare&logoColor=white)](https://workers.cloudflare.com/)
![No telemetry](https://img.shields.io/badge/telemetry-none-4CAF50?style=for-the-badge)
[![No account required](https://img.shields.io/badge/account-optional-4CAF50?style=for-the-badge)](#-optional-sync)

[Overview](#-overview) · [Quick start](#-quick-start) · [Commands](#-commands) · [Shortcuts](#-editing-and-shortcuts) · [Sync](#-optional-sync) · [Testing](#-testing) · [Status](#-status-and-limits)

</div>

---

## ✨ Overview

> A local-first desktop outline editor built for speed, with optional personal sync to your own Cloudflare bucket.

| | Feature | Highlights |
|---|---|---|
| ⚡ | **Fast by construction** | Tauri v2 + Rust shell, React + TypeScript UI, Loro CRDT, virtualized rows, incremental row cache — 100k nodes load in ≤ 1.5 s |
| 🗂️ | **Multiple outlines** | Stored locally with crash-safe append logs and compacted snapshots |
| ☁️ | **Optional sync** | Cloudflare Worker + R2 bucket (single personal token, device shards + snapshots) — off by default |
| 🌳 | **Outline power tools** | Multi-row selection + bulk operations, drag-and-drop reorder, subtree copy/cut/paste, zoom, search, undo/redo, Markdown / OPML / JSON export |
| 🔎 | **Organization** | Cross-outline search (`Ctrl/Cmd+Shift+F`) with titles/breadcrumbs, inline `#tags` (`tag:` filter), node mirrors `((id|alias))`, backlinks/tag chips, local history checkpoints with preview/restore |
| 🎨 | **Simple rich text** | Inline Markdown (`**bold**`, `*italic*`, `~~strike~~`, `` `code` ``, safe `[text](url)` links) rendered on non-focused rows; the focused row stays raw text |
| ✅ | **Structured todo status** | `none → todo → doing → done`, stored in its own CRDT map |
| 🔖 | **Inline semantic highlighting** | Dates, times, statuses (`todo` / `doing` / `done`) and `!` reminders, click-to-edit date/time pills, recurring `daily` / `weekly` reminders (`xN` for finite), and structured search (`status:todo`, `has:reminder`, `due:today`) |
| 📥 | **Markdown / OPML import** | As a new outline or appended at root, plus Markdown / OPML / JSON export |
| 🔒 | **No account or server required** | Unless you enable sync. No telemetry. |

> 📚 See [`docs/plan.md`](docs/plan.md) for architecture, data model, performance budgets, measurements, milestones and known limits.

---

## 🚀 Quick start

**Requirements:** Rust (stable) with the [Tauri v2 platform prerequisites](https://v2.tauri.app/start/prerequisites/), Node.js + pnpm, and a WebView2 runtime on Windows.

```bash
pnpm install
pnpm tauri dev        # 🖥️ desktop app, development mode
pnpm tauri build      # 📦 release build + installers
pnpm tauri build --no-bundle   # 🧱 release executable only
```

🌐 **Browser-only development without Tauri** (uses a `localStorage` fallback instead of native files/keychain):

```bash
pnpm dev              # Vite on http://localhost:1420
```

---

## 🧰 Commands

| Command | What it does |
|---|---|
| `pnpm dev` | 🌐 Vite dev server; browser fallback for storage/keychain/sync fetch |
| `pnpm build` | 📦 `tsc --noEmit` + production frontend bundle |
| `pnpm typecheck` | 🔎 TypeScript check only |
| `pnpm test` | 🧪 Vitest unit/property tests |
| `pnpm e2e` | 🎭 Playwright E2E tests against the app and local sync test server |
| `pnpm bench` | 📊 100k-node narrow + 10k-wide fixtures and perf/memory gates |
| `pnpm bench:10k` | 📊 Fast 10k-node gate run (also run in CI) |
| `pnpm tauri dev` | 🖥️ Run the desktop app from source |
| `pnpm tauri build` | 📦 Build release app/installers |

🦀 **Rust checks:**

```bash
cd src-tauri
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
```

---

## ⌨️ Editing and shortcuts

| Key | Action |
|---|---|
| `Enter` | New sibling below; splits at caret when mid-text. On an empty indented row, outdents it. In the outline title, confirms and moves focus into the outline |
| `Shift+Enter` | Newline inside a row (native) |
| `Tab` / `Shift+Tab` | Indent under previous sibling / outdent |
| `Alt+Shift+↑/↓` (mac: `Cmd+Shift+↑/↓`) | Move row among siblings |
| `Ctrl/Cmd+Enter` | Collapse / expand row |
| `Ctrl/Cmd+Shift+Enter` | Cycle status: none → todo → doing → done |
| `Shift+↑/↓` or `Shift+click` | Select a contiguous range of rows for bulk operations |
| `Tab` / `Shift+Tab` over a range | Bulk indent / outdent selected rows |
| `Alt+Shift+↑/↓` over a range | Bulk move selected rows |
| Drag the `⠿` handle | Move a row or selected range before / after / inside another row |
| Click a date/time/reminder pill | Edit it in the date/time dialog |
| `Ctrl/Cmd+]` / `Ctrl/Cmd+[` | Zoom into row / zoom out |
| `Ctrl/Cmd+Shift+Backspace` | Delete row (clears text first when it has children); over a range deletes selected subtrees |
| `Backspace` at row start | Merge into previous expanded row, or clear first row |
| `↑` / `↓` | Move between rows with column memory; native inside multi-line rows |
| `Ctrl/Cmd+Home` / `End` | First / last row |
| `Ctrl/Cmd+Z`, `Ctrl+Y` / `Shift+Z` | Undo / redo |
| `Ctrl/Cmd+C / X / V` | Native with selected text; empty selection copies/cuts subtree; paste inserts subtree or multi-line tree |
| `Ctrl/Cmd+F` | Search the open outline (Enter jumps, Esc closes) |
| `Ctrl/Cmd+Shift+F` | Search across all outlines (Enter opens the selected hit) |
| `#tag` | Inline tag; search with `tag:name` (status words `#todo` / `#doing` / `#done` stay status tokens) |
| `((nodeId\|alias))` | Inline mirror link to another row in the open outline; click to jump, missing targets render as missing |
| Topbar **History** | View local checkpoints, preview and restore one (restore is a new undoable version) |
| `F1` | Shortcut help |

> 💡 Click a triangle to collapse/expand; click a bullet to zoom into that row. Inline markdown and semantic highlighting are presentational over plain text — the focused row always shows the source; no formatted-span CRDT is stored. Reminder chips fire an in-app toast while the app is open; markdown links open through the validated external opener.
>
> 📥 Import Markdown or OPML from the topbar **Import…** menu: choose *Markdown/OPML as new outline* or *Append to open outline*. Files are capped at 5 MB / 100k nodes / depth 200.

---

## 💾 Local data

App data lives in the OS app-data directory (Windows: `%APPDATA%\com.auoutline.app\`):

```text
index.json                     outline list, last opened id, hidden remote ids
outlines/{id}/snap.loro        compacted Loro snapshot
outlines/{id}/log.bin          append-only CRC-framed Loro update records
outlines/{id}/history.json     local history checkpoints (Loro frontiers; max 50, not synced)
outlines/{id}/sync.json        per-outline sync state (device id, seq, frontier, snapshot pointer)
settings.json                  sync server URL + device id (never the token)
startup.log                    startup stage timings
```

🔐 The sync token is stored in the OS keychain (service `au-outline`, account `sync-token`), never in files or logs. Local saves are debounced, flushed on blur/hide/close, and protected against torn appends by CRC framing. Closing the Tauri window waits for pending local saves.

---

## ☁️ Optional sync

The repo includes a Cloudflare Worker (`sync-worker/`) that fronts an R2 bucket with a bearer-token check and a single user prefix. It is **not deployed automatically**.

```bash
# 1. Create an R2 bucket and update bucket_name in sync-worker/wrangler.toml if needed.
# 2. Deploy the Worker and set its secret (run from the repo root):
wrangler deploy --config sync-worker/wrangler.toml
wrangler secret put AUTH_TOKEN --config sync-worker/wrangler.toml
# 3. In the app: Settings -> enter the Worker URL and the same token -> Save.
```

- 🌐 Use `https://...` for the Worker URL; `http://` is accepted only for `localhost` / `127.0.0.1` / `[::1]`.
- 🔑 Leave the token field blank to keep the saved keychain token; clear the URL to turn sync off.
- 🧪 Local test server for development and Playwright (no Cloudflare account needed):

```bash
node --import tsx scripts/sync-test-server.ts   # http://127.0.0.1:8787, token test-token
```

> 🔄 **Sync model:** each outline is a Loro document; local updates are appended as immutable per-device shards (`o/{outlineId}/dev/{deviceId}/{seq}.bin`), with periodic content-addressed snapshots (`snap/{sha256}.bin`). The client pulls remote snapshots/shards and imports them as CRDT merges, so unpushed local edits survive. Only the currently open outline auto-syncs; others pull when opened. Deleting a local synced outline hides it locally (`hiddenRemoteIds`) and leaves the remote copy and other devices untouched.

---

## 🗺️ Project layout

```text
src/                     React + TypeScript frontend
  model/                 outline model, diff, clipboard, semantic highlighting, locale dates, markdown/rich text, importers, reminders
  store/                 Loro-backed OutlineStore + OutlineState mirror
  search/                in-outline search + lazy cross-outline search index
  sync/                  sync engine, Worker HTTP transport, blob framing
  history.ts             local frontier checkpoints, preview and restore helpers
  ui/                    sidebar, virtualized outline view, editor, global search, history and settings modals, toasts
  persistence.ts         save/log/compaction session
  App.tsx                app shell, sync lifecycle, export, close flush
src-tauri/               Rust shell: file persistence, keychain, HTTP, Tauri plugins
sync-worker/             Cloudflare Worker API + local fake-R2 test helper
scripts/                 benchmark and local sync test server
tests/e2e/               Playwright end-to-end tests
docs/plan.md             architecture, budgets, milestones and known limits
```

---

## 🧪 Testing

| Suite | Coverage |
|---|---|
| 🧪 `pnpm test` | **168 Vitest tests** across model, row cache, CRDT convergence, persistence, history, cross-outline search, tags/refs, sync engine, Worker handler, highlighting, markdown/rich-text, importers, reminders and scheduler |
| 🎭 `pnpm e2e` | **46 Playwright tests** (run serially because sync tests share one local fake-R2 server): editing/keymap, multi-outline workflows, persistence/reload, search, cross-outline search, mirrors/backlinks/tags, history restore, IME composition, sync convergence/deletion, URL validation, narrow layout, semantic highlighting, inline markdown/rich text, structured status, bulk selection, drag-and-drop, Markdown/OPML import, token editor and reminder toast |
| 📊 `pnpm bench` | Gates on 100k-node outlines: load **≤ 1.5 s**, flatten **≤ 300 ms**, collapse **≤ 5 ms**, search **≤ 100 ms**, RSS **≤ 500 MB**; `pnpm bench:10k` runs the same gates in CI |
| 🦀 Rust tests | Framed logs, path validation, URL/method validation, keychain roundtrip and settings/sync state |

---

## 🏁 Status and limits

v1 milestones **M0–M4**, the post-M4 hardening pass, **M5** inline highlighting, **M6** editing/content and **M7** organization/search/data maintenance are complete. Three planned milestones remain (details in [`docs/plan.md`](docs/plan.md)):

- 🚀 **M8 Sync, security & release** — Cloudflare deployment, multi-user OAuth, E2E encryption, remote outline lifecycle, background sync, platform validation and installers.
- 🔌 **M9 Local MCP server (read-only)** — standalone stdio MCP sidecar for all local outlines (tools/resources) and setup snippets for OpenAI Codex, Claude Code, Antigravity, Pi and Oh My Pi.
- ✍️ **M10 MCP writes, live bridge & distribution** — opt-in safe write tools, single-writer lock + authenticated app bridge, recoverable edits, packaged sidecar and per-client config generation.

> ⚠️ **Known limits:** sync is single-user with one personal token and only auto-pushes the open outline; remote outline deletion is not propagated; rich text is inline Markdown rendering with a raw focused textarea (no WYSIWYG block editor); reminder toasts fire only while the app is open and Web Notifications require existing permission (missed reminders are not replayed yet); relative date/recurrence words are English while month/weekday names follow `Intl` locale; mirrors/backlinks resolve within the open outline only; history checkpoints are local and capped at 50; remote/tombstone cleanup is manual in Settings; Linux/macOS native behavior is compile-tested only; the MCP server is planned for M9–M10 and is not built yet; see [`docs/plan.md`](docs/plan.md) for the full risk list.

<div align="center">

---

**🗂️ au-outline** — think in trees, own your data.

<sub>Made with 🦀 Rust + ⚛️ React + 🧩 Loro</sub>

</div>
