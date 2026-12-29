import { useEffect, useRef, useState } from "react";
import type { MutableRefObject, ReactNode } from "react";
import type { OpenedOutline, OutlineIndexFile } from "../persistence";
import type { ScheduledReminder } from "../remindersScheduler";
import type { Theme, ThemePalette } from "../settings";
import type { LiveSession } from "../sync/live";
import { Icon } from "./Icon";
import { OutlineView } from "./OutlineView";
import type { OutlineRevealTarget } from "./OutlineView";
import { Sidebar } from "./Sidebar";

type ExportFormat = "markdown" | "opml" | "json";

interface WebShellProps {
  index: OutlineIndexFile | null;
  session: OpenedOutline["session"] | null;
  title: string;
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
  onOpenPeople: () => void;
  onShare?: () => void;
  onShareNode?: (nodeId: string) => void;
  readOnly?: boolean;
  live?: LiveSession | null;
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
  onOpenPeople,
  onShare,
  onShareNode,
  readOnly = false,
  live = null,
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
  const [moreOpen, setMoreOpen] = useState(false);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const moreRef = useRef<HTMLDivElement | null>(null);
  const mobileMoreRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!moreOpen) return;
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!moreRef.current?.contains(target) && !mobileMoreRef.current?.contains(target)) {
        setMoreOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMoreOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey);
    };
  }, [moreOpen]);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const root = document.documentElement;
    const update = () => {
      if (window.innerWidth > 640) {
        root.style.removeProperty("--app-height");
        return;
      }
      root.style.setProperty("--app-height", `${Math.round(viewport.height)}px`);
    };
    update();
    viewport.addEventListener("resize", update);
    window.addEventListener("resize", update);
    return () => {
      viewport.removeEventListener("resize", update);
      window.removeEventListener("resize", update);
      root.style.removeProperty("--app-height");
    };
  }, []);

  useEffect(() => {
    if (!drawerOpen) return;
    closeButtonRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDrawerOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawerOpen]);

  useEffect(() => {
    const onBack = (event: Event) => {
      if (moreOpen) {
        setMoreOpen(false);
        event.preventDefault();
        return;
      }
      if (drawerOpen) {
        setDrawerOpen(false);
        event.preventDefault();
      }
    };
    window.addEventListener("au-back", onBack);
    return () => window.removeEventListener("au-back", onBack);
  }, [drawerOpen, moreOpen]);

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

  const renderMoreMenu = (mobile: boolean) => (
    <div
      className={`web-more-menu${mobile ? " web-mobile-more-menu" : ""}`}
      aria-label="More actions"
    >
      {mobile && (
        <button
          type="button"
          onClick={() => {
            setMoreOpen(false);
            onSearchAll();
          }}
        >
          <Icon name="search" size={15} />
          <span>Search all outlines</span>
        </button>
      )}
      <button
        type="button"
        onClick={() => {
          setMoreOpen(false);
          onOpenPeople();
        }}
      >
        <Icon name="users" size={15} />
        <span>People</span>
      </button>
      {onShare && (
        <button
          type="button"
          onClick={() => {
            setMoreOpen(false);
            onShare();
          }}
        >
          <Icon name="users" size={15} />
          <span>Share</span>
        </button>
      )}
      <button
        type="button"
        onClick={() => {
          setMoreOpen(false);
          void onOpenHistory();
        }}
      >
        <Icon name="history" size={15} />
        <span>History</span>
      </button>
      <label className="web-more-field">
        <span>Export</span>
        <select
          aria-label="Export outline"
          value=""
          onChange={(event) => {
            const value = event.target.value as ExportFormat | "";
            event.target.value = "";
            setMoreOpen(false);
            if (value) void onExport(value);
          }}
        >
          <option value="">Choose format…</option>
          <option value="markdown">Markdown</option>
          <option value="opml">OPML</option>
          <option value="json">JSON</option>
        </select>
      </label>
      <label className="web-more-field">
        <span>Import</span>
        <select
          aria-label="Import outline"
          value=""
          onChange={(event) => {
            const value = event.target.value as "new" | "append" | "";
            event.target.value = "";
            setMoreOpen(false);
            if (value) void onImport(value);
          }}
        >
          <option value="">Choose source…</option>
          <option value="new">Markdown/OPML as new outline</option>
          <option value="append">Append to open outline</option>
        </select>
      </label>
      {mobile && (
        <>
          <button
            type="button"
            onClick={() => {
              setMoreOpen(false);
              onOpenSettings();
            }}
          >
            <Icon name="settings" size={15} />
            <span>Settings</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setMoreOpen(false);
              void onToggleTheme();
            }}
          >
            <Icon name={theme === "dark" ? "sun" : "moon"} size={15} />
            <span>{theme === "dark" ? "Light mode" : "Dark mode"}</span>
          </button>
        </>
      )}
      <button
        type="button"
        onClick={() => {
          setMoreOpen(false);
          onOpenHelp();
        }}
      >
        <Icon name="help" size={15} />
        <span>Keyboard shortcuts</span>
      </button>
    </div>
  );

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
              readOnly={readOnly}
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
          <button
            type="button"
            className={`web-sync-chip${syncConfigured ? " is-clickable" : ""}`}
            data-testid="sync-status"
            aria-label={`Sync status: ${syncText}`}
            aria-disabled={!syncConfigured || syncStatus?.phase === "syncing" ? "true" : undefined}
            title={syncStatus?.error ?? syncText}
            onClick={() => {
              if (syncConfigured && syncStatus?.phase !== "syncing") void onSyncNow();
            }}
          >
            <Icon
              name={syncStatus?.phase === "offline" ? "sync" : "cloudCheck"}
              size={15}
            />
            <span className="web-sync-chip-text">{syncText}</span>
          </button>
          <button
            type="button"
            className="web-icon-button web-mobile-only"
            aria-label="Find in outline"
            title="Find in outline"
            onClick={() => window.dispatchEvent(new Event("au-find-outline"))}
          >
            <Icon name="search" />
          </button>
          <button
            type="button"
            className="web-icon-button web-theme-button"
            aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
            title={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
            onClick={() => void onToggleTheme()}
          >
            <Icon name={theme === "dark" ? "sun" : "moon"} />
          </button>
          <button
            type="button"
            className="web-icon-button web-settings-button"
            aria-label="Settings"
            title="Account & settings"
            onClick={onOpenSettings}
          >
            <Icon name="settings" />
          </button>
          <div className="web-mobile-more-wrap" ref={mobileMoreRef}>
            <button
              type="button"
              className="web-icon-button web-mobile-only"
              aria-label="More actions"
              aria-expanded={moreOpen}
              aria-haspopup="true"
              title="More actions"
              onClick={() => setMoreOpen((open) => !open)}
            >
              <Icon name="more" />
            </button>
            {moreOpen && renderMoreMenu(true)}
          </div>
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
          aria-label="People"
          onClick={onOpenPeople}
        >
          <Icon name="users" />
          <span>People</span>
        </button>
        <button
          type="button"
          className="web-action web-desktop-only"
          aria-label="History"
          onClick={() => void onOpenHistory()}
        >
          <Icon name="history" />
          <span>History</span>
        </button>
        <span className="select-field web-select web-desktop-only">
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
        <span className="select-field web-select web-desktop-only">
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
        {onShare && (
          <button
            type="button"
            className="web-action"
            aria-label="Share outline"
            onClick={onShare}
          >
            <Icon name="users" />
            <span>Share</span>
          </button>
        )}
        <button
          type="button"
          className="web-action web-desktop-only"
          aria-label="Keyboard shortcuts"
          title="Keyboard shortcuts (F1)"
          onClick={onOpenHelp}
        >
          <Icon name="help" />
          <span className="web-action-label">Shortcuts</span>
        </button>
        <div className="web-more-wrap" ref={moreRef}>
          <button
            type="button"
            className="web-action web-more-button"
            aria-label="More actions"
            aria-expanded={moreOpen}
            aria-haspopup="true"
            title="More actions"
            onClick={() => setMoreOpen((open) => !open)}
          >
            <Icon name="more" />
          </button>
          {moreOpen && renderMoreMenu(false)}
        </div>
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
                readOnly={readOnly}
                live={live}
                onShareNode={onShareNode}
              />
            </>
          ) : (
            <div className="loading">Loading…</div>
          )}
        </main>
      </div>

      {children}
    </div>
  );
}
