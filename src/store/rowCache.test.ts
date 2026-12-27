import { describe, expect, it } from "vitest";
import { flattenRows } from "../model/flatten";
import { OutlineStore } from "./outlineStore";

function expected(store: OutlineStore) {
  return flattenRows(store.state, { zoomRoot: store.zoomRootId });
}

function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let x = Math.imul(t ^ (t >>> 15), 1 | t);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

describe("incremental row cache", () => {
  it("patches rows for collapse/expand, insert, move, remove, merge and zoom", () => {
    const s = OutlineStore.create();
    const a = s.insertNode({ parentId: null, text: "A" })!;
    const a1 = s.insertNode({ parentId: a, text: "A1" })!;
    const a2 = s.insertNode({ parentId: a, text: "A2" })!;
    const a2x = s.insertNode({ parentId: a2, text: "A2x" })!;
    const b = s.insertNode({ parentId: null, text: "B" })!;
    const check = () => expect(s.rows()).toEqual(expected(s));
    check();

    s.toggleCollapse(a);
    check();
    expect(s.rows().map((r) => r.id)).toEqual([a, b]);
    s.toggleCollapse(a);
    check();
    expect(s.rows()).toHaveLength(5);

    // insert under collapsed parent updates hasChildren but adds no rows
    s.toggleCollapse(a);
    const a3 = s.insertNode({ parentId: a, text: "A3" })!;
    check();
    expect(s.rows().map((r) => r.id)).toEqual([a, b]);
    expect(s.rows().find((r) => r.id === a)!.hasChildren).toBe(true);
    s.toggleCollapse(a, false);
    check();
    expect(s.rows().map((r) => r.id)).toEqual([a, a1, a2, a2x, a3, b]);
    s.toggleCollapse(a, true);

    // indent under a collapsed sibling expands it
    s.toggleCollapse(a, false);
    const c = s.insertNode({ parentId: null, text: "C" })!;
    s.toggleCollapse(b);
    s.indent(c); // c indents under b, which is collapsed → b expands
    check();
    expect(s.state.nodes.get(b)!.collapsed).toBe(false);

    // move out of a collapsed parent, and into one
    s.toggleCollapse(a, true);
    s.outdent(a1); // a1 hidden → visible after outdent
    check();
    s.moveNode(a2, a); // stays hidden
    check();
    s.moveNode(b, a); // moves a whole visible subtree into collapsed a → hidden
    check();

    // remove promotes descendants and shifts depth
    s.toggleCollapse(a, false);
    check();
    s.removeNode(a2);
    check();

    // merge into previous
    s.mergeIntoPrevious(c);
    check();

    // zoom: inserts outside the zoomed subtree stay hidden
    s.setZoom(a);
    check();
    s.insertNode({ parentId: null, text: "outside" });
    check();
    s.insertNode({ parentId: a, text: "inside" });
    check();
    s.setZoom(null);
    check();
    expect(a1).toBeTruthy();
  });

  it("invalidates rows on undo, redo and remote import", () => {
    const s = OutlineStore.create();
    const a = s.insertNode({ parentId: null, text: "A" })!;
    s.insertNode({ parentId: a, text: "A1" });
    s.rows();
    s.undo();
    expect(s.rows()).toEqual(expected(s));
    expect(s.rows()).toHaveLength(1);
    s.redo();
    expect(s.rows()).toEqual(expected(s));
    expect(s.rows()).toHaveLength(2);

    const remote = OutlineStore.load(s.save());
    remote.moveNode(a, null);
    remote.insertNode({ parentId: a, text: "remote" });
    s.importUpdate(remote.exportUpdate());
    expect(s.rows()).toEqual(expected(s));
  });

  it("handles concurrent remote anomalies by falling back to a full flatten", () => {
    const a = OutlineStore.create();
    const x = a.insertNode({ parentId: null, text: "X" })!;
    const y = a.insertNode({ parentId: null, text: "Y" })!;
    a.rows();
    const b = OutlineStore.load(a.save());
    a.moveNode(x, y);
    b.moveNode(y, x);
    a.importUpdate(b.exportUpdate());
    expect(a.rows()).toEqual(expected(a));
    expect(a.rows()).toHaveLength(2);
  });

  it("keeps rows equal to a fresh flatten after every random operation (seed 7 and 11)", () => {
    for (const seed of [7, 11]) {
      const rng = mulberry32(seed);
      const s = OutlineStore.create("rows");
      const pick = <T,>(arr: T[]): T => arr[Math.floor(rng() * arr.length)];
      const base = [s.insertNode({ parentId: null, text: "root" })!];
      for (let i = 0; i < 12; i++) {
        base.push(s.insertNode({ parentId: pick(base.concat([null as unknown as string])) as string | null, text: `n${i}` })!);
      }
      const all = () => s.rows().map((r) => r.id);
      s.rows();

      for (let step = 0; step < 120; step++) {
        const rows = s.rows();
        const ids = rows.map((r) => r.id);
        const roll = Math.floor(rng() * 14);
        const id = ids.length > 0 ? pick(ids) : null;
        switch (roll) {
          case 0:
            s.insertNode({ parentId: id, text: `new${step}` });
            break;
          case 1:
            if (id) s.splitNode(id, Math.floor(rng() * (s.getText(id).length + 1)));
            break;
          case 2:
            if (id) s.toggleCollapse(id);
            break;
          case 3:
            if (id) s.indent(id);
            break;
          case 4:
            if (id) s.outdent(id);
            break;
          case 5:
            if (id) s.moveUp(id);
            break;
          case 6:
            if (id) s.moveDown(id);
            break;
          case 7:
            if (id) s.removeNode(id);
            break;
          case 8:
            if (id) s.mergeIntoPrevious(id);
            break;
          case 9:
            if (id) s.editText(id, 0, 0, "x");
            break;
          case 10:
            if (id) s.deleteForward(id);
            break;
          case 11:
            s.setZoom(rng() < 0.2 ? null : (id ?? null));
            break;
          case 12:
            if (rng() < 0.5) s.undo();
            else s.redo();
            break;
          case 13:
            s.pastePlainText(rng() < 0.3 ? null : id, rng() < 0.5 ? null : id, `p${step}\n  c${step}`);
            break;
        }
        expect(s.rows()).toEqual(expected(s));
        expect(all().length).toBeGreaterThanOrEqual(0);
      }
      s.close();
    }
  });

  it("separates node, structure and generic notifications", () => {
    const s = OutlineStore.create();
    let structure = 0;
    let generic = 0;
    const offS = s.subscribeStructure(() => structure++);
    const offG = s.subscribe(() => generic++);
    const a = s.insertNode({ parentId: null, text: "A" })!;
    const b = s.insertNode({ parentId: null, text: "B" })!;
    expect(structure).toBe(2);
    expect(generic).toBe(2);

    let nodeA = 0;
    let nodeB = 0;
    const offA = s.subscribeNode(a, () => nodeA++);
    const offB = s.subscribeNode(b, () => nodeB++);
    const vA = s.nodeVersion(a);
    const vB = s.nodeVersion(b);

    s.rows();
    s.editText(a, 0, 0, "!");
    expect(structure).toBe(2); // text edits don't touch structure
    expect(generic).toBe(3);
    expect(nodeA).toBe(1);
    expect(nodeB).toBe(0);
    expect(s.nodeVersion(a)).toBe(vA + 1);
    expect(s.nodeVersion(b)).toBe(vB);

    s.setTitle("T");
    expect(structure).toBe(2);
    expect(generic).toBe(4);
    expect(nodeA).toBe(1);

    s.toggleCollapse(a);
    expect(structure).toBe(3);
    expect(nodeA).toBe(2);
    expect(generic).toBe(5);

    offA();
    offB();
    s.editText(a, 0, 1, "hi");
    expect(nodeA).toBe(2);
    expect(generic).toBe(6);
    expect(s.subscribeNode(a, () => {})).toBeTypeOf("function");
    offS();
    offG();
    s.toggleCollapse(a);
    expect(structure).toBe(3);
    expect(generic).toBe(6);
  });
});
