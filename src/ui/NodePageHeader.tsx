import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { KeyboardEvent } from "react";
import { isMobileApp } from "../ipc";
import { parseCheckboxPrefix, splitCheckboxText } from "../model/checkbox";
import { clampOffset } from "../model/diff";
import { encodeMention } from "../model/mentions";
import type { Person } from "../model/people";
import type { NodeId } from "../model/types";
import { usePeopleUi } from "../people/context";
import type { OutlineStore } from "../store/outlineStore";
import { Icon } from "./Icon";
import { useMentionPicker } from "./MentionPicker";
import { RichText } from "./RichText";
import { RowStatusControls } from "./RowStatusControls";
import { TaskCheckbox } from "./TaskCheckbox";

interface NodePageHeaderProps {
  store: OutlineStore;
  rootId: NodeId;
  outlineTitle: string;
  onNavigate: (nodeId: NodeId | null) => void;
  onEnter: () => void;
  onZoomOut: () => void;
  onDeleteRoot: () => void;
  onTagClick: (tag: string) => void;
  onShareNode?: () => void;
  readOnly?: boolean;
}

export function NodePageHeader({
  store,
  rootId,
  outlineTitle,
  onNavigate,
  onEnter,
  onZoomOut,
  onDeleteRoot,
  onTagClick,
  onShareNode,
  readOnly = false,
}: NodePageHeaderProps) {
  const subscribe = useCallback((cb: () => void) => store.subscribe(cb), [store]);
  useSyncExternalStore(subscribe, () => store.revision());
  const ancestors: Array<{ id: NodeId; text: string }> = [];
  let cur = store.state.liveNode(rootId) ? store.liveParentOf(store.state.nodes.get(rootId)!) : null;
  const seen = new Set<NodeId>();
  while (cur !== null && !seen.has(cur)) {
    seen.add(cur);
    ancestors.unshift({ id: cur, text: store.getText(cur) });
    const parent = store.state.liveNode(cur);
    cur = parent ? store.liveParentOf(parent) : null;
  }

  return (
    <div className="node-page-header">
      <nav className="node-breadcrumb" aria-label="Breadcrumb">
        <button type="button" title="Back to outline" onClick={() => onNavigate(null)}>
          {outlineTitle || "Outline"}
        </button>
        {ancestors.map((ancestor) => (
          <Fragment key={ancestor.id}>
            <span className="node-breadcrumb-sep" aria-hidden="true">
              /
            </span>
            <button type="button" onClick={() => onNavigate(ancestor.id)}>
              {ancestor.text || "(untitled)"}
            </button>
          </Fragment>
        ))}
      </nav>
      <div className="node-page-title-row">
        <NodePageTitle
          store={store}
          id={rootId}
          onEnter={onEnter}
          onZoomOut={onZoomOut}
          onDeleteRoot={onDeleteRoot}
          onTagClick={onTagClick}
          readOnly={readOnly}
        />
        <RowStatusControls store={store} id={rootId} />
        {onShareNode && (
          <button
            type="button"
            className="node-share-button"
            aria-label="Share node publicly"
            title="Create a public read-only link to this node"
            onClick={onShareNode}
          >
            <Icon name="users" size={14} />
            <span>Public link</span>
          </button>
        )}
      </div>
    </div>
  );
}

function NodePageTitle({
  store,
  id,
  onEnter,
  onZoomOut,
  onDeleteRoot,
  onTagClick,
  readOnly,
}: {
  store: OutlineStore;
  id: NodeId;
  onEnter: () => void;
  onZoomOut: () => void;
  onDeleteRoot: () => void;
  onTagClick: (tag: string) => void;
  readOnly: boolean;
}) {
  const subscribe = useCallback((cb: () => void) => store.subscribeNode(id, cb), [store, id]);
  const text = useSyncExternalStore(subscribe, () => store.getText(id));
  const [value, setValue] = useState(text);
  // Opening a node page on a phone shouldn't immediately raise the keyboard;
  // tapping the title switches to editing.
  const [editing, setEditing] = useState(!isMobileApp && !readOnly);
  const [caret, setCaret] = useState(0);
  const [composing, setComposing] = useState(false);
  const valueRef = useRef(value);
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  const pendingCaretRef = useRef<number | null>(null);
  const peopleUi = usePeopleUi();
  const display = splitCheckboxText(value);

  const autoGrow = useCallback(() => {
    const el = taRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, []);

  useEffect(() => {
    if (text === valueRef.current) return;
    valueRef.current = text;
    setValue(text);
  }, [text]);

  useLayoutEffect(() => {
    autoGrow();
  }, [display.body, autoGrow]);

  useLayoutEffect(() => {
    const pending = pendingCaretRef.current;
    if (pending === null) return;
    pendingCaretRef.current = null;
    const el = taRef.current;
    if (!el) return;
    const pos = clampOffset(splitCheckboxText(valueRef.current).body, pending);
    el.setSelectionRange(pos, pos);
  }, [value]);

  useLayoutEffect(() => {
    if (!editing) return;
    const el = taRef.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    const pos = splitCheckboxText(valueRef.current).body.length;
    el.setSelectionRange(pos, pos);
  }, [id, editing]);

  const onShortcut = (e: KeyboardEvent<HTMLElement>) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.shiftKey && e.key === "[") {
      e.preventDefault();
      onZoomOut();
      return true;
    }
    if (mod && e.shiftKey && e.key === "Backspace") {
      e.preventDefault();
      onDeleteRoot();
      return true;
    }
    return false;
  };

  const insertMention = useCallback(
    (person: Person, start: number, end: number) => {
      if (readOnly) return;
      const split = splitCheckboxText(valueRef.current);
      const body = split.body;
      const token = encodeMention(person.id, person.name);
      const after = body.slice(end);
      const insert = token + (after.length > 0 && !/^\s/.test(after) ? " " : "");
      const nextBody = body.slice(0, start) + insert + after;
      const next = split.prefix + nextBody;
      valueRef.current = next;
      setValue(next);
      if (store.state.isLive(id)) store.setText(id, next);
      const nextCaret = start + insert.length;
      pendingCaretRef.current = nextCaret;
      setCaret(nextCaret);
      requestAnimationFrame(() => taRef.current?.focus({ preventScroll: true }));
    },
    [id, readOnly, store],
  );

  const mention = useMentionPicker({
    manager: peopleUi?.manager ?? null,
    bodyText: display.body,
    caret,
    readOnly,
    composing,
    onInsert: insertMention,
  });

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (mention.handleKeyDown(e)) return;
    if (onShortcut(e)) return;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      onEnter();
      return;
    }
    if (
      e.key === "Backspace" &&
      e.currentTarget.selectionStart === 0 &&
      e.currentTarget.selectionEnd === 0
    ) {
      const current = splitCheckboxText(valueRef.current);
      if (current.checkbox && current.body === "") {
        e.preventDefault();
        valueRef.current = "";
        setValue("");
        if (store.state.isLive(id)) store.setText(id, "");
      }
    }
  };

  if (!editing) {
    const checkbox = parseCheckboxPrefix(text);
    const displayText = checkbox ? checkbox.body : text;
    return (
      <div
        className={`node-page-title-display${checkbox?.checked ? " is-complete" : ""}`}
        role="button"
        tabIndex={0}
        aria-label={`Edit page title: ${text || "untitled"}`}
        onMouseDown={(e) => {
          const target = e.target as HTMLElement | null;
          if (target?.closest("a, button, .tok-clickable")) return;
          if (readOnly) return;
          e.preventDefault();
          setEditing(true);
        }}
        onKeyDown={(e) => {
          if (onShortcut(e)) return;
          if (readOnly) return;
          if (e.key === "Enter") {
            e.preventDefault();
            setEditing(true);
          }
        }}
      >
        {checkbox && (
          <TaskCheckbox
            checked={checkbox.checked}
            onToggle={() => store.toggleCheckbox(id)}
          />
        )}
        {text ? (
          <span className="node-page-title-body">
            <RichText
              text={displayText}
              sourceOffset={checkbox ? checkbox.bodyStart : 0}
              onTagClick={onTagClick}
            />
          </span>
        ) : (
          <span className="node-page-title-placeholder">Untitled node</span>
        )}
      </div>
    );
  }

  return (
    <div className={`node-page-title-editing${display.checkbox?.checked ? " is-complete" : ""}`}>
      {display.checkbox && (
        <TaskCheckbox
          checked={display.checkbox.checked}
          onToggle={() => store.toggleCheckbox(id)}
        />
      )}
      <textarea
        ref={taRef}
        className="node-page-title-input"
        aria-label="Page title"
        rows={1}
        spellCheck
        placeholder="Untitled node"
        value={display.body}
        readOnly={readOnly}
        aria-expanded={mention.open}
        aria-controls={mention.open ? mention.listboxId : undefined}
        aria-autocomplete="list"
        aria-activedescendant={mention.activeOptionId}
        onChange={(e) => {
          if (readOnly) return;
          const current = valueRef.current;
          const currentSplit = splitCheckboxText(current);
          const next = currentSplit.checkbox
            ? currentSplit.prefix + e.target.value
            : e.target.value;
          const oldPrefixLen = currentSplit.prefix.length;
          const nextSplit = splitCheckboxText(next);
          if (nextSplit.prefix.length !== oldPrefixLen) {
            pendingCaretRef.current = clampOffset(
              nextSplit.body,
              e.target.selectionStart - nextSplit.prefix.length,
            );
          }
          valueRef.current = next;
          setValue(next);
          setCaret(clampOffset(nextSplit.body, e.target.selectionStart - nextSplit.prefix.length));
          if (store.state.isLive(id)) store.setText(id, next);
        }}
        onBlur={() => {
          mention.dismiss();
          if (!readOnly) setEditing(false);
        }}
        onKeyDown={onKeyDown}
        onSelect={(e) => {
          const split = splitCheckboxText(valueRef.current);
          setCaret(clampOffset(split.body, e.currentTarget.selectionStart - split.prefix.length));
        }}
        onCompositionStart={() => setComposing(true)}
        onCompositionEnd={() => setComposing(false)}
      />
      {mention.picker}
    </div>
  );
}
