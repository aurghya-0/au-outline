import { compareSiblings } from "./ranks";
import { parseHorizonStatus, parseProgressStatus } from "./status";
import type { HorizonStatus, ProgressStatus } from "./status";
import type { NodeId, NodeState } from "./types";

/** Validate a node record coming out of the CRDT map (remote data is untrusted). */
export function parseNodeState(value: unknown): NodeState | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  if (v.parentId !== null && typeof v.parentId !== "string") return null;
  if (typeof v.rank !== "string" || v.rank === "") return null;
  if (typeof v.collapsed !== "boolean" || typeof v.deleted !== "boolean") return null;
  return { parentId: v.parentId, rank: v.rank, collapsed: v.collapsed, deleted: v.deleted };
}

/**
 * Materialized view of the outline nodes plus a live-children index keyed by the
 * declared parentId, each list sorted by (rank, id). Text is not mirrored here.
 */
export class OutlineState {
  readonly nodes = new Map<NodeId, NodeState>();
  readonly progress = new Map<NodeId, ProgressStatus>();
  readonly horizon = new Map<NodeId, HorizonStatus>();
  private children = new Map<NodeId | null, NodeId[]>();
  private live = 0;

  get liveCount(): number {
    return this.live;
  }

  /** Apply a node value from the CRDT (undefined = key removed). */
  applyNode(id: NodeId, raw: unknown): void {
    const prev = this.nodes.get(id);
    if (prev && !prev.deleted) {
      this.unlinkChild(id, prev);
      this.live--;
    }
    if (raw === undefined) {
      this.nodes.delete(id);
      return;
    }
    const next = parseNodeState(raw);
    if (next === null) {
      this.nodes.delete(id);
      return;
    }
    this.nodes.set(id, next);
    if (!next.deleted) {
      this.linkChild(id, next);
      this.live++;
    }
  }

  /** Apply a structured progress status from the CRDT `progress` map (undefined = unset). */
  applyProgress(id: NodeId, raw: unknown): void {
    const status = parseProgressStatus(raw);
    if (status === null) this.progress.delete(id);
    else this.progress.set(id, status);
  }

  /** Apply a structured horizon status from the CRDT `horizon` map (undefined = unset). */
  applyHorizon(id: NodeId, raw: unknown): void {
    const status = parseHorizonStatus(raw);
    if (status === null) this.horizon.delete(id);
    else this.horizon.set(id, status);
  }

  isLive(id: NodeId | null): boolean {
    if (id === null) return false;
    const n = this.nodes.get(id);
    return n !== undefined && !n.deleted;
  }

  liveNode(id: NodeId): NodeState | undefined {
    const n = this.nodes.get(id);
    return n !== undefined && !n.deleted ? n : undefined;
  }

  /** Live children grouped under the declared parentId, sorted by (rank, id). */
  liveChildren(parentId: NodeId | null): readonly NodeId[] {
    return this.children.get(parentId) ?? EMPTY;
  }

  private linkChild(id: NodeId, node: NodeState): void {
    let list = this.children.get(node.parentId);
    if (!list) {
      list = [];
      this.children.set(node.parentId, list);
    }
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const midId = list[mid];
      const cmp = compareSiblings({ rank: this.nodes.get(midId)!.rank, id: midId }, { rank: node.rank, id });
      if (cmp < 0) lo = mid + 1;
      else hi = mid;
    }
    list.splice(lo, 0, id);
  }

  private unlinkChild(id: NodeId, node: NodeState): void {
    const list = this.children.get(node.parentId);
    if (!list) return;
    const idx = list.indexOf(id);
    if (idx >= 0) list.splice(idx, 1);
    if (list.length === 0) this.children.delete(node.parentId);
  }
}

const EMPTY: readonly NodeId[] = [];
