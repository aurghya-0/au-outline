// Local HTTP wrapper around the Cloudflare Worker handler, backed by an
// in-memory R2 fake. Used by Playwright and manual Tauri smoke tests.
import http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { FakeR2Bucket } from "../sync-worker/src/fake-r2";
import { handleFetch } from "../sync-worker/src/index";
import type { WorkerEnv } from "../sync-worker/src/index";

const port = Number(process.env.SYNC_TEST_PORT ?? "8787");
const bucket = new FakeR2Bucket();
const env: WorkerEnv = {
  BUCKET: bucket,
  AUTH_TOKEN: process.env.SYNC_TEST_TOKEN ?? "test-token",
  USER_ID: process.env.SYNC_TEST_USER ?? "default",
};

const corsHeaders: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type, if-none-match",
  "access-control-allow-methods": "GET, PUT, DELETE, OPTIONS",
  "access-control-expose-headers": "etag",
};

function readBody(req: IncomingMessage): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(new Uint8Array(Buffer.concat(chunks))));
    req.on("error", reject);
  });
}

function send(res: ServerResponse, status: number, body: string | Uint8Array, headers: Record<string, string> = {}): void {
  res.writeHead(status, { ...headers, ...corsHeaders });
  res.end(body);
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const method = req.method ?? "GET";
  const url = req.url ?? "/";
  if (method === "OPTIONS") {
    send(res, 204, new Uint8Array(0));
    return;
  }
  if (url === "/health") {
    send(res, 200, "ok", { "content-type": "text/plain" });
    return;
  }
  if (url === "/__reset" && method === "POST") {
    bucket.objects.clear();
    send(res, 204, new Uint8Array(0));
    return;
  }
  if (url === "/__dump" && method === "GET") {
    send(
      res,
      200,
      JSON.stringify([...bucket.objects.keys()].sort()),
      { "content-type": "application/json" },
    );
    return;
  }

  const body = await readBody(req);
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (typeof value === "string") headers.set(name, value);
  }
  const init: RequestInit = { method, headers };
  if (body.length > 0) init.body = body as unknown as BodyInit;
  const request = new Request(`http://${req.headers.host ?? `localhost:${port}`}${url}`, init);
  const response = await handleFetch(request, env);
  const responseHeaders: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    responseHeaders[key] = value;
  });
  const bytes = new Uint8Array(await response.arrayBuffer());
  send(res, response.status, bytes, responseHeaders);
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    send(res, 500, JSON.stringify({ error: message }), { "content-type": "application/json" });
  });
});

server.listen(port, "127.0.0.1", () => {
  console.log(`sync test server listening on http://127.0.0.1:${port}`);
});

const stop = () => {
  server.close(() => process.exit(0));
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
