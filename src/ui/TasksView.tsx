import { useCallback, useState, useSyncExternalStore } from "react";
import { parseCheckboxPrefix } from "../model/checkbox";
import type { NodeId, Row } from "../model/types";
import type { OutlineStore } from "../store/outlineStore";
import { Icon } from "./Icon";
import { RichText } from "./RichText";
import { RowStatusControls } from "./RowStatusControls";
import { TaskCheckbox } from "./TaskCheckbox";

interface TasksViewProps {
  store: OutlineStore;
  onOpenNode: (id: NodeId) => void;
  onTagClick: (tag: string) => void;
  readOnly?: boolean;
}

type TaskFilter = "all" | "open" | "done";

function isTaskRow(store: OutlineStore, row: Row): boolean {
  const text = store.getText(row.id);
  return (
    parseCheckboxPrefix(text) !== null ||
    store.progressOf(row.id) !== null ||
    store.horizonOf(row.id) !== null
  );
}

function taskDone(store: OutlineStore, id: NodeId, text: string): boolean {
  const checkbox = parseCheckboxPrefix(text);
  return checkbox?.checked === true || store.progressOf(id) === "done";
}

export function TasksView({ store, onOpenNode, onTagClick, readOnly = false }: TasksViewProps) {
  const subscribe = useCallback((cb: () => void) => store.subscribe(cb), [store]);
  useSyncExternalStore(subscribe, () => store.revision());
  const [filter, setFilter] = useState<TaskFilter>("all");

  const tasks = store.allRows().filter((row) => isTaskRow(store, row));
  const doneCount = tasks.filter((row) => taskDone(store, row.id, store.getText(row.id))).length;
  const counts = { all: tasks.length, open: tasks.length - doneCount, done: doneCount };
  const visible = tasks.filter((row) => {
    if (filter === "all") return true;
    const done = taskDone(store, row.id, store.getText(row.id));
    return filter === "done" ? done : !done;
  });

  return (
    <section className="tasks-view" aria-label="Tasks list">
      <div className="view-panel-head">
        <div>
          <h2>Tasks</h2>
          <p className="hint">
            Checkbox tasks and rows with TODO/DOING/DONE or NOW/LATER status.
          </p>
        </div>
        <div className="view-segment" role="group" aria-label="Task filter">
          {(["all", "open", "done"] as const).map((item) => (
            <button
              key={item}
              type="button"
              className={filter === item ? "active" : ""}
              aria-pressed={filter === item}
              onClick={() => setFilter(item)}
            >
              {item === "all" ? "All" : item === "open" ? "Open" : "Done"}{" "}
              <span className="view-filter-count">{counts[item]}</span>
            </button>
          ))}
        </div>
      </div>
      {visible.length === 0 ? (
        <p className="tasks-empty">
          {tasks.length === 0
            ? "No tasks yet — add a [ ] checkbox or a TODO/DOING chip in the outline."
            : filter === "done"
              ? "No completed tasks yet."
              : "No open tasks."}
        </p>
      ) : (
        <div className="tasks-list" role="list" aria-label="Tasks">
          {visible.map((row) => (
            <TaskRow
              key={row.id}
              store={store}
              id={row.id}
              readOnly={readOnly}
              onOpenNode={onOpenNode}
              onTagClick={onTagClick}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function TaskRow({
  store,
  id,
  onOpenNode,
  onTagClick,
  readOnly,
}: {
  store: OutlineStore;
  id: NodeId;
  readOnly: boolean;
  onOpenNode: (id: NodeId) => void;
  onTagClick: (tag: string) => void;
}) {
  const subscribe = useCallback((cb: () => void) => store.subscribeNode(id, cb), [store, id]);
  const text = useSyncExternalStore(subscribe, () => store.getText(id));
  const progress = useSyncExternalStore(subscribe, () => store.progressOf(id));
  const checkbox = parseCheckboxPrefix(text);
  const body = checkbox ? checkbox.body : text;
  const done = checkbox?.checked === true || progress === "done";
  const node = store.state.liveNode(id);
  const parentId = node ? store.liveParentOf(node) : null;
  const parentNode = parentId !== null ? store.state.liveNode(parentId) : null;
  const parentText = parentNode
    ? parseCheckboxPrefix(store.getText(parentId!))?.body ?? store.getText(parentId!)
    : "";

  return (
    <div
      className={`task-row${done ? " is-done" : ""}`}
      role="listitem"
      data-node-id={id}
      data-testid="task-row"
    >
      {checkbox ? (
        <TaskCheckbox
          checked={checkbox.checked}
          onToggle={() => store.toggleCheckbox(id)}
          readOnly={readOnly}
        />
      ) : (
        <span className="task-bullet" aria-hidden="true" />
      )}
      <div className="task-row-main">
        <div className="task-row-text">
          <RichText
            text={body}
            sourceOffset={checkbox?.bodyStart ?? 0}
            onTagClick={onTagClick}
            onMirrorClick={onOpenNode}
            resolveMirror={(target) => {
              const targetNode = store.state.liveNode(target);
              return targetNode
                ? {
                    text:
                      parseCheckboxPrefix(store.getText(target))?.body ?? store.getText(target),
                    live: true,
                  }
                : null;
            }}
          />
        </div>
        {parentText && <span className="task-row-parent">{parentText}</span>}
      </div>
      <div className="task-row-actions">
        <RowStatusControls store={store} id={id} readOnly={readOnly} />
        <button
          type="button"
          className="view-open-button"
          onClick={() => onOpenNode(id)}
        >
          <Icon name="arrowRight" size={12} />
          <span>Open</span>
        </button>
      </div>
    </div>
  );
}
