# Plan: outline notes app (`au-outline`)

Desktop, local-first outline editor in the spirit of Workflowy / Dynalist.
Rust + Tauri v2 shell, React + TypeScript UI, optional sync through Cloudflare
R2, one Worker in front of it.

Optimisation targets, in order:

1. Typing, collapse, indent, move feel instantaneous (handler ≤ 8 ms, paint within a frame).
2. Startup to editable outline in well under a second.
3. 100k-node outlines stay smooth to scroll, edit and search.

All numbers below are **budgets to verify**, not measured results. M1 is the gate.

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
| CRDT | Automerge (`@automerge/automerge`, wasm) | Mergeable offline edits without a sync server; text + maps + `UndoManager`; save/incremental-save format doubles as sync/log format | Hand-rolled op log + LWW (move/edit conflicts), Yjs (no persistent binary save, needs provider model), Loro (fallback if Automerge fails the M1 memory gate) |
| Where the CRDT runs | In the frontend (main thread for edits, Web Worker for load/merge/search) | UI state = doc state, no Rust↔JS model duplication for editing; startup/decode off the UI thread | CRDT in Rust (every keystroke over IPC, second model to keep in sync) |
| Rust's job | OS integration only: outline files (atomic + append log), HTTP to sync Worker, keychain, single-instance, menus | Thin, replaceable shell; all app logic in TS where it is testable in Node | Business logic in Rust |
| Local store | Files under app-data dir: compacted `snap.am` + append-only framed `log.bin` | Same incremental format as sync chunks; crash-safe by design; no DB dependency | SQLite (extra layer; doc is the source of truth), single file rewriting every save (slow, unsafe on crash) |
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
    UI["React UI<br/>virtualized rows"] <--> Store["Doc store (TS)<br/>Automerge + per-node subscriptions"]
    Store <--> ModelWorker["Web Worker<br/>load / merge / search"]
    Store <--> Persist["Rust commands<br/>snap.am + log.bin (atomic)"]
    Store <--> Sync["Sync engine (TS)<br/>push / pull / frontier"]
    Sync <--> Net["Rust commands<br/>reqwest + keychain"]
  end
  Net <-->|"HTTPS blob API<br/>Bearer token"| Worker["Cloudflare Worker<br/>auth + prefix-scoped R2 proxy"]
  Worker <--> R2[("R2 bucket<br/>immutable blobs")]
```

Only the open outline is in memory. The Worker does nothing but validate the token and
proxy `list / get / put` under one user prefix.

## Data model

One Automerge document per outline.

```ts
// Doc = Automerge doc
{
  title: string,                 // LWW register
  nodes: {                       // Map<nodeId, Node>
    [id]: {
      parentId: string | null,   // null = top level
      rank: string,              // fractional index among siblings
      text: Text,                // Automerge Text (char-level merge)
      collapsed: boolean,
      deleted: boolean,          // tombstone; never remove
      createdAt: number,
    }
  }
}
```

Rules:

- **IDs**: UUIDv7. Generated on the client, so new nodes need no round trip.
- **Order**: siblings sorted by `(rank, id)`. `rank` from `fractional-indexing`
  (`generateKeyBetween`). Concurrent inserts in the same gap get different ranks;
  identical ranks (possible after concurrent moves) tie-break on `id`, so every
  replica shows the same order. If a rank grows past 64 chars, rebalance the sibling
  list in one change; concurrent rebalance is still deterministic via the tie-break.
- **Tree invariants** are *derived*, not stored: the visible tree is computed from
  `parentId` + order. Concurrent moves can create cycles (`A` moves `X` under `Y`,
  `B` moves `Y` under `X`). Flattening detects cycles and displays the cycle's
  lowest-id node at top level without rewriting the doc. Covered by a property test.
- **Delete** = `deleted: true` + reparent children to the deleted node's parent at the
  same position, all in one change. Tombstones stay (prevents resurrection across
  replicas); GC deferred.
- **Edit semantics** (Workflowy-like):
  - Backspace/Delete on a node **with children** removes its text and reparents children
    (node survives). On an empty/leaf node it removes the node; Backspace then merges
    text into the previous visible row, caret at the join.
  - Enter splits at caret: remainder becomes a new sibling. Shift+Enter inserts a
    newline inside the node.
  - Paste of multi-line text creates sibling nodes, indentation from leading
    spaces/tabs maps to depth. Internal copy carries a custom MIME with node
    IDs + text so a copied subtree pastes as a subtree.
- **Undo/redo**: one user action = one `Automerge.change`. `UndoManager` per
  outline; it only undoes changes made on this replica, never merged remote edits.
- **Text editing**: each local edit is diffed (common prefix/suffix) against the
  doc text and applied as a `Text.splice` change. During IME composition nothing is
  applied; committed on `compositionend`. Remote changes to the focused node replace
  the textarea value and restore the caret by diff offset.

## Performance strategy

| Path | Budget | Mechanism |
|---|---|---|
| Cold start → interactive | ≤ 500 ms warm, ≤ 1 s cold. **M0 measured (release, Windows 11):** 295 ms warm, 768 ms first launch of a fresh build; initial JS 68.8 KB gzip | Bundle < 200 KB gzip initial; window paints a styled skeleton from inline CSS; startup timer logs each stage |
| Open 100k-node outline → first rows | ≤ 300 ms | Rust reads `snap.am` + `log.bin` in one command; Worker loads + flattens; UI renders viewport only |
| Full load + flatten of 100k nodes | ≤ 1.5 s (M1 gate) | Worker thread, plain arrays/flat maps, single structured-clone message to UI |
| Keystroke → paint | ≤ 8 ms handler | No IPC on the edit path: local splice in Automerge, bump one node version, notify that row, schedule persistence |
| Collapse / expand | ≤ 5 ms | `visibleIds` array splice over the visible subtree delta only |
| Indent / outdent / move | ≤ 10 ms | One CRDT change + `visibleIds` splice for the moved subtree |
| Search (100k nodes) | ≤ 100 ms after 120 ms debounce | Worker scan; results shown as filtered rows with ancestors |
| Sync merge of remote batch | ≤ 50 ms typical | Merge in Worker, rebuild `visibleIds` once per batch, push changed row versions to UI |
| Crash durability | lose ≤ 1 s of typing | Append to `log.bin` on 500 ms debounce + on blur/action end; framed records with CRC so a torn tail is discarded |
| Memory, 100k nodes | ≤ 500 MB | M1 gate on Node process RSS for doc + history |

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
outlines/{id}/snap.am      compacted Automerge save (written atomically: tmp + fsync + rename)
outlines/{id}/log.bin      append-only records: u32 len | u32 crc32 | incremental Automerge bytes
outlines/{id}/sync.json    per-device frontier (last applied seq), rebuildable
startup.log                append-only startup stage log, one block per launch (t=0 is process `main`; `main` line itself only reaches stdout)
```

- Open: load `snap.am`, apply valid records from `log.bin` until first bad CRC/short read.
- Append: every applied change (local or merged remote) is appended once, then fsync'd
  in the debounced flush.
- Compact: when `log.bin` > 4 MB or > 1000 records, write full `save(doc)` to a temp
  `snap.am`, fsync, rename, truncate log. Failure leaves the old snapshot + log intact.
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
u/{user}/o/{outlineId}/dev/{deviceId}/{seq}.bin     incremental Automerge blob (immutable)
u/{user}/o/{outlineId}/dev/{deviceId}/index.json    { seq } — only owner device writes it
u/{user}/o/{outlineId}/snap/{sha256}.bin            full save (content-addressed, idempotent)
u/{user}/o/{outlineId}/snapshot.json                { file, covers: { deviceId: seq } }
```

Push (after a local change batch, 2 s debounce while typing, immediate on blur/quit):

1. Take incremental bytes since last push; write `dev/{device}/{seq+1}.bin`.
2. Then update `index.json` so readers never see a seq whose chunk is missing.
3. Compaction: if own shards since last snapshot exceed 512 files or 2 MB, `PUT`
   `snap/{sha256}.bin` with full `save(doc)`, then `snapshot.json` with `covers` =
   device frontiers observed so far. Overwriting `snapshot.json` is race-safe: pointing
   at an older snapshot is still correct, just fetches more chunks. Old shards are
   never deleted in v1 (R2 storage cost is negligible; GC later).

Pull (on start after first paint, every 20 s while foreground, on window focus, on manual):

1. `GET snapshot.json` (conditional). If newer than local base, download snapshot,
   verify sha256, load as base.
2. `LIST dev/` → device ids. `GET` each `index.json` conditionally; for devices with
   `seq` above local frontier (or `covers[dev]`), fetch missing chunks in order.
3. Apply chunks with `loadIncremental` (Worker), merge with local doc, append each
   applied change to `log.bin`, update frontier, push changed row versions to UI.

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
  (later: ui/, model/, store/, sync/, worker/model.worker.ts, persistence.ts)
tests/e2e/smoke.spec.ts    Playwright smoke
scripts/bench.ts           (M1) synthetic outline generator + measurements
sync-worker/               (M3) Cloudflare Worker: src/index.ts, wrangler.toml, test/
```

## Milestones

| Milestone | Scope | Acceptance |
|---|---|---|
| M0 Scaffold | **Done.** Tauri v2 + React + TS + pnpm + Vite + Vitest + Playwright skeleton; CI workflow; startup timer (Rust `main` → `window_created` → `webview_boot` → `react_mounted` → `interactive`), logged to stdout and `<app-data>/startup.log` (from `window_created` on); `invoke` wrapper with browser fallback for Playwright; icon set generated | Window opened in `tauri dev` and as a standalone release exe (`tauri build --no-bundle`); all stage marks logged (release warm: `interactive` t=+295 ms; first launch of fresh build: +768 ms); `tsc`, vitest (2), Playwright smoke, `cargo fmt --check`, `cargo clippy -D warnings` green |
| M1 Model + gate | `src/model`, `src/store`: schema, ranks, mutations, flatten with cycle guard, undo, diff, clipboard logic; `scripts/bench.ts` with seeded 100k-node outlines (narrow and 10k-wide) | Unit + property tests pass (incl. two-replica random-op convergence, cycle case). **Gate**: 100k load ≤ 1.5 s, flatten ≤ 300 ms, RSS ≤ 500 MB. Fail → evaluate Loro or per-zoom subdocuments before writing UI |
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
- **CRDT convergence** — seeded random-operation generator applied to two Automerge
  replicas, merge, assert flattened outputs equal; includes cyclic moves and concurrent
  edits in one node.
- **Sync (Vitest)** — in-memory fake blob store implementing list/get/put + 304s;
  scripted multi-device scenarios from M3.
- **Worker** — `vitest` + miniflare/wrangler for auth, prefix scoping, 304, list shape.
- **E2E (Playwright vs Vite)** — UI with an in-memory IPC shim replacing `invoke`:
  typing, Enter/Tab/Shift+Tab, collapse, zoom, undo/redo, paste, search, crash-restore
  by reloading the shim store. Tauri-specific shell tested by a manual smoke checklist
  (window, single-instance, keychain, file paths) — `tauri-driver` on Windows is too
  flaky to gate releases on.
- **Bench** — `scripts/bench.ts` run manually + before releases; CI runs it on a
  smaller 10k set with generous thresholds to catch regressions in complexity.

## Risks and mitigations

| Risk | Mitigation |
|---|---|
| Automerge memory/history too heavy at 100k nodes | M1 gate measures load time and RSS; fallback Loro (Rust + wasm, more compact) or split each outline into subdocuments keyed by top-level branch |
| Controlled textarea + IME caret bugs | Single editor component, diff-based value sync, composition events ignored until end; manual IME matrix in M4 |
| Concurrent moves create cycles / surprising order | Derived tree with deterministic cycle break and `(rank, id)` tie-break; property tests |
| Fractional rank keys grow unbounded under repeated same-gap inserts | Rebalance above 64 chars; tie-break keeps concurrent rebalances deterministic |
| One lost/leaked sync token = full bucket access | Token only in OS keychain, never in files/logs; rotate Worker secret to revoke; single user prefix limits blast radius |
| Sync snapshot pointer races | Content-addressed snapshots; any pointer is a valid starting base; reader verifies sha256 |
| Cold WebView2 init on first-ever launch slower than budget | Measured in M0; budget has a separate cold number; skeleton paints before JS loads |
| Determinism of clipboard/paste across platforms | Plain-text MIME only in v1; custom MIME used when both sides are this app |
