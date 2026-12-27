import { describe, expect, it } from "vitest";
import { OutlineStore } from "../store/outlineStore";
import { OutlineSearch } from "./search";

function makeOutline(): { store: OutlineStore; ids: Record<string, string> } {
  const store = OutlineStore.create("Search test");
  const alpha = store.insertNode({ parentId: null, text: "Alpha ThING" })!;
  const beta = store.insertNode({ parentId: null, text: "Beta thingamajig" })!;
  const kid = store.insertNode({ parentId: alpha, text: "Hidden thing child" })!;
  const other = store.insertNode({ parentId: null, text: "Unrelated" })!;
  store.toggleCollapse(alpha, true);
  return { store, ids: { alpha, beta, kid, other } };
}

describe("OutlineSearch", () => {
  it("finds case-insensitive matches in document order, including collapsed descendants", () => {
    const { store, ids } = makeOutline();
    const search = new OutlineSearch(store);
    search.warmSync();
    const hits = search.search("thing");
    expect(hits.map((h) => h.id)).toEqual([ids.alpha, ids.kid, ids.beta]);
    expect(hits.map((h) => h.depth)).toEqual([0, 1, 0]);
    expect(hits[0]!.matchIndex).toBe(6);
    expect(hits[0]!.text).toBe("Alpha ThING");
    expect(search.search("   ")).toEqual([]);
    expect(search.search("missing")).toEqual([]);
    search.dispose();
    store.close();
  });

  it("tracks edits, new nodes, merges and deletes after warming", () => {
    const { store, ids } = makeOutline();
    const search = new OutlineSearch(store);
    search.warmSync();
    expect(search.search("thing")).toHaveLength(3);

    store.setText(ids.other, "Now has THING");
    store.insertNode({ parentId: ids.beta, text: "Fresh thing" });
    store.removeNode(ids.alpha); // removes matching row; kid promoted to top level
    const hits = search.search("thing");
    expect(hits.map((h) => h.text).sort()).toEqual([
      "Beta thingamajig",
      "Fresh thing",
      "Hidden thing child",
      "Now has THING",
    ]);
    expect(hits.find((h) => h.text === "Hidden thing child")!.depth).toBe(0);

    store.undo(); // restores alpha collapsed again
    expect(search.search("Alpha").map((h) => h.id)).toEqual([ids.alpha]);
    search.dispose();
    store.close();
  });

  it("handles searches before background warm completes and after structure changes", () => {
    const { store, ids } = makeOutline();
    const search = new OutlineSearch(store);
    // No start() yet: first search must be complete, not partial.
    expect(search.search("thing").map((h) => h.id)).toEqual([ids.alpha, ids.kid, ids.beta]);
    store.insertNode({ parentId: ids.other, text: "Late addition thing" });
    expect(search.search("thing")).toHaveLength(4);
    search.dispose();
    store.close();
  });

  it("supports structured status, reminder and due filters with text", () => {
    const store = OutlineStore.create();
    const now = new Date(2026, 11, 27, 10, 0, 0);
    const todo = store.insertNode({ parentId: null, text: "Call mom !tomorrow 9am" })!;
    const done = store.insertNode({ parentId: null, text: "Done thing" })!;
    const overdue = store.insertNode({ parentId: null, text: "Late !2026-12-26 9am" })!;
    const weekly = store.insertNode({ parentId: null, text: "Standup !today 9am weekly x2" })!;
    const today = store.insertNode({ parentId: null, text: "Later !today 14:00" })!;
    const plain = store.insertNode({ parentId: null, text: "Plain item" })!;
    store.setStatus(todo, "todo");
    store.setStatus(done, "done");
    const search = new OutlineSearch(store, { now: () => now, locale: "en-US" });
    search.warmSync();
    expect(search.search("status:todo").map((h) => h.id)).toEqual([todo]);
    expect(search.search("status:done").map((h) => h.id)).toEqual([done]);
    expect(search.search("status:none").map((h) => h.id)).toEqual([overdue, weekly, today, plain]);
    expect(search.search("has:reminder").map((h) => h.id)).toEqual([todo, overdue, weekly, today]);
    expect(search.search("due:overdue").map((h) => h.id)).toEqual([overdue]);
    expect(search.search("status:todo has:reminder due:tomorrow").map((h) => h.id)).toEqual([todo]);
    expect(search.search("due:today").map((h) => h.id)).toEqual([today]);
    expect(search.search("due:week").map((h) => h.id)).toEqual([todo, weekly, today]);
    expect(search.search("status:todo Call").map((h) => h.id)).toEqual([todo]);
    const callHit = search.search("status:todo Call")[0]!;
    expect(callHit.matchIndex).toBe(0);
    expect(callHit.matchLength).toBe(4);
    const filterHit = search.search("status:done")[0]!;
    expect(filterHit.matchIndex).toBe(-1);
    expect(filterHit.matchLength).toBe(0);
    expect(search.search("status:wat")).toEqual([]);
    expect(search.search("unknown:value")).toEqual([]);
    search.dispose();
    store.close();
  });

  it("finds text as a substring, not just a word prefix", () => {
    const store = OutlineStore.create();
    store.insertNode({ parentId: null, text: "reTHINK" });
    const search = new OutlineSearch(store);
    search.warmSync();
    const hits = search.search("eth");
    expect(hits).toHaveLength(1);
    expect(hits[0]!.matchIndex).toBe(1);
    search.dispose();
    store.close();
  });
});
