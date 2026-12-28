import { readFile } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { createInterface } from "node:readline/promises";
import {
  createUser,
  findUserByUsername,
  listDevices,
  listUsers,
  revokeDeviceById,
  setUserPassword,
} from "./auth";
import { BlobStore } from "./blobs";
import { configFromEnv } from "./config";
import { PgDb } from "./db";
import { purgeExpired } from "./maintenance";
import { migrate } from "./migrations";
import { createApp } from "./app";

interface BunServerHandle {
  stop(closeActiveConnections?: boolean): void;
}

type BunServe = (options: {
  port: number;
  hostname: string;
  fetch: (request: Request) => Promise<Response> | Response;
}) => BunServerHandle;

function bunServe(): BunServe {
  const bun = (globalThis as unknown as { Bun?: { serve?: BunServe } }).Bun;
  if (!bun?.serve) throw new Error("this entrypoint requires the Bun runtime");
  return bun.serve.bind(bun);
}

function dataDir(): string {
  return resolve(process.env.AU_OUTLINE_DATA_DIR ?? "./data");
}

function databaseUrl(): string {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) throw new Error("DATABASE_URL is required");
  return url;
}

async function readPassword(provided: string | undefined, label: string): Promise<string> {
  if (provided) return provided;
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  try {
    return await rl.question(label);
  } finally {
    rl.close();
  }
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2",
};

const CSP =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data: blob:; font-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";

async function staticResponse(pathname: string, webDir: string): Promise<Response> {
  const root = resolve(webDir);
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return new Response("Bad request", { status: 400 });
  }
  const relative = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
  const candidate = resolve(join(root, relative));
  if (!candidate.startsWith(root + sep) && candidate !== root) {
    return new Response("Not found", { status: 404 });
  }
  let file = candidate;
  let bytes: Buffer;
  try {
    bytes = await readFile(file);
  } catch {
    if (extname(relative) !== "") return new Response("Not found", { status: 404 });
    file = join(root, "index.html");
    try {
      bytes = await readFile(file);
    } catch {
      return new Response("Web bundle not found", { status: 404 });
    }
  }
  const headers: Record<string, string> = {
    "content-type": MIME[extname(file).toLowerCase()] ?? "application/octet-stream",
    "x-content-type-options": "nosniff",
    "content-security-policy": CSP,
    "referrer-policy": "no-referrer",
    "x-frame-options": "DENY",
  };
  const body = new Uint8Array(bytes.byteLength);
  body.set(bytes);
  return new Response(body.buffer, { status: 200, headers });
}

async function runCli(args: string[]): Promise<boolean> {
  if (args[0] === "healthcheck") {
    const url = args[1] ?? `http://127.0.0.1:${process.env.AU_OUTLINE_PORT ?? "8787"}/api/health`;
    try {
      const res = await fetch(url);
      if (!res.ok) {
        console.error(`healthcheck failed: HTTP ${res.status}`);
        process.exitCode = 1;
      }
    } catch (error) {
      console.error(`healthcheck failed: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    }
    return true;
  }
  if (!["user", "devices", "purge"].includes(args[0] ?? "")) return false;

  const db = new PgDb(databaseUrl());
  const blobs = new BlobStore(join(dataDir(), "blobs"));
  try {
    await migrate(db);
    if (args[0] === "user") {
      const action = args[1];
      const username = args[2];
      if (!username) throw new Error("usage: au-outline-sync user <add|passwd|list> ...");
      if (action === "add") {
        const password = await readPassword(args[3], "Password: ");
        const user = await createUser(db, username, password);
        console.log(`created user ${user.username} (${user.id})`);
      } else if (action === "passwd") {
        const password = await readPassword(args[3], "New password: ");
        if (!(await setUserPassword(db, username, password))) throw new Error("user not found");
        console.log(`updated password for ${username}`);
      } else if (action === "list") {
        const users = await listUsers(db);
        for (const user of users) console.log(`${user.id} ${user.username}`);
      } else {
        throw new Error("usage: au-outline-sync user <add|passwd|list> ...");
      }
      return true;
    }
    if (args[0] === "devices") {
      const action = args[1];
      if (action === "list") {
        const username = args[2];
        if (!username) throw new Error("usage: au-outline-sync devices list <username>");
        const user = await findUserByUsername(db, username);
        if (!user) throw new Error("user not found");
        for (const device of await listDevices(db, user.id)) {
          console.log(
            `${device.id}\t${device.name}\tcreated=${new Date(device.createdAt).toISOString()}` +
              `${device.revokedAt ? `\trevoked=${new Date(device.revokedAt).toISOString()}` : ""}`,
          );
        }
      } else if (action === "revoke") {
        const id = args[2];
        if (!id) throw new Error("usage: au-outline-sync devices revoke <id>");
        if (!(await revokeDeviceById(db, id))) throw new Error("device not found");
        console.log(`revoked device ${id}`);
      } else {
        throw new Error("usage: au-outline-sync devices <list|revoke> ...");
      }
      return true;
    }
    if (args[0] === "purge") {
      const result = await purgeExpired(db, blobs);
      console.log(`purged ${result.outlines} outline(s), ${result.blobs} blob(s)`);
      return true;
    }
  } finally {
    await db.close();
  }
  return false;
}

async function main(): Promise<void> {
  if (await runCli(process.argv.slice(2))) return;
  const config = configFromEnv();
  const dir = dataDir();
  const blobs = new BlobStore(join(dir, "blobs"));
  const db = new PgDb(databaseUrl());
  await migrate(db);
  const app = createApp({ db, blobs, config });
  const webDir = resolve(process.env.AU_OUTLINE_WEB_DIR ?? "dist-web");
  const bind = process.env.AU_OUTLINE_BIND ?? "0.0.0.0:8787";
  const idx = bind.lastIndexOf(":");
  const hostname = idx > 0 ? bind.slice(0, idx) : "0.0.0.0";
  const port = idx > 0 ? Number(bind.slice(idx + 1)) : Number(process.env.AU_OUTLINE_PORT ?? "8787");
  if (!Number.isInteger(port) || port < 1) throw new Error(`invalid bind address: ${bind}`);
  const server = bunServe()({
    port,
    hostname,
    fetch: async (request: Request) => {
      const url = new URL(request.url);
      if (url.pathname.startsWith("/api/")) return app.fetch(request);
      return staticResponse(url.pathname, webDir);
    },
  });
  const timer = setInterval(() => {
    void purgeExpired(db, blobs).catch((error) => console.error("[purge]", error));
  }, 60 * 60 * 1000);
  console.log(`au-outline sync server listening on http://${hostname}:${port}`);
  const stop = () => {
    clearInterval(timer);
    server.stop();
    void db.close().finally(() => process.exit(0));
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
