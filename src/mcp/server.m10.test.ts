import { rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolResultSchema, ResourceUpdatedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { createOutlineMcpServer } from "./server";
import { OutlineService } from "./service";
import { FsOutlineStorage } from "./fsStorage";
import { OutlineWriter } from "./writer";
import { OutlineStore } from "../store/outlineStore";
import { makeTempDataDir, writeIndexFile, writeOutlineFromStore } from "../../tests/mcp/fixture";

const cleanup: string[] = [];

afterEach(async () => {
  while (cleanup.length > 0) await rm(cleanup.pop()!, { recursive: true, force: true });
});

async function setup(allowWrites: boolean) {
  const dataDir = await makeTempDataDir("au-mcp-m10-");
  cleanup.push(dataDir);
  const store = OutlineStore.create("Agent Notes");
  const rootId = store.insertNode({ parentId: null, text: "Root" });
  await writeOutlineFromStore(dataDir, "work", store);
  store.close();
  await writeIndexFile(dataDir, [{ id: "work", title: "Agent Notes", updatedAt: 1_700_000_000_000 }]);
  await writeFile(
    path.join(dataDir, "settings.json"),
    JSON.stringify({ version: 1, syncUrl: "", deviceId: "d", mcpAllowWrites: allowWrites }),
  );
  const storage = new FsOutlineStorage(dataDir, { writable: true });
  const service = new OutlineService(storage);
  const writer = new OutlineWriter({
    storage,
    dataDir,
    disableBridge: true,
    onChanged: (id) => service.invalidate(id),
  });
  const server = createOutlineMcpServer(service, { writer });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "m10-test", version: "1.0.0" });
  await client.connect(clientTransport);
  return {
    dataDir,
    rootId,
    client,
    service,
    async close() {
      await client.close();
      await server.close();
      service.close();
    },
  };
}

async function call(client: Client, name: string, args: Record<string, unknown>) {
  return CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
}

describe("MCP M10 write tools", () => {
  it("registers write tools with accurate annotations", async () => {
    const ctx = await setup(false);
    try {
      const tools = (await ctx.client.listTools()).tools;
      const names = tools.map((t) => t.name);
      for (const expected of [
        "create_outline",
        "rename_outline",
        "delete_outline",
        "append_markdown",
        "add_node",
        "set_node_text",
        "set_node_status",
        "move_node",
        "delete_node",
        "apply_edits",
        "list_history",
        "restore_checkpoint",
      ]) {
        expect(names).toContain(expected);
      }
      const byName = new Map(tools.map((t) => [t.name, t]));
      expect(byName.get("add_node")?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
      expect(byName.get("delete_node")?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
      expect(byName.get("apply_edits")?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
      expect(names).toContain("list_outlines");
      expect(ctx.client.getServerCapabilities()?.resources).toMatchObject({ subscribe: true });
    } finally {
      await ctx.close();
    }
  });

  it("returns writes_disabled until opted in and then edits with expectedVersion", async () => {
    const ctx = await setup(false);
    try {
      const denied = await call(ctx.client, "add_node", { outlineId: "work", parentId: null, text: "Nope" });
      expect(denied.isError).toBe(true);
      expect(denied.structuredContent).toMatchObject({ error: { code: "writes_disabled" } });

      await writeFile(
        path.join(ctx.dataDir, "settings.json"),
        JSON.stringify({ version: 1, syncUrl: "", deviceId: "d", mcpAllowWrites: true }),
      );
      const read = await call(ctx.client, "get_outline", { outlineId: "work" });
      const version = read.structuredContent?.version;
      expect(typeof version).toBe("object");

      const added = await call(ctx.client, "add_node", {
        outlineId: "work",
        parentId: ctx.rootId,
        text: "Added by agent",
        expectedVersion: version,
      });
      expect(added.isError).not.toBe(true);
      const addedOut = added.structuredContent as { createdNodeIds?: string[]; version?: Record<string, number> };
      const addedId = addedOut.createdNodeIds?.[0];
      expect(typeof addedId).toBe("string");

      const stale = await call(ctx.client, "set_node_text", {
        outlineId: "work",
        nodeId: addedId,
        text: "Stale write",
        expectedVersion: version,
      });
      expect(stale.isError).toBe(true);
      expect(stale.structuredContent).toMatchObject({
        error: { code: "version_conflict", currentVersion: expect.any(Object) },
      });

      const fresh = await call(ctx.client, "set_node_text", {
        outlineId: "work",
        nodeId: addedId,
        text: "Updated by agent",
        expectedVersion: addedOut.version,
      });
      expect(fresh.isError).not.toBe(true);
      const node = await call(ctx.client, "get_node", { outlineId: "work", nodeId: addedId });
      expect(node.structuredContent).toMatchObject({ node: { text: "Updated by agent" } });
    } finally {
      await ctx.close();
    }
  });

  it("supports batch dry-run, idempotency and history restore through the MCP server", async () => {
    const ctx = await setup(true);
    try {
      const preview = await call(ctx.client, "apply_edits", {
        outlineId: "work",
        edits: [{ op: "add_node", parentId: null, text: "Previewed" }],
        dryRun: true,
      });
      expect(preview.isError).not.toBe(true);
      expect(preview.structuredContent).toMatchObject({ dryRun: true });
      expect((await call(ctx.client, "get_outline", { outlineId: "work" })).structuredContent).toMatchObject({
        totalRows: 1,
      });

      const batch = await call(ctx.client, "apply_edits", {
        outlineId: "work",
        edits: [
          { op: "add_node", parentId: null, text: "Batch 1" },
          { op: "add_node", parentId: null, text: "Batch 2" },
        ],
        idempotencyKey: "m10-batch",
      });
      expect(batch.isError).not.toBe(true);
      const retry = await call(ctx.client, "apply_edits", {
        outlineId: "work",
        edits: [{ op: "add_node", parentId: null, text: "Should not duplicate" }],
        idempotencyKey: "m10-batch",
      });
      expect(retry.structuredContent).toMatchObject({ idempotent: true });
      expect((await call(ctx.client, "get_outline", { outlineId: "work" })).structuredContent).toMatchObject({
        totalRows: 3,
      });

      const history = await call(ctx.client, "list_history", { outlineId: "work" });
      const checkpoints = (history.structuredContent as { checkpoints?: Array<{ id: string }> }).checkpoints ?? [];
      expect(checkpoints.length).toBeGreaterThan(0);
      const restored = await call(ctx.client, "restore_checkpoint", {
        outlineId: "work",
        checkpointId: checkpoints[0]!.id,
      });
      expect(restored.isError).not.toBe(true);
      expect((await call(ctx.client, "get_outline", { outlineId: "work" })).structuredContent).toMatchObject({
        totalRows: 1,
      });
    } finally {
      await ctx.close();
    }
  });

  it("creates, renames and trashes outlines via tools", async () => {
    const ctx = await setup(true);
    try {
      const created = await call(ctx.client, "create_outline", {
        title: "Fresh",
        markdown: "- One\n- Two",
      });
      expect(created.isError).not.toBe(true);
      const id = String(created.structuredContent?.outlineId);
      expect((await call(ctx.client, "get_outline", { outlineId: id })).structuredContent).toMatchObject({
        totalRows: 2,
      });
      expect((await call(ctx.client, "rename_outline", { outlineId: id, title: "Fresh Renamed" })).isError).not.toBe(true);
      expect((await call(ctx.client, "list_outlines", {})).structuredContent).toMatchObject({
        outlines: expect.arrayContaining([expect.objectContaining({ id, title: "Fresh Renamed" })]),
      });
      const deleted = await call(ctx.client, "delete_outline", { outlineId: id });
      expect(deleted.isError).not.toBe(true);
      expect(deleted.structuredContent).toMatchObject({ deleted: true, trashedTo: expect.stringContaining("trash/") });
    } finally {
      await ctx.close();
    }
  });

  it("emits resources/updated notifications for subscribed outline URIs after writes", async () => {
    const ctx = await setup(true);
    try {
      const updated = new Promise<string>((resolve) => {
        ctx.client.setNotificationHandler(ResourceUpdatedNotificationSchema, (notification) => {
          resolve(notification.params.uri);
        });
      });
      await ctx.client.subscribeResource({ uri: "outline://work" });
      const result = await call(ctx.client, "add_node", { outlineId: "work", parentId: null, text: "Notify" });
      expect(result.isError).not.toBe(true);
      await expect(updated).resolves.toBe("outline://work");
      await ctx.client.unsubscribeResource({ uri: "outline://work" });
    } finally {
      await ctx.close();
    }
  });
});
