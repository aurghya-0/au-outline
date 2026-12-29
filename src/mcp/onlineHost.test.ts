import { describe, expect, it, vi } from "vitest";
import { FsOutlineStorage } from "./fsStorage";
import { AppMcpStorage } from "./appStorage";
import { createOnlineMcpSession, OnlineMcpHost } from "./onlineHost";
import type { OnlineMcpSocket, OnlineMcpStatusInfo } from "./onlineHost";
import { makeTempDataDir, writeIndexFile, writeOutlineFromStore } from "../../tests/mcp/fixture";
import { OutlineStore } from "../store/outlineStore";
import { generateOnlineClientConfig } from "./clientConfig";
import { onlineMcpHostWebSocketUrl, onlineMcpUrl } from "./onlineApi";

class FakeSocket implements OnlineMcpSocket {
  readyState = 0;
  sent: string[] = [];
  closed = false;
  #listeners = new Map<string, Array<(event: MessageEvent | Event) => void>>();

  addEventListener(type: string, listener: (event: MessageEvent | Event) => void): void {
    const list = this.#listeners.get(type) ?? [];
    list.push(listener);
    this.#listeners.set(type, list);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
    this.#emit("close", new Event("close"));
  }

  open(): void {
    this.readyState = 1;
    this.#emit("open", new Event("open"));
  }

  emitMessage(payload: unknown): void {
    this.#emit("message", new MessageEvent("message", { data: JSON.stringify(payload) }));
  }

  #emit(type: string, event: MessageEvent | Event): void {
    for (const listener of this.#listeners.get(type) ?? []) listener(event);
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("online MCP session", () => {
  it("serves initialize, tools and resources from app storage", async () => {
    const dataDir = await makeTempDataDir("au-online-mcp-");
    const storage = new FsOutlineStorage(dataDir, { writable: true });
    const store = OutlineStore.create("Work");
    store.insertNode({ parentId: null, text: "alpha" });
    store.insertNode({ parentId: null, text: "beta" });
    await writeOutlineFromStore(dataDir, "work", store);
    store.close();
    await writeIndexFile(dataDir, [{ id: "work", title: "Work", updatedAt: 1 }]);
    const adapter = new AppMcpStorage(storage, () => true);
    const writer = { execute: vi.fn(async () => ({ outlineId: "work", tool: "add_node", version: { "1": 1 } })) };
    const session = createOnlineMcpSession({
      storage: adapter,
      writer,
      beforeRequest: async () => adapter.bump(),
    });
    const init = await session.handle({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test-client", version: "1.0.0" },
      },
    });
    expect(init.status).toBe(200);
    const initBody = JSON.parse(init.body ?? "{}") as {
      result: { serverInfo: { name: string }; capabilities: { tools?: unknown } };
    };
    expect(initBody.result.serverInfo.name).toBe("au-outline-mcp");
    expect(initBody.result.capabilities.tools).toBeDefined();

    const initialized = await session.handle({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect(initialized.status).toBe(202);

    const listed = await session.handle({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    const tools = (JSON.parse(listed.body ?? "{}") as { result: { tools: Array<{ name: string }> } }).result.tools;
    expect(tools.map((t) => t.name)).toEqual(
      expect.arrayContaining(["list_outlines", "get_outline", "get_node", "search_outlines", "export_outline", "add_node"]),
    );

    const listCall = await session.handle({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "list_outlines", arguments: {} },
    });
    const listResult = JSON.parse(listCall.body ?? "{}") as {
      result: { content: Array<{ text: string }>; isError?: boolean };
    };
    expect(listResult.result.isError).toBeUndefined();
    const listData = JSON.parse(listResult.result.content[0]!.text) as { outlines: Array<{ id: string; title: string }> };
    expect(listData.outlines).toEqual([expect.objectContaining({ id: "work", title: "Work" })]);

    const writeCall = await session.handle({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "add_node", arguments: { outlineId: "work", text: "gamma" } },
    });
    expect(writeCall.status).toBe(200);
    expect(writer.execute).toHaveBeenCalledWith("add_node", { outlineId: "work", text: "gamma" }, expect.anything());

    const resources = await session.handle({ jsonrpc: "2.0", id: 5, method: "resources/list", params: {} });
    const resourcesBody = JSON.parse(resources.body ?? "{}") as { result: { resources: Array<{ uri: string }> } };
    expect(resourcesBody.result.resources[0]?.uri).toBe("outline://work");

    const read = await session.handle({
      jsonrpc: "2.0",
      id: 6,
      method: "resources/read",
      params: { uri: "outline://work" },
    });
    const readBody = JSON.parse(read.body ?? "{}") as { result: { contents: Array<{ text: string }> } };
    expect(readBody.result.contents[0]?.text).toContain("# Work");
    expect(readBody.result.contents[0]?.text).toContain("alpha");
    session.close();
  });
});

describe("online MCP host", () => {
  it("connects with a ticket, handles relayed RPCs and closes sessions on disconnect", async () => {
    let socket: FakeSocket | null = null;
    const statuses: OnlineMcpStatusInfo[] = [];
    const session = {
      handle: vi.fn(async () => ({ status: 200, body: JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }) })),
      close: vi.fn(),
    };
    const host = new OnlineMcpHost({
      baseUrl: "http://localhost:8787",
      token: "auo_test",
      requestTicket: async () => ({ ticket: "ticket 1", expiresAt: Date.now() + 30_000 }),
      webSocketFactory: (url) => {
        expect(url).toBe(onlineMcpHostWebSocketUrl("http://localhost:8787", "ticket 1"));
        socket = new FakeSocket();
        return socket;
      },
      createSession: () => session,
      onStatus: (status) => statuses.push(status),
      pingIntervalMs: 60_000,
    });
    expect(onlineMcpUrl("http://localhost:8787/")).toBe("http://localhost:8787/api/mcp");
    expect(onlineMcpHostWebSocketUrl("https://sync.example.com", "abc")).toBe(
      "wss://sync.example.com/api/mcp/host?ticket=abc",
    );
    host.start();
    await waitFor(() => socket !== null);
    socket!.open();
    await waitFor(() => socket!.sent.some((m) => JSON.parse(m).type === "hello"));
    expect(statuses.at(-1)).toMatchObject({ status: "connected", connected: true });

    socket!.emitMessage({
      type: "rpc",
      id: "rpc_1",
      sessionId: "ms_1",
      message: { jsonrpc: "2.0", id: 1, method: "ping" },
    });
    await waitFor(() => socket!.sent.some((m) => JSON.parse(m).type === "rpc_result"));
    const result = JSON.parse(socket!.sent.find((m) => JSON.parse(m).type === "rpc_result")!);
    expect(result).toMatchObject({ type: "rpc_result", id: "rpc_1", status: 200 });
    expect(session.handle).toHaveBeenCalledWith({ jsonrpc: "2.0", id: 1, method: "ping" });

    socket!.emitMessage({ type: "close_session", sessionId: "ms_1" });
    await waitFor(() => session.close.mock.calls.length === 1);

    socket!.emitMessage({
      type: "rpc",
      id: "rpc_2",
      sessionId: "ms_2",
      message: { jsonrpc: "2.0", id: 2, method: "ping" },
    });
    await waitFor(() => session.handle.mock.calls.length === 2);
    socket!.emitMessage({ type: "close_session", sessionId: "ms_2" });
    await waitFor(() => session.close.mock.calls.length === 2);

    socket!.emitMessage({ type: "close_session", sessionId: "ms_3" });
    socket!.close();
    await waitFor(() => statuses.at(-1)?.status === "offline");
    host.stop();
  });

  it("builds remote HTTP client snippets with auth headers", () => {
    const config = generateOnlineClientConfig("claude", {
      url: "https://sync.example.com/api/mcp",
      token: "aum_secret",
    });
    expect(config.snippet).toContain('"type": "http"');
    expect(config.snippet).toContain("https://sync.example.com/api/mcp");
    expect(config.snippet).toContain("Bearer aum_secret");
    expect(config.setupCommand).toContain("--transport http");
    const codex = generateOnlineClientConfig("codex", {
      url: "https://sync.example.com/api/mcp",
      token: "aum_secret",
    });
    expect(codex.snippet).toContain("[mcp_servers.au-outline]");
    expect(codex.snippet).toContain("http_headers");
    const gemini = generateOnlineClientConfig("gemini", {
      url: "https://sync.example.com/api/mcp",
      token: "",
      oauthClientId: "aoc_abc",
      oauthClientSecret: "aos_def",
    });
    expect(JSON.parse(gemini.snippet).mcpServers["au-outline"]).toEqual({
      httpUrl: "https://sync.example.com/api/mcp",
      oauth: { enabled: true, clientId: "aoc_abc", clientSecret: "aos_def", scopes: ["mcp"] },
    });
  });
});
