import { LoroDoc, LoroText, UndoManager } from "loro-crdt";
import type { LoroEventBatch, LoroMap, VersionVector } from "loro-crdt";
import { parsePlainText, parseSubtree, serializeSubtree, buildClipboardNodes, toMarkdown, toPlainText } from "../model/clipboard";
import type { ClipboardNode } from "../model/clipboard";
import { clampOffset, diffText } from "../model/diff";
import { flattenRows, previousExpandedRow } from "../model/flatten";
import { newId } from "../model/id";
import { MAX_RANK_LENGTH, rankBetween, ranksBetween } from "../model/ranks";
import { OutlineState } from "../model/state";
import type { NodeId, NodeState, Row } from "../model/types";

export interface InsertNodeOptions {
  parentId: NodeId | null;
  afterId?: NodeId | null;
  text?: string;
  collapsed?: boolean;
}

export interface CaretResult {
  targetId: NodeId;
  offset: number;
}

interface Placement {
  id: NodeId;
  node: NodeState;
  parentId: NodeId | null;
  /** Live siblings under parentId, excluding id, sorted. */
  siblings: NodeId[];
  index: number;
}

export class OutlineStore {
  readonly doc: LoroDoc;
  readonly state = new OutlineState();
  readonly #nodes: LoroMap;
  readonly #texts: LoroMap;
  readonly #meta: LoroMap;
  readonly #undo: UndoManager;
  readonly #listeners = new Set<() => void>();
  readonly #unsubscribe: () => void;
  #rowsCache: Row[] | null = null;
  zoomRootId: NodeId | null = null;

  private constructor(doc: LoroDoc) {
    this.doc = doc;
    this.#nodes = doc.getMap("nodes");
    this.#texts = doc.getMap("text");
    this.#meta = doc.getMap("meta");
    const initial = this.#nodes.getShallowValue();
    for (const id in initial) this.state.applyNode(id, initial[id]);
    this.#undo = new UndoManager(doc, { mergeInterval: 0, maxUndoSteps: 500 });
    this.#unsubscribe = doc.subscribe((batch) => this.#onEvents(batch));
  }

  static create(title = ""): OutlineStore {
    const store = new OutlineStore(new LoroDoc());
    store.#meta.set("title", title);
    store.doc.commit();
    return store;
  }

  static load(snapshot: Uint8Array): OutlineStore {
    return new OutlineStore(LoroDoc.fromSnapshot(snapshot));
  }

  close(): void {
    this.#unsubscribe();
    this.#listeners.clear();
  }

  // ---- read side -----------------------------------------------------------

  title(): string {
    const t = this.#meta.get("title");
    return typeof t === "string" ? t : "";
  }

  subscribe(fn: () => void): () => void {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  rows(): Row[] {
    if (this.#rowsCache === null) {
      this.#rowsCache = flattenRows(this.state, { zoomRoot: this.zoomRootId });
    }
    return this.#rowsCache;
  }

  setZoom(id: NodeId | null): void {
    if (id !== null && !this.state.isLive(id)) return;
    this.zoomRootId = id;
    this.#notify();
  }

  getText(id: NodeId): string {
    const handle = this.#textHandle(id);
    return handle ? handle.toString() : "";
  }

  save(): Uint8Array {
    this.doc.commit();
    return this.doc.export({ mode: "snapshot" });
  }

  versionVector(): VersionVector {
    return this.doc.oplogVersion();
  }

  exportUpdate(from?: VersionVector): Uint8Array {
    this.doc.commit();
    return from === undefined
      ? this.doc.export({ mode: "update" })
      : this.doc.export({ mode: "update", from });
  }

  importUpdate(bytes: Uint8Array): void {
    this.doc.import(bytes);
  }

  // ---- clipboard / export helpers -----------------------------------------

  subtreeJson(ids: readonly NodeId[]): string {
    return serializeSubtree(this.state, ids, (id) => this.getText(id));
  }

  markdown(ids: readonly NodeId[]): string {
    return toMarkdown(buildClipboardNodes(this.state, ids, (id) => this.getText(id)));
  }

  plainText(ids: readonly NodeId[]): string {
    return toPlainText(buildClipboardNodes(this.state, ids, (id) => this.getText(id)));
  }

  topLevelIds(): NodeId[] {
    return [...this.state.liveChildren(null)];
  }

  pasteSubtreeJson(targetParentId: NodeId | null, afterId: NodeId | null, json: string): NodeId[] | null {
    const nodes = parseSubtree(json);
    return nodes === null ? null : this.pasteNodes(targetParentId, afterId, nodes);
  }

  pastePlainText(targetParentId: NodeId | null, afterId: NodeId | null, text: string): NodeId[] {
    return this.pasteNodes(targetParentId, afterId, parsePlainText(text));
  }

  // ---- mutations -----------------------------------------------------------

  setTitle(title: string): void {
    if (this.#meta.get("title") === title) return;
    this.#meta.set("title", title);
    this.#commit();
  }

  insertNode(opts: InsertNodeOptions): NodeId | null {
    const { parentId, afterId = null, text = "", collapsed = false } = opts;
    if (parentId !== null && !this.state.isLive(parentId)) return null;
    const siblings = this.#siblings(parentId);
    let index = siblings.length;
    if (afterId !== null) {
      const anchor = this.state.liveNode(afterId);
      if (!anchor || anchor.parentId !== parentId) return null;
      index = siblings.indexOf(afterId) + 1;
    }
    const id = newId();
    this.#writePlacement({
      id,
      node: { parentId, rank: "", collapsed, deleted: false },
      parentId,
      siblings,
      index,
    });
    if (text !== "") this.#writeText(id, text);
    this.#commit();
    return id;
  }

  /** Replace the UTF-16 range [index, index+deleteCount) of a node's text. */
  editText(id: NodeId, index: number, deleteCount: number, insert: string): boolean {
    const node = this.state.liveNode(id);
    if (!node) return false;
    const text = this.#ensureText(id);
    const current = text.toString();
    const pos = clampOffset(current, index);
    const end = clampOffset(current, pos + Math.max(0, deleteCount));
    const del = Math.max(0, end - pos);
    if (del === 0 && insert === "") return false;
    text.splice(pos, del, insert);
    this.#commit();
    return true;
  }

  /** Set the full text of a node, derived as a minimal splice. */
  setText(id: NodeId, newText: string): boolean {
    if (!this.state.liveNode(id)) return false;
    const edit = diffText(this.getText(id), newText);
    if (edit === null) return false;
    this.#ensureText(id).splice(edit.index, edit.deleteCount, edit.insert);
    this.#commit();
    return true;
  }

  /** Split text at a UTF-16 caret offset; remainder becomes the next sibling. */
  splitNode(id: NodeId, offsetUtf16: number): NodeId | null {
    const node = this.state.liveNode(id);
    if (!node) return null;
    const text = this.getText(id);
    const offset = clampOffset(text, offsetUtf16);
    const parentId = this.liveParentOf(node);
    const siblings = this.#siblings(parentId);
    const idx = siblings.indexOf(id);
    if (idx < 0) return null;
    const remainder = text.slice(offset);
    if (remainder !== "") this.#ensureText(id).splice(offset, remainder.length, "");
    const newIdValue = newId();
    this.#writePlacement({
      id: newIdValue,
      node: { parentId, rank: "", collapsed: false, deleted: false },
      parentId,
      siblings,
      index: idx + 1,
    });
    if (remainder !== "") this.#writeText(newIdValue, remainder);
    this.#commit();
    return newIdValue;
  }

  toggleCollapse(id: NodeId, collapsed?: boolean): boolean {
    const node = this.state.liveNode(id);
    if (!node) return false;
    const next = collapsed ?? !node.collapsed;
    if (next === node.collapsed) return false;
    this.#setNode(id, { ...node, collapsed: next });
    this.#commit();
    return true;
  }

  indent(id: NodeId): boolean {
    const node = this.state.liveNode(id);
    if (!node) return false;
    const parentId = this.liveParentOf(node);
    const siblings = this.#siblings(parentId);
    const idx = siblings.indexOf(id);
    if (idx <= 0) return false;
    const newParentId = siblings[idx - 1];
    const newSiblings = [...this.state.liveChildren(newParentId)];
    this.#writePlacement({ id, node, parentId: newParentId, siblings: newSiblings, index: newSiblings.length });
    const prevParent = this.state.nodes.get(newParentId)!;
    if (prevParent.collapsed) this.#setNode(newParentId, { ...prevParent, collapsed: false });
    this.#commit();
    return true;
  }

  outdent(id: NodeId): boolean {
    const node = this.state.liveNode(id);
    if (!node) return false;
    const parent = node.parentId === null ? undefined : this.state.liveNode(node.parentId);
    if (!parent) return false;
    const grandParentId = this.liveParentOf(parent);
    const parentSiblings = this.#siblings(grandParentId);
    const pIdx = parentSiblings.indexOf(node.parentId!);
    const index = pIdx < 0 ? parentSiblings.length : pIdx + 1;
    this.#writePlacement({ id, node, parentId: grandParentId, siblings: parentSiblings, index });
    this.#commit();
    return true;
  }

  moveUp(id: NodeId): boolean {
    const node = this.state.liveNode(id);
    if (!node) return false;
    const parentId = this.liveParentOf(node);
    const idx = this.#siblings(parentId).indexOf(id);
    if (idx <= 0) return false;
    const siblings = this.#siblings(parentId, id);
    this.#writePlacement({ id, node, parentId, siblings, index: idx - 1 });
    this.#commit();
    return true;
  }

  moveDown(id: NodeId): boolean {
    const node = this.state.liveNode(id);
    if (!node) return false;
    const parentId = this.liveParentOf(node);
    const siblings = this.#siblings(parentId);
    const idx = siblings.indexOf(id);
    if (idx < 0 || idx >= siblings.length - 1) return false;
    this.#writePlacement({ id, node, parentId, siblings: siblings.filter((s) => s !== id), index: idx + 1 });
    this.#commit();
    return true;
  }

  /** Move id under targetParentId, directly after afterId (or at the end). */
  moveNode(id: NodeId, targetParentId: NodeId | null, afterId: NodeId | null = null): boolean {
    const node = this.state.liveNode(id);
    if (!node) return false;
    if (targetParentId !== null && !this.state.isLive(targetParentId)) return false;
    if (targetParentId !== null && this.#isAncestorOf(id, targetParentId)) return false;
    const siblings = this.#siblings(targetParentId, id);
    let index = siblings.length;
    if (afterId !== null) {
      if (afterId === id) return false;
      const anchor = this.state.liveNode(afterId);
      if (!anchor || anchor.parentId !== targetParentId) return false;
      index = siblings.indexOf(afterId) + 1;
    }
    this.#writePlacement({ id, node, parentId: targetParentId, siblings, index });
    this.#commit();
    return true;
  }

  clearText(id: NodeId): boolean {
    if (!this.state.liveNode(id)) return false;
    const text = this.#textHandle(id);
    if (!text || text.length === 0) return false;
    text.splice(0, text.length, "");
    this.#commit();
    return true;
  }

  /** Tombstone the node and promote its children into its place. */
  removeNode(id: NodeId): boolean {
    const node = this.state.liveNode(id);
    if (!node) return false;
    const parentId = this.liveParentOf(node);
    const siblings = this.#siblings(parentId);
    const idx = siblings.indexOf(id);
    const nextRank =
      idx >= 0 && idx < siblings.length - 1 ? this.state.nodes.get(siblings[idx + 1])!.rank : null;
    const kids = [...this.state.liveChildren(id)];
    if (kids.length > 0) {
      const ranks = ranksBetween(node.rank, nextRank, kids.length);
      kids.forEach((kid, i) => {
        this.#setNode(kid, { ...this.state.nodes.get(kid)!, parentId, rank: ranks[i] });
      });
    }
    this.#setNode(id, { ...node, deleted: true });
    this.#commit();
    return true;
  }

  /** Append this node's text to the previous expanded row, promote children, remove node. */
  mergeIntoPrevious(id: NodeId): CaretResult | null {
    const node = this.state.liveNode(id);
    if (!node) return null;
    const prevId = previousExpandedRow(this.state, id);
    if (prevId === null || !this.state.isLive(prevId)) return null;
    const prevText = this.getText(prevId);
    const text = this.getText(id);
    const parentId = this.liveParentOf(node);
    const nextSibling = this.#nextSiblingRank(id, parentId);
    const kids = [...this.state.liveChildren(id)];
    if (kids.length > 0) {
      const ranks = ranksBetween(node.rank, nextSibling, kids.length);
      kids.forEach((kid, i) => {
        this.#setNode(kid, { ...this.state.nodes.get(kid)!, parentId, rank: ranks[i] });
      });
    }
    if (text !== "") this.#ensureText(prevId).splice(prevText.length, 0, text);
    this.#setNode(id, { ...node, deleted: true });
    this.#commit();
    return { targetId: prevId, offset: prevText.length + text.length };
  }

  /** Delete key: clears text of a non-empty parent first, otherwise removes the node. */
  deleteForward(id: NodeId): boolean {
    const node = this.state.liveNode(id);
    if (!node) return false;
    const hasChildren = this.state.liveChildren(id).length > 0;
    if (hasChildren && this.getText(id) !== "") return this.clearText(id);
    return this.removeNode(id);
  }

  /** Backspace at caret 0: merge into previous row, or clear text on the first row. */
  backspaceAtStart(id: NodeId): CaretResult | null {
    const node = this.state.liveNode(id);
    if (!node) return null;
    const prev = previousExpandedRow(this.state, id);
    if (prev !== null) return this.mergeIntoPrevious(id);
    if (this.getText(id) !== "") {
      this.clearText(id);
      return { targetId: id, offset: 0 };
    }
    return null;
  }

  /** Insert clipboard/pasted subtrees under parentId, after afterId (or at the end). */
  pasteNodes(parentId: NodeId | null, afterId: NodeId | null, roots: readonly ClipboardNode[]): NodeId[] {
    if (roots.length === 0) return [];
    if (parentId !== null && !this.state.isLive(parentId)) return [];
    const siblings = this.#siblings(parentId);
    let index = siblings.length;
    if (afterId !== null) {
      const anchor = this.state.liveNode(afterId);
      if (!anchor || anchor.parentId !== parentId) return [];
      index = siblings.indexOf(afterId) + 1;
    }
    const prevRank = index > 0 ? this.state.nodes.get(siblings[index - 1])!.rank : null;
    const nextRank = index < siblings.length ? this.state.nodes.get(siblings[index])!.rank : null;
    let rootRanks = ranksBetween(prevRank, nextRank, roots.length);
    if (rootRanks.some((r) => r.length > MAX_RANK_LENGTH)) {
      const keys = ranksBetween(null, null, siblings.length + roots.length);
      siblings.forEach((sid, i) => {
        const rank = keys[i < index ? i : i + roots.length];
        this.#setNode(sid, { ...this.state.nodes.get(sid)!, rank });
      });
      rootRanks = keys.slice(index, index + roots.length);
    }
    const rootIds = this.#insertTrees(parentId, roots, rootRanks);
    this.#commit();
    return rootIds;
  }

  undo(): boolean {
    const ok = this.#undo.undo();
    if (ok) this.doc.commit();
    return ok;
  }

  redo(): boolean {
    const ok = this.#undo.redo();
    if (ok) this.doc.commit();
    return ok;
  }

  canUndo(): boolean {
    return this.#undo.canUndo();
  }

  canRedo(): boolean {
    return this.#undo.canRedo();
  }

  // ---- internals -----------------------------------------------------------

  #commit(): void {
    this.doc.commit();
  }

  #notify(): void {
    this.#rowsCache = null;
    for (const fn of [...this.#listeners]) fn();
  }

  #onEvents(batch: LoroEventBatch): void {
    let changed = false;
    for (const e of batch.events) {
      if (e.diff.type === "map" && e.target === this.#nodes.id) {
        for (const id in e.diff.updated) {
          this.state.applyNode(id, e.diff.updated[id]);
          changed = true;
        }
      } else {
        changed = true;
      }
    }
    if (changed) this.#notify();
  }

  #setNode(id: NodeId, node: NodeState): void {
    this.#nodes.set(id, {
      parentId: node.parentId,
      rank: node.rank,
      collapsed: node.collapsed,
      deleted: node.deleted,
    });
  }

  #textHandle(id: NodeId): LoroText | undefined {
    const v = this.#texts.get(id);
    return v instanceof LoroText ? v : undefined;
  }

  #ensureText(id: NodeId): LoroText {
    const existing = this.#textHandle(id);
    return existing ?? this.#texts.ensureMergeableText(id);
  }

  #writeText(id: NodeId, text: string): void {
    this.#ensureText(id).insert(0, text);
  }

  /** Parent id if live, else null (orphans render at top level, move as top-level). */
  liveParentOf(node: { parentId: NodeId | null }): NodeId | null {
    return node.parentId !== null && this.state.isLive(node.parentId) ? node.parentId : null;
  }

  #siblings(parentId: NodeId | null, excludeId?: NodeId): NodeId[] {
    const kids = this.state.liveChildren(parentId);
    if (excludeId === undefined) return [...kids];
    const out: NodeId[] = [];
    for (const kid of kids) if (kid !== excludeId) out.push(kid);
    return out;
  }

  #nextSiblingRank(id: NodeId, parentId: NodeId | null): string | null {
    const siblings = this.#siblings(parentId);
    const idx = siblings.indexOf(id);
    return idx >= 0 && idx < siblings.length - 1
      ? this.state.nodes.get(siblings[idx + 1])!.rank
      : null;
  }

  #isAncestorOf(ancestorId: NodeId, nodeId: NodeId | null): boolean {
    const seen = new Set<NodeId>();
    let cur = nodeId;
    while (cur !== null && !seen.has(cur)) {
      if (cur === ancestorId) return true;
      seen.add(cur);
      const n = this.state.nodes.get(cur);
      cur = n && n.parentId !== null && this.state.isLive(n.parentId) ? n.parentId : null;
    }
    return false;
  }

  /** Write the node's parentId/rank among siblings (excluding id), rebalancing long or duplicate keys. */
  #writePlacement(p: Placement): void {
    const prev = p.index > 0 ? this.state.nodes.get(p.siblings[p.index - 1])!.rank : null;
    const next = p.index < p.siblings.length ? this.state.nodes.get(p.siblings[p.index])!.rank : null;
    let rank = rankBetween(prev, next);
    const needsRebalance =
      rank.length > MAX_RANK_LENGTH || (prev !== null && next !== null && prev >= next);
    if (needsRebalance) {
      const keys = ranksBetween(null, null, p.siblings.length + 1);
      p.siblings.forEach((sid, i) => {
        const sn = this.state.nodes.get(sid)!;
        this.#setNode(sid, { ...sn, rank: keys[i < p.index ? i : i + 1] });
      });
      rank = keys[p.index];
    }
    this.#setNode(p.id, { ...p.node, parentId: p.parentId, rank });
  }

  #insertTrees(
    parentId: NodeId | null,
    nodes: readonly ClipboardNode[],
    ranks: readonly string[],
  ): NodeId[] {
    const ids: NodeId[] = [];
    for (let i = 0; i < nodes.length; i++) {
      const clip = nodes[i];
      const id = newId();
      this.#setNode(id, {
        parentId,
        rank: ranks[i],
        collapsed: clip.collapsed === true,
        deleted: false,
      });
      if (clip.text !== "") this.#writeText(id, clip.text);
      if (clip.children.length > 0) {
        this.#insertTrees(id, clip.children, ranksBetween(null, null, clip.children.length));
      }
      ids.push(id);
    }
    return ids;
  }
}
