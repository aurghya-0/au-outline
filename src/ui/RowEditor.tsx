import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ClipboardEvent, KeyboardEvent } from "react";
import { SUBTREE_MIME } from "../model/clipboard";
import { clampOffset, diffText } from "../model/diff";
import type { NodeId } from "../model/types";
import type { OutlineStore } from "../store/outlineStore";

export interface CaretRequest {
  id: NodeId;
  offset?: number;
  column?: number;
}

export interface EditorApi {
  commit(): void;
  applyCaret(caret: { offset?: number; column?: number }): void;
}

const COMMIT_DEBOUNCE_MS = 300;

interface RowEditorProps {
  store: OutlineStore;
  id: NodeId;
  caretRef: { current: CaretRequest | null };
  apiRef: { current: EditorApi | null };
  onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>, id: NodeId) => void;
  onBlur: () => void;
  onCopyNode: (e: ClipboardEvent<HTMLTextAreaElement>, id: NodeId) => void;
  onCutNode: (e: ClipboardEvent<HTMLTextAreaElement>, id: NodeId) => void;
  onPasteNode: (e: ClipboardEvent<HTMLTextAreaElement>, id: NodeId) => void;
}

/**
 * The one focused row editor. Keeps a local text buffer while typing and commits
 * it to the store as a single splice (debounced), so one typing burst is one undo
 * step. IME composition is never committed until compositionend.
 */
export function RowEditor({
  store,
  id,
  caretRef,
  apiRef,
  onKeyDown,
  onBlur,
  onCopyNode,
  onCutNode,
  onPasteNode,
}: RowEditorProps) {
  const subscribe = useCallback((cb: () => void) => store.subscribeNode(id, cb), [store, id]);
  const text = useSyncExternalStore(subscribe, () => store.getText(id));
  const [value, setValue] = useState(text);
  const valueRef = useRef(value);
  const dirtyRef = useRef(false);
  const composingRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const taRef = useRef<HTMLTextAreaElement | null>(null);

  const autoGrow = useCallback(() => {
    const el = taRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, []);

  const commit = useCallback(() => {
    clearTimeout(timerRef.current ?? undefined);
    timerRef.current = null;
    if (!dirtyRef.current) return;
    dirtyRef.current = false;
    store.setText(id, valueRef.current);
  }, [store, id]);

  // External text changes (undo/redo, remote edits) flow into the local buffer
  // only when the user has no pending edit and is not composing.
  useEffect(() => {
    if (composingRef.current || dirtyRef.current) return;
    if (text === valueRef.current) return;
    const el = taRef.current;
    const prevCaret = el ? el.selectionStart : 0;
    const edit = diffText(valueRef.current, text);
    valueRef.current = text;
    setValue(text);
    if (el && edit) {
      let next = prevCaret;
      if (edit.index < prevCaret) next = prevCaret + edit.insert.length - edit.deleteCount;
      next = clampOffset(text, Math.max(0, next));
      queueMicrotask(() => {
        if (taRef.current === el) el.setSelectionRange(next, next);
      });
    }
  }, [text]);

  useLayoutEffect(() => {
    const el = taRef.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    const req = caretRef.current;
    let pos: number;
    if (req && req.id === id) {
      // Deliberately not cleared: StrictMode re-runs this effect on mount and
      // must apply the same requested caret again instead of falling back to end.
      if (req.offset !== undefined) pos = req.offset;
      else if (req.column !== undefined) pos = req.column;
      else pos = valueRef.current.length;
    } else {
      pos = valueRef.current.length;
    }
    pos = clampOffset(valueRef.current, pos);
    el.setSelectionRange(pos, pos);
    autoGrow();
    // Mount-only: the editor is keyed by node id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  useEffect(() => {
    apiRef.current = {
      commit,
      applyCaret: ({ offset, column }) => {
        const el = taRef.current;
        if (!el) return;
        let pos = offset ?? column ?? valueRef.current.length;
        if (offset === undefined && column !== undefined) pos = Math.min(column, valueRef.current.length);
        pos = clampOffset(valueRef.current, pos);
        el.focus({ preventScroll: true });
        el.setSelectionRange(pos, pos);
      },
    };
    return () => {
      if (apiRef.current?.commit === commit) apiRef.current = null;
      commit();
    };
  }, [apiRef, commit]);

  useLayoutEffect(() => {
    autoGrow();
  }, [value, autoGrow]);

  const scheduleCommit = () => {
    clearTimeout(timerRef.current ?? undefined);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      commit();
    }, COMMIT_DEBOUNCE_MS);
  };

  const handleChange = (e: { currentTarget: HTMLTextAreaElement }) => {
    // Chromium can emit an empty input when a dragged row's DOM node moves after
    // dragstart blurred this textarea; ignore events while it is not focused.
    if (document.activeElement !== e.currentTarget) return;
    const next = e.currentTarget.value;
    valueRef.current = next;
    setValue(next);
    dirtyRef.current = true;
    if (!composingRef.current) scheduleCommit();
  };

  const handleCopy = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget;
    if (el.selectionStart !== el.selectionEnd) return; // partial selection copies as plain text
    commit();
    onCopyNode(e, id);
  };

  const handleCut = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget;
    if (el.selectionStart !== el.selectionEnd) return;
    commit();
    onCutNode(e, id);
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const dt = e.clipboardData;
    if (!dt) return;
    const hasSubtree = dt.getData(SUBTREE_MIME) !== "";
    const plain = dt.getData("text/plain");
    if (!hasSubtree && !plain.includes("\n")) return; // single-line text pastes natively
    e.preventDefault();
    commit();
    onPasteNode(e, id);
  };

  return (
    <textarea
      ref={taRef}
      className="row-textarea"
      aria-label="Outline item"
      rows={1}
      spellCheck
      value={value}
      onChange={handleChange}
      onKeyDown={(e) => onKeyDown(e, id)}
      onBlur={() => {
        commit();
        onBlur();
      }}
      onCompositionStart={() => {
        composingRef.current = true;
      }}
      onCompositionEnd={(e) => {
        composingRef.current = false;
        handleChange(e);
      }}
      onCopy={handleCopy}
      onCut={handleCut}
      onPaste={handlePaste}
    />
  );
}
