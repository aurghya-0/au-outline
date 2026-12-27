export type NodeId = string;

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
