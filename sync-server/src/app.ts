import {
  authenticateDeviceToken,
  authenticateSessionToken,
  authCookie,
  clearAuthCookie,
  createDevice,
  createSession,
  deleteSession,
  findUserByUsername,
  listDevices,
  parseCookie,
  revokeDevice,
  verifyPassword,
  type AuthContext,
  type UserRow,
} from "./auth";
import { BlobStore, sha256Hex } from "./blobs";
import { resolveConfig, type ServerConfig } from "./config";
import type { Db, DbClient } from "./db";
import { z } from "zod";

const OUTLINE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const DEVICE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const INT_RE = /^\d+$/;
const MAX_JSON_BYTES = 64 * 1024;
const MAX_LOGIN_FAILURES = 10;
const LOGIN_WINDOW_MS = 5 * 60 * 1000;

export class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface AppDeps {
  db: Db;
  blobs: BlobStore;
  config?: Partial<ServerConfig>;
}

export interface SyncApp {
  config: ServerConfig;
  fetch(request: Request): Promise<Response>;
}

interface OutlineRow extends Record<string, unknown> {
  id: string;
  cursor: string | number;
  updated_at: string | number;
  deleted_at: string | number | null;
}

interface UpdateRow extends Record<string, unknown> {
  cursor: string | number;
  sha256: string;
  size: string | number;
}

interface SnapshotRow extends Record<string, unknown> {
  cursor: string | number;
  sha256: string;
  size: string | number;
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

function empty(status: number, headers: Record<string, string> = {}): Response {
  return new Response(null, { status, headers });
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new HttpError(400, "invalid path encoding");
  }
}

function parseCursor(raw: string | null, name: string, fallback = 0): number {
  if (raw === null || raw === "") return fallback;
  if (!INT_RE.test(raw)) throw new HttpError(400, `${name} must be a non-negative integer`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) throw new HttpError(400, `${name} is out of range`);
  return value;
}

function parsePositive(raw: string, name: string): number {
  if (!INT_RE.test(raw)) throw new HttpError(400, `${name} must be a positive integer`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) throw new HttpError(400, `${name} is out of range`);
  return value;
}

function numberValue(value: string | number): number {
  return typeof value === "number" ? value : Number(value);
}

async function readLimitedBytes(request: Request, maxBytes: number, what: string): Promise<Uint8Array> {
  const header = request.headers.get("content-length");
  if (header !== null) {
    const declared = Number(header);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new HttpError(413, `${what} is too large`);
    }
  }
  const buffer = await request.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  if (bytes.length > maxBytes) throw new HttpError(413, `${what} is too large`);
  return bytes;
}

async function readJsonObject(
  request: Request,
  maxBytes = MAX_JSON_BYTES,
): Promise<Record<string, unknown>> {
  const bytes = await readLimitedBytes(request, maxBytes, "request body");
  if (bytes.length === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new HttpError(400, "invalid JSON body");
  }
  try {
    return JsonObject.parse(parsed);
  } catch {
    throw new HttpError(400, "JSON body must be an object");
  }
}

function stringField(body: Record<string, unknown>, name: string, maxLength = 128): string {
  const value = body[name];
  if (typeof value !== "string" || value.length === 0 || value.length > maxLength) {
    throw new HttpError(400, `${name} is required`);
  }
  return value;
}

const JsonObject = z.record(z.string(), z.unknown());

function sleep(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

export function createApp({ db, blobs, config: partialConfig }: AppDeps): SyncApp {
  const config = resolveConfig(partialConfig);
  const loginFailures = new Map<string, { count: number; resetAt: number }>();

  function secureCookies(request: Request): boolean {
    if (config.publicUrl) return config.publicUrl.startsWith("https://");
    return new URL(request.url).protocol === "https:";
  }

  function assertOrigin(request: Request): void {
    if (request.method === "GET" || request.method === "HEAD" || request.method === "OPTIONS") return;
    const origin = request.headers.get("origin");
    if (!origin) return;
    let allowed: string;
    try {
      allowed = config.publicUrl ? new URL(config.publicUrl).origin : new URL(request.url).origin;
    } catch {
      throw new HttpError(500, "server public URL is invalid");
    }
    if (origin !== allowed) throw new HttpError(403, "origin not allowed");
  }

  async function authenticate(request: Request): Promise<AuthContext | null> {
    const authorization = request.headers.get("authorization");
    if (authorization) {
      const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
      if (!match) return null;
      return authenticateDeviceToken(db, match[1]!.trim());
    }
    const token = parseCookie(request.headers.get("cookie"), config.cookieName);
    if (!token) return null;
    return authenticateSessionToken(db, token);
  }

  async function requireAuth(request: Request): Promise<AuthContext> {
    const auth = await authenticate(request);
    if (!auth) throw new HttpError(401, "authentication required");
    return auth;
  }

  async function verifyLogin(body: Record<string, unknown>): Promise<UserRow> {
    const username = stringField(body, "username", 64);
    const password = stringField(body, "password", 512);
    const key = username.trim().toLowerCase();
    const now = Date.now();
    const failures = loginFailures.get(key);
    if (failures && failures.resetAt > now && failures.count >= MAX_LOGIN_FAILURES) {
      throw new HttpError(429, "too many login attempts; try again later");
    }
    if (failures && failures.resetAt <= now) loginFailures.delete(key);
    const user = await findUserByUsername(db, username);
    const ok =
      user !== null &&
      user.disabled_at === null &&
      (await verifyPassword(password, user.password_hash));
    if (!ok || !user) {
      const current = loginFailures.get(key);
      loginFailures.set(key, {
        count: (current?.resetAt ?? 0) > now ? (current?.count ?? 0) + 1 : 1,
        resetAt: (current?.resetAt ?? 0) > now ? (current?.resetAt ?? now + LOGIN_WINDOW_MS) : now + LOGIN_WINDOW_MS,
      });
      throw new HttpError(401, "invalid username or password");
    }
    loginFailures.delete(key);
    return user;
  }

  async function handleLogin(request: Request): Promise<Response> {
    assertOrigin(request);
    const body = await readJsonObject(request);
    const user = await verifyLogin(body);
    const session = await db.tx((tx) => createSession(tx, user.id, config.sessionTtlMs));
    return json(
      200,
      { user: { id: user.id, username: user.username } },
      { "set-cookie": authCookie(config, session.token, secureCookies(request)) },
    );
  }

  async function handleDeviceLogin(request: Request): Promise<Response> {
    assertOrigin(request);
    const body = await readJsonObject(request);
    const user = await verifyLogin(body);
    const deviceName = typeof body.deviceName === "string" ? body.deviceName.slice(0, 120) : "";
    const created = await createDevice(db, user.id, deviceName);
    return json(201, {
      user: { id: user.id, username: user.username },
      device: created.device,
      token: created.token,
    });
  }

  async function handleDevices(
    request: Request,
    auth: AuthContext,
    segments: string[],
  ): Promise<Response> {
    if (auth.kind !== "session") throw new HttpError(403, "web session required");
    if (segments.length === 2 && request.method === "GET") {
      return json(200, { devices: await listDevices(db, auth.userId) });
    }
    if (segments.length === 2 && request.method === "POST") {
      const body = await readJsonObject(request);
      const name = typeof body.name === "string" ? body.name : "";
      const created = await createDevice(db, auth.userId, name);
      return json(201, created);
    }
    if (segments.length === 3 && request.method === "DELETE") {
      const id = decodeSegment(segments[2]!);
      if (!id) throw new HttpError(400, "device id is required");
      const revoked = await revokeDevice(db, auth.userId, id);
      if (!revoked) throw new HttpError(404, "device not found");
      return json(200, { revoked: true });
    }
    throw new HttpError(405, "method not allowed");
  }

  async function handleOutlines(auth: AuthContext): Promise<Response> {
    const res = await db.query<OutlineRow>(
      `SELECT id, cursor, updated_at, deleted_at FROM outlines
       WHERE user_id = $1 ORDER BY updated_at DESC, id ASC`,
      [auth.userId],
    );
    return json(200, {
      outlines: res.rows.map((row) => ({
        id: row.id,
        cursor: numberValue(row.cursor),
        updatedAt: numberValue(row.updated_at),
        deletedAt: row.deleted_at === null ? null : numberValue(row.deleted_at),
      })),
    });
  }

  async function handlePutUpdate(
    request: Request,
    auth: AuthContext,
    outlineId: string,
    deviceId: string,
    seq: number,
  ): Promise<Response> {
    const bytes = await readLimitedBytes(request, config.updateMaxBytes, "update frame");
    if (bytes.length === 0) throw new HttpError(400, "update frame is empty");
    const sha256 = sha256Hex(bytes);
    await blobs.put(bytes);
    const result = await db.tx(async (tx: DbClient) => {
      const now = Date.now();
      await tx.query(
        `INSERT INTO outlines (user_id, id, cursor, created_at, updated_at)
         VALUES ($1, $2, 0, $3, $3)
         ON CONFLICT (user_id, id) DO NOTHING`,
        [auth.userId, outlineId, now],
      );
      const outlineRes = await tx.query<{ cursor: string | number; deleted_at: string | number | null }>(
        `SELECT cursor, deleted_at FROM outlines
         WHERE user_id = $1 AND id = $2 FOR UPDATE`,
        [auth.userId, outlineId],
      );
      const outline = outlineRes.rows[0];
      if (!outline) throw new HttpError(500, "outline row unavailable");
      if (outline.deleted_at !== null) throw new HttpError(410, "outline deleted");
      const existingRes = await tx.query<{ cursor: string | number; sha256: string; size: string | number }>(
        `SELECT cursor, sha256, size FROM outline_updates
         WHERE user_id = $1 AND outline_id = $2 AND device_id = $3 AND client_seq = $4`,
        [auth.userId, outlineId, deviceId, seq],
      );
      const existing = existingRes.rows[0];
      if (existing) {
        if (existing.sha256 !== sha256) throw new HttpError(409, "sequence conflict");
        return {
          cursor: numberValue(existing.cursor),
          sha256: existing.sha256,
          size: numberValue(existing.size),
        };
      }
      if (config.quotaBytes > 0) {
        const usedRes = await tx.query<{ used: string | number }>(
          `SELECT
             COALESCE((SELECT SUM(size) FROM outline_updates WHERE user_id = $1), 0) +
             COALESCE((SELECT SUM(size) FROM snapshots WHERE user_id = $1), 0) AS used`,
          [auth.userId],
        );
        const used = numberValue(usedRes.rows[0]?.used ?? 0);
        if (used + bytes.length > config.quotaBytes) throw new HttpError(413, "storage quota exceeded");
      }
      const cursor = numberValue(outline.cursor) + 1;
      await tx.query(
        `INSERT INTO outline_updates
           (user_id, outline_id, cursor, device_id, client_seq, sha256, size, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [auth.userId, outlineId, cursor, deviceId, seq, sha256, bytes.length, now],
      );
      await tx.query(
        "UPDATE outlines SET cursor = $1, updated_at = $2 WHERE user_id = $3 AND id = $4",
        [cursor, now, auth.userId, outlineId],
      );
      return { cursor, sha256, size: bytes.length };
    });
    return json(200, result);
  }

  async function handleChanges(
    auth: AuthContext,
    outlineId: string,
    url: URL,
  ): Promise<Response> {
    const since = parseCursor(url.searchParams.get("since"), "since", 0);
    const requestedLimit = parseCursor(url.searchParams.get("limit"), "limit", 200);
    const limit = Math.min(1000, Math.max(1, requestedLimit));
    const outlineRes = await db.query<{ cursor: string | number; deleted_at: string | number | null }>(
      "SELECT cursor, deleted_at FROM outlines WHERE user_id = $1 AND id = $2",
      [auth.userId, outlineId],
    );
    const outline = outlineRes.rows[0];
    if (!outline) throw new HttpError(404, "outline not found");
    if (outline.deleted_at !== null) throw new HttpError(410, "outline deleted");
    const latest = numberValue(outline.cursor);
    if (since > latest) throw new HttpError(409, "cursor ahead of server");

    const snapRes = await db.query<SnapshotRow>(
      "SELECT cursor, sha256, size FROM snapshots WHERE user_id = $1 AND outline_id = $2",
      [auth.userId, outlineId],
    );
    const snap = snapRes.rows[0] ?? null;
    const includeSnapshot = snap !== null && numberValue(snap.cursor) > since;
    const baseCursor = includeSnapshot ? numberValue(snap!.cursor) : since;
    const updatesRes = await db.query<UpdateRow>(
      `SELECT cursor, sha256, size FROM outline_updates
       WHERE user_id = $1 AND outline_id = $2 AND cursor > $3
       ORDER BY cursor ASC LIMIT $4`,
      [auth.userId, outlineId, baseCursor, limit],
    );
    const updates = updatesRes.rows.map((row) => ({
      cursor: numberValue(row.cursor),
      sha256: row.sha256,
      size: numberValue(row.size),
    }));
    const nextCursor = updates.length > 0 ? updates[updates.length - 1]!.cursor : baseCursor;
    return json(200, {
      cursor: latest,
      snapshot: includeSnapshot
        ? {
            cursor: numberValue(snap!.cursor),
            sha256: snap!.sha256,
            size: numberValue(snap!.size),
          }
        : null,
      updates,
      nextCursor,
    });
  }

  async function handleGetUpdate(
    auth: AuthContext,
    outlineId: string,
    cursor: number,
  ): Promise<Response> {
    const res = await db.query<{ sha256: string; size: string | number }>(
      `SELECT sha256, size FROM outline_updates
       WHERE user_id = $1 AND outline_id = $2 AND cursor = $3`,
      [auth.userId, outlineId, cursor],
    );
    const row = res.rows[0];
    if (!row) throw new HttpError(404, "update not found");
    const bytes = await blobs.get(row.sha256).catch(() => {
      throw new HttpError(500, "update blob missing");
    });
    const body = new Uint8Array(bytes.byteLength);
    body.set(bytes);
    return new Response(body.buffer, {
      status: 200,
      headers: {
        "content-type": "application/octet-stream",
        etag: `"${row.sha256}"`,
        "x-content-sha256": row.sha256,
        "cache-control": "private, immutable",
      },
    });
  }

  async function handleGetSnapshot(auth: AuthContext, outlineId: string): Promise<Response> {
    const res = await db.query<SnapshotRow>(
      "SELECT cursor, sha256, size FROM snapshots WHERE user_id = $1 AND outline_id = $2",
      [auth.userId, outlineId],
    );
    const row = res.rows[0];
    if (!row) throw new HttpError(404, "snapshot not found");
    const bytes = await blobs.get(row.sha256).catch(() => {
      throw new HttpError(500, "snapshot blob missing");
    });
    const body = new Uint8Array(bytes.byteLength);
    body.set(bytes);
    return new Response(body.buffer, {
      status: 200,
      headers: {
        "content-type": "application/octet-stream",
        etag: `"${row.sha256}"`,
        "x-content-sha256": row.sha256,
        "x-snapshot-cursor": String(numberValue(row.cursor)),
        "cache-control": "private, immutable",
      },
    });
  }

  async function handlePutSnapshot(
    request: Request,
    auth: AuthContext,
    outlineId: string,
    url: URL,
  ): Promise<Response> {
    const coversRaw = url.searchParams.get("coversCursor");
    if (coversRaw === null) throw new HttpError(400, "coversCursor is required");
    const coversCursor = parseCursor(coversRaw, "coversCursor");
    const bytes = await readLimitedBytes(request, config.snapshotMaxBytes, "snapshot");
    if (bytes.length === 0) throw new HttpError(400, "snapshot is empty");
    const sha256 = sha256Hex(bytes);
    await blobs.put(bytes);
    const result = await db.tx(async (tx: DbClient) => {
      const outlineRes = await tx.query<{ cursor: string | number; deleted_at: string | number | null }>(
        "SELECT cursor, deleted_at FROM outlines WHERE user_id = $1 AND id = $2 FOR UPDATE",
        [auth.userId, outlineId],
      );
      const outline = outlineRes.rows[0];
      if (!outline) throw new HttpError(404, "outline not found");
      if (outline.deleted_at !== null) throw new HttpError(410, "outline deleted");
      if (coversCursor > numberValue(outline.cursor)) {
        throw new HttpError(400, "coversCursor exceeds server cursor");
      }
      const existingRes = await tx.query<SnapshotRow>(
        "SELECT cursor, sha256, size FROM snapshots WHERE user_id = $1 AND outline_id = $2",
        [auth.userId, outlineId],
      );
      const existing = existingRes.rows[0];
      if (existing && numberValue(existing.cursor) >= coversCursor) {
        return {
          cursor: numberValue(existing.cursor),
          sha256: existing.sha256,
          size: numberValue(existing.size),
        };
      }
      const now = Date.now();
      await tx.query(
        `INSERT INTO snapshots (user_id, outline_id, cursor, sha256, size, created_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (user_id, outline_id) DO UPDATE SET
           cursor = EXCLUDED.cursor,
           sha256 = EXCLUDED.sha256,
           size = EXCLUDED.size,
           created_at = EXCLUDED.created_at`,
        [auth.userId, outlineId, coversCursor, sha256, bytes.length, now],
      );
      await tx.query(
        "DELETE FROM outline_updates WHERE user_id = $1 AND outline_id = $2 AND cursor <= $3",
        [auth.userId, outlineId, coversCursor],
      );
      await tx.query(
        "UPDATE outlines SET updated_at = $1 WHERE user_id = $2 AND id = $3",
        [now, auth.userId, outlineId],
      );
      return { cursor: coversCursor, sha256, size: bytes.length };
    });
    return json(200, result);
  }

  async function handleDeleteOutline(
    request: Request,
    auth: AuthContext,
    outlineId: string,
  ): Promise<Response> {
    assertOrigin(request);
    const result = await db.tx(async (tx: DbClient) => {
      const outlineRes = await tx.query<{ deleted_at: string | number | null }>(
        "SELECT deleted_at FROM outlines WHERE user_id = $1 AND id = $2 FOR UPDATE",
        [auth.userId, outlineId],
      );
      const row = outlineRes.rows[0];
      if (!row) return { deleted: false, deletedAt: null as number | null };
      const deletedAt =
        row.deleted_at !== null ? numberValue(row.deleted_at) : Date.now();
      if (row.deleted_at === null) {
        await tx.query(
          "UPDATE outlines SET deleted_at = $1, purge_after = $2, updated_at = $1 WHERE user_id = $3 AND id = $4",
          [deletedAt, deletedAt + config.tombstoneRetentionMs, auth.userId, outlineId],
        );
      }
      return { deleted: true, deletedAt };
    });
    return json(200, result);
  }

  async function handleWait(
    request: Request,
    auth: AuthContext,
    outlineId: string,
    url: URL,
  ): Promise<Response> {
    const since = parseCursor(url.searchParams.get("since"), "since", 0);
    const timeoutRaw = parseCursor(url.searchParams.get("timeout"), "timeout", 25_000);
    const timeout = Math.min(30_000, timeoutRaw);
    const deadline = Date.now() + timeout;
    for (;;) {
      const res = await db.query<{ cursor: string | number; deleted_at: string | number | null }>(
        "SELECT cursor, deleted_at FROM outlines WHERE user_id = $1 AND id = $2",
        [auth.userId, outlineId],
      );
      const row = res.rows[0];
      if (!row) throw new HttpError(404, "outline not found");
      const cursor = numberValue(row.cursor);
      const deletedAt = row.deleted_at === null ? null : numberValue(row.deleted_at);
      const changed = cursor > since || deletedAt !== null;
      if (changed || Date.now() >= deadline) {
        return json(200, { cursor, deletedAt, changed });
      }
      if (request.signal.aborted) return empty(204);
      await sleep(Math.min(250, Math.max(0, deadline - Date.now())));
    }
  }

  async function routeOutlines(
    request: Request,
    auth: AuthContext,
    parts: string[],
    url: URL,
  ): Promise<Response> {
    if (parts.length === 2) {
      if (request.method !== "GET") throw new HttpError(405, "method not allowed");
      return handleOutlines(auth);
    }
    const outlineId = decodeSegment(parts[2]!);
    if (!OUTLINE_ID_RE.test(outlineId)) throw new HttpError(400, "invalid outline id");
    if (parts.length === 3) {
      if (request.method === "DELETE") return handleDeleteOutline(request, auth, outlineId);
      throw new HttpError(405, "method not allowed");
    }
    const action = parts[3]!;
    if (action === "changes" && parts.length === 4) {
      if (request.method !== "GET") throw new HttpError(405, "method not allowed");
      return handleChanges(auth, outlineId, url);
    }
    if (action === "snapshot" && parts.length === 4) {
      if (request.method === "GET") return handleGetSnapshot(auth, outlineId);
      if (request.method === "PUT") {
        assertOrigin(request);
        return handlePutSnapshot(request, auth, outlineId, url);
      }
      throw new HttpError(405, "method not allowed");
    }
    if (action === "wait" && parts.length === 4) {
      if (request.method !== "GET") throw new HttpError(405, "method not allowed");
      return handleWait(request, auth, outlineId, url);
    }
    if (action === "updates" && parts.length === 5) {
      if (request.method !== "GET") throw new HttpError(405, "method not allowed");
      const cursor = parsePositive(decodeSegment(parts[4]!), "cursor");
      return handleGetUpdate(auth, outlineId, cursor);
    }
    if (action === "updates" && parts.length === 6) {
      if (request.method !== "PUT") throw new HttpError(405, "method not allowed");
      assertOrigin(request);
      const deviceId = decodeSegment(parts[4]!);
      if (!DEVICE_ID_RE.test(deviceId)) throw new HttpError(400, "invalid device id");
      const seq = parsePositive(decodeSegment(parts[5]!), "seq");
      return handlePutUpdate(request, auth, outlineId, deviceId, seq);
    }
    throw new HttpError(404, "not found");
  }

  async function route(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts[0] !== "api") throw new HttpError(404, "not found");

    if (parts.length === 2 && parts[1] === "health") {
      if (request.method !== "GET") throw new HttpError(405, "method not allowed");
      await db.query("SELECT 1");
      return json(200, { ok: true });
    }
    if (parts[1] === "auth" && parts[2] === "login" && parts.length === 3) {
      if (request.method !== "POST") throw new HttpError(405, "method not allowed");
      return handleLogin(request);
    }
    if (parts[1] === "auth" && parts[2] === "device-token" && parts.length === 3) {
      if (request.method !== "POST") throw new HttpError(405, "method not allowed");
      return handleDeviceLogin(request);
    }
    if (parts[1] === "auth" && parts[2] === "logout" && parts.length === 3) {
      if (request.method !== "POST") throw new HttpError(405, "method not allowed");
      assertOrigin(request);
      const auth = await authenticate(request);
      if (auth?.kind === "device" && auth.deviceId) {
        await revokeDevice(db, auth.userId, auth.deviceId);
      } else {
        const token = parseCookie(request.headers.get("cookie"), config.cookieName);
        if (token) await deleteSession(db, token);
      }
      return empty(204, { "set-cookie": clearAuthCookie(config, secureCookies(request)) });
    }
    if (parts[1] === "auth" && parts[2] === "me" && parts.length === 3) {
      if (request.method !== "GET") throw new HttpError(405, "method not allowed");
      const auth = await requireAuth(request);
      return json(200, {
        user: { id: auth.userId, username: auth.username },
        auth: auth.kind,
        deviceId: auth.deviceId ?? null,
      });
    }
    if (parts[1] === "devices") {
      const auth = await requireAuth(request);
      assertOrigin(request);
      return handleDevices(request, auth, parts);
    }
    if (parts[1] === "outlines") {
      const auth = await requireAuth(request);
      assertOrigin(request);
      return routeOutlines(request, auth, parts, url);
    }
    throw new HttpError(404, "not found");
  }

  return {
    config,
    async fetch(request: Request): Promise<Response> {
      let response: Response;
      try {
        response = await route(request);
      } catch (error) {
        if (error instanceof HttpError) {
          response = json(error.status, { error: error.message });
          response.headers.set("x-content-type-options", "nosniff");
          return response;
        }
        console.error("[sync-server]", error);
        response = json(500, { error: "internal error" });
        response.headers.set("x-content-type-options", "nosniff");
        return response;
      }
      response.headers.set("x-content-type-options", "nosniff");
      return response;
    },
  };
}
