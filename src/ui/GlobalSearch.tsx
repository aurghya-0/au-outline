import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import type { GlobalSearchHit, GlobalSearchIndex } from "../search/globalSearch";

interface GlobalSearchProps {
  index: GlobalSearchIndex;
  onSelect: (hit: GlobalSearchHit) => void;
  onClose: () => void;
}

function MarkedText({ text, index, length }: { text: string; index: number; length: number }) {
  if (index < 0 || length <= 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, index)}
      <mark>{text.slice(index, index + length)}</mark>
      {text.slice(index + length)}
    </>
  );
}

export function GlobalSearch({ index, onSelect, onClose }: GlobalSearchProps) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<GlobalSearchHit[]>([]);
  const [active, setActive] = useState(0);
  const [searching, setSearching] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    inputRef.current?.focus();
    return () => {
      if (previous?.isConnected) previous.focus();
    };
  }, []);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setHits([]);
      setSearching(false);
      setActive(0);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(() => {
      void index
        .search(q)
        .then((results) => {
          if (cancelled) return;
          setHits(results);
          setSearching(false);
          setActive(0);
        })
        .catch(() => {
          if (cancelled) return;
          setHits([]);
          setSearching(false);
        });
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [index, query]);

  const onInputKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => (hits.length > 0 ? (i + 1) % hits.length : 0));
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => (hits.length > 0 ? (i - 1 + hits.length) % hits.length : 0));
      return;
    }
    if (e.key === "Enter") {
      const hit = hits[active] ?? hits[0];
      if (hit) {
        e.preventDefault();
        onSelect(hit);
      }
    }
  };

  const onDialogKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key !== "Tab") return;
    const focusables = dialogRef.current?.querySelectorAll<HTMLElement>("input, button");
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
        className="modal global-search-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Search all outlines"
        onKeyDown={onDialogKeyDown}
      >
        <h2>Search all outlines</h2>
        <input
          ref={inputRef}
          className="search-input"
          type="text"
          aria-label="Search all outlines input"
          placeholder="Search all outlines… (tag:work has:reminder)"
          spellCheck={false}
          autoComplete="off"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onInputKeyDown}
        />
        <div className="global-search-results" role="listbox" aria-label="Search results">
          {searching && <p className="hint">Searching…</p>}
          {!searching && query.trim() !== "" && hits.length === 0 && (
            <p className="hint">No matches</p>
          )}
          {hits.map((hit, i) => (
            <button
              key={`${hit.outlineId}:${hit.nodeId}`}
              type="button"
              role="option"
              aria-selected={i === active}
              className={`global-search-hit${i === active ? " active" : ""}`}
              onMouseEnter={() => setActive(i)}
              onClick={() => onSelect(hit)}
            >
              <span className="hit-outline">{hit.outlineTitle || "Untitled"}</span>
              {hit.breadcrumb.length > 0 && (
                <span className="hit-breadcrumb">{hit.breadcrumb.join(" › ")}</span>
              )}
              <span className="hit-text" style={{ paddingLeft: hit.depth * 10 }}>
                <MarkedText text={hit.text} index={hit.matchIndex} length={hit.matchLength} />
              </span>
            </button>
          ))}
        </div>
        <div className="modal-actions">
          <button type="button" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
