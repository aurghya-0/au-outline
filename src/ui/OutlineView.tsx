import { useVirtualizer } from "@tanstack/react-virtual";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ClipboardEvent, KeyboardEvent } from "react";
import { SUBTREE_MIME } from "../model/clipboard";
import type { NodeId } from "../model/types";
import type { OutlineStore } from "../store/outlineStore";
import { RowEditor } from "./RowEditor";
import type { CaretRequest, EditorApi } from "./RowEditor";

interface OutlineViewProps {
  store: OutlineStore;
  onFlushSave: () => void;
}

function RowText({
  store,
  id,
  onFocus,
}: {
  store: OutlineStore;
  id: NodeId;
  onFocus: () => void;
}) {
  const subscribe = useCallback((cb: () => void) => store.subscribeNode(id, cb), [store, id]);
  const text = useSyncExternalStore(subscribe, () => store.getText(id));
  return (
    <div
      className="row-text"
      onMouseDown={(e) => {
        e.preventDefault();
        onFocus();
      }}
    >
      {text}
    </div>
  );
}

export function OutlineView({ store, onFlushSave }: OutlineViewProps) {
  const subscribeStructure = useCallback((cb: () => void) => store.subscribeStructure(cb), [store]);
  const structVersion = useSyncExternalStore(subscribeStructure, () => store.structureVersion());

  const [focusedId, setFocusedId] = useState<NodeId | null>(null);
  const focusedIdRef = useRef<NodeId | null>(null);
  const caretRef = useRef<CaretRequest | null>(null);
  const apiRef = useRef<EditorApi | null>(null);
  const columnRef = useRef<number | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);

  const rows = store.rows();
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => viewportRef.current,
    estimateSize: () => 28,
    overscan: 8,
    getItemKey: (index) => rows[index]?.id ?? index,
  });

  const focusNode = useCallback((id: NodeId, caret?: { offset?: number; column?: number }) => {
    columnRef.current = caret?.column ?? null;
    if (focusedIdRef.current === id && apiRef.current) {
      apiRef.current.applyCaret(caret ?? {});
      return;
    }
    caretRef.current = { id, ...(caret ?? {}) };
    focusedIdRef.current = id;
    setFocusedId(id);
  }, []);

  const zoomInto = useCallback(
    (id: NodeId) => {
      apiRef.current?.commit();
      store.setZoom(id);
      focusNode(id, { offset: store.getText(id).length });
    },
    [store, focusNode],
  );

  const zoomOut = useCallback(() => {
    apiRef.current?.commit();
    const z = store.zoomRootId;
    if (z === null) return;
    const node = store.state.nodes.get(z);
    const parentId =
      node && node.parentId !== null && store.state.isLive(node.parentId) ? node.parentId : null;
    store.setZoom(parentId);
    focusNode(parentId ?? z, { offset: store.getText(parentId ?? z).length });
  }, [store, focusNode]);

  const deleteNodeFocused = useCallback(
    (id: NodeId) => {
      const before = store.rows();
      const idx = before.findIndex((r) => r.id === id);
      if (!store.deleteForward(id)) return;
      if (store.state.isLive(id)) {
        focusNode(id, { offset: 0 });
        return;
      }
      const after = store.rows();
      if (after.length === 0) {
        focusedIdRef.current = null;
        setFocusedId(null);
        return;
      }
      const next = after[Math.min(idx < 0 ? 0 : idx, after.length - 1)];
      focusNode(next.id, { offset: store.getText(next.id).length });
    },
    [store, focusNode],
  );

  const copyNode = useCallback(
    (e: ClipboardEvent<HTMLTextAreaElement>, id: NodeId) => {
      e.preventDefault();
      e.clipboardData.setData(SUBTREE_MIME, store.subtreeJson([id]));
      e.clipboardData.setData("text/plain", store.markdown([id]));
    },
    [store],
  );

  const removeSubtreeAndFocus = useCallback(
    (id: NodeId) => {
      const before = store.rows();
      const idx = before.findIndex((r) => r.id === id);
      if (!store.removeSubtree(id)) return;
      const after = store.rows();
      if (after.length === 0) {
        focusedIdRef.current = null;
        setFocusedId(null);
        return;
      }
      const next = after[Math.min(idx < 0 ? 0 : idx, after.length - 1)];
      focusNode(next.id, { offset: store.getText(next.id).length });
    },
    [store, focusNode],
  );

  const cutNode = useCallback(
    (e: ClipboardEvent<HTMLTextAreaElement>, id: NodeId) => {
      copyNode(e, id);
      removeSubtreeAndFocus(id);
    },
    [copyNode, removeSubtreeAndFocus],
  );

  const pasteNode = useCallback(
    (e: ClipboardEvent<HTMLTextAreaElement>, id: NodeId) => {
      const dt = e.clipboardData;
      if (!dt) return;
      const node = store.state.liveNode(id);
      if (!node) return;
      const parentId = store.liveParentOf(node);
      const json = dt.getData(SUBTREE_MIME);
      const plain = dt.getData("text/plain");
      let ids: NodeId[];
      if (json !== "") {
        const parsed = store.pasteSubtreeJson(parentId, id, json);
        ids = parsed ?? store.pastePlainText(parentId, id, plain);
      } else {
        ids = store.pastePlainText(parentId, id, plain);
      }
      if (ids.length > 0) focusNode(ids[0], { offset: 0 });
    },
    [store, focusNode],
  );

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>, id: NodeId) => {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      const el = e.currentTarget;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key;
      const flush = () => apiRef.current?.commit();

      if (mod && key.toLowerCase() === "z") {
        e.preventDefault();
        flush();
        if (e.shiftKey) store.redo();
        else store.undo();
        return;
      }
      if (mod && key.toLowerCase() === "y") {
        e.preventDefault();
        flush();
        store.redo();
        return;
      }
      if (mod && key === "Enter") {
        e.preventDefault();
        flush();
        store.toggleCollapse(id);
        return;
      }
      if (mod && (key === "]" || key === "[")) {
        e.preventDefault();
        flush();
        if (key === "]") zoomInto(id);
        else zoomOut();
        return;
      }
      if (mod && e.shiftKey && key === "Backspace") {
        e.preventDefault();
        flush();
        deleteNodeFocused(id);
        return;
      }
      if (key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        flush();
        const offset = el.selectionStart;
        const newId = store.splitNode(id, offset);
        if (newId) focusNode(newId, { offset: 0 });
        else focusNode(id, { offset });
        return;
      }
      if (key === "Tab") {
        e.preventDefault();
        flush();
        if (e.shiftKey) store.outdent(id);
        else store.indent(id);
        return;
      }
      if (e.altKey && e.shiftKey && (key === "ArrowUp" || key === "ArrowDown")) {
        e.preventDefault();
        flush();
        if (key === "ArrowUp") store.moveUp(id);
        else store.moveDown(id);
        return;
      }
      if (key === "Backspace" && el.selectionStart === 0 && el.selectionEnd === 0) {
        e.preventDefault();
        flush();
        const res = store.backspaceAtStart(id);
        if (res) focusNode(res.targetId, { offset: res.offset });
        return;
      }
      if ((key === "ArrowUp" || key === "ArrowDown") && el.selectionStart === el.selectionEnd) {
        const up = key === "ArrowUp";
        const pos = el.selectionStart;
        const before = el.value.slice(0, pos);
        const after = el.value.slice(pos);
        if (up && before.includes("\n")) return;
        if (!up && after.includes("\n")) return;
        const currentRows = store.rows();
        const idx = currentRows.findIndex((r) => r.id === id);
        const target = idx >= 0 ? currentRows[idx + (up ? -1 : 1)] : undefined;
        if (!target) return;
        e.preventDefault();
        const lineColumn = pos - (before.lastIndexOf("\n") + 1);
        const column = columnRef.current ?? lineColumn;
        columnRef.current = column;
        flush();
        focusNode(target.id, { column: Math.min(column, store.getText(target.id).length) });
        return;
      }
      if (mod && key === "Home") {
        e.preventDefault();
        flush();
        const first = store.rows()[0];
        if (first) focusNode(first.id, { offset: 0 });
        return;
      }
      if (mod && key === "End") {
        e.preventDefault();
        flush();
        const last = store.rows().at(-1);
        if (last) focusNode(last.id, { offset: store.getText(last.id).length });
        return;
      }
    },
    [store, focusNode, zoomInto, zoomOut, deleteNodeFocused],
  );

  // Keep the focused row rendered and scrolled into view.
  useEffect(() => {
    if (focusedId === null) return;
    const idx = store.rows().findIndex((r) => r.id === focusedId);
    if (idx >= 0) virtualizer.scrollToIndex(idx, { align: "auto" });
  }, [focusedId, structVersion, store, virtualizer]);

  // Drop a dead zoom root and refocus when the focused row disappears.
  useEffect(() => {
    if (store.zoomRootId !== null && !store.state.isLive(store.zoomRootId)) {
      store.setZoom(null);
      return;
    }
    const currentRows = store.rows();
    if (currentRows.length === 0) {
      if (focusedId !== null) {
        focusedIdRef.current = null;
        setFocusedId(null);
      }
      return;
    }
    if (focusedId === null || !currentRows.some((r) => r.id === focusedId)) {
      const target = currentRows[0];
      focusNode(target.id, { offset: store.getText(target.id).length });
    }
  }, [structVersion, focusedId, store, focusNode]);

  const createFirstNode = () => {
    if (store.zoomRootId !== null && !store.state.isLive(store.zoomRootId)) store.setZoom(null);
    const id = store.insertNode({ parentId: null, text: "" });
    if (id) focusNode(id, { offset: 0 });
  };

  return (
    <div className="outline-view">
      {store.zoomRootId !== null && (
        <div className="zoom-bar">
          <span className="zoom-label">
            Zoomed: {store.getText(store.zoomRootId) || "(empty)"}
          </span>
          <button type="button" onClick={zoomOut}>
            Zoom out (Ctrl+[)
          </button>
        </div>
      )}
      {rows.length === 0 ? (
        <div
          className="outline-empty"
          role="button"
          tabIndex={0}
          onMouseDown={(e) => {
            e.preventDefault();
            createFirstNode();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              createFirstNode();
            }
          }}
        >
          <p>Empty outline</p>
          <p className="hint">Click here or press Enter to add the first item</p>
        </div>
      ) : (
        <div ref={viewportRef} className="outline-scroll">
          <div className="outline-canvas" style={{ height: `${virtualizer.getTotalSize()}px` }}>
            {virtualizer.getVirtualItems().map((vi) => {
              const row = rows[vi.index];
              if (!row) return null;
              const focused = row.id === focusedId;
              return (
                <div
                  key={row.id}
                  data-index={vi.index}
                  ref={virtualizer.measureElement}
                  className="row-wrap"
                  style={{ transform: `translateY(${vi.start}px)` }}
                >
                  <div
                    className={focused ? "row focused" : "row"}
                    data-depth={row.depth}
                    data-testid="outline-row"
                    style={{ paddingLeft: 8 + row.depth * 20 }}
                  >
                    {row.hasChildren ? (
                      <button
                        type="button"
                        className="triangle"
                        aria-expanded={!row.collapsed}
                        aria-label={row.collapsed ? "Expand" : "Collapse"}
                        onClick={() => {
                          if (row.id === focusedId) apiRef.current?.commit();
                          store.toggleCollapse(row.id);
                          // Keep keyboard editing alive after clicking the triangle.
                          requestAnimationFrame(() => apiRef.current?.applyCaret({}));
                        }}
                      >
                        {row.collapsed ? "▸" : "▾"}
                      </button>
                    ) : (
                      <span className="triangle-spacer" aria-hidden="true" />
                    )}
                    <button
                      type="button"
                      className="bullet"
                      aria-label="Zoom into item"
                      title="Zoom in"
                      onClick={() => zoomInto(row.id)}
                    >
                      •
                    </button>
                    {focused ? (
                      <RowEditor
                        key={row.id}
                        store={store}
                        id={row.id}
                        caretRef={caretRef}
                        apiRef={apiRef}
                        onKeyDown={handleKeyDown}
                        onBlur={onFlushSave}
                        onCopyNode={copyNode}
                        onCutNode={cutNode}
                        onPasteNode={pasteNode}
                      />
                    ) : (
                      <RowText
                        store={store}
                        id={row.id}
                        onFocus={() => focusNode(row.id, { offset: store.getText(row.id).length })}
                      />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
