import { useState } from "react";
import type { OutlineIndexFile } from "../persistence";
import { Icon } from "./Icon";

interface SidebarProps {
  index: OutlineIndexFile | null;
  currentId: string | null;
  onNew: () => void | Promise<void>;
  onSelect: (id: string) => void | Promise<void>;
  onDelete: (id: string) => void | Promise<void>;
}

export function Sidebar({ index, currentId, onNew, onSelect, onDelete }: SidebarProps) {
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const outlines = index?.outlines ?? [];

  return (
    <aside className="sidebar" aria-label="Outlines">
      <div className="sidebar-brand">
        <h1>au-outline</h1>
        <span className="brand-rule" aria-hidden="true" />
      </div>
      <button type="button" className="new-outline" aria-label="+ New outline" onClick={() => void onNew()}>
        <Icon name="plus" />
        New outline
      </button>
      {index === null ? (
        <p className="empty">Loading…</p>
      ) : outlines.length === 0 ? (
        <p className="empty">No outlines yet</p>
      ) : (
        <nav aria-label="Outline list">
          <ul className="outline-list">
            {outlines.map((o) => (
              <li key={o.id} className={o.id === currentId ? "outline-item selected" : "outline-item"}>
                <button
                  type="button"
                  className="outline-open"
                  onClick={() => {
                    setConfirmId(null);
                    void onSelect(o.id);
                  }}
                  aria-current={o.id === currentId ? "true" : undefined}
                  title={o.title || "Untitled"}
                >
                  {o.title || "Untitled"}
                </button>
                {confirmId === o.id ? (
                  <button
                    type="button"
                    className="outline-delete confirm"
                    aria-label={`Confirm delete ${o.title || "outline"}`}
                    onClick={() => {
                      setConfirmId(null);
                      void onDelete(o.id);
                    }}
                  >
                    Delete?
                  </button>
                ) : (
                  <button
                    type="button"
                    className="outline-delete"
                    aria-label={`Delete ${o.title || "outline"}`}
                    onClick={() => setConfirmId(o.id)}
                  >
                    <Icon name="close" size={13} />
                  </button>
                )}
              </li>
            ))}
          </ul>
        </nav>
      )}
    </aside>
  );
}
