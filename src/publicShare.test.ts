import { describe, expect, it } from "vitest";
import { OutlineStore } from "./store/outlineStore";
import {
  buildPublicShareSnapshot,
  parsePublicSharePath,
  parsePublicShareSnapshot,
  publicShareUrl,
} from "./publicShare";

function makeStore(): OutlineStore {
  const store = OutlineStore.create("My outline");
  const outside = store.insertNode({ parentId: null, text: "Outside secret" })!;
  store.setProgress(outside, "done");
  const root = store.insertNode({ parentId: null, text: "Shared root" })!;
  store.setHorizon(root, "now");
  const child = store.insertNode({ parentId: root, text: "Child A" })!;
  store.setProgress(child, "doing");
  const grandchild = store.insertNode({ parentId: child, text: "[ ] Grandchild" })!;
  store.setHorizon(grandchild, "later");
  store.insertNode({ parentId: root, text: "Child B" });
  return store;
}

describe("public node share snapshots", () => {
  it("captures only the node subtree with depths, text and statuses", () => {
    const store = makeStore();
    const rootId = store.topLevelIds()[1]!;
    const snapshot = buildPublicShareSnapshot(store, rootId);
    expect(snapshot).toMatchObject({
      version: 1,
      outlineTitle: "My outline",
      root: { id: rootId, text: "Shared root", progress: null, horizon: "now" },
    });
    expect(snapshot!.rows.map((row) => [row.depth, row.text, row.progress, row.horizon])).toEqual([
      [0, "Child A", "doing", null],
      [1, "[ ] Grandchild", null, "later"],
      [0, "Child B", null, null],
    ]);
    expect(JSON.stringify(snapshot)).not.toContain("Outside secret");
    expect(buildPublicShareSnapshot(store, "missing-node")).toBeNull();
    store.close();
  });

  it("validates remote snapshot payloads before rendering", () => {
    const store = makeStore();
    const rootId = store.topLevelIds()[1]!;
    const snapshot = buildPublicShareSnapshot(store, rootId)!;
    expect(parsePublicShareSnapshot(snapshot)).toEqual(snapshot);
    expect(parsePublicShareSnapshot({ ...snapshot, version: 2 })).toBeNull();
    expect(parsePublicShareSnapshot({ ...snapshot, rows: "nope" })).toBeNull();
    expect(
      parsePublicShareSnapshot({
        ...snapshot,
        root: { ...snapshot.root, progress: "invalid" },
      }),
    ).toBeNull();
    expect(
      parsePublicShareSnapshot({
        ...snapshot,
        rows: [{ ...snapshot.rows[0]!, depth: -1 }],
      }),
    ).toBeNull();
    store.close();
  });

  it("parses public share paths and builds link URLs", () => {
    expect(parsePublicSharePath("/share/abcdefghijklmnop")).toBe("abcdefghijklmnop");
    expect(parsePublicSharePath("/share/abcdefghijklmnop/")).toBe("abcdefghijklmnop");
    expect(parsePublicSharePath("/share/short")).toBeNull();
    expect(parsePublicSharePath("/share/abcdefghijklmnop/extra")).toBeNull();
    expect(parsePublicSharePath("/")).toBeNull();
    expect(parsePublicSharePath("/share/%E0%A4%A")).toBeNull();
    expect(publicShareUrl("https://notes.example.com///", "abc")).toBe(
      "https://notes.example.com/share/abc",
    );
  });
});
