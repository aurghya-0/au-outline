import { describe, expect, it } from "vitest";
import { encodeMention } from "../model/mentions";
import type { OpenOutlineData, OutlineIndexEntry, OutlineStorage } from "../persistence";
import { openStore } from "../persistence";
import { OutlineStore } from "../store/outlineStore";
import { PeopleStore } from "../store/peopleStore";
import { OutlineSyncEngine } from "../sync/engine";
import type { SyncStateStore } from "../sync/engine";
import { MemorySyncApi } from "../sync/testApi";
import { PeopleManager } from "./manager";
import { openPeopleForScope } from "./persistence";
import { applyMentionTask } from "./queue";
import type { MentionQueueItem } from "./queue";

class MemoryStorage implements OutlineStorage {
  snapshots = new Map<string, Uint8Array>();
  logs = new Map<string, Uint8Array[]>();
  history = new Map<string, string>();

  async open(id: string): Promise<OpenOutlineData> {
    return {
      snapshot: this.snapshots.get(id)?.slice() ?? null,
      records: (this.logs.get(id) ?? []).map((r) => r.slice()),
    };
  }
  async append(id: string, record: Uint8Array): Promise<void> {
    const list = this.logs.get(id) ?? [];
    list.push(record.slice());
    this.logs.set(id, list);
  }
  async compact(id: string, snapshot: Uint8Array): Promise<void> {
    this.snapshots.set(id, snapshot.slice());
    this.logs.delete(id);
  }
  async remove(id: string): Promise<void> {
    this.snapshots.delete(id);
    this.logs.delete(id);
    this.history.delete(id);
  }
  async readIndex(): Promise<string | null> {
    return null;
  }
  async writeIndex(): Promise<void> {}
  async readHistory(id: string): Promise<string | null> {
    return this.history.get(id) ?? null;
  }
  async writeHistory(id: string, json: string): Promise<void> {
    this.history.set(id, json);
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

function saveOutline(storage: MemoryStorage, id: string, texts: string[]): void {
  const store = OutlineStore.create("Outline");
  for (const text of texts) store.insertNode({ parentId: null, text });
  storage.snapshots.set(id, store.save());
  store.close();
}

async function readTexts(storage: MemoryStorage, id: string): Promise<string[]> {
  const store = await openStore(id, storage);
  try {
    return store.rows().map((r) => store.getText(r.id));
  } finally {
    store.close();
  }
}

function makeManager(
  storage: MemoryStorage,
  scope: string,
  getOutlines: () => OutlineIndexEntry[],
  getActive: () => { id: string; store: OutlineStore; commit: () => void; flush: () => Promise<void> } | null,
  canProcessQueue: () => boolean = () => true,
) {
  return PeopleManager.open({
    storage,
    scope,
    deviceId: "dev-a",
    api: null,
    getOutlines,
    getActiveContext: getActive,
    getBackgroundSync: () => null,
    canProcessQueue,
    onOutlineUpdated: () => {},
  });
}

describe("people local onboarding", () => {
  it("moves local-only people into the first account and isolates other accounts", async () => {
    const storage = new MemoryStorage();
    const local = PeopleStore.create();
    local.createPerson({ name: "Local Person", email: "local@example.com" });
    storage.snapshots.set("people-local", local.save());
    local.close();
    const first = await openPeopleForScope(storage, "web:server:user-a");
    expect(first.store.listPeople().map((p) => p.name)).toEqual(["Local Person"]);
    expect(storage.snapshots.has("people-local")).toBe(false);
    first.session.dispose();
    first.store.close();

    const second = await openPeopleForScope(storage, "web:server:user-b");
    expect(second.store.listPeople()).toEqual([]);
    second.session.dispose();
    second.store.close();

    const firstAgain = await openPeopleForScope(storage, "web:server:user-a");
    expect(firstAgain.store.listPeople().map((p) => p.name)).toEqual(["Local Person"]);
    firstAgain.session.dispose();
    firstAgain.store.close();
  });

  it("keeps local people edits and retries pending uploads after logout/reopen", async () => {
    const storage = new MemoryStorage();
    const api = new MemorySyncApi();
    const stateStore = new MemoryStateStore();
    api.failPutUpdate = () => new Error("offline");
    const first = await PeopleManager.open({
      storage,
      scope: "web:server:user-pending",
      deviceId: "dev-a",
      api,
      stateStore,
      getOutlines: () => [],
      getActiveContext: () => null,
      getBackgroundSync: () => null,
      onOutlineUpdated: () => {},
    });
    await first.createPerson({ name: "Pending Person", email: "pending@example.com" });
    await first.syncNow();
    await first.flushLocal();
    await first.dispose();
    expect(api.peopleRecord.updates).toHaveLength(0);

    api.failPutUpdate = null;
    const reopened = await PeopleManager.open({
      storage,
      scope: "web:server:user-pending",
      deviceId: "dev-a",
      api,
      stateStore,
      getOutlines: () => [],
      getActiveContext: () => null,
      getBackgroundSync: () => null,
      onOutlineUpdated: () => {},
    });
    await reopened.syncNow();
    expect(reopened.listPeople().map((p) => p.name)).toEqual(["Pending Person"]);
    expect(api.peopleRecord.updates.length).toBeGreaterThan(0);
    await reopened.dispose();
  });

  it("reports a locked sync state without blocking the local directory", async () => {
    const storage = new MemoryStorage();
    const manager = await PeopleManager.open({
      storage,
      scope: "web:server:user-locked",
      deviceId: "dev-a",
      api: null,
      syncUnavailable: "Sync locked — unlock encryption in Settings to sync people",
      getOutlines: () => [],
      getActiveContext: () => null,
      getBackgroundSync: () => null,
      onOutlineUpdated: () => {},
    });
    expect(manager.getStatus()).toMatchObject({
      phase: "offline",
      error: expect.stringMatching(/Sync locked/),
    });
    await manager.createPerson({ name: "Offline Person" });
    expect(manager.listPeople().map((p) => p.name)).toEqual(["Offline Person"]);
    await manager.dispose();
  });
});

describe("people document sync engine", () => {
  it("converges two offline devices including field-level and tombstone merges", async () => {
    const api = new MemorySyncApi();
    const aStore = PeopleStore.create();
    const bStore = PeopleStore.create();
    const a = new OutlineSyncEngine({
      outlineId: "people",
      people: true,
      deviceId: "dev-a",
      store: aStore,
      api,
      stateStore: new MemoryStateStore(),
      pushDebounceMs: 5000,
      pullIntervalMs: 0,
      retryBaseMs: 0,
      retryMaxMs: 0,
      snapshotUpdates: 1,
    });
    const b = new OutlineSyncEngine({
      outlineId: "people",
      people: true,
      deviceId: "dev-b",
      store: bStore,
      api,
      stateStore: new MemoryStateStore(),
      pushDebounceMs: 5000,
      pullIntervalMs: 0,
      retryBaseMs: 0,
      retryMaxMs: 0,
    });
    cleanups.push(() => {
      a.dispose();
      b.dispose();
      aStore.close();
      bStore.close();
    });
    await a.start();
    await b.start();
    const alice = aStore.createPerson({ name: "Alice", email: "a@example.com" }, "dev-a");
    await a.syncNow();
    await b.syncNow();
    expect(bStore.getPerson(alice.id)?.name).toBe("Alice");
    bStore.updatePerson(alice.id, { notes: "From B" }, "dev-b");
    aStore.updatePerson(alice.id, { designation: "Designer" }, "dev-a");
    const bob = bStore.createPerson({ name: "Bob" }, "dev-b");
    await a.syncNow();
    await b.syncNow();
    await a.syncNow();
    expect(aStore.getPerson(alice.id)).toMatchObject({ notes: "From B", designation: "Designer" });
    expect(bStore.getPerson(bob.id)?.name).toBe("Bob");
    expect(aStore.getPerson(bob.id)?.name).toBe("Bob");
    aStore.deletePerson(bob.id, "dev-a");
    await a.syncNow();
    await b.syncNow();
    expect(bStore.getPerson(bob.id)).toBeNull();
    expect(bStore.getTombstone(bob.id)?.name).toBe("Bob");
    expect(api.peopleRecord.snapshot).not.toBeNull();
  });
});

describe("mention propagation queue", () => {
  it("renames active and idle outlines, blocks read-only outlines, and retries after role change", async () => {
    const storage = new MemoryStorage();
    const outlines: OutlineIndexEntry[] = [];
    const activeStore = OutlineStore.create("Active");
    const flushActive = async () => {
      storage.snapshots.set("o1", activeStore.save());
    };
    let activeId: string | null = "o1";
    const manager = await makeManager(
      storage,
      "scope-rename",
      () => outlines,
      () =>
        activeId
          ? {
              id: activeId,
              store: activeStore,
              commit: () => {},
              flush: flushActive,
            }
          : null,
    );
    const alice = await manager.createPerson({ name: "Alice" });
    const aliceNode = activeStore.insertNode({ parentId: null, text: `Call ${encodeMention(alice.id, "Alice")}` })!;
    const aliceViewer = encodeMention(alice.id, "Alice");
    storage.snapshots.set("o1", activeStore.save());
    saveOutline(storage, "o2", [`Idle ${encodeMention(alice.id, "Alice")}`]);
    saveOutline(storage, "o3", [`Viewer ${aliceViewer}`]);
    outlines.push(
      { id: "o1", title: "Active", updatedAt: 1, role: "owner" },
      { id: "o2", title: "Idle", updatedAt: 1, role: "editor" },
      { id: "o3", title: "Viewer", updatedAt: 1, role: "viewer" },
    );

    await manager.updatePerson(alice.id, { name: "Alicia" });
    await manager.processQueue();
    expect(activeStore.getText(aliceNode)).toContain(encodeMention(alice.id, "Alicia"));
    expect(await readTexts(storage, "o2")).toEqual([`Idle ${encodeMention(alice.id, "Alicia")}`]);
    expect(await readTexts(storage, "o3")).toEqual([`Viewer ${encodeMention(alice.id, "Alice")}`]);
    expect(manager.queueItems()).toHaveLength(1);
    expect(manager.queueItems()[0]).toMatchObject({ outlineId: "o3", status: "blocked" });

    // Queue survives reload; when the outline becomes writable the retry updates it.
    await manager.dispose();
    outlines[2] = { id: "o3", title: "Viewer", updatedAt: 1, role: "editor" };
    const reloaded = await makeManager(
      storage,
      "scope-rename",
      () => outlines,
      () => ({ id: activeId!, store: activeStore, commit: () => {}, flush: flushActive }),
    );
    cleanups.push(() => {
      void reloaded.dispose();
      activeStore.close();
    });
    expect(reloaded.queueItems()).toHaveLength(1);
    await reloaded.processQueue();
    expect(await readTexts(storage, "o3")).toEqual([`Viewer ${encodeMention(alice.id, "Alicia")}`]);
    expect(reloaded.queueItems()).toHaveLength(0);
  });

  it("marks missing outlines blocked and converts deleted profiles to unlinked text", async () => {
    const storage = new MemoryStorage();
    const outlines: OutlineIndexEntry[] = [];
    let allow = false;
    const manager = await makeManager(
      storage,
      "scope-delete",
      () => outlines,
      () => null,
      () => allow,
    );
    cleanups.push(() => {
      void manager.dispose();
    });
    const alice = await manager.createPerson({ name: "Alice" });
    saveOutline(storage, "o1", [`Know ${encodeMention(alice.id, "Alice")}`]);
    saveOutline(storage, "o2", ["Unrelated"]);
    outlines.push(
      { id: "o1", title: "One", updatedAt: 1, role: "owner" },
      { id: "o2", title: "Two", updatedAt: 1, role: "owner" },
    );
    await manager.updatePerson(alice.id, { name: "Alicia" });
    expect(manager.queueItems()).toHaveLength(2);
    // Simulate the outline disappearing before a retry.
    outlines.splice(0, 1);
    allow = true;
    await manager.processQueue();
    expect(manager.queueItems().map((i) => i.outlineId)).toEqual(["o1"]);
    expect(manager.queueItems()[0]?.error).toMatch(/no longer available/);

    // Deletion turns writable mentions into unlinked @Name text.
    outlines.push({ id: "o1", title: "One", updatedAt: 1, role: "owner" });
    saveOutline(storage, "o1", [`Know ${encodeMention(alice.id, "Alicia")}`]);
    await manager.deletePerson(alice.id);
    await manager.processQueue();
    expect(await readTexts(storage, "o1")).toEqual(["Know @Alicia"]);
    expect(await readTexts(storage, "o2")).toEqual(["Unrelated"]);
    expect(manager.queueItems()).toHaveLength(0);
  });

  it("does not rewrite when another device wins a concurrent rename", async () => {
    const storage = new MemoryStorage();
    const outlines: OutlineIndexEntry[] = [];
    let allow = false;
    const manager = await makeManager(
      storage,
      "scope-concurrent",
      () => outlines,
      () => null,
      () => allow,
    );
    cleanups.push(() => {
      void manager.dispose();
    });
    const alice = await manager.createPerson({ name: "Alice" });
    saveOutline(storage, "o1", [`Ping ${encodeMention(alice.id, "Alice")}`]);
    outlines.push({ id: "o1", title: "One", updatedAt: 1, role: "owner" });
    await manager.updatePerson(alice.id, { name: "LocalName" });
    expect(manager.queueItems()).toHaveLength(1);
    manager.getStore()!.updatePerson(alice.id, { name: "RemoteName" }, "dev-b");
    allow = true;
    await manager.processQueue();
    expect(manager.queueItems()).toHaveLength(0);
    expect(await readTexts(storage, "o1")).toEqual([`Ping ${encodeMention(alice.id, "Alice")}`]);
  });
});

describe("applyMentionTask minimal revalidation", () => {
  it("preserves unrelated text and skips code spans", () => {
    const store = OutlineStore.create("Outline");
    const token = encodeMention("p_abcdefghijklmnop", "Alice");
    const rowA = store.insertNode({ parentId: null, text: `Before ${token} middle ${token} after` })!;
    const rowCode = store.insertNode({ parentId: null, text: `Code \`${token}\`` })!;
    const item: MentionQueueItem = {
      personId: "p_abcdefghijklmnop",
      outlineId: "o1",
      outlineTitle: "O",
      action: "rename",
      targetName: "Alicia",
      fromName: "Alice",
      opId: "op_1",
      status: "pending",
      attempts: 0,
      updatedAt: 0,
    };
    expect(applyMentionTask(store, item)).toBe(true);
    expect(store.getText(rowA)).toBe(
      `Before ${encodeMention("p_abcdefghijklmnop", "Alicia")} middle ${encodeMention("p_abcdefghijklmnop", "Alicia")} after`,
    );
    expect(store.getText(rowCode)).toBe(`Code \`${token}\``);
    expect(applyMentionTask(store, item)).toBe(false);
    store.close();
  });
});
