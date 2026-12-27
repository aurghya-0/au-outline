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
| CRDT | **Loro** (`loro-crdt` 1.21.3, wasm) — switched from Automerge in M1 | Automerge 3.6 failed the M1 gate hard: 100k-node `load` 5.7 s, RSS 1.45 GB. Loro: 0.9 s, 355 MB, UTF-16 text offsets, `UndoManager`, snapshot + incremental update blobs for sync/log. Original reason to pick a CRDT stands: mergeable offline edits, one binary format for persistence and sync | Automerge (failed gate), hand-rolled op log + LWW (move/edit conflicts), Yjs (no persistent binary save, needs provider model) |
| Where the CRDT runs | In the frontend: Loro doc on the main thread for edits; plain JS mirror `OutlineState` updated from Loro map diffs (one path for local and remote changes); Worker for load/merge/search later | Loro's per-node container reads cost ~10–30 µs each (100k-node traversal 2–6 s), so structure lives in root maps read in one bulk call and is mirrored in JS; text stays in LoroText and is read per visible row | CRDT in Rust (every keystroke over IPC), walking LoroTree/containers per render |
| Rust's job | OS integration only: outline files (atomic + append log), HTTP to sync Worker, keychain, single-instance, menus | Thin, replaceable shell; all app logic in TS where it is testable in Node | Business logic in Rust |
| Local store | Files under app-data dir: compacted `snap.loro` (Loro snapshot) + append-only framed `log.bin` (Loro update blobs) | Same update format as sync chunks; crash-safe by design; no DB dependency | SQLite (extra layer; doc is the source of truth), single file rewriting every save (slow, unsafe on crash) |
| Sync | Cloudflare Worker + R2, blob API | R2 is strongly consistent, cheap, no server state; Worker hides S3 credentials and scopes access | R2 directly from client (long-lived keys in the app), S3 signature in Rust (more code), realtime sync server (not needed) |
| Search | In-memory scan in Web Worker over the open outline | 100k strings scan in tens of ms; no index to maintain | SQLite FTS (cross-outline search is v1.1) |
| State in React | Tiny external store + `useSyncExternalStore` with per-node subscriptions | Per-keystroke notification touches one row, not a component tree copy | Redux/Zustand doc copies (payload size, re-render fan-out) |
| Styling | Plain CSS with custom properties, light/dark | No runtime cost | CSS-in-JS |
| Tooling | pnpm, Vite, Vitest, Playwright, `tsc --noEmit`, clippy/fmt, wrangler | Standard | — |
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
  - Paste of multi-line text creates sibling nodes; distinct leading-whitespace widths
    (tab = 4 columns) map to successive depths. Internal copy (custom MIME,
    `application/x-au-outline-subtree`) carries text + collapsed flags + tree shape;
    paste allocates new ids so pasting inside the same outline never collides.
- **Undo/redo**: Loro `UndoManager` per outline, `mergeInterval: 0`, one `doc.commit()`
  per user action. It undoes only this peer's commits, never imported remote changes.
  Collapse is part of the undo stack: Loro 1.21.3's `excludeOriginPrefixes` and
  `pause()/resume()` were both observed to corrupt the undo stack around an excluded
  commit, so don't use them.
- **Text editing**: LoroText offsets are UTF-16, the same units as textarea selection,
  so no code-point conversion. `diffText` computes a minimal single splice (guarded so
  neither boundary splits a surrogate pair); `editText` clamps positions the same way.
  During IME composition nothing is applied; committed on `compositionend`. Remote
  changes to the focused node replace the textarea value and restore the caret by diff
  offset. Concurrent edits in one node merge per character run (both kept).

## Performance strategy

| Path | Budget | Mechanism |
|---|---|---|
| Cold start → interactive | ≤ 500 ms warm, ≤ 1 s cold. **M0 measured (release, Windows 11):** 295 ms warm, 768 ms first launch of a fresh build; initial JS 68.8 KB gzip | Bundle < 200 KB gzip initial; window paints a styled skeleton from inline CSS; startup timer logs each stage |
| Open 100k-node outline | ≤ 1.5 s (M1 gate). **M1 measured (two runs):** 881–904 ms narrow / 917 ms wide (fresh process, `OutlineStore.load`: `fromSnapshot` + bulk `nodes.getShallowValue()` + mirror) | Snapshot `fromSnapshot` ~70 ms; one bulk map read (~680 ms); mirror build |
| Flatten 100k rows | ≤ 300 ms (M1 gate). **M1 measured (two runs):** 112–117 ms narrow / 80–117 ms wide | Cycle/orphan pass + DFS from the JS mirror (no CRDT handle walks) |
| Keystroke → paint | ≤ 8 ms handler. **M1 measured:** text edit incl. commit+events 1.1 ms narrow / 0.75 ms wide at 100k | No IPC on the edit path: `LoroText.splice` + commit, row notification, debounced persistence |
| Collapse / expand | ≤ 5 ms | **M2 work:** `rows()` currently recomputes (~112 ms at 100k); store must splice its cached row list for collapse and move |
| Indent / outdent / move | ≤ 10 ms. **M1 measured:** move 0.06–0.07 ms, insert 2.5–2.8 ms at 100k (JS work only; row cache splice still M2) | One commit of 1–few node records + mirror event; sibling insertion into sorted bucket |
| Search (100k nodes) | ≤ 100 ms after 120 ms debounce | Worker scan over text (100k `LoroText` reads ~0.9 s cold, so cache during scan or expect a one-time slower first search; revisit in M4) |
| Sync merge of remote batch | ≤ 50 ms typical | `doc.import` in Worker, events update mirror once, push changed row versions to UI |
| Crash durability | lose ≤ 1 s of typing | Append Loro update blobs to `log.bin` on 500 ms debounce + on blur/action end; framed records with CRC so a torn tail is discarded |
| Memory, 100k nodes | ≤ 500 MB. **M1 measured (two runs):** 352–361 MB narrow / 340–358 MB wide (process RSS after load+flatten+edits+save) | Fresh process per fixture in `pnpm bench` |

Rendering:

- `visibleIds: string[]` is the flat list of rows currently shown (respecting
  collapse + zoom root). Recomputed on structural change or merge; spliced on
  collapse/expand/indent/move.
- Virtualized list renders ~40 rows; row height measured and cached by
  `(nodeId, width)`. Rows memoized and subscribed to their own node version, so
  typing re-renders one row and scrolling allocates only newly visible rows.
- Non-focused rows render plain text; the focused row is the only `<textarea>`
  (auto-growing). One editor keeps caret/IME/selection logic in one place.
- No full-doc React state. The store holds the doc plus `nodeVersion: Map<id, n>`;
  DOM updates are O(affected rows).

Startup sequence:

1. Rust creates the window visible immediately; HTML paints background skeleton.
2. JS bundle initialises, reads `index.json`, renders sidebar (outline list) and chrome.
3. `outline_open(lastId)` → bytes → Worker loads doc, flattens, posts row payload.
4. UI renders first viewport. Sync pull starts only after this; merges arrive as diffs.

## Local persistence

App data dir (`%APPDATA%/au-outline/`):

```
index.json                 outline ids/titles cache, last opened, window size
settings.json              sync server URL, device id, ui prefs   (token NOT here)
outlines/{id}/snap.loro    Loro snapshot `export({mode:"snapshot"})` (written atomically: tmp + fsync + rename)
outlines/{id}/log.bin      append-only records: u32 len | u32 crc32 | Loro update bytes `export({mode:"update", from})`
outlines/{id}/sync.json    per-device frontier (last applied seq), rebuildable
startup.log                append-only startup stage log, one block per launch (t=0 is process `main`; `main` line itself only reaches stdout)
```

- Open: `LoroDoc.fromSnapshot(snap.loro)`, then `import()` valid records from `log.bin`
  until first bad CRC/short read.
- Append: every applied change (local or merged remote) is appended once, then fsync'd
  in the debounced flush.
- Compact: when `log.bin` > 4 MB or > 1000 records, write `export({mode:"snapshot"})`
  to a temp `snap.loro`, fsync, rename, truncate log. Failure leaves the old snapshot +
  log intact. (Snapshot export was ~220–240 ms for 100k nodes; incremental exports are
  what the 500 ms debounce writes.)
- Rust commands: `outline_open`, `outline_append`, `outline_compact`, `index_rw`,
  `sync_list`, `sync_get`, `sync_put`, `secret_get`, `secret_set`, `open_external`,
  `startup_mark` (M0).
- Auth token lives in the OS keychain (`keyring` crate). Nothing secret in `settings.json`.
- Export: Markdown (nested bullets), OPML, JSON; writes to a user-chosen path.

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

Keymap:

| Key | Action |
|---|---|
| Enter | New sibling below; split at caret if mid-text |
| Shift+Enter | Newline inside node |
| Tab / Shift+Tab | Indent (as last child of previous sibling) / outdent |
| Alt+Shift+↑/↓ (Cmd+Shift on mac) | Move node up/down among siblings |
| Ctrl/Cmd+Enter | Toggle collapse on current node |
| Ctrl/Cmd+] / [ | Zoom in (to current node) / out |
| Backspace at caret 0 | Workflowy delete/merge rule (above) |
| ↑ / ↓ | Move between rows at same column; exits row at first/last line |
| Ctrl/Cmd+Home / End | First / last row of outline |
| Ctrl/Cmd+Z / Shift+Z | Undo / redo |
| Ctrl/Cmd+F | Search |
| F1 | Shortcut help |

Arrow keys, Home/End, word/line selection inside the textarea remain native.

## Repo layout

```
AGENTS.md, docs/plan.md
.github/workflows/ci.yml   web: typecheck, vitest, build, Playwright; rust: fmt, clippy
index.html, package.json, tsconfig.json, vite.config.ts, playwright.config.ts
src-tauri/
  src/main.rs              entry point
  src/lib.rs               window setup, startup timer, command registration (M0)
  build.rs, tauri.conf.json, Cargo.toml, capabilities/default.json, icons/
  (later: src/files.rs, src/net.rs, src/keychain.rs)
src/
  main.tsx, App.tsx, styles.css
  ipc.ts                   invoke() wrapper + browser fallback (used by Playwright)
  ipc.test.ts
  startup.ts               deduplicated startup stage marks
  model/
    types.ts               NodeId, NodeState, Row
    id.ts                  UUIDv7 generator
    ranks.ts               fractional-index sibling order + tie-break
    diff.ts                UTF-16 minimal splice + surrogate guards
    state.ts               OutlineState JS mirror (nodes + sorted live-children buckets)
    flatten.ts             cycle/orphan-safe row flattening + zoom/collapse
    clipboard.ts           subtree payload, plain-text parser, markdown/plain renderers
    *.test.ts
  store/
    outlineStore.ts        LoroDoc + OutlineState mirror + UndoManager + mutations
    outlineStore.test.ts
    convergence.test.ts    two-replica random-op convergence, concurrent text/moves
  (later: ui/, sync/, worker/model.worker.ts, persistence.ts)
tests/e2e/smoke.spec.ts    Playwright smoke
scripts/bench.ts           100k synthetic outlines (narrow + 10k-wide) and gate
sync-worker/               (M3) Cloudflare Worker: src/index.ts, wrangler.toml, test/
```

## Milestones

| Milestone | Scope | Acceptance |
|---|---|---|
| M0 Scaffold | **Done.** Tauri v2 + React + TS + pnpm + Vite + Vitest + Playwright skeleton; CI workflow; startup timer (Rust `main` → `window_created` → `webview_boot` → `react_mounted` → `interactive`), logged to stdout and `<app-data>/startup.log` (from `window_created` on); `invoke` wrapper with browser fallback for Playwright; icon set generated | Window opened in `tauri dev` and as a standalone release exe (`tauri build --no-bundle`); all stage marks logged (release warm: `interactive` t=+295 ms; first launch of fresh build: +768 ms); `tsc`, vitest (2), Playwright smoke, `cargo fmt --check`, `cargo clippy -D warnings` green |
| M1 Model + gate | **Done.** `src/model` (mirror, ranks, diff, flatten, clipboard) + `src/store/outlineStore.ts` (Loro-backed mutations, text, undo/redo, persistence snapshots/updates, clipboard export) + `scripts/bench.ts` (`pnpm bench`, fresh process per fixture). Automerge 3.6 failed the gate (100k load 5.7 s, RSS 1.45 GB) so the CRDT switched to Loro 1.21.3 with root maps + JS mirror; `@automerge/automerge` removed | 67 tests pass (unit + seeded two-replica convergence incl. concurrent text merge, same-gap inserts, concurrent move cycle, delete/move race, undo vs remote). **Gate passed (across two runs):** 100k load 881–917 ms; flatten 80–117 ms; RSS 340–361 MB. Collapse is undoable because Loro 1.21.3's exclude-origin/pause undo paths corrupt the stack |
| M2 Editor | Virtualized rows, focused textarea editor + IME, keymap, zoom, collapse, clipboard/export, sidebar, Rust persistence (snap + framed log + compaction), undo/redo | Manual: 1k-node real outline, scroll/collapse/edit smooth; bench: keystroke handler ≤ 8 ms, collapse ≤ 5 ms on 100k synthetic; kill process mid-typing → reopen loses ≤ 1 s, never corrupts; reopen restores last outline |
| M3 Sync | Worker + R2 (wrangler), token in keychain, sync engine, status indicator, compaction/snapshot | Fake-store tests: two replicas offline edit → converge, frontier/snapshot edge cases (new device from snapshot, skipped seqs, 304s, network error mid-push); real smoke: two app profiles on one bucket converge in both directions |
| M4 Polish | Search, Settings, shortcuts help, single-instance, window state, error toasts, a11y pass (focus ring, labels, contrast), IME matrix check (Windows: Japanese, Chinese pinyin, Korean; at minimum composition in a textarea) | Checklist above ticked; Playwright e2e keyboard flows green; a11y: all controls keyboard reachable |

v1.1 candidates (not built): cross-outline search index, multi-row selection, drag-and-drop,
inline markdown rendering, markdown/OPML import, multi-user OAuth, E2E encryption,
checkbox/todo status, mirrors/tags/backlinks, shard GC.

## Testing

- **Unit / property (Vitest)** — pure `model/`: ranks, ordering tie-break, flatten,
  cycle guard, delete/merge semantics, diff/splice round-trip, paste indentation,
  clipboard subtree serialisation.
- **CRDT convergence** — seeded random-operation generator applied to two Loro
  replicas (snapshot fork + `export({mode:"update"})`/`import`), assert rows, texts,
  node records and snapshot reload equal; includes concurrent text edits in one node,
  same-gap inserts (rank tie-break), concurrent move cycle, delete/move race, and local
  undo leaving remote edits untouched.
- **Sync (Vitest)** — in-memory fake blob store implementing list/get/put + 304s;
  scripted multi-device scenarios from M3.
- **Worker** — `vitest` + miniflare/wrangler for auth, prefix scoping, 304, list shape.
- **E2E (Playwright vs Vite)** — UI with an in-memory IPC shim replacing `invoke`:
  typing, Enter/Tab/Shift+Tab, collapse, zoom, undo/redo, paste, search, crash-restore
  by reloading the shim store. Tauri-specific shell tested by a manual smoke checklist
  (window, single-instance, keychain, file paths) — `tauri-driver` on Windows is too
  flaky to gate releases on.
- **Bench** — `pnpm bench` (`scripts/bench.ts`): 100k-node narrow and 10k-wide
  fixtures, generator and measurement in separate fresh processes (honest RSS), gates
  load ≤ 1500 ms, flatten ≤ 300 ms, RSS ≤ 500 MB, exits non-zero on failure. Run
  before releases; wiring a smaller 10k regression run into CI is still open.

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
| Cold WebView2 init on first-ever launch slower than budget | Measured in M0; budget has a separate cold number; skeleton paints before JS loads |
| Determinism of clipboard/paste across platforms | Plain-text MIME only in v1; custom MIME used when both sides are this app |
