import { afterEach, describe, expect, it } from "vitest";
import type { OpenOutlineData, OutlineStorage } from "../persistence";
import { OutlineStore } from "../store/outlineStore";
import { BackgroundSync } from "./background";
import { OutlineSyncEngine } from "./engine";
import type { SyncStateStore } from "./engine";
import type { RemoteEntry, RemoteGetResult, SyncEndpoint } from "./transport";

class MemoryStorage implements OutlineStorage {
  outlines = new Map<string, Uint8Array>();
  async open(id: string): Promise<OpenOutlineData> {
    const snapshot = this.outlines.get(id);
    return { snapshot: snapshot ? snapshot.slice() : null, records: [] };
  }
  async append(): Promise<void> {}
  async compact(id: string, snapshot: Uint8Array): Promise<void> {
    this.outlines.set(id, snapshot.slice());
  }
  async remove(id: string): Promise<void> {
    this.outlines.delete(id);
  }
  async readIndex(): Promise<string | null> {
    return null;
  }
  async writeIndex(): Promise<void> {}
}

class MemoryEndpoint implements SyncEndpoint {
  objects = new Map<string, Uint8Array>();
  etags = new Map<string, string>();
  #n = 0;
  async list(prefix: string): Promise<RemoteEntry[]> {
    return [...this.objects.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, bytes]) => ({ key, size: bytes.length, etag: this.etags.get(key)! }))
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  }
  async get(key: string, etag?: string): Promise<RemoteGetResult> {
    const bytes = this.objects.get(key);
    if (!bytes) return { status: 404, etag: null };
    const current = this.etags.get(key)!;
    if (etag && etag === current) return { status: 304, etag: current };
    return { status: 200, body: bytes.slice(), etag: current };
  }
  async put(key: string, bytes: Uint8Array): Promise<{ etag: string | null }> {
    this.objects.set(key, bytes.slice());
    const etag = `e${++this.#n}`;
    this.etags.set(key, etag);
    return { etag };
  }
  async delete(key: string): Promise<void> {
    this.objects.delete(key);
    this.etags.delete(key);
  }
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
  it("syncs non-open outlines one by one and leaves the open outline to its live engine", async () => {
    const storage = new MemoryStorage();
    saveOutline(storage, "o1", "Open", "open row");
    saveOutline(storage, "o2", "Idle", "idle row");
    saveOutline(storage, "o3", "Idle 2", "second row");
    const endpoint = new MemoryEndpoint();
    const states = new Map<string, MemoryStateStore>();
    const titles: Array<[string, string]> = [];
    let openId: string | null = "o1";
    const manager = new BackgroundSync({
      storage,
      endpoint: () => endpoint,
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
    const keys = [...endpoint.objects.keys()].sort();
    expect(keys.some((k) => k.startsWith("o/o1/"))).toBe(false);
    expect(keys.some((k) => k.startsWith("o/o2/dev/dev-bg/1.bin"))).toBe(true);
    expect(keys.some((k) => k.startsWith("o/o3/dev/dev-bg/1.bin"))).toBe(true);
    expect(titles).toEqual([]);

    // Editing an idle outline while another is open gets caught up on the next run.
    const pulled = OutlineStore.empty();
    pulled.setTitle("Remote title");
    pulled.insertNode({ parentId: null, text: "from remote" });
    const state = new MemoryStateStore();
    const remote = new OutlineSyncEngine({
      outlineId: "o4",
      deviceId: "dev-remote",
      store: pulled,
      endpoint,
      stateStore: state,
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
      endpoint: () => endpoint,
      outlines: () => [{ id: "o4", title: o4Title }],
      openOutlineId: () => "o1",
      deviceId: () => "dev-bg",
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
    const endpoint = new MemoryEndpoint();
    const originalGet = endpoint.get.bind(endpoint);
    endpoint.get = async (key, etag) => {
      if (key.startsWith("o/bad/")) throw new Error("boom");
      return originalGet(key, etag);
    };
    const errors: Array<[string, string]> = [];
    const synced: string[] = [];
    const manager = new BackgroundSync({
      storage,
      endpoint: () => endpoint,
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

  it("skips cleanly when sync endpoint is unavailable", async () => {
    const manager = new BackgroundSync({
      storage: new MemoryStorage(),
      endpoint: () => {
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
