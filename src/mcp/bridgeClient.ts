import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { processAlive } from "./lock";
import { WriteError } from "./codes";
import type { ErrorDetails } from "./codes";
import { MCP_SERVER_VERSION } from "./version";

export const BRIDGE_FILE = "mcp-bridge.json";
const MAX_BRIDGE_FILE_BYTES = 64 * 1024;

export interface BridgeFile {
  version: number;
  port: number;
  token: string;
  pid: number;
  startedAt?: number;
  appVersion?: string;
}

export function parseBridgeFile(raw: string): BridgeFile | null {
  try {
    const data = JSON.parse(raw) as Partial<BridgeFile>;
    if (
      data.version !== 1 ||
      typeof data.port !== "number" ||
      !Number.isInteger(data.port) ||
      data.port < 1 ||
      data.port > 65535 ||
      typeof data.token !== "string" ||
      data.token.length < 32 ||
      typeof data.pid !== "number"
    ) {
      return null;
    }
    return {
      version: 1,
      port: data.port,
      token: data.token,
      pid: data.pid,
      startedAt: data.startedAt,
      appVersion: typeof data.appVersion === "string" ? data.appVersion : undefined,
    };
  } catch {
    return null;
  }
}

export async function readBridgeFile(dataDir: string): Promise<BridgeFile | null> {
  const file = path.join(path.resolve(dataDir), BRIDGE_FILE);
  try {
    const info = await lstat(file);
    if (info.isSymbolicLink() || !info.isFile() || info.size > MAX_BRIDGE_FILE_BYTES) return null;
    const parsed = parseBridgeFile(await readFile(file, "utf8"));
    if (!parsed) return null;
    if (parsed.pid === process.pid) return parsed;
    return processAlive(parsed.pid) ? parsed : null;
  } catch {
    return null;
  }
}

export interface BridgeResponse {
  ok: boolean;
  result?: unknown;
  error?: { code?: string; message?: string; [key: string]: unknown };
}

/** POST one operation to the running app's loopback bridge. */
export async function callBridge(
  dataDir: string,
  operation: string,
  args: Record<string, unknown>,
  timeoutMs = 30_000,
): Promise<unknown> {
  const bridge = await readBridgeFile(dataDir);
  if (!bridge) throw new WriteError("bridge_unavailable", "The au-outline app bridge is not available");
  if (bridge.appVersion && bridge.appVersion !== MCP_SERVER_VERSION) {
    throw new WriteError(
      "version_mismatch",
      `App bridge version ${bridge.appVersion} does not match sidecar ${MCP_SERVER_VERSION}; update the app and au-outline-mcp sidecar together`,
    );
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`http://127.0.0.1:${bridge.port}/op`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-au-bridge-token": bridge.token,
      },
      body: JSON.stringify({ operation, args }),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new WriteError(
        "bridge_unavailable",
        response.status === 401 ? "The app bridge rejected the token" : `The app bridge returned HTTP ${response.status}`,
      );
    }
    const payload = (await response.json()) as BridgeResponse;
    if (!payload || typeof payload !== "object") {
      throw new WriteError("bridge_unavailable", "The app bridge returned an invalid response");
    }
    if (!payload.ok) {
      const code = typeof payload.error?.code === "string" ? payload.error.code : "storage_error";
      const message = typeof payload.error?.message === "string" ? payload.error.message : "Bridge operation failed";
      const details: ErrorDetails = {};
      for (const [key, value] of Object.entries(payload.error ?? {})) {
        if (key !== "code" && key !== "message") details[key] = value;
      }
      throw new WriteError(code as WriteError["code"], message, Object.keys(details).length ? details : undefined);
    }
    return payload.result;
  } catch (error) {
    if (error instanceof WriteError) throw error;
    const aborted = error instanceof Error && error.name === "AbortError";
    throw new WriteError(
      aborted ? "bridge_unavailable" : "outline_in_use",
      aborted ? "The app bridge timed out" : "The au-outline app bridge is unreachable",
    );
  } finally {
    clearTimeout(timer);
  }
}
