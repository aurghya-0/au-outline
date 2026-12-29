import type { VersionVector } from "loro-crdt";
import type { OutlineStorage } from "../persistence";
import { PeopleStore } from "../store/peopleStore";

export interface PeopleSaveStatus {
  state: "saved" | "saving" | "error";
}

export interface PeopleSessionOptions {
  debounceMs?: number;
  compactRecords?: number;
  compactBytes?: number;
  onStatus?: (status: PeopleSaveStatus) => void;
  onError?: (error: unknown) => void;
}

function hashScope(scope: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < scope.length; i++) {
    hash ^= scope.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function peopleStorageId(scope: string): string {
  return scope === "local" ? "people-local" : `people-${hashScope(scope)}`;
}

export function peopleSyncStateId(scope: string): string {
  return `people-sync-${hashScope(scope)}`;
}

export function peopleQueueStorageId(scope: string): string {
  return `people-queue-${hashScope(scope)}`;
}

/** Append-only local persistence for the people document, mirroring OutlineSession. */
export class PeopleSession {
  readonly id: string;
  readonly store: PeopleStore;
  readonly #storage: OutlineStorage;
  readonly #debounceMs: number;
  readonly #compactRecords: number;
  readonly #compactBytes: number;
  readonly #onStatus?: (status: PeopleSaveStatus) => void;
  readonly #onError?: (error: unknown) => void;
  readonly #unsubscribe: () => void;
  #lastVV: VersionVector;
  #journalVV: VersionVector;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #running: Promise<void> | null = null;
  #recordsSinceCompact = 0;
  #bytesSinceCompact = 0;
  #disposed = false;

  constructor(store: PeopleStore, id: string, storage: OutlineStorage, opts: PeopleSessionOptions = {}) {
    this.store = store;
    this.id = id;
    this.#storage = storage;
    this.#debounceMs = opts.debounceMs ?? 300;
    this.#compactRecords = opts.compactRecords ?? 500;
    this.#compactBytes = opts.compactBytes ?? 2 * 1024 * 1024;
    this.#onStatus = opts.onStatus;
    this.#onError = opts.onError;
    this.#lastVV = store.versionVector();
    this.#journalVV = store.versionVector();
    this.#unsubscribe = store.subscribe(() => this.#schedule());
  }

  #schedule(): void {
    if (this.#disposed) return;
    clearTimeout(this.#timer ?? undefined);
    this.#timer = setTimeout(() => {
      this.#timer = null;
      void this.flush();
    }, this.#debounceMs);
  }

  flush(): Promise<void> {
    clearTimeout(this.#timer ?? undefined);
    this.#timer = null;
    const task = async (): Promise<void> => {
      if (this.#disposed) return;
      if (!this.store.hasChangesSince(this.#lastVV)) return;
      const bytes = this.store.exportUpdate(this.#lastVV);
      const exportedVV = this.store.versionVector();
      if (bytes.length === 0) return;
      this.#onStatus?.({ state: "saving" });
      try {
        await this.#storage.append(this.id, bytes);
        if (this.#storage.journal) this.#journalVV = exportedVV;
        this.#lastVV = exportedVV;
        this.#recordsSinceCompact++;
        this.#bytesSinceCompact += bytes.length;
        if (
          this.#recordsSinceCompact >= this.#compactRecords ||
          this.#bytesSinceCompact >= this.#compactBytes
        ) {
          await this.#storage.compact(this.id, this.store.save());
          if (this.#storage.journal) this.#journalVV = exportedVV;
          this.#recordsSinceCompact = 0;
          this.#bytesSinceCompact = 0;
        }
        this.#onStatus?.({ state: "saved" });
      } catch (error) {
        this.#onStatus?.({ state: "error" });
        this.#onError?.(error);
      }
    };
    const result = this.#running === null ? task() : this.#running.then(task);
    let tracked: Promise<void>;
    tracked = result.finally(() => {
      if (this.#running === tracked) this.#running = null;
    });
    this.#running = tracked;
    return tracked;
  }

  journalPending(): void {
    if (this.#disposed || !this.#storage.journal) return;
    if (!this.store.hasChangesSince(this.#journalVV)) return;
    const bytes = this.store.exportUpdate(this.#journalVV);
    const nextVV = this.store.versionVector();
    if (bytes.length === 0) return;
    this.#storage.journal(this.id, bytes);
    this.#journalVV = nextVV;
  }

  dispose(): void {
    this.#disposed = true;
    clearTimeout(this.#timer ?? undefined);
    this.#timer = null;
    this.#unsubscribe();
  }
}

export interface OpenedPeople {
  storageId: string;
  store: PeopleStore;
  session: PeopleSession;
}

async function openLocalStore(storage: OutlineStorage, id: string): Promise<{ store: PeopleStore; hadData: boolean }> {
  const data = await storage.open(id);
  const hadData = data.snapshot !== null || data.records.length > 0;
  if (!hadData) {
    const store = PeopleStore.create();
    await storage.compact(id, store.save());
    return { store, hadData: false };
  }
  const store = data.snapshot ? PeopleStore.load(data.snapshot) : PeopleStore.empty();
  for (const record of data.records) {
    try {
      store.importUpdate(record);
    } catch {
      break;
    }
  }
  return { store, hadData: true };
}

/**
 * Open the account-scoped local people document. A first account sign-in on a
 * device with offline local-only profiles moves that document into the account
 * key so local-to-account onboarding is lossless; other accounts start clean.
 */
export async function openPeopleForScope(
  storage: OutlineStorage,
  scope: string,
  opts: PeopleSessionOptions = {},
): Promise<OpenedPeople> {
  const storageId = peopleStorageId(scope);
  if (scope !== "local") {
    const accountData = await storage.open(storageId);
    const accountHasData = accountData.snapshot !== null || accountData.records.length > 0;
    if (!accountHasData) {
      const localData = await storage.open("people-local");
      if (localData.snapshot !== null || localData.records.length > 0) {
        const local = await openLocalStore(storage, "people-local");
        try {
          await storage.compact(storageId, local.store.save());
        } finally {
          local.store.close();
        }
        await storage.remove("people-local").catch(() => {});
      }
    }
  }
  const { store } = await openLocalStore(storage, storageId);
  return { storageId, store, session: new PeopleSession(store, storageId, storage, opts) };
}
