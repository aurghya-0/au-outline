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

const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

if (typeof window !== "undefined") {
  window.__startupMarks = browserMarks;
}

export async function invoke<T>(
  cmd: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  if (isTauri) return tauriInvoke<T>(cmd, args);
  return browserFallback(cmd, args) as T;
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
    default:
      throw new Error(`browser fallback: unknown command "${cmd}"`);
  }
}
