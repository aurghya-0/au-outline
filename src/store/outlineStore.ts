import { LoroDoc, LoroText, UndoManager } from "loro-crdt";
import type { LoroEventBatch, LoroMap, VersionVector } from "loro-crdt";
import { parsePlainText, parseSubtree, serializeSubtree, buildClipboardNodes, toMarkdown, toPlainText } from "../model/clipboard";
import type { ClipboardNode } from "../model/clipboard";
import { clampOffset, diffText } from "../model/diff";
import { flattenRows, previousExpandedRow } from "../model/flatten";
import type { FlattenFlags } from "../model/flatten";
import { newId } from "../model/id";
import { compareSiblings, MAX_RANK_LENGTH, rankBetween, ranksBetween } from "../model/ranks";
import { toggleCheckboxText } from "../model/checkbox";
import { OutlineState } from "../model/state";
import {
  nextHorizonStatus,
  nextProgressStatus,
  parseHorizonStatus,
  parseProgressStatus,
} from "../model/status";
import type { HorizonStatus, ProgressStatus } from "../model/status";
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

interface CapturedMove {
  block: Row[];
  count: number;
  depth: number;
}

function insertBlock(rows: Row[], at: number, block: Row[]): void {
  if (block.length <= 1000) {
    rows.splice(at, 0, ...block);
    return;
  }
  const tail = rows.splice(at);
  for (const r of block) rows.push(r);
  for (const r of tail) rows.push(r);
}

export class OutlineStore {
  readonly doc: LoroDoc;
  readonly state = new OutlineState();
  readonly #nodes: LoroMap;
  readonly #texts: LoroMap;
  readonly #progress: LoroMap;
  readonly #horizon: LoroMap;
  readonly #meta: LoroMap;
  readonly #undo: UndoManager;
  readonly #listeners = new Set<() => void>();
  readonly #structureListeners = new Set<() => void>();
  readonly #textListeners = new Set<(ids: readonly NodeId[]) => void>();
  readonly #nodeListeners = new Map<NodeId, Set<() => void>>();
  readonly #nodeVersions = new Map<NodeId, number>();
  readonly #unsubscribe: () => void;
  #rows: Row[] | null = null;
  #allRows: Row[] | null = null;
  #allRowsVersion = -1;
  #anomaly = false;
  #revision = 0;
  #structureVersion = 0;
  #patchMode = false;
  zoomRootId: NodeId | null = null;
  /** Node page mode: rows are the children of zoomRootId (root shown as page title). */
  zoomChildrenOnly = false;

  private constructor(doc: LoroDoc) {
    this.doc = doc;
    this.#nodes = doc.getMap("nodes");
    this.#texts = doc.getMap("text");
    this.#progress = doc.getMap("progress");
    this.#horizon = doc.getMap("horizon");
    this.#meta = doc.getMap("meta");
    const initial = this.#nodes.getShallowValue();
    for (const id in initial) this.state.applyNode(id, initial[id]);
    const initialProgress = this.#progress.getShallowValue();
    for (const id in initialProgress) this.state.applyProgress(id, initialProgress[id]);
    const initialHorizon = this.#horizon.getShallowValue();
    for (const id in initialHorizon) this.state.applyHorizon(id, initialHorizon[id]);
    this.#undo = new UndoManager(doc, { mergeInterval: 0, maxUndoSteps: 500 });
    this.#unsubscribe = doc.subscribe((batch) => this.#onEvents(batch));
  }

  static create(title = ""): OutlineStore {
    const store = new OutlineStore(new LoroDoc());
    store.#meta.set("title", title);
    store.doc.commit();
    return store;
  }

  /** No local ops at all (used when opening an outline that only exists remotely). */
  static empty(): OutlineStore {
    return new OutlineStore(new LoroDoc());
  }

  static load(snapshot: Uint8Array): OutlineStore {
    return new OutlineStore(LoroDoc.fromSnapshot(snapshot));
  }

  close(): void {
    this.#unsubscribe();
    this.#listeners.clear();
    this.#structureListeners.clear();
    this.#textListeners.clear();
    this.#nodeListeners.clear();
  }

  // ---- read side -----------------------------------------------------------

  title(): string {
    const t = this.#meta.get("title");
    return typeof t === "string" ? t : "";
  }

  progressOf(id: NodeId): ProgressStatus | null {
    return this.state.isLive(id) ? (this.state.progress.get(id) ?? null) : null;
  }

  setProgress(id: NodeId, status: ProgressStatus | null): boolean {
    if (!this.state.isLive(id)) return false;
    if (status !== null && parseProgressStatus(status) === null) return false;
    const current = this.state.progress.get(id) ?? null;
    if (current === status) return false;
    if (status === null) this.#progress.delete(id);
    else this.#progress.set(id, status);
    this.#commit();
    return true;
  }

  /** unset → TODO → DOING → DONE → unset */
  cycleProgress(id: NodeId): ProgressStatus | null {
    const current = this.progressOf(id);
    const next = nextProgressStatus(current);
    return this.setProgress(id, next) ? next : current;
  }

  progressCycleMany(ids: readonly NodeId[]): boolean {
    const roots = this.selectedRoots(ids);
    if (roots.length === 0) return false;
    return this.#grouped(() => {
      let changed = false;
      for (const id of roots) {
        if (this.setProgress(id, nextProgressStatus(this.progressOf(id)))) changed = true;
      }
      return changed;
    });
  }

  horizonOf(id: NodeId): HorizonStatus | null {
    return this.state.isLive(id) ? (this.state.horizon.get(id) ?? null) : null;
  }

  setHorizon(id: NodeId, status: HorizonStatus | null): boolean {
    if (!this.state.isLive(id)) return false;
    if (status !== null && parseHorizonStatus(status) === null) return false;
    const current = this.state.horizon.get(id) ?? null;
    if (current === status) return false;
    if (status === null) this.#horizon.delete(id);
    else this.#horizon.set(id, status);
    this.#commit();
    return true;
  }

  /** unset → NOW → LATER → unset */
  cycleHorizon(id: NodeId): HorizonStatus | null {
    const current = this.horizonOf(id);
    const next = nextHorizonStatus(current);
    return this.setHorizon(id, next) ? next : current;
  }

  horizonCycleMany(ids: readonly NodeId[]): boolean {
    const roots = this.selectedRoots(ids);
    if (roots.length === 0) return false;
    return this.#grouped(() => {
      let changed = false;
      for (const id of roots) {
        if (this.setHorizon(id, nextHorizonStatus(this.horizonOf(id)))) changed = true;
      }
      return changed;
    });
  }

  /** Toggle a row's leading Markdown checkbox, adding an unchecked one if absent. */
  toggleCheckbox(id: NodeId): boolean {
    if (!this.state.isLive(id)) return false;
    return this.setText(id, toggleCheckboxText(this.getText(id)).text);
  }

  /** Toggle checkboxes on every selected root as one undo step. */
  toggleCheckboxMany(ids: readonly NodeId[]): boolean {
    const roots = this.selectedRoots(ids);
    if (roots.length === 0) return false;
    return this.#grouped(() => {
      let changed = false;
      for (const id of roots) if (this.toggleCheckbox(id)) changed = true;
      return changed;
    });
  }

  /** Any change: text, metadata, structure, zoom. */
  subscribe(fn: () => void): () => void {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  revision(): number {
    return this.#revision;
  }

  /** Row list changes only (not text edits). */
  subscribeStructure(fn: () => void): () => void {
    this.#structureListeners.add(fn);
    return () => this.#structureListeners.delete(fn);
  }

  structureVersion(): number {
    return this.#structureVersion;
  }

  /** Changes to one node's text or record. */
  subscribeNode(id: NodeId, fn: () => void): () => void {
    let set = this.#nodeListeners.get(id);
    if (!set) {
      set = new Set();
      this.#nodeListeners.set(id, set);
    }
    set.add(fn);
    return () => {
      const current = this.#nodeListeners.get(id);
      if (!current) return;
      current.delete(fn);
      if (current.size === 0) this.#nodeListeners.delete(id);
    };
  }

  nodeVersion(id: NodeId): number {
    return this.#nodeVersions.get(id) ?? 0;
  }

  /** Text of one or more nodes changed (local edit, undo, or remote import). */
  subscribeTextChanges(fn: (ids: readonly NodeId[]) => void): () => void {
    this.#textListeners.add(fn);
    return () => this.#textListeners.delete(fn);
  }

  rows(): Row[] {
    if (this.#rows === null) {
      const flags: FlattenFlags = {};
      this.#rows = flattenRows(this.state, {
        zoomRoot: this.zoomRootId,
        omitZoomRoot: this.zoomChildrenOnly,
        flags,
      });
      this.#anomaly = flags.anomaly === true;
    }
    return this.#rows;
  }

  /** Full outline in expanded document order, independent of collapse and node-page zoom. */
  allRows(): Row[] {
    if (this.#allRows === null || this.#allRowsVersion !== this.#structureVersion) {
      this.#allRows = flattenRows(this.state, { ignoreCollapsed: true });
      this.#allRowsVersion = this.#structureVersion;
    }
    return this.#allRows;
  }

  setZoom(id: NodeId | null, childrenOnly = false): void {
    if (id !== null && !this.state.isLive(id)) return;
    const nextChildrenOnly = id !== null && childrenOnly;
    if (this.zoomRootId === id && this.zoomChildrenOnly === nextChildrenOnly) return;
    this.zoomRootId = id;
    this.zoomChildrenOnly = nextChildrenOnly;
    this.#rows = null;
    this.#anomaly = false;
    this.#bumpStructure();
    this.#bumpRevision();
  }

  /** Expand collapsed ancestors (and leave zoom if needed) so id is visible. */
  revealNode(id: NodeId): boolean {
    if (!this.state.isLive(id)) return false;
    let nodeChanges = false;
    const zoomChanged =
      this.zoomRootId !== null &&
      (this.zoomRootId === id
        ? this.zoomChildrenOnly
        : !this.#isAncestorOf(this.zoomRootId, id));
    if (zoomChanged) {
      this.zoomRootId = null;
      this.zoomChildrenOnly = false;
    }
    const seen = new Set<NodeId>();
    let cur = this.liveParentOf(this.state.nodes.get(id)!);
    while (cur !== null && !seen.has(cur)) {
      seen.add(cur);
      const node = this.state.liveNode(cur);
      if (!node) break;
      if (node.collapsed) {
        this.#setNode(cur, { ...node, collapsed: false });
        nodeChanges = true;
      }
      cur = this.liveParentOf(node);
    }
    if (nodeChanges) this.#commit();
    if ((zoomChanged || nodeChanges) && !nodeChanges) {
      this.#invalidateRows();
      this.#bumpStructure();
      this.#bumpRevision();
    }
    return true;
  }

  getText(id: NodeId): string {
    const handle = this.#textHandle(id);
    return handle ? handle.toString() : "";
  }

  /**
   * Bulk live text handles in one Loro traversal. Search warming uses this because
   * 100k individual `getText` lookups right after a map commit are ~20x slower
   * than reading handles from `text.entries()`.
   */
  textHandles(): Map<NodeId, LoroText> {
    const out = new Map<NodeId, LoroText>();
    for (const [id, value] of this.#texts.entries()) {
      if (value instanceof LoroText && this.state.isLive(id)) out.set(id, value);
    }
    return out;
  }

  save(): Uint8Array {
    this.doc.commit();
    return this.doc.export({ mode: "snapshot" });
  }

  versionVector(): VersionVector {
    return this.doc.oplogVersion();
  }

  /** True when commits exist beyond `from` (an "empty" Loro update blob is still ~22 bytes). */
  hasChangesSince(from: VersionVector): boolean {
    this.doc.commit();
    const current = this.doc.oplogVersion().toJSON();
    const previous = from.toJSON();
    if (current.size !== previous.size) return true;
    for (const [peer, counter] of current) {
      if (previous.get(peer) !== counter) return true;
    }
    return false;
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

  /** Import several remote updates as one Loro batch (one mirror/UI notification). */
  importUpdates(updates: readonly Uint8Array[]): void {
    if (updates.length === 0) return;
    this.doc.importBatch(updates as Uint8Array[]);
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
    this.#commitPatched(() => this.#rowsInsertRoots([id], parentId));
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
    this.#commitPatched(() => this.#rowsInsertRoots([newIdValue], parentId));
    return newIdValue;
  }

  toggleCollapse(id: NodeId, collapsed?: boolean): boolean {
    const node = this.state.liveNode(id);
    if (!node) return false;
    const next = collapsed ?? !node.collapsed;
    if (next === node.collapsed) return false;
    this.#setNode(id, { ...node, collapsed: next });
    this.#commitPatched(() => this.#patchCollapse(id));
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
    const prevParent = this.state.nodes.get(newParentId)!;
    const wasCollapsed = prevParent.collapsed;
    const captured = wasCollapsed ? null : this.#captureMove(id);
    const newSiblings = [...this.state.liveChildren(newParentId)];
    this.#writePlacement({ id, node, parentId: newParentId, siblings: newSiblings, index: newSiblings.length });
    if (wasCollapsed) this.#setNode(newParentId, { ...prevParent, collapsed: false });
    this.#commitPatched(() =>
      wasCollapsed ? this.#invalidateRows() : this.#patchMove(id, captured, parentId),
    );
    return true;
  }

  outdent(id: NodeId): boolean {
    const node = this.state.liveNode(id);
    if (!node) return false;
    const parent = node.parentId === null ? undefined : this.state.liveNode(node.parentId);
    if (!parent) return false;
    const oldParentId = this.liveParentOf(node);
    const grandParentId = this.liveParentOf(parent);
    const parentSiblings = this.#siblings(grandParentId);
    const pIdx = parentSiblings.indexOf(node.parentId!);
    const index = pIdx < 0 ? parentSiblings.length : pIdx + 1;
    const captured = this.#captureMove(id);
    this.#writePlacement({ id, node, parentId: grandParentId, siblings: parentSiblings, index });
    this.#commitPatched(() => this.#patchMove(id, captured, oldParentId));
    return true;
  }

  moveUp(id: NodeId): boolean {
    const node = this.state.liveNode(id);
    if (!node) return false;
    const parentId = this.liveParentOf(node);
    const idx = this.#siblings(parentId).indexOf(id);
    if (idx <= 0) return false;
    const siblings = this.#siblings(parentId, id);
    const captured = this.#captureMove(id);
    this.#writePlacement({ id, node, parentId, siblings, index: idx - 1 });
    this.#commitPatched(() => this.#patchMove(id, captured, parentId));
    return true;
  }

  moveDown(id: NodeId): boolean {
    const node = this.state.liveNode(id);
    if (!node) return false;
    const parentId = this.liveParentOf(node);
    const siblings = this.#siblings(parentId);
    const idx = siblings.indexOf(id);
    if (idx < 0 || idx >= siblings.length - 1) return false;
    const captured = this.#captureMove(id);
    this.#writePlacement({ id, node, parentId, siblings: siblings.filter((s) => s !== id), index: idx + 1 });
    this.#commitPatched(() => this.#patchMove(id, captured, parentId));
    return true;
  }

  /** Move id under targetParentId, directly after afterId (or at the end). */
  moveNode(id: NodeId, targetParentId: NodeId | null, afterId: NodeId | null = null): boolean {
    const node = this.state.liveNode(id);
    if (!node) return false;
    if (targetParentId !== null && !this.state.isLive(targetParentId)) return false;
    if (targetParentId !== null && this.#isAncestorOf(id, targetParentId)) return false;
    const oldParentId = this.liveParentOf(node);
    const siblings = this.#siblings(targetParentId, id);
    let index = siblings.length;
    if (afterId !== null) {
      if (afterId === id) return false;
      const anchor = this.state.liveNode(afterId);
      if (!anchor || anchor.parentId !== targetParentId) return false;
      index = siblings.indexOf(afterId) + 1;
    }
    const captured = this.#captureMove(id);
    this.#writePlacement({ id, node, parentId: targetParentId, siblings, index });
    this.#commitPatched(() => this.#patchMove(id, captured, oldParentId));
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
    this.#commitPatched(() => this.#patchRemovedNode(id, parentId, node.collapsed ? kids : []));
    return true;
  }

  /** Tombstone the node and every live descendant (cut). No children are promoted. */
  removeSubtree(id: NodeId): boolean {
    const node = this.state.liveNode(id);
    if (!node) return false;
    const parentId = this.liveParentOf(node);
    const stack: NodeId[] = [id];
    const seen = new Set<NodeId>();
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (seen.has(cur)) continue;
      seen.add(cur);
      const n = this.state.liveNode(cur);
      if (!n) continue;
      this.#setNode(cur, { ...n, deleted: true });
      for (const kid of this.state.liveChildren(cur)) stack.push(kid);
    }
    this.#commitPatched(() => this.#patchRemoveSubtree(id, parentId));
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
    this.#commitPatched(() => this.#patchRemovedNode(id, parentId, node.collapsed ? kids : []));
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

  /** Run several mutations as one undo step. */
  transaction<T>(fn: () => T): T {
    this.#undo.groupStart();
    try {
      return fn();
    } finally {
      this.#undo.groupEnd();
    }
  }

  /** Selected ids in order, dropping deleted ids and any node whose selected ancestor covers it. */
  selectedRoots(ids: readonly NodeId[]): NodeId[] {
    const seen = new Set<NodeId>();
    const live: NodeId[] = [];
    for (const id of ids) {
      if (seen.has(id) || !this.state.isLive(id)) continue;
      seen.add(id);
      live.push(id);
    }
    if (seen.size <= 1) return live;
    return live.filter((id) => {
      let cur = this.liveParentOf(this.state.nodes.get(id)!);
      let guard = 0;
      while (cur !== null && guard++ < 100_000) {
        if (seen.has(cur)) return false;
        const n = this.state.liveNode(cur);
        if (!n) break;
        cur = this.liveParentOf(n);
      }
      return true;
    });
  }

  #grouped(fn: () => boolean): boolean {
    this.#undo.groupStart();
    let changed = false;
    try {
      changed = fn();
    } finally {
      this.#undo.groupEnd();
    }
    return changed;
  }

  /** Indent selected roots; contiguous siblings all become children of the preceding sibling. */
  indentMany(ids: readonly NodeId[]): boolean {
    const roots = this.selectedRoots(ids);
    if (roots.length === 0) return false;
    return this.#grouped(() => {
      let changed = false;
      for (const id of roots) if (this.indent(id)) changed = true;
      return changed;
    });
  }

  outdentMany(ids: readonly NodeId[]): boolean {
    const roots = this.selectedRoots(ids);
    if (roots.length === 0) return false;
    return this.#grouped(() => {
      let changed = false;
      for (let i = roots.length - 1; i >= 0; i--) if (this.outdent(roots[i]!)) changed = true;
      return changed;
    });
  }

  moveUpMany(ids: readonly NodeId[]): boolean {
    const roots = this.selectedRoots(ids);
    if (roots.length === 0) return false;
    return this.#grouped(() => {
      let changed = false;
      for (const id of roots) if (this.moveUp(id)) changed = true;
      return changed;
    });
  }

  moveDownMany(ids: readonly NodeId[]): boolean {
    const roots = this.selectedRoots(ids);
    if (roots.length === 0) return false;
    return this.#grouped(() => {
      let changed = false;
      for (let i = roots.length - 1; i >= 0; i--) if (this.moveDown(roots[i]!)) changed = true;
      return changed;
    });
  }

  toggleCollapseMany(ids: readonly NodeId[], collapsed?: boolean): boolean {
    const roots = this.selectedRoots(ids);
    if (roots.length === 0) return false;
    const target =
      collapsed ??
      roots.some((id) => {
        const n = this.state.liveNode(id);
        return n !== undefined && !n.collapsed;
      });
    return this.#grouped(() => {
      let changed = false;
      for (const id of roots) if (this.toggleCollapse(id, target)) changed = true;
      return changed;
    });
  }

  removeSubtrees(ids: readonly NodeId[]): boolean {
    const roots = this.selectedRoots(ids);
    if (roots.length === 0) return false;
    return this.#grouped(() => {
      let changed = false;
      for (const id of roots) if (this.removeSubtree(id)) changed = true;
      return changed;
    });
  }

  /** Move selected roots relative to a target row (drag-and-drop); one transaction. */
  dropNodes(ids: readonly NodeId[], targetId: NodeId, position: "before" | "after" | "inside"): boolean {
    const target = this.state.liveNode(targetId);
    if (!target) return false;
    const roots = this.selectedRoots(ids).filter((id) => id !== targetId);
    if (roots.length === 0) return false;
    const rootSet = new Set(roots);
    for (const root of roots) {
      if (this.#isAncestorOf(root, targetId)) return false;
    }
    let parentId: NodeId | null;
    let remaining: NodeId[];
    let index: number;
    if (position === "inside") {
      if (rootSet.has(targetId)) return false;
      parentId = targetId;
      remaining = [...this.state.liveChildren(targetId)].filter((id) => !rootSet.has(id));
      index = remaining.length;
    } else {
      parentId = this.liveParentOf(target);
      const siblings = [...this.state.liveChildren(parentId)];
      remaining = siblings.filter((id) => !rootSet.has(id));
      const tIdx = remaining.indexOf(targetId);
      if (tIdx < 0) return false;
      index = position === "before" ? tIdx : tIdx + 1;
    }
    if (parentId !== null && roots.some((root) => this.#isAncestorOf(root, parentId))) return false;

    const prevRank = index > 0 ? this.state.nodes.get(remaining[index - 1]!)!.rank : null;
    const nextRank = index < remaining.length ? this.state.nodes.get(remaining[index]!)!.rank : null;
    let newRanks = ranksBetween(prevRank, nextRank, roots.length);
    const needsRebalance =
      newRanks.some((r) => r.length > MAX_RANK_LENGTH) ||
      (prevRank !== null && nextRank !== null && prevRank >= nextRank);
    if (needsRebalance) {
      const total = remaining.length + roots.length;
      const keys = ranksBetween(null, null, total);
      remaining.forEach((sid, i) => {
        const targetIdx = i < index ? i : i + roots.length;
        this.#setNode(sid, { ...this.state.nodes.get(sid)!, rank: keys[targetIdx]! });
      });
      newRanks = roots.map((_, i) => keys[index + i]!);
    }
    roots.forEach((id, i) => {
      this.#setNode(id, { ...this.state.nodes.get(id)!, parentId, rank: newRanks[i]! });
    });
    if (position === "inside" && target.collapsed) {
      this.#setNode(targetId, { ...this.state.nodes.get(targetId)!, collapsed: false });
    }
    this.#commitPatched(() => this.#invalidateRows());
    return true;
  }

  /** Insert clipboard/pasted subtrees under parentId, after afterId (or at the end). */
  pasteNodes(parentId: NodeId | null, afterId: NodeId | null, roots: readonly ClipboardNode[]): NodeId[] {
    const rootIds = this.#insertSiblingRoots(parentId, afterId, roots);
    if (rootIds === null) return [];
    this.#commitPatched(() => this.#rowsInsertRoots(rootIds, parentId));
    return rootIds;
  }

  /**
   * Paste clipboard payload at the focused row. A focused empty leaf row is filled
   * with the first pasted root instead of staying above the pasted content; other
   * rows get the pasted roots inserted as following siblings.
   */
  pasteAtNode(id: NodeId, subtreeJson: string, plainText: string): NodeId[] {
    const roots =
      subtreeJson !== ""
        ? (parseSubtree(subtreeJson) ?? parsePlainText(plainText))
        : parsePlainText(plainText);
    if (roots.length === 0) return [];
    const node = this.state.liveNode(id);
    if (!node) return [];
    const parentId = this.liveParentOf(node);
    const isEmptyLeaf =
      this.getText(id) === "" && this.state.liveChildren(id).length === 0;
    if (!isEmptyLeaf) {
      const ids = this.#insertSiblingRoots(parentId, id, roots);
      if (ids === null) return [];
      this.#commitPatched(() => this.#rowsInsertRoots(ids, parentId));
      return ids;
    }
    const first = roots[0]!;
    if (first.text !== "") this.#writeText(id, first.text);
    if (first.collapsed === true && first.children.length > 0) {
      this.#setNode(id, { ...node, collapsed: true });
    }
    if (first.children.length > 0) {
      this.#insertTrees(id, first.children, ranksBetween(null, null, first.children.length));
    }
    const rest = roots.slice(1);
    const restIds = rest.length > 0 ? this.#insertSiblingRoots(parentId, id, rest) : [];
    // Structural events from this commit rebuild the row cache; text-only fills
    // leave rows untouched.
    this.#commit();
    return [id, ...(restIds ?? [])];
  }

  #insertSiblingRoots(
    parentId: NodeId | null,
    afterId: NodeId | null,
    roots: readonly ClipboardNode[],
  ): NodeId[] | null {
    if (roots.length === 0) return [];
    if (parentId !== null && !this.state.isLive(parentId)) return null;
    const siblings = this.#siblings(parentId);
    let index = siblings.length;
    if (afterId !== null) {
      const anchor = this.state.liveNode(afterId);
      if (!anchor || anchor.parentId !== parentId) return null;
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
    return this.#insertTrees(parentId, roots, rootRanks);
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

  /** Restore a historical version as a new undoable commit. */
  revertToFrontiers(frontiers: ReadonlyArray<{ peer: string; counter: number }>): boolean {
    try {
      this.doc.revertTo(
        frontiers.map((f) => ({ peer: f.peer as `${number}`, counter: f.counter })),
      );
      this.doc.commit();
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Remove tombstone records and their text entries as one committed map
   * deletion. Call only after history retention is accepted or sync frontiers
   * include the deletions; old history checkpoints may still restore old state.
   */
  gcDeletedNodes(): number {
    const ids: NodeId[] = [];
    for (const [id, node] of this.state.nodes) {
      if (node.deleted) ids.push(id);
    }
    if (ids.length === 0) return 0;
    for (const id of ids) {
      this.#nodes.delete(id);
      this.#texts.delete(id);
    }
    this.doc.commit();
    return ids.length;
  }

  // ---- internals -----------------------------------------------------------

  #invalidateRows(): void {
    this.#rows = null;
    this.#anomaly = false;
  }

  #commit(): void {
    this.doc.commit();
  }

  #commitPatched(patch: () => void): void {
    this.#patchMode = true;
    try {
      this.doc.commit();
    } finally {
      this.#patchMode = false;
    }
    patch();
    this.#bumpStructure();
  }

  #bumpRevision(): void {
    this.#revision++;
    for (const fn of [...this.#listeners]) fn();
  }

  #bumpStructure(): void {
    this.#structureVersion++;
    for (const fn of [...this.#structureListeners]) fn();
  }

  #onEvents(batch: LoroEventBatch): void {
    let changed = false;
    let structural = false;
    const touched = new Set<NodeId>();
    const textTouched = new Set<NodeId>();
    for (const e of batch.events) {
      if (e.diff.type === "map" && e.target === this.#nodes.id) {
        for (const id in e.diff.updated) {
          this.state.applyNode(id, e.diff.updated[id]);
          touched.add(id);
        }
        structural = true;
        changed = true;
      } else if (e.diff.type === "map" && e.target === this.#progress.id) {
        for (const id in e.diff.updated) {
          this.state.applyProgress(id, e.diff.updated[id]);
          touched.add(id);
        }
        changed = true;
      } else if (e.diff.type === "map" && e.target === this.#horizon.id) {
        for (const id in e.diff.updated) {
          this.state.applyHorizon(id, e.diff.updated[id]);
          touched.add(id);
        }
        changed = true;
      } else {
        if (e.diff.type === "text") {
          const id = e.path[1];
          if (typeof id === "string") {
            touched.add(id);
            textTouched.add(id);
          }
        } else if (e.diff.type === "map" && e.target === this.#texts.id) {
          for (const id in e.diff.updated) {
            touched.add(id);
            textTouched.add(id);
          }
        }
        changed = true;
      }
    }
    if (!changed) return;
    for (const id of touched) {
      const v = (this.#nodeVersions.get(id) ?? 0) + 1;
      this.#nodeVersions.set(id, v);
      const set = this.#nodeListeners.get(id);
      if (set) for (const fn of [...set]) fn();
    }
    if (textTouched.size > 0) {
      const ids = [...textTouched];
      for (const fn of [...this.#textListeners]) fn(ids);
    }
    if (structural && !this.#patchMode) {
      this.#invalidateRows();
      this.#bumpStructure();
    }
    this.#bumpRevision();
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

  // ---- incremental row cache ----------------------------------------------
  // Patchers run after commit (state mirror is current) and only when the cached
  // row list is non-null and no tree anomaly (cycle/orphan) was detected.

  #rowIndexOf(rows: Row[], id: NodeId): number {
    for (let i = 0; i < rows.length; i++) if (rows[i].id === id) return i;
    return -1;
  }

  #subtreeEnd(rows: Row[], idx: number): number {
    const depth = rows[idx].depth;
    let i = idx + 1;
    while (i < rows.length && rows[i].depth > depth) i++;
    return i;
  }

  /** Depth at which id appears in the current view, or null when hidden. */
  #visibleDepth(id: NodeId): number | null {
    let depth = 0;
    let cur: NodeId | null = id;
    let first = true;
    while (cur !== null) {
      const n = this.state.liveNode(cur);
      if (!n) return null;
      const atZoomRoot = this.zoomRootId !== null && cur === this.zoomRootId;
      if (!first && n.collapsed && !(this.zoomChildrenOnly && atZoomRoot)) return null;
      if (atZoomRoot) {
        if (this.zoomChildrenOnly) return id === this.zoomRootId ? null : depth - 1;
        return depth;
      }
      cur = n.parentId;
      first = false;
      if (cur !== null) depth++;
    }
    return this.zoomRootId === null ? depth : null;
  }

  #walkRows(initial: { id: NodeId; depth: number }[], out: Row[]): void {
    const stack = [...initial].reverse();
    while (stack.length > 0) {
      const { id, depth } = stack.pop()!;
      const node = this.state.liveNode(id);
      if (!node) continue;
      const kids = this.state.liveChildren(id);
      out.push({ id, depth, hasChildren: kids.length > 0, collapsed: node.collapsed });
      if (kids.length > 0 && !node.collapsed) {
        for (let i = kids.length - 1; i >= 0; i--) stack.push({ id: kids[i], depth: depth + 1 });
      }
    }
  }

  #buildChildrenRows(id: NodeId, baseDepth: number): Row[] {
    const out: Row[] = [];
    const kids = this.state.liveChildren(id);
    const initial: { id: NodeId; depth: number }[] = [];
    for (let i = 0; i < kids.length; i++) initial.push({ id: kids[i], depth: baseDepth });
    this.#walkRows(initial, out);
    return out;
  }

  #buildSubtreeRows(id: NodeId, depth: number): Row[] {
    const out: Row[] = [];
    this.#walkRows([{ id, depth }], out);
    return out;
  }

  /** Index in rows where a node with the given parent/rank sorts, given its depth. */
  #insertIndexFor(rows: Row[], id: NodeId, parentId: NodeId | null, depth: number): number {
    const node = this.state.nodes.get(id)!;
    const key = { rank: node.rank, id };
    if (parentId === null && depth === 0) {
      for (let i = 0; i < rows.length; i++) {
        if (rows[i].depth !== 0) continue;
        const other = this.state.nodes.get(rows[i].id);
        if (other && compareSiblings({ rank: other.rank, id: rows[i].id }, key) > 0) return i;
      }
      return rows.length;
    }
    const pIdx = this.#rowIndexOf(rows, parentId!);
    if (pIdx < 0) return rows.length;
    const parentDepth = rows[pIdx].depth;
    let i = pIdx + 1;
    while (i < rows.length && rows[i].depth > parentDepth) {
      if (rows[i].depth === parentDepth + 1) {
        const other = this.state.nodes.get(rows[i].id);
        if (other && compareSiblings({ rank: other.rank, id: rows[i].id }, key) > 0) return i;
      }
      i++;
    }
    return i;
  }

  #refreshRow(rows: Row[], id: NodeId | null): void {
    if (id === null) return;
    const idx = this.#rowIndexOf(rows, id);
    if (idx < 0) return;
    const node = this.state.liveNode(id);
    if (!node) return;
    rows[idx] = {
      ...rows[idx],
      hasChildren: this.state.liveChildren(id).length > 0,
      collapsed: node.collapsed,
    };
  }

  #rowsInsertRoots(rootIds: NodeId[], parentId: NodeId | null): void {
    const rows = this.#rows;
    if (rows === null || this.#anomaly) {
      this.#invalidateRows();
      return;
    }
    let at: number | null = null;
    for (const rootId of rootIds) {
      const node = this.state.liveNode(rootId);
      if (!node) continue;
      const depth = this.#visibleDepth(rootId);
      if (depth === null) continue;
      const block = this.#buildSubtreeRows(rootId, depth);
      if (at === null) at = this.#insertIndexFor(rows, rootId, node.parentId, depth);
      insertBlock(rows, at, block);
      at += block.length;
    }
    this.#refreshRow(rows, parentId);
  }

  #patchCollapse(id: NodeId): void {
    const rows = this.#rows;
    if (rows === null || this.#anomaly) {
      this.#invalidateRows();
      return;
    }
    const node = this.state.liveNode(id);
    if (!node) {
      this.#invalidateRows();
      return;
    }
    const idx = this.#rowIndexOf(rows, id);
    if (idx < 0) return;
    const row = rows[idx];
    if (row.collapsed === node.collapsed) return;
    if (node.collapsed) {
      const end = this.#subtreeEnd(rows, idx);
      rows.splice(idx + 1, end - idx - 1);
      rows[idx] = { ...row, collapsed: true };
    } else {
      rows[idx] = { ...row, collapsed: false };
      insertBlock(rows, idx + 1, this.#buildChildrenRows(id, row.depth + 1));
    }
  }

  /** promotedHidden: children that were hidden under the removed node because it was collapsed. */
  #patchRemovedNode(id: NodeId, parentId: NodeId | null, promotedHidden: NodeId[]): void {
    const rows = this.#rows;
    if (rows === null || this.#anomaly) {
      this.#invalidateRows();
      return;
    }
    if (this.zoomRootId !== null && !this.state.isLive(this.zoomRootId)) {
      this.#invalidateRows();
      return;
    }
    const idx = this.#rowIndexOf(rows, id);
    if (idx < 0) return;
    const rowDepth = rows[idx].depth;
    const end = this.#subtreeEnd(rows, idx);
    const descendants = end - idx - 1;
    rows.splice(idx, 1);
    for (let i = idx; i < idx + descendants; i++) rows[i].depth -= 1;
    if (promotedHidden.length > 0) {
      const block: Row[] = [];
      for (const kid of promotedHidden) {
        this.#walkRows([{ id: kid, depth: rowDepth }], block);
      }
      insertBlock(rows, idx, block);
    }
    this.#refreshRow(rows, parentId);
  }

  #patchRemoveSubtree(id: NodeId, parentId: NodeId | null): void {
    const rows = this.#rows;
    if (rows === null || this.#anomaly) {
      this.#invalidateRows();
      return;
    }
    if (this.zoomRootId !== null && !this.state.isLive(this.zoomRootId)) {
      this.#invalidateRows();
      return;
    }
    const idx = this.#rowIndexOf(rows, id);
    if (idx < 0) return;
    const end = this.#subtreeEnd(rows, idx);
    rows.splice(idx, end - idx);
    this.#refreshRow(rows, parentId);
  }

  #captureMove(id: NodeId): CapturedMove | null {
    const rows = this.#rows;
    if (rows === null || this.#anomaly) return null;
    const idx = this.#rowIndexOf(rows, id);
    if (idx < 0) return null;
    const end = this.#subtreeEnd(rows, idx);
    const block = rows.slice(idx, end).map((r) => ({ ...r }));
    return { block, count: block.length, depth: rows[idx].depth };
  }

  #patchMove(id: NodeId, captured: CapturedMove | null, oldParentId: NodeId | null): void {
    const rows = this.#rows;
    if (rows === null || this.#anomaly) {
      this.#invalidateRows();
      return;
    }
    if (captured !== null) {
      const idx = this.#rowIndexOf(rows, id);
      if (idx >= 0) rows.splice(idx, captured.count);
    }
    const node = this.state.liveNode(id);
    if (!node) {
      this.#invalidateRows();
      return;
    }
    const depth = this.#visibleDepth(id);
    if (depth !== null) {
      let block: Row[];
      if (captured !== null) {
        const delta = depth - captured.depth;
        block = delta === 0 ? captured.block : captured.block.map((r) => ({ ...r, depth: r.depth + delta }));
      } else {
        block = this.#buildSubtreeRows(id, depth);
      }
      const at = this.#insertIndexFor(rows, id, node.parentId, depth);
      insertBlock(rows, at, block);
    }
    this.#refreshRow(rows, oldParentId);
    this.#refreshRow(rows, node.parentId);
  }
}
