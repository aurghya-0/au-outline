import { describe, expect, it } from "vitest";
import { createOutline } from "../persistence";
import type { OpenOutlineData, OutlineIndexEntry, OutlineStorage } from "../persistence";
import { GlobalSearchIndex } from "./globalSearch";

class MemoryStorage implements OutlineStorage {
  snapshots = new Map<string, Uint8Array>();
  logs = new Map<string, Uint8Array[]>();
  index: string | null = null;
  async open(id: string): Promise<OpenOutlineData> {
    return {
      snapshot: this.snapshots.get(id) ?? null,
      records: [...(this.logs.get(id) ?? [])],
    };
  }
  async append(id: string, record: Uint8Array): Promise<void> {
    const list = this.logs.get(id) ?? [];
    list.push(record);
    this.logs.set(id, list);
  }
  async compact(id: string, snapshot: Uint8Array): Promise<void> {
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

describe("GlobalSearchIndex", () => {
  it("searches all outlines with title, breadcrumb, depth and filters", async () => {
    const storage = new MemoryStorage();
    const a = await createOutline("out-a", "Work", storage);
    const root = a.store.insertNode({ parentId: null, text: "Project #work" })!;
    a.store.insertNode({ parentId: root, text: "Call about alpha tomorrow 9am !tomorrow 9am" });
    a.store.insertNode({ parentId: null, text: "Errand #home" });
    await a.session.flush();
    a.session.dispose();
    a.store.close();

    const b = await createOutline("out-b", "Personal", storage);
    b.store.insertNode({ parentId: null, text: "Alpha recipe #home" });
    await b.session.flush();
    b.session.dispose();
    b.store.close();

    const entries: OutlineIndexEntry[] = [
      { id: "out-a", title: "Work", updatedAt: 1 },
      { id: "out-b", title: "Personal", updatedAt: 2 },
    ];
    const index = new GlobalSearchIndex(storage, () => entries);
    const hits = await index.search("alpha");
    expect(hits.map((h) => [h.outlineTitle, h.text])).toEqual([
      ["Work", "Call about alpha tomorrow 9am !tomorrow 9am"],
      ["Personal", "Alpha recipe #home"],
    ]);
    expect(hits[0]).toMatchObject({
      outlineId: "out-a",
      depth: 1,
      breadcrumb: ["Project #work"],
      matchLength: 5,
    });
    expect(hits[1]).toMatchObject({ depth: 0, breadcrumb: [] });

    expect((await index.search("tag:home")).map((h) => h.outlineTitle)).toEqual([
      "Work",
      "Personal",
    ]);
    expect((await index.search("tag:work project")).map((h) => h.outlineTitle)).toEqual(["Work"]);
    expect((await index.search("tag:work alpha")).map((h) => h.outlineTitle)).toEqual([]);
    const reminderHits = await index.search("has:reminder", {
      now: () => new Date(2026, 11, 27, 8, 0),
    });
    expect(reminderHits.map((h) => h.outlineTitle)).toEqual(["Work"]);
    expect(await index.search("")).toEqual([]);
  });

  it("uses the live store incrementally and reloads after detach/invalidate", async () => {
    const storage = new MemoryStorage();
    const a = await createOutline("out-a", "One", storage);
    a.store.insertNode({ parentId: null, text: "first" });
    await a.session.flush();
    const entries: OutlineIndexEntry[] = [{ id: "out-a", title: "One", updatedAt: 1 }];
    const index = new GlobalSearchIndex(storage, () => entries);
    index.attachLive("out-a", a.store);

    expect((await index.search("first")).map((h) => h.text)).toEqual(["first"]);
    const id = a.store.insertNode({ parentId: null, text: "second live" });
    expect((await index.search("second")).map((h) => h.text)).toEqual(["second live"]);
    expect(id).toBeTruthy();
    a.store.setText(a.store.rows()[0]!.id, "first edited");
    expect((await index.search("edited")).map((h) => h.text)).toEqual(["first edited"]);

    await a.session.flush();
    index.detachLive();
    expect((await index.search("second")).map((h) => h.text)).toEqual(["second live"]);
    index.invalidate("out-a");
    expect((await index.search("second")).map((h) => h.text)).toEqual(["second live"]);
    a.session.dispose();
    a.store.close();
  });
});
