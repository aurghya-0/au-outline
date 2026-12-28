import { useEffect, useRef, useState } from "react";
import type { MutableRefObject, ReactNode } from "react";
import type {
  OpenedOutline,
  OutlineIndexFile,
  SaveStatus,
} from "../persistence";
import type { ScheduledReminder } from "../remindersScheduler";
import type { Theme, ThemePalette } from "../settings";
import { Icon } from "./Icon";
import { OutlineView } from "./OutlineView";
import type { OutlineRevealTarget } from "./OutlineView";
import { Sidebar } from "./Sidebar";

type ExportFormat = "markdown" | "opml" | "json";

interface WebShellProps {
  index: OutlineIndexFile | null;
  session: OpenedOutline["session"] | null;
  title: string;
  status: SaveStatus;
  storageError: string | null;
  syncText: string;
  syncStatus: { phase: string; error?: string } | null;
  syncConfigured: boolean;
  theme: Theme;
  palette: ThemePalette;
  onNew: () => void | Promise<void>;
  onSelect: (id: string) => void | Promise<void>;
  onDelete: (id: string) => void | Promise<void>;
  onPalette: (palette: ThemePalette) => void;
  onRename: (value: string) => void;
  onTitleBlur: () => void;
  onFocusEditor: () => void;
  onSearchAll: () => void;
  onOpenHistory: () => void;
  onExport: (format: ExportFormat) => void | Promise<void>;
  onImport: (target: "new" | "append") => void | Promise<void>;
  importInputRef: MutableRefObject<HTMLInputElement | null>;
  onImportFile: (file: File) => void | Promise<void>;
  onSyncNow: () => void | Promise<void>;
  onToggleTheme: () => void | Promise<void>;
  onOpenSettings: () => void;
  onOpenHelp: () => void;
  commitRef: MutableRefObject<(() => void) | null>;
  focusRef: MutableRefObject<(() => void) | null>;
  pendingReveal: OutlineRevealTarget | null;
  onClearReveal: () => void;
  onFlushSave: () => void;
  onReminder: (reminder: ScheduledReminder) => void;
  onRemoteMergeConflict?: () => void | Promise<void>;
  children?: ReactNode;
}

export function WebShell({
  index,
  session,
  title,
  status,
  storageError,
  syncText,
  syncStatus,
  syncConfigured,
  theme,
  palette,
  onNew,
  onSelect,
  onDelete,
  onPalette,
  onRename,
  onTitleBlur,
  onFocusEditor,
  onSearchAll,
  onOpenHistory,
  onExport,
  onImport,
  importInputRef,
  onImportFile,
  onSyncNow,
  onToggleTheme,
  onOpenSettings,
  onOpenHelp,
  commitRef,
  focusRef,
  pendingReveal,
  onClearReveal,
  onFlushSave,
  onReminder,
  onRemoteMergeConflict,
  children,
}: WebShellProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!drawerOpen) return;
    closeButtonRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDrawerOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawerOpen]);

  const selectOutline = async (id: string) => {
    setDrawerOpen(false);
    await onSelect(id);
  };
  const createOutline = async () => {
    setDrawerOpen(false);
    await onNew();
  };
  const deleteOutline = async (id: string) => {
    await onDelete(id);
  };

  const storageText = storageError
    ? `Storage error: ${storageError}`
    : status === "saving"
      ? "Saving…"
      : status === "error"
        ? "Save failed — retrying"
        : "Saved locally";

  return (
    <div className={`web-app${drawerOpen ? " drawer-open" : ""}`}>
      <header className="web-header">
        <div className="web-header-main">
          <button
            type="button"
            className="web-menu-button"
            aria-label="Outlines"
            aria-expanded={drawerOpen}
            onClick={() => setDrawerOpen((open) => !open)}
          >
            <Icon name="menu" />
          </button>
          <span className="web-brand">au-outline</span>
          {session && (
            <input
              className="title-input web-title-input"
              aria-label="Outline title"
              value={title}
              spellCheck={false}
              onChange={(event) => onRename(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  event.currentTarget.blur();
                  onFocusEditor();
                }
              }}
              onBlur={onTitleBlur}
            />
          )}
        </div>
        <div className="web-header-actions">
          <span className="web-sync-chip" title={syncStatus?.error ?? undefined}>
            {syncText}
          </span>
          <button
            type="button"
            className="web-icon-button"
            aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
            title={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
            onClick={() => void onToggleTheme()}
          >
            <Icon name={theme === "dark" ? "sun" : "moon"} />
          </button>
          <button
            type="button"
            className="web-icon-button"
            aria-label="Settings"
            title="Account & settings"
            onClick={onOpenSettings}
          >
            <Icon name="settings" />
          </button>
        </div>
      </header>

      <div className="web-toolbar" role="toolbar" aria-label="Outline actions">
        <button
          type="button"
          className="web-action"
          aria-label="Search all outlines"
          onClick={onSearchAll}
        >
          <Icon name="search" />
          <span className="web-action-label">Search all</span>
        </button>
        <button
          type="button"
          className="web-action"
          aria-label="History"
          onClick={() => void onOpenHistory()}
        >
          <Icon name="history" />
          <span>History</span>
        </button>
        <span className="select-field web-select">
          <select
            className="export-select"
            aria-label="Export outline"
            value=""
            onChange={(event) => {
              const value = event.target.value as ExportFormat | "";
              event.target.value = "";
              if (value) void onExport(value);
            }}
          >
            <option value="">Export…</option>
            <option value="markdown">Markdown</option>
            <option value="opml">OPML</option>
            <option value="json">JSON</option>
          </select>
          <Icon name="chevronDown" size={12} />
        </span>
        <span className="select-field web-select">
          <select
            className="export-select"
            aria-label="Import outline"
            value=""
            onChange={(event) => {
              const value = event.target.value as "new" | "append" | "";
              event.target.value = "";
              if (value) void onImport(value);
            }}
          >
            <option value="">Import…</option>
            <option value="new">Markdown/OPML as new outline</option>
            <option value="append">Append to open outline</option>
          </select>
          <Icon name="chevronDown" size={12} />
        </span>
        <button
          type="button"
          className="web-action"
          aria-label="Sync now"
          disabled={!syncConfigured || syncStatus?.phase === "syncing"}
          onClick={() => void onSyncNow()}
        >
          <Icon name="sync" />
          <span>Sync now</span>
        </button>
        <button
          type="button"
          className="web-action"
          aria-label="Keyboard shortcuts"
          title="Keyboard shortcuts (F1)"
          onClick={onOpenHelp}
        >
          <Icon name="help" />
          <span className="web-action-label">Shortcuts</span>
        </button>
      </div>

      <div className="web-workspace">
        <div className="web-drawer-backdrop" aria-hidden="true" onClick={() => setDrawerOpen(false)} />
        <div className={`web-sidebar${drawerOpen ? " open" : ""}`}>
          <div className="web-sidebar-head">
            <span>Outlines</span>
            <button
              ref={closeButtonRef}
              type="button"
              className="web-drawer-close"
              aria-label="Close outlines"
              onClick={() => setDrawerOpen(false)}
            >
              Close
            </button>
          </div>
          <Sidebar
            index={index}
            currentId={session?.id ?? null}
            onNew={createOutline}
            onSelect={selectOutline}
            onDelete={deleteOutline}
            palette={palette}
            onPalette={onPalette}
          />
        </div>

        <main className="web-main">
          {session ? (
            <>
              <input
                ref={importInputRef}
                type="file"
                accept=".md,.markdown,.opml,.xml,text/markdown,text/xml"
                aria-label="Import file"
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) void onImportFile(file);
                }}
              />
              <OutlineView
                key={session.id}
                store={session.store}
                outlineId={session.id}
                outlineTitle={title}
                commitRef={commitRef}
                focusRef={focusRef}
                reveal={pendingReveal?.outlineId === session.id ? pendingReveal : null}
                onRevealHandled={onClearReveal}
                onFlushSave={onFlushSave}
                onReminder={onReminder}
                onRemoteMergeConflict={onRemoteMergeConflict}
              />
            </>
          ) : (
            <div className="loading">Loading…</div>
          )}
        </main>
      </div>

      <footer className="status web-status" role="status" aria-live="polite">
        <span className="storage-status">{storageText}</span>
        {" · "}
        <span className="sync-status" data-testid="sync-status" title={syncStatus?.error ?? undefined}>
          {syncText}
        </span>
      </footer>
      {children}
    </div>
  );
}
