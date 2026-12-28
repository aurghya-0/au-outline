import { useEffect, useRef, useState } from "react";
import type { PreviewRow } from "../history";
import { previewAtFrontiers, readHistory } from "../history";
import type { HistoryCheckpoint } from "../history";
import type { OutlineStorage } from "../persistence";
import type { OutlineStore } from "../store/outlineStore";
import type { KeyboardEvent } from "react";

interface HistoryModalProps {
  outlineId: string;
  store: OutlineStore;
  storage: OutlineStorage;
  onClose: () => void;
  onRestored: () => void;
}

function formatTime(timestamp: number): string {
  try {
    return new Date(timestamp).toLocaleString();
  } catch {
    return new Date(timestamp).toISOString();
  }
}

export function HistoryModal({ outlineId, store, storage, onClose, onRestored }: HistoryModalProps) {
  const [checkpoints, setCheckpoints] = useState<HistoryCheckpoint[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    return () => {
      if (previous?.isConnected) previous.focus();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void readHistory(storage, outlineId).then((file) => {
      if (cancelled) return;
      const list = [...file.checkpoints].reverse();
      setCheckpoints(list);
      if (list.length > 0) setSelectedId(list[0]!.id);
    });
    return () => {
      cancelled = true;
    };
  }, [outlineId, storage]);

  useEffect(() => {
    if (!checkpoints || selectedId === null) {
      setPreview(null);
      return;
    }
    const checkpoint = checkpoints.find((c) => c.id === selectedId);
    if (!checkpoint) {
      setPreview(null);
      return;
    }
    let cancelled = false;
    setError(null);
    const timer = window.setTimeout(() => {
      try {
        const rows = previewAtFrontiers(store, checkpoint.frontiers);
        if (!cancelled) setPreview(rows);
      } catch {
        if (!cancelled) {
          setPreview([]);
          setError("Could not preview this checkpoint");
        }
      }
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [checkpoints, selectedId, store]);

  const restore = () => {
    if (!checkpoints || selectedId === null) return;
    const checkpoint = checkpoints.find((c) => c.id === selectedId);
    if (!checkpoint) return;
    if (!store.revertToFrontiers(checkpoint.frontiers)) {
      setError("Could not restore this checkpoint");
      return;
    }
    onRestored();
    onClose();
  };

  const onDialogKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key !== "Tab") return;
    const focusables = dialogRef.current?.querySelectorAll<HTMLElement>("button, select");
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
        className="modal history-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Outline history"
        onKeyDown={onDialogKeyDown}
      >
        <h2>History</h2>
        <p className="hint">
          Checkpoints are local to this device. Restoring creates a new undoable version; nothing
          is deleted from history.
        </p>
        {checkpoints === null ? (
          <p className="hint">Loading history…</p>
        ) : checkpoints.length === 0 ? (
          <p className="hint">No checkpoints yet. Edit the outline and save to create one.</p>
        ) : (
          <div className="history-layout">
            <ul className="history-list" aria-label="Checkpoints">
              {checkpoints.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    className={c.id === selectedId ? "history-item selected" : "history-item"}
                    aria-pressed={c.id === selectedId}
                    onClick={() => setSelectedId(c.id)}
                  >
                    <span className="history-label">{c.label}</span>
                    <span className="history-time">{formatTime(c.timestamp)}</span>
                  </button>
                </li>
              ))}
            </ul>
            <div className="history-preview" aria-label="Checkpoint preview">
              {preview === null ? (
                <p className="hint">Loading preview…</p>
              ) : preview.length === 0 ? (
                <p className="hint">Empty outline at this checkpoint</p>
              ) : (
                preview.map((row, i) => (
                  <div
                    key={i}
                    className="history-preview-row"
                    style={{ paddingLeft: row.depth * 18 }}
                  >
                    {row.text || "(empty)"}
                  </div>
                ))
              )}
            </div>
          </div>
        )}
        {error && <p className="error">{error}</p>}
        <div className="modal-actions">
          <button type="button" onClick={onClose}>
            Close
          </button>
          <button
            type="button"
            className="primary"
            disabled={selectedId === null}
            onClick={restore}
          >
            Restore checkpoint
          </button>
        </div>
      </div>
    </div>
  );
}
