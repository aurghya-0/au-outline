# Online MCP server

au-outline's MCP server is **online** instead of a desktop stdio sidecar. The self-hosted Go sync server exposes an MCP Streamable HTTP endpoint at `<sync-url>/api/mcp`; the running app (desktop, Android, or the web app) connects outbound to the sync server over an authenticated WebSocket and executes MCP tool/resource requests against its local outlines. Outline content, E2E keys and credentials to other services never leave the app through MCP; the server only relays JSON-RPC between MCP clients and the authenticated app connection for the same account.

```
MCP client --(Bearer aum_…, Streamable HTTP)--> sync server /api/mcp
                                                    ^ authenticated WebSocket (/api/mcp/host)
                                                    |
                                            au-outline app (desktop / Android / web)
                                            local Loro outlines + settings
```

The online MCP endpoint works while at least one signed-in au-outline app is connected for the account. If no app is online, `initialize` returns `503` and the client can retry after the app reconnects. The former desktop stdio sidecar, loopback bridge and installer hooks are removed from Tauri configuration, installers and release workflows.

## Setup

1. Sign in to sync in the app (Settings → Sync on desktop/Android, or the web app).
2. Open **Settings → MCP server**. The panel shows the online/offline connection status and endpoint URL (`<sync-url>/api/mcp`).
3. Create an MCP token (shown once) or use a session/device token. Tokens are stored hashed in Postgres under `mcp_tokens`, listed with names/last-used time, and revocable from the same panel; password changes revoke all active MCP tokens.
4. Pick an agent client and copy the generated HTTP-transport config snippet. Writes are off by default; enable **Allow MCP writes** only when you want mutating tools.

The app host reconnects automatically with exponential backoff (1 s → 30 s, 20 s ping) whenever sync URL + auth are configured. Multiple apps can be connected for the same account; new MCP sessions pin to the most recently connected app and fail cleanly if that app disconnects.

## Server API

| Endpoint | Auth | Behavior |
|---|---|---|
| `GET /api/mcp/tokens` | session or device token | List the account's MCP tokens (`id`, `name`, `createdAt`, `lastUsedAt`, `revokedAt`). |
| `POST /api/mcp/tokens` | session or device token | Create a token (`name` optional); returns the token metadata and one-time `value` (`aum_…`). |
| `DELETE /api/mcp/tokens/:id` | session or device token | Revoke a token. |
| `POST /api/mcp/host-ticket` | session or device token | Issue a single-use 30 s ticket for the app WebSocket. |
| `GET /api/mcp/host?ticket=…` | host ticket | Upgrade the app connection (`hello`, `rpc`, `rpc_result`, `close_session`, `ping`/`pong` JSON frames). |
| `POST /api/mcp` | `Authorization: Bearer aum_…` (also accepts device/session auth) | MCP Streamable HTTP JSON-RPC message. `initialize` creates a session and returns `Mcp-Session-Id`; subsequent requests include that header. Notifications return `202`; responses are `application/json`. |
| `DELETE /api/mcp` | MCP auth + `Mcp-Session-Id` | Close the MCP session (notifies the app host). |
| `GET /api/mcp` | — | `405` — server-initiated SSE streams are not enabled; clients use POST request/response. |

### OAuth (Gemini CLI and similar)

`/api/mcp` also accepts OAuth 2.1 access tokens (authorization code + PKCE S256). Unauthenticated requests get `401` with `WWW-Authenticate: Bearer resource_metadata="<origin>/.well-known/oauth-protected-resource/api/mcp"`, so MCP clients discover everything automatically. The issuer is `AU_OUTLINE_PUBLIC_URL` (or the request origin).

| Endpoint | Behavior |
|---|---|
| `GET /.well-known/oauth-protected-resource[/api/mcp]` | RFC 9728 metadata (`resource`, `authorization_servers`). |
| `GET /.well-known/oauth-authorization-server` | RFC 8414 metadata (also served at `/.well-known/openid-configuration`). |
| `GET/POST /api/oauth/authorize` | Server-rendered consent page. Uses the web session cookie when present (CSRF-protected), otherwise asks for username/password (login rate limits apply). Requires `code_challenge_method=S256`; the redirect URI must match a registered one (loopback `http://localhost` / `127.0.0.1` ports may vary). |
| `POST /api/oauth/token` | `authorization_code` and `refresh_token` grants; client auth via `client_secret_basic`/`client_secret_post` (or none for public dynamically registered clients). Codes are single-use (10 min); access tokens are `aum_…` tokens valid for 1 h; refresh tokens rotate (30 d) and replaying a used one revokes the grant. |
| `POST /api/oauth/register` | RFC 7591 dynamic client registration (rate-limited; `https`, loopback `http` or custom-scheme redirect URIs). |
| `GET/POST /api/mcp/oauth-clients`, `DELETE /api/mcp/oauth-clients/:id` | Per-account OAuth clients (session or device auth). Creation returns a one-time `secret` (`aos_…`, stored hashed); such clients can only be authorized by their owner. Revoking a client revokes its tokens. |

Hosted clients such as the Gemini web app: create the OAuth client with the exact redirect URL the app shows (for example `https://oauth-redirect.googleusercontent.com/r/…`) in **Redirect URIs**, then enter the client id and secret in the app. Without it the client only allows localhost redirects and authorization fails with "redirect URI is not registered".

Gemini CLI: create an OAuth client in **Settings → MCP server → OAuth clients**, then use the generated `settings.json` entry (`httpUrl` + `oauth.clientId/clientSecret`), and run `/mcp auth au-outline`. Password changes and client revocation invalidate OAuth tokens.

Protocol notes:

- Supports the MCP `initialize` handshake, `tools/list`, `tools/call`, `resources/list`, `resources/templates/list`, `resources/read`, `ping`, notifications and session close via the official TypeScript MCP SDK running in the app host. JSON-RPC batches are rejected with `400`.
- Sessions are in-memory and scoped by user id; another account's token cannot read or invalidate an existing session. Host disconnects clear that host's sessions; unknown session ids return `404` (clients re-initialize).
- Server-side request bodies are capped at 16 MiB and host WebSocket frames at 32 MiB; calls time out after 45 s if the app does not answer. Global per-IP rate limiting applies to all `/api/*` routes.
- MCP tokens are only accepted on `/api/mcp`; they are rejected on normal sync/account/device endpoints. Session/device auth on `/api/mcp` allows local tooling to reuse existing credentials.

## Tools and resources

The app host reuses the same read service and mutation operations as the outline editor. All read tools are annotated `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`.

| Tool | Inputs | Result |
|---|---|---|
| `list_outlines` | none | `{ outlines: [{ id, title, updatedAt, nodeCount, localOnly }] }` in index order. `nodeCount` is `null` if unreadable; `localOnly` reflects whether sync is configured on the app. |
| `get_outline` | `outlineId`; optional `rootId`, `limit` (200 default, 1000 max), `cursor`, `maxDepth` (0–200), `maxBytes` (16 KiB–1 MiB, default 256 KiB) | Rows in expanded document order: `{ id, parentId, depth, rank, text, progress, horizon }`, `version` frontier, `nextCursor`, `hasMore`, `totalRows`, outline summary and warnings. `progress` is `todo|doing|done|null`; `horizon` is `now|later|null`. Cursors bind outline + root + maxDepth. |
| `get_node` | `outlineId`, `nodeId` | `{ outlineId, version, node: { id, parentId, depth, rank, text, progress, horizon, tags, ancestors, children, backlinks }, warnings? }`. |
| `search_outlines` | `query`; optional `limit` (50 default, 200 max), `cursor`, `maxBytes` | Outline search semantics: plain text + `tag:`, `has:reminder`, `due:today|tomorrow|week|overdue`. Hits include outline title, breadcrumb, match index/length. |
| `export_outline` | `outlineId`, `format: markdown|opml|json` | `{ outlineId, format, title, bytes, content }` (5 MB cap). |

Resources: `outline://{outlineId}` (Markdown snapshot `# Title` + `-` tree) and `outline://{outlineId}/node/{nodeId}` (Markdown subtree); advertised via `resources/list` and resource templates. Resource update notifications are not pushed over HTTP (GET SSE is disabled); clients re-read resources when needed.

## Write tools (opt-in)

Writes require **Settings → MCP server → Allow MCP writes** (`mcpAllowWrites: true` in app settings); otherwise mutation tools return `{ error: { code: "writes_disabled", ... } }`. Read tools and `list_history` remain available.

| Tool | Arguments | Behaviour |
|---|---|---|
| `create_outline` | `title`, `markdown?` | Create a new outline (Markdown parsed to a tree), add to index; does not switch the app's open outline. |
| `rename_outline` / `set_outline_title` | `outlineId`, `title`, `expectedVersion?` | Rename + update index title. |
| `delete_outline` | `outlineId`, `expectedVersion?` | Move outline to local trash, remove from index, add to `hiddenRemoteIds`; remote deletion is queued for the app's next sync. |
| `append_markdown` | `outlineId`, `markdown`, `parentId?`, `afterId?`, `expectedVersion?` | Markdown heading/list tree appended under root/parent after `afterId` (5000-node cap). |
| `paste_outline` | `outlineId`, `text`, `parentId?`, `afterId?`, `expectedVersion?` | Alias accepting `text` as Markdown/plain list. |
| `add_node` | `outlineId`, `text`, `parentId?`, `afterId?`, `expectedVersion?` | Insert one node. |
| `set_node_text` | `outlineId`, `nodeId`, `text`, `expectedVersion?` | Minimal Loro splice. Max 64 KiB text/row. |
| `move_node` | `outlineId`, `nodeId`, `targetId`, `position: before|after|inside`, `expectedVersion?` | Cycle rejection (`invalid_move`). |
| `indent_node` / `outdent_node` | `outlineId`, `nodeId`, `expectedVersion?` | Single-node structural move. |
| `delete_node` | `outlineId`, `nodeId`, `expectedVersion?` | Tombstones node + descendants (undoable; recoverable via history checkpoint). |
| `apply_edits` | `outlineId`, `edits`, `dryRun?`, `expectedVersion?`, `idempotencyKey?` | Ordered batch in one undo step. Max 200 edits / 1 MiB batch text. `dryRun: true` predicts changed ids without writing. `idempotencyKey` caches recent successful results in memory (bounded) and retries return `idempotent: true`. |
| `list_history` | `outlineId` | List app-local history checkpoints (`id`, `timestamp`, `label`, `frontiers`). Read-only; works when writes are disabled. |
| `restore_checkpoint` | `outlineId`, `checkpointId`, `expectedVersion?` | Restore a checkpoint as a new undoable version, returns changed ids. |

Every write returns `{ outlineId, tool, version, changedNodeIds, createdNodeIds, ... }` (or its create/delete shape) and updates `version`. Mutations accept `expectedVersion` (frontier from a prior read); a stale frontier returns `{ error: { code: "version_conflict", message, currentVersion } }` before writing. All failures are structured MCP `isError` results with `{ error: { code, message, ...details } }`.

### Routing and concurrency

- **Open outline:** mutations route through the running app's live `OutlineStore`/`OutlineSession`, flush and update the index, trigger sync push and invalidate caches; UI updates/undo/sync behave like local edits.
- **Other outlines:** the app opens the stored outline from its storage, validates `expectedVersion`, captures a pre-write history checkpoint (first write per app session/outline), compacts the snapshot, updates the index and triggers background sync. `BackgroundSync.runExclusive` pauses background sync of that outline while the mutation runs.
- **Reads:** each request flushes the open outline session, bumps the storage generation and loads snapshots through the same read service (which supports Tauri IPC and browser IndexedDB storage); a read immediately after an in-app edit sees the flushed data.
- **Single writer:** the app is the only writer; there are no local lock files or sidecar bridge. Concurrent app edits merge through Loro CRDT as normal.
- **Limits:** 100k live nodes per outline, 64 KiB/row text, 1 MiB batch text/200 edits, 5000 nodes per Markdown append, 5 MiB export/resource cap, structured errors for limits/conflicts. Local outline files are plaintext at rest (E2E encryption only protects remote sync blobs); there is no `outline_locked` state.

`delete_outline` moves the outline to app trash and queues remote deletion on the next app sync; `delete_node` is undoable/recoverable via history. Checkpoints are capped at 50 by the existing history logic.

## Client compatibility

Settings → **MCP server** generates the endpoint, setup command and config snippet for the selected client. The JSON snippet uses the MCP SDK's Streamable HTTP transport:

```json
{
  "mcpServers": {
    "au-outline": {
      "type": "http",
      "url": "https://sync.example.com/api/mcp",
      "headers": { "Authorization": "Bearer aum_…" }
    }
  }
}
```

| Client | Config file | Setup command (example) |
|---|---|---|
| OpenAI Codex | `~/.codex/config.toml` — `[mcp_servers.au-outline]` with `url` + `http_headers` | `codex mcp add au-outline --url <url> --header "Authorization: Bearer aum_…"` |
| Claude Code | `~/.claude.json` or `.mcp.json` — `mcpServers.au-outline` | `claude mcp add --transport http --scope user au-outline <url> --header "Authorization: Bearer aum_…"` |
| Gemini CLI | `~/.gemini/settings.json` — `mcpServers.au-outline` with `httpUrl` + `oauth` (`clientId`, `clientSecret`, `scopes: ["mcp"]`) | `gemini mcp add --transport http au-outline <url>`, then `/mcp auth au-outline` |
| Google Antigravity | `~/.gemini/config/mcp_config.json` or `.agents/mcp_config.json` | `agy mcp add --transport http au-outline <url>` (add the header in raw config) |
| Pi | `~/.pi/agent/mcp.json` or `.pi/mcp.json` | `pi mcp add --transport http au-outline <url>` (add the header in config) |
| Oh My Pi (omp) | `~/.omp/agent/mcp.json`, `.omp/mcp.json` | `/mcp add --transport http au-outline <url> --header "Authorization: Bearer aum_…"` |

The server gateway and app-host protocol are covered by Go Postgres integration tests (token lifecycle, host tickets, relay, auth/session isolation, disconnect) and Vitest (`src/mcp/onlineHost.test.ts`: SDK session, tools/resources, host relay/disconnect, client snippets), plus a real Go-server + Node host relay smoke (`initialize` → `tools/list` → `tools/call list_outlines` → `add_node` → `resources/read` → session delete → `503` after disconnect). Per-client runtime smokes and SSE server-initiated notifications remain unverified.

## Limits / follow-ups

- The online MCP server requires an app (desktop, Android or web) signed in to sync and running; it does not operate on E2E ciphertext server-side while all apps are closed.
- GET SSE streams, resource-update push notifications and fine-grained per-outline scopes are not implemented; OAuth uses a single `mcp` scope, tokens are account-scoped and mutations are globally opt-in via the app setting. OAuth endpoints don't send CORS headers (browser-based clients are unsupported); the OAuth flow's Go Postgres integration tests (`oauth_test.go`) and the Settings UI have not been run in every environment.
- Client configs for Codex/Antigravity/Pi/omp use HTTP transport + headers; exact CLI flags vary by client version — the JSON/TOML snippet is authoritative.
- `idempotencyKey` caching is in-memory in the app host (not persisted across app restarts).
- No arbitrary filesystem/terminal tools or agent-triggered sync/deploy control.
