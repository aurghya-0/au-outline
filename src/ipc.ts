import { invoke as tauriInvoke } from "@tauri-apps/api/core";

export type StartupMark = {
  stage: string;
  rustMs: number;
  frontendMs: number | undefined;
};

// Marks recorded when running outside Tauri (vite dev / Playwright).
export const browserMarks: StartupMark[] = [];

declare global {
  interface Window {
    __startupMarks?: StartupMark[];
  }
}

export const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export async function invoke<T>(
  cmd: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  if (isTauri) return tauriInvoke<T>(cmd, args);
  return browserFallback(cmd, args) as T;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

interface BrowserOutline {
  snapshotB64: string | null;
  recordsB64: string[];
}

const OUTLINE_KEY = "au-outline:outline:";
const INDEX_KEY = "au-outline:index";
const SETTINGS_KEY = "au-outline:settings";
const TOKEN_KEY = "au-outline:token";
const E2E_KEY = "au-outline:e2e-key";
const SYNC_KEY = "au-outline:sync:";
const HISTORY_KEY = "au-outline:history:";

async function browserSyncHttp(args: Record<string, unknown>): Promise<{
  status: number;
  etag: string | null;
  bodyB64: string | null;
}> {
  const token = typeof args.token === "string" ? args.token : "";
  const headers: Record<string, string> = {};
  if (token.length > 0) headers.Authorization = `Bearer ${token}`;
  if (typeof args.etag === "string" && args.etag.length > 0) {
    headers["If-None-Match"] = args.etag;
  }
  let body: BodyInit | undefined;
  if (typeof args.bodyB64 === "string") {
    body = base64ToBytes(args.bodyB64) as unknown as BodyInit;
    headers["Content-Type"] =
      typeof args.contentType === "string" && args.contentType.length > 0
        ? args.contentType
        : "application/octet-stream";
  }
  const res = await fetch(String(args.url), {
    method: String(args.method),
    headers,
    body,
  });
  const etag = res.headers.get("etag");
  if (res.status === 304) return { status: res.status, etag, bodyB64: null };
  const bytes = new Uint8Array(await res.arrayBuffer());
  return {
    status: res.status,
    etag,
    bodyB64: bytes.length > 0 ? bytesToBase64(bytes) : null,
  };
}

function readBrowserOutline(id: string): BrowserOutline {
  const raw = localStorage.getItem(OUTLINE_KEY + id);
  if (!raw) return { snapshotB64: null, recordsB64: [] };
  try {
    const data = JSON.parse(raw) as Partial<BrowserOutline>;
    return {
      snapshotB64: typeof data.snapshotB64 === "string" ? data.snapshotB64 : null,
      recordsB64: Array.isArray(data.recordsB64) ? data.recordsB64.map(String) : [],
    };
  } catch {
    return { snapshotB64: null, recordsB64: [] };
  }
}

function writeBrowserOutline(id: string, data: BrowserOutline): void {
  localStorage.setItem(OUTLINE_KEY + id, JSON.stringify(data));
}

function browserFallback(cmd: string, args: Record<string, unknown>): unknown {
  switch (cmd) {
    case "startup_mark": {
      const mark: StartupMark = {
        stage: String(args.stage),
        rustMs: Math.round(performance.now()),
        frontendMs:
          typeof args.frontendMs === "number" ? args.frontendMs : undefined,
      };
      browserMarks.push(mark);
      return mark.rustMs;
    }
    case "outline_open":
      return readBrowserOutline(String(args.id));
    case "outline_append": {
      const id = String(args.id);
      const data = readBrowserOutline(id);
      data.recordsB64.push(String(args.recordB64));
      writeBrowserOutline(id, data);
      return null;
    }
    case "outline_compact": {
      const id = String(args.id);
      writeBrowserOutline(id, { snapshotB64: String(args.snapshotB64), recordsB64: [] });
      return null;
    }
    case "outline_delete":
      localStorage.removeItem(OUTLINE_KEY + String(args.id));
      return null;
    case "outline_trash": {
      const id = String(args.id);
      const key = OUTLINE_KEY + id;
      const raw = localStorage.getItem(key);
      if (raw !== null) {
        localStorage.setItem(`au-outline:trash:${id}:${Date.now()}`, raw);
        localStorage.removeItem(key);
      }
      return `trash/${id}`;
    }
    case "outline_lock_acquire":
    case "outline_lock_heartbeat":
    case "outline_lock_release":
    case "mcp_bridge_respond":
      return null;
    case "mcp_sidecar_path":
      return "au-outline-mcp";
    case "mcp_bridge_status":
    case "mcp_bridge_set_enabled":
      return {
        enabled: false,
        running: false,
        port: 0,
        path: "",
        url: "",
        version: "0.1.3",
      };
    case "index_read":
      return localStorage.getItem(INDEX_KEY);
    case "index_write":
      localStorage.setItem(INDEX_KEY, String(args.json));
      return null;
    case "write_text_file":
      return null;
    case "settings_read":
      return localStorage.getItem(SETTINGS_KEY);
    case "settings_write":
      localStorage.setItem(SETTINGS_KEY, String(args.json));
      return null;
    case "sync_token_read":
      return localStorage.getItem(TOKEN_KEY);
    case "sync_token_write": {
      const token = String(args.token);
      if (token.length === 0) throw new Error("sync token is empty");
      localStorage.setItem(TOKEN_KEY, token);
      return null;
    }
    case "sync_token_delete":
      localStorage.removeItem(TOKEN_KEY);
      return null;
    case "sync_e2e_key_read":
      return localStorage.getItem(E2E_KEY);
    case "sync_e2e_key_write": {
      const key = String(args.key);
      if (key.length === 0) throw new Error("encryption key is empty");
      localStorage.setItem(E2E_KEY, key);
      return null;
    }
    case "sync_e2e_key_delete":
      localStorage.removeItem(E2E_KEY);
      return null;
    case "outline_sync_read":
      return localStorage.getItem(SYNC_KEY + String(args.id));
    case "outline_sync_write":
      localStorage.setItem(SYNC_KEY + String(args.id), String(args.json));
      return null;
    case "outline_history_read":
      return localStorage.getItem(HISTORY_KEY + String(args.id));
    case "outline_history_write":
      localStorage.setItem(HISTORY_KEY + String(args.id), String(args.json));
      return null;
    case "sync_http":
      return browserSyncHttp(args);
    default:
      throw new Error(`browser fallback: unknown command "${cmd}"`);
  }
}

if (typeof window !== "undefined") {
  window.__startupMarks = browserMarks;
}
