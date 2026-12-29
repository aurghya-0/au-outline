import { SyncApiError, liveWebSocketUrl } from "./transport";
import type { OutlineMemberRole, SyncApi } from "./transport";

export interface LivePeer {
  clientId: string;
  userId: string;
  username: string;
  color: number;
  nodeId: string | null;
  anchor: number;
  focus: number;
  view: string;
}

export interface LivePresence {
  nodeId: string | null;
  anchor: number;
  focus: number;
  view: string;
}

export type LiveStatus = "connecting" | "connected" | "offline";

export interface LiveSocket {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (event: MessageEvent | Event) => void): void;
}

export interface LiveSessionOptions {
  baseUrl: string;
  outlineId: string;
  api: SyncApi;
  onUpdate?: () => void;
  onDeleted?: () => void;
  onRevoked?: () => void;
  onRole?: (role: OutlineMemberRole) => void;
  onStatus?: (status: LiveStatus) => void;
  /** Owner outlines may not exist on the server until the first push; retry 404 tickets. */
  allowNotFound?: boolean;
  webSocketFactory?: (url: string) => LiveSocket;
}

const PRESENCE_THROTTLE_MS = 60;
const MAX_RETRY_MS = 15_000;

function defaultSocket(url: string): LiveSocket {
  return new WebSocket(url) as unknown as LiveSocket;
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

function asPeer(message: Record<string, unknown>): LivePeer | null {
  if (typeof message.clientId !== "string" || typeof message.userId !== "string") return null;
  if (typeof message.username !== "string") return null;
  const nodeId = typeof message.nodeId === "string" ? message.nodeId : null;
  const anchor = typeof message.anchor === "number" ? message.anchor : 0;
  const focus = typeof message.focus === "number" ? message.focus : anchor;
  const color = typeof message.color === "number" ? message.color : 0;
  const view = typeof message.view === "string" ? message.view : "outline";
  return {
    clientId: message.clientId,
    userId: message.userId,
    username: message.username,
    color: ((Math.floor(color) % 6) + 6) % 6,
    nodeId,
    anchor,
    focus,
    view,
  };
}

/**
 * WebSocket live channel: presence/cursors, immediate update wakeups, role changes
 * and revocation. Falls back silently to the existing /wait long-poll when offline.
 */
export class LiveSession {
  readonly #opts: LiveSessionOptions;
  #socket: LiveSocket | null = null;
  #stopped = false;
  #fatal = false;
  #connected = false;
  #attempt = 0;
  #retryTimer: ReturnType<typeof setTimeout> | null = null;
  #presenceTimer: ReturnType<typeof setTimeout> | null = null;
  #openTimer: ReturnType<typeof setTimeout> | null = null;
  #generation = 0;
  #clientId: string | null = null;
  #role: OutlineMemberRole = "viewer";
  #peers = new Map<string, LivePeer>();
  #snapshot: LivePeer[] = [];
  #desired: LivePresence | null = null;
  #sentPresenceKey = "";
  #status: LiveStatus = "connecting";
  #listeners = new Set<() => void>();

  constructor(opts: LiveSessionOptions) {
    this.#opts = opts;
  }

  // Stable bound methods so React can use them as store subscriptions.
  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  getSnapshot = (): LivePeer[] => this.#snapshot;

  getStatus = (): LiveStatus => this.#status;

  getRole = (): OutlineMemberRole => this.#role;

  start(): void {
    if (this.#socket || this.#stopped) return;
    void this.#connect();
  }

  stop(): void {
    this.#stopped = true;
    this.#generation++;
    this.#clearTimers();
    this.#socket?.close(1000, "stopped");
    this.#socket = null;
    this.#connected = false;
    this.#setStatus("offline");
  }

  publishPresence(presence: LivePresence): void {
    if (this.#stopped) return;
    const next: LivePresence = {
      nodeId: presence.nodeId,
      anchor: Math.max(0, Math.floor(presence.anchor)),
      focus: Math.max(0, Math.floor(presence.focus)),
      view: presence.view === "kanban" || presence.view === "tasks" ? presence.view : "outline",
    };
    const key = JSON.stringify(next);
    if (key === JSON.stringify(this.#desired)) return;
    this.#desired = next;
    if (this.#presenceTimer !== null) return;
    // Leading send, then one trailing send at the throttle boundary.
    this.#flushPresence();
    this.#presenceTimer = setTimeout(() => {
      this.#presenceTimer = null;
      this.#flushPresence();
    }, PRESENCE_THROTTLE_MS);
  }

  #flushPresence(): void {
    if (!this.#connected || !this.#socket || this.#socket.readyState !== 1 || !this.#desired) return;
    const key = JSON.stringify(this.#desired);
    if (key === this.#sentPresenceKey) return;
    this.#sentPresenceKey = key;
    try {
      this.#socket.send(JSON.stringify({ type: "presence", ...this.#desired }));
    } catch {
      // The close handler reconnects; presence is resent after welcome.
    }
  }

  #setStatus(next: LiveStatus): void {
    if (this.#status === next) return;
    this.#status = next;
    this.#opts.onStatus?.(next);
  }

  #setPeers(next: Map<string, LivePeer>): void {
    this.#peers = next;
    this.#snapshot = [...next.values()].sort((a, b) => a.clientId.localeCompare(b.clientId));
    for (const listener of [...this.#listeners]) listener();
  }

  #clearTimers(): void {
    if (this.#retryTimer !== null) clearTimeout(this.#retryTimer);
    if (this.#presenceTimer !== null) clearTimeout(this.#presenceTimer);
    if (this.#openTimer !== null) clearTimeout(this.#openTimer);
    this.#retryTimer = null;
    this.#presenceTimer = null;
    this.#openTimer = null;
  }

  async #connect(): Promise<void> {
    if (this.#stopped || this.#fatal) return;
    const generation = ++this.#generation;
    this.#setStatus("connecting");
    let ticket: string;
    try {
      const issued = await this.#opts.api.createLiveTicket(this.#opts.outlineId);
      ticket = issued.ticket;
      this.#role = issued.role;
    } catch (error) {
      if (generation !== this.#generation || this.#stopped) return;
      if (
        error instanceof SyncApiError &&
        ([401, 403, 410].includes(error.status) ||
          (error.status === 404 && !this.#opts.allowNotFound))
      ) {
        this.#fatal = true;
        this.#setStatus("offline");
        return;
      }
      this.#setStatus("offline");
      this.#scheduleReconnect(generation);
      return;
    }
    if (generation !== this.#generation || this.#stopped) return;

    let socket: LiveSocket;
    try {
      const url = liveWebSocketUrl(this.#opts.baseUrl, this.#opts.outlineId, ticket);
      socket = (this.#opts.webSocketFactory ?? defaultSocket)(url);
    } catch {
      this.#setStatus("offline");
      this.#scheduleReconnect(generation);
      return;
    }
    this.#socket = socket;
    this.#connected = false;
    this.#sentPresenceKey = "";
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
      this.#connected = true;
      this.#attempt = 0;
      this.#clearOpenTimer();
      this.#setStatus("connected");
      this.#flushPresence();
    });
    socket.addEventListener("message", (event) => {
      if (generation !== this.#generation || this.#socket !== socket) return;
      const message = decodeMessage((event as MessageEvent).data);
      if (!message) return;
      this.#handleMessage(message);
    });
    const onClose = () => {
      if (generation !== this.#generation || this.#socket !== socket) return;
      this.#handleClose(generation, socket);
    };
    socket.addEventListener("close", onClose);
    socket.addEventListener("error", () => {
      // Browsers always fire close after error; just make sure a stuck opening socket retries.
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

  #handleClose(generation: number, socket: LiveSocket): void {
    if (this.#socket !== socket) return;
    this.#socket = null;
    this.#connected = false;
    this.#clearOpenTimer();
    if (generation !== this.#generation) return;
    this.#setPeers(new Map());
    this.#sentPresenceKey = "";
    this.#setStatus("offline");
    if (!this.#stopped && !this.#fatal) this.#scheduleReconnect(generation);
  }

  #scheduleReconnect(generation: number): void {
    if (this.#stopped || this.#fatal || this.#retryTimer !== null) return;
    const delay = Math.min(MAX_RETRY_MS, 1000 * 2 ** Math.min(this.#attempt, 4));
    this.#attempt++;
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = null;
      if (generation !== this.#generation) return;
      void this.#connect();
    }, delay);
  }

  #handleMessage(message: Record<string, unknown>): void {
    switch (message.type) {
      case "welcome": {
        this.#clientId = typeof message.clientId === "string" ? message.clientId : null;
        if (typeof message.role === "string" && ["owner", "editor", "viewer"].includes(message.role)) {
          this.#role = message.role as OutlineMemberRole;
          this.#opts.onRole?.(this.#role);
        }
        const peers = new Map<string, LivePeer>();
        if (Array.isArray(message.peers)) {
          for (const item of message.peers) {
            if (typeof item !== "object" || item === null) continue;
            const peer = asPeer(item as Record<string, unknown>);
            if (peer && peer.clientId !== this.#clientId) peers.set(peer.clientId, peer);
          }
        }
        this.#setPeers(peers);
        this.#flushPresence();
        this.#opts.onUpdate?.();
        break;
      }
      case "presence": {
        const peer = asPeer(message);
        if (!peer || peer.clientId === this.#clientId) break;
        const next = new Map(this.#peers);
        next.set(peer.clientId, peer);
        this.#setPeers(next);
        break;
      }
      case "left": {
        const id = typeof message.clientId === "string" ? message.clientId : "";
        if (!id || !this.#peers.has(id)) break;
        const next = new Map(this.#peers);
        next.delete(id);
        this.#setPeers(next);
        break;
      }
      case "update":
        this.#opts.onUpdate?.();
        break;
      case "deleted":
        this.#fatal = true;
        this.#opts.onDeleted?.();
        break;
      case "revoked":
        this.#fatal = true;
        this.#opts.onRevoked?.();
        break;
      case "role": {
        const role = message.role;
        if (role === "owner" || role === "editor" || role === "viewer") {
          this.#role = role;
          this.#opts.onRole?.(role);
        }
        break;
      }
      default:
        break;
    }
  }
}
