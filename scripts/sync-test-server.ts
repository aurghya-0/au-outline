// Local first-party sync server for Playwright and manual Tauri smoke tests.
// Uses the same app/SQL code as production with an in-process PGlite database.
import http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../sync-server/src/app";
import { createUser } from "../sync-server/src/auth";
import { BlobStore } from "../sync-server/src/blobs";
import { migrate } from "../sync-server/src/migrations";
import { PGliteDb } from "../sync-server/src/pglite";

const port = Number(process.env.SYNC_TEST_PORT ?? "8787");
const origin = `http://localhost:${process.env.SYNC_TEST_WEB_PORT ?? "4173"}`;
const dataDir = await mkdtemp(join(tmpdir(), "au-outline-sync-test-"));
const blobDir = join(dataDir, "blobs");
await mkdir(blobDir, { recursive: true });
const db = new PGliteDb();
await migrate(db);
await createUser(db, "tester", "test-password");
const blobs = new BlobStore(blobDir);
const app = createApp({
  db,
  blobs,
  config: {
    publicUrl: origin,
    updateMaxBytes: 8 * 1024 * 1024,
    snapshotMaxBytes: 20 * 1024 * 1024,
  },
});

function readBody(req: IncomingMessage): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(new Uint8Array(Buffer.concat(chunks))));
    req.on("error", reject);
  });
}

function send(
  res: ServerResponse,
  status: number,
  body: string | Uint8Array | ArrayBuffer,
  headers: Record<string, string | string[]> = {},
): void {
  res.writeHead(status, headers);
  res.end(typeof body === "string" || body instanceof Uint8Array ? body : Buffer.from(body));
}

async function resetTestState(): Promise<void> {
  await db.query("TRUNCATE users CASCADE");
  await rm(blobDir, { recursive: true, force: true });
  await mkdir(blobDir, { recursive: true });
  await createUser(db, "tester", "test-password");
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const method = req.method ?? "GET";
  const rawUrl = req.url ?? "/";
  if (rawUrl === "/__reset" && method === "POST") {
    await resetTestState();
    send(res, 204, "");
    return;
  }
  if (rawUrl === "/__dump" && method === "GET") {
    const outlines = await db.query<{ id: string; user_id: string; cursor: string | number; deleted_at: string | number | null }>(
      "SELECT id, user_id, cursor, deleted_at FROM outlines ORDER BY user_id, id",
    );
    const updates = await db.query<{ outline_id: string; cursor: string | number; sha256: string; size: string | number }>(
      "SELECT outline_id, cursor, sha256, size FROM outline_updates ORDER BY outline_id, cursor",
    );
    const snapshots = await db.query<{ outline_id: string; cursor: string | number; sha256: string; size: string | number }>(
      "SELECT outline_id, cursor, sha256, size FROM snapshots ORDER BY outline_id",
    );
    const shas = new Set<string>([
      ...updates.rows.map((row) => row.sha256),
      ...snapshots.rows.map((row) => row.sha256),
    ]);
    const blobData: Record<string, string> = {};
    for (const sha of shas) {
      const bytes = await blobs.get(sha);
      blobData[sha] = Buffer.from(bytes).toString("base64");
    }
    send(
      res,
      200,
      JSON.stringify({
        outlines: outlines.rows.map((row) => ({
          id: row.id,
          userId: row.user_id,
          cursor: Number(row.cursor),
          deletedAt: row.deleted_at === null ? null : Number(row.deleted_at),
        })),
        updates: updates.rows.map((row) => ({
          outlineId: row.outline_id,
          cursor: Number(row.cursor),
          sha256: row.sha256,
          size: Number(row.size),
        })),
        snapshots: snapshots.rows.map((row) => ({
          outlineId: row.outline_id,
          cursor: Number(row.cursor),
          sha256: row.sha256,
          size: Number(row.size),
        })),
        blobs: blobData,
      }),
      { "content-type": "application/json" },
    );
    return;
  }
  const body = await readBody(req);
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (typeof value === "string") headers.set(name, value);
    else if (Array.isArray(value)) headers.set(name, value.join(", "));
  }
  const init: RequestInit = { method, headers };
  if (body.length > 0) {
    const copy = new Uint8Array(body.byteLength);
    copy.set(body);
    init.body = copy.buffer;
  }
  const request = new Request(`${origin}${rawUrl}`, init);
  const response = await app.fetch(request);
  const responseBody = new Uint8Array(await response.arrayBuffer());
  const responseHeaders: Record<string, string | string[]> = {};
  response.headers.forEach((value, key) => {
    if (key !== "set-cookie") responseHeaders[key] = value;
  });
  const setCookies =
    typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  if (setCookies.length > 0) responseHeaders["set-cookie"] = setCookies;
  send(res, response.status, responseBody, responseHeaders);
}

let activeRequests = 0;

function sendError(res: ServerResponse, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  send(res, 500, JSON.stringify({ error: message }), { "content-type": "application/json" });
}

const server = http.createServer((req, res) => {
  if (req.method === "POST" && req.url === "/__reset") {
    void (async () => {
      while (activeRequests > 0) await new Promise((resolve) => setTimeout(resolve, 10));
      await handle(req, res);
    })().catch((error: unknown) => sendError(res, error));
    return;
  }
  activeRequests++;
  handle(req, res)
    .catch((error: unknown) => sendError(res, error))
    .finally(() => {
      activeRequests--;
    });
});

server.listen(port, "127.0.0.1", () => {
  console.log(`sync test server listening on http://127.0.0.1:${port}`);
});

const stop = () => {
  server.close(() => {
    void db
      .close()
      .catch(() => {})
      .finally(() => {
        void rm(dataDir, { recursive: true, force: true }).finally(() => process.exit(0));
      });
  });
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
