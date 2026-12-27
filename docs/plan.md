# Plan: outline notes app (`au-outline`)

Desktop, local-first outline editor in the spirit of Workflowy / Dynalist.
Rust + Tauri v2 shell, React + TypeScript UI, optional sync through Cloudflare
R2, one Worker in front of it.

Optimisation targets, in order:

1. Typing, collapse, indent, move feel instantaneous (handler ≤ 8 ms, paint within a frame).
2. Startup to editable outline in well under a second.
3. 100k-node outlines stay smooth to scroll, edit and search.

All numbers below are **budgets**; rows marked measured were verified on this machine
(Windows 11, Node 26, Loro 1.21.3) by `pnpm bench` / the startup timer.

## Non-goals for v1

- Real-time multiplayer, cursors, sharing, permissions.
- Web / mobile clients.
- Plugins, attachments, images, rich-text editing (text is plain; inline markdown rendering is v1.1).
- Backlinks, mirrors, tags/filters, drag-and-drop reordering, multi-row selection (v1.1).
- Inline semantic highlighting and reminder notifications (v1.1; see the section below).
- Change history UI / per-node versions.
- iOS/Android. Targets: Windows 10/11, macOS. Linux best-effort, untested.

Defaults chosen without asking (change if wrong): Windows is the primary platform;
sync auth is a single personal token for v1; end-to-end encryption is deferred but
the blob format reserves room for it; no app name beyond the repo name.

## Decisions

| Area | Choice | Why | Rejected |
|---|---|---|---|
| Shell | Tauri v2 | Small binary, native file/keychain access, system WebView | Electron (size, memory), egui/native (slower UI iteration, worse text input/IME) |
| UI | React + TypeScript + Vite, strict TS | Fast to build, huge ecosystem; perf comes from architecture, not framework | Svelte/Solid (marginal gain, less familiar) |
| CRDT | **Loro** (`loro-crdt` 1.21.3, wasm) — switched from Automerge in M1 | Automerge 3.6 failed the M1 gate hard: 100k-node `load` 5.7 s, RSS 1.45 GB. Loro: 0.9 s, 355 MB, UTF-16 text offsets, `UndoManager`, snapshot + incremental update blobs for sync/log. Original reason to pick a CRDT stands: mergeable offline edits, one binary format for persistence and sync. Browser build: Vite aliases `loro-crdt` → `loro-crdt/web` (dev alias skipped under Vitest), `src/crdt.ts` initialises the emitted `.wasm` asset before first use; prod CSP allows `'wasm-unsafe-eval'` | Automerge (failed gate), hand-rolled op log + LWW (move/edit conflicts), Yjs (no persistent binary save, needs provider model) |
| Where the CRDT runs | In the frontend: Loro doc on the main thread for edits; plain JS mirror `OutlineState` updated from Loro map diffs (one path for local and remote changes); Worker for load/merge/search later | Loro's per-node container reads cost ~10–30 µs each (100k-node traversal 2–6 s), so structure lives in root maps read in one bulk call and is mirrored in JS; text stays in LoroText and is read per visible row | CRDT in Rust (every keystroke over IPC), walking LoroTree/containers per render |
| Rust's job | OS integration only: outline files (atomic + append log), HTTP to sync Worker, keychain, single-instance, menus | Thin, replaceable shell; all app logic in TS where it is testable in Node | Business logic in Rust |
| Local store | Files under app-data dir: compacted `snap.loro` (Loro snapshot) + append-only framed `log.bin` (Loro update blobs) | Same update format as sync chunks; crash-safe by design; no DB dependency | SQLite (extra layer; doc is the source of truth), single file rewriting every save (slow, unsafe on crash) |
| Sync | Cloudflare Worker + R2, blob API | R2 is strongly consistent, cheap, no server state; Worker hides S3 credentials and scopes access | R2 directly from client (long-lived keys in the app), S3 signature in Rust (more code), realtime sync server (not needed) |
| Search | In-memory scan in Web Worker over the open outline | 100k strings scan in tens of ms; no index to maintain | SQLite FTS (cross-outline search is v1.1) |
| State in React | Tiny external store + `useSyncExternalStore`: `structureVersion` for the row list, `nodeVersion(id)` per row | Built into the store (no state library). Text edits bump one node only; structural changes bump the list | Redux/Zustand doc copies (payload size, re-render fan-out) |
| Virtualized rows | `@tanstack/react-virtual` with dynamic measurement (auto-growing textarea) | Handles variable row heights, overscan, scroll-to-index out of the box | Hand-rolled variable-height windowing |
| Editor | One focused `<textarea>` per outline (auto-grow, local buffer, commit after 300 ms idle / blur / action); other rows plain text | One place for caret/IME/clipboard logic; a typing burst becomes one splice commit and one undo step | contentEditable every row |
| Export dialog | `tauri-plugin-dialog` save dialog + `write_text_file`; browser fallback uses a Blob download | Native save path with filters; same button works in Playwright | Hard-coded Downloads path |
| Styling | Plain CSS with custom properties, light/dark | No runtime cost | CSS-in-JS |
| Tooling | pnpm, Vite, Vitest, Playwright, `tsc --noEmit`, clippy/fmt/test, wrangler | Standard | — |
| CSP | Strict `csp` for production; separate `devCsp` allows Vite HMR / React refresh inline code in dev only | Prod stays locked down; dev works without `csp: null` | `csp: null` everywhere |

## Architecture

```mermaid
flowchart LR
  subgraph Device["Tauri app (one per device)"]
    UI["React UI<br/>virtualized rows"] <--> Store["Outline store (TS)<br/>LoroDoc + OutlineState mirror"]
    Store <--> ModelWorker["Web Worker<br/>load / merge / search"]
    Store <--> Persist["Rust commands<br/>snap.loro + log.bin (atomic)"]
    Store <--> Sync["Sync engine (TS)<br/>push / pull / frontier"]
    Sync <--> Net["Rust commands<br/>reqwest + keychain"]
  end
  Net <-->|"HTTPS blob API<br/>Bearer token"| Worker["Cloudflare Worker<br/>auth + prefix-scoped R2 proxy"]
  Worker <--> R2[("R2 bucket<br/>immutable blobs")]
```

Only the open outline is in memory. The Worker does nothing but validate the token and
proxy `list / get / put` under one user prefix.

## Data model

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
| Cold start → editable outline | ≤ 500 ms warm, ≤ 1 s cold. **M0 measured (release, Windows 11):** shell interactive 295 ms warm / 768 ms first launch of a fresh build; JS 68.8 KB gzip. **M2 measured (release, Tauri + WebView2):** first launch of fresh build `interactive` +392 ms, `outline_ready` +453 ms; warm launch `interactive` +307 ms, `outline_ready` +375 ms. Bundle now 109 KB JS gzip + separate 2.5 MB wasm asset (1.05 MB gzip) fetched during init | Skeleton paints from inline CSS; `initCrdt()` loads the wasm asset, then `index.json` + outline open happen before `outline_ready` |
| Open 100k-node outline | ≤ 1.5 s (M1 gate). **Measured:** 881–1054 ms narrow / 908–917 ms wide across runs (fresh process, `OutlineStore.load`: `fromSnapshot` + bulk `nodes.getShallowValue()` + mirror) | Snapshot `fromSnapshot` ~70 ms; one bulk map read (~680 ms); mirror build |
| Flatten 100k rows | ≤ 300 ms (M1 gate). **Measured:** 103–180 ms narrow / 80–118 ms wide across runs; after load the store patches rows incrementally and rarely re-flattens | Cycle/orphan pass + DFS from the JS mirror (no CRDT handle walks) |
| Keystroke → paint | ≤ 8 ms handler. **Measured:** text edit incl. commit+events 0.7–1.1 ms at 100k (bench `edit/op`); the DOM handler only updates the local textarea buffer, committing one splice after 300 ms idle | No IPC on the edit path; per-node subscription re-renders only the focused row; persistence debounced on top |
| Collapse / expand | ≤ 5 ms (bench gate, `collapse` column). **M2 measured:** 2.5–2.8 ms narrow (largest subtree ≈ 10k visible rows, collapse + expand average) / 0.1 ms wide | Incremental row cache: collapse splices the visible descendants out; expand walks the JS mirror to rebuild them; parent `hasChildren`/`collapsed` flags patched in place |
| Indent / outdent / move | ≤ 10 ms. **M2 measured (incl. row cache patch):** move 0.1–1.1 ms, insert 2.1–2.7 ms at 100k (bench `move/op`, `add/op`, each includes Loro commit + row patch) | Move captures the subtree block before commit and re-inserts the same rows at the new position with depth delta; sibling insertion into sorted bucket |
| Search (100k nodes) | ≤ 100 ms after 120 ms debounce | Worker scan over text (100k `LoroText` reads ~0.9 s cold, so cache during scan or expect a one-time slower first search; revisit in M4) |
| Sync merge of remote batch | ≤ 50 ms typical | `doc.import` in Worker, events update mirror once, push changed row versions to UI |
| Crash durability | lose ≤ 1 s of typing. **M2 verified in the real Tauri app:** typed a row, waited for save, typed ` CRASH`, force-killed the process (`Stop-Process -Force`), relaunched → saved rows restored, no corruption, status `Saved locally`. Max unsaved tail = 300 ms text commit + 500 ms save debounce | Loro update blobs appended to `log.bin` (fsync each append) on 500 ms debounce, on row/title blur, on `beforeunload`/hidden; framed records with CRC so a torn tail is discarded; snapshot replay is idempotent |
| Memory, 100k nodes | ≤ 500 MB. **Measured:** 340–361 MB narrow / 312–358 MB wide across runs (process RSS after load+flatten+edits+save) | Fresh process per fixture in `pnpm bench` |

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

Startup sequence (M2, main thread — the Worker split is still planned for large-doc/search work):

1. Rust creates the window visible immediately; HTML paints the background skeleton.
2. JS bundle boots (`webview_boot`), React mounts the shell (`react_mounted`), first paint (`interactive`).
3. `initCrdt()` loads/instantiates the wasm asset; `index_read` → sidebar list; `outline_open(lastId)`
   → snapshot + log records → `OutlineStore.load` + imports → rows; `outline_ready` is logged.
4. First row is focused. Sync pull (M3) starts after this; merges arrive as diffs.

## Local persistence

App data dir (`%APPDATA%/com.auoutline.app/` on Windows):

```
index.json                 { version: 1, outlines: [{ id, title, updatedAt }], lastOpenedId }
outlines/{id}/snap.loro    Loro snapshot `export({mode:"snapshot"})` (created with the outline; atomic tmp + fsync + rename)
outlines/{id}/log.bin      append-only records: u32 LE len | u32 LE crc32 | Loro update bytes `export({mode:"update", from})`
startup.log                append-only startup stage log, one block per launch (t=0 is process `main`; `main` line itself only reaches stdout)
(later, M3: settings with sync URL; token in the OS keychain; outlines/{id}/sync.json frontier)
```

Implemented in M2 (`src/persistence.ts`, `src-tauri/src/files.rs`):

- Open: `outline_open(id)` returns snapshot + parsed records (Rust stops at the first
  short/CRC-bad record); JS loads the snapshot with `LoroDoc.fromSnapshot`, imports each
  record, and stops at the first record `import` rejects.
- Save: each outline has an `OutlineSession`. Store change → 500 ms debounce → if
  `hasChangesSince(lastVersionVector)` append one update blob (fsync per append); the
  version vector only advances after the append succeeds, so a failed write is retried
  with the same bytes. Immediate flush on row/title blur, `beforeunload`, hidden tab.
  (Note: an "empty" Loro update export is ~22 bytes, so change detection compares
  version vectors instead of relying on `bytes.length`.)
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

Opt-in per app install. Personal single-user v1: a random 32-byte token is set as a
Worker secret; user pastes it once into Settings; Worker scopes all requests to one
prefix. Multi-user auth (OAuth + D1 token table) is the first v1.1 backend item;
nothing in the client assumes single-user beyond the token flow.

Worker HTTP API (Bearer token, JSON errors, bodies are opaque bytes):

```
GET    /v1/list?prefix=<p>          -> [{key, size, etag}]
GET    /v1/obj/<key>  (If-None-Match) -> bytes | 304
PUT    /v1/obj/<key>                -> 200
```

R2 layout:

```
u/{user}/o/{outlineId}/dev/{deviceId}/{seq}.bin     Loro update blob `export({mode:"update", from})` (immutable)
u/{user}/o/{outlineId}/dev/{deviceId}/index.json    { seq } — only owner device writes it
u/{user}/o/{outlineId}/snap/{sha256}.bin            Loro snapshot `export({mode:"snapshot"})` (content-addressed, idempotent)
u/{user}/o/{outlineId}/snapshot.json                { file, covers: { deviceId: seq } }
```

Push (after a local change batch, 2 s debounce while typing, immediate on blur/quit):

1. Take incremental bytes since last push; write `dev/{device}/{seq+1}.bin`.
2. Then update `index.json` so readers never see a seq whose chunk is missing.
3. Compaction: if own shards since last snapshot exceed 512 files or 2 MB, `PUT`
   `snap/{sha256}.bin` with `export({mode:"snapshot"})`, then `snapshot.json` with `covers` =
   device frontiers observed so far. Overwriting `snapshot.json` is race-safe: pointing
   at an older snapshot is still correct, just fetches more chunks. Old shards are
   never deleted in v1 (R2 storage cost is negligible; GC later).

Pull (on start after first paint, every 20 s while foreground, on window focus, on manual):

1. `GET snapshot.json` (conditional). If newer than local base, download snapshot,
   verify sha256, load as base.
2. `LIST dev/` → device ids. `GET` each `index.json` conditionally; for devices with
   `seq` above local frontier (or `covers[dev]`), fetch missing chunks in order.
3. Apply chunks with `doc.import` (auto-commits, fires diff events, ignored by the
   local `UndoManager`), append the applied updates to `log.bin`, update frontier,
   push changed row versions to UI.

- R2 is strongly consistent; no read-after-write hacks needed.
- Offline: queue is just the local log; next successful pull/push catches up.
- Errors: retry with exponential backoff (max 60 s); status shown in the status bar
  (`offline`, `pending N`, `synced`). Failed push never drops local data.
- Blob format: `magic "AUO1" | flags u8 | payload`. `flags bit 0` reserved for
  encryption: XChaCha20-Poly1305, key from Argon2id(passphrase, salt in settings);
  Worker and object names see only sizes/timing. Not implemented in v1.

## UX scope (v1)

- **Outline list** (sidebar): new / rename / delete outline, last opened restored.
- **Tree editing**: bullets, text, collapse (triangle; collapsed state persists in doc),
  zoom into any node (`Ctrl+[` / `Ctrl+]` or click bullet), indent, outdent, move,
  delete with the semantics above, undo/redo.
- **Clipboard**: copy plain text / markdown of subtree, internal copy/paste of subtrees,
  multi-line paste → nodes.
- **Search**: `Ctrl+F` in the open outline; results as filtered rows, Enter jumps to node.
- **Sync**: Settings (server URL, token, "sync now"), status indicator in footer.
- **Export**: Markdown, OPML, JSON.
- **Papercuts handled**: IME composition, caret column memory across rows, Home/End,
  focus restored to last node on reopen, dark/light theme, empty-outline hint,
  keyboard shortcut help (`F1`), single-instance (second launch focuses window),
  storage/sync errors reported without blocking editing.

Implemented in M2:

- Sidebar outline list (new / select / delete with a two-step `Delete?` confirm);
  editable outline title in the top bar; export select (Markdown / OPML / JSON);
  footer save status + storage errors.
- Virtualized editor (`src/ui/OutlineView.tsx`, `RowEditor.tsx`): triangle collapse,
  bullet click zooms in, zoom bar with `Zoom out`, click-to-focus rows, empty-outline
  starter, clipboard copy/cut/paste, keyboard map below.
- Typing burst commits after 300 ms idle or blur; a single focused textarea.

Keymap:

| Key | Action |
|---|---|
| Enter | New sibling below; split at caret if mid-text |
| Shift+Enter | Newline inside node (native) |
| Tab / Shift+Tab | Indent (as last child of previous sibling, expanding it) / outdent |
| Alt+Shift+↑/↓ (Cmd+Shift on mac) | Move node up/down among siblings |
| Ctrl/Cmd+Enter | Toggle collapse on current node |
| Ctrl/Cmd+] / [ | Zoom in (to current node) / out one level |
| Ctrl/Cmd+Shift+Backspace | Delete node (`deleteForward`: clear text first if it has children) |
| Backspace at caret 0 | Merge into previous expanded row, or clear text on the first row |
| ↑ / ↓ | Move between rows at the remembered column; native within multi-line text |
| Ctrl/Cmd+Home / End | First / last row of outline |
| Ctrl/Cmd+Z / Shift+Z / Ctrl+Y | Undo / redo |
| Ctrl/Cmd+C / X / V | With text selected: native. Empty selection: subtree copy/cut; paste inserts subtree or multi-line text as siblings after the focused node |
| Ctrl/Cmd+F, F1 | Search / shortcut help — not yet built (M4) |

Arrow keys, Home/End, word/line selection inside the textarea remain native.

### Planned for v1.1: inline semantic highlighting

Highlight recognised tokens inside row text: dates, times, `todo` / `doing` / `done`
status, and reminders. Purely presentational — the text stays plain, nothing new is
stored in the Loro doc or on disk, and spans are derived from the row text on render
so concurrent edits and undo need no special handling. No new dependency.

Proposed syntax (English only in v1.1, case-insensitive, word boundaries required):

| Kind | Recognised | Look |
|---|---|---|
| Status | `#todo`, `#doing`, `#done`; also a standalone `todo` / `doing` / `done` at the start of a row | colour-coded pill: neutral / amber / green |
| Date | `today`, `tomorrow`, `yesterday`, weekday names, `YYYY-MM-DD`, `Dec 27` / `27 Dec` | date pill |
| Time | `HH:MM` (24 h), `h(:mm)am` / `h(:mm)pm`, optional range `14:00-15:30` | time pill |
| Reminder | `!` directly before a date and/or time token: `!tomorrow 9am`, `!2026-12-28 14:00` | reminder pill wrapping the date/time |

Design constraints:

- Tokenizer is one pure function (`src/model/highlight.ts`: `tokenize(text) -> Span[]`),
  overlapping matches resolved deterministically (longest match wins, left to right),
  invalid calendar dates (`2026-02-30`) rejected, no NLP / fuzzy parsing.
- Rendered for non-focused rows as `<span class="tok-date">…` children of `.row-text`;
  memoised per row text, visible rows only — 100k hidden rows are never tokenized,
  so bench gates and store notifications are unaffected (budget ≤ 0.5 ms per visible
  row).
- The focused row keeps its plain `<textarea>` while editing (no per-keystroke DOM
  work, no IME/caret risk); its highlights appear on blur. A synchronized highlight
  backdrop under the textarea is a stretch item only if it passes the IME matrix check.
- `today` / `tomorrow` / weekday names are resolved against the local date at render
  time; if the app stays open past midnight, highlight relative dates lazily on next
  render (no timer required for v1.1).
- Tests: table-driven tokenizer tests (boundaries, invalid dates, times, reminder
  prefix, no match inside words/URLs) and one Playwright test asserting span classes
  on a non-focused row while another row is being edited.

Out of scope for v1.1: notification delivery / scheduling, date pickers, recurring
rules, timezone conversion, locale-aware month names and non-English keywords,
click-to-edit interactions, and making status/reminder tokens a structured query.

## Repo layout

```
AGENTS.md, docs/plan.md
.github/workflows/ci.yml   web: typecheck, vitest, build, Playwright; rust: fmt, clippy
index.html, package.json, tsconfig.json, vite.config.ts, playwright.config.ts
src-tauri/
  src/main.rs              entry point
  src/lib.rs               window setup, startup timer, plugin + command registration
  src/files.rs             outline snapshot/log/index commands, framing + CRC, atomic writes (+ tests)
  build.rs, tauri.conf.json, Cargo.toml, capabilities/default.json, icons/
  (later: src/net.rs, src/keychain.rs)
src/
  main.tsx, App.tsx, styles.css   app shell, sessions, sidebar list, title, export, status
  crdt.ts                  explicit Loro wasm init (browser) / no-op (node)
  ipc.ts                   invoke() wrapper + localStorage browser fallback (used by Playwright)
  ipc.test.ts
  persistence.ts           IpcStorage, index file, OutlineSession autosave/compaction, open/create
  persistence.test.ts      base64, autosave debounce, compaction, failure/retry, corrupt tail, index
  startup.ts               deduplicated startup stage marks
  model/                   types, id, ranks, diff, state, flatten(+flags), clipboard(+OPML), tests
  store/
    outlineStore.ts        LoroDoc + OutlineState mirror + versioned subscriptions + row cache + mutations
    outlineStore.test.ts   editing semantics, ranks, undo, persistence round-trip
    rowCache.test.ts       incremental rows vs fresh flatten (random ops), notification split
    convergence.test.ts    two-replica random-op convergence, concurrent text/moves
  ui/
    Sidebar.tsx            outline list, new/select/delete
    OutlineView.tsx        virtualized rows, focus/keymap, clipboard, zoom, empty state
    RowEditor.tsx          focused textarea buffer, IME, caret, auto-grow
  (later: sync/, worker/model.worker.ts)
tests/e2e/helpers.ts       e2e helpers (lines, paste/copy dispatch, focus)
tests/e2e/smoke.spec.ts    startup + first outline
tests/e2e/editor.spec.ts   editing/keymap/undo, merge/delete, clipboard, zoom, reload/sidebar/export
scripts/bench.ts           100k synthetic outlines (narrow + 10k-wide) and gate
sync-worker/               (M3) Cloudflare Worker: src/index.ts, wrangler.toml, test/
```

## Milestones

| Milestone | Scope | Acceptance |
|---|---|---|
| M0 Scaffold | **Done.** Tauri v2 + React + TS + pnpm + Vite + Vitest + Playwright skeleton; CI workflow; startup timer (Rust `main` → `window_created` → `webview_boot` → `react_mounted` → `interactive`), logged to stdout and `<app-data>/startup.log` (from `window_created` on); `invoke` wrapper with browser fallback for Playwright; icon set generated | Window opened in `tauri dev` and as a standalone release exe (`tauri build --no-bundle`); all stage marks logged (release warm: `interactive` t=+295 ms; first launch of fresh build: +768 ms); `tsc`, vitest (2), Playwright smoke, `cargo fmt --check`, `cargo clippy -D warnings` green |
| M1 Model + gate | **Done.** `src/model` (mirror, ranks, diff, flatten, clipboard) + `src/store/outlineStore.ts` (Loro-backed mutations, text, undo/redo, persistence snapshots/updates, clipboard export) + `scripts/bench.ts` (`pnpm bench`, fresh process per fixture). Automerge 3.6 failed the gate (100k load 5.7 s, RSS 1.45 GB) so the CRDT switched to Loro 1.21.3 with root maps + JS mirror; `@automerge/automerge` removed | 67 tests pass (unit + seeded two-replica convergence incl. concurrent text merge, same-gap inserts, concurrent move cycle, delete/move race, undo vs remote). **Gate passed (across two runs):** 100k load 881–917 ms; flatten 80–117 ms; RSS 340–361 MB. Collapse is undoable because Loro 1.21.3's exclude-origin/pause undo paths corrupt the stack |
| M2 Editor | **Done** (search/shortcut-help/F1 left for M4). Virtualized rows with incremental row cache; one focused textarea editor (local buffer, 300 ms commit, IME composition guard, auto-grow); full keymap incl. cross-row arrows with column memory; zoom + zoom bar; collapse via triangle/bullet; clipboard subtree copy/cut/paste + multi-line paste; sidebar outline list (new/select/delete), title editing, Markdown/OPML/JSON export; Rust persistence (`files.rs`: snapshot + framed CRC log + compaction + delete + index, dialog export); `OutlineSession` autosave/retry; undo/redo | Bench gates pass: 100k collapse 0.1–2.8 ms ≤ 5 ms; edit/op 0.7–1.1 ms; move 0.1–1.1 ms; insert 2.1–2.7 ms; load/flatten/memory gates still pass. 83 vitest (incl. random-op row-cache equality, session failure/compaction, convergence), 4 cargo tests, 6 Playwright e2e. Real release app driven via WebView2 CDP: typed a nested outline, saved (`log.bin` 450 B), typed ` CRASH` then force-killed → relaunch restored saved rows intact; `outline_ready` +375 ms warm / +453 ms first launch. Not manually verified by hand: 1k-node human scroll feel, IME matrix (M4) |
| M3 Sync | Worker + R2 (wrangler), token in keychain, sync engine, status indicator, compaction/snapshot | Fake-store tests: two replicas offline edit → converge, frontier/snapshot edge cases (new device from snapshot, skipped seqs, 304s, network error mid-push); real smoke: two app profiles on one bucket converge in both directions |
| M4 Polish | Search, Settings, shortcuts help, single-instance, window state, error toasts, a11y pass (focus ring, labels, contrast), IME matrix check (Windows: Japanese, Chinese pinyin, Korean; at minimum composition in a textarea) | Checklist above ticked; Playwright e2e keyboard flows green; a11y: all controls keyboard reachable |

v1.1 candidates (not built): cross-outline search index, multi-row selection, drag-and-drop,
inline markdown rendering, markdown/OPML import, multi-user OAuth, E2E encryption,
checkbox/todo status, inline semantic highlighting (dates, times, todo/doing/done,
reminders — section above), mirrors/tags/backlinks, shard GC.

## Testing

- **Unit / property (Vitest)** — pure `model/`: ranks, ordering tie-break, flatten,
  cycle guard, delete/merge/cut semantics, diff/splice round-trip, paste indentation,
  clipboard subtree serialisation, OPML. Store: notification split (node/structure/
  generic), incremental row cache compared against fresh flatten after every op in
  seeded random sequences (incl. zoom, undo/redo, hidden inserts, collapsed-parent
  expand, removal of collapsed parents), rank rebalance.
- **Persistence (Vitest)** — `OutlineSession` against an in-memory `OutlineStorage`:
  debounce (fake timers), incremental records, no-op flush detection, compaction,
  append failure → error status + retry with same change, corrupt tail ignored, index
  parse tolerance, base64 round-trip. Rust `files.rs` tests: framing round-trip, torn
  tail / bad CRC / garbage tail stop parsing, path-id validation, compaction flow.
- **CRDT convergence** — seeded random-operation generator applied to two Loro
  replicas (snapshot fork + `export({mode:"update"})`/`import`), assert rows, texts,
  node records and snapshot reload equal; includes concurrent text edits in one node,
  same-gap inserts (rank tie-break), concurrent move cycle, delete/move race, and local
  undo leaving remote edits untouched.
- **Sync (Vitest)** — in-memory fake blob store implementing list/get/put + 304s;
  scripted multi-device scenarios from M3.
- **Worker** — `vitest` + miniflare/wrangler for auth, prefix scoping, 304, list shape.
- **E2E (Playwright vs Vite, 6 tests)** — browser fallback (`localStorage` storage):
  startup + first outline; typing/split/indent/outdent/collapse/undo/redo; mid-text
  split + Backspace merge + delete-parent-then-promote; multi-line paste + subtree
  copy/cut/paste; zoom in/out levels; reload persistence, sidebar switch/delete,
  Markdown export download. Tauri shell checks are manual/CDP: release exe launched
  with `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port` and driven via
  Playwright CDP (used in M2 to catch the serde field-name bug and verify crash
  recovery). Not in CI; `tauri-driver` on Windows remains too flaky to gate releases.
- **Bench** — `pnpm bench` (`scripts/bench.ts`): 100k-node narrow and 10k-wide
  fixtures, generator and measurement in separate fresh processes (honest RSS), gates
  load ≤ 1500 ms, flatten ≤ 300 ms, collapse (largest subtree collapse+expand average)
  ≤ 5 ms, RSS ≤ 500 MB; exits non-zero on failure. First commit after load carries
  Loro warm-up (~100 ms) and is excluded from the collapse average. Run before
  releases; wiring a smaller 10k regression run into CI is still open.

## Risks and mitigations

| Risk | Mitigation |
|---|---|
| CRDT load/memory regressions at 100k nodes | Gate is automated in `pnpm bench`; load is dominated by `nodes.getShallowValue()` (~680 of ~900 ms); if it regresses, split the mirror load or lazy-load subtrees. Loro was already substituted for Automerge (5.7 s / 1.45 GB) after M1 measurement |
| Loro per-node container access is slow (~10–30 µs per handle read) | Structure lives in root maps read in one bulk call and mirrored in JS; text is read per visible row; never walk node containers during flatten/render |
| Loro undo stack corruption with excluded origins (`excludeOriginPrefixes`, `pause/resume`) | Avoided: collapse commits go through the normal undo stack; covered by tests |
| Controlled textarea + IME caret bugs | Single editor component, diff-based value sync, composition events ignored until end; manual IME matrix in M4 |
| Concurrent moves create cycles / surprising order | Derived tree with deterministic cycle break and `(rank, id)` tie-break; property tests |
| Fractional rank keys grow unbounded under repeated same-gap inserts | Rebalance above 64 chars; tie-break keeps concurrent rebalances deterministic |
| One lost/leaked sync token = full bucket access | Token only in OS keychain, never in files/logs; rotate Worker secret to revoke; single user prefix limits blast radius |
| Sync snapshot pointer races | Content-addressed snapshots; any pointer is a valid starting base; reader verifies sha256 |
| Cold WebView2 init on first-ever launch slower than budget | Measured in M0/M2; budgets have separate cold numbers; skeleton paints before JS/wasm loads; wasm asset is ~1.05 MB gzip, so first `outline_ready` is the number to watch |
| Determinism of clipboard/paste across platforms | Plain-text MIME only in v1; custom MIME used when both sides are this app |
| Loro wasm in the browser (Vite dev vs prod conditions, CSP) | Vite alias forces `loro-crdt/web` outside Vitest; `crdt.ts` awaits `init(wasmUrl)` before any store exists; prod CSP has `'wasm-unsafe-eval'`; verified in release Tauri build |
| Focus/caret races when the focused row is replaced (split, undo, StrictMode) | Caret requests are stored on a ref keyed by node id and re-applied on every mount effect run; clicking collapse triangles refocuses the editor; covered by e2e and a CDP-driven real-app run |
| Rows cache divergence from a fresh flatten | Every structural mutation updates the cache; undo/import/zoom invalidate; tree anomalies disable patching; seeded random-op tests assert `rows() === flattenRows(state)` after every op |
