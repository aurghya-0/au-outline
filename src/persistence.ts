import type { VersionVector } from "loro-crdt";
import { recordHistoryCheckpoint } from "./history";
import { base64ToBytes, bytesToBase64, invoke } from "./ipc";
import { OutlineStore } from "./store/outlineStore";

export interface OpenOutlineData {
  snapshot: Uint8Array | null;
  records: Uint8Array[];
}

export interface OutlineStorage {
  open(id: string): Promise<OpenOutlineData>;
  append(id: string, record: Uint8Array): Promise<void>;
  /** Optional synchronous unload journal (browser localStorage fallback). */
  journal?(id: string, record: Uint8Array): void;
  compact(id: string, snapshot: Uint8Array): Promise<void>;
  remove(id: string): Promise<void>;
  /** Optional recoverable delete; IpcStorage/FsOutlineStorage move to trash. */
  trashOutline?(id: string): Promise<string>;
  readIndex(): Promise<string | null>;
  writeIndex(json: string): Promise<void>;
  /** Local history checkpoints; optional so simple test storage can skip it. */
  readHistory?(id: string): Promise<string | null>;
  writeHistory?(id: string, json: string): Promise<void>;
}

/** Storage backed by Tauri commands (browser fallback lives in ipc.ts). */
export class IpcStorage implements OutlineStorage {
  async open(id: string): Promise<OpenOutlineData> {
    const res = await invoke<{ snapshotB64: string | null; recordsB64: string[] }>("outline_open", { id });
    return {
      snapshot: res.snapshotB64 ? base64ToBytes(res.snapshotB64) : null,
      records: res.recordsB64.map(base64ToBytes),
    };
  }

  async append(id: string, record: Uint8Array): Promise<void> {
    await invoke("outline_append", { id, recordB64: bytesToBase64(record) });
  }

  async compact(id: string, snapshot: Uint8Array): Promise<void> {
    await invoke("outline_compact", { id, snapshotB64: bytesToBase64(snapshot) });
  }

  async remove(id: string): Promise<void> {
    await invoke("outline_delete", { id });
  }

  async trashOutline(id: string): Promise<string> {
    return invoke<string>("outline_trash", { id });
  }

  async readIndex(): Promise<string | null> {
    return invoke<string | null>("index_read");
  }

  async writeIndex(json: string): Promise<void> {
    await invoke("index_write", { json });
  }

  async readHistory(id: string): Promise<string | null> {
    return invoke<string | null>("outline_history_read", { id });
  }

  async writeHistory(id: string, json: string): Promise<void> {
    await invoke("outline_history_write", { id, json });
  }
}

export async function writeTextFile(path: string, contents: string): Promise<void> {
  await invoke("write_text_file", { path, contents });
}

export async function readTextFile(path: string): Promise<string> {
  return invoke<string>("read_text_file", { path });
}

export type OutlineRole = "owner" | "editor" | "viewer";

export interface OutlineIndexEntry {
  id: string;
  title: string;
  updatedAt: number;
  role?: OutlineRole;
  ownerId?: string;
  ownerName?: string;
}

export interface OutlineIndexFile {
  version: 1;
  outlines: OutlineIndexEntry[];
  lastOpenedId: string | null;
  /** Remote outline ids deleted locally; discovery must not re-add them. */
  hiddenRemoteIds?: string[];
}

export function emptyIndex(): OutlineIndexFile {
  return { version: 1, outlines: [], lastOpenedId: null };
}

export async function readIndex(storage: OutlineStorage): Promise<OutlineIndexFile> {
  const raw = await storage.readIndex();
  if (!raw) return emptyIndex();
  try {
    const data = JSON.parse(raw) as Partial<OutlineIndexFile>;
    const outlines: OutlineIndexEntry[] = [];
    if (Array.isArray(data.outlines)) {
      for (const item of data.outlines) {
        if (
          typeof item === "object" &&
          item !== null &&
          typeof (item as OutlineIndexEntry).id === "string" &&
          typeof (item as OutlineIndexEntry).title === "string"
        ) {
          const raw = item as OutlineIndexEntry;
          const entry: OutlineIndexEntry = {
            id: raw.id,
            title: raw.title,
            updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : 0,
          };
          if (raw.role === "owner" || raw.role === "editor" || raw.role === "viewer") {
            entry.role = raw.role;
          }
          if (typeof raw.ownerId === "string") entry.ownerId = raw.ownerId;
          if (typeof raw.ownerName === "string") entry.ownerName = raw.ownerName;
          outlines.push(entry);
        }
      }
    }
    const last = typeof data.lastOpenedId === "string" ? data.lastOpenedId : null;
    const hidden = Array.isArray(data.hiddenRemoteIds)
      ? data.hiddenRemoteIds.filter((id): id is string => typeof id === "string")
      : undefined;
    const index: OutlineIndexFile = { version: 1, outlines, lastOpenedId: last };
    if (hidden && hidden.length > 0) index.hiddenRemoteIds = hidden;
    return index;
  } catch {
    return emptyIndex();
  }
}

export async function writeIndex(storage: OutlineStorage, index: OutlineIndexFile): Promise<void> {
  await storage.writeIndex(JSON.stringify(index));
}

export type SaveStatus = "saved" | "saving" | "error";

export interface SessionOptions {
  debounceMs?: number;
  compactRecords?: number;
  compactBytes?: number;
  /** Capture a history checkpoint at most this often; 0 = every save, -1 = disable. */
  historyIntervalMs?: number;
  onStatus?: (status: SaveStatus) => void;
  onError?: (error: unknown) => void;
  /** Test seam: disable the automatic retry timer after a failed save. */
  retryDelayMs?: number;
}

/**
 * Autosave for one outline: Loro update blobs appended to log.bin, compacted to a
 * snapshot after N records / bytes. One commit = one record; debounced 500 ms.
 */
export class OutlineSession {
  readonly id: string;
  readonly store: OutlineStore;
  readonly #storage: OutlineStorage;
  readonly #debounceMs: number;
  readonly #compactRecords: number;
  readonly #compactBytes: number;
  readonly #retryDelayMs: number;
  readonly #historyIntervalMs: number;
  #lastHistoryAt = 0;
  #historyQueue: Promise<void> = Promise.resolve();
  readonly #onStatus?: (status: SaveStatus) => void;
  readonly #onError?: (error: unknown) => void;
  readonly #unsubscribe: () => void;
  #lastVV: VersionVector;
  #journalVV: VersionVector;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #running: Promise<void> | null = null;
  #recordsSinceCompact = 0;
  #bytesSinceCompact = 0;
  #disposed = false;

  constructor(store: OutlineStore, id: string, storage: OutlineStorage, opts: SessionOptions = {}) {
    this.store = store;
    this.id = id;
    this.#storage = storage;
    this.#debounceMs = opts.debounceMs ?? 500;
    this.#compactRecords = opts.compactRecords ?? 1000;
    this.#compactBytes = opts.compactBytes ?? 4 * 1024 * 1024;
    this.#retryDelayMs = opts.retryDelayMs ?? 2000;
    this.#historyIntervalMs = opts.historyIntervalMs ?? 5000;
    this.#onStatus = opts.onStatus;
    this.#onError = opts.onError;
    this.#lastVV = store.versionVector();
    this.#journalVV = store.versionVector();
    this.#unsubscribe = store.subscribe(() => this.#schedule(this.#debounceMs));
  }

  #schedule(delay: number): void {
    if (this.#disposed) return;
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#timer = null;
      void this.flush();
    }, delay);
  }

  /** Persist pending changes now. Resolves even on failure (reported via onError). */
  flush(): Promise<void> {
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    const task = (): Promise<void> => {
      const run = this.#persist().catch((error) => {
        this.#onStatus?.("error");
        this.#onError?.(error);
        if (!this.#disposed) this.#schedule(this.#retryDelayMs);
      });
      return run;
    };
    // Start immediately when idle so the sync storage fallback writes before a
    // page reload/unload returns; later flushes queue behind the in-flight save.
    const result = this.#running === null ? task() : this.#running.then(task);
    let tracked: Promise<void>;
    tracked = result.finally(() => {
      if (this.#running === tracked) this.#running = null;
    });
    this.#running = tracked;
    return tracked;
  }

  async #persist(): Promise<void> {
    if (this.#disposed) return;
    if (!this.store.hasChangesSince(this.#lastVV)) return;
    const bytes = this.store.exportUpdate(this.#lastVV);
    // Capture the version vector that was actually exported. Edits committed while
    // the append is in flight must stay unsaved for the next flush.
    const exportedVV = this.store.versionVector();
    if (bytes.length > 0) {
      this.#onStatus?.("saving");
      const appending = this.#storage.append(this.id, bytes);
      // append() journals synchronously before its first await; remember that this
      // range is already journaled so an unload journal only writes the tail.
      if (this.#storage.journal) this.#journalVV = exportedVV;
      await appending;
      // Advance only after a successful append so a failed write is retried.
      this.#lastVV = exportedVV;
      this.#recordsSinceCompact++;
      this.#bytesSinceCompact += bytes.length;
      if (this.#recordsSinceCompact >= this.#compactRecords || this.#bytesSinceCompact >= this.#compactBytes) {
        const snapshot = this.store.save();
        await this.#storage.compact(this.id, snapshot);
        if (this.#storage.journal) this.#journalVV = exportedVV;
        this.#recordsSinceCompact = 0;
        this.#bytesSinceCompact = 0;
      }
      this.#onStatus?.("saved");
      this.#maybeRecordHistory("Autosave");
    }
  }

  /** Best-effort synchronous journal for browser unload while an append is queued. */
  journalPending(): void {
    if (this.#disposed || !this.#storage.journal) return;
    if (!this.store.hasChangesSince(this.#journalVV)) return;
    const bytes = this.store.exportUpdate(this.#journalVV);
    const nextVV = this.store.versionVector();
    if (bytes.length === 0) return;
    this.#storage.journal(this.id, bytes);
    this.#journalVV = nextVV;
  }

  #maybeRecordHistory(label: string): void {
    if (this.#historyIntervalMs < 0) return;
    const now = Date.now();
    if (now - this.#lastHistoryAt < this.#historyIntervalMs) return;
    this.#lastHistoryAt = now;
    this.#historyQueue = this.#historyQueue
      .then(() => recordHistoryCheckpoint(this.#storage, this.id, this.store, label, now))
      .then(
        () => undefined,
        () => {
          // History is an assistive local feature; save persistence must not fail for it.
        },
      );
  }

  /** Capture a checkpoint now (used for baseline and manual/history UI actions). */
  captureCheckpoint(label: string): Promise<void> {
    if (this.#historyIntervalMs < 0) return Promise.resolve();
    this.#lastHistoryAt = Date.now();
    this.#historyQueue = this.#historyQueue
      .then(() => recordHistoryCheckpoint(this.#storage, this.id, this.store, label, Date.now()))
      .then(
        () => undefined,
        () => {},
      );
    return this.#historyQueue;
  }

  dispose(): void {
    this.#disposed = true;
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    this.#unsubscribe();
  }
}

export interface OpenedOutline {
  session: OutlineSession;
  store: OutlineStore;
}

export async function openStore(id: string, storage: OutlineStorage): Promise<OutlineStore> {
  const data = await storage.open(id);
  const store = data.snapshot ? OutlineStore.load(data.snapshot) : OutlineStore.empty();
  for (const record of data.records) {
    try {
      store.importUpdate(record);
    } catch {
      // Torn/corrupt log tail: keep everything applied so far.
      break;
    }
  }
  return store;
}

export async function openOutline(id: string, storage: OutlineStorage, opts?: SessionOptions): Promise<OpenedOutline> {
  const store = await openStore(id, storage);
  return { session: new OutlineSession(store, id, storage, opts), store };
}

export async function createOutline(
  id: string,
  title: string,
  storage: OutlineStorage,
  opts?: SessionOptions,
): Promise<OpenedOutline> {
  const store = OutlineStore.create(title);
  await storage.compact(id, store.save());
  return { session: new OutlineSession(store, id, storage, opts), store };
}
