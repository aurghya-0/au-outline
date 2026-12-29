import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ClipboardEvent, KeyboardEvent } from "react";
import { parseCheckboxPrefix, splitCheckboxText } from "../model/checkbox";
import { SUBTREE_MIME } from "../model/clipboard";
import { clampOffset, diffText } from "../model/diff";
import { encodeMention } from "../model/mentions";
import { mergeRemoteText } from "../model/textMerge";
import type { Person } from "../model/people";
import type { NodeId } from "../model/types";
import { usePeopleUi } from "../people/context";
import type { OutlineStore } from "../store/outlineStore";
import type { LivePeer } from "../sync/live";
import { useMentionPicker } from "./MentionPicker";
import { RemoteEditorCursors } from "./RemoteCursors";
import { TaskCheckbox } from "./TaskCheckbox";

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
  onToggleCheckbox: () => void;
  onRemoteMergeConflict?: () => void | Promise<void>;
  readOnly?: boolean;
  remotePeers?: LivePeer[];
  onSelectionChange?: (anchor: number, focus: number) => void;
}

const NO_PEERS: LivePeer[] = [];

/**
 * The one focused row editor. Keeps full source text (including a leading
 * Markdown checkbox marker) in a local debounced buffer while showing only the
 * body next to the rendered checkbox, so a task stays a checkbox while editing.
 * Carets/offsets between the outline and textarea stay in full-text coordinates.
 * IME composition is never committed until compositionend.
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
  onToggleCheckbox,
  onRemoteMergeConflict,
  readOnly = false,
  remotePeers = NO_PEERS,
  onSelectionChange,
}: RowEditorProps) {
  const subscribe = useCallback((cb: () => void) => store.subscribeNode(id, cb), [store, id]);
  const text = useSyncExternalStore(subscribe, () => store.getText(id));
  const [value, setValue] = useState(text);
  const valueRef = useRef(value);
  const baseRef = useRef(text);
  const dirtyRef = useRef(false);
  const composingRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  const pendingCaretRef = useRef<number | null>(null);
  const [caret, setCaret] = useState(0);
  const [composing, setComposing] = useState(false);
  const peopleUi = usePeopleUi();
  const display = splitCheckboxText(value);
  const displayValue = display.body;

  const autoGrow = useCallback(() => {
    const el = taRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, []);

  const reportSelection = useCallback(() => {
    const el = taRef.current;
    if (!el) return;
    const split = splitCheckboxText(valueRef.current);
    const prefixLen = split.prefix.length;
    setCaret(clampOffset(split.body, el.selectionStart));
    onSelectionChange?.(prefixLen + el.selectionStart, prefixLen + el.selectionEnd);
  }, [onSelectionChange]);

  const commit = useCallback(() => {
    clearTimeout(timerRef.current ?? undefined);
    timerRef.current = null;
    if (readOnly) {
      dirtyRef.current = false;
      return;
    }
    if (!dirtyRef.current) return;
    dirtyRef.current = false;
    const local = valueRef.current;
    const current = store.getText(id);
    const remoteChanged = current !== baseRef.current;
    const merged = remoteChanged ? mergeRemoteText(baseRef.current, local, current) : local;
    if (remoteChanged) void onRemoteMergeConflict?.();
    valueRef.current = merged;
    baseRef.current = merged;
    if (merged !== local) {
      setValue(merged);
      const el = taRef.current;
      if (el) pendingCaretRef.current = clampOffset(splitCheckboxText(merged).body, el.selectionStart);
    }
    store.setText(id, merged);
  }, [store, id, onRemoteMergeConflict, readOnly]);

  // External text changes (undo/redo, remote edits, checkbox clicks) flow into
  // the local buffer only when the user has no pending edit and is not composing.
  useEffect(() => {
    if (composingRef.current || dirtyRef.current) return;
    if (text === valueRef.current) return;
    const oldFull = valueRef.current;
    const el = taRef.current;
    const oldPrefix = parseCheckboxPrefix(oldFull);
    const oldPrefixLen = oldPrefix?.bodyStart ?? 0;
    const oldBodyCaret = el ? el.selectionStart : oldPrefix ? oldPrefix.body.length : oldFull.length;
    const oldStoreCaret = oldPrefixLen + oldBodyCaret;
    const edit = diffText(oldFull, text);
    let nextStoreCaret = oldStoreCaret;
    if (edit && edit.index < oldStoreCaret) {
      nextStoreCaret = oldStoreCaret + edit.insert.length - edit.deleteCount;
    }
    nextStoreCaret = clampOffset(text, Math.max(0, nextStoreCaret));
    const next = splitCheckboxText(text);
    const nextBodyCaret = clampOffset(next.body, nextStoreCaret - next.prefix.length);
    valueRef.current = text;
    baseRef.current = text;
    setValue(text);
    if (el) pendingCaretRef.current = nextBodyCaret;
  }, [text]);

  useLayoutEffect(() => {
    const pending = pendingCaretRef.current;
    if (pending === null) return;
    pendingCaretRef.current = null;
    const el = taRef.current;
    if (!el) return;
    const pos = clampOffset(splitCheckboxText(valueRef.current).body, pending);
    el.setSelectionRange(pos, pos);
    reportSelection();
  }, [value, reportSelection]);

  useLayoutEffect(() => {
    const el = taRef.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    const req = caretRef.current;
    const split = splitCheckboxText(valueRef.current);
    const prefixLen = split.prefix.length;
    let pos: number;
    if (req && req.id === id) {
      // Deliberately not cleared: StrictMode re-runs this effect on mount and
      // must apply the same requested caret again instead of falling back to end.
      if (req.offset !== undefined) pos = req.offset - prefixLen;
      else if (req.column !== undefined) pos = req.column - prefixLen;
      else pos = split.body.length;
    } else {
      pos = split.body.length;
    }
    pos = clampOffset(split.body, pos);
    el.setSelectionRange(pos, pos);
    autoGrow();
    reportSelection();
    // Mount-only: the editor is keyed by node id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  useEffect(() => {
    apiRef.current = {
      commit,
      applyCaret: ({ offset, column }) => {
        const el = taRef.current;
        if (!el) return;
        const split = splitCheckboxText(valueRef.current);
        let pos = offset ?? column ?? valueRef.current.length;
        if (offset === undefined && column !== undefined) {
          pos = Math.min(column, valueRef.current.length);
        }
        pos = clampOffset(split.body, pos - split.prefix.length);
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
  }, [displayValue, autoGrow]);

  const scheduleCommit = useCallback(() => {
    clearTimeout(timerRef.current ?? undefined);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      commit();
    }, COMMIT_DEBOUNCE_MS);
  }, [commit]);

  const insertMention = useCallback(
    (person: Person, start: number, end: number) => {
      if (readOnly) return;
      const split = splitCheckboxText(valueRef.current);
      const body = split.body;
      const token = encodeMention(person.id, person.name);
      const after = body.slice(end);
      const insert = token + (after.length > 0 && !/^\s/.test(after) ? " " : "");
      const nextBody = body.slice(0, start) + insert + after;
      const nextFull = split.prefix + nextBody;
      const nextCaret = start + insert.length;
      valueRef.current = nextFull;
      setValue(nextFull);
      dirtyRef.current = true;
      pendingCaretRef.current = nextCaret;
      setCaret(nextCaret);
      scheduleCommit();
      requestAnimationFrame(() => taRef.current?.focus({ preventScroll: true }));
    },
    [readOnly, scheduleCommit],
  );

  const mention = useMentionPicker({
    manager: peopleUi?.manager ?? null,
    bodyText: displayValue,
    caret,
    readOnly,
    composing,
    onInsert: insertMention,
  });

  const handleChange = (e: { currentTarget: HTMLTextAreaElement }) => {
    if (readOnly) return;
    // Chromium can emit an empty input when a dragged row's DOM node moves after
    // dragstart blurred this textarea; ignore events while it is not focused.
    if (document.activeElement !== e.currentTarget) return;
    const el = e.currentTarget;
    let nextBody = el.value;
    const current = valueRef.current;
    const currentSplit = splitCheckboxText(current);
    if (currentSplit.checkbox) {
      // A continued task row already has its marker; typing/pasting another
      // leading marker is idempotent instead of nesting "[ ] [ ] ".
      const typed = parseCheckboxPrefix(nextBody);
      if (typed) nextBody = typed.body;
    }
    const next = currentSplit.checkbox
      ? currentSplit.prefix + nextBody
      : nextBody;
    const oldPrefixLen = currentSplit.prefix.length;
    const nextSplit = splitCheckboxText(next);
    const newPrefixLen = nextSplit.prefix.length;
    if (newPrefixLen !== oldPrefixLen) {
      // Typing a leading `[ ] ` turns the row into a task without moving the
      // caret into the hidden marker.
      pendingCaretRef.current = clampOffset(
        nextSplit.body,
        el.selectionStart - newPrefixLen,
      );
    }
    valueRef.current = next;
    setValue(next);
    dirtyRef.current = true;
    if (!composingRef.current) scheduleCommit();
    requestAnimationFrame(reportSelection);
  };

  const handleCopy = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget;
    if (el.selectionStart !== el.selectionEnd) return; // partial selection copies as plain text
    commit();
    onCopyNode(e, id);
  };

  const handleCut = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (readOnly) return;
    const el = e.currentTarget;
    if (el.selectionStart !== el.selectionEnd) return;
    commit();
    onCutNode(e, id);
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (readOnly) return;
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
    <div className={`row-edit${display.checkbox?.checked ? " is-complete" : ""}`}>
      {display.checkbox && (
        <TaskCheckbox checked={display.checkbox.checked} onToggle={onToggleCheckbox} />
      )}
      <textarea
        ref={taRef}
        className="row-textarea"
        aria-label="Outline item"
        rows={1}
        spellCheck
        readOnly={readOnly}
        aria-readonly={readOnly ? "true" : undefined}
        aria-expanded={mention.open}
        aria-controls={mention.open ? mention.listboxId : undefined}
        aria-autocomplete="list"
        aria-activedescendant={mention.activeOptionId}
        value={displayValue}
        onChange={handleChange}
        onKeyDown={(e) => {
          if (mention.handleKeyDown(e)) return;
          onKeyDown(e, id);
        }}
        onSelect={reportSelection}
        onKeyUp={reportSelection}
        onMouseUp={reportSelection}
        onFocus={reportSelection}
        onBlur={() => {
          commit();
          mention.dismiss();
          onBlur();
        }}
        onCompositionStart={() => {
          composingRef.current = true;
          setComposing(true);
        }}
        onCompositionEnd={(e) => {
          composingRef.current = false;
          setComposing(false);
          handleChange(e);
        }}
        onCopy={handleCopy}
        onCut={handleCut}
        onPaste={handlePaste}
      />
      {remotePeers.length > 0 && (
        <RemoteEditorCursors
          text={displayValue}
          prefixLength={display.prefix.length}
          peers={remotePeers}
        />
      )}
      {mention.picker}
    </div>
  );
}
