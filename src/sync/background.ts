import { OutlineSession, openStore } from "../persistence";
import type { OutlineStorage } from "../persistence";
import { OutlineSyncEngine } from "./engine";
import type { OutlineMemberRole, SyncApi } from "./transport";
import type { SyncStateStore } from "./engine";
import { IpcSyncStateStore } from "./stateStorage";

export interface BackgroundSyncOptions {
  storage: OutlineStorage;
  api: () => SyncApi | null;
  outlines: () => Array<{ id: string; title: string; role?: OutlineMemberRole }>;
  openOutlineId: () => string | null;
  deviceId: () => string;
  stateStore?: (id: string) => SyncStateStore;
  intervalMs?: number;
  /** Pause new background work while the UI is switching outlines. */
  isPaused?: () => boolean;
  onTitle?: (id: string, title: string) => void;
  onError?: (id: string, error: Error) => void;
  onSynced?: (id: string) => void;
  onRemoteDelete?: (id: string) => void;
}

/**
 * Syncs local outlines other than the currently open one, one at a time.
 * The active outline keeps its own live engine; this catches up idle outlines
 * from disk without loading all documents into memory at once.
 */
export class BackgroundSync {
  readonly #opts: BackgroundSyncOptions;
  #timer: ReturnType<typeof setInterval> | null = null;
  #queue: Promise<void> = Promise.resolve();
  #running = false;
  #rerun = false;
  #disposed = false;
  #activeId: string | null = null;
  #activeDone: { promise: Promise<void>; resolve: () => void } | null = null;
  #exclusive: Promise<void> = Promise.resolve();

  constructor(opts: BackgroundSyncOptions) {
    this.#opts = opts;
  }

  start(): void {
    if (this.#timer || this.#disposed) return;
    const interval = this.#opts.intervalMs ?? 30_000;
    if (interval > 0) {
      this.#timer = setInterval(() => {
        void this.syncAllNow();
      }, interval);
    }
  }

  syncAllNow(): Promise<void> {
    if (this.#disposed) return Promise.resolve();
    if (this.#running) {
      this.#rerun = true;
      return this.#queue;
    }
    this.#running = true;
    const run = this.#queue.then(async () => {
      if (this.#disposed) return;
      try {
        await this.#syncOnce();
      } finally {
        this.#running = false;
        if (this.#rerun && !this.#disposed) {
          this.#rerun = false;
          void this.syncAllNow();
        }
      }
    });
    this.#queue = run.catch(() => {});
    return run;
  }

  /** Resolves after the background job for `id`, if one is currently running. */
  async waitForOutline(id: string): Promise<void> {
    if (this.#activeId === id && this.#activeDone) await this.#activeDone.promise;
  }

  /**
   * Run an in-app mutation against `id` without racing a background sync of that
   * outline: waits for the current job and blocks new ones until `fn` finishes.
   */
  async runExclusive<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.#exclusive;
    let release!: () => void;
    this.#exclusive = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      await this.waitForOutline(id);
      return await fn();
    } finally {
      release();
    }
  }

  dispose(): void {
    this.#disposed = true;
    if (this.#timer) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
  }

  async #syncOnce(): Promise<void> {
    let api: SyncApi | null;
    try {
      api = this.#opts.api();
    } catch (error) {
      this.#opts.onError?.("", error instanceof Error ? error : new Error(String(error)));
      return;
    }
    if (!api) return;
    const outlines = this.#opts.outlines();
    for (const outline of outlines) {
      if (this.#disposed) return;
      if (this.#opts.isPaused?.()) return;
      await this.#exclusive;
      if (outline.id === this.#opts.openOutlineId()) continue;
      const done = Promise.withResolvers<void>();
      this.#activeId = outline.id;
      this.#activeDone = done;
      let remoteDeleted = false;
      try {
        const store = await openStore(outline.id, this.#opts.storage);
        const session = new OutlineSession(store, outline.id, this.#opts.storage, {
          debounceMs: 60_000,
        });
        const stateStore = this.#opts.stateStore
          ? this.#opts.stateStore(outline.id)
          : new IpcSyncStateStore(outline.id);
         const engine = new OutlineSyncEngine({
           outlineId: outline.id,
           deviceId: this.#opts.deviceId(),
           store,
           api,
           stateStore,
           pushDebounceMs: 5000,
           pullIntervalMs: 0,
           retryBaseMs: 0,
           retryMaxMs: 0,
           readOnly: outline.role === "viewer",
           remoteRequired: outline.role !== undefined && outline.role !== "owner",
           onRemoteDelete: () => {
             remoteDeleted = true;
           },
         });
        try {
          await engine.start();
          await engine.syncNow();
          if (!remoteDeleted) {
            const status = engine.status();
            if (status.phase === "offline" && status.error) throw new Error(status.error);
            await session.flush();
            const title = store.title();
            if (title && title !== outline.title) this.#opts.onTitle?.(outline.id, title);
            this.#opts.onSynced?.(outline.id);
          }
        } finally {
          engine.dispose();
          try {
            // Even a partially applied pull advanced the sync cursor; persist imported
            // updates before closing so the next sync does not skip them.
            if (!remoteDeleted) await session.flush();
          } finally {
            session.dispose();
            store.close();
          }
        }
        if (remoteDeleted) this.#opts.onRemoteDelete?.(outline.id);
      } catch (error) {
        this.#opts.onError?.(outline.id, error instanceof Error ? error : new Error(String(error)));
      } finally {
        this.#activeId = null;
        this.#activeDone = null;
        done.resolve();
      }
    }
  }
}
