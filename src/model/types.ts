export type NodeId = string;

export type TodoStatus = "todo" | "doing" | "done";

export function parseTodoStatus(value: unknown): TodoStatus | null {
  return value === "todo" || value === "doing" || value === "done" ? value : null;
}

/** Per-node CRDT record stored in the Loro `nodes` map. Text lives in the `text` map. */
export interface NodeState {
  parentId: NodeId | null;
  rank: string;
  collapsed: boolean;
  deleted: boolean;
}

export interface Row {
  id: NodeId;
  depth: number;
  hasChildren: boolean;
  collapsed: boolean;
}
