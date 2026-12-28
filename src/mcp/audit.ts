import { appendFile, lstat, mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import type { ErrorDetails, Frontier } from "./codes";

const MAX_AUDIT_BYTES = 1024 * 1024;

export interface AuditClient {
  name: string;
  version: string;
}

export interface AuditEntry {
  timestamp: string;
  client: AuditClient | null;
  tool: string;
  outlineId: string | null;
  nodeIds: string[];
  frontier: Frontier | null;
  durationMs: number;
  outcome: "ok" | `error:${string}`;
  detail?: ErrorDetails;
}

function safeClient(client: AuditClient | null | undefined): AuditClient | null {
  if (!client) return null;
  return { name: client.name.slice(0, 80), version: client.version.slice(0, 40) };
}

/** Append one JSON line to `<dataDir>/mcp.log`, rotating at 1 MiB. Never logs text/secrets. */
export async function appendAudit(dataDir: string, entry: AuditEntry): Promise<void> {
  try {
    await mkdir(dataDir, { recursive: true, mode: 0o700 });
    const logPath = path.join(dataDir, "mcp.log");
    try {
      const info = await lstat(logPath);
      if (info.isSymbolicLink() || !info.isFile()) return;
      if (info.size >= MAX_AUDIT_BYTES) {
        const rotated = path.join(dataDir, "mcp.log.1");
        await rm(rotated, { force: true }).catch(() => {});
        await rename(logPath, rotated);
      }
    } catch {
      // Missing log file is the common first-write path.
    }
    const clean: AuditEntry = {
      ...entry,
      client: safeClient(entry.client),
      nodeIds: entry.nodeIds.slice(0, 200),
    };
    await appendFile(logPath, `${JSON.stringify(clean)}\n`, { encoding: "utf8", mode: 0o600 });
  } catch {
    // Audit logging must never break a mutation or leak a failure to the caller.
  }
}
