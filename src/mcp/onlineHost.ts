import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { JSONRPCMessage, MessageExtraInfo } from "@modelcontextprotocol/sdk/types.js";
import { createMcpHostTicket, onlineMcpHostWebSocketUrl } from "./onlineApi";
import type { Transport as McpTransport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { createOutlineMcpServer } from "./server";
import type { McpWriter } from "./server";
import { OutlineService } from "./service";
import type { McpReadStorage } from "./service";
import { MCP_SERVER_VERSION } from "./version";

export type OnlineMcpStatus = "offline" | "connecting" | "connected";

export interface OnlineMcpStatusInfo {
  status: OnlineMcpStatus;
  connected: boolean;
  error?: string;
}

export interface OnlineMcpSessionDeps {
  storage: McpReadStorage;
  writer: McpWriter;
  beforeRequest?: () => Promise<void>;
}

export interface OnlineMcpSessionHandler {
  handle(message: unknown): Promise<{ status: number; body?: string }>;
  close(): void;
}

export interface OnlineMcpHostOptions {
  baseUrl: string;
  token: string;
  createSession: (sessionId: string) => OnlineMcpSessionHandler | Promise<OnlineMcpSessionHandler>;
  onStatus?: (status: OnlineMcpStatusInfo) => void;
  webSocketFactory?: (url: string) => OnlineMcpSocket;
  requestTicket?: (baseUrl: string, token: string) => Promise<{ ticket: string; expiresAt: number }>;
  pingIntervalMs?: number;
  maxRetryMs?: number;
}

export interface OnlineMcpSocket {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (event: MessageEvent | Event) => void): void;
}

const MAX_RETRY_MS = 30_000;
const REQUEST_TIMEOUT_MS = 40_000;

function defaultSocket(url: string): OnlineMcpSocket {
  return new WebSocket(url) as unknown as OnlineMcpSocket;
}

function decodeMessage(data: unknown): Record<string, unknown> | null {
  let raw = "";
  if (typeof data === "string") raw = data;
  else if (data instanceof ArrayBuffer) raw = new TextDecoder().decode(data);
  else if (ArrayBuffer.isView(data)) raw = new TextDecoder().decode(data);
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

class SessionTransport implements Transport {
  onmessage?: (message: JSONRPCMessage, extra?: MessageExtraInfo) => void;
  onclose?: () => void;
  onerror?: (error: Error) => void;
  #pending = new Map<string, (message: JSONRPCMessage) => void>();
  #closed = false;

  async start(): Promise<void> {}

  async send(message: JSONRPCMessage): Promise<void> {
    const obj = message as unknown as Record<string, unknown>;
    const hasID = "id" in obj && obj.id !== undefined && obj.id !== null && !("method" in obj);
    if (hasID) {
      const key = JSON.stringify(obj.id);
      const resolve = this.#pending.get(key);
      if (resolve) {
        this.#pending.delete(key);
        resolve(message);
      }
    }
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#pending.clear();
    this.onclose?.();
  }

  receive(message: JSONRPCMessage): void {
    if (this.#closed) return;
    try {
      const result = this.onmessage?.(message);
      if (result && typeof (result as unknown as Promise<void>).catch === "function") {
        void (result as unknown as Promise<void>).catch((error: unknown) => {
          this.onerror?.(error instanceof Error ? error : new Error(String(error)));
        });
      }
    } catch (error) {
      this.onerror?.(error instanceof Error ? error : new Error(String(error)));
    }
  }

  waitForResponse(id: unknown): Promise<JSONRPCMessage> {
    const key = JSON.stringify(id);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(key);
        reject(new Error("MCP request timed out"));
      }, REQUEST_TIMEOUT_MS);
      this.#pending.set(key, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
    });
  }

  cancelAll(): void {
    this.#pending.clear();
  }
}

export function createOnlineMcpSession(deps: OnlineMcpSessionDeps): OnlineMcpSessionHandler {
  const service = new OutlineService(deps.storage);
  const server = createOutlineMcpServer(service, { writer: deps.writer });
  const transport = new SessionTransport();
  void server.connect(transport as unknown as McpTransport);
  let closed = false;

  return {
    async handle(raw: unknown): Promise<{ status: number; body?: string }> {
      if (closed) {
        return {
          status: 404,
          body: JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "MCP session closed" } }),
        };
      }
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        return {
          status: 400,
          body: JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } }),
        };
      }
      try {
        await deps.beforeRequest?.();
      } catch {
        // Reads still work from storage if a flush is temporarily unavailable.
      }
      const message = raw as JSONRPCMessage;
      const obj = raw as Record<string, unknown>;
      const hasID = "id" in obj && obj.id !== undefined;
      if (!hasID) {
        transport.receive(message);
        return { status: 202 };
      }
      const responsePromise = transport.waitForResponse(obj.id);
      transport.receive(message);
      try {
        const response = await responsePromise;
        return { status: 200, body: JSON.stringify(response) };
      } catch (error) {
        return {
          status: 504,
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: obj.id,
            error: { code: -32000, message: error instanceof Error ? error.message : String(error) },
          }),
        };
      }
    },
    close(): void {
      if (closed) return;
      closed = true;
      transport.cancelAll();
      void server.close().catch(() => {});
      service.close();
    },
  };
}

export class OnlineMcpHost {
  readonly #opts: OnlineMcpHostOptions;
  #socket: OnlineMcpSocket | null = null;
  #stopped = false;
  #fatal = false;
  #connected = false;
  #attempt = 0;
  #generation = 0;
  #retryTimer: ReturnType<typeof setTimeout> | null = null;
  #pingTimer: ReturnType<typeof setInterval> | null = null;
  #openTimer: ReturnType<typeof setTimeout> | null = null;
  #sessions = new Map<string, Promise<OnlineMcpSessionHandler>>();
  #status: OnlineMcpStatusInfo = { status: "offline", connected: false };

  constructor(opts: OnlineMcpHostOptions) {
    this.#opts = opts;
  }

  status(): OnlineMcpStatusInfo {
    return this.#status;
  }

  start(): void {
    if (this.#socket || this.#stopped) return;
    void this.#connect();
  }

  stop(): void {
    this.#stopped = true;
    this.#generation++;
    this.#clearTimers();
    this.#closeSessions();
    try {
      this.#socket?.close(1000, "stopped");
    } catch {
      // ignore
    }
    this.#socket = null;
    this.#connected = false;
    this.#setStatus({ status: "offline", connected: false });
  }

  #setStatus(next: OnlineMcpStatusInfo): void {
    const same = this.#status.status === next.status && this.#status.connected === next.connected && this.#status.error === next.error;
    if (same) return;
    this.#status = next;
    this.#opts.onStatus?.(next);
  }

  #clearTimers(): void {
    if (this.#retryTimer !== null) clearTimeout(this.#retryTimer);
    if (this.#pingTimer !== null) clearInterval(this.#pingTimer);
    if (this.#openTimer !== null) clearTimeout(this.#openTimer);
    this.#retryTimer = null;
    this.#pingTimer = null;
    this.#openTimer = null;
  }

  #closeSessions(): void {
    const pending = [...this.#sessions.values()];
    this.#sessions.clear();
    for (const promise of pending) {
      void promise.then((session) => session.close()).catch(() => {});
    }
  }

  #send(payload: unknown): boolean {
    const socket = this.#socket;
    if (!socket || socket.readyState !== 1 || !this.#connected) return false;
    try {
      socket.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  async #connect(): Promise<void> {
    if (this.#stopped || this.#fatal) return;
    const generation = ++this.#generation;
    this.#setStatus({ status: "connecting", connected: false });
    let ticket: string;
    try {
      const requestTicket = this.#opts.requestTicket ?? createMcpHostTicket;
      const issued = await requestTicket(this.#opts.baseUrl, this.#opts.token);
      ticket = issued.ticket;
    } catch (error) {
      if (generation !== this.#generation || this.#stopped) return;
      if (error instanceof Error && "status" in error && (error as { status?: number }).status === 401) {
        this.#fatal = true;
        this.#setStatus({ status: "offline", connected: false, error: "sign in to sync to enable online MCP" });
        return;
      }
      this.#setStatus({ status: "offline", connected: false, error: error instanceof Error ? error.message : String(error) });
      this.#scheduleReconnect(generation);
      return;
    }
    if (generation !== this.#generation || this.#stopped) return;
    let socket: OnlineMcpSocket;
    try {
      const factory = this.#opts.webSocketFactory ?? defaultSocket;
      socket = factory(onlineMcpHostWebSocketUrl(this.#opts.baseUrl, ticket));
    } catch {
      this.#scheduleReconnect(generation);
      return;
    }
    this.#socket = socket;
    this.#connected = false;
    this.#openTimer = setTimeout(() => {
      if (generation !== this.#generation || this.#socket !== socket) return;
      try {
        socket.close();
      } catch {
        // ignore
      }
      this.#handleClose(generation, socket);
    }, 10_000);

    socket.addEventListener("open", () => {
      if (generation !== this.#generation || this.#socket !== socket) return;
      this.#clearOpenTimer();
      this.#connected = true;
      this.#attempt = 0;
      this.#setStatus({ status: "connected", connected: true });
      this.#send({ type: "hello", appVersion: MCP_SERVER_VERSION });
      this.#startPing();
    });
    socket.addEventListener("message", (event) => {
      if (generation !== this.#generation || this.#socket !== socket) return;
      const message = decodeMessage((event as MessageEvent).data);
      if (message) void this.#handleMessage(message);
    });
    const onClose = () => {
      if (generation !== this.#generation || this.#socket !== socket) return;
      this.#handleClose(generation, socket);
    };
    socket.addEventListener("close", onClose);
    socket.addEventListener("error", () => {
      if (!this.#connected && generation === this.#generation) {
        try {
          socket.close();
        } catch {
          // ignore
        }
        onClose();
      }
    });
  }

  #clearOpenTimer(): void {
    if (this.#openTimer !== null) clearTimeout(this.#openTimer);
    this.#openTimer = null;
  }

  #startPing(): void {
    if (this.#pingTimer !== null) clearInterval(this.#pingTimer);
    const interval = this.#opts.pingIntervalMs ?? 20_000;
    this.#pingTimer = setInterval(() => {
      this.#send({ type: "ping" });
    }, interval);
  }

  #handleClose(generation: number, socket: OnlineMcpSocket): void {
    if (this.#socket !== socket) return;
    this.#socket = null;
    this.#connected = false;
    this.#clearOpenTimer();
    if (this.#pingTimer !== null) clearInterval(this.#pingTimer);
    this.#pingTimer = null;
    this.#closeSessions();
    if (generation !== this.#generation) return;
    this.#setStatus({ status: "offline", connected: false });
    if (!this.#stopped && !this.#fatal) this.#scheduleReconnect(generation);
  }

  #scheduleReconnect(generation: number): void {
    if (this.#stopped || this.#fatal || this.#retryTimer !== null) return;
    const max = this.#opts.maxRetryMs ?? MAX_RETRY_MS;
    const delay = Math.min(max, 1000 * 2 ** Math.min(this.#attempt, 5));
    this.#attempt++;
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = null;
      if (generation !== this.#generation) return;
      void this.#connect();
    }, delay);
  }

  async #session(sessionId: string): Promise<OnlineMcpSessionHandler> {
    let existing = this.#sessions.get(sessionId);
    if (!existing) {
      existing = Promise.resolve(this.#opts.createSession(sessionId));
      this.#sessions.set(sessionId, existing);
    }
    try {
      return await existing;
    } catch (error) {
      this.#sessions.delete(sessionId);
      throw error;
    }
  }

  async #handleMessage(message: Record<string, unknown>): Promise<void> {
    if (message.type === "ping") {
      this.#send({ type: "pong" });
      return;
    }
    if (message.type === "close_session") {
      const sessionId = typeof message.sessionId === "string" ? message.sessionId : "";
      if (!sessionId) return;
      const session = this.#sessions.get(sessionId);
      this.#sessions.delete(sessionId);
      if (session) void session.then((s) => s.close()).catch(() => {});
      return;
    }
    if (message.type !== "rpc") return;
    const id = typeof message.id === "string" ? message.id : "";
    const sessionId = typeof message.sessionId === "string" ? message.sessionId : "";
    if (!id || !sessionId) return;
    try {
      const session = await this.#session(sessionId);
      const result = await session.handle(message.message);
      this.#send({ type: "rpc_result", id, status: result.status, body: result.body ?? "" });
    } catch (error) {
      this.#send({
        type: "rpc_result",
        id,
        status: 500,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
        }),
      });
    }
  }
}
