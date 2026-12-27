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
    case "index_read":
      return localStorage.getItem(INDEX_KEY);
    case "index_write":
      localStorage.setItem(INDEX_KEY, String(args.json));
      return null;
    case "write_text_file":
      return null;
    default:
      throw new Error(`browser fallback: unknown command "${cmd}"`);
  }
}

if (typeof window !== "undefined") {
  window.__startupMarks = browserMarks;
}
