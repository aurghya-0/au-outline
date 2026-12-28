# au-outline MCP server (M9–M10)

`au-outline-mcp` is a local **stdio** Model Context Protocol server for coding agents. It reads all local outlines and, since M10, supports **opt-in writes** through the running app's authenticated loopback bridge or standalone with per-outline locks.

Writes are **off by default**. Enable **Settings → MCP server → Allow MCP writes** (stored as `mcpAllowWrites: true` in `settings.json`) to expose mutations; `--read-only` forces a process read-only regardless. The server opens no public port: the only TCP listener is the desktop app's `127.0.0.1` ephemeral bridge, and the stdio sidecar makes no outbound calls except to that loopback bridge.

## Build and run

```bash
pnpm mcp                 # dev: node --import tsx src/mcp/main.ts
pnpm mcp:build           # dist-mcp/au-outline-mcp(.exe) + src-tauri/binaries/au-outline-mcp-<host-triple>
pnpm mcp:build -- --target=x86_64-unknown-linux-gnu  # cross-target; use x86_64/aarch64-pc-windows-msvc for Windows

au-outline-mcp [serve] [--data-dir <path>] [--read-only]
au-outline-mcp config <codex|claude|antigravity|pi|omp> [--data-dir <path>] [--json]
au-outline-mcp --version | --help
```

`pnpm mcp:build` bundles `src/mcp/main.ts` with esbuild, aliasing `loro-crdt` to `loro-crdt/base64` (WASM inlined), then compiles the CJS bundle with Bun. Bun compile cannot follow Loro's loose WASM/snippet files; the base64 build avoids that and Node SEA was not needed. It accepts `--target=<rust-triple>` (`x86_64-pc-windows-msvc`, `aarch64-pc-windows-msvc`, `x86_64-unknown-linux-gnu`) and maps it to the matching Bun compile target, then copies the binary to `src-tauri/binaries/au-outline-mcp-<target-triple>(.exe)` so `tauri.conf.json` `bundle.externalBin` ships it alongside the app executable/installers. The sidecar is ~140–160 MB (Bun runtime + WASM + server).

### Data directory

| Platform | Default |
|---|---|
| Windows | `%APPDATA%\com.auoutline.app` |
| macOS | `~/Library/Application Support/com.auoutline.app` |
| Linux | `${XDG_DATA_HOME:-~/.local/share}/com.auoutline.app` |

Override with `--data-dir <path>` or `AU_OUTLINE_DATA_DIR`.

Read/write files used:

- `<dataDir>/index.json`
- `<dataDir>/outlines/<id>/snap.loro`, `log.bin` (CRC-framed; torn tail ignored), `history.json`, `outline.lock`
- `<dataDir>/settings.json` — only the `mcpAllowWrites === true` boolean is read; nothing else is exposed
- `<dataDir>/trash/<id>-<ts>-<rand>/` — recoverable `delete_outline` target
- `<dataDir>/mcp-bridge.json` — app bridge port/token/pid/appVersion (mode 0600 where supported)
- `<dataDir>/mcp.log` (`mcp.log.1` after 1 MiB rotation) — metadata-only audit log
- `<dataDir>/mcp-idempotency.json` — recent `apply_edits` idempotency results (max 200)

Never read: sync tokens, keychain entries, encryption keys, `sync.json` contents (existence is stat-checked for the `localOnly` marker). Invalid ids, path traversal and symlinks are rejected. M9 read-only `FsOutlineStorage` remains the default in unit tests/read paths; `main.ts` constructs writable storage but every mutation checks `--read-only` + `mcpAllowWrites`.

## Read tools

All read tools are annotated `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`.

| Tool | Inputs | Result |
|---|---|---|
| `list_outlines` | none | `{ outlines: [{ id, title, updatedAt, nodeCount, localOnly }] }` in index order. `nodeCount` is `null` if unreadable; `localOnly` means no `sync.json` exists. |
| `get_outline` | `outlineId`; optional `rootId`, `limit` (200 default, 1000 max), `cursor`, `maxDepth` (0–200), `maxBytes` (16 KiB–1 MiB, default 256 KiB) | Rows in expanded document order (UI collapse/zoom ignored): `{ id, parentId, depth, rank, text, progress, horizon }`, `version` frontier, `nextCursor`, `hasMore`, `totalRows`, `outline` summary and `warnings`. `progress` is `todo|doing|done|null`; `horizon` is `now|later|null`. `textTruncated` marks rows cut at 16k chars. Cursors bind outline + root + maxDepth. |
| `get_node` | `outlineId`, `nodeId` | `{ outlineId, version, node: { id, parentId, depth, rank, text, progress, horizon, tags, ancestors, children, backlinks }, warnings? }`. |
| `search_outlines` | `query`; optional `limit` (50 default, 200 max), `cursor`, `maxBytes` | Global search semantics: plain text + `tag:`, `has:reminder`, `due:today|tomorrow|week|overdue`. Hits include outline title, breadcrumb, match index/length. Cache refreshes when outline file stats change. |
| `export_outline` | `outlineId`, `format: markdown|opml|json` | `{ outlineId, format, title, bytes, content }` (5 MB cap, same JSON shape as desktop export). |

Read results that support writes include a `version` frontier (peer counter map) used for `expectedVersion`.

## Write tools (opt-in)

Every write returns `{ outlineId, tool, version, changedNodeIds, createdNodeIds, ... }` (or its create/delete shape) and updates `version`. Mutations accept `expectedVersion` (frontier from a prior read); a stale frontier returns `{ error: { code: "version_conflict", message, currentVersion } }` before writing. All failures are structured MCP `isError` results with `{ error: { code, message, ...details } }`.

| Tool | Arguments | Behaviour |
|---|---|---|
| `create_outline` | `title`, `markdown?` | Create a new outline (Markdown parsed to a tree), add to index; does not switch the app's open outline. |
| `rename_outline` / `set_outline_title` | `outlineId`, `title`, `expectedVersion?` | Rename + update index title. |
| `delete_outline` | `outlineId`, `expectedVersion?` | Move outline directory to local `trash/`, remove from index, add to `hiddenRemoteIds`. The hidden id queues remote deletion on the next app sync; MCP itself makes no network calls. Returns `trashedTo`. |
| `append_markdown` | `outlineId`, `markdown`, `parentId?`, `afterId?`, `expectedVersion?` | Markdown heading/list tree appended under root/parent after `afterId` (5000-node cap). |
| `paste_outline` | `outlineId`, `text`, `parentId?`, `afterId?`, `expectedVersion?` | Alias accepting `text` as Markdown/plain list. |
| `add_node` | `outlineId`, `text`, `parentId?`, `afterId?`, `expectedVersion?` | Insert one node. |
| `set_node_text` | `outlineId`, `nodeId`, `text`, `expectedVersion?` | Minimal Loro splice. Max 64 KiB text/row. |
| `move_node` | `outlineId`, `nodeId`, `targetId`, `position: before|after|inside`, `expectedVersion?` | Cycle rejection (`invalid_move`). |
| `indent_node` / `outdent_node` | `outlineId`, `nodeId`, `expectedVersion?` | Single-node structural move. |
| `delete_node` | `outlineId`, `nodeId`, `expectedVersion?` | Tombstones node + descendants (undoable; recoverable via history checkpoint). |
| `apply_edits` | `outlineId`, `edits`, `dryRun?`, `expectedVersion?`, `idempotencyKey?` | Ordered batch in one undo step. Edit ops: `add_node`, `set_node_text`, `move_node`, `indent_node`, `outdent_node`, `delete_node`, `append_markdown`, `rename_outline`. Max 200 edits / 1 MiB batch text. `dryRun: true` returns predicted `changedNodeIds`/`createdNodeIds`/`nodeCount` and writes nothing (no lock, checkpoint, audit or idempotency file). `idempotencyKey` caches the result in `mcp-idempotency.json`; a retry returns the cached result with `idempotent: true`. |
| `list_history` | `outlineId` | List local history checkpoints (`id`, `timestamp`, `label`, `frontiers`). Read-only; works even when writes are disabled. |
| `restore_checkpoint` | `outlineId`, `checkpointId`, `expectedVersion?` | Restore a checkpoint as a new undoable version, returns changed ids. |

Annotations: read tools are read-only; `delete_outline`, `delete_node`, `apply_edits`, `restore_checkpoint` have `destructiveHint: true`; all write tools have `readOnlyHint: false`, `openWorldHint: false`.

### Concurrency and routing

- **Per-outline lock** (`outlines/<id>/outline.lock`): `{ version: 1, outlineId, owner: "app"|"sidecar", pid, token, acquiredAt, heartbeatAt, expiresAt }`. The desktop acquires it when opening an outline (`outline_lock_acquire`, heartbeat every 5 s, release on close/release) and the sidecar acquires it for standalone writes. Stale locks are recovered only when the recorded PID is dead or the 30 s lease expired. Live lock contention returns `outline_in_use` with owner/pid.
- **Running app bridge**: Rust binds `127.0.0.1:0`, writes `<dataDir>/mcp-bridge.json` (`port`, random 64-hex token, `pid`, `startedAt`, `appVersion`), and handles `POST /op` after token auth. Requests are emitted to the frontend (`mcp_bridge_request`), applied to the live `OutlineStore` with the shared `src/mcp/operations.ts`, flushed through `OutlineSession`, and returned via `mcp_bridge_respond`. UI updates, undo and sync behave like local edits. Bridge only forwards outline operations; it has no settings/keychain/filesystem commands. Settings shows the bridge status/path and can stop/start it.
- **Routing**: `create_outline`/`delete_outline` use the bridge when it is running (keeps app index/sidebar coherent). Other mutations on the currently open (app-locked) outline go through the bridge. Mutations on unlocked outlines run standalone in the sidecar. If the app holds the lock but the bridge is unreachable, the sidecar returns `outline_in_use` and never falls back to a blind file write. A version mismatch between `mcp-bridge.json.appVersion` and the sidecar version fails with `version_mismatch` and an update instruction.
- **Standalone**: lock outline → read fresh store from disk → validate `expectedVersion`/edits in memory → capture pre-write checkpoint on first write per process/outline (`history.json`, capped at 50) → write snapshot atomically through the same framing/compaction layout (`snap.loro` + empty `log.bin`) → update index → release lock. Rejected mutations leave outline/index files untouched. A crash leaves a lock that the next process recovers by PID-dead/lease expiry.
- **Resource notifications**: the sidecar advertises `resources.subscribe`, tracks subscribed URIs, and emits `notifications/resources/updated` for matching `outline://id*` URIs after a successful non-dry-run mutation.

### Safety and audit

- Writes require `mcpAllowWrites === true` (default off) and are force-disabled by `--read-only`.
- Limits: 100k live nodes per outline, 64 KiB/row text, 1 MiB batch text/200 edits, 5000 nodes per Markdown append, 5 MiB export/resource cap, structured errors for limits/conflicts/locks.
- Automatic checkpoint before the first write per sidecar session/outline; `restore_checkpoint` uses Loro `revertToFrontiers`.
- `delete_outline` moves the outline directory to `trash/<id>-<timestamp>-<pid>` and queues remote deletion (`hiddenRemoteIds`) for the next app sync; MCP itself makes no network calls.
- `mcp.log` is JSONL metadata only: timestamp, client `{name, version}`, tool, outline id, changed node ids (max 200), frontier, durationMs, outcome. It never contains note text, arguments, tokens or settings values. Rotates at 1 MiB to `mcp.log.1`.
- No sync/keychain/settings commands and no direct remote sync access; sync remains the desktop engine. Local outlines are not encrypted at rest (E2E protects remote sync blobs only), so there is no local `outline_locked` state in this implementation.

## Resources

- `outline://{outlineId}` — Markdown snapshot (`# Title` then `-` tree), listed in `resources/list` with metadata.
- `outline://{outlineId}/node/{nodeId}` — Markdown snapshot of one node and descendants; advertised as a resource template.
- Reads are current-disk snapshots; stores reload when `snap.loro`/`log.bin` stats change. Writes through the bridge flush before returning. App UI edits are autosaved with the normal ~500 ms debounce, so a read immediately after an in-app edit/undo may briefly see the previous disk state.

## Client compatibility

`au-outline-mcp config <client>` prints the config path, launch command, setup command and exact snippet for the detected runtime. Settings → **MCP server** shows the resolved sidecar path (next to the app executable when installed), the same generated snippets and a copy button.

| Client | Config file | Setup command (example) | Verified in this environment |
|---|---|---|---|
| OpenAI Codex | `~/.codex/config.toml` — `[mcp_servers.au-outline]` with `command`/`args` | `codex mcp add au-outline -- <au-outline-mcp> --data-dir <dir>` | Config/docs checked; `codex` not installed |
| Claude Code 2.1.332 | `~/.claude.json` (user) or `.mcp.json` — `mcpServers.au-outline { command, args }` | `claude mcp add --scope user au-outline -- <au-outline-mcp> --data-dir <dir>` | **Smoke passed** in temp `CLAUDE_CONFIG_DIR`: `claude mcp list` → `✔ Connected` (M9 read tools; same stdio config covers M10) |
| Antigravity | `~/.gemini/config/mcp_config.json` or `<workspace>/.agents/mcp_config.json` | `agy mcp add au-outline -- <au-outline-mcp> --data-dir <dir>` | Config/docs checked; not installed |
| Pi 1.11.0 | `~/.pi/agent/mcp.json` or `.pi/mcp.json` | `pi mcp add au-outline -- <au-outline-mcp> --data-dir <dir>` | **Smoke passed** in temp profile: `pi mcp list` → `connected, 5 tools`, `offers resources` |
| Oh My Pi (omp) 19.8.15 | `~/.omp/agent/mcp.json`, `.omp/mcp.json`, or profile path — `type: "stdio"` | `/mcp add au-outline -- <au-outline-mcp> --data-dir <dir>` inside session | Config/docs checked; non-interactive `render-system` did not load MCP entries, no full session smoke |

MCP Inspector 2.21.0 CLI was verified against the built Windows executable for `tools/list`, `tools/call get_outline`, `resources/list` and `resources/read` (M9) and the same binary includes M10 write tools/subscriptions.

## Performance and verification

**Reads (100k nodes, Windows 11 arm64, built exe)** — `pnpm mcp:bench`:

| Metric | ms |
|---|---|
| `initialize` | 240.9 |
| `list_outlines` (first call, loads 100k) | 587.6 |
| First `get_outline` page after load (200 rows) | 301.4 |
| Second `get_outline` page | 7.9 |
| `search_outlines` warm-up | 1242.7 |
| `search_outlines` warm | 14.5 |

Read gates: first/second page ≤ 500 ms, warm search ≤ 100 ms — all pass.

**Writes** (standalone, small fixture, 20 `set_node_text` calls; and 5 `create_outline`):

| Metric | ms |
|---|---|
| `set_node_text` average / min / max | 29.3 / 16.3 / 182.7 (first write includes checkpoint) |
| `create_outline` average | 10.9 |
| Native live bridge first `add_node` (audit log duration, includes checkpoint + flush) | 37.5 |

Native release smoke (built Windows exe + packaged `au-outline-mcp.exe`): launched app; verified `mcp-bridge.json` + app-held lock; sidecar changed the open outline through the bridge, UI showed the row, UI undo removed it and disk caught up after autosave; killed app; sidecar recovered the dead app lock and wrote standalone; relaunched app and saw the updated row. App data was backed up/restored around the smoke.

Test suites: 57 MCP unit tests total (storage/service/server/config/stdio + operations + writer), including lock contention/stale recovery, app-lock-no-bridge refusal, authenticated bridge routing, version mismatch, dry-run no-write, idempotency, checkpoints/restore, trash, audit redaction, resource update notifications. See `docs/plan.md` for full-suite counts.

## Limits / follow-ups

- Local outline files are plain (E2E encryption only protects remote sync blobs); no local `outline_locked` state exists.
- `delete_outline` has no MCP restore tool; recover from `trash/` or a pre-delete checkpoint manually. Remote deletion is queued for the next app sync; MCP itself makes no network calls.
- Bridge covers the currently open outline for node edits; non-open outlines use standalone writes with their own lock. Reads can lag in-app edits by the autosave debounce noted above.
- Sidecar exe is large (~140–160 MB). The GitHub release workflow cross-builds Windows x64/ARM64 and Linux x64 sidecars; only Windows arm64 runtime and installers were verified locally. macOS builds, signing/notarization and live-session smokes for Codex/Antigravity/omp remain unverified.
- Windows installers stop `au-outline-mcp.exe` before install/upgrade/uninstall via NSIS hooks and a WiX custom action so an MCP client holding the stdio sidecar open cannot block file replacement or removal. Older installed builds without this hook need one update through the new installer before uninstall/update cleanup applies.
- No remote/hosted MCP, OAuth, multi-user permissions, arbitrary filesystem/terminal tools, or agent-triggered sync/deploy control.
