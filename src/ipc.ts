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

/** Native Tauri shell running on a phone/tablet (currently Android). */
export const isMobileApp =
  isTauri &&
  typeof navigator !== "undefined" &&
  /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

export async function invoke<T>(
  cmd: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  if (isTauri) return tauriInvoke<T>(cmd, args);
  if (cmd === "startup_mark") {
    const mark: StartupMark = {
      stage: String(args.stage),
      rustMs: Math.round(performance.now()),
      frontendMs:
        typeof args.frontendMs === "number" ? args.frontendMs : undefined,
    };
    browserMarks.push(mark);
    return mark.rustMs as T;
  }
  throw new Error(`browser fallback: unknown command "${cmd}"`);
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

if (typeof window !== "undefined") {
  window.__startupMarks = browserMarks;
}
