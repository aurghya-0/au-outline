import { describe, expect, it } from "vitest";
import { flattenRows, previousExpandedRow } from "./flatten";
import { OutlineState, parseNodeState } from "./state";
import type { NodeId, NodeState } from "./types";

function mk(parentId: NodeId | null, rank: string, extra: Partial<NodeState> = {}): NodeState {
  return { parentId, rank, collapsed: false, deleted: false, ...extra };
}

function build(nodes: Record<NodeId, NodeState>): OutlineState {
  const state = new OutlineState();
  for (const [id, node] of Object.entries(nodes)) state.applyNode(id, node);
  return state;
}

const ids = (rows: { id: string; depth: number }[]) => rows.map((r) => `${r.id}:${r.depth}`);

describe("OutlineState", () => {
  it("rejects malformed node records", () => {
    expect(parseNodeState(null)).toBeNull();
    expect(parseNodeState({ parentId: 1, rank: "a", collapsed: false, deleted: false })).toBeNull();
    expect(parseNodeState({ parentId: null, rank: "", collapsed: false, deleted: false })).toBeNull();
    expect(parseNodeState({ parentId: null, rank: "a", collapsed: "no", deleted: false })).toBeNull();
    expect(parseNodeState({ parentId: null, rank: "a", collapsed: false })).toBeNull();
    expect(parseNodeState({ parentId: null, rank: "a", collapsed: false, deleted: false })).toEqual({
      parentId: null,
      rank: "a",
      collapsed: false,
      deleted: false,
    });
  });

  it("keeps live children sorted by rank then id", () => {
    const s = build({
      b: mk(null, "a0"),
      a: mk(null, "a0"),
      c: mk(null, "a1"),
    });
    expect(s.liveChildren(null)).toEqual(["a", "b", "c"]);
  });

  it("moves children between buckets and drops deleted or removed nodes", () => {
    const s = new OutlineState();
    s.applyNode("p", mk(null, "a0"));
    s.applyNode("c", mk(null, "a1"));
    expect(s.liveChildren(null)).toEqual(["p", "c"]);
    s.applyNode("c", mk("p", "a0"));
    expect(s.liveChildren(null)).toEqual(["p"]);
    expect(s.liveChildren("p")).toEqual(["c"]);
    s.applyNode("c", mk("p", "a0", { rank: "b0" }));
    expect(s.liveChildren("p")).toEqual(["c"]);
    s.applyNode("c", mk("p", "a0", { deleted: true }));
    expect(s.liveChildren("p")).toEqual([]);
    expect(s.liveCount).toBe(1);
    s.applyNode("c", undefined);
    expect(s.nodes.has("c")).toBe(false);
  });
});

describe("flattenRows", () => {
  const base: Record<NodeId, NodeState> = {
    r1: mk(null, "a0"),
    r2: mk(null, "a1"),
    c1: mk("r1", "a0"),
    c2: mk("r1", "a1"),
    g1: mk("c1", "a0"),
  };

  it("flattens depth-first with collapse respected", () => {
    const s = build(base);
    expect(ids(flattenRows(s))).toEqual(["r1:0", "c1:1", "g1:2", "c2:1", "r2:0"]);
    expect(flattenRows(s).map((r) => r.hasChildren)).toEqual([true, true, false, false, false]);

    s.applyNode("c1", { ...base.c1, collapsed: true });
    expect(ids(flattenRows(s))).toEqual(["r1:0", "c1:1", "c2:1", "r2:0"]);
    expect(ids(flattenRows(s, { ignoreCollapsed: true }))).toEqual([
      "r1:0",
      "c1:1",
      "g1:2",
      "c2:1",
      "r2:0",
    ]);
  });

  it("breaks ties on duplicate ranks deterministically by id", () => {
    const s = build({ z: mk(null, "a0"), a: mk(null, "a0"), m: mk(null, "a0") });
    expect(ids(flattenRows(s))).toEqual(["a:0", "m:0", "z:0"]);
  });

  it("treats deleted nodes as absent and surfaces their children at top level", () => {
    const s = build({
      a: mk(null, "a0"),
      b: mk(null, "a1"),
      kid: mk("a", "a0"),
      gone: mk(null, "a2", { deleted: true }),
      orphan: mk("gone", "a0"),
      missing: mk("nope", "a1"),
    });
    expect(ids(flattenRows(s))).toEqual(["a:0", "kid:1", "orphan:0", "b:0", "missing:0"]);
  });

  it("breaks a parent cycle at the lowest id", () => {
    // x -> y -> x, with z hanging off x: x becomes the root, y stays under x
    const s = build({
      x: mk("y", "a0"),
      y: mk("x", "a0"),
      z: mk("x", "a0"),
    });
    expect(ids(flattenRows(s))).toEqual(["x:0", "y:1", "z:1"]);

    // insertion order must not matter
    const s2 = build({
      z: mk("x", "a0"),
      y: mk("x", "a0"),
      x: mk("y", "a0"),
    });
    expect(ids(flattenRows(s2))).toEqual(["x:0", "y:1", "z:1"]);
  });

  it("breaks a self-parent cycle", () => {
    const s = build({ a: mk("a", "a0") });
    expect(ids(flattenRows(s))).toEqual(["a:0"]);
  });

  it("breaks a three-node cycle at the lowest id and keeps the others in order", () => {
    const s = build({
      n3: mk("n2", "a0"),
      n1: mk("n3", "a0"),
      n2: mk("n1", "a0"),
      top: mk(null, "z0"),
    });
    const rows = flattenRows(s);
    expect(ids(rows)).toEqual(["n1:0", "n2:1", "n3:2", "top:0"]);
  });

  it("zooms into a node", () => {
    const s = build(base);
    expect(ids(flattenRows(s, { zoomRoot: "r1" }))).toEqual(["r1:0", "c1:1", "g1:2", "c2:1"]);
    expect(ids(flattenRows(s, { zoomRoot: "c1" }))).toEqual(["c1:0", "g1:1"]);
    expect(flattenRows(s, { zoomRoot: "missing" })).toEqual([]);
  });

  it("emits a node page's children at depth zero", () => {
    const s = build(base);
    expect(ids(flattenRows(s, { zoomRoot: "r1", omitZoomRoot: true }))).toEqual([
      "c1:0",
      "g1:1",
      "c2:0",
    ]);
    expect(flattenRows(s, { zoomRoot: "missing", omitZoomRoot: true })).toEqual([]);
  });

  it("finds the previous row in expanded order", () => {
    const s = build(base);
    expect(previousExpandedRow(s, "r2")).toBe("c2");
    expect(previousExpandedRow(s, "g1")).toBe("c1");
    expect(previousExpandedRow(s, "r1")).toBeNull();

    s.applyNode("r1", { ...base.r1, collapsed: true });
    expect(previousExpandedRow(s, "r2")).toBe("c2");
  });
});
