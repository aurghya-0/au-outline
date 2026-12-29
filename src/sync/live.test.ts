import { describe, expect, it, vi } from "vitest";
import { LiveSession } from "./live";
import type { LiveSocket } from "./live";
import { MemorySyncApi } from "./testApi";

class FakeSocket implements LiveSocket {
  readyState = 0;
  sent: string[] = [];
  listeners = new Map<string, Array<(event: MessageEvent | Event) => void>>();
  readonly url: string;

  constructor(url: string) {
    this.url = url;
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit("close", {} as Event);
  }

  addEventListener(type: string, listener: (event: MessageEvent | Event) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  emit(type: string, event: MessageEvent | Event): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
  }

  open(): void {
    this.readyState = 1;
    this.emit("open", {} as Event);
  }

  message(payload: unknown): void {
    this.emit("message", { data: JSON.stringify(payload) } as MessageEvent);
  }
}

function peer(clientId: string, username: string, nodeId: string | null, anchor = 0, focus = anchor) {
  return {
    type: "presence",
    clientId,
    userId: `u-${clientId}`,
    username,
    color: 2,
    nodeId,
    anchor,
    focus,
    view: "outline",
  };
}

describe("LiveSession", () => {
  it("connects with a ticket, relays presence and reacts to live messages", async () => {
    const api = new MemorySyncApi();
    const sockets: FakeSocket[] = [];
    const updates: number[] = [];
    const roles: string[] = [];
    let revoked = 0;
    const live = new LiveSession({
      baseUrl: "https://sync.example.com/",
      outlineId: "doc",
      api,
      onUpdate: () => updates.push(updates.length + 1),
      onRole: (role) => roles.push(role),
      onRevoked: () => {
        revoked++;
      },
      webSocketFactory: (url) => {
        const socket = new FakeSocket(url);
        sockets.push(socket);
        return socket;
      },
    });
    live.start();
    await vi.waitFor(() => expect(sockets.length).toBe(1));
    const socket = sockets[0]!;
    expect(socket.url).toBe("wss://sync.example.com/api/outlines/doc/live?ticket=test-ticket");

    socket.open();
    live.publishPresence({ nodeId: "n1", anchor: 2, focus: 4, view: "outline" });
    expect(socket.sent.map((item) => JSON.parse(item))).toEqual([
      { type: "presence", nodeId: "n1", anchor: 2, focus: 4, view: "outline" },
    ]);

    socket.message({
      type: "welcome",
      clientId: "self",
      role: "editor",
      peers: [peer("p1", "alice", "n1", 1, 1)],
    });
    expect(live.getRole()).toBe("editor");
    expect(live.getSnapshot().map((item) => item.username)).toEqual(["alice"]);
    expect(updates).toHaveLength(1);

    socket.message(peer("p2", "bob", "n2", 3, 7));
    expect(live.getSnapshot().map((item) => item.username)).toEqual(["alice", "bob"]);
    socket.message({ type: "left", clientId: "p1" });
    expect(live.getSnapshot().map((item) => item.username)).toEqual(["bob"]);
    socket.message({ type: "update", cursor: 4 });
    socket.message({ type: "role", role: "viewer" });
    expect(live.getRole()).toBe("viewer");
    expect(updates).toHaveLength(2);
    expect(roles).toEqual(["editor", "viewer"]);
    socket.message({ type: "revoked" });
    expect(revoked).toBe(1);
    live.stop();
  });

  it("reconnects after an unexpected close and fetches a fresh ticket", async () => {
    const api = new MemorySyncApi();
    const sockets: FakeSocket[] = [];
    const statuses: string[] = [];
    const live = new LiveSession({
      baseUrl: "https://sync.example.com",
      outlineId: "doc",
      api,
      onStatus: (status) => statuses.push(status),
      webSocketFactory: (url) => {
        const socket = new FakeSocket(url);
        sockets.push(socket);
        return socket;
      },
    });
    live.start();
    await vi.waitFor(() => expect(sockets.length).toBe(1));
    sockets[0]!.open();
    expect(statuses.at(-1)).toBe("connected");
    sockets[0]!.close();
    expect(statuses.at(-1)).toBe("offline");
    await vi.waitFor(() => expect(sockets.length).toBe(2), { timeout: 2500 });
    sockets[1]!.open();
    expect(statuses.at(-1)).toBe("connected");
    live.stop();
  });
});
