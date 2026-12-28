// Local HTTP wrapper around the Cloudflare Worker handler, backed by an
// in-memory R2 fake. Used by Playwright and manual Tauri smoke tests.
import http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { FakeD1 } from "../sync-worker/src/fake-d1";
import { FakeR2Bucket } from "../sync-worker/src/fake-r2";
import { handleFetch } from "../sync-worker/src/index";
import type { WorkerEnv } from "../sync-worker/src/index";

const port = Number(process.env.SYNC_TEST_PORT ?? "8787");
const origin = `http://127.0.0.1:${port}`;
const bucket = new FakeR2Bucket();
const db = new FakeD1();
const env: WorkerEnv = {
  BUCKET: bucket,
  DB: db,
  AUTH_TOKEN: process.env.SYNC_TEST_TOKEN ?? "test-token",
  USER_ID: process.env.SYNC_TEST_USER ?? "default",
  OAUTH_CLIENT_ID: "test-client-id",
  OAUTH_CLIENT_SECRET: "test-client-secret",
  OAUTH_STATE_SECRET: "test-state-secret",
  OAUTH_PROVIDER_URL: `${origin}/__fake-github`,
  OAUTH_API_URL: `${origin}/__fake-github-api`,
  PUBLIC_URL: origin,
};

const corsHeaders: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type, if-none-match",
  "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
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
    db.tokens.clear();
    db.devices.clear();
    send(res, 204, new Uint8Array(0));
    return;
  }
  if (url.startsWith("/__fake-github/login/oauth/authorize")) {
    const redirect = new URL(url, origin).searchParams.get("redirect_uri") ?? "";
    const state = new URL(url, origin).searchParams.get("state") ?? "";
    const target = new URL(redirect);
    target.searchParams.set("code", "test-oauth-code");
    target.searchParams.set("state", state);
    send(res, 302, new Uint8Array(0), { location: target.toString() });
    return;
  }
  if (url.startsWith("/__fake-github/login/oauth/access_token") && method === "POST") {
    await readBody(req);
    send(res, 200, JSON.stringify({ access_token: "test-gh-token" }), {
      "content-type": "application/json",
    });
    return;
  }
  if (url.startsWith("/__fake-github-api/user")) {
    send(res, 200, JSON.stringify({ id: 4242, login: "tester" }), {
      "content-type": "application/json",
    });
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
