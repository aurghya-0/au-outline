import { describe, expect, it } from "vitest";
import { MAX_RANK_LENGTH } from "../model/ranks";
import { OutlineStore } from "./outlineStore";

function outline(store: OutlineStore): string[] {
  return store.rows().map((r) => `${"  ".repeat(r.depth)}${store.getText(r.id)}`);
}

describe("OutlineStore editing", () => {
  it("creates outlines with a title and inserts top-level and nested nodes", () => {
    const s = OutlineStore.create("Notes");
    expect(s.title()).toBe("Notes");
    const a = s.insertNode({ parentId: null, text: "A" })!;
    const c = s.insertNode({ parentId: null, text: "C" })!;
    const b = s.insertNode({ parentId: null, afterId: a, text: "B" })!;
    const a1 = s.insertNode({ parentId: a, text: "A1" })!;
    s.insertNode({ parentId: a, afterId: a1, text: "A2" });
    expect(outline(s)).toEqual(["A", "  A1", "  A2", "B", "C"]);
    expect(s.insertNode({ parentId: "nope", text: "x" })).toBeNull();
    expect(s.insertNode({ parentId: null, afterId: "missing", text: "x" })).toBeNull();
    expect(s.insertNode({ parentId: a, afterId: c, text: "x" })).toBeNull();
    expect(b).toBeTruthy();
  });

  it("edits text in UTF-16 units including emoji", () => {
    const s = OutlineStore.create();
    const id = s.insertNode({ parentId: null, text: "a😀b" })!;
    expect(s.getText(id)).toBe("a😀b");
    s.editText(id, 1, 2, "😁");
    expect(s.getText(id)).toBe("a😁b");
    s.setText(id, "a😁b tail");
    expect(s.getText(id)).toBe("a😁b tail");
    expect(s.setText(id, "a😁b tail")).toBe(false);
    expect(s.getText("missing")).toBe("");
  });

  it("splits a node at the caret, clamping offsets inside surrogate pairs", () => {
    const s = OutlineStore.create();
    const id = s.insertNode({ parentId: null, text: "hello world" })!;
    s.insertNode({ parentId: id, text: "child" });
    const next = s.splitNode(id, 5)!;
    expect(s.getText(id)).toBe("hello");
    expect(s.getText(next)).toBe(" world");
    expect(outline(s)).toEqual(["hello", "  child", " world"]);

    const emo = s.insertNode({ parentId: null, text: "a😀b" })!;
    const emoNext = s.splitNode(emo, 2)!; // between high and low surrogate → clamps to 1
    expect(s.getText(emo)).toBe("a");
    expect(s.getText(emoNext)).toBe("😀b");

    const tail = s.insertNode({ parentId: null, text: "end" })!;
    const empty = s.splitNode(tail, 99)!;
    expect(s.getText(tail)).toBe("end");
    expect(s.getText(empty)).toBe("");
  });

  it("indents under the previous sibling and expands it, outdents after the parent", () => {
    const s = OutlineStore.create();
    const a = s.insertNode({ parentId: null, text: "A" })!;
    const b = s.insertNode({ parentId: null, text: "B" })!;
    const c = s.insertNode({ parentId: null, text: "C" })!;
    s.toggleCollapse(a, true);

    expect(s.indent(a)).toBe(false); // first sibling has no previous sibling
    expect(s.indent(b)).toBe(true);
    expect(outline(s)).toEqual(["A", "  B", "C"]);
    expect(s.state.liveNode(a)!.collapsed).toBe(false);

    expect(s.indent(c)).toBe(true); // c indents under a, after b
    expect(outline(s)).toEqual(["A", "  B", "  C"]);
    expect(s.indent(c)).toBe(true); // now c indents under b
    expect(outline(s)).toEqual(["A", "  B", "    C"]);
    expect(s.outdent(c)).toBe(true);
    expect(outline(s)).toEqual(["A", "  B", "  C"]);
    expect(s.outdent(c)).toBe(true);
    expect(outline(s)).toEqual(["A", "  B", "C"]);

    expect(s.outdent(b)).toBe(true);
    expect(outline(s)).toEqual(["A", "B", "C"]);
    expect(s.outdent(b)).toBe(false); // B is top-level; its parent (none) is the limit
  });

  it("moves nodes up, down and across parents", () => {
    const s = OutlineStore.create();
    const a = s.insertNode({ parentId: null, text: "A" })!;
    const b = s.insertNode({ parentId: null, text: "B" })!;
    const c = s.insertNode({ parentId: null, text: "C" })!;
    expect(s.moveUp(a)).toBe(false);
    expect(s.moveUp(b)).toBe(true);
    expect(outline(s)).toEqual(["B", "A", "C"]);
    expect(s.moveDown(c)).toBe(false);
    expect(s.moveDown(a)).toBe(true);
    expect(outline(s)).toEqual(["B", "C", "A"]);
    expect(s.moveDown(b)).toBe(true);
    expect(outline(s)).toEqual(["C", "B", "A"]);

    expect(s.moveNode(b, a)).toBe(true);
    expect(outline(s)).toEqual(["C", "A", "  B"]);
    expect(s.moveNode(b, null, c)).toBe(true);
    expect(outline(s)).toEqual(["C", "B", "A"]);
    expect(s.moveNode(b, a)).toBe(true); // under A
    expect(s.moveNode(a, b)).toBe(false); // would make A a descendant of itself
    expect(s.moveNode(a, "missing")).toBe(false);
    expect(s.moveNode(a, null, "missing")).toBe(false);
  });

  it("reveals a node by expanding collapsed ancestors and leaving unrelated zoom", () => {
    const s = OutlineStore.create();
    const a = s.insertNode({ parentId: null, text: "A" })!;
    const b = s.insertNode({ parentId: null, text: "B" })!;
    const a1 = s.insertNode({ parentId: a, text: "A1" })!;
    const a2 = s.insertNode({ parentId: a1, text: "A2" })!;
    s.toggleCollapse(a, true);
    s.toggleCollapse(a1, true);
    expect(outline(s)).toEqual(["A", "B"]);

    expect(s.revealNode(a2)).toBe(true);
    expect(outline(s)).toEqual(["A", "  A1", "    A2", "B"]);

    s.setZoom(b);
    s.toggleCollapse(a, true);
    expect(s.revealNode(a2)).toBe(true);
    expect(outline(s)).toEqual(["A", "  A1", "    A2", "B"]);
    expect(s.zoomRootId).toBeNull();
    expect(s.revealNode("missing")).toBe(false);
    s.close();
  });

  it("notifies text subscribers with changed node ids", () => {
    const s = OutlineStore.create();
    const seen: string[][] = [];
    s.subscribeTextChanges((ids) => seen.push([...ids]));
    const id = s.insertNode({ parentId: null, text: "one" })!;
    s.setText(id, "two");
    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(seen.at(-1)).toEqual([id]);
    s.close();
  });

  it("collapses and hides descendants; undo walks back through the steps", () => {
    const s = OutlineStore.create();
    const a = s.insertNode({ parentId: null, text: "A" })!;
    s.insertNode({ parentId: a, text: "A1" });
    expect(s.toggleCollapse(a)).toBe(true);
    expect(outline(s)).toEqual(["A"]);
    expect(s.toggleCollapse(a, true)).toBe(false); // already collapsed
    s.setText(a, "A!");
    expect(s.undo()).toBe(true); // text
    expect(s.getText(a)).toBe("A");
    expect(s.state.liveNode(a)!.collapsed).toBe(true);
    expect(s.undo()).toBe(true); // collapse
    expect(outline(s)).toEqual(["A", "  A1"]);
    expect(s.undo()).toBe(true); // child creation
    expect(outline(s)).toEqual(["A"]);
    expect(s.undo()).toBe(true); // A creation
    expect(s.rows()).toEqual([]);
  });

  it("allRows walks collapsed subtrees and ignores node-page zoom", () => {
    const s = OutlineStore.create();
    const a = s.insertNode({ parentId: null, text: "A" })!;
    s.insertNode({ parentId: a, text: "A1" });
    s.insertNode({ parentId: null, text: "B" });
    s.toggleCollapse(a);
    s.setZoom(a, true);
    expect(outline(s)).toEqual(["A1"]);
    expect(
      s.allRows().map((row) => `${"  ".repeat(row.depth)}${s.getText(row.id)}`),
    ).toEqual(["A", "  A1", "B"]);
    s.close();
  });

  it("deletes: clears text on a parent first, then removes and promotes children", () => {
    const s = OutlineStore.create();
    const a = s.insertNode({ parentId: null, text: "A" })!;
    const a1 = s.insertNode({ parentId: a, text: "A1" })!;
    const a2 = s.insertNode({ parentId: a, text: "A2" })!;
    const b = s.insertNode({ parentId: null, text: "B" })!;

    expect(s.deleteForward(a)).toBe(true);
    expect(outline(s)).toEqual(["", "  A1", "  A2", "B"]);

    expect(s.deleteForward(a)).toBe(true);
    expect(outline(s)).toEqual(["A1", "A2", "B"]);

    expect(s.deleteForward(a1)).toBe(true);
    expect(outline(s)).toEqual(["A2", "B"]);
    expect(s.state.nodes.get(a2)!.parentId).toBeNull();

    // in-place promotion keeps the promoted nodes between the deleted node's neighbours
    const c = s.insertNode({ parentId: null, text: "C" })!;
    const c1 = s.insertNode({ parentId: c, text: "C1" })!;
    const c2 = s.insertNode({ parentId: c, text: "C2" })!;
    s.insertNode({ parentId: null, text: "D" });
    expect(s.removeNode(c)).toBe(true);
    expect(outline(s)).toEqual(["A2", "B", "C1", "C2", "D"]);
    expect(s.state.nodes.get(b)!.deleted).toBe(false);
    expect(s.state.nodes.get(c1)!.parentId).toBeNull();
    expect(s.state.nodes.get(c2)!.parentId).toBeNull();
    expect(s.removeNode(c)).toBe(false);
  });

  it("removes a whole subtree for cut without promoting children", () => {
    const s = OutlineStore.create();
    const a = s.insertNode({ parentId: null, text: "A" })!;
    const kid = s.insertNode({ parentId: a, text: "Kid" })!;
    const grand = s.insertNode({ parentId: kid, text: "Grand" })!;
    const b = s.insertNode({ parentId: null, text: "B" })!;
    s.rows();
    expect(s.removeSubtree(a)).toBe(true);
    expect(outline(s)).toEqual(["B"]);
    expect(s.state.isLive(a)).toBe(false);
    expect(s.state.isLive(kid)).toBe(false);
    expect(s.state.isLive(grand)).toBe(false);
    expect(s.state.isLive(b)).toBe(true);
    expect(s.removeSubtree(a)).toBe(false);
    expect(s.undo()).toBe(true);
    expect(outline(s)).toEqual(["A", "  Kid", "    Grand", "B"]);
  });

  it("merges into the previous expanded row on backspace at position 0", () => {
    const s = OutlineStore.create();
    const a = s.insertNode({ parentId: null, text: "A" })!;
    const a1 = s.insertNode({ parentId: a, text: "A1" })!;
    const b = s.insertNode({ parentId: null, text: "B" })!;
    const b1 = s.insertNode({ parentId: b, text: "B1" })!;
    const c = s.insertNode({ parentId: null, text: "C" })!;

    // B merges into A1 (the previous expanded row), its children are promoted in place
    const res = s.mergeIntoPrevious(b);
    expect(res).toEqual({ targetId: a1, offset: 3 });
    expect(s.getText(a1)).toBe("A1B");
    expect(outline(s)).toEqual(["A", "  A1B", "B1", "C"]);
    expect(s.state.liveNode(b)).toBeUndefined();
    expect(res!.targetId).toBe(a1);

    // undo restores the merged node, its text and its child
    expect(s.undo()).toBe(true);
    expect(outline(s)).toEqual(["A", "  A1", "B", "  B1", "C"]);
    expect(res!.targetId).toBe(a1);

    // first row with text clears text instead of merging
    expect(s.backspaceAtStart(a)).toEqual({ targetId: a, offset: 0 });
    expect(s.getText(a)).toBe("");
    expect(s.backspaceAtStart(a)).toBeNull(); // empty first row: no-op

    // merged-into collapsed rows still resolve by expanded order
    s.toggleCollapse(b, true);
    const res2 = s.backspaceAtStart(c);
    expect(res2).toEqual({ targetId: b1, offset: 3 });
    expect(s.getText(b1)).toBe("B1C");
    expect(s.state.liveNode(b)!.deleted).toBe(false);
    expect(b1).toBeTruthy();
  });

  it("pastes plain text trees and internal subtrees", () => {
    const s = OutlineStore.create();
    const a = s.insertNode({ parentId: null, text: "A" })!;
    const b = s.insertNode({ parentId: null, text: "B" })!;

    const pasted = s.pastePlainText(null, a, "P1\n  P1a\n  P1b\nP2");
    expect(pasted).toHaveLength(2);
    expect(outline(s)).toEqual(["A", "P1", "  P1a", "  P1b", "P2", "B"]);

    const parent = s.insertNode({ parentId: null, text: "P" })!;
    s.pastePlainText(parent, null, "x\ny");
    expect(outline(s)).toEqual(["A", "P1", "  P1a", "  P1b", "P2", "B", "P", "  x", "  y"]);

    const json = s.subtreeJson([pasted[0]]);
    expect(json).toContain("P1a");
    const copied = s.pasteSubtreeJson(null, null, json)!;
    expect(copied).toHaveLength(1);
    expect(copied[0]).not.toBe(pasted[0]);
    expect(s.topLevelIds().at(-1)).toBe(copied[0]);
    expect(s.getText(copied[0])).toBe("P1");
    expect(outline(s).slice(-3)).toEqual(["P1", "  P1a", "  P1b"]);

    expect(s.pasteSubtreeJson(null, null, "{bad")).toBeNull();
    expect(s.pastePlainText("missing-parent", null, "nope")).toEqual([]);
    expect(s.pastePlainText(parent, b, "wrong anchor")).toEqual([]); // b is not a child of parent
  });

  it("rebalances sibling ranks when insertion keys grow too long", () => {
    const s = OutlineStore.create();
    const first = s.insertNode({ parentId: null, text: "first" })!;
    const second = s.insertNode({ parentId: null, text: "second" })!;
    let last: string | null = null;
    for (let i = 0; i < 120; i++) {
      last = s.insertNode({ parentId: null, afterId: first, text: `n${i}` })!;
    }
    const kids = [...s.state.liveChildren(null)];
    expect(kids).toHaveLength(122);
    for (const id of kids) expect(s.state.nodes.get(id)!.rank.length).toBeLessThanOrEqual(MAX_RANK_LENGTH);
    expect(kids[0]).toBe(first);
    expect(kids[1]).toBe(last);
    expect(kids.at(-1)).toBe(second);
    expect(kids.slice(1, 1 + 120).map((id) => s.getText(id))).toEqual(
      Array.from({ length: 120 }, (_, i) => `n${119 - i}`),
    );
  });

  it("undoes and redoes node creation including its text", () => {
    const s = OutlineStore.create();
    const id = s.insertNode({ parentId: null, text: "hello" })!;
    s.editText(id, 5, 0, "!");
    expect(s.getText(id)).toBe("hello!");
    expect(s.undo()).toBe(true);
    expect(s.getText(id)).toBe("hello");
    expect(s.undo()).toBe(true);
    expect(s.rows()).toEqual([]);
    expect(s.state.nodes.has(id)).toBe(false);
    expect(s.redo()).toBe(true);
    expect(outline(s)).toEqual(["hello"]);
    expect(s.redo()).toBe(true);
    expect(s.getText(id)).toBe("hello!");
    expect(s.redo()).toBe(false);

    s.undo();
    s.insertNode({ parentId: null, text: "new branch" });
    expect(s.canRedo()).toBe(false);
  });

  it("persists through snapshot and incremental updates", () => {
    const s = OutlineStore.create("Doc");
    const a = s.insertNode({ parentId: null, text: "A 😀" })!;
    s.insertNode({ parentId: a, text: "A1" });
    s.toggleCollapse(a);

    const snap = s.save();
    const loaded = OutlineStore.load(snap);
    expect(loaded.title()).toBe("Doc");
    expect(outline(loaded)).toEqual(["A 😀"]);
    expect(loaded.state.liveNode(a)!.collapsed).toBe(true);
    loaded.toggleCollapse(a, false);
    expect(outline(loaded)).toEqual(["A 😀", "  A1"]);
    expect(loaded.getText(a)).toBe("A 😀");

    const vv = s.versionVector();
    const b = s.insertNode({ parentId: null, text: "B" })!;
    s.setText(a, "A2");
    loaded.importUpdate(s.exportUpdate(vv));
    expect(outline(loaded)).toEqual(["A2", "  A1", "B"]);
    expect(loaded.getText(b)).toBe("B");
  });

  it("toggles markdown checkboxes with undo, bulk grouping and snapshot round-trips", () => {
    const s = OutlineStore.create();
    const a = s.insertNode({ parentId: null, text: "A" })!;
    const b = s.insertNode({ parentId: null, text: "[x] B" })!;
    expect(s.toggleCheckbox(a)).toBe(true);
    expect(s.getText(a)).toBe("[ ] A");
    expect(s.toggleCheckbox(a)).toBe(true);
    expect(s.getText(a)).toBe("[x] A");
    expect(s.undo()).toBe(true);
    expect(s.getText(a)).toBe("[ ] A");
    expect(s.redo()).toBe(true);
    expect(s.getText(a)).toBe("[x] A");
    expect(s.toggleCheckbox("missing")).toBe(false);

    expect(s.toggleCheckboxMany([a, b])).toBe(true);
    expect(s.getText(a)).toBe("[ ] A");
    expect(s.getText(b)).toBe("[ ] B");
    expect(s.undo()).toBe(true);
    expect(s.getText(a)).toBe("[x] A");
    expect(s.getText(b)).toBe("[x] B");

    const loaded = OutlineStore.load(s.save());
    expect(loaded.getText(a)).toBe("[x] A");
    expect(loaded.getText(b)).toBe("[x] B");
    expect(s.markdown(s.topLevelIds())).toBe("- [x] A\n- [x] B");
  });

  it("stores clickable progress and horizon statuses independently with undo and snapshots", () => {
    const s = OutlineStore.create();
    const a = s.insertNode({ parentId: null, text: "A" })!;
    const b = s.insertNode({ parentId: null, text: "B" })!;
    expect(s.progressOf(a)).toBeNull();
    expect(s.horizonOf(a)).toBeNull();
    expect(s.setProgress(a, "nope" as never)).toBe(false);
    expect(s.setProgress("missing", "todo")).toBe(false);
    expect(s.setHorizon(a, "soon" as never)).toBe(false);
    expect(s.setHorizon("missing", "now")).toBe(false);

    expect(s.cycleProgress(a)).toBe("todo");
    expect(s.cycleProgress(a)).toBe("doing");
    expect(s.cycleProgress(a)).toBe("done");
    expect(s.cycleProgress(a)).toBeNull();
    expect(s.cycleProgress(a)).toBe("todo");
    expect(s.setProgress(a, "todo")).toBe(false);
    expect(s.cycleHorizon(a)).toBe("now");
    expect(s.cycleHorizon(a)).toBe("later");
    expect(s.cycleHorizon(a)).toBeNull();
    expect(s.cycleHorizon(a)).toBe("now");

    expect(s.undo()).toBe(true);
    expect(s.horizonOf(a)).toBeNull();
    expect(s.progressOf(a)).toBe("todo");
    expect(s.redo()).toBe(true);
    expect(s.horizonOf(a)).toBe("now");

    expect(s.progressCycleMany([a, b])).toBe(true);
    expect(s.progressOf(a)).toBe("doing");
    expect(s.progressOf(b)).toBe("todo");
    expect(s.horizonCycleMany([a, b])).toBe(true);
    expect(s.horizonOf(a)).toBe("later");
    expect(s.horizonOf(b)).toBe("now");
    expect(s.undo()).toBe(true);
    expect(s.horizonOf(a)).toBe("now");
    expect(s.horizonOf(b)).toBeNull();

    const loaded = OutlineStore.load(s.save());
    expect(loaded.progressOf(a)).toBe("doing");
    expect(loaded.progressOf(b)).toBe("todo");
    expect(loaded.horizonOf(a)).toBe("now");
    expect(loaded.getText(a)).toBe("A");
  });

  it("bulk indents, outdents, moves and deletes with one undo step", () => {
    const s = OutlineStore.create();
    const a = s.insertNode({ parentId: null, text: "A" })!;
    const b = s.insertNode({ parentId: null, text: "B" })!;
    const c = s.insertNode({ parentId: null, text: "C" })!;
    const d = s.insertNode({ parentId: null, text: "D" })!;
    expect(s.indentMany([a])).toBe(false);
    expect(s.indentMany([b, c])).toBe(true);
    expect(outline(s)).toEqual(["A", "  B", "  C", "D"]);
    expect(s.undo()).toBe(true);
    expect(outline(s)).toEqual(["A", "B", "C", "D"]);

    expect(s.moveDownMany([b, c])).toBe(true);
    expect(outline(s)).toEqual(["A", "D", "B", "C"]);
    expect(s.undo()).toBe(true);
    expect(outline(s)).toEqual(["A", "B", "C", "D"]);

    expect(s.moveUpMany([c, d])).toBe(true);
    expect(outline(s)).toEqual(["A", "C", "D", "B"]);
    expect(s.undo()).toBe(true);
    expect(outline(s)).toEqual(["A", "B", "C", "D"]);

    expect(s.indentMany([b, c, d])).toBe(true);
    expect(outline(s)).toEqual(["A", "  B", "  C", "  D"]);
    expect(s.outdentMany([b, c])).toBe(true);
    expect(outline(s)).toEqual(["A", "  D", "B", "C"]);
    expect(s.undo()).toBe(true);
    expect(outline(s)).toEqual(["A", "  B", "  C", "  D"]);
    expect(s.undo()).toBe(true);
    expect(outline(s)).toEqual(["A", "B", "C", "D"]);
  });

  it("drops selected roots before, after and inside targets with cycle protection", () => {
    const s = OutlineStore.create();
    const a = s.insertNode({ parentId: null, text: "A" })!;
    const b = s.insertNode({ parentId: null, text: "B" })!;
    const b1 = s.insertNode({ parentId: b, text: "B1" })!;
    const c = s.insertNode({ parentId: null, text: "C" })!;
    const d = s.insertNode({ parentId: null, text: "D" })!;
    expect(outline(s)).toEqual(["A", "B", "  B1", "C", "D"]);

    expect(s.dropNodes([a, b], c, "after")).toBe(true);
    expect(outline(s)).toEqual(["C", "A", "B", "  B1", "D"]);
    expect(s.undo()).toBe(true);
    expect(outline(s)).toEqual(["A", "B", "  B1", "C", "D"]);

    expect(s.dropNodes([c], a, "inside")).toBe(true);
    expect(outline(s)).toEqual(["A", "  C", "B", "  B1", "D"]);
    expect(s.undo()).toBe(true);
    expect(outline(s)).toEqual(["A", "B", "  B1", "C", "D"]);

    expect(b1).toBeTruthy();
    expect(s.dropNodes([b], b1, "inside")).toBe(false);
    expect(s.dropNodes([b], b, "after")).toBe(false);
    expect(s.dropNodes([b], d, "before")).toBe(true);
    expect(outline(s)).toEqual(["A", "C", "B", "  B1", "D"]);
    expect(s.undo()).toBe(true);
    expect(outline(s)).toEqual(["A", "B", "  B1", "C", "D"]);

    // Collapsed target expands when dropping inside.
    s.toggleCollapse(b, true);
    expect(outline(s)).toEqual(["A", "B", "C", "D"]);
    expect(s.dropNodes([d], b, "inside")).toBe(true);
    expect(outline(s)).toEqual(["A", "B", "  B1", "  D", "C"]);
    expect(s.state.liveNode(b)!.collapsed).toBe(false);
  });

  it("collapses and removes selected roots as grouped undo", () => {
    const s = OutlineStore.create();
    const a = s.insertNode({ parentId: null, text: "A" })!;
    const a1 = s.insertNode({ parentId: a, text: "A1" })!;
    const b = s.insertNode({ parentId: null, text: "B" })!;
    s.insertNode({ parentId: b, text: "B1" });
    expect(s.toggleCollapseMany([a, b], true)).toBe(true);
    expect(outline(s)).toEqual(["A", "B"]);
    expect(s.undo()).toBe(true);
    expect(outline(s)).toEqual(["A", "  A1", "B", "  B1"]);
    expect(s.removeSubtrees([a, b])).toBe(true);
    expect(outline(s)).toEqual([]);
    expect(s.undo()).toBe(true);
    expect(outline(s)).toEqual(["A", "  A1", "B", "  B1"]);
    // Selecting both a parent and its child removes only the parent subtree once.
    expect(s.selectedRoots([a, a1, b])).toEqual([a, b]);
    expect(s.removeSubtrees([a, a1])).toBe(true);
    expect(outline(s)).toEqual(["B", "  B1"]);
    expect(s.state.isLive(a)).toBe(false);
    expect(s.state.isLive(a1)).toBe(false);
  });

  it("garbage-collects tombstones without resurrecting nodes across replicas", () => {
    const a = OutlineStore.create("T");
    const id = a.insertNode({ parentId: null, text: "gone" })!;
    const live = a.insertNode({ parentId: null, text: "stays" })!;
    const b = OutlineStore.load(a.save());
    a.removeSubtree(id);
    expect(a.state.isLive(id)).toBe(false);
    b.importUpdate(a.exportUpdate());
    expect(b.state.isLive(id)).toBe(false);
    expect(a.gcDeletedNodes()).toBe(1);
    expect(a.state.nodes.has(id)).toBe(false);
    expect(a.getText(id)).toBe("");
    expect(a.state.isLive(live)).toBe(true);
    b.importUpdate(a.exportUpdate());
    expect(b.state.nodes.has(id)).toBe(false);
    expect(b.state.isLive(live)).toBe(true);
    const reopened = OutlineStore.load(a.save());
    expect(reopened.state.nodes.has(id)).toBe(false);
    expect(reopened.getText(live)).toBe("stays");
    expect(reopened.rows().map((r) => reopened.getText(r.id))).toEqual(["stays"]);
    a.close();
    b.close();
    reopened.close();
  });

  it("notifies subscribers on mutations, zoom and undo, and unsubscribes", () => {
    const s = OutlineStore.create();
    let calls = 0;
    const off = s.subscribe(() => calls++);
    const a = s.insertNode({ parentId: null, text: "A" })!;
    expect(calls).toBe(1);
    s.rows();
    s.toggleCollapse(a);
    s.setZoom(a);
    expect(calls).toBe(3);
    s.undo();
    expect(calls).toBe(4);
    off();
    s.undo();
    expect(calls).toBe(4);
    s.setZoom("missing");
    expect(s.zoomRootId).toBe(a);
  });

  it("supports children-only node pages with cached row patches", () => {
    const s = OutlineStore.create();
    const root = s.insertNode({ parentId: null, text: "Root" })!;
    const c1 = s.insertNode({ parentId: root, text: "C1" })!;
    const g = s.insertNode({ parentId: c1, text: "G" })!;
    const c2 = s.insertNode({ parentId: root, text: "C2" })!;
    s.setZoom(root, true);
    expect(s.rows().map((r) => [r.id, r.depth])).toEqual([
      [c1, 0],
      [g, 1],
      [c2, 0],
    ]);
    // Collapsing the page root in the outline does not hide its page children.
    s.toggleCollapse(root);
    expect(s.rows().map((r) => r.id)).toEqual([c1, g, c2]);
    const c2a = s.insertNode({ parentId: c2, text: "C2a" })!;
    expect(s.rows().map((r) => [r.id, r.depth])).toEqual([
      [c1, 0],
      [g, 1],
      [c2, 0],
      [c2a, 1],
    ]);
    s.removeNode(c2);
    expect(s.rows().map((r) => r.id)).toEqual([c1, g, c2a]);
    s.toggleCollapse(root);
    s.setZoom(null);
    expect(s.rows().map((r) => [r.id, r.depth])).toEqual([
      [root, 0],
      [c1, 1],
      [g, 2],
      [c2a, 1],
    ]);
  });
});
