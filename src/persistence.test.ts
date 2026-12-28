import { describe, expect, it, vi } from "vitest";
import { base64ToBytes, bytesToBase64 } from "./ipc";
import {
  createOutline,
  openOutline,
  readIndex,
  writeIndex,
  OutlineSession,
} from "./persistence";
import type { OpenOutlineData, OutlineStorage, SaveStatus } from "./persistence";

class MemoryStorage implements OutlineStorage {
  snapshots = new Map<string, Uint8Array>();
  logs = new Map<string, Uint8Array[]>();
  index: string | null = null;
  appendCalls = 0;
  compactCalls = 0;
  failAppends = 0;
  journal?: (id: string, record: Uint8Array) => void;

  async open(id: string): Promise<OpenOutlineData> {
    return {
      snapshot: this.snapshots.get(id) ?? null,
      records: [...(this.logs.get(id) ?? [])],
    };
  }

  async append(id: string, record: Uint8Array): Promise<void> {
    this.appendCalls++;
    if (this.failAppends > 0) {
      this.failAppends--;
      throw new Error("disk full");
    }
    const list = this.logs.get(id) ?? [];
    list.push(record);
    this.logs.set(id, list);
  }

  async compact(id: string, snapshot: Uint8Array): Promise<void> {
    this.compactCalls++;
    this.snapshots.set(id, snapshot);
    this.logs.set(id, []);
  }

  async remove(id: string): Promise<void> {
    this.snapshots.delete(id);
    this.logs.delete(id);
  }

  async readIndex(): Promise<string | null> {
    return this.index;
  }

  async writeIndex(json: string): Promise<void> {
    this.index = json;
  }
}

describe("base64 helpers", () => {
  it("round-trips arbitrary bytes including large buffers", () => {
    const small = Uint8Array.from([0, 1, 2, 250, 255, 127, 128]);
    expect(base64ToBytes(bytesToBase64(small))).toEqual(small);
    const big = new Uint8Array(100_000);
    for (let i = 0; i < big.length; i++) big[i] = (i * 31) % 256;
    expect(base64ToBytes(bytesToBase64(big))).toEqual(big);
    expect(base64ToBytes(bytesToBase64(new Uint8Array(0)))).toEqual(new Uint8Array(0));
  });
});

describe("OutlineSession persistence", () => {
  it("creates an outline with an initial snapshot and reopens it", async () => {
    const storage = new MemoryStorage();
    const { session, store } = await createOutline("o1", "Title", storage);
    expect(storage.snapshots.has("o1")).toBe(true);
    store.insertNode({ parentId: null, text: "Hello" });
    await session.flush();
    session.dispose();

    const reopened = await openOutline("o1", storage);
    expect(reopened.store.title()).toBe("Title");
    expect(reopened.store.rows().map((r) => reopened.store.getText(r.id))).toEqual(["Hello"]);
    reopened.session.dispose();
    reopened.store.close();
  });

  it("appends incremental records and skips empty flushes", async () => {
    const storage = new MemoryStorage();
    const { session, store } = await createOutline("o1", "T", storage);
    const root = store.insertNode({ parentId: null, text: "A" })!;
    expect(storage.appendCalls).toBe(0);
    await session.flush();
    expect(storage.appendCalls).toBe(1);
    await session.flush();
    expect(storage.appendCalls).toBe(1);
    store.insertNode({ parentId: root, text: "B" });
    await session.flush();
    expect(storage.appendCalls).toBe(2);
    session.dispose();

    const reopened = await openOutline("o1", storage);
    const texts = reopened.store.rows().map((r) => reopened.store.getText(r.id));
    expect(texts).toEqual(["A", "B"]);
    reopened.session.dispose();
    reopened.store.close();
  });

  it("keeps edits made while an append is in flight", async () => {
    const storage = new MemoryStorage();
    const { session, store } = await createOutline("o-inflight", "Original", storage);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const originalAppend = storage.append.bind(storage);
    let first = true;
    storage.append = async (id, record) => {
      await originalAppend(id, record);
      if (first) {
        first = false;
        entered();
        await gate;
      }
    };

    store.insertNode({ parentId: null, text: "first" });
    const pending = session.flush();
    await started;
    // Edit and rename while the first append has not resolved yet.
    store.setTitle("Renamed");
    store.insertNode({ parentId: null, text: "second" });
    release();
    await pending;
    await session.flush();
    session.dispose();

    const reopened = await openOutline("o-inflight", storage);
    expect(reopened.store.title()).toBe("Renamed");
    expect(reopened.store.rows().map((r) => reopened.store.getText(r.id))).toEqual([
      "first",
      "second",
    ]);
    reopened.session.dispose();
    reopened.store.close();
  });

  it("journals edits made while an append is in flight", async () => {
    const storage = new MemoryStorage();
    const journaled: Uint8Array[] = [];
    storage.journal = (_id, record) => {
      journaled.push(record);
    };
    const { session, store } = await createOutline("o-journal", "Original", storage);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const originalAppend = storage.append.bind(storage);
    storage.append = async (id, record) => {
      await originalAppend(id, record);
      entered();
      await gate;
    };
    store.insertNode({ parentId: null, text: "first" });
    const pending = session.flush();
    await started;
    store.setTitle("Renamed");
    session.journalPending();
    expect(journaled).toHaveLength(1);
    storage.open = async (id) => ({
      snapshot: storage.snapshots.get(id) ?? null,
      records: [...(storage.logs.get(id) ?? []), ...journaled],
    });
    const recovered = await openOutline("o-journal", storage);
    release();
    await pending;
    session.dispose();
    expect(recovered.store.title()).toBe("Renamed");
    expect(recovered.store.rows().map((r) => recovered.store.getText(r.id))).toEqual(["first"]);
    recovered.session.dispose();
    recovered.store.close();
  });

  it("autosaves on the debounce timer", async () => {
    vi.useFakeTimers();
    try {
      const storage = new MemoryStorage();
      const { session, store } = await createOutline("o1", "T", storage, { debounceMs: 10 });
      const id = store.insertNode({ parentId: null, text: "typed" })!;
      store.editText(id, 5, 0, "!");
      expect(storage.appendCalls).toBe(0);
      await vi.advanceTimersByTimeAsync(20);
      await session.flush();
      expect(storage.appendCalls).toBe(1);
      session.dispose();

      const reopened = await openOutline("o1", storage);
      expect(reopened.store.getText(reopened.store.rows()[0].id)).toBe("typed!");
      reopened.session.dispose();
      reopened.store.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it("compacts to a snapshot after the record threshold", async () => {
    const storage = new MemoryStorage();
    const { session, store } = await createOutline("o2", "T", storage, { compactRecords: 2 });
    const id = store.insertNode({ parentId: null, text: "x" })!;
    await session.flush(); // record 1
    expect(storage.logs.get("o2")).toHaveLength(1);
    expect(storage.compactCalls).toBe(1); // initial snapshot only
    store.editText(id, 1, 0, "y");
    await session.flush(); // record 2 → compaction
    expect(storage.logs.get("o2")).toHaveLength(0);
    expect(storage.compactCalls).toBe(2);
    session.dispose();

    const reopened = await openOutline("o2", storage);
    expect(reopened.store.getText(reopened.store.rows()[0].id)).toBe("xy");
    reopened.session.dispose();
    reopened.store.close();
  });

  it("reports failures, keeps the unsent change and succeeds on retry", async () => {
    const storage = new MemoryStorage();
    const statuses: SaveStatus[] = [];
    const onError = vi.fn();
    const { session, store } = await createOutline("o3", "T", storage, {
      retryDelayMs: 60_000,
      onStatus: (s) => statuses.push(s),
      onError,
    });
    const id = store.insertNode({ parentId: null, text: "keep me" })!;
    store.editText(id, 0, 0, "!");
    storage.failAppends = 1;
    await session.flush();
    expect(onError).toHaveBeenCalledOnce();
    expect(statuses.at(-1)).toBe("error");
    expect(storage.logs.get("o3") ?? []).toHaveLength(0);

    await session.flush();
    expect(storage.logs.get("o3")).toHaveLength(1);
    expect(statuses.at(-1)).toBe("saved");
    session.dispose();

    const reopened = await openOutline("o3", storage);
    expect(reopened.store.getText(reopened.store.rows()[0].id)).toBe("!keep me");
    reopened.session.dispose();
    reopened.store.close();
  });

  it("round-trips hidden remote ids in the index file", async () => {
    const storage = new MemoryStorage();
    await writeIndex(storage, {
      version: 1,
      outlines: [{ id: "o1", title: "One", updatedAt: 5 }],
      lastOpenedId: "o1",
      hiddenRemoteIds: ["remote-gone", "other"],
    });
    const index = await readIndex(storage);
    expect(index).toEqual({
      version: 1,
      outlines: [{ id: "o1", title: "One", updatedAt: 5 }],
      lastOpenedId: "o1",
      hiddenRemoteIds: ["remote-gone", "other"],
    });
  });

  it("ignores a corrupt record tail when opening", async () => {
    const storage = new MemoryStorage();
    const { session, store } = await createOutline("o4", "T", storage);
    store.insertNode({ parentId: null, text: "good" });
    await session.flush();
    session.dispose();

    const records = storage.logs.get("o4")!;
    records.push(new Uint8Array([1, 2, 3, 4]));
    const reopened = await openOutline("o4", storage);
    expect(reopened.store.rows().map((r) => reopened.store.getText(r.id))).toEqual(["good"]);
    reopened.session.dispose();
    reopened.store.close();
  });

  it("does not write after dispose", async () => {
    const storage = new MemoryStorage();
    const { session, store } = await createOutline("o5", "T", storage);
    store.insertNode({ parentId: null, text: "late" });
    session.dispose();
    await session.flush();
    expect(storage.appendCalls).toBe(0);
  });
});

describe("index file", () => {
  it("round-trips entries and tolerates missing or corrupt files", async () => {
    const storage = new MemoryStorage();
    expect((await readIndex(storage)).outlines).toEqual([]);
    storage.index = "{not json";
    expect((await readIndex(storage)).outlines).toEqual([]);
    storage.index = JSON.stringify({ outlines: [{ id: "a", title: "A", updatedAt: 5 }, { bad: true }] });
    const idx = await readIndex(storage);
    expect(idx.outlines).toEqual([{ id: "a", title: "A", updatedAt: 5 }]);

    await writeIndex(storage, { version: 1, outlines: [{ id: "b", title: "B", updatedAt: 9 }], lastOpenedId: "b" });
    const read = await readIndex(storage);
    expect(read).toEqual({ version: 1, outlines: [{ id: "b", title: "B", updatedAt: 9 }], lastOpenedId: "b" });
  });
});

// Ensure the session type is exported for consumers.
const _typecheck: typeof OutlineSession | null = null;
void _typecheck;
