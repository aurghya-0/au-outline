// Starts a disposable Postgres container plus the Go sync server for Playwright.
// Requires Docker and the Go toolchain (both are present in CI and local dev).
import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.SYNC_TEST_PORT ?? "8787");
const WEB_PORT = Number(process.env.SYNC_TEST_WEB_PORT ?? "4173");
const WEB_ORIGIN = `http://localhost:${WEB_PORT}`;
const PG_CONTAINER = "au-outline-pg-e2e";
const PG_PASSWORD = "e2e-password";
const PG_DB = "au_outline_e2e";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function run(command: string, args: string[], cwd = ROOT): string {
  const result = spawnSync(command, args, { cwd, encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed (${result.status}):\n${result.stdout}\n${result.stderr}`,
    );
  }
  return result.stdout.trim();
}

async function waitFor<T>(what: string, fn: () => Promise<T | null> | T | null, timeoutMs = 60_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(250);
  }
}

let pgStarted = false;
let server: ReturnType<typeof spawn> | null = null;
let dataDir: string | null = null;
let cleaned = false;

async function cleanup(): Promise<void> {
  if (cleaned) return;
  cleaned = true;
  if (server && server.exitCode === null) {
    server.kill();
    await sleep(200);
    if (server.exitCode === null) server.kill("SIGKILL");
  }
  if (pgStarted) {
    spawnSync("docker", ["rm", "-f", PG_CONTAINER], { encoding: "utf8" });
    pgStarted = false;
  }
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true }).catch(() => {});
    dataDir = null;
  }
}

async function main(): Promise<void> {
  process.on("SIGINT", () => void cleanup().finally(() => process.exit(0)));
  process.on("SIGTERM", () => void cleanup().finally(() => process.exit(0)));

  spawnSync("docker", ["rm", "-f", PG_CONTAINER], { encoding: "utf8" });
  run("docker", [
    "run",
    "--rm",
    "-d",
    "--name",
    PG_CONTAINER,
    "-e",
    `POSTGRES_PASSWORD=${PG_PASSWORD}`,
    "-e",
    `POSTGRES_DB=${PG_DB}`,
    "-p",
    "127.0.0.1::5432",
    "postgres:17-alpine",
  ]);
  pgStarted = true;

  await waitFor("Postgres readiness", () => {
    const result = spawnSync(
      "docker",
      ["exec", PG_CONTAINER, "pg_isready", "-U", "postgres", "-d", PG_DB],
      { encoding: "utf8" },
    );
    return result.status === 0 ? true : null;
  });

  const portMapping = run("docker", ["port", PG_CONTAINER, "5432/tcp"]);
  const hostPort = portMapping.split(":").pop()?.trim();
  if (!hostPort) throw new Error(`could not parse Postgres port from "${portMapping}"`);
  const databaseUrl = `postgres://postgres:${PG_PASSWORD}@127.0.0.1:${hostPort}/${PG_DB}?sslmode=disable`;

  const exeSuffix = process.platform === "win32" ? ".exe" : "";
  const binary = join(ROOT, "test-results", `au-outline-sync-e2e${exeSuffix}`);
  await mkdir(dirname(binary), { recursive: true });
  console.log("[sync-test] building Go server…");
  run("go", ["build", "-o", binary, "./cmd/au-outline-sync"], join(ROOT, "sync-server"));

  dataDir = await mkdtemp(join(tmpdir(), "au-outline-sync-test-"));
  server = spawn(binary, [], {
    cwd: ROOT,
    stdio: "inherit",
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl,
      AU_OUTLINE_DATA_DIR: dataDir,
      AU_OUTLINE_WEB_DIR: join(ROOT, "dist-web"),
      AU_OUTLINE_LISTEN: `127.0.0.1:${PORT}`,
      AU_OUTLINE_PUBLIC_URL: WEB_ORIGIN,
      AU_OUTLINE_SIGNUP: "open",
      AU_OUTLINE_TEST_MODE: "1",
      AU_OUTLINE_TRUST_PROXY: "0",
    },
  });
  server.on("exit", (code) => {
    if (code !== null && code !== 0) {
      console.error(`[sync-test] Go server exited with code ${code}`);
      void cleanup().finally(() => process.exit(code ?? 1));
    }
  });

  await waitFor(
    "Go sync server health",
    async () => {
      if (server?.exitCode !== null && server?.exitCode !== undefined) {
        throw new Error(`Go sync server exited early with code ${server.exitCode}`);
      }
      try {
        const res = await fetch(`http://127.0.0.1:${PORT}/api/health`);
        return res.ok ? true : null;
      } catch {
        return null;
      }
    },
    60_000,
  );
  console.log(`[sync-test] Go server listening on http://127.0.0.1:${PORT}`);
}

main().catch(async (error) => {
  console.error(error);
  await cleanup();
  process.exit(1);
});
