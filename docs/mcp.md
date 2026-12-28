# au-outline MCP server (M9)

`au-outline-mcp` is a local **stdio** Model Context Protocol server that gives coding agents read-only access to every local au-outline. It works whether the desktop app is open or closed, reads the same app-data files as the app, and opens no network port.

M9 is read-only. Writes, the live app bridge, locks, audit logs and installer packaging are M10 (see `docs/plan.md`).

## Build and run

From the repository:

```bash
pnpm mcp                 # dev: node --import tsx src/mcp/main.ts
pnpm mcp:build           # self-contained executable at dist-mcp/au-outline-mcp(.exe)
pnpm mcp:build -- --target=bun-linux-x64   # cross-target (Bun target name)
```

`pnpm mcp:build` bundles the entry with `esbuild` and maps `loro-crdt` to `loro-crdt/base64` (WASM inlined as base64), then compiles the single CJS bundle with Bun. Node SEA was not needed: Bun compile cannot follow Loro's loose WASM/snippet assets, but it embeds the base64 build cleanly. The Windows arm64 executable is ~147 MB (Bun runtime + WASM + server).

```
au-outline-mcp [serve] [--data-dir <path>]
au-outline-mcp config <codex|claude|antigravity|pi|omp> [--data-dir <path>] [--json]
au-outline-mcp --version | --help
```

### Data directory

| Platform | Default |
|---|---|
| Windows | `%APPDATA%\com.auoutline.app` |
| macOS | `~/Library/Application Support/com.auoutline.app` |
| Linux | `${XDG_DATA_HOME:-~/.local/share}/com.auoutline.app` |

Override with `--data-dir <path>` or `AU_OUTLINE_DATA_DIR`. The sidecar only reads:

- `<dataDir>/index.json`
- `<dataDir>/outlines/<id>/snap.loro`
- `<dataDir>/outlines/<id>/log.bin` (CRC-framed Loro updates, torn tail ignored)
- `<dataDir>/outlines/<id>/sync.json` existence only, for the `localOnly` marker (never read for content)

It never reads `settings.json`, keychain entries, `history.json`, or files outside `outlines/`. Invalid outline ids, path traversal and symlinked files/directories are rejected. M9 has no write code path (`append`/`compact`/`remove`/`writeIndex` throw `read_only`).

## Tools

All tools are annotated `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`. Every result includes JSON in `content[0].text` and the same object in `structuredContent`. Failures set `isError: true` and return `{ "error": { "code", "message" } }`.

| Tool | Inputs | Result |
|---|---|---|
| `list_outlines` | none | `{ outlines: [{ id, title, updatedAt, nodeCount, localOnly }] }` in index order. `nodeCount` is `null` if the outline cannot be opened; `localOnly` means no `sync.json` exists. |
| `get_outline` | `outlineId`; optional `rootId`, `limit` (default 200, max 1000), `cursor`, `maxDepth` (0–200), `maxBytes` (16 KiB–1 MiB, default 256 KiB) | Rows in document order (all expanded; desktop collapse/zoom ignored): `{ id, parentId, depth, rank, text, status }`. Includes `nextCursor`, `hasMore`, `totalRows`, `outline` summary and `warnings`. `textTruncated` marks rows cut at 16k chars. Cursors are bound to outline + root + maxDepth. |
| `get_node` | `outlineId`, `nodeId` | `{ outlineId, node: { id, parentId, depth, rank, text, status, tags, ancestors, children, backlinks }, warnings? }`. Tags come from inline `#tag` syntax; backlinks scan same-outline `((id))` references. |
| `search_outlines` | `query`; optional `limit` (default 50, max 200), `cursor`, `maxBytes` | Reuses global search: plain text plus `tag:`, `status:todo|doing|done|none`, `has:reminder`, `due:today|tomorrow|week|overdue`. Hits contain outline id/title, node id, depth, text, breadcrumb, match index/length. Cached per process; cache entries invalidate when outline file stats change. |
| `export_outline` | `outlineId`, `format: markdown|opml|json` | `{ outlineId, format, title, bytes, content }`. JSON matches the desktop export shape `{ kind: "au-outline/export", version: 1, title, nodes }`. Cap 5 MB; larger exports return `outline_too_large`. |

Limits and error codes:

- Outline id: 1–64 ASCII letters, digits, `-`, `_`; otherwise `invalid_outline_id`.
- `outline_not_found`, `node_not_found`, `invalid_cursor`, `outline_too_large` (default cap 100,000 live nodes), `unsupported_format`, `invalid_argument`, `cancelled`, `storage_error`, `read_only`.
- `get_outline` enforces the response byte cap with `nextCursor`; long row text is truncated with `textTruncated` and a `warnings` entry.

## Resources

- `outline://{outlineId}` — Markdown snapshot of the whole outline (`# Title` then `-` tree). Listed in `resources/list` with title/description/MIME type.
- `outline://{outlineId}/node/{nodeId}` — Markdown snapshot of one node and its descendants. Readable directly; not enumerated in `resources/list` (advertised as a resource template).
- Resources read current disk state (cached stores reload when `snap.loro`/`log.bin` stats change). Over 5 MB, text is truncated with an HTML comment warning. No subscriptions/notifications in M9.

## Client compatibility

`au-outline-mcp config <client>` prints the config path, launch command, setup command and exact snippet for the detected runtime. In Settings → **MCP server (read-only)** the app shows the same generated snippets for all five clients with a copy button (using `au-outline-mcp` as the command; substitute the binary path, or run the generator from the binary for its absolute path).

| Client | Config file | Setup command (example) | Verified in this environment |
|---|---|---|---|
| OpenAI Codex | `~/.codex/config.toml` — `[mcp_servers.au-outline]` table with `command` and `args` | `codex mcp add au-outline -- <au-outline-mcp> --data-dir <dir>` | Config/docs checked; `codex` not installed here |
| Claude Code 2.1.332 | `~/.claude.json` (user) or `.mcp.json` (project) — `mcpServers.au-outline { command, args }` | `claude mcp add --scope user au-outline -- <au-outline-mcp> --data-dir <dir>` | **Smoke passed**: temp `CLAUDE_CONFIG_DIR`, `claude mcp add`, `claude mcp list` → `✔ Connected` |
| Antigravity | `~/.gemini/config/mcp_config.json` or `<workspace>/.agents/mcp_config.json` — `mcpServers.au-outline { command, args }` | `agy mcp add au-outline -- <au-outline-mcp> --data-dir <dir>` | Config/docs checked; Antigravity not installed here |
| Pi 1.11.0 | `~/.pi/agent/mcp.json` or `.pi/mcp.json` — `mcpServers.au-outline { command, args }` (+ optional `$schema`) | `pi mcp add au-outline -- <au-outline-mcp> --data-dir <dir>` | **Smoke passed**: temp profile `pi mcp add`, `pi mcp list` → `connected, 5 tools`, `offers resources` |
| Oh My Pi (omp) 19.8.15 | `~/.omp/agent/mcp.json`, `.omp/mcp.json`, or `~/.omp/profiles/<name>/agent/mcp.json` — `mcpServers.au-outline { type: "stdio", command, args }` | `/mcp add au-outline -- <au-outline-mcp> --data-dir <dir>` inside a session, or edit JSON and `/mcp reload` | Config/docs checked; non-interactive `omp render-system` did not surface MCP entries, so an agent-session smoke was not recorded |

MCP Inspector 2.21.0 CLI smoke passed against the built Windows executable:

```bash
mcp-inspector --cli ./dist-mcp/au-outline-mcp.exe --data-dir <app-data> --method tools/list
mcp-inspector --cli ./dist-mcp/au-outline-mcp.exe --data-dir <app-data> \
  --method tools/call --tool-name get_outline --tool-arg outlineId=fix-1
mcp-inspector --cli ./dist-mcp/au-outline-mcp.exe --data-dir <app-data> \
  --method resources/list
mcp-inspector --cli ./dist-mcp/au-outline-mcp.exe --data-dir <app-data> \
  --method resources/read --uri outline://fix-1
```

Run `au-outline-mcp config <client>` on each OS/version when client formats change; the generator is the source of truth.

## Performance (100k nodes, Windows 11 arm64, built Bun exe)

Measured with `node --import tsx scripts/mcp-bench.ts`:

| Metric | ms |
|---|---|
| `initialize` (process start + handshake) | 237.2 |
| `list_outlines` (first call, loads 100k store) | 603.5 |
| First `get_outline` page after store load (200 rows) | 266.0 |
| Second `get_outline` page | 16.1 |
| `search_outlines` warm-up | 1231.8 |
| `search_outlines` warm | 9.7 |

Gates: first page ≤ 500 ms, second page ≤ 500 ms, warm search ≤ 100 ms — all pass. Warm-up includes flattening the 100k-node tree and warming the search text cache; `get_outline` flattens once per loaded store and caches the view; search caches stay per sidecar process and refresh after disk changes.

## Tests and fixtures

- `src/mcp/fsStorage.test.ts` — CRC framing, torn tails, shared fixture parity with Rust `files.rs`, id validation, symlink/path-escape rejection, read-only methods, env data dir.
- `src/mcp/service.test.ts` — list/get pagination, cursors, subtree/depth, byte caps, node errors, search filters and cache invalidation, exports/caps, resources, read-only mtime/bytes check.
- `src/mcp/server.test.ts` — in-memory MCP client: initialize capabilities, tool list/annotations, all tools, structured errors, resources/templates, real stdio CLI, config generation for all five clients, CLI help/version/error.
- `tests/fixtures/mcp-storage/log.bin` — shared frame fixture parsed by both TypeScript and Rust (`files.rs::parses_shared_mcp_fixture_log`); `outlines/fix-1/` has a real Loro snapshot + appended log update used by storage/server/Inspector smokes.
- `src-tauri/src/files.rs` — Rust test on the shared log fixture.
- `scripts/mcp-bench.ts` — 100k measurements/gates above.

## Limits (deferred to M10 or out of scope)

- Read-only: no mutation tools, no lock/bridge, no audit log, no resource update notifications.
- Full-node count cap 100k default; outlines larger than that return `outline_too_large` for tools/resources (list still reports `nodeCount`).
- `list_outlines` opens each outline to count nodes; first call on very large libraries can take seconds.
- Search is substring/filter match across all live rows, same as desktop global search; no ranking/BM25.
- Remote/hosted MCP, OAuth, multi-user permissions, arbitrary filesystem/terminal tools are out of scope.
