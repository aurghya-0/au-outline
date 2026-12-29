import { useCallback, useState, useSyncExternalStore } from "react";
import type { DragEvent } from "react";
import { parseCheckboxPrefix } from "../model/checkbox";
import type { ProgressStatus } from "../model/status";
import type { NodeId, Row } from "../model/types";
import type { OutlineStore } from "../store/outlineStore";
import { Icon } from "./Icon";
import { RichText } from "./RichText";
import { RowStatusControls } from "./RowStatusControls";
import { TaskCheckbox } from "./TaskCheckbox";

interface KanbanViewProps {
  store: OutlineStore;
  onOpenNode: (id: NodeId) => void;
  onTagClick: (tag: string) => void;
  readOnly?: boolean;
}

interface BoardColumn {
  id: string;
  label: string;
  value: ProgressStatus;
}

const PROGRESS_COLUMNS: BoardColumn[] = [
  { id: "todo", label: "TODO", value: "todo" },
  { id: "doing", label: "DOING", value: "doing" },
  { id: "done", label: "DONE", value: "done" },
];

export function KanbanView({ store, onOpenNode, onTagClick, readOnly = false }: KanbanViewProps) {
  const subscribe = useCallback((cb: () => void) => store.subscribe(cb), [store]);
  useSyncExternalStore(subscribe, () => store.revision());
  const [draggingId, setDraggingId] = useState<NodeId | null>(null);
  const [overColumn, setOverColumn] = useState<string | null>(null);

  const columns = PROGRESS_COLUMNS;
  const rows = store.allRows();
  const grouped = new Map<string, Row[]>();
  for (const column of columns) grouped.set(column.id, []);
  for (const row of rows) {
    const value = store.progressOf(row.id);
    if (value !== null) grouped.get(value)?.push(row);
  }

  const applyColumn = (id: NodeId, column: BoardColumn) => {
    if (readOnly || !store.state.isLive(id)) return;
    store.setProgress(id, column.value);
  };

  const handleDrop = (event: DragEvent<HTMLElement>, column: BoardColumn) => {
    event.preventDefault();
    if (readOnly) return;
    const raw = event.dataTransfer.getData("text/plain") || draggingId;
    setDraggingId(null);
    setOverColumn(null);
    if (raw) applyColumn(raw, column);
  };

  return (
    <section className="kanban-view" aria-label="Kanban board">
      <div className="view-panel-head">
        <div>
          <h2>Kanban</h2>
          <p className="hint">
            Rows with TODO, DOING or DONE. Drag cards between columns, or use the status chips.
          </p>
        </div>
      </div>
      <div className="kanban-board" role="group" aria-label="Kanban by progress">
        {columns.map((column) => {
          const cards = grouped.get(column.id) ?? [];
          return (
            <section
              key={column.id}
              className={`kanban-column${overColumn === column.id ? " drop-target" : ""}`}
              data-column={column.id}
              data-testid={`kanban-column-${column.id}`}
              aria-label={`${column.label} column`}
              onDragOver={(event) => {
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                setOverColumn((prev) => (prev === column.id ? prev : column.id));
              }}
              onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                  setOverColumn((prev) => (prev === column.id ? null : prev));
                }
              }}
              onDrop={(event) => handleDrop(event, column)}
            >
              <header className="kanban-column-head">
                <h3>{column.label}</h3>
                <span className="kanban-count">{cards.length}</span>
              </header>
              <div className="kanban-column-cards">
                {cards.map((row) => (
                <KanbanCard
                  key={row.id}
                  store={store}
                  id={row.id}
                  dragging={draggingId === row.id}
                  readOnly={readOnly}
                  onOpenNode={onOpenNode}
                  onTagClick={onTagClick}
                  onDragStart={(event) => {
                    if (readOnly) return;
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/plain", row.id);
                    setDraggingId(row.id);
                  }}
                    onDragEnd={() => {
                      setDraggingId(null);
                      setOverColumn(null);
                    }}
                  />
                ))}
                {cards.length === 0 && <p className="kanban-empty">No cards here.</p>}
              </div>
            </section>
          );
        })}
      </div>
    </section>
  );
}

function KanbanCard({
  store,
  id,
  dragging,
  onOpenNode,
  onTagClick,
  onDragStart,
  onDragEnd,
  readOnly,
}: {
  store: OutlineStore;
  id: NodeId;
  dragging: boolean;
  readOnly: boolean;
  onOpenNode: (id: NodeId) => void;
  onTagClick: (tag: string) => void;
  onDragStart: (event: DragEvent<HTMLElement>) => void;
  onDragEnd: () => void;
}) {
  const subscribe = useCallback((cb: () => void) => store.subscribeNode(id, cb), [store, id]);
  const text = useSyncExternalStore(subscribe, () => store.getText(id));
  const progress = useSyncExternalStore(subscribe, () => store.progressOf(id));
  const checkbox = parseCheckboxPrefix(text);
  const body = checkbox ? checkbox.body : text;
  const node = store.state.liveNode(id);
  const parentId = node ? store.liveParentOf(node) : null;
  const parentNode = parentId !== null ? store.state.liveNode(parentId) : null;
  const parentText = parentNode
    ? parseCheckboxPrefix(store.getText(parentId!))?.body ?? store.getText(parentId!)
    : "";
  const done = checkbox?.checked === true || progress === "done";

  return (
    <article
      className={`kanban-card${done ? " is-complete" : ""}${dragging ? " dragging" : ""}`}
      data-node-id={id}
      data-testid="kanban-card"
      draggable={!readOnly}
      onDragStart={(event) => {
        if (!readOnly) onDragStart(event);
      }}
      onDragEnd={onDragEnd}
    >
      <div className="kanban-card-main">
        {checkbox && (
          <TaskCheckbox
            checked={checkbox.checked}
            onToggle={() => store.toggleCheckbox(id)}
            readOnly={readOnly}
          />
        )}
        <div className="kanban-card-text">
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
          {parentText && <span className="kanban-card-parent">{parentText}</span>}
        </div>
      </div>
      <div className="kanban-card-foot">
        <RowStatusControls store={store} id={id} readOnly={readOnly} />
        <button
          type="button"
          className="view-open-button"
          onClick={(event) => {
            event.stopPropagation();
            onOpenNode(id);
          }}
        >
          <Icon name="arrowRight" size={12} />
          <span>Open</span>
        </button>
      </div>
    </article>
  );
}
