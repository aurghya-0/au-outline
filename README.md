<div align="center">

<img src="docs/assets/banner.svg" alt="au-outline" width="640" height="160" />

### ✍️ A local-first desktop outline editor in the spirit of Workflowy &amp; Dynalist

**Fast · Offline · Private · Yours**

[![Tauri](https://img.shields.io/badge/Tauri-v2-24C8DB?style=for-the-badge&logo=tauri&logoColor=white)](https://v2.tauri.app/)
[![React](https://img.shields.io/badge/React-19-61DAFB?style=for-the-badge&logo=react&logoColor=black)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Rust](https://img.shields.io/badge/Rust-stable-000000?style=for-the-badge&logo=rust&logoColor=white)](https://www.rust-lang.org/)
[![Loro CRDT](https://img.shields.io/badge/Loro-CRDT-8B5CF6?style=for-the-badge)](https://loro.dev/)
[![Postgres](https://img.shields.io/badge/Postgres-17-4169E1?style=for-the-badge&logo=postgresql&logoColor=white)](https://www.postgresql.org/)
![No telemetry](https://img.shields.io/badge/telemetry-none-4CAF50?style=for-the-badge)
[![No account required](https://img.shields.io/badge/account-optional-4CAF50?style=for-the-badge)](#-optional-sync)

[Overview](#-overview) · [Quick start](#-quick-start) · [Commands](#-commands) · [Shortcuts](#-editing-and-shortcuts) · [Sync](#-optional-sync) · [Testing](#-testing) · [Status](#-status-and-limits)

</div>

---

## ✨ Overview

> A local-first desktop + web outline editor built for speed, with an optional self-hosted sync server (Postgres + Docker) that also serves the web app.

| | Feature | Highlights |
|---|---|---|
| ⚡ | **Fast by construction** | Tauri v2 + Rust shell, React + TypeScript UI, Loro CRDT, virtualized rows, incremental row cache — 100k nodes load in ≤ 1.5 s |
| 🗂️ | **Multiple outlines** | Stored locally with crash-safe append logs and compacted snapshots |
| ☁️ | **Optional self-hosted sync** | First-party Go `sync-server/` (Postgres + filesystem blobs; Docker Compose with optional Caddy TLS): open sign-up, rate limits, cursor-ordered opaque update feed with live `/wait` wakeups, client snapshots, tombstones, cookie sessions, device tokens and account settings — off by default |
| 🌐 | **Web app** | Separate responsive web shell served at the sync server origin: proper public landing + sign-in/sign-up sheet, mobile outline drawer and compact toolbar, account/session/device/password/delete settings, IndexedDB storage, Web Locks, memory-only E2E key; desktop UI stays unchanged |
| 🛡️ | **Admin dashboard** | Web-only Admin section for `admin` (read-only insights) and `superadmin` (manage roles + disable/enable accounts): per-user logical storage vs. quota, update/snapshot split, deduplicated blob disk usage, outlines, sessions, desktop devices and last activity; promote first superadmin with CLI `user role <name> superadmin` |
| 🌳 | **Outline power tools** | Multi-row selection + bulk operations, drag-and-drop reorder, subtree copy/cut/paste, node pages, search, undo/redo, Markdown / OPML / JSON export |
| 📄 | **Node pages** | Open any node as its own page (bullet click or `Ctrl/Cmd+]`) with breadcrumb navigation, editable page title, deep-link hash URL, reload and back/forward support |
| 🪜 | **Hierarchy banking line** | Focusing a nested row draws a thin accent line from that row up through its ancestors to the top-level parent; updates on focus, scroll and resize |
| 🔎 | **Organization** | Cross-outline search (`Ctrl/Cmd+Shift+F`) with titles/breadcrumbs, inline clickable `#tags` (`tag:` filter), node mirrors `((id|alias))`, backlinks/tag chips, local history checkpoints with preview/restore |
| 🏷️ | **Status cycles** | Rows and page titles expose clickable `TODO → DOING → DONE` and `NOW → LATER` chips (shown on hover/focus when unset, always when set); click cycles, undo supports them, stored in CRDT maps for a future kanban view |
| 🎨 | **Simple rich text** | Inline Markdown (`**bold**`, `*italic*`, `~~strike~~`, `` `code` ``, safe `[text](url)` links) rendered on non-focused rows; the focused row stays raw text |
| 🧮 | **MathJax math** | Inline `$...$` / `\(...\)` and display `$$...$$` / `\[...\]` TeX rendered to SVG on non-focused rows and page titles; MathJax loads lazily only when math appears |
| ☑️ | **Markdown checkboxes** | Start a row with `[ ]` / `[x]` (or press `Ctrl/Cmd+Shift+Enter`) to make a checkbox task; click the square or use the shortcut to complete it; pressing Enter on a checkbox row continues with a fresh unchecked checkbox row; checked rows are struck through and round-trip Markdown import/export |
| 🔖 | **Inline semantic highlighting** | Dates, times and `!` reminders, click-to-edit date/time pills, recurring `daily` / `weekly` reminders (`xN` for finite), and structured search (`tag:`, `has:reminder`, `due:today`) |
| 📥 | **Markdown / OPML import** | As a new outline or appended at root, plus Markdown / OPML / JSON export |
| 🔌 | **Agent MCP server** | Local stdio MCP server (`au-outline-mcp`) for Codex, Claude Code, Antigravity, Pi and Oh My Pi: read tools/resources; opt-in writes via authenticated app bridge or locked standalone mode, checkpoints/trash/idempotency/audit; shipped with installers |
| 🌗 | **Four light/dark palettes** | Blue, grey, red and purple palettes, each in light and dark mode; switch palettes from the sidebar footer or Settings → Appearance, toggle light/dark from the topbar, persisted in `settings.json`; the sidebar is a compact index ledger with no masthead icon |
| 🔒 | **No account or server required** | Unless you enable sync. No telemetry. |

> 📚 See [`docs/plan.md`](docs/plan.md) for architecture, data model, performance budgets, measurements, milestones and known limits.

---

## 🚀 Quick start

**Requirements:** Rust (stable) with the [Tauri v2 platform prerequisites](https://v2.tauri.app/start/prerequisites/), Node.js + pnpm, and a WebView2 runtime on Windows. Go 1.24+, Postgres 17 (or Docker Compose) are needed for the self-hosted server/web build; Bun 1.5 is only needed to build the standalone MCP sidecar.

```bash
pnpm install
pnpm tauri dev        # 🖥️ desktop app, development mode
pnpm tauri build      # 📦 release build + installers
pnpm tauri build --no-bundle   # 🧱 release executable only

pnpm build:web        # 🌐 static web bundle in dist-web/ (served by the sync server)
pnpm sync:dev         # ⚙️ Go sync server against DATABASE_URL (Postgres)
node --import tsx scripts/sync-test-server.ts  # Docker Postgres + Go harness on :8787
pnpm dev              # Vite on http://localhost:1420 (proxies /api to :8787)
```

---

## 🧰 Commands

| Command | What it does |
|---|---|
| `pnpm dev` | 🌐 Vite dev server (browser web shell with IndexedDB storage; proxies `/api` to `:8787`) |
| `pnpm build` | 📦 `tsc --noEmit` + production frontend bundle |
| `pnpm build:web` | 🌐 `tsc --noEmit` + production web SPA bundle in `dist-web/` |
| `pnpm sync:dev` | ⚙️ Run the Go `sync-server/` against Postgres (`DATABASE_URL`; migrations on start) |
| `pnpm sync:test` | 🧪 Start a disposable Postgres container + Go test server on `:8787` for web/desktop dev and Playwright (`tester` / `test-password`, `/__reset`, `/__dump`; requires Docker + Go) |
| `pnpm test:go` | 🧪 Run Go server tests (`TEST_DATABASE_URL` enables Postgres integration tests) |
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

- `.github/workflows/ci.yml` runs typecheck, Vitest, the 10k benchmark gate, frontend build, web build (`build:web`), Playwright E2E, a Docker image build, and Rust fmt/clippy/tests on pushes and pull requests. The Docker image + Compose app/Postgres stack and the prebuilt-binary VPS deploy (Ubuntu resolute container with real PostgreSQL, systemd service, health/signup API, web SPA and Caddy config) were smoke-tested locally; a real public VPS DNS/ACME rollout and the Compose Caddy TLS profile remain untested.
- `.github/workflows/release.yml` runs on `v*` tags (or manual dispatch with a matching tag): verifies the tag against `package.json`, `tauri.conf.json`, `Cargo.toml` and `src/mcp/version.ts`, builds the Bun sidecar and installers for **Windows x64** (MSI/NSIS), **Windows ARM64** (MSI/NSIS) and **Linux x64** (`deb`/AppImage), builds prebuilt Linux server tarballs (`au-outline-sync-linux-amd64.tar.gz`, `au-outline-sync-linux-arm64.tar.gz`), then publishes a GitHub Release with `SHA256SUMS.txt`. Installers are currently unsigned, and Windows installers stop the MCP sidecar process before replacing or removing files so updates/uninstalls are not blocked by a running `au-outline-mcp.exe`.
- Releases: [`v0.1.0`](https://github.com/aurghya-0/au-outline/releases/tag/v0.1.0) (M10 MCP writes/live bridge foundation), [`v0.1.1`](https://github.com/aurghya-0/au-outline/releases/tag/v0.1.1) (light/dark theme switch + CI stabilization), [`v0.1.2`](https://github.com/aurghya-0/au-outline/releases/tag/v0.1.2) (node pages/deep links, MathJax inline/display math, full-screen sectioned Settings, and Windows installer sidecar shutdown hooks), [`v0.1.3`](https://github.com/aurghya-0/au-outline/releases/tag/v0.1.3) (Markdown checkboxes visible while editing, ruled-page redesign with four light/dark palettes and a sidebar index without masthead icon, clickable inline `#tags`, progress/horizon status cycles and the focused-node hierarchy banking line), [`v0.2.0`](https://github.com/aurghya-0/au-outline/releases/tag/v0.2.0) (first-party Go Postgres sync server with open signup and account centre, distinct responsive web app/mobile shell, one-click Ubuntu/Debian VPS deploy with host Caddy, and direct TLS/Docker hardening), and [`v0.2.1`](https://github.com/aurghya-0/au-outline/releases/tag/v0.2.1) (prebuilt Linux server tarballs for amd64/arm64; one-click VPS deploy installs binary + systemd + host PostgreSQL + Caddy without Docker or VPS compilation; web Admin dashboard with per-user storage insights and role/disable controls, instant cross-client sync with offline/conflict recovery checkpoints, full landing home page, and checkbox-row continuation). Each release ships unsigned Windows x64/ARM64 MSI/NSIS, Linux x64 deb/AppImage, `SHA256SUMS.txt` and (since v0.2.1) Linux server tarballs.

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
outlines/{id}/sync.json        per-outline sync state (v2: device id, cursor, seq, lastPushedVV, snapshot counters)
settings.json                  sync server URL + device id + optional encryption metadata (never the token or master key)
startup.log                    startup stage timings
```

🔐 On desktop the app runs **local-only by default with no login**; signing in from Settings → Sync creates a device token stored in the OS keychain (service `au-outline`, account `sync-token`), never in files or logs. The web client is gated behind a public home page + login flow: only an authenticated same-origin `HttpOnly` session cookie opens the app, and no sync token is stored in JS/IndexedDB. Local browser data is owner-scoped to the signed-in account (a different account starts clean). With end-to-end encryption enabled, the desktop keeps the unwrapped master key in the keychain (`sync-e2e-key`); the web app keeps it only in memory and asks for the passphrase after reload (`settings.json`/IndexedDB stores only the Argon2id salt and wrapped key). Local saves are debounced, flushed on blur/hide/close, and protected against torn appends by CRC framing (desktop files) or IndexedDB records plus a bounded unload journal (web). Closing the Tauri window waits for pending local saves.

---

## ☁️ Optional self-hosted sync + web app

The repo ships a first-party sync server in `sync-server/`: **Go**, Postgres metadata/cursors/auth, filesystem blobs, and the web SPA served from the same origin. Docker Compose runs Postgres + the app (+ an optional Caddy TLS profile). Cloudflare Worker/R2/D1/GitHub OAuth sync from v0.1.x was removed; existing local outlines are preserved and re-upload to the new server after sign-in. The **web app has its own responsive shell and account centre**; the desktop UI is unchanged and still runs local-only until you sign in from Settings → Sync.

**One-click VPS deploy (Ubuntu/Debian, small/low-RAM friendly):** `sudo bash deploy/deploy.sh notes.example.com` (omit the argument to be prompted). It downloads the prebuilt `au-outline-sync-linux-<amd64|arm64>.tar.gz` from the matching GitHub Release, verifies `SHA256SUMS.txt`, installs PostgreSQL and Caddy if missing, writes `.env` (random Postgres password, free loopback port), creates the Postgres role/database, installs the binary + web SPA under `/opt/au-outline` with blobs in `/var/lib/au-outline/blobs`, and runs `au-outline.service` on `127.0.0.1:<port>`. It adds `/etc/caddy/conf.d/au-outline.caddy` (`reverse_proxy 127.0.0.1:<port>`) and imports it from `/etc/caddy/Caddyfile`. Existing Caddy site blocks for other domains are preserved; if another non-Caddy process owns ports 80/443 it exits without stopping it. No Docker, Go, Node or compilation runs on the VPS. Point the domain's A/AAAA record at the VPS and allow TCP 80/443; rerunning updates the binary/service and preserves `.env` secrets, PostgreSQL data and blobs. Overrides: `AU_OUTLINE_RELEASE_TAG=vX.Y.Z`, `AU_OUTLINE_SERVER_TARBALL=/path/to.tar.gz` (offline/local), `AU_OUTLINE_CADDYFILE=/path/to/Caddyfile`.

**Deploy release `v0.2.1` on a VPS:** clone/checkout the tag and run the script above. Desktop installers and prebuilt Linux server tarballs (`amd64`/`arm64`) are attached to the GitHub Release; no build happens on the VPS.

```bash
git clone https://github.com/aurghya-0/au-outline.git
cd au-outline
git checkout v0.2.1
sudo bash deploy/deploy.sh notes.example.com

# Existing VPS upgrade: back up pg_dump + /var/lib/au-outline/blobs together first
# (migrations are forward-only), then fetch the release tag and rerun:
git fetch --tags && git checkout v0.2.1
sudo bash deploy/deploy.sh notes.example.com
```

To upgrade an existing binary/VPS deployment: back up PostgreSQL (`pg_dump -Fc`) and `/var/lib/au-outline/blobs` together, fetch/checkout the release tag, and rerun `sudo bash deploy/deploy.sh <domain>`. The script preserves `.env` secrets/settings and PostgreSQL/blobs, replaces `/opt/au-outline`, and restarts `au-outline.service`. Set `AU_OUTLINE_SIGNUP=closed` in `.env` before rerunning to disable open registration. Admin CLI on the binary layout: `sudo bash -c 'set -a; source .env; set +a; /opt/au-outline/au-outline-sync user add <name>'`; promote an existing account to superadmin with `... user role <name> superadmin` (roles: `user`, `admin`, `superadmin`).

```bash
cp .env.example .env            # set POSTGRES_PASSWORD, AU_OUTLINE_PUBLIC_URL, optionally AU_OUTLINE_DOMAIN
docker compose up -d --build    # web + API on http://localhost:8787 (loopback by default)
# Open the home page and create an account (open signup; set AU_OUTLINE_SIGNUP=closed to disable).
# Optional admin accounts/resets: docker compose exec app au-outline-sync user add alice
# Promote a superadmin for the web Admin section: docker compose exec app au-outline-sync user role alice superadmin

# Dedicated-host HTTPS via the Compose Caddy profile (instead of deploy/deploy.sh):
# AU_OUTLINE_PUBLIC_URL=https://notes.example.com
# AU_OUTLINE_DOMAIN=notes.example.com
# POSTGRES_PASSWORD=...
docker compose --profile proxy up -d --build

# Web:     open http://localhost:8787 (or https://notes.example.com) -> home page -> Create account / Sign in
# Desktop: starts local-only with no login; Settings → Sync -> enter server URL,
#          username, password, device name -> Sign in. (A device token created in
#          web Account → Desktop devices can be pasted under "Use a device token instead".)

# Local harness for development/Playwright (starts disposable Docker Postgres + Go server):
node --import tsx scripts/sync-test-server.ts   # http://127.0.0.1:8787; tester / test-password
pnpm dev                                        # Vite on :1420, proxies /api to :8787
```

- 🐳 **Data layout:** Binary/VPS deploy (`deploy/deploy.sh`) uses host PostgreSQL plus `/var/lib/au-outline/blobs`; Docker Compose uses `pg-data` (Postgres 17) + `blob-data` (`/data/blobs`). Blobs are opaque updates/snapshots with SHA-256 refs in Postgres. Back up PostgreSQL (`pg_dump -Fc`) and blobs together; migrations run on startup under a Postgres advisory lock. Compose volumes are not imported automatically if you switch an existing deployment to the binary layout.
- 🔑 **Auth:** open self-service signup from the home page (Argon2id password hashing, min 10 chars; `AU_OUTLINE_SIGNUP=closed` disables it; CLI `user add` remains for admin/reset). Web shows a public home/login/sign-up page and renders the web app only with a valid HttpOnly/Secure/SameSite=Lax cookie session (Origin checked on mutations, IP/account rate limits, session recheck on focus, sign-out returns home). The web Account centre manages username, password (revokes other browsers + all desktop devices), active sessions, desktop devices and permanent account deletion. Users have `role` `user`/`admin`/`superadmin` (default `user`; promote via `au-outline-sync user role <name> superadmin`). Admins get a read-only web Admin section; superadmins can change roles, disable accounts (revoking sessions/devices) and re-enable them, plus see per-user logical storage/quota, update/snapshot bytes, outlines, sessions, devices and server disk blob usage. Desktop runs local-only until login from Settings → Sync; login creates a revocable hashed device token in the OS keychain (revoked on sign-out), with manual token paste under “Use a device token instead”.
- 🔐 **End-to-end encryption:** Settings → Encryption → enter a passphrase → Enable encryption. The passphrase wraps a random master key (Argon2id); remote blobs use XChaCha20-Poly1305 (`AUO1` flags bit 0). Save the one-time `aur1:...` recovery key to enable another device with **Use recovery key**. Desktop keeps the unlocked key in the keychain; web keeps it in memory only (reload locks sync until passphrase/recovery entry). **Lock** drops the key; **Change passphrase** re-wraps the same master key. Old unencrypted blobs remain readable and are not automatically re-encrypted.
- 🔒 **Public exposure:** set `AU_OUTLINE_PUBLIC_URL=https://…`, a URL-safe `POSTGRES_PASSWORD`, and `AU_OUTLINE_SIGNUP=open|closed`. Use `--profile proxy`/Caddy for managed TLS, or run the binary with `AU_OUTLINE_TLS_CERT`/`AU_OUTLINE_TLS_KEY` (and `AU_OUTLINE_LISTEN`) for direct HTTPS; keep `AU_OUTLINE_TRUST_PROXY=0` unless behind a trusted reverse proxy. Rate limits (global 600/min/IP; login 10/5min IP+user + 30/5min IP; signup 5/10min IP) are in-process/single-node — add reverse-proxy/WAF limits for hostile public traffic. Sign-up has no email verification/recovery or MFA yet.
- 🧪 Harness: `scripts/sync-test-server.ts` starts a disposable Postgres container and builds/runs the Go server with `AU_OUTLINE_TEST_MODE=1` (`tester` / `test-password`); `/__reset` clears DB/blobs/limits and `/__dump` exposes test metadata (dev/E2E only). `pnpm sync:test` is the package alias.
- 🔄 **Sync model:** each outline is a Loro document; updates are opaque frames uploaded with `(deviceId, seq)` and ordered by a server-assigned per-outline cursor. Local edits push after a short 250 ms debounce, and online clients long-poll `GET /api/outlines/:id/wait`; an in-process wake broker notifies waiters as soon as an update/snapshot/tombstone commits (500 ms DB fallback for multi-process), so the open outline appears on the other client almost immediately. Snapshots upload at the client’s applied cursor and the server prunes covered updates in a transaction. `GET /api/outlines` discovery and updates/snapshots power the active engine and `BackgroundSync` (idle outlines on a 10 s interval; focus/online also syncs + rediscovers). Offline edits stay queued and retry automatically. Concurrent edits merge through CRDT operations (never last-write-wins); when a device merges remote changes over local pending edits, it records a **Before merging remote changes** checkpoint in History and shows a merge toast, so either side can be previewed/restored. A focused row’s debounced textarea buffer is three-way merged (`mergeRemoteText`) against incoming remote text instead of overwriting it. Remote delete via Settings → **Delete open outline everywhere** writes a tombstone; other devices remove their local copy on discovery, and purged data expires after retention. Local delete hides the id (`hiddenRemoteIds`) with **Restore** in Settings.
- 🌐 **Web shell & storage:** the public home page is a full ruled-page landing (header nav, hero + sign-in/sign-up sheet, features, realtime/offline/conflict sync explanation, and self-host deploy section) rather than only a login form. The web client uses a distinct responsive shell (branded header, outline drawer on narrow screens, compact toolbar, account/admin centre) rather than the desktop chrome. IndexedDB stores outlines, snapshots/records, index/settings/history/sync state (binary, no base64) with a small localStorage emergency journal for unloads; Web Locks hold a single-writer lease per outline across tabs. Browser data is bound to the signed-in account, cleared when a different account signs in or when the account is deleted, and preserved for the same account across sign-out/login. Import/export falls back to file input/download; desktop-only MCP and keychain features stay hidden.

---

## 🔌 MCP server (coding agents)

M9–M10 add a local **stdio MCP server** (`au-outline-mcp`) so coding agents can inspect and, when enabled, edit all local outlines with the app open or closed. It never opens a public port; writes are off by default and route through the running app's authenticated loopback bridge or standalone with per-outline locks.

```bash
pnpm mcp:build                                  # dist-mcp/au-outline-mcp(.exe) + src-tauri/binaries copy for installers
./dist-mcp/au-outline-mcp.exe config claude     # setup command + exact snippet
./dist-mcp/au-outline-mcp.exe --data-dir "$APPDATA/com.auoutline.app" --read-only
```

- 🔍 **Reads**: `list_outlines`, paginated `get_outline` (subtree/depth/byte caps + version frontier; rows include progress/horizon), `get_node` (progress/horizon, tags, backlinks), `search_outlines` (`tag:`, `has:reminder`, `due:`), `export_outline` (Markdown/OPML/JSON).
- ✍️ **Opt-in writes**: `create_outline`, `rename_outline`/`set_outline_title`, `delete_outline` (moves to local `trash/`, never deletes remote sync data), `append_markdown`/`paste_outline`, `add_node`, `set_node_text`, `move_node`, `indent_node`, `outdent_node`, `delete_node`, `apply_edits` (batch/dryRun/idempotencyKey/expectedVersion), `list_history`, `restore_checkpoint`.
- 🔐 **Concurrency/safety**: per-outline `outline.lock` (app vs sidecar, stale recovery by dead PID/30 s lease), authenticated `127.0.0.1` app bridge (`mcp-bridge.json`, token, version handshake), expectedVersion conflicts (`version_conflict` with current frontier), idempotency cache, automatic pre-write checkpoint, 200-edit/1 MiB/64 KiB limits, metadata-only rotating `mcp.log`, resource-update notifications for subscribed `outline://` URIs.
- 📄 **Resources**: `outline://{outlineId}` and `outline://{outlineId}/node/{nodeId}` (Markdown snapshots).
- 🧩 **Settings → MCP server** (desktop app only; hidden in the web client): sidecar path, copyable configs for OpenAI Codex, Claude Code, Antigravity, Pi and Oh My Pi (omp), `Allow MCP writes` toggle (persisted as `mcpAllowWrites` in `settings.json`), bridge status/path and Stop/Start bridge. See [`docs/mcp.md`](docs/mcp.md) for the compatibility matrix, write semantics, limits and measured latency.
- 📦 **Packaging**: `pnpm mcp:build` copies the sidecar to `src-tauri/binaries/au-outline-mcp-<target-triple>(.exe)`; `tauri.conf.json` `bundle.externalBin` ships it next to the app executable/installers. Windows NSIS hooks and a WiX custom action stop `au-outline-mcp.exe` before install/update/uninstall so a client-held sidecar cannot lock files. The GitHub release workflow cross-builds sidecars and installers for Windows x64/ARM64 and Linux x64 (local Windows ARM build produced 80 MiB MSI / 56 MiB NSIS with the sidecar bundled). `--read-only` forces writes off for a sidecar process.
- 🛡️ Reads/writes only `<app-data>/index.json` + `outlines/<id>/{snap.loro,log.bin,history.json,outline.lock}`, `trash/`, `mcp.log`, `mcp-idempotency.json`, and only `mcpAllowWrites` from `settings.json`; id/symlink/traversal/cap checks; torn log tails ignored; sync tokens/keys never read.

---

## 🗺️ Project layout

```text
src/                     React + TypeScript frontend
  model/                 outline model, diff, clipboard, semantic highlighting, locale dates, markdown/rich text, importers, reminders
  store/                 Loro-backed OutlineStore + OutlineState mirror
  search/                in-outline search + lazy cross-outline search index
  sync/                  cursor sync engine, background all-outline sync, HTTP sync API client, blob framing, E2E crypto, local auth/device client
  webStorage.ts          IndexedDB outline storage, emergency unload journal, Web Locks outline lease
  mcp/                   stdio MCP sidecar: fsStorage, service, server, operations, writer, lock, bridge client, audit, config/CLI
  history.ts             local frontier checkpoints, preview and restore helpers
  ui/                    sidebar, virtualized outline view, editor, node pages, MathJax, global search, history modals, full-screen settings, toasts
  persistence.ts         save/log/compaction session
  App.tsx                app shell, sync lifecycle, export, close flush
src-tauri/               Rust shell: file persistence, keychain, HTTP, Tauri plugins
sync-server/             Go API + CLI, Postgres migrations, filesystem blob store, auth/account APIs, cursor sync protocol, hardening, tests
src/ui/WebShell.tsx      responsive web-only app shell (header, toolbar, mobile outline drawer)
Dockerfile, compose.yaml, .env.example, deploy/deploy.sh, deploy/Caddyfile   web + Go sync-server + Postgres + VPS/host Caddy TLS
scripts/                 benchmark, Docker Postgres + Go test harness, MCP build/bench, sidecar -> Tauri binaries copy
 tests/e2e/               Playwright end-to-end tests
 tests/fixtures/mcp-storage shared TS/Rust storage fixture bytes
 docs/plan.md             architecture, budgets, milestones and known limits
 docs/mcp.md              MCP tools/resources, client setup matrix, packaging, measurements and limits
```

---

## 🧪 Testing

| Suite | Coverage |
|---|---|
| 🧪 `pnpm test` | **253 Vitest tests** (35 files) across model, row cache, CRDT convergence, persistence/history, cross-outline search, tags/refs, status cycles, cursor sync engine (live wait, conflict callback)/focused-buffer text merge/crypto/background/transport/auth client (incl. admin APIs), highlighting, markdown/rich-text, checkbox markers/splitting, TeX parsing, MathJax SVG/sanitization, node page routing, importers, reminders/scheduler, MCP storage/service/protocol/config/stdio and MCP operations/writer (locks, bridge, idempotency, dry-run, audit, trash, restore) |
| 🧪 `pnpm test:go` | **Go sync server tests** (auth/Argon2id+legacy scrypt, rate limits, blobs, API, open signup, account/sessions/password/delete, cursor sync, snapshots/tombstones, static/security) against Postgres when `TEST_DATABASE_URL` is set |
| 🎭 `pnpm e2e` | **77 Playwright tests** (serially, shared Docker Postgres + Go server; full Chromium for reliable downloads): editing/keymap, node pages/breadcrumbs/deep links, MathJax, multi-outline workflows, IndexedDB/reload, Web Locks, home landing/login/sign-up gate, account settings/delete, admin insights/roles/disable and hidden for normal users, mobile drawer, Web Locks, search, mirrors/backlinks/tags, hierarchy banking, clickable tags, status chips, history, IME, cursor sync/snapshots/tombstones, realtime cross-client sync, offline/online conflict merge + recovery checkpoint, device tokens and revocation, E2E encryption lock/unlock/recovery, background sync, hidden restore/delete, narrow layout, semantic highlighting, markdown/checkbox continuation/Enter tasks, bulk selection, drag-drop, import/export, reminders, themes/palettes, MCP hidden on web |
| 📊 `pnpm bench` | Gates on 100k-node outlines: load **≤ 1.5 s**, flatten **≤ 300 ms**, collapse **≤ 5 ms**, search **≤ 100 ms**, RSS **≤ 500 MB**; `pnpm bench:10k` runs the same gates in CI |
| 🔌 `pnpm mcp:bench` | 100k MCP sidecar gates: first page ≤ 500 ms, second page ≤ 500 ms, warm search ≤ 100 ms (initialize/list recorded) |
| 🦀 Rust tests | **10 tests**: framed logs + shared MCP fixture parity, path validation, URL/method validation, keychain roundtrip and settings/sync state |

---

## 🏁 Status and limits

- v1 milestones **M0–M4**, the post-M4 hardening pass, **M5** inline highlighting, **M6** editing/content, **M7** organization/search/data maintenance, **M8** sync/security/release (self-hosted server cutover complete; external deployment/signing pending), **M9** MCP reads, **M10** MCP writes, **v0.1.2** node pages/MathJax/full-screen settings, **v0.1.3** the ruled-page UI redesign with Markdown checkboxes, clickable tags, status cycles and hierarchy banking line, **v0.2.0** the web client + first-party Go/Postgres/Docker sync server, and **v0.2.1** prebuilt Linux server tarballs + systemd/postgreSQL VPS deploy are implemented. Details in [`docs/plan.md`](docs/plan.md):

- 🚀 **M8 Sync, security & release** — **implemented in v0.2.0/v0.2.1 + admin dashboard + realtime/conflict strategy; Go self-hosted server + web client**: replaces Cloudflare Worker/R2/D1/GitHub OAuth with the Go `sync-server/` (Postgres + filesystem blobs, prebuilt Linux server tarballs + systemd/host-PostgreSQL/Caddy deploy for small VPS, optional Docker Compose/Caddy, optional direct TLS), open signup, account/session/password/delete settings, `user`/`admin`/`superadmin` roles + web Admin insights and account controls, rate limits, hardened streaming uploads, live `/wait` wakeups with 250 ms debounced push, offline queue + CRDT merge with “Before merging remote changes” history checkpoints, cookie sessions for web, device tokens for desktop, E2E encryption, background sync, tombstones/retention and a same-origin web SPA with IndexedDB/Web Locks. The web app has its own responsive shell, full landing home page, login/sign-up/account/Admin centre and mobile outline drawer; desktop UI stays unchanged and local-only until signed in. GitHub Actions CI runs web/Go/Rust checks, `build:web`, E2E and a Docker image build; releases `v0.1.0`–`v0.2.1` publish unsigned Windows x64/ARM64 + Linux x64 installers and Linux server tarballs. Remaining: live public VPS DNS/ACME rollout and backup/restore drill, signed installers, cross-platform native validation.
- 🔌 **M9 Local MCP server (read-only)** — **done**: standalone stdio MCP sidecar (`src/mcp/`, self-contained Bun-compiled exe), tools/resources/structured errors/limits, config CLI + Settings panel, `docs/mcp.md`; verified with MCP Inspector, Claude Code 2.1.332 and Pi 1.11.0, 100k latency gates pass. Codex/Antigravity not installed; omp config docs checked but non-interactive smoke did not load MCP entries.
- ✍️ **M10 MCP writes, live bridge & distribution** — **done (desktop)**: opt-in write tools with expectedVersion/conflict/idempotency/dryRun/checkpoints, per-outline lock + authenticated `127.0.0.1` app bridge, trash (never deletes remote sync data), metadata-only audit log, resource notifications, sidecar packaged via Tauri `externalBin`, Settings path/write toggle/bridge controls; hidden in the web client. Native release smoke verified live bridge write → UI → undo and closed-app standalone write → relaunch; MCP Inspector + Claude Code/Pi smokes from M9 carry forward; Codex/Antigravity not installed and omp interactive session not smoke-tested.

 > ⚠️ **Known limits:** Docker image + Compose app/Postgres smoke and the prebuilt-binary VPS deploy (Ubuntu resolute container with real PostgreSQL, systemd service, API signup/health, web SPA and Caddy config validation) are verified locally, but a real public VPS/DNS/ACME rollout, backup/restore drills and installer signing are pending; open signup has no email verification/password recovery (lost passwords need an admin `user passwd` reset), so set `AU_OUTLINE_SIGNUP=closed` if unwanted; rate limits are per-process in-memory (single-node v1); end-to-end encryption protects new blobs written after enabling (legacy plaintext objects are not automatically re-encrypted; web E2E keys are memory-only), and losing both passphrase and recovery key loses remote data; database/blob loss is permanent without backups; web local IndexedDB is plaintext under browser-profile compromise; tombstones are retained for `AU_OUTLINE_TOMBSTONE_DAYS` before purge; only the open outline has a live sync engine while idle outlines sync sequentially in the background; remote snapshot pruning deletes covered update rows; MCP writes are opt-in and desktop-only, capped at 100k live nodes / 200 edits / 1 MiB batch; local outlines are not encrypted; built sidecar exe is ~147 MB on Windows; rich text is inline Markdown rendering with a raw focused textarea; reminder toasts fire only while the app/tab is open and Web Notifications require existing permission; relative date/recurrence words are English while month/weekday names follow `Intl` locale; mirrors/backlinks resolve within the open outline only; history checkpoints are local and capped at 50; Windows installer built unsigned, macOS/Linux native and Caddy TLS remain unverified locally; see [`docs/plan.md`](docs/plan.md) for the full risk list.

<div align="center">

---

**🗂️ au-outline** — think in trees, own your data.

<sub>Made with 🦀 Rust + ⚛️ React + 🧩 Loro</sub>

</div>
