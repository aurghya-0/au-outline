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
[![No account required](https://img.shields.io/badge/account-optional-4CAF50?style=for-the-badge)](#-optional-self-hosted-sync--web-app)

[Screenshots](#-screenshots) · [Overview](#-overview) · [Quick start](#-quick-start) · [Commands](#-commands) · [Shortcuts](#-editing-and-shortcuts) · [Sync](#-optional-self-hosted-sync--web-app) · [MCP](#-mcp-server) · [Testing](#-testing)

</div>

---

## 📸 Screenshots

<p align="center">
  <img src="public/screenshots/desk-light.png" alt="au-outline desktop app in light mode: a ruled-page outline with nested tasks, tags, math and completion chips" width="400" />
  <img src="public/screenshots/desk-dark.png" alt="au-outline desktop app in dark mode showing the same ruled-page outline" width="400" />
  <img src="public/screenshots/desk-mobile.png" alt="au-outline mobile app in light mode with a compact header and touch editing bar" width="160" />
</p>

<p align="center"><sub><b>Desktop · light</b> &nbsp; · &nbsp; <b>Desktop · dark</b> &nbsp; · &nbsp; <b>Mobile · light</b></sub></p>

---

## ✨ Overview

au-outline is a local-first outline notes app for desktop, Android and web, in the spirit of Workflowy and Dynalist. It is built for long, keyboard-first writing sessions on large outlines — instant row editing, virtualized rendering and a Loro CRDT that keeps offline edits mergeable — with optional self-hosted sync and sharing, and an online MCP server so coding agents can read or edit your synced outlines.

### Feature highlights

**Outline editing**

- Nested bullets with arbitrary depth, collapse/expand, multi-outline sidebar index, and a focused-row hierarchy banking line up to the root ancestor.
- Keyboard-first keymap: Enter splits at the caret, indent/outdent, move rows, multi-row selection with bulk edits (indent, outdent, move, collapse, copy, delete, checkbox toggles), and drag-and-drop reordering (before/after/inside with cycle guard and auto-scroll).
- Subtree copy/cut/paste using a native clipboard format, plus multi-line plain text paste mapped to nested rows; linked URLs open through a validated external opener.
- Undo/redo backed by Loro's `UndoManager`, grouped over multi-row operations.

**Inline content**

- Inline Markdown (bold, italic, strike, code, safe links) and MathJax TeX math (`$...$`, `$$...$$`) render on idle rows and page titles; the focused editor always shows raw Markdown.
- Markdown checkboxes (`[ ]` / `[x]`) stay visible while editing; Enter continues with a new unchecked checkbox and `Ctrl/Cmd+Shift+Enter` toggles.
- Clickable inline `#tags` that filter search with `tag:<name>`, and `((nodeId|alias))` mirrors with a backlinks panel.
- Semantic highlighting for dates, times and reminders, a click-to-edit token dialog, local reminder notifications with one-time or daily/weekly recurrence, and structured search filters (`has:reminder`, `due:`, `tag:`).
- Optional progress (`TODO`/`DOING`/`DONE`) and horizon (`NOW`/`LATER`) chips, undoable and exposed to MCP reads.

**Views, search and history**

- **Outline**, **Kanban** (progress-only columns) and **Tasks** (status list with All/Open/Done filters) views.
- In-outline search (`Ctrl/Cmd+F`) and cross-outline search (`Ctrl/Cmd+Shift+F`) with match highlighting, keyboard navigation and jump-to-node.
- Node pages and deep links (`#/outline/{id}/node/{nodeId}`) with editable titles, breadcrumbs and browser history.
- Local history checkpoints (up to 50) with preview and undoable restore, plus a "Before merging remote changes" checkpoint when sync merges during concurrent offline/online edits.
- Markdown, OPML and JSON import/export (5 MB / 100k nodes / depth 200 import cap).

**Look and feel**

- Four high-contrast neutral palettes — red, blue (`#1D5BFF`), purple, grey — each in light and dark mode, plus serif, sans and monospace writing fonts. No telemetry.
- Follows the OS theme with live updates, `F1` shortcut help, dismissible error toasts, single-instance window and persisted window size/position.
- Responsive web/mobile shell: compact header, outline drawer, overflow actions menu, cloud-check sync indicator and a touch editing bar docked above the keyboard.

**Platforms**

- **Desktop (Tauri v2):** Rust shell + React/TypeScript UI, native file storage, OS keychain secrets, and automatic updates — the app checks the latest GitHub Release shortly after launch and every 30 minutes, downloads and signature-verifies newer builds, then installs and relaunches (Windows NSIS/MSI passive install; Linux AppImage/deb). Local-only by default.
- **Android (Tauri v2):** package `com.auoutline.app`, minSdk 24 / target SDK 37, reusing the same React/Loro core and local file storage with the mobile shell, Android Keystore-backed secrets, Storage Access Framework import/export, and system status/navigation bars that follow the active theme.
- **Web SPA:** same-origin app served by the sync server — IndexedDB storage, Web Locks single-writer tabs, browser import/export, Account centre (username, password, sessions, desktop devices, delete account) and a read-only Admin dashboard for `admin`/`superadmin` accounts. The public landing page includes real product screenshot plates.

**Sync, sharing and privacy**

- Self-hosted Go sync server (Postgres metadata + filesystem blobs) serves the web SPA and API from one origin; deploy with one command on a Linux VPS or Docker Compose. Open or closed sign-up, Argon2id passwords, `HttpOnly` cookie sessions for web, device tokens in the OS keychain for desktop/Android.
- Optional end-to-end encryption: Argon2id-wrapped master key, XChaCha20-Poly1305 blob frames and a one-time recovery code. Desktop keeps the unwrapped key in the keychain; web keeps it in memory only.
- Real-time sync over a per-outline WebSocket live channel: presence, remote cursors/selections and row badges, immediate update wakeups with a `/wait` long-poll fallback. New-device pulls download update ranges in batches with batched Loro imports.
- Share an outline by username as editor or viewer with server-side memberships/ACL, read-only viewer mode, leave/remove controls and role changes.
- Public read-only node links at `/share/<token>` render only that node's subtree without login; links can be copied or revoked from the node page. E2E-encrypted outlines cannot be shared or linked publicly yet.
- Deletion sync with tombstones, background sync for idle outlines, offline queueing and automatic CRDT merges.

**People and mentions**

- A private, account-wide People directory (name, email, phone, designation, relation, notes) lives in a separate owner-only Loro document and syncs between your devices via `/api/people/*`; open it from the More menus (web, desktop and Android).
- Type `@` in an editable row or node title to search or create a person and insert an opaque-id mention with a display-name fallback; clicking opens the local profile when available.
- Renames and deletions queue durable, retried updates across writable outlines — read-only or offline outlines keep the fallback and show pending status. Contact fields never enter outline text, mention URLs, clipboard payloads, logs, MCP outline responses or shared outline documents.

**MCP**

- The sync server hosts an online MCP endpoint at `<sync-url>/api/mcp` (Streamable HTTP) and relays requests over an authenticated WebSocket to the running app, so desktop, Android and web can all serve synced outlines without a desktop sidecar.
- Per-user hashed MCP tokens (`aum_…`) plus OAuth 2.1/PKCE, discovery, dynamic client registration and custom redirect URIs for Gemini CLI and similar clients. Reads are always available; writes are opt-in in **Settings → MCP server**.
- OAuth currently grants the account-wide `mcp` scope; browser-based MCP clients are unsupported because the OAuth endpoints do not enable CORS.

Docs: [`docs/plan.md`](docs/plan.md) for architecture and milestones, [`docs/mcp.md`](docs/mcp.md) for MCP.

---

## 🚀 Quick start

Requirements: Rust stable with [Tauri v2 prerequisites](https://v2.tauri.app/start/prerequisites/), Node.js + pnpm, and WebView2 on Windows. Go 1.24+ / Postgres 17 (or Docker Compose) are needed for sync/web and the online MCP server. Android builds additionally need JDK 21, the Android SDK (platform 37 + build-tools 37.0.0) and NDK `27.0.12077973` — see [Android app](#-android-app).

```bash
pnpm install
pnpm tauri dev                          # desktop app (dev)
pnpm tauri build                        # release build + installers (+ signed updater artifacts)
pnpm tauri build --no-bundle            # release executable only

pnpm tauri android dev                  # Android app on a device/emulator (dev)
pnpm tauri android build --apk          # Android release APK (all ABIs)
pnpm tauri android build --aab          # Android App Bundle for Play Console

pnpm build:web                          # static web bundle in dist-web/
pnpm sync:dev                           # Go sync server using DATABASE_URL
node --import tsx scripts/sync-test-server.ts  # disposable Docker Postgres + Go harness on :8787
pnpm dev                                # Vite on :1420, proxies /api to :8787
```

---

## 🧰 Commands

| Command | What it does |
|---|---|
| `pnpm dev` | Vite web shell dev server (IndexedDB storage; proxies `/api` to `:8787`) |
| `pnpm build` / `pnpm build:web` | Typecheck + production frontend / web SPA bundle |
| `pnpm sync:dev` | Run the Go sync server against Postgres (`DATABASE_URL`, migrations on start) |
| `pnpm sync:test` | Disposable Postgres + Go test server on `:8787` (`tester` / `test-password`) |
| `pnpm typecheck` / `pnpm test` | TypeScript check / Vitest unit tests |
| `pnpm test:go` | Go tests (`TEST_DATABASE_URL` enables Postgres integration) |
| `pnpm e2e` | Playwright E2E tests |
| `pnpm bench` / `pnpm bench:10k` | 100k-node / fast 10k-node performance gates |
| `pnpm tauri dev` / `pnpm tauri build` | Run or build the desktop app |
| `pnpm android:dev` / `pnpm android:build` / `pnpm android:build:aab` | Run on Android, build a release APK, or build an Android App Bundle (`tauri android`) |
| `pnpm release:android` | Build release APK + AAB and copy them with `SHA256SUMS.txt` to `dist-android/` (set `RELEASE_TAG=vX.Y.Z` to verify versions first; signing via `AU_OUTLINE_KEYSTORE_*`) |

Rust checks:

```bash
cd src-tauri
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
```

---

## 🤖 Android app

The Android target lives in the committed Tauri project under `src-tauri/gen/android` (package `com.auoutline.app`, minSdk 24, compile/targetSdk 37). It reuses the desktop local-first core and local file storage with the responsive mobile shell: compact header with Find/More menu, outline drawer, touch editing bar above the keyboard, hardware back closes menus/search/pages/settings, and no auto-keyboard on load, settings or node pages. Secrets are Android Keystore-backed (`AndroidBridge.kt` via JNI), import/export uses the Storage Access Framework, and system status/navigation bar backgrounds follow the active light/dark theme. The online MCP server works from Android when signed in to sync.

Prerequisites: JDK 21, Android SDK platform 37 + build-tools 37.0.0 + platform-tools, NDK `27.0.12077973`, and Rust Android targets (`rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android`).

```bash
export JAVA_HOME=/path/to/jdk-21
export ANDROID_HOME=/path/to/android-sdk
export NDK_HOME="$ANDROID_HOME/ndk/27.0.12077973"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$PATH"

pnpm android:dev                       # device/emulator debug run
pnpm android:build                     # signed or unsigned release APK in src-tauri/gen/android/app/build/outputs/apk/universal/release/
pnpm android:build:aab                 # signed or unsigned AAB in src-tauri/gen/android/app/build/outputs/bundle/universalRelease/
pnpm tauri android build --debug --target x86_64 --apk   # emulator debug APK
```

Release signing reads `src-tauri/gen/android/keystore.properties` (gitignored) or env vars `AU_OUTLINE_KEYSTORE_PATH`, `AU_OUTLINE_KEYSTORE_PASSWORD`, `AU_OUTLINE_KEY_ALIAS`, `AU_OUTLINE_KEY_PASSWORD`; without either, Gradle emits an unsigned release APK/AAB. Do not commit keystores or `keystore.properties`. The Android project is built from the same frontend `dist/` bundle (`build:web` and desktop builds are unaffected).

GitHub Actions: `.github/workflows/android.yml` builds the universal release APK and AAB on manual dispatch and as part of the release workflow (which attaches both to the GitHub Release), and uploads the `android-release` artifact with `SHA256SUMS.txt`. For signed artifacts, add repository secrets `AU_OUTLINE_KEYSTORE_BASE64` (base64 of the release keystore), `AU_OUTLINE_KEYSTORE_PASSWORD`, `AU_OUTLINE_KEY_ALIAS`, and `AU_OUTLINE_KEY_PASSWORD`; without them the workflow builds unsigned artifacts and says so in the step summary.

Release AABs include native debug symbols for Play Console: the Gradle build sets NDK `27.0.12077973`, `ndk.debugSymbolLevel = "FULL"`, and builds Rust release libraries with `CARGO_PROFILE_RELEASE_DEBUG=line-tables-only`. Gradle strips `base/lib/*/libau_outline_lib.so` and packages matching `.so.dbg` files under `BUNDLE-METADATA/com.android.tools.build.debugsymbols/`, so uploading the AAB no longer triggers the missing-native-debug-symbols warning.

---

## 🏗️ CI and releases

- `android.yml` runs on manual dispatch and when called by `release.yml`, builds release APK + AAB with JDK 21/SDK 37/NDK 27.0.12077973, and uploads `android-release` (`*.apk`, `*.aab`, `SHA256SUMS.txt`). It signs with `AU_OUTLINE_KEYSTORE_BASE64` + password/alias/key-password secrets when configured, otherwise uploads unsigned artifacts.
- `ci.yml` runs typecheck, Vitest, the 10k benchmark gate, builds, Playwright E2E, Docker image build, and Rust fmt/clippy/tests.
- `release.yml` runs on `v*` tags (or manual dispatch with a matching tag), verifies app versions, builds unsigned Windows x64/ARM64 MSI/NSIS, Linux x64 deb/AppImage, Linux server tarballs (`amd64`/`arm64`), the Android APK/AAB (signed only if the keystore secrets are set), generates the updater `latest.json` manifest, and publishes a GitHub Release with `SHA256SUMS.txt`. Desktop auto-updates require the `TAURI_SIGNING_PRIVATE_KEY` repository secret (Tauri updater minisign private key; keep it out of the repo); the workflow publishes matched `.sig` files and `latest.json`, and desktop builds fail early if the secret is missing. Local release builds need the same env var.
- Releases: [all releases](https://github.com/aurghya-0/au-outline/releases) · [latest `v0.4.5`](https://github.com/aurghya-0/au-outline/releases/tag/v0.4.5).
- `v0.4.6` (upcoming): fixes the blank Android Settings screen when sync is not configured; allows HTML5 drag-and-drop in Windows WebView2; adds automatic desktop updates (download, verify, install and relaunch on the next published release).
- `v0.4.5`: the Android APK and AAB are attached to the GitHub Release alongside the other binaries (unsigned, and so not installable, unless the keystore secrets are set), and the Android build uses the `platforms;android-37.0` SDK package. Release assets are Windows x64/ARM64 MSI + NSIS, Linux x64 deb/AppImage, Linux server amd64/arm64 tarballs, Android APK/AAB, and `SHA256SUMS.txt`.
- `v0.4.4`: public read-only node links at `/share/<token>`, private account-wide People directory and `@` mentions with cross-outline rename/delete propagation, and the Android APK/AAB GitHub Actions workflow. Release assets are Windows x64/ARM64 MSI + NSIS, Linux x64 deb/AppImage, Linux server amd64/arm64 tarballs, and `SHA256SUMS.txt`; the Android workflow uploads the `android-release` artifact with APK, AAB, and `SHA256SUMS.txt` on the tag.
- `v0.4.3`: OAuth 2.1/PKCE MCP authorization for Gemini and similar clients, including configurable hosted redirect URIs and the consent form Origin fix. Release assets are Windows x64/ARM64 MSI + NSIS, Linux x64 deb/AppImage, Linux server amd64/arm64 tarballs, and `SHA256SUMS.txt`.

---

## ⌨️ Editing and shortcuts

| Key | Action |
|---|---|
| `Enter` | New sibling below; splits text at caret; outdents an empty indented row; confirms outline title |
| `Shift+Enter` | Newline inside a row |
| `Tab` / `Shift+Tab` | Indent / outdent (bulk over selection) |
| `Alt+Shift+↑/↓` (mac `Cmd+Shift+↑/↓`) | Move row or selected rows |
| `Ctrl/Cmd+Enter` | Collapse / expand |
| `Ctrl/Cmd+Shift+Enter` | Toggle checkbox on row/selection |
| `Shift+↑/↓` or `Shift+click` | Select a row range |
| `Ctrl/Cmd+]` / `Ctrl/Cmd+[` | Open focused node as its own page / go up one page |
| `Ctrl/Cmd+Shift+Backspace` | Delete row/subtree (range-aware) |
| `Backspace` at row start | Merge into previous row or clear first row |
| `↑` / `↓` | Move rows with column memory |
| `Ctrl/Cmd+Home` / `End` | First / last row |
| `Ctrl/Cmd+Z`, `Ctrl+Y` / `Shift+Z` | Undo / redo |
| `Ctrl/Cmd+C / X / V` | Native text or subtree copy/cut/paste |
| `Ctrl/Cmd+F` / `Ctrl/Cmd+Shift+F` | Search open outline / all outlines |
| `#tag`, `tag:name` | Inline tag and tag search |
| `((nodeId\|alias))` | Inline mirror link |
| `$...$` / `$$...$$` | Inline / display TeX math |
| Topbar **History** | View/restore local checkpoints |
| `F1` | Shortcut help |

Click a triangle to collapse/expand; click a bullet to open a node page. Inline Markdown, math, checkboxes, tags and semantic highlighting are presentational over plain text — the focused row shows raw Markdown, while checkboxes stay visible beside task text and `[ ]`/`[x]` converts live. Markdown links open through the validated external opener. Import Markdown/OPML from the topbar **Import…** menu (5 MB / 100k nodes / depth 200 cap).

---

## 💾 Local data

Desktop app data lives in the OS app-data directory (Windows: `%APPDATA%\com.auoutline.app\`; Android: the app-private files directory under `/data/data/com.auoutline.app/files/`):

```text
index.json                     outline list, last opened id, pending remote deletions
outlines/{id}/snap.loro        compacted Loro snapshot
outlines/{id}/log.bin          append-only CRC-framed update records
outlines/{id}/history.json     local checkpoints (max 50, not synced)
outlines/{id}/sync.json        per-outline sync state
outlines/people-<hash>/        private people document (same snapshot/log/sync layout; not in index)
outlines/people-queue-<hash>/history.json  durable mention rename/delete queue
settings.json                  sync URL, device id, optional encryption metadata
startup.log                    startup stage timings
```

Desktop and Android start local-only with no login; Settings → Sync signs in via a device token stored in the OS keychain (Android Keystore-backed AES-GCM on Android; never in files/logs). The web client requires an authenticated `HttpOnly` session cookie and keeps browser data owner-scoped. E2E encryption stores only the wrapped key/salt; desktop keeps the unwrapped key in the keychain while web keeps it in memory and asks for the passphrase after reload. The people directory is stored locally unencrypted at rest (desktop files and web IndexedDB are not encrypted); when E2E encryption is off, sync-server operators can read profile contact fields from the people document blobs. Enable E2E encryption to keep people profiles encrypted on the server. The server never exposes people data through outline membership, outline listings, public links or MCP outline tools.

---

## ☁️ Optional self-hosted sync + web app

`sync-server/` is a first-party Go server with Postgres metadata/cursors/auth, filesystem blobs, and the web SPA served same-origin. Cloudflare Worker sync from v0.1.x was removed; existing local outlines re-upload after sign-in.

**One-click VPS deploy (Ubuntu/Debian, small/low-RAM friendly):**

```bash
sudo bash deploy/deploy.sh notes.example.com
```

It downloads the prebuilt `au-outline-sync-linux-<amd64|arm64>.tar.gz` from the matching release, checks `SHA256SUMS.txt`, installs PostgreSQL + Caddy if needed, writes `.env`, creates the DB role/database, installs the binary/web SPA under `/opt/au-outline` with blobs in `/var/lib/au-outline/blobs`, and runs `au-outline.service` behind Caddy (`reverse_proxy 127.0.0.1:<port>`). Existing Caddy blocks are preserved; it adds `/etc/caddy/conf.d/au-outline.caddy` and imports it.

**Upgrade an existing binary/VPS deployment:** back up PostgreSQL (`pg_dump -Fc`) and blobs together, fetch/checkout the release tag, and rerun `sudo bash deploy/deploy.sh <domain>`. The script preserves `.env`, DB and blobs, replaces `/opt/au-outline`, and restarts the service (migrations are forward-only). Set `AU_OUTLINE_SIGNUP=closed` in `.env` to disable open registration.

```bash
# VPS binary layout: CLI admin
sudo bash -c 'set -a; source .env; set +a; /opt/au-outline/au-outline-sync user add alice'
sudo bash -c 'set -a; source .env; set +a; /opt/au-outline/au-outline-sync user role alice superadmin'
```

**Docker Compose:**

```bash
cp .env.example .env            # POSTGRES_PASSWORD, AU_OUTLINE_PUBLIC_URL, optional AU_OUTLINE_DOMAIN
docker compose up -d --build    # web + API on http://localhost:8787
docker compose exec app au-outline-sync user add alice
docker compose exec app au-outline-sync user role alice superadmin
```

- **Data & backups:** binary deploy uses host PostgreSQL + `/var/lib/au-outline/blobs`; Compose uses `pg-data` + `blob-data`. Blobs are opaque updates/snapshots with SHA-256 refs in Postgres. Back up Postgres and blobs together.
- **Auth & roles:** open sign-up from the home page (Argon2id, min 10 chars; `AU_OUTLINE_SIGNUP=closed` disables it). Web uses `HttpOnly/Secure/SameSite=Lax` cookie sessions with Origin checks and rate limits. Account centre manages username, password, sessions, desktop devices and account deletion. Roles are `user`, `admin` (read-only Admin insights) and `superadmin` (manage roles, disable/enable accounts); promote with `user role <name> superadmin`.
- **E2E encryption:** Settings → Encryption creates a wrapped master key (Argon2id) and encrypts new blobs with XChaCha20-Poly1305. Save the one-time recovery key; old unencrypted blobs stay readable and are not re-encrypted.
- **Public exposure:** set `AU_OUTLINE_PUBLIC_URL`, a URL-safe `POSTGRES_PASSWORD`, and `AU_OUTLINE_SIGNUP=open|closed`. Use `docker compose --profile proxy up -d --build` for Caddy TLS, or configure `AU_OUTLINE_TLS_CERT`/`AU_OUTLINE_TLS_KEY` and `AU_OUTLINE_LISTEN` for direct HTTPS. Rate limits are in-process/single-node; keep `AU_OUTLINE_TRUST_PROXY=0` unless behind a trusted proxy. Public node links are unguessable bearer URLs served from the same origin; revoke them from the node dialog if they leak.
- **Sync model:** each outline is a Loro document; updates upload as opaque frames with `(deviceId, seq)` and a server cursor. Local edits push after a 250 ms debounce; online clients use a WebSocket live channel (`/api/outlines/:id/live`, single-use ticket) for presence, cursors and immediate update wakeups, with `GET /api/outlines/:id/wait` long-poll fallback (in-process wake broker + 500 ms DB fallback); snapshots prune covered updates. New-device pulls download update ranges in batched requests with batched Loro imports. Offline edits wait; concurrent edits merge via CRDT with a "Before merging remote changes" history checkpoint, and a focused editor buffer three-way merges instead of overwriting remote text. Idle outlines sync every 10 s and on focus/online.
- **People sync:** one singleton Loro people document per account (`people_documents`, `people_updates`, `people_snapshots`, migration v8) with owner-only `/api/people/ensure`, `/changes`, `/updates/:device/:seq`, `/snapshot`, `/wait` endpoints, cursor/device-seq idempotence, snapshots, shared storage quota and account-deletion blob cleanup. Two fresh devices cannot create competing directories: the server row is keyed by user id and ensured atomically. Offline local documents merge via Loro on sync; the same E2E blob wrapper encrypts people updates/snapshots when enabled. Local web/desktop storage is plaintext at rest.
- **Sharing, roles & presence:** `outlines` are global documents with owner/member rows (`owner`, `editor`, `viewer`) and an ACL on every sync endpoint; owners invite existing accounts by username from the Share dialog, change roles, or remove members, and members can leave. Viewers pull updates but cannot edit/sync; removal/revocation closes live sockets and removes the local copy on the next discovery. Presence publishes the focused row and selection range; peers see row badges and colored carets/selections (range overlay on idle rows, textarea mirror for the focused row). Sharing is single-node in-process presence; end-to-end encrypted outlines cannot be shared yet (per-outline key envelopes are deferred).
- **Public node links:** on a node page, owners create a read-only public URL (`/share/<token>`) for that node and its descendants only. The owner's client uploads a subtree snapshot (`/api/outlines/:id/public-shares/:nodeId`, owner-only) which is served unauthenticated at `/api/public/shares/:token` with `Cache-Control: no-store`; the public SPA page renders the snapshot without login or editing controls. Links can be copied or revoked from the node share dialog; snapshots refresh while the owner's outline is open, links return 404 after revocation or outline deletion, and encrypted outlines cannot create public links. Public share blobs are counted in owner quota, kept by the blob reference sweep, and cleaned on revoke/update/delete.
- **Deletion sync:** deleting an outline locally removes the local copy and deletes it on the server (queued and retried if offline). A server-side delete/tombstone removes the local copy on other devices, including a currently open outline, which falls back to another outline. Only the owner can delete a shared outline; editors/viewers can leave instead.
- **Web shell:** public ruled-page landing with header nav, sign-in/sign-up sheet, features and self-host section (with real product screenshots); responsive app shell with mobile outline drawer, account/admin centre and a cloud-check sync status button in the header. Under 640px the separate toolbar is hidden: the header keeps menu, title, sync, Find in outline and a More menu (Search all outlines, People, Share, History, Export, Import, Settings, Light/Dark mode, Keyboard shortcuts) with 44px targets; desktop web also has a People toolbar action, and the desktop app has a compact header More menu with People. The tree uses 14px indents with subtle guides, 32px tree controls, stacked TODO/NOW badges under the text, 15px body text with 16px editable inputs, and a touch editing bar (outdent, indent, status/horizon cycles, move up/down, add child, delete) docked above the keyboard. Browser storage is owner-scoped; different accounts start clean and deleting an account clears local data.
- **Test harness:** `scripts/sync-test-server.ts` / `pnpm sync:test` starts disposable Postgres + Go server with `AU_OUTLINE_TEST_MODE=1` (`tester` / `test-password`, `/__reset`, `/__dump`). Dev/E2E only.

---

## 🔌 MCP server

The sync server hosts an **online MCP server** at `<sync-url>/api/mcp` (MCP Streamable HTTP) for Codex, Claude Code, Antigravity, Pi and Oh My Pi. The app connects outbound to the server over an authenticated WebSocket (`/api/mcp/host`, single-use ticket) and executes MCP tool/resource requests locally, so E2E keys and plaintext outlines stay in the app. Desktop, Android and the web app can serve online MCP while signed in to sync and running; no desktop sidecar or public app listener is needed.

```bash
# In app Settings -> MCP server: create an MCP token and copy a client config,
# or from a logged-in browser/device session:
curl -X POST <sync-url>/api/mcp/tokens \
  -H 'Authorization: Bearer <device-token>' -H 'Content-Type: application/json' \
  -d '{"name":"Claude Code"}'
```

- **Reads:** `list_outlines`, `get_outline`, `get_node`, `search_outlines`, `export_outline`; resources `outline://{outlineId}` and `outline://{outlineId}/node/{nodeId}`.
- **Opt-in writes:** off by default; enable **Settings → MCP server → Allow MCP writes**. Tools cover create/rename/delete outlines, Markdown/paste append, node edits/moves/indentation/deletion, batch `apply_edits` (dryRun/idempotency/expectedVersion), and history list/restore. Writes route through the app's storage/live outline session and sync, with expected-version conflicts, pre-write checkpoints and limits.
- **OAuth:** `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server` discovery, authorization-code + PKCE S256, refresh-token rotation and RFC 7591 dynamic client registration. Gemini CLI and hosted clients can be configured from **Settings → MCP server → OAuth clients** (including custom redirect URIs).
- **Auth & tokens:** MCP clients send `Authorization: Bearer aum_…`; tokens are created/revoked in Settings → MCP server (or `/api/mcp/tokens`), stored hashed in Postgres, and scoped only to the MCP endpoint. The app host connection uses the normal sync session/device auth.
- **Settings → MCP server** (desktop, Android and web): online/offline app connection status, endpoint URL, write toggle, token create/revoke, and copyable client configs for HTTP transport. See [`docs/mcp.md`](docs/mcp.md) for protocol details, tool semantics and limits.

---

## 🗺️ Project layout

```text
src/                     React + TypeScript frontend (model, store, search, sync, webStorage, mcp, ui)
src-tauri/               Rust desktop shell: persistence, keychain, HTTP, Tauri plugins, background updater
src-tauri/gen/android/   Committed Tauri v2 Android project (com.auoutline.app)
sync-server/             Go API + CLI, Postgres migrations, blob store, auth/account, sync protocol, tests
src/ui/WebShell.tsx      responsive web shell
public/screenshots/      product screenshots used by the README and web landing page
Dockerfile, compose.yaml, .env.example, deploy/   web + sync server + Postgres + VPS/Caddy deploy
scripts/                 benchmarks, sync test harness, updater release manifest generator
tests/e2e/               Playwright end-to-end tests
docs/                    plan.md (architecture/milestones) and mcp.md
```

---

## 🧪 Testing

| Suite | Coverage |
|---|---|
| `pnpm test` | **288 Vitest tests** (41 files): model/store/CRDT, persistence/history, search, tags/mirrors, private people document/mention parser/queue, sync engine/merge/deletion/crypto/background/transport/auth client, live presence/reconnect, public share snapshots, highlighting, Markdown/TeX/MathJax, checkboxes, routing/importers/reminders, MCP server + online host |
| `pnpm test:go` | Go sync server tests: auth/roles, rate limits, blobs, admin APIs, accounts/sessions/password/delete, cursor sync, snapshots/tombstones, public node share ACL/quota/cleanup, owner-only people document sync/quota/cleanup, online MCP tokens/host relay/Streamable HTTP gateway, static/security; Postgres integration with `TEST_DATABASE_URL` |
| `pnpm e2e` | **94 Playwright tests** (23 files): editing/keymap, node pages, MathJax, reload/storage, Web Locks, landing/login/sign-up, home screenshots, writing fonts, account settings, admin dashboard/roles, mobile drawer/tree/header menu/edit bar, kanban board/tasks list, private people directory/@ mentions/rename/delete/multi-device sync, search, mirrors/backlinks/tags, history, IME, realtime sync, offline/online conflict merge + checkpoint, bidirectional delete propagation, shared-outline presence/cursors/roles, public node links, devices/revocation, E2E encryption, background sync, accessibility and responsive checks |
| `pnpm bench` | 100k-node gates: load ≤ 1.5 s, flatten ≤ 300 ms, collapse ≤ 5 ms, search ≤ 100 ms, RSS ≤ 500 MB (`bench:10k` in CI) |
| Rust tests | **10 tests**: framed logs, shared MCP fixture parity, path/URL validation, keychain and settings/sync state |

<div align="center">

---

**🗂️ au-outline** — think in trees, own your data.

<sub>Made with 🦀 Rust + ⚛️ React + 🧩 Loro</sub>

</div>
