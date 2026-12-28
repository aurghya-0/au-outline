import { afterEach, describe, expect, it, vi } from "vitest";
import { OutlineStore } from "../store/outlineStore";
import { sha256Hex, unframeBlob, utf8Encode } from "./blob";
import {
  OutlineSyncEngine,
  defaultSyncState,
  deleteRemoteOutline,
  listRemoteOutlineIds,
  parseSyncState,
} from "./engine";
import type { SyncEngineOptions, SyncState, SyncStateStore, SyncStatus } from "./engine";
import type { RemoteEntry, RemoteGetResult, SyncEndpoint } from "./transport";

interface Call {
  method: "list" | "get" | "put" | "delete";
  key: string;
  etag?: string;
}

/** In-memory blob store with ETags, conditional GET and fault injection. */
class MemoryEndpoint implements SyncEndpoint {
  objects = new Map<string, Uint8Array>();
  etags = new Map<string, string>();
  calls: Call[] = [];
  failPut: ((key: string) => Error | null) | null = null;
  failGet: ((key: string) => Error | null) | null = null;
  #counter = 0;

  async list(prefix: string): Promise<RemoteEntry[]> {
    this.calls.push({ method: "list", key: prefix });
    const entries: RemoteEntry[] = [];
    for (const [key, bytes] of this.objects) {
      if (key.startsWith(prefix)) {
        entries.push({ key, size: bytes.length, etag: this.etags.get(key)! });
      }
    }
    entries.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    return entries;
  }

  async get(key: string, etag?: string): Promise<RemoteGetResult> {
    this.calls.push({ method: "get", key, etag });
    const failure = this.failGet?.(key);
    if (failure) throw failure;
    const bytes = this.objects.get(key);
    if (!bytes) return { status: 404, etag: null };
    const currentEtag = this.etags.get(key)!;
    if (etag && etag === currentEtag) return { status: 304, etag: currentEtag };
    return { status: 200, body: bytes.slice(), etag: currentEtag };
  }

  async put(key: string, bytes: Uint8Array): Promise<{ etag: string | null }> {
    this.calls.push({ method: "put", key });
    const failure = this.failPut?.(key);
    if (failure) throw failure;
    this.objects.set(key, bytes.slice());
    const etag = `e${++this.#counter}`;
    this.etags.set(key, etag);
    return { etag };
  }

  async delete(key: string): Promise<void> {
    this.calls.push({ method: "delete", key });
    this.objects.delete(key);
    this.etags.delete(key);
  }

  clearCalls(): void {
    this.calls = [];
  }
}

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
  endpoint: SyncEndpoint,
  deviceId: string,
  opts: Partial<SyncEngineOptions> = {},
  stateStore: MemoryStateStore = new MemoryStateStore(),
) {
  const store = OutlineStore.empty();
  const engine = new OutlineSyncEngine({
    outlineId: OUTLINE,
    deviceId,
    store,
    endpoint,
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

function stateOf(store: MemoryStateStore): SyncState {
  return store.raw === null ? defaultSyncState("dev") : parseSyncState(store.raw, "dev");
}

describe("sync state", () => {
  it("parses valid state and fills defaults for missing optional fields", () => {
    expect(defaultSyncState("d1")).toMatchObject({ version: 1, deviceId: "d1", seq: 0, frontier: {} });
    const parsed = parseSyncState(JSON.stringify({ version: 1, deviceId: "d9", seq: 4 }), "fallback");
    expect(parsed).toEqual({
      version: 1,
      deviceId: "d9",
      seq: 4,
      lastPushedVV: {},
      frontier: {},
      snapshot: null,
      indexEtags: {},
      indexSeqs: {},
      shardsSinceSnapshot: 0,
      bytesSinceSnapshot: 0,
    });
    const noDevice = parseSyncState(JSON.stringify({ version: 1 }), "fallback");
    expect(noDevice.deviceId).toBe("fallback");
  });

  it("rejects corrupt state instead of silently resetting", () => {
    expect(() => parseSyncState("{bad", "d")).toThrow(/invalid JSON/);
    expect(() => parseSyncState("[]", "d")).toThrow(/root/);
    expect(() => parseSyncState(JSON.stringify({ version: 2 }), "d")).toThrow(/version/);
    expect(() =>
      parseSyncState(JSON.stringify({ version: 1, frontier: { a: -1 } }), "d"),
    ).toThrow(/frontier/);
    expect(() =>
      parseSyncState(JSON.stringify({ version: 1, lastPushedVV: { a: 1.5 } }), "d"),
    ).toThrow(/lastPushedVV/);
    expect(() =>
      parseSyncState(JSON.stringify({ version: 1, indexEtags: { a: 7 } }), "d"),
    ).toThrow(/indexEtags/);
    expect(() =>
      parseSyncState(JSON.stringify({ version: 1, snapshot: { file: 5 } }), "d"),
    ).toThrow(/snapshot/);
  });
});

describe("OutlineSyncEngine", () => {
  it("two offline replicas converge in both directions", async () => {
    const endpoint = new MemoryEndpoint();
    const a = makeDevice(endpoint, "dev-a");
    const b = makeDevice(endpoint, "dev-b");
    await a.engine.start();
    await b.engine.start();

    const a1 = a.store.insertNode({ parentId: null, text: "From A" })!;
    a.store.insertNode({ parentId: a1, text: "A child" });
    b.store.insertNode({ parentId: null, text: "From B" });
    expect(a.store.rows()).toHaveLength(2);
    expect(b.store.rows()).toHaveLength(1);

    await a.engine.syncNow();
    await b.engine.syncNow();
    await a.engine.syncNow();

    expect(a.engine.status()).toEqual({ phase: "synced", pending: 0, error: undefined });
    expect(b.engine.status()).toEqual({ phase: "synced", pending: 0, error: undefined });
    expect(lines(a.store)).toEqual(lines(b.store));
    expect(lines(a.store).sort()).toEqual(["  A child", "From A", "From B"]);
    expect(endpoint.objects.has(`o/${OUTLINE}/dev/dev-a/1.bin`)).toBe(true);
    expect(endpoint.objects.has(`o/${OUTLINE}/dev/dev-a/index.json`)).toBe(true);
    expect(endpoint.objects.has(`o/${OUTLINE}/dev/dev-b/1.bin`)).toBe(true);
    expect(stateOf(a.stateStore).frontier).toEqual({ "dev-a": 1, "dev-b": 1 });
    expect(stateOf(b.stateStore).frontier).toEqual({ "dev-a": 1, "dev-b": 1 });
  });

  it("merges concurrent edits to the same node across devices", async () => {
    const endpoint = new MemoryEndpoint();
    const a = makeDevice(endpoint, "dev-a");
    const b = makeDevice(endpoint, "dev-b");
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

  it("lets a new device boot from a snapshot without fetching covered shards", async () => {
    const endpoint = new MemoryEndpoint();
    const a = makeDevice(endpoint, "dev-a", { snapshotShards: 1 });
    await a.engine.start();
    a.store.insertNode({ parentId: null, text: "Snapshotted" });
    await a.engine.syncNow();

    const snapshotJson = JSON.parse(new TextDecoder().decode(endpoint.objects.get(`o/${OUTLINE}/snapshot.json`)!)) as {
      file: string;
      covers: Record<string, number>;
    };
    expect(snapshotJson.covers).toEqual({ "dev-a": 1 });
    expect(endpoint.objects.has(`o/${OUTLINE}/${snapshotJson.file}`)).toBe(true);
    const snapBytes = endpoint.objects.get(`o/${OUTLINE}/${snapshotJson.file}`)!;
    const hash = snapshotJson.file.slice("snap/".length, -".bin".length);
    expect(await sha256Hex(snapBytes)).toBe(hash);
    expect(unframeBlob(snapBytes).length).toBeGreaterThan(0);

    const freshState = new MemoryStateStore();
    const c = makeDevice(endpoint, "dev-c", {}, freshState);
    await c.engine.start();
    endpoint.clearCalls();
    await c.engine.syncNow();

    expect(lines(c.store)).toEqual(["Snapshotted"]);
    expect(c.engine.status().phase).toBe("synced");
    const chunkGets = endpoint.calls.filter((call) => call.method === "get" && call.key.endsWith(".bin") && call.key.includes("/dev/"));
    expect(chunkGets).toEqual([]);
    expect(endpoint.calls.some((call) => call.method === "get" && call.key === `o/${OUTLINE}/snapshot.json`)).toBe(true);
    expect(endpoint.calls.some((call) => call.method === "get" && call.key === `o/${OUTLINE}/${snapshotJson.file}`)).toBe(true);
  });

  it("merges a remote snapshot over local unpushed edits and keeps them pending", async () => {
    const endpoint = new MemoryEndpoint();
    const a = makeDevice(endpoint, "dev-a", { snapshotShards: 1 });
    await a.engine.start();
    a.store.insertNode({ parentId: null, text: "Remote base" });
    await a.engine.syncNow();
    expect(endpoint.objects.has(`o/${OUTLINE}/snapshot.json`)).toBe(true);

    const b = makeDevice(endpoint, "dev-b");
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

  it("compacts only after the configured shard threshold and verifies snapshot hashes", async () => {
    const endpoint = new MemoryEndpoint();
    const a = makeDevice(endpoint, "dev-a", { snapshotShards: 2 });
    await a.engine.start();
    const n1 = a.store.insertNode({ parentId: null, text: "one" })!;
    await a.engine.syncNow();
    expect(endpoint.objects.has(`o/${OUTLINE}/snapshot.json`)).toBe(false);

    a.store.editText(n1, 3, 0, "!");
    await a.engine.syncNow();
    expect(endpoint.objects.has(`o/${OUTLINE}/snapshot.json`)).toBe(true);
    const first = stateOf(a.stateStore);
    expect(first.shardsSinceSnapshot).toBe(0);
    expect(first.snapshot?.covers).toEqual({ "dev-a": 2 });

    // A new device reading a corrupted snapshot fails loudly and imports nothing.
    const file = first.snapshot!.file;
    const original = endpoint.objects.get(`o/${OUTLINE}/${file}`)!;
    endpoint.objects.set(`o/${OUTLINE}/${file}`, utf8Encode("tampered"));
    const c = makeDevice(endpoint, "dev-c");
    await c.engine.start();
    await c.engine.syncNow();
    expect(c.engine.status().phase).toBe("offline");
    expect(c.engine.status().error).toMatch(/hash mismatch/);
    expect(c.store.rows()).toHaveLength(0);

    endpoint.objects.set(`o/${OUTLINE}/${file}`, original);
    await c.engine.syncNow();
    expect(c.engine.status().phase).toBe("synced");
    expect(lines(c.store)).toEqual(["one!"]);
  });

  it("recovers from an older snapshot pointer by replaying newer shards", async () => {
    const endpoint = new MemoryEndpoint();
    const a = makeDevice(endpoint, "dev-a", { snapshotShards: 1 });
    await a.engine.start();
    const root = a.store.insertNode({ parentId: null, text: "v1" })!;
    await a.engine.syncNow();
    const olderPointer = endpoint.objects.get(`o/${OUTLINE}/snapshot.json`)!.slice();
    a.store.editText(root, 2, 0, "b");
    await a.engine.syncNow();
    a.store.editText(root, 3, 0, "c");
    await a.engine.syncNow();
    expect(JSON.parse(new TextDecoder().decode(endpoint.objects.get(`o/${OUTLINE}/snapshot.json`)!))).not.toEqual(
      JSON.parse(new TextDecoder().decode(olderPointer)),
    );

    // Simulate a racing compaction that overwrote snapshot.json with an older pointer.
    endpoint.objects.set(`o/${OUTLINE}/snapshot.json`, olderPointer);

    const c = makeDevice(endpoint, "dev-c");
    await c.engine.start();
    await c.engine.syncNow();
    expect(c.engine.status().phase).toBe("synced");
    expect(lines(c.store)).toEqual(["v1bc"]);
  });

  it("resumes after a missing middle shard and does not refetch applied shards", async () => {
    const endpoint = new MemoryEndpoint();
    const a = makeDevice(endpoint, "dev-a");
    await a.engine.start();
    const root = a.store.insertNode({ parentId: null, text: "1" })!;
    await a.engine.syncNow();
    a.store.editText(root, 1, 0, "2");
    await a.engine.syncNow();
    a.store.editText(root, 2, 0, "3");
    await a.engine.syncNow();
    expect([...endpoint.objects.keys()].filter((k) => k.endsWith(".bin")).sort()).toEqual([
      `o/${OUTLINE}/dev/dev-a/1.bin`,
      `o/${OUTLINE}/dev/dev-a/2.bin`,
      `o/${OUTLINE}/dev/dev-a/3.bin`,
    ]);

    const missing = endpoint.objects.get(`o/${OUTLINE}/dev/dev-a/2.bin`)!;
    endpoint.objects.delete(`o/${OUTLINE}/dev/dev-a/2.bin`);

    const b = makeDevice(endpoint, "dev-b");
    await b.engine.start();
    await b.engine.syncNow();
    expect(b.engine.status().phase).toBe("offline");
    expect(b.engine.status().error).toMatch(/missing sync chunk dev-a\/2/);
    expect(stateOf(b.stateStore).frontier).toEqual({ "dev-a": 1 });
    expect(lines(b.store)).toEqual(["1"]);

    endpoint.objects.set(`o/${OUTLINE}/dev/dev-a/2.bin`, missing);
    endpoint.clearCalls();
    await b.engine.syncNow();
    expect(b.engine.status().phase).toBe("synced");
    expect(lines(b.store)).toEqual(["123"]);
    expect(stateOf(b.stateStore).frontier).toEqual({ "dev-a": 3 });

    const gets = endpoint.calls.filter((call) => call.method === "get");
    expect(gets.some((call) => call.key.endsWith("dev-a/1.bin"))).toBe(false);
    expect(gets.some((call) => call.key.endsWith("dev-a/2.bin"))).toBe(true);
    expect(gets.some((call) => call.key.endsWith("dev-a/3.bin"))).toBe(true);
    const indexGets = gets.filter((call) => call.key.endsWith("index.json"));
    expect(indexGets).toHaveLength(1);
    expect(indexGets[0]!.etag).toBeUndefined(); // stale cache must not mask the missing chunk

    endpoint.clearCalls();
    await b.engine.syncNow();
    expect(b.engine.status().phase).toBe("synced");
    const quietGets = endpoint.calls.filter((call) => call.method === "get");
    // snapshot.json has no ETag when the server has no snapshot yet (404).
    expect(
      quietGets.filter((call) => !call.key.endsWith("/snapshot.json")).every((call) => call.etag !== undefined),
    ).toBe(true);
    expect(quietGets.some((call) => call.key.endsWith(".bin") && call.key.includes("/dev/"))).toBe(false);
  });

  it("keeps local data when the index write fails after a shard upload and retries the same seq", async () => {
    const endpoint = new MemoryEndpoint();
    const a = makeDevice(endpoint, "dev-a");
    const b = makeDevice(endpoint, "dev-b");
    await a.engine.start();
    await b.engine.start();

    a.store.insertNode({ parentId: null, text: "Must survive" });
    endpoint.failPut = (key) => (key.endsWith("/index.json") ? new Error("network down") : null);
    await a.engine.syncNow();
    expect(a.engine.status().phase).toBe("offline");
    expect(a.engine.status().error).toBe("network down");
    expect((a.engine.status().pending)).toBeGreaterThan(0);
    expect(lines(a.store)).toEqual(["Must survive"]);
    expect(endpoint.objects.has(`o/${OUTLINE}/dev/dev-a/1.bin`)).toBe(true);
    expect(endpoint.objects.has(`o/${OUTLINE}/dev/dev-a/index.json`)).toBe(false);
    expect(stateOf(a.stateStore).seq).toBe(0);

    // B sees nothing because the index is what advertises shards.
    await b.engine.syncNow();
    expect(b.store.rows()).toHaveLength(0);

    endpoint.failPut = null;
    await a.engine.syncNow();
    expect(a.engine.status()).toEqual({ phase: "synced", pending: 0, error: undefined });
    expect(stateOf(a.stateStore).seq).toBe(1);
    expect([...endpoint.objects.keys()].filter((k) => k.includes("/dev/dev-a/")).sort()).toEqual([
      `o/${OUTLINE}/dev/dev-a/1.bin`,
      `o/${OUTLINE}/dev/dev-a/index.json`,
    ]);

    await b.engine.syncNow();
    expect(lines(b.store)).toEqual(["Must survive"]);
    expect(lines(a.store)).toEqual(lines(b.store));
  });

  it("auto-pushes after the local edit debounce and clears pending", async () => {
    vi.useFakeTimers();
    const endpoint = new MemoryEndpoint();
    const a = makeDevice(endpoint, "dev-a", { pushDebounceMs: 50 });
    await a.engine.start();
    a.store.insertNode({ parentId: null, text: "debounced" });
    expect(a.engine.status()).toEqual({ phase: "pending", pending: 1, error: undefined });
    expect(endpoint.calls.some((c) => c.method === "put")).toBe(false);

    await vi.advanceTimersByTimeAsync(49);
    expect(endpoint.calls.some((c) => c.method === "put")).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    await a.engine.pushNow(); // flush the queued auto-push

    expect(endpoint.objects.has(`o/${OUTLINE}/dev/dev-a/1.bin`)).toBe(true);
    expect(a.engine.status()).toEqual({ phase: "synced", pending: 0, error: undefined });
  });

  it("retries an offline sync automatically with bounded backoff", async () => {
    vi.useFakeTimers();
    const endpoint = new MemoryEndpoint();
    const a = makeDevice(endpoint, "dev-a", { retryBaseMs: 10, retryMaxMs: 100 });
    await a.engine.start();
    a.store.insertNode({ parentId: null, text: "retry me" });
    endpoint.failPut = () => new Error("offline");
    await a.engine.syncNow();
    expect(a.engine.status().phase).toBe("offline");
    expect(a.engine.status().error).toBe("offline");

    endpoint.failPut = null;
    await vi.advanceTimersByTimeAsync(10);
    await a.engine.syncNow();
    expect(a.engine.status()).toEqual({ phase: "synced", pending: 0, error: undefined });
    expect(endpoint.objects.has(`o/${OUTLINE}/dev/dev-a/1.bin`)).toBe(true);
    // No stray retry timers left: advancing time does not cause more writes.
    const writes = endpoint.calls.filter((c) => c.method === "put").length;
    await vi.advanceTimersByTimeAsync(1000);
    expect(endpoint.calls.filter((c) => c.method === "put").length).toBe(writes);
  });

  it("tracks local commits made during an in-flight push as pending", async () => {
    const endpoint = new MemoryEndpoint();
    const a = makeDevice(endpoint, "dev-a", { pushDebounceMs: 20 });
    await a.engine.start();
    const first = a.store.insertNode({ parentId: null, text: "first" })!;
    const originalPut = endpoint.put.bind(endpoint);
    let injected = false;
    endpoint.put = async (key, bytes) => {
      const result = await originalPut(key, bytes);
      if (!injected && key.endsWith("/1.bin")) {
        injected = true;
        a.store.editText(first, 5, 0, " more");
      }
      return result;
    };
    await a.engine.pushNow();
    expect(a.engine.status()).toEqual({ phase: "pending", pending: 1, error: undefined });
    await a.engine.pushNow();
    expect(a.engine.status()).toEqual({ phase: "synced", pending: 0, error: undefined });
    expect(stateOf(a.stateStore).seq).toBe(2);
  });

  it("prunes covered shards and old snapshots only after all device frontiers are covered", async () => {
    const endpoint = new MemoryEndpoint();
    const a = makeDevice(endpoint, "dev-a", { snapshotShards: 1 });
    const b = makeDevice(endpoint, "dev-b");
    await a.engine.start();
    await b.engine.start();
    a.store.insertNode({ parentId: null, text: "one" });
    await a.engine.syncNow();
    await b.engine.syncNow();
    b.store.insertNode({ parentId: null, text: "two" });
    await b.engine.syncNow();

    // A's snapshot was taken before B's shard 1 existed.
    const blocked = await a.engine.pruneRemote();
    expect(blocked.blockedBy).toBe("dev-b");
    expect(blocked.deletedShards).toBe(0);
    expect(endpoint.objects.has(`o/${OUTLINE}/dev/dev-a/1.bin`)).toBe(true);

    // A pulls B, pushes a local edit (which compacts), so the snapshot now covers both.
    await a.engine.syncNow();
    a.store.insertNode({ parentId: null, text: "three" });
    await a.engine.syncNow();
    const pruned = await a.engine.pruneRemote();
    expect(pruned.blockedBy).toBeNull();
    expect(pruned.deletedShards).toBeGreaterThan(0);
    expect(endpoint.objects.has(`o/${OUTLINE}/dev/dev-a/1.bin`)).toBe(false);
    expect(endpoint.objects.has(`o/${OUTLINE}/dev/dev-b/1.bin`)).toBe(false);
    expect([...endpoint.objects.keys()].some((k) => k.includes("/snap/"))).toBe(true);

    // A fresh device rebuilds from the retained snapshot and subsequent state.
    const c = makeDevice(endpoint, "dev-c");
    await c.engine.start();
    await c.engine.syncNow();
    expect(lines(c.store)).toEqual(["one", "two", "three"]);
  });

  it("deletes all remote objects for one outline and lists the rest", async () => {
    const endpoint = new MemoryEndpoint();
    await endpoint.put("o/keep/dev/x/1.bin", new Uint8Array([1]));
    await endpoint.put("o/gone/snapshot.json", new Uint8Array([1]));
    await endpoint.put("o/gone/dev/x/1.bin", new Uint8Array([2]));
    expect(await deleteRemoteOutline(endpoint, "gone")).toBe(2);
    expect([...endpoint.objects.keys()]).toEqual(["o/keep/dev/x/1.bin"]);
    expect(await listRemoteOutlineIds(endpoint)).toEqual(["keep"]);
  });

  it("lists remote outline ids from o/ keys", async () => {
    const endpoint = new MemoryEndpoint();
    await endpoint.put("o/b-2/dev/x/1.bin", new Uint8Array([1]));
    await endpoint.put("o/a_1/snapshot.json", new Uint8Array([1]));
    await endpoint.put("o/a_1/dev/x/1.bin", new Uint8Array([1]));
    await endpoint.put("other/nope", new Uint8Array([1]));
    expect(await listRemoteOutlineIds(endpoint)).toEqual(["a_1", "b-2"]);
  });

  it("reports status changes to the status callback", async () => {
    const endpoint = new MemoryEndpoint();
    const statuses: SyncStatus[] = [];
    const a = makeDevice(endpoint, "dev-a", { onStatus: (s) => statuses.push(s) });
    await a.engine.start();
    a.store.insertNode({ parentId: null, text: "x" });
    await a.engine.syncNow();
    expect(statuses[0]?.phase).toBe("synced");
    expect(statuses.some((s) => s.phase === "pending")).toBe(true);
    expect(statuses.at(-1)).toEqual({ phase: "synced", pending: 0, error: undefined });
  });
});
