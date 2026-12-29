import { useVirtualizer } from "@tanstack/react-virtual";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type {
  ClipboardEvent,
  CSSProperties,
  DragEvent,
  KeyboardEvent,
  MutableRefObject,
} from "react";
import { isMobileApp } from "../ipc";
import { parseCheckboxPrefix } from "../model/checkbox";
import { SUBTREE_MIME } from "../model/clipboard";
import { referencesNode } from "../model/refs";
import { HORIZON_LABELS, PROGRESS_LABELS } from "../model/status";
import { parseTags } from "../model/tags";
import type { NodeId } from "../model/types";
import {
  collectScheduledReminders,
  findDueReminder,
  nextReminderDue,
} from "../remindersScheduler";
import type { ScheduledReminder } from "../remindersScheduler";
import { nodeHash, outlineHash, parseRoute } from "../routing";
import { OutlineSearch } from "../search/search";
import type { SearchHit } from "../search/search";
import type { OutlineStore } from "../store/outlineStore";
import type { LivePeer, LiveSession } from "../sync/live";
import { Icon } from "./Icon";
import { KanbanView } from "./KanbanView";
import { NodePageHeader } from "./NodePageHeader";
import { RemoteCursorOverlay, peerBadgeStyle } from "./RemoteCursors";
import { RichText } from "./RichText";
import type { MirrorTarget, RichTokenClick } from "./RichText";
import { RowEditor } from "./RowEditor";
import type { CaretRequest, EditorApi } from "./RowEditor";
import { RowStatusControls } from "./RowStatusControls";
import { TaskCheckbox } from "./TaskCheckbox";
import { TasksView } from "./TasksView";
import { TokenEditor } from "./TokenEditor";

export interface OutlineRevealTarget {
  outlineId: string;
  nodeId: NodeId;
  offset: number;
  nonce: number;
}

export type OutlineViewMode = "outline" | "kanban" | "tasks";

const VIEW_TABS: ReadonlyArray<{ id: OutlineViewMode; label: string }> = [
  { id: "outline", label: "Outline" },
  { id: "kanban", label: "Kanban" },
  { id: "tasks", label: "Tasks" },
];

interface OutlineViewProps {
  store: OutlineStore;
  outlineId: string;
  outlineTitle: string;
  /** Set on mount so App can commit the active row buffer synchronously on close. */
  commitRef?: MutableRefObject<(() => void) | null>;
  /** Set on mount so App can move focus from the title into the outline. */
  focusRef?: MutableRefObject<(() => void) | null>;
  reveal?: OutlineRevealTarget | null;
  onRevealHandled?: () => void;
  onFlushSave: () => void;
  onReminder?: (reminder: ScheduledReminder) => void;
  onRemoteMergeConflict?: () => void | Promise<void>;
  readOnly?: boolean;
  live?: LiveSession | null;
  onShareNode?: (nodeId: NodeId) => void;
}

const EMPTY_PEERS: LivePeer[] = [];

type DropPosition = "before" | "after" | "inside";

function HighlightedText({
  text,
  matchIndex,
  matchLength,
}: {
  text: string;
  matchIndex: number;
  matchLength: number;
}) {
  if (matchIndex < 0 || matchLength <= 0) return <>{text}</>;
  const end = matchIndex + matchLength;
  return (
    <>
      {text.slice(0, matchIndex)}
      <mark>{text.slice(matchIndex, end)}</mark>
      {text.slice(end)}
    </>
  );
}

function RowText({
  store,
  id,
  onFocus,
  onTokenClick,
  onMirrorClick,
  onTagClick,
  onToggleCheckbox,
  resolveMirror,
  readOnly,
  remotePeers,
}: {
  store: OutlineStore;
  id: NodeId;
  onFocus: (shiftKey: boolean) => void;
  onTokenClick: (token: RichTokenClick) => void;
  onMirrorClick: (id: NodeId) => void;
  onTagClick: (tag: string) => void;
  onToggleCheckbox: (id: NodeId) => void;
  resolveMirror: (id: NodeId) => MirrorTarget | null;
  readOnly: boolean;
  remotePeers: LivePeer[];
}) {
  const subscribe = useCallback((cb: () => void) => store.subscribeNode(id, cb), [store, id]);
  const text = useSyncExternalStore(subscribe, () => store.getText(id));
  const checkbox = parseCheckboxPrefix(text);
  return (
    <div
      className={`row-text${checkbox?.checked ? " is-complete" : ""}`}
      data-checked={checkbox?.checked ? "true" : undefined}
      onMouseDown={(e) => {
        const target = e.target as HTMLElement | null;
        if (target?.closest("a, button, .mirror-ref, .tok-clickable, .tag-ref")) return;
        e.preventDefault();
        onFocus(e.shiftKey);
      }}
    >
      {checkbox && (
        <TaskCheckbox
          checked={checkbox.checked}
          onToggle={() => onToggleCheckbox(id)}
          readOnly={readOnly}
        />
      )}
      <span className="row-text-body">
        <RichText
          text={checkbox ? checkbox.body : text}
          sourceOffset={checkbox ? checkbox.bodyStart : 0}
          onTokenClick={readOnly ? undefined : onTokenClick}
          onMirrorClick={onMirrorClick}
          onTagClick={onTagClick}
          resolveMirror={resolveMirror}
        />
        {remotePeers.length > 0 && (
          <RemoteCursorOverlay peers={remotePeers} prefixLength={checkbox?.bodyStart ?? 0} />
        )}
      </span>
    </div>
  );
}

function MobileEditBar({
  store,
  id,
  onOutdent,
  onIndent,
  onMoveUp,
  onMoveDown,
  onAddChild,
  onDelete,
  onCycleProgress,
  onCycleHorizon,
}: {
  store: OutlineStore;
  id: NodeId;
  onOutdent: () => void;
  onIndent: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onAddChild: () => void;
  onDelete: () => void;
  onCycleProgress: () => void;
  onCycleHorizon: () => void;
}) {
  const subscribe = useCallback((cb: () => void) => store.subscribeNode(id, cb), [store, id]);
  const progress = useSyncExternalStore(subscribe, () => store.progressOf(id));
  const horizon = useSyncExternalStore(subscribe, () => store.horizonOf(id));
  const progressText = progress ? PROGRESS_LABELS[progress] : "TODO";
  const horizonText = horizon ? HORIZON_LABELS[horizon] : "NOW";
  const nextProgress =
    progress === null ? "TODO" : progress === "todo" ? "DOING" : progress === "doing" ? "DONE" : "unset";
  const nextHorizon = horizon === null ? "NOW" : horizon === "now" ? "LATER" : "unset";
  const keepFocus = (e: { preventDefault: () => void }) => e.preventDefault();

  return (
    <div className="mobile-edit-bar" role="toolbar" aria-label="Node editing actions">
      <button
        type="button"
        aria-label="Outdent node"
        title="Outdent"
        onMouseDown={keepFocus}
        onClick={onOutdent}
      >
        <Icon name="arrowLeft" size={18} />
      </button>
      <button
        type="button"
        aria-label="Indent node"
        title="Indent"
        onMouseDown={keepFocus}
        onClick={onIndent}
      >
        <Icon name="arrowRight" size={18} />
      </button>
      <button
        type="button"
        className={`status-chip progress-${progress ?? "unset"}`}
        aria-label={`Progress: ${progress ?? "unset"}. Click for ${nextProgress}`}
        title={`Progress: ${progress ?? "unset"} → ${nextProgress}`}
        onMouseDown={keepFocus}
        onClick={onCycleProgress}
      >
        {progressText}
      </button>
      <button
        type="button"
        className={`status-chip horizon-${horizon ?? "unset"}`}
        aria-label={`Horizon: ${horizon ?? "unset"}. Click for ${nextHorizon}`}
        title={`Horizon: ${horizon ?? "unset"} → ${nextHorizon}`}
        onMouseDown={keepFocus}
        onClick={onCycleHorizon}
      >
        {horizonText}
      </button>
      <button
        type="button"
        aria-label="Move node up"
        title="Move up"
        onMouseDown={keepFocus}
        onClick={onMoveUp}
      >
        <Icon name="arrowUp" size={18} />
      </button>
      <button
        type="button"
        aria-label="Move node down"
        title="Move down"
        onMouseDown={keepFocus}
        onClick={onMoveDown}
      >
        <Icon name="arrowDown" size={18} />
      </button>
      <button
        type="button"
        aria-label="Add child node"
        title="Add child"
        onMouseDown={keepFocus}
        onClick={onAddChild}
      >
        <Icon name="plus" size={18} />
      </button>
      <button
        type="button"
        aria-label="Delete node"
        title="Delete"
        onMouseDown={keepFocus}
        onClick={onDelete}
      >
        <Icon name="trash" size={18} />
      </button>
    </div>
  );
}

export function OutlineView({
  store,
  outlineId,
  outlineTitle,
  commitRef,
  focusRef,
  reveal,
  onRevealHandled,
  onFlushSave,
  onReminder,
  onRemoteMergeConflict,
  readOnly = false,
  live = null,
  onShareNode,
}: OutlineViewProps) {
  const subscribeStructure = useCallback((cb: () => void) => store.subscribeStructure(cb), [store]);
  const structVersion = useSyncExternalStore(subscribeStructure, () => store.structureVersion());
  const subscribeLive = useCallback(
    (cb: () => void) => (live ? live.subscribe(cb) : () => {}),
    [live],
  );
  const getLivePeers = useCallback(() => (live ? live.getSnapshot() : EMPTY_PEERS), [live]);
  const livePeers = useSyncExternalStore(subscribeLive, getLivePeers);

  const [view, setView] = useState<OutlineViewMode>("outline");
  const [focusedId, setFocusedId] = useState<NodeId | null>(null);
  const [localSelection, setLocalSelection] = useState<{
    nodeId: NodeId;
    anchor: number;
    focus: number;
  } | null>(null);
  const focusedIdRef = useRef<NodeId | null>(null);
  const caretRef = useRef<CaretRequest | null>(null);
  const apiRef = useRef<EditorApi | null>(null);
  const columnRef = useRef<number | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const emptyRef = useRef<HTMLDivElement | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SearchHit[]>([]);
  const [searchSearched, setSearchSearched] = useState(false);
  const [searchActive, setSearchActive] = useState(0);
  const searchIndexRef = useRef<OutlineSearch | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const selectionAnchorRef = useRef<NodeId | null>(null);
  const selectionFocusRef = useRef<NodeId | null>(null);
  const [selectionAnchor, setSelectionAnchor] = useState<NodeId | null>(null);
  const [selectionFocus, setSelectionFocus] = useState<NodeId | null>(null);
  const [tokenEdit, setTokenEdit] = useState<{ rowId: NodeId; token: RichTokenClick } | null>(null);
  const dragSourceRef = useRef<NodeId | null>(null);
  const [draggingId, setDraggingId] = useState<NodeId | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: NodeId; position: DropPosition } | null>(null);
  const [backlinks, setBacklinks] = useState<Array<{ id: NodeId; text: string }>>([]);
  const [focusedTags, setFocusedTags] = useState<string[]>([]);
  const [hierarchyPath, setHierarchyPath] = useState<string | null>(null);
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;

  const reportRowSelection = useCallback((nodeId: NodeId, anchor: number, focus: number) => {
    setLocalSelection((prev) =>
      prev && prev.nodeId === nodeId && prev.anchor === anchor && prev.focus === focus
        ? prev
        : { nodeId, anchor, focus },
    );
  }, []);

  useEffect(() => {
    if (!live) return;
    if (view !== "outline" || focusedId === null) {
      live.publishPresence({ nodeId: null, anchor: 0, focus: 0, view });
      return;
    }
    if (localSelection?.nodeId === focusedId) {
      live.publishPresence({
        nodeId: focusedId,
        anchor: localSelection.anchor,
        focus: localSelection.focus,
        view: "outline",
      });
    } else {
      live.publishPresence({ nodeId: focusedId, anchor: 0, focus: 0, view: "outline" });
    }
  }, [live, view, focusedId, localSelection]);


  const rows = store.rows();
  const peersByNode = new Map<string, LivePeer[]>();
  for (const peer of livePeers) {
    if (!peer.nodeId || peer.view !== "outline") continue;
    const list = peersByNode.get(peer.nodeId);
    if (list) list.push(peer);
    else peersByNode.set(peer.nodeId, [peer]);
  }
  let selectedIds: NodeId[] = [];
  if (selectionAnchor !== null && selectionFocus !== null) {
    const a = rows.findIndex((r) => r.id === selectionAnchor);
    const b = rows.findIndex((r) => r.id === selectionFocus);
    if (a >= 0 && b >= 0) {
      selectedIds = rows.slice(Math.min(a, b), Math.max(a, b) + 1).map((r) => r.id);
    }
  }
  const selectedIdsRef = useRef<NodeId[]>(selectedIds);
  selectedIdsRef.current = selectedIds;
  const selectedSet = new Set(selectedIds);
  const pageMode = store.zoomRootId !== null && store.zoomChildrenOnly;
  const rowCount = rows.length;
  const showingSearch = searchOpen && searchQuery.trim() !== "" && searchSearched;
  const itemCount = showingSearch ? searchResults.length : rows.length;
  const virtualizer = useVirtualizer({
    count: itemCount,
    getScrollElement: () => viewportRef.current,
    estimateSize: () => 28,
    overscan: 8,
    getItemKey: (index) =>
      showingSearch
        ? `search:${searchResults[index]?.id ?? index}`
        : (rows[index]?.id ?? index),
  });
  const virtualKey = virtualizer
    .getVirtualItems()
    .map((vi) => vi.key)
    .join("|");
  const measureHierarchy = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || focusedId === null || showingSearch || draggingId !== null) {
      setHierarchyPath((prev) => (prev === null ? prev : null));
      return;
    }
    const chain: NodeId[] = [];
    const seen = new Set<NodeId>();
    let cur: NodeId | null = focusedId;
    while (cur !== null && !seen.has(cur)) {
      seen.add(cur);
      chain.push(cur);
      const node = store.state.liveNode(cur);
      if (!node) break;
      const parent = store.liveParentOf(node);
      if (parent === null) break;
      if (store.zoomRootId !== null && store.zoomChildrenOnly && parent === store.zoomRootId) break;
      cur = parent;
    }
    if (chain.length < 2) {
      setHierarchyPath((prev) => (prev === null ? prev : null));
      return;
    }
    const elements = new Map<NodeId, HTMLElement>();
    for (const el of canvas.querySelectorAll<HTMLElement>(".row[data-node-id]")) {
      const id = el.dataset.nodeId;
      if (id) elements.set(id, el);
    }
    const canvasRect = canvas.getBoundingClientRect();
    const points: Array<{ x: number; y: number }> = [];
    for (let i = chain.length - 1; i >= 0; i--) {
      const el = elements.get(chain[i]!);
      const bullet = el?.querySelector<HTMLElement>(".bullet");
      if (!bullet) continue;
      const rect = bullet.getBoundingClientRect();
      points.push({
        x: Math.round((rect.left + rect.width / 2 - canvasRect.left) * 2) / 2,
        y: Math.round((rect.top + rect.height / 2 - canvasRect.top) * 2) / 2,
      });
    }
    if (points.length < 2) {
      setHierarchyPath((prev) => (prev === null ? prev : null));
      return;
    }
    let d = `M ${points[0]!.x} ${points[0]!.y}`;
    for (let i = 1; i < points.length; i++) d += ` V ${points[i]!.y} H ${points[i]!.x}`;
    setHierarchyPath((prev) => (prev === d ? prev : d));
  }, [focusedId, showingSearch, draggingId, store]);

  useLayoutEffect(() => {
    measureHierarchy();
    const viewport = viewportRef.current;
    if (!viewport) return;
    let raf = 0;
    const schedule = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(measureHierarchy);
    };
    viewport.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;
    observer?.observe(viewport);
    if (canvasRef.current) observer?.observe(canvasRef.current);
    return () => {
      cancelAnimationFrame(raf);
      viewport.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      observer?.disconnect();
    };
  }, [measureHierarchy, virtualKey, structVersion, pageMode]);

  useEffect(() => {
    if (!commitRef) return;
    const commit = () => apiRef.current?.commit();
    commitRef.current = commit;
    return () => {
      if (commitRef.current === commit) commitRef.current = null;
    };
  }, [commitRef, store]);

  const syncHash = useCallback(
    (nodeId: NodeId | null, mode: "push" | "replace" = "push") => {
      if (!outlineId) return;
      const hash = nodeId ? nodeHash(outlineId, nodeId) : outlineHash(outlineId);
      if (window.location.hash === hash) return;
      if (mode === "replace") window.history.replaceState(null, "", hash);
      else window.history.pushState(null, "", hash);
    },
    [outlineId],
  );

  useEffect(() => {
    if (view === "outline" && rowCount === 0 && !searchOpen && !pageMode) {
      emptyRef.current?.focus();
    }
  }, [rowCount, searchOpen, pageMode, structVersion, store, emptyRef, view]);

  useEffect(() => {
    const index = new OutlineSearch(store);
    searchIndexRef.current = index;
    index.start();
    setSearchOpen(false);
    setSearchQuery("");
    setSearchResults([]);
    setSearchSearched(false);
    setSearchActive(0);
    return () => {
      index.dispose();
      if (searchIndexRef.current === index) searchIndexRef.current = null;
    };
  }, [store]);

  useEffect(() => {
    if (!onReminder) return;
    let disposed = false;
    let timer: number | null = null;
    const fired = new Set<string>();
    const schedule = (ms: number) => {
      if (disposed) return;
      clearTimeout(timer ?? undefined);
      timer = window.setTimeout(scan, Math.max(25, Math.min(ms, 60_000)));
    };
    const scan = () => {
      if (disposed) return;
      timer = null;
      const index = searchIndexRef.current;
      if (!index || !index.isReady()) {
        schedule(250);
        return;
      }
      const now = new Date();
      const reminders = collectScheduledReminders(index.textEntries(), now);
      let due = findDueReminder(reminders, now, fired);
      while (due) {
        fired.add(due.key);
        onReminder(due.reminder);
        due = findDueReminder(reminders, now, fired);
      }
      const next = nextReminderDue(reminders, now);
      schedule(next ? next.getTime() - now.getTime() + 50 : 60_000);
    };
    const unsubscribe = store.subscribe(() => schedule(400));
    schedule(250);
    return () => {
      disposed = true;
      unsubscribe();
      clearTimeout(timer ?? undefined);
    };
  }, [onReminder, store]);

  const openSearch = useCallback(() => {
    if (view !== "outline") setView("outline");
    if (searchOpen) {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
      return;
    }
    apiRef.current?.commit();
    setSearchOpen(true);
  }, [searchOpen, view]);

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setSearchQuery("");
    setSearchResults([]);
    setSearchSearched(false);
    setSearchActive(0);
    if (isMobileApp) return;
    const target =
      focusedIdRef.current && store.state.isLive(focusedIdRef.current)
        ? focusedIdRef.current
        : store.rows()[0]?.id;
    if (!target) return;
    focusedIdRef.current = target;
    const offset = store.getText(target).length;
    caretRef.current = { id: target, offset };
    setFocusedId(target);
    requestAnimationFrame(() => apiRef.current?.applyCaret({ offset }));
  }, [store]);

  const jumpToHit = useCallback(
    (hit: SearchHit) => {
      setSearchOpen(false);
      setSearchQuery("");
      setSearchResults([]);
      setSearchSearched(false);
      setSearchActive(0);
      if (!store.revealNode(hit.id)) return;
      syncHash(store.zoomRootId !== null && store.zoomChildrenOnly ? store.zoomRootId : null, "replace");
      focusedIdRef.current = hit.id;
      caretRef.current = { id: hit.id, offset: hit.matchIndex };
      setFocusedId(hit.id);
    },
    [store, syncHash],
  );

  const handleSearchKeyDown = useCallback(
    (e: KeyboardEvent<HTMLInputElement>) => {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        closeSearch();
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSearchActive((i) => (searchResults.length > 0 ? (i + 1) % searchResults.length : 0));
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSearchActive((i) =>
          searchResults.length > 0 ? (i - 1 + searchResults.length) % searchResults.length : 0,
        );
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        const q = searchQuery.trim();
        if (!q) return;
        const index = searchIndexRef.current;
        if (!index) return;
        const hits = index.search(q);
        setSearchResults(hits);
        setSearchSearched(true);
        if (hits.length === 0) return;
        jumpToHit(hits[Math.min(searchActive, hits.length - 1)] ?? hits[0]!);
      }
    },
    [closeSearch, jumpToHit, searchActive, searchQuery, searchResults.length],
  );

  useEffect(() => {
    if (!searchOpen) return;
    searchInputRef.current?.focus();
    searchInputRef.current?.select();
  }, [searchOpen]);

  useEffect(() => {
    if (!searchOpen) return;
    const q = searchQuery.trim();
    if (q === "") {
      setSearchResults([]);
      setSearchSearched(false);
      setSearchActive(0);
      return;
    }
    const timer = window.setTimeout(() => {
      const index = searchIndexRef.current;
      if (!index) return;
      const hits = index.search(q);
      setSearchResults(hits);
      setSearchSearched(true);
      setSearchActive(0);
    }, 120);
    return () => window.clearTimeout(timer);
  }, [searchOpen, searchQuery]);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.key.toLowerCase() !== "f") return;
      const target = e.target as HTMLElement | null;
      if (target?.closest(".modal")) return;
      e.preventDefault();
      openSearch();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openSearch]);

  const clearSelection = useCallback(() => {
    if (selectionAnchorRef.current !== null || selectionFocusRef.current !== null) {
      selectionAnchorRef.current = null;
      selectionFocusRef.current = null;
      setSelectionAnchor(null);
      setSelectionFocus(null);
    }
  }, []);

  const setSelectionRange = useCallback((anchor: NodeId, focus: NodeId) => {
    selectionAnchorRef.current = anchor;
    selectionFocusRef.current = focus;
    setSelectionAnchor(anchor);
    setSelectionFocus(focus);
  }, []);

  const focusNode = useCallback(
    (id: NodeId, caret?: { offset?: number; column?: number }, preserveSelection = false) => {
      if (!preserveSelection) clearSelection();
      columnRef.current = caret?.column ?? null;
      if (focusedIdRef.current === id && apiRef.current) {
        apiRef.current.applyCaret(caret ?? {});
        return;
      }
      caretRef.current = { id, ...(caret ?? {}) };
      focusedIdRef.current = id;
      setFocusedId(id);
    },
    [clearSelection],
  );

  const navigatePage = useCallback(
    (nodeId: NodeId | null, focusId?: NodeId, mode: "push" | "replace" = "push") => {
      apiRef.current?.commit();
      const liveId = nodeId !== null && store.state.isLive(nodeId) ? nodeId : null;
      store.setZoom(liveId, liveId !== null);
      clearSelection();
      if (focusId && store.rows().some((row) => row.id === focusId)) {
        focusNode(focusId, { offset: store.getText(focusId).length });
      } else {
        focusedIdRef.current = null;
        setFocusedId(null);
      }
      syncHash(liveId, mode);
    },
    [clearSelection, focusNode, store, syncHash],
  );

  useEffect(() => {
    const onFind = () => openSearch();
    const onBack = (event: Event) => {
      if (searchOpen) {
        event.preventDefault();
        closeSearch();
        return;
      }
      if (view !== "outline") {
        event.preventDefault();
        setView("outline");
        return;
      }
      if (store.zoomRootId !== null && store.zoomChildrenOnly) {
        event.preventDefault();
        navigatePage(null);
        return;
      }
      if (focusedIdRef.current !== null) {
        event.preventDefault();
        apiRef.current?.commit();
        focusedIdRef.current = null;
        setFocusedId(null);
      }
    };
    window.addEventListener("au-find-outline", onFind);
    window.addEventListener("au-back", onBack);
    return () => {
      window.removeEventListener("au-find-outline", onFind);
      window.removeEventListener("au-back", onBack);
    };
  }, [closeSearch, navigatePage, openSearch, searchOpen, store, view]);

  useEffect(() => {
    const applyRoute = () => {
      const route = parseRoute(window.location.hash);
      if (!route || route.outlineId !== outlineId) return;
      if (route.nodeId) {
        if (store.state.isLive(route.nodeId)) {
          if (store.zoomRootId !== route.nodeId || !store.zoomChildrenOnly) {
            focusedIdRef.current = null;
            setFocusedId(null);
            store.setZoom(route.nodeId, true);
          }
        } else {
          store.setZoom(null);
          syncHash(null, "replace");
        }
      } else if (store.zoomRootId !== null || store.zoomChildrenOnly) {
        store.setZoom(null);
      }
    };
    applyRoute();
    window.addEventListener("popstate", applyRoute);
    window.addEventListener("hashchange", applyRoute);
    return () => {
      window.removeEventListener("popstate", applyRoute);
      window.removeEventListener("hashchange", applyRoute);
    };
  }, [outlineId, store, syncHash]);

  const zoomInto = useCallback(
    (id: NodeId) => {
      navigatePage(id);
    },
    [navigatePage],
  );

  const openMirror = useCallback(
    (id: NodeId) => {
      if (!store.state.isLive(id)) return;
      apiRef.current?.commit();
      store.revealNode(id);
      syncHash(store.zoomRootId !== null && store.zoomChildrenOnly ? store.zoomRootId : null, "replace");
      focusNode(id, { offset: store.getText(id).length });
    },
    [store, focusNode, syncHash],
  );

  const resolveMirror = useCallback(
    (id: NodeId): MirrorTarget | null =>
      store.state.isLive(id) ? { text: store.getText(id), live: true } : null,
    [store],
  );

  const switchView = useCallback(
    (next: OutlineViewMode) => {
      if (next === view) return;
      if (view === "outline") apiRef.current?.commit();
      setView(next);
    },
    [view],
  );

  const openNodeFromView = useCallback(
    (id: NodeId) => {
      setView("outline");
      openMirror(id);
    },
    [openMirror],
  );

  useEffect(() => {
    if (!reveal) return;
    if (view !== "outline") {
      setView("outline");
      return;
    }
    if (store.state.isLive(reveal.nodeId)) {
      apiRef.current?.commit();
      store.revealNode(reveal.nodeId);
      syncHash(store.zoomRootId !== null && store.zoomChildrenOnly ? store.zoomRootId : null, "replace");
      focusNode(reveal.nodeId, { offset: reveal.offset });
    }
    onRevealHandled?.();
  }, [focusNode, onRevealHandled, reveal, store, syncHash, view]);

  useEffect(() => {
    if (focusedId === null || !store.state.isLive(focusedId)) {
      setBacklinks([]);
      setFocusedTags([]);
      return;
    }
    let cancelled = false;
    let timer: number | null = null;
    const schedule = (ms: number) => {
      if (cancelled) return;
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(compute, ms);
    };
    const compute = () => {
      timer = null;
      if (cancelled || !store.state.isLive(focusedId)) return;
      setFocusedTags(parseTags(store.getText(focusedId)).map((t) => t.tag));
      const index = searchIndexRef.current;
      if (!index || !index.isReady()) {
        schedule(500);
        return;
      }
      const found: Array<{ id: NodeId; text: string }> = [];
      for (const entry of index.textEntries()) {
        if (entry.id === focusedId) continue;
        if (referencesNode(entry.text, focusedId)) {
          found.push({ id: entry.id, text: entry.text });
          if (found.length >= 50) break;
        }
      }
      setBacklinks(found);
    };
    compute();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [focusedId, store, structVersion]);

  const zoomOut = useCallback(() => {
    const z = store.zoomRootId;
    if (z === null) return;
    const node = store.state.liveNode(z);
    const parentId = node ? store.liveParentOf(node) : null;
    if (parentId !== null) navigatePage(parentId);
    else navigatePage(null, z);
  }, [store, navigatePage]);

  useEffect(() => {
    if (!focusRef) return;
    const focusOutline = () => {
      if (view !== "outline") {
        setView("outline");
        requestAnimationFrame(() => focusRef.current?.());
        return;
      }
      const currentRows = store.rows();
      if (currentRows.length === 0) {
        emptyRef.current?.focus();
        return;
      }
      const active = focusedIdRef.current;
      if (active !== null && currentRows.some((r) => r.id === active) && apiRef.current) {
        apiRef.current.applyCaret({});
        return;
      }
      const first = currentRows[0]!;
      focusNode(first.id, { offset: store.getText(first.id).length });
    };
    focusRef.current = focusOutline;
    return () => {
      if (focusRef.current === focusOutline) focusRef.current = null;
    };
  }, [focusRef, store, focusNode, view]);

  const focusPageChildren = useCallback(() => {
    const first = store.rows()[0];
    if (first) focusNode(first.id, { offset: store.getText(first.id).length });
    else emptyRef.current?.focus();
  }, [store, focusNode]);

  const deletePageRoot = useCallback(() => {
    if (readOnlyRef.current) return;
    const id = store.zoomRootId;
    if (id === null) return;
    const node = store.state.liveNode(id);
    const parentId = node ? store.liveParentOf(node) : null;
    if (!store.deleteForward(id)) return;
    if (!store.state.isLive(id)) navigatePage(null, parentId ?? undefined);
  }, [store, navigatePage]);

  const withFocusedRow = useCallback(
    (action: (id: NodeId) => void, keepCaret = true) => {
      if (readOnlyRef.current) return;
      const id = focusedIdRef.current;
      if (id === null || !store.state.isLive(id)) return;
      apiRef.current?.commit();
      action(id);
      if (keepCaret) requestAnimationFrame(() => apiRef.current?.applyCaret({}));
    },
    [store],
  );

  const addFocusedChild = useCallback(() => {
    if (readOnlyRef.current) return;
    const id = focusedIdRef.current;
    if (id === null || !store.state.isLive(id)) return;
    apiRef.current?.commit();
    const node = store.state.liveNode(id);
    if (node?.collapsed) store.toggleCollapse(id, false);
    const child = store.insertNode({ parentId: id, text: "" });
    if (child) focusNode(child, { offset: 0 });
  }, [store, focusNode]);

  const deleteNodeFocused = useCallback(
    (id: NodeId) => {
      if (readOnlyRef.current) return;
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

  const clipboardRoots = useCallback(
    (id: NodeId): NodeId[] => {
      const selected = selectedIdsRef.current;
      const ids = selected.length > 1 && selected.includes(id) ? selected : [id];
      return store.selectedRoots(ids);
    },
    [store],
  );

  const copyNode = useCallback(
    (e: ClipboardEvent<HTMLTextAreaElement>, id: NodeId) => {
      e.preventDefault();
      const roots = clipboardRoots(id);
      if (roots.length === 0) return;
      e.clipboardData.setData(SUBTREE_MIME, store.subtreeJson(roots));
      e.clipboardData.setData("text/plain", store.markdown(roots));
    },
    [store, clipboardRoots],
  );

  const removeRootsAndFocus = useCallback(
    (roots: readonly NodeId[]) => {
      if (readOnlyRef.current || roots.length === 0) return;
      const before = store.rows();
      const idx = before.findIndex((r) => r.id === roots[0]);
      if (!store.removeSubtrees(roots)) return;
      clearSelection();
      const after = store.rows();
      if (after.length === 0) {
        focusedIdRef.current = null;
        setFocusedId(null);
        return;
      }
      const next = after[Math.min(idx < 0 ? 0 : idx, after.length - 1)]!;
      focusNode(next.id, { offset: store.getText(next.id).length });
    },
    [store, focusNode, clearSelection],
  );

  const cutNode = useCallback(
    (e: ClipboardEvent<HTMLTextAreaElement>, id: NodeId) => {
      copyNode(e, id);
      removeRootsAndFocus(clipboardRoots(id));
    },
    [copyNode, clipboardRoots, removeRootsAndFocus],
  );

  const toggleCheckbox = useCallback(
    (id: NodeId) => {
      if (readOnlyRef.current) return;
      if (id === focusedIdRef.current) apiRef.current?.commit();
      store.toggleCheckbox(id);
    },
    [store],
  );

  const filterByTag = useCallback((tag: string) => {
    apiRef.current?.commit();
    setSearchOpen(true);
    setSearchQuery(`tag:${tag}`);
    setSearchActive(0);
  }, []);

  const applyTokenEdit = useCallback(
    (rowId: NodeId, token: RichTokenClick, replacement: string) => {
      if (readOnlyRef.current) return;
      const current = store.getText(rowId);
      let start = token.start;
      let end = token.end;
      if (current.slice(start, end) !== token.text) {
        const found = current.indexOf(token.text);
        if (found < 0) return;
        start = found;
        end = found + token.text.length;
      }
      store.setText(rowId, current.slice(0, start) + replacement + current.slice(end));
    },
    [store],
  );

  const dragSelectedIds = useCallback((sourceId: NodeId): NodeId[] => {
    const selected = selectedIdsRef.current;
    return selected.length > 1 && selected.includes(sourceId) ? selected : [sourceId];
  }, []);

  const onRowDragStart = useCallback((e: DragEvent<HTMLElement>, id: NodeId) => {
    if (readOnlyRef.current) {
      e.preventDefault();
      return;
    }
    apiRef.current?.commit();
    // Blur first: moving a focused textarea in the DOM makes Chromium emit an
    // empty input event that would otherwise clear the row's text.
    const active = document.activeElement as HTMLElement | null;
    if (active?.tagName === "TEXTAREA") active.blur();
    dragSourceRef.current = id;
    setDraggingId(id);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", id);
  }, []);

  const onRowDragEnd = useCallback(() => {
    dragSourceRef.current = null;
    setDraggingId(null);
    setDropTarget(null);
  }, []);

  const onRowDragOver = useCallback((e: DragEvent<HTMLElement>, id: NodeId) => {
    if (readOnlyRef.current || dragSourceRef.current === null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const rect = e.currentTarget.getBoundingClientRect();
    const rel = rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0.5;
    const position: DropPosition = rel < 0.3 ? "before" : rel > 0.7 ? "after" : "inside";
    setDropTarget((prev) => (prev?.id === id && prev.position === position ? prev : { id, position }));
    const viewport = viewportRef.current;
    if (viewport) {
      const vr = viewport.getBoundingClientRect();
      const edge = 36;
      if (e.clientY < vr.top + edge) viewport.scrollBy({ top: -18 });
      else if (e.clientY > vr.bottom - edge) viewport.scrollBy({ top: 18 });
    }
  }, []);

  const onRowDrop = useCallback(
    (e: DragEvent<HTMLElement>, targetId: NodeId) => {
      e.preventDefault();
      if (readOnlyRef.current) return;
      const sourceId = dragSourceRef.current;
      const position = dropTarget?.id === targetId ? dropTarget.position : "after";
      dragSourceRef.current = null;
      setDraggingId(null);
      setDropTarget(null);
      if (sourceId === null) return;
      apiRef.current?.commit();
      const ids = dragSelectedIds(sourceId);
      if (store.dropNodes(ids, targetId, position)) {
        clearSelection();
        requestAnimationFrame(() => apiRef.current?.applyCaret({}));
      }
    },
    [store, dropTarget, dragSelectedIds, clearSelection],
  );

  const pasteNode = useCallback(
    (e: ClipboardEvent<HTMLTextAreaElement>, id: NodeId) => {
      if (readOnlyRef.current) return;
      const dt = e.clipboardData;
      if (!dt) return;
      const ids = store.pasteAtNode(id, dt.getData(SUBTREE_MIME), dt.getData("text/plain"));
      if (ids.length > 0) focusNode(ids[0], { offset: 0 });
    },
    [store, focusNode],
  );

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>, id: NodeId) => {
      if (readOnlyRef.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
      const el = e.currentTarget;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key;
      const flush = () => apiRef.current?.commit();
      const selectedNow = selectedIdsRef.current;
      const bulk = selectedNow.length > 1 ? selectedNow : null;

      if (mod && key.toLowerCase() === "z") {
        e.preventDefault();
        flush();
        clearSelection();
        if (e.shiftKey) store.redo();
        else store.undo();
        return;
      }
      if (mod && key.toLowerCase() === "y") {
        e.preventDefault();
        flush();
        clearSelection();
        store.redo();
        return;
      }
      if (mod && e.shiftKey && key === "Enter") {
        e.preventDefault();
        flush();
        if (bulk) store.toggleCheckboxMany(bulk);
        else store.toggleCheckbox(id);
        return;
      }
      if (mod && key === "Enter") {
        e.preventDefault();
        flush();
        if (bulk) store.toggleCollapseMany(bulk);
        else store.toggleCollapse(id);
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
        if (bulk) removeRootsAndFocus(store.selectedRoots(bulk));
        else deleteNodeFocused(id);
        return;
      }
      if (key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        flush();
        if (el.value === "") {
          const node = store.state.liveNode(id);
          if (node && store.liveParentOf(node) !== null) {
            store.outdent(id);
            focusNode(id, { offset: 0 });
            return;
          }
        }
        const originalText = store.getText(id);
        const checkbox = parseCheckboxPrefix(originalText);
        const prefixLen = checkbox?.bodyStart ?? 0;
        const offset = el.selectionStart + prefixLen;
        const newId = store.splitNode(id, offset);
        if (newId) {
          if (checkbox) {
            // Keep column/list prefix but start the next task unchecked.
            const listPrefix = originalText.slice(0, checkbox.markerStart);
            const remainder = store.getText(newId);
            store.setText(newId, `${listPrefix}[ ] ${remainder}`);
          }
          focusNode(newId, { offset: 0 });
        } else focusNode(id, { offset });
        return;
      }
      if (key === "Tab") {
        e.preventDefault();
        flush();
        if (bulk) {
          if (e.shiftKey) store.outdentMany(bulk);
          else store.indentMany(bulk);
        } else if (e.shiftKey) store.outdent(id);
        else store.indent(id);
        return;
      }
      if ((e.altKey || e.metaKey) && e.shiftKey && (key === "ArrowUp" || key === "ArrowDown")) {
        e.preventDefault();
        flush();
        if (bulk) {
          if (key === "ArrowUp") store.moveUpMany(bulk);
          else store.moveDownMany(bulk);
        } else if (key === "ArrowUp") store.moveUp(id);
        else store.moveDown(id);
        return;
      }
      if (key === "Backspace" && el.selectionStart === 0 && el.selectionEnd === 0) {
        flush();
        const prefix = parseCheckboxPrefix(store.getText(id));
        if (prefix) {
          // Empty task: first Backspace removes the checkbox; otherwise keep the
          // hidden marker and let the native textarea no-op at body start.
          if (el.value === "") {
            e.preventDefault();
            store.setText(id, "");
          }
          return;
        }
        e.preventDefault();
        const res = store.backspaceAtStart(id);
        if (res) focusNode(res.targetId, { offset: res.offset });
        return;
      }
      if (
        e.shiftKey &&
        !mod &&
        !e.altKey &&
        (key === "ArrowUp" || key === "ArrowDown") &&
        el.selectionStart === el.selectionEnd
      ) {
        const up = key === "ArrowUp";
        const before = el.value.slice(0, el.selectionStart);
        const after = el.value.slice(el.selectionStart);
        const atBoundary = up ? !before.includes("\n") : !after.includes("\n");
        if (atBoundary) {
          e.preventDefault();
          flush();
          const currentRows = store.rows();
          const anchor = selectionAnchorRef.current ?? id;
          const currentFocus = selectionFocusRef.current ?? id;
          const focusIdx = currentRows.findIndex((r) => r.id === currentFocus);
          const baseIdx =
            focusIdx >= 0 ? focusIdx : currentRows.findIndex((r) => r.id === id);
          if (baseIdx < 0) return;
          const nextIdx = Math.max(0, Math.min(currentRows.length - 1, baseIdx + (up ? -1 : 1)));
          const target = currentRows[nextIdx];
          if (!target) return;
          setSelectionRange(anchor, target.id);
          virtualizer.scrollToIndex(nextIdx, { align: "auto" });
          return;
        }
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
        flush();
        const prefixLen = parseCheckboxPrefix(store.getText(id))?.bodyStart ?? 0;
        const column = columnRef.current ?? lineColumn + prefixLen;
        columnRef.current = column;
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
    [store, focusNode, zoomInto, zoomOut, deleteNodeFocused, clearSelection, removeRootsAndFocus, setSelectionRange, virtualizer],
  );

  // Keep the focused row rendered and scrolled into view.
  useEffect(() => {
    if (view !== "outline" || focusedId === null) return;
    const idx = store.rows().findIndex((r) => r.id === focusedId);
    if (idx >= 0) virtualizer.scrollToIndex(idx, { align: "auto" });
  }, [focusedId, structVersion, store, virtualizer, view]);

  // Drop a dead page root and recover focus when the focused row disappears.
  useEffect(() => {
    if (store.zoomRootId !== null && !store.state.isLive(store.zoomRootId)) {
      store.setZoom(null);
      syncHash(null, "replace");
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
    const isPage = store.zoomRootId !== null && store.zoomChildrenOnly;
    if (isPage && focusedId === null) return;
    if (
      focusedId === null &&
      reveal &&
      reveal.outlineId === outlineId &&
      currentRows.some((row) => row.id === reveal.nodeId)
    ) {
      return;
    }
    if (focusedId === null) {
      // On phones, wait for an explicit tap instead of auto-focusing the first
      // row (which would raise the soft keyboard after page/outline switches).
      if (isMobileApp) return;
      const target = currentRows[0];
      focusNode(target.id, { offset: store.getText(target.id).length });
      return;
    }
    if (!currentRows.some((r) => r.id === focusedId)) {
      const target = currentRows[0];
      focusNode(target.id, { offset: store.getText(target.id).length });
    }
  }, [structVersion, focusedId, store, focusNode, syncHash, reveal, outlineId]);

  const createFirstNode = () => {
    if (readOnlyRef.current) return;
    if (store.zoomRootId !== null && !store.state.isLive(store.zoomRootId)) store.setZoom(null);
    const parentId = store.zoomRootId !== null && store.zoomChildrenOnly ? store.zoomRootId : null;
    const id = store.insertNode({ parentId, text: "" });
    if (id) focusNode(id, { offset: 0 });
  };

  const searchCountText = !searchQuery.trim()
    ? ""
    : !searchSearched
      ? "Searching…"
      : `${searchResults.length} ${searchResults.length === 1 ? "match" : "matches"}`;

  return (
    <div className="outline-view">
      <div className="view-switch" role="tablist" aria-label="Outline views">
        {VIEW_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={view === tab.id}
            className={view === tab.id ? "active" : ""}
            data-view={tab.id}
            onClick={() => switchView(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>
      {readOnly && (
        <div className="readonly-banner" role="status">
          View only — shared outline
        </div>
      )}
      {view === "outline" ? (
        <>
      {pageMode && store.zoomRootId !== null && (
        <NodePageHeader
          key={store.zoomRootId}
          store={store}
          rootId={store.zoomRootId}
          outlineTitle={outlineTitle}
          onNavigate={(id) => navigatePage(id)}
          onEnter={focusPageChildren}
          onZoomOut={zoomOut}
          onDeleteRoot={deletePageRoot}
          onTagClick={filterByTag}
          onShareNode={
            !readOnly && onShareNode && store.zoomRootId !== null
              ? () => onShareNode(store.zoomRootId!)
              : undefined
          }
          readOnly={readOnly}
        />
      )}
      {searchOpen && (
        <div className="search-bar" role="search" aria-label="Search">
          <input
            ref={searchInputRef}
            className="search-input"
            type="text"
            aria-label="Search outline"
            placeholder="Search rows… (tag:work has:reminder due:today)"
            spellCheck={false}
            autoComplete="off"
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setSearchActive(0);
            }}
            onKeyDown={handleSearchKeyDown}
          />
          <span className="search-count" role="status" aria-live="polite">
            {searchCountText}
          </span>
          <button
            type="button"
            className="search-close"
            aria-label="Close search"
            title="Close search (Esc)"
            onClick={closeSearch}
          >
            <Icon name="close" size={14} />
          </button>
        </div>
      )}
      {focusedId !== null && (backlinks.length > 0 || focusedTags.length > 0) && (
        <div className="links-bar" aria-label="Row links and tags">
          {focusedTags.length > 0 && (
            <span className="links-group">
              Tags:{" "}
              {focusedTags.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  className="tag-chip"
                  onClick={() => filterByTag(tag)}
                >
                  #{tag}
                </button>
              ))}
            </span>
          )}
          {backlinks.length > 0 && (
            <span className="links-group">
              Referenced by:{" "}
              {backlinks.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className="backlink-chip"
                  title={entry.text}
                  onClick={() => openMirror(entry.id)}
                >
                  {entry.text.length > 40 ? `${entry.text.slice(0, 37)}…` : entry.text || "(empty)"}
                </button>
              ))}
            </span>
          )}
        </div>
      )}
      {showingSearch && searchResults.length === 0 ? (
        <p className="search-empty">No matches for “{searchQuery.trim()}”</p>
      ) : rows.length === 0 && !showingSearch ? (
        readOnly ? (
          <div className="outline-empty read-only">
            <p>{pageMode ? "No child items" : "Empty outline"}</p>
            <p className="hint">Only editors can add items to this shared outline.</p>
          </div>
        ) : (
          <div
            ref={emptyRef}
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
            <p>{pageMode ? "No child items" : "Empty outline"}</p>
            <p className="hint">
              {pageMode
                ? "Click or tap to add the first child"
                : "Click or tap to add the first item"}
            </p>
          </div>
        )
      ) : (
        <div ref={viewportRef} className="outline-scroll">
          <div
            ref={canvasRef}
            className="outline-canvas"
            style={{ height: `${virtualizer.getTotalSize()}px` }}
          >
            {hierarchyPath !== null && !showingSearch && (
              <svg
                className="hierarchy-path"
                aria-hidden="true"
                data-testid="hierarchy-path"
                width="100%"
                height="100%"
              >
                <path d={hierarchyPath} />
              </svg>
            )}
            {virtualizer.getVirtualItems().map((vi) => {
              if (showingSearch) {
                const hit = searchResults[vi.index];
                if (!hit) return null;
                return (
                  <div
                    key={`search-${hit.id}`}
                    data-index={vi.index}
                    ref={virtualizer.measureElement}
                    className="row-wrap"
                    style={{ transform: `translateY(${vi.start}px)` }}
                  >
                    <div
                      className="row search-result-row"
                      data-depth={hit.depth}
                      data-testid="search-result-row"
                      style={{ "--depth": hit.depth } as CSSProperties}
                    >
                      <button
                        type="button"
                        className="search-result-button"
                        onClick={() => jumpToHit(hit)}
                      >
                        <HighlightedText
                          text={hit.text}
                          matchIndex={hit.matchIndex}
                          matchLength={hit.matchLength}
                        />
                      </button>
                    </div>
                  </div>
                );
              }
              const row = rows[vi.index];
              if (!row) return null;
              const focused = row.id === focusedId;
              const rowPeers = peersByNode.get(row.id) ?? EMPTY_PEERS;
              const selected = selectedIds.length > 1 && selectedSet.has(row.id);
              const drop =
                dropTarget?.id === row.id ? `drop-${dropTarget.position}` : "";
              const rowClass = [
                "row",
                focused ? "focused" : "",
                selected ? "selected" : "",
                draggingId === row.id ? "dragging" : "",
                drop,
              ]
                .filter(Boolean)
                .join(" ");
              return (
                <div
                  key={row.id}
                  data-index={vi.index}
                  ref={virtualizer.measureElement}
                  className={`row-wrap${draggingId === row.id ? " dragging-wrap" : ""}`}
                  style={{ transform: `translateY(${vi.start}px)` }}
                >
                  <div
                    className={rowClass}
                    data-depth={row.depth}
                    data-node-id={row.id}
                    data-testid="outline-row"
                    data-selected={selected ? "true" : undefined}
                    style={{ "--depth": row.depth } as CSSProperties}
                    onDragOver={(e) => onRowDragOver(e, row.id)}
                    onDrop={(e) => onRowDrop(e, row.id)}
                  >
                    <span
                      className="drag-handle"
                      draggable={!readOnly}
                      aria-hidden="true"
                      title="Drag to move"
                      onDragStart={(e) => onRowDragStart(e, row.id)}
                      onDragEnd={onRowDragEnd}
                    >
                      <Icon name="grip" size={14} />
                    </span>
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
                        <Icon name="chevronRight" size={14} />
                      </button>
                    ) : (
                      <span className="triangle-spacer" aria-hidden="true" />
                    )}
                    <button
                      type="button"
                      className="bullet"
                      aria-label="Open node page"
                      title="Open node page"
                      onClick={() => zoomInto(row.id)}
                    >
                      <span className="bullet-dot" aria-hidden="true" />
                    </button>
                    {focused ? (
                      <RowEditor
                        onRemoteMergeConflict={onRemoteMergeConflict}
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
                        onToggleCheckbox={() => toggleCheckbox(row.id)}
                        readOnly={readOnly}
                        remotePeers={rowPeers}
                        onSelectionChange={(anchor, focus) =>
                          reportRowSelection(row.id, anchor, focus)
                        }
                      />
                    ) : (
                      <RowText
                        store={store}
                        id={row.id}
                        onFocus={(shiftKey) => {
                          if (shiftKey) {
                            const anchor = selectionAnchorRef.current ?? focusedIdRef.current ?? row.id;
                            setSelectionRange(anchor, row.id);
                            focusNode(
                              row.id,
                              { offset: store.getText(row.id).length },
                              true,
                            );
                          } else {
                            focusNode(row.id, { offset: store.getText(row.id).length });
                          }
                        }}
                        onTokenClick={(token) => setTokenEdit({ rowId: row.id, token })}
                        onMirrorClick={openMirror}
                        onTagClick={filterByTag}
                        onToggleCheckbox={toggleCheckbox}
                        resolveMirror={resolveMirror}
                        readOnly={readOnly}
                        remotePeers={rowPeers}
                      />
                    )}
                    <RowStatusControls store={store} id={row.id} readOnly={readOnly} />
                    {rowPeers.length > 0 && (
                      <span className="row-peer-badges" aria-label="Users on this row">
                        {rowPeers.slice(0, 3).map((peer) => (
                          <span
                            key={peer.clientId}
                            className="row-peer-badge"
                            style={peerBadgeStyle(peer.color)}
                            title={`${peer.username} is here`}
                          >
                            {peer.username}
                          </span>
                        ))}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
      {!readOnly && focusedId !== null && store.state.isLive(focusedId) && (
        <MobileEditBar
          store={store}
          id={focusedId}
          onOutdent={() => withFocusedRow((id) => store.outdent(id))}
          onIndent={() => withFocusedRow((id) => store.indent(id))}
          onMoveUp={() => withFocusedRow((id) => store.moveUp(id))}
          onMoveDown={() => withFocusedRow((id) => store.moveDown(id))}
          onAddChild={addFocusedChild}
          onDelete={() => withFocusedRow(deleteNodeFocused, false)}
          onCycleProgress={() => withFocusedRow((id) => store.cycleProgress(id))}
          onCycleHorizon={() => withFocusedRow((id) => store.cycleHorizon(id))}
        />
      )}
        </>
      ) : view === "kanban" ? (
        <KanbanView
          store={store}
          readOnly={readOnly}
          onOpenNode={openNodeFromView}
          onTagClick={(tag) => {
            setView("outline");
            filterByTag(tag);
          }}
        />
      ) : (
        <TasksView
          store={store}
          readOnly={readOnly}
          onOpenNode={openNodeFromView}
          onTagClick={(tag) => {
            setView("outline");
            filterByTag(tag);
          }}
        />
      )}
      {tokenEdit && (
        <TokenEditor
          token={tokenEdit.token}
          onApply={(replacement) => applyTokenEdit(tokenEdit.rowId, tokenEdit.token, replacement)}
          onClose={() => setTokenEdit(null)}
        />
      )}
    </div>
  );
}
