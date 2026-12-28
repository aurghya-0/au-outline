import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FsOutlineStorage } from "./fsStorage";
import { OutlineService } from "./service";
import { ToolError } from "./errors";
import { OutlineStore } from "../store/outlineStore";
import type { NodeId } from "../model/types";
import {
  makeTempDataDir,
  writeIndexFile,
  writeOutlineFromStore,
  writeOutlineWithLogUpdates,
} from "../../tests/mcp/fixture";

const NOW = () => new Date(2026, 11, 27, 10, 0, 0);

interface WorkFixture {
  dataDir: string;
  ids: { projects: NodeId; alpha: NodeId; gamma: NodeId; reference: NodeId; later: NodeId };
  service: OutlineService;
}

async function snapshotTree(root: string): Promise<string> {
  const out: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const info = await stat(full);
      out.push(`${path.relative(root, full)}:${info.size}:${info.mtimeMs}`);
      if (entry.isDirectory()) await walk(full);
    }
  };
  await walk(root);
  return out.join("\n");
}

async function makeWorkFixture(): Promise<WorkFixture> {
  const dataDir = await makeTempDataDir("au-mcp-service-");
  let ids: WorkFixture["ids"] = {
    projects: "",
    alpha: "",
    gamma: "",
    reference: "",
    later: "",
  };
  const work = await writeOutlineWithLogUpdates(
    dataDir,
    "work",
    "Work",
    (store) => {
      ids.projects = store.insertNode({ parentId: null, text: "Projects #work" })!;
      store.setStatus(ids.projects, "todo");
      ids.alpha = store.insertNode({ parentId: ids.projects, text: "Alpha **bold** !tomorrow 9am" })!;
      store.setStatus(ids.alpha, "doing");
      ids.gamma = store.insertNode({ parentId: ids.projects, text: "Gamma #home" })!;
      store.setStatus(ids.gamma, "done");
      ids.reference = store.insertNode({
        parentId: null,
        text: `Reference ((${ids.projects}|the target))`,
      })!;
    },
    [
      {
        apply(store) {
          ids.later = store.insertNode({ parentId: null, text: "Later root" })!;
        },
      },
    ],
  );
  work.close();
  // Mark work as synced; life remains local-only.
  await mkdir(path.join(dataDir, "outlines", "work"), { recursive: true });
  await writeFile(path.join(dataDir, "outlines", "work", "sync.json"), "{\"version\":1}");

  const life = OutlineStore.create("Life");
  life.insertNode({ parentId: null, text: "Buy milk #home" });
  life.insertNode({ parentId: null, text: "Today !today 10:00" });
  await writeOutlineFromStore(dataDir, "life", life);
  life.close();

  const long = OutlineStore.create("Long Outline");
  long.insertNode({ parentId: null, text: "x".repeat(60_000) });
  for (let i = 0; i < 40; i++) long.insertNode({ parentId: null, text: `row ${i} ${"y".repeat(200)}` });
  await writeOutlineFromStore(dataDir, "long", long);
  long.close();

  await writeIndexFile(dataDir, [
    { id: "work", title: "Work", updatedAt: 1_700_000_000_001 },
    { id: "life", title: "Life", updatedAt: 1_700_000_000_002 },
    { id: "long", title: "Long Outline", updatedAt: 1_700_000_000_003 },
  ]);
  const storage = new FsOutlineStorage(dataDir);
  const service = new OutlineService(storage, { now: NOW });
  return { dataDir, ids, service };
}

afterEach(() => {
  // Services are closed in each test/finally; temp dirs are small and cleaned by OS temp cleanup.
});

describe("OutlineService read-only tools", () => {
  it("lists outlines with node counts and local-only markers", async () => {
    const { service } = await makeWorkFixture();
    try {
      const { outlines } = await service.listOutlines();
      expect(outlines).toEqual([
        { id: "work", title: "Work", updatedAt: 1_700_000_000_001, nodeCount: 5, localOnly: false },
        { id: "life", title: "Life", updatedAt: 1_700_000_000_002, nodeCount: 2, localOnly: true },
        { id: "long", title: "Long Outline", updatedAt: 1_700_000_000_003, nodeCount: 41, localOnly: true },
      ]);
    } finally {
      service.close();
    }
  });

  it("paginates outline rows with stable cursors and replays log updates", async () => {
    const { service, ids } = await makeWorkFixture();
    try {
      const first = await service.getOutline({ outlineId: "work", limit: 2 });
      expect(first.outline).toMatchObject({ id: "work", title: "Work", nodeCount: 5, localOnly: false });
      expect(first.rows).toMatchObject([
        { id: ids.projects, parentId: null, depth: 0, status: "todo", text: "Projects #work" },
        { id: ids.alpha, parentId: ids.projects, depth: 1, status: "doing", text: "Alpha **bold** !tomorrow 9am" },
      ]);
      expect(first.hasMore).toBe(true);
      expect(first.totalRows).toBe(5);
      const second = await service.getOutline({ outlineId: "work", limit: 2, cursor: first.nextCursor as string });
      expect(second.rows).toMatchObject([
        { id: ids.gamma, depth: 1, status: "done" },
        { id: ids.reference, depth: 0, status: null },
      ]);
      const third = await service.getOutline({ outlineId: "work", limit: 2, cursor: second.nextCursor as string });
      expect(third.rows).toMatchObject([{ id: ids.later, text: "Later root" }]);
      expect(third.hasMore).toBe(false);
      expect(third.nextCursor).toBeNull();
      await expect(
        service.getOutline({ outlineId: "life", cursor: first.nextCursor as string }),
      ).rejects.toMatchObject({ code: "invalid_cursor" });
      await expect(service.getOutline({ outlineId: "work", cursor: "not-a-cursor" })).rejects.toMatchObject({
        code: "invalid_cursor",
      });
    } finally {
      service.close();
    }
  });

  it("supports subtree root and maxDepth without applying desktop collapse state", async () => {
    const { service, ids } = await makeWorkFixture();
    try {
      const subtree = await service.getOutline({ outlineId: "work", rootId: ids.projects });
      expect(subtree.rows).toMatchObject([
        { id: ids.projects, depth: 0 },
        { id: ids.alpha, depth: 1 },
        { id: ids.gamma, depth: 1 },
      ]);
      expect(subtree.totalRows).toBe(3);
      const shallow = await service.getOutline({ outlineId: "work", rootId: ids.projects, maxDepth: 0 });
      expect(shallow.rows).toMatchObject([{ id: ids.projects, depth: 0 }]);
      const crossRootCursor = subtree.nextCursor;
      expect(crossRootCursor).toBeNull();
      await expect(
        service.getOutline({ outlineId: "work", rootId: ids.projects, maxDepth: 0, cursor: shallow.nextCursor as string }),
      ).resolves.toMatchObject({ rows: [{ id: ids.projects }] });
      await expect(service.getOutline({ outlineId: "work", rootId: "missing" })).rejects.toMatchObject({
        code: "node_not_found",
      });
    } finally {
      service.close();
    }
  });

  it("caps response bytes, truncates long text, and validates limits", async () => {
    const { service } = await makeWorkFixture();
    try {
      const page = await service.getOutline({ outlineId: "long", limit: 1000, maxBytes: 16384 });
      expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(16384);
      expect(page.hasMore).toBe(true);
      const rows = page.rows as Array<{ text: string; textTruncated?: boolean }>;
      expect(rows).toHaveLength(1);
      expect(rows[0]!.textTruncated).toBe(true);
      expect(rows[0]!.text.length).toBeLessThan(60_000);
      expect((page.warnings as string[]).join(" ")).toContain("byte cap");
      await expect(service.getOutline({ outlineId: "work", limit: 0 })).rejects.toMatchObject({
        code: "invalid_argument",
      });
      await expect(service.getOutline({ outlineId: "work", maxBytes: 100 })).rejects.toMatchObject({
        code: "invalid_argument",
      });
    } finally {
      service.close();
    }
  });

  it("returns structured outline/node errors and enforces node caps", async () => {
    const { dataDir } = await makeWorkFixture();
    const service = new OutlineService(new FsOutlineStorage(dataDir), { now: NOW, maxNodes: 3 });
    try {
      await expect(service.getOutline({ outlineId: "nope" })).rejects.toMatchObject({ code: "outline_not_found" });
      await expect(service.getOutline({ outlineId: "../escape" })).rejects.toMatchObject({
        code: "invalid_outline_id",
      });
      await expect(service.getOutline({ outlineId: "work" })).rejects.toMatchObject({ code: "outline_too_large" });
      const list = await service.listOutlines();
      expect(list.outlines.find((o) => o.id === "work")?.nodeCount).toBe(5);
    } finally {
      service.close();
    }
  });

  it("gets one node with status, tags, ancestors, children and backlinks", async () => {
    const { service, ids } = await makeWorkFixture();
    try {
      const result = await service.getNode({ outlineId: "work", nodeId: ids.projects });
      expect(result).toMatchObject({
        outlineId: "work",
        node: {
          id: ids.projects,
          parentId: null,
          depth: 0,
          text: "Projects #work",
          status: "todo",
          tags: ["work"],
          ancestors: [],
          children: [
            { id: ids.alpha, status: "doing" },
            { id: ids.gamma, status: "done", text: "Gamma #home" },
          ],
        },
      });
      expect((result.node as { backlinks: Array<{ id: string; text: string }> }).backlinks).toEqual([
        { id: ids.reference, text: `Reference ((${ids.projects}|the target))` },
      ]);
      const child = await service.getNode({ outlineId: "work", nodeId: ids.alpha });
      expect((child.node as { ancestors: Array<{ id: string }> }).ancestors).toEqual([
        { id: ids.projects, text: "Projects #work" },
      ]);
      await expect(service.getNode({ outlineId: "work", nodeId: "missing" })).rejects.toMatchObject({
        code: "node_not_found",
      });
    } finally {
      service.close();
    }
  });

  it("searches across outlines with filters, pagination and disk invalidation", async () => {
    const { service, dataDir } = await makeWorkFixture();
    try {
      const alpha = await service.searchOutlines({ query: "Alpha" });
      expect(alpha.hits).toMatchObject([
        {
          outlineId: "work",
          outlineTitle: "Work",
          nodeId: expect.any(String),
          depth: 1,
          breadcrumb: ["Projects #work"],
          matchIndex: 0,
          matchLength: 5,
        },
      ]);
      const tag = await service.searchOutlines({ query: "tag:work" });
      expect(tag.hits).toHaveLength(1);
      expect((tag.hits as Array<{ text: string }>)[0]!.text).toContain("Projects");
      const doing = await service.searchOutlines({ query: "status:doing" });
      expect((doing.hits as Array<{ text: string }>)[0]!.text).toContain("Alpha");
      const reminder = await service.searchOutlines({ query: "has:reminder" });
      expect((reminder.hits as Array<Record<string, unknown>>).map((h) => h.outlineId)).toEqual(["work", "life"]);
      const dueToday = await service.searchOutlines({ query: "due:today" });
      expect((dueToday.hits as Array<Record<string, unknown>>).map((h) => h.outlineId)).toEqual(["life"]);
      const dueTomorrow = await service.searchOutlines({ query: "due:tomorrow" });
      expect((dueTomorrow.hits as Array<Record<string, unknown>>).map((h) => h.outlineId)).toEqual(["work"]);

      const page1 = await service.searchOutlines({ query: "row", limit: 1 });
      expect(page1.hits).toHaveLength(1);
      expect(page1.hasMore).toBe(true);
      const page2 = await service.searchOutlines({ query: "row", limit: 1, cursor: page1.nextCursor as string });
      expect(page2.hits).toHaveLength(1);
      expect((page2.hits as Array<{ text: string }>)[0]!.text).not.toBe(
        (page1.hits as Array<{ text: string }>)[0]!.text,
      );
      await expect(service.searchOutlines({ query: "row", cursor: "bad" })).rejects.toMatchObject({
        code: "invalid_cursor",
      });

      // Replace the life snapshot on disk; cached search docs must refresh.
      const updated = OutlineStore.create("Life");
      updated.insertNode({ parentId: null, text: "Buy oats #home" });
      await writeOutlineFromStore(dataDir, "life", updated);
      updated.close();
      const oats = await service.searchOutlines({ query: "oats" });
      expect((oats.hits as Array<Record<string, unknown>>).map((h) => h.outlineId)).toEqual(["life"]);
      const milk = await service.searchOutlines({ query: "milk" });
      expect(milk.hits).toHaveLength(0);
    } finally {
      service.close();
    }
  });

  it("exports markdown, OPML and JSON with matching caps and validates formats", async () => {
    const { service, dataDir } = await makeWorkFixture();
    try {
      const md = await service.exportOutline({ outlineId: "work", format: "markdown" });
      expect(md.content).toContain("- Projects #work");
      expect(md.content).toContain("  - Alpha **bold** !tomorrow 9am");
      const opml = await service.exportOutline({ outlineId: "work", format: "opml" });
      expect(opml.content).toContain("<title>Work</title>");
      expect(opml.content).toContain('<outline text="Projects #work">');
      const json = await service.exportOutline({ outlineId: "work", format: "json" });
      const parsed = JSON.parse(json.content as string) as { kind: string; version: number; title: string; nodes: unknown[] };
      expect(parsed).toMatchObject({ kind: "au-outline/export", version: 1, title: "Work" });
      expect(parsed.nodes).toHaveLength(3);
      await expect(service.exportOutline({ outlineId: "work", format: "pdf" })).rejects.toMatchObject({
        code: "unsupported_format",
      });
      // Exceeding the 5 MB export cap is reported as outline_too_large.
      const huge = OutlineStore.create("Huge");
      huge.insertNode({ parentId: null, text: "z".repeat(5 * 1024 * 1024 + 100) });
      await writeOutlineFromStore(dataDir, "huge", huge);
      huge.close();
      await writeIndexFile(dataDir, [
        { id: "work", title: "Work" },
        { id: "huge", title: "Huge" },
      ]);
      await expect(service.exportOutline({ outlineId: "huge", format: "markdown" })).rejects.toMatchObject({
        code: "outline_too_large",
      });
    } finally {
      service.close();
    }
  });

  it("reads outline and node resources as Markdown snapshots", async () => {
    const { service, ids } = await makeWorkFixture();
    try {
      const resources = await service.listResourceMetadata();
      expect(resources.map((r) => r.uri)).toEqual([
        "outline://work",
        "outline://life",
        "outline://long",
      ]);
      expect(resources[0]).toMatchObject({ name: "Work", mimeType: "text/markdown" });
      expect(await service.readOutlineResource("work")).toContain("# Work\n\n- Projects #work");
      const nodeMd = await service.readNodeResource("work", ids.projects);
      expect(nodeMd).toContain("- Projects #work");
      expect(nodeMd).toContain("  - Alpha **bold** !tomorrow 9am");
      expect(nodeMd).not.toContain("Reference");
      await expect(service.readOutlineResource("missing")).rejects.toMatchObject({ code: "outline_not_found" });
      await expect(service.readNodeResource("work", "missing")).rejects.toMatchObject({ code: "node_not_found" });
    } finally {
      service.close();
    }
  });

  it("never modifies files on disk while reading", async () => {
    const { service, dataDir, ids } = await makeWorkFixture();
    const before = await snapshotTree(dataDir);
    const indexBefore = await readFile(path.join(dataDir, "index.json"));
    try {
      await service.listOutlines();
      await service.getOutline({ outlineId: "work", limit: 3 });
      await service.getNode({ outlineId: "work", nodeId: ids.projects });
      await service.searchOutlines({ query: "Alpha" });
      await service.exportOutline({ outlineId: "work", format: "markdown" });
      await service.readOutlineResource("work");
      await service.readNodeResource("work", ids.projects);
    } finally {
      service.close();
    }
    expect(await snapshotTree(dataDir)).toBe(before);
    expect(await readFile(path.join(dataDir, "index.json"))).toEqual(indexBefore);
  });
});

describe("OutlineService validation and cursor helpers", () => {
  it("exposes friendly ToolError codes for invalid arguments", async () => {
    const { service } = await makeWorkFixture();
    try {
      for (const call of [
        () => service.getOutline({ outlineId: "work", maxDepth: 201 }),
        () => service.getOutline({ outlineId: "work", maxDepth: 1.5 }),
        () => service.searchOutlines({ query: "x", limit: 500 }),
      ]) {
        await expect(call()).rejects.toBeInstanceOf(ToolError);
      }
    } finally {
      service.close();
    }
  });
});
