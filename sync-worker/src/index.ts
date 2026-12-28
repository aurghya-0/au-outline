/**
 * Cloudflare Worker fronting an R2 bucket.
 *
 * Auth modes:
 *  - legacy single user: static AUTH_TOKEN + USER_ID env (existing v1 deployments)
 *  - D1 token table: opaque sync tokens scoped to a user prefix (u/{user}/)
 *  - GitHub OAuth device flow: POST /auth/device -> browser /auth/verify -> /auth/poll
 *
 * Requests are always scoped to the authenticated user's u/{user}/ prefix; R2
 * credentials never reach the client.
 */

export interface R2ObjectLike {
  key: string;
  size: number;
  etag: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface R2BucketLike {
  get(key: string): Promise<R2ObjectLike | null>;
  put(key: string, value: Uint8Array): Promise<{ etag: string }>;
  delete(key: string): Promise<void>;
  list(options: { prefix: string; cursor?: string; limit?: number }): Promise<{
    objects: Array<{ key: string; size: number; etag: string }>;
    truncated: boolean;
    cursor?: string;
  }>;
}

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  run(): Promise<{ success: boolean }>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
}

export interface WorkerEnv {
  BUCKET: R2BucketLike;
  /** Legacy single-user static secret. */
  AUTH_TOKEN?: string;
  /** Legacy single-user id. */
  USER_ID?: string;
  /** Optional D1 database for OAuth users and per-user sync tokens. */
  DB?: D1DatabaseLike;
  /** GitHub OAuth app credentials for /auth/*. */
  OAUTH_CLIENT_ID?: string;
  OAUTH_CLIENT_SECRET?: string;
  OAUTH_STATE_SECRET?: string;
  OAUTH_PROVIDER_URL?: string;
  OAUTH_API_URL?: string;
  /** Public Worker origin used for OAuth redirect URIs; defaults to request origin. */
  PUBLIC_URL?: string;
  /** Explicitly allow one browser origin (CORS); unset means no CORS headers. */
  CORS_ORIGIN?: string;
  /** Test hook for GitHub OAuth HTTP calls. */
  FETCH?: typeof fetch;
}

export interface WorkerModule {
  fetch(request: Request, env: WorkerEnv): Promise<Response>;
}

interface AuthContext {
  userId: string;
  tokenHash: string | null;
  legacy: boolean;
}

const MAX_BLOB_BYTES = 20 * 1024 * 1024;
const MAX_KEY_LENGTH = 512;
const MAX_JSON_BYTES = 16 * 1024;
const DEVICE_TTL_SECONDS = 10 * 60;
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/;
const PREFIX_RE = /^[A-Za-z0-9._/-]*$/;
const USER_RE = /^[A-Za-z0-9_-]{1,64}$/;
const DEVICE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

function html(status: number, body: string): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function normalizeEtag(value: string | null): string {
  if (!value) return "";
  return value.trim().replace(/^W\//, "").replace(/^"(.*)"$/, "$1");
}

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource));
}

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

function toBase64Url(bytes: Uint8Array): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    out += alphabet[a >> 2]!;
    out += alphabet[((a & 3) << 4) | ((b ?? 0) >> 4)]!;
    if (b !== undefined) out += alphabet[((b & 15) << 2) | ((c ?? 0) >> 6)]!;
    if (c !== undefined) out += alphabet[c & 63]!;
  }
  return out;
}

function fromBase64Url(value: string): Uint8Array | null {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  if (!/^[A-Za-z0-9_-]*$/.test(value)) return null;
  const out: number[] = [];
  for (let i = 0; i < value.length; i += 4) {
    const a = alphabet.indexOf(value[i]!);
    const b = alphabet.indexOf(value[i + 1] ?? "A");
    const c = value[i + 2] ? alphabet.indexOf(value[i + 2]!) : -1;
    const d = value[i + 3] ? alphabet.indexOf(value[i + 3]!) : -1;
    if (a < 0 || b < 0 || (value[i + 2] && c < 0) || (value[i + 3] && d < 0)) return null;
    out.push((a << 2) | (b >> 4));
    if (c >= 0) out.push(((b & 15) << 4) | (c >> 2));
    if (d >= 0) out.push(((c & 3) << 6) | d);
  }
  return new Uint8Array(out);
}

function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  crypto.getRandomValues(out);
  return out;
}

function randomToken(): string {
  return toHex(randomBytes(32));
}

function randomUserCode(): string {
  const bytes = randomBytes(8);
  let out = "";
  for (const b of bytes) out += DEVICE_ALPHABET[b % DEVICE_ALPHABET.length]!;
  return out;
}

async function sha256HexString(value: string): Promise<string> {
  return toHex(await sha256(new TextEncoder().encode(value)));
}

async function timingSafeEqualText(given: string, expected: string): Promise<boolean> {
  const [a, b] = await Promise.all([
    sha256(new TextEncoder().encode(given)),
    sha256(new TextEncoder().encode(expected)),
  ]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

function bearerFromHeader(header: string | null): string | null {
  if (!header || !header.startsWith("Bearer ")) return null;
  const token = header.slice("Bearer ".length);
  return token.length > 0 ? token : null;
}

function validKey(key: string): boolean {
  return (
    key.length > 0 &&
    key.length <= MAX_KEY_LENGTH &&
    !key.includes("..") &&
    KEY_RE.test(key)
  );
}

function validPrefix(prefix: string): boolean {
  return prefix.length <= MAX_KEY_LENGTH && !prefix.includes("..") && PREFIX_RE.test(prefix);
}

function oauthConfigured(env: WorkerEnv): boolean {
  return Boolean(
    env.DB &&
      env.OAUTH_CLIENT_ID &&
      env.OAUTH_CLIENT_SECRET &&
      env.OAUTH_STATE_SECRET,
  );
}

function getFetch(env: WorkerEnv): typeof fetch {
  return env.FETCH ?? fetch.bind(globalThis);
}

function publicOrigin(request: Request, env: WorkerEnv): string {
  return (env.PUBLIC_URL?.trim() || new URL(request.url).origin).replace(/\/+$/, "");
}

async function hmacHex(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return toHex(new Uint8Array(sig));
}

async function signState(secret: string, payload: { code: string; exp: number }): Promise<string> {
  const body = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const sig = await hmacHex(secret, body);
  return `${body}.${sig}`;
}

async function verifyState(
  secret: string,
  state: string,
): Promise<{ code: string; exp: number } | null> {
  const dot = state.lastIndexOf(".");
  if (dot <= 0) return null;
  const body = state.slice(0, dot);
  const sig = state.slice(dot + 1);
  const expected = await hmacHex(secret, body);
  if (sig.length !== expected.length) return null;
  let diff = 0;
  for (let i = 0; i < sig.length; i++) diff |= sig.charCodeAt(i) ^ expected.charCodeAt(i);
  if (diff !== 0) return null;
  const bytes = fromBase64Url(body);
  if (!bytes) return null;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as { code?: unknown; exp?: unknown };
    if (typeof parsed.code !== "string" || typeof parsed.exp !== "number") return null;
    if (parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return { code: parsed.code, exp: parsed.exp };
  } catch {
    return null;
  }
}

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > MAX_JSON_BYTES) return null;
  try {
    const text = await request.text();
    if (text.length > MAX_JSON_BYTES) return null;
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function dbFirst<T>(env: WorkerEnv, sql: string, ...args: unknown[]): Promise<T | null> {
  if (!env.DB) throw new Error("D1 database is not configured");
  return env.DB.prepare(sql).bind(...args).first<T>();
}

async function dbRun(env: WorkerEnv, sql: string, ...args: unknown[]): Promise<void> {
  if (!env.DB) throw new Error("D1 database is not configured");
  await env.DB.prepare(sql).bind(...args).run();
}

async function issueToken(env: WorkerEnv, userId: string, label: string | null): Promise<string> {
  const token = randomToken();
  const hash = await sha256HexString(token);
  await dbRun(
    env,
    "INSERT INTO sync_tokens (token_hash, user_id, label, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
    hash,
    userId,
    label,
    Date.now(),
    null,
  );
  return token;
}

async function authenticate(
  request: Request,
  env: WorkerEnv,
): Promise<{ ctx: AuthContext } | { response: Response }> {
  const header = request.headers.get("authorization");
  const token = bearerFromHeader(header);
  if (!token) return { response: json(401, { error: "unauthorized" }) };

  const hasLegacySecret = typeof env.AUTH_TOKEN === "string" && env.AUTH_TOKEN.length > 0;
  const hasValidLegacyUser = typeof env.USER_ID === "string" && USER_RE.test(env.USER_ID);
  if (hasLegacySecret && hasValidLegacyUser && (await timingSafeEqualText(token, env.AUTH_TOKEN!))) {
    return { ctx: { userId: env.USER_ID!, tokenHash: null, legacy: true } };
  }

  if (env.DB) {
    const hash = await sha256HexString(token);
    const row = await dbFirst<{
      user_id: unknown;
      revoked_at: unknown;
      expires_at: unknown;
    }>(
      env,
      "SELECT user_id, revoked_at, expires_at FROM sync_tokens WHERE token_hash = ?",
      hash,
    );
    if (
      row &&
      row.revoked_at === null &&
      (row.expires_at === null || Number(row.expires_at) > Date.now()) &&
      typeof row.user_id === "string" &&
      USER_RE.test(row.user_id)
    ) {
      return { ctx: { userId: row.user_id, tokenHash: hash, legacy: false } };
    }
  }
  return { response: json(401, { error: "unauthorized" }) };
}

async function handleOAuth(request: Request, env: WorkerEnv, url: URL): Promise<Response | null> {
  if (url.pathname === "/auth/status") {
    if (request.method !== "GET") return json(405, { error: "method not allowed" }, { allow: "GET" });
    return json(200, { oauth: oauthConfigured(env) });
  }

  if (!url.pathname.startsWith("/auth/")) return null;

  if (!oauthConfigured(env)) {
    return json(503, { error: "oauth is not configured" });
  }

  if (url.pathname === "/auth/device") {
    if (request.method !== "POST") return json(405, { error: "method not allowed" }, { allow: "POST" });
    const deviceCode = randomToken();
    const deviceHash = await sha256HexString(deviceCode);
    const userCode = randomUserCode();
    const now = Math.floor(Date.now() / 1000);
    await dbRun(
      env,
      "INSERT INTO auth_devices (device_hash, user_code, created_at, expires_at, status) VALUES (?, ?, ?, ?, 'pending')",
      deviceHash,
      userCode,
      now,
      now + DEVICE_TTL_SECONDS,
    );
    const origin = publicOrigin(request, env);
    return json(200, {
      deviceCode,
      userCode,
      authUrl: `${origin}/auth/verify?code=${encodeURIComponent(userCode)}`,
      expiresIn: DEVICE_TTL_SECONDS,
    });
  }

  if (url.pathname === "/auth/verify") {
    if (request.method !== "GET") return json(405, { error: "method not allowed" }, { allow: "GET" });
    const code = url.searchParams.get("code") ?? "";
    if (!/^[A-Z2-9]{8}$/.test(code)) return json(400, { error: "invalid code" });
    const row = await dbFirst<{ device_hash: unknown; expires_at: unknown; status: unknown }>(
      env,
      "SELECT device_hash, expires_at, status FROM auth_devices WHERE user_code = ?",
      code,
    );
    const now = Math.floor(Date.now() / 1000);
    if (!row || String(row.status) !== "pending" || Number(row.expires_at) < now) {
      return json(404, { error: "login session expired" });
    }
    const state = await signState(env.OAUTH_STATE_SECRET!, { code, exp: now + DEVICE_TTL_SECONDS });
    const provider = (env.OAUTH_PROVIDER_URL ?? "https://github.com").replace(/\/+$/, "");
    const redirectUri = `${publicOrigin(request, env)}/auth/callback`;
    const authorize = new URL(`${provider}/login/oauth/authorize`);
    authorize.searchParams.set("client_id", env.OAUTH_CLIENT_ID!);
    authorize.searchParams.set("redirect_uri", redirectUri);
    authorize.searchParams.set("scope", "read:user");
    authorize.searchParams.set("state", state);
    return new Response(null, { status: 302, headers: { location: authorize.toString() } });
  }

  if (url.pathname === "/auth/callback") {
    if (request.method !== "GET") return json(405, { error: "method not allowed" }, { allow: "GET" });
    const code = url.searchParams.get("code") ?? "";
    const state = url.searchParams.get("state") ?? "";
    const verified = await verifyState(env.OAUTH_STATE_SECRET!, state);
    if (!verified || !code) return json(400, { error: "invalid oauth state" });
    const pending = await dbFirst<{ device_hash: unknown; expires_at: unknown; status: unknown }>(
      env,
      "SELECT device_hash, expires_at, status FROM auth_devices WHERE user_code = ?",
      verified.code,
    );
    const now = Math.floor(Date.now() / 1000);
    if (!pending || String(pending.status) !== "pending" || Number(pending.expires_at) < now) {
      return json(404, { error: "login session expired" });
    }
    const provider = (env.OAUTH_PROVIDER_URL ?? "https://github.com").replace(/\/+$/, "");
    const api = (env.OAUTH_API_URL ?? "https://api.github.com").replace(/\/+$/, "");
    const fetchFn = getFetch(env);
    const redirectUri = `${publicOrigin(request, env)}/auth/callback`;
    const tokenRes = await fetchFn(`${provider}/login/oauth/access_token`, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        client_id: env.OAUTH_CLIENT_ID!,
        client_secret: env.OAUTH_CLIENT_SECRET!,
        code,
        redirect_uri: redirectUri,
      }).toString(),
    });
    if (!tokenRes.ok) return json(502, { error: "oauth token exchange failed" });
    const tokenJson = (await tokenRes.json()) as { access_token?: unknown };
    if (typeof tokenJson.access_token !== "string" || !tokenJson.access_token) {
      return json(502, { error: "oauth token exchange failed" });
    }
    const userRes = await fetchFn(`${api}/user`, {
      headers: {
        authorization: `Bearer ${tokenJson.access_token}`,
        accept: "application/json",
        "user-agent": "au-outline-sync",
      },
    });
    if (!userRes.ok) return json(502, { error: "oauth user lookup failed" });
    const userJson = (await userRes.json()) as { id?: unknown; login?: unknown };
    const rawId = typeof userJson.id === "number" || typeof userJson.id === "string" ? String(userJson.id) : "";
    const safeId = rawId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 50);
    if (!safeId) return json(502, { error: "oauth user lookup failed" });
    const userId = `gh-${safeId}`;
    const token = await issueToken(env, userId, "GitHub OAuth");
    await dbRun(
      env,
      "UPDATE auth_devices SET status = ?, user_id = ?, token = ? WHERE device_hash = ?",
      "complete",
      userId,
      token,
      String(pending.device_hash),
    );
    return html(
      200,
      "<!doctype html><meta charset=utf-8><title>au-outline signed in</title><body style=\"font-family:system-ui;padding:32px\"><h1>Signed in</h1><p>Return to au-outline; the app will finish signing in automatically.</p></body>",
    );
  }

  if (url.pathname === "/auth/poll") {
    if (request.method !== "POST") return json(405, { error: "method not allowed" }, { allow: "POST" });
    const body = await readJson(request);
    const deviceCode = typeof body?.deviceCode === "string" ? body.deviceCode : "";
    if (!deviceCode) return json(400, { error: "missing deviceCode" });
    const deviceHash = await sha256HexString(deviceCode);
    const row = await dbFirst<{
      expires_at: unknown;
      status: unknown;
      user_id: unknown;
      token: unknown;
    }>(
      env,
      "SELECT expires_at, status, user_id, token FROM auth_devices WHERE device_hash = ?",
      deviceHash,
    );
    const now = Math.floor(Date.now() / 1000);
    if (!row) return json(404, { error: "login session not found" });
    if (Number(row.expires_at) < now) {
      await dbRun(env, "DELETE FROM auth_devices WHERE device_hash = ?", deviceHash);
      return json(410, { error: "login session expired" });
    }
    if (String(row.status) !== "complete") return json(202, { status: "pending" });
    await dbRun(env, "DELETE FROM auth_devices WHERE device_hash = ?", deviceHash);
    return json(200, {
      status: "complete",
      token: String(row.token),
      userId: String(row.user_id),
    });
  }

  return json(404, { error: "not found" });
}

async function handleCore(request: Request, env: WorkerEnv): Promise<Response> {
  const url = new URL(request.url);
  const oauthRes = await handleOAuth(request, env, url);
  if (oauthRes) return oauthRes;

  if (url.pathname === "/auth/device") {
    return json(503, { error: "oauth is not configured" });
  }

  if (!env.DB) {
    if (typeof env.AUTH_TOKEN !== "string" || env.AUTH_TOKEN.length === 0) {
      return json(500, { error: "worker is missing AUTH_TOKEN" });
    }
    if (typeof env.USER_ID !== "string" || !USER_RE.test(env.USER_ID)) {
      return json(500, { error: "worker is missing a valid USER_ID" });
    }
  }

  const auth = await authenticate(request, env);
  if ("response" in auth) return auth.response;
  const ctx = auth.ctx;
  const base = `u/${ctx.userId}/`;

  if (url.pathname === "/v1/me") {
    if (request.method !== "GET") return json(405, { error: "method not allowed" }, { allow: "GET" });
    return json(200, { userId: ctx.userId, legacy: ctx.legacy });
  }

  if (url.pathname === "/v1/tokens/revoke") {
    if (request.method !== "POST") return json(405, { error: "method not allowed" }, { allow: "POST" });
    if (!env.DB) return json(503, { error: "token database is not configured" });
    if (!ctx.tokenHash) return json(400, { error: "legacy token cannot be revoked here" });
    await dbRun(
      env,
      "UPDATE sync_tokens SET revoked_at = ? WHERE token_hash = ?",
      Date.now(),
      ctx.tokenHash,
    );
    return new Response(null, { status: 204 });
  }

  if (url.pathname === "/v1/admin/tokens") {
    if (request.method !== "POST") return json(405, { error: "method not allowed" }, { allow: "POST" });
    if (!ctx.legacy) return json(403, { error: "admin token required" });
    if (!env.DB) return json(503, { error: "token database is not configured" });
    const body = await readJson(request);
    const userId = typeof body?.userId === "string" ? body.userId : "";
    const label = typeof body?.label === "string" ? body.label.slice(0, 80) : null;
    if (!USER_RE.test(userId)) return json(400, { error: "invalid userId" });
    const token = await issueToken(env, userId, label);
    return json(200, { token, userId });
  }

  if (url.pathname === "/v1/list") {
    if (request.method !== "GET") return json(405, { error: "method not allowed" }, { allow: "GET" });
    const prefix = url.searchParams.get("prefix") ?? "";
    if (!validPrefix(prefix)) return json(400, { error: "invalid prefix" });
    const entries: Array<{ key: string; size: number; etag: string }> = [];
    let cursor: string | undefined;
    for (;;) {
      const page = await env.BUCKET.list({ prefix: base + prefix, cursor });
      for (const obj of page.objects) {
        const key = obj.key.startsWith(base) ? obj.key.slice(base.length) : null;
        if (key !== null) entries.push({ key, size: obj.size, etag: normalizeEtag(obj.etag) });
      }
      if (!page.truncated || !page.cursor) break;
      cursor = page.cursor;
    }
    entries.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    return json(200, entries);
  }

  if (url.pathname.startsWith("/v1/obj/")) {
    let key: string;
    try {
      key = decodeURIComponent(url.pathname.slice("/v1/obj/".length));
    } catch {
      return json(400, { error: "invalid key encoding" });
    }
    if (!validKey(key)) return json(400, { error: "invalid key" });
    const fullKey = base + key;

    if (request.method === "GET") {
      const obj = await env.BUCKET.get(fullKey);
      if (!obj) return json(404, { error: "not found" });
      const etag = normalizeEtag(obj.etag);
      const ifNoneMatch = request.headers.get("if-none-match");
      if (ifNoneMatch) {
        const candidates = ifNoneMatch.split(",").map((part) => normalizeEtag(part));
        if (candidates.includes("*") || candidates.includes(etag)) {
          return new Response(null, { status: 304, headers: { etag } });
        }
      }
      const bytes = new Uint8Array(await obj.arrayBuffer());
      return new Response(bytes, {
        status: 200,
        headers: {
          etag,
          "content-type": "application/octet-stream",
          "content-length": String(bytes.length),
        },
      });
    }

    if (request.method === "PUT") {
      const declared = Number(request.headers.get("content-length") ?? "0");
      if (declared > MAX_BLOB_BYTES) return json(413, { error: "blob too large" });
      const body = new Uint8Array(await request.arrayBuffer());
      if (body.length === 0) return json(400, { error: "empty body" });
      if (body.length > MAX_BLOB_BYTES) return json(413, { error: "blob too large" });
      const stored = await env.BUCKET.put(fullKey, body);
      return json(200, { etag: normalizeEtag(stored.etag), size: body.length });
    }

    if (request.method === "DELETE") {
      await env.BUCKET.delete(fullKey);
      return new Response(null, { status: 204 });
    }

    return json(405, { error: "method not allowed" }, { allow: "GET, PUT, DELETE" });
  }

  if (url.pathname === "/v1/delete-outline") {
    if (request.method !== "POST") return json(405, { error: "method not allowed" }, { allow: "POST" });
    const body = await readJson(request);
    const outlineId = typeof body?.outlineId === "string" ? body.outlineId : "";
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(outlineId)) return json(400, { error: "invalid outlineId" });
    const prefix = `${base}o/${outlineId}/`;
    let cursor: string | undefined;
    let deleted = 0;
    for (;;) {
      const page = await env.BUCKET.list({ prefix, cursor });
      for (const obj of page.objects) {
        await env.BUCKET.delete(obj.key);
        deleted++;
      }
      if (!page.truncated || !page.cursor) break;
      cursor = page.cursor;
    }
    return json(200, { deleted });
  }

  return json(404, { error: "not found" });
}

function corsHeaders(request: Request, env: WorkerEnv): Record<string, string> | null {
  const allowed = env.CORS_ORIGIN?.trim();
  if (!allowed) return null;
  const origin = request.headers.get("origin");
  if (!origin || origin !== allowed) return null;
  return {
    "access-control-allow-origin": allowed,
    "access-control-allow-headers": "authorization, content-type, if-none-match",
    "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
    "access-control-expose-headers": "etag",
    vary: "origin",
  };
}

export async function handleFetch(request: Request, env: WorkerEnv): Promise<Response> {
  const cors = corsHeaders(request, env);
  if (request.method === "OPTIONS" && cors) {
    return new Response(null, { status: 204, headers: cors });
  }
  const res = await handleCore(request, env);
  if (!cors) return res;
  const headers = new Headers(res.headers);
  for (const [name, value] of Object.entries(cors)) headers.set(name, value);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

const worker: WorkerModule = {
  fetch: handleFetch,
};

export default worker;
