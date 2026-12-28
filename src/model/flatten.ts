import { compareSiblings } from "./ranks";
import type { OutlineState } from "./state";
import type { NodeId, Row } from "./types";

export interface FlattenFlags {
  anomaly?: boolean;
}

export interface FlattenOptions {
  zoomRoot?: NodeId | null;
  /** Node page mode: emit the zoom root's children, not the root itself. */
  omitZoomRoot?: boolean;
  /** Walk collapsed subtrees too (expanded order, used for keyboard/merge logic). */
  ignoreCollapsed?: boolean;
  /** Filled with whether the tree needed orphan/cycle resolution. */
  flags?: FlattenFlags;
}

const EMPTY: readonly NodeId[] = [];

/**
 * Visible rows in document order.
 *
 * Tree invariants are derived, not stored: a node whose parent is missing or
 * deleted is shown at top level, and a parent cycle is broken deterministically
 * at its lowest-id node (display-only; the stored parentId is untouched).
 */
export function flattenRows(state: OutlineState, options: FlattenOptions = {}): Row[] {
  const zoomRoot = options.zoomRoot ?? null;
  const ignoreCollapsed = options.ignoreCollapsed ?? false;

  // 1. Effective parents: resolve orphans/cycles and note whether the raw buckets are usable.
  const effective = new Map<NodeId, NodeId | null>();
  const mark = new Map<NodeId, 1 | 2>();
  let anomaly = false;

  const live = (id: NodeId | null): boolean => state.isLive(id);
  const declared = (id: NodeId): NodeId | null => {
    const raw = state.nodes.get(id)!.parentId;
    if (raw === null) return null;
    if (!live(raw)) {
      anomaly = true;
      return null;
    }
    return raw;
  };

  for (const [id, node] of state.nodes) {
    if (node.deleted || mark.get(id) === 2) continue;
    const path: NodeId[] = [];
    let cur: NodeId | null = id;
    while (cur !== null && mark.get(cur) !== 2) {
      if (mark.get(cur) === 1) {
        anomaly = true;
        const start = path.indexOf(cur);
        const cycle = path.slice(start);
        let min = cycle[0];
        for (let i = 1; i < cycle.length; i++) if (cycle[i] < min) min = cycle[i];
        for (const c of cycle) effective.set(c, c === min ? null : declared(c));
        for (let i = 0; i < start; i++) effective.set(path[i], declared(path[i]));
        for (const p of path) mark.set(p, 2);
        path.length = 0;
        break;
      }
      mark.set(cur, 1);
      path.push(cur);
      cur = declared(cur);
    }
    for (const p of path) {
      effective.set(p, declared(p));
      mark.set(p, 2);
    }
  }

  if (options.flags) options.flags.anomaly = anomaly;

  // 2. Children lookup: raw index in the common case, rebuilt from effective parents on anomalies.
  let childrenOf: (parentId: NodeId | null) => readonly NodeId[];
  if (anomaly) {
    const eff = new Map<NodeId | null, NodeId[]>();
    for (const [id, p] of effective) {
      let list = eff.get(p);
      if (!list) {
        list = [];
        eff.set(p, list);
      }
      list.push(id);
    }
    for (const list of eff.values()) {
      list.sort((a, b) =>
        compareSiblings(
          { rank: state.nodes.get(a)!.rank, id: a },
          { rank: state.nodes.get(b)!.rank, id: b },
        ),
      );
    }
    childrenOf = (pid) => eff.get(pid) ?? EMPTY;
  } else {
    childrenOf = (pid) => state.liveChildren(pid);
  }

  // 3. Iterative DFS emitting rows.
  const rows: Row[] = [];
  const stack: { id: NodeId; depth: number }[] = [];
  if (zoomRoot !== null) {
    if (!live(zoomRoot)) return rows;
    if (options.omitZoomRoot) {
      const kids = childrenOf(zoomRoot);
      for (let i = kids.length - 1; i >= 0; i--) stack.push({ id: kids[i], depth: 0 });
    } else {
      stack.push({ id: zoomRoot, depth: 0 });
    }
  } else {
    const top = childrenOf(null);
    for (let i = top.length - 1; i >= 0; i--) stack.push({ id: top[i], depth: 0 });
  }
  while (stack.length > 0) {
    const { id, depth } = stack.pop()!;
    const kids = childrenOf(id);
    const node = state.nodes.get(id)!;
    rows.push({ id, depth, hasChildren: kids.length > 0, collapsed: node.collapsed });
    if (kids.length > 0 && (ignoreCollapsed || !node.collapsed)) {
      for (let i = kids.length - 1; i >= 0; i--) stack.push({ id: kids[i], depth: depth + 1 });
    }
  }
  return rows;
}

/** Previous row in fully expanded order, or null when id is the first row. */
export function previousExpandedRow(state: OutlineState, id: NodeId): NodeId | null {
  const rows = flattenRows(state, { ignoreCollapsed: true });
  const idx = rows.findIndex((r) => r.id === id);
  return idx > 0 ? rows[idx - 1].id : null;
}
