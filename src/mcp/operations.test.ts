import { describe, expect, it } from "vitest";
import { WriteError } from "./codes";
import {
  applyEdit,
  applyEdits,
  changedBetween,
  checkExpectedVersion,
  editForTool,
  frontierOf,
  frontiersEqual,
  parseExpectedVersion,
  previewEdits,
  validateBatch,
} from "./operations";
import { OutlineStore } from "../store/outlineStore";

function fresh(title = "Test"): OutlineStore {
  return OutlineStore.create(title);
}

describe("MCP write operations", () => {
  it("applies node edits and reports changed ids", () => {
    const store = fresh();
    const added = applyEdit(store, { op: "add_node", parentId: null, text: "Root" });
    const root = added.createdNodeIds[0]!;
    expect(applyEdit(store, { op: "set_node_text", nodeId: root, text: "Renamed" }).changedNodeIds).toEqual([root]);
    expect(applyEdit(store, { op: "set_node_status", nodeId: root, status: "doing" }).changedNodeIds).toEqual([root]);
    const child = applyEdit(store, { op: "add_node", parentId: root, text: "Child" }).createdNodeIds[0]!;
    const sibling = applyEdit(store, { op: "add_node", parentId: null, text: "Top sibling" }).createdNodeIds[0]!;
    const top = applyEdit(store, { op: "add_node", parentId: null, text: "Indent target" }).createdNodeIds[0]!;
    expect(applyEdit(store, { op: "indent_node", nodeId: top }).changedNodeIds).toEqual([top]);
    expect(applyEdit(store, { op: "outdent_node", nodeId: top }).changedNodeIds).toEqual([top]);
    expect(applyEdit(store, { op: "move_node", nodeId: child, targetId: top, position: "before" }).changedNodeIds).toContain(child);
    expect(store.getText(root)).toBe("Renamed");
    expect(store.statusOf(root)).toBe("doing");
    expect(store.getText(child)).toBe("Child");
    expect(store.state.nodes.get(sibling)!.parentId).toBeNull();
    store.close();
  });

  it("rejects cycles and invalid edits before changing the store", () => {
    const store = fresh();
    const root = applyEdit(store, { op: "add_node", parentId: null, text: "Root" }).createdNodeIds[0]!;
    const child = applyEdit(store, { op: "add_node", parentId: root, text: "Child" }).createdNodeIds[0]!;
    expect(() =>
      applyEdit(store, { op: "move_node", nodeId: root, targetId: child, position: "inside" }),
    ).toThrowError(WriteError);
    expect(store.state.nodes.get(root)!.parentId).toBeNull();
    try {
      applyEdit(store, { op: "set_node_status", nodeId: "missing", status: "todo" });
      throw new Error("expected missing node error");
    } catch (error) {
      expect(error).toBeInstanceOf(WriteError);
      expect((error as WriteError).code).toBe("node_not_found");
    }
    store.close();
  });

  it("applies a batch as one undo step and previews without mutating", () => {
    const store = fresh();
    const root = applyEdit(store, { op: "add_node", parentId: null, text: "Root" }).createdNodeIds[0]!;
    const edits = validateBatch([
      { op: "add_node", parentId: root, text: "A" },
      { op: "add_node", parentId: root, text: "B" },
      { op: "set_node_text", nodeId: root, text: "Root2" },
    ]);
    const before = frontierOf(store);
    const preview = previewEdits(store, edits);
    expect(preview).toMatchObject({ dryRun: true, nodeCount: 3 });
    expect(frontierOf(store)).toEqual(before);
    expect(store.state.liveCount).toBe(1);

    const result = applyEdits(store, edits);
    expect(result.changedNodeIds.length).toBeGreaterThanOrEqual(3);
    expect(store.state.liveCount).toBe(3);
    expect(store.getText(root)).toBe("Root2");
    expect(store.canUndo()).toBe(true);
    expect(store.undo()).toBe(true);
    expect(store.state.liveCount).toBe(1);
    expect(store.getText(root)).toBe("Root");
    store.close();
  });

  it("appends Markdown trees and deletes subtrees recoverably", () => {
    const store = fresh();
    const appended = applyEdit(store, {
      op: "append_markdown",
      markdown: "# Heading\n- A\n  - A1\n- B",
    });
    expect(appended.createdNodeIds).toHaveLength(1);
    expect(appended.changedNodeIds.length).toBeGreaterThanOrEqual(3);
    expect(store.state.liveCount).toBeGreaterThanOrEqual(3);
    const heading = appended.createdNodeIds[0]!;
    const descendants = store.state.liveChildren(heading);
    expect(descendants.length).toBeGreaterThan(0);
    const deleteResult = applyEdit(store, { op: "delete_node", nodeId: heading });
    expect(deleteResult.changedNodeIds.length).toBeGreaterThan(1);
    expect(store.state.isLive(heading)).toBe(false);
    store.close();
  });

  it("validates expectedVersion frontiers and reports current version on conflict", () => {
    const store = fresh();
    applyEdit(store, { op: "add_node", parentId: null, text: "One" });
    const current = frontierOf(store);
    expect(() => checkExpectedVersion(store, current)).not.toThrow();
    applyEdit(store, { op: "add_node", parentId: null, text: "Two" });
    try {
      checkExpectedVersion(store, current);
      throw new Error("expected conflict");
    } catch (error) {
      expect(error).toBeInstanceOf(WriteError);
      expect((error as WriteError).code).toBe("version_conflict");
      expect((error as WriteError).details?.currentVersion).toMatchObject(frontierOf(store));
    }
    expect(frontiersEqual(current, parseExpectedVersion(current)!)).toBe(true);
    expect(() => parseExpectedVersion({ peer: -1 })).toThrowError(WriteError);
    store.close();
  });

  it("converts tool arguments and reports differences between stores", () => {
    const store = fresh();
    const edit = editForTool("add_node", { parentId: null, text: "Node" });
    const result = applyEdit(store, edit);
    expect(editForTool("set_node_status", { nodeId: result.createdNodeIds[0], status: null })).toEqual({
      op: "set_node_status",
      nodeId: result.createdNodeIds[0],
      status: null,
    });
    const before = OutlineStore.load(store.save());
    applyEdit(store, { op: "set_node_text", nodeId: result.createdNodeIds[0]!, text: "Changed" });
    expect(changedBetween(before, store)).toEqual([result.createdNodeIds[0]]);
    before.close();
    store.close();
  });
});
