import { describe, expect, it } from "vitest";
import {
  MAX_HISTORY_CHECKPOINTS,
  parseHistory,
  previewAtFrontiers,
  readHistory,
  recordHistoryCheckpoint,
} from "./history";
import { createOutline, openOutline } from "./persistence";
import type { OpenOutlineData, OutlineStorage } from "./persistence";

class MemoryStorage implements OutlineStorage {
  snapshots = new Map<string, Uint8Array>();
  logs = new Map<string, Uint8Array[]>();
  histories = new Map<string, string>();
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
    this.histories.delete(id);
  }
  async readIndex(): Promise<string | null> {
    return this.index;
  }
  async writeIndex(json: string): Promise<void> {
    this.index = json;
  }
  async readHistory(id: string): Promise<string | null> {
    return this.histories.get(id) ?? null;
  }
  async writeHistory(id: string, json: string): Promise<void> {
    this.histories.set(id, json);
  }
}

describe("history checkpoints", () => {
  it("records bounded checkpoints and previews/reverts to an earlier state", async () => {
    const storage = new MemoryStorage();
    const { session, store } = await createOutline("o1", "History", storage, {
      historyIntervalMs: 60_000,
    });
    await session.captureCheckpoint("Opened");
    const first = store.insertNode({ parentId: null, text: "A" })!;
    await session.flush();
    await session.captureCheckpoint("After A");
    store.setTitle("Renamed");
    store.insertNode({ parentId: first, text: "B" });
    await session.flush();
    await session.captureCheckpoint("After B");

    const history = await readHistory(storage, "o1");
    expect(history.checkpoints.length).toBeGreaterThanOrEqual(3);
    const afterA = history.checkpoints.find((c) => c.label === "After A")!;
    expect(afterA).toBeTruthy();
    const preview = previewAtFrontiers(store, afterA.frontiers);
    expect(preview.map((r) => [r.depth, r.text])).toEqual([
      [0, "A"],
    ]);

    expect(store.revertToFrontiers(afterA.frontiers)).toBe(true);
    expect(store.title()).toBe("History");
    expect(store.rows().map((r) => store.getText(r.id))).toEqual(["A"]);
    expect(store.undo()).toBe(true);
    expect(store.title()).toBe("Renamed");
    expect(store.rows().map((r) => [r.depth, store.getText(r.id)])).toEqual([
      [0, "A"],
      [1, "B"],
    ]);

    expect(store.revertToFrontiers(afterA.frontiers)).toBe(true);
    await session.flush();
    session.dispose();
    const reopened = await openOutline("o1", storage);
    expect(reopened.store.title()).toBe("History");
    expect(reopened.store.rows().map((r) => reopened.store.getText(r.id))).toEqual(["A"]);
    reopened.session.dispose();
    reopened.store.close();
  });

  it("dedupes identical frontiers and caps retained checkpoints", async () => {
    const storage = new MemoryStorage();
    const { session, store } = await createOutline("o2", "Cap", storage, {
      historyIntervalMs: -1,
    });
    await recordHistoryCheckpoint(storage, "o2", store, "same");
    await recordHistoryCheckpoint(storage, "o2", store, "same");
    expect((await readHistory(storage, "o2")).checkpoints).toHaveLength(1);
    for (let i = 0; i < MAX_HISTORY_CHECKPOINTS + 5; i++) {
      store.insertNode({ parentId: null, text: `n${i}` });
      await recordHistoryCheckpoint(storage, "o2", store, `n${i}`);
    }
    const file = await readHistory(storage, "o2");
    expect(file.checkpoints).toHaveLength(MAX_HISTORY_CHECKPOINTS);
    expect(file.checkpoints.at(-1)!.label).toBe(`n${MAX_HISTORY_CHECKPOINTS + 4}`);
    session.dispose();
    store.close();
  });

  it("treats corrupt history files as empty", () => {
    expect(parseHistory("{bad")).toEqual({ version: 1, checkpoints: [] });
    expect(parseHistory(JSON.stringify({ version: 2, checkpoints: [] }))).toEqual({
      version: 1,
      checkpoints: [],
    });
    expect(
      parseHistory(
        JSON.stringify({
          version: 1,
          checkpoints: [
            { id: "x", timestamp: 1, label: "ok", frontiers: [] },
            { id: "bad", timestamp: 1, label: "bad", frontiers: [{ peer: "1", counter: -1 }] },
          ],
        }),
      ).checkpoints,
    ).toHaveLength(1);
  });
});
