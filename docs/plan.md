# Plan: outline notes app (`au-outline`)

Desktop + web + Android, local-first outline editor in the spirit of Workflowy / Dynalist.
Rust + Tauri v2 desktop and Android shells and React + TypeScript UI. The v0.2.x web client
is served by a first-party self-hosted sync server (Go + Postgres metadata +
filesystem blobs; prebuilt Linux server tarballs + systemd/host PostgreSQL/Caddy
for small VPS or Docker Compose); the earlier v0.1.x Cloudflare Worker/R2 sync stack
was removed and remains only as implementation history below.

Optimisation targets, in order:

1. Typing, collapse, indent, move feel instantaneous (handler ≤ 8 ms, paint within a frame).
2. Startup to editable outline in well under a second.
3. 100k-node outlines stay smooth to scroll, edit and search.

All numbers below are **budgets**; rows marked measured were verified on this machine
(Windows 11, Node 26, Loro 1.21.3) by `pnpm bench` / the startup timer.

## Non-goals for v1

- Real-time multiplayer, cursors, sharing, permissions.
- iOS native app. Android is implemented with Tauri v2 (see "Android app"); the web client also keeps its responsive mobile layout (outline drawer, compact mobile header/menu).
- Plugins, attachments, images, rich-text editing (text is plain; inline markdown rendering is planned in M6).
- Backlinks, mirrors, tags/filters, drag-and-drop reordering, multi-row selection (scheduled in M6–M7).
- Reminder notifications, date pickers, recurring rules, timezone/locale parsing (scheduled in M6); inline highlighting itself landed in M5.
- Change history UI / per-node versions (scheduled in M7).
- iOS. Targets: Windows 10/11, macOS, Android (Tauri v2, API 24+). Linux best-effort, untested.

Defaults chosen at v1 (historical where superseded): Windows is the primary desktop
platform; end-to-end encryption is implemented; the self-hosted web server replaces
the original single-token sync auth with open self-service signup (plus admin CLI accounts); no app name
beyond the repo name.

## Decisions

| Area | Choice | Why | Rejected |
|---|---|---|---|
| Shell | Tauri v2 | Small binary, native file/keychain access, system WebView | Electron (size, memory), egui/native (slower UI iteration, worse text input/IME) |
| UI | React + TypeScript + Vite, strict TS | Fast to build, huge ecosystem; perf comes from architecture, not framework | Svelte/Solid (marginal gain, less familiar) |
| CRDT | **Loro** (`loro-crdt` 1.21.3, wasm) — switched from Automerge in M1 | Automerge 3.6 failed the M1 gate hard: 100k-node `load` 5.7 s, RSS 1.45 GB. Loro: 0.9 s, 355 MB, UTF-16 text offsets, `UndoManager`, snapshot + incremental update blobs for sync/log. Original reason to pick a CRDT stands: mergeable offline edits, one binary format for persistence and sync. Browser build: Vite aliases `loro-crdt` → `loro-crdt/web` (dev alias skipped under Vitest), `src/crdt.ts` initialises the emitted `.wasm` asset before first use; prod CSP allows `'wasm-unsafe-eval'` | Automerge (failed gate), hand-rolled op log + LWW (move/edit conflicts), Yjs (no persistent binary save, needs provider model) |
| Where the CRDT runs | In the frontend: Loro doc on the main thread for edits; plain JS mirror `OutlineState` updated from Loro map diffs (one path for local and remote changes); background-warmed JS text cache for search; Worker load/merge split still deferred | Loro's per-node container reads cost ~10–30 µs each (100k-node traversal 2–6 s), so structure lives in root maps read in one bulk call and is mirrored in JS; text stays in LoroText and is read per visible row / bulk handles for search warming | CRDT in Rust (every keystroke over IPC), walking LoroTree/containers per render |
| Rust's job | OS integration only for the desktop shell: outline files (atomic + append log), sync HTTP, keychain, single-instance, menus; the web shell bypasses Rust entirely | Thin, replaceable shell; all app logic in TS where it is testable in Node | Business logic in Rust |
| Sync transport + secrets | Desktop: Rust `sync_http` (`reqwest` with `native-tls`) with a device token in the OS keychain via `keyring`. Android: same `sync_http` command with `reqwest` `rustls-tls` (no OpenSSL cross-build) and secrets wrapped by an Android Keystore AES-GCM key via a small Kotlin JNI bridge (`AndroidBridge.kt`); if keychain reads fail the app still starts local-only with a warning. Web: same-origin `fetch` with an `HttpOnly; Secure; SameSite=Lax` session cookie; no sync token in JS | Tokens stay out of page storage; same-origin web avoids CORS. `native-tls` chosen on desktop because `rustls`/`ring` needs clang on this Windows ARM machine, while Android cross-compiles cleanly with rustls | Browser bearer token in localStorage/JS, CORS across origins, token in a local file |
| Android client (implemented) | Committed Tauri v2 Android project (`src-tauri/gen/android`, package `com.auoutline.app`, minSdk 24, compile/targetSdk 37) reusing the desktop local-file core; Android user agent routes the Tauri app through the mobile `WebShell` (drawer, touch editing bar above keyboard, overflow menu); JNI `AndroidBridge` provides Keystore secrets, SAF `content://` import/export with display-name lookup, and VIEW intents for links; edge-to-edge insets/IME padding handled in `MainActivity`; single-instance and window-state are desktop-only; the online MCP host connects to the sync server from Android as well (Settings → MCP server visible when signed in); signing via gitignored `keystore.properties` or `AU_OUTLINE_KEYSTORE_*` env vars | One Rust/TS core and one CRDT schema on phone; native keystore and SAF file pickers without JS secrets or filesystem paths; mobile shell already covers small screens and touch; avoids desktop-only plugins/binaries failing the Android build | Forked Android UI/data model, plaintext token files, JNI-free localStorage secrets, shipping the Bun MCP sidecar on Android |
| Local store | Desktop: files under app-data dir (`snap.loro` + framed append-only `log.bin`, same update format as sync). Web: IndexedDB `OutlineStorage` storing binary snapshots/records directly, with Web Locks single-writer leases and a bounded unload journal | Keeps local-first CRDT storage independent of the server; avoids the localStorage quota/base64 fallback | SQLite for local outline files, localStorage for production web data, rewriting one JSON blob per save |
| Sync (v0.1.x history; removed) | Cloudflare Worker + R2 blob API with optional D1/GitHub OAuth | Shipped v0.1.x releases; removed from the tree in the v0.2.0 cutover and kept as history | Cloudflare dependency |
| Web client (implemented) | Same React/TS/Loro core as a static SPA served same-origin by the sync server, with a distinct responsive web shell (`WebShell`: branded header, mobile header actions/More menu under 640px, desktop toolbar, slide-in outline drawer under 900px), home/sign-up/login gate, account centre (username, password, sessions, desktop devices, delete account) and mobile layout; platform adapter swaps Tauri IPC for IndexedDB, cookie sessions, dynamic-imported dialogs/downloads and a memory-only E2E key; the online MCP host/Settings panel work in the web app while signed in, desktop UI is untouched | Reuses model/editor/search while the web surface gets mobile-first chrome and account controls desktop doesn't need; no CORS and no JS-readable sync token; remains local-first offline | Forked web app, localStorage production storage, browser MCP sidecar, reusing desktop chrome for mobile web |
| Sync server + database (implemented) | First-party Go `sync-server/` (`cmd/au-outline-sync` + internal packages; serves SPA + `/api/*`): Postgres metadata/cursors/auth, filesystem blob volume for opaque update/snapshot frames, open signup, account/session/device management, Argon2id passwords, rate limits, streaming uploads with quota/blob cleanup, Docker Compose (`db` + `app` + optional Caddy), optional direct TLS cert/key | Replaces the TypeScript/Bun prototype and Cloudflare Worker/R2/D1/GitHub OAuth; hardened for direct public exposure; transactions/constraints fit cursor + idempotency; single static binary; single-node Docker deployment; Loro hierarchy stays client-side | Cloudflare/R2, MongoDB (document model does not fit opaque CRDT blobs; hierarchy is in Loro, 16 MB doc cap vs 100k nodes), SQLite for multi-instance web service, storing 20 MB snapshots in `bytea`, keeping the unhardened TS server |
| Search | In-memory substring scan over a lazily warmed JS text cache on the main thread (`src/search/search.ts`) | 100k strings scan in 16–21 ms measured (below the 100 ms budget); Loro text is bulk-read once through `text.entries()` (individual `getText` after commits is ~20× slower), cache updated from text events. Worker deferred in M4: it would need the same cache plus structured-clone/message sync for no visible gain at this size | Web Worker search (revisit if scan exceeds budget or cross-outline search lands), SQLite FTS (cross-outline search is v1.1) |
| State in React | Tiny external store + `useSyncExternalStore`: `structureVersion` for the row list, `nodeVersion(id)` per row | Built into the store (no state library). Text edits bump one node only; structural changes bump the list | Redux/Zustand doc copies (payload size, re-render fan-out) |
| Virtualized rows | `@tanstack/react-virtual` with dynamic measurement (auto-growing textarea) | Handles variable row heights, overscan, scroll-to-index out of the box | Hand-rolled variable-height windowing |
| Editor | One focused `<textarea>` per outline (auto-grow, local buffer, commit after 300 ms idle / blur / action); other rows plain text | One place for caret/IME/clipboard logic; a typing burst becomes one splice commit and one undo step | contentEditable every row |
| Node pages | Store zoom extended with `zoomChildrenOnly` (page root shown as title header; rows are its children at depth 0), hash routes `#/outline/{id}/node/{nodeId}`, breadcrumb/title header and browser history/popstate sync | Reuses the existing zoom/row-cache/keymap path; deep links, reload and back work; large nested lists focus on one subtree without ancestor indentation | Separate CRDT page documents (duplication/drift), in-memory-only zoom |
| Settings | Full-screen sectioned view (`Sync`, `Encryption`, `MCP server`, `Maintenance`) with left nav; only the active panel is mounted/scrollable; Back/Esc and focus trap preserve prior behavior | Avoids an endlessly scrolling modal; each task has its own focused screen; responsive horizontal nav on narrow windows | Stacked scrolling modal, multiple modal pages |
| Windows installer lifecycle | Superseded in M12 when the desktop stdio MCP sidecar was removed: NSIS `installerHooks` (`NSIS_HOOK_PREINSTALL`/`PREUNINSTALL`) and WiX `KillMcpSidecar` fragment were deleted with the sidecar; installers no longer ship `au-outline-mcp.exe` | Online MCP has no sidecar process holding installer files; removes Bun cross-build/installer hook maintenance and shrinks Windows/Linux artifacts | Keeping sidecar hooks for a removed binary |
| Desktop auto-update | Tauri updater plugin as a desktop-only Rust dependency (`native-tls`), configured with the GitHub Release `latest.json` endpoint and minisign public key; a background task checks 15 s after startup and every 30 min, then automatically downloads, verifies, installs and relaunches. Release builds set `createUpdaterArtifacts: true`; the workflow requires the `TAURI_SIGNING_PRIVATE_KEY` secret, publishes `.sig` files for Windows NSIS/MSI and Linux AppImage/deb, and generates `latest.json` (platform-specific plus fallback keys). Debug builds skip the updater; web and Android have no in-app updater | Desktop users receive published fixes without manual downloads; signed manifests prevent tampered binaries; Android ships through its APK/Play flows and web is served centrally; background Rust task avoids frontend startup cost and capabilities | Manual update checks/UI, Electron-style delta updates, unsigned updates, updating web/Android in-app |
| Math rendering | MathJax 3 (`mathjax-full` source modules, `liteAdaptor`, TeX→SVG, `html` package excluded + SVG sanitization), lazy dynamic import and cache | Self-contained offline SVG under the Tauri CSP with no network/font fetch; lazy chunk keeps startup unaffected | KaTeX/remote CDN (user asked MathJax; offline requirement) |
| Task checkboxes | Leading Markdown `[ ]` / `[x]` markers in node text render as square checkboxes on idle rows, page titles and the focused editor; the editor shows only the task body while checkboxes stay clickable/visible and typing a leading `[ ] ` converts live; click or `Ctrl/Cmd+Shift+Enter` toggles by minimal text splice (prefixes `[ ]` when absent); checked rows are muted/struck | User rejected the glyph-based tri-state todo status control as visually noisy and requires checkboxes to remain visible while editing; text markers keep CRDT sync, undo, history, search, import/export and MCP text tools; no extra map/schema | Boolean CRDT map + new MCP mutation |
| Progress/horizon chips | Optional CRDT maps `progress` (`todo` / `doing` / `done`) and `horizon` (`now` / `later`); compact text chips on rows and page titles cycle on click (unset → next → … → unset), are hidden until row hover/focus when unset and always visible once set; undoable; exposed in MCP reads; Kanban includes only rows with progress assigned (TODO/DOING/DONE); Tasks includes rows with progress or horizon assigned (TODO/DOING/DONE/NOW/LATER) and excludes rows with neither | Keeps TODO/DOING/DONE plus NOW/LATER without noisy glyph/placeholder controls; separate maps keep both axes independent; no extra text pollution | Embedding status words in node text, single combined status enum (loses independent progress/horizon), always-visible chips for every unset row |
| Hierarchy banking line | SVG overlay inside the outline canvas connects the focused row's bullet upward through rendered ancestors to its top-level root ancestor with a 1px accent stair-step line; recomputed on focus, virtualizer range, scroll and resize; hidden during search/drag | Makes the focused row's place in a deep hierarchy obvious without changing indentation or adding breadcrumbs to the writing surface; keeps DOM rows untouched and pointer-events off | CSS-only indent guides that vanish on row backgrounds, permanent rail lines on every row, breadcrumb duplication |
| Row controls / banking motion | Drag handles bank in from the left on hover/focus, controls get paper-well hover/active backing, collapse chevrons rotate 90°, and dragged rows lift/bank (translate + subtle rotate + shadow); reduced-motion collapses transitions | Makes drag/collapse affordances legible without adding chrome; the tilt/lift communicates dragged state and row controls feel physically attached to the ruled page | Static icon swap, text buttons, always-visible handle clutter |
| Inline tags | `#tag` tokens are parsed alongside rich text, rendered as clickable accent-wash chip buttons on idle rows and page titles (never inside code/math/URL fragments), and clicking filters search with `tag:<name>`; focused rows keep raw source | Makes the existing tag parser/filter/tag-chip bar discoverable and actionable on the writing surface; keeps plain text as the CRDT source; `#today` stays a tag instead of a date | Separate tag CRDT map, tag-editing widget per row, suppressing tags inside Markdown |
| People directory + mentions | One owner-only account-scoped Loro document (`people` mergeable maps per random `p_…` id + permanent `tombstones`) synced via separate `/api/people` resources; mentions encoded in outline text as `@[Escaped Name](au-person:p_…)` (opaque id + display fallback); durable local `(person, outline)` propagation queue for renames/deletes with minimal CRDT splices; People opened from the More menus, never the sidebar; E2E wrapper reused when enabled | Keeps private contact fields out of shared outlines/MCP/URLs while letting collaborators see a readable fallback; Loro field maps merge independent offline edits and tombstones stop stale resurrection; opaque ids cannot fetch profiles without account auth; server row per user id makes singleton discovery atomic | Hidden regular outline, embedding email/phone in mention text, per-outline profile copies, JSON blob LWW replacement, sidebar directory |
| Theme palettes | One neutral paper/ink token base per mode (light #f6f6f7/#ffffff/#111114, dark #0e0f12/#17181d/#f4f5f7) plus vibrant accent families (`red` default #e11d2e/#ff4d5a, `blue` #1d5bff both modes, `purple` #7c3aed/#a855f7, monochrome `grey`) selected via `data-palette` + `data-theme` (8 combinations); persisted as `palette`; switchable from sidebar footer and Settings → Appearance; primary text ≥17:1, muted ≥7.1:1, accent button contrast ≥4.7:1 | User asked to remove warm/tinted backgrounds, set blue to #1d5bff, and make red/purple vibrant; neutral base keeps reading surfaces calm while accents stay saturated | Full palette tinting (paper/ink/rules per family), CSS filters |
| Sidebar redesign | "Index ledger": no masthead icon or program wordmark, ink-filled New outline button, Index header with zero-padded count, numbered outline entries in prose face, selected paper band + accent-tinted ring, hover/focus delete control, bottom palette footer with split light/dark swatches; responsive 164px compact mode | Replaces the plain wordmark/underline/list with a legible index that matches the ruled-page world and puts the new palette control where outlines live; user asked to remove the sidebar program name and top icon | Keeping old square-detent list, moving outline list into a modal |
| Visual direction | "Reference-setting ruled page": paper, ink and one rubric accent in four tonal families (blue/grey/red/purple, each light/dark), serif prose rows/titles (system Sitka/Charter stack) with system-sans chrome, index-ledger sidebar, hairline left rail, bracket focus marks, authored SVG icons, square checkboxes; see `PRODUCT.md` and `DESIGN.md` | Writing-first identity for an Operate-mode tool; the rail, focus brackets and numbered sidebar index are the signature moves; all palettes derive from the desk scene | Default neutral Workflowy-like chrome, color-handled dashboard look |
| Tooling | pnpm, Vite, Vitest, Playwright, `tsc --noEmit`, clippy/fmt/test, Go 1.24 + Postgres + Docker Compose for `sync-server/`; Docker test harness starts disposable Postgres + Go server; no Cloudflare/wrangler | Standard; Docker makes the self-hosted web + sync stack reproducible and exercises the real Go server/Postgres SQL | Keeping the PGlite/TS server harness after the Go rewrite |
| Export dialog | `tauri-plugin-dialog` save dialog + `write_text_file`; web fallback uses `<input type=file>` / Blob download (File System Access optional) | Native save path on desktop; same import/export behavior in browser | Hard-coded Downloads path, native filesystem paths in web |
| Styling | Plain CSS with custom properties, light/dark | No runtime cost | CSS-in-JS |
| CSP | Strict `csp` for production; separate `devCsp` allows Vite HMR / React refresh inline code in dev only | Prod stays locked down; dev works without `csp: null` | `csp: null` everywhere |
| MCP server (online, supersedes M9–M10 sidecar) | Sync server hosts MCP Streamable HTTP at `/api/mcp` (per-user hashed `mcp_tokens`, migration v5) and relays JSON-RPC over an authenticated per-user app WebSocket (`/api/mcp/host` with 30 s single-use tickets); the running desktop/Android/web app hosts the official TypeScript MCP SDK server, read service and mutation operations against app storage/live outline sessions and sync; writes opt-in (`mcpAllowWrites`); Settings panel shows online status, token and OAuth client management, and HTTP client configs; OAuth 2.1/PKCE, discovery, dynamic registration, custom redirect URIs | Replaces the desktop-only stdio sidecar/loopback bridge/installer hooks: keeps Loro, E2E keys and plaintext outlines in the app, exposes MCP from every app surface including Android/web, preserves one tool implementation, removes 140–160 MB sidecars and per-platform sidecar builds | Desktop stdio sidecar, loopback `mcp-bridge.json`/outline locks, Rust reimplementation of Loro schema/mutations, server-side decryption of E2E blobs, GET SSE streams |

## Architecture

```mermaid
flowchart LR
  subgraph Desktop["Tauri desktop app (one per device)"]
    UI["React UI<br/>virtualized rows"] <--> Store["Outline store (TS)<br/>LoroDoc + OutlineState mirror"]
    Store <--> ModelWorker["Web Worker<br/>load / merge / search"]
    Store <--> Persist["Rust commands<br/>snap.loro + log.bin (atomic)"]
    Store <--> Sync["Sync engine (TS)<br/>cursor push / pull / snapshots"]
    Sync <--> Net["Rust sync_http + keychain<br/>device bearer token"]
  end
  subgraph Browser["Web SPA (same origin; IndexedDB)"]
    WUI["React UI + Loro store"] <--> WPersist["IndexedDB OutlineStorage"]
    WUI <--> WSync["Sync engine (shared transport)"]
  end
  subgraph Server["First-party sync server (Docker)"]
    API["Go process<br/>static SPA + /api/*"]
    PG[("Postgres<br/>users, sessions, devices,<br/>outlines, cursors, tombstones")]
    Blobs[("Blob volume<br/>opaque updates + snapshots")]
    API <--> PG
    API <--> Blobs
  end
  Net <-->|"HTTPS cursor API<br/>bearer device token"| API
  WSync <-->|"same-origin fetch<br/>HttpOnly session cookie"| API
```

People document (one per account, never an outline):

```
people     root map:  personId → mergeable map { name (JSON {value, opId, deviceId, previous, updatedAt}), email, phone, designation, relation, notes, createdAt, updatedAt }
tombstones root map:  personId → JSON { name, deletedAt, opId, deviceId }   (permanent suppression)
meta       root map:  version → 1
```

Mention source in `text` is `@[escaped display name](au-person:p_<random>)`; contact
fields live only in the private people document. The Markdown parser emits mention
segments only outside code/math/link labels, and plain exports reduce them to
`@Display Name`. The local queue is stored per account alongside local people state
and retries under `BackgroundSync.runExclusive`; it is never uploaded.

The open outline and the active account people document are in memory. The first-party server validates auth and orders
opaque update/snapshot frames per outline; the outline hierarchy stays inside the
client-side Loro document and is never queried in Postgres (or a document DB). The old
Cloudflare Worker + R2 path from v0.1.x was removed at the v0.2.0 cutover.

## Data model

The outline hierarchy lives in the client-side Loro document below, not in the sync
database. `sync-server/` stores opaque update/snapshot frames in a blob volume and
metadata/cursors in Postgres; if server-side hierarchy queries are ever needed, derive
a relational `outline_nodes` projection and use recursive CTEs, not MongoDB.

One Loro document per outline:

```
meta   root map:  title → string
nodes  root map:  nodeId → { parentId, rank, collapsed, deleted }   (plain map value, LWW per node)
text   root map:  nodeId → LoroText                                  (char-level merge, UTF-16 offsets)
```

The app reads structure from a plain JS mirror (`OutlineState`: `Map<nodeId, NodeState>`
plus sorted live-children buckets), fed by Loro map diff events. The mirror is rebuilt
from `nodes.getShallowValue()` on load and updated incrementally by events for local
and remote changes alike — events are the only writer. Text is never mirrored; it is
read from `text.get(id)` for the visible rows.

Rules:

- **IDs**: UUIDv7, generated on the client. (`createdAt` dropped: the id carries time.)
- **Order**: siblings sorted by `(rank, id)`. `rank` from `fractional-indexing`
  (`generateKeyBetween`). Concurrent inserts in the same gap compute the same rank;
  the `id` tie-break keeps every replica in the same order. When a new key would
  exceed 64 chars, or neighbours already share a rank, all siblings get evenly spaced
  keys in the same commit; concurrent rebalance still resolves deterministically.
- **Tree invariants** are *derived*, not stored: the visible tree is computed from
  `parentId` + order. Concurrent moves can create cycles (`A` moves `X` under `Y`,
  `B` moves `Y` under `X`) or orphans (parent deleted concurrently). Flattening treats
  a missing/deleted parent as top level and breaks a cycle at its lowest-id node at
  top level (others keep their declared parent), without rewriting the doc. Same
  deterministic result on every replica; covered by tests.
- **Delete** (`removeNode`): `deleted: true` on the node plus children reparented to
  the node's parent at the same position (ranks between the node and its next
  sibling), all in one commit. Tombstones stay (prevents resurrection); GC deferred.
- **Edit semantics** (Workflowy-like):
  - `Delete` key (`deleteForward`): a node with live children and non-empty text has
    its text cleared first (children stay under it); otherwise the node is removed and
    its children promoted into its place.
  - `Backspace` at caret 0 (`backspaceAtStart`): with a previous row in expanded order,
    the node's text is appended to that row and the node is removed with its children
    promoted to its parent (same as removeNode); on the first row it clears the text.
  - Enter splits at caret: remainder becomes a new sibling. Shift+Enter inserts a
    newline inside the node.
  - Cut (`removeSubtree`): tombstones the node and every live descendant (no children
    promoted) so the pasted copy is the whole removed subtree.
  - Paste: a subtree from our clipboard MIME, or multi-line plain text (distinct
    leading-whitespace widths, tab = 4 columns, map to depths), is inserted as siblings
    after the focused node; new ids are allocated so pasting inside the same outline
    never collides. Single-line plain text pastes natively at the caret. Copy/cut with
    an empty selection puts the subtree JSON (`application/x-au-outline-subtree`) and
    Markdown (`text/plain`) on the clipboard; a partial text selection copies plain text.
- **Undo/redo**: Loro `UndoManager` per outline, `mergeInterval: 0`, one `doc.commit()`
  per user action (typing burst = one commit as above). It undoes only this peer's
  commits, never imported remote changes. Collapse is part of the undo stack: Loro
  1.21.3's `excludeOriginPrefixes` and `pause()/resume()` were both observed to corrupt
  the undo stack around an excluded commit, so don't use them. Clicking a collapse
  triangle refocuses the active editor afterwards so keyboard undo keeps working.
- **Text editing**: the focused row's textarea keeps a local buffer. Input updates it
  locally and schedules one commit (`setText` → minimal splice) 300 ms after the last
  input, on blur, or before any key action (Enter/Tab/move/undo/copy). One typing burst
  is therefore one commit and one undo step. During IME composition nothing is
  committed; `compositionend` schedules it. LoroText offsets are UTF-16 (same as
  textarea selection), so no code-point conversion. `diffText` computes the minimal
  single splice, guarded so neither boundary splits a surrogate pair; `editText` clamps
  positions the same way. External changes to the focused node (undo/redo, remote)
  replace the value and restore the caret by diff offset when the buffer is clean.
  Concurrent edits in one node merge per character run (both kept).

## Performance strategy

| Path | Budget | Mechanism |
|---|---|---|
| Cold start → editable outline | ≤ 500 ms warm, ≤ 1 s cold. **M0 measured (release, Windows 11):** shell interactive 295 ms warm / 768 ms first launch of a fresh build; JS 68.8 KB gzip. **M2 measured (release, Tauri + WebView2):** first launch of fresh build `interactive` +392 ms, `outline_ready` +453 ms; warm launch `interactive` +307 ms, `outline_ready` +375 ms. **M3 measured (release, Tauri + WebView2, sync configured):** warm launch `interactive` +357 ms, `outline_ready` +416 ms; fresh-build first launch `outline_ready` +1254 ms. **M4 measured (release, Tauri + single-instance/window-state plugins):** warm launch `interactive` +377 ms, `outline_ready` +406 ms. **M6 measured (release smoke):** interactive +463–623 ms, `outline_ready` +543–707 ms across three runs (one slightly above the 500 ms warm target under load; recheck on a quiet machine). Bundle 132 KB JS gzip + 2.5 MB wasm (1.05 MB gzip; 2.9 KB CSS gzip) | Skeleton paints from inline CSS; `initCrdt()` loads the wasm asset, then keychain read + `index.json` + outline open happen before `outline_ready`; sync starts after `outline_ready`; search warming and reminder scans are scheduled after first paint |
| Open 100k-node outline | ≤ 1.5 s (M1 gate). **Measured:** 881–1054 ms narrow / 908–917 ms wide across runs (fresh process, `OutlineStore.load`: `fromSnapshot` + bulk `nodes.getShallowValue()` + mirror) | Snapshot `fromSnapshot` ~70 ms; one bulk map read (~680 ms); mirror build |
| Flatten 100k rows | ≤ 300 ms (M1 gate). **Measured:** 103–180 ms narrow / 80–118 ms wide across runs; after load the store patches rows incrementally and rarely re-flattens | Cycle/orphan pass + DFS from the JS mirror (no CRDT handle walks) |
| Keystroke → paint | ≤ 8 ms handler. **Measured:** text edit incl. commit+events 0.7–1.1 ms at 100k (bench `edit/op`); the DOM handler only updates the local textarea buffer, committing one splice after 300 ms idle | No IPC on the edit path; per-node subscription re-renders only the focused row; persistence debounced on top |
| Collapse / expand | ≤ 5 ms (bench gate, `collapse` column). **M2 measured:** 2.5–2.8 ms narrow (largest subtree ≈ 10k visible rows, collapse + expand average) / 0.1 ms wide | Incremental row cache: collapse splices the visible descendants out; expand walks the JS mirror to rebuild them; parent `hasChildren`/`collapsed` flags patched in place |
| Indent / outdent / move | ≤ 10 ms. **M2 measured (incl. row cache patch):** move 0.1–1.1 ms, insert 2.1–2.7 ms at 100k (bench `move/op`, `add/op`, each includes Loro commit + row patch) | Move captures the subtree block before commit and re-inserts the same rows at the new position with depth delta; sibling insertion into sorted bucket |
| Search (100k nodes) | ≤ 100 ms after 120 ms debounce (bench gate, `search` column). **M4 measured:** 16–21 ms per query over warmed cache (narrow 20.9 ms / wide 15.6 ms); **M6 measured:** 16.9 ms narrow / 17.6 ms wide (structured filter path allocates no per-row closures; cache warm 786–805 ms); background cache warm 823 ms narrow / 733 ms wide (one bulk `text.entries()` pass + chunked `toString`; no startup-path change) | `OutlineSearch` mirrors texts into a plain JS map in 2000-row chunks after first paint; text-change events refresh touched ids; structure changes refresh ordering/missing entries; `has:reminder`/`due:` parses only rows containing `!`. Bulk handles via `store.textHandles()` avoid Loro's slow post-commit individual `getText` path |
| Sync merge of remote batch | ≤ 50 ms typical | `doc.import` on the main thread for now (Worker split deferred), events update mirror once, push changed row versions to UI |
| Crash durability | lose ≤ 1 s of typing. **M2 verified in the real Tauri app:** typed a row, waited for save, typed ` CRASH`, force-killed the process (`Stop-Process -Force`), relaunched → saved rows restored, no corruption, status `Saved locally`. Max unsaved tail = 300 ms text commit + 500 ms save debounce | Loro update blobs appended to `log.bin` (fsync each append) on 500 ms debounce, on row/title blur, on `beforeunload`/hidden; framed records with CRC so a torn tail is discarded; snapshot replay is idempotent |
| Memory, 100k nodes | ≤ 500 MB. **M1–M3 measured:** 340–361 MB narrow / 312–358 MB wide across runs. **M4 measured (incl. warmed search text cache):** 402.7 MB narrow / 416.5 MB wide. **M6 measured:** 462 MB narrow / 417 MB wide | Fresh process per fixture in `pnpm bench`; cache holds 100k JS strings (~5 MB text + Map/string overhead); still < 500 MB gate |

Rendering:

- `rows: Row[]` is the flat list of currently visible rows (respecting collapse +
  zoom root). The store maintains it incrementally: insert/split splice new subtree
  rows, collapse splices descendants out, expand walks the mirror to rebuild them,
  remove/merge lift descendants by one depth level, moves re-insert the captured
  subtree block at the new position, cut splices the whole block. Undo/redo, import
  and zoom invalidate the cache (lazy full `flattenRows`); any tree anomaly (cycle or
  orphan from concurrent moves) also forces the full flatten path. Random-op tests
  compare the incremental list against a fresh flatten after every operation.
- The store bumps `structureVersion` only when the row list changes and
  `nodeVersion(id)` for touched nodes. OutlineView subscribes to structure; each Row
  subscribes to its node, so typing re-renders one row and scrolling allocates only
  newly visible rows.
- `@tanstack/react-virtual` renders the viewport + overscan with dynamic measurement;
  the focused row auto-grows a single `<textarea>`; non-focused rows render plain
  text with `white-space: pre-wrap`.
- Focus lives in OutlineView (`focusedId` + `caretRef` request, consumed on editor
  mount; not cleared so React StrictMode's double-effect re-applies the same caret).
  Arrow keys remember the caret column across rows.

Startup sequence (M4, main thread — the load/search Worker split remains deferred until needed):

1. Rust creates the window visible immediately; HTML paints the background skeleton.
2. JS bundle boots (`webview_boot`), React mounts the shell (`react_mounted`), first paint (`interactive`).
3. `initCrdt()` loads/instantiates the wasm asset; `settings_read` + `sync_token_read` →
   sidebar list from `index_read`; `outline_open(lastId)` → snapshot + log records →
   `OutlineStore.load` + imports → rows; `outline_ready` is logged.
4. First row is focused. Sync engine starts after this: initial `syncNow` pushes
   pending local ops and pulls remote changes; merges arrive as diffs.
5. OutlineView schedules background search warming (`OutlineSearch.start()`), which
   bulk-reads text handles and fills the search cache in 2000-row chunks; first
   Ctrl+F falls back to synchronous warm if needed.
   **M3 measured (release, Windows 11, real Tauri + local sync server):** second
   (warm) launch `interactive` +357 ms, `outline_ready` +416 ms; cold build first
   launch `outline_ready` +1254 ms.
   **M4 measured (release, Windows 11, with single-instance + window-state):** warm
   launch `interactive` +377 ms, `outline_ready` +406 ms.

## Local persistence

App data dir (`%APPDATA%/com.auoutline.app/` on Windows):

```
index.json                 { version: 1, outlines: [{ id, title, updatedAt }], lastOpenedId, hiddenRemoteIds? }
outlines/{id}/snap.loro    Loro snapshot `export({mode:"snapshot"})` (created with the outline; atomic tmp + fsync + rename)
outlines/{id}/log.bin      append-only records: u32 LE len | u32 LE crc32 | Loro update bytes `export({mode:"update", from})`
outlines/{id}/sync.json    M3 sync state: deviceId, own seq, lastPushedVV, per-device frontier, snapshot pointer/etag, index etags/seqs, shard counters
settings.json              { version: 1, syncUrl, deviceId } — never contains the token
startup.log                append-only startup stage log, one block per launch (t=0 is process `main`; `main` line itself only reaches stdout)
token                      OS keychain entry (service "au-outline", account "sync-token"); never in files/logs
```

Implemented in M3 (`src-tauri/src/net.rs`, `keychain.rs`, `src/settings.ts`, `src/sync/`):
- `sync_token_read/write/delete` use `keyring`; `settings_read/write` and
  `outline_sync_read/write` are atomic JSON files; `sync_http` is the only network
  path (GET/PUT, 20 s timeout, 64 MB response cap, https enforced except localhost,
  ETag/If-None-Match passthrough, error bodies returned for messages).
- The old browser-localStorage fallback in `src/ipc.ts` was removed; `ipc.ts` now only
  records startup marks outside Tauri. The web client uses `WebStorage` (IndexedDB)
  plus same-origin cookie auth and `sync-server/`.

Implemented in M2 (`src/persistence.ts`, `src-tauri/src/files.rs`):

- Open: `outline_open(id)` returns snapshot + parsed records (Rust stops at the first
  short/CRC-bad record); JS loads the snapshot with `LoroDoc.fromSnapshot`, imports each
  record, and stops at the first record `import` rejects.
- Save: each outline has an `OutlineSession`. Store change → 500 ms debounce → if
  `hasChangesSince(lastVersionVector)` append one update blob (fsync per append); the
  version vector captured for the exported bytes only advances after the append
  succeeds, so a failed write is retried and edits made while an append is in flight
  stay pending instead of being skipped. Immediate flush on row/title blur,
  `beforeunload`/`pagehide`, hidden tab and Tauri close request (close is prevented
  until the active row buffer, outline append and pending index write finish, then the
  window is destroyed). Flush starts immediately when no save is running so the
  browser localStorage fallback writes synchronously before reload; index writes are
  serialised and flushed on the same hooks. (Note: an "empty" Loro update export is
  ~22 bytes, so change detection compares version vectors instead of relying on
  `bytes.length`.)
- Compact: every 1000 records or 4 MB → `export({mode:"snapshot"})` written atomically
  as `snap.loro`, then `log.bin` truncated. Replaying a leftover log over the new
  snapshot is idempotent, so a crash between the two steps loses nothing. 100k-node
  snapshot export is ~220–250 ms; typical documents are milliseconds.
- Commands: `outline_open`, `outline_append`, `outline_compact`, `outline_delete`,
  `index_read`, `index_write`, `write_text_file`, `startup_mark`. Browser fallback in
  `src/ipc.ts` mirrors them on `localStorage` (bytes as base64) for dev/Playwright.
  `outline_open` returns camelCase JSON (serde rename) — Tauri only renames command
  args, not struct fields (bug caught on the first real reopen).
- Index writes are debounced 250 ms and flushed on title blur / outline switch.
- Export: Markdown (nested bullets), OPML, JSON; Tauri save dialog
  (`tauri-plugin-dialog`, capability `dialog:allow-save`) then `write_text_file`;
  browser fallback downloads a Blob.

## Sync

> Historical v0.1.x implementation (removed at the v0.2.0 cutover): Cloudflare
> Worker + R2 + D1/GitHub OAuth. The next section describes the implemented
> first-party Postgres + Docker sync server that replaced it; this section is kept as
> historical behavior/test context only.

Opt-in per app install. Auth supports both the original single-user static
`AUTH_TOKEN`/`USER_ID` secret pair and a D1-backed multi-user mode with per-user
tokens and GitHub OAuth device login. Worker scopes every request to `u/{userId}/`;
the client only needs the Worker URL and a bearer token (pasted, legacy token, or
obtained via Settings → Sign in with GitHub). Optional end-to-end encryption wraps
every remote blob with XChaCha20-Poly1305.

Worker HTTP API (Bearer token except `/auth/*`, JSON errors, bodies are opaque bytes):

```
GET    /v1/list?prefix=<p>          -> [{key, size, etag}]
GET    /v1/obj/<key>  (If-None-Match) -> bytes | 304 | 404
PUT    /v1/obj/<key>                -> 200 { etag, size }
DELETE /v1/obj/<key>                -> 204
POST   /v1/delete-outline           -> { deleted } (bulk delete o/{outlineId}/ objects)
GET    /v1/me                       -> { userId, legacy }
POST   /v1/tokens/revoke            -> 204 (revokes the presented D1 token)
POST   /v1/admin/tokens             -> { token, userId } (legacy static token only)
GET    /auth/status                 -> { oauth }
POST   /auth/device                 -> { deviceCode, userCode, authUrl, expiresIn }
GET    /auth/verify?code=<userCode> -> 302 GitHub authorize (signed state)
GET    /auth/callback               -> exchanges GitHub code, issues a sync token
POST   /auth/poll                   -> 202 pending | 200 { token, userId } | 410 expired
```

Worker (`sync-worker/src/index.ts`, `wrangler.toml`, `schema.sql`): without `DB` it
requires static `AUTH_TOKEN` + valid `USER_ID` (backward-compatible single user).
With D1 (`sync_tokens`, `auth_devices` tables in `schema.sql`), tokens are stored as
SHA-256 hashes scoped to a user id and can be revoked/expired; `AUTH_TOKEN` remains
optional as a legacy/admin token. OAuth is GitHub device flow: the app calls
`/auth/device`, opens the returned browser URL, the callback exchanges the GitHub
code, issues a D1 token and `/auth/poll` returns it once. OAuth config is
`OAUTH_CLIENT_ID`, `OAUTH_CLIENT_SECRET`, `OAUTH_STATE_SECRET` (+ optional
`PUBLIC_URL`); missing config returns 503. Token checks compare digests
constant-time; keys/prefixes are validated (`[A-Za-z0-9._-]` segments, no `..`,
≤ 512 chars); PUT rejects empty/>20 MB bodies; list paginates and sorts; ETags are
normalized and If-None-Match returns 304. CORS is emitted only when
`CORS_ORIGIN` matches the request Origin (default: no CORS headers). **Not deployed
from here** — deployment requires Cloudflare credentials/D1 (commands in README).

R2 layout:

```
u/{user}/o/{outlineId}/dev/{deviceId}/{seq}.bin     framed Loro update blob `AUO1` + `export({mode:"update", from})` (immutable, seq starts at 1)
u/{user}/o/{outlineId}/dev/{deviceId}/index.json    { seq } — only owner device writes it
u/{user}/o/{outlineId}/snap/{sha256}.bin            framed Loro snapshot (content-addressed, idempotent; sha256 is over the framed file bytes)
u/{user}/o/{outlineId}/snapshot.json                { file, covers: { deviceId: seq } }
```

Blob envelope (implemented in `src/sync/blob.ts` + `crypto.ts`):
`magic "AUO1" | flags u8 | payload`. `flags bit 0` marks an encrypted blob:
`nonce (24 bytes) | XChaCha20-Poly1305 ciphertext+tag` authenticated with the header
as AAD. The wrapping endpoint encrypts every PUT (shards, snapshots, JSON pointers,
indexes) and decrypts GET; legacy unencrypted blobs (flags 0 / raw JSON) pass through
for migration, so enabling encryption does not re-upload old plaintext objects.
Keys: Argon2id(passphrase, random salt, m=19456, t=2, p=1) wraps a random 32-byte
master key stored in settings as `{salt, nonce, wrappedKey, kdf}`; the master key is
kept in the OS keychain (`sync-e2e-key`, not in settings). Setup shows a recovery
code (`aur1:...`) to join another device; passphrase changes re-wrap the same master
key; Lock drops the keychain key and blocks sync until unlocked. Changing
passphrase does not re-encrypt existing remote data. Metadata/ciphertext size remain
visible to the Worker; forgotten passphrase + lost recovery code = unrecoverable data.

Push (client, auto-scheduled 2 s after local edits; immediate push on blur/hide;
`syncNow` pushes before pulling):

1. If `hasChangesSince(lastPushedVV)`, export incremental bytes from that version
   vector and write `dev/{device}/{seq+1}.bin` (framed). Capture the exported version
   vector *before* awaiting so concurrent local edits stay pending.
2. Then update `index.json` so readers never see a seq whose chunk is missing.
   Update own `seq`, frontier, `lastPushedVV`, shard counters and persist `sync.json`.
3. Compaction: if own shards since last snapshot exceed 512 files or 2 MB, `PUT`
   framed `export({mode:"snapshot"})` to `snap/{sha256}.bin`, then `snapshot.json` with
   `covers` = frontier map including own seq. Overwriting `snapshot.json` is race-safe:
   pointing at an older snapshot is still correct, just fetches more chunks. Old shards
   are never deleted in v1 (R2 storage cost is negligible; GC later).

Pull (initial start, every 20 s while alive, window focus/online, manual, and after
outline open):

1. `GET snapshot.json` conditionally (stored ETag). If the file name changes, download
   `snap/{hash}.bin`, verify sha256 over the downloaded framed bytes, then
   `store.importUpdate(payload)` — CRDT merge into the live doc, so unpushed local
   edits survive; set frontier = max(frontier, covers) and advance `lastPushedVV`
   over remote peers (own pending ops stay unpushed). If 404, no snapshot yet.
2. `LIST dev/` → derive device ids from `dev/{device}/index.json` keys. `GET` each
   index conditionally (cached `indexSeqs`/etags; after a partial pull the ETag is not
   trusted so missing chunks are retried). Fetch shards `have+1..seq` in order; a
   missing chunk is an error (offline, retried) rather than a skip.
3. Apply each chunk inside the remote-import guard (so it is not counted as a local
   pending change): `importUpdate` fires store events → UI updates and the local
   `OutlineSession` persists the imported update to `log.bin`; update frontier and
   persist `sync.json` after every chunk so a later failure does not re-apply work.
   Imported updates auto-commit, fire diff events and are ignored by the local
   `UndoManager`.

- Client engine (`src/sync/engine.ts`, `src/sync/transport.ts`,
  `src/sync/stateStorage.ts`, `src/sync/crypto.ts`, `src/sync/background.ts`,
  `src/sync/oauth.ts`):
- `OutlineSyncEngine` per open outline: serialised queue for push/pull/compact;
  status callback (`syncing`, `synced`, `pending N`, `offline`); exponential retry
  backoff (1 s → 60 s); pending count from local-change counter minus pushed target.
- `HttpSyncEndpoint` calls Worker via injected HTTP: Rust `sync_http` in Tauri, `fetch`
  fallback in browser/Playwright; encoded key segments, conditional GET ETag.
- Sync state is per outline (`outlines/{id}/sync.json`), validated strictly: corrupt
  state raises an error instead of silently resetting seq. `indexSeqs` caches the
  advertised index seq so a 304 is only trusted once that device is caught up.
- Outline discovery: `listRemoteOutlineIds` lists `o/` and adds unknown outline ids to
  the sidebar as "Synced outline"; called on startup with sync configured, settings
  save, manual Sync now, and after background sync. `BackgroundSync`
  (`src/sync/background.ts`) catches up every non-open local outline sequentially
  (30 s interval + manual/config changes), persists pulled remote changes through
  `OutlineSession`, updates sidebar titles from pulled docs, and retries per outline
  without blocking the active engine. It pauses while the UI switches outlines and
  waits for an in-flight background job for the clicked outline before opening it,
  preventing a pull/persist race with the live engine.
- Bidirectional outline deletion: local deletes (`deleteOutline` / MCP index edits)
  remove the local copy, add the id to `hiddenRemoteIds` as the pending remote-delete
  queue, and call `DELETE /api/outlines/:id` when sync is configured; failures stay
  queued and `discoverOutlines` retries them on focus/online/manual sync/startup.
  Server tombstones returned by `listOutlines` remove local copies (including the
  open outline, which closes and opens/creates a fallback); the live `/wait` watcher
  and `BackgroundSync` also catch server tombstones/410s via `onRemoteDelete`, so
  another device’s delete propagates without manual sync. `hiddenRemoteIds` no longer
  has a Restore UI.
- Encryption + auth client modules: `src/sync/crypto.ts` (Argon2id key wrapping,
  XChaCha20-Poly1305 blob frames, encrypted endpoint wrapper, recovery code),
  `src/sync/endpoint.ts`, `src/sync/oauth.ts` (device login/poll/revoke via raw
  `sync_http` POST), Settings encryption/sign-in/revoke/delete controls. Rust
  `sync_http` now allows POST and optional auth/body content type; keychain adds
  `sync-e2e-key` commands; browser fallback mirrors them for Playwright.
- Limits: pending remote deletes retry on the next discovery/sync and remain hidden
  locally until confirmed; server tombstones purge after retention. Periodic active
  pull/wait watcher + 10 s background all-outline sync; failed outlines surface via
  toast/status and retry on next trigger. E2E encryption cannot be enabled
  retroactively without leaving old
  plaintext objects in R2 (they remain readable; rotate by deleting/re-uploading).
- Test seam: `scripts/sync-test-server.ts` wraps the real Worker handler over HTTP
  with in-memory R2 + D1 fakes, fake GitHub OAuth endpoints, and
  `/__reset`/`/__dump` for tests.

- R2 is strongly consistent; no read-after-write hacks needed.
- Offline: queue is just the local log; next successful pull/push catches up.
- Errors: retry with exponential backoff (max 60 s); status shown in the status bar
  (`Sync offline`, `Sync pending N`, `Synced`, `Local only`, `Sync token missing`).
  Failed push never drops local data; shard content is never rewritten at a published
  seq (state advances only after the index write).

## Web version and first-party sync server (implemented in v0.2.0–v0.4.5; prebuilt binary deploy in v0.2.1+)

Implemented in v0.2.0–v0.4.5: a same-origin web client plus a first-party self-hosted sync
server (**Go** + Postgres + filesystem blobs; prebuilt Linux server tarballs + systemd/host
PostgreSQL/Caddy for small VPS, or Docker Compose; the earlier Bun/TS
server was rewritten in Go for public-exposure hardening and open signup). The
Cloudflare Worker + R2 + D1 + GitHub OAuth stack was removed from the tree; its
v0.1.x history remains above. Cross-device sync still needs a server (no P2P-only
v1); the app remains fully local and works offline when the server is unreachable.

### Target stack and deployment

- **One backend, one origin:** `sync-server/` is a Go binary (`cmd/au-outline-sync`)
  that serves the built web SPA (`dist-web`) and `/api/*` on the same origin. Its CLI
  handles `user add/passwd/list/disable/enable`, `devices list/revoke`, `purge` expired
  tombstones + orphan blobs and `healthcheck`; it handles SIGINT/SIGTERM gracefully,
  sets HTTP timeouts, serves optional direct TLS cert/key (`AU_OUTLINE_TLS_CERT/KEY`),
  and logs to stdout/stderr without payloads, tokens or cookies. Backups use
  `pg_dump -Fc` plus a coordinated archive of the blob volume (documented deployment
  procedure; no in-process backup CLI).
- **Postgres metadata:** Postgres 17 (pinned in Docker; managed Postgres via
  `DATABASE_URL`) stores users, sessions, devices, outlines, per-outline cursors,
  update index rows, snapshot pointers and tombstones. Plain SQL migrations run at
  startup under a Postgres advisory lock; fail fast if the schema is newer than the
  binary. No ORM.
- **Blobs outside Postgres:** update frames and snapshots live under
  `AU_OUTLINE_DATA_DIR/blobs` (default `/data/blobs`) as immutable files, written
  temp → fsync → rename (content-addressed by SHA-256 where useful). Postgres stores
  paths, hashes and sizes. Keeping 8 MiB update frames and 20 MiB snapshots out of
  `bytea` avoids WAL/backup bloat; an S3-compatible blob adapter can replace the
  directory later.
- **Why Postgres, not SQLite/Mongo:** Postgres gives transactional cursor assignment,
  unique constraints, row locks and future multi-instance readiness with standard
  Docker operations. SQLite stays the simpler option for a strictly personal install,
  but the target web service selects one backend. MongoDB is rejected because the
  outline hierarchy lives inside Loro on the client; the server only orders opaque
  blobs, so a document store adds replica-set/transaction/GridFS operations without
  any hierarchy-query benefit. If server-side node queries are ever added, derive a
  relational `outline_nodes` projection and query with recursive CTEs.
- **E2E boundary:** the existing client-side `frameBlob` + XChaCha20-Poly1305 envelope
  is preserved. The server never sees note text, hierarchy, titles or E2E keys; it sees
  outline IDs, device IDs, cursors, sizes and timestamps.

Docker layout (files at repo root; schema/migrations under `sync-server/`):

| File/service | Role |
|---|---|
| `Dockerfile` | Multi-stage: pnpm builds `dist-web`; `golang:1.24-bookworm` builds a static `au-outline-sync` binary; Alpine runtime is non-root (`app`), contains binary + SPA, `/data` volume, `EXPOSE 8787`, `HEALTHCHECK` via `au-outline-sync healthcheck /api/health` |
| `.dockerignore` | Excludes `node_modules`, `dist`, `.git`, `.omp`, `src-tauri/target`, `test-results`, `data` and local artifacts |
| `compose.yaml` `db` | `postgres:17-alpine`, `pg-data:/var/lib/postgresql/data`, `pg_isready` healthcheck, `POSTGRES_*` from `.env`; no published port |
| `compose.yaml` `app` | Builds the image; `depends_on: db: service_healthy`; `DATABASE_URL`, `AU_OUTLINE_DATA_DIR=/data`, `AU_OUTLINE_PUBLIC_URL`, `AU_OUTLINE_SIGNUP=open`, `AU_OUTLINE_TRUST_PROXY=1`; `blob-data:/data`; app port bound to loopback `127.0.0.1:8787` for local/behind-host-proxy use |
| `compose.yaml` `caddy` (profile `proxy`) | Optional `caddy:2` terminating TLS and reverse-proxying `app:8787`; `deploy/Caddyfile` + `caddy-data`/`caddy-config` volumes; ports 80/443 |
| `deploy/deploy.sh` | One-click Ubuntu/Debian VPS deploy (no Docker/Go/Node build on VPS): prompts for/accepts a domain, downloads `au-outline-sync-linux-<amd64|arm64>.tar.gz` from the matching GitHub Release and verifies `SHA256SUMS.txt`, installs PostgreSQL + host Caddy when missing, writes `.env` (random hex `POSTGRES_PASSWORD`, free loopback `APP_PORT`, derived `DATABASE_URL`/`AU_OUTLINE_LISTEN`/data/web dirs), creates the Postgres role/database, installs binary + web SPA to `/opt/au-outline` with blobs in `/var/lib/au-outline/blobs`, runs `au-outline.service` via systemd on loopback, writes `/etc/caddy/conf.d/au-outline.caddy` imported from `/etc/caddy/Caddyfile`, validates/reloads Caddy; preserves other Caddy domains and refuses ports 80/443 held by non-Caddy processes; `AU_OUTLINE_RELEASE_TAG`/`AU_OUTLINE_SERVER_TARBALL`/`AU_OUTLINE_CADDYFILE` overrides |
| `.env.example` | `POSTGRES_PASSWORD`, `AU_OUTLINE_PUBLIC_URL`, `AU_OUTLINE_SIGNUP`, `AU_OUTLINE_TRUST_PROXY`, `AU_OUTLINE_DOMAIN`, optional `AU_OUTLINE_QUOTA_BYTES`, `AU_OUTLINE_MAX_UPDATE_BYTES`, `AU_OUTLINE_MAX_SNAPSHOT_BYTES`, `AU_OUTLINE_TOMBSTONE_DAYS`; `deploy/deploy.sh` also writes `DATABASE_URL`, `AU_OUTLINE_LISTEN`, `AU_OUTLINE_DATA_DIR`, `AU_OUTLINE_WEB_DIR`; no secrets baked into the image |

 - Local/dev: `docker compose up -d --build` → `http://localhost:8787` (HTTP allowed
   only for localhost; `AU_OUTLINE_PUBLIC_URL` drives `Secure` cookies, origin checks
   and links). VPS public HTTPS (lightweight, no VPS build): `sudo bash deploy/deploy.sh <domain>`
   downloads the prebuilt release tarball, installs host PostgreSQL + Caddy, runs the
   binary as systemd `au-outline.service` on loopback with blobs in `/var/lib/au-outline/blobs`
   (host PostgreSQL owns metadata), and adds an imported Caddy site; coexists with existing
   Caddy domains and refuses non-Caddy 80/443 conflicts. Dedicated-host Docker alternative:
   set `.env`, then `docker compose --profile proxy up -d`. `deploy/deploy.sh` supports a
   non-default Caddyfile with `AU_OUTLINE_CADDYFILE` and local/custom tarballs with
   `AU_OUTLINE_SERVER_TARBALL`/`AU_OUTLINE_SERVER_URL`; DNS A/AAAA and TCP 80/443 must
   reach the VPS for ACME issuance. Release workflow builds the Linux server tarballs
   (`amd64`, `arm64`) with `dist-web` for this path.
- Never mount a single SQLite-style file or NFS/SMB into `/data`; use the named volume
  or a local bind mount owned by the container user. Compose Postgres is never exposed
  to the host; binary/VPS deploy uses host PostgreSQL on loopback (`127.0.0.1:5432`)
  with blobs in `/var/lib/au-outline/blobs`. Managed Postgres remains available via
  `DATABASE_URL`.
- Images target `linux/amd64` + `linux/arm64`; CI builds/smoke-tests the image. Publish
  to GHCR (`ghcr.io/aurghya-0/au-outline-sync:<version>`) only on an explicitly
  authorized release; local `docker compose up --build` is the default dev path.
- Operational config: `AU_OUTLINE_LISTEN` (default `127.0.0.1:8787`; container sets
  `0.0.0.0:8787`), `AU_OUTLINE_DATA_DIR`, `AU_OUTLINE_WEB_DIR`,
  `AU_OUTLINE_PUBLIC_URL`, `AU_OUTLINE_SIGNUP`, `AU_OUTLINE_TRUST_PROXY`,
  `AU_OUTLINE_TLS_CERT`/`AU_OUTLINE_TLS_KEY` for direct TLS, quota/limit/tombstone
  vars above. Backups: copy the `blob-data` volume and run `pg_dump -Fc` (ideally with writes
  quiesced or using a manifest) as one coordinated backup; restore both together and
  verify `/api/health` + a sync read. No in-process backup CLI is shipped. Test restore
  in a release drill. Migrations are forward-only; backup before upgrades.

### Sync protocol (replaces `/v1/obj/*` object keys)

The server is an append-only per-outline feed. It assigns a monotonic `cursor` per
outline; clients keep Loro as the merge engine. Payloads are opaque bytes (encrypted
when E2E is enabled).

| Endpoint | Behavior |
|---|---|
| `GET /api/outlines` | List `{id, cursor, updatedAt, deletedAt?}` for the authenticated user. No object-key listing; titles stay inside the CRDT document. |
| `PUT /api/outlines/:id/updates/:deviceId/:seq` | Upload one framed Loro update (≤ 8 MiB default; covers 5 MB imports/pastes). Idempotent on `(deviceId, seq)` with same hash; same seq + different hash → `409`. Server assigns the next cursor and returns it. |
| `GET /api/outlines/:id/changes?since=C` | Return current cursor, latest snapshot metadata if `snapshot.coversCursor > C`, and updates after the snapshot/cursor (cursor-ordered, bounded page). Binary payloads fetched/stored raw. |
| `GET /api/outlines/:id/updates?from=A&to=B` | Return a contiguous range of raw update payloads concatenated in cursor order (≤ 200 updates, validated against requested range/access). New-device pulls use one request per page instead of one request per update. |
| `PUT /api/outlines/:id/snapshot` | Upload a client snapshot with `coversCursor` (≤ 20 MB). Accept only monotonically newer snapshots; after durable blob write, update the pointer and prune updates `cursor <= coversCursor` in one transaction. Never prune without a committed snapshot; optional retention grace before deleting blobs. |
| `DELETE /api/outlines/:id` | Write a tombstone (rows + blobs purged after retention); outline list exposes tombstones so other devices hide/trash the local copy instead of resurrecting it. |
| `GET /api/outlines/:id/wait?since=C&timeout=25` | Optional long-poll: resolves when the cursor advances or timeout expires. Baseline cursor polling (10–20 s) works first; long-poll is an optimization, not a correctness requirement. |

- Client `SyncState` version 2 per outline: `{deviceId, cursor, deviceSeq, lastPushedVV}`.
  Push exports the Loro update since `lastPushedVV`, uploads under the next device seq
  and advances `lastPushedVV` only after ack (concurrent edits stay pending). Pull
  applies the newer snapshot if `coversCursor > local cursor`, then pulls update
  pages in cursor order, preferring batched range downloads (one request per 50
  updates, falling back to concurrent per-update downloads for servers without the
  range route), with batched Loro imports (≤ 50 updates per batch / one mirror
  notification and sync-state fsync per batch; a failed per-update fallback still
  applies the contiguous downloaded prefix), and cursor persisted per batch. Compact
  after the existing ~512 updates / ~2 MB thresholds. `BackgroundSync` and discovery
  use `GET /api/outlines` rather than listing storage keys.
- Same-outline writes serialize in a Postgres transaction: lock/update the outline
  cursor (`SELECT … FOR UPDATE` or `UPDATE … SET cursor = cursor + 1 RETURNING cursor`)
  then insert the update. Snapshot pointer swap + covered-update delete happen in one
  transaction after blob fsync. Table constraints: unique `(outline_id, device_id,
  client_seq)` and `(outline_id, cursor)`; index `(outline_id, cursor)` and
  `(user_id, updated_at)`; FKs to users/outlines.
- Client cutover: replace the object-store `SyncEndpoint` (list/get/put/delete under
  `o/{id}/dev/...`) with a cursor API client; keep the encryption wrapper and
  `frameBlob`. Sync state v1 is discarded at cutover, not migrated. Local outlines are
  untouched; users configure the new server URL, sign in / add a device token and
  re-upload. Existing Cloudflare remote objects are not imported automatically (the
  Worker was never deployed publicly from this repo); local data remains the source
  of truth.
- Errors/status: idempotent retries, exponential backoff (existing 1 s → 60 s),
  conflict `409` for a reused device seq with different bytes, cursor-gap detection
  via bounded pages, and existing status labels (`Synced`, `Syncing`, `Pending N`,
  `Offline`, `Sync locked`). Server enforces update/snapshot size, per-user quota and
  request/login rate limits.

### Accounts, auth and web secrets

- **Self-service accounts:** `POST /api/auth/signup` creates an account from the public
  home page (`AU_OUTLINE_SIGNUP=open` default; `closed` disables; `GET /api/config`
  exposes the flag), with username validation + Argon2id (`m=65536,t=2,p=4`, 16-byte
  salt) and min 10-char passwords. Legacy v1 scrypt hashes from the old TS server are
  verified and transparently upgraded. Admin CLI `user add/passwd/list/disable/enable`
  remains for break-glass/password reset. No email verification/recovery yet; lost
  passwords need an admin reset. Login/device-token are rate-limited per IP and
  IP+username; signup 5/10min per IP; password hashing has a 2-slot concurrency gate.
- **Web sessions, home/sign-up gate and account centre:** `POST /api/auth/login` and
  `POST /api/auth/signup` set `HttpOnly; Secure; SameSite=Lax` (`Secure` when
  `AU_OUTLINE_PUBLIC_URL` is HTTPS) sessions with user-agent/IP metadata; `Origin`
  checked on mutations (CSRF), session/device tokens random 256-bit values stored
  hashed with expiry in Postgres. No sync token in JS/localStorage/IndexedDB.
  `GET /api/auth/me`, logout and session/device revocation endpoints. The
  unauthenticated web entry is a public home page with Sign in / Create account tabs;
  the outline app shell, IndexedDB access and local outline creation only start after
  auth succeeds. Sign-out returns to home and session expiry is rechecked on
  focus/visibility. Local browser storage is bound to the signed-in user id (a
  different account starts clean; account deletion clears it). The web account centre
  manages username (`PATCH /api/account`), password (`POST /api/account/password`,
  revokes all other sessions + all desktop devices and rotates the current session),
  sessions (`GET/DELETE /api/account/sessions`), desktop devices, and account deletion
  (`POST /api/account/delete`, password-confirmed, cascades DB rows + removes
  unreferenced blobs).
- **Desktop local-only + login:** the Tauri app starts without an account; sync stays
  off until Settings → Sync. Username/password login calls
  `POST /api/auth/device-token` through the Rust `sync_http` bridge, creates a named
  hashed device token stored in the OS keychain, and starts sync/discovery
  immediately. Sign-out revokes that bearer token via `POST /api/auth/logout` and
  clears the keychain entry; manual device token paste remains under “Use a device
  token instead” (tokens can also be created from web Account → Desktop devices). The
  desktop UI is unchanged; account management lives only in the web shell. A
  device-code pairing flow remains a possible later improvement; GitHub OAuth is
  removed.
- **E2E encryption:** unchanged client-side passphrase/recovery-key setup. Web keeps
  the unlocked master key in memory only (re-enter passphrase after reload); desktop
  keeps keychain convenience. Local web IndexedDB is plaintext — document that a
  browser-profile/site-data compromise exposes local outlines. Web CSP allows
  self-hosted scripts/styles and `wasm-unsafe-eval` (Loro), no third-party scripts;
  public deployments require HTTPS and never expose Postgres.

- **Roles, admin insights and account controls (implemented):** migration v3 adds
  `users.role` (`user`/`admin`/`superadmin`, default `user`; `GET /api/auth/me`,
  login and signup responses include `role`). `GET /api/admin/overview` (web session +
  admin/superadmin) returns server totals (users active/disabled, admin/superadmin
  counts, logical storage from updates + snapshots, outlines/tombstones, active
  sessions/devices, deduplicated blob disk bytes/files, quota, signup and tombstone
  settings) plus per-user rows (storage with update/snapshot split and counts,
  outlines, sessions, devices, last activity). Only superadmins can
  `PATCH /api/admin/users/:id/role`, `POST /api/admin/users/:id/disable` (revoking
  sessions and devices) and `/enable`; self role/disable changes are blocked and each
  mutation is rate-limited and logged. CLI `user role <name> user|admin|superadmin`
  bootstraps the first superadmin (test-mode seeds `tester` as superadmin); the
  web-only Admin section in Settings renders `AdminPanel` (admins read-only,
  superadmins manage; hidden for normal users, desktop unchanged). Admin responses
  expose usernames/storage metadata only, never outline content or secrets.

### Browser shell and storage plan

- **Realtime sync + conflict recovery (implemented):** server long-poll `GET /api/outlines/:id/wait`
  is woken immediately by an in-process `waitBroker` on update/snapshot/delete commits
  (with a 500 ms DB fallback for multi-process/missed events), and active clients run
  a long-poll watcher (`waitTimeoutMs: 12s`) alongside a 250 ms push debounce and
  `pushNow()` on blur/unload. Background idle outlines sync every 10 s; focus/online
  also trigger sync + discovery. Offline edits stay queued and retry. Concurrent
  offline/online edits merge through Loro CRDT operations (no last-write-wins);
  before importing remote changes over local pending edits, `OutlineSyncEngine`
  invokes `onConflictMerge`, which records a **Before merging remote changes**
  checkpoint in History and shows a merge toast (preview/restore via Existing History).
  `RowEditor` tracks the base store text and three-way merges (`mergeRemoteText`) a
  dirty/focused textarea buffer with incoming remote text while committing, so a
  debounced buffer cannot erase a remote edit from another device. Limitation: only
  the open outline has a live watcher, merge checkpoints are local per device/capped
  at 50, and CRDT convergence is automatic rather than a manual conflict picker.
- **Full home page (implemented):** public `HomePage` is a ruled-page landing
  (header nav + account anchor, hero with sign-in/sign-up sheet, feature columns,
  online/offline/concurrent-edit sync explanation, self-host deploy section and
  footer); auth sheet retains Sign in / Create account tabs and test selectors.
- **Checkbox continuation (implemented):** pressing Enter in a checkbox row splits
  normally and prefixes the new sibling with the same list/indent prefix and an
  unchecked `[ ] ` marker; typing/pasting a leading `[ ] ` into an already-checkbox
  row is idempotent (RowEditor strips the duplicate marker).
- **Writing font + contrast refresh (implemented):** Settings → Appearance offers
  Serif / Sans / Monospace writing fonts (`font` in `settings.json`/web settings,
  root `data-font`; desktop and web both load it); the four light/dark palettes were
  retuned for stronger contrast (primary text ≥17:1, muted text ≥7.1:1, strong
  accent text ≥5.99:1, accent chips/buttons ≥4.7:1) and clearer surface/rule
  separation. The public home gained real product screenshot plates and larger copy;
  default serif/UI/mono families stay unchanged.
- **Neutral palettes + vibrant accents (implemented):** removed warm/colored paper
  tints from every light/dark palette; all four palettes share neutral light
  (#f6f6f7/#ffffff/#111114) and dark (#0e0f12/#17181d/#f4f5f7) surfaces and differ
  only by accent family. Blue uses `#1d5bff` in both modes; red (`#e11d2e`/`#ff4d5a`),
  purple (`#7c3aed`/`#a855f7`) and monochrome grey are brighter; swatches and smoke
  tests updated.
- **Mobile web UX (implemented, <640px):** the separate toolbar is hidden; the header
  keeps menu, title, tappable sync status, Find in outline and a More menu (Search all
  outlines, Share, History, Export, Import, Settings, Light/Dark mode, Keyboard
  shortcuts) with 44px tap targets and a scrollable mobile drawer menu; tree rows use
  14px indents with subtle guide lines, 32px chevron/bullet targets, stacked TODO/NOW
  chips below the text, 15px body text and 16px editable textareas (prevents iOS
  zoom); dragging is replaced by a touch editing bar (outdent, indent,
  progress/horizon cycles, move up/down, add child, delete) docked above the virtual
  keyboard via `interactive-widget=resizes-content` and a `visualViewport` height
  hook; the web footer (`Saved locally`) is removed in favor of a cloud-check sync
  indicator in the header. Mobile touch polish disables sticky hover/tap highlight
  and double-tap zoom, uses `overscroll-behavior: none/contain`, enlarges
  drawer/search/settings/modal controls, and uses a scrollable settings tab row.
  Desktop web chrome and native desktop UI are unchanged.
- **Sharing + multiplayer (implemented):** migration v4 moves outlines from per-user composite keys to global `outlines(id, owner_id, …)` plus `outline_members(outline_id, user_id, role, created_at)` and re-keys updates/snapshots by `outline_id`; existing rows become owner memberships. Every sync endpoint resolves membership with a shared `outlineAccess` helper (non-members 404, insufficient role 403, deleted 410 for sync); owners manage members via `GET/POST /api/outlines/:id/members` and `PATCH/DELETE /api/outlines/:id/members/:userId` (`me` for self-leave), editors write, viewers read only, only the owner deletes, and quota stays with the outline owner. Discovery adds shared outlines with `role/ownerId/ownerName` metadata, updates role changes, and removes revoked/missing shared copies; the sidebar shows Shared/View badges and Leave actions, the Share dialog manages roles, and views pass read-only mode through OutlineView/RowEditor/kanban/tasks (viewers pull but never push/compact; `remoteRequired` treats 404 as revoked). `POST /api/outlines/:id/live-ticket` issues a 30 s single-use ticket for WebSocket `/api/outlines/:id/live` (`coder/websocket`); a per-outline `liveHub` relays presence (`nodeId`, UTF-16 anchor/focus, view), update wakeups, role changes, revocation and deletion. `src/sync/live.ts` (`LiveSession`) owns ticket/reconnect, presence throttling and update wakeups; `OutlineView` publishes focused-row selection, `RemoteCursors` renders colored carets/selections (Range overlay on idle rows, textarea mirror on the focused row), and row badges show peers. Vite proxies `/api` with `ws: true`; Tauri CSP allows https/wss. Limits: single-node in-process hub (other instances fall back to `/wait`), E2E encrypted outlines cannot be shared until per-outline key envelopes land, and revoked offline copies disappear on next online discovery. Covered by Go ACL/quota/live tests, Vitest read-only/remote-required/live-session tests, and a multi-user Playwright flow (share, presence/cursors, simultaneous edits, viewer mode, leave).
- **Public node links (implemented):** migration v7 adds
  `outline_public_shares(token PK, outline_id FK, node_id, created_by, sha256, size,
  created_at, updated_at, UNIQUE(outline_id, node_id))`; owners manage links with
  `GET /api/outlines/:id/public-shares`, `PUT /api/outlines/:id/public-shares/:nodeId`
  (raw JSON subtree snapshot, replaces old blob) and
  `DELETE /api/outlines/:id/public-shares/:nodeId`. The client builds a subtree-only
  snapshot (`root` plus flattened descendants with depth/text/progress/horizon) so
  other branches never leave the owner device; a refresh effect re-uploads snapshots
  while the owner’s outline is open and removes links for deleted nodes. Unauthenticated
  `GET /api/public/shares/:token` serves the snapshot with `Cache-Control: no-store`
  and returns 404 after revoke or outline deletion. `/share/:token` bypasses the
  auth/IndexedDB gate and renders `PublicSharePage` read-only (no editor inputs);
  node pages expose `Public link` / `NodeShareDialog` (create, copy, revoke). Public
  share blobs are referenced by the orphan sweep, counted in owner quota, cleaned on
  update/revoke/delete, and blocked for end-to-end encrypted outlines.
- **People directory and mentions (implemented):** migration v8 adds
  `people_documents(user_id PK, cursor, created_at, updated_at)`,
  `people_updates(user_id, cursor, device_id, client_seq, sha256, size, created_at)`
  and `people_snapshots(user_id PK, cursor, sha256, size, created_at)`. All
  `/api/people/*` routes require authentication and scope by `user_id`; they are never
  resolved through `outlines`/`outline_members`, `/api/outlines`, public links or MCP.
  Endpoints: `POST /api/people/ensure` (atomic `INSERT … ON CONFLICT DO NOTHING`),
  `GET /api/people/changes`, `PUT /api/people/updates/:device/:seq`,
  `GET /api/people/updates/:cursor`, `GET /api/people/updates?from=A&to=B`,
  `GET/PUT /api/people/snapshot`, and `GET /api/people/wait`, matching outline
  cursor/device-idempotence/snapshot/retry semantics. People blobs count toward account quota, are included in
  `BlobReferencedByAny`/account-deletion cleanup, and are encrypted by
  `wrapEncryptedApi` when E2E encryption is unlocked. Local persistence reuses
  `OutlineStorage` under `people-<scope-hash>` (and `people-local` for desktop-only
  use); a local-only directory moves into the first account scope on sign-in, while
  other accounts use separate keys. The sync engine (`OutlineSyncEngine` with
  `people: true`) merges independent offline Loro updates; `PeopleManager` owns the
  people store/session/engine, the durable queue, blocked/failed status, and
  encryption-locked/local-only reporting. `PeopleDirectory`, `MentionPicker`,
  `PersonProfileCard` and `MentionChip` provide the searchable directory, create/edit
  (with confirmed delete), accessible `@` picker in rows and node titles, profile card
  (only the saved display name when unknown), and mention chips in read-only views.
  Plain exports strip mention links; normal search matches displayed names. Privacy
  note: server operators can read plaintext profile fields when E2E is off, and local
  desktop/IndexedDB storage is not encrypted at rest.
- **Platform adapter:** one `Platform` boundary for storage, settings/secrets, dialogs
  and sync HTTP. Tauri keeps existing implementations; web uses IndexedDB, browser
  fetch, `<input type=file>`/Blob downloads (File System Access API optional where
  available), cookie auth and Web Locks. Move `@tauri-apps/plugin-dialog`,
  `@tauri-apps/api/window` and `@tauri-apps/api/event` imports behind desktop-only
  dynamic modules so the web bundle never loads them. Online MCP uses the same
  storage adapter and sync HTTP/ticket transport on all platforms.
- **IndexedDB `OutlineStorage` (implemented in `src/webStorage.ts`):** stores binary
  snapshots/update records/index/settings/history/sync state in IndexedDB (no base64),
  with a bounded localStorage unload journal for updates whose async IndexedDB commit
  might not finish. The old localStorage storage/token/E2E-key fallback was removed
  from `src/ipc.ts`. `navigator.storage.persist()` is requested on web startup; a
  quota/usage display in Settings remains a deferred follow-up.
- **Multi-tab safety (implemented):** exclusive Web Locks per outline; the lock-holding
  tab edits/syncs that outline and a second tab reports "open in another tab" (reload
  after closing the first acquires it). Server tests also cover per-outline row locks;
  a BroadcastChannel index-invalidation layer remains a deferred follow-up.
- **Distinct web UI (implemented):** `src/ui/HomePage.tsx` is the public ruled-paper
  landing (sticky header nav, hero + Sign in / Create account sheet, “The page itself.”
  screenshot plates from `public/screenshots/` in desktop light/dark and mobile, feature
  columns, online/offline/concurrent sync facts and self-host section); `src/ui/WebShell.tsx`
  is the web-only app chrome (branded header with tappable sync status, desktop
  toolbar, sub-640px header actions with Find/More menu, slide-in outline drawer
  below 900px, account button) so the web app does not reuse the desktop
  sidebar/topbar layout. `App` gates on `/api/auth/me` before opening IndexedDB,
  opening/creating an outline or starting sync; desktop bypasses the gate (`isTauri`)
  and keeps its existing UI untouched. The web Settings centre has Account/Admin (for
  admins/superadmins)/Appearance/Encryption/MCP server/Maintenance sections;
  desktop/Android keep Sync/Appearance/Encryption/MCP server/Maintenance. Home/web chrome are responsive down to
  390px and follow the active theme/palette tokens.
- **Public-exposure hardening:** security headers + CSP + HSTS over HTTPS, strict
  Origin checks, HTTP server timeouts/header cap, bounded JSON bodies, streamed
  uploads to temp files with hard byte limits, per-user row-locked quota checks,
  temp cleanup + orphan blob/temp sweep (hourly maintenance/purge), no request
  logging of bodies/tokens/cookies, optional direct TLS (`AU_OUTLINE_TLS_CERT/KEY`)
  or Caddy profile, and trusted-proxy/XFF configuration. Rate limits remain
  in-process per IP (single-node v1; put a reverse-proxy limiter in front for hostile
  public traffic).
- **Browser behavior differences:** online MCP is available in the web app while signed in and an app host tab is open;
   reminders fire only while a tab is open plus Notification permission (no background
   timers; Push is out of scope); clipboard requires HTTPS; browser-reserved shortcuts
   are not overridden; hash routes/deep links work with server SPA fallback. A service
   worker/PWA app-shell cache is a deferred optional follow-up.

### Cleanup, tests and migration

- Removed `sync-worker/` (worker, D1/R2 fakes, schema, wrangler config), GitHub OAuth
  device flow and `CORS_ORIGIN` code, old object-key transport/delete helpers, and
  Worker-specific tests; replaced `oauth.ts` with local login/device-token client.
  Cloudflare deployment/OAuth instructions were removed from README/plan/AGENTS; release
  history is kept as history. `docs/mcp.md` documents the online MCP server (the earlier M9–M10 desktop stdio sidecar approach is superseded).
- `scripts/sync-test-server.ts` now starts a disposable Docker Postgres container and
  builds/runs the Go server with `AU_OUTLINE_TEST_MODE=1`; Go tests cover auth/
  sessions/CSRF/open signup/account lifecycle/rate limits, cursor ordering,
  idempotency/409, snapshot prune safety, tombstones, waits and limits. Client tests
  use `MemorySyncApi` for cursor transport plus Loro convergence, encrypted
  two-device and background-sync coverage; Playwright covers signup/home login gate,
  account settings/delete, mobile outline drawer, sign-out, IndexedDB persistence,
  unload journal, Web Locks two-tab behavior, cookie login/device tokens and encrypted
  sync via a shared auto-reset fixture. Version bump, production deployment and
  Docker image publication remain explicit release/deploy actions.

### Phases and acceptance

| Phase | Status | What landed / acceptance |
|---|---|---|
| 1. Server + Docker skeleton | Done | Go `sync-server/` cursor protocol, Postgres schema/migrations (v1 compatibility + v2 session metadata), blob store, CLI, open signup, account APIs, rate limits, hardened streaming uploads/security headers, `Dockerfile`, `compose.yaml`, Caddy profile, optional direct TLS, `.env.example`; Go unit/Postgres integration tests cover auth/accounts/devices/updates/idempotency/snapshots/prune/tombstones/wait/origin/limits. CI builds/tests the Go server; local Docker image + Compose smoke verified via PowerShell |
| 2. Client cutover | Done | Cursor transport + rewritten `OutlineSyncEngine` state v2; Go test harness replaces PGlite/Worker harness; `sync-worker/`, `oauth.ts`, old object-key transport and Worker tests deleted; convergence/encryption/background tests pass |
| 3. Accounts + same-origin web | Done | Open signup + admin CLI, cookie sessions + Origin checks/rate limits, hashed device tokens + account devices UI, SPA/static served by Go `sync-server`, home sign-in/sign-up gate, desktop local-only start + Settings sign-in (device-token endpoint, keychain token, sign-out revocation), owner-scoped web storage, web account centre (username/password/sessions/delete); browser signup/home-gate/account/revocation E2E passes |
| 4. Web shell | Done | Distinct responsive `WebShell` (branded header, mobile header actions/More menu, desktop toolbar, mobile outline drawer), web Account centre, IndexedDB `OutlineStorage` (binary snapshots/records, emergency journal), Web Locks multi-tab lease, memory-only web E2E key, browser import/export, dynamic Tauri-only imports, MCP initially hidden on web (online MCP/Settings panel added in M12); reload, mobile drawer, two-tab and encrypted-sync E2E pass. Desktop UI unchanged. `navigator.storage.persist()` is requested on web startup; quota display and PWA service worker remain optional follow-ups |
| 5. Hardening + deploy | Partial | Go server hardening (Argon2id, Origin/CSP/security headers, IP/account rate limits, hash concurrency gate, streamed uploads/no orphan blobs, tombstone+orphan purge, direct TLS cert/key + Caddy profile), backup/restore docs, migration-on-start, CI Go tests + type/unit/E2E + Docker image build in place. Still pending: production host deploy/backup restore drill, live Caddy TLS test, email/password recovery, GHCR publish (explicit release only), and optional PWA/long-poll client use |

### Scope cuts and risks

- v1 web/sync scope: single-user multi-device outlines; no sharing/memberships, live
  collaboration/cursors, server-side search, hosted/remote MCP (online MCP added
  later in M12), federation/P2P, public signup, mobile apps, HA/sharding or SQLite
  fallback. One app container +
  Postgres + blob volume (+ optional Caddy) is the supported deployment; horizontal
  scaling later needs shared/object blob storage and Postgres `LISTEN/NOTIFY` or
  equivalent.
- Risks: snapshot/prune bugs can lose edits — transactional monotonic snapshots,
  durable blob-before-DB ordering, retention grace and convergence tests are mandatory;
  Postgres + blob backup/restore must stay consistent (coordinated dump/volume drill); browser
  storage can be evicted or cleared (persist request + export/backup warning); XSS can
  read plaintext local data and session-authenticated API (CSP, no third-party scripts,
  HttpOnly cookie, local-only E2E key); self-hosting adds TLS/DB/admin ops (Docker
  Compose docs, healthcheck, backups).

## Android app (implemented)

The Tauri v2 Android target ships under `src-tauri/gen/android` (committed; generated build outputs and `jniLibs` stay gitignored). Package/application ID `com.auoutline.app`, minSdk 24, compile/targetSdk 37, versionCode/versionName driven by `tauri.properties` from the app version. ABIs: arm64-v8a, armeabi-v7a, x86, x86_64.

- **Shared core + mobile UI:** `src/ipc.ts` exports `isMobileApp` (Tauri + Android/iOS user agent); `App` uses the existing `WebShell` for mobile Tauri while keeping `webMode={!isTauri}` (settings: Sync, Appearance, Encryption, MCP server, Maintenance). On Android the compact mobile header (menu/title/sync/Find in outline/More) replaces the toolbar; Settings opens without auto-focusing an input, node pages open read-only on the title until tapped, and no first row is auto-focused on launch/page/outline switches (no surprise keyboard/edit bar). `@tauri-apps/api/app` `onBackButtonPress` closes Settings/History/Global search/Share/Help, then dispatches `au-back` (WebShell closes More/drawer; OutlineView closes search, exits Kanban/Tasks, leaves node page, or blurs the focused row before falling back to webview history/exit; `core:app:allow-exit` capability). Local outlines use the same Rust `files.rs` commands and app-data layout; sync uses the same Loro protocol, Rust `sync_http`, Settings login/device token and BackgroundSync. `viewport-fit=cover` + safe-area CSS plus native edge-to-edge handling keep the app clear of status/cutout bars, and `MainActivity` insets the root view for system bars/cutouts/IME so the touch editing bar docks above the keyboard.
- **Native bridge (`src-tauri/src/android.rs` + `AndroidBridge.kt`):** class-loader-safe JNI calls from Tauri commands to Kotlin static methods: sync/E2E secrets encrypted with an Android Keystore AES-256-GCM key and stored in app-private SharedPreferences; SAF `content://` read/write for Markdown/OPML/JSON import/export (`files.rs` detects content URIs; `file_display_name` queries `OpenableColumns.DISPLAY_NAME` so outline titles are real file names); external link opening via `ACTION_VIEW`; `setSystemBars(context, background, dark)` resolves `MainActivity.current` on the main looper (the NDK context is the Application, so it can't cast to Activity) and sets the decor/root background + `WindowCompat` light status/navigation bar appearance. `App` invokes `set_system_bars` from the theme effect with `#f6f6f7`/`#0e0f12`; XML `au_window_bg` (values + values-night) and theme flags cover the pre-JS launch frame. Release R8 keep rules retain `AndroidBridge`/`MainActivity`. Keychain read errors degrade to a local-only startup toast instead of blocking outlines.
- **Desktop-only guards:** `#[cfg(desktop)]` registers single-instance/window-state; `tauri.android.conf.json` overrides `bundle.externalBin` to `[]`; `reqwest` uses `rustls-tls` under `target_os = "android"` (desktop keeps `native-tls`/`keyring`). The Android manifest adds `android:windowSoftInputMode="adjustResize"` plus Tauri's `enableEdgeToEdge`. The MCP loopback bridge/outline lock commands were removed in M12; the online host is cross-platform.
- **Build/signing:** prerequisites JDK 21, Android SDK platform 37 + build-tools 37.0.0 + platform-tools, NDK `27.0.12077973`, Rust Android targets, `JAVA_HOME`/`ANDROID_HOME`/`NDK_HOME`; scripts `pnpm android:dev` / `pnpm android:build` / `pnpm android:build:aab` (`tauri android dev/build --apk/--aab`). Release signing reads gitignored `src-tauri/gen/android/keystore.properties` (`storeFile`, `storePassword`, `keyAlias`, `keyPassword`) or `AU_OUTLINE_KEYSTORE_PATH`/`_PASSWORD`/`AU_OUTLINE_KEY_ALIAS`/`AU_OUTLINE_KEY_PASSWORD`; without either Gradle emits unsigned APK/AAB outputs. Never commit keystores/passwords.
- **Android CI workflow:** `.github/workflows/android.yml` runs on `workflow_dispatch` and as a `workflow_call` job of `release.yml` (which attaches the APK/AAB to the GitHub Release and covers them in its `SHA256SUMS.txt`) on `ubuntu-latest`: installs JDK 21 (Temurin), Android SDK platform 37/build-tools 37.0.0/NDK 27.0.12077973, Rust Android targets, runs `pnpm release:android`, verifies APK/AAB outputs and uploads the `android-release` artifact with `SHA256SUMS.txt` (14-day retention). Optional signing decodes `AU_OUTLINE_KEYSTORE_BASE64` into `$RUNNER_TEMP` and passes `AU_OUTLINE_KEYSTORE_PATH`/`_PASSWORD`/`AU_OUTLINE_KEY_ALIAS`/`AU_OUTLINE_KEY_PASSWORD` to Gradle; missing keystore secret builds unsigned artifacts.
- **Native debug symbols (Play Console):** `app/build.gradle.kts` pins `ndkVersion = "27.0.12077973"`, sets `defaultConfig.ndk.debugSymbolLevel = "FULL"`, and `BuildTask.kt` passes `CARGO_PROFILE_RELEASE_DEBUG=line-tables-only` for release Rust builds. The Tauri Android template's debug-only `packaging.jniLibs.keepDebugSymbols` block was removed because it scoped globally and made AGP's strip task copy unstripped libraries, causing Play to reject/flag the AAB as lacking symbols. Gradle now strips `base/lib/*/libau_outline_lib.so` and packages `.so.dbg` files under `BUNDLE-METADATA/com.android.tools.build.debugsymbols/` for all four ABIs.
- **Verification (this repo, Android 15 x86_64 emulator):** debug + signed universal release APKs and signed universal release AAB built; release `apksigner verify` OK (v2, `com.auoutline.app`, versionName 0.3.1, versionCode 3001, 4 ABIs), AAB `jarsigner -verify` OK; AAB contains stripped base libs plus `BUNDLE-METADATA/com.android.tools.build.debugsymbols/<abi>/libau_outline_lib.so.dbg` for arm64-v8a/armeabi-v7a/x86/x86_64. Emulator smoke: launch renders compact mobile WebShell with no surprise keyboard/edit bar; typing persists across force-stop/relaunch; touch editing bar stays above the soft keyboard (IME insets) and its buttons keep textarea focus; hardware back closes More menu, drawer, search (after keyboard), node page and Settings without exiting; Settings opens without popping the keyboard; node page opens in display mode (no keyboard) and back returns to root; Keystore secret write/read/delete round-trip via IPC; SAF import of a Markdown file creates a titled outline (`import`) with parsed hierarchy; SAF Markdown export writes a readable file in Downloads; Android release build starts (R8 keep rule verified after fixing a stripped bridge); system status/navigation bars match `#0e0f12` with light icons in dark mode and `#f6f6f7` with dark icons in light mode after toggling from the More menu. `cargo check --target aarch64-linux-android` and `cargo clippy --target aarch64-linux-android -- -D warnings` clean; desktop cargo check cannot run in this headless Linux env because gtk/gobject dev packages are absent.
- **Limits:** Play Store upload/Play Install signing and automated Play publishing are not configured (workflow artifacts are signed only when repository signing secrets are provided); sync against a live server was not exercised on the emulator (TLS uses rustls/webpki-roots); no tablet-specific keyboard/trackpad layout beyond the >640px WebShell; Android process-death restore relies on the existing 500 ms autosave + visibility flush; iOS remains out of scope.

## UX scope (v1)

- **Outline list** (sidebar): index ledger with new / rename / delete outline, numbered
  entries, palette footer and last opened restored.
- **Tree editing**: bullets, text, collapse (triangle; collapsed state persists in doc),
  open any node as its own page (`Ctrl+]` or click bullet) with breadcrumb/editable
  title and hash deep links, go up a page (`Ctrl+[`), indent, outdent, move, delete
  with the semantics above, undo/redo.
- **Clipboard**: copy plain text / markdown of subtree, internal copy/paste of subtrees,
  multi-line paste → nodes.
- **Search**: `Ctrl+F` in the open outline; results as filtered rows, Enter jumps to node.
- **Sync**: Settings (server URL, token, "sync now"), status indicator in footer.
- **Export**: Markdown, OPML, JSON.
- **Math**: inline `$...$` / `\(...\)` and display `$$...$$` / `\[...\]` TeX rendered
  with MathJax SVG on blurred rows and page titles (focused editing stays raw).
- **Papercuts handled**: IME composition, caret column memory across rows, Home/End,
  focus restored to last node on reopen, dark/light theme, empty-outline hint (auto-
  focused; Enter creates the first row), Enter in the title moves into the outline,
  Enter on an empty indented row outdents it, multi-line paste fills an empty focused
  row instead of leaving a blank above it, keyboard shortcut help (`F1`),
  single-instance (second launch focuses window), storage/sync errors reported without
  blocking editing. During outline transitions the old view is hidden so clicks during
  async create/switch cannot edit the closing outline. Topbar wraps on narrow windows
  (480 px min width) without horizontal page overflow.
- **Themes and palettes**: topbar button toggles light/dark and persists `theme:
  "light" | "dark"` in `settings.json`; absent setting follows the OS with live
  `prefers-color-scheme` updates. Four palettes (`blue`, `grey`, `red` default,
  `purple`) persist as `palette` and combine with either mode, selected from the
  sidebar footer or Settings → Appearance.
- **Settings screen**: full-screen view with left navigation for Sync, Appearance,
  Encryption, MCP server and Maintenance; one active panel at a time (no long
  scrolling modal), Back/Escape focus restoration and a narrow-layout horizontal nav.

Implemented in M2:

- Sidebar outline list (new / select / delete with a two-step `Delete?` confirm);
  editable outline title in the top bar; export select (Markdown / OPML / JSON);
  footer save status + storage errors.
- Virtualized editor (`src/ui/OutlineView.tsx`, `RowEditor.tsx`): triangle collapse,
  bullet click zooms in, zoom bar with `Zoom out`, click-to-focus rows, empty-outline
  starter, clipboard copy/cut/paste, keyboard map below.
- Typing burst commits after 300 ms idle or blur; a single focused textarea.

Implemented in M4:

- **Search** (`Ctrl/Cmd+F`): search bar over the outline view; 120 ms debounce,
  case-insensitive substring across all live rows including collapsed/zoomed-out
  descendants; results render as filtered virtualized rows with depths and matched
  text highlighted; count status; ArrowUp/ArrowDown select, Enter jumps (expands
  collapsed ancestors, clears unrelated zoom, focuses the row at the match offset),
  Esc closes and restores editor focus; no-match state. `OutlineSearch` warms a JS
  text cache in background chunks from bulk Loro text handles.
- **Shortcut help**: `F1` or topbar `?` opens a keyboard-trap modal listing all
  shortcuts; Esc/backdrop/Close close it and restore focus.
- **Error toasts**: save/storage/load/sync/export failures appear as dismissible
  6-second toasts (deduped by message) instead of blocking editing; storage errors
  still keep the footer status detail.
- **Single-instance + window state**: Rust plugins
  `tauri-plugin-single-instance` (second launch raises/focuses the main window) and
  `tauri-plugin-window-state` (persists size/position/maximized in app data).
- **A11y pass**: keyboard focus trap and focus restore in Settings/ShortcutHelp;
  visible focus ring (global `:focus-visible`, inset accent bar on the focused row);
  accessible names for delete-confirm and shortcut buttons; live regions on search
  count/status/footer; light accent darkened (`#2f5bd8`) and error/highlight colors
  themed so text contrast reaches ≥4.5:1 (primary buttons use background-colored
  text in dark mode); dialog labels retained.
- **IME**: fixed `RowEditor` `compositionend` leaving `composingRef` true (composed
  text now schedules the normal 300 ms commit); Playwright CDP composition check
  covers Japanese, Chinese pinyin and Korean text, committed and persisted.

Post-M4 real-usage E2E hardening (multi-outline, sync, native Tauri):

- Immediate reload/close now keeps uncommitted row text, title and last-opened index
  (`commitRef` + synchronous-start flush + index flush; Rust/Tauri close interception
  with `core:window:allow-destroy`; native probe verified immediate close after
  typing restores pending rows/titles; startup after close stays at `outline_ready`
  ~0.49–0.50 s, bundle 122 KB JS gzip + 2.5 MB wasm).
- Fixed lost edits when an outline append is already in flight (capture exported VV
  before awaiting append; found in native Tauri probe after renaming during a save).
- Multi-outline switching hides the old view while async open/create settles, discards
  stale opens, cleans orphan creates, and uses `hiddenRemoteIds` for local deletions of
  synced outlines. Rapid switch clicks settle on the last chosen outline.
- Empty state auto-focus, Enter-on-empty-row outdent, title Enter focus, paste into
  empty row (including subtree JSON + single undo), multiline persistence, zoom-root
  deletion recovery, search click jump/clearing zoom, and narrow layout fixes.
- Sync settings validate URL shape (`https://`, localhost `http://`, no credentials/
  query/fragment) before saving token or URL; error clears on input. Sync status resets
  on outline switch; `OutlineView` is keyed by outline id so search/focus state cannot
  leak between outlines. Index writes are serialised.

Implemented in M3:

- Sync settings modal (topbar "Settings"): server URL + access token (password
  input, never prefilled; shows "A token is saved" from the keychain), Save and
  Sync now; blank URL turns sync off; blank token keeps the stored one. Topbar
  "Sync now" button (enabled when URL + token are configured).
- Footer status: local save state + sync state (`Local only`, `Sync token missing`,
  `Sync starting…`, `Syncing…`, `Sync pending N`, `Sync offline[ · N pending]`,
  `Synced`); sync error detail in the status tooltip. Sync errors never block editing.
- Outline discovery adds remote outline ids to the sidebar as "Synced outline";
  picking one opens an empty local doc and the engine pulls its snapshot/shards
  (title updates from the doc after pull). Sync auto-pushes 2 s after local edits,
  pushes immediately on blur/hide, pulls on startup/open/20 s interval/focus/online,
  and on manual Sync now.

Keymap:

| Key | Action |
|---|---|
| Enter | New sibling below; split at caret if mid-text; on an empty indented row, outdent it; in the outline title, confirm and focus the outline |
| Shift+Enter | Newline inside node (native) |
| Tab / Shift+Tab | Indent (as last child of previous sibling, expanding it) / outdent |
| Alt+Shift+↑/↓ (Cmd+Shift on mac) | Move node up/down among siblings |
| Ctrl/Cmd+Enter | Toggle collapse on current node |
| Ctrl/Cmd+] / [ | Open the focused node as a page / go up one page |
| `$...$` / `\(...\)`, `$$...$$` / `\[...\]` | Inline / display TeX math rendered on blur |
| Ctrl/Cmd+Shift+Backspace | Delete node (`deleteForward`: clear text first if it has children) |
| Backspace at caret 0 | Merge into previous expanded row, or clear text on the first row |
| ↑ / ↓ | Move between rows at the remembered column; native within multi-line text |
| Ctrl/Cmd+Home / End | First / last row of outline |
| Ctrl/Cmd+Z / Shift+Z / Ctrl+Y | Undo / redo |
| Ctrl/Cmd+C / X / V | With text selected: native. Empty selection: subtree copy/cut; paste inserts subtree or multi-line text as siblings after the focused node |
| Ctrl/Cmd+F | Open search in the open outline (120 ms debounce; Enter jumps, Esc closes) |
| F1 | Open keyboard shortcut help (Esc closes) |

Arrow keys, Home/End, word/line selection inside the textarea remain native.

### Inline semantic highlighting (M5, v1.1)

Highlight recognised tokens inside row text: dates, times and reminders.
Purely presentational — the text stays plain, nothing new is
stored in the Loro doc or on disk, and spans are derived from the row text on render
so concurrent edits and undo need no special handling. No new dependency.

Syntax (English only, case-insensitive, word boundaries required, deterministic
left-to-right longest match; matches inside URLs/email addresses are skipped):

| Kind | Recognised | Look |
|---|---|---|
| Date | `today`, `tomorrow`, `yesterday`, weekday names, `YYYY-MM-DD`, `Dec 27` / `27 Dec` | date mark |
| Time | `H:MM`/`HH:MM` (24 h, hour 0–23, minute 00–59), `h(:mm)am` / `h(:mm)pm` (hour 1–12), optional range `14:00-15:30` / `9am-5pm` | time pill |
| Reminder | `!` directly before a date and/or time token: `!tomorrow 9am`, `!2026-12-28 14:00`, `!today`, `!9am`, `!14:00-15:30` | reminder pill wrapping the date/time |

Design constraints:

- Tokenizer is one pure function (`src/model/highlight.ts`: `tokenize(text) -> TokenSpan[]`),
  overlapping matches resolved deterministically (longest match wins, left to right),
  invalid calendar dates rejected including leap-year rules (`2026-02-30`, `2025-02-29`,
  `2100-02-29`), no NLP / fuzzy parsing; URLs and emails are excluded.
- Rendered for non-focused rows as `<span class="tok-date">…` / `tok-time` /
  `tok-reminder` children of `.row-text`; memoised
  per row text (`useMemo`), visible rows only — 100k hidden rows are never tokenized,
  so bench gates and store notifications are unaffected (measured **0.008 ms** per
  typical row, budget ≤ 0.5 ms per visible row).
- The focused row keeps its plain `<textarea>` while editing (no per-keystroke DOM
  work, no IME/caret risk); its highlights appear on blur. A synchronized highlight
  backdrop under the textarea is a stretch item only if it passes the IME matrix check.
- `today` / `tomorrow` / weekday names are highlighted by keyword only; no date value
  is computed or stored, so no timer or midnight invalidation is needed for v1.1.
- Tests: table-driven tokenizer tests (`src/model/highlight.test.ts`: boundaries,
  invalid calendar/leap dates, 24h/12h/range times, reminder prefix, invalid dates
  inside reminders, URLs/emails, overlap ordering) and Playwright polish test asserting
  span classes/text on non-focused rows while another row is being edited, focused
  row stays a plain textarea, and focusing swaps which row is highlighted.

Implemented in M6 (below): notification delivery / scheduling, click-to-edit
date/time tokens, recurring daily/weekly rules with finite `xN`, locale-aware
month/weekday names via `Intl` (English fallback; relative words stay English),
reminder/tag search queries, Markdown checkboxes, and simple rich text via inline Markdown.
Focused-row highlight backdrop remains deferred: no real OS IME matrix was run.

## Repo layout

```
README.md, AGENTS.md, PRODUCT.md, DESIGN.md, docs/plan.md
.github/workflows/ci.yml   web: typecheck, vitest, build, build:web, Playwright; docker: image build; rust: fmt, clippy, tests
.github/workflows/release.yml  tag/manual release: verify versions, build installers + updater signatures + latest.json + server tarballs + Android APK/AAB, publish assets
scripts/generate-updater-manifest.mjs  builds latest.json (platform keys + signatures + GitHub asset URLs) from collected release artifacts
index.html, package.json, tsconfig.json, vite.config.ts, playwright.config.ts
src-tauri/
  src/main.rs              entry point
  src/lib.rs               window setup, startup timer, plugin registration (desktop: updater, single-instance, window-state; dialog) + commands incl. open_url (scheme allowlist)
  src/updater.rs           desktop background auto-update: checks latest.json after startup + every 30 min, downloads/verifies/installs, relaunches (skipped in debug)
  src/files.rs             outline snapshot/log/index/history/settings/sync-state commands, read_text_file (5 MB cap), framing + CRC, atomic writes (+ tests)
  src/net.rs               sync_http (reqwest native-tls), URL/method validation (+ tests)
  src/keychain.rs          sync_token_read/write/delete via keyring (+ Windows roundtrip test)
  src/android.rs          Android JNI bridge: Keystore secrets, SAF content:// read/write/display name, VIEW intents
  build.rs, tauri.conf.json, tauri.android.conf.json (clears desktop externalBin for Android), Cargo.toml, capabilities/default.json (core:window:allow-destroy, dialog save/open), icons/
  gen/android/            committed Tauri v2 Android project (com.auoutline.app, minSdk 24, compile/targetSdk 37): AndroidBridge.kt, MainActivity.kt edge-to-edge/IME insets, signing config, R8 keep rules; builds/jniLibs/keystore.properties gitignored
src/
  main.tsx, App.tsx, styles.css   app shell, sessions, sync engine lifecycle, sidebar list, title, export, status
  crdt.ts                  explicit Loro wasm init (browser) / no-op (node)
  ipc.ts                   invoke() wrapper + browser startup-mark fallback (web storage/auth live in webStorage.ts + sync/auth.ts)
  webStorage.ts            IndexedDB OutlineStorage, unload journals, Web Locks outline lease, web settings/sync-state helpers
  ipc.test.ts
  persistence.ts           IpcStorage, index file, OutlineSession autosave/compaction, open/create
  persistence.test.ts      base64, autosave debounce, compaction, failure/retry, corrupt tail, index
  settings.ts              settings load/save (desktop JSON / web IndexedDB) + desktop keychain token & E2E key helpers (web key is memory-only)
  history.ts(+test)        local frontier checkpoints, bounded history file, forkAt preview, revertTo restore helper
  model/tags.ts(+test), model/refs.ts(+test) inline #tag and ((nodeId|alias)) node-reference parsers
  startup.ts               deduplicated startup stage marks
  model/                   types, id, ranks, diff, state, flatten(+flags), status(+test), clipboard(+OPML), checkbox(+test), highlight(+test), dateNames, markdown(+test), richText(+test), importers(+test), reminders(+test), tests
  store/
    outlineStore.ts        LoroDoc + OutlineState mirror + versioned subscriptions + row cache + mutations + revealNode/textHandles + checkbox toggles + bulk/grouped ops + dropNodes
    outlineStore.test.ts   editing semantics, ranks, undo, persistence round-trip, reveal, text notifications
    rowCache.test.ts       incremental rows vs fresh flatten (random ops), notification split
    convergence.test.ts    two-replica random-op convergence, concurrent text/moves
  search/
    search.ts(+test)       OutlineSearch: background-warmed text cache, substring search + has:reminder/due:/tag: structured filters
    globalSearch.ts(+test) GlobalSearchIndex: lazy cross-outline index, live-outline incremental refresh, breadcrumbs, shared filters
  sync/
    blob.ts(+test)         AUO1 framing/unframing, sha256 hex, utf8 helpers
    crypto.ts(+test)       Argon2id master-key wrapping, XChaCha20-Poly1305 blob encryption, encrypted SyncApi wrapper, recovery codes
    endpoint.ts            buildSyncApi (plain or encrypted cursor API)
    transport.ts(+test)    SyncApi types, cursor HTTP/rust client, hash verification, URL normalization
    engine.ts(+test)       OutlineSyncEngine (cursor push/pull/snapshots/retry/status), SyncState v2 validation
    background.ts(+test)   BackgroundSync: sequential idle-outline sync, partial-pull persistence, title updates, switch pause/wait
    auth.ts(+test)         browser cookie login/logout/devices client + desktop device-token login/logout over Rust sync_http
    testApi.ts             in-memory MemorySyncApi test double
    stateStorage.ts        IpcSyncStateStore (desktop commands / web IndexedDB sync store)
  openUrl.ts               safe http/https/mailto opener (Tauri open_url or window.open)
  routing.ts(+test)         hash routes for outline and node pages (#/outline/{id}/node/{nodeId})
  publicShare.ts(+test)     node subtree share snapshots, validation, `/share/:token` path/URL helpers
  model/mentions.ts(+test)  opaque person ids, escaped `@[Name](au-person:id)` encode/parse
  model/people.ts           person/profile validation, name-state and tombstone parsing
  model/mentionText.ts(+test) mention-aware plain export and search matching
  store/peopleStore.ts(+test) account people Loro document, field merges, tombstones, undo/snapshots
  people/persistence.ts     people local scope ids, onboarding, append/compact PeopleSession
  people/queue.ts           durable mention propagation queue items and minimal Loro rewrites
  people/manager.ts(+test)  people sync engine lifecycle, CRUD, queue processing/status/error handling
  mathjax.ts, mathjaxEngine.ts(+test) lazy MathJax TeX-to-SVG renderer, cache and sanitization
  remindersScheduler.ts(+test) reminder collection, due-occurrence grace window, next scan time
  ui/
    HomePage.tsx           public ruled-paper landing + Sign in / Create account tabs for the web gate
    WebShell.tsx           web-only responsive shell: branded header with tappable sync status, desktop toolbar, mobile header actions/More menu, outline drawer
    Sidebar.tsx            index ledger: no masthead icon, new/select/delete outlines, numbered entries, palette footer
    OutlineView.tsx        view switch (Outline/Kanban/Tasks), virtualized rows, focus/keymap, node pages, search bar/results, rich text/tag/token clicks, checkbox toggles, progress/horizon chips, hierarchy banking line, multi-row selection, drag-drop, reminder scan, empty state
    KanbanView.tsx         progress-only kanban columns (TODO/DOING/DONE), draggable cards, status chips, parent crumbs, Open-in-outline
    TasksView.tsx          status task list (TODO/DOING/DONE/NOW/LATER rows), All/Open/Done filters and counts, completion toggles, Open-in-outline
    NodePageHeader.tsx     node page breadcrumb, editable title with inline rendering/tags/status chips, page-level shortcuts, Public link action
    NodeShareDialog.tsx    owner public-link dialog: create/copy/revoke node snapshot links with focus trap
    PublicSharePage.tsx    unauthenticated `/share/:token` read-only subtree page (rich text, status chips, read-only checkboxes)
    PeopleDirectory.tsx    searchable private directory, create/edit/delete profile, sync badge, mention-update queue UI
    MentionPicker.tsx      accessible `@` search/create listbox hook and option list for rows/titles
    PersonProfileCard.tsx  mention click profile card (or saved display name only)
    MathJax.tsx            lazy inline/display MathJax SVG component
    RichText.tsx           inline markdown + clickable #tag chips + semantic highlight + math renderer, safe links, editable token pills
    TaskCheckbox.tsx       square Markdown checkbox control
    RowStatusControls.tsx  clickable progress (TODO/DOING/DONE) and horizon (NOW/LATER) chips
    Icon.tsx               authored 16px stroke SVG icon set
    TokenEditor.tsx        date/time/reminder click-to-edit dialog
    RowEditor.tsx          focused textarea buffer, IME, caret, auto-grow
    AdminPanel.tsx         web admin dashboard: server storage/usage insights, per-user roles, disable/enable with confirmation, loading/error/empty states
    Settings.tsx           full-screen settings (desktop/Android: Sync, Appearance, Encryption, MCP server, Maintenance; web: Account/Admin/Appearance/Encryption/MCP server/Maintenance), online MCP status/tokens/client snippets, focus trap/restore
    GlobalSearch.tsx       cross-outline search modal (outline title, breadcrumb, match highlight, keyboard navigation)
    HistoryModal.tsx       local checkpoint list, read-only preview, undoable restore
    ShortcutHelp.tsx       F1 keyboard shortcut modal, focus trap/restore
    Toasts.tsx             dismissible error toast stack
tests/e2e/helpers.ts       e2e helpers (lines, paste/copy dispatch, focus)
tests/e2e/smoke.spec.ts    startup + first outline
tests/e2e/editor.spec.ts   editing/keymap/undo, merge/delete, clipboard, zoom, reload/sidebar/export
tests/e2e/sync.spec.ts     two browser profiles: settings/keychain-equivalent token, discovery, both-way convergence, reload
tests/e2e/polish.spec.ts   search/jump/highlight, F1 help and focus trap, error toast, IME composition, a11y labels/focus
tests/e2e/workflows.spec.ts    multi-outline reload/delete/switch/search/paste/move, multi-device sync
tests/e2e/interactions.spec.ts editing edge cases, rapid switches, multiline, zoom deletion, subtree paste
tests/e2e/guardrails.spec.ts   failed web sign-in, synced-outline deletion, narrow layout, title+switch
tests/e2e/m6.spec.ts       inline markdown/rich text + raw focus, checkbox tasks/undo/reload/bulk, multi-row bulk ops, drag-drop, Markdown/OPML import, token editor, reminder toast
tests/e2e/math.spec.ts     inline/display MathJax rendering on blurred rows, raw focused TeX
tests/e2e/m7.spec.ts       cross-outline search/open focus, node mirrors/backlinks/tags, history preview/restore
 tests/e2e/outline-system.spec.ts hierarchy banking line, clickable inline tags, progress/horizon cycles, no sidebar masthead
 tests/e2e/views.spec.ts      kanban progress-only filter/drag/open, tasks status filter/toggle/open, mobile view fit
scripts/bench.ts           parameterized 100k (or --nodes=N) synthetic outlines and gates (incl. search warm/scan)
scripts/sync-test-server.ts disposable Docker Postgres + Go sync server harness (`__reset`/`__dump` for E2E)
sync-server/               Go API + CLI (`cmd/au-outline-sync`, `internal/{auth,blobs,config,ratelimit,server,store}`), embedded Postgres migrations, filesystem blobs, open signup/account APIs, cursor sync, public node share and owner-only people document endpoints, hardening + tests
 Dockerfile, .dockerignore, compose.yaml, .env.example, deploy/deploy.sh, deploy/Caddyfile   web + sync-server + Postgres + prebuilt-binary/systemd or Docker VPS + Caddy
src/mcp/                   online MCP host/session (`onlineHost.ts`), server API client (`onlineApi.ts`), app storage adapter (`appStorage.ts`), read service, shared MCP server/tool definitions, operations/errors
sync-server/internal/server/mcp.go  online MCP gateway: MCP tokens, host tickets/WebSocket hub, Streamable HTTP `/api/mcp` relay
src/mcp/onlineHost.ts      app host reconnect loop, per-session official SDK server, WebSocket `rpc` relay
docs/mcp.md                online MCP protocol, tools/resources/writes, tokens, client configs and limits
tests/fixtures/mcp-storage shared TS/Rust log-frame fixture + Loro snapshot/log outline
tests/e2e/mcp.spec.ts      web Settings shows online MCP panel, token creation/revocation and snippets
tests/e2e/web.spec.ts      IndexedDB persistence/no-localStorage + Web Locks second-tab lease E2E
tests/e2e/fixtures.ts      auto-reset fixture (Go/Postgres /__reset before each test)
tests/e2e/account.spec.ts  open signup, account rename/password/device revoke/delete, mobile outline drawer
 tests/e2e/admin.spec.ts    superadmin storage insights/role/disable/enable, normal user hidden Admin, mobile fit
tests/e2e/realtime.spec.ts two-client instant sync, offline/online conflict merge + recovery checkpoint
tests/e2e/public-share.spec.ts node public link create/open/refresh/revoke and subtree-only payload
tests/e2e/people.spec.ts  private people CRUD, @ mentions in rows/titles, rename/delete, multi-device sync/privacy, mobile More menu
sync-server/internal/server/people.go(+test) owner-only people document sync, quota, cleanup and isolation
```

## Milestones

| Milestone | Scope | Acceptance |
|---|---|---|
| M0 Scaffold | **Done.** Tauri v2 + React + TS + pnpm + Vite + Vitest + Playwright skeleton; CI workflow; startup timer (Rust `main` → `window_created` → `webview_boot` → `react_mounted` → `interactive`), logged to stdout and `<app-data>/startup.log` (from `window_created` on); `invoke` wrapper with browser fallback for Playwright; icon set generated | Window opened in `tauri dev` and as a standalone release exe (`tauri build --no-bundle`); all stage marks logged (release warm: `interactive` t=+295 ms; first launch of fresh build: +768 ms); `tsc`, vitest (2), Playwright smoke, `cargo fmt --check`, `cargo clippy -D warnings` green |
| M1 Model + gate | **Done.** `src/model` (mirror, ranks, diff, flatten, clipboard) + `src/store/outlineStore.ts` (Loro-backed mutations, text, undo/redo, persistence snapshots/updates, clipboard export) + `scripts/bench.ts` (`pnpm bench`, fresh process per fixture). Automerge 3.6 failed the gate (100k load 5.7 s, RSS 1.45 GB) so the CRDT switched to Loro 1.21.3 with root maps + JS mirror; `@automerge/automerge` removed | 67 tests pass (unit + seeded two-replica convergence incl. concurrent text merge, same-gap inserts, concurrent move cycle, delete/move race, undo vs remote). **Gate passed (across two runs):** 100k load 881–917 ms; flatten 80–117 ms; RSS 340–361 MB. Collapse is undoable because Loro 1.21.3's exclude-origin/pause undo paths corrupt the stack |
| M2 Editor | **Done** (search/shortcut-help/F1 added in M4). Virtualized rows with incremental row cache; one focused textarea editor (local buffer, 300 ms commit, IME composition guard, auto-grow); full keymap incl. cross-row arrows with column memory; zoom + zoom bar; collapse via triangle/bullet; clipboard subtree copy/cut/paste + multi-line paste; sidebar outline list (new/select/delete), title editing, Markdown/OPML/JSON export; Rust persistence (`files.rs`: snapshot + framed CRC log + compaction + delete + index, dialog export); `OutlineSession` autosave/retry; undo/redo | Bench gates pass: 100k collapse 0.1–2.8 ms ≤ 5 ms; edit/op 0.7–1.1 ms; move 0.1–1.1 ms; insert 2.1–2.7 ms; load/flatten/memory gates still pass. 83 vitest (incl. random-op row-cache equality, session failure/compaction, convergence), 4 cargo tests, 6 Playwright e2e. Real release app driven via WebView2 CDP: typed a nested outline, saved (`log.bin` 450 B), typed ` CRASH` then force-killed → relaunch restored saved rows intact; `outline_ready` +375 ms warm / +453 ms first launch. Not manually verified by hand: 1k-node human scroll feel, IME matrix (M4) |
| M3 Sync | **Done.** Cloudflare Worker (`sync-worker/`: bearer auth with constant-time digest compare, user-prefix scoping, list/get/put with ETag/304, validation, 20 MB cap; wrangler config, not deployed); `src/sync/` blob envelope + HTTP transport (Rust `sync_http` reqwest, browser fetch fallback) + `OutlineSyncEngine` (2 s auto-push, pull on start/open/20 s/focus/manual, shards + content-addressed snapshot compaction 512/2 MB, ETag/index seq caching, per-chunk frontier persistence, backoff retry, corrupt-state error, pending count, status callback) + outline discovery; Rust keychain (`keyring`), `settings.json`, `sync.json`; Settings modal + topbar Sync now + footer status; `scripts/sync-test-server.ts` local Worker HTTP harness | **Evidence:** 110 vitest pass (12 files; 21 sync/blob/transport + 6 Worker tests, 100k bench gates still pass). Fake-store tests cover two replicas offline → converge, concurrent text merge, new device from snapshot (no covered shard fetch), snapshot-over-local-pending merge, compaction threshold/sha256 tamper fail then recover, older snapshot pointer replay, missing middle shard resume + no refetch, 304 quiet sync, network failure mid-push (index write) retries same seq without data loss, auto-push debounce, offline auto-retry backoff, in-flight edit pending, corrupt state rejection, discovery, status callback. Playwright 7 passed incl. two browser profiles against HTTP Worker handler + shared fake R2 converging both ways, discovery, title propagation, reload/settings/token checks. Real Tauri release smoke (CDP-driven, Windows): Rust `sync_http` + keychain worked end to end against the local Worker server; settings.json has no token, sync.json + framed shard uploaded under u/default/o/{id}/dev/{device}/1.bin, row persisted across force-quit/relaunch, token read back from keychain, warm `outline_ready` +416 ms. **Not done:** real Cloudflare deploy/R2 bucket (needs account + deploy), multi-instance Tauri convergence (covered by two browser profiles), remote outline deletion |
| M4 Polish | **Done.** `OutlineSearch` (background-warmed text cache in chunks from bulk Loro text handles, substring scan, reveals/jumps to collapsed/zoomed-out targets) + Ctrl/Cmd+F search bar/filtered virtualized results with highlights, count, ArrowUp/ArrowDown/Enter/Esc; F1/? shortcut help modal; error toasts for storage/sync/load/export errors; single-instance and window-state Tauri plugins; a11y pass (modal focus trap + restore, focus rings, labels/live regions, contrast palette fixes); `RowEditor` composition-end commit fix | **Evidence:** 116 vitest pass (13 files; new search suite, store reveal/text-event tests, bench search gate). Playwright 12 passed: existing flows + search (collapsed descendant match, depth/highlight, Enter jump expands ancestors and sets caret; Arrow selection; no-match/Esc focus restore), F1/? modal Tab trap/Esc/focus restore, sync-failure toast without blocking editing, CDP IME composition for 日本/你好/한글 committed + persisted across reload, accessible names/dialog focus trap. Bench PASS both fixtures: search 20.9/15.6 ms ≤ 100 ms, warm 823/733 ms, RSS 402.7/416.5 MB (≤ 500); load/flatten/collapse/edit gates still pass. Release exe: second launch exits 0 with one process left (single-instance), moved/resized window 760×520 @120,140 closed cleanly → `.window-state.json` → relaunch restored exact rect; warm `interactive` +377 ms / `outline_ready` +406 ms. **Not done:** real Cloudflare deploy remains manual; real OS IME UI matrix and Linux/macOS plugin runtime for single-instance/window-state not exercised here (composition events tested in Chromium/WebView2; plugins are Rust/cross-platform crates but only run on Windows locally) |
| Hardening (post-M4 E2E) | **Done.** Real-usage E2E pass across multiple outlines, sync and native Tauri found/fixed: in-flight append VV capture, immediate close/reload flush (row commit + index + session + Tauri close interception), transition view hiding/stale-open cleanup, hidden remote ids on local delete, empty-state/title/empty-row Enter behavior, paste into empty row, view state keyed by outline, URL validation, narrow topbar wrap, serialized index writes | **Evidence:** 118 Vitest + 34 Playwright (`workers: 1` shared fake-R2 server) + bench PASS (load ~918–948 ms, flatten 95–108 ms, search 15–17 ms, RSS ≤471 MB) + 7 cargo tests; native Tauri probes: immediate close persisted uncommitted text/titles/rows, two-outline sync + keychain token across relaunch, rapid title/rows intact; test keychain token removed, app data restored |
| M5 Inline highlighting (v1.1) | **Done.** Pure `tokenize(text)` for dates (relative, weekdays, ISO with leap validation, month-day), times (24h/12h/ranges), reminders (`!` + date/time), URL/email exclusion, deterministic longest-match spans; non-focused `.row-text` renders memoised spans, focused textarea stays plain; light/dark token palettes (contrast 6.37–9.67:1). Status tokens (`#todo`/`doing`/`done`) were removed with the structured status cycle; `#todo` is now an ordinary tag. | **Evidence:** `pnpm typecheck`; `pnpm test` 125 pass (14 files, incl. 7 highlight tests); `pnpm e2e` 35 pass (polish spec verifies span classes/text, computed pill style, non-overlapping rows, focused textarea remains plain, focusing swaps highlighted row); `pnpm bench` PASS (load 915/934 ms, search 16.1/15.7 ms, RSS 454/413 MB); tokenizer cost 0.008 ms/row measured locally |
| M6 Editing & content (v1.1) | **Done.** Multi-row Shift+click/Shift+Arrow selection + bulk indent/outdent/move/collapse/copy/delete and checkbox toggling with grouped undo; HTML5 drag-drop before/after/inside with cycle guard, reorder and auto-scroll; simple rich text via inline Markdown (`**bold**`, `*italic*`, `~~strike~~`, `` `code` ``, safe `[text](url)` for http/https/mailto) composed with semantic highlights on non-focused rows, raw textarea while focused; Markdown headings/lists + OPML import (Tauri dialog or browser input) as new outline or append at root; Markdown checkboxes (`[ ]`/`[x]`) rendered/clickable with shortcut (replaced the earlier tri-state structured status cycle at user request); reminder date/time resolution + local scheduler + in-app/Web notification toast, click-to-edit token dialog, daily/weekly recurrence with finite `xN`, locale-aware months/weekdays via `Intl`, structured search `has:reminder`/`due:`/`tag:` | **Evidence:** `pnpm typecheck`; `pnpm test` 156 pass (19 files; incl. markdown/richText/importers/reminders/scheduler/locale/checkbox/bulk store tests); `pnpm e2e` 43 pass (8 new M6 tests: markdown render/semantic composition/safe links, checkbox click/shortcut/undo/reload, bulk selection undo, shift-click checkbox range, drag-drop+undo, Markdown/OPML import+invalid toast, token editor replacement, fake-clock reminder toast); `pnpm bench` PASS (narrow 925 ms load / 118 ms flatten / 16.9 ms search / 462 MB; wide 977 ms / 122 ms / 17.6 ms / 417 MB); rich-text parse 0.015 ms/row; cargo fmt/clippy/test 9 pass; focused-row backdrop deferred (no real OS IME matrix) |
| M7 Organization, search & data maintenance | **Done.** Lazy rebuildable `GlobalSearchIndex` with live-outline incremental text updates + cross-outline search modal (outline title, breadcrumb, depth, match focus/open); inline `#tag` parsing and `tag:` filter in local/global search; inline node mirrors `((id|alias))` with missing-target rendering, backlinks panel and tag chips; local frontier-checkpoint history (`history.json`, 50-cap, `forkAt` preview, `revertTo` undoable restore); local tombstone GC via Settings maintenance; Worker `DELETE` API + gated remote shard/snapshot pruning via Settings maintenance; Worker split evaluated and not needed (measured budgets green); `pnpm bench:10k` wired into CI | **Evidence:** `pnpm typecheck`; `pnpm test` 168 pass (22 files, including global search/live refresh, tags/refs, history preview/restore/cap, tombstone convergence, mirror/tag CRDT convergence, Worker DELETE, sync prune blocked/allowed); `pnpm e2e` 46 pass (m7 global search/open focus, mirror/backlinks/tags, history preview/restore); `pnpm bench` PASS (narrow 1182.7 ms load / 25.1 ms search / 384.5 MB; wide 1209.1 ms / 26.4 ms / 360.4 MB); `pnpm bench:10k` PASS (127–128 ms load / 2.3–2.5 ms search); cargo fmt/clippy/test 9 pass; cross-outline index first load measured ~233 ms for two 10k outlines, warm no-hit 20k scan 1.8 ms |
| M8 Sync, security & release | **Implemented; deployment pending.** Deploy real Cloudflare Worker/R2 bucket + `AUTH_TOKEN`/`USER_ID`; multi-user OAuth + D1 token table + revocation; E2E encryption (XChaCha20-Poly1305 payloads, Argon2id key derivation, reserved blob flag, unlock/setup UI); remote outline delete/list versioning + un-hide UI for `hiddenRemoteIds`; background push/pull for all outlines; Worker CORS for a future browser client; platform validation (Windows/macOS build, Linux best-effort keychain/plugins), native IME/clipboard matrix, native Tauri E2E automation; bundled Windows/macOS installers; execute CI workflow | Real Worker smoke from two devices; OAuth/revocation + encrypted two-device sync tests; remote delete/unhide tests; green CI (Windows native + compile checks); installers produced and documented; plan/README updated |
| M9 Local MCP server (read-only) | **Done.** Standalone stdio MCP sidecar (`src/mcp/`, official TypeScript MCP SDK + zod) reusing model/store/search and the app-data snapshot/log layout; `FsOutlineStorage` validates ids/symlinks/caps, parses CRC-framed logs, tolerant torn tail, never reads settings/tokens, no writes; read-only tools (`list_outlines`, `get_outline` paginated/subtree/depth/byte caps, `get_node` tags/backlinks, `search_outlines` filters/pagination/cache invalidation, `export_outline` markdown/OPML/JSON) with structured errors and cancellation check; `outline://{id}` and `outline://{id}/node/{nodeId}` Markdown resources/templates; config generator + CLI (`config <codex\|claude\|antigravity\|pi\|omp>`) and Settings copyable MCP panel; `pnpm mcp:build` bundles with esbuild + `loro-crdt/base64` then Bun compile (Node SEA not needed; 147 MB Windows exe); `docs/mcp.md` client matrix | **Evidence:** 215 Vitest tests (28 files; 33 new MCP tests + Rust parity test on shared log fixture); 51 Playwright tests; real built exe via MCP Inspector CLI (tools/list, get_outline, resources/list, resources/read) and stdio SDK client; Claude Code 2.1.332 `mcp list` Connected and Pi 1.11.0 `mcp list` connected 5 tools in isolated temp configs; Codex/Antigravity not installed (config/docs checked); omp 19.8.15 config docs checked, non-interactive render-system smoke did not load MCP entries; 100k benchmark: initialize 237.2 ms, list 603.5 ms, first page 266.0 ms, second page 16.1 ms, warm search 9.7 ms (gates pass); read-only mtime/content assertions pass; no TCP/HTTP server or network imports |
| M10 MCP writes, live bridge & distribution | **Done.** Opt-in write tools (`create_outline`, `rename_outline`/`set_outline_title`, `delete_outline` → local trash, `append_markdown`/`paste_outline`, `add_node`, `set_node_text`, `move_node`, `indent_node`, `outdent_node`, `delete_node`, `apply_edits` dryRun/idempotency/expectedVersion, `list_history`, `restore_checkpoint`); shared browser-safe `operations.ts`; per-outline `outline.lock` (app/sidecar, dead-PID/30 s lease recovery) + authenticated `127.0.0.1` Rust bridge (`mcp-bridge.json`, random token, version handshake, event→frontend live-store edits); standalone writer with atomic compaction/index/trash, pre-write checkpoint (first write per session, 50 cap), idempotency cache, metadata-only rotating `mcp.log`; resource update notifications; writes off by default (`settings.json` `mcpAllowWrites`, Settings toggle), `--read-only`; sidecar shipped via Tauri `externalBin` (`src-tauri/binaries`), Settings sidecar path/bridge status/controls; docs + README updated | **Evidence:** 24 new M10 Vitest tests (operations, writer lock/bridge/idempotency/dry-run/audit/trash/restore, MCP server tool annotations/conflicts/notifications); full suite 239 tests; native release smoke: app bridge file+lock, sidecar bridge write appeared in UI and UI undo removed it, killed-app standalone write loaded on relaunch, dead app lock recovered, audit 37.5 ms first bridge write; standalone write benchmark 29.3 ms avg (16.3–182.7) `set_node_text`, 10.9 ms avg `create_outline`; `pnpm tauri build --no-bundle` produced release app + `au-outline-mcp.exe` sidecar; full `pnpm tauri build` produced MSI (79.96 MiB) and NSIS (56.08 MiB) installers containing the sidecar via `externalBin` (required alternate TEMP dir on this host due Tauri bundler WinAPI NUL error with default TEMP) |
| M11 Android app | **Done.** Tauri v2 Android project under `src-tauri/gen/android` (package `com.auoutline.app`, minSdk 24, compile/targetSdk 37, universal arm64/armv7/x86/x86_64); mobile `WebShell` route via `isMobileApp` + safe-area/IME edge-to-edge handling in `MainActivity`; JNI `AndroidBridge.kt` for Android Keystore AES-GCM secrets, SAF `content://` import/export + display names, VIEW links; `reqwest` rustls on Android; desktop-only single-instance/window-state; `tauri.android.conf.json` clears `externalBin`; the online MCP host/Settings panel work on Android when signed in; `pnpm android:dev` / `pnpm android:build` / `pnpm android:build:aab` scripts; release signing via gitignored `keystore.properties` or `AU_OUTLINE_KEYSTORE_*` env vars; mobile polish: compact header (no mobile toolbar), hardware back closes menus/search/pages/settings/blur, no auto-keyboard on launch/settings/node pages, touch hover/tap/zoom and control sizing, scrollable settings tabs, system status/navigation bars follow light/dark theme; README + plan updated | **Evidence:** debug x86_64 and signed universal release APKs + signed AAB built; `apksigner` v2 and `jarsigner -verify` pass; Android 15 x86_64 emulator: launch, typing, persistence across force-stop/relaunch, hardware back behavior, touch bar above IME, Keystore secret round-trip via IPC, SAF Markdown import (correct `import` title + nested rows), SAF Markdown export readable in Downloads, signed release starts (R8 keep rule for `AndroidBridge`/`MainActivity`); `cargo check` + `clippy -D warnings` on `aarch64-linux-android`; 261 Vitest + typecheck pass. Limits: no Android CI/store signing, live-server sync not run on emulator, desktop cargo check blocked by missing Linux gtk/gobject dev libs in this env |

| M12 Online MCP server | **Done.** Replaced the M9–M10 desktop stdio sidecar/loopback bridge/installer hooks with a server-hosted online MCP gateway and app-host relay. Sync server: migration v5 `mcp_tokens` (`aum_` tokens hashed, scoped to `/api/mcp`), `/api/mcp/tokens` create/list/revoke, single-use host tickets + `/api/mcp/host` WebSocket hub, `/api/mcp` MCP Streamable HTTP POST/DELETE with `Mcp-Session-Id` session isolation, 45 s call timeout, 16/32 MiB caps, password-change revocation; app: `OnlineMcpHost` auto-connect/reconnect with hello/ping, per-session `OutlineService`/`createOutlineMcpServer` over app storage + live/queued writer with `BackgroundSync.runExclusive`, `mcpAllowWrites`, expectedVersion/checkpoint/idempotency, Settings panel on desktop/Android/web with status, tokens and HTTP client configs; removed Tauri sidecar `externalBin`, Rust bridge/outline lock commands, release sidecar build, Windows installer hooks and `mcp:build`/`mcp:bench` scripts | **Evidence:** 265 Vitest tests (37 files) incl. online session/tools/resources + host relay/reconnect/disconnect + snippet tests; Go unit + Postgres integration tests pass (`TestIntegrationMcpTokens`, `TestIntegrationMcpOnlineRelay`) incl. auth/revocation/session isolation; real Go server + Node `OnlineMcpHost` relay smoke: initialize (`Mcp-Session-Id`), `notifications/initialized` (202), `tools/list` (20 tools), `tools/call list_outlines`/`add_node`, `resources/read outline://work`, session DELETE, re-init `503` after host stop; `pnpm typecheck`, `pnpm build`, `pnpm build:web` pass. Limits: requires a signed-in app online; no GET SSE/resource push, OAuth, per-outline token scopes; per-client runtime smokes not repeated |
| M13 MCP OAuth | **Implemented.** Sync server `internal/server/oauth.go` + migration v6 (`oauth_clients`, `oauth_codes`, `oauth_refresh_tokens`, `mcp_tokens.expires_at/oauth_client_id`): RFC 9728/8414 discovery under `/.well-known/`, `WWW-Authenticate` resource_metadata on `/api/mcp` 401s, server-rendered `/api/oauth/authorize` (session cookie or inline login, CSRF, PKCE S256, loopback-port-flexible and explicitly registered hosted redirect URIs), `/api/oauth/token` (code + rotating refresh with replay revocation; access tokens are 1 h `aum_` tokens so MCP auth is unchanged), RFC 7591 `/api/oauth/register`, per-account clients with one-time secrets (`/api/mcp/oauth-clients`, Settings → OAuth clients) and Gemini config snippet. Consent form uses same-origin referrer policy so Origin validation works behind the proxy. Limits: single `mcp` scope, no CORS for browser clients |
| M14 People directory | **Implemented.** Account-scoped owner-only people Loro document (immutable random `p_…` ids, mergeable field maps, name op metadata, permanent tombstones) with migration v8 `people_documents`/`people_updates`/`people_snapshots` and `/api/people/{ensure,changes,updates/:device/:seq,snapshot,wait}` sync; local persistence/onboarding/account isolation/pending-upload retry/E2E wrapper reuse; People directory modal from WebShell More + desktop header More (search, CRUD, confirmed delete, sync/queue status, privacy note); accessible `@` picker in editable rows/node titles; opaque-id + escaped fallback mention syntax with code/math/link/email-safe parsing, readable plain exports and mention-aware search; mention chips/profile cards; durable `(person, outline)` rename/delete queue with minimal CRDT splices, `BackgroundSync.runExclusive`, read-only/missing blocked status and concurrent-rename winner dedup | Covered by Vitest + Postgres integration + Playwright people suite; server operators can read plaintext profile details when E2E is off and local browser/desktop storage is not encrypted at rest |

### Planned milestone details

#### M6 — Editing & content (v1.1)

Goal: power-editor features without breaking the instant-edit model (the focused row
stays a plain textarea; rendering work stays on non-focused visible rows).
M6 is implemented; see the milestone row for verification evidence. Design choices
recorded during implementation: rich text is plain Markdown source rendered as
styled runs (no formatted-span CRDT); selection is one contiguous visible range;
task checkboxes are leading `[ ]` / `[x]` Markdown markers in node text (the earlier glyph-based tri-state structured status map was removed at user request); clickable progress/horizon chips were later added as separate optional CRDT maps (`progress`, `horizon`; see Decisions), with inline clickable `#tag` chips and the focused-node hierarchy banking line in `OutlineView`;
reminders fire while the app is open (60 s due grace window, in-app toast plus Web
Notification when permission is already granted); recurrence is stateless from the
start token with optional finite `xN`; import is capped at 5 MB / 100k nodes / depth
200 and reads files through Tauri dialog + Rust command or a browser file input.

- **Multi-row selection**: Shift+click / Shift+Arrow range selection across visible
  rows, one focused row as anchor; bulk indent, outdent, move, collapse/expand,
  delete/cut/copy; one undo transaction per bulk action; selected-row styling and
  keyboard-accessible selection actions.
- **Drag-and-drop reordering**: drag a row or selected block/subtree; drop before /
  after / inside with visible indicator, auto-scroll, cycle guard, and one undo step;
  works with zoom/collapsed parents; keyboard equivalents remain.
- **Inline markdown rendering (simple rich text)**: render a safe inline subset
  (`**bold**`, `*italic*`, `~~strike~~`, `` `code` ``, `[text](url)`) on non-focused
  rows in the same pure-tokenizer style as M5 semantic highlights; markdown markers
  are hidden in the rendered row, while the focused textarea always shows raw source
  and text stays plain in Loro (no formatted span CRDT). Parse markdown first, then
  run semantic tokenization on plain formatted runs (dates/reminders still
  highlight inside bold/italic/strike/link text) and suppress semantic tokens inside
  inline code; resolve nested/overlapping syntax deterministically. Escape all React
  text (no raw HTML injection); links become anchors only for `http:`, `https:` and
  `mailto:` URLs (no `javascript:` / raw HTML), with opener outside the editor's
  focus path. Memoise parse results per row text; tests cover markdown, semantic
  composition, escaping, and focused-vs-unfocused rendering.
- **Markdown/OPML import**: file picker via Tauri dialog, parser for Markdown lists /
  headings and OPML 2.0 outlines, size/depth/cycle guards, errors as toasts, import as
  new outline or append at root; round-trip tests against existing exporters.
- **Markdown checkboxes**: a leading `[ ]` / `[x]` marker renders as a square
  checkbox on idle rows, node page titles and the focused editor; the focused
  textarea edits only the task body while the checkbox stays visible/clickable
  (typing a leading `[ ] ` converts live; Backspace on an empty task removes the
  box). Click or `Ctrl/Cmd+Shift+Enter` toggles it by rewriting only the marker (or
  prefixes `[ ]` when absent) in one undoable text splice; checked rows are
  muted/struck; Markdown task-list import/export round-trips; keyboard range
  toggles use one grouped undo. Replaces the earlier tri-state structured `status`
  map, status-cycle button, `status:` search filters, semantic status tokens and
  MCP `set_node_status` tool (removed as visually noisy).
- **Progress/horizon chips and view modes (implemented)**: optional separate CRDT maps
  store `progress: todo | doing | done` and `horizon: now | later`; compact text chips
  on rows and page titles cycle on click (unset → next → unset), appear on row
  hover/focus when unset, stay visible when set, and undo via Loro. `OutlineView` has
  a three-tab switch (`Outline` / `Kanban` / `Tasks`) shared by desktop and web:
  - **Kanban** (`KanbanView.tsx`) includes only `store.allRows()` rows with progress
    assigned (TODO/DOING/DONE), ignoring collapse and node-page zoom, in those three
    columns; unassigned and horizon-only rows are excluded. Cards show rich text,
    checkbox where present, status/horizon chips, parent crumb and Open; dragging
    between columns sets progress, and chips cycle on touch/mobile.
  - **Tasks** (`TasksView.tsx`) lists rows with any progress or horizon status
    (TODO/DOING/DONE/NOW/LATER; checkbox-only and plain rows are excluded), with
    All/Open/Done filters and counts, checkbox toggles, status chips, parent context
    and Open-in-outline. A task is done when its Markdown checkbox is checked or
    progress is `done`. Empty states explain how to assign a status.
  - Opening a card/task reveals/focuses the row in Outline; tag clicks in views switch
    to Outline search filtered by `tag:`. `OutlineStore.allRows()` caches the full
    expanded flatten separately from the collapse/zoom-aware `rows()`.
- **Inline tag chips**: idle rows and page titles render `#tag` tokens as clickable
  accent-wash chips that open `tag:<name>` search; focused rows keep raw text; tags in
  code/math/URLs stay literal.
- **Hierarchy banking line**: `OutlineView` draws an SVG stair-step line from the
  focused row's bullet up through its rendered ancestor bullets to the top-level
  ancestor, recalculated on focus, virtualization, scroll and resize.
- **Row control motion**: drag handles bank into place on hover/focus, controls get
  hover/active paper-well backing, collapse chevrons animate rotation, and dragged
  rows bank/lift above siblings; transitions honor reduced motion.
- **Highlight followups**: resolve date/time/reminder tokens to local due times using
  the default timezone and locale-aware month/weekday names (`Intl`); local reminder
  scheduling with in-app toast + Web Notification API when permission is available;
  click-to-edit date/time/reminder pills via a small date/time dialog; recurring
  rules (`daily` / `weekly`, optional finite `xN`) computed from the start token;
  structured search queries (`tag:`, `has:reminder`, `due:`). Focused-row backdrop
  stays deferred unless a real OS IME matrix is run and passes.

Acceptance: selection/drag-drop/import/checkbox/reminder tests (unit + Playwright);
markdown + semantic highlight composition tests, XSS/link-safety and escaping tests;
`pnpm bench` 100k gates + startup unchanged (visible-only render cost measured);
focused textarea stays raw; IME matrix (Japanese/Chinese/Korean + composition)
passes; old outlines open and round-trip unchanged.

#### M7 — Organization, search & data maintenance

Goal: find and organize across outlines and keep local/R2 data bounded.

- **Cross-outline search index**: incremental index over all local outline titles and
  texts (built from persisted snapshots/logs, updated on edits/imports; persisted next
  to index or rebuildable), search UI with outline name + breadcrumb/depth, open hit
  expands ancestors/clears zoom; cross-outline scan budget recorded in plan.
- **Worker split**: introduce `src/worker/model.worker.ts` for loading/merging or
  search warming if measurements require it; explicit structured-clone protocol,
  main-thread fallback, failure recovery, and startup/bench gates preserved.
- **Organization**: mirrors (references to nodes, alias rendering), tags parsed from
  inline `#tag` tokens, backlinks panel/index,
  tag/date filters; define CRDT-safe reference fields and tombstone behavior
  before coding; tests for concurrent edits/moves/deletes and cycles.
- **Change history**: per-node/document version checkpoints or Loro version browser
  with read-only history view and restore (as a new undoable commit); tests for
  remote merges and control of history storage growth.
- **Storage maintenance**: node tombstone GC (safe after history/compaction boundary,
  never resurrects deleted nodes), sync shard/snapshot GC (Worker `DELETE` API +
  authenticated retention policy, only after all known device frontiers pass),
  local index/state cleanup; crash-safety and multi-device frontier tests.
- **CI**: run a 10k-node bench regression in CI, keep full 100k bench as a release
  gate, document timing budgets.

M7 implementation decisions:

- **Cross-outline search** is a lazy, rebuildable in-memory index (`GlobalSearchIndex`):
  the active outline is updated incrementally from store text/structure events; other
  outlines load from persisted snapshots/logs on first use and are cached until
  invalidated. Results show outline title, breadcrumb and depth; selecting a hit opens
  the outline and reveals/focuses the node at the match. Tags come from inline
  `#tag` tokens; search accepts `tag:<name>` alongside
  the existing `has:reminder`, `due:` filters.
- **Node mirrors/backlinks** use plain inline text references `((nodeId|alias))`, so
  references are CRDT-safe, survive concurrent moves/text merges, and deleted targets
  render as missing links without creating cycles. Backlinks are derived from live
  texts; a panel lists rows referencing the focused node.
- **History** stores compact frontier checkpoints in a local per-outline
  `history.json` (not synced; capped). Preview uses `LoroDoc.forkAt`; restore uses
  `LoroDoc.revertTo` wrapped in the store undo manager, creating a new undoable commit
  without rewriting history.
- **Worker split**: re-evaluated after M7 index work there is no measured need
  (bench load ~0.9–1.0 s ≤ 1.5 s, search 15–17 ms ≤ 100 ms, memory < 500 MB); no
  worker is introduced; existing main-thread budgets remain gates.
- **GC**: Worker gains authenticated `DELETE`; the sync engine prunes shards covered by
  the current snapshot only after every listed device index is covered by that
  snapshot, then drops superseded snapshot files. Local tombstone GC is a manual
  Settings maintenance action (`Clean deleted rows locally`, one committed map
  deletion) with history checkpoints capped at 50; history can still restore a
  pre-GC version by design.

Acceptance: cross-outline search/index rebuild tests and perf measurement; mirror/
tag/backlink convergence tests; history viewer/restore tests; tombstone + shard GC
tests with multi-device state; Worker delete API tests; existing startup/bench gates
green; CI runs the 10k gate.

#### Deferred fixes carried from M6 (tracked, schedule after M7)

- **Reminder persistence / catch-up / permission**: persist fired reminder keys per
  outline, replay missed reminders within a bounded catch-up window on outline open,
  add an explicit Settings "Enable notifications" control instead of silently firing
  only if permission was already granted; closed-app delivery needs OS background/tray
  scheduling later.
- **Startup budget after M6**: re-measure release startup on a quiet machine; if
  `outline_ready` remains over the 500 ms warm target, lazy-load importers / markdown
  / reminder modules or split wasm/search initialization.
- **Focused-row highlight backdrop**: only attempt after a real Windows/macOS/Linux
  OS IME matrix (Japanese/Chinese/Korean composition + candidate window) passes.
- **Native dialog/link verification**: manually verify Tauri file dialog import and
  external link shell-open, or add a Tauri-driver test seam; keep Rust command tests.
- **OPML hardening**: replace the small tag scanner with WebView `DOMParser` if real
  OPML files with namespaces/entities fail; keep size/depth/node caps.

#### M8 — Sync, security & release

> Historical v0.1.x direction: Cloudflare Worker + R2 + D1/GitHub OAuth. Removed and
> replaced in v0.2.0 by the first-party self-hosted Postgres + Docker sync server (see
> "Web version and first-party sync server" above). Kept as implementation history.

Goal: production sync, security boundaries, and shippable builds.

- **Deploy + multi-user backend**: deploy the Worker to a real Cloudflare account and
  R2 bucket, set `AUTH_TOKEN`/`USER_ID`; add OAuth identity + D1 token/user table
  (mint/revoke scoped tokens, user prefixes), migrate the settings flow from a single
  personal token; tests against the Worker handler + fake R2 and one real deployment
  smoke from two devices.
- **End-to-end encryption**: encrypt framed snapshot/shard payloads with
  XChaCha20-Poly1305 using the reserved blob flag bit; derive the key with Argon2id
  from a user passphrase + per-install salt stored in settings; keychain holds the
  unlocked derived key/material; setup/unlock/change-passphrase UI, error handling on
  wrong key, metadata/size caveat documented; two-device decrypt tests and old
  unencrypted-blob compatibility decision.
- **Outline lifecycle**: remote outline deletion + outline-list versioning (tombstones
  or manifest), conflict rules, sync of all outlines in the background (not only the
  open outline), retry queue across outline switches/app close, and UI to un-hide
  locally hidden remote ids; Worker CORS configuration only for an explicitly enabled
  browser origin if a web client follows.
- **Platform + release**: Windows primary build with installers (MSI/NSIS), macOS
  build/sign/notarize checklist, Linux best-effort validation; run real keychain,
  single-instance, window-state, native multi-instance sync convergence and
  IME/clipboard matrix per platform; automate native Tauri smoke via CDP (or stable
  tauri-driver) on Windows CI; full a11y pass (axe +
  screen-reader/virtual-row semantics); execute the GitHub Actions workflow (requires
  push/deploy approval — never automatic), verify installers and document release
  steps.

Acceptance: deployed Worker smoke from two devices; OAuth/revocation + encrypted
two-device sync tests; remote delete/unhide/background sync tests; green CI on push
(web + Rust + Windows native smoke); installers built and plan/README updated.

M8 implementation status (code complete; external deployment/CI pending):

- **Auth backend**: Worker supports legacy static `AUTH_TOKEN`/`USER_ID` and optional
  D1 (`sync-worker/schema.sql`) per-user tokens with SHA-256 hashes, expiry, revoke,
  admin issue for the legacy token, and GitHub OAuth device flow
  (`/auth/status`, `/auth/device`, `/auth/verify`, `/auth/callback`, `/auth/poll`)
  with HMAC-signed state; `FakeD1` + injected provider fetch cover tests. CORS is
  off unless `CORS_ORIGIN` is explicitly set. Settings gains GitHub sign-in and
  Revoke token; Rust `sync_http` supports POST and optional auth/content type.
- **E2E encryption**: `src/sync/crypto.ts` wraps every remote PUT/GET with
  XChaCha20-Poly1305 (`AUO1` flags bit 0 + 24-byte nonce + header AAD), Argon2id
  wraps a random master key with per-settings salt, OS keychain account
  `sync-e2e-key` stores the unlocked key, Settings has Enable / Unlock / Lock /
  Change passphrase / Use recovery key (`aur1:` recovery code) controls. Legacy
  unencrypted blobs pass through during migration; old plaintext objects are not
  re-uploaded automatically.
- **Lifecycle**: Worker `POST /v1/delete-outline`; Settings delete-open-outline-
  everywhere and hidden-outline restore; `BackgroundSync` catches up all idle local
  outlines sequentially on a 30 s interval/events, persists pulls through
  `OutlineSession`, updates sidebar titles, retries failures per outline, and pauses/
  waits during outline switches to avoid live-engine races. No manifest tombstones:
  another device with a local copy can re-upload a remotely deleted outline, and
  remote deletion is immediate key removal (recorded risk).
- **Release/CI**: `pnpm-workspace.yaml` (`allowBuilds: esbuild`) fixes CI's
  `ERR_PNPM_IGNORED_BUILDS`; `pnpm install --frozen-lockfile` passes locally.
  `pnpm tauri build` produced `au-outline_0.1.0_arm64_en-US.msi` (4.33 MiB) and
  `au-outline_0.1.0_arm64-setup.exe` (3.07 MiB) under `src-tauri/target/release/bundle/`.
  Installer signing/notarization and launch verification were not run.
  `.github/workflows/release.yml` (added after M10; sidecar cross-build removed in
  M12) verifies tag/app versions, builds installers for Windows x64/ARM64
  (MSI/NSIS) and Linux x64 (`deb`/AppImage) with Tauri updater signatures
  (`TAURI_SIGNING_PRIVATE_KEY` repository secret required; private key never
  committed), builds prebuilt Linux server tarballs
  (`au-outline-sync-linux-amd64.tar.gz`, `au-outline-sync-linux-arm64.tar.gz` with
  `dist-web`), generates `latest.json` via `scripts/generate-updater-manifest.mjs`,
  and publishes a GitHub Release with the `.sig` files, `latest.json` and
  `SHA256SUMS.txt` on `v*` tags or manual dispatch. Installers remain unsigned.
  Release history:
  - `v0.1.0` — M10 MCP reads/writes foundation and first Windows x64/ARM64 MSI/NSIS + Linux x64 deb/AppImage artifacts with `SHA256SUMS.txt`.
  - `v0.1.1` — light/dark theme switch (persisted `theme` setting, OS color-scheme default) plus CI/E2E stabilization; same asset matrix.
  - `v0.1.2` (tag `v0.1.2`, commit `9f8b47f7`) — node pages with hash routes/deep links/browser back and editable breadcrumb/title headers, MathJax inline/display rendering, optional status placeholders revealed on row hover/focus, full-screen sectioned Settings (Sync, Encryption, MCP server, Maintenance), and Windows installer sidecar shutdown hooks; same unsigned asset matrix and `SHA256SUMS.txt` (`https://github.com/aurghya-0/au-outline/releases/tag/v0.1.2`). The hooks (`src-tauri/windows/hooks.nsh` for NSIS preinstall/preuninstall and `src-tauri/windows/kill-sidecar.wxs` WiX custom action/component ref) stop a running `au-outline-mcp.exe` before file replacement/uninstall; local MSI table inspection confirmed `KillMcpSidecar` in `CustomAction`/`InstallExecuteSequence`, and both installer bundles compile.
  - `v0.1.3` — Markdown `[ ]`/`[x]` checkboxes visible while editing (body-only textarea, live conversion, page-title support); separate optional `progress`/`horizon` CRDT maps with clickable TODO/DOING/DONE and NOW/LATER chips on rows/page titles; inline clickable `#tag` chips; focused-node hierarchy banking line; sidebar masthead icon removed; reference-setting ruled-page redesign with blue/grey/red/purple palettes in light/dark (8 total), banking row motion and a sidebar index ledger; MCP reads expose progress/horizon; `PRODUCT.md` and `DESIGN.md` added. Same unsigned asset matrix and `SHA256SUMS.txt` (`https://github.com/aurghya-0/au-outline/releases/tag/v0.1.3`).
  - `v0.2.0` (tag `v0.2.0`) — removed Cloudflare Worker/R2/D1/GitHub OAuth sync and rewrote the first-party self-hosted `sync-server/` in Go (Postgres + filesystem blobs, Docker Compose/Caddy + optional direct TLS, open signup, account/session/password/delete settings, Argon2id, rate limits, hardened streaming uploads, cookie web sessions, device tokens, cursor feed/snapshots/tombstones); added a distinct responsive web shell with home/sign-up/login gate, mobile outline drawer, web account centre, IndexedDB owner-scoped storage, Web Locks, memory-only E2E key, and unchanged desktop UI + local-only startup with Settings sign-in. Release assets: unsigned Windows x64/ARM64 MSI/NSIS, Linux x64 deb/AppImage and `SHA256SUMS.txt` (`https://github.com/aurghya-0/au-outline/releases/tag/v0.2.0`). Server/web deploy: checkout the tag and run `sudo ./deploy/deploy.sh <domain>` (local Docker build; GHCR publishing not wired yet); back up `pg-data` + `blob-data` before upgrades.
  - `v0.2.1` (tag `v0.2.1`) — release workflow builds prebuilt static Linux server tarballs (`au-outline-sync-linux-amd64.tar.gz`, `au-outline-sync-linux-arm64.tar.gz` with `dist-web`) included in `SHA256SUMS.txt`; `deploy/deploy.sh` now deploys the prebuilt binary with systemd + host PostgreSQL + host Caddy (download + checksum verification, random DB password, role/database bootstrap, loopback systemd service, backups in `/var/lib/au-outline/blobs`), removing VPS-side Docker/Go/Node builds for small/low-RAM servers; Docker Compose remains an optional local/dedicated-host path. Also includes the web Admin dashboard (per-user storage insights, role and disable/enable controls in web Settings), instant cross-client sync (server `/wait` wakeups + 250 ms push debounce), CRDT conflict recovery checkpoints/toasts with focused-buffer three-way merge and unload journal fallback, the full public landing home page, and Enter continuation for checkbox rows. Release assets: unsigned Windows x64/ARM64 MSI/NSIS + Linux x64 deb/AppImage + Linux server amd64/arm64 tarballs + `SHA256SUMS.txt` (`https://github.com/aurghya-0/au-outline/releases/tag/v0.2.1`).
  - `v0.2.2` (tag `v0.2.2`) — bidirectional outline deletion (local deletes queue/call `DELETE /api/outlines/:id`; server tombstones, `410`s and `/wait` `deletedAt` remove local copies, including active outlines, via live and background sync), real product screenshot plates on the landing page, Serif/Sans/Monospace writing-font options in Appearance for desktop and web, high-contrast retuned palettes, and the expanded 79-test E2E suite. Same unsigned asset matrix: Windows x64/ARM64 MSI/NSIS, Linux x64 deb/AppImage, Linux server amd64/arm64 tarballs and `SHA256SUMS.txt` (`https://github.com/aurghya-0/au-outline/releases/tag/v0.2.2`).
  - `v0.2.3` (tag `v0.2.3`) — row baseline alignment fix: drag handle, bullet/triangle controls, writing line, status chips and focused textarea now share the row's 24px line box across fonts and palettes, covered by an E2E alignment guard (80 E2E tests). Same unsigned asset matrix and `SHA256SUMS.txt` (`https://github.com/aurghya-0/au-outline/releases/tag/v0.2.3`).
  - `v0.2.4` (tag `v0.2.4`) — mobile web UX overhaul: 14px tree indents with subtle guides, 32px chevron/bullet controls, 15px idle / 16px editable text, stacked TODO/NOW badges, compact 44px header/toolbar targets with a More menu (History/Export/Import/Shortcuts), a touch editing bar above the keyboard (outdent, indent, status/horizon cycles, move up/down, add child, delete), and the web footer (`Saved locally`) replaced by a header cloud-check sync indicator. Palettes moved to shared neutral light/dark surfaces with vibrant red (`#e11d2e`/`#ff4d5a`), blue (`#1d5bff`), purple (`#7c3aed`/`#a855f7`) and grey accents; refreshed home screenshots, 83 E2E tests. Same unsigned asset matrix and `SHA256SUMS.txt` (`https://github.com/aurghya-0/au-outline/releases/tag/v0.2.4`).
  - `v0.3.0` (tag `v0.3.0`) — Kanban and Tasks views for an outline (Kanban grouped by progress/horizon with drag/drop and status chips; Tasks list with All/Open/Done filters) plus account-based multiplayer: shared outlines by username with owner/editor/viewer roles and ACLs, member management/Share dialog, read-only viewers, live WebSocket presence, remote cursors/selections, row peer badges, immediate update wakeups with `/wait` fallback, and revocation/deletion propagation with the v4 membership migration; 261 Vitest tests / 36 files and 87 E2E tests. Same unsigned asset matrix and `SHA256SUMS.txt` (`https://github.com/aurghya-0/au-outline/releases/tag/v0.3.0`).
  - `v0.3.1` (tag `v0.3.1`) — Tauri v2 Android app (`com.auoutline.app`) with mobile WebShell header/menu, touch editing bar, hardware back handling, Android Keystore secrets, SAF import/export, in-app light/dark system status/navigation bar theming, signed AAB native debug symbols (`debugSymbolLevel = "FULL"`, `line-tables-only` Rust debug info), and `pnpm android:dev`/`android:build`/`android:build:aab` scripts; same desktop/web asset matrix and `SHA256SUMS.txt` release workflow (`https://github.com/aurghya-0/au-outline/releases/tag/v0.3.1`).
  - `v0.4.1` (tag `v0.4.1`) — online MCP server: sync server `/api/mcp` MCP Streamable HTTP gateway with hashed revocable MCP tokens (`mcp_tokens`, migration v5), single-use host tickets and authenticated app WebSocket relay, app-side `OnlineMcpHost` with per-session MCP SDK server executing read/write tools against desktop/Android/web app storage and live sync, Settings online MCP panel/token create-revoke/HTTP client snippets, and removal of the desktop stdio sidecar/bridge/installer hooks; same desktop/web asset matrix and `SHA256SUMS.txt` release workflow (`https://github.com/aurghya-0/au-outline/releases/tag/v0.4.1`).
  - `v0.4.2` (tag `v0.4.2`) — sync catch-up performance: remote update pulls now fetch blobs concurrently (6 at a time), merge up to 50 updates per Loro `importBatch` with one mirror/UI notification, and persist sync state once per chunk instead of once per update (failed downloads still apply the contiguous downloaded prefix); same desktop/web asset matrix and `SHA256SUMS.txt` release workflow (`https://github.com/aurghya-0/au-outline/releases/tag/v0.4.2`).
  - `v0.4.3` (tag `v0.4.3`) — MCP OAuth 2.1/PKCE for Gemini and similar clients: RFC 9728/8414 discovery, RFC 7591 dynamic registration, per-account OAuth clients, hosted custom redirect URI configuration and consent-form Origin handling; release branch also includes the Android APK/AAB build helper. Same desktop/web asset matrix and `SHA256SUMS.txt` release workflow (`https://github.com/aurghya-0/au-outline/releases/tag/v0.4.3`).
  - `v0.4.4` (tag `v0.4.4`) — public read-only node links at `/share/<token>` with owner copy/revoke controls; private account-wide People directory (owner-only encrypted Loro document) and `@[Name](au-person:p_…)` mentions with accessible picker, cross-outline rename/delete propagation, and privacy-preserving sync; Android APK/AAB GitHub Actions workflow with optional keystore secrets and `android-release` artifact upload. Same desktop/web asset matrix and `SHA256SUMS.txt` release workflow (`https://github.com/aurghya-0/au-outline/releases/tag/v0.4.4`); the Android workflow uploads `android-release` on `v*` tags.
  - `v0.4.5` (tag `v0.4.5`) — release workflow builds the Android APK/AAB (reusing `android.yml`) and attaches them to the GitHub Release, covered by the combined `SHA256SUMS.txt` (unsigned unless keystore secrets are set); Android CI installs `platforms;android-37.0`. Same desktop/web asset matrix (`https://github.com/aurghya-0/au-outline/releases/tag/v0.4.5`).
  - `v0.4.6` (upcoming) — fix the blank Android Settings screen when sync is not configured (regression-covered with a mocked Android bridge); add automatic desktop updates (Rust background updater checks the published `latest.json` after startup and every 30 min, downloads/verifies/installs/relaunches; release workflow publishes signed updater artifacts + `latest.json`; web and Android excluded).
- **Evidence**: 182 Vitest tests (25 files) incl. crypto/recovery/wrong-key,
  background sync, OAuth device flow, Worker D1/revoke/CORS/delete; 50 Playwright
  tests including M8 two-device encrypted sync, OAuth sign-in/revoke, background
  title catch-up, hidden restore and delete everywhere; Rust 9 tests and clippy/fmt
  pass; release Tauri build succeeds.
- **Pending / not verified here**: actual Cloudflare Worker/R2/D1/OAuth deployment
  and real two-device smoke (no Cloudflare credentials/wrangler auth in this
  environment), automated Windows native smoke, macOS/Linux keychain/runtime
  validation, real installer install/launch, and the full OS IME/clipboard/a11y
  matrix. GitHub Actions CI (web + Rust) is green and the `v0.1.0` / `v0.1.1` / `v0.1.2` / `v0.1.3` / `v0.2.0` / `v0.2.1` / `v0.2.2` / `v0.2.3` / `v0.2.4` / `v0.3.0` / `v0.3.1` / `v0.4.1` / `v0.4.2` / `v0.4.3` / `v0.4.4` / `v0.4.5`
  tags publish unsigned Windows x64/ARM64 and Linux x64 installers (plus Linux server tarballs from v0.2.1); the historical
  Cloudflare M8 milestone was superseded by the v0.2.0 self-hosted server cutover,
  while installer signing and platform validation remain pending.

#### M9 — Local MCP server: read-only foundation (stdio) (superseded by M12 online MCP)

> Superseded: the desktop stdio sidecar, loopback bridge and installer packaging described below were removed in M12. The read service, tool/resource definitions and mutation operations in `src/mcp/` are reused by the online MCP app host.

Goal: any MCP-capable coding agent can inspect all local outlines through one
standard stdio server, with the desktop app open or closed, without duplicating
outline semantics or exposing network access.

- **Architecture**: standalone TypeScript sidecar `au-outline-mcp` under `src/mcp/`
  (dev command `pnpm mcp`) reusing `src/model/*`, `store/outlineStore.ts`,
  `search/globalSearch.ts`, import/export and formatting code. It reads the app-data
  directory with an `FsOutlineStorage` implementation of the same layout: atomic
  `snap.loro`, CRC-framed append `log.bin`, index file, tolerant corrupt-tail open.
  Rust `files.rs` stays the desktop file authority; shared fixture bytes and
  round-trip tests keep both implementations compatible. M9 spike result: Bun compile
  cannot follow Loro's loose WASM/snippet assets and Node SEA was unnecessary once
  `esbuild` bundled with `loro-crdt/base64` (WASM inlined); `bun build --compile` then
  produces a standalone executable so agent configs do not depend on Node/tsx on PATH.
- **Protocol**: standard MCP over stdio (JSON-RPC) using the official TypeScript MCP
  SDK. Initialize/version negotiation, tools and resources capabilities, structured
  errors, cancellation, cursor pagination. M9 opens no TCP port, no HTTP server and
  makes no network calls; it only reads local outline files.
- **Read-only tools** (all bounded and side-effect free):
  - `list_outlines` — id, title, updatedAt, node count, local-only marker.
  - `get_outline` — tree rows with node id/parent/depth/rank/text; cursor
    pagination (`limit` default 200, max 1000) and optional subtree root; max depth and
    response-byte caps; collapsed/zoom state is desktop UI state and not applied.
  - `get_node` — text, ancestors, direct children, tags and same-outline
    backlinks; missing ids return a structured `node_not_found`.
  - `search_outlines` — reuse global search semantics (`tag:`,
    `has:reminder`, `due:`) with outline title, breadcrumb, match index/length, result
    cap and cursor; warm caches stay per-sidecar-process.
  - `export_outline` — Markdown, OPML or JSON string with the same byte cap as import.
- **Resources**: `outline://{outlineId}` (Markdown representation) and
  `outline://{outlineId}/node/{nodeId}` (subtree), with list metadata. Resources are
  snapshot reads of disk state; no subscription notifications in M9.
- **Safety/limits**: validate outline ids against the index and allowed filename
  charset, reject path traversal/symlinks, never read settings/sync tokens/keychain or
  files outside the app-data outlines directory; cap node count/response bytes and
  truncate with a warning; read-only open never writes snapshots/logs/index; friendly
  error codes (`outline_not_found`, `node_not_found`, `invalid_cursor`,
  `outline_too_large`, `unsupported_format`).
- **Client compatibility**: stdio is the common transport for all listed agents.
  `au-outline-mcp config <client>` (and Settings → MCP panel with a copyable command)
  prints the exact config/CLI invocation for **OpenAI Codex**, **Claude Code**,
  **Antigravity**, **Pi** and **Oh My Pi (omp)**; M9 records the current config
  path/schema for each release in `docs/mcp.md` rather than assuming they share one
  format. No per-client protocol forks. Validate with MCP Inspector plus each listed
  client that is installed in the test environment (record unavailable clients).
- **Performance/gates**: sidecar initialize response and `list_outlines` recorded;
  `get_outline` stays responsive on a 100k-node outline via pagination (target first
  page ≤ 500 ms after lazy load, search ≤ 100 ms warm);
  memory/response caps prevent dumping whole large outlines accidentally.

Acceptance: MCP protocol/tool/resource unit tests against a temp app-data directory
and in-memory client; storage fixture parity with Rust `files.rs`; read-only assertions
(no file mtime/content changes); pagination/limits/security path tests; 100k pagination
and search measurements recorded; MCP Inspector smoke and client config generation
tests for all five clients; no network listener or secret access.

**M9 implementation status (done).** 33 new Vitest tests cover storage/frame parity,
security/read-only, pagination/limits/errors, search/filter/cache invalidation,
exports/resources, in-memory MCP protocol, real stdio entrypoint, and config output
for all five clients. `scripts/mcp-bench.ts` measured 100k: initialize 237.2 ms,
list_outlines 603.5 ms, first page after load 266.0 ms, second page 16.1 ms, search
warm-up 1231.8 ms, warm search 9.7 ms. Built executable verified with MCP Inspector
2.21.0 CLI and SDK client; installed-client smokes passed for Claude Code 2.1.332
(`claude mcp list` → Connected) and Pi 1.11.0 (`pi mcp list` → connected, 5 tools,
offers resources) using isolated temp configs; Codex/Antigravity unavailable, omp
19.8.15 config docs checked but non-interactive `render-system` did not load MCP
entries. Details and client setup matrix live in `docs/mcp.md`.

#### M10 — MCP writes, live app bridge, safety and shipping (superseded by M12 online MCP)

> Superseded: the M10 sidecar/bridge/locks were replaced by the online MCP gateway + app host in M12; the write tool schemas, operations and safety semantics carry over to the online app host.

Goal: agents can safely edit outlines with normal CRDT/undo/history semantics, both
while the desktop app is running and when it is closed, and the sidecar ships with
the app.

- **Single-writer concurrency**: add a per-outline lock (`outline.lock` with owner
  mode, pid, token, timestamp/heartbeat) acquired by the desktop when opening an
  outline and by the sidecar for standalone writes; stale-lock recovery only when the
  recorded process is dead or lease expired. Never allow two processes to append the
  same log concurrently.
  - **Running app bridge**: when the app holds the lock, the desktop exposes an
    authenticated loopback endpoint (`127.0.0.1` ephemeral port; random 32-byte token
    in an owner-only app-data file; same-user access check; no network exposure) that
    forwards outline operations to the live `OutlineStore`/`OutlineSession` via Rust
    IPC/Tauri events. Sidecar mutating tools route through the bridge so UI, undo,
    autosave and sync behave exactly like local edits. Bridge has no settings/keychain
    or filesystem commands and can be stopped from Settings; only outline operations
    are forwarded.
  - **Standalone mode**: if the app is not running and the lock is free, the sidecar
    opens the store, applies an atomic operation/grouped undo transaction, flushes
    through the same framing/compaction/atomic-write logic, captures a checkpoint and
    releases the lock; the next app open reads the updated disk state. If the lock is
    held but the bridge is unreachable, return `outline_in_use` (never fall back to a
    blind file write).
- **Write tools** (opt-in; disabled unless enabled):
  - `create_outline(title, markdown?)`, `rename_outline` / `set_outline_title`,
    `delete_outline` (moves to a recoverable local trash/checkpoint, never deletes R2
    objects), `append_markdown` / `paste_outline` under root or a target node.
  - `add_node`, `set_node_text`, `move_node` (before/after/inside
    with cycle rejection), `indent_node`, `outdent_node`, `delete_node` (Loro
    tombstone, recoverable via history/trash).
  - `apply_edits` — ordered batch of the above in one Loro commit/undo step, with
    `dryRun: true` returning the predicted diff/changed ids without committing.
  - `list_history` / `restore_checkpoint` for recovery/debugging.
  - Every result returns the new outline frontier/version plus changed node ids and
    warnings. Mutations accept `expectedVersion` (frontier from a prior read) and
    return `version_conflict` with the current version if stale; `apply_edits` accepts
    an `idempotencyKey` so client retries do not duplicate edits. Mutations rejected
    before writing leave files untouched.
- **Safety and recoverability**:
  - Writes are off by default (`settings.json` `mcpAllowWrites: false`) and can be
    forced read-only with `--read-only`; Settings → MCP shows bridge state, write
    toggle, path and disconnect action.
  - Accurate MCP tool annotations (`readOnlyHint`, `destructiveHint`), explicit limits
    on batch size/text bytes/nodes per call, automatic checkpoint before the first
    write in a session (capped), metadata-only audit log (`mcp.log`: timestamp,
    clientInfo, tool, outline/node ids, frontier, duration, outcome; no note text or
    secrets) with rotation.
  - Never expose sync tokens/keychain/settings or direct R2 writes; sync remains the
    desktop engine. If a local outline is locked/encrypted by an M8 feature, tools
    return `outline_locked` unless the running app's unlock state authorizes the
    operation.
  - Resource update notifications (`notifications/resources/updated`) for subscribed
    `outline://` URIs when edits arrive through the live bridge; standalone reads
    always read current disk state.
- **Distribution and client setup**:
  - Build the sidecar for Windows/macOS/Linux, sign/package alongside the Tauri
    installers (externalBin/sidecar), keep version handshake equal to app version and
    fail with an actionable update message on mismatch. Stable binary path is what
    client configs point to; no rebuild/install per agent.
  - `au-outline-mcp config <codex|claude|antigravity|pi|omp>` and `docs/mcp.md` cover
    exact install snippets; Settings → MCP copies the command and shows the sidecar
    path. Update README quickstart and plan with measured write round-trip latency.

Acceptance: tests for open-app bridge edits appearing in UI and undo/sync; closed-app
standalone writes loading on next open; concurrent edits/conflict/idempotency/lock and
stale-lock crash recovery; batch is one undo step and dry-run changes nothing; write
defaults disabled, destructive recovery via checkpoint/trash, audit log contains no
note text/secrets; resource update notifications; installer includes working sidecar;
smoke test each listed client where installed (Codex, Claude Code, Antigravity, Pi,
Oh My Pi) plus MCP Inspector; write latency recorded.

**M10 implementation status (done).** Shared `src/mcp/operations.ts` implements all
edit primitives for both the sidecar writer and the live app bridge; batch edits use
one undo grouping and dry-run clones the store without disk writes. `OutlineWriter`
enforces opt-in writes, routes app-locked/open-outline mutations through the Rust
loopback bridge (bridge auth token + appVersion handshake), and otherwise locks,
validates, checkpoints (first write/session/outline), persists atomically, updates the
index, and releases. `delete_outline` moves the directory to `trash/` and hides the id;
R2 is untouched. Audit lines contain only metadata (no text/settings/secrets) and
rotate at 1 MiB. Rust bridge/lock normalization/symbols: `src-tauri/src/bridge.rs`;
Tauri `externalBin` ships `au-outline-mcp.exe` next to the app executable. Verified:
239 Vitest tests (31 files; 24 new M10), 52 Playwright tests, native release bridge/
undo/relaunch smoke (app data backed up/restored), standalone latency 29.3 ms avg
`set_node_text` / 10.9 ms `create_outline`, native bridge first write 37.5 ms audit
duration. Full `pnpm tauri build` produced MSI (79.96 MiB) and NSIS (56.08 MiB)
installers including the sidecar; the bundler needed an alternate TEMP directory on
this host (default TEMP hit WinAPI NUL errors during main-binary temp copy). The
GitHub release workflow cross-builds the sidecar and installers for Windows
x64/ARM64 and Linux x64 on `v*` tags. Installer signing/notarization, actual
install/launch and non-Windows runtime checks were not run locally. Installed client
smokes carry from M9 (Claude Code, Pi); Codex/Antigravity not installed; omp
non-interactive session smoke still not recorded.

### Still out of scope after M10

Mobile/iOS/Android clients, plugins, attachments/images, invite acceptance, comments,
per-outline encryption keys, and a rich-text block editor remain explicit non-goals
(account-based sharing, permissions, live multiplayer and public node links are
implemented above).
The web client is implemented in v0.2.x; online MCP (HTTP endpoint + app relay) is
implemented in M12/v0.4.1; OAuth 2.1 for `/api/mcp` (discovery metadata, PKCE
code flow, per-account clients + dynamic registration, migration v6) followed in M13.
GET SSE streams/resource push,
per-outline token scopes, arbitrary filesystem/terminal tools, and agent-triggered
sync/deploy control remain out of scope.

## Testing

**Current suite (v0.4.5 Go server + responsive web shell + admin dashboard + realtime sync + multiplayer + public node links + private people directory/mentions + online MCP OAuth): 285 Vitest tests in 41 files, 93
Playwright E2E tests.** Earlier per-milestone counts below are historical snapshots
and include tests for the removed Cloudflare Worker where noted.

- **Unit / property (Vitest)** — pure `model/`: ranks, ordering tie-break, flatten,
  cycle guard, delete/merge/cut semantics, diff/splice round-trip, paste indentation,
  clipboard subtree serialisation, OPML. Store: notification split (node/structure/
  generic), incremental row cache compared against fresh flatten after every op in
  seeded random sequences (incl. zoom, undo/redo, hidden inserts, collapsed-parent
  expand, removal of collapsed parents), rank rebalance.
- **Persistence (Vitest)** — `OutlineSession` against an in-memory `OutlineStorage`:
  debounce (fake timers), incremental records, no-op flush detection, compaction,
  append failure → error status + retry with same change, edits made while an append is
  in flight kept pending, corrupt tail ignored, index parse tolerance incl. hidden
  remote ids, base64 round-trip. Rust `files.rs` tests: framing round-trip, torn
  tail / bad CRC / garbage tail stop parsing, path-id validation, compaction flow.
- **CRDT convergence** — seeded random-operation generator applied to two Loro
  replicas (snapshot fork + `export({mode:"update"})`/`import`), assert rows, texts,
  node records and snapshot reload equal; includes concurrent text edits in one node,
  same-gap inserts (rank tie-break), concurrent move cycle, delete/move race, and local
  undo leaving remote edits untouched.
- **Sync engine/transport (Vitest, `src/sync/`)** — blob framing/encryption-flag
  rejection/sha256; cursor API URL encoding, raw bodies, 404/null handling, hash
  verification, error parsing, URL normalization/validation; `OutlineSyncEngine` v2
  against `MemorySyncApi` with fault injection: two replicas converge both ways,
  concurrent same-node text merge, snapshot boot without covered updates, remote
  snapshot over local pending edits, compaction threshold + hash tamper/recovery,
  stale snapshot rejection, device-seq retry after upload failure, network failure
  mid-pull recovery, debounce auto-push, backoff auto-retry, in-flight edits pending,
  corrupt state rejected, status callbacks; `BackgroundSync` idle-outline sync,
  title updates, error isolation, locked endpoint and partial-pull persistence.
  Encryption wrapper tests cover opaque remote frames, wrong-key failure and
  snapshot decryption.
- **Go sync server tests (`sync-server/internal/**`, Postgres integration via `TEST_DATABASE_URL`)** — real HTTP app +
  API against Postgres (Argon2id/legacy scrypt/rate limiter/blob unit tests are pure Go):
  health, cookie login/me/logout, open signup/config, login rate limits, device token
  create/list/revoke,
  desktop device-token login + bearer logout revocation, account rename/sessions/
  password-change revocation/delete + blob cleanup, cross-origin
  rejection, update size/empty/limit checks, quota, outline scoping, cursor ordering and
  changes pagination, `(deviceId, seq)` idempotency + `409`, raw update/snapshot
  download with SHA-256, snapshot monotonicity/pruning/delta, tombstones blocking
  writes, public node share create/update/revoke/ACL/quota and blob cleanup, owner-only
  people document atomic ensure/cursor sync/device idempotence/snapshots/wait/account
  isolation/quota/blob cleanup, bounded long-poll wait, test-mode reset/dump and purge.
  `scripts/sync-test-server.ts`
  starts disposable Docker Postgres + the Go binary with `AU_OUTLINE_TEST_MODE=1`
  (`/__reset`, `/__dump`, `tester`/`test-password`); Playwright's auto fixture resets
  each test and the test-mode request gate serializes resets with in-flight API calls.
- **Rust** — 7 tests: files framing/CRC/torn tail, path-id validation, compaction flow,
  settings+sync-state roundtrip; net URL/method validation; keychain roundtrip
  (Windows, isolated self-test service). Single-instance and window-state plugins
  were verified on the release Windows exe (second launch exits and leaves one
  process; moved/resized window restored after close + relaunch).
- **Search (Vitest, `src/search/search.test.ts`)** — case-insensitive document-order
  matches including collapsed descendants/depths/match indexes, empty queries,
  edits/new nodes/deletes/undo after warming, searches before warm completes,
  substring matches; store `revealNode` expands ancestors/leaves unrelated zoom and
  text-change subscriber notifications.
- **Highlighting (Vitest, `src/model/highlight.test.ts`)** — table-driven relative/weekday/ISO/month dates (+ invalid/leap), 24h/12h/time ranges, reminders (date/time combinations, invalid, spacing), overlap order, URL/email exclusions, and todo words remaining plain; tokenizer cost ~0.008 ms/row measured locally.
- **M6 additions (Vitest, 19 files / 156 tests at M6 point; current suite 245 tests / 34 files)** — markdown parser (markers, nesting, safe URL allowlist, HTML literal), rich-text composition (semantic inside emphasis/link, suppressed inside code), checkbox parse/split/toggle + Markdown task-list round-trip, importers (Markdown headings/lists + multiline round-trip, OPML round-trip/entities/self-closing, malformed/limits), reminders (locale dates, times/ranges, recurrence, next occurrence, editor resolution), scheduler (due grace/fired keys/next scan), checkbox toggles + bulk store ops (indent/outdent/move/drop/collapse/delete undo grouping, snapshots), reminder/tag search filters, locale-aware highlight names.
- **M7 additions (Vitest, 22 files / 167 tests)** — cross-outline lazy index/rebuild/live refresh/tag+reminder filters; #tag and node-ref parsers; history checkpoints (preview, undoable restore, dedupe/cap/corrupt); store tombstone GC + cross-replica convergence; Worker DELETE; sync prune blocked when a device frontier is ahead and allowed when covered; mirror/tag/backlink markup in markdown/rich text.
- **M8 additions (Vitest, 25 files / 182 tests)** — sync crypto (XChaCha20-Poly1305, tamper/wrong-key, legacy pass-through, passphrase re-wrap, recovery import, encrypted two-device sync + encrypted snapshot hash); Worker D1 tokens/scoping/revoke/admin, GitHub OAuth device flow with fake provider, bad OAuth state, unconfigured OAuth, optional CORS, delete-outline; OAuth client helpers; BackgroundSync push/pull/title update, per-outline error isolation, persistence, locked-endpoint skip; remote delete helper.
- **M8 E2E (Playwright, 4 new tests)** — two-device encrypted setup/lock/unlock/reload/recovery decrypt; GitHub OAuth sign-in/token storage/revoke; background sync of an idle outline + title update on second device; hidden remote restore and delete-everywhere. Existing sync/guardrails tests updated for auto-updated discovered titles.
- **MCP M9 (Vitest, 33 new tests)** — frame CRC/torn-tail + shared fixture parity with
  Rust `files.rs` (atomic snapshot/log fixture); `FsOutlineStorage` id validation,
  symlink/path-escape rejection, read-only methods, local-only marker; service
  pagination/subtree/depth/byte caps/node errors/filter search/cache invalidation/
  exports/resources/read-only mtime+bytes; in-memory MCP initialize/tools/resources/
  structured errors/stdio CLI; config generation for all five clients and CLI output.
- **MCP M10 (Vitest, 24 new tests)** — shared edit operations (undo batch, dry-run,
  cycle rejection, changed ids); writer opt-in/`--read-only`, standalone create/edit/
  rename/delete-trash, expectedVersion conflicts/currentVersion, idempotency cache,
  checkpoint/restore, audit redaction, lock contention/stale recovery, app-lock
  without bridge refusal, authenticated mock bridge routing, bridge version mismatch;
  MCP server write-tool annotations, writes_disabled→opt-in flow, conflict, batch
  dry-run/idempotency/history restore, create/rename/delete tools, resource updated
  notifications with subscription.
- **Post-M10 additions (Vitest, 33 files / 248 tests)** — hash route parsing and
  round-trips; inline/display TeX parsing, currency/escaped-dollar handling and semantic
  suppression inside math; MathJax TeX-to-SVG conversion and unsafe output stripping;
  children-only page flatten and store row-cache patches (collapse/insert/remove).
 - **Post-v0.1.2 outline features (Vitest, 35 files / 258 tests)** — progress/horizon
  status cycles, invalid-value rejection, undo grouping and snapshot persistence;
  rich-text `#tag` splitting and source offsets (`#today` stays a tag; tags stay
  literal inside code/math).
- **People directory and mentions (Vitest, +3 files / 17 tests; Playwright +5)** —
  person validation/limits, opaque `p_…` ids, mention escaping/unescaping, parsing
  around bold/code/math/links/emails, plain exports and `@Name` search mapping, Loro
  people field-level offline merge/snapshots/tombstones, local-to-account onboarding
  isolation, pending upload retry across reopen, encryption-locked local mode,
  encrypted people blobs/wrong-key failure, durable queue active/idle/read-only/
  missing-outline behavior, delete-to-unlinked conversion, concurrent-rename winner
  dedup, minimal revalidation preserving unrelated text; E2E covers directory CRUD,
  `@` picker in rows/title, click profile, rename/delete propagation, search,
  multi-device profile sync, privacy from outline endpoints and mobile More menu.
- **E2E (Playwright vs Vite, 71 tests, `workers: 1`)** — web app uses the distinct responsive shell + IndexedDB storage + cookie/device-token sync, with the Go/Postgres server reset before each test via an auto fixture:
  startup + first outline; typing/split/indent/outdent/collapse/undo/redo; mid-text
  split + Backspace merge + delete-parent-then-promote; multi-line paste + subtree
  copy/cut/paste; zoom in/out levels; reload persistence, sidebar switch/delete,
  Markdown export download; sync spec: two isolated browser profiles sign in with the
  same test account cookie, profile B discovers A's outline and pulls it, edits flow
  B→A and A→B, reload keeps synced content and settings shows the signed-in session;
  web spec verifies the home/login gate, sign-out returning to home, narrow home
  layout, IndexedDB persistence (no outline/token/e2e-key localStorage) and the
  second-tab Web Lock lease + recovery after closing the first tab; account spec
  verifies open signup + reload persistence, account username/password/device-token
  revocation + permanent delete/local-data clear, and the 390px mobile drawer;
  guardrails verifies failed home sign-in and no app/IndexedDB before auth; polish
  spec: Ctrl+F search/filter/highlight/Enter jump/Arrow selection/no-match/Esc focus
  restore, F1/`?` shortcut help with Tab trap and focus restore, sync-failure toast
  while editing continues, IME composition commit/persist for Japanese/Chinese/Korean
  via CDP, accessible button names + Settings focus trap/restore; theme switch
  overrides a dark OS preference, persists across reload and toggles back
  (font-independent row click in the highlighting spec); all four palettes verified in
  light/dark via Settings and the sidebar footer, persisted across reload;
  MathJax inline/display SVG
  rendering on blurred rows and page titles with raw focused TeX; node pages with
  breadcrumb/title editing, deep-link reload and browser back; full-screen Settings
  navigation tabs and section-specific actions; outline-system spec verifies no
  sidebar masthead icon, the focused hierarchy banking line through ancestors,
  clickable inline tags opening tag search, and clickable progress/horizon cycle
  chips with undo/reload persistence. Workflows/interactions/
  guardrails specs add: immediate reload persistence, empty-state Enter, title Enter,
  empty-indent Enter, multi-outline switch/delete/rename/rapid switch, search across
  switches and pending edits, paste/trailing newlines/empty-row subtree fill + undo,
  zoom-root deletion, multiline rows, delete-last-row recovery, multi-outline sync
  propagation/title/new-outline discovery, synced-outline local deletion, invalid sync
  URL validation, narrow 480 px layout, title-then-switch persistence, and semantic
  highlight spans on non-focused rows while editing. M6 spec adds: inline markdown
  rich rendering + raw focused textarea + semantic composition + unsafe-link
  literal + HTML literal; checkbox click/shortcut/undo/reload/completed-style persistence
  and visible editing checkboxes/live marker conversion/page-title editing;
  multi-row selection bulk indent/outdent/move/copy/delete undo; shift-click range
  checkbox toggle; drag-and-drop inside + undo; Markdown new-outline and OPML append imports
  + invalid import toast; reminder token editor replacement; fake-clock reminder
  toast. M7 spec adds: cross-outline search with outline title/breadcrumb/match focus;
  mirror rendering/to-target jump/backlinks/tag chip/tag search/missing mirror;
  history checkpoint list, preview, restore. Tauri shell
  checks are manual/CDP: release exe launched with
  `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port` and driven via
  Playwright CDP (M2 serde/recovery, M3 native sync/keychain/relaunch; post-M4 native
  probes verified immediate close persistence, two-outline sync with keychain token
  across relaunch, and title/rows preserved after quick switch). Not in CI;
  `tauri-driver` on Windows remains too flaky to gate releases.
- **Bench** — `pnpm bench` (`scripts/bench.ts`): 100k-node narrow and 10k-wide
  fixtures, generator and measurement in separate fresh processes (honest RSS), gates
  load ≤ 1500 ms, flatten ≤ 300 ms, collapse (largest subtree collapse+expand average)
  ≤ 5 ms, search ≤ 100 ms, RSS ≤ 500 MB; exits non-zero on failure. First commit
  after load carries Loro warm-up (~100 ms) and is excluded from the collapse average.
  Search warm is measured separately (`warm` column) and is not part of the query
  gate. Run before releases; `pnpm bench:10k` runs the same gates on 10k fixtures in CI.

## Risks and mitigations

| Risk | Mitigation |
|---|---|
| CRDT load/memory regressions at 100k nodes | Gate is automated in `pnpm bench`; load is dominated by `nodes.getShallowValue()` (~680 of ~900 ms); if it regresses, split the mirror load or lazy-load subtrees. Loro was already substituted for Automerge (5.7 s / 1.45 GB) after M1 measurement |
| Loro per-node container access is slow (~10–30 µs per handle read) | Structure lives in root maps read in one bulk call and mirrored in JS; text is read per visible row; never walk node containers during flatten/render |
| Loro undo stack corruption with excluded origins (`excludeOriginPrefixes`, `pause/resume`) | Avoided: collapse commits go through the normal undo stack; covered by tests |
| Controlled textarea + IME caret bugs | Single editor component, diff-based value sync, composition events ignored until end (`compositionend` clears the guard and schedules the 300 ms commit); CDP composition tests cover Japanese/Chinese pinyin/Korean in Chromium/WebView2. Real OS IME UI (candidate window, double-composition) not manually tested |
| Concurrent moves create cycles / surprising order | Derived tree with deterministic cycle break and `(rank, id)` tie-break; property tests |
| Fractional rank keys grow unbounded under repeated same-gap inserts | Rebalance above 64 chars; tie-break keeps concurrent rebalances deterministic |
| One lost/leaked sync/device token | Device token only in OS keychain, never in files/logs; hashed in Postgres; revoke from web Account → Desktop devices or `au-outline-sync devices revoke`; user scoping limits blast radius |
| Sync snapshot pointer races | Content-addressed snapshots; any pointer is a valid starting base; reader verifies sha256. Snapshot import merges into the live doc (unpushed local edits survive); covered by a test replaying an older snapshot pointer |
| Browser/CORS boundary | Web talks same-origin (no CORS) and desktop talks through Rust `sync_http`; the server rejects cross-origin mutations via Origin checks. A future cross-origin client needs explicit CORS/origin policy |
| Outline sync scope limits | Only the open outline has a live `/wait` watcher; idle outlines sync in `BackgroundSync` every 10 s and discovery runs on startup/settings save/focus/online/manual Sync now. Local deletes queue remote tombstones in `hiddenRemoteIds` and retry on discovery; server tombstones/410s remove local copies (active and idle) on other devices. |
| Keychain/transport platform coverage | Windows keychain roundtrip and real Tauri reqwest smoke verified locally; Linux CI compiles with `linux-native` keyring + system OpenSSL (`libssl-dev`) but keychain/HTTP are not exercised there. `native-tls` chosen over `rustls` because rustls/ring failed to build on this Windows ARM machine (no clang) |
| Duplicate device ids if app data is copied | `deviceId` lives in `settings.json`; cloning app-data between machines would have two writers on `dev/{sameId}`. Normal installs generate a fresh UUIDv7; copying profiles is unsupported |
| Cold WebView2 init on first-ever launch slower than budget | Measured in M0/M2; budgets have separate cold numbers; skeleton paints before JS/wasm loads; wasm asset is ~1.05 MB gzip, so first `outline_ready` is the number to watch |
| Determinism of clipboard/paste across platforms | Plain-text MIME only in v1; custom MIME used when both sides are this app |
| Loro wasm in the browser (Vite dev vs prod conditions, CSP) | Vite alias forces `loro-crdt/web` outside Vitest; `crdt.ts` awaits `init(wasmUrl)` before any store exists; prod CSP has `'wasm-unsafe-eval'`; verified in release Tauri build |
| Focus/caret races when the focused row is replaced (split, undo, StrictMode) | Caret requests are stored on a ref keyed by node id and re-applied on every mount effect run; clicking collapse triangles refocuses the editor; covered by e2e and a CDP-driven real-app run |
| Rows cache divergence from a fresh flatten | Every structural mutation updates the cache; undo/import/zoom invalidate; tree anomalies disable patching; seeded random-op tests assert `rows() === flattenRows(state)` after every op |
| Edits/renames dropped during an in-flight save or close | `OutlineSession` captures the exported version vector before awaiting append; flushes start immediately when idle; Tauri close is prevented until row commit + append + index write finish. Covered by persistence in-flight test, browser immediate-reload E2E and native Tauri close probe |
| Sync tests sharing one Go + Postgres test server | Playwright `workers: 1` and the auto `_resetSyncServer` fixture calls Go `POST /__reset` (test-mode request gate waits for in-flight API calls, truncates DB, clears blobs/limiters, reseeds `tester`); two-profile sync tests use isolated browser contexts. Keep new sync tests using the fixture and avoid parallel workers unless each gets its own port/database |
| Search warm/cache cost on 100k outlines | Background warm costs ~0.73–0.82 s and one main-thread bulk `text.entries()` pass (~300 ms at 100k) in the first scheduled chunk; RSS grows to ~403–417 MB (under 500 MB gate). First Ctrl+F before warm completes calls `warmSync()` synchronously (one-time slower first search) rather than showing partial results. Move warm/scan to Worker if docs grow much past 100k |
| Single-instance/window-state platform coverage | Both are Tauri v2 plugins; verified on Windows release exe only (second launch exit code, window rect restore). Linux/macOS behavior is compile-only via crates/CI config; manual IME/OS integration remains per-platform |
| A11y verification depth | Automated Playwright checks cover accessible button names, modal Tab trap/focus restore and keyboard flows; contrast audited by computed palette ratios (light accent/error, dark error/highlight), not a full axe sweep; screen-reader/virtual cursor row semantics still basic (textareas + buttons, virtualized rows are divs) |
| M6 rich text is render-only Markdown | Focused row is always a raw textarea; rich styling appears after blur; no WYSIWYG/rich-span CRDT. React escapes all text (no raw HTML), links allowlist http/https/mailto and Tauri `open_url` validates again. Editing markers on a focused row is still text editing |
| Reminder delivery while closed / notification permission | Scheduler runs only while an outline is open in the app; due window is [now-60s, now] and fired keys are in-memory per view. Missed reminders after app sleep/close are not replayed; Web Notification fires only if permission is already granted (in-app toast always fires). Recurrence is computed statelessly from the token; no iCal/reminder store |
| Drag-drop focus/DOM move | Chromium emits an empty textarea input event when a focused textarea is moved in the DOM on drop; drag start commits and blurs the active editor before the move, then re-applies caret after drop. Covered by M6 drag E2E; keyboard move paths keep the existing editor focus flow |
| M6 import limits/format | Markdown parser covers headings/lists/indented continuation; OPML parser is a small tag scanner (no namespaces/schema validation). Caps 5 MB source (Rust read_text_file and parsers), 100k nodes, depth 200; browser fallback uses `<input type=file>`, Tauri uses dialog open + read_text_file |
| Locale-aware date names | `Intl.DateTimeFormat` with Gregorian calendar supplies month/weekday names per locale plus English fallback; relative words (`today/tomorrow/yesterday`) and recurrence words (`daily/weekly`) remain English. Non-English time formats like `9h` are not parsed |
| M6 startup smoke variance | Release smoke after M6 measured `interactive` +463–623 ms / `outline_ready` +543–707 ms across three launches; one run exceeded the 500 ms warm target. JS bundle grew 118 → 132 KB gzip (markdown/import/reminder modules). Lazy-load importers / date names / reminder scanning or Worker-split wasm init if quiet-machine measurements stay over budget; bench gates (100k) are unaffected |
| M7 cross-outline index cost/memory | Global index lazily loads non-live outlines from persisted snapshots/logs on first query and caches decoded node texts in memory; two 100k outlines can add tens of MB while cached. Live outline updates are event-driven; switching away drops its cached doc so storage is re-read on next search. Revisit worker/streaming cache if many large outlines are searched |
| M7 mirrors/backlinks scope | `((nodeId|alias))` reserves plain text references; currently rendered/resolved only within the open outline and backlinks panel is current-outline-only. Cross-outline mirror resolution/backlinks would need the global index and a target outline opener; missing/deleted targets render as missing without cycles |
| M7 history/GC boundaries | History checkpoints are local (not synced) and capped at 50; remote/tombstone GC is manual/bounded and history can still restore pre-GC states. Remote prune deletes old snapshots only after every discovered device index is covered by the current snapshot; a reader mid-download of an older snapshot file could race with deletion, so retain/grace policy remains a follow-up |
| M7 worker split decision | No Web Worker introduced: measured load/search/memory remain inside gates on the main thread and a worker would need the same text cache plus structured-clone copies. Revisit if outlines grow substantially past 100k or cross-outline queries over many large outlines become slow |
| MCP online relay (app host + server gateway) | Sync server keeps no outline plaintext/E2E keys; `/api/mcp` relays JSON-RPC to the most recently connected authenticated app host for that account, pinned by unguessable `Mcp-Session-Id` and validated by user id; host disconnect drops its sessions (clients re-initialize). Requires an app (desktop/Android/web) signed in to sync and running; if no host is online initialize returns 503. GET SSE/resource-update push, OAuth discovery and per-outline token scopes remain deferred. Covered by Go Postgres integration tests + Vitest online host/session tests + real Go/Node relay smoke |
| MCP write safety / agent mistakes | Writes off by default (`mcpAllowWrites` app setting, Settings toggle); expectedVersion conflicts with currentVersion; batch dry-run writes nothing; `apply_edits` idempotencyKey cache (in-memory, 200 entries); first-write checkpoints per app session/outline + `restore_checkpoint`; `delete_outline` moves to local trash + queues remote deletion; 200-edit/1 MiB/64 KiB/5000-node caps. Open-outline mutations use the live session, idle outlines use storage under `BackgroundSync.runExclusive`; local data is plaintext at rest so no `outline_locked` state. MCP tokens are hashed in Postgres, scoped only to `/api/mcp`, revocable in Settings, and revoked on password change |
| MCP token/session endpoint security | `aum_` tokens only authenticate `/api/mcp`; token management endpoints require normal session/device auth; host tickets are 30 s single-use; Origin checks use the live-ticket allowlist; request/WS frame/call-timeout limits bound memory and stalls; no token/payload logging. Same global per-IP rate limit applies; `GET /api/mcp` returns 405 (no SSE); unknown/revoked tokens return 401 and cross-user session ids 404 without invalidating the owner's session |
| MCP client config drift | Clients use MCP Streamable HTTP with `Authorization: Bearer aum_…` headers; Settings generates HTTP snippets/setup commands for Codex/Claude/Antigravity/Pi/omp from the sync endpoint + token; snippets are authoritative where CLI flags differ. Gateway/SDK protocol and token lifecycle covered by tests; per-client runtime smokes and SSE notifications remain unverified |
| M8 E2E key recovery / lost passphrase | Master key is wrapped by Argon2id from the passphrase and stored unlocked in the OS keychain; setup displays a one-time recovery code (`aur1:...`) to import on another device. Losing both passphrase and recovery code makes remote ciphertext unrecoverable; no server-side escrow. `lock` drops only the keychain key, not remote data. Changing passphrase re-wraps the key without re-uploading blobs |
| M8 migration from unencrypted remote data | Enabling encryption wraps new writes; legacy flags-0/raw-JSON objects remain readable and are not re-encrypted automatically, so old plaintext shards/snapshots remain in R2 until rotated/deleted. Wrapper preserves inner engine frames for compatibility (`decryptBlob` flags 0 passthrough) and tests cover both encrypted and plaintext shards |
| M8 OAuth/D1 deployment config | OAuth requires D1 binding + `OAUTH_CLIENT_ID/SECRET/STATE_SECRET` + `PUBLIC_URL` and a GitHub callback `<PUBLIC_URL>/auth/callback`; missing config returns 503 and legacy static-token mode remains available without D1. Token revoke deletes credentials only after server 204; device polling rows expire after 10 min. Real Cloudflare/D1 deployment still pending credentials |
| M8 remote deletion semantics | `DELETE /api/outlines/:id` writes a server tombstone (`deleted_at`/`purge_after`); `GET /api/outlines` exposes it, writes return 410 Gone, and `wait` wakes with `deletedAt`. Clients remove local copies on tombstone/410 and switch away from an active deleted outline; local deletes call DELETE and queue the id in `hiddenRemoteIds` until confirmed. Tombstones purge after retention, after which clients already removed their copies. |
| M8 background sync race/persistence | BackgroundSync persists pulls through `OutlineSession` — including partially applied pulls in `finally` before disposing — and propagates engine errors; pauses during outline switches and App waits for an in-flight job before opening that outline. Sequential per-outline loading bounds memory (one doc at a time), but large idle outlines can make a background pass slow; failures retry on the next 10 s interval/manual/focus/online sync. The open outline additionally uses the live `/wait` watcher (in-process broker, 500 ms fallback); if the process or network is unavailable, edits queue and the existing retry/focus/online hooks recover. Concurrent offline/online edits use CRDT convergence plus a pre-merge local history checkpoint and toast, and focused RowEditor commits three-way merge remote text into dirty buffers (`mergeRemoteText`); no manual conflict picker |
| M8 installer/platform validation | GitHub Actions release workflow builds unsigned Windows x64/ARM64 MSI/NSIS and Linux x64 deb/AppImage plus prebuilt Linux `au-outline-sync` tarballs (`v0.1.0`, `v0.1.1`, `v0.1.2`, `v0.1.3`, `v0.2.0`, `v0.2.1`, `v0.2.2`, `v0.2.3`, `v0.2.4`, `v0.3.0`, `v0.3.1`, `v0.4.1`, `v0.4.2`, `v0.4.3`, `v0.4.4`, `v0.4.5` with SHA256SUMS; CI green). Still pending: signing/notarization, actual install/launch, production two-device deploy/backup drill, macOS builds, non-Windows runtime validation, and native IME/clipboard/a11y matrix |
| Online MCP (M12) | Sync server gateway + app relay replace desktop stdio sidecar; MCP tokens hashed/scoped/revocable, host tickets single-use, session ids user-isolated, 45 s call timeout; app host auto-reconnects and executes tools/resources locally (E2E keys never uploaded). Works only while a signed-in app is connected; no GET SSE/resource push/OAuth/per-outline token scopes; `mcpAllowWrites` off by default; idempotency cache in memory. Covered by Go Postgres integration tests, Vitest online host/session tests, and real Go+Node relay smoke |
| Web/sync server: snapshot/prune and cutover safety | Server assigns per-outline cursors in Postgres; snapshot upload must be monotonic, blob fsynced before pointer/prune transaction, covered updates deleted only with a durable committed snapshot (tests cover monotonic rejection/prune/delta). Sync state v1/old Cloudflare remote objects are not migrated; local outlines are preserved and re-uploaded after server URL/account setup. |
| Web/sync server: Postgres + blob backup consistency | Back up Postgres (`pg_dump -Fc`) and blobs (`/var/lib/au-outline/blobs` for binary/systemd deploy, `/data/blobs` or `blob-data` volume for Compose) as one coordinated procedure (quiesce writes or manifest); restore both together and verify health + sync read. No in-process backup CLI; migrations are forward-only under Postgres advisory lock; backup before upgrades; restore drill still pending. |
| Web: browser storage eviction and unload | Production web uses IndexedDB (`Uint8Array`, no base64) + Web Locks single-writer; requests `navigator.storage.persist()` and keeps a bounded localStorage emergency unload journal only. Browser site-data clear/eviction can still lose local-only outlines; quota/usage display and BroadcastChannel index invalidation remain deferred. |
| Web: auth, XSS and E2E key | Web auth is same-origin `HttpOnly; Secure; SameSite=Lax` session cookie + Origin/CSRF checks + per-IP/account rate limits; no sync token in JS/IndexedDB. Open signup is rate-limited (5/10min/IP) and can be closed; no email recovery (admin reset). Account password change revokes other sessions + all devices. E2E master key is memory-only on web (passphrase/recovery on reload), keychain on desktop; server sees metadata/ciphertext sizes only. CSP allows self-hosted scripts/styles + `wasm-unsafe-eval`, no third-party scripts; local IndexedDB remains plaintext under browser-profile compromise. |
| Private people plaintext at rest / on server | The people document is encrypted only when E2E encryption is enabled/unlocked; with E2E off the server stores opaque CRDT blobs containing profile contact fields, and local desktop files/IndexedDB remain plaintext. Documented in README, the directory privacy note and this plan. Contact fields never enter outline text, URLs, clipboard payloads, logs, MCP outline responses or shared outline documents. |
| Docker/Postgres operations | Lightweight VPS path: prebuilt static Linux server tarball (`au-outline-sync-linux-amd64/arm64.tar.gz` from release) installed to `/opt/au-outline`, systemd `au-outline.service`, host PostgreSQL on loopback, blobs in `/var/lib/au-outline/blobs`, host Caddy drop-in/import; no Docker/Go/Node build on VPS, `SHA256SUMS.txt` verified, `.env` mode 600, logs omit tokens/cookies/payloads, backups `pg_dump -Fc` + blobs. Docker/Compose path remains for local/dedicated hosts (app container + Postgres + blob volume + Compose Caddy profile or direct TLS). Binary path verified in an Ubuntu resolute container with real PostgreSQL, systemd unit generation, API signup/health, web SPA and Caddy config validation; local Docker image + Compose stack smoke verified via PowerShell; direct Go TLS self-signed listener tested (HSTS/secure cookie). Still pending: live public VPS DNS/ACME rollout and backup/restore drill, Compose Caddy TLS live test, GHCR publish (explicit release only); single-node v1 (horizontal scaling needs shared/object blobs + Postgres notifications; rate limits are per-process in-memory). |
| Public exposure with open signup | Argon2id (64 MiB/t=2/p=4) with 2-slot hash gate, dummy verify for unknown users, login 10/5min IP+user + 30/5min IP, signup 5/10min IP (close with `AU_OUTLINE_SIGNUP=closed`), global 3000/min/IP API cap (raised from 600 so new-device pulls do not trip it; batched range downloads keep normal sync far below it), bounded streaming bodies, per-user quota locked on user row, orphan blob/temp sweep, security headers/CSP/HSTS, Origin checks, optional direct TLS or Caddy profile, trusted-proxy opt-in for XFF/XFP. Behind hostile traffic, add the reverse proxy's own rate limiting/WAF; no email verification/recovery or MFA yet. |
