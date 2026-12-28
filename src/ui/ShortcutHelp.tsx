import { useEffect, useRef } from "react";
import type { KeyboardEvent } from "react";

interface ShortcutHelpProps {
  onClose: () => void;
}

const SHORTCUTS: Array<{ keys: string; action: string }> = [
  { keys: "Enter", action: "New sibling below; split the row at the caret if mid-text" },
  { keys: "Shift+Enter", action: "Insert a newline inside the row" },
  { keys: "Tab / Shift+Tab", action: "Indent under the previous sibling / outdent" },
  { keys: "Alt+Shift+↑ / ↓ (Cmd+Shift on mac)", action: "Move the row up or down among siblings" },
  { keys: "Ctrl/Cmd+Enter", action: "Collapse or expand the row" },
  { keys: "Ctrl/Cmd+Shift+Enter", action: "Toggle checkbox (creates an unchecked task if absent)" },
  { keys: "Shift+↑/↓, Shift+click", action: "Select a range of rows for bulk actions" },
  { keys: "Shift+Tab / Tab over a range", action: "Bulk outdent / indent selected rows" },
  { keys: "Alt/Cmd+Shift+↑/↓ over a range", action: "Bulk move selected rows" },
  { keys: "Drag ⠿ handle", action: "Move a row or selected range before / after / inside another row" },
  { keys: "Click date/time pill", action: "Edit that date, time or reminder in a date/time dialog" },
  { keys: "Ctrl/Cmd+] / [", action: "Open the focused row as a page / go up one page" },
  { keys: "Ctrl/Cmd+Shift+Backspace", action: "Delete the row (clears text first if it has children)" },
  { keys: "Backspace at row start", action: "Merge into the previous row, or clear the first row" },
  { keys: "↑ / ↓", action: "Move between rows at the remembered column" },
  { keys: "Ctrl/Cmd+Home / End", action: "Jump to the first / last row" },
  { keys: "Ctrl/Cmd+Z / Shift+Z, Ctrl+Y", action: "Undo / redo" },
  { keys: "Ctrl/Cmd+C / X / V", action: "Copy, cut or paste a subtree when no text is selected" },
  { keys: "Ctrl/Cmd+F", action: "Search in the open outline" },
  { keys: "Ctrl/Cmd+Shift+F", action: "Search across all outlines" },
  { keys: "((id|alias))", action: "Inline mirror link to another row (rendered on blur)" },
  { keys: "#tag", action: "Tag a row; search with tag:name" },
  { keys: "$...$ or \\(...\\)", action: "Inline TeX math via MathJax (rendered on blur)" },
  { keys: "$$...$$ or \\[...\\]", action: "Display TeX math via MathJax (rendered on blur)" },
  { keys: "Topbar History", action: "View checkpoints, preview, and restore an earlier version" },
  { keys: "Enter (outline title)", action: "Confirm the title and move focus into the outline" },
  { keys: "F1", action: "Show this shortcut help" },
  { keys: "Esc", action: "Close search or a dialog" },
];

export function ShortcutHelp({ onClose }: ShortcutHelpProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    return () => {
      if (previous?.isConnected) previous.focus();
    };
  }, []);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key !== "Tab") return;
    const focusables = dialogRef.current?.querySelectorAll<HTMLElement>("button, [href]");
    if (!focusables || focusables.length === 0) return;
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="modal shortcut-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcuts-title"
        onKeyDown={onKeyDown}
      >
        <h2 id="shortcuts-title">Keyboard shortcuts</h2>
        <dl className="shortcut-list">
          {SHORTCUTS.map((item) => (
            <div key={item.keys} className="shortcut-row">
              <dt>
                <kbd>{item.keys}</kbd>
              </dt>
              <dd>{item.action}</dd>
            </div>
          ))}
        </dl>
        <div className="modal-actions">
          <button ref={closeRef} type="button" className="primary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
