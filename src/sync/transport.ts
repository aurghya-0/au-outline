import { base64ToBytes, bytesToBase64, invoke, isTauri } from "../ipc";

export interface RemoteEntry {
  key: string;
  size: number;
  etag: string;
}

export interface RemoteGetResult {
  status: 200 | 304 | 404;
  body?: Uint8Array;
  etag?: string | null;
}

export interface SyncEndpoint {
  list(prefix: string): Promise<RemoteEntry[]>;
  get(key: string, etag?: string): Promise<RemoteGetResult>;
  put(key: string, bytes: Uint8Array): Promise<{ etag: string | null }>;
  delete(key: string): Promise<void>;
  /** Delete all stored objects for an outline id (optional for simple test doubles). */
  deleteOutline?(outlineId: string): Promise<number>;
}

export interface SyncHttpRequest {
  method: "GET" | "POST" | "PUT" | "DELETE";
  url: string;
  token: string;
  ifNoneMatch?: string;
  body?: Uint8Array;
  contentType?: string;
}

export interface SyncHttpResponse {
  status: number;
  etag?: string | null;
  body?: Uint8Array | null;
}

export type SyncHttpFn = (request: SyncHttpRequest) => Promise<SyncHttpResponse>;

interface TauriHttpResponse {
  status: number;
  etag?: string | null;
  bodyB64?: string | null;
}

async function tauriHttp(request: SyncHttpRequest): Promise<SyncHttpResponse> {
  const res = await invoke<TauriHttpResponse>("sync_http", {
    method: request.method,
    url: request.url,
    token: request.token,
    etag: request.ifNoneMatch ?? null,
    bodyB64: request.body ? bytesToBase64(request.body) : null,
    contentType: request.contentType ?? null,
  });
  return {
    status: res.status,
    etag: res.etag ?? null,
    body: res.bodyB64 ? base64ToBytes(res.bodyB64) : null,
  };
}

async function browserHttp(request: SyncHttpRequest): Promise<SyncHttpResponse> {
  const headers: Record<string, string> = {};
  if (request.token) headers.Authorization = `Bearer ${request.token}`;
  if (request.ifNoneMatch) headers["If-None-Match"] = request.ifNoneMatch;
  if (request.body) headers["Content-Type"] = request.contentType ?? "application/octet-stream";
  const res = await fetch(request.url, {
    method: request.method,
    headers,
    body: request.body as BodyInit | undefined,
  });
  const etag = res.headers.get("etag");
  if (res.status === 304 || res.status === 404) return { status: res.status, etag, body: null };
  const body = new Uint8Array(await res.arrayBuffer());
  return { status: res.status, etag, body };
}

/** Validate and normalise a sync server base URL (blank = sync off). */
export function normalizeSyncUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("sync server URL is invalid");
  }
  const localHttp =
    parsed.protocol === "http:" &&
    ["localhost", "127.0.0.1", "::1", "[::1]"].includes(parsed.hostname);
  if (parsed.protocol !== "https:" && !localHttp) {
    throw new Error("sync URL must use https (http is allowed only for localhost)");
  }
  if (parsed.username || parsed.password) {
    throw new Error("sync URL must not contain credentials");
  }
  if (parsed.search || parsed.hash) {
    throw new Error("sync URL must not contain a query or fragment");
  }
  return trimmed;
}

/** Raw sync HTTP request routed through Rust in Tauri or fetch in the browser. */
export const defaultSyncHttp: SyncHttpFn = (request) =>
  isTauri ? tauriHttp(request) : browserHttp(request);

/** HTTP transport against the sync Worker. Tauri goes through Rust (reqwest). */
export function createHttpEndpoint(
  baseUrl: string,
  token: string,
  http: SyncHttpFn = defaultSyncHttp,
): SyncEndpoint {
  const base = normalizeSyncUrl(baseUrl);
  if (!base) throw new Error("sync server URL is empty");
  if (!token) throw new Error("sync token is empty");

  const encodeKey = (key: string) => key.split("/").map(encodeURIComponent).join("/");

  const check = (res: SyncHttpResponse, what: string): void => {
    if (res.status < 200 || res.status >= 300) {
      let detail = "";
      if (res.body) {
        try {
          const parsed = JSON.parse(new TextDecoder().decode(res.body)) as { error?: unknown };
          if (typeof parsed.error === "string") detail = `: ${parsed.error}`;
        } catch {
          // non-JSON error body; keep the status alone
        }
      }
      throw new Error(`${what} failed (HTTP ${res.status})${detail}`);
    }
  };

  return {
    async list(prefix) {
      const res = await http({
        method: "GET",
        url: `${base}/v1/list?prefix=${encodeURIComponent(prefix)}`,
        token,
      });
      check(res, "list");
      if (!res.body) return [];
      const data = JSON.parse(new TextDecoder().decode(res.body)) as unknown;
      if (!Array.isArray(data)) throw new Error("list response is not an array");
      const entries: RemoteEntry[] = [];
      for (const item of data) {
        if (
          typeof item === "object" &&
          item !== null &&
          typeof (item as RemoteEntry).key === "string" &&
          typeof (item as RemoteEntry).size === "number" &&
          typeof (item as RemoteEntry).etag === "string"
        ) {
          entries.push({
            key: (item as RemoteEntry).key,
            size: (item as RemoteEntry).size,
            etag: (item as RemoteEntry).etag,
          });
        }
      }
      return entries;
    },

    async get(key, etag) {
      const res = await http({
        method: "GET",
        url: `${base}/v1/obj/${encodeKey(key)}`,
        token,
        ifNoneMatch: etag,
      });
      if (res.status === 304) return { status: 304, etag: res.etag ?? etag ?? null };
      if (res.status === 404) return { status: 404, etag: null };
      check(res, "get");
      return {
        status: 200,
        body: res.body ?? new Uint8Array(0),
        etag: res.etag ?? null,
      };
    },

    async put(key, bytes) {
      const res = await http({
        method: "PUT",
        url: `${base}/v1/obj/${encodeKey(key)}`,
        token,
        body: bytes,
      });
      check(res, "put");
      let etag: string | null = null;
      if (res.body) {
        try {
          const parsed = JSON.parse(new TextDecoder().decode(res.body)) as { etag?: unknown };
          if (typeof parsed.etag === "string") etag = parsed.etag;
        } catch {
          // body isn't JSON; the caller doesn't need the etag
        }
      }
      return { etag };
    },

    async delete(key) {
      const res = await http({
        method: "DELETE",
        url: `${base}/v1/obj/${encodeKey(key)}`,
        token,
      });
      check(res, "delete");
    },

    async deleteOutline(outlineId) {
      const res = await http({
        method: "POST",
        url: `${base}/v1/delete-outline`,
        token,
        body: new TextEncoder().encode(JSON.stringify({ outlineId })),
        contentType: "application/json",
      });
      check(res, "delete outline");
      if (!res.body) return 0;
      try {
        const parsed = JSON.parse(new TextDecoder().decode(res.body)) as { deleted?: unknown };
        return typeof parsed.deleted === "number" ? parsed.deleted : 0;
      } catch {
        return 0;
      }
    },
  };
}
