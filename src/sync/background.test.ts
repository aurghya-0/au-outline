import { afterEach, describe, expect, it } from "vitest";
import { openStore } from "../persistence";
import type { OpenOutlineData, OutlineStorage } from "../persistence";
import { OutlineStore } from "../store/outlineStore";
import { BackgroundSync } from "./background";
import { OutlineSyncEngine } from "./engine";
import type { SyncStateStore } from "./engine";
import { MemorySyncApi } from "./testApi";

class MemoryStorage implements OutlineStorage {
  outlines = new Map<string, Uint8Array>();
  records = new Map<string, Uint8Array[]>();
  async open(id: string): Promise<OpenOutlineData> {
    const snapshot = this.outlines.get(id);
    return {
      snapshot: snapshot ? snapshot.slice() : null,
      records: (this.records.get(id) ?? []).map((record) => record.slice()),
    };
  }
  async append(id: string, record: Uint8Array): Promise<void> {
    const list = this.records.get(id) ?? [];
    list.push(record.slice());
    this.records.set(id, list);
  }
  async compact(id: string, snapshot: Uint8Array): Promise<void> {
    this.outlines.set(id, snapshot.slice());
    this.records.delete(id);
  }
  async remove(id: string): Promise<void> {
    this.outlines.delete(id);
    this.records.delete(id);
  }
  async readIndex(): Promise<string | null> {
    return null;
  }
  async writeIndex(): Promise<void> {}
}

class MemoryStateStore implements SyncStateStore {
  raw: string | null = null;
  async read(): Promise<string | null> {
    return this.raw;
  }
  async write(json: string): Promise<void> {
    this.raw = json;
  }
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

function saveOutline(storage: MemoryStorage, id: string, title: string, text: string): void {
  const store = OutlineStore.empty();
  store.setTitle(title);
  store.insertNode({ parentId: null, text });
  storage.outlines.set(id, store.save());
  store.close();
}

describe("BackgroundSync", () => {
  it("reports an idle outline deleted on the server without an error", async () => {
    const storage = new MemoryStorage();
    const api = new MemorySyncApi();
    const remoteStore = OutlineStore.empty();
    remoteStore.insertNode({ parentId: null, text: "remote row" });
    const remote = new OutlineSyncEngine({
      outlineId: "gone",
      deviceId: "dev-remote",
      store: remoteStore,
      api,
      stateStore: new MemoryStateStore(),
      pushDebounceMs: 5000,
      pullIntervalMs: 0,
      retryBaseMs: 0,
      retryMaxMs: 0,
    });
    await remote.start();
    await remote.syncNow();
    remote.dispose();
    remoteStore.close();
    await api.deleteOutline("gone");
    saveOutline(storage, "gone", "Gone", "local row");
    const removed: string[] = [];
    const errors: string[] = [];
    const synced: string[] = [];
    const manager = new BackgroundSync({
      storage,
      api: () => api,
      outlines: () => [{ id: "gone", title: "Gone" }],
      openOutlineId: () => "other",
      deviceId: () => "dev-bg",
      stateStore: () => new MemoryStateStore(),
      intervalMs: 0,
      onRemoteDelete: (id) => removed.push(id),
      onError: (id, error) => errors.push(`${id}:${error.message}`),
      onSynced: (id) => synced.push(id),
    });
    cleanups.push(() => manager.dispose());
    await manager.syncAllNow();
    expect(removed).toEqual(["gone"]);
    expect(errors).toEqual([]);
    expect(synced).toEqual([]);
  });

  it("syncs non-open outlines one by one and leaves the open outline to its live engine", async () => {
    const storage = new MemoryStorage();
    saveOutline(storage, "o1", "Open", "open row");
    saveOutline(storage, "o2", "Idle", "idle row");
    saveOutline(storage, "o3", "Idle 2", "second row");
    const api = new MemorySyncApi();
    const states = new Map<string, MemoryStateStore>();
    const titles: Array<[string, string]> = [];
    const openId: string | null = "o1";
    const manager = new BackgroundSync({
      storage,
      api: () => api,
      outlines: () => [
        { id: "o1", title: "Open" },
        { id: "o2", title: "Idle" },
        { id: "o3", title: "Idle 2" },
      ],
      openOutlineId: () => openId,
      deviceId: () => "dev-bg",
      stateStore: (id) => {
        let state = states.get(id);
        if (!state) {
          state = new MemoryStateStore();
          states.set(id, state);
        }
        return state;
      },
      intervalMs: 0,
      onTitle: (id, title) => titles.push([id, title]),
    });
    cleanups.push(() => manager.dispose());

    await manager.syncAllNow();
    expect(api.outlines.has("o1")).toBe(false);
    expect(api.outlines.get("o2")?.updates[0]).toMatchObject({ deviceId: "dev-bg", seq: 1 });
    expect(api.outlines.get("o3")?.updates[0]).toMatchObject({ deviceId: "dev-bg", seq: 1 });
    expect(titles).toEqual([]);

    const pulled = OutlineStore.empty();
    pulled.setTitle("Remote title");
    pulled.insertNode({ parentId: null, text: "from remote" });
    const remote = new OutlineSyncEngine({
      outlineId: "o4",
      deviceId: "dev-remote",
      store: pulled,
      api,
      stateStore: new MemoryStateStore(),
      pushDebounceMs: 5000,
      pullIntervalMs: 0,
      retryBaseMs: 0,
      retryMaxMs: 0,
    });
    await remote.start();
    await remote.syncNow();
    remote.dispose();
    pulled.close();
    const empty = OutlineStore.empty();
    storage.outlines.set("o4", empty.save());
    empty.close();

    let o4Title = "placeholder";
    const manager2 = new BackgroundSync({
      storage,
      api: () => api,
      outlines: () => [{ id: "o4", title: o4Title }],
      openOutlineId: () => "o1",
      deviceId: () => "dev-bg-2",
      stateStore: () => new MemoryStateStore(),
      intervalMs: 0,
      onTitle: (id, title) => {
        expect(id).toBe("o4");
        o4Title = title;
      },
    });
    cleanups.push(() => manager2.dispose());
    await manager2.syncAllNow();
    expect(o4Title).toBe("Remote title");
  });

  it("reports per-outline errors without stopping the remaining outlines", async () => {
    const storage = new MemoryStorage();
    saveOutline(storage, "ok", "OK", "row");
    saveOutline(storage, "bad", "Bad", "row");
    const api = new MemorySyncApi();
    api.failPutUpdate = (id) => (id === "bad" ? new Error("boom") : null);
    const errors: Array<[string, string]> = [];
    const synced: string[] = [];
    const manager = new BackgroundSync({
      storage,
      api: () => api,
      outlines: () => [
        { id: "bad", title: "Bad" },
        { id: "ok", title: "OK" },
      ],
      openOutlineId: () => null,
      deviceId: () => "dev-bg",
      stateStore: () => new MemoryStateStore(),
      intervalMs: 0,
      onError: (id, error) => errors.push([id, error.message]),
      onSynced: (id) => synced.push(id),
    });
    cleanups.push(() => manager.dispose());
    await manager.syncAllNow();
    expect(errors).toEqual([["bad", "boom"]]);
    expect(synced).toEqual(["ok"]);
  });

  it("flushes partially applied remote updates before reporting a failed pull", async () => {
    const api = new MemorySyncApi();
    const remoteStore = OutlineStore.empty();
    const remote = new OutlineSyncEngine({
      outlineId: "partial",
      deviceId: "dev-remote",
      store: remoteStore,
      api,
      stateStore: new MemoryStateStore(),
      pushDebounceMs: 5000,
      pullIntervalMs: 0,
      retryBaseMs: 0,
      retryMaxMs: 0,
    });
    await remote.start();
    const node = remoteStore.insertNode({ parentId: null, text: "one" })!;
    await remote.syncNow();
    remoteStore.editText(node, 3, 0, "!");
    await remote.syncNow();
    remote.dispose();
    remoteStore.close();

    const storage = new MemoryStorage();
    const states = new Map<string, MemoryStateStore>();
    const stateFor = (id: string): MemoryStateStore => {
      let state = states.get(id);
      if (!state) {
        state = new MemoryStateStore();
        states.set(id, state);
      }
      return state;
    };
    const errors: Array<[string, string]> = [];
    const manager = new BackgroundSync({
      storage,
      api: () => api,
      outlines: () => [{ id: "partial", title: "Partial" }],
      openOutlineId: () => null,
      deviceId: () => "dev-bg",
      stateStore: stateFor,
      intervalMs: 0,
      onError: (id, error) => errors.push([id, error.message]),
    });
    cleanups.push(() => manager.dispose());
    // Simulate a server without the batch range endpoint so partial-prefix behavior is exercised.
    Object.defineProperty(api, "getUpdates", { value: undefined });
    api.failGetUpdate = (outlineId, cursor) =>
      outlineId === "partial" && cursor === 2 ? new Error("network down") : null;
    await manager.syncAllNow();
    expect(errors).toEqual([["partial", "network down"]]);

    const partialStore = await openStore("partial", storage);
    expect(partialStore.rows().map((row) => partialStore.getText(row.id))).toEqual(["one"]);
    partialStore.close();

    api.failGetUpdate = null;
    const manager2 = new BackgroundSync({
      storage,
      api: () => api,
      outlines: () => [{ id: "partial", title: "Partial" }],
      openOutlineId: () => null,
      deviceId: () => "dev-bg",
      stateStore: stateFor,
      intervalMs: 0,
    });
    cleanups.push(() => manager2.dispose());
    await manager2.syncAllNow();
    const finalStore = await openStore("partial", storage);
    expect(finalStore.rows().map((row) => finalStore.getText(row.id))).toEqual(["one!"]);
    finalStore.close();
  });

  it("skips cleanly when the sync endpoint is unavailable", async () => {
    const manager = new BackgroundSync({
      storage: new MemoryStorage(),
      api: () => {
        throw new Error("sync encryption is locked");
      },
      outlines: () => [{ id: "o1", title: "One" }],
      openOutlineId: () => null,
      deviceId: () => "d",
      intervalMs: 0,
      onError: (id, error) => {
        expect(id).toBe("");
        expect(error.message).toMatch(/locked/);
      },
    });
    cleanups.push(() => manager.dispose());
    await manager.syncAllNow();
  });
});
