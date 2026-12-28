import { spawnSync } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { createOutlineMcpServer, MCP_SERVER_NAME, MCP_SERVER_VERSION } from "./server";
import { OutlineService } from "./service";
import { FsOutlineStorage } from "./fsStorage";
import { OutlineStore } from "../store/outlineStore";
import {
  MCP_CLIENTS,
  detectLaunchCommand,
  generateClientConfig,
  parseClient,
} from "./config";
import { makeTempDataDir, writeIndexFile, writeOutlineWithLogUpdates } from "../../tests/mcp/fixture";

const dirs: string[] = [];

afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

async function demoFixture(): Promise<{ dataDir: string; projectId: string; childId: string }> {
  const dataDir = await makeTempDataDir("au-mcp-server-");
  dirs.push(dataDir);
  let projectId = "";
  let childId = "";
  const store = await writeOutlineWithLogUpdates(dataDir, "demo", "Demo", (s) => {
    projectId = s.insertNode({ parentId: null, text: "Project #demo !today" })!;
    s.setStatus(projectId, "todo");
    childId = s.insertNode({ parentId: projectId, text: "Child **bold**" })!;
    s.insertNode({ parentId: null, text: "((" + projectId + "))" });
  }, []);
  store.close();
  await writeIndexFile(dataDir, [{ id: "demo", title: "Demo" }]);
  // Add a second log-based outline for list_outlines coverage.
  const second = OutlineStore.create("Second");
  second.insertNode({ parentId: null, text: "Other" });
  const dir = path.join(dataDir, "outlines", "second");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "snap.loro"), second.save());
  second.close();
  await writeIndexFile(dataDir, [
    { id: "demo", title: "Demo" },
    { id: "second", title: "Second" },
  ]);
  return { dataDir, projectId, childId };
}

async function callTool(client: Client, params: Parameters<Client["callTool"]>[0]) {
  return CallToolResultSchema.parse(await client.callTool(params));
}

async function connectInMemory(dataDir: string) {
  const service = new OutlineService(new FsOutlineStorage(dataDir), {
    now: () => new Date(2026, 11, 27, 10, 0, 0),
  });
  const server = createOutlineMcpServer(service);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await client.connect(clientTransport);
  return {
    client,
    service,
    async close() {
      await client.close();
      await server.close();
      service.close();
    },
  };
}

describe("MCP protocol and read-only tools", () => {
  it("initializes with tools and resources capabilities", async () => {
    const { dataDir } = await demoFixture();
    const ctx = await connectInMemory(dataDir);
    try {
      expect(ctx.client.getServerVersion()).toEqual({ name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION });
      expect(ctx.client.getServerCapabilities()).toMatchObject({
        tools: {},
        resources: {},
      });
      const instructions = ctx.client.getInstructions();
      expect(instructions).toContain("Read-only");
      expect(instructions).toContain("outline://");
    } finally {
      await ctx.close();
    }
  });

  it("lists all read-only tools with safe annotations", async () => {
    const { dataDir } = await demoFixture();
    const ctx = await connectInMemory(dataDir);
    try {
      const { tools } = await ctx.client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual([
        "export_outline",
        "get_node",
        "get_outline",
        "list_outlines",
        "search_outlines",
      ]);
      for (const tool of tools) {
        expect(tool.annotations).toMatchObject({
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        });
      }
    } finally {
      await ctx.close();
    }
  });

  it("calls every tool and returns structured content plus JSON text", async () => {
    const { dataDir, projectId, childId } = await demoFixture();
    const ctx = await connectInMemory(dataDir);
    try {
      const listed = await callTool(ctx.client, { name: "list_outlines", arguments: {} });
      expect(listed.isError).not.toBe(true);
      expect(listed.structuredContent).toMatchObject({
        outlines: [
          { id: "demo", title: "Demo", nodeCount: 3, localOnly: true },
          { id: "second", title: "Second", nodeCount: 1, localOnly: true },
        ],
      });
      expect(JSON.parse((listed.content[0] as { text: string }).text)).toEqual(listed.structuredContent);

      const page1 = await callTool(ctx.client, {
        name: "get_outline",
        arguments: { outlineId: "demo", limit: 1 },
      });
      expect(page1.structuredContent).toMatchObject({
        rows: [{ id: projectId, text: "Project #demo !today", status: "todo" }],
        hasMore: true,
      });
      const cursor = page1.structuredContent?.nextCursor;
      expect(typeof cursor).toBe("string");
      const page2 = await callTool(ctx.client, {
        name: "get_outline",
        arguments: { outlineId: "demo", limit: 1, cursor },
      });
      expect(page2.structuredContent).toMatchObject({
        rows: [{ id: childId, parentId: projectId, depth: 1 }],
        hasMore: true,
      });

      const node = await callTool(ctx.client, {
        name: "get_node",
        arguments: { outlineId: "demo", nodeId: projectId },
      });
      expect(node.structuredContent).toMatchObject({
        node: {
          id: projectId,
          tags: ["demo"],
          children: [{ id: childId }],
          backlinks: [{ text: `((${projectId}))` }],
        },
      });

      const search = await callTool(ctx.client, {
        name: "search_outlines",
        arguments: { query: "Child" },
      });
      expect(search.structuredContent).toMatchObject({
        hits: [{ outlineId: "demo", outlineTitle: "Demo", nodeId: childId, matchIndex: 0, matchLength: 5 }],
      });

      const exported = await callTool(ctx.client, {
        name: "export_outline",
        arguments: { outlineId: "demo", format: "markdown" },
      });
      expect(exported.structuredContent).toMatchObject({
        format: "markdown",
        title: "Demo",
      });
      expect(String(exported.structuredContent?.content)).toContain("- Project #demo !today");
    } finally {
      await ctx.close();
    }
  });

  it("returns structured tool errors instead of protocol failures", async () => {
    const { dataDir } = await demoFixture();
    const ctx = await connectInMemory(dataDir);
    try {
      const missing = await callTool(ctx.client, {
        name: "get_outline",
        arguments: { outlineId: "missing" },
      });
      expect(missing.isError).toBe(true);
      expect(missing.structuredContent).toEqual({
        error: { code: "outline_not_found", message: "Outline not found: missing" },
      });
      const badId = await callTool(ctx.client, {
        name: "get_outline",
        arguments: { outlineId: "../escape" },
      });
      expect(badId.isError).toBe(true);
      expect(badId.structuredContent).toMatchObject({ error: { code: "invalid_outline_id" } });
      const badCursor = await callTool(ctx.client, {
        name: "get_outline",
        arguments: { outlineId: "demo", cursor: "nope" },
      });
      expect(badCursor.structuredContent).toMatchObject({ error: { code: "invalid_cursor" } });
      const badFormat = await callTool(ctx.client, {
        name: "export_outline",
        arguments: { outlineId: "demo", format: "pdf" },
      });
      expect(badFormat.structuredContent).toMatchObject({ error: { code: "unsupported_format" } });
      const missingNode = await callTool(ctx.client, {
        name: "get_node",
        arguments: { outlineId: "demo", nodeId: "missing" },
      });
      expect(missingNode.structuredContent).toMatchObject({ error: { code: "node_not_found" } });
    } finally {
      await ctx.close();
    }
  });

  it("lists resources and template resources and reads Markdown snapshots", async () => {
    const { dataDir, projectId } = await demoFixture();
    const ctx = await connectInMemory(dataDir);
    try {
      const listed = await ctx.client.listResources();
      expect(listed.resources.map((r) => r.uri)).toEqual(["outline://demo", "outline://second"]);
      expect(listed.resources[0]).toMatchObject({ name: "Demo", mimeType: "text/markdown" });
      const templates = await ctx.client.listResourceTemplates();
      expect(templates.resourceTemplates.map((t) => t.uriTemplate).sort()).toEqual([
        "outline://{outlineId}",
        "outline://{outlineId}/node/{nodeId}",
      ]);
      const outlineRes = await ctx.client.readResource({ uri: "outline://demo" });
      expect(outlineRes.contents[0]).toMatchObject({ mimeType: "text/markdown" });
      const outlineText = "text" in outlineRes.contents[0]! ? outlineRes.contents[0].text : "";
      expect(outlineText).toContain("# Demo");
      expect(outlineText).toContain("- Project #demo !today");
      const nodeRes = await ctx.client.readResource({ uri: `outline://demo/node/${projectId}` });
      const nodeText = "text" in nodeRes.contents[0]! ? nodeRes.contents[0].text : "";
      expect(nodeText).toContain("- Project #demo !today");
      expect(nodeText).toContain("  - Child **bold**");
      await expect(ctx.client.readResource({ uri: "outline://missing" })).rejects.toThrow(/outline_not_found/);
      await expect(ctx.client.readResource({ uri: "outline://demo/node/nope" })).rejects.toThrow(/node_not_found/);
    } finally {
      await ctx.close();
    }
  });

  it("serves stdio through the real CLI entrypoint without stray stdout", async () => {
    const { dataDir } = await demoFixture();
    const loader = import.meta.resolve("tsx");
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--import", loader, "src/mcp/main.ts", "--data-dir", dataDir],
      cwd: process.cwd(),
      stderr: "pipe",
    });
    let stderr = "";
    transport.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    const client = new Client({ name: "stdio-test", version: "1.0.0" });
    try {
      await client.connect(transport);
      expect(client.getServerVersion()).toEqual({ name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION });
      const listed = await callTool(client, { name: "list_outlines", arguments: {} });
      expect(listed.structuredContent).toMatchObject({ outlines: [{ id: "demo" }, { id: "second" }] });
    } finally {
      await client.close();
    }
    expect(stderr).toBe("");
  });
});

describe("MCP client config generation", () => {
  const launch = { command: "/opt/au-outline-mcp", args: [] };

  it("generates valid snippets for all five clients", () => {
    for (const client of MCP_CLIENTS) {
      const config = generateClientConfig(client, launch, { dataDir: "/tmp/outline-data" });
      expect(config.client).toBe(client);
      expect(config.configPath).toMatch(/[~.]/);
      expect(config.snippet).toContain("/opt/au-outline-mcp");
      expect(config.snippet).toContain("outline-data");
      expect(config.setupCommand).toContain("--data-dir");
      expect(config.setupCommand).toContain("outline-data");
      if (config.configFormat === "toml") {
        expect(config.snippet).toContain("[mcp_servers.au-outline]");
        expect(config.snippet).toContain('args = [');
      } else {
        const parsed = JSON.parse(config.snippet.replace("/opt/au-outline-mcp", "/opt/au-outline-mcp")) as {
          mcpServers?: Record<string, { command?: string; args?: string[]; type?: string }>;
          $schema?: string;
        };
        const entry = parsed.mcpServers?.["au-outline"];
        expect(entry).toMatchObject({ command: "/opt/au-outline-mcp" });
        expect(entry?.args).toContain(path.resolve("/tmp/outline-data"));
        if (client === "omp") expect(entry?.type).toBe("stdio");
        if (client === "pi") expect(parsed.$schema).toContain("pi.dev");
      }
    }
  });

  it("uses the right per-client config paths and setup commands", () => {
    expect(generateClientConfig("codex", launch).configPath).toBe("~/.codex/config.toml");
    expect(generateClientConfig("claude", launch).setupCommand).toContain("claude mcp add");
    expect(generateClientConfig("antigravity", launch).configPath).toContain("~/.gemini/config/mcp_config.json");
    expect(generateClientConfig("antigravity", launch).setupCommand).toContain("agy mcp add");
    expect(generateClientConfig("pi", launch).configPath).toContain("~/.pi/agent/mcp.json");
    expect(generateClientConfig("pi", launch).setupCommand).toContain("pi mcp add");
    expect(generateClientConfig("omp", launch).configPath).toContain("~/.omp/agent/mcp.json");
    expect(generateClientConfig("omp", launch).setupCommand).toContain("/mcp add au-outline --");
    expect(parseClient("claude-code")).toBe("claude");
    expect(parseClient("oh-my-pi")).toBe("omp");
    expect(() => parseClient("unknown")).toThrow(/Unknown MCP client/);
  });

  it("detects dev, compiled and env-overridden launch commands", () => {
    const dev = detectLaunchCommand("src/mcp/main.ts", "/usr/bin/node", {});
    expect(dev.command).toBe("/usr/bin/node");
    expect(dev.args[0]).toBe("--import");
    expect(dev.args[2]).toMatch(/main\.ts$/);
    const compiled = detectLaunchCommand(null, "/opt/au-outline-mcp", {});
    expect(compiled).toEqual({ command: "/opt/au-outline-mcp", args: [] });
    const env = detectLaunchCommand("whatever.ts", "/usr/bin/node", { AU_OUTLINE_MCP_BIN: "/custom/bin" });
    expect(env).toEqual({ command: "/custom/bin", args: [] });
  });

  it("prints config and handles CLI errors via the real entrypoint", async () => {
    const { dataDir } = await demoFixture();
    const loader = import.meta.resolve("tsx");
    const argsBase = ["--import", loader, "src/mcp/main.ts"];
    const ok = spawnSync(process.execPath, [...argsBase, "config", "claude", "--data-dir", dataDir, "--json"], {
      encoding: "utf8",
    });
    expect(ok.status).toBe(0);
    const parsed = JSON.parse(ok.stdout) as { client: string; configPath: string; snippet: string };
    expect(parsed.client).toBe("claude");
    expect(parsed.configPath).toContain(".claude.json");
    expect(parsed.snippet).toContain(dataDir.replace(/\\/g, "\\\\"));
    const help = spawnSync(process.execPath, [...argsBase, "--help"], { encoding: "utf8" });
    expect(help.status).toBe(0);
    expect(help.stdout).toContain("config <client>");
    const version = spawnSync(process.execPath, [...argsBase, "--version"], { encoding: "utf8" });
    expect(version.stdout.trim()).toBe(MCP_SERVER_VERSION);
    const bad = spawnSync(process.execPath, [...argsBase, "config", "unknown"], { encoding: "utf8" });
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain("Unknown MCP client");
  });
});
