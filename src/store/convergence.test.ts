import { describe, expect, it } from "vitest";
import { parseNodeRefs } from "../model/refs";
import { hasTag } from "../model/tags";
import { OutlineStore } from "./outlineStore";

function sync(a: OutlineStore, b: OutlineStore): void {
  for (let i = 0; i < 2; i++) {
    const ua = a.exportUpdate();
    const ub = b.exportUpdate();
    a.importUpdate(ub);
    b.importUpdate(ua);
  }
}

function view(store: OutlineStore) {
  const rows = store.rows();
  return {
    rows,
    texts: rows.map((r) => store.getText(r.id)),
    title: store.title(),
    nodes: [...store.state.nodes.entries()]
      .map(([id, n]) => ({ id, ...n }))
      .sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0)),
  };
}

function expectConverged(a: OutlineStore, b: OutlineStore): void {
  const va = view(a);
  const vb = view(b);
  expect(vb.rows).toEqual(va.rows);
  expect(vb.texts).toEqual(va.texts);
  expect(vb.nodes).toEqual(va.nodes);
  expect(vb.title).toBe(va.title);
  // snapshot round-trip must equal the live replica
  const reloaded = OutlineStore.load(a.save());
  expect(view(reloaded).rows).toEqual(va.rows);
  expect(view(reloaded).texts).toEqual(va.texts);
  reloaded.close();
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

function randomOp(store: OutlineStore, rng: () => number, tag: string): void {
  const rows = store.rows();
  const pick = <T,>(arr: T[]): T => arr[Math.floor(rng() * arr.length)];
  const roll = Math.floor(rng() * 12);
  if (rows.length === 0 || roll === 0) {
    store.insertNode({ parentId: null, text: `${tag}-root-${Math.floor(rng() * 1000)}` });
    return;
  }
  const row = pick(rows);
  const id = row.id;
  const text = store.getText(id);
  switch (roll) {
    case 1: {
      const parent = rng() < 0.6 ? id : null;
      const anchor = rng() < 0.5 ? pick(rows).id : null;
      const parentOk = parent === null ? anchor === null || rows.some((r) => r.id === anchor) : true;
      store.insertNode({
        parentId: parent,
        afterId: parentOk ? anchor : null,
        text: `${tag}-n${Math.floor(rng() * 1000)}`,
      });
      return;
    }
    case 2: {
      store.editText(id, Math.floor(rng() * (text.length + 1)), 0, rng() < 0.5 ? "x" : "😀");
      return;
    }
    case 3:
      store.setText(id, text + (rng() < 0.5 ? "!" : " tail"));
      return;
    case 4:
      store.toggleCollapse(id);
      return;
    case 5:
      store.indent(id);
      return;
    case 6:
      store.outdent(id);
      return;
    case 7:
      store.moveUp(id);
      return;
    case 8:
      store.moveDown(id);
      return;
    case 9:
      if (rng() < 0.5) store.removeNode(id);
      else store.deleteForward(id);
      return;
    case 10:
      store.splitNode(id, Math.floor(rng() * (text.length + 1)));
      return;
    case 11:
      store.pastePlainText(id, null, `${tag}-p\n  child\n${tag}-q`);
      return;
  }
}

describe("convergence", () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    it(`converges after concurrent random edits (seed ${seed})`, () => {
      const rng = mulberry32(seed * 7919);
      const a = OutlineStore.create("shared");
      let cur = a;
      for (let i = 0; i < 8; i++) randomOp(cur, rng, "base");
      const b = OutlineStore.load(a.save());

      for (let i = 0; i < 60; i++) {
        randomOp(a, rng, "a");
        randomOp(b, rng, "b");
      }
      // also mix edits after a partial sync
      const ua = a.exportUpdate();
      b.importUpdate(ua);
      for (let i = 0; i < 15; i++) {
        randomOp(a, rng, "a2");
        randomOp(b, rng, "b2");
      }
      sync(a, b);
      expectConverged(a, b);
      a.close();
      b.close();
      cur = a;
      expect(cur).toBe(a);
    });
  }

  it("merges concurrent text edits inside one node", () => {
    const a = OutlineStore.create();
    const id = a.insertNode({ parentId: null, text: "hello world" })!;
    const b = OutlineStore.load(a.save());
    a.editText(id, 5, 0, " brave");
    b.editText(id, 11, 0, "!");
    sync(a, b);
    expect(a.getText(id)).toBe("hello brave world!");
    expect(b.getText(id)).toBe("hello brave world!");
    expectConverged(a, b);
  });

  it("resolves concurrent inserts in the same gap deterministically by id", () => {
    const a = OutlineStore.create();
    const r = a.insertNode({ parentId: null, text: "R" })!;
    const b = OutlineStore.load(a.save());
    const fromA = a.insertNode({ parentId: null, afterId: r, text: "from A" })!;
    const fromB = b.insertNode({ parentId: null, afterId: r, text: "from B" })!;
    sync(a, b);
    const order = a.rows().map((row) => row.id);
    expect(order).toHaveLength(3);
    expect(order[0]).toBe(r);
    expect(order.slice(1).sort()).toEqual([fromA, fromB].sort());
    expect(b.rows().map((row) => row.id)).toEqual(order);
    expectConverged(a, b);
  });

  it("breaks concurrent move cycles deterministically", () => {
    const a = OutlineStore.create();
    const x = a.insertNode({ parentId: null, text: "X" })!;
    const y = a.insertNode({ parentId: null, text: "Y" })!;
    const b = OutlineStore.load(a.save());
    expect(a.moveNode(x, y)).toBe(true); // X under Y
    expect(b.moveNode(y, x)).toBe(true); // Y under X
    sync(a, b);
    const va = view(a);
    expect(va.rows).toHaveLength(2);
    expect(va.rows.map((row) => row.id).sort()).toEqual([x, y].sort());
    expect(va.rows.filter((row) => row.depth === 0)).toHaveLength(1);
    expectConverged(a, b);
  });

  it("converges when a delete races a move of the same parent", () => {
    const a = OutlineStore.create();
    const p = a.insertNode({ parentId: null, text: "P" })!;
    const child = a.insertNode({ parentId: p, text: "C" })!;
    const q = a.insertNode({ parentId: null, text: "Q" })!;
    const b = OutlineStore.load(a.save());
    a.removeNode(p);
    b.moveNode(p, q);
    sync(a, b);
    const va = view(a);
    expect(va.rows.map((row) => row.id)).toContain(child);
    expect(va.rows.map((row) => row.id)).toContain(q);
    expectConverged(a, b);
  });

  it("keeps inline mirrors and tags through concurrent edits and a deleted target", () => {
    const a = OutlineStore.create();
    const target = a.insertNode({ parentId: null, text: "Target #work" })!;
    const ref = a.insertNode({ parentId: null, text: `See ((${target}|alias))` })!;
    const b = OutlineStore.load(a.save());
    a.removeSubtree(target);
    b.setText(ref, b.getText(ref) + " #extra");
    const p = b.insertNode({ parentId: null, text: "Parent" })!;
    b.moveNode(ref, p);
    sync(a, b);
    expectConverged(a, b);
    const text = a.getText(ref);
    expect(text).toBe(`See ((${target}|alias)) #extra`);
    expect(parseNodeRefs(text).map((r) => [r.id, r.alias])).toEqual([[target, "alias"]]);
    expect(hasTag(text, "extra")).toBe(true);
    expect(a.state.isLive(target)).toBe(false);
    expect(b.state.isLive(target)).toBe(false);
  });

  it("does not undo remote edits when undoing locally", () => {
    const a = OutlineStore.create();
    const b = OutlineStore.load(a.save());
    const mine = a.insertNode({ parentId: null, text: "mine" })!;
    const theirs = b.insertNode({ parentId: null, text: "theirs" })!;
    sync(a, b);
    expect(a.undo()).toBe(true);
    sync(a, b);
    const rows = view(a).rows;
    expect(rows.map((r) => r.id)).not.toContain(mine);
    expect(rows.map((r) => r.id)).toContain(theirs);
    expect(b.getText(theirs)).toBe("theirs");
    expectConverged(a, b);
  });
});
