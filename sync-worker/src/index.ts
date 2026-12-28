/**
 * Cloudflare Worker fronting an R2 bucket. Single-user v1: requests are scoped
 * to u/{USER_ID}/ in the bucket, while client-visible keys are relative to that
 * prefix. Auth is a constant-time compared Bearer token from the worker secret.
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

export interface WorkerEnv {
  BUCKET: R2BucketLike;
  AUTH_TOKEN: string;
  USER_ID: string;
}

export interface WorkerModule {
  fetch(request: Request, env: WorkerEnv): Promise<Response>;
}

const MAX_BLOB_BYTES = 20 * 1024 * 1024;
const MAX_KEY_LENGTH = 512;
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/;
const PREFIX_RE = /^[A-Za-z0-9._/-]*$/;
const USER_RE = /^[A-Za-z0-9_-]{1,64}$/;

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

function normalizeEtag(value: string | null): string {
  if (!value) return "";
  return value.trim().replace(/^W\//, "").replace(/^"(.*)"$/, "$1");
}

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

async function tokenMatches(header: string | null, expected: string): Promise<boolean> {
  if (!header || !header.startsWith("Bearer ")) return false;
  const given = new TextEncoder().encode(header.slice("Bearer ".length));
  const wanted = new TextEncoder().encode(expected);
  const [a, b] = await Promise.all([sha256(given), sha256(wanted)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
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

export async function handleFetch(request: Request, env: WorkerEnv): Promise<Response> {
  if (typeof env.AUTH_TOKEN !== "string" || env.AUTH_TOKEN.length === 0) {
    return json(500, { error: "worker is missing AUTH_TOKEN" });
  }
  if (typeof env.USER_ID !== "string" || !USER_RE.test(env.USER_ID)) {
    return json(500, { error: "worker is missing a valid USER_ID" });
  }
  const authorized = await tokenMatches(request.headers.get("authorization"), env.AUTH_TOKEN);
  if (!authorized) return json(401, { error: "unauthorized" });

  const url = new URL(request.url);
  const base = `u/${env.USER_ID}/`;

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

  return json(404, { error: "not found" });
}

const worker: WorkerModule = {
  fetch: handleFetch,
};

export default worker;
