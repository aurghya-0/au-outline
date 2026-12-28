import { useState } from "react";
import type { OutlineIndexFile } from "../persistence";
import { THEME_PALETTES } from "../settings";
import type { ThemePalette } from "../settings";
import { Icon } from "./Icon";

interface SidebarProps {
  index: OutlineIndexFile | null;
  currentId: string | null;
  onNew: () => void | Promise<void>;
  onSelect: (id: string) => void | Promise<void>;
  onDelete: (id: string) => void | Promise<void>;
  palette: ThemePalette;
  onPalette: (palette: ThemePalette) => void;
}

export function Sidebar({ index, currentId, onNew, onSelect, onDelete, palette, onPalette }: SidebarProps) {
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const outlines = index?.outlines ?? [];

  return (
    <aside className="sidebar" aria-label="Outlines">
      <div className="sidebar-masthead">
        <span className="sidebar-emblem" aria-hidden="true" />
        <h1>au-outline</h1>
      </div>

      <button type="button" className="new-outline" aria-label="+ New outline" onClick={() => void onNew()}>
        <Icon name="plus" size={14} />
        <span>New outline</span>
      </button>

      <div className="sidebar-index">
        <div className="sidebar-section-head">
          <span className="sidebar-section-title">Index</span>
          <span className="sidebar-count">{String(outlines.length).padStart(2, "0")}</span>
        </div>
        {index === null ? (
          <p className="sidebar-empty">Loading…</p>
        ) : outlines.length === 0 ? (
          <p className="sidebar-empty">No outlines yet</p>
        ) : (
          <nav aria-label="Outline list">
            <ul className="outline-list">
              {outlines.map((o, i) => (
                <li key={o.id} className={o.id === currentId ? "outline-item selected" : "outline-item"}>
                  <span className="outline-index" aria-hidden="true">
                    {String(i + 1).padStart(2, "0")}
                  </span>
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
      </div>

      <div className="sidebar-footer">
        <span className="sidebar-footer-label">Palette</span>
        <div className="sidebar-palettes" role="group" aria-label="Color palette">
          {THEME_PALETTES.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`sidebar-palette${palette === item.id ? " active" : ""}`}
              aria-label={`Use ${item.label.toLowerCase()} palette`}
              aria-pressed={palette === item.id}
              title={`${item.label} palette`}
              onClick={() => onPalette(item.id)}
            >
              <span className="palette-swatch" data-palette={item.id} aria-hidden="true" />
            </button>
          ))}
        </div>
      </div>
    </aside>
  );
}
