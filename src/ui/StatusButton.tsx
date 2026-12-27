import { useCallback, useSyncExternalStore } from "react";
import type { NodeId, TodoStatus } from "../model/types";
import type { OutlineStore } from "../store/outlineStore";

const LABELS: Record<TodoStatus | "none", string> = {
  none: "○",
  todo: "☐",
  doing: "◐",
  done: "☑",
};

interface StatusButtonProps {
  store: OutlineStore;
  id: NodeId;
  onCycle: (id: NodeId) => void;
}

export function StatusButton({ store, id, onCycle }: StatusButtonProps) {
  const subscribe = useCallback((cb: () => void) => store.subscribeNode(id, cb), [store, id]);
  const status = useSyncExternalStore(subscribe, () => store.statusOf(id));
  const key = status ?? "none";
  return (
    <button
      type="button"
      className={`status-toggle status-${key}`}
      aria-label={`Status: ${key}`}
      title="Cycle status: none → todo → doing → done"
      onMouseDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onClick={(e) => {
        e.stopPropagation();
        onCycle(id);
      }}
    >
      {LABELS[key]}
    </button>
  );
}
