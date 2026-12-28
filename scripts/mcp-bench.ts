import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { LoroDoc } from "loro-crdt";

const NODE_COUNT = 100_000;
const root = process.cwd();
const exe = path.join(root, "dist-mcp", process.platform === "win32" ? "au-outline-mcp.exe" : "au-outline-mcp");
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "au-mcp-bench-"));
const outlineId = "bench";

function buildNarrow(): Uint8Array {
  const doc = new LoroDoc();
  doc.setPeerId(1n);
  doc.getMap("meta").set("title", "MCP Bench");
  const nodes = doc.getMap("nodes");
  const texts = doc.getMap("text");
  const roots = 10;
  for (let i = 0; i < NODE_COUNT; i++) {
    const id = "n" + i.toString(36);
    const parentId = i < roots ? null : "n" + Math.floor((i - roots) / 3).toString(36);
    const rank = i < roots ? "a" + i.toString(36) : "a" + (i % 3);
    nodes.set(id, { parentId, rank, collapsed: false, deleted: false });
    texts.ensureMergeableText(id).insert(0, `node text number ${i} lorem ipsum dolor sit amet`);
    if ((i + 1) % 5000 === 0) doc.commit();
  }
  doc.commit();
  return doc.export({ mode: "snapshot" });
}

function launchCommand(): { command: string; args: string[] } {
  if (fs.existsSync(exe)) return { command: exe, args: ["--data-dir", dataDir] };
  const loader = import.meta.resolve("tsx");
  return {
    command: process.execPath,
    args: ["--import", loader, path.join(root, "src/mcp/main.ts"), "--data-dir", dataDir],
  };
}

async function main(): Promise<void> {
  const outlineDir = path.join(dataDir, "outlines", outlineId);
  fs.mkdirSync(outlineDir, { recursive: true });
  fs.writeFileSync(path.join(outlineDir, "snap.loro"), buildNarrow());
  fs.writeFileSync(
    path.join(dataDir, "index.json"),
    JSON.stringify({
      version: 1,
      outlines: [{ id: outlineId, title: "MCP Bench", updatedAt: Date.now() }],
      lastOpenedId: outlineId,
    }),
  );

  const launch = launchCommand();
  const tConnect = performance.now();
  const transport = new StdioClientTransport({
    command: launch.command,
    args: launch.args,
    cwd: root,
    stderr: "pipe",
  });
  let stderr = "";
  transport.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const client = new Client({ name: "mcp-bench", version: "1.0.0" });
  await client.connect(transport);
  const initializeMs = performance.now() - tConnect;

  const timer = async <T>(fn: () => Promise<T>): Promise<{ value: T; ms: number }> => {
    const t = performance.now();
    const value = await fn();
    return { value, ms: performance.now() - t };
  };
  const tool = async (name: string, args: Record<string, unknown>) => {
    const parsed = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
    if (parsed.isError) throw new Error(JSON.stringify(parsed.structuredContent));
    return parsed.structuredContent ?? {};
  };

  const listed = await timer(() => tool("list_outlines", {}));
  const first = await timer(() => tool("get_outline", { outlineId, limit: 200 }));
  const cursor = first.value.nextCursor;
  if (typeof cursor !== "string") throw new Error("first page did not return a nextCursor");
  const second = await timer(() => tool("get_outline", { outlineId, limit: 200, cursor }));
  const searchWarmup = await timer(() => tool("search_outlines", { query: "node text number 999" }));
  const searchWarm = await timer(() => tool("search_outlines", { query: "node text number 999" }));
  await client.close();
  fs.rmSync(dataDir, { recursive: true, force: true });

  const result = {
    executable: path.relative(root, exe).replace(/\\/g, "/"),
    initializeMs: Math.round(initializeMs * 10) / 10,
    listOutlinesMs: Math.round(listed.ms * 10) / 10,
    firstPageAfterLoadMs: Math.round(first.ms * 10) / 10,
    secondPageMs: Math.round(second.ms * 10) / 10,
    searchWarmupMs: Math.round(searchWarmup.ms * 10) / 10,
    searchWarmMs: Math.round(searchWarm.ms * 10) / 10,
    nodes: NODE_COUNT,
    firstPageRows: Array.isArray(first.value.rows) ? first.value.rows.length : 0,
    searchHits: Array.isArray(searchWarm.value.hits) ? searchWarm.value.hits.length : 0,
    stderr: stderr.trim(),
  };
  console.log(JSON.stringify(result, null, 2));
  const gates = {
    firstPageAfterLoad: result.firstPageAfterLoadMs <= 500,
    secondPage: result.secondPageMs <= 500,
    searchWarm: result.searchWarmMs <= 100,
  };
  console.log("gates:", gates);
  if (!Object.values(gates).every(Boolean)) process.exitCode = 1;
}

 await main();
