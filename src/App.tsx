import { save } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useRef, useState } from "react";
import { initCrdt } from "./crdt";
import { isTauri } from "./ipc";
import { buildClipboardNodes, toOpml } from "./model/clipboard";
import { newId } from "./model/id";
import {
  IpcStorage,
  createOutline,
  emptyIndex,
  openOutline,
  readIndex,
  writeIndex,
  writeTextFile,
} from "./persistence";
import type { OpenedOutline, OutlineIndexFile, SessionOptions, SaveStatus } from "./persistence";
import { markInteractive, markStartup } from "./startup";
import { OutlineView } from "./ui/OutlineView";
import { Sidebar } from "./ui/Sidebar";

type ExportFormat = "markdown" | "opml" | "json";

function activateSessionState(
  opened: OpenedOutline,
  idx: OutlineIndexFile,
  refs: {
    sessionRef: { current: OpenedOutline["session"] | null };
    indexRef: { current: OutlineIndexFile | null };
  },
  setters: {
    setIndex: (i: OutlineIndexFile) => void;
    setSession: (s: OpenedOutline["session"]) => void;
    setTitle: (t: string) => void;
  },
): void {
  refs.sessionRef.current = opened.session;
  refs.indexRef.current = idx;
  setters.setIndex(idx);
  setters.setSession(opened.session);
  setters.setTitle(opened.store.title());
}

export default function App() {
  const [index, setIndex] = useState<OutlineIndexFile | null>(null);
  const [session, setSession] = useState<OpenedOutline["session"] | null>(null);
  const [status, setStatus] = useState<SaveStatus>("saved");
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState("");

  const storageRef = useRef(new IpcStorage());
  const sessionRef = useRef<OpenedOutline["session"] | null>(null);
  const indexRef = useRef<OutlineIndexFile | null>(null);
  const openTokenRef = useRef(0);
  const indexTimerRef = useRef<number | null>(null);
  const titleUnsubRef = useRef<(() => void) | null>(null);
  const readyMarkedRef = useRef(false);

  const sessionOptions = useRef<SessionOptions>({
    onStatus: (s) => {
      setStatus(s);
      if (s === "saved") setError(null);
    },
    onError: (e) => setError(e instanceof Error ? e.message : String(e)),
  }).current;

  useEffect(() => {
    markStartup("react_mounted");
    markInteractive();
  }, []);

  const writeIndexNow = useCallback((next: OutlineIndexFile) => {
    clearTimeout(indexTimerRef.current ?? undefined);
    indexTimerRef.current = null;
    void writeIndex(storageRef.current, next).catch((e) =>
      setError(e instanceof Error ? e.message : String(e)),
    );
  }, []);

  const writeIndexSoon = useCallback((next: OutlineIndexFile) => {
    indexRef.current = next;
    setIndex(next);
    clearTimeout(indexTimerRef.current ?? undefined);
    indexTimerRef.current = window.setTimeout(() => {
      indexTimerRef.current = null;
      writeIndexNow(next);
    }, 250);
  }, [writeIndexNow]);

  const activate = useCallback(
    (opened: OpenedOutline, idx: OutlineIndexFile) => {
      titleUnsubRef.current?.();
      activateSessionState(opened, idx, { sessionRef, indexRef }, { setIndex, setSession, setTitle });
      titleUnsubRef.current = opened.store.subscribe(() => {
        const t = opened.store.title();
        setTitle((prev) => (prev === t ? prev : t));
      });
      if (!readyMarkedRef.current) {
        readyMarkedRef.current = true;
        markStartup("outline_ready");
      }
    },
    [],
  );

  const closeCurrent = useCallback(async () => {
    const prev = sessionRef.current;
    sessionRef.current = null;
    titleUnsubRef.current?.();
    titleUnsubRef.current = null;
    if (prev) {
      await prev.flush();
      prev.dispose();
      prev.store.close();
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const storage = storageRef.current;
      try {
        await initCrdt();
        let idx = await readIndex(storage);
        if (idx.outlines.length === 0) {
          const id = newId();
          const outlineTitle = "My outline";
          const created = await createOutline(id, outlineTitle, storage, sessionOptions);
          idx = {
            version: 1,
            outlines: [{ id, title: outlineTitle, updatedAt: Date.now() }],
            lastOpenedId: id,
          };
          await writeIndex(storage, idx);
          if (!cancelled) activate(created, idx);
        } else {
          const targetId =
            idx.lastOpenedId && idx.outlines.some((o) => o.id === idx.lastOpenedId)
              ? idx.lastOpenedId
              : idx.outlines[0].id;
          const opened = await openOutline(targetId, storage, sessionOptions);
          if (!cancelled) activate(opened, { ...idx, lastOpenedId: targetId });
        }
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : String(e));
          setIndex(emptyIndex());
        }
      }
    })();
    return () => {
      cancelled = true;
      void closeCurrent();
    };
  }, [activate, closeCurrent, sessionOptions]);

  useEffect(() => {
    const flush = () => {
      void sessionRef.current?.flush();
    };
    const onHide = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("beforeunload", flush);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("beforeunload", flush);
      document.removeEventListener("visibilitychange", onHide);
      clearTimeout(indexTimerRef.current ?? undefined);
    };
  }, []);

  const switchTo = useCallback(
    async (id: string) => {
      const idx = indexRef.current;
      if (!idx || sessionRef.current?.id === id) return;
      const token = ++openTokenRef.current;
      await closeCurrent();
      let opened: OpenedOutline;
      try {
        opened = await openOutline(id, storageRef.current, sessionOptions);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        return;
      }
      if (token !== openTokenRef.current) {
        opened.session.dispose();
        opened.store.close();
        return;
      }
      const next = { ...idx, lastOpenedId: id };
      writeIndexSoon(next);
      activate(opened, next);
    },
    [activate, closeCurrent, sessionOptions, writeIndexSoon],
  );

  const newOutline = useCallback(async () => {
    const idx = indexRef.current;
    if (!idx) return;
    const storage = storageRef.current;
    const id = newId();
    const outlineTitle = "Untitled outline";
    const token = ++openTokenRef.current;
    await closeCurrent();
    try {
      const created = await createOutline(id, outlineTitle, storage, sessionOptions);
      if (token !== openTokenRef.current) {
        created.session.dispose();
        created.store.close();
        return;
      }
      const next: OutlineIndexFile = {
        ...idx,
        outlines: [...idx.outlines, { id, title: outlineTitle, updatedAt: Date.now() }],
        lastOpenedId: id,
      };
      writeIndexSoon(next);
      activate(created, next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [activate, closeCurrent, sessionOptions, writeIndexSoon]);

  const deleteOutline = useCallback(
    async (id: string) => {
      const idx = indexRef.current;
      if (!idx) return;
      const storage = storageRef.current;
      if (sessionRef.current?.id === id) await closeCurrent();
      try {
        await storage.remove(id);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
      let next: OutlineIndexFile = {
        ...idx,
        outlines: idx.outlines.filter((o) => o.id !== id),
        lastOpenedId: idx.lastOpenedId === id ? null : idx.lastOpenedId,
      };
      try {
        if (next.outlines.length === 0) {
          const nid = newId();
          const ntitle = "My outline";
          const created = await createOutline(nid, ntitle, storage, sessionOptions);
          next = {
            version: 1,
            outlines: [{ id: nid, title: ntitle, updatedAt: Date.now() }],
            lastOpenedId: nid,
          };
          writeIndexSoon(next);
          activate(created, next);
          return;
        }
        const target = next.lastOpenedId ?? next.outlines[0].id;
        next = { ...next, lastOpenedId: target };
        writeIndexSoon(next);
        if (!sessionRef.current) {
          const opened = await openOutline(target, storage, sessionOptions);
          activate(opened, next);
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [activate, closeCurrent, sessionOptions, writeIndexSoon],
  );

  const rename = useCallback(
    (value: string) => {
      const current = sessionRef.current;
      if (!current) return;
      current.store.setTitle(value);
      setTitle(value);
      const idx = indexRef.current;
      if (!idx) return;
      writeIndexSoon({
        ...idx,
        outlines: idx.outlines.map((o) =>
          o.id === current.id ? { ...o, title: value, updatedAt: Date.now() } : o,
        ),
      });
    },
    [writeIndexSoon],
  );

  const doExport = useCallback(async (format: ExportFormat) => {
    const current = sessionRef.current;
    if (!current) return;
    const store = current.store;
    const ids = store.topLevelIds();
    const outlineTitle = store.title() || "outline";
    const nodes = buildClipboardNodes(store.state, ids, (id) => store.getText(id));
    let contents: string;
    let ext: string;
    let label: string;
    if (format === "markdown") {
      contents = `${store.markdown(ids)}\n`;
      ext = "md";
      label = "Markdown";
    } else if (format === "opml") {
      contents = toOpml(nodes, outlineTitle);
      ext = "opml";
      label = "OPML";
    } else {
      contents = JSON.stringify(
        { kind: "au-outline/export", version: 1, title: outlineTitle, nodes },
        null,
        2,
      );
      ext = "json";
      label = "JSON";
    }
    const safeTitle = outlineTitle.replace(/[\\/:*?"<>|]+/g, "-").trim() || "outline";
    const fileName = `${safeTitle}.${ext}`;
    if (isTauri) {
      try {
        const path = await save({
          defaultPath: fileName,
          filters: [{ name: label, extensions: [ext] }],
        });
        if (!path) return;
        await writeTextFile(path, contents);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    } else {
      const blob = new Blob([contents], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    }
  }, []);

  return (
    <div className="app">
      <Sidebar
        index={index}
        currentId={session?.id ?? null}
        onNew={newOutline}
        onSelect={switchTo}
        onDelete={deleteOutline}
      />
      <main className="main">
        {session ? (
          <>
            <header className="topbar">
              <input
                className="title-input"
                aria-label="Outline title"
                value={title}
                spellCheck={false}
                onChange={(e) => rename(e.target.value)}
                onBlur={() => {
                  const idx = indexRef.current;
                  if (idx) writeIndexNow(idx);
                  void sessionRef.current?.flush();
                }}
              />
              <select
                className="export-select"
                aria-label="Export outline"
                value=""
                onChange={(e) => {
                  const value = e.target.value as ExportFormat | "";
                  e.target.value = "";
                  if (value) void doExport(value);
                }}
              >
                <option value="">Export…</option>
                <option value="markdown">Markdown</option>
                <option value="opml">OPML</option>
                <option value="json">JSON</option>
              </select>
            </header>
            <OutlineView store={session.store} onFlushSave={() => void sessionRef.current?.flush()} />
          </>
        ) : (
          <div className="loading">Loading…</div>
        )}
      </main>
      <footer className="status" role="status">
        {error
          ? `Storage error: ${error}`
          : status === "saving"
            ? "Saving…"
            : status === "error"
              ? "Save failed — retrying"
              : "Saved locally"}
      </footer>
    </div>
  );
}
