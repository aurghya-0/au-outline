import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { OutlineWriter } from "./writer";
import { FsOutlineStorage } from "./fsStorage";
import { BRIDGE_FILE } from "./bridgeClient";
import { LOCK_LEASE_MS, parseOutlineLock } from "./lock";
import { MCP_SERVER_VERSION } from "./version";
import { OutlineService } from "./service";
import { OutlineStore } from "../store/outlineStore";
import { openStore } from "../persistence";
import { readIndex } from "../persistence";
import {
  makeTempDataDir,
  writeIndexFile,
  writeOutlineFromStore,
} from "../../tests/mcp/fixture";

const cleanup: string[] = [];

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error("expected an array");
  return value.filter((item): item is string => typeof item === "string");
}

afterEach(async () => {
  while (cleanup.length > 0) await rm(cleanup.pop()!, { recursive: true, force: true });
});

async function snapshotTree(root: string): Promise<string> {
  const out: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const info = await stat(full);
      const rel = path.relative(root, full);
      out.push(`${rel}:${info.isDirectory() ? "dir" : info.size}`);
      if (entry.isDirectory()) await walk(full);
      else if (info.size < 2_000_000) out.push(Buffer.from(await readFile(full)).toString("base64"));
    }
  };
  await walk(root);
  return out.join("\n");
}

interface Fixture {
  dataDir: string;
  storage: FsOutlineStorage;
  writer: OutlineWriter;
  service: OutlineService;
  rootId: string;
}

async function fixture(options: { allowWrites?: boolean; readOnly?: boolean } = {}): Promise<Fixture> {
  const dataDir = await makeTempDataDir("au-mcp-writer-");
  cleanup.push(dataDir);
  const store = OutlineStore.create("Work");
  const rootId = store.insertNode({ parentId: null, text: "Root" })!;
  store.insertNode({ parentId: rootId, text: "Child" });
  await writeOutlineFromStore(dataDir, "work", store);
  store.close();
  await writeIndexFile(dataDir, [{ id: "work", title: "Work", updatedAt: 1_700_000_000_000 }]);
  await writeFile(
    path.join(dataDir, "settings.json"),
    JSON.stringify({
      version: 1,
      syncUrl: "https://secret.example/token",
      deviceId: "device-1",
      mcpAllowWrites: options.allowWrites ?? true,
    }),
  );
  const storage = new FsOutlineStorage(dataDir, { writable: true });
  const service = new OutlineService(storage, { now: () => new Date(2026, 11, 28, 10, 0, 0) });
  const writer = new OutlineWriter({
    storage,
    dataDir,
    forceReadOnly: options.readOnly,
    disableBridge: true,
    onChanged: (id) => service.invalidate(id),
  });
  return { dataDir, storage, writer, service, rootId };
}

async function readRows(dataDir: string, id = "work"): Promise<Array<[number, string]>> {
  const store = await openStore(id, new FsOutlineStorage(dataDir));
  try {
    return store.rows().map((row) => [row.depth, store.getText(row.id)]);
  } finally {
    store.close();
  }
}

describe("MCP writer opt-in and safety", () => {
  it("rejects writes by default and leaves the data tree untouched", async () => {
    const f = await fixture({ allowWrites: false });
    const before = await snapshotTree(f.dataDir);
    await expect(f.writer.execute("add_node", { outlineId: "work", parentId: null, text: "Nope" })).rejects.toMatchObject({
      code: "writes_disabled",
    });
    expect(await snapshotTree(f.dataDir)).toBe(before);
    f.service.close();
  });

  it("forces read-only with --read-only even when settings allow writes", async () => {
    const f = await fixture({ allowWrites: true, readOnly: true });
    await expect(f.writer.execute("add_node", { outlineId: "work", parentId: null, text: "Nope" })).rejects.toMatchObject({
      code: "writes_disabled",
    });
    f.service.close();
  });

  it("leaves files untouched for dry-run and version conflicts", async () => {
    const f = await fixture();
    const before = await snapshotTree(f.dataDir);
    const preview = await f.writer.execute("apply_edits", {
      outlineId: "work",
      edits: [{ op: "add_node", parentId: null, text: "Preview" }],
      dryRun: true,
    });
    expect(preview).toMatchObject({ dryRun: true, changedNodeIds: [expect.any(String)] });
    expect(await snapshotTree(f.dataDir)).toBe(before);

    await expect(
      f.writer.execute("add_node", {
        outlineId: "work",
        parentId: null,
        text: "Conflict",
        expectedVersion: { "1": 0 },
      }),
    ).rejects.toMatchObject({ code: "version_conflict" });
    expect(await snapshotTree(f.dataDir)).toBe(before);
    f.service.close();
  });

  it("reports validation and cycle errors without writing", async () => {
    const f = await fixture();
    const before = await snapshotTree(f.dataDir);
    await expect(
      f.writer.execute("move_node", {
        outlineId: "work",
        nodeId: f.rootId,
        targetId: f.rootId,
        position: "inside",
      }),
    ).rejects.toMatchObject({ code: "invalid_move" });
    await expect(
      f.writer.execute("set_node_status", {
        outlineId: "work",
        nodeId: "missing",
        status: "todo",
      }),
    ).rejects.toMatchObject({ code: "node_not_found" });
    await expect(
      f.writer.execute("apply_edits", {
        outlineId: "work",
        edits: Array.from({ length: 201 }, (_, i) => ({ op: "add_node", text: `n${i}` })),
      }),
    ).rejects.toMatchObject({ code: "invalid_argument" });
    expect(await snapshotTree(f.dataDir)).toBe(before);
    f.service.close();
  });
});

describe("MCP standalone writes", () => {
  it("creates, edits, renames, exports-visible state, and trashes outlines", async () => {
    const f = await fixture();
    const created = await f.writer.execute("create_outline", {
      title: "Agent Outline",
      markdown: "# Heading\n- One\n- Two",
    });
    const id = String(created.outlineId);
    expect(id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(created.created).toBe(true);
    expect(await readRows(f.dataDir, id)).toEqual([
      [0, "Heading"],
      [1, "One"],
      [1, "Two"],
    ]);
    expect((await readIndex(f.storage)).outlines.map((o) => o.title)).toEqual(["Work", "Agent Outline"]);

    const added = await f.writer.execute("add_node", { outlineId: id, parentId: null, text: "Tail" });
    expect(stringArray(added.changedNodeIds)).toHaveLength(1);
    const addedId = stringArray(added.createdNodeIds)[0]!;
    const addedText = await f.writer.execute("set_node_text", {
      outlineId: id,
      nodeId: addedId,
      text: "Tail edited",
    });
    expect(addedText.version).toBeTruthy();
    await f.writer.execute("set_node_status", {
      outlineId: id,
      nodeId: addedId,
      status: "doing",
    });
    const appended = await f.writer.execute("append_markdown", {
      outlineId: id,
      markdown: "- Appended\n  - Nested",
    });
    expect(stringArray(appended.changedNodeIds).length).toBeGreaterThanOrEqual(2);
    expect(await readRows(f.dataDir, id)).toContainEqual([0, "Appended"]);

    const stale = (await f.writer.execute("list_history", { outlineId: id })) as {
      checkpoints: Array<{ id: string }>;
    };
    expect(stale.checkpoints.length).toBeGreaterThan(0);

    const renamed = await f.writer.execute("rename_outline", { outlineId: id, title: "Renamed by agent" });
    expect(renamed.version).toBeTruthy();
    expect((await readIndex(f.storage)).outlines.find((o) => o.id === id)?.title).toBe("Renamed by agent");

    const deleted = await f.writer.execute("delete_outline", { outlineId: id });
    expect(deleted).toMatchObject({ deleted: true });
    const trashedTo = String(deleted.trashedTo);
    expect(trashedTo.startsWith("trash/")).toBe(true);
    expect((await readdir(f.dataDir)).includes("trash")).toBe(true);
    const idx = await readIndex(f.storage);
    expect(idx.outlines.some((o) => o.id === id)).toBe(false);
    expect(idx.hiddenRemoteIds).toContain(id);
    expect(await readRows(f.dataDir, "work")).toContainEqual([0, "Root"]);
    f.service.close();
  });

  it("applies a batch, checkpoints before first write, idempotency and restore", async () => {
    const f = await fixture();
    const before = await f.writer.execute("apply_edits", {
      outlineId: "work",
      edits: [
        { op: "add_node", parentId: null, text: "Batch A" },
        { op: "add_node", parentId: null, text: "Batch B" },
        { op: "set_node_text", nodeId: f.rootId, text: "Root edited" },
      ],
      idempotencyKey: "batch-1",
    });
    expect(before.changedNodeIds).toHaveLength(3);
    const once = await readRows(f.dataDir, "work");
    expect(once).toContainEqual([0, "Batch A"]);
    expect(once).toContainEqual([0, "Batch B"]);
    expect(once).toContainEqual([0, "Root edited"]);

    const retried = await f.writer.execute("apply_edits", {
      outlineId: "work",
      edits: [{ op: "add_node", parentId: null, text: "Batch A" }],
      idempotencyKey: "batch-1",
    });
    expect(retried.idempotent).toBe(true);
    expect(await readRows(f.dataDir, "work")).toEqual(once);

    const history = (await f.writer.execute("list_history", { outlineId: "work" })) as {
      checkpoints: Array<{ id: string; label: string }>;
    };
    expect(history.checkpoints.length).toBe(1);
    expect(history.checkpoints[0]!.label).toBe("Before MCP write");

    const restored = await f.writer.execute("restore_checkpoint", {
      outlineId: "work",
      checkpointId: history.checkpoints[0]!.id,
    });
    expect(restored.restoredCheckpointId).toBe(history.checkpoints[0]!.id);
    expect(await readRows(f.dataDir, "work")).toEqual([
      [0, "Root"],
      [1, "Child"],
    ]);
    expect(history.checkpoints.some((c) => c.label === "Before MCP write")).toBe(true);
    f.service.close();
  });

  it("supports expectedVersion success and rejects stale versions without mutation", async () => {
    const f = await fixture();
    const read = await f.service.getOutline({ outlineId: "work" });
    const version = read.version as Record<string, number>;
    const result = await f.writer.execute("add_node", {
      outlineId: "work",
      parentId: null,
      text: "Fresh",
      expectedVersion: version,
    });
    expect(result.version).not.toEqual(version);
    await expect(
      f.writer.execute("add_node", {
        outlineId: "work",
        parentId: null,
        text: "Stale",
        expectedVersion: version,
      }),
    ).rejects.toMatchObject({ code: "version_conflict", details: { currentVersion: expect.any(Object) } });
    const rows = await readRows(f.dataDir, "work");
    expect(rows.some((row) => row[1] === "Fresh")).toBe(true);
    expect(rows.some((row) => row[1] === "Stale")).toBe(false);
    f.service.close();
  });

  it("records a metadata-only audit log without note text or secrets", async () => {
    const f = await fixture();
    await f.writer.execute(
      "add_node",
      {
        outlineId: "work",
        parentId: null,
        text: "SUPER_SECRET_NOTE_TEXT",
      },
      { name: "vitest", version: "1.0.0" },
    );
    const log = await readFile(path.join(f.dataDir, "mcp.log"), "utf8");
    expect(log).not.toContain("SUPER_SECRET_NOTE_TEXT");
    expect(log).not.toContain("secret.example");
    const entry = JSON.parse(log.trim().split("\n").at(-1)!) as Record<string, unknown>;
    expect(entry).toMatchObject({
      tool: "add_node",
      outlineId: "work",
      outcome: "ok",
      client: { name: "vitest", version: "1.0.0" },
    });
    expect(Array.isArray(entry.nodeIds)).toBe(true);
    expect(entry.frontier).toBeTruthy();
    expect(typeof entry.durationMs).toBe("number");
    f.service.close();
  });
});

describe("MCP locks and live bridge routing", () => {
  async function writeLock(dataDir: string, id: string, patch: Record<string, unknown>): Promise<string> {
    const now = Date.now();
    const lock = {
      version: 1,
      outlineId: id,
      owner: "sidecar",
      pid: process.pid,
      token: "lock-token",
      acquiredAt: now,
      heartbeatAt: now,
      expiresAt: now + LOCK_LEASE_MS,
      ...patch,
    };
    const file = path.join(dataDir, "outlines", id, "outline.lock");
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(lock));
    return file;
  }

  it("returns outline_in_use for a live lock and recovers an expired lock", async () => {
    const f = await fixture();
    const lockFile = await writeLock(f.dataDir, "work", {});
    await expect(
      f.writer.execute("add_node", { outlineId: "work", parentId: null, text: "Blocked" }),
    ).rejects.toMatchObject({ code: "outline_in_use" });
    expect(parseOutlineLock(await readFile(lockFile, "utf8"))).not.toBeNull();

    await writeLock(f.dataDir, "work", { expiresAt: Date.now() - 1000 });
    const ok = await f.writer.execute("add_node", { outlineId: "work", parentId: null, text: "Recovered" });
    expect(ok.changedNodeIds).toHaveLength(1);
    await expect(readFile(lockFile, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    f.service.close();
  });

  it("refuses standalone fallback when the app holds the lock and no bridge is available", async () => {
    const f = await fixture();
    await writeLock(f.dataDir, "work", { owner: "app" });
    await expect(
      f.writer.execute("add_node", { outlineId: "work", parentId: null, text: "Blocked" }),
    ).rejects.toMatchObject({ code: "outline_in_use" });
    f.service.close();
  });

  it("routes locked-outline writes through the authenticated app bridge", async () => {
    const f = await fixture();
    const lockFile = await writeLock(f.dataDir, "work", { owner: "app" });
    let captured: { method?: string; url?: string; token?: string; body?: Record<string, unknown> } = {};
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      let raw = "";
      req.on("data", (chunk: Buffer) => {
        raw += chunk.toString();
      });
      req.on("end", () => {
        captured = {
          method: req.method,
          url: req.url,
          token: req.headers["x-au-bridge-token"] as string | undefined,
          body: JSON.parse(raw) as Record<string, unknown>,
        };
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            result: {
              outlineId: "work",
              tool: "add_node",
              version: { "99": 7 },
              changedNodeIds: ["bridge-node"],
              createdNodeIds: ["bridge-node"],
            },
          }),
        );
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    await writeFile(
      path.join(f.dataDir, BRIDGE_FILE),
      JSON.stringify({
        version: 1,
        port,
        token: "a".repeat(64),
        pid: process.pid,
        appVersion: MCP_SERVER_VERSION,
      }),
    );
    const snapshotBefore = await readFile(path.join(f.dataDir, "outlines", "work", "snap.loro"));
    const writer = new OutlineWriter({
      storage: f.storage,
      dataDir: f.dataDir,
      disableBridge: false,
      onChanged: (id) => f.service.invalidate(id),
    });
    try {
      const result = await writer.execute("add_node", {
        outlineId: "work",
        parentId: null,
        text: "Bridge text should not be logged",
      });
      expect(result).toMatchObject({ changedNodeIds: ["bridge-node"], version: { "99": 7 } });
      expect(captured.method).toBe("POST");
      expect(captured.url).toBe("/op");
      expect(captured.token).toBe("a".repeat(64));
      expect(captured.body).toMatchObject({
        operation: "add_node",
        args: { outlineId: "work", text: "Bridge text should not be logged" },
      });
      expect(await readFile(path.join(f.dataDir, "outlines", "work", "snap.loro"))).toEqual(snapshotBefore);
      const log = await readFile(path.join(f.dataDir, "mcp.log"), "utf8");
      expect(log).not.toContain("Bridge text should not be logged");
    } finally {
      server.close();
      await readFile(lockFile, "utf8").catch(() => {});
      f.service.close();
    }
  });

  it("fails loudly on a bridge version mismatch", async () => {
    const f = await fixture();
    const server = createServer((_req, res) => {
      res.writeHead(500);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    await writeFile(
      path.join(f.dataDir, BRIDGE_FILE),
      JSON.stringify({
        version: 1,
        port,
        token: "b".repeat(64),
        pid: process.pid,
        appVersion: "9.9.9",
      }),
    );
    const writer = new OutlineWriter({
      storage: f.storage,
      dataDir: f.dataDir,
      disableBridge: false,
    });
    try {
      await expect(
        writer.execute("create_outline", { title: "Mismatch" }),
      ).rejects.toMatchObject({ code: "version_mismatch" });
    } finally {
      server.close();
      f.service.close();
    }
  });
});

describe("lock parsing", () => {
  it("rejects corrupt lock files and detects live process pids", () => {
    expect(parseOutlineLock("not json")).toBeNull();
    expect(parseOutlineLock(JSON.stringify({ version: 2 }))).toBeNull();
    const lock = parseOutlineLock(
      JSON.stringify({
        version: 1,
        outlineId: "o",
        owner: "app",
        pid: process.pid,
        token: "t",
        acquiredAt: 1,
        heartbeatAt: 1,
        expiresAt: Date.now() + 10000,
      }),
    );
    expect(lock).not.toBeNull();
    expect(lock!.owner).toBe("app");
  });
});
