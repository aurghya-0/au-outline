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
| 🌳 | **Outline power tools** | Multi-row selection + bulk operations, drag-and-drop reorder, subtree copy/cut/paste, node pages, search, undo/redo, Markdown / OPML / JSON export |
| 📄 | **Node pages** | Open any node as its own page (bullet click or `Ctrl/Cmd+]`) with breadcrumb navigation, editable page title, deep-link hash URL, reload and back/forward support |
| 🪜 | **Hierarchy banking line** | Focusing a nested row draws a thin accent line from that row up through its ancestors to the top-level parent; updates on focus, scroll and resize |
| 🔎 | **Organization** | Cross-outline search (`Ctrl/Cmd+Shift+F`) with titles/breadcrumbs, inline clickable `#tags` (`tag:` filter), node mirrors `((id|alias))`, backlinks/tag chips, local history checkpoints with preview/restore |
| 🏷️ | **Status cycles** | Rows and page titles expose clickable `TODO → DOING → DONE` and `NOW → LATER` chips (shown on hover/focus when unset, always when set); click cycles, undo supports them, stored in CRDT maps for a future kanban view |
| 🎨 | **Simple rich text** | Inline Markdown (`**bold**`, `*italic*`, `~~strike~~`, `` `code` ``, safe `[text](url)` links) rendered on non-focused rows; the focused row stays raw text |
| 🧮 | **MathJax math** | Inline `$...$` / `\(...\)` and display `$$...$$` / `\[...\]` TeX rendered to SVG on non-focused rows and page titles; MathJax loads lazily only when math appears |
| ☑️ | **Markdown checkboxes** | Start a row with `[ ]` / `[x]` (or press `Ctrl/Cmd+Shift+Enter`) to make a checkbox task; click the square or use the shortcut to complete it; checked rows are struck through and round-trip Markdown import/export |
| 🔖 | **Inline semantic highlighting** | Dates, times and `!` reminders, click-to-edit date/time pills, recurring `daily` / `weekly` reminders (`xN` for finite), and structured search (`tag:`, `has:reminder`, `due:today`) |
| 📥 | **Markdown / OPML import** | As a new outline or appended at root, plus Markdown / OPML / JSON export |
| 🔌 | **Agent MCP server** | Local stdio MCP server (`au-outline-mcp`) for Codex, Claude Code, Antigravity, Pi and Oh My Pi: read tools/resources; opt-in writes via authenticated app bridge or locked standalone mode, checkpoints/trash/idempotency/audit; shipped with installers |
| 🌗 | **Four light/dark palettes** | Blue, grey, red and purple palettes, each in light and dark mode; switch palettes from the sidebar footer or Settings → Appearance, toggle light/dark from the topbar, persisted in `settings.json`; the sidebar is a compact index ledger with no masthead icon |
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
| `pnpm mcp` | 🔌 Run the MCP stdio server against local app data (writes opt-in via Settings, `--read-only` forces off) |
| `pnpm mcp:build` | 📦 Build self-contained `dist-mcp/au-outline-mcp(.exe)` (esbuild + Bun compile; `-- --target=<rust-triple>` for Windows x64/ARM64 or Linux x64) |
| `pnpm mcp:bench` | 📊 100k-node MCP latency gates (initialize, list, pages, warm search) |
| `pnpm tauri dev` | 🖥️ Run the desktop app from source |
| `pnpm tauri build` | 📦 Build release app/installers |

🦀 **Rust checks:**

```bash
cd src-tauri
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
```

## 🏗️ CI and releases

- `.github/workflows/ci.yml` runs typecheck, Vitest, the 10k benchmark gate, frontend build, Playwright E2E and Rust fmt/clippy/tests on pushes and pull requests.
- `.github/workflows/release.yml` runs on `v*` tags (or manual dispatch with a matching tag): verifies the tag against `package.json`, `tauri.conf.json`, `Cargo.toml` and `src/mcp/version.ts`, builds the Bun sidecar and installers for **Windows x64** (MSI/NSIS), **Windows ARM64** (MSI/NSIS) and **Linux x64** (`deb`/AppImage), then publishes a GitHub Release with `SHA256SUMS.txt`. Installers are currently unsigned, and Windows installers stop the MCP sidecar process before replacing or removing files so updates/uninstalls are not blocked by a running `au-outline-mcp.exe`.
- Releases: [`v0.1.0`](https://github.com/aurghya-0/au-outline/releases/tag/v0.1.0) (M10 MCP writes/live bridge foundation), [`v0.1.1`](https://github.com/aurghya-0/au-outline/releases/tag/v0.1.1) (light/dark theme switch + CI stabilization), [`v0.1.2`](https://github.com/aurghya-0/au-outline/releases/tag/v0.1.2) (node pages/deep links, MathJax inline/display math, full-screen sectioned Settings, and Windows installer sidecar shutdown hooks), and [`v0.1.3`](https://github.com/aurghya-0/au-outline/releases/tag/v0.1.3) (Markdown checkboxes visible while editing, ruled-page redesign with four light/dark palettes and a sidebar index without masthead icon, clickable inline `#tags`, progress/horizon status cycles and the focused-node hierarchy banking line). Each release ships unsigned Windows x64/ARM64 MSI/NSIS, Linux x64 deb/AppImage and `SHA256SUMS.txt`.

---

## ⌨️ Editing and shortcuts

| Key | Action |
|---|---|
| `Enter` | New sibling below; splits at caret when mid-text. On an empty indented row, outdents it. In the outline title, confirms and moves focus into the outline |
| `Shift+Enter` | Newline inside a row (native) |
| `Tab` / `Shift+Tab` | Indent under previous sibling / outdent |
| `Alt+Shift+↑/↓` (mac: `Cmd+Shift+↑/↓`) | Move row among siblings |
| `Ctrl/Cmd+Enter` | Collapse / expand row |
| `Ctrl/Cmd+Shift+Enter` | Toggle checkbox on the row/selected range (creates `[ ]` if absent) |
| `Shift+↑/↓` or `Shift+click` | Select a contiguous range of rows for bulk operations |
| `Tab` / `Shift+Tab` over a range | Bulk indent / outdent selected rows |
| `Alt+Shift+↑/↓` over a range | Bulk move selected rows |
| Drag the grip handle | Move a row or selected range before / after / inside another row |
| Click a date/time/reminder pill | Edit it in the date/time dialog |
| `Ctrl/Cmd+]` / `Ctrl/Cmd+[` | Open the focused row as its own page / go up one page |
| `$...$` / `\(...\)` | Inline TeX math (rendered with MathJax on blur) |
| `$$...$$` / `\[...\]` | Display TeX math (rendered with MathJax on blur) |
| `Ctrl/Cmd+Shift+Backspace` | Delete row (clears text first when it has children); over a range deletes selected subtrees |
| `Backspace` at row start | Merge into previous expanded row, or clear first row |
| `↑` / `↓` | Move between rows with column memory; native inside multi-line rows |
| `Ctrl/Cmd+Home` / `End` | First / last row |
| `Ctrl/Cmd+Z`, `Ctrl+Y` / `Shift+Z` | Undo / redo |
| `Ctrl/Cmd+C / X / V` | Native with selected text; empty selection copies/cuts subtree; paste inserts subtree or multi-line tree |
| `Ctrl/Cmd+F` | Search the open outline (Enter jumps, Esc closes) |
| `Ctrl/Cmd+Shift+F` | Search across all outlines (Enter opens the selected hit) |
| `#tag` | Inline tag; search with `tag:name` |
| `((nodeId\|alias))` | Inline mirror link to another row in the open outline; click to jump, missing targets render as missing |
| Topbar **History** | View local checkpoints, preview and restore one (restore is a new undoable version) |
| `F1` | Shortcut help |

> 💡 Click a triangle to collapse/expand; click a bullet to open that node as its own page. Inline markdown, math, checkboxes, `#tag` chips and semantic highlighting are presentational over plain text — the focused row shows raw Markdown for prose while checkboxes stay visible beside the editable task body; no formatted-span CRDT is stored. Write `[ ] task` / `[x] done` at the start of a row (it converts live), press `Ctrl/Cmd+Shift+Enter`, or click the checkbox to toggle. Hover/focus a row to cycle its `TODO`/`DOING`/`DONE` and `NOW`/`LATER` status chips; the focused row draws a hierarchy banking line up to its root ancestor. Reminder chips fire an in-app toast while the app is open; markdown links open through the validated external opener.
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
settings.json                  sync server URL + device id + optional encryption metadata (never the token or master key)
startup.log                    startup stage timings
```

🔐 The sync token is stored in the OS keychain (service `au-outline`, account `sync-token`), never in files or logs. When end-to-end encryption is enabled, the unwrapped master key lives in the keychain (`sync-e2e-key`); `settings.json` stores only the Argon2id salt and wrapped key. Local saves are debounced, flushed on blur/hide/close, and protected against torn appends by CRC framing. Closing the Tauri window waits for pending local saves.

---

## ☁️ Optional sync

The repo includes a Cloudflare Worker (`sync-worker/`) that fronts an R2 bucket with Bearer-token auth and per-user prefixes. It is **not deployed automatically**.

```bash
# Single-user legacy mode (no D1 needed):
# 1. Create an R2 bucket and update bucket_name in sync-worker/wrangler.toml if needed.
# 2. Deploy the Worker and set secrets (run from the repo root):
wrangler deploy --config sync-worker/wrangler.toml
wrangler secret put AUTH_TOKEN --config sync-worker/wrangler.toml
wrangler secret put USER_ID --config sync-worker/wrangler.toml   # e.g. default
# 3. In the app: Settings -> enter the Worker URL and token -> Save.

# Multi-user mode (D1 tokens + GitHub OAuth device sign-in):
wrangler d1 create au-outline-auth
# put the returned database_id into the [[d1_databases]] block in sync-worker/wrangler.toml
wrangler d1 execute au-outline-auth --remote --file=sync-worker/schema.sql
wrangler secret put OAUTH_CLIENT_ID --config sync-worker/wrangler.toml
wrangler secret put OAUTH_CLIENT_SECRET --config sync-worker/wrangler.toml
wrangler secret put OAUTH_STATE_SECRET --config sync-worker/wrangler.toml
# set [vars] PUBLIC_URL in wrangler.toml and configure GitHub OAuth callback:
#   <PUBLIC_URL>/auth/callback
# 4. In the app: paste the Worker URL -> Settings -> Sign in with GitHub.
```

- 🌐 Use `https://...` for the Worker URL; `http://` is accepted only for `localhost` / `127.0.0.1` / `[::1]`.
- 🔑 Leave the token field blank to keep the saved keychain token; clear the URL to turn sync off. **Revoke token** revokes a D1 token server-side and removes it from the keychain.
- 🔐 **End-to-end encryption** is optional: Settings → Encryption → enter a passphrase → Enable encryption. The passphrase wraps a random master key (Argon2id); remote blobs use XChaCha20-Poly1305 (`AUO1` flags bit 0). Save the one-time `aur1:...` recovery key to enable another device with **Use recovery key**. **Lock** removes the keychain key; **Change passphrase** re-wraps the same master key. Old unencrypted remote objects remain readable and are not automatically re-encrypted.
- 🧪 Local test server for development and Playwright (no Cloudflare account needed; includes fake R2/D1 and fake GitHub OAuth endpoints):

```bash
node --import tsx scripts/sync-test-server.ts   # http://127.0.0.1:8787, token test-token
```

 > 🔄 **Sync model:** each outline is a Loro document; local updates are appended as immutable per-device shards (`o/{outlineId}/dev/{deviceId}/{seq}.bin`), with periodic content-addressed snapshots (`snap/{sha256}.bin`). The open outline has a live engine; `BackgroundSync` catches up idle outlines sequentially on a 30 s interval and persists pulled changes. Remote deletion via Settings → **Delete open outline everywhere** removes `o/{id}/` objects; local delete hides the id (`hiddenRemoteIds`) with **Restore** in Settings. There is no remote manifest/tombstone yet: a device with a local copy can re-upload a remotely deleted outline.

---

## 🔌 MCP server (coding agents)

M9–M10 add a local **stdio MCP server** (`au-outline-mcp`) so coding agents can inspect and, when enabled, edit all local outlines with the app open or closed. It never opens a public port; writes are off by default and route through the running app's authenticated loopback bridge or standalone with per-outline locks.

```bash
pnpm mcp:build                                  # dist-mcp/au-outline-mcp(.exe) + src-tauri/binaries copy for installers
./dist-mcp/au-outline-mcp.exe config claude     # setup command + exact snippet
./dist-mcp/au-outline-mcp.exe --data-dir "$APPDATA/com.auoutline.app" --read-only
```

- 🔍 **Reads**: `list_outlines`, paginated `get_outline` (subtree/depth/byte caps + version frontier; rows include progress/horizon), `get_node` (progress/horizon, tags, backlinks), `search_outlines` (`tag:`, `has:reminder`, `due:`), `export_outline` (Markdown/OPML/JSON).
- ✍️ **Opt-in writes**: `create_outline`, `rename_outline`/`set_outline_title`, `delete_outline` (moves to local `trash/`, never deletes R2), `append_markdown`/`paste_outline`, `add_node`, `set_node_text`, `move_node`, `indent_node`, `outdent_node`, `delete_node`, `apply_edits` (batch/dryRun/idempotencyKey/expectedVersion), `list_history`, `restore_checkpoint`.
- 🔐 **Concurrency/safety**: per-outline `outline.lock` (app vs sidecar, stale recovery by dead PID/30 s lease), authenticated `127.0.0.1` app bridge (`mcp-bridge.json`, token, version handshake), expectedVersion conflicts (`version_conflict` with current frontier), idempotency cache, automatic pre-write checkpoint, 200-edit/1 MiB/64 KiB limits, metadata-only rotating `mcp.log`, resource-update notifications for subscribed `outline://` URIs.
- 📄 **Resources**: `outline://{outlineId}` and `outline://{outlineId}/node/{nodeId}` (Markdown snapshots).
- 🧩 **Settings → MCP server**: sidecar path, copyable configs for OpenAI Codex, Claude Code, Antigravity, Pi and Oh My Pi (omp), `Allow MCP writes` toggle (persisted as `mcpAllowWrites` in `settings.json`), bridge status/path and Stop/Start bridge. See [`docs/mcp.md`](docs/mcp.md) for the compatibility matrix, write semantics, limits and measured latency.
- 📦 **Packaging**: `pnpm mcp:build` copies the sidecar to `src-tauri/binaries/au-outline-mcp-<target-triple>(.exe)`; `tauri.conf.json` `bundle.externalBin` ships it next to the app executable/installers. Windows NSIS hooks and a WiX custom action stop `au-outline-mcp.exe` before install/update/uninstall so a client-held sidecar cannot lock files. The GitHub release workflow cross-builds sidecars and installers for Windows x64/ARM64 and Linux x64 (local Windows ARM build produced 80 MiB MSI / 56 MiB NSIS with the sidecar bundled). `--read-only` forces writes off for a sidecar process.
- 🛡️ Reads/writes only `<app-data>/index.json` + `outlines/<id>/{snap.loro,log.bin,history.json,outline.lock}`, `trash/`, `mcp.log`, `mcp-idempotency.json`, and only `mcpAllowWrites` from `settings.json`; id/symlink/traversal/cap checks; torn log tails ignored; sync tokens/keys never read.

---

## 🗺️ Project layout

```text
src/                     React + TypeScript frontend
  model/                 outline model, diff, clipboard, semantic highlighting, locale dates, markdown/rich text, importers, reminders
  store/                 Loro-backed OutlineStore + OutlineState mirror
  search/                in-outline search + lazy cross-outline search index
  sync/                  sync engine, background all-outline sync, Worker HTTP transport, blob framing, E2E crypto, OAuth device client
  mcp/                   stdio MCP sidecar: fsStorage, service, server, operations, writer, lock, bridge client, audit, config/CLI
  history.ts             local frontier checkpoints, preview and restore helpers
  ui/                    sidebar, virtualized outline view, editor, node pages, MathJax, global search, history modals, full-screen settings, toasts
  persistence.ts         save/log/compaction session
  App.tsx                app shell, sync lifecycle, export, close flush
src-tauri/               Rust shell: file persistence, keychain, HTTP, Tauri plugins
sync-worker/             Cloudflare Worker API (R2 + D1 tokens + GitHub OAuth), schema.sql, fake R2/D1 test helpers
 scripts/                 benchmark, local sync test server, MCP build/bench, sidecar -> Tauri binaries copy
 tests/e2e/               Playwright end-to-end tests
 tests/fixtures/mcp-storage shared TS/Rust storage fixture bytes
 docs/plan.md             architecture, budgets, milestones and known limits
 docs/mcp.md              MCP tools/resources, client setup matrix, packaging, measurements and limits
```

---

## 🧪 Testing

| Suite | Coverage |
|---|---|
| 🧪 `pnpm test` | **258 Vitest tests** (35 files) across model, row cache, CRDT convergence, persistence, history, cross-outline search, tags/refs, status cycles, sync engine/crypto/background/OAuth, Worker handler (D1 tokens + OAuth + CORS + delete), highlighting, markdown/rich-text, checkbox markers/splitting, TeX parsing, MathJax SVG/sanitization, node page routing, importers, reminders/scheduler, MCP storage/service/protocol/config/stdio (33 tests), and MCP operations/writer (locks, bridge, idempotency, dry-run, audit, trash, restore) |
| 🎭 `pnpm e2e` | **64 Playwright tests** (run serially because sync tests share one local fake-R2 server; full Chromium channel for reliable downloads): editing/keymap, node pages/breadcrumbs/deep links, MathJax inline/display rendering, multi-outline workflows, persistence/reload, search, cross-outline search, mirrors/backlinks/tags, hierarchy banking line, clickable inline tags, progress/horizon status cycles, history restore, IME composition, sync convergence/deletion, URL validation, narrow layout, semantic highlighting, inline markdown/rich text, checkboxes visible while editing/live conversion/page-title editing, bulk selection, drag-and-drop, Markdown/OPML import, token editor, reminder toast, E2E encryption lock/unlock/recovery, OAuth sign-in/revoke, background all-outline sync, hidden-outline restore and delete-everywhere, full-screen Settings sections + MCP write opt-in toggle, theme persistence, and all four palettes in light/dark via sidebar and Settings |
| 📊 `pnpm bench` | Gates on 100k-node outlines: load **≤ 1.5 s**, flatten **≤ 300 ms**, collapse **≤ 5 ms**, search **≤ 100 ms**, RSS **≤ 500 MB**; `pnpm bench:10k` runs the same gates in CI |
| 🔌 `pnpm mcp:bench` | 100k MCP sidecar gates: first page ≤ 500 ms, second page ≤ 500 ms, warm search ≤ 100 ms (initialize/list recorded) |
| 🦀 Rust tests | **10 tests**: framed logs + shared MCP fixture parity, path validation, URL/method validation, keychain roundtrip and settings/sync state |

---

## 🏁 Status and limits

- v1 milestones **M0–M4**, the post-M4 hardening pass, **M5** inline highlighting, **M6** editing/content, **M7** organization/search/data maintenance, **M8** sync/security/release (external deployment pending), **M9** MCP reads, **M10** MCP writes, **v0.1.2** node pages/MathJax/full-screen settings and **v0.1.3** the ruled-page UI redesign with Markdown checkboxes, clickable tags, status cycles and hierarchy banking line are implemented. Details in [`docs/plan.md`](docs/plan.md):

- 🚀 **M8 Sync, security & release** — **implemented, external deployment pending**: Worker multi-user OAuth/D1 tokens, E2E encryption, background all-outline sync, remote delete/restore; GitHub Actions CI is green and releases `v0.1.0`/`v0.1.1`/`v0.1.2`/`v0.1.3` publish unsigned Windows x64/ARM64 and Linux x64 installers. `v0.1.2` added node pages, MathJax math, full-screen Settings and Windows installer sidecar shutdown hooks; `v0.1.3` adds Markdown checkboxes, the ruled-page redesign/sidebar index (without masthead icon), clickable `#tags`, row progress/horizon cycles and the focused-node hierarchy banking line. Remaining: real Cloudflare deployment, signed installers, cross-platform native validation.
- 🔌 **M9 Local MCP server (read-only)** — **done**: standalone stdio MCP sidecar (`src/mcp/`, self-contained Bun-compiled exe), tools/resources/structured errors/limits, config CLI + Settings panel, `docs/mcp.md`; verified with MCP Inspector, Claude Code 2.1.332 and Pi 1.11.0, 100k latency gates pass. Codex/Antigravity not installed; omp config docs checked but non-interactive smoke did not load MCP entries.
- ✍️ **M10 MCP writes, live bridge & distribution** — **done**: opt-in write tools with expectedVersion/conflict/idempotency/dryRun/checkpoints, per-outline lock + authenticated `127.0.0.1` app bridge, trash (never R2 delete), metadata-only audit log, resource notifications, sidecar packaged via Tauri `externalBin`, Settings path/write toggle/bridge controls. Native release smoke verified live bridge write → UI → undo and closed-app standalone write → relaunch; MCP Inspector + Claude Code/Pi smokes from M9 carry forward; Codex/Antigravity not installed and omp interactive session not smoke-tested.

 > ⚠️ **Known limits:** actual Cloudflare deployment, D1/OAuth secrets and installer signing are pending; end-to-end encryption protects new/blobs written after enabling (legacy plaintext objects are not automatically re-encrypted), and losing both passphrase and recovery key loses remote data; remote delete removes keys immediately and has no manifest tombstones (a device with a local copy can re-upload); only the open outline has a live sync engine while idle outlines sync sequentially in the background; MCP writes are opt-in and off by default (enable in Settings), caps outlines at 100k live nodes / 200 edits / 1 MiB batch, sidecar reads disk snapshots so reads may lag in-app autosave debounce briefly, delete_outline moves to local trash with no restore tool (R2 untouched), local outline files are not encrypted, bridge covers the currently open outline while other outlines write standalone under lock, and the built sidecar exe is ~147 MB on Windows; rich text is inline Markdown rendering with a raw focused textarea (no WYSIWYG block editor); reminder toasts fire only while the app is open and Web Notifications require existing permission (missed reminders are not replayed yet); relative date/recurrence words are English while month/weekday names follow `Intl` locale; mirrors/backlinks resolve within the open outline only; history checkpoints are local and capped at 50; remote/tombstone cleanup is manual in Settings; Windows installer built unsigned, macOS/Linux native behavior is compile-tested only; M10 sidecar packaging uses Tauri externalBin and was verified with a local release build, but real OS installer signing/notarization and Linux/macOS sidecar runtime remain unverified; see [`docs/plan.md`](docs/plan.md) for the full risk list.

<div align="center">

---

**🗂️ au-outline** — think in trees, own your data.

<sub>Made with 🦀 Rust + ⚛️ React + 🧩 Loro</sub>

</div>
