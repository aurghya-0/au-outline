import { parseMarkdownOutline } from "../model/importers";
import { parseTodoStatus } from "../model/types";
import type { NodeId, TodoStatus } from "../model/types";
import { OutlineStore } from "../store/outlineStore";
import { WriteError } from "./codes";
import type { Frontier } from "./codes";

export type { Frontier } from "./codes";

export const MAX_BATCH_EDITS = 200;
export const MAX_NODE_TEXT_BYTES = 64 * 1024;
export const MAX_BATCH_TEXT_BYTES = 1024 * 1024;
export const MAX_APPEND_NODES = 5000;

export function frontierOf(store: OutlineStore): Frontier {
  const out: Frontier = {};
  for (const [peer, counter] of store.versionVector().toJSON()) {
    out[String(peer)] = counter;
  }
  return out;
}

export function frontiersEqual(a: Frontier, b: Frontier): boolean {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) if (!(key in b) || a[key] !== b[key]) return false;
  return true;
}

export function parseExpectedVersion(raw: unknown): Frontier | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new WriteError("invalid_argument", "expectedVersion must be an object of peer counters");
  }
  const out: Frontier = {};
  for (const [peer, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^[A-Za-z0-9_:-]{1,64}$/.test(peer) || typeof value !== "number" || !Number.isInteger(value) || value < 0) {
      throw new WriteError("invalid_argument", "expectedVersion contains an invalid peer counter");
    }
    out[peer] = value;
  }
  return out;
}

export function checkExpectedVersion(store: OutlineStore, expected: Frontier | undefined): void {
  if (!expected) return;
  const current = frontierOf(store);
  if (!frontiersEqual(current, expected)) {
    throw new WriteError(
      "version_conflict",
      "Outline changed since expectedVersion; read it again and retry",
      { currentVersion: current },
    );
  }
}

export type MovePosition = "before" | "after" | "inside";

export interface AddNodeEdit {
  op: "add_node";
  parentId?: NodeId | null;
  afterId?: NodeId | null;
  text: string;
}

export interface SetNodeTextEdit {
  op: "set_node_text";
  nodeId: NodeId;
  text: string;
}

export interface SetNodeStatusEdit {
  op: "set_node_status";
  nodeId: NodeId;
  status: TodoStatus | null;
}

export interface MoveNodeEdit {
  op: "move_node";
  nodeId: NodeId;
  targetId: NodeId;
  position: MovePosition;
}

export interface NodeRefEdit {
  op: "indent_node" | "outdent_node" | "delete_node";
  nodeId: NodeId;
}

export interface AppendMarkdownEdit {
  op: "append_markdown";
  markdown: string;
  parentId?: NodeId | null;
  afterId?: NodeId | null;
}

export interface RenameOutlineEdit {
  op: "rename_outline" | "set_outline_title";
  title: string;
}

export type OutlineEdit =
  | AddNodeEdit
  | SetNodeTextEdit
  | SetNodeStatusEdit
  | MoveNodeEdit
  | NodeRefEdit
  | AppendMarkdownEdit
  | RenameOutlineEdit;

export interface EditResult {
  changedNodeIds: NodeId[];
  createdNodeIds: NodeId[];
}

function textBytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

function requireLive(store: OutlineStore, id: NodeId): void {
  if (!store.state.isLive(id)) {
    throw new WriteError("node_not_found", `Node not found: ${id}`);
  }
}

function subtreeIds(store: OutlineStore, id: NodeId): NodeId[] {
  const out: NodeId[] = [];
  const stack: NodeId[] = [id];
  const seen = new Set<NodeId>();
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (seen.has(cur) || !store.state.isLive(cur)) continue;
    seen.add(cur);
    out.push(cur);
    const children = store.state.liveChildren(cur);
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]!);
  }
  return out;
}

function isAncestor(store: OutlineStore, ancestor: NodeId, candidate: NodeId): boolean {
  let cur: NodeId | null = candidate;
  const seen = new Set<NodeId>();
  while (cur !== null && !seen.has(cur)) {
    if (cur === ancestor) return true;
    seen.add(cur);
    const node = store.state.liveNode(cur);
    if (!node) break;
    cur = node.parentId;
  }
  return false;
}

function validateText(text: string): void {
  if (typeof text !== "string") throw new WriteError("invalid_argument", "text must be a string");
  if (textBytes(text) > MAX_NODE_TEXT_BYTES) {
    throw new WriteError("invalid_argument", `node text exceeds ${MAX_NODE_TEXT_BYTES} bytes`);
  }
}

function validateEditShape(edit: OutlineEdit): number {
  if (typeof edit !== "object" || edit === null || typeof edit.op !== "string") {
    throw new WriteError("invalid_argument", "each edit must have an op");
  }
  switch (edit.op) {
    case "add_node":
      validateText(edit.text);
      return textBytes(edit.text);
    case "set_node_text":
      validateText(edit.text);
      return textBytes(edit.text);
    case "set_node_status":
      if (edit.status !== null && parseTodoStatus(edit.status) === null) {
        throw new WriteError("invalid_argument", "status must be todo, doing, done or null");
      }
      return 0;
    case "move_node":
      if (edit.position !== "before" && edit.position !== "after" && edit.position !== "inside") {
        throw new WriteError("invalid_argument", "position must be before, after or inside");
      }
      return 0;
    case "indent_node":
    case "outdent_node":
    case "delete_node":
      return 0;
    case "append_markdown":
      validateText(edit.markdown);
      return textBytes(edit.markdown);
    case "rename_outline":
    case "set_outline_title":
      if (typeof edit.title !== "string" || edit.title.length > 1000) {
        throw new WriteError("invalid_argument", "title must be a string of at most 1000 characters");
      }
      return 0;
    default:
      throw new WriteError("invalid_argument", `Unknown edit op: ${String((edit as { op?: unknown }).op)}`);
  }
}

function appendMarkdown(store: OutlineStore, edit: AppendMarkdownEdit): EditResult {
  const parentId = edit.parentId ?? null;
  if (parentId !== null) requireLive(store, parentId);
  if (edit.afterId !== undefined && edit.afterId !== null) {
    const anchor = store.state.liveNode(edit.afterId);
    if (!anchor || anchor.parentId !== parentId) {
      throw new WriteError("invalid_argument", "afterId must be a live child of parentId");
    }
  }
  let nodes;
  try {
    nodes = parseMarkdownOutline(edit.markdown);
  } catch (error) {
    throw new WriteError("invalid_argument", error instanceof Error ? error.message : "Invalid markdown");
  }
  let count = 0;
  const countNodes = (list: typeof nodes): void => {
    for (const node of list) {
      count++;
      if (count > MAX_APPEND_NODES) throw new WriteError("outline_too_large", `append exceeds ${MAX_APPEND_NODES} nodes`);
      countNodes(node.children);
    }
  };
  countNodes(nodes);
  if (nodes.length === 0) return { changedNodeIds: [], createdNodeIds: [] };
  const roots = store.pasteNodes(parentId, edit.afterId ?? null, nodes);
  if (roots.length === 0) throw new WriteError("invalid_argument", "Unable to paste under target");
  const created: NodeId[] = [];
  for (const root of roots) created.push(...subtreeIds(store, root));
  return { changedNodeIds: [...created], createdNodeIds: roots };
}

/** Apply one edit to a store; throws WriteError before changing anything when invalid. */
export function applyEdit(store: OutlineStore, edit: OutlineEdit): EditResult {
  switch (edit.op) {
    case "add_node": {
      validateText(edit.text);
      const parentId = edit.parentId ?? null;
      if (parentId !== null) requireLive(store, parentId);
      if (edit.afterId !== undefined && edit.afterId !== null) {
        const anchor = store.state.liveNode(edit.afterId);
        if (!anchor || anchor.parentId !== parentId) {
          throw new WriteError("invalid_argument", "afterId must be a live child of parentId");
        }
      }
      const id = store.insertNode({ parentId, afterId: edit.afterId ?? null, text: edit.text });
      if (id === null) throw new WriteError("invalid_argument", "Unable to insert node");
      return { changedNodeIds: [id], createdNodeIds: [id] };
    }
    case "set_node_text": {
      validateText(edit.text);
      requireLive(store, edit.nodeId);
      const changed = store.setText(edit.nodeId, edit.text);
      return { changedNodeIds: changed ? [edit.nodeId] : [], createdNodeIds: [] };
    }
    case "set_node_status": {
      requireLive(store, edit.nodeId);
      if (edit.status !== null && parseTodoStatus(edit.status) === null) {
        throw new WriteError("invalid_argument", "status must be todo, doing, done or null");
      }
      const changed = store.setStatus(edit.nodeId, edit.status);
      return { changedNodeIds: changed ? [edit.nodeId] : [], createdNodeIds: [] };
    }
    case "move_node": {
      requireLive(store, edit.nodeId);
      requireLive(store, edit.targetId);
      if (edit.nodeId === edit.targetId) throw new WriteError("invalid_move", "Cannot move a node relative to itself");
      if (isAncestor(store, edit.nodeId, edit.targetId)) {
        throw new WriteError("invalid_move", "Cannot move a node into its own subtree");
      }
      if (edit.position === "inside" && isAncestor(store, edit.nodeId, edit.targetId)) {
        throw new WriteError("invalid_move", "Cannot move a node into its own subtree");
      }
      const ok = store.dropNodes([edit.nodeId], edit.targetId, edit.position);
      if (!ok) throw new WriteError("invalid_move", "Move was rejected");
      return { changedNodeIds: [edit.nodeId, edit.targetId], createdNodeIds: [] };
    }
    case "indent_node": {
      requireLive(store, edit.nodeId);
      if (!store.indent(edit.nodeId)) throw new WriteError("invalid_move", "Node cannot be indented here");
      return { changedNodeIds: [edit.nodeId], createdNodeIds: [] };
    }
    case "outdent_node": {
      requireLive(store, edit.nodeId);
      if (!store.outdent(edit.nodeId)) throw new WriteError("invalid_move", "Node cannot be outdented here");
      return { changedNodeIds: [edit.nodeId], createdNodeIds: [] };
    }
    case "delete_node": {
      requireLive(store, edit.nodeId);
      const doomed = subtreeIds(store, edit.nodeId);
      if (!store.removeSubtree(edit.nodeId)) throw new WriteError("node_not_found", `Node not found: ${edit.nodeId}`);
      return { changedNodeIds: doomed, createdNodeIds: [] };
    }
    case "append_markdown":
      return appendMarkdown(store, edit);
    case "rename_outline":
    case "set_outline_title": {
      if (typeof edit.title !== "string" || edit.title.length > 1000) {
        throw new WriteError("invalid_argument", "title must be a string of at most 1000 characters");
      }
      store.setTitle(edit.title);
      return { changedNodeIds: [], createdNodeIds: [] };
    }
  }
}

export function validateBatch(edits: unknown): OutlineEdit[] {
  if (!Array.isArray(edits)) throw new WriteError("invalid_argument", "edits must be an array");
  if (edits.length === 0) throw new WriteError("invalid_argument", "edits must not be empty");
  if (edits.length > MAX_BATCH_EDITS) {
    throw new WriteError("invalid_argument", `apply_edits accepts at most ${MAX_BATCH_EDITS} edits`);
  }
  let totalBytes = 0;
  for (const raw of edits) {
    const edit = raw as OutlineEdit;
    totalBytes += validateEditShape(edit);
    if (totalBytes > MAX_BATCH_TEXT_BYTES) {
      throw new WriteError("invalid_argument", `batch text exceeds ${MAX_BATCH_TEXT_BYTES} bytes`);
    }
  }
  return edits as OutlineEdit[];
}

function argString(args: Record<string, unknown>, field: string, max = MAX_NODE_TEXT_BYTES): string {
  const value = args[field];
  if (typeof value !== "string") throw new WriteError("invalid_argument", `${field} must be a string`);
  if (textBytes(value) > max) throw new WriteError("invalid_argument", `${field} exceeds ${max} bytes`);
  return value;
}

function argNodeId(args: Record<string, unknown>, field: string): string {
  const value = args[field];
  if (typeof value !== "string" || value.length === 0 || value.length > 128) {
    throw new WriteError("invalid_argument", `${field} must be a node id`);
  }
  return value;
}

function argOptionalNodeId(args: Record<string, unknown>, field: string): NodeId | null {
  const value = args[field];
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.length === 0 || value.length > 128) {
    throw new WriteError("invalid_argument", `${field} must be a node id or null`);
  }
  return value;
}

/** Convert a single-tool call's arguments into the shared edit shape. */
export function editForTool(tool: string, args: Record<string, unknown>): OutlineEdit {
  switch (tool) {
    case "add_node":
      return {
        op: "add_node",
        parentId: argOptionalNodeId(args, "parentId"),
        afterId: argOptionalNodeId(args, "afterId"),
        text: argString(args, "text"),
      };
    case "set_node_text":
      return { op: "set_node_text", nodeId: argNodeId(args, "nodeId"), text: argString(args, "text") };
    case "set_node_status": {
      const status = args.status;
      if (status !== null && status !== "todo" && status !== "doing" && status !== "done") {
        throw new WriteError("invalid_argument", "status must be todo, doing, done or null");
      }
      return { op: "set_node_status", nodeId: argNodeId(args, "nodeId"), status };
    }
    case "move_node": {
      const position = args.position;
      if (position !== "before" && position !== "after" && position !== "inside") {
        throw new WriteError("invalid_argument", "position must be before, after or inside");
      }
      return {
        op: "move_node",
        nodeId: argNodeId(args, "nodeId"),
        targetId: argNodeId(args, "targetId"),
        position,
      };
    }
    case "indent_node":
    case "outdent_node":
    case "delete_node":
      return { op: tool, nodeId: argNodeId(args, "nodeId") };
    case "append_markdown":
      return {
        op: "append_markdown",
        markdown: argString(args, "markdown", 5 * 1024 * 1024),
        parentId: argOptionalNodeId(args, "parentId"),
        afterId: argOptionalNodeId(args, "afterId"),
      };
    case "paste_outline":
      return {
        op: "append_markdown",
        markdown: argString(args, typeof args.text === "string" ? "text" : "markdown", 5 * 1024 * 1024),
        parentId: argOptionalNodeId(args, "parentId"),
        afterId: argOptionalNodeId(args, "afterId"),
      };
    case "rename_outline":
    case "set_outline_title":
      return { op: "rename_outline", title: argString(args, "title", 1000) };
    default:
      throw new WriteError("invalid_argument", `Unknown write tool: ${tool}`);
  }
}

/** Apply a batch in one undo grouping; returns combined change ids. */
export function applyEdits(store: OutlineStore, edits: readonly OutlineEdit[]): EditResult {
  return store.transaction(() => {
    const changed = new Set<NodeId>();
    const created: NodeId[] = [];
    for (const edit of edits) {
      const result = applyEdit(store, edit);
      for (const id of result.changedNodeIds) changed.add(id);
      created.push(...result.createdNodeIds);
    }
    return { changedNodeIds: [...changed], createdNodeIds: created };
  });
}

/** Dry-run a batch on an in-memory clone; the real store is untouched. */
export function previewEdits(store: OutlineStore, edits: readonly OutlineEdit[]): Record<string, unknown> {
  const clone = OutlineStore.load(store.save());
  try {
    const result = applyEdits(clone, edits);
    return {
      dryRun: true,
      changedNodeIds: result.changedNodeIds,
      createdNodeIds: result.createdNodeIds,
      title: clone.title(),
      nodeCount: clone.state.liveCount,
    };
  } finally {
    clone.close();
  }
}

/** Node ids whose structure, text or status differs between two stores. */
export function changedBetween(before: OutlineStore, after: OutlineStore): NodeId[] {
  const ids = new Set<NodeId>();
  for (const id of before.state.nodes.keys()) ids.add(id);
  for (const id of after.state.nodes.keys()) ids.add(id);
  const changed: NodeId[] = [];
  for (const id of ids) {
    const a = before.state.nodes.get(id);
    const b = after.state.nodes.get(id);
    if (!a || !b || a.parentId !== b.parentId || a.rank !== b.rank || a.deleted !== b.deleted) {
      changed.push(id);
      continue;
    }
    if (before.state.status.get(id) !== after.state.status.get(id)) {
      changed.push(id);
      continue;
    }
    if (!a.deleted && before.getText(id) !== after.getText(id)) changed.push(id);
  }
  return changed;
}
