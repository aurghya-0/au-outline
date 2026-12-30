import { afterEach, describe, expect, it, vi } from "vitest";
import { OutlineStore } from "../store/outlineStore";
import { unframeBlob, utf8Encode } from "./blob";
import {
  OutlineSyncEngine,
  defaultSyncState,
  listRemoteOutlines,
  parseSyncState,
} from "./engine";
import type { SyncEngineOptions, SyncState, SyncStateStore, SyncStatus } from "./engine";
import { MemorySyncApi } from "./testApi";
import { SyncApiError } from "./transport";

class MemoryStateStore implements SyncStateStore {
  raw: string | null = null;
  reads = 0;
  writes = 0;
  async read(): Promise<string | null> {
    this.reads++;
    return this.raw;
  }
  async write(json: string): Promise<void> {
    this.writes++;
    this.raw = json;
  }
}

const OUTLINE = "outline-1";
const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
  vi.useRealTimers();
});

function makeDevice(
  api: MemorySyncApi,
  deviceId: string,
  opts: Partial<SyncEngineOptions> = {},
  stateStore: MemoryStateStore = new MemoryStateStore(),
) {
  const store = OutlineStore.empty();
  const engine = new OutlineSyncEngine({
    outlineId: OUTLINE,
    deviceId,
    store,
    api,
    stateStore,
    pushDebounceMs: 5000,
    pullIntervalMs: 0,
    retryBaseMs: 0,
    retryMaxMs: 0,
    ...opts,
  });
  cleanups.push(() => {
    engine.dispose();
    store.close();
  });
  return { store, engine, stateStore };
}

function lines(store: OutlineStore): string[] {
  return store.rows().map((r) => "  ".repeat(r.depth) + store.getText(r.id));
}

function stateOf(stateStore: MemoryStateStore): SyncState {
  return stateStore.raw === null ? defaultSyncState("dev") : parseSyncState(stateStore.raw, "dev");
}

describe("sync state v2", () => {
  it("parses valid state and fills defaults for missing optional fields", () => {
    expect(defaultSyncState("d1")).toMatchObject({
      version: 2,
      deviceId: "d1",
      cursor: 0,
      seq: 0,
      lastPushedVV: {},
      updatesSinceSnapshot: 0,
      bytesSinceSnapshot: 0,
    });
    expect(
      parseSyncState(
        JSON.stringify({ version: 2, deviceId: "d9", cursor: 4, seq: 2, lastPushedVV: { a: 1 } }),
        "fallback",
      ),
    ).toEqual({
      version: 2,
      deviceId: "d9",
      cursor: 4,
      seq: 2,
      lastPushedVV: { a: 1 },
      updatesSinceSnapshot: 0,
      bytesSinceSnapshot: 0,
    });
    expect(parseSyncState(JSON.stringify({ version: 2 }), "fallback").deviceId).toBe("fallback");
  });

  it("discards legacy v1 state and rejects corrupt v2 state", () => {
    expect(parseSyncState(JSON.stringify({ version: 1, seq: 7, frontier: { a: 9 } }), "d")).toEqual(
      defaultSyncState("d"),
    );
    expect(() => parseSyncState("{bad", "d")).toThrow(/invalid JSON/);
    expect(() => parseSyncState("[]", "d")).toThrow(/root/);
    expect(() => parseSyncState(JSON.stringify({ version: 3 }), "d")).toThrow(/version/);
    expect(() => parseSyncState(JSON.stringify({ version: 2, cursor: -1 }), "d")).toThrow(/cursor/);
    expect(() => parseSyncState(JSON.stringify({ version: 2, seq: 1.5 }), "d")).toThrow(/seq/);
    expect(() =>
      parseSyncState(JSON.stringify({ version: 2, lastPushedVV: { a: -1 } }), "d"),
    ).toThrow(/lastPushedVV/);
    expect(() =>
      parseSyncState(JSON.stringify({ version: 2, updatesSinceSnapshot: "bad" }), "d"),
    ).toThrow(/updatesSinceSnapshot/);
  });
});

describe("OutlineSyncEngine (cursor feed)", () => {
  it("two offline replicas converge in both directions and list outlines", async () => {
    const api = new MemorySyncApi();
    const a = makeDevice(api, "dev-a");
    const b = makeDevice(api, "dev-b");
    await a.engine.start();
    await b.engine.start();

    const a1 = a.store.insertNode({ parentId: null, text: "From A" })!;
    a.store.insertNode({ parentId: a1, text: "A child" });
    b.store.insertNode({ parentId: null, text: "From B" });
    await a.engine.syncNow();
    await b.engine.syncNow();
    await a.engine.syncNow();

    expect(a.engine.status()).toEqual({ phase: "synced", pending: 0, error: undefined });
    expect(b.engine.status()).toEqual({ phase: "synced", pending: 0, error: undefined });
    expect(lines(a.store).sort()).toEqual(["  A child", "From A", "From B"]);
    expect(lines(b.store)).toEqual(lines(a.store));
    expect(stateOf(a.stateStore).cursor).toBe(2);
    expect(stateOf(b.stateStore).cursor).toBe(2);
    expect(stateOf(a.stateStore).seq).toBe(1);
    expect(stateOf(b.stateStore).seq).toBe(1);
    expect(await listRemoteOutlines(api)).toEqual([
      expect.objectContaining({ id: OUTLINE, cursor: 2, deletedAt: null }),
    ]);
  });

  it("merges concurrent edits to the same node across devices", async () => {
    const api = new MemorySyncApi();
    const a = makeDevice(api, "dev-a");
    const b = makeDevice(api, "dev-b");
    await a.engine.start();
    await b.engine.start();
    const node = a.store.insertNode({ parentId: null, text: "Item" })!;
    await a.engine.syncNow();
    await b.engine.syncNow();
    expect(lines(b.store)).toEqual(["Item"]);
    const bNode = b.store.rows()[0]!.id;

    a.store.editText(node, 4, 0, " A");
    b.store.editText(bNode, 4, 0, " B");
    await a.engine.syncNow();
    await b.engine.syncNow();
    await a.engine.syncNow();

    expect(lines(a.store)).toEqual(lines(b.store));
    const merged = lines(a.store)[0]!;
    expect(merged).toContain("A");
    expect(merged).toContain("B");
    expect(a.engine.status().phase).toBe("synced");
  });

  it("lets a new device boot from a snapshot without fetching covered updates", async () => {
    const api = new MemorySyncApi();
    const a = makeDevice(api, "dev-a", { snapshotUpdates: 1 });
    await a.engine.start();
    a.store.insertNode({ parentId: null, text: "Snapshotted" });
    await a.engine.syncNow();

    const stored = api.outlines.get(OUTLINE)!;
    expect(stored.snapshot?.cursor).toBe(1);
    expect(unframeBlob(stored.snapshot!.bytes).length).toBeGreaterThan(0);

    const c = makeDevice(api, "dev-c", {}, new MemoryStateStore());
    await c.engine.start();
    api.clearCalls();
    await c.engine.syncNow();

    expect(lines(c.store)).toEqual(["Snapshotted"]);
    expect(c.engine.status().phase).toBe("synced");
    expect(api.calls.filter((call) => call.method === "getSnapshot")).toHaveLength(1);
    expect(api.calls.filter((call) => call.method === "getUpdate")).toEqual([]);
    expect(stateOf(c.stateStore).cursor).toBe(1);
  });

  it("merges a remote snapshot over local unpushed edits and keeps them pending", async () => {
    const api = new MemorySyncApi();
    const a = makeDevice(api, "dev-a", { snapshotUpdates: 1 });
    await a.engine.start();
    a.store.insertNode({ parentId: null, text: "Remote base" });
    await a.engine.syncNow();
    expect(api.outlines.get(OUTLINE)?.snapshot?.cursor).toBe(1);

    const b = makeDevice(api, "dev-b");
    await b.engine.start();
    b.store.insertNode({ parentId: null, text: "Local only" });
    await b.engine.pull();
    expect(lines(b.store).sort()).toEqual(["Local only", "Remote base"]);
    expect(b.engine.status()).toEqual({ phase: "pending", pending: 1, error: undefined });

    await b.engine.syncNow();
    expect(b.engine.status().phase).toBe("synced");
    await a.engine.syncNow();
    expect(lines(a.store)).toEqual(lines(b.store));
    expect(lines(a.store).sort()).toEqual(["Local only", "Remote base"]);
  });

  it("compacts after the configured update threshold and fails loudly on a bad snapshot hash", async () => {
    const api = new MemorySyncApi();
    const a = makeDevice(api, "dev-a", { snapshotUpdates: 2 });
    await a.engine.start();
    const n1 = a.store.insertNode({ parentId: null, text: "one" })!;
    await a.engine.syncNow();
    expect(api.outlines.get(OUTLINE)?.snapshot).toBeNull();

    a.store.editText(n1, 3, 0, "!");
    await a.engine.syncNow();
    const stored = api.outlines.get(OUTLINE)!;
    expect(stored.snapshot).not.toBeNull();
    expect(stored.snapshot?.cursor).toBe(2);
    expect(stateOf(a.stateStore).updatesSinceSnapshot).toBe(0);
    expect(stateOf(a.stateStore).bytesSinceSnapshot).toBe(0);

    const original = stored.snapshot!.bytes.slice();
    stored.snapshot!.bytes = utf8Encode("tampered");
    const c = makeDevice(api, "dev-c");
    await c.engine.start();
    await c.engine.syncNow();
    expect(c.engine.status().phase).toBe("offline");
    expect(c.engine.status().error).toMatch(/hash mismatch/);
    expect(c.store.rows()).toHaveLength(0);

    stored.snapshot!.bytes = original;
    await c.engine.syncNow();
    expect(c.engine.status().phase).toBe("synced");
    expect(lines(c.store)).toEqual(["one!"]);
  });

  it("retries the same device seq after a failed upload without losing local data", async () => {
    const api = new MemorySyncApi();
    const a = makeDevice(api, "dev-a");
    await a.engine.start();
    a.store.insertNode({ parentId: null, text: "Must survive" });
    api.failPutUpdate = () => new Error("network down");
    await a.engine.syncNow();
    expect(a.engine.status().phase).toBe("offline");
    expect(stateOf(a.stateStore).seq).toBe(0);
    expect(lines(a.store)).toEqual(["Must survive"]);

    api.failPutUpdate = null;
    await a.engine.syncNow();
    expect(a.engine.status()).toEqual({ phase: "synced", pending: 0, error: undefined });
    expect(stateOf(a.stateStore).seq).toBe(1);
  });

  it("auto-pushes after the debounce, retries offline, and keeps in-flight edits pending", async () => {
    vi.useFakeTimers();
    const api = new MemorySyncApi();
    const a = makeDevice(api, "dev-a", {
      pushDebounceMs: 50,
      retryBaseMs: 10,
      retryMaxMs: 100,
    });
    await a.engine.start();
    a.store.insertNode({ parentId: null, text: "debounced" });
    expect(a.engine.status()).toEqual({ phase: "pending", pending: 1, error: undefined });
    expect(api.calls.filter((call) => call.method === "putUpdate")).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(49);
    expect(api.calls.filter((call) => call.method === "putUpdate")).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2);
    await a.engine.pushNow();
    expect(api.outlines.get(OUTLINE)?.updates).toHaveLength(1);
    expect(a.engine.status()).toEqual({ phase: "synced", pending: 0, error: undefined });

    const retryApi = new MemorySyncApi();
    const b = makeDevice(retryApi, "dev-b", { retryBaseMs: 10, retryMaxMs: 100 });
    await b.engine.start();
    b.store.insertNode({ parentId: null, text: "retry me" });
    retryApi.failPutUpdate = () => new Error("offline");
    await b.engine.syncNow();
    expect(b.engine.status().phase).toBe("offline");
    retryApi.failPutUpdate = null;
    await vi.advanceTimersByTimeAsync(10);
    await b.engine.syncNow();
    expect(b.engine.status()).toEqual({ phase: "synced", pending: 0, error: undefined });

    const inflightApi = new MemorySyncApi();
    const c = makeDevice(inflightApi, "dev-c", { pushDebounceMs: 20 });
    await c.engine.start();
    const first = c.store.insertNode({ parentId: null, text: "first" })!;
    const originalPut = inflightApi.putUpdate.bind(inflightApi);
    let injected = false;
    inflightApi.putUpdate = async (outlineId, deviceId, seq, payload) => {
      const result = await originalPut(outlineId, deviceId, seq, payload);
      if (!injected) {
        injected = true;
        c.store.editText(first, 5, 0, " more");
      }
      return result;
    };
    await c.engine.pushNow();
    expect(c.engine.status()).toEqual({ phase: "pending", pending: 1, error: undefined });
    await c.engine.pushNow();
    expect(c.engine.status()).toEqual({ phase: "synced", pending: 0, error: undefined });
    expect(stateOf(c.stateStore).seq).toBe(2);
  });

  it("recovers after an offline pull and exposes status changes", async () => {
    const api = new MemorySyncApi();
    const a = makeDevice(api, "dev-a");
    await a.engine.start();
    a.store.insertNode({ parentId: null, text: "remote row" });
    await a.engine.syncNow();

    const b = makeDevice(api, "dev-b");
    await b.engine.start();
    api.failGetChanges = () => new Error("offline");
    await b.engine.syncNow();
    expect(b.engine.status().phase).toBe("offline");
    expect(b.store.rows()).toHaveLength(0);

    api.failGetChanges = null;
    await b.engine.syncNow();
    expect(b.engine.status().phase).toBe("synced");
    expect(lines(b.store)).toEqual(["remote row"]);
    expect(stateOf(b.stateStore).cursor).toBe(1);
  });

  it("pulls remote changes promptly through the live wait watcher", async () => {
    const api = new MemorySyncApi();
    const a = makeDevice(api, "dev-a", { waitTimeoutMs: 100, pushDebounceMs: 5000 });
    const b = makeDevice(api, "dev-b");
    await a.engine.start();
    await b.engine.start();

    a.store.insertNode({ parentId: null, text: "base" });
    await a.engine.syncNow();
    await b.engine.syncNow();
    expect(lines(b.store)).toEqual(["base"]);

    b.store.editText(b.store.rows()[0]!.id, 4, 0, " live");
    await b.engine.syncNow();

    await vi.waitFor(
      () => {
        expect(lines(a.store)).toEqual(["base live"]);
      },
      { timeout: 1500, interval: 10 },
    );
    expect(a.engine.status().phase).toBe("synced");
  });

  it("invokes the conflict callback before merging concurrent offline edits", async () => {
    const api = new MemorySyncApi();
    let conflicts = 0;
    const a = makeDevice(api, "dev-a", {
      pushDebounceMs: 5000,
      onConflictMerge: async () => {
        conflicts++;
      },
    });
    const b = makeDevice(api, "dev-b", { pushDebounceMs: 5000 });
    await a.engine.start();
    await b.engine.start();

    a.store.insertNode({ parentId: null, text: "Item" });
    await a.engine.syncNow();
    await b.engine.syncNow();
    const id = a.store.rows()[0]!.id;
    const bId = b.store.rows()[0]!.id;

    a.store.editText(id, 4, 0, " local");
    b.store.editText(bId, 4, 0, " remote");
    await b.engine.syncNow();
    await a.engine.syncNow();

    expect(conflicts).toBe(1);
    expect(lines(a.store)[0]).toContain("local");
    expect(lines(a.store)[0]).toContain("remote");
    await b.engine.syncNow();
    expect(lines(b.store)).toEqual(lines(a.store));
  });

  it("notifies once when the live watcher sees a server tombstone", async () => {
    const api = new MemorySyncApi();
    const deleted: string[] = [];
    const a = makeDevice(api, "dev-a", {
      waitTimeoutMs: 100,
      onRemoteDelete: () => deleted.push("deleted"),
    });
    await a.engine.start();
    a.store.insertNode({ parentId: null, text: "row" });
    await a.engine.syncNow();
    await api.deleteOutline(OUTLINE);
    await vi.waitFor(() => expect(deleted).toHaveLength(1), { timeout: 1500, interval: 10 });
    await a.engine.syncNow();
    expect(deleted).toEqual(["deleted"]);
  });

  it("notifies on a 410 pull without surfacing an offline error", async () => {
    const api = new MemorySyncApi();
    let deleted = 0;
    const a = makeDevice(api, "dev-a", {
      onRemoteDelete: () => {
        deleted++;
      },
    });
    await a.engine.start();
    a.store.insertNode({ parentId: null, text: "row" });
    await a.engine.syncNow();
    await api.deleteOutline(OUTLINE);
    await a.engine.syncNow();
    expect(deleted).toBe(1);
    expect(a.engine.status().error).toBeUndefined();
  });

  it("pulls remote edits in read-only viewer mode without pushing local changes", async () => {
    const api = new MemorySyncApi();
    const writer = makeDevice(api, "dev-writer");
    await writer.engine.start();
    writer.store.insertNode({ parentId: null, text: "remote row" });
    await writer.engine.syncNow();
    expect(api.outlines.get(OUTLINE)?.cursor).toBe(1);

    const viewer = makeDevice(api, "dev-viewer", { readOnly: true });
    await viewer.engine.start();
    await viewer.engine.syncNow();
    expect(lines(viewer.store)).toEqual(["remote row"]);

    viewer.store.insertNode({ parentId: null, text: "local edit" });
    await viewer.engine.syncNow();
    await viewer.engine.compactNow();
    expect(api.outlines.get(OUTLINE)?.cursor).toBe(1);
    expect(api.outlines.get(OUTLINE)?.snapshot).toBeNull();
    expect(lines(viewer.store)).toEqual(["remote row", "local edit"]);
  });

  it("treats 404 as access lost for a shared outline", async () => {
    const api = new MemorySyncApi();
    let deleted = 0;
    const shared = makeDevice(api, "dev-shared", {
      remoteRequired: true,
      onRemoteDelete: () => {
        deleted++;
      },
    });
    await shared.engine.start();
    await shared.engine.syncNow();
    expect(deleted).toBe(1);
    expect(shared.engine.status().error).toBeUndefined();
  });

  it("pulls multi-chunk update feeds concurrently with batched imports and state writes", async () => {
    const api = new MemorySyncApi();
    const a = makeDevice(api, "dev-a", { snapshotUpdates: 1000 });
    const b = makeDevice(api, "dev-b", { snapshotUpdates: 1000 });
    await a.engine.start();
    await b.engine.start();
    for (let i = 0; i < 120; i++) {
      a.store.insertNode({ parentId: null, text: `row ${i}` });
      await a.engine.pushNow();
    }
    expect(api.outlines.get(OUTLINE)?.updates).toHaveLength(120);

    // Exercise the per-update fallback used with servers before the range endpoint.
    Object.defineProperty(api, "getUpdates", { value: undefined });
    api.clearCalls();
    let notifications = 0;
    const off = b.store.subscribe(() => notifications++);
    let active = 0;
    let maxActive = 0;
    const originalGetUpdate = api.getUpdate.bind(api);
    api.getUpdate = async (outlineId, cursor, expectedSha256) => {
      active++;
      maxActive = Math.max(maxActive, active);
      try {
        await new Promise((resolve) => setTimeout(resolve, 2));
        return await originalGetUpdate(outlineId, cursor, expectedSha256);
      } finally {
        active--;
      }
    };
    const writesBefore = b.stateStore.writes;
    await b.engine.syncNow();
    off();

    expect(lines(b.store)).toEqual(Array.from({ length: 120 }, (_, i) => `row ${i}`));
    expect(stateOf(b.stateStore).cursor).toBe(120);
    expect(api.calls.filter((call) => call.method === "getChanges")).toHaveLength(1);
    expect(api.calls.filter((call) => call.method === "getUpdate")).toHaveLength(120);
    expect(maxActive).toBeGreaterThan(1);
    expect(maxActive).toBeLessThanOrEqual(6);
    expect(b.stateStore.writes - writesBefore).toBe(3);
    expect(notifications).toBeLessThanOrEqual(3);
  });

  it("pulls a page through batched update-range requests", async () => {
    const api = new MemorySyncApi();
    const a = makeDevice(api, "dev-a", { snapshotUpdates: 1000 });
    const b = makeDevice(api, "dev-b", { snapshotUpdates: 1000 });
    await a.engine.start();
    await b.engine.start();
    for (let i = 0; i < 120; i++) {
      a.store.insertNode({ parentId: null, text: `row ${i}` });
      await a.engine.pushNow();
    }
    expect(api.outlines.get(OUTLINE)?.updates).toHaveLength(120);

    api.clearCalls();
    const writesBefore = b.stateStore.writes;
    await b.engine.syncNow();

    expect(lines(b.store)).toEqual(Array.from({ length: 120 }, (_, i) => `row ${i}`));
    expect(stateOf(b.stateStore).cursor).toBe(120);
    expect(api.calls.filter((call) => call.method === "getChanges")).toHaveLength(1);
    expect(api.calls.filter((call) => call.method === "getUpdates")).toHaveLength(3);
    expect(api.calls.filter((call) => call.method === "getUpdate")).toHaveLength(0);
    expect(b.stateStore.writes - writesBefore).toBe(3);
  });

  it("falls back to single-update downloads when the batch route returns 404", async () => {
    const api = new MemorySyncApi();
    const a = makeDevice(api, "dev-a", { snapshotUpdates: 1000 });
    const b = makeDevice(api, "dev-b", { snapshotUpdates: 1000 });
    await a.engine.start();
    await b.engine.start();
    a.store.insertNode({ parentId: null, text: "first" });
    await a.engine.pushNow();
    a.store.insertNode({ parentId: null, text: "second" });
    await a.engine.pushNow();

    api.clearCalls();
    api.getUpdates = async () => {
      api.calls.push({ method: "getUpdates", outlineId: OUTLINE });
      throw new SyncApiError(404, "not found");
    };
    await b.engine.syncNow();

    expect(lines(b.store)).toEqual(["first", "second"]);
    expect(api.calls.filter((call) => call.method === "getUpdates")).toHaveLength(1);
    expect(api.calls.filter((call) => call.method === "getUpdate")).toHaveLength(2);
  });

  it("reports status changes and compactNow snapshots at the applied cursor", async () => {
    const api = new MemorySyncApi();
    const statuses: SyncStatus[] = [];
    const a = makeDevice(api, "dev-a", { onStatus: (s) => statuses.push(s) });
    await a.engine.start();
    a.store.insertNode({ parentId: null, text: "x" });
    await a.engine.syncNow();
    expect(statuses[0]?.phase).toBe("synced");
    expect(statuses.some((s) => s.phase === "pending")).toBe(true);
    expect(statuses.at(-1)).toEqual({ phase: "synced", pending: 0, error: undefined });

    await a.engine.compactNow();
    expect(api.outlines.get(OUTLINE)?.snapshot?.cursor).toBe(1);
    expect(api.outlines.get(OUTLINE)?.updates).toEqual([]);
  });
});
