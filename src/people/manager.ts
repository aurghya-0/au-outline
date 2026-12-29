import type { OutlineIndexEntry, OutlineStorage } from "../persistence";
import { OutlineSession, openStore } from "../persistence";
import type { Person, PersonInput, PersonTombstone } from "../model/people";
import type { OutlineStore } from "../store/outlineStore";
import { PeopleStore } from "../store/peopleStore";
import type { RenameOperation } from "../store/peopleStore";
import type { BackgroundSync } from "../sync/background";
import { OutlineSyncEngine } from "../sync/engine";
import type { SyncStateStore, SyncStatus } from "../sync/engine";
import { IpcSyncStateStore } from "../sync/stateStorage";
import type { SyncApi } from "../sync/transport";
import {
  PeopleSession,
  openPeopleForScope,
  peopleQueueStorageId,
  peopleStorageId,
  peopleSyncStateId,
} from "./persistence";
import {
  applyMentionTask,
  mentionQueueKey,
  readMentionQueue,
  writeMentionQueue,
} from "./queue";
import type { MentionQueueItem } from "./queue";

export type PeopleSyncStatus =
  | { phase: "local"; pending: number; error?: undefined }
  | { phase: SyncStatus["phase"]; pending: number; error?: string };

export interface ActiveOutlineContext {
  id: string;
  store: OutlineStore;
  commit: () => void;
  flush: () => Promise<void>;
}

export interface PeopleManagerOptions {
  storage: OutlineStorage;
  scope: string;
  deviceId: string;
  api: SyncApi | null;
  /** Shown when sync is intentionally unavailable (for example encryption is locked). */
  syncUnavailable?: string;
  stateStore?: SyncStateStore;
  getOutlines: () => OutlineIndexEntry[];
  getActiveContext: () => ActiveOutlineContext | null;
  getBackgroundSync: () => BackgroundSync | null;
  canProcessQueue?: () => boolean;
  onOutlineUpdated: (outlineId: string) => void;
  onError?: (message: string) => void;
}

/**
 * Owns one account-scoped people document, its local persistence, encrypted sync
 * engine and the durable cross-outline mention propagation queue.
 */
export class PeopleManager {
  readonly storageId: string;
  readonly syncStateId: string;
  readonly queueId: string;
  readonly #opts: PeopleManagerOptions;
  #store: PeopleStore | null = null;
  #session: PeopleSession | null = null;
  #engine: OutlineSyncEngine | null = null;
  #queue = new Map<string, MentionQueueItem>();
  #listeners = new Set<() => void>();
  #revision = 0;
  #status: PeopleSyncStatus = { phase: "local", pending: 0 };
  #processing: Promise<void> | null = null;
  #processAgain = false;
  #queueWrite: Promise<void> = Promise.resolve();
  #disposed = false;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  getRevision = (): number => this.#revision;

  private constructor(opts: PeopleManagerOptions) {
    this.#opts = opts;
    this.storageId = peopleStorageId(opts.scope);
    this.syncStateId = peopleSyncStateId(opts.scope);
    this.queueId = peopleQueueStorageId(opts.scope);
  }

  static async open(opts: PeopleManagerOptions): Promise<PeopleManager> {
    const manager = new PeopleManager(opts);
    const opened = await openPeopleForScope(opts.storage, opts.scope, {
      onStatus: (status) => {
        if (status.state === "saved") manager.#emit();
      },
      onError: (error) => {
        opts.onError?.(`People save failed: ${error instanceof Error ? error.message : String(error)}`);
      },
    });
    manager.#store = opened.store;
    manager.#session = opened.session;
    for (const item of await readMentionQueue(opts.storage, manager.queueId)) {
      manager.#queue.set(mentionQueueKey(item.personId, item.outlineId), item);
    }
    manager.#store.subscribe(() => manager.#emit());
    if (opts.api) {
      await manager.#startEngine(opts.api);
    } else if (opts.syncUnavailable) {
      manager.#status = { phase: "offline", pending: 0, error: opts.syncUnavailable };
    }
    manager.#emit();
    return manager;
  }

  async #startEngine(api: SyncApi): Promise<void> {
    if (!this.#store) return;
    try {
      await api.ensurePeople().catch(() => {});
      const engine = new OutlineSyncEngine({
        outlineId: "people",
        people: true,
        deviceId: this.#opts.deviceId,
        store: this.#store,
        api,
        stateStore: this.#opts.stateStore ?? new IpcSyncStateStore(this.syncStateId),
        pushDebounceMs: 250,
        pullIntervalMs: 15_000,
        waitTimeoutMs: 12_000,
        retryBaseMs: 1000,
        retryMaxMs: 60_000,
        onStatus: (status) => {
          if (this.#disposed) return;
          this.#status = status;
          this.#emit();
        },
      });
      await engine.start();
      if (this.#disposed) {
        engine.dispose();
        return;
      }
      this.#engine = engine;
      this.#status = engine.status();
      void engine.syncNow();
    } catch (error) {
      this.#status = {
        phase: "offline",
        pending: 0,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  #emit(): void {
    this.#revision++;
    for (const listener of [...this.#listeners]) listener();
  }

  getStore(): PeopleStore | null {
    return this.#store;
  }

  getPerson(id: string): Person | null {
    return this.#store?.getPerson(id) ?? null;
  }

  getTombstone(id: string): PersonTombstone | null {
    return this.#store?.getTombstone(id) ?? null;
  }

  listPeople(): Person[] {
    return this.#store?.listPeople() ?? [];
  }

  getStatus(): PeopleSyncStatus {
    return this.#status;
  }

  queueItems(): MentionQueueItem[] {
    return [...this.#queue.values()].sort((a, b) => a.updatedAt - b.updatedAt || a.outlineId.localeCompare(b.outlineId));
  }

  async createPerson(input: PersonInput): Promise<Person> {
    const store = this.#requireStore();
    const person = store.createPerson(input, this.#opts.deviceId);
    await this.#persistSoon();
    void this.#engine?.pushNow();
    this.#emit();
    return person;
  }

  async updatePerson(id: string, input: PersonInput): Promise<Person> {
    const store = this.#requireStore();
    const result = store.updatePerson(id, input, this.#opts.deviceId);
    if (!result) throw new Error("Person no longer exists");
    if (result.rename) {
      this.#enqueueRename(result.rename);
      await this.#persistQueue();
      void this.processQueue();
    }
    await this.#persistSoon();
    void this.#engine?.pushNow();
    this.#emit();
    return result.person;
  }

  async deletePerson(id: string): Promise<PersonTombstone> {
    const store = this.#requireStore();
    const tombstone = store.deletePerson(id, this.#opts.deviceId);
    if (!tombstone) throw new Error("Person no longer exists");
    this.#enqueueDelete(tombstone);
    await this.#persistQueue();
    void this.processQueue();
    await this.#persistSoon();
    void this.#engine?.pushNow();
    this.#emit();
    return tombstone;
  }

  #requireStore(): PeopleStore {
    if (!this.#store || this.#disposed) throw new Error("People directory is not ready");
    return this.#store;
  }

  async #persistSoon(): Promise<void> {
    await this.#session?.flush();
  }

  #enqueueRename(rename: RenameOperation): void {
    const entries = this.#opts.getOutlines();
    const seen = new Set<string>();
    for (const entry of entries) {
      seen.add(entry.id);
      const key = mentionQueueKey(rename.personId, entry.id);
      this.#queue.set(key, {
        personId: rename.personId,
        outlineId: entry.id,
        outlineTitle: entry.title,
        action: "rename",
        targetName: rename.toName,
        fromName: rename.fromName,
        opId: rename.opId,
        status: "pending",
        attempts: 0,
        updatedAt: Date.now(),
      });
    }
    // Keep blocked/failed retry entries for outlines no longer in the index on the latest op.
    for (const [key, item] of this.#queue) {
      if (item.personId !== rename.personId) continue;
      if (item.action === "rename") {
        this.#queue.set(key, {
          ...item,
          targetName: rename.toName,
          fromName: rename.fromName,
          opId: rename.opId,
          status: "pending",
          error: undefined,
          updatedAt: Date.now(),
        });
      } else if (seen.has(item.outlineId)) {
        this.#queue.delete(key);
      }
    }
  }

  #enqueueDelete(tombstone: PersonTombstone): void {
    const now = Date.now();
    for (const [key, item] of this.#queue) {
      if (item.personId !== tombstone.personId) continue;
      this.#queue.set(key, {
        ...item,
        action: "delete",
        targetName: tombstone.name,
        fromName: tombstone.name,
        opId: tombstone.opId,
        status: "pending",
        error: undefined,
        updatedAt: now,
      });
    }
    const entries = this.#opts.getOutlines();
    for (const entry of entries) {
      const key = mentionQueueKey(tombstone.personId, entry.id);
      this.#queue.set(key, {
        personId: tombstone.personId,
        outlineId: entry.id,
        outlineTitle: entry.title,
        action: "delete",
        targetName: tombstone.name,
        fromName: tombstone.name,
        opId: tombstone.opId,
        status: "pending",
        attempts: 0,
        updatedAt: now,
      });
    }
  }

  #persistQueue(): Promise<void> {
    const snapshot = this.queueItems();
    const write = () =>
      writeMentionQueue(this.#opts.storage, this.queueId, snapshot).catch((error) => {
        this.#opts.onError?.(
          `Mention queue save failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    this.#queueWrite = this.#queueWrite.then(write);
    return this.#queueWrite;
  }

  dismissQueueItem(key: string): void {
    if (!this.#queue.delete(key)) return;
    void this.#persistQueue();
    this.#emit();
  }

  /** Retry the durable queue; safe to call on focus/online and from the directory UI. */
  processQueue(): Promise<void> {
    if (this.#disposed) return Promise.resolve();
    if (this.#processing) {
      this.#processAgain = true;
      return this.#processing;
    }
    let run: Promise<void>;
    run = (async () => {
      do {
        this.#processAgain = false;
        await this.#processItems();
      } while (this.#processAgain && !this.#disposed);
    })().finally(() => {
      if (this.#processing === run) this.#processing = null;
    });
    this.#processing = run;
    return run;
  }

  async #processItems(): Promise<void> {
    if (this.#opts.canProcessQueue && !this.#opts.canProcessQueue()) return;
    const keys = [...this.#queue.keys()];
    let changedAny = false;
    for (const key of keys) {
      if (this.#disposed) break;
      const item = this.#queue.get(key);
      if (!item) continue;
      const changed = await this.#processItem(key, item);
      if (changed) changedAny = true;
      await this.#persistQueue();
      this.#emit();
    }
    if (changedAny && !this.#disposed) {
      void this.#opts.getBackgroundSync()?.syncAllNow();
    }
  }

  async #processItem(key: string, item: MentionQueueItem): Promise<boolean> {
    const store = this.#store;
    if (!store) return false;
    const now = Date.now();
    let target = item;
    if (item.action === "rename") {
      const person = store.getPerson(item.personId);
      if (!person) {
        this.#queue.delete(key);
        return false;
      }
      if (person.nameState.deviceId !== this.#opts.deviceId) {
        // Another device won a concurrent rename and owns propagation for it.
        this.#queue.delete(key);
        return false;
      }
      if (person.nameState.opId !== item.opId || person.name !== item.targetName) {
        target = {
          ...item,
          targetName: person.name,
          fromName: person.nameState.previous,
          opId: person.nameState.opId,
          status: "pending",
          error: undefined,
          updatedAt: now,
        };
        this.#queue.set(key, target);
      }
    } else {
      const tombstone = store.getTombstone(item.personId);
      if (!tombstone || tombstone.deviceId !== this.#opts.deviceId || tombstone.opId !== item.opId) {
        this.#queue.delete(key);
        return false;
      }
      if (tombstone.name !== item.targetName) {
        target = { ...item, targetName: tombstone.name, updatedAt: now };
        this.#queue.set(key, target);
      }
    }

    const entry = this.#opts.getOutlines().find((outline) => outline.id === target.outlineId);
    if (!entry) {
      this.#queue.set(key, {
        ...target,
        status: "blocked",
        error: "Outline is no longer available on this device",
        updatedAt: now,
      });
      return false;
    }
    if (entry.role === "viewer") {
      this.#queue.set(key, {
        ...target,
        status: "blocked",
        error: "Read-only shared outline — mention left unchanged until access changes",
        updatedAt: now,
      });
      return false;
    }
    if (entry.title && entry.title !== target.outlineTitle) {
      target = { ...target, outlineTitle: entry.title };
      this.#queue.set(key, target);
    }

    try {
      let changed = false;
      const active = this.#opts.getActiveContext();
      if (active && active.id === target.outlineId) {
        active.commit();
        changed = applyMentionTask(active.store, target);
        if (changed) {
          await active.flush();
          this.#opts.onOutlineUpdated(target.outlineId);
        }
      } else {
        const runIdle = async (): Promise<boolean> => {
          const localData = await this.#opts.storage.open(target.outlineId);
          if (localData.snapshot === null && localData.records.length === 0) {
            throw new Error("Outline has not synced to this device yet");
          }
          const outlineStore = await openStore(target.outlineId, this.#opts.storage);
          const session = new OutlineSession(outlineStore, target.outlineId, this.#opts.storage, {
            debounceMs: 60_000,
            historyIntervalMs: -1,
          });
          try {
            const changedHere = applyMentionTask(outlineStore, target);
            if (changedHere) await session.flush();
            return changedHere;
          } finally {
            session.dispose();
            outlineStore.close();
          }
        };
        const background = this.#opts.getBackgroundSync();
        changed = background
          ? await background.runExclusive(target.outlineId, runIdle)
          : await runIdle();
        if (changed) this.#opts.onOutlineUpdated(target.outlineId);
      }
      this.#queue.delete(key);
      return changed;
    } catch (error) {
      const current = this.#queue.get(key) ?? target;
      this.#queue.set(key, {
        ...current,
        status: "failed",
        error: error instanceof Error ? error.message : String(error),
        attempts: current.attempts + 1,
        updatedAt: Date.now(),
      });
      return false;
    }
  }

  async flushLocal(): Promise<void> {
    await this.#session?.flush();
    this.#session?.journalPending();
  }

  async syncNow(): Promise<void> {
    await this.#engine?.syncNow();
  }

  async dispose(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    await this.#session?.flush().catch(() => {});
    this.#session?.journalPending();
    this.#session?.dispose();
    this.#session = null;
    this.#engine?.dispose();
    this.#engine = null;
    this.#store?.close();
    this.#store = null;
    this.#listeners.clear();
  }
}
